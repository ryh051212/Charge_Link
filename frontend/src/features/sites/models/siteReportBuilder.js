// 一键生成「选址规划评估报告」纯模型模块（Markdown + 可打印 A4 PDF HTML）：
// - 统一接收「方案库已存方案」或「当前地图实时方案草稿」，自动提取研究区现状、参数约束、推荐站点表、
//   建前/建后覆盖与 Gini 公平性、既有老站减压、投资与静态回本、双碳情景减排与精确最优 Gap；
// - 严守缺失值不填零口径：任意缺测项保持 null 并在报告中渲染为「—（暂缺）」；
// - 双碳减排显式标注情景假设与排放因子公式，不冒充实测碳核算。

import { sanitizeExportFilename } from './planExport.js'
import { escapeHtml } from '../../../shared/utils/html.js'

// 双碳情景测算公开基准参数（与 sitePostImpact.js 保持同一华中电网与车耗口径）：
// - 纯电百公里综合电耗 16 kWh -> 每充 1 kWh 约支撑行驶 6.25 km
// - 同级燃油乘用车百公里油耗 7.8 L × 2.30 kgCO2/L = 0.1794 kgCO2/km -> 替代燃油排放约 1.1213 kgCO2/kWh
// - 华中区域电网平均碳排放因子 0.5703 kgCO2/kWh
// - 净减排系数 = 1.12125 - 0.5703 = 0.5510 kgCO2/kWh；单吨 CO2 折合 54 棵成年乔木年固碳量
import { coverageReportRows, formatGain } from './planCoverage.js'

export const CARBON_SCENARIO_PARAMS = {
  kwhPer100Km: 16,
  fuelLitersPer100Km: 7.8,
  fuelKgCo2PerLiter: 2.3,
  iceKgCo2PerKm: Number(((7.8 * 2.3) / 100).toFixed(4)),
  gridKgCo2PerKwh: 0.5703,
  treesPerTonCo2: 54,
  netKgCo2SavedPerKwh: Number(((100 / 16) * ((7.8 * 2.3) / 100) - 0.5703).toFixed(4)),
}

