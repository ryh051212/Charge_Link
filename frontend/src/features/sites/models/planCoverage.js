export function coverageLabel(basis, mode = 'geometry_reliability') {
  if (basis === 'grid_count_fallback') return '网格覆盖率'
  if (basis === 'estimated_demand') {
    return mode === 'capacity_gap' ? '供需能力保障率（E2SFCA）' : '需求指数加权覆盖率'
  }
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
  const modes = new Set()
  const boundedModes = new Set()
  const channels = new Set()
  const modelVersions = new Set()
  for (const plan of plans) {
    const c = plan?.snapshot?.coverage
    const basis = gridOnly ? 'grid_count_fallback' : c?.basis
    const mode = c?.mode === 'capacity_gap' ? 'capacity_gap' : 'geometry_reliability'
    const bounded = c?.boundedCapacity === true
    const channel = c?.channel === 'dc' || c?.channel === 'ac' ? c.channel : 'combined'
    const modelVersion = typeof c?.modelVersion === 'string' && c.modelVersion ? c.modelVersion : 'legacy'
    const counts = basis === 'estimated_demand' ? c?.demand : c?.grid
    if (!c?.region || !c.scenario || !c.assetVersion || !c.trafficSource
      || !Number.isFinite(c.trafficFactor) || c.trafficFactor <= 0
      || !Number.isFinite(c.thresholdMinutes) || c.thresholdMinutes <= 0
      || c.thresholdMinutes !== thresholds[0] || c.region !== (plan.region ?? plan.regionId)
      || c.scenario !== plan.scenario || !['estimated_demand', 'grid_count_fallback'].includes(basis)
      || !validCounts(counts) || !validCounts(c.grid)) return '口径未记录，仅并列展示'
    if (!gridOnly) {
      modes.add(mode)
      if (mode === 'capacity_gap') {
        boundedModes.add(bounded)
        channels.add(channel)
        modelVersions.add(modelVersion)
      }
    }
    signatures.add(JSON.stringify([
      c.region, c.scenario, c.assetVersion, c.trafficSource, c.trafficFactor.toFixed(6),
      basis, !gridOnly ? mode : 'grid', !gridOnly && mode === 'capacity_gap' ? bounded : false,
      !gridOnly && mode === 'capacity_gap' ? channel : 'combined',
      !gridOnly && mode === 'capacity_gap' ? modelVersion : 'legacy',
      c.grid.total, counts.total.toFixed(6), counts.before.toFixed(6),
      !gridOnly && Boolean(c.reliabilityPending),
    ]))
  }
  if (modes.size > 1) return '选址缺口口径不同（E2SFCA vs 车程可靠度），仅并列展示'
  if (boundedModes.size > 1) return '选址容量口径不同（有限容量 vs 无限容量），仅并列展示'
  if (channels.size > 1) return '选址通道口径不同（综合 / 快充 / 慢充），仅并列展示'
  if (modelVersions.size > 1) return '模型版本口径不同，仅并列展示'
  return signatures.size > 1 ? '计算条件不同，仅并列展示' : ''
}

export function coverageReportRows(snapshot, metrics) {
  const rows = []
  const mode = snapshot?.mode === 'capacity_gap' ? 'capacity_gap' : 'geometry_reliability'
  for (const [basis, counts] of [
    ['grid_count_fallback', snapshot?.grid],
    ['estimated_demand', snapshot?.demand],
  ]) {
    if (!validCounts(counts)) continue
    const unit = basis === 'grid_count_fallback'
      ? '格'
      : (mode === 'capacity_gap' ? '辆/时段' : '需求指数')
    let detail = [counts.before, counts.after, counts.total].map(n => Number(n.toFixed(6))).join(' / ') + ' ' + unit
    if (basis === snapshot.basis && Number.isFinite(snapshot.blindGain)) {
      if (mode === 'capacity_gap' && Number.isFinite(snapshot.capacityGapGain)) {
        detail += `，纯盲区 +${snapshot.blindGain.toFixed(2)}，能力缺口 +${snapshot.capacityGapGain.toFixed(2)}`
        const gParts = []
        if (Number.isFinite(snapshot.g1RelievedCount) && snapshot.g1RelievedCount > 0) {
          gParts.push(`缓解 G1 ${snapshot.g1RelievedCount} 格`)
        }
        if (Number.isFinite(snapshot.g2RelievedCount) && snapshot.g2RelievedCount > 0) {
          gParts.push(`缓解 G2 ${snapshot.g2RelievedCount} 格`)
        }
        if (gParts.length) detail += `（${gParts.join('、')}）`
      } else if (Number.isFinite(snapshot.replacementGain)) {
        detail += `，纯盲区 +${snapshot.blindGain.toFixed(2)}，长期替代 +${snapshot.replacementGain.toFixed(2)}`
        if (snapshot.replacementGain > 0) detail += '，请先比较旧站整改或换桩与新建替代站成本'
      }
      if (snapshot.reliabilityPending) detail += '，可靠供给未核实，仅计纯盲区'
    }
    rows.push({
      label: coverageLabel(basis, mode),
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
