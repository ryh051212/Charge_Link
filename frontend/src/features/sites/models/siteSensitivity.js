import { coverageComparisonNote, coverageLabel } from './planCoverage.js'

// 方案库多方案横向对比纯算法模块（零 Vue / DOM 依赖）：
// 提供已存方案（2–3 个）多维度并排对比与最优项高亮计算，严格区分 null 缺失与 0。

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
