import { buildZoneDemandContext } from './siteSelection.js'
import { coverageComparisonNote, coverageLabel } from './planCoverage.js'

// L5 参数敏感性分析与方案库多方案横向对比纯算法模块（零 Vue / DOM 依赖）：
// 1. 复用与 L3/L4 完全一致的并集去重与确定性贪心口径，支持一键扫参：
//    - 新增站数 K = 1..5（覆盖率爬坡、逐站边际增益与性价比拐点识别）
//    - 车程阈值 T = 6/8/10/12/15 分钟（建前基线 vs 建后覆盖敏感度）
//    - 总预算上限梯度（不同投资上限下的可落地站数与收益变化）
// 2. 提供已存方案（2–3 个）多维度并排对比与最优项高亮计算，严格区分 null 缺失与 0。

export const DEFAULT_SENSITIVITY_THRESHOLDS = [6, 8, 10, 12, 15]
export const DEFAULT_SENSITIVITY_MAX_K = 5

function roundTo(value, digits = 2) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function normalizeCandidateCost(cand, defaultCapexWan = 110) {
  const raw = toFiniteOrNull(
    cand?.capexTotalWan
    ?? cand?.estimatedTotalCostWan
    ?? cand?.capexWan
    ?? cand?.capex_wan
    ?? cand?.stationConfig?.estimatedTotalCostWan
    ?? cand?.stationConfig?.equipmentCostWan,
  )
  if (raw !== null && raw >= 0) return raw
  return defaultCapexWan
}

function normalizeCandidateTransformerKva(cand, defaultKva = 630) {
  const raw = toFiniteOrNull(
    cand?.transformerKva
    ?? cand?.transformer_load_kva
    ?? cand?.stationConfig?.transformerKva,
  )
  if (raw !== null && raw >= 0) return raw
  return defaultKva
}

/**
 * 确定性带预算约束最大覆盖贪心求解（与 backend/siting.py 口径保持严格一致）：
 * - 缺失需求网格不计入分母；
 * - 已覆盖集合并集去重；
 * - 边际增益 <= 0 或无合法候选时提前停止。
 */
