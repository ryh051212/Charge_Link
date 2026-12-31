// 方案 1C：全时段 8 情景双通道 E2SFCA 预聚合与双口径对照纯计算模块（与前端单一真源严格同口径）。
// - 路径 B（per_scenario，默认真源）：逐情景运行双通道 E2SFCA，再按权重聚合缺口/保障率/分型；
// - 路径 A（pre_aggregate，敏感性对照）：先聚合 8 情景需求、站容量与车程，再跑 1 次双通道 E2SFCA；
// - 量化琴生不等式偏差（Jensen Bias）、随机规划解价值（VSS）与高峰情景最大相对遗憾（p-Robustness）；
// - 严守 null ≠ 0：缺失情景从分母剔除并显式列出 missing_scenarios，绝不填 0。

import fs from 'node:fs'
import { SCENARIO_DEFINITIONS } from './road-speed-model.mjs'
import { resolveRegionAssetFile, loadRegionsRegistry } from './source-paths.mjs'
import {
  computeTravelSecondsFromSnap,
  getSiteSelectionRouter,
  isStationAvailableAtScenario,
  MAX_EXPLORE_SEC,
  runReverseNodeCosts,
  snapMetricPoint,
  toMeters,
} from './site-selection-router.mjs'
import { generateWeiduHexGrid } from '../../frontend/src/features/map/models/hexGrid.js'
import { spatialIndexPointsToHexGrid, buildGridDemandSnapshot } from '../../frontend/src/features/map/models/gridDemand.js'
import { summarizeServiceStations } from '../../frontend/src/features/service/models/serviceMap.js'
import { computeDistrictServiceCapacity } from '../../frontend/src/features/service/models/serviceCapacity.js'
import {
  classifyCompositeFiveG,
  computeDualChannelTwoStepAccess,
  DEFAULT_ACCESS_THRESHOLD_MIN,
  DEFAULT_HIGH_DEMAND_PERCENTILE,
  e2sfcaWeight,
} from '../../frontend/src/features/service/models/twoStepAccess.js'
import {
  computeCandidateServiceCapacity,
  computeStationConfigMetrics,
} from '../../frontend/src/features/sites/models/siteSelection.js'

export const STANDARD_SCENARIO_WEIGHTS = Object.freeze({
  weekday_early_morning: 5 / 28,
  weekday_morning: 5 / 28,
  weekday_afternoon: 5 / 28,
  weekday_night: 5 / 28,
  weekend_early_morning: 2 / 28,
  weekend_morning: 2 / 28,
  weekend_afternoon: 2 / 28,
  weekend_night: 2 / 28,
})

export const PEAK_SCENARIO_WEIGHTS = Object.freeze({
  weekday_early_morning: 0,
  weekday_morning: 0.25,
  weekday_afternoon: 0.35,
  weekday_night: 0.20,
  weekend_early_morning: 0,
  weekend_morning: 0.05,
  weekend_afternoon: 0.10,
  weekend_night: 0.05,
})

export const PEAK_SCENARIO_KEYS = Object.freeze([
  'weekday_morning',
  'weekday_afternoon',
  'weekday_night',
  'weekend_afternoon',
])

const VALID_STATS = new Set(['weighted_mean', 'p90', 'max'])

function roundTo(value, digits = 4) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

// 衰减权重统一复用 twoStepAccess.js 的截断高斯函数（单一真源，避免跨端口径漂移）

function percentileValue(sortedVals, p) {
  if (!sortedVals.length) return 0
  const idx = Math.max(0, Math.min(sortedVals.length - 1, Math.floor((sortedVals.length - 1) * p)))
  return sortedVals[idx]
}

function aggregateWeightedStat(entries, stat = 'weighted_mean') {
  // entries: [{ value, weight }]
  const valid = entries.filter(e => typeof e.value === 'number' && Number.isFinite(e.value) && e.weight > 0)
  if (!valid.length) return null
  if (stat === 'max') {
    return valid.reduce((m, e) => (e.value > m ? e.value : m), -Infinity)
  }
  if (stat === 'p90') {
    const sorted = [...valid].sort((a, b) => a.value - b.value)
    const totalW = sorted.reduce((s, e) => s + e.weight, 0)
    let cum = 0
    for (const e of sorted) {
      cum += e.weight / totalW
      if (cum >= 0.9 - 1e-9) return e.value
    }
    return sorted[sorted.length - 1].value
  }
  const totalW = valid.reduce((s, e) => s + e.weight, 0)
  return valid.reduce((s, e) => s + e.value * e.weight, 0) / totalW
}

function classifySingleChannel(demand, hasReach, sat, p75) {
  if (demand === null || !Number.isFinite(demand)) return 'G0'
  const isHigh = demand > 0 && demand >= p75
  if (!hasReach) return isHigh ? 'G1' : 'G3'
  if (isHigh) return sat < 0.6 ? 'G2' : 'G4'
  return 'G5'
}

function evalSubsetOnGapMaps(subsetIds, gapDcMap, gapAcMap, candTravelById, candCapById, threshold = 10, decayMode = 'gaussian') {
  const remDc = new Map(gapDcMap)
  const remAc = new Map(gapAcMap)
  let gain = 0
  for (const cid of subsetIds) {
    const cap = candCapById[cid]
    if (!cap) continue
    const tMap = candTravelById[cid] || {}
    for (const [remMap, capVal] of [[remDc, cap.dc], [remAc, cap.ac]]) {
      if (!(capVal > 0)) continue
      let effTotal = 0
      const entries = []
      for (const [gid, gap] of remMap.entries()) {
        const w = e2sfcaWeight(tMap[gid], { thresholdMinutes: threshold, decayMode })
        if (w > 0 && gap > 1e-9) {
          const eff = gap * w
          entries.push({ gid, gap, eff })
          effTotal += eff
        }
      }
      if (effTotal > 1e-9) {
        const ratio = Math.min(1, capVal / effTotal)
        for (const e of entries) {
          const reduced = Math.min(e.gap, e.eff * ratio)
          remMap.set(e.gid, e.gap - reduced)
          gain += reduced
        }
      }
    }
  }
  return gain
}

