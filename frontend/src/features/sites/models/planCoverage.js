export function coverageLabel(basis) {
  if (basis === 'grid_count_fallback') return '网格覆盖率'
  if (basis === 'estimated_demand') return '需求指数加权覆盖率'
  return '覆盖率（口径未记录）'
}

function validCounts(counts) {
  return counts && [counts.before, counts.after, counts.total].every(Number.isFinite)
    && counts.total > 0 && counts.before >= 0 && counts.before <= counts.after && counts.after <= counts.total
}

export function coverageComparisonNote(plans, gridOnly = false) {
  const thresholds = plans.map(p => p?.threshold_minutes ?? p?.thresholdMinutes)
  if (thresholds.some(t => !Number.isFinite(t) || t <= 0)) return '口径未记录，仅并列展示'
  if (new Set(thresholds).size > 1) return '车程阈值不同，仅并列展示'
  const signatures = new Set()
  for (const plan of plans) {
    const c = plan?.snapshot?.coverage
    const basis = gridOnly ? 'grid_count_fallback' : c?.basis
    const counts = basis === 'estimated_demand' ? c?.demand : c?.grid
    if (!c?.region || !c.scenario || !c.assetVersion || !c.trafficSource
      || !Number.isFinite(c.trafficFactor) || c.trafficFactor <= 0
      || !Number.isFinite(c.thresholdMinutes) || c.thresholdMinutes <= 0
      || c.thresholdMinutes !== thresholds[0] || c.region !== (plan.region ?? plan.regionId)
      || c.scenario !== plan.scenario || !['estimated_demand', 'grid_count_fallback'].includes(basis)
      || !validCounts(counts) || !validCounts(c.grid)) return '口径未记录，仅并列展示'
    signatures.add(JSON.stringify([
      c.region, c.scenario, c.assetVersion, c.trafficSource, c.trafficFactor.toFixed(6),
      basis, c.grid.total, counts.total.toFixed(6), counts.before.toFixed(6),
      !gridOnly && Boolean(c.reliabilityPending),
    ]))
  }
  return signatures.size > 1 ? '计算条件不同，仅并列展示' : ''
}

export function coverageReportRows(snapshot, metrics) {
  const rows = []
  for (const [basis, counts] of [
    ['grid_count_fallback', snapshot?.grid],
    ['estimated_demand', snapshot?.demand],
  ]) {
    if (!validCounts(counts)) continue
    const unit = basis === 'grid_count_fallback' ? '格' : '需求指数'
    let detail = [counts.before, counts.after, counts.total].map(n => Number(n.toFixed(6))).join(' / ') + ' ' + unit
    if (basis === snapshot.basis && Number.isFinite(snapshot.blindGain) && Number.isFinite(snapshot.replacementGain)) {
      detail += `，纯盲区 +${snapshot.blindGain.toFixed(2)}，长期替代 +${snapshot.replacementGain.toFixed(2)}`
      if (snapshot.replacementGain > 0) detail += '，请先比较旧站整改或换桩与新建替代站成本'
      if (snapshot.reliabilityPending) detail += '，可靠供给未核实，仅计纯盲区'
    }
    rows.push({
      label: coverageLabel(basis),
      before: counts.before / counts.total * 100,
      after: counts.after / counts.total * 100,
      gain: (counts.after - counts.before) / counts.total * 100,
      detail,
    })
  }
  if (!rows.length) {
    rows.push({
      label: coverageLabel(), before: metrics.baselineCoveragePct, after: metrics.afterCoveragePct,
      gain: metrics.addedCoveragePct, detail: '—',
    })
  }
  return rows
}

export function formatGain(gain) {
  if (!Number.isFinite(gain)) return '—'
  return (gain > 0 ? '+' : '') + gain.toFixed(1) + ' 个百分点'
}