export function solveSensitivityGreedy({
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  candidates = [],
  zoneGridIds = null,
  maxStations = 5,
  thresholdMinutes = 10,
  maxBudgetWan = null,
  defaultCapexWan = 110,
  anchoredCandidateIds = [],
} = {}) {
  const safeThreshold = Number.isFinite(Number(thresholdMinutes)) && Number(thresholdMinutes) > 0
    ? Number(thresholdMinutes)
    : 10
  const safeMaxK = Math.max(0, Math.min(20, Math.floor(Number(maxStations) || 0)))
  const safeBudget = toFiniteOrNull(maxBudgetWan)
  const scopedGridSet = Array.isArray(zoneGridIds) && zoneGridIds.length > 0
    ? new Set(zoneGridIds.map(String))
    : null

  const validDemand = {}
  for (const gridId of Object.keys(gridBaselines || {})) {
    if (scopedGridSet && !scopedGridSet.has(gridId)) continue
    const value = toFiniteOrNull(demandByGridId?.[gridId])
    if (value !== null && value >= 0) validDemand[gridId] = value
  }
  const gridIds = Object.keys(validDemand)
  const {
    gapByGrid: demandMap, totalWeight: totalValidDemand,
    baselineCoveredWeight: baselineCoveredDemand, baselineCoveredByGrid,
  } = buildZoneDemandContext(gridIds, gridBaselines, validDemand, safeThreshold)
  // 填补长期缺口增加可靠覆盖，但不增加纯盲区清零格数。
  const blind = new Set(gridIds.filter(gid => !baselineCoveredByGrid.get(gid)))
  const baselineCovered = new Set(gridIds.filter(gid => !demandMap.get(gid) && !blind.has(gid)))

  const eligibleCandidates = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && c.id && c.feasible !== false && c.verificationStatus !== 'excluded')
    .map(c => {
      const id = String(c.id)
      const minsMap = candidateTravelMinutes?.[id] || c.travelMinutesByGrid || {}
      const coverSet = new Set()
      for (const [gid, mins] of Object.entries(minsMap)) {
        const m = toFiniteOrNull(mins)
        if (m !== null && m >= 0 && m <= safeThreshold && demandMap.has(gid)) {
          coverSet.add(gid)
        }
      }
      return {
        id,
        name: c.shortName || c.name || id,
        capexWan: normalizeCandidateCost(c, defaultCapexWan),
        transformerKva: normalizeCandidateTransformerKva(c),
        coverSet,
      }
    })

  const candidateById = new Map(eligibleCandidates.map(c => [c.id, c]))
  const anchorCandidates = []
  const seenAnchor = new Set()
  for (const rawId of (Array.isArray(anchoredCandidateIds) ? anchoredCandidateIds : [])) {
    const id = String(rawId || '')
    if (!id || seenAnchor.has(id) || !candidateById.has(id)) continue
    seenAnchor.add(id)
    anchorCandidates.push(candidateById.get(id))
  }

  const anchorCovered = new Set(baselineCovered)
  let anchorCoveredDemand = baselineCoveredDemand
  let anchorCapexRaw = 0
  let anchorTransformerKva = 0
  const anchorUsedIds = new Set()

  // 若指定了当前锚定站点/方案，先计入锚定组合的真实覆盖与成本，再在其并集上贪心续建
  let anchorSummary = null
  const anchorTotalCost = anchorCandidates.reduce((sum, c) => sum + c.capexWan, 0)
  const canApplyAnchors = anchorCandidates.length > 0
    && (safeBudget === null || anchorTotalCost <= safeBudget + 1e-6)

  if (canApplyAnchors) {
    let anchorGain = 0
    let anchorNewGridCount = 0
    for (const cand of anchorCandidates) {
      anchorUsedIds.add(cand.id)
      for (const gid of cand.coverSet) {
        if (!anchorCovered.has(gid)) {
          anchorCovered.add(gid)
          anchorGain += demandMap.get(gid) || 0
          if (blind.has(gid)) anchorNewGridCount += 1
        }
      }
      anchorCapexRaw += cand.capexWan
      anchorTransformerKva = Math.round(anchorTransformerKva + cand.transformerKva)
    }
    anchorCoveredDemand += anchorGain
    anchorSummary = {
      count: anchorCandidates.length,
      candidateIds: anchorCandidates.map(c => c.id),
      names: anchorCandidates.map(c => c.name),
      capexWan: roundTo(anchorCapexRaw, 1),
      transformerKva: anchorTransformerKva,
      marginalDemandGain: roundTo(anchorGain, 2),
      marginalGainPct: totalValidDemand > 0 ? roundTo((anchorGain / totalValidDemand) * 100, 1) : null,
      newlyCoveredGridCount: anchorNewGridCount,
      cumulativeBlindCleared: anchorNewGridCount,
      coveragePct: totalValidDemand > 0 ? roundTo((anchorCoveredDemand / totalValidDemand) * 100, 1) : null,
    }
  }

  const startCount = anchorSummary ? anchorSummary.count : 0
  const remainingSlots = Math.max(0, safeMaxK - startCount)

  function runPass(strategy) {
    const covered = new Set(anchorCovered)
    let coveredDemand = anchorCoveredDemand
    let capexRaw = anchorCapexRaw
    let transformerKva = anchorTransformerKva
    const usedIds = new Set(anchorUsedIds)
    const rounds = []
    let blindCleared = anchorSummary?.cumulativeBlindCleared ?? 0

    for (let step = 1; step <= remainingSlots; step += 1) {
      const r = startCount + step
      let best = null
      let bestScore = -1
      let bestGain = 0
      let bestNewIds = []

      for (const cand of eligibleCandidates) {
        if (usedIds.has(cand.id)) continue
        if (safeBudget !== null && capexRaw + cand.capexWan > safeBudget + 1e-6) continue

        let gain = 0
        const newlyCovered = []
        for (const gid of cand.coverSet) {
          if (!covered.has(gid)) {
            gain += demandMap.get(gid) || 0
            newlyCovered.push(gid)
          }
        }
        if (gain <= 1e-9) continue

        const score = strategy === 'density'
          ? (cand.capexWan <= 1e-9 ? Infinity : gain / cand.capexWan)
          : gain
        const sameScore = (
          (!Number.isFinite(score) && !Number.isFinite(bestScore))
          || Math.abs(score - bestScore) <= 1e-9
        )
        const sameGain = Math.abs(gain - bestGain) <= 1e-9
        const isBetter = !best
          || (!sameScore && score > bestScore)
          || (sameScore && !sameGain && gain > bestGain)
          || (sameScore && sameGain && newlyCovered.length > bestNewIds.length)
          || (sameScore && sameGain && newlyCovered.length === bestNewIds.length && cand.id.localeCompare(best.id) < 0)

        if (isBetter) {
          best = cand
          bestScore = score
          bestGain = gain
          bestNewIds = newlyCovered
        }
      }

      if (!best) break
      usedIds.add(best.id)
      for (const gid of bestNewIds) covered.add(gid)
      coveredDemand += bestGain
      capexRaw += best.capexWan
      transformerKva = Math.round(transformerKva + best.transformerKva)

      const cumCovPct = totalValidDemand > 0 ? roundTo((coveredDemand / totalValidDemand) * 100, 1) : null
      const marginalGainPct = totalValidDemand > 0 ? roundTo((bestGain / totalValidDemand) * 100, 1) : null
      const newlyBlind = bestNewIds.filter(gid => blind.has(gid)).length
      blindCleared += newlyBlind
      rounds.push({
        k: r,
        candidateId: best.id,
        candidateName: best.name,
        capexWan: roundTo(best.capexWan, 1),
        cumulativeCapexWan: roundTo(capexRaw, 1),
        cumulativeTransformerKva: transformerKva,
        marginalDemandGain: roundTo(bestGain, 2),
        marginalGainPct,
        newlyCoveredGridCount: newlyBlind,
        cumulativeBlindCleared: blindCleared,
        coveragePct: cumCovPct,
      })
    }

    return {
      covered,
      coveredDemand,
      totalCapexWan: roundTo(capexRaw, 1),
      totalTransformerKva: transformerKva,
      rounds,
    }
  }

  let bestPass = runPass('gain')
  if (safeBudget !== null && remainingSlots > 0) {
    // 预算约束下双路对照「绝对增益贪心」与「单位造价性价比贪心」，取覆盖更优者
    const densityPass = runPass('density')
    const gainDiff = densityPass.coveredDemand - bestPass.coveredDemand
    if (
      gainDiff > 1e-9
      || (Math.abs(gainDiff) <= 1e-9 && densityPass.covered.size > bestPass.covered.size)
      || (
        Math.abs(gainDiff) <= 1e-9
        && densityPass.covered.size === bestPass.covered.size
        && densityPass.rounds.length < bestPass.rounds.length
      )
    ) {
      bestPass = densityPass
    }
  }

  const { covered, coveredDemand, totalCapexWan, totalTransformerKva, rounds } = bestPass

  const baselineCoveragePct = totalValidDemand > 0 ? roundTo((baselineCoveredDemand / totalValidDemand) * 100, 1) : null
  const finalCoveragePct = totalValidDemand > 0 ? roundTo((coveredDemand / totalValidDemand) * 100, 1) : null
  const addedCoveragePct = baselineCoveragePct !== null && finalCoveragePct !== null
    ? roundTo(finalCoveragePct - baselineCoveragePct, 1)
    : null

  return {
    thresholdMinutes: safeThreshold,
    maxStations: safeMaxK,
    maxBudgetWan: safeBudget,
    validGridCount: demandMap.size,
    baselineBlindCount: blind.size,
    baselineCoveragePct,
    finalCoveragePct,
    addedCoveragePct,
    blindClearedCount: [...blind].filter(gid => covered.has(gid)).length,
    selectedCount: startCount + rounds.length,
    selectedIds: [...(anchorSummary?.candidateIds || []), ...rounds.map(item => item.candidateId)],
    totalCapexWan: roundTo(totalCapexWan, 1),
    totalTransformerKva,
    anchorSummary,
    rounds,
  }
}