function greedyPickIds(candidateIds, k, scoreFn) {
  const chosen = []
  const remaining = new Set(candidateIds)
  for (let round = 0; round < k; round += 1) {
    let bestId = null
    let bestGain = -1
    const base = chosen.length ? scoreFn(chosen) : 0
    for (const cid of remaining) {
      const gain = scoreFn([...chosen, cid]) - base
      if (gain > bestGain + 1e-9 || (Math.abs(gain - bestGain) <= 1e-9 && bestId && cid < bestId)) {
        bestGain = gain
        bestId = cid
      }
    }
    if (!bestId || bestGain <= 1e-9) break
    chosen.push(bestId)
    remaining.delete(bestId)
  }
  return chosen
}

function jaccardIds(a, b) {
  const sa = new Set(a)
  const sb = new Set(b)
  const inter = [...sa].filter(x => sb.has(x)).length
  const union = new Set([...sa, ...sb]).size
  return union > 0 ? roundTo(inter / union, 4) : 1
}

function combinations(arr, k) {
  const out = []
  function rec(start, cur) {
    if (cur.length === k) {
      out.push([...cur])
      return
    }
    for (let i = start; i <= arr.length - (k - cur.length); i += 1) {
      cur.push(arr[i])
      rec(i + 1, cur)
      cur.pop()
    }
  }
  if (k > 0 && k <= arr.length) rec(0, [])
  return out
}

/**
 * 纯函数双口径多情景 E2SFCA 聚合器（无磁盘 I/O，可直接用于手算单测与生产推理）：
 * - scenarioInputsByKey: { [scenarioKey]: { grids: Map|Object, stations: Array, stationMinutesByGrid: Object } }
 * - expectedScenarioKeys: 预期情景全集（默认 8 情景，手算样例可传 2 情景）
 */