const SCENARIO_LABELS = {
  weekday_early_morning: '工作日 · 凌晨（00:00–06:00）',
  weekday_morning: '工作日 · 上午（06:00–12:00）',
  weekday_afternoon: '工作日 · 下午（12:00–18:00）',
  weekday_night: '工作日 · 夜间（18:00–24:00）',
  weekend_early_morning: '周末 · 凌晨（00:00–06:00）',
  weekend_morning: '周末 · 上午（06:00–12:00）',
  weekend_afternoon: '周末 · 下午（12:00–18:00）',
  weekend_night: '周末 · 夜间（18:00–24:00）',
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function roundTo(value, digits = 2) {
  const num = toFiniteOrNull(value)
  if (num === null) return null
  const f = 10 ** digits
  return Math.round(num * f) / f
}

function fmtNum(value, digits = 1, suffix = '') {
  const num = toFiniteOrNull(value)
  if (num === null) return '—'
  return `${num.toFixed(digits)}${suffix}`
}

function fmtCompactNumber(value, digits = 1) {
  const num = toFiniteOrNull(value)
  if (num === null) return '—'
  return num.toFixed(digits).replace(/\.0+$/, '')
}

function fmtSignedWan(value, digits = 1) {
  const num = toFiniteOrNull(value)
  if (num === null) return '—'
  return `${num >= 0 ? '+' : ''}${num.toFixed(digits)} 万元`
}

const UTILIZATION_SCENARIO_REPORT_LABELS = {
  conservative: '保守 0.8×',
  base: '基准 1.0×',
  optimistic: '乐观 1.2×',
}

function fmtPaybackRange(range) {
  if (!range || typeof range !== 'object') return '—'
  const conservative = toFiniteOrNull(range.conservative)
  const base = toFiniteOrNull(range.base)
  const optimistic = toFiniteOrNull(range.optimistic)
  if (conservative === null && base === null && optimistic === null) return '—'
  const fmt = value => (value !== null ? `${value.toFixed(1)} 年` : '—')
  return `保守 ${fmt(conservative)} · 基准 ${fmt(base)} · 乐观 ${fmt(optimistic)}`
}

function fmtFinanceAssumptions(assumptions) {
  if (!assumptions || typeof assumptions !== 'object') return '—'
  const parts = []
  const margin = toFiniteOrNull(assumptions.netServiceMarginYuanPerKwh)
  parts.push(`净服务费 ${margin !== null ? `${fmtCompactNumber(margin, 2)} 元/度` : '—'}`)
  const discount = toFiniteOrNull(assumptions.discountRatePct)
  parts.push(`折现率 ${discount !== null ? `${fmtCompactNumber(discount, 1)}%` : '—'}`)
  parts.push(`利用率 ${UTILIZATION_SCENARIO_REPORT_LABELS[assumptions.utilizationScenario] || '—'}`)
  const retention = toFiniteOrNull(assumptions.opexRetentionRatio)
  parts.push(`运维留存 ${retention !== null ? `${fmtCompactNumber(retention * 100, 0)}%` : '—'}`)
  const extra = toFiniteOrNull(assumptions.gridUpgradeExtraWan)
  parts.push(`增容附加 ${extra !== null ? `${fmtCompactNumber(extra, 1)} 万元` : '未附加'}`)
  const rent = toFiniteOrNull(assumptions.annualRentPerGunWan)
  parts.push(`单枪年租 ${rent !== null ? `${fmtCompactNumber(rent, 2)} 万元` : '—'}`)
  const shareRaw = toFiniteOrNull(assumptions.revSharePct)
  const shareRatio = shareRaw === null ? null : (shareRaw > 1 ? shareRaw / 100 : shareRaw)
  parts.push(`分成比例 ${shareRatio !== null ? `${fmtCompactNumber(shareRatio * 100, 1)}%` : '—'}`)
  // 五项投资自定义报价：仅非 null 报价显示，0 万元是有效显式报价。
  const capexQuoteParts = []
  for (const [key, label] of [
    ['equipCostWan', '设备'],
    ['transformerCostWan', '箱变'],
    ['gridLineCostWan', '外线'],
    ['civilCostWan', '土建'],
    ['landCapexWan', '用地'],
  ]) {
    const quote = toFiniteOrNull(assumptions[key])
    if (quote !== null) capexQuoteParts.push(`${label} ${fmtCompactNumber(quote, 1)} 万元`)
  }
  if (capexQuoteParts.length > 0) {
    parts.push(`自定义报价 ${capexQuoteParts.join(' / ')}`)
  }
  return parts.join(' · ')
}

function normalizePaybackRange(raw) {
  if (!raw || typeof raw !== 'object') return null
  const range = {
    conservative: toFiniteOrNull(raw.conservative),
    base: toFiniteOrNull(raw.base),
    optimistic: toFiniteOrNull(raw.optimistic),
  }
  if (range.conservative === null && range.base === null && range.optimistic === null) return null
  return range
}

// 财务假设快照归一化：保留 null 与 0 的区别，缺失字段不填零。
function normalizeReportAssumptions(raw) {
  if (!raw || typeof raw !== 'object') return null
  const assumptions = {
    netServiceMarginYuanPerKwh: toFiniteOrNull(raw.netServiceMarginYuanPerKwh),
    opexRetentionRatio: toFiniteOrNull(raw.opexRetentionRatio),
    discountRatePct: toFiniteOrNull(raw.discountRatePct),
    utilizationScenario: typeof raw.utilizationScenario === 'string' ? raw.utilizationScenario : null,
    gridUpgradeExtraWan: toFiniteOrNull(raw.gridUpgradeExtraWan),
    annualRentPerGunWan: toFiniteOrNull(raw.annualRentPerGunWan),
    revSharePct: toFiniteOrNull(raw.revSharePct),
    equipCostWan: toFiniteOrNull(raw.equipCostWan),
    transformerCostWan: toFiniteOrNull(raw.transformerCostWan),
    gridLineCostWan: toFiniteOrNull(raw.gridLineCostWan),
    civilCostWan: toFiniteOrNull(raw.civilCostWan),
    landCapexWan: toFiniteOrNull(raw.landCapexWan),
    isCustom: raw.isCustom === true,
  }
  const hasCapexQuote = assumptions.equipCostWan !== null
    || assumptions.transformerCostWan !== null
    || assumptions.gridLineCostWan !== null
    || assumptions.civilCostWan !== null
    || assumptions.landCapexWan !== null
  if (hasCapexQuote) assumptions.isCustom = true
  const hasAny = assumptions.netServiceMarginYuanPerKwh !== null
    || assumptions.opexRetentionRatio !== null
    || assumptions.discountRatePct !== null
    || assumptions.utilizationScenario !== null
    || assumptions.gridUpgradeExtraWan !== null
    || assumptions.annualRentPerGunWan !== null
    || assumptions.revSharePct !== null
    || hasCapexQuote
  return hasAny ? assumptions : null
}

function firstFiniteOrNull(...values) {
  for (const value of values) {
    const num = toFiniteOrNull(value)
    if (num !== null) return num
  }
  return null
}

/**
 * 基于年新增公共充电量（kWh）估算双碳减排情景指标；无充电量时返回 null，不虚构数字。
 */
export function estimateCarbonSavings(annualAddedKwh) {
  const kwh = toFiniteOrNull(annualAddedKwh)
  if (kwh === null || kwh <= 0) return null
  const kmReplaced = kwh * (100 / CARBON_SCENARIO_PARAMS.kwhPer100Km)
  const netCo2Tons = (kwh * CARBON_SCENARIO_PARAMS.netKgCo2SavedPerKwh) / 1000
  const gasolineLitersAvoided = (kmReplaced / 100) * CARBON_SCENARIO_PARAMS.fuelLitersPer100Km
  // 与 sitePostImpact.js 统一：按每吨 CO2 折合 54 棵成年乔木年固碳量
  const equivalentTrees = Math.round(netCo2Tons * CARBON_SCENARIO_PARAMS.treesPerTonCo2)
  return {
    annualAddedKwh: Math.round(kwh),
    kmReplacedWan: roundTo(kmReplaced / 10000, 2),
    netCo2TonsPerYear: roundTo(netCo2Tons, 1),
    gasolineLitersAvoided: Math.round(gasolineLitersAvoided),
    equivalentTrees,
  }
}

/**
 * 从已存方案或当前地图草稿中归一化提取全量评估报告数据。
 */
export function buildSitingAssessmentReportData(planOrDraft, options = {}) {
  const src = planOrDraft || {}
  const snap = src.snapshot && typeof src.snapshot === 'object' ? src.snapshot : {}
  const metrics = snap.metrics && typeof snap.metrics === 'object' ? snap.metrics : {}
  const constraints = snap.constraints && typeof snap.constraints === 'object' ? snap.constraints : {}
  const scenarioKey = src.scenario || snap.scenario || 'weekday_morning'
  const regionId = src.region || src.regionId || options.regionId || 'weidu'
  const regionName = options.regionName || snap.regionName || regionId

  const rawCandidates = Array.isArray(snap.candidates) && snap.candidates.length > 0
    ? snap.candidates
    : (Array.isArray(snap.presetSites) ? snap.presetSites : [])
  const selectedIds = Array.isArray(src.selected_candidate_ids)
    ? src.selected_candidate_ids
    : (Array.isArray(src.selectedCandidateIds) ? src.selectedCandidateIds : rawCandidates.map(c => c.id))

  const byId = new Map(rawCandidates.filter(c => c && c.id).map(c => [String(c.id), c]))
  const orderedIds = selectedIds.length > 0 ? selectedIds.map(String) : [...byId.keys()]
  const sites = orderedIds.map((id, idx) => {
    const detail = byId.get(id) || {}
    const cfg = detail.stationConfig || snap.stationConfig || {}
    const coords = Array.isArray(detail.coordinates) && detail.coordinates.length >= 2 ? detail.coordinates : null
    return {
      index: idx + 1,
      id,
      name: detail.name || detail.shortName || id,
      tierLabel: cfg.tierLabel || (detail.isCustom ? '自定义站点' : '标准站点'),
      lng: coords ? Number(coords[0]).toFixed(6) : '—',
      lat: coords ? Number(coords[1]).toFixed(6) : '—',
      gunCount: toFiniteOrNull(cfg.gunCount),
      gunPowerKw: toFiniteOrNull(cfg.gunPowerKw),
      transformerKva: toFiniteOrNull(cfg.transformerKva),
      capexWan: toFiniteOrNull(detail.capexTotalWan ?? detail.estimatedTotalCostWan ?? cfg.estimatedTotalCostWan),
      equipmentCostWan: toFiniteOrNull(cfg.equipmentCostWan),
    }
  })

  const afterCoveragePct = toFiniteOrNull(metrics.afterCoveragePct)
    ?? (toFiniteOrNull(src.coverage_rate ?? src.coverageRate) !== null
      ? roundTo(Number(src.coverage_rate ?? src.coverageRate) * 100, 1)
      : null)
  const baselineCoveragePct = toFiniteOrNull(metrics.baselineCoveragePct)
  const addedCoveragePct = toFiniteOrNull(metrics.addedCoveragePct)
    ?? (afterCoveragePct !== null && baselineCoveragePct !== null
      ? roundTo(afterCoveragePct - baselineCoveragePct, 1)
      : null)

  const annualAddedKwh = toFiniteOrNull(metrics.annualAddedKwh)
    ?? (toFiniteOrNull(metrics.dailyAddedKwh) !== null ? Number(metrics.dailyAddedKwh) * 365 : null)
  const carbon = estimateCarbonSavings(annualAddedKwh)

  const relievedStations = Array.isArray(metrics.relievedStations) ? metrics.relievedStations.slice(0, 6) : []

  // D3-A 可调财务投决指标：优先取调用方传入的 financeDecision（完整决策对象或其 finance 子对象），
  // 其次从方案快照 metrics 读取；缺失保持 null，导出时渲染为「—」。
  const rawFinanceDecision = options.financeDecision && typeof options.financeDecision === 'object'
    ? options.financeDecision
    : null
  const decisionFinance = rawFinanceDecision?.finance && typeof rawFinanceDecision.finance === 'object'
    ? rawFinanceDecision.finance
    : rawFinanceDecision
  const irrPct = firstFiniteOrNull(decisionFinance?.irrPct, metrics.irrPct)
  const breakEvenDailyKwhPerGun = firstFiniteOrNull(
    decisionFinance?.breakEvenDailyKwhPerGun,
    metrics.breakEvenDailyKwhPerGun,
  )
  const npv10Wan = firstFiniteOrNull(decisionFinance?.npv10Wan, metrics.npv10Wan)
  const paybackRangeYears = normalizePaybackRange(decisionFinance?.paybackRangeYears)
    || normalizePaybackRange(metrics.paybackRangeYears)
  const financeAssumptions = normalizeReportAssumptions(decisionFinance?.assumptions)
    || normalizeReportAssumptions(metrics.financeAssumptions)
    || normalizeReportAssumptions(metrics.assumptions)
    || normalizeReportAssumptions(options.financeAssumptions)

  const coverageSnap = snap.coverage && typeof snap.coverage === 'object' ? snap.coverage : {}
  const sitingMode = coverageSnap.mode === 'capacity_gap' ? 'capacity_gap' : 'geometry_reliability'
  const substationRecommendations = Array.isArray(snap.substationRecommendations)
    ? snap.substationRecommendations.filter(item => item && item.label)
    : []

  const constraintComparison = snap.constraintComparison && typeof snap.constraintComparison === 'object'
    ? snap.constraintComparison
    : null
  const annualizedSocialCostCurve = snap.annualizedSocialCostCurve && typeof snap.annualizedSocialCostCurve === 'object'
    && Array.isArray(snap.annualizedSocialCostCurve.points)
    ? snap.annualizedSocialCostCurve
    : null

  return {
    generatedAt: options.generatedAt || new Date().toISOString(),
    planId: src.id ?? null,
    planName: src.name || options.planTitle || '新增充电站选址规划评估方案',
    regionId,
    regionName,
    scenarioKey,
    scenarioLabel: SCENARIO_LABELS[scenarioKey] || src.scenarioLabel || scenarioKey,
    sitingMode,
    sitingModeLabel: sitingMode === 'capacity_gap' ? '供需能力缺口（E2SFCA 三档衰减）' : '车程与长期可靠度（对照口径）',
    thresholdMinutes: toFiniteOrNull(src.threshold_minutes ?? src.thresholdMinutes) ?? 10,
    maxStations: toFiniteOrNull(src.max_stations ?? src.maxStations) ?? sites.length,
    note: src.note || '',
    constraints: {
      maxBudgetWan: toFiniteOrNull(constraints.maxBudgetWan),
      maxTotalTransformerKva: toFiniteOrNull(constraints.maxTotalTransformerKva),
      maxQueueMinutes: toFiniteOrNull(constraints.maxQueueMinutes),
      landModeLabel: constraints.landModeLabel || null,
      stationClearanceM: toFiniteOrNull(constraints.stationClearanceM),
    },
    sites,
    coverage: {
      mode: sitingMode,
      rows: coverageReportRows(snap.coverage, { baselineCoveragePct, afterCoveragePct, addedCoveragePct }),
      baselineCoveragePct,
      afterCoveragePct,
      addedCoveragePct,
      blindGain: toFiniteOrNull(coverageSnap.blindGain),
      capacityGapGain: toFiniteOrNull(coverageSnap.capacityGapGain),
      g1RelievedCount: toFiniteOrNull(coverageSnap.g1RelievedCount),
      g2RelievedCount: toFiniteOrNull(coverageSnap.g2RelievedCount),
      gClassCounts: coverageSnap.gClassCounts && typeof coverageSnap.gClassCounts === 'object'
        ? { ...coverageSnap.gClassCounts }
        : null,
      blindClearedCount: toFiniteOrNull(metrics.blindClearedCount),
      remainingBlindCount: toFiniteOrNull(metrics.remainingBlindCount),
      beforeGini: toFiniteOrNull(metrics.beforeGini),
      afterGini: toFiniteOrNull(metrics.afterGini),
      giniDelta: toFiniteOrNull(metrics.giniDelta),
      savedJourneyMin: toFiniteOrNull(metrics.savedJourneyMin),
    },
    substationRecommendations,
    relief: {
      relievedStationCount: toFiniteOrNull(metrics.relievedStationCount),
      overloadRelievedCount: toFiniteOrNull(metrics.overloadRelievedCount),
      relievedStations,
    },
    finance: {
      totalCapexWan: firstFiniteOrNull(decisionFinance?.totalCapexWan, metrics.totalCapexWan),
      totalTransformerKva: toFiniteOrNull(metrics.totalTransformerKva),
      dailyAddedKwh: toFiniteOrNull(metrics.dailyAddedKwh),
      annualAddedKwh: toFiniteOrNull(annualAddedKwh),
      annualNetRevenueWan: toFiniteOrNull(metrics.annualNetRevenueWan),
      paybackYears: toFiniteOrNull(metrics.paybackYears),
      paybackMode: metrics.paybackMode === 'dynamic' ? 'dynamic' : 'static',
      irrPct,
      breakEvenDailyKwhPerGun,
      npv10Wan,
      paybackRangeYears,
      assumptions: financeAssumptions,
    },
    carbon,
    optimality: {
      isGreedyOptimal: typeof metrics.isGreedyOptimal === 'boolean' ? metrics.isGreedyOptimal : null,
      optimalityGapRatePct: toFiniteOrNull(metrics.optimalityGapRatePct),
      rejectedCount: toFiniteOrNull(metrics.rejectedCount),
      sensitivityInsight: options.sensitivityInsight || metrics.sensitivityInsight || '',
    },
    constraintComparison,
    annualizedSocialCostCurve,
  }
}

/**
 * 将结构化评估数据渲染为整洁的 Markdown 文档（.md）。
 */
export function renderReportToMarkdown(report) {
  const lines = [
    `# ${report.planName} — 选址规划评估报告`,
    '',
    `- **研究区**：${report.regionName}（\`${report.regionId}\`）`,
    `- **评估情景**：${report.scenarioLabel}`,
    `- **生成时间**：${report.generatedAt.slice(0, 19).replace('T', ' ')}`,
    report.planId != null ? `- **方案库编号**：#${report.planId}` : `- **方案来源**：当前地图实时方案草稿`,
    report.note ? `- **方案备注**：${report.note}` : null,
    '',
    '## 1. 分析参数与工程约束',
    '',
    '| 参数项 | 设定值 |',
    '| --- | --- |',
    `| 选址缺口口径 | ${report.sitingModeLabel} |`,
    `| 车程覆盖阈值 | ${report.thresholdMinutes} 分钟（纯道路耗时，不计排队） |`,
    `| 拟新增站数 / 站数上限 | ${report.sites.length} 站 / 上限 ${report.maxStations} 站 |`,
    `| 总建设预算上限 | ${report.constraints.maxBudgetWan !== null ? `${report.constraints.maxBudgetWan} 万元` : '不限'} |`,
    `| 新增配变总容量上限 | ${report.constraints.maxTotalTransformerKva !== null ? `${report.constraints.maxTotalTransformerKva} kVA` : '不限'} |`,
    `| 单站高峰排队上限 | ${report.constraints.maxQueueMinutes !== null ? `${report.constraints.maxQueueMinutes} 分钟` : '不限'} |`,
    report.constraints.landModeLabel ? `| 用地合作模式 | ${report.constraints.landModeLabel} |` : null,
    '',
  ].filter(line => line !== null)

  if (report.constraintComparison) {
    const cc = report.constraintComparison
    const reasonText = Array.isArray(cc.reasonCounts) && cc.reasonCounts.length > 0
      ? cc.reasonCounts.map(r => `${r.label} ${r.count}`).join(' / ')
      : '无淘汰'
    lines.push(
      '### 约束前 vs 约束后摘要对比',
      '',
      '| 对比口径 | 推荐站数 | 方案覆盖率 | 淘汰原因统计 |',
      '| --- | --- | --- | --- |',
      `| 约束前（无硬约束基线） | ${cc.before?.stationCount ?? '—'} 站 | ${fmtNum(cc.before?.coveragePct, 1, '%')} | — |`,
      `| 约束后（当前硬约束） | ${cc.after?.stationCount ?? '—'} 站 | ${fmtNum(cc.after?.coveragePct, 1, '%')} | 共淘汰 ${cc.rejectedTotalCount ?? 0} 处（${reasonText}） |`,
      '',
    )
  }

  lines.push(
    '## 2. 覆盖成效与空间公平性（建前 vs 建后）',
    '',
    '| 指标 | 建前现状 | 建后规划 | 净变化 |',
    '| --- | --- | --- | --- |',
    ...report.coverage.rows.map(row =>
      `| ${row.label} | ${fmtNum(row.before, 1, '%')} | ${fmtNum(row.after, 1, '%')} | ${formatGain(row.gain)}（建前 / 建后 / 总量：${row.detail}） |`),
    `| 空间公平性 Gini 系数（越低越均衡） | ${fmtNum(report.coverage.beforeGini, 3)} | ${fmtNum(report.coverage.afterGini, 3)} | ${fmtNum(report.coverage.giniDelta, 3)} |`,
    `| 盲区清零网格数 | — | ${report.coverage.blindClearedCount !== null ? `${Math.round(report.coverage.blindClearedCount)} 格` : '—'} | 剩余盲区 ${report.coverage.remainingBlindCount !== null ? `${Math.round(report.coverage.remainingBlindCount)} 格` : '—'} |`,
    report.sitingMode === 'capacity_gap'
      ? `| 五类 G 缓解（G1 补盲 / G2 扩容） | — | G1 ${report.coverage.g1RelievedCount ?? '—'} 格 · G2 ${report.coverage.g2RelievedCount ?? '—'} 格 | 纯盲区 +${fmtNum(report.coverage.blindGain, 1, ' 辆')} · 能力缺口 +${fmtNum(report.coverage.capacityGapGain, 1, ' 辆')} |`
      : null,
    `| 寻桩与等待平均省时 | — | — | ${report.coverage.savedJourneyMin !== null ? `-${report.coverage.savedJourneyMin.toFixed(1)} 分钟` : '—'} |`,
    '',
    '## 3. 推荐新增站点明细表',
    '',
  )

  const filteredStart = lines.filter(line => line !== null)
  lines.length = 0
  lines.push(...filteredStart)

  if (report.sites.length > 0) {
    lines.push(
      '| 序号 | 站点编号 | 站点名称 | 站型 | 经度 (WGS84) | 纬度 (WGS84) | 规模配置 | 估算投资 |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
    )
    for (const s of report.sites) {
      const gunText = s.gunCount !== null
        ? `${s.gunCount} 枪${s.gunPowerKw !== null ? ` × ${s.gunPowerKw} kW` : ''}`
        : '—'
      lines.push(
        `| ${s.index} | \`${s.id}\` | ${s.name} | ${s.tierLabel} | ${s.lng} | ${s.lat} | ${gunText} | ${fmtNum(s.capexWan, 1, ' 万元')} |`,
      )
    }
  } else {
    lines.push('> 当前方案未包含新增站点（维持现状）。')
  }

  lines.push(
    '',
    '## 4. 既有充电站减压与分流评估',
    '',
    `- **受分流既有站数量**：${report.relief.relievedStationCount !== null ? `${Math.round(report.relief.relievedStationCount)} 座` : '—'}`,
    `- **退出高负荷过载（≥80%）站数**：${report.relief.overloadRelievedCount !== null ? `${Math.round(report.relief.overloadRelievedCount)} 座` : '—'}`,
  )
  if (report.relief.relievedStations.length > 0) {
    lines.push(
      '',
      '| 既有站名称 | 建前负荷率 | 建后负荷率 | 负荷降幅 | 排队降幅 |',
      '| --- | --- | --- | --- | --- |',
    )
    for (const st of report.relief.relievedStations) {
      lines.push(
        `| ${st.name || st.id} | ${fmtNum(st.beforeLoadPct, 1, '%')} | ${fmtNum(st.afterLoadPct, 1, '%')} | ${fmtNum(st.loadDropPct, 1, '%')} | ${fmtNum(st.queueDropMin, 1, ' 分')} |`,
      )
    }
  }

  if (report.substationRecommendations.length > 0) {
    lines.push(
      '',
      '### 变电余量与工程落地建议（原地增容 vs 新建分流）',
      '',
      '| 候选点 | 五类 G 分型 | 推荐工程动作 | 依据说明 |',
      '| --- | --- | --- | --- |',
    )
    for (const rec of report.substationRecommendations) {
      lines.push(
        `| ${rec.candidateName || rec.candidateId} | ${rec.gClass || '—'} | ${rec.label} | ${rec.detail || '—'} |`,
      )
    }
  }

  const discountRatePct = report.finance.assumptions?.discountRatePct
  const paybackTitle = report.finance.paybackMode === 'dynamic'
    ? `动态折现回收期${discountRatePct !== null && discountRatePct !== undefined ? `（${fmtCompactNumber(discountRatePct, 1)}% 折现率）` : ''}`
    : '静态投资回收期'
  const paybackDesc = report.finance.paybackMode === 'dynamic'
    ? '10 年折现累计净现金流回正年限'
    : '总投资 / 年净收益'
  const assumptionsSourceNote = report.finance.assumptions
    ? (report.finance.assumptions.isCustom ? '自定义参数' : '默认参数')
    : '—'

  lines.push(
    '',
    '## 5. 投资测算、回收期与双碳情景估算',
    '',
    '| 测算项目 | 情景估算值 | 说明 |',
    '| --- | --- | --- |',
    `| 估算总投资（CAPEX） | ${fmtNum(report.finance.totalCapexWan, 1, ' 万元')} | 含充电设备、配变、土建及外线/用地折算 |`,
    `| 新增配变总负荷 | ${report.finance.totalTransformerKva !== null ? `${Math.round(report.finance.totalTransformerKva)} kVA` : '—'} | 按同时率 0.60、功率因数 0.90 核算 |`,
    `| 估算日均新增公共充电量 | ${report.finance.dailyAddedKwh !== null ? `${Math.round(report.finance.dailyAddedKwh).toLocaleString('zh-CN')} kWh/日` : '—'} | 补盲与分流需求去重折算（情景估算） |`,
    `| 估算年净收益 | ${fmtNum(report.finance.annualNetRevenueWan, 1, ' 万元/年')} | 按全口径年充电量与净服务费边际折算 |`,
    `| ${paybackTitle} | ${fmtNum(report.finance.paybackYears, 1, ' 年')} | ${paybackDesc} |`,
    `| 内部收益率（IRR，10 年） | ${report.finance.irrPct !== null ? `${report.finance.irrPct.toFixed(1)}%` : '—'} | 10 年净现金流二分求解（无解显示 —） |`,
    `| 盈亏平衡日均单枪充电量 | ${report.finance.breakEvenDailyKwhPerGun !== null ? `${fmtCompactNumber(report.finance.breakEvenDailyKwhPerGun, 1)} 度/枪·天` : '—'} | 覆盖年运维、租金与 10 年直线折旧摊销 |`,
    `| 10 年折现 NPV | ${fmtSignedWan(report.finance.npv10Wan)} | 按生效折现率折现的 10 年累计净现值 |`,
    `| 回收期敏感性区间 | ${fmtPaybackRange(report.finance.paybackRangeYears)} | 保守 0.8× · 基准 1.0× · 乐观 1.2× 利用率 |`,
    `| 生效财务假设 | ${fmtFinanceAssumptions(report.finance.assumptions)} | ${assumptionsSourceNote} |`,
  )

  if (report.carbon) {
    lines.push(
      `| 年新增公共充电量 | ${report.carbon.annualAddedKwh.toLocaleString('zh-CN')} kWh/年 | 日均新增充电量 × 365（或 5:2 加权年化） |`,
      `| 替代燃油车行驶里程 | ${report.carbon.kmReplacedWan} 万公里/年 | 按百公里电耗 ${CARBON_SCENARIO_PARAMS.kwhPer100Km} kWh 折算 |`,
      `| **年净减碳量（情景估算）** | **${report.carbon.netCo2TonsPerYear} tCO2/年** | 等效节油约 ${report.carbon.gasolineLitersAvoided.toLocaleString('zh-CN')} 升、植树约 ${report.carbon.equivalentTrees.toLocaleString('zh-CN')} 棵 |`,
    )
  } else {
    lines.push('| 年净减碳量（情景估算） | — | 缺少日增充电量数据时不虚构减碳数值 |')
  }

  const gapText = report.optimality.isGreedyOptimal === true
    ? '0.00%（贪心解已达分支定界全局精确最优）'
    : (report.optimality.optimalityGapRatePct !== null
      ? `${report.optimality.optimalityGapRatePct.toFixed(2)}%（分支定界对照）`
      : '—（未执行精确对照）')

  lines.push(
    '',
    '## 6. 算法质量与 L5 敏感性核验',
    '',
    `- **贪心 vs 分支定界全局最优 Gap**：${gapText}`,
    `- **工程硬约束筛除候选项**：${report.optimality.rejectedCount !== null ? `${Math.round(report.optimality.rejectedCount)} 处` : '—'}`,
    report.optimality.sensitivityInsight ? `- **L5 性价比拐点分析**：${report.optimality.sensitivityInsight}` : null,
  )

  if (report.annualizedSocialCostCurve?.points?.length > 0) {
    const curve = report.annualizedSocialCostCurve
    lines.push(
      '',
      '### 按推荐站数 N 变化的年化综合社会成本权衡（万元/年）',
      '',
      `- **口径说明**：折现率 ${fmtCompactNumber((curve.discountRate ?? 0.08) * 100, 1)}% · 折旧期 ${curve.projectYears ?? 10} 年；网损成本：${curve.gridLossNote || '未含真实配网潮流 / 暂不计入'}。`,
      curve.optimalN != null ? `- **综合成本最低点**：建 ${curve.optimalN} 站（${fmtNum(curve.optimalTotalCostWan, 2, ' 万元/年')}）` : null,
      '',
      '| 推荐站数 N | 覆盖率 | 年化固定投资 | 年化运维 | 用户转移耗电 | 排队时间成本 | 年化综合总成本（万元/年） |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...curve.points.map(pt => `| ${pt.label}${pt.isOptimal ? ' ★' : ''} | ${fmtNum(pt.coveragePct, 1, '%')} | ${fmtNum(pt.annualizedCapexWan, 2)} | ${fmtNum(pt.annualOmWan, 2)} | ${fmtNum(pt.annualDetourEnergyWan, 2)} | ${fmtNum(pt.annualQueueTimeWan, 2)} | **${fmtNum(pt.totalAnnualCostWan, 2)}** |`),
    )
  }

  lines.push(
    '',
    '## 7. 口径边界与外业踏勘提示',
    '',
    `1. 需求指数与充电量均基于功能 POI 与情景参数测算，**不代表当地真实实测订单**；几何 ${report.thresholdMinutes} 分钟覆盖不等于高峰期容量完全满足。`,
    `2. 双碳估算采用华中区域电网统一情景系数：纯电 ${CARBON_SCENARIO_PARAMS.kwhPer100Km} kWh/100km，燃油 ${CARBON_SCENARIO_PARAMS.iceKgCo2PerKm} kgCO2/km，电网因子 ${CARBON_SCENARIO_PARAMS.gridKgCo2PerKwh} kgCO2/kWh，净减排 ${CARBON_SCENARIO_PARAMS.netKgCo2SavedPerKwh} kgCO2/kWh。`,
    '3. 拟选址候选位置仅为空间可达性与初步红线筛查结果，正式立项前须完成现场用地权属、配电台区余量与消防退距实测核验。',
  )

  return `${lines.filter(line => line !== null).join('\n')}\n`
}

/**
 * 将评估报告渲染为支持 @media print A4 排版与浏览器「另存为 PDF」的独立 HTML 页面。
 */
export function renderReportToPrintableHtml(report) {
  const siteRowsHtml = report.sites.length > 0
    ? report.sites.map(s => `
        <tr>
          <td>${s.index}</td>
          <td><code>${escapeHtml(s.id)}</code></td>
          <td><strong>${escapeHtml(s.name)}</strong></td>
          <td>${escapeHtml(s.tierLabel)}</td>
          <td>${escapeHtml(s.lng)}, ${escapeHtml(s.lat)}</td>
          <td>${s.gunCount !== null ? `${s.gunCount} 枪${s.gunPowerKw !== null ? ` × ${s.gunPowerKw} kW` : ''}` : '—'}</td>
          <td>${escapeHtml(fmtNum(s.capexWan, 1, ' 万'))}</td>
        </tr>`).join('')
    : '<tr><td colspan="7" class="muted">当前方案未包含新增站点（维持现状）。</td></tr>'

  const reliefRowsHtml = report.relief.relievedStations.length > 0
    ? `
      <table>
        <thead>
          <tr><th>既有站名称</th><th>建前负荷</th><th>建后负荷</th><th>负荷降幅</th><th>排队降幅</th></tr>
        </thead>
        <tbody>
          ${report.relief.relievedStations.map(st => `
            <tr>
              <td>${escapeHtml(st.name || st.id)}</td>
              <td>${escapeHtml(fmtNum(st.beforeLoadPct, 1, '%'))}</td>
              <td>${escapeHtml(fmtNum(st.afterLoadPct, 1, '%'))}</td>
              <td>${escapeHtml(fmtNum(st.loadDropPct, 1, '%'))}</td>
              <td>${escapeHtml(fmtNum(st.queueDropMin, 1, ' 分'))}</td>
            </tr>`).join('')}
        </tbody>
      </table>`
    : '<p class="muted">暂未附带既有站逐站分流明细（可在地图完成全区测算后重新保存导出）。</p>'

  const gapText = report.optimality.isGreedyOptimal === true
    ? '0.00%（已达全局最优）'
    : (report.optimality.optimalityGapRatePct !== null ? `${report.optimality.optimalityGapRatePct.toFixed(2)}%` : '—')

  const constraintCompareHtml = report.constraintComparison
    ? (() => {
        const cc = report.constraintComparison
        const reasonText = Array.isArray(cc.reasonCounts) && cc.reasonCounts.length > 0
          ? cc.reasonCounts.map(r => `${r.label} ${r.count}`).join(' · ')
          : '无淘汰'
        return `
      <h2>约束前 vs 约束后摘要对比</h2>
      <table>
        <thead><tr><th>口径</th><th>推荐站数</th><th>方案覆盖率</th><th>淘汰说明</th></tr></thead>
        <tbody>
          <tr><td>约束前（无硬约束基线）</td><td>${cc.before?.stationCount ?? '—'} 站</td><td>${escapeHtml(fmtNum(cc.before?.coveragePct, 1, '%'))}</td><td>—</td></tr>
          <tr><td><strong>约束后（当前硬约束）</strong></td><td><strong>${cc.after?.stationCount ?? '—'} 站</strong></td><td><strong>${escapeHtml(fmtNum(cc.after?.coveragePct, 1, '%'))}</strong></td><td>淘汰 ${cc.rejectedTotalCount ?? 0} 处（${escapeHtml(reasonText)}）</td></tr>
        </tbody>
      </table>`
      })()
    : ''

  const socialCostHtml = report.annualizedSocialCostCurve?.points?.length > 0
    ? (() => {
        const curve = report.annualizedSocialCostCurve
        const pts = curve.points
        const validTotals = pts.map(p => toFiniteOrNull(p.totalAnnualCostWan)).filter(v => v !== null)
        const maxVal = validTotals.length > 0 ? Math.max(...validTotals, 1) : 1
        const W = 540
        const H = 148
        const pL = 44
        const pR = 16
        const pT = 14
        const pB = 26
        const plotW = W - pL - pR
        const plotH = H - pT - pB
        const stepW = plotW / Math.max(1, pts.length)
        const barW = Math.min(34, stepW * 0.48)
        const yOf = val => pT + plotH - (Math.max(0, val) / maxVal) * plotH
        const linePts = []
        const barsSvg = pts.map((pt, idx) => {
          const cx = pL + stepW * (idx + 0.5)
          const x = cx - barW / 2
          const segs = [
            { val: toFiniteOrNull(pt.annualizedCapexWan) ?? 0, color: '#2563eb' },
            { val: toFiniteOrNull(pt.annualOmWan) ?? 0, color: '#60a5fa' },
            { val: toFiniteOrNull(pt.annualDetourEnergyWan) ?? 0, color: '#f59e0b' },
            { val: toFiniteOrNull(pt.annualQueueTimeWan) ?? 0, color: '#ef4444' },
            ...(curve.includeOptionalGridLoss ? [{ val: toFiniteOrNull(pt.annualGridLossWan) ?? 0, color: '#94a3b8' }] : []),
          ]
          let acc = 0
          const rects = segs.map(seg => {
            if (seg.val <= 0) return ''
            const yTop = yOf(acc + seg.val)
            const yBot = yOf(acc)
            acc += seg.val
            return `<rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, yBot - yTop).toFixed(1)}" fill="${seg.color}" opacity="0.86" />`
          }).join('')
          const total = toFiniteOrNull(pt.totalAnnualCostWan)
          if (total !== null) linePts.push({ cx, y: yOf(total), total, isOptimal: pt.isOptimal })
          return `${rects}<text x="${cx.toFixed(1)}" y="${(H - 8).toFixed(1)}" text-anchor="middle" font-size="10" fill="#475569">${escapeHtml(pt.label)}</text>`
        }).join('')
        const linePath = linePts.length >= 2
          ? `<path d="${linePts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.cx.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')}" fill="none" stroke="#0f172a" stroke-width="2" />`
          : ''
        const dotsSvg = linePts.map(p => `<circle cx="${p.cx.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.isOptimal ? 4.5 : 3}" fill="${p.isOptimal ? '#16a34a' : '#0f172a'}" stroke="#ffffff" stroke-width="1.2" />`).join('')
        return `
      <h2>4. 年化综合社会成本权衡曲线（按推荐站数 N · 万元/年）</h2>
      <p class="muted">统一量纲：万元/年 · 网损口径：${escapeHtml(curve.gridLossNote || '未含真实配网潮流 / 暂不计入')}${curve.optimalN != null ? ` · 综合最低：<strong>建 ${curve.optimalN} 站（${fmtNum(curve.optimalTotalCostWan, 2, ' 万/年')}）</strong>` : ''}</p>
      <svg viewBox="0 0 ${W} ${H}" style="width:100%;max-width:560px;height:auto;display:block;margin:6px 0 8px;" role="img" aria-label="按推荐站数年化综合社会成本堆叠与折线图">
        <line x1="${pL}" y1="${pT + plotH}" x2="${W - pR}" y2="${pT + plotH}" stroke="#cbd5e1" />
        <text x="${pL - 5}" y="${pT + 6}" text-anchor="end" font-size="9.5" fill="#64748b">${Math.round(maxVal)}</text>
        <text x="${pL - 5}" y="${pT + plotH}" text-anchor="end" font-size="9.5" fill="#64748b">0</text>
        ${barsSvg}
        ${linePath}
        ${dotsSvg}
      </svg>
      <table>
        <thead><tr><th>站数 N</th><th>覆盖率</th><th>年化固投</th><th>年化运维</th><th>转移耗电</th><th>排队时间</th><th>综合总额（万/年）</th></tr></thead>
        <tbody>
          ${pts.map(pt => `<tr><td>${escapeHtml(pt.label)}${pt.isOptimal ? ' ★' : ''}</td><td>${escapeHtml(fmtNum(pt.coveragePct, 1, '%'))}</td><td>${escapeHtml(fmtNum(pt.annualizedCapexWan, 2))}</td><td>${escapeHtml(fmtNum(pt.annualOmWan, 2))}</td><td>${escapeHtml(fmtNum(pt.annualDetourEnergyWan, 2))}</td><td>${escapeHtml(fmtNum(pt.annualQueueTimeWan, 2))}</td><td><strong>${escapeHtml(fmtNum(pt.totalAnnualCostWan, 2))}</strong></td></tr>`).join('')}
        </tbody>
      </table>`
      })()
    : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(report.planName)} - ChargeLink 选址规划评估报告</title>
  <style>
    @page { size: A4 portrait; margin: 16mm 15mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: "Microsoft YaHei", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif;
      color: #0f172a;
      background: #f8fafc;
      line-height: 1.55;
      font-size: 13px;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      padding: 28px 32px;
      border-radius: 12px;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
    }
    .toolbar {
      max-width: 820px;
      margin: 0 auto 14px;
      display: flex;
      justify-content: flex-end;
      gap: 10px;
    }
    .print-btn {
      padding: 8px 16px;
      border: none;
      border-radius: 8px;
      background: #2563eb;
      color: #fff;
      font-weight: 600;
      cursor: pointer;
    }
    .report-header {
      border-bottom: 2px solid #0f172a;
      padding-bottom: 12px;
      margin-bottom: 18px;
    }
    .brand { font-size: 11px; letter-spacing: 0.08em; color: #2563eb; font-weight: 700; text-transform: uppercase; }
    h1 { margin: 4px 0 8px; font-size: 20px; color: #0f172a; }
    .meta-bar { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: #475569; }
    .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 16px 0 20px; }
    .kpi-card { border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; background: #f8fafc; }
    .kpi-label { font-size: 11px; color: #64748b; }
    .kpi-val { font-size: 18px; font-weight: 700; color: #0f172a; margin-top: 2px; }
    .kpi-sub { font-size: 11px; color: #2563eb; margin-top: 2px; }
    h2 { font-size: 14px; margin: 18px 0 8px; padding-left: 8px; border-left: 3px solid #2563eb; color: #0f172a; }
    table { width: 100%; border-collapse: collapse; margin: 6px 0 12px; font-size: 12px; }
    th, td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; }
    th { background: #f1f5f9; font-weight: 600; color: #334155; }
    code { font-family: ui-monospace, Consolas, monospace; font-size: 11px; background: #f1f5f9; padding: 1px 4px; border-radius: 4px; }
    .callout { background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 10px 12px; font-size: 12px; color: #1e3a8a; margin: 8px 0; }
    .muted { color: #64748b; font-size: 12px; }
    .footer-note { margin-top: 18px; padding-top: 10px; border-top: 1px dashed #cbd5e1; font-size: 11px; color: #64748b; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .toolbar { display: none; }
      .sheet { box-shadow: none; padding: 0; max-width: none; }
      .kpi-card, th, .callout { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <button class="print-btn" onclick="window.print()">打印 / 另存为 PDF</button>
  </div>
  <article class="sheet">
    <header class="report-header">
      <div class="brand">ChargeLink · 新能源充电设施选址规划评估报告</div>
      <h1>${escapeHtml(report.planName)}</h1>
      <div class="meta-bar">
        <span>研究区：<strong>${escapeHtml(report.regionName)}</strong>（${escapeHtml(report.regionId)}）</span>
        <span>情景：<strong>${escapeHtml(report.scenarioLabel)}</strong></span>
        <span>口径：<strong>${escapeHtml(report.sitingModeLabel)}</strong></span>
        <span>车程阈值：<strong>${report.thresholdMinutes} 分钟</strong></span>
        <span>生成时间：${escapeHtml(report.generatedAt.slice(0, 19).replace('T', ' '))}</span>
      </div>
    </header>

    <section class="kpi-grid">
      <div class="kpi-card">
        ${report.coverage.rows.map(row => `<div class="kpi-label">${row.label} · ${formatGain(row.gain)}</div>
        <div class="kpi-val">${fmtNum(row.before, 1, '%')} → ${fmtNum(row.after, 1, '%')}</div>
        <div class="kpi-sub">建前 / 建后 / 总量：${row.detail}</div>`).join('')}
        <div class="kpi-sub">清零 ${report.coverage.blindClearedCount ?? '—'} 格</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">估算总投资 / 回本</div>
        <div class="kpi-val">${escapeHtml(fmtNum(report.finance.totalCapexWan, 1, ' 万'))}</div>
        <div class="kpi-sub">静态回本 ${escapeHtml(fmtNum(report.finance.paybackYears, 1, ' 年'))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">情景年净减碳</div>
        <div class="kpi-val">${report.carbon ? `${report.carbon.netCo2TonsPerYear} t` : '—'}</div>
        <div class="kpi-sub">${report.carbon ? `约等效植树 ${report.carbon.equivalentTrees} 棵` : '缺充电量暂未估算'}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">算法最优 Gap</div>
        <div class="kpi-val">${escapeHtml(gapText)}</div>
        <div class="kpi-sub">Gini ${escapeHtml(fmtNum(report.coverage.beforeGini, 3))} → ${escapeHtml(fmtNum(report.coverage.afterGini, 3))}</div>
      </div>
    </section>

    ${constraintCompareHtml}

    <h2>1. 推荐新增站点明细（共 ${report.sites.length} 站）</h2>
    <table>
      <thead>
        <tr><th>#</th><th>站点编号</th><th>站点名称</th><th>站型</th><th>WGS84 坐标</th><th>枪数配置</th><th>估算投资</th></tr>
      </thead>
      <tbody>${siteRowsHtml}</tbody>
    </table>

    <h2>2. 既有充电站减压与分流评估</h2>
    <p class="muted">受分流既有站：<strong>${report.relief.relievedStationCount !== null ? Math.round(report.relief.relievedStationCount) : '—'} 座</strong> · 退出过载（≥80%）：<strong>${report.relief.overloadRelievedCount !== null ? Math.round(report.relief.overloadRelievedCount) : '—'} 座</strong> · 寻桩与等待平均省时：<strong>${report.coverage.savedJourneyMin !== null ? `-${report.coverage.savedJourneyMin.toFixed(1)} 分钟` : '—'}</strong></p>
    ${reliefRowsHtml}

    <h2>3. 投资测算、配变容量与双碳情景效益</h2>
    <table>
      <tbody>
        <tr><th>估算总投资</th><td>${escapeHtml(fmtNum(report.finance.totalCapexWan, 1, ' 万元'))}</td><th>新增配变负荷</th><td>${report.finance.totalTransformerKva !== null ? `${Math.round(report.finance.totalTransformerKva)} kVA` : '—'}</td></tr>
        <tr><th>估算日增充电量</th><td>${report.finance.dailyAddedKwh !== null ? `${Math.round(report.finance.dailyAddedKwh).toLocaleString('zh-CN')} kWh/日` : '—'}</td><th>估算年净收益</th><td>${escapeHtml(fmtNum(report.finance.annualNetRevenueWan, 1, ' 万元/年'))}</td></tr>
        <tr><th>内部收益率（IRR，10 年）</th><td>${report.finance.irrPct !== null ? `${report.finance.irrPct.toFixed(1)}%` : '—'}</td><th>盈亏平衡日均单枪充电量</th><td>${report.finance.breakEvenDailyKwhPerGun !== null ? escapeHtml(`${fmtCompactNumber(report.finance.breakEvenDailyKwhPerGun, 1)} 度/枪·天`) : '—'}</td></tr>
        <tr><th>10 年折现 NPV</th><td>${escapeHtml(fmtSignedWan(report.finance.npv10Wan))}</td><th>回收期敏感性区间</th><td>${escapeHtml(fmtPaybackRange(report.finance.paybackRangeYears))}</td></tr>
        <tr><th>生效财务假设</th><td colspan="3">${escapeHtml(fmtFinanceAssumptions(report.finance.assumptions))}</td></tr>
        <tr><th>年替代燃油里程</th><td>${report.carbon ? `${report.carbon.kmReplacedWan} 万公里/年` : '—'}</td><th>年净减碳量（情景）</th><td>${report.carbon ? `${report.carbon.netCo2TonsPerYear} tCO2/年（节油 ${report.carbon.gasolineLitersAvoided.toLocaleString('zh-CN')} L）` : '—'}</td></tr>
      </tbody>
    </table>

    ${socialCostHtml}

    ${report.optimality.sensitivityInsight ? `<h2>5. L5 参数敏感性与拐点结论</h2><div class="callout">${escapeHtml(report.optimality.sensitivityInsight)}</div>` : ''}

    <footer class="footer-note">
      口径声明：需求指数、负荷与双碳减排均为情景估算（电网碳排因子 ${CARBON_SCENARIO_PARAMS.gridKgCo2PerKwh} kgCO2/kWh，净减排 ${CARBON_SCENARIO_PARAMS.netKgCo2SavedPerKwh} kgCO2/kWh），非当地实测订单与实测碳核算；候选站点立项前需开展用地权属、配变余量与消防退距外业核验。
    </footer>
  </article>
</body>
</html>`
}

export function downloadMarkdownAssessmentReport(planOrDraft, options = {}) {
  const report = buildSitingAssessmentReportData(planOrDraft, options)
  const md = renderReportToMarkdown(report)
  const filename = sanitizeExportFilename(`评估报告_${report.regionId}_${report.planName}`, 'md')
  const blob = new Blob([`\uFEFF${md}`], { type: 'text/markdown;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  return { report, filename }
}

export function openPrintablePdfAssessmentReport(planOrDraft, options = {}) {
  const report = buildSitingAssessmentReportData(planOrDraft, options)
  const html = renderReportToPrintableHtml(report)
  if (typeof window === 'undefined') return { ok: false, report }
  const popup = options.popup ?? window.open('', '_blank', 'width=960,height=840')
  if (!popup) {
    return { ok: false, blocked: true, report }
  }
  popup.document.open()
  popup.document.write(html)
  popup.document.close()
  popup.focus()
  setTimeout(() => {
    try {
      popup.print()
    } catch {
      // 用户可手动点击右上角打印按钮
    }
  }, 260)
  return { ok: true, report }
}