/**
 * L5 维度 1：新增站数敏感性曲线与性价比拐点识别。
 * - 若传入 anchoredCandidateIds（当前点击的站点/方案），则以该方案为起点做「当前所选 → 续建 +1/+2/... 站」边际演进分析；
 * - 未传入时退回全区从 0 起步的 K=1..maxK 贪心扫参。
 */
export function buildStationCountSensitivity({
  gridBaselines,
  candidateTravelMinutes,
  demandByGridId,
  candidates,
  zoneGridIds = null,
  maxK = DEFAULT_SENSITIVITY_MAX_K,
  thresholdMinutes = 10,
  maxBudgetWan = null,
  defaultCapexWan = 110,
  anchoredCandidateIds = [],
  anchoredLabel = '',
} = {}) {
  const safeMaxK = Math.max(1, Math.min(10, Math.floor(Number(maxK) || DEFAULT_SENSITIVITY_MAX_K)))
  const anchorCount = Array.isArray(anchoredCandidateIds) ? anchoredCandidateIds.filter(Boolean).length : 0
  const effectiveMaxK = anchorCount > 0 ? Math.max(safeMaxK, Math.min(8, anchorCount + 2)) : safeMaxK

  const solved = solveSensitivityGreedy({
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    candidates,
    zoneGridIds,
    maxStations: effectiveMaxK,
    thresholdMinutes,
    maxBudgetWan,
    defaultCapexWan,
    anchoredCandidateIds,
  })

  const baselinePct = solved.baselineCoveragePct ?? 0
  const anchor = solved.anchorSummary
  const isAnchored = Boolean(anchor)
  const targetLabel = anchoredLabel
    || (anchor ? (anchor.names.length > 2 ? `${anchor.names.slice(0, 2).join(' + ')} 等${anchor.count}站` : anchor.names.join(' + ')) : '全区寻优')

  const points = [{
    k: 0,
    label: '现状',
    coveragePct: solved.baselineCoveragePct,
    marginalGainPct: 0,
    cumulativeGainPct: 0,
    blindClearedCount: 0,
    cumulativeCapexWan: 0,
    gainPer100Wan: null,
    selectedSiteName: '现状基线',
    candidateId: null,
    isCurrent: false,
    isKnee: false,
  }]

  let lastCov = solved.baselineCoveragePct
  let lastBlind = 0
  let lastCapex = 0

  if (isAnchored) {
    lastCov = anchor.coveragePct
    lastBlind = anchor.cumulativeBlindCleared
    lastCapex = anchor.capexWan
    const anchorCumGain = anchor.coveragePct !== null && solved.baselineCoveragePct !== null
      ? roundTo(anchor.coveragePct - solved.baselineCoveragePct, 1)
      : 0
    points.push({
      k: anchor.count,
      label: anchor.count === 1 ? '当前站' : `当前${anchor.count}站`,
      coveragePct: anchor.coveragePct,
      marginalGainPct: anchor.marginalGainPct ?? 0,
      cumulativeGainPct: anchorCumGain,
      blindClearedCount: anchor.cumulativeBlindCleared,
      cumulativeCapexWan: anchor.capexWan,
      gainPer100Wan: anchor.capexWan > 0 && anchorCumGain !== null ? roundTo((anchorCumGain / anchor.capexWan) * 100, 2) : null,
      selectedSiteName: targetLabel,
      candidateId: anchor.candidateIds[0] || null,
      isCurrent: true,
      isKnee: false,
    })

    const extraSteps = Math.max(0, effectiveMaxK - anchor.count)
    for (let step = 1; step <= extraSteps; step += 1) {
      const k = anchor.count + step
      const round = solved.rounds[step - 1]
      if (round) {
        lastCov = round.coveragePct
        lastBlind = round.cumulativeBlindCleared
        lastCapex = round.cumulativeCapexWan
        const cumGain = round.coveragePct !== null && solved.baselineCoveragePct !== null
          ? roundTo(round.coveragePct - solved.baselineCoveragePct, 1)
          : 0
        points.push({
          k,
          label: `+${step}站`,
          coveragePct: round.coveragePct,
          marginalGainPct: round.marginalGainPct ?? 0,
          cumulativeGainPct: cumGain,
          blindClearedCount: round.cumulativeBlindCleared,
          cumulativeCapexWan: round.cumulativeCapexWan,
          gainPer100Wan: lastCapex > 0 && cumGain !== null ? roundTo((cumGain / lastCapex) * 100, 2) : null,
          selectedSiteName: `补 ${round.candidateName}`,
          candidateId: round.candidateId,
          isCurrent: false,
          isKnee: false,
        })
      } else {
        const cumGain = lastCov !== null && solved.baselineCoveragePct !== null
          ? roundTo(lastCov - solved.baselineCoveragePct, 1)
          : 0
        points.push({
          k,
          label: `+${step}站`,
          coveragePct: lastCov,
          marginalGainPct: 0,
          cumulativeGainPct: cumGain,
          blindClearedCount: lastBlind,
          cumulativeCapexWan: lastCapex,
          gainPer100Wan: lastCapex > 0 && cumGain !== null ? roundTo((cumGain / lastCapex) * 100, 2) : null,
          selectedSiteName: '边际已饱和',
          candidateId: null,
          isCurrent: false,
          isKnee: false,
        })
      }
    }
  } else {
    for (let k = 1; k <= effectiveMaxK; k += 1) {
      const round = solved.rounds[k - 1]
      if (round) {
        lastCov = round.coveragePct
        lastBlind = round.cumulativeBlindCleared
        lastCapex = round.cumulativeCapexWan
        const cumGain = round.coveragePct !== null && solved.baselineCoveragePct !== null
          ? roundTo(round.coveragePct - solved.baselineCoveragePct, 1)
          : 0
        const gainPer100Wan = lastCapex > 0 && cumGain !== null
          ? roundTo((cumGain / lastCapex) * 100, 2)
          : null
        points.push({
          k,
          label: `${k} 站`,
          coveragePct: round.coveragePct,
          marginalGainPct: round.marginalGainPct ?? 0,
          cumulativeGainPct: cumGain,
          blindClearedCount: round.cumulativeBlindCleared,
          cumulativeCapexWan: round.cumulativeCapexWan,
          gainPer100Wan,
          selectedSiteName: round.candidateName,
          candidateId: round.candidateId,
          isCurrent: false,
          isKnee: false,
        })
      } else {
        const cumGain = lastCov !== null && solved.baselineCoveragePct !== null
          ? roundTo(lastCov - solved.baselineCoveragePct, 1)
          : 0
        points.push({
          k,
          label: `${k} 站`,
          coveragePct: lastCov,
          marginalGainPct: 0,
          cumulativeGainPct: cumGain,
          blindClearedCount: lastBlind,
          cumulativeCapexWan: lastCapex,
          gainPer100Wan: lastCapex > 0 && cumGain !== null ? roundTo((cumGain / lastCapex) * 100, 2) : null,
          selectedSiteName: '无新增正增益',
          candidateId: null,
          isCurrent: false,
          isKnee: false,
        })
      }
    }
  }

  // 性价比拐点（Knee Point）判定：
  // 在累计增量达到总可拓展增量 >= 75% 且后续单步边际增益低于前序均值 45%（或已耗尽正增益）处取最小拐点
  const totalGain = solved.addedCoveragePct ?? 0
  let kneeIndex = null
  const activeStepCount = (isAnchored ? 1 : 0) + solved.rounds.length
  if (activeStepCount > 0 && totalGain > 0) {
    for (let i = 1; i <= activeStepCount; i += 1) {
      const pt = points[i]
      if (!pt) continue
      const nextPt = points[i + 1]
      const sharePct = totalGain > 0 ? (pt.cumulativeGainPct / totalGain) * 100 : 0
      const avgGainPerStation = pt.k > 0 ? pt.cumulativeGainPct / pt.k : 0
      const nextGain = nextPt ? nextPt.marginalGainPct : 0
      if (sharePct >= 75 && (nextGain <= 0 || nextGain < avgGainPerStation * 0.45)) {
        kneeIndex = i
        break
      }
    }
    if (kneeIndex === null) {
      kneeIndex = activeStepCount
    }
  }

  const kneePoint = kneeIndex !== null && points[kneeIndex] ? points[kneeIndex] : null
  if (kneePoint) {
    kneePoint.isKnee = true
  }
  const kneeK = kneePoint ? kneePoint.k : null

  let insightText = '当前情景在既有站点下已无显著可拓展需求缺口。'
  if (isAnchored && points[1]) {
    const curPt = points[1]
    if (kneePoint && kneePoint.k > curPt.k) {
      const extraAdd = kneePoint.k - curPt.k
      const extraGain = roundTo((kneePoint.cumulativeGainPct ?? 0) - (curPt.cumulativeGainPct ?? 0), 1)
      insightText = `当前所选「${targetLabel}」覆盖 ${baselinePct.toFixed(1)}% → ${curPt.coveragePct.toFixed(1)}%（+${curPt.cumulativeGainPct} 个百分点）；再补建 ${extraAdd} 站可达拐点 ${kneePoint.coveragePct.toFixed(1)}%（再增 +${extraGain} 个百分点），继续扩建边际趋缓。`
    } else {
      insightText = `当前所选「${targetLabel}」已覆盖 ${baselinePct.toFixed(1)}% → ${curPt.coveragePct.toFixed(1)}%（+${curPt.cumulativeGainPct} 个百分点，清盲 ${curPt.blindClearedCount} 格），已接近该片区补盲拐点。`
    }
  } else if (kneePoint) {
    const shareOfTotal = totalGain > 0 ? Math.round((kneePoint.cumulativeGainPct / totalGain) * 100) : 100
    const nextPt = points[kneeIndex + 1]
    const tailText = nextPt && nextPt.marginalGainPct > 0
      ? `第 ${kneeK + 1} 站边际增益回落至 +${nextPt.marginalGainPct} 个百分点`
      : `继续增加至 ${Math.min(effectiveMaxK, kneeK + 1)} 站已无新增有效覆盖`
    insightText = `建议优先建 ${kneeK} 站（性价比拐点）：覆盖率由 ${baselinePct.toFixed(1)}% 升至 ${kneePoint.coveragePct.toFixed(1)}%（+${kneePoint.cumulativeGainPct} 个百分点），以约 ${kneePoint.cumulativeCapexWan} 万元拿下总可拓展增量的 ${shareOfTotal}%；${tailText}。`
  }

  return {
    dimension: 'stations',
    mode: isAnchored ? 'anchored' : 'global',
    targetLabel,
    thresholdMinutes: solved.thresholdMinutes,
    baselineCoveragePct: solved.baselineCoveragePct,
    currentPoint: isAnchored ? points[1] || null : null,
    maxCoveragePct: solved.finalCoveragePct,
    kneeK,
    kneePoint,
    insightText,
    points,
  }
}