export function computeAllPeriodBaselineFromInputs({
  gridIds = [],
  scenarioInputsByKey = {},
  expectedScenarioKeys = SCENARIO_DEFINITIONS.map(s => s.key),
  scenarioWeights = STANDARD_SCENARIO_WEIGHTS,
  weightProfile = 'standard',
  stat = 'weighted_mean',
  thresholdMinutes = DEFAULT_ACCESS_THRESHOLD_MIN,
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  candidateIds = [],
  candidateTravelByScenario = {},
  candidateCapById = null,
  pThreshold = 0.10,
  decayMode = 'gaussian',
} = {}) {
  const safeStat = VALID_STATS.has(stat) ? stat : 'weighted_mean'
  const safeThreshold = Number.isFinite(Number(thresholdMinutes)) && Number(thresholdMinutes) > 0
    ? Number(thresholdMinutes)
    : DEFAULT_ACCESS_THRESHOLD_MIN
  const safeP = Number.isFinite(Number(pThreshold)) && Number(pThreshold) >= 0 && Number(pThreshold) <= 1
    ? Number(pThreshold)
    : 0.10

  const activeScenarioKeys = []
  const missingScenarios = []
  let rawWeightSum = 0

  for (const key of expectedScenarioKeys) {
    const rawW = Number(scenarioWeights?.[key] ?? 0)
    if (rawW <= 0) continue
    const input = scenarioInputsByKey?.[key]
    const hasInput = Boolean(
      input
      && input.grids
      && Array.isArray(input.stations)
      && input.stationMinutesByGrid
      && typeof input.stationMinutesByGrid === 'object',
    )
    if (!hasInput) {
      missingScenarios.push(key)
      continue
    }
    activeScenarioKeys.push(key)
    rawWeightSum += rawW
  }

  const normalizedWeights = {}
  for (const key of activeScenarioKeys) {
    normalizedWeights[key] = rawWeightSum > 0 ? Number(scenarioWeights[key]) / rawWeightSum : 0
  }

  const allGridIds = gridIds.length > 0
    ? [...new Set(gridIds.map(String))]
    : [...new Set(activeScenarioKeys.flatMap(k => {
        const g = scenarioInputsByKey[k].grids
        return g instanceof Map ? [...g.keys()].map(String) : Object.keys(g || {})
      }))]

  // 1. 逐情景运行双通道 E2SFCA（路径 B 原始逐情景结果）
  const perScenarioAccess = {}
  let allScenariosConserved = true
  for (const sc of activeScenarioKeys) {
    const input = scenarioInputsByKey[sc]
    const acc = computeDualChannelTwoStepAccess({
      grids: input.grids,
      stations: input.stations,
      stationMinutesByGrid: input.stationMinutesByGrid,
      thresholdMinutes: safeThreshold,
      decayMode,
      highDemandPercentile,
      channel: 'combined',
    })
    perScenarioAccess[sc] = acc
    if (!acc.summary?.conserved) allScenariosConserved = false
  }

  // 2. 路径 B（per_scenario）：逐情景 E2SFCA 后按权重与统计口径聚合
  const pathBGrids = {}
  const posTotB = []
  const posDcB = []
  const posAcB = []

  const getGridFromInput = (grids, gid) => (grids instanceof Map ? grids.get(gid) : grids?.[gid]) || null

  for (const gid of allGridIds) {
    const validEntries = []
    let blindScCount = 0
    let gapScCount = 0
    let worstSc = null
    let worstSat = 2
    let anyReachDc = false
    let anyReachAc = false
    let anyReach = false
    let minTravel = Infinity
    const reachAccByStation = new Map()

    for (const sc of activeScenarioKeys) {
      const g = perScenarioAccess[sc]?.gridById?.get(gid)
      if (!g || g.gClass === 'G0' || g.demandVehicles === null) continue
      const w = normalizedWeights[sc]
      validEntries.push({ sc, w, g })
      if (g.isBlind) blindScCount += 1
      if ((g.gapVehicles ?? 0) > 1e-6) gapScCount += 1
      if (g.hasReachableDc) anyReachDc = true
      if (g.hasReachableAc) anyReachAc = true
      if (g.hasReachableStation) anyReach = true
      if (typeof g.minTravelMinutes === 'number' && g.minTravelMinutes < minTravel) {
        minTravel = g.minTravelMinutes
      }
      if (typeof g.satisfaction === 'number' && g.satisfaction < worstSat) {
        worstSat = g.satisfaction
        worstSc = sc
      }
      for (const st of g.reachableStations || []) {
        const sid = String(st.stationId)
        const cur = reachAccByStation.get(sid) || { wSum: 0, minSum: 0, ratioSum: 0, wWeightSum: 0, count: 0 }
        cur.wSum += w
        cur.minSum += w * (st.travelMinutes ?? 0)
        cur.ratioSum += w * (st.supplyRatio ?? 0)
        cur.wWeightSum += w * (st.weight ?? 0)
        cur.count += 1
        reachAccByStation.set(sid, cur)
      }
    }

    if (!validEntries.length) {
      pathBGrids[gid] = {
        gridId: gid,
        gClass: 'G0',
        gSubLabel: '数据待核',
        demandVehicles: null,
        dcDemandVehicles: null,
        acDemandVehicles: null,
        servedVehicles: null,
        gapVehicles: null,
        gapDc: null,
        gapAc: null,
        satisfaction: null,
        isBlind: null,
        isDcBlind: null,
        isAcBlind: null,
        hasReachableStation: false,
        hasReachableDc: false,
        hasReachableAc: false,
        reachableStationCount: 0,
        reachableStations: [],
        minTravelMinutes: null,
        blindScenarioCount: 0,
        gapScenarioCount: 0,
        worstScenario: null,
        worstSatisfaction: null,
      }
      continue
    }

    const demand = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.demandVehicles, weight: e.w })), safeStat)
    const dcDem = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.dcDemandVehicles ?? 0, weight: e.w })), safeStat)
    const acDem = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.acDemandVehicles ?? 0, weight: e.w })), safeStat)
    const gapTot = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.gapVehicles ?? 0, weight: e.w })), safeStat)
    const gapDc = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.gapDc ?? 0, weight: e.w })), safeStat)
    const gapAc = aggregateWeightedStat(validEntries.map(e => ({ value: e.g.gapAc ?? 0, weight: e.w })), safeStat)
    const servedTot = Math.max(0, demand - gapTot)
    const satTot = demand > 1e-9 ? Math.max(0, Math.min(1, 1 - gapTot / demand)) : 1
    const satDc = dcDem > 1e-9 ? Math.max(0, Math.min(1, 1 - gapDc / dcDem)) : 1
    const satAc = acDem > 1e-9 ? Math.max(0, Math.min(1, 1 - gapAc / acDem)) : 1

    if (demand > 0) posTotB.push(demand)
    if (dcDem > 0) posDcB.push(dcDem)
    if (acDem > 0) posAcB.push(acDem)

    const reachableStations = [...reachAccByStation.entries()]
      .map(([stationId, acc]) => ({
        stationId,
        travelMinutes: roundTo(acc.minSum / acc.wSum, 2),
        weight: roundTo(acc.wWeightSum / acc.wSum, 3),
        supplyRatio: roundTo(acc.ratioSum / acc.wSum, 4),
        reachableScenarioCount: acc.count,
      }))
      .sort((a, b) => (a.travelMinutes ?? 999) - (b.travelMinutes ?? 999) || a.stationId.localeCompare(b.stationId))

    pathBGrids[gid] = {
      gridId: gid,
      demandVehicles: roundTo(demand, 6),
      dcDemandVehicles: roundTo(dcDem, 6),
      acDemandVehicles: roundTo(acDem, 6),
      servedVehicles: roundTo(servedTot, 6),
      gapVehicles: roundTo(gapTot, 6),
      gapDc: roundTo(gapDc, 6),
      gapAc: roundTo(gapAc, 6),
      satisfaction: roundTo(satTot, 6),
      satDc: roundTo(satDc, 6),
      satAc: roundTo(satAc, 6),
      hasReachableStation: anyReach,
      hasReachableDc: anyReachDc,
      hasReachableAc: anyReachAc,
      isDcBlind: !anyReachDc,
      isAcBlind: !anyReachAc,
      isBlind: !anyReach,
      reachableStationCount: reachableStations.length,
      reachableStations,
      minTravelMinutes: Number.isFinite(minTravel) ? roundTo(minTravel, 2) : null,
      blindScenarioCount: blindScCount,
      gapScenarioCount: gapScCount,
      worstScenario: worstSc,
      worstSatisfaction: worstSat <= 1 ? roundTo(worstSat, 4) : null,
    }
  }

  posTotB.sort((a, b) => a - b)
  posDcB.sort((a, b) => a - b)
  posAcB.sort((a, b) => a - b)
  const p75TotB = percentileValue(posTotB, highDemandPercentile)
  const p75DcB = percentileValue(posDcB, highDemandPercentile)
  const p75AcB = percentileValue(posAcB, highDemandPercentile)

  const gCountsB = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G0: 0 }
  let totalDemB = 0
  let totalServedB = 0
  let totalGapB = 0
  let blindGapB = 0
  let capGapB = 0
  let validGridCountB = 0

  for (const g of Object.values(pathBGrids)) {
    if (g.gClass === 'G0' || g.demandVehicles === null) {
      gCountsB.G0 += 1
      continue
    }
    const dcG = {
      gClass: classifySingleChannel(g.dcDemandVehicles, g.hasReachableDc, g.satDc, p75DcB),
      hasReachableStation: g.hasReachableDc,
      demandVehicles: g.dcDemandVehicles,
      servedVehicles: Math.max(0, g.dcDemandVehicles - g.gapDc),
      gapVehicles: g.gapDc,
      satisfaction: g.satDc,
    }
    const acG = {
      gClass: classifySingleChannel(g.acDemandVehicles, g.hasReachableAc, g.satAc, p75AcB),
      hasReachableStation: g.hasReachableAc,
      demandVehicles: g.acDemandVehicles,
      servedVehicles: Math.max(0, g.acDemandVehicles - g.gapAc),
      gapVehicles: g.gapAc,
      satisfaction: g.satAc,
    }
    const comp = classifyCompositeFiveG({
      totalDemand: g.demandVehicles,
      dcGrid: dcG,
      acGrid: acG,
      highDemandThreshold: p75TotB,
    })
    g.gClass = comp.gClass
    g.gClassDc = dcG.gClass
    g.gClassAc = acG.gClass
    g.gSubLabel = comp.subLabel
    g.shortfallTag = comp.shortfallTag || ''
    g.recommendedStationType = comp.recommendedStationType
    const bGap = (g.isDcBlind ? g.gapDc : 0) + (g.isAcBlind ? g.gapAc : 0)
    const cGap = Math.max(0, g.gapVehicles - bGap)
    g.blindGapVehicles = roundTo(bGap, 6)
    g.capacityGapVehicles = roundTo(cGap, 6)
    g.isBlind = !g.hasReachableStation || (bGap > 1e-9 && cGap <= 1e-9)

    gCountsB[g.gClass] += 1
    validGridCountB += 1
    totalDemB += g.demandVehicles
    totalServedB += g.servedVehicles
    totalGapB += g.gapVehicles
    blindGapB += bGap
    capGapB += cGap
  }

  // 3. 路径 A（pre_aggregate）：先聚合 8 情景输入（需求、站容量、车程）再单次双通道 E2SFCA
  const aggGridsA = new Map()
  for (const gid of allGridIds) {
    const entriesTot = []
    const entriesDc = []
    const entriesAc = []
    for (const sc of activeScenarioKeys) {
      const d = getGridFromInput(scenarioInputsByKey[sc].grids, gid)
      const tot = d?.estimatedChargingVehicles ?? d?.demandVehicles
      if (typeof tot === 'number' && Number.isFinite(tot)) {
        const w = normalizedWeights[sc]
        entriesTot.push({ value: tot, weight: w })
        entriesDc.push({ value: d?.dcDemandVehicles ?? tot * 0.6, weight: w })
        entriesAc.push({ value: d?.acDemandVehicles ?? tot * 0.4, weight: w })
      }
    }
    if (!entriesTot.length) {
      aggGridsA.set(gid, { estimatedChargingVehicles: null, dcDemandVehicles: null, acDemandVehicles: null })
    } else {
      const tot = aggregateWeightedStat(entriesTot, safeStat)
      const dc = aggregateWeightedStat(entriesDc, safeStat)
      const ac = aggregateWeightedStat(entriesAc, safeStat)
      aggGridsA.set(gid, { estimatedChargingVehicles: tot, dcDemandVehicles: dc, acDemandVehicles: ac })
    }
  }

  const allStationIds = new Set()
  for (const sc of activeScenarioKeys) {
    for (const st of scenarioInputsByKey[sc].stations || []) {
      const sid = st?.stationId ?? st?.id
      if (sid != null) allStationIds.add(String(sid))
    }
  }
  const aggStationsA = []
  const stationSummary = {}
  const PERIOD_KEYS = ['early_morning', 'morning', 'afternoon', 'night']
  const perPeriodStationSummary = {}

  for (const sid of allStationIds) {
    let capSum = 0
    let dcCapSum = 0
    let acCapSum = 0
    let maxCapSum = 0
    let dcMaxCapSum = 0
    let acMaxCapSum = 0
    let allocSum = 0
    let dcAllocSum = 0
    let acAllocSum = 0
    let rWeightSum = 0
    let rWeightedE2sfcaSum = 0
    let anyKnown = false
    let anyMaxCap = false
    let anyAlloc = false
    let wKnown = 0

    const periodAcc = Object.fromEntries(PERIOD_KEYS.map(p => [p, {
      capSum: 0, maxCapSum: 0, allocSum: 0, wCap: 0, wAlloc: 0,
    }]))

    for (const sc of activeScenarioKeys) {
      const w = normalizedWeights[sc]
      const stInput = (scenarioInputsByKey[sc].stations || []).find(s => String(s?.stationId ?? s?.id) === sid)
      const stAcc = perScenarioAccess[sc]?.stationById?.get(sid)
      const periodKey = PERIOD_KEYS.find(p => sc.endsWith(`_${p}`)) || null
      if (stInput && stInput.capacityVehicles !== null && Number.isFinite(stInput.capacityVehicles)) {
        anyKnown = true
        wKnown += w
        capSum += w * stInput.capacityVehicles
        dcCapSum += w * (stInput.dcCapacityVehicles ?? 0)
        acCapSum += w * (stInput.acCapacityVehicles ?? 0)
        if (periodKey) {
          periodAcc[periodKey].capSum += w * stInput.capacityVehicles
          periodAcc[periodKey].wCap += w
        }
      }
      if (stInput && stInput.maxCapacityVehicles !== null && Number.isFinite(stInput.maxCapacityVehicles)) {
        anyMaxCap = true
        maxCapSum += w * stInput.maxCapacityVehicles
        dcMaxCapSum += w * (stInput.dcMaxCapacityVehicles ?? 0)
        acMaxCapSum += w * (stInput.acMaxCapacityVehicles ?? 0)
        if (periodKey) {
          periodAcc[periodKey].maxCapSum += w * stInput.maxCapacityVehicles
        }
      }
      if (stAcc && stAcc.allocatedVehicles !== null && Number.isFinite(stAcc.allocatedVehicles)) {
        anyAlloc = true
        allocSum += w * stAcc.allocatedVehicles
        dcAllocSum += w * (stAcc.dcAllocatedVehicles ?? 0)
        acAllocSum += w * (stAcc.acAllocatedVehicles ?? 0)
        if (periodKey) {
          periodAcc[periodKey].allocSum += w * stAcc.allocatedVehicles
          periodAcc[periodKey].wAlloc += w
        }
      }
      if (stAcc && typeof stAcc.supplyRatio === 'number' && Number.isFinite(stAcc.supplyRatio)) {
        rWeightSum += w
        rWeightedE2sfcaSum += w * stAcc.supplyRatio
      }
    }

    const cap = anyKnown ? capSum : null
    const dcCap = anyKnown ? dcCapSum : null
    const acCap = anyKnown ? acCapSum : null
    const maxCap = anyMaxCap ? maxCapSum : null
    const dcMaxCap = anyMaxCap ? dcMaxCapSum : null
    const acMaxCap = anyMaxCap ? acMaxCapSum : null
    aggStationsA.push({ stationId: sid, capacityVehicles: cap, dcCapacityVehicles: dcCap, acCapacityVehicles: acCap })

    const loadPct = cap && cap > 1e-9 && anyAlloc ? (allocSum / cap) * 100 : null
    const dcLoadPct = dcCap && dcCap > 1e-9 && anyAlloc ? (dcAllocSum / dcCap) * 100 : null
    const acLoadPct = acCap && acCap > 1e-9 && anyAlloc ? (acAllocSum / acCap) * 100 : null
    const physLoadPct = maxCap && maxCap > 1e-9 && anyAlloc ? (allocSum / maxCap) * 100 : null
    const huffSupplyRatio = cap && cap > 1e-9 && anyAlloc
      ? roundTo(Math.min(1, cap / Math.max(allocSum, 1e-9)), 4)
      : (cap > 0 ? 1 : null)
    const weightedSupplyRatioE2sfca = rWeightSum > 0 ? roundTo(rWeightedE2sfcaSum / rWeightSum, 4) : null

    const periodSummary = {}
    for (const p of PERIOD_KEYS) {
      const pa = periodAcc[p]
      const pCap = pa.wCap > 0 ? pa.capSum / pa.wCap : null
      const pMaxCap = pa.wCap > 0 && anyMaxCap ? pa.maxCapSum / pa.wCap : null
      const pAlloc = pa.wAlloc > 0 ? pa.allocSum / pa.wAlloc : null
      periodSummary[p] = {
        capacityVehicles: pCap !== null ? roundTo(pCap, 4) : null,
        maxCapacityVehicles: pMaxCap !== null ? roundTo(pMaxCap, 4) : null,
        allocatedVehicles: pAlloc !== null ? roundTo(pAlloc, 4) : null,
        loadPct: pCap && pCap > 1e-9 && pAlloc !== null ? roundTo((pAlloc / pCap) * 100, 2) : null,
        physLoadPct: pMaxCap && pMaxCap > 1e-9 && pAlloc !== null ? roundTo((pAlloc / pMaxCap) * 100, 2) : null,
      }
    }
    perPeriodStationSummary[sid] = periodSummary

    stationSummary[sid] = {
      stationId: sid,
      capacityVehicles: cap !== null ? roundTo(cap, 4) : null,
      dcCapacityVehicles: dcCap !== null ? roundTo(dcCap, 4) : null,
      acCapacityVehicles: acCap !== null ? roundTo(acCap, 4) : null,
      maxCapacityVehicles: maxCap !== null ? roundTo(maxCap, 4) : null,
      dcMaxCapacityVehicles: dcMaxCap !== null ? roundTo(dcMaxCap, 4) : null,
      acMaxCapacityVehicles: acMaxCap !== null ? roundTo(acMaxCap, 4) : null,
      allocatedVehicles: anyAlloc ? roundTo(allocSum, 4) : null,
      dcAllocatedVehicles: anyAlloc ? roundTo(dcAllocSum, 4) : null,
      acAllocatedVehicles: anyAlloc ? roundTo(acAllocSum, 4) : null,
      loadPct: loadPct !== null ? roundTo(loadPct, 2) : null,
      dcLoadPct: dcLoadPct !== null ? roundTo(dcLoadPct, 2) : null,
      acLoadPct: acLoadPct !== null ? roundTo(acLoadPct, 2) : null,
      physLoadPct: physLoadPct !== null ? roundTo(physLoadPct, 2) : null,
      // 保留 supplyRatio 以兼容旧调用方；新增显式字段区分分摊供给比与两步移动搜索供需比
      supplyRatio: huffSupplyRatio,
      huffSupplyRatio,
      weightedSupplyRatioE2sfca,
      periodSummary,
      validWeightShare: roundTo(wKnown, 4),
    }
  }

  const aggRoutesA = {}
  for (const gid of allGridIds) {
    const hasAnyRow = activeScenarioKeys.some(sc => Object.hasOwn(scenarioInputsByKey[sc].stationMinutesByGrid || {}, gid))
    if (!hasAnyRow) continue
    const sums = new Map()
    const wSums = new Map()
    for (const sc of activeScenarioKeys) {
      const row = scenarioInputsByKey[sc].stationMinutesByGrid?.[gid]
      if (!row) continue
      const w = normalizedWeights[sc]
      for (const [sid, m] of Object.entries(row)) {
        if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) continue
        sums.set(sid, (sums.get(sid) || 0) + w * m)
        wSums.set(sid, (wSums.get(sid) || 0) + w)
      }
    }
    const outRow = {}
    for (const [sid, sumVal] of sums.entries()) {
      const ws = wSums.get(sid)
      if (ws > 0) outRow[sid] = sumVal / ws
    }
    aggRoutesA[gid] = outRow
  }

  const pathAAccess = computeDualChannelTwoStepAccess({
    grids: aggGridsA,
    stations: aggStationsA,
    stationMinutesByGrid: aggRoutesA,
    thresholdMinutes: safeThreshold,
    decayMode,
    highDemandPercentile,
    channel: 'combined',
  })

  const pathAGrids = {}
  const flippedGrids = []
  let maxDiffVal = 0
  let maxDiffGrid = null

  for (const gid of allGridIds) {
    const gA = pathAAccess.gridById.get(gid)
    const gB = pathBGrids[gid]
    pathAGrids[gid] = gA ? {
      gridId: gid,
      gClass: gA.gClass,
      gSubLabel: gA.gSubLabel,
      demandVehicles: roundTo(gA.demandVehicles, 6),
      dcDemandVehicles: roundTo(gA.dcDemandVehicles, 6),
      acDemandVehicles: roundTo(gA.acDemandVehicles, 6),
      servedVehicles: roundTo(gA.servedVehicles, 6),
      gapVehicles: roundTo(gA.gapVehicles, 6),
      gapDc: roundTo(gA.gapDc, 6),
      gapAc: roundTo(gA.gapAc, 6),
      satisfaction: roundTo(gA.satisfaction, 6),
      isBlind: gA.isBlind,
      reachableStationCount: gA.reachableStationCount,
    } : null

    if (gA && gB && gA.gClass !== gB.gClass) {
      flippedGrids.push({
        gridId: gid,
        classA: gA.gClass,
        classB: gB.gClass,
        satA: gA.satisfaction != null ? roundTo(gA.satisfaction * 100, 1) : null,
        satB: gB.satisfaction != null ? roundTo(gB.satisfaction * 100, 1) : null,
        gapA: roundTo(gA.gapVehicles, 2),
        gapB: roundTo(gB.gapVehicles, 2),
      })
    }
    if (gA?.gapVehicles != null && gB?.gapVehicles != null) {
      const diff = gB.gapVehicles - gA.gapVehicles
      if (Math.abs(diff) > Math.abs(maxDiffVal)) {
        maxDiffVal = diff
        maxDiffGrid = gid
      }
    }
  }

  const totalGapA = pathAAccess.summary?.totalGapDemand ?? 0
  const jensenBias = {
    totalDemand: roundTo(totalDemB, 2),
    totalGapA: roundTo(totalGapA, 2),
    totalGapB: roundTo(totalGapB, 2),
    deltaGapBMinusA: roundTo(totalGapB - totalGapA, 2),
    deltaPctOfGapB: totalGapB > 1e-9 ? roundTo(((totalGapB - totalGapA) / totalGapB) * 100, 2) : 0,
    flippedGridCount: flippedGrids.length,
    flippedGrids: flippedGrids.slice(0, 20),
    maxGridDiff: maxDiffGrid ? { gridId: maxDiffGrid, gapBMinusA: roundTo(maxDiffVal, 2) } : null,
  }

  // 4. 候选站跨口径稳健性、VSS 与高峰 p-鲁棒（p <= 10%）对照
  const aggCandTravel = {}
  let candidateRobustness = null
  if (candidateIds.length > 0 && candidateCapById) {
    for (const cid of candidateIds) {
      const row = {}
      for (const gid of allGridIds) {
        let s = 0
        let ws = 0
        for (const sc of activeScenarioKeys) {
          const m = candidateTravelByScenario?.[sc]?.[cid]?.[gid]
          if (typeof m === 'number' && Number.isFinite(m) && m >= 0) {
            const w = normalizedWeights[sc]
            s += w * m
            ws += w
          }
        }
        if (ws > 0) row[gid] = roundTo(s / ws, 2)
      }
      aggCandTravel[cid] = row
    }

    const gapDcBySc = {}
    const gapAcBySc = {}
    for (const sc of activeScenarioKeys) {
      const dMap = new Map()
      const aMap = new Map()
      for (const [gid, g] of perScenarioAccess[sc].gridById.entries()) {
        if (g.gClass === 'G0') continue
        if ((g.gapDc ?? 0) > 1e-9) dMap.set(gid, g.gapDc)
        if ((g.gapAc ?? 0) > 1e-9) aMap.set(gid, g.gapAc)
      }
      gapDcBySc[sc] = dMap
      gapAcBySc[sc] = aMap
    }

    const gapDcA = new Map()
    const gapAcA = new Map()
    for (const [gid, g] of pathAAccess.gridById.entries()) {
      if (g.gClass === 'G0') continue
      if ((g.gapDc ?? 0) > 1e-9) gapDcA.set(gid, g.gapDc)
      if ((g.gapAc ?? 0) > 1e-9) gapAcA.set(gid, g.gapAc)
    }

    const scoreInScenario = (sub, sc) => evalSubsetOnGapMaps(
      sub,
      gapDcBySc[sc],
      gapAcBySc[sc],
      candidateTravelByScenario[sc] || {},
      candidateCapById,
      safeThreshold,
      decayMode,
    )
    const scoreA = sub => evalSubsetOnGapMaps(sub, gapDcA, gapAcA, aggCandTravel, candidateCapById, safeThreshold, decayMode)
    const scoreB = sub => activeScenarioKeys.reduce((sum, sc) => sum + normalizedWeights[sc] * scoreInScenario(sub, sc), 0)

    const rankA = [...candidateIds]
      .map(id => ({ id, gainA: scoreA([id]), gainB: scoreB([id]) }))
      .sort((a, b) => b.gainA - a.gainA || a.id.localeCompare(b.id))
    const rankB = [...candidateIds]
      .map(id => ({ id, gainB: scoreB([id]), gainA: scoreA([id]) }))
      .sort((a, b) => b.gainB - a.gainB || a.id.localeCompare(b.id))

    const top5A = rankA.slice(0, 5).map(x => x.id)
    const top5B = rankB.slice(0, 5).map(x => x.id)
    const top5SetA = new Set(top5A)
    const top5SetB = new Set(top5B)

    const peakActive = activeScenarioKeys.filter(k => PEAK_SCENARIO_KEYS.includes(k))
    const regretScope = peakActive.length > 0 ? peakActive : activeScenarioKeys
    const zStarSingleBySc = {}
    for (const sc of regretScope) {
      let best = 0
      for (const cid of candidateIds) {
        const v = scoreInScenario([cid], sc)
        if (v > best) best = v
      }
      zStarSingleBySc[sc] = best
    }

    const byCandidateId = {}
    rankB.forEach((item, idxB) => {
      const idxA = rankA.findIndex(x => x.id === item.id)
      const rankDelta = Math.abs(idxB - idxA)
      const gainDiffRatio = item.gainB > 1e-6 ? Math.abs(item.gainB - item.gainA) / item.gainB : 0
      const inBothTop5 = top5SetA.has(item.id) && top5SetB.has(item.id)
      let maxRegretPeak = 0
      for (const sc of regretScope) {
        const z = scoreInScenario([item.id], sc)
        const reg = zStarSingleBySc[sc] > 1e-9 ? (zStarSingleBySc[sc] - z) / zStarSingleBySc[sc] : 0
        if (reg > maxRegretPeak) maxRegretPeak = reg
      }
      const isRobust = inBothTop5 && rankDelta <= 1 && gainDiffRatio <= 0.25
      byCandidateId[item.id] = {
        candidateId: item.id,
        rankB: idxB + 1,
        rankA: idxA + 1,
        gainB: roundTo(item.gainB, 2),
        gainA: roundTo(item.gainA, 2),
        status: isRobust ? 'robust' : 'peak_sensitive',
        label: isRobust ? '跨口径稳健' : '高峰/拥堵敏感',
        maxRegretPeakPct: roundTo(maxRegretPeak * 100, 1),
        pRobustPass: maxRegretPeak <= safeP + 1e-9,
      }
    })

    // 计算 K=1, 2, 3 的贪心 VSS 及高峰最大相对遗憾（仅当候选数 <= 18 时计算组合遗憾，避免组合爆炸）
    const vssSummary = {}
    const pRobustnessSummary = { scope: 'peak', p_threshold: safeP, scenarios: regretScope, by_k: {} }
    for (const k of [1, 2, 3]) {
      if (candidateIds.length < k) continue
      const pickA = greedyPickIds(candidateIds, k, scoreA)
      const pickB = greedyPickIds(candidateIds, k, scoreB)
      const evalAInB = scoreB(pickA)
      const evalBInB = scoreB(pickB)
      const vss = Math.max(0, evalBInB - evalAInB)
      vssSummary[`k${k}`] = {
        k,
        pickA,
        pickB,
        jaccard: jaccardIds(pickA, pickB),
        evalAInB: roundTo(evalAInB, 2),
        evalBInB: roundTo(evalBInB, 2),
        vssVehicles: roundTo(vss, 2),
        vssPct: evalBInB > 1e-9 ? roundTo((vss / evalBInB) * 100, 2) : 0,
      }

      if (candidateIds.length <= 16) {
        const subs = combinations(candidateIds, k)
        const zStarK = {}
        for (const sc of regretScope) {
          let best = 0
          for (const sub of subs) {
            const v = scoreInScenario(sub, sc)
            if (v > best) best = v
          }
          zStarK[sc] = best
        }
        let maxRegretPeak = 0
        for (const sc of regretScope) {
          const z = scoreInScenario(pickB, sc)
          const reg = zStarK[sc] > 1e-9 ? (zStarK[sc] - z) / zStarK[sc] : 0
          if (reg > maxRegretPeak) maxRegretPeak = reg
        }
        pRobustnessSummary.by_k[`k${k}`] = {
          selectedIds: pickB,
          maxRegretPeakPct: roundTo(maxRegretPeak * 100, 2),
          pRobustPass: maxRegretPeak <= safeP + 1e-9,
        }
      }
    }

    candidateRobustness = {
      top5_path_b: top5B,
      top5_path_a: top5A,
      top5_jaccard: jaccardIds(top5A, top5B),
      vss_summary: vssSummary,
      p_robustness: pRobustnessSummary,
      by_candidate_id: byCandidateId,
    }
  }

  return {
    stat: safeStat,
    weight_profile: weightProfile,
    threshold_minutes: safeThreshold,
    scenario_weights: normalizedWeights,
    valid_scenario_count: activeScenarioKeys.length,
    total_scenario_count: expectedScenarioKeys.filter(k => Number(scenarioWeights?.[k] ?? 0) > 0).length,
    missing_scenarios: missingScenarios,
    per_scenario: {
      highDemandThreshold: roundTo(p75TotB, 4),
      dcHighDemandThreshold: roundTo(p75DcB, 4),
      acHighDemandThreshold: roundTo(p75AcB, 4),
      gClassCounts: gCountsB,
      summary: {
        totalGridCount: allGridIds.length,
        validGridCount: validGridCountB,
        missingGridCount: allGridIds.length - validGridCountB,
        totalValidDemand: roundTo(totalDemB, 4),
        totalServedDemand: roundTo(totalServedB, 4),
        totalGapDemand: roundTo(totalGapB, 4),
        blindGapDemand: roundTo(blindGapB, 4),
        capacityGapDemand: roundTo(capGapB, 4),
        overallSatisfactionRate: totalDemB > 1e-9 ? roundTo(totalServedB / totalDemB, 6) : null,
        conserved: allScenariosConserved,
      },
      grids: pathBGrids,
    },
    pre_aggregate: {
      highDemandThreshold: roundTo(pathAAccess.highDemandThreshold, 4),
      gClassCounts: pathAAccess.gClassCounts,
      summary: {
        totalGridCount: pathAAccess.summary?.totalGridCount ?? allGridIds.length,
        validGridCount: pathAAccess.summary?.validGridCount ?? 0,
        missingGridCount: pathAAccess.summary?.missingGridCount ?? 0,
        totalValidDemand: roundTo(pathAAccess.summary?.totalValidDemand, 4),
        totalServedDemand: roundTo(pathAAccess.summary?.totalServedDemand, 4),
        totalGapDemand: roundTo(pathAAccess.summary?.totalGapDemand, 4),
        blindGapDemand: roundTo(pathAAccess.summary?.blindGapDemand, 4),
        capacityGapDemand: roundTo(pathAAccess.summary?.capacityGapDemand, 4),
        overallSatisfactionRate: roundTo(pathAAccess.summary?.overallSatisfactionRate, 6),
        conserved: Boolean(pathAAccess.summary?.conserved),
      },
      grids: pathAGrids,
    },
    jensen_bias: jensenBias,
    station_summary: stationSummary,
    candidate_robustness: candidateRobustness,
    candidate_travel_minutes: aggCandTravel,
  }
}

