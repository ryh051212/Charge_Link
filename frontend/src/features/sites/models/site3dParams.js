// 新增选址 3D 踏勘极简参数面板纯函数模型（零 DOM 依赖）：
// 1. 维护 3 套场景预设（社区补盲 / 标准建站 / 商圈超充）与当前配置匹配判定；
// 2. 汇总主面板底部实时估投、回本周期、局部减压与约束超限状态灯（ok / warn / danger）。

import { computeStationConfigMetrics, DEFAULT_SITE_STATION_CLEARANCE_M } from './siteSelection.js'

export const SITE_3D_PRESETS = [
  {
    key: 'community',
    label: '社区补盲',
    tier: 'micro',
    gunCount: 6,
    gunPowerKw: 60,
    landMode: 'coop',
    bufferRadiusM: 600,
    maxLandPricePerM2: 1800,
    bufferStationClearanceM: 200,
    maxBudgetWan: 150,
    maxTransformerKva: 800,
    maxQueueMinutes: 6,
  },
  {
    key: 'standard',
    label: '标准建站',
    tier: 'standard',
    gunCount: 10,
    gunPowerKw: 120,
    landMode: 'coop',
    bufferRadiusM: 1000,
    maxLandPricePerM2: null,
    bufferStationClearanceM: DEFAULT_SITE_STATION_CLEARANCE_M,
    maxBudgetWan: null,
    maxTransformerKva: null,
    maxQueueMinutes: null,
  },
  {
    key: 'hub',
    label: '商圈超充',
    tier: 'hub',
    gunCount: 20,
    gunPowerKw: 240,
    landMode: 'lease',
    bufferRadiusM: 1500,
    maxLandPricePerM2: null,
    bufferStationClearanceM: 300,
    maxBudgetWan: 450,
    maxTransformerKva: 2500,
    maxQueueMinutes: 15,
  },
]

function nullableEq(a, b) {
  return (a ?? null) === (b ?? null)
}

export function resolveActiveSite3dPreset({
  stationConfig = null,
  landMode = 'coop',
  bufferRadiusM = 1000,
  bufferStationClearanceM = DEFAULT_SITE_STATION_CLEARANCE_M,
  maxLandPricePerM2 = null,
  maxBudgetWan = null,
  maxTransformerKva = null,
  maxQueueMinutes = null,
} = {}) {
  const cfg = computeStationConfigMetrics(stationConfig || {})
  const matched = SITE_3D_PRESETS.find(preset => (
    cfg.tier === preset.tier
    && cfg.gunCount === preset.gunCount
    && cfg.gunPowerKw === preset.gunPowerKw
    && landMode === preset.landMode
    && Math.round(Number(bufferRadiusM) || 0) === preset.bufferRadiusM
    && Math.round(Number(bufferStationClearanceM) || 0) === preset.bufferStationClearanceM
    && nullableEq(maxLandPricePerM2, preset.maxLandPricePerM2)
    && nullableEq(maxBudgetWan, preset.maxBudgetWan)
    && nullableEq(maxTransformerKva, preset.maxTransformerKva)
    && nullableEq(maxQueueMinutes, preset.maxQueueMinutes)
  ))
  return matched ? matched.key : ''
}

export function buildSite3dEstimateSummary({
  candidate = null,
  stationConfig = null,
  decisionImpact = null,
  postImpact = null,
  localImpact = null,
  maxBudgetWan = null,
  maxTransformerKva = null,
  maxQueueMinutes = null,
} = {}) {
  const cfg = computeStationConfigMetrics(stationConfig || postImpact?.stationConfig || candidate?.stationConfig || {})
  const fin = decisionImpact?.finance || null
  const loadEcon = postImpact?.loadEcon || null

  const rawCostWan = fin?.totalCapexWan
    ?? loadEcon?.totalInvestWan
    ?? candidate?.estimatedTotalCostWan
    ?? cfg.equipmentCostWan
  const costWan = typeof rawCostWan === 'number' && Number.isFinite(rawCostWan)
    ? Math.round(rawCostWan)
    : Math.round(cfg.equipmentCostWan)

  const rawPayback = fin?.dynamicPaybackYears ?? fin?.staticPaybackYears ?? loadEcon?.paybackYears
  const paybackText = typeof rawPayback === 'number' && Number.isFinite(rawPayback)
    ? `${rawPayback.toFixed(1)} 年`
    : '待算'

  const rawReliefPct = localImpact?.summary?.anchorReliefPct
  const reliefText = typeof rawReliefPct === 'number' && Number.isFinite(rawReliefPct)
    ? `-${Math.round(Math.max(0, rawReliefPct))}%`
    : '—'

  const estKva = Number(loadEcon?.transformerKva ?? cfg.transformerKva)
  const rawQueue = postImpact?.queueSummary?.afterAvgQueueMin ?? decisionImpact?.journey?.afterQueue
  const estQueue = typeof rawQueue === 'number' && Number.isFinite(rawQueue) ? rawQueue : null

  const checks = [
    { cap: maxBudgetWan, est: costWan },
    { cap: maxTransformerKva, est: estKva },
    ...(estQueue !== null ? [{ cap: maxQueueMinutes, est: estQueue }] : []),
  ].filter(item => typeof item.cap === 'number' && Number.isFinite(item.cap) && item.cap > 0)

  let tone = 'ok'
  for (const item of checks) {
    const ratio = item.est / item.cap
    if (ratio > 1) {
      tone = 'danger'
      break
    }
    if (ratio >= 0.85) {
      tone = 'warn'
    }
  }

  return {
    costWan,
    paybackText,
    reliefText,
    tone,
    estKva: Math.round(estKva),
    estQueue: estQueue !== null ? Math.round(estQueue * 10) / 10 : null,
  }
}

export function countActiveAdvancedConstraints({
  landMode = 'coop',
  stationTier = 'standard',
  maxLandPricePerM2 = null,
  bufferStationClearanceM = DEFAULT_SITE_STATION_CLEARANCE_M,
  maxTransformerKva = null,
  maxQueueMinutes = null,
} = {}) {
  let count = 0
  if (stationTier !== 'standard') count += 1
  if (landMode !== 'coop') count += 1
  if (maxLandPricePerM2 != null) count += 1
  if (Math.round(Number(bufferStationClearanceM) || 0) !== DEFAULT_SITE_STATION_CLEARANCE_M) count += 1
  if (maxTransformerKva != null) count += 1
  if (maxQueueMinutes != null) count += 1
  return count
}