/**
 * L5 维度 2：车程阈值（6 / 8 / 10 / 12 / 15 分钟）敏感性分析。
 * - 传入 anchoredCandidateIds 时，直接测算当前所选站点/方案在不同车程标准下的真实补盲净增；
 * - 未传入时按 maxStations 规模做全区寻优敏感性测算。
 */
export function buildThresholdSensitivity({
  gridBaselines,
  candidateTravelMinutes,
  demandByGridId,
  candidates,
  zoneGridIds = null,
  thresholds = DEFAULT_SENSITIVITY_THRESHOLDS,
  maxStations = 3,
  maxBudgetWan = null,
  defaultCapexWan = 110,
  anchoredCandidateIds = [],
  anchoredLabel = '',
} = {}) {
  const safeThresholds = (Array.isArray(thresholds) && thresholds.length > 0 ? thresholds : DEFAULT_SENSITIVITY_THRESHOLDS)
    .map(v => Number(v))
    .filter(v => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b)

  const anchorIds = Array.isArray(anchoredCandidateIds) ? anchoredCandidateIds.filter(Boolean) : []
  const isAnchored = anchorIds.length > 0
  const effectiveMaxStations = isAnchored ? anchorIds.length : maxStations
  let resolvedTargetLabel = anchoredLabel

  const points = safeThresholds.map(t => {
    const res = solveSensitivityGreedy({
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      candidates,
      zoneGridIds,
      maxStations: effectiveMaxStations,
      thresholdMinutes: t,
      maxBudgetWan: isAnchored ? null : maxBudgetWan,
      defaultCapexWan,
      anchoredCandidateIds: anchorIds,
    })
    if (isAnchored && !resolvedTargetLabel && res.anchorSummary?.names?.length) {
      resolvedTargetLabel = res.anchorSummary.names.join(' + ')
    }
    return {
      thresholdMinutes: t,
      label: `${t}分`,
      baselineCoveragePct: res.baselineCoveragePct,
      coveragePct: res.finalCoveragePct,
      marginalGainPct: res.addedCoveragePct ?? 0,
      cumulativeGainPct: res.addedCoveragePct ?? 0,
      blindClearedCount: res.blindClearedCount,
      selectedCount: res.selectedCount,
      selectedSiteName: res.baselineCoveragePct != null ? `建前 ${res.baselineCoveragePct}%` : '—',
      isDefault: Math.abs(t - 10) < 1e-6,
      isCurrent: Math.abs(t - 10) < 1e-6,
      isKnee: false,
    }
  })

  const peakGainPoint = [...points].sort((a, b) => (b.marginalGainPct ?? 0) - (a.marginalGainPct ?? 0))[0] || null
  if (peakGainPoint && (peakGainPoint.marginalGainPct ?? 0) > 0) {
    peakGainPoint.isKnee = true
  }
  const t10 = points.find(p => p.isDefault) || points[Math.floor(points.length / 2)] || null
  const targetLabel = isAnchored ? (resolvedTargetLabel || '当前所选方案') : `全区 ${maxStations} 站寻优`
  const insightText = peakGainPoint && t10
    ? (isAnchored
      ? `当前所选「${targetLabel}」在 10 分钟标准下净增 +${t10.marginalGainPct} 个百分点（至 ${t10.coveragePct ?? '—'}%）；在 ${peakGainPoint.thresholdMinutes} 分钟标准下补盲拉动最大（+${peakGainPoint.marginalGainPct} 个百分点，清盲 ${peakGainPoint.blindClearedCount} 格）。`
      : `在 ${maxStations} 站规模下，10 分钟标准净增 +${t10.marginalGainPct} 个百分点（至 ${t10.coveragePct ?? '—'}%）；当标准收紧/调整至 ${peakGainPoint.thresholdMinutes} 分钟时补盲弹性最大（净增 +${peakGainPoint.marginalGainPct} 个百分点）。`)
    : '暂无足够路网耗时数据评估车程阈值敏感性。'

  return {
    dimension: 'threshold',
    mode: isAnchored ? 'anchored' : 'global',
    targetLabel,
    maxStations: effectiveMaxStations,
    peakPoint: peakGainPoint,
    defaultPoint: t10,
    insightText,
    points,
  }
}