/**
 * 基于真实研究区原始资产（boundary / pois / S04 stations / OSM road_network / S06 speeds）
 * 一次性预聚合 8 情景双通道 E2SFCA、路径 B/A、VSS 与高峰 p-鲁棒诊断。
 */
export function buildRegionAllPeriodBaseline({
  region = 'weidu',
  stat = 'weighted_mean',
  weightProfile = 'standard',
  pThreshold = 0.10,
  decayMode = 'gaussian',
} = {}) {
  const { regions } = loadRegionsRegistry()
  const regionMeta = regions[region] || null
  const assetVersion = String(regionMeta?.asset_version || 'baseline')
  const evTotalVehicles = Number.isFinite(Number(regionMeta?.ev_total_vehicles))
    ? Number(regionMeta.ev_total_vehicles)
    : null
  const analysisGridSideM = Number.isFinite(Number(regionMeta?.analysis_grid_side_m))
    ? Number(regionMeta.analysis_grid_side_m)
    : 500

  const boundaryPath = resolveRegionAssetFile(region, 'boundary')
  const poisPath = resolveRegionAssetFile(region, 'pois')
  const stationsPath = resolveRegionAssetFile(region, 'stations')
  if (!boundaryPath || !fs.existsSync(boundaryPath)) throw new Error('研究区边界资产缺失')
  if (!poisPath || !fs.existsSync(poisPath)) throw new Error('研究区 POI 资产缺失')
  if (!stationsPath || !fs.existsSync(stationsPath)) throw new Error('研究区充电站资产缺失')

  const boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const pois = JSON.parse(fs.readFileSync(poisPath, 'utf8'))
  const stationsGeo = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))
  const router = getSiteSelectionRouter(region)

  const hexGrid = generateWeiduHexGrid(boundary, analysisGridSideM, { allowLargeScale: true })
  const spatialIndex = spatialIndexPointsToHexGrid(hexGrid, pois, stationsGeo)
  const gridIds = (hexGrid.features || []).map(f => String(f.properties.gridId))

  const weights = weightProfile === 'peak' ? PEAK_SCENARIO_WEIGHTS : STANDARD_SCENARIO_WEIGHTS
  const scenarioInputsByKey = {}

  for (const slot of SCENARIO_DEFINITIONS) {
    const sc = slot.key
    const demandSnap = buildGridDemandSnapshot(spatialIndex, slot.dayType, slot.timePeriod, { evTotalVehicles })
    const stSummary = summarizeServiceStations(stationsGeo, slot.timePeriod, { dayType: slot.dayType })
    const supply = computeDistrictServiceCapacity(stSummary.stations, {
      dayType: slot.dayType,
      timePeriod: slot.timePeriod,
    })

    const minutesByGrid = {}
    for (const grid of router.hexItems) {
      if (grid.isStrictSnapped && grid.extendedSnap) {
        minutesByGrid[grid.gridId] = {}
      }
    }
    for (const station of router.availableBaseStations) {
      if (!station.snap || !isStationAvailableAtScenario(station.props, slot.timePeriod)) continue
      const costs = runReverseNodeCosts(station.snap, router, sc)
      if (!costs) continue
      for (const grid of router.hexItems) {
        if (!grid.isStrictSnapped || !grid.extendedSnap) continue
        const sec = computeTravelSecondsFromSnap(grid.extendedSnap, station.snap, costs, router.routableEdges, sc)
        if (!Number.isFinite(sec) || sec < 0 || sec > MAX_EXPLORE_SEC) continue
        minutesByGrid[grid.gridId][station.id] = sec / 60
      }
    }

    scenarioInputsByKey[sc] = {
      grids: demandSnap.detailsByGridId,
      stations: supply.stationCapacities,
      stationMinutesByGrid: minutesByGrid,
    }
  }

  // 读取预设候选点坐标并在 8 情景真实 OSM 有向路网上计算车程
  let candidateIds = []
  const candidateTravelByScenario = {}
  let candidateCapById = null
  const l01Path = resolveRegionAssetFile(region, 'siteSelection_weekday_morning')
  if (l01Path && fs.existsSync(l01Path)) {
    const l01 = JSON.parse(fs.readFileSync(l01Path, 'utf8'))
    const rawCandidates = Array.isArray(l01?.candidates) ? l01.candidates : []
    const snapped = rawCandidates
      .filter(c => Array.isArray(c?.coordinates) && c.coordinates.length >= 2)
      .map(c => {
        const [mx, my] = toMeters(c.coordinates)
        return {
          id: String(c.id),
          snap: snapMetricPoint(mx, my, 350, router.segGrid, router.routableEdges, {
            allowedEdgeSet: router.mainComponentEdgeSet,
          }),
        }
      })
    candidateIds = snapped.map(c => c.id)
    const mixedCfg = computeStationConfigMetrics({ tier: 'mixed_standard', gunCount: 12, gunPowerKw: 120 })
    const mixedCap = computeCandidateServiceCapacity({ stationConfig: mixedCfg })
    candidateCapById = Object.fromEntries(candidateIds.map(cid => [cid, {
      dc: mixedCap.dcCapacityVehicles,
      ac: mixedCap.acCapacityVehicles,
      total: mixedCap.capacityVehicles,
    }]))
    for (const slot of SCENARIO_DEFINITIONS) {
      const sc = slot.key
      const mapSc = {}
      for (const cand of snapped) {
        const row = {}
        if (cand.snap) {
          const costs = runReverseNodeCosts(cand.snap, router, sc)
          if (costs) {
            for (const grid of router.hexItems) {
              if (!grid.isStrictSnapped || !grid.extendedSnap) continue
              const sec = computeTravelSecondsFromSnap(grid.extendedSnap, cand.snap, costs, router.routableEdges, sc)
              if (Number.isFinite(sec) && sec >= 0 && sec <= MAX_EXPLORE_SEC) {
                row[grid.gridId] = sec / 60
              }
            }
          }
        }
        mapSc[cand.id] = row
      }
      candidateTravelByScenario[sc] = mapSc
    }
  }

  const computed = computeAllPeriodBaselineFromInputs({
    gridIds,
    scenarioInputsByKey,
    expectedScenarioKeys: SCENARIO_DEFINITIONS.map(s => s.key),
    scenarioWeights: weights,
    weightProfile,
    stat,
    candidateIds,
    candidateTravelByScenario,
    candidateCapById,
    pThreshold,
  })

  const poiCentroids = router.hexItems.filter(h => h.originMethod === 'poi_weighted_centroid')
  const shifts = poiCentroids.map(h => h.originShiftM).filter(v => Number.isFinite(v))
  const hexOriginSummary = {
    method: 'poi_weighted_centroid_with_geometric_fallback',
    weight_source: 'PUBLIC_CHARGING_FACTOR',
    total_grids: router.hexItems.length,
    poi_weighted_count: poiCentroids.length,
    geometric_fallback_count: router.hexItems.length - poiCentroids.length,
    avg_shift_m: shifts.length ? roundTo(shifts.reduce((s, v) => s + v, 0) / shifts.length, 1) : 0,
    max_shift_m: shifts.length ? roundTo(Math.max(...shifts), 1) : 0,
  }

  return {
    region_id: region,
    asset_version: assetVersion,
    generated_at: new Date().toISOString(),
    decay_mode: 'gaussian',
    hex_origin_summary: hexOriginSummary,
    ...computed,
  }
}