/**
 * L5 维度 3：总预算上限梯度敏感性分析。
 * - 若传入 anchoredCandidateIds，则当预算覆盖当前方案成本时，以当前所选为底座评估预算空间内的增补表现。
 */
export function buildBudgetSensitivity({
  gridBaselines,
  candidateTravelMinutes,
  demandByGridId,
  candidates,
  zoneGridIds = null,
  budgetsWan = null,
  maxStations = 5,
  thresholdMinutes = 10,
  defaultCapexWan = 110,
  anchoredCandidateIds = [],
  anchoredLabel = '',
} = {}) {
  const validCandidates = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && c.feasible !== false && c.verificationStatus !== 'excluded')
  const validCosts = validCandidates
    .map(c => normalizeCandidateCost(c, defaultCapexWan))
    .filter(v => v > 0)
  const unitCost = validCosts.length > 0
    ? validCosts.reduce((sum, v) => sum + v, 0) / validCosts.length
    : defaultCapexWan

  const anchorIds = Array.isArray(anchoredCandidateIds) ? anchoredCandidateIds.filter(Boolean) : []
  const anchorSet = new Set(anchorIds.map(String))
  const anchoredObjs = validCandidates.filter(c => anchorSet.has(String(c.id)))
  const isAnchored = anchoredObjs.length > 0
  const anchorCostWan = isAnchored
    ? roundTo(anchoredObjs.reduce((sum, c) => sum + normalizeCandidateCost(c, defaultCapexWan), 0), 1)
    : null
  const targetLabel = isAnchored
    ? (anchoredLabel || anchoredObjs.map(c => c.shortName || c.name || c.id).join(' + '))
    : '全区预算梯度'

  const rawBudgets = Array.isArray(budgetsWan) && budgetsWan.length > 0
    ? budgetsWan
    : [1, 2, 3, 4, 5].map(step => Math.round((unitCost * step) / 10) * 10)

  const sortedBudgets = [...new Set(rawBudgets.map(v => Math.round(Number(v))).filter(v => Number.isFinite(v) && v > 0))]
    .sort((a, b) => a - b)

  let prevCov = null
  const points = sortedBudgets.map((budget, idx) => {
    const canKeepAnchor = isAnchored && anchorCostWan !== null && budget + 1e-6 >= anchorCostWan
    // 锚定模式下低于当前方案成本的预算档无法落地该方案，保持基线而不切回自由寻优，确保预算曲线严格单调不降
    const belowAnchor = isAnchored && !canKeepAnchor
    const res = solveSensitivityGreedy({
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      candidates,
      zoneGridIds,
      maxStations: belowAnchor ? 0 : maxStations,
      thresholdMinutes,
      maxBudgetWan: budget,
      defaultCapexWan,
      anchoredCandidateIds: canKeepAnchor ? anchorIds : [],
    })
    const baseline = res.baselineCoveragePct ?? 0
    const curCov = res.finalCoveragePct ?? baseline
    const delta = idx === 0
      ? roundTo(curCov - baseline, 1)
      : roundTo(curCov - (prevCov ?? baseline), 1)
    prevCov = curCov
    const cumGain = roundTo(curCov - baseline, 1)
    return {
      budgetWan: budget,
      label: `${budget}万`,
      selectedCount: res.selectedCount,
      actualCapexWan: res.totalCapexWan,
      coveragePct: res.finalCoveragePct,
      marginalGainPct: delta ?? 0,
      cumulativeGainPct: cumGain,
      blindClearedCount: res.blindClearedCount,
      gainPer100Wan: res.totalCapexWan > 0 ? roundTo((cumGain / res.totalCapexWan) * 100, 2) : null,
      selectedSiteName: canKeepAnchor
        ? `含当前 · 共${res.selectedCount}站`
        : (belowAnchor ? '预算低于当前方案' : (res.selectedCount > 0 ? `可建 ${res.selectedCount} 站` : '预算不足')),
      isBelowAnchor: belowAnchor,
      isCurrent: Boolean(canKeepAnchor && anchorCostWan !== null && Math.abs(budget - anchorCostWan) <= unitCost * 0.55),
      isKnee: false,
    }
  })

  const bestEff = [...points]
    .filter(p => p.selectedCount > 0 && p.gainPer100Wan !== null)
    .sort((a, b) => (b.gainPer100Wan ?? 0) - (a.gainPer100Wan ?? 0) || a.budgetWan - b.budgetWan)[0] || null
  if (bestEff) bestEff.isKnee = true

  const insightText = bestEff
    ? (isAnchored
      ? `锚定「${targetLabel}」（约 ${anchorCostWan} 万）：预算设在 ${bestEff.budgetWan} 万（落地 ${bestEff.selectedCount} 站，实耗 ${bestEff.actualCapexWan} 万）时资金效率最高，每百万元拉动覆盖 +${bestEff.gainPer100Wan} 个百分点。`
      : `预算设为 ${bestEff.budgetWan} 万元（可建 ${bestEff.selectedCount} 站，实耗 ${bestEff.actualCapexWan} 万）时资金效率最高，每百万元拉动需求覆盖 +${bestEff.gainPer100Wan} 个百分点。`)
    : '当前预算梯度内暂无可落地的有效补盲方案。'

  return {
    dimension: 'budget',
    mode: isAnchored ? 'anchored' : 'global',
    targetLabel,
    anchorCostWan,
    thresholdMinutes,
    bestEffPoint: bestEff,
    insightText,
    points,
  }
}

/**
 * 方案库多方案横向对比模型（2–3 个已存方案并排对照，严格区分 null 缺失与 0）。
 */
export function buildSavedPlansComparison(plans = [], regionLabelMap = {}) {
  const normalizedPlans = (Array.isArray(plans) ? plans : []).slice(0, 3).map(plan => {
    const snap = plan?.snapshot && typeof plan.snapshot === 'object' ? plan.snapshot : {}
    const metrics = snap.metrics && typeof snap.metrics === 'object' ? snap.metrics : {}
    const candidates = Array.isArray(snap.candidates) && snap.candidates.length > 0
      ? snap.candidates
      : (Array.isArray(snap.presetSites) ? snap.presetSites : [])
    const selectedIds = Array.isArray(plan?.selected_candidate_ids) ? plan.selected_candidate_ids : []

    const afterCovPct = toFiniteOrNull(metrics.afterCoveragePct)
      ?? (toFiniteOrNull(plan?.coverage_rate) !== null ? roundTo(Number(plan.coverage_rate) * 100, 1) : null)
    const baselineCovPct = toFiniteOrNull(metrics.baselineCoveragePct)
    const addedCovPct = toFiniteOrNull(metrics.addedCoveragePct)
      ?? (afterCovPct !== null && baselineCovPct !== null ? roundTo(afterCovPct - baselineCovPct, 1) : null)

    const kvaValues = candidates.map(c => toFiniteOrNull(c?.stationConfig?.transformerKva))
    const allKvaKnown = candidates.length > 0 && kvaValues.every(v => v !== null)
    const estimatedTransformer = toFiniteOrNull(metrics.totalTransformerKva)
      ?? (allKvaKnown ? kvaValues.reduce((sum, v) => sum + v, 0) : null)

    const totalCapexWan = toFiniteOrNull(metrics.totalCapexWan)
    const gainedDemand = toFiniteOrNull(metrics.gainedDemand)
      ?? (
        toFiniteOrNull(snap.coverage?.demand?.after) !== null
        && toFiniteOrNull(snap.coverage?.demand?.before) !== null
          ? Math.max(0, snap.coverage.demand.after - snap.coverage.demand.before)
          : null
      )
    const gapPer10kWan = toFiniteOrNull(metrics.gapPer10kWan)
      ?? (gainedDemand !== null && totalCapexWan !== null && totalCapexWan > 0
        ? roundTo(gainedDemand / totalCapexWan, 3)
        : null)

    return {
      id: plan.id,
      snapshot: snap,
      name: plan.name || `方案 #${plan.id}`,
      region: plan.region || '',
      regionLabel: regionLabelMap[plan.region] || plan.region || '未标注地区',
      scenario: plan.scenario || '',
      thresholdMinutes: toFiniteOrNull(plan.threshold_minutes),
      stationCount: selectedIds.length || candidates.length,
      baselineCoveragePct: baselineCovPct,
      afterCoveragePct: afterCovPct,
      addedCoveragePct: addedCovPct,
      blindClearedCount: toFiniteOrNull(metrics.blindClearedCount),
      totalCapexWan,
      gapPer10kWan,
      totalTransformerKva: estimatedTransformer,
      paybackYears: toFiniteOrNull(metrics.paybackYears),
      optimalityGapRatePct: toFiniteOrNull(metrics.optimalityGapRatePct),
      isGreedyOptimal: typeof metrics.isGreedyOptimal === 'boolean' ? metrics.isGreedyOptimal : null,
      giniDelta: toFiniteOrNull(metrics.giniDelta),
      note: plan.note || '',
    }
  })

  const rowSpecs = [
    { key: 'regionLabel', label: '所属研究区', format: v => v || '—', prefer: null },
    { key: 'stationCount', label: '拟新增站数', format: v => (v !== null ? `${v} 站` : '—'), prefer: null },
    { key: 'thresholdMinutes', label: '车程阈值', format: v => (v !== null ? `${v} 分钟` : '—'), prefer: null },
    { key: 'afterCoveragePct', label: '建后覆盖率', format: v => (v !== null ? `${v.toFixed(1)}%` : '—'), prefer: 'max' },
    { key: 'addedCoveragePct', label: '覆盖净增益', format: v => (v !== null ? `+${v.toFixed(1)} 个百分点` : '—'), prefer: 'max' },
    { key: 'blindClearedCount', label: '盲区清零网格', format: v => (v !== null ? `${Math.round(v)} 格` : '—'), prefer: 'max' },
    { key: 'totalCapexWan', label: '估算总投资', format: v => (v !== null ? `${v.toFixed(1)} 万元` : '—'), prefer: 'min' },
    { key: 'gapPer10kWan', label: '每万元消减缺口量（辅助）', format: v => (v !== null ? `${v.toFixed(2)} 辆/万` : '待核'), prefer: null },
    { key: 'totalTransformerKva', label: '新增配变负荷', format: v => (v !== null ? `${Math.round(v)} kVA` : '—'), prefer: 'min' },
    { key: 'paybackYears', label: '静态回本周期', format: v => (v !== null ? `${v.toFixed(1)} 年` : '—'), prefer: 'min' },
    {
      key: 'optimalityGapRatePct',
      label: '精确最优 Gap',
      format: (v, p) => {
        if (p.isGreedyOptimal === true) return '0.0%（全局最优）'
        return v !== null ? `${v.toFixed(2)}%` : '—'
      },
      prefer: 'min',
    },
  ]

  const rows = rowSpecs.map(spec => {
    const validNums = normalizedPlans
      .map(p => {
        const rawVal = toFiniteOrNull(p[spec.key])
        // 全局最优方案即便未显式存储 optimalityGapRatePct，比较口径也应视为 0
        const compareVal = spec.key === 'optimalityGapRatePct' && rawVal === null && p.isGreedyOptimal === true
          ? 0
          : rawVal
        return { id: p.id, val: compareVal }
      })
      .filter(item => item.val !== null)

    const bestIds = new Set()
    const isCoverage = ['afterCoveragePct', 'addedCoveragePct', 'blindClearedCount'].includes(spec.key)
    const note = isCoverage ? coverageComparisonNote(
      normalizedPlans.filter(p => Number.isFinite(p[spec.key])), spec.key === 'blindClearedCount',
    ) : ''
    if (!note && spec.prefer && validNums.length >= 2) {
      const targetVal = spec.prefer === 'max'
        ? Math.max(...validNums.map(item => item.val))
        : Math.min(...validNums.map(item => item.val))
      for (const item of validNums) {
        if (Math.abs(item.val - targetVal) < 1e-6) bestIds.add(item.id)
      }
    }

    return {
      key: spec.key,
      label: note ? `${spec.label}（${note}）` : spec.label,
      cells: normalizedPlans.map(plan => ({
        planId: plan.id,
        raw: plan[spec.key],
        text: spec.key === 'afterCoveragePct' && plan.afterCoveragePct !== null
          ? `${coverageLabel(plan.snapshot.coverage?.basis)} ${spec.format(plan.afterCoveragePct)}`
          : spec.format(plan[spec.key], plan),
        isBest: bestIds.has(plan.id),
      })),
    }
  })

  return {
    plans: normalizedPlans,
    rows,
  }
}
