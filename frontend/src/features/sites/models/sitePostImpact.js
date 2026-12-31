// 新增选址「建后影响评估」四维纯函数模型（零 Vue / DOM 依赖，支持小样例手算核对与单元测试）：
// 1. 空间覆盖与公平性对比：复用 L01 10 分钟纯道路矩阵 + 模块一需求，输出覆盖率、盲区清零、平均车程与基尼系数 Gini；
// 2. 既有站影响：以路网车程比较同一批网格的建前和建后服务站，复用模块二的负荷与排队估算；
// 3. 24h 负荷叠加与配电/投资测算：结合拟建站型功率、S04 负荷形态与情景参考地价，生成 24h 曲线、配变容量与静态回本参考；
// 4. 交通微循环与双碳环保估算：融合 S06 真实 8 情景路网 TTI（含入口缓冲段提示）、减少绕行里程与年等效 CO2 减排（标明情景估算）。

import {
  buildServiceHourlySeries,
} from '../../service/models/serviceHourlyCurve.js'
import {
  estimateStationLoadPct,
  parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'
import { estimateQueueWaitMinutes } from '../../service/models/serviceQueueModel.js'
import { computeStationServiceLoads } from '../../service/models/serviceStationLoad.js'
import { hasMatchingGridRoutes, scaleStationMinutesByGrid } from '../../service/models/twoStepAccess.js'
import {
  extractRoadFeatureScenarioView,
  ROAD_CONGESTION_STATUS,
} from '../../service/models/serviceRoadNetwork.js'
import { getGridChargingStartsByPeriod, getTimePeriodHourRange, TIME_PERIOD_LABELS } from '../../map/models/gridDemand.js'
import {
  computeStationConfigMetrics,
  estimateCandidateCapexBreakdown,
  estimateCandidateLandEconomics,
  evaluateSitePlan,
  findNearestSubstationInfo,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
  GRID_SIMULTANEITY_FACTOR,
  LAND_ACQUISITION_MODES,
} from './siteSelection.js'

// 复用 siteSelection.js 单一配变设计同时率常量（0.60），与单枪有效利用率（0.65）区分
const DC_SIMULTANEITY_FACTOR = GRID_SIMULTANEITY_FACTOR
const NET_SERVICE_MARGIN_YUAN_PER_KWH = 0.38
const ANNUAL_OPEX_RETENTION = 0.78
const CHARGING_SESSION_ENERGY_KWH = 36
const CHARGING_SESSION_MINUTES = 35
const DAYS_PER_YEAR = 365
const DAYS_PER_WEEK_BY_TYPE = { weekday: 5, weekend: 2 }
export const PLAN_FINANCE_SCENARIOS = Object.keys(DAYS_PER_WEEK_BY_TYPE).flatMap(dayType =>
  Object.keys(TIME_PERIOD_LABELS).map(timePeriod => ({ dayType, timePeriod, key: `${dayType}_${timePeriod}` })),
)
// 情景估算（与 siteReportBuilder.js 同源）：华中电网 0.5703 kg/kWh、电耗 16 kWh/100km vs 燃油 7.8L/100km * 2.30 kg/L -> 0.5510 kgCO2/kWh
const NET_CO2_KG_PER_KWH = 0.551
const DETOUR_CO2_KG_PER_KM = 0.145
const LAND_COOP_AMORTIZATION_FACTOR = 0.35
const UNREACHABLE_PENALTY_MINUTES = 30
const METERS_PER_DEG_LAT = (Math.PI * 6371008.8) / 180

// D3-A 可调财务假设默认值：未传或全默认时保持既有建后决策现金流口径不变。
export const DEFAULT_FINANCE_ASSUMPTIONS = Object.freeze({
  netServiceMarginYuanPerKwh: 0.38,
  opexRetentionRatio: 1, // 1 = 保持原默认现金流公式，0.5~1.2 可调净收益留存系数
  discountRatePct: 8,
  utilizationScenario: 'base', // 'conservative' (0.8) | 'base' (1.0) | 'optimistic' (1.2)
  gridUpgradeExtraWan: null, // 万元；null 表示未附加，0 表示显式 0 万（null !== 0）
  annualRentPerGunWan: null, // null = 沿用用地模式默认单枪年租
  revSharePct: null, // null = 沿用用地模式默认分成比例（0..100 百分数或 0..1）
  // 五项投资报价覆盖（万元）：null = 沿用算法估算，0 = 显式 0 万报价（null !== 0）
  equipCostWan: null,
  transformerCostWan: null,
  gridLineCostWan: null,
  civilCostWan: null,
  landCapexWan: null,
})

const FINANCE_CAPEX_OVERRIDE_KEYS = Object.freeze([
  'equipCostWan',
  'transformerCostWan',
  'gridLineCostWan',
  'civilCostWan',
  'landCapexWan',
])

const UTILIZATION_SCENARIO_FACTORS = Object.freeze({ conservative: 0.8, base: 1, optimistic: 1.2 })

function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function computeNpvAtRate(cashFlows, rate) {
  let npv = 0
  for (let i = 0; i < cashFlows.length; i += 1) {
    npv += cashFlows[i] / ((1 + rate) ** i)
  }
  return npv
}

// 10 年项目内部收益率（IRR）：在 [-95%, 500%] 区间二分求解 NPV(r)=0，无解时返回 null，绝不编造。
export function computeIrrPct(cashFlows) {
  if (!Array.isArray(cashFlows) || cashFlows.length < 2) return null
  const clean = cashFlows.map(v => (typeof v === 'number' && Number.isFinite(v) ? v : null))
  if (clean.some(v => v === null)) return null
  const capexWan = -clean[0]
  if (capexWan <= 0) return null
  const totalInflows = clean.slice(1).reduce((sum, value) => sum + value, 0)
  if (totalInflows <= 0) return null

  let low = -0.95
  let high = 5.0
  let npvLow = computeNpvAtRate(clean, low)
  let npvHigh = computeNpvAtRate(clean, high)
  if (npvLow === 0) return roundTo(low * 100, 1)
  if (npvHigh === 0) return roundTo(high * 100, 1)
  if (npvLow * npvHigh > 0) return null

  for (let i = 0; i < 200; i += 1) {
    const mid = (low + high) / 2
    const npvMid = computeNpvAtRate(clean, mid)
    if (Math.abs(npvMid) < 1e-9 || high - low < 1e-5) break
    if ((npvLow < 0 && npvMid < 0) || (npvLow > 0 && npvMid > 0)) {
      low = mid
      npvLow = npvMid
    } else {
      high = mid
    }
  }
  const pct = roundTo(((low + high) / 2) * 100, 1)
  return Object.is(pct, -0) ? 0 : pct
}

// 盈亏平衡日均单枪充电量（kWh/枪·天）：年净收益需覆盖年固定成本（维护 + 租金）与 10 年直线折旧摊销。
export function computeBreakEvenDailyKwhPerGun({
  totalCapexWan,
  totalGuns,
  annualMaintWan,
  annualRentWan,
  netServiceMarginYuanPerKwh,
  revShareRatio,
  opexRetentionRatio,
  years = 10,
} = {}) {
  const inputs = [
    totalCapexWan,
    totalGuns,
    annualMaintWan,
    annualRentWan,
    netServiceMarginYuanPerKwh,
    revShareRatio,
    opexRetentionRatio,
    years,
  ]
  if (inputs.some(value => typeof value !== 'number' || !Number.isFinite(value))) return null
  if (totalGuns <= 0 || years <= 0) return null
  const marginPerKwh = netServiceMarginYuanPerKwh * (1 - revShareRatio) * opexRetentionRatio
  if (marginPerKwh <= 0) return null
  const annualRequiredWan = annualMaintWan + annualRentWan + Math.max(0, totalCapexWan) / years
  if (!Number.isFinite(annualRequiredWan) || annualRequiredWan <= 0) return 0
  return roundTo((annualRequiredWan * 10000) / (marginPerKwh * DAYS_PER_YEAR * totalGuns), 1)
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

// 将外部传入的可调假设归一化为当前生效口径；null 与 0 严格区分，缺省时回落到默认值/用地模式默认值。
function normalizeFinanceAssumptions(rawAssumptions, modeMeta) {
  const raw = rawAssumptions && typeof rawAssumptions === 'object' ? rawAssumptions : {}
  const marginRaw = toFiniteNumberOrNull(raw.netServiceMarginYuanPerKwh)
  const netServiceMarginYuanPerKwh = marginRaw !== null && marginRaw >= 0
    ? marginRaw
    : DEFAULT_FINANCE_ASSUMPTIONS.netServiceMarginYuanPerKwh
  const retentionRaw = toFiniteNumberOrNull(raw.opexRetentionRatio)
  const opexRetentionRatio = retentionRaw !== null && retentionRaw > 0
    ? retentionRaw
    : DEFAULT_FINANCE_ASSUMPTIONS.opexRetentionRatio
  const discountRaw = toFiniteNumberOrNull(raw.discountRatePct)
  const discountRatePct = discountRaw !== null && discountRaw >= 0
    ? discountRaw
    : DEFAULT_FINANCE_ASSUMPTIONS.discountRatePct
  const utilizationScenario = typeof raw.utilizationScenario === 'string'
    && UTILIZATION_SCENARIO_FACTORS[raw.utilizationScenario] !== undefined
    ? raw.utilizationScenario
    : DEFAULT_FINANCE_ASSUMPTIONS.utilizationScenario
  const extraRaw = toFiniteNumberOrNull(raw.gridUpgradeExtraWan)
  const gridUpgradeExtraWan = extraRaw !== null && extraRaw >= 0 ? extraRaw : null
  const rentRaw = toFiniteNumberOrNull(raw.annualRentPerGunWan)
  const annualRentPerGunWan = rentRaw !== null && rentRaw >= 0 ? rentRaw : modeMeta.annualRentPerGunWan
  const shareRaw = toFiniteNumberOrNull(raw.revSharePct)
  const revSharePct = shareRaw === null
    ? modeMeta.revSharePct
    : clamp(shareRaw > 1 ? shareRaw / 100 : shareRaw, 0, 1)

  // 五项投资报价：仅非 null 且 >= 0（含 0）时视为有效自定义报价，其余回落为 null（沿用算法估算）。
  const capexQuotes = {}
  let hasCapexQuote = false
  for (const key of FINANCE_CAPEX_OVERRIDE_KEYS) {
    const quoteRaw = toFiniteNumberOrNull(raw[key])
    const quote = quoteRaw !== null && quoteRaw >= 0 ? quoteRaw : null
    capexQuotes[key] = quote
    if (quote !== null) hasCapexQuote = true
  }

  const isCustom = netServiceMarginYuanPerKwh !== DEFAULT_FINANCE_ASSUMPTIONS.netServiceMarginYuanPerKwh
    || opexRetentionRatio !== DEFAULT_FINANCE_ASSUMPTIONS.opexRetentionRatio
    || discountRatePct !== DEFAULT_FINANCE_ASSUMPTIONS.discountRatePct
    || utilizationScenario !== DEFAULT_FINANCE_ASSUMPTIONS.utilizationScenario
    || gridUpgradeExtraWan !== null
    || rentRaw !== null
    || shareRaw !== null
    || hasCapexQuote

  return {
    netServiceMarginYuanPerKwh,
    opexRetentionRatio,
    discountRatePct,
    utilizationScenario,
    gridUpgradeExtraWan,
    annualRentPerGunWan,
    revSharePct,
    ...capexQuotes,
    isCustom,
  }
}

function approxMetersBetween(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity
  const midLatRad = (((a[1] + b[1]) / 2) * Math.PI) / 180
  const dx = (a[0] - b[0]) * METERS_PER_DEG_LAT * Math.max(0.1, Math.cos(midLatRad))
  const dy = (a[1] - b[1]) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

// 离散基尼系数（支持可选权重数组 weights，实现按需求加权的空间公平性测算）：
// G_w = sum_i sum_j w_i w_j |x_i - x_j| / (2 * W * sum_i w_i x_i)
export function computeGiniCoefficient(values = [], weights = null) {
  const hasWeights = Array.isArray(weights) && weights.length === values.length
  const pairs = []
  let totalWeight = 0
  let weightedValueSum = 0

  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) continue
    const w = hasWeights
      ? (typeof weights[i] === 'number' && Number.isFinite(weights[i]) && weights[i] > 0 ? weights[i] : 0)
      : 1
    if (w <= 0) continue
    pairs.push({ v, w })
    totalWeight += w
    weightedValueSum += w * v
  }

  if (pairs.length <= 1 || totalWeight <= 1e-9 || weightedValueSum <= 1e-9) return 0

  pairs.sort((a, b) => a.v - b.v)
  let cumWeight = 0
  let numerator = 0
  for (let i = 0; i < pairs.length; i += 1) {
    const { v, w } = pairs[i]
    cumWeight += w
    numerator += w * v * (2 * cumWeight - w - totalWeight)
  }
  return roundTo(clamp(numerator / (totalWeight * weightedValueSum), 0, 1), 3)
}

// 生成洛伦兹曲线采样点（x: 累计网格占比 0..1, y: 累计可达性得分占比 0..1）
export function computeLorenzCurve(values = [], segmentCount = 10) {
  const clean = values.filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
  const n = clean.length
  if (n === 0) return [{ x: 0, y: 0 }, { x: 1, y: 1 }]
  const total = clean.reduce((sum, v) => sum + v, 0)
  if (total <= 1e-9) return [{ x: 0, y: 0 }, { x: 1, y: 1 }]

  const sorted = [...clean].sort((a, b) => a - b)
  const prefix = [0]
  for (let i = 0; i < n; i += 1) {
    prefix.push(prefix[i] + sorted[i])
  }

  const steps = Math.max(2, Math.min(n, segmentCount))
  const points = []
  for (let s = 0; s <= steps; s += 1) {
    const idx = Math.round((s / steps) * n)
    points.push({
      x: roundTo(idx / n, 3),
      y: roundTo(prefix[idx] / total, 3),
    })
  }
  return points
}

// 按现状车程圈层聚合建前/建后平均车程（核心 / 近圈 / 边缘 / 盲区），展示长尾困难区的改善幅度
export function computeZoneAccessibilityComparison(gridDemandChanges = []) {
  const buckets = [
    { key: 'core', label: '核心区 (≤4分)', test: row => row.baselineCovered && row.beforeMinutes !== null && row.beforeMinutes <= 4 },
    { key: 'near', label: '近圈 (4–7分)', test: row => row.baselineCovered && row.beforeMinutes !== null && row.beforeMinutes > 4 && row.beforeMinutes <= 7 },
    { key: 'edge', label: '边缘区 (7–10分)', test: row => row.baselineCovered && row.beforeMinutes !== null && row.beforeMinutes > 7 },
    { key: 'blind', label: '现状盲区 (>10分)', test: row => !row.baselineCovered },
  ]

  return buckets.map(bucket => {
    const rows = gridDemandChanges.filter(bucket.test)
    const validRows = rows.filter(r => typeof r.beforeMinutes === 'number' && typeof r.afterMinutes === 'number')
    const count = rows.length
    if (validRows.length === 0) {
      return { key: bucket.key, label: bucket.label, gridCount: count, beforeAvgMin: null, afterAvgMin: null, dropMin: 0 }
    }
    const beforeAvgMin = roundTo(validRows.reduce((s, r) => s + r.beforeMinutes, 0) / validRows.length, 2)
    const afterAvgMin = roundTo(validRows.reduce((s, r) => s + r.afterMinutes, 0) / validRows.length, 2)
    return {
      key: bucket.key,
      label: bucket.label,
      gridCount: count,
      beforeAvgMin,
      afterAvgMin,
      dropMin: roundTo(Math.max(0, beforeAvgMin - afterAvgMin), 2),
    }
  })
}

// 逐站累加计算边际覆盖递增序列（K = 0..selectedCandidateIds.length）
export function computeMarginalCoverageSeries({
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  selectedCandidateIds = [],
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
}) {
  const uniqueIds = [...new Set(selectedCandidateIds.filter(Boolean))]
  const series = []
  let prevPct = null

  for (let k = 0; k <= uniqueIds.length; k += 1) {
    const subset = uniqueIds.slice(0, k)
    const evalResult = evaluateSitePlan({
      zoneGridIds,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      selectedCandidateIds: subset,
      travelLimitMinutes,
    })
    const coveragePct = k === 0 ? evalResult.baselineCoveragePct : evalResult.planCoveragePct
    const marginalGainPct = prevPct === null ? 0 : roundTo(Math.max(0, coveragePct - prevPct), 1)
    prevPct = coveragePct
    series.push({
      step: k,
      candidateId: k === 0 ? null : uniqueIds[k - 1],
      coveragePct,
      marginalGainPct,
      uncoveredCount: evalResult.uncoveredGridCount,
    })
  }
  return series
}

function resolvePeriodPeakHour(series, timePeriod) {
  const range = getTimePeriodHourRange(timePeriod)
  let bestHour = range.defaultHour
  let bestLoad = -1
  for (const h of series.hours || []) {
    if (h.hour < range.startHour || h.hour > range.endHour) continue
    if (Number.isFinite(h.loadPct) && h.loadPct > bestLoad) {
      bestLoad = h.loadPct
      bestHour = h.hour
    }
  }
  return {
    hour: bestHour,
    baseLoadPct: bestLoad >= 0 ? bestLoad : null,
  }
}

// 路程相同时保留先按编号排序的方案站，让网格归属不随站点选择顺序变化。
function findFastestPlanStation(stations, gridId, travelLimitMinutes) {
  let fastest = null
  for (const station of stations) {
    const minutes = station.minutesByGrid[gridId]
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > travelLimitMinutes) continue
    if (!fastest || minutes < fastest.minutes) fastest = { station, minutes }
  }
  return fastest
}

function estimateDiversionShare(beforeMinutes, afterMinutes) {
  if (!Number.isFinite(beforeMinutes) || beforeMinutes <= afterMinutes) return 0
  return Math.min(0.34, 0.42 * (beforeMinutes - afterMinutes) / beforeMinutes)
}

// 维度 1：空间覆盖与公平性对比（L01 10 分钟纯道路矩阵 + 模块一需求，支持单站或任意多站组合方案）
export function computeSpatialCoverageAndEquity({
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  demandSnapshot = null,
  selectedCandidateIds = [],
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
}) {
  const afterEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds,
    travelLimitMinutes,
  })

  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null

  // 统计建前 vs 建后平均到站车程与空间可达性基尼系数
  let beforeTimeWeightedSum = 0
  let afterTimeWeightedSum = 0
  let timeWeightTotal = 0
  let improvedGridCount = 0
  let unlockedUnreachableCount = 0
  let totalSavedMinutes = 0

  const beforeAccessScores = []
  const afterAccessScores = []
  const accessWeights = []
  let hasPositiveAccessWeight = false

  const positiveDemands = zoneGridIds
    .map(gid => demandByGridId[gid])
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b)
  const highDemandFloor = positiveDemands.length > 0
    ? positiveDemands[Math.floor(positiveDemands.length * 0.6)]
    : 10
  const maxDemand = positiveDemands.length > 0
    ? Math.max(1, positiveDemands[positiveDemands.length - 1])
    : 1
  const gridDemandChanges = []

  let highDemandZeroBefore = 0
  let highDemandZeroImproved = 0

  for (const gid of zoneGridIds) {
    const state = afterEval.gridStates[gid]
    if (!state) continue
    const demand = state.demandValue > 0 ? state.demandValue : 0
    const demandNorm = clamp(demand / maxDemand, 0, 1)
    const weight = demand > 0 ? demand : 1

    const bMin = state.baselineMinutes
    const aMin = state.effectiveMinutes

    // 可达性得分：车程越短越高；不可达格按 30 分钟探索上限给低分（对齐 MAX_EXPLORE_SEC = 1800s）
    const bScore = typeof bMin === 'number' && Number.isFinite(bMin)
      ? 1 / Math.max(1.5, bMin)
      : 1 / UNREACHABLE_PENALTY_MINUTES
    const aScore = typeof aMin === 'number' && Number.isFinite(aMin)
      ? 1 / Math.max(1.5, aMin)
      : 1 / UNREACHABLE_PENALTY_MINUTES
    beforeAccessScores.push(bScore)
    afterAccessScores.push(aScore)
    accessWeights.push(demand)
    if (demand > 0) hasPositiveAccessWeight = true

    const beforeReachable = typeof bMin === 'number' && Number.isFinite(bMin)
    const afterReachable = typeof aMin === 'number' && Number.isFinite(aMin)
    let dropMin = 0
    if (beforeReachable) {
      const effectiveAfter = afterReachable ? aMin : bMin
      beforeTimeWeightedSum += bMin * weight
      afterTimeWeightedSum += effectiveAfter * weight
      timeWeightTotal += weight
      if (effectiveAfter < bMin) dropMin = bMin - effectiveAfter
    } else if (afterReachable) {
      // 建前路网不可达、建后被新站解锁可达的盲区格按 30 分钟基线惩罚计入平均车程改善
      const effectiveBefore = Math.max(UNREACHABLE_PENALTY_MINUTES, aMin)
      beforeTimeWeightedSum += effectiveBefore * weight
      afterTimeWeightedSum += aMin * weight
      timeWeightTotal += weight
      dropMin = Math.max(0, effectiveBefore - aMin)
      unlockedUnreachableCount += 1
    }
    if (dropMin > 0.05) {
      improvedGridCount += 1
      totalSavedMinutes += dropMin
    }

    const detail = detailsMap?.get(gid) || null
    const existingStationCount = Array.isArray(detail?.stations) ? detail.stations.length : null
    if (existingStationCount === 0 && demand >= highDemandFloor) {
      highDemandZeroBefore += 1
      if ((!state.baselineCovered && state.coveredAfter) || dropMin >= 1.2) {
        highDemandZeroImproved += 1
      }
    }

    // 供需压力指数（0..1）：高需求 + 长车程/盲区 = 高压；补盲或缩短到站车程后压力显著回落
    const bStrain = !state.baselineCovered
      ? 1
      : clamp(((typeof bMin === 'number' ? bMin : 10) - 1.5) / 8.5, 0.12, 0.95)
    const aStrain = !state.coveredAfter
      ? 1
      : clamp(((typeof aMin === 'number' ? aMin : 10) - 1.5) / 8.5, 0.12, 0.95)
    const beforePressure = roundTo(demandNorm * (0.35 + 0.65 * bStrain), 3)
    const afterPressure = roundTo(demandNorm * (0.35 + 0.65 * aStrain), 3)
    const newlyCovered = !state.baselineCovered && Boolean(state.coveredAfter)
    gridDemandChanges.push({
      gridId: gid,
      demand: roundTo(demand, 1),
      demandNorm: roundTo(demandNorm, 3),
      beforeMinutes: typeof bMin === 'number' ? roundTo(bMin, 1) : null,
      afterMinutes: typeof aMin === 'number' ? roundTo(aMin, 1) : null,
      dropMin: roundTo(dropMin, 1),
      baselineCovered: Boolean(state.baselineCovered),
      coveredAfter: Boolean(state.coveredAfter),
      newlyCovered,
      beforePressure,
      afterPressure,
      pressureDrop: roundTo(Math.max(0, beforePressure - afterPressure), 3),
    })
  }

  const beforeAvgMinutes = timeWeightTotal > 0 ? roundTo(beforeTimeWeightedSum / timeWeightTotal, 2) : null
  const afterAvgMinutes = timeWeightTotal > 0 ? roundTo(afterTimeWeightedSum / timeWeightTotal, 2) : null
  const avgMinutesDrop = (beforeAvgMinutes !== null && afterAvgMinutes !== null)
    ? roundTo(Math.max(0, beforeAvgMinutes - afterAvgMinutes), 2)
    : 0

  const giniWeights = hasPositiveAccessWeight ? accessWeights : null
  const beforeGini = computeGiniCoefficient(beforeAccessScores, giniWeights)
  const afterGini = computeGiniCoefficient(afterAccessScores, giniWeights)
  const giniDelta = roundTo(afterGini - beforeGini, 3)

  const lorenzCurve = {
    before: computeLorenzCurve(beforeAccessScores),
    after: computeLorenzCurve(afterAccessScores),
  }
  const zoneAccessibilityBars = computeZoneAccessibilityComparison(gridDemandChanges)
  const marginalCoverageSeries = computeMarginalCoverageSeries({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds,
    travelLimitMinutes,
  })

  const baselineBlindCount = afterEval.newlyCoveredGridCount + afterEval.uncoveredGridCount
  const afterBlindCount = afterEval.uncoveredGridCount

  return {
    beforeCoveragePct: afterEval.baselineCoveragePct,
    demandBasis: afterEval.demandBasis,
    afterCoveragePct: afterEval.planCoveragePct,
    gainPctPoints: afterEval.gainPctPoints,
    baselineBlindCount,
    afterBlindCount,
    newlyCoveredGridCount: afterEval.newlyCoveredGridCount,
    beforeAvgMinutes,
    afterAvgMinutes,
    avgMinutesDrop,
    improvedGridCount,
    unlockedUnreachableCount,
    totalSavedMinutes: roundTo(totalSavedMinutes, 1),
    beforeGini,
    afterGini,
    giniDelta,
    lorenzCurve,
    zoneAccessibilityBars,
    marginalCoverageSeries,
    equityImproved: giniDelta < -0.001 || highDemandZeroImproved > 0,
    highDemandZeroBefore,
    highDemandZeroImproved,
    highDemandZeroAfter: Math.max(0, highDemandZeroBefore - highDemandZeroImproved),
    gridDemandChanges,
    evaluation: afterEval,
  }
}

// 按负荷回落幅度与排队缩短时长划分对周边既有老站的分流影响等级（用于主地图连线颜色/线宽分级）
export function classifyReliefImpactTier({ loadDropPct = 0, queueDropMin = 0 } = {}) {
  if (loadDropPct >= 14 || queueDropMin >= 3) {
    return {
      key: 'strong',
      label: '强减压',
      strokeColor: '#059669',
      fillColor: '#10b981',
      strokeWeight: 3.4,
      strokeOpacity: 0.94,
      dashArray: [10, 4],
      ringRadius: 13,
      ringStrokeWeight: 2.8,
      ringFillOpacity: 0.28,
    }
  }
  if (loadDropPct >= 8 || queueDropMin >= 1) {
    return {
      key: 'medium',
      label: '中减压',
      strokeColor: '#0284c7',
      fillColor: '#38bdf8',
      strokeWeight: 2.3,
      strokeOpacity: 0.84,
      dashArray: [6, 5],
      ringRadius: 10.5,
      ringStrokeWeight: 2.1,
      ringFillOpacity: 0.22,
    }
  }
  return {
    key: 'mild',
    label: '轻分流',
    strokeColor: '#64748b',
    fillColor: '#94a3b8',
    strokeWeight: 1.5,
    strokeOpacity: 0.72,
    dashArray: [3, 5],
    ringRadius: 8.5,
    ringStrokeWeight: 1.6,
    ringFillOpacity: 0.16,
  }
}

export const MAX_VISIBLE_RELIEF_LINES = 10
export const MAX_VISIBLE_MILD_FALLBACK = 6

/**
 * 筛选主图默认绘制的分流连线站点（底层 relievedStations 完整保留给统计与报告）：
 * 1. 仅保留存在真实 10 分钟共享需求格连线（destinations 非空）的站点；
 * 2. 若存在「强减压 / 中减压」，仅绘制显著减压站点（按分流辆数降序取前 10 座）；
 * 3. 否则仅展示分流最显著的前 6 座「轻分流」站点，避免全城灰虚线蛛网。
 */
export function selectVisibleReliefStations(
  relievedStations = [],
  { maxLines = MAX_VISIBLE_RELIEF_LINES, maxMildFallback = MAX_VISIBLE_MILD_FALLBACK } = {},
) {
  const valid = (Array.isArray(relievedStations) ? relievedStations : []).filter(item => (
    Array.isArray(item?.coordinates)
    && item.coordinates.length >= 2
    && Array.isArray(item?.destinations)
    && item.destinations.some(dest => Array.isArray(dest?.coordinates) && dest.coordinates.length >= 2)
  ))
  const byImpact = (a, b) => (
    (Number(b?.shiftedOwners) || 0) - (Number(a?.shiftedOwners) || 0)
    || (Number(b?.loadDropPct) || 0) - (Number(a?.loadDropPct) || 0)
    || String(a?.id || '').localeCompare(String(b?.id || ''))
  )
  const significant = valid
    .filter(item => item.impactTier === 'strong' || item.impactTier === 'medium')
    .sort(byImpact)
  if (significant.length > 0) return significant.slice(0, maxLines)
  return [...valid].sort(byImpact).slice(0, maxMildFallback)
}

// 按同一批网格比较全部新站，把每格潜在车主计入至多一条分流关系。
// 当提供 stationMinutesByGrid（真实路网 OD 矩阵）且与需求网格对齐时，采用模块二/三统一的
// 双通道 E2SFCA（computeStationServiceLoads）做建前/建后重算；无矩阵时显性回退到车程分流估算。
export function computePlanStationRelief({
  candidates = [],
  stationConfig = null,
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandSnapshot = null,
  stations = [],
  dayType = 'weekday',
  timePeriod = 'morning',
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  stationMinutesByGrid = null,
  trafficFactor = 1,
  longReliabilityById = null,
  candidateTravelAlreadyScaled = true,
  serviceSeries = buildServiceHourlySeries(dayType, { stations, vehicleScaleFactor: demandSnapshot?.vehicleScaleFactor }),
} = {}) {
  const { hour: evalHour, baseLoadPct } = resolvePeriodPeakHour(serviceSeries, timePeriod)
  const evalClock = `${String(evalHour).padStart(2, '0')}:00`
  const report = {
    status: 'unavailable',
    reliefBasis: 'unavailable',
    reliefBasisLabel: '暂无可用建后分流数据',
    evalHour,
    evalClock,
    relievedStations: [],
    shiftedOwners: 0,
    infillOwners: 0,
    avgLoadDropPct: 0,
    maxQueueDropMin: 0,
    overloadedRelievedCount: 0,
  }
  if (candidates.length === 0) return { ...report, status: 'baseline', reliefBasis: 'baseline', reliefBasisLabel: '现状基线' }
  if (candidates.some(candidate => !candidateTravelMinutes[candidate.id])) return report

  const details = demandSnapshot?.detailsByGridId
  if (!(details instanceof Map)) return report

  const existingStations = new Map()
  for (const station of stations) {
    if (!station?.id || station.insideBoundary === false || station.publicAccess === false || station.statusKey === 'unavailable') continue
    const { dcGuns, acGuns } = station
    const coordinates = station.coordinates || [station.lng, station.lat]
    if ((dcGuns ?? 0) + (acGuns ?? 0) <= 0 || !Array.isArray(coordinates) || !Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) continue
    const mask = parseOpeningHoursMask(station)
    if (mask.known && !mask.hours[evalHour]) continue
    existingStations.set(String(station.id), { station, coordinates, baselineOwners: 0, destinations: [] })
  }

  const period = getTimePeriodHourRange(timePeriod)
  const periodMinutes = (period.endHour - period.startHour + 1) * 60
  const newStations = candidates.map(candidate => {
    const config = computeStationConfigMetrics(candidate.stationConfig || stationConfig || {})
    return {
      candidate,
      config,
      minutesByGrid: candidateTravelMinutes[candidate.id],
      // 情景容量上限假设每名分流车主使用一次快充，平均占用充电枪 35 分钟。
      ownerCapacity: config.gunCount * periodMinutes / CHARGING_SESSION_MINUTES,
      requestedOwners: 0,
    }
  }).sort((a, b) => a.candidate.id.localeCompare(b.candidate.id))

  // 优先走统一双通道 E2SFCA 建前/建后重算（把拟建候选站作为在服站并入同一套站表和路网矩阵）
  const canUseUnifiedE2sfca = Boolean(
    stationMinutesByGrid
    && typeof stationMinutesByGrid === 'object'
    && hasMatchingGridRoutes(details, stationMinutesByGrid),
  )
  if (canUseUnifiedE2sfca) {
    const safeTraffic = Number.isFinite(trafficFactor) && trafficFactor > 0 ? trafficFactor : 1
    const scaledExistingRoutes = scaleStationMinutesByGrid(stationMinutesByGrid, safeTraffic)
    const beforeLoads = computeStationServiceLoads({
      demandSnapshot,
      stations,
      stationMinutesByGrid: scaledExistingRoutes,
      dayType,
      timePeriod,
      reliabilityById: longReliabilityById,
      trafficFactor: 1,
    })
    if (beforeLoads?.source === 'network') {
      const virtualStations = newStations.map(({ candidate, config }) => {
        const virtualId = `__cand__${candidate.id}`
        const transformerCapKva = Number.isFinite(Number(candidate.transformerCapacityKva)) && Number(candidate.transformerCapacityKva) >= 0
          ? Number(candidate.transformerCapacityKva)
          : config.transformerKva
        return {
          id: virtualId,
          name: candidate.name || candidate.code || candidate.id,
          coordinates: candidate.coordinates,
          insideBoundary: true,
          publicAccess: true,
          statusKey: 'available',
          openingHours: candidate.openingHours || '00:00-24:00',
          dcGuns: config.dcGunCount,
          acGuns: config.acGunCount,
          effectiveGuns: config.gunCount,
          gunCount: config.gunCount,
          dcGunRatedKw: config.dcGunCount > 0 ? config.gunPowerKw : 0,
          acGunRatedKw: config.acGunCount > 0 ? 7 : 0,
          simultaneousFactor: GRID_SIMULTANEITY_FACTOR,
          installedPowerKw: config.totalPowerKw,
          siteCapacityLimitKw: transformerCapKva * 0.9,
        }
      })

      const afterRoutes = {}
      const allGridIds = new Set([...Object.keys(scaledExistingRoutes), ...zoneGridIds])
      for (const gid of allGridIds) {
        const baseMap = scaledExistingRoutes[gid]
        const mergedMap = baseMap && typeof baseMap === 'object' ? { ...baseMap } : {}
        for (const item of newStations) {
          const rawMin = item.minutesByGrid?.[gid]
          if (typeof rawMin === 'number' && Number.isFinite(rawMin) && rawMin >= 0) {
            mergedMap[`__cand__${item.candidate.id}`] = candidateTravelAlreadyScaled ? rawMin : rawMin * safeTraffic
          }
        }
        afterRoutes[gid] = mergedMap
      }

      const afterLoads = computeStationServiceLoads({
        demandSnapshot,
        stations: [...stations, ...virtualStations],
        stationMinutesByGrid: afterRoutes,
        dayType,
        timePeriod,
        reliabilityById: longReliabilityById,
        trafficFactor: 1,
      })

      if (afterLoads?.source === 'network') {
        // 统计各老站关联网格与新站之间的归属权重（供地图分流连线与补盲增量统计）
        let totalInfillVehicles = 0
        const stationDestWeights = new Map()
        for (const gid of new Set(zoneGridIds)) {
          const detail = details.get(gid)
          const demandVehicles = detail?.estimatedChargingVehicles ?? detail?.estimatedOwnerScale ?? 0
          const baseRoutes = scaledExistingRoutes[gid] || {}
          const reachableExistingIds = Object.entries(baseRoutes)
            .filter(([sid, m]) => existingStations.has(String(sid)) && typeof m === 'number' && Number.isFinite(m) && m <= travelLimitMinutes)
            .map(([sid]) => String(sid))

          const fastest = findFastestPlanStation(newStations, gid, travelLimitMinutes)
          if (reachableExistingIds.length === 0) {
            if (fastest && demandVehicles > 0) totalInfillVehicles += demandVehicles
            continue
          }
          if (!fastest || demandVehicles <= 0) continue
          for (const sid of reachableExistingIds) {
            let weightsByCand = stationDestWeights.get(sid)
            if (!weightsByCand) {
              weightsByCand = new Map()
              stationDestWeights.set(sid, weightsByCand)
            }
            const cid = fastest.station.candidate.id
            weightsByCand.set(cid, (weightsByCand.get(cid) || 0) + demandVehicles)
          }
        }

        const candById = new Map(newStations.map(item => [item.candidate.id, item.candidate]))
        const relievedStations = []
        for (const [sid, { station, coordinates }] of existingStations.entries()) {
          const beforeRow = beforeLoads.byId.get(sid)
          const afterRow = afterLoads.byId.get(sid)
          if (beforeRow?.loadPct == null || afterRow?.loadPct == null) continue
          const beforeLoadPct = roundTo(beforeRow.loadPct, 1)
          const afterLoadPct = roundTo(afterRow.loadPct, 1)
          const loadDropPct = roundTo(Math.max(0, beforeLoadPct - afterLoadPct), 1)
          const beforeAlloc = typeof beforeRow.allocatedVehicles === 'number' && Number.isFinite(beforeRow.allocatedVehicles)
            ? beforeRow.allocatedVehicles
            : 0
          const afterAlloc = typeof afterRow.allocatedVehicles === 'number' && Number.isFinite(afterRow.allocatedVehicles)
            ? afterRow.allocatedVehicles
            : 0
          const shiftedVehicles = Math.max(0, beforeAlloc - afterAlloc)
          if (shiftedVehicles <= 0.05 && loadDropPct < 0.1) continue

          const offloadPct = beforeAlloc > 1e-6
            ? roundTo((shiftedVehicles / beforeAlloc) * 100, 1)
            : (beforeLoadPct > 1e-6 ? roundTo((loadDropPct / beforeLoadPct) * 100, 1) : 0)

          const weightsByCand = stationDestWeights.get(sid)
          const destinations = []
          if (weightsByCand && weightsByCand.size > 0) {
            const totalW = [...weightsByCand.values()].reduce((s, v) => s + v, 0)
            for (const [cid, w] of weightsByCand.entries()) {
              const cand = candById.get(cid)
              if (!cand) continue
              destinations.push({
                id: cand.id,
                code: cand.code || cand.id,
                coordinates: cand.coordinates,
                shiftedOwners: totalW > 0 ? roundTo(shiftedVehicles * (w / totalW), 2) : 0,
              })
            }
          }
          // 无直接 10 分钟共享需求格时保持 destinations=[]，不兜底强连到第 1 座新站

          const queueInputs = {
            isOpen: true,
            statusKey: station.statusKey,
            dcGuns: station.dcGuns,
            acGuns: station.acGuns,
            effectiveGuns: station.effectiveGuns,
            dcGunRatedKw: station.dcGunRatedKw,
            acGunRatedKw: station.acGunRatedKw,
          }
          const beforeQueue = estimateQueueWaitMinutes({ ...queueInputs, currentLoadPct: beforeLoadPct })
          const afterQueue = estimateQueueWaitMinutes({ ...queueInputs, currentLoadPct: afterLoadPct })
          const beforeQueueMin = beforeQueue.estimatedMinutes
          const afterQueueMin = afterQueue.estimatedMinutes
          const queueDropMin = beforeQueueMin !== null && afterQueueMin !== null
            ? roundTo(beforeQueueMin - afterQueueMin, 1)
            : null
          const impact = classifyReliefImpactTier({ loadDropPct, queueDropMin })

          relievedStations.push({
            id: station.id,
            name: station.name || station.id,
            coordinates,
            destinations,
            totalGuns: (station.dcGuns ?? 0) + (station.acGuns ?? 0),
            shiftedOwners: roundTo(shiftedVehicles, 2),
            offloadPct,
            beforeLoadPct,
            afterLoadPct,
            loadDropPct,
            beforeQueueMin,
            afterQueueMin,
            queueDropMin,
            beforeQueueLabel: beforeQueue.displayValue,
            afterQueueLabel: afterQueue.displayValue,
            wasOverloaded: beforeLoadPct >= 85,
            impactTier: impact.key,
            impactLabel: impact.label,
            impactColor: impact.strokeColor,
            impactStyle: impact,
          })
        }
        relievedStations.sort((a, b) => b.shiftedOwners - a.shiftedOwners || a.id.localeCompare(b.id))

        return {
          ...report,
          status: 'ready',
          reliefBasis: 'e2sfca_recompute',
          reliefBasisLabel: '双通道 E2SFCA 建后重算',
          relievedStations,
          shiftedOwners: roundTo(relievedStations.reduce((sum, row) => sum + row.shiftedOwners, 0), 2),
          infillOwners: roundTo(totalInfillVehicles, 1),
          avgLoadDropPct: relievedStations.length > 0
            ? roundTo(relievedStations.reduce((sum, row) => sum + row.loadDropPct, 0) / relievedStations.length, 1)
            : 0,
          maxQueueDropMin: relievedStations.reduce((max, row) => Math.max(max, row.queueDropMin ?? 0), 0),
          overloadedRelievedCount: relievedStations.filter(row => row.wasOverloaded && row.afterLoadPct < 85).length,
        }
      }
    }
  }

  if (baseLoadPct === null) return report

  const transfers = []
  let comparableGrids = 0
  let totalInfillOwners = 0
  for (const gridId of new Set(zoneGridIds)) {
    const baseline = gridBaselines[gridId]
    const ownerScale = details.get(gridId)?.estimatedOwnerScale
    const existing = existingStations.get(String(baseline?.baselineStationId))
    const beforeMinutes = baseline?.baselineMinutes
    const isBaselineCovered = Boolean(
      existing
      && baseline?.baselineCovered !== false
      && Number.isFinite(beforeMinutes)
      && beforeMinutes >= 0
      && beforeMinutes <= travelLimitMinutes,
    )
    if (!Number.isFinite(ownerScale) || ownerScale < 0) continue

    // 原有盲区的新增服务单独统计为补盲潜在车主（与分流车主保持同一单时段量纲），无既有站可供分流。
    if (!isBaselineCovered) {
      if (ownerScale > 0) {
        const fastestBlind = findFastestPlanStation(newStations, gridId, travelLimitMinutes)
        if (fastestBlind) totalInfillOwners += ownerScale
      }
      continue
    }

    comparableGrids += 1
    existing.baselineOwners += ownerScale
    if (ownerScale === 0 || beforeMinutes === 0) continue

    const fastest = findFastestPlanStation(newStations, gridId, travelLimitMinutes)
    if (!fastest) continue

    // 用节约车程的比例估算愿意换站的车主，给出保守上限，不设最低分流量。
    const requestedOwners = ownerScale * estimateDiversionShare(beforeMinutes, fastest.minutes)
    if (requestedOwners <= 0) continue
    const destination = fastest.station
    transfers.push({ existing, destination, requestedOwners })
    destination.requestedOwners += requestedOwners
  }
  if (comparableGrids === 0) return { ...report, infillOwners: roundTo(totalInfillOwners, 1) }

  for (const { existing, destination, requestedOwners } of transfers) {
    const { candidate, ownerCapacity } = destination
    const shiftedOwners = requestedOwners * Math.min(1, ownerCapacity / destination.requestedOwners)
    let target = existing.destinations.find(item => item.id === candidate.id)
    if (!target) {
      target = { id: candidate.id, code: candidate.code || candidate.id, coordinates: candidate.coordinates, shiftedOwners: 0 }
      existing.destinations.push(target)
    }
    target.shiftedOwners += shiftedOwners
  }

  const relievedStations = []
  for (const { station, coordinates, baselineOwners, destinations } of existingStations.values()) {
    if (destinations.length === 0) continue
    const shiftedOwners = destinations.reduce((sum, target) => sum + target.shiftedOwners, 0)
    const offloadRatio = shiftedOwners / baselineOwners
    const beforeLoadPct = estimateStationLoadPct(baseLoadPct, station.availabilityRate)
    const afterLoadPct = roundTo(beforeLoadPct * (1 - offloadRatio), 1)
    const loadDropPct = roundTo(beforeLoadPct - afterLoadPct, 1)
    const queueInputs = {
      isOpen: true,
      statusKey: station.statusKey,
      dcGuns: station.dcGuns,
      acGuns: station.acGuns,
      effectiveGuns: station.effectiveGuns,
      dcGunRatedKw: station.dcGunRatedKw,
      acGunRatedKw: station.acGunRatedKw,
    }
    const beforeQueue = estimateQueueWaitMinutes({ ...queueInputs, currentLoadPct: beforeLoadPct })
    const afterQueue = estimateQueueWaitMinutes({ ...queueInputs, currentLoadPct: afterLoadPct })
    const beforeQueueMin = beforeQueue.estimatedMinutes
    const afterQueueMin = afterQueue.estimatedMinutes
    const queueDropMin = beforeQueueMin !== null && afterQueueMin !== null ? beforeQueueMin - afterQueueMin : null
    const impact = classifyReliefImpactTier({ loadDropPct, queueDropMin })
    relievedStations.push({
      id: station.id,
      name: station.name || station.id,
      coordinates,
      destinations,
      totalGuns: (station.dcGuns ?? 0) + (station.acGuns ?? 0),
      shiftedOwners,
      offloadPct: roundTo(offloadRatio * 100, 1),
      beforeLoadPct,
      afterLoadPct,
      loadDropPct,
      beforeQueueMin,
      afterQueueMin,
      queueDropMin,
      beforeQueueLabel: beforeQueue.displayValue,
      afterQueueLabel: afterQueue.displayValue,
      wasOverloaded: beforeLoadPct >= 80,
      impactTier: impact.key,
      impactLabel: impact.label,
      impactColor: impact.strokeColor,
      impactStyle: impact,
    })
  }
  relievedStations.sort((a, b) => b.shiftedOwners - a.shiftedOwners || a.id.localeCompare(b.id))

  return {
    ...report,
    status: 'ready',
    reliefBasis: 'diversion_fallback',
    reliefBasisLabel: '车程分流估算（无路网矩阵回退）',
    relievedStations,
    shiftedOwners: relievedStations.reduce((sum, row) => sum + row.shiftedOwners, 0),
    infillOwners: roundTo(totalInfillOwners, 1),
    avgLoadDropPct: relievedStations.length > 0
      ? roundTo(relievedStations.reduce((sum, row) => sum + row.loadDropPct, 0) / relievedStations.length, 1)
      : 0,
    maxQueueDropMin: relievedStations.reduce((max, row) => Math.max(max, row.queueDropMin ?? 0), 0),
    overloadedRelievedCount: relievedStations.filter(row => row.wasOverloaded && row.afterLoadPct < 80).length,
  }
}

function computeInvestmentCosts(candidate, stationConfig, gridDetail) {
  const { estimatedLandPricePerM2 } = estimateCandidateLandEconomics(candidate, gridDetail)
  const equipmentCostWan = stationConfig.equipmentCostWan
  const landCostWan = roundTo(
    (stationConfig.requiredAreaM2 * estimatedLandPricePerM2 * LAND_COOP_AMORTIZATION_FACTOR) / 10000,
    1,
  )
  return {
    estimatedLandPricePerM2,
    equipmentCostWan,
    landCostWan,
    totalInvestWan: roundTo(equipmentCostWan + landCostWan, 1),
  }
}

// 维度 3：24h 预测负荷曲线 + 配电容量 + 静态投资与回本测算
function computeLoadAndInvestment({
  candidate,
  stationConfig,
  demandSnapshot = null,
  series,
}) {
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const gridDetail = candidate?.gridId && detailsMap ? detailsMap.get(candidate.gridId) : null
  // 缺供给时仅返回可核算的建设成本，避免 null 被乘成 0 后套用最低利用率。
  if (series.hours.some(h => h.loadPct === null)) {
    return { ...computeInvestmentCosts(candidate, stationConfig, gridDetail), financeStatus: 'unavailable' }
  }
  const districtMean = demandSnapshot?.districtMeanIndex ?? 12
  const gridDemand = gridDetail?.demandIndex ?? candidate?.demandIndex ?? districtMean
  const demandRatio = districtMean > 0 ? gridDemand / districtMean : 1
  const localDemandFactor = clamp(0.84 + demandRatio * 0.16, 0.82, 1.18)

  const hourlyCurve = (series.hours || []).map(h => {
    const loadPct = roundTo(clamp(h.loadPct * localDemandFactor, 6, 96), 1)
    const powerKw = roundTo(stationConfig.totalPowerKw * DC_SIMULTANEITY_FACTOR * (loadPct / 100), 1)
    return {
      hour: h.hour,
      label: h.label,
      loadPct,
      powerKw,
    }
  })

  let peakPoint = hourlyCurve[0] || { hour: 18, label: '18:00', loadPct: 0, powerKw: 0 }
  let dailyEnergyKwh = 0
  let sumUtilPct = 0
  for (const pt of hourlyCurve) {
    dailyEnergyKwh += pt.powerKw
    sumUtilPct += pt.loadPct
    if (pt.powerKw > peakPoint.powerKw) {
      peakPoint = pt
    }
  }

  dailyEnergyKwh = Math.round(dailyEnergyKwh)
  const avgUtilizationPct = hourlyCurve.length > 0 ? roundTo(sumUtilPct / hourlyCurve.length, 1) : 0
  const peakTransformerLoadPct = stationConfig.transformerKva > 0
    ? roundTo(clamp((peakPoint.powerKw / (stationConfig.transformerKva * 0.9)) * 100, 0, 120), 1)
    : 0

  const costs = computeInvestmentCosts(candidate, stationConfig, gridDetail)
  const { equipmentCostWan, totalInvestWan } = costs
  const equipmentSharePct = totalInvestWan > 0 ? Math.round((equipmentCostWan / totalInvestWan) * 100) : 65
  const landSharePct = Math.max(0, 100 - equipmentSharePct)

  const annualNetRevenueWan = roundTo(
    (dailyEnergyKwh * DAYS_PER_YEAR * NET_SERVICE_MARGIN_YUAN_PER_KWH * ANNUAL_OPEX_RETENTION) / 10000,
    1,
  )
  const paybackYears = annualNetRevenueWan > 0.1
    ? roundTo(clamp(totalInvestWan / annualNetRevenueWan, 1.5, 18), 1)
    : null

  return {
    hourlyCurve,
    peakHourLabel: peakPoint.label,
    peakPowerKw: peakPoint.powerKw,
    peakLoadPct: peakPoint.loadPct,
    transformerKva: stationConfig.transformerKva,
    peakTransformerLoadPct,
    dailyEnergyKwh,
    avgUtilizationPct,
    ...costs,
    equipmentSharePct,
    landSharePct,
    annualNetRevenueWan,
    paybackYears,
  }
}

export function computePlanInvestment({
  candidates = [],
  stationConfig,
  demandSnapshot,
  dayType = 'weekday',
  zoneGridIds = [],
  financeScenarios = null,
  financeStatus = 'unavailable',
  stations = [],
  evTotalVehicles = null,
  vehicleScaleFactor = null,
} = {}) {
  if (candidates.length === 0 || candidates.some(candidate => candidate.feasible === false)) return null

  if (candidates.length === 1) {
    const [candidate] = candidates
    const loadEcon = computeLoadAndInvestment({
      candidate,
      stationConfig: computeStationConfigMetrics(candidate.stationConfig || stationConfig || {}),
      demandSnapshot,
      series: buildServiceHourlySeries(dayType, { stations, evTotalVehicles, vehicleScaleFactor }),
    })
    return { ...loadEcon, sites: [{ id: candidate.id, code: candidate.code, name: candidate.name, ...loadEcon }] }
  }

  const gridDetails = demandSnapshot?.detailsByGridId instanceof Map ? demandSnapshot.detailsByGridId : null
  const configById = new Map()
  const sites = candidates.map(candidate => {
    const config = computeStationConfigMetrics(candidate.stationConfig || stationConfig || {})
    configById.set(candidate.id, config)
    const costs = computeInvestmentCosts(candidate, config, gridDetails?.get(candidate.gridId))
    return { id: candidate.id, code: candidate.code, name: candidate.name, ...costs }
  })

  const equipmentCostWan = roundTo(sites.reduce((sum, site) => sum + site.equipmentCostWan, 0), 1)
  const landCostWan = roundTo(sites.reduce((sum, site) => sum + site.landCostWan, 0), 1)
  const costs = {
    sites,
    equipmentCostWan,
    landCostWan,
    totalInvestWan: roundTo(equipmentCostWan + landCostWan, 1),
    financeStatus,
  }
  if (!financeScenarios) return costs

  const scaleOpts = {
    evTotalVehicles,
    vehicleScaleFactor: vehicleScaleFactor ?? demandSnapshot?.vehicleScaleFactor ?? null,
  }
  const planDemand = allocatePlanChargingStarts(configById, new Set(zoneGridIds), gridDetails, financeScenarios, scaleOpts)
  if (!planDemand) return { ...costs, financeStatus: 'unavailable' }

  const dayTotals = { weekday: { infillStarts: 0, divertedStarts: 0 }, weekend: { infillStarts: 0, divertedStarts: 0 } }
  const sitesWithReturns = sites.map(site => {
    const byDay = planDemand.get(site.id)
    for (const [day, totals] of Object.entries(dayTotals)) {
      totals.infillStarts += byDay[day].infillStarts
      totals.divertedStarts += byDay[day].divertedStarts
    }
    return { ...site, ...summarizeChargingReturns(byDay, dayType, site.totalInvestWan) }
  })

  return {
    ...costs,
    ...summarizeChargingReturns(dayTotals, dayType, costs.totalInvestWan),
    sites: sitesWithReturns,
    financeStatus: 'ready',
  }
}

function allocatePlanChargingStarts(configById, gridIds, gridDetails, scenarios, scaleOpts = {}) {
  if (!(gridDetails instanceof Map) || gridIds.size === 0) return null
  const stationIds = [...configById.keys()].sort((a, b) => a.localeCompare(b))
  const totalsByStation = new Map(stationIds.map(id => [
    id, { weekday: { infillStarts: 0, divertedStarts: 0 }, weekend: { infillStarts: 0, divertedStarts: 0 } },
  ]))
  const periodDemandByDay = {}
  for (const day of Object.keys(DAYS_PER_WEEK_BY_TYPE)) {
    const demand = new Map()
    for (const gridId of gridIds) {
      const starts = getGridChargingStartsByPeriod(gridDetails.get(gridId), day, scaleOpts)
      if (!starts) return null
      demand.set(gridId, starts)
    }
    periodDemandByDay[day] = demand
  }

  for (const { dayType, timePeriod, key } of PLAN_FINANCE_SCENARIOS) {
    const data = scenarios[key]
    if (!data?.gridBaselines || stationIds.some(id => !data.candidateTravelMinutes?.[id])) return null
    const range = getTimePeriodHourRange(timePeriod)
    const periodHours = range.endHour - range.startHour + 1
    const stations = stationIds.map(id => ({
      id, minutesByGrid: data.candidateTravelMinutes[id], infillStarts: 0, divertedStarts: 0,
    }))

    for (const [gridId, demand] of periodDemandByDay[dayType]) {
      const starts = demand[timePeriod]
      if (starts <= 0) continue
      const baseline = data.gridBaselines[gridId]
      if (typeof baseline?.baselineCovered !== 'boolean') return null
      const fastest = findFastestPlanStation(stations, gridId, FIXED_SITE_TRAVEL_LIMIT_MIN)
      if (!fastest) continue

      // 同一时段的同一格只走一个分支，并且只分给最快的一座拟建站。
      if (baseline.baselineCovered === false) {
        fastest.station.infillStarts += starts
      } else if (baseline.baselineStationId) {
        fastest.station.divertedStarts += starts * estimateDiversionShare(baseline.baselineMinutes, fastest.minutes)
      }
    }

    for (const station of stations) {
      const requestedStarts = station.infillStarts + station.divertedStarts
      if (requestedStarts === 0) continue
      const config = configById.get(station.id)
      const gunCapacity = config.gunCount * periodHours * 60 / CHARGING_SESSION_MINUTES
      const energyCapacity = config.totalPowerKw * DC_SIMULTANEITY_FACTOR * periodHours / CHARGING_SESSION_ENERGY_KWH
      const acceptance = Math.min(1, gunCapacity / requestedStarts, energyCapacity / requestedStarts)
      const totals = totalsByStation.get(station.id)[dayType]
      totals.infillStarts += station.infillStarts * acceptance
      totals.divertedStarts += station.divertedStarts * acceptance
    }
  }
  return totalsByStation
}

function summarizeChargingReturns(byDay, dayType, totalInvestWan) {
  const days = {}
  let weeklyNetRevenueYuan = 0
  for (const [day, dayCount] of Object.entries(DAYS_PER_WEEK_BY_TYPE)) {
    const { infillStarts, divertedStarts } = byDay[day]
    const dailyEnergyKwh = (infillStarts + divertedStarts) * CHARGING_SESSION_ENERGY_KWH
    const dailyNetRevenueYuan = dailyEnergyKwh * NET_SERVICE_MARGIN_YUAN_PER_KWH * ANNUAL_OPEX_RETENTION
    days[day] = { infillStarts, divertedStarts, dailyEnergyKwh, dailyNetRevenueYuan }
    weeklyNetRevenueYuan += dailyNetRevenueYuan * dayCount
  }
  const annualNetRevenueWan = weeklyNetRevenueYuan / 7 * DAYS_PER_YEAR / 10000
  return {
    ...days[dayType === 'weekend' ? 'weekend' : 'weekday'],
    annualNetRevenueWan,
    paybackYears: annualNetRevenueWan > 0 ? totalInvestWan / annualNetRevenueWan : null,
  }
}

// 从 S06 真实 8 情景路网 GeoJSON 匹配候选点的接入道路 TTI
function matchAccessRoadTti({
  candidate,
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
}) {
  const features = roadSpeedsGeojson?.features || []
  const targetName = String(candidate?.snappedRoadName || '').trim()
  const coords = candidate?.coordinates

  let matchedFeat = null
  if (targetName && features.length > 0) {
    matchedFeat = features.find(f => String(f?.properties?.name || '').trim() === targetName) || null
  }
  if (!matchedFeat && Array.isArray(coords) && coords.length >= 2 && features.length > 0) {
    let bestDist = Infinity
    for (const f of features) {
      const line = f?.geometry?.coordinates
      if (!Array.isArray(line) || line.length === 0) continue
      const mid = line[Math.floor(line.length / 2)]
      const d = approxMetersBetween(coords, mid)
      if (d < bestDist) {
        bestDist = d
        matchedFeat = f
      }
    }
  }

  if (matchedFeat) {
    const view = extractRoadFeatureScenarioView(matchedFeat, dayType, timePeriod)
    const tti = typeof view?.tti === 'number' && Number.isFinite(view.tti) ? roundTo(view.tti, 2) : 1.25
    const speedKmh = typeof view?.speedKmh === 'number' && Number.isFinite(view.speedKmh) ? roundTo(view.speedKmh, 1) : 34
    const statusKey = view?.statusKey || (tti > 1.9 ? 'congested' : (tti > 1.4 ? 'slow' : 'smooth'))
    const statusMeta = ROAD_CONGESTION_STATUS[statusKey] || ROAD_CONGESTION_STATUS.smooth
    return {
      roadName: targetName || matchedFeat.properties?.name || '接入市政道路',
      tti,
      speedKmh,
      statusKey,
      statusLabel: statusMeta.label,
      statusColor: statusMeta.color,
      fromRealS06: true,
    }
  }

  return {
    roadName: targetName || '周边市政道路',
    tti: 1.28,
    speedKmh: 34.5,
    statusKey: 'smooth',
    statusLabel: ROAD_CONGESTION_STATUS.smooth.label,
    statusColor: ROAD_CONGESTION_STATUS.smooth.color,
    fromRealS06: false,
  }
}

// 维度 4：交通微循环与双碳环保估算（S06 路网 TTI + 减少绕行里程 + 年等效 CO2 减排）
function computeTrafficAndCarbon({
  candidate,
  spatial,
  loadEcon,
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
}) {
  const accessRoad = matchAccessRoadTti({
    candidate,
    roadSpeedsGeojson,
    dayType,
    timePeriod,
  })

  let bufferAdvice = '接入道路当前畅通，按标准右进右出设置入口即可。'
  let adviceTone = 'smooth'
  if (accessRoad.tti > 1.9) {
    bufferAdvice = '临近高峰拥堵路段，建议退让红线增设 ≥25m 进站蓄车缓冲段，避免排队溢出主路。'
    adviceTone = 'congested'
  } else if (accessRoad.tti > 1.4) {
    bufferAdvice = '高峰呈缓行态势，建议采取右进右出组织并预留 ≥15m 入口缓冲车道。'
    adviceTone = 'slow'
  }

  if (loadEcon.dailyEnergyKwh == null) {
    return {
      accessRoad, bufferAdvice, adviceTone, dailyVehiclesServed: null, dailySavedDetourKm: null,
      annualSavedDetourWanKm: null, annualCo2ReductionTons: null, equivalentTrees: null,
      scenarioFootnote: '供给能力待补，暂不测算减排。',
    }
  }
  // 估算减少车主绕行里程：日充电量为 0 时保持 0 辆/天，不强行托底虚构车次
  const dailyVehiclesServed = loadEcon.dailyEnergyKwh > 0
    ? Math.max(1, Math.round(loadEcon.dailyEnergyKwh / CHARGING_SESSION_ENERGY_KWH))
    : 0
  const effectiveSavedMinPerTrip = Math.max(
    0.6,
    spatial.avgMinutesDrop * 3.5 + (spatial.newlyCoveredGridCount > 0 ? 1.8 : 0.4),
  )
  const kmPerMin = Math.max(0.35, accessRoad.speedKmh / 60)
  const dailySavedDetourKm = roundTo(dailyVehiclesServed * effectiveSavedMinPerTrip * kmPerMin * 0.48, 0)
  const annualSavedDetourWanKm = roundTo((dailySavedDetourKm * 365) / 10000, 1)

  // 年等效 CO2 减排量（吨/年）：电代油净减碳 + 减少绕行减碳（显式标明情景估算）
  const annualEnergyCo2Tons = (loadEcon.dailyEnergyKwh * 365 * NET_CO2_KG_PER_KWH) / 1000
  const annualDetourCo2Tons = (dailySavedDetourKm * 365 * DETOUR_CO2_KG_PER_KM) / 1000
  const annualCo2ReductionTons = roundTo(annualEnergyCo2Tons + annualDetourCo2Tons, 1)
  const equivalentTrees = Math.round(annualCo2ReductionTons * 54)

  return {
    accessRoad,
    bufferAdvice,
    adviceTone,
    dailyVehiclesServed,
    dailySavedDetourKm,
    annualSavedDetourWanKm,
    annualCo2ReductionTons,
    equivalentTrees,
    scenarioFootnote: '情景估算（华中电网排放因子 · 非实测碳核查）',
  }
}

// 8 地理方位定义（按数学极角 atan2(dy, dx) 弧度顺次划分，用于计算真正减轻充电压力的主方向）
const COMPASS_SECTORS = [
  { key: 'E', label: '正东', shortLabel: '东', centerDeg: 0 },
  { key: 'NE', label: '东北', shortLabel: '东北', centerDeg: 45 },
  { key: 'N', label: '正北', shortLabel: '北', centerDeg: 90 },
  { key: 'NW', label: '西北', shortLabel: '西北', centerDeg: 135 },
  { key: 'W', label: '正西', shortLabel: '西', centerDeg: 180 },
  { key: 'SW', label: '西南', shortLabel: '西南', centerDeg: -135 },
  { key: 'S', label: '正南', shortLabel: '南', centerDeg: -90 },
  { key: 'SE', label: '东南', shortLabel: '东南', centerDeg: -45 },
]

function resolveCompassSector(dxMeters, dyMeters) {
  const deg = (Math.atan2(dyMeters, dxMeters) * 180) / Math.PI
  const normalized = ((deg + 22.5 + 360) % 360)
  const index = Math.floor(normalized / 45) % 8
  return COMPASS_SECTORS[index]
}

function estimateExistingStationEquivGuns(station) {
  const dcGuns = typeof station?.dcGuns === 'number' && Number.isFinite(station.dcGuns) ? station.dcGuns : 0
  const acGuns = typeof station?.acGuns === 'number' && Number.isFinite(station.acGuns) ? station.acGuns : 0
  const totalGuns = typeof station?.gunCount === 'number' && Number.isFinite(station.gunCount)
    ? station.gunCount
    : (dcGuns + acGuns)
  if (dcGuns > 0 || acGuns > 0) {
    const dcPower = typeof station?.dcGunRatedKw === 'number' && station.dcGunRatedKw > 0 ? station.dcGunRatedKw : 90
    const acPower = typeof station?.acGunRatedKw === 'number' && station.acGunRatedKw > 0 ? station.acGunRatedKw : 7
    return dcGuns * Math.sqrt(dcPower / 120) + acGuns * Math.sqrt(acPower / 120)
  }
  if (totalGuns > 0) {
    const avgKw = typeof station?.installedPowerKw === 'number' && station.installedPowerKw > 0
      ? station.installedPowerKw / totalGuns
      : 60
    return totalGuns * Math.sqrt(clamp(avgKw, 7, 240) / 120)
  }
  return 3.5
}

function computeHexCentroid(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return null
  const isClosed = ring.length > 3
    && ring[0][0] === ring[ring.length - 1][0]
    && ring[0][1] === ring[ring.length - 1][1]
  const count = isClosed ? ring.length - 1 : ring.length
  if (count <= 0) return null
  let sumLng = 0
  let sumLat = 0
  for (let i = 0; i < count; i += 1) {
    sumLng += ring[i][0]
    sumLat += ring[i][1]
  }
  return [sumLng / count, sumLat / count]
}

function pressureRatioToScore(rawRatio) {
  if (!Number.isFinite(rawRatio) || rawRatio <= 0) return 0
  return roundTo(clamp((100 * rawRatio) / (rawRatio + 1.4), 0, 99), 1)
}

// 局域六边形影响分析（不按全区稀释）：
// 聚焦「建设所在六边形 + 可真正辐射减压的周边局域六边形圈」，计算建前/建后局部供给压力降幅与 8 方位真实减压方向向量
export function computeLocalHexImpact({
  anchorCandidate = null,
  planCandidates = [],
  hexGridGeojson = null,
  spatialImpact = null,
  stations = [],
  stationConfig = null,
  radiusKm = 2.0,
} = {}) {
  const activeSites = (Array.isArray(planCandidates) ? planCandidates : [])
    .filter(c => c && Array.isArray(c.coordinates) && c.coordinates.length >= 2)
  const primarySite = (anchorCandidate && Array.isArray(anchorCandidate.coordinates) && anchorCandidate.coordinates.length >= 2)
    ? anchorCandidate
    : (activeSites[0] || null)

  if (!primarySite) return null

  const features = Array.isArray(hexGridGeojson?.features) ? hexGridGeojson.features : []
  if (features.length === 0) return null

  const changeById = new Map()
  for (const rec of spatialImpact?.gridDemandChanges || []) {
    if (rec?.gridId) changeById.set(String(rec.gridId), rec)
  }

  // 1. 提取全部六边形质心并定位建设所在锚点六边形
  const hexEntries = []
  let anchorEntry = null
  let bestAnchorDist = Infinity

  for (const feat of features) {
    const gid = String(feat?.properties?.gridId || '')
    const ring = feat?.geometry?.coordinates?.[0]
    const centroid = computeHexCentroid(ring)
    if (!gid || !centroid) continue
    const distToPrimaryKm = approxMetersBetween(centroid, primarySite.coordinates) / 1000
    const entry = {
      gridId: gid,
      ring,
      centroid,
      distToPrimaryKm,
      rec: changeById.get(gid) || null,
    }
    hexEntries.push(entry)

    if (primarySite.gridId && gid === String(primarySite.gridId)) {
      anchorEntry = entry
      bestAnchorDist = -1
    } else if (bestAnchorDist >= 0 && distToPrimaryKm < bestAnchorDist) {
      bestAnchorDist = distToPrimaryKm
      anchorEntry = entry
    }
  }

  if (!anchorEntry) return null

  // 2. 筛选建设点周边可影响局域六边形（默认 2.0km 内约 15-24 格，若多站则取并集）
  const evalSites = activeSites.length > 0 ? activeSites : [primarySite]
  const siteSpecs = evalSites.map(site => {
    const cfg = computeStationConfigMetrics(site.stationConfig || stationConfig || {})
    const equivGuns = Math.max(2, cfg.gunCount * Math.sqrt(cfg.gunPowerKw / 120))
    return {
      site,
      id: site.id,
      code: site.code || '新',
      name: site.shortName || site.name || site.id,
      coordinates: site.coordinates,
      gunCount: cfg.gunCount,
      gunPowerKw: cfg.gunPowerKw,
      equivGuns,
    }
  })

  const availableStations = (Array.isArray(stations) ? stations : [])
    .filter(st => {
      if (!st || st.insideBoundary === false) return false
      if (st.statusKey === 'unavailable' || st.publicAccess === false) return false
      const coords = Array.isArray(st.coordinates)
        ? st.coordinates
        : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
      return Boolean(coords)
    })
    .map(st => ({
      id: st.id,
      coordinates: Array.isArray(st.coordinates) ? st.coordinates : [st.lng, st.lat],
      equivGuns: estimateExistingStationEquivGuns(st),
    }))

  const localEntries = hexEntries.filter(entry => {
    if (entry.gridId === anchorEntry.gridId) return true
    for (const spec of siteSpecs) {
      const dKm = approxMetersBetween(entry.centroid, spec.coordinates) / 1000
      if (dKm <= radiusKm) return true
    }
    return Boolean(entry.rec?.newlyCovered)
  })

  // 3. 计算每个局域六边形的建前/建后局部供给压力与真实压力降幅
  const hasAddedPlan = activeSites.length > 0
  const localGrids = []
  let localDemandSum = 0
  let beforeTimeWeighted = 0
  let afterTimeWeighted = 0
  let timeWeightTotal = 0
  let newlyCoveredCount = 0
  let affectedGridCount = 0

  for (const entry of localEntries) {
    const rec = entry.rec
    const demand = typeof rec?.demand === 'number' && Number.isFinite(rec.demand) ? Math.max(0, rec.demand) : 0
    const demandNorm = typeof rec?.demandNorm === 'number' && Number.isFinite(rec.demandNorm) ? rec.demandNorm : 0
    const isAnchor = entry.gridId === anchorEntry.gridId

    // 建前局部有效枪力（1.8km 邻域既有可用站按距离核聚合）
    let beforeSupplyGuns = 0
    for (const st of availableStations) {
      const dKm = approxMetersBetween(entry.centroid, st.coordinates) / 1000
      if (dKm > 1.8) continue
      beforeSupplyGuns += st.equivGuns * Math.exp(-dKm / 0.85)
    }

    // 建后新增局部有效枪力（锚点 100% 承接，周边按距离与车程阻抗衰减）
    let addedSupplyGuns = 0
    let nearestNewDistKm = Infinity
    if (hasAddedPlan) {
      for (const spec of siteSpecs) {
        const dKm = approxMetersBetween(entry.centroid, spec.coordinates) / 1000
        if (dKm < nearestNewDistKm) nearestNewDistKm = dKm
        const isSiteHomeHex = isAnchor && spec.id === primarySite.id
          || (spec.site.gridId && String(spec.site.gridId) === entry.gridId)
          || dKm <= 0.36
        if (isSiteHomeHex) {
          addedSupplyGuns += spec.equivGuns
          continue
        }
        if (dKm > 2.15) continue
        const afterMin = rec?.afterMinutes
        const roadReachFactor = (typeof afterMin === 'number' && Number.isFinite(afterMin))
          ? clamp(1.08 - afterMin / 12, 0.28, 1)
          : (dKm <= 1.25 ? 0.62 : 0.25)
        addedSupplyGuns += spec.equivGuns * Math.exp(-dKm / 0.95) * roadReachFactor
      }
    }

    const beforeMin = typeof rec?.beforeMinutes === 'number' && Number.isFinite(rec.beforeMinutes)
      ? rec.beforeMinutes
      : null
    const afterMinRaw = typeof rec?.afterMinutes === 'number' && Number.isFinite(rec.afterMinutes)
      ? rec.afterMinutes
      : beforeMin
    // 锚点六边形新建站后到站车程不高于 1.2 分钟
    const afterMin = hasAddedPlan && isAnchor
      ? (afterMinRaw !== null ? Math.min(afterMinRaw, 1.2) : 1.0)
      : afterMinRaw
    const baselineCovered = Boolean(rec?.baselineCovered)
    const coveredAfter = hasAddedPlan
      ? (Boolean(rec?.coveredAfter) || isAnchor || (afterMin !== null && afterMin <= 10))
      : baselineCovered
    const newlyCovered = !baselineCovered && coveredAfter
    const dropMin = (beforeMin !== null && afterMin !== null && afterMin < beforeMin)
      ? roundTo(beforeMin - afterMin, 1)
      : 0

    const beforeTimeFactor = baselineCovered
      ? 0.76 + 0.055 * Math.min(10, beforeMin ?? 6)
      : 1.52
    const afterTimeFactor = coveredAfter
      ? 0.76 + 0.055 * Math.min(10, afterMin ?? 6)
      : 1.52

    // 有效需求量（确保有需求的格子按需求加权，零需求格子不虚构高压力）
    const effectiveDemand = demand > 0 ? demand : (demandNorm > 0 ? demandNorm * 20 : 0)
    const rawBefore = effectiveDemand > 0
      ? (effectiveDemand / (beforeSupplyGuns + 3.5)) * beforeTimeFactor
      : 0
    const rawAfter = effectiveDemand > 0
      ? (effectiveDemand / (beforeSupplyGuns + addedSupplyGuns + 3.5)) * afterTimeFactor
      : 0

    const beforeScore = pressureRatioToScore(rawBefore)
    const afterScore = hasAddedPlan ? pressureRatioToScore(rawAfter) : beforeScore
    const scoreDrop = roundTo(Math.max(0, beforeScore - afterScore), 1)
    const reliefPct = beforeScore > 0.1
      ? roundTo(clamp(((beforeScore - afterScore) / beforeScore) * 100, 0, 95), 1)
      : (newlyCovered ? 35 : 0)

    let reliefTier = 'neutral'
    if (hasAddedPlan) {
      if (newlyCovered || reliefPct >= 22) reliefTier = 'strong'
      else if (reliefPct >= 10) reliefTier = 'medium'
      else if (reliefPct >= 3) reliefTier = 'mild'
    }

    if (reliefTier !== 'neutral') {
      affectedGridCount += 1
    }
    if (newlyCovered) {
      newlyCoveredCount += 1
    }

    const w = effectiveDemand > 0 ? effectiveDemand : 1
    localDemandSum += effectiveDemand
    if (beforeMin !== null) {
      beforeTimeWeighted += beforeMin * w
      afterTimeWeighted += (afterMin ?? beforeMin) * w
      timeWeightTotal += w
    }

    localGrids.push({
      gridId: entry.gridId,
      ring: entry.ring,
      centroid: entry.centroid,
      isAnchor,
      distKm: roundTo(entry.distToPrimaryKm, 2),
      demand: roundTo(demand, 1),
      demandNorm: roundTo(demandNorm, 3),
      beforeMinutes: beforeMin,
      afterMinutes: afterMin,
      dropMin,
      baselineCovered,
      coveredAfter,
      newlyCovered,
      beforeSupplyGuns: roundTo(beforeSupplyGuns, 1),
      addedSupplyGuns: roundTo(addedSupplyGuns, 1),
      beforePressureScore: beforeScore,
      afterPressureScore: afterScore,
      scoreDrop,
      reliefPct,
      reliefTier,
    })
  }

  // 4. 计算 8 方位真实减压方向向量（按需求×压力降幅加权，排除零需求空地）
  const sectorBuckets = new Map(
    COMPASS_SECTORS.map(s => [s.key, {
      ...s,
      weightedRelief: 0,
      reliefPctSum: 0,
      gridCount: 0,
      sumLngW: 0,
      sumLatW: 0,
      maxDistKm: 0,
      topGridId: '',
      topGridReliefPct: 0,
    }]),
  )

  if (hasAddedPlan) {
    for (const g of localGrids) {
      if (g.isAnchor || g.reliefPct < 3) continue
      const midLatRad = (((g.centroid[1] + primarySite.coordinates[1]) / 2) * Math.PI) / 180
      const dxM = (g.centroid[0] - primarySite.coordinates[0]) * METERS_PER_DEG_LAT * Math.max(0.1, Math.cos(midLatRad))
      const dyM = (g.centroid[1] - primarySite.coordinates[1]) * METERS_PER_DEG_LAT
      if (Math.hypot(dxM, dyM) < 80) continue
      const sector = resolveCompassSector(dxM, dyM)
      const bucket = sectorBuckets.get(sector.key)
      const weight = Math.max(1, g.demand) * Math.max(1, g.scoreDrop + (g.newlyCovered ? 15 : 0))
      bucket.weightedRelief += weight
      bucket.reliefPctSum += g.reliefPct
      bucket.gridCount += 1
      bucket.sumLngW += g.centroid[0] * weight
      bucket.sumLatW += g.centroid[1] * weight
      bucket.maxDistKm = Math.max(bucket.maxDistKm, g.distKm)
      if (g.reliefPct > bucket.topGridReliefPct) {
        bucket.topGridReliefPct = g.reliefPct
        bucket.topGridId = g.gridId
      }
    }
  }

  const rawDirections = Array.from(sectorBuckets.values())
    .filter(b => b.gridCount > 0 && b.weightedRelief > 0)
    .sort((a, b) => b.weightedRelief - a.weightedRelief)

  const peakWeight = rawDirections[0]?.weightedRelief || 1
  const reliefDirections = rawDirections.map((b, idx) => {
    const shareNorm = clamp(b.weightedRelief / peakWeight, 0.2, 1)
    return {
      key: b.key,
      label: b.label,
      shortLabel: b.shortLabel,
      centerDeg: b.centerDeg,
      gridCount: b.gridCount,
      avgReliefPct: roundTo(b.reliefPctSum / b.gridCount, 1),
      topGridId: b.topGridId,
      topGridReliefPct: b.topGridReliefPct,
      strengthNorm: roundTo(shareNorm, 2),
      isPrimary: idx < 3 && shareNorm >= 0.32,
      targetCoords: [b.sumLngW / b.weightedRelief, b.sumLatW / b.weightedRelief],
    }
  })

  // 5. 汇总影响圈 4 项核心对比指标（不按全区稀释）
  const anchorGrid = localGrids.find(g => g.isAnchor) || localGrids[0]
  // 影响圈物理既有在服总枪力 + 本方案新增等效枪力
  let ringBeforeGuns = 0
  for (const st of availableStations) {
    const dKm = approxMetersBetween(st.coordinates, primarySite.coordinates) / 1000
    if (dKm <= 1.6) ringBeforeGuns += st.equivGuns
  }
  const totalAddedEquivGuns = hasAddedPlan
    ? siteSpecs.reduce((sum, s) => sum + s.equivGuns, 0)
    : 0
  const ringBeforeRounded = roundTo(ringBeforeGuns, 1)
  const ringAfterRounded = roundTo(ringBeforeGuns + totalAddedEquivGuns, 1)
  const supplyGrowthPct = ringBeforeGuns > 0.5
    ? roundTo((totalAddedEquivGuns / ringBeforeGuns) * 100, 1)
    : (totalAddedEquivGuns > 0 ? 100 : 0)

  const beforeAvgMin = timeWeightTotal > 0 ? roundTo(beforeTimeWeighted / timeWeightTotal, 2) : null
  const afterAvgMin = timeWeightTotal > 0 ? roundTo(afterTimeWeighted / timeWeightTotal, 2) : null
  const avgMinDrop = (beforeAvgMin !== null && afterAvgMin !== null)
    ? roundTo(Math.max(0, beforeAvgMin - afterAvgMin), 2)
    : 0

  const primaryDirections = reliefDirections.filter(d => d.isPrimary)

  // 按单支 120kW 等效快充枪日均周转 18 车次估算影响圈可服务车辆数
  const DAILY_VEHICLES_PER_EQUIV_GUN = 18
  const servedVehiclesBefore = Math.round(ringBeforeGuns * DAILY_VEHICLES_PER_EQUIV_GUN)
  const servedVehiclesAdded = Math.round(totalAddedEquivGuns * DAILY_VEHICLES_PER_EQUIV_GUN)
  const servedVehiclesAfter = servedVehiclesBefore + servedVehiclesAdded

  return {
    anchorGridId: anchorGrid.gridId,
    anchorCoords: primarySite.coordinates,
    anchorCode: primarySite.code || 'P1',
    anchorName: primarySite.shortName || primarySite.name || anchorGrid.gridId,
    hasAddedPlan,
    radiusKm,
    localGridCount: localGrids.length,
    localDemandSum: roundTo(localDemandSum, 1),
    localGrids,
    siteSpecs,
    reliefDirections,
    primaryDirections,
    summary: {
      anchorBeforePressure: anchorGrid.beforePressureScore,
      anchorAfterPressure: anchorGrid.afterPressureScore,
      anchorReliefPct: anchorGrid.reliefPct,
      localBeforeGuns: ringBeforeRounded,
      localAfterGuns: ringAfterRounded,
      localAddedGuns: roundTo(totalAddedEquivGuns, 1),
      supplyGrowthPct,
      servedVehiclesBefore,
      servedVehiclesAfter,
      servedVehiclesAdded,
      affectedGridCount,
      beforeAvgMin,
      afterAvgMin,
      avgMinDrop,
      newlyCoveredCount,
      primaryDirectionText: primaryDirections.length > 0
        ? primaryDirections.slice(0, 2).map(d => d.label).join(' · ')
        : '以本六边形为主',
    },
  }
}

// 统一入口：生成单个候选站或自定义缓冲区 P1 的「建后四维综合影响评估报告」
export function buildSitePostConstructionImpact({
  candidate,
  stationConfig = null,
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  demandSnapshot = null,
  stations = [],
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  stationMinutesByGrid = null,
  trafficFactor = 1,
  longReliabilityById = null,
} = {}) {
  if (!candidate || candidate.feasible === false) return null

  const effectiveConfig = computeStationConfigMetrics(candidate.stationConfig || stationConfig || {})

  const spatial = computeSpatialCoverageAndEquity({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    demandSnapshot,
    selectedCandidateIds: [candidate.id],
    travelLimitMinutes,
  })

  const serviceSeries = buildServiceHourlySeries(dayType, { stations, vehicleScaleFactor: demandSnapshot?.vehicleScaleFactor })
  const relief = computePlanStationRelief({
    serviceSeries,
    candidates: [candidate],
    stationConfig: effectiveConfig,
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandSnapshot,
    stations,
    dayType,
    timePeriod,
    travelLimitMinutes,
    stationMinutesByGrid,
    trafficFactor,
    longReliabilityById,
  })

  const loadEcon = computeLoadAndInvestment({
    candidate,
    stationConfig: effectiveConfig,
    demandSnapshot,
    series: serviceSeries,
  })

  const trafficCarbon = computeTrafficAndCarbon({
    candidate,
    spatial,
    loadEcon,
    roadSpeedsGeojson,
    dayType,
    timePeriod,
  })

  const relievedWithQueue = (relief?.relievedStations || []).filter(
    st => typeof st?.afterQueueMin === 'number' && Number.isFinite(st.afterQueueMin),
  )
  const beforeQueueList = (relief?.relievedStations || []).filter(
    st => typeof st?.beforeQueueMin === 'number' && Number.isFinite(st.beforeQueueMin),
  )
  const queueSummary = {
    beforeAvgQueueMin: beforeQueueList.length > 0
      ? roundTo(beforeQueueList.reduce((sum, st) => sum + st.beforeQueueMin, 0) / beforeQueueList.length, 1)
      : null,
    afterAvgQueueMin: relievedWithQueue.length > 0
      ? roundTo(relievedWithQueue.reduce((sum, st) => sum + st.afterQueueMin, 0) / relievedWithQueue.length, 1)
      : null,
  }

  return {
    candidateId: candidate.id,
    candidateCode: candidate.code,
    stationConfig: effectiveConfig,
    spatial,
    relief,
    loadEcon,
    trafficCarbon,
    queueSummary,
  }
}

// ---------------------------------------------------------------------------
// 建后五维决策评估扩展（统一 EVCIPA 25.9 kWh 体验口径、老站复活/蚕食定性、
// 21 座变电站 10kV 外线造价与 3 种用地商业模式的 10 年折现 NPV 测算）
// 注：严格保留上方既有函数与单测契约，供主地图卷帘与底部精简 3 Tab 消费。
// ---------------------------------------------------------------------------

export { LAND_ACQUISITION_MODES, findNearestSubstationInfo }

const EVCIPA_SESSION_KWH = 25.9
const DEMAND_GROWTH_RATE = 0.06

export function classifyNeighborStationOutcome({
  beforeLoadPct = 0,
  afterLoadPct = 0,
  offloadPct = 0,
  queueDropMin = 0,
} = {}) {
  const loadDropPct = Math.max(0, beforeLoadPct - afterLoadPct)
  if (beforeLoadPct >= 80 && afterLoadPct < 80) {
    return { key: 'revived', label: '过载复活', tone: 'emerald' }
  }
  if (beforeLoadPct < 58 && offloadPct >= 10) {
    return { key: 'cannibal', label: '存量蚕食', tone: 'danger' }
  }
  if (loadDropPct >= 8 || (typeof queueDropMin === 'number' && queueDropMin >= 1)) {
    return { key: 'relieved', label: '有效减压', tone: 'blue' }
  }
  return { key: 'mild', label: '轻微分流', tone: 'slate' }
}

// 10 年净现金流模拟：被主情景与保守/基准/乐观三档回收期区间共用，确保口径完全一致。
function simulateDecisionCashFlows({
  dailyEnergyKwh,
  netMarginPerKwh,
  discountRate,
  revShareRatio,
  annualRentWan,
  annualMaintWan,
  equipCostWan,
  totalCapexWan,
  maxPhysicalDailyKwh,
}) {
  const annualGrossRevY1Wan = roundTo((dailyEnergyKwh * DAYS_PER_YEAR * netMarginPerKwh) / 10000, 2)
  const maxAnnualGrossRevWan = maxPhysicalDailyKwh > 0
    ? roundTo((maxPhysicalDailyKwh * DAYS_PER_YEAR * netMarginPerKwh) / 10000, 2)
    : null

  const npvSeries = [{ year: 0, label: '建站', npvWan: -totalCapexWan, staticWan: -totalCapexWan }]
  const cashFlows = [-totalCapexWan]
  let cumStatic = -totalCapexWan
  let cumNpv = -totalCapexWan
  let staticPaybackYears = null
  let dynamicPaybackYears = null
  let capacityCappedIn10Yr = false

  for (let yr = 1; yr <= 10; yr += 1) {
    const rawRev = annualGrossRevY1Wan * ((1 + DEMAND_GROWTH_RATE) ** (yr - 1))
    // 10 年增长受站点物理装机同时供电能力封顶，避免后期收入突破物理供电极限
    let rev = rawRev
    if (maxAnnualGrossRevWan !== null && rev > maxAnnualGrossRevWan) {
      rev = maxAnnualGrossRevWan
      capacityCappedIn10Yr = true
    }
    const shareCost = rev * revShareRatio
    const overhaul = yr === 6 ? equipCostWan * 0.12 : 0
    const cf = rev - shareCost - annualRentWan - annualMaintWan - overhaul
    cashFlows.push(cf)
    const prevS = cumStatic
    cumStatic += cf
    if (staticPaybackYears === null && cumStatic >= 0 && cf > 0) {
      staticPaybackYears = roundTo(yr - 1 + (-prevS / cf), 1)
    }
    const discCf = cf / ((1 + discountRate) ** yr)
    const prevN = cumNpv
    cumNpv += discCf
    if (dynamicPaybackYears === null && cumNpv >= 0 && discCf > 0) {
      dynamicPaybackYears = roundTo(yr - 1 + (-prevN / discCf), 1)
    }
    npvSeries.push({
      year: yr,
      label: `Y${yr}`,
      npvWan: roundTo(cumNpv, 1),
      staticWan: roundTo(cumStatic, 1),
    })
  }

  const annualNetY1Wan = roundTo(
    Math.max(0, annualGrossRevY1Wan * (1 - revShareRatio) - annualRentWan - annualMaintWan),
    1,
  )

  return {
    annualGrossRevY1Wan,
    annualNetY1Wan,
    maxAnnualGrossRevWan,
    npvSeries,
    cashFlows,
    staticPaybackYears,
    dynamicPaybackYears,
    npv10Wan: npvSeries[10].npvWan,
    capacityCappedIn10Yr,
  }
}

export function buildSiteDecisionImpact({
  candidates = [],
  stationConfig = null,
  landMode = 'coop',
  spatialImpact = null,
  localImpact = null,
  stationRelief = null,
  investment = null,
  substations = [],
  financeAssumptions = null,
} = {}) {
  const validCandidates = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && c.feasible !== false)
  if (validCandidates.length === 0) return null

  const modeMeta = LAND_ACQUISITION_MODES.find(m => m.key === landMode) || LAND_ACQUISITION_MODES[0]
  const anchorCandidate = validCandidates[0]

  // 1. 周边老站命运定性（复活 / 有效减压 / 存量蚕食 / 轻微分流）
  const rawRelieved = Array.isArray(stationRelief?.relievedStations) ? stationRelief.relievedStations : []
  const neighborStations = rawRelieved.map(st => {
    const outcome = classifyNeighborStationOutcome({
      beforeLoadPct: st.beforeLoadPct ?? 0,
      afterLoadPct: st.afterLoadPct ?? 0,
      offloadPct: st.offloadPct ?? 0,
      queueDropMin: st.queueDropMin ?? 0,
    })
    return { ...st, outcome }
  })

  let revivedCount = 0
  let cannibalCount = 0
  let healthyOwners = 0
  let cannibalOwners = 0
  let totalShiftedOwners = 0
  let weightedBeforeQueue = 0
  let weightedAfterQueue = 0

  for (const st of neighborStations) {
    const owners = Number(st.shiftedOwners) || 0
    totalShiftedOwners += owners
    if (st.outcome.key === 'revived') revivedCount += 1
    if (st.outcome.key === 'cannibal') {
      cannibalCount += 1
      cannibalOwners += owners
    } else if ((st.beforeLoadPct ?? 0) >= 68) {
      healthyOwners += owners
    }
    weightedBeforeQueue += (st.beforeQueueMin ?? 0) * Math.max(1, owners)
    weightedAfterQueue += (st.afterQueueMin ?? 0) * Math.max(1, owners)
  }

  // 2. 新站客流因果构成（严格守恒：补盲 + 健康减压 + 存量蚕食 = 100%，且分子分母保持同一量纲）
  const newlyCoveredGrids = localImpact?.summary?.newlyCoveredCount
    ?? spatialImpact?.newlyCoveredGridCount
    ?? 0
  const hasStartFlows = Number.isFinite(investment?.infillStarts) || Number.isFinite(investment?.divertedStarts)
  const infillStarts = hasStartFlows
    ? (Number.isFinite(investment?.infillStarts) ? investment.infillStarts : 0)
    : (Number.isFinite(stationRelief?.infillOwners) ? stationRelief.infillOwners : newlyCoveredGrids * 9)
  const divertedTotal = hasStartFlows
    ? (Number.isFinite(investment?.divertedStarts) ? investment.divertedStarts : 0)
    : totalShiftedOwners
  const cannibalShareOfDiverted = totalShiftedOwners > 0
    ? cannibalOwners / totalShiftedOwners
    : 0
  const cannibalFlowRaw = divertedTotal * cannibalShareOfDiverted
  const healthyFlowRaw = Math.max(0, divertedTotal - cannibalFlowRaw)
  const flowDenominator = infillStarts + healthyFlowRaw + cannibalFlowRaw

  let infillPct = 0
  let healthyReliefPct = 0
  let cannibalPct = 0
  if (flowDenominator > 1e-6) {
    infillPct = Math.round((infillStarts / flowDenominator) * 100)
    cannibalPct = Math.round((cannibalFlowRaw / flowDenominator) * 100)
    healthyReliefPct = Math.max(0, 100 - infillPct - cannibalPct)
  } else {
    healthyReliefPct = 100
  }
  const healthyTotalPct = Math.min(100, infillPct + healthyReliefPct)

  // 3. 车主寻桩与等待耗时对比（仅含路网行车 + 站内排队，不假定单车剩余电量与补能时长）
  const beforeDrive = roundTo(
    localImpact?.summary?.beforeAvgMin ?? spatialImpact?.beforeAvgMinutes ?? 7.2,
    1,
  )
  const afterDrive = roundTo(
    localImpact?.summary?.afterAvgMin ?? spatialImpact?.afterAvgMinutes ?? Math.max(2.2, beforeDrive - 1.5),
    1,
  )
  const queueWeightSum = neighborStations.reduce((s, st) => s + Math.max(1, Number(st.shiftedOwners) || 0), 0)
  const beforeQueue = queueWeightSum > 0
    ? roundTo(weightedBeforeQueue / queueWeightSum, 1)
    : (newlyCoveredGrids > 0 ? 4.0 : 2.0)
  const afterQueue = queueWeightSum > 0
    ? roundTo(weightedAfterQueue / queueWeightSum, 1)
    : roundTo(Math.max(0, beforeQueue * 0.3), 1)

  const beforeTotalMin = roundTo(beforeDrive + beforeQueue, 1)
  const afterTotalMin = roundTo(afterDrive + afterQueue, 1)
  const savedTotalMin = roundTo(Math.max(0, beforeTotalMin - afterTotalMin), 1)

  // 3b. 具体分流与受惠来源明细（按真实老站名称与真实六边形网格号列出，避免笼统百分比）
  const concreteSources = []
  const maxStationShifted = Math.max(
    1,
    ...neighborStations.map(st => Number(st.shiftedOwners) || 0),
  )
  for (const st of neighborStations.slice(0, 3)) {
    const shifted = roundTo(Number(st.shiftedOwners) || 0, 1)
    const beforeLoad = Math.round(st.beforeLoadPct ?? 0)
    const afterLoad = Math.round(st.afterLoadPct ?? 0)
    concreteSources.push({
      key: `st_${st.id}`,
      kind: 'station',
      label: st.name || st.id,
      tag: st.outcome?.label || '老站分流',
      isWarn: st.outcome?.key === 'cannibal',
      detail: `分流 ${shifted} 人 · 负荷 ${beforeLoad}→${afterLoad}%`,
      barPct: Math.max(12, Math.min(100, Math.round((shifted / maxStationShifted) * 100))),
      coordinates: st.coordinates || null,
      station: st,
    })
  }

  const localGrids = Array.isArray(localImpact?.localGrids) ? localImpact.localGrids : []
  const benefitedGrids = localGrids
    .filter(g => g.newlyCovered || (g.reliefPct ?? 0) >= 8 || (g.dropMin ?? 0) >= 0.4)
    .sort((a, b) => {
      if (Boolean(b.newlyCovered) !== Boolean(a.newlyCovered)) return Number(b.newlyCovered) - Number(a.newlyCovered)
      if (Boolean(b.isAnchor) !== Boolean(a.isAnchor)) return Number(b.isAnchor) - Number(a.isAnchor)
      return ((b.reliefPct ?? 0) - (a.reliefPct ?? 0)) || ((b.dropMin ?? 0) - (a.dropMin ?? 0))
    })

  const remainingSlots = Math.max(1, 4 - concreteSources.length)
  for (const g of benefitedGrids.slice(0, remainingSlots)) {
    const gridDetail = g.newlyCovered
      ? `新增补盲 · 车程 ${g.afterMinutes ?? '—'}分`
      : (typeof g.beforeMinutes === 'number' && typeof g.afterMinutes === 'number' && g.dropMin > 0.1
        ? `车程 ${g.beforeMinutes}→${g.afterMinutes}分 · 减压 ${Math.round(g.reliefPct ?? 0)}%`
        : `局域减压 ${Math.round(g.reliefPct ?? 0)}%`)
    concreteSources.push({
      key: `grid_${g.gridId}`,
      kind: 'grid',
      label: g.isAnchor ? `${g.gridId}（拟建格）` : `网格 ${g.gridId}`,
      tag: g.newlyCovered ? '盲区补盲' : '片区提速',
      isWarn: false,
      detail: gridDetail,
      barPct: Math.max(18, Math.min(100, Math.round(g.newlyCovered ? 92 : (g.reliefPct ?? 25)))),
      coordinates: g.centroid || null,
      station: null,
    })
  }

  // 4. 五项 CAPEX（含最近 10kV 变电站外线造价）+ 三模式 10 年折现 NPV 与动态回本
  let equipCostWan = 0
  let transformerCostWan = 0
  let gridLineCostWan = 0
  let civilCostWan = 0
  let landCapexWan = 0
  let totalGuns = 0
  let totalInstalledPowerKw = 0
  let nearestSubstation = null

  for (const cand of validCandidates) {
    const capex = estimateCandidateCapexBreakdown({
      candidate: cand,
      stationConfig,
      landMode,
      substations,
    })
    if (cand.id === anchorCandidate.id) nearestSubstation = capex.nearestSubstation

    equipCostWan += capex.gunEquipWan
    transformerCostWan += capex.transformerCostWan
    gridLineCostWan += capex.lineCostWan
    civilCostWan += capex.civilCostWan
    landCapexWan += capex.landCapexWan
    totalGuns += capex.cfg.gunCount
    totalInstalledPowerKw += capex.cfg.totalPowerKw
  }

  equipCostWan = roundTo(equipCostWan, 1)
  transformerCostWan = roundTo(transformerCostWan, 1)
  gridLineCostWan = roundTo(gridLineCostWan, 1)
  civilCostWan = roundTo(civilCostWan, 1)
  landCapexWan = roundTo(landCapexWan, 1)

  // 保留算法原始估算值供输入框 placeholder 展示，再用自定义报价逐项覆盖并联动重算后续现金流。
  const estimatedCapex = {
    equip: equipCostWan,
    transformer: transformerCostWan,
    gridLine: gridLineCostWan,
    civil: civilCostWan,
    land: landCapexWan,
  }

  const effectiveAssumptions = normalizeFinanceAssumptions(financeAssumptions, modeMeta)
  if (effectiveAssumptions.equipCostWan !== null) equipCostWan = effectiveAssumptions.equipCostWan
  if (effectiveAssumptions.transformerCostWan !== null) transformerCostWan = effectiveAssumptions.transformerCostWan
  if (effectiveAssumptions.gridLineCostWan !== null) gridLineCostWan = effectiveAssumptions.gridLineCostWan
  if (effectiveAssumptions.civilCostWan !== null) civilCostWan = effectiveAssumptions.civilCostWan
  if (effectiveAssumptions.landCapexWan !== null) landCapexWan = effectiveAssumptions.landCapexWan

  const gridUpgradeExtraWan = effectiveAssumptions.gridUpgradeExtraWan
  const totalCapexWan = roundTo(
    equipCostWan + transformerCostWan + gridLineCostWan + civilCostWan + landCapexWan + (gridUpgradeExtraWan ?? 0),
    1,
  )
  const capexItems = [
    { key: 'equip', label: '充电设备', valueWan: equipCostWan },
    { key: 'transformer', label: '箱变配电', valueWan: transformerCostWan },
    { key: 'gridLine', label: '10kV外线', valueWan: gridLineCostWan },
    { key: 'civil', label: '土建消防', valueWan: civilCostWan },
    { key: 'land', label: `用地(${modeMeta.label})`, valueWan: landCapexWan },
  ]
  if (gridUpgradeExtraWan !== null && gridUpgradeExtraWan > 0) {
    capexItems.push({ key: 'gridUpgrade', label: '增容附加', valueWan: roundTo(gridUpgradeExtraWan, 1) })
  }

  // 统一日均电量估算：
  // - 若来自多站按 36 kWh/车次折算的方案电量，按 25.9/36 对齐 EVCIPA 单次充电量口径；
  // - 若来自单站 24h 功率积分电量，直接保留物理积分 kWh，不再把物理总电量误打 7.2 折；
  // - 再按利用率情景（保守 0.8 / 基准 1.0 / 乐观 1.2）缩放日均电量。
  const maxPhysicalDailyKwh = totalInstalledPowerKw * DC_SIMULTANEITY_FACTOR * 24 * 0.85
  const rawDailyKwh = Number.isFinite(investment?.dailyEnergyKwh) && investment.dailyEnergyKwh > 0
    ? (hasStartFlows
      ? investment.dailyEnergyKwh * (EVCIPA_SESSION_KWH / CHARGING_SESSION_ENERGY_KWH)
      : investment.dailyEnergyKwh)
    : Math.max(totalGuns * 5.2, infillStarts + divertedTotal) * EVCIPA_SESSION_KWH
  const baseDailyEnergyKwh = Math.round(
    maxPhysicalDailyKwh > 0 ? Math.min(rawDailyKwh, maxPhysicalDailyKwh) : rawDailyKwh,
  )
  const utilizationFactor = UTILIZATION_SCENARIO_FACTORS[effectiveAssumptions.utilizationScenario]
  const dailyEnergyKwh = Math.round(baseDailyEnergyKwh * utilizationFactor)
  const dailySessions = Math.max(1, Math.round(dailyEnergyKwh / EVCIPA_SESSION_KWH))

  const annualMaintWan = roundTo(equipCostWan * 0.042 + validCandidates.length * 1.8, 2)
  const annualRentWan = roundTo(totalGuns * effectiveAssumptions.annualRentPerGunWan, 2)
  const effectiveNetMarginPerKwh = effectiveAssumptions.netServiceMarginYuanPerKwh
    * effectiveAssumptions.opexRetentionRatio

  const simBase = {
    netMarginPerKwh: effectiveNetMarginPerKwh,
    discountRate: effectiveAssumptions.discountRatePct / 100,
    revShareRatio: effectiveAssumptions.revSharePct,
    annualRentWan,
    annualMaintWan,
    equipCostWan,
    totalCapexWan,
    maxPhysicalDailyKwh,
  }
  const mainSim = simulateDecisionCashFlows({ ...simBase, dailyEnergyKwh })
  const {
    annualGrossRevY1Wan,
    annualNetY1Wan,
    maxAnnualGrossRevWan,
    npvSeries,
    staticPaybackYears,
    dynamicPaybackYears,
    npv10Wan,
    capacityCappedIn10Yr,
  } = mainSim

  const irrPct = computeIrrPct(mainSim.cashFlows)
  const breakEvenDailyKwhPerGun = computeBreakEvenDailyKwhPerGun({
    totalCapexWan,
    totalGuns,
    annualMaintWan,
    annualRentWan,
    netServiceMarginYuanPerKwh: effectiveAssumptions.netServiceMarginYuanPerKwh,
    revShareRatio: effectiveAssumptions.revSharePct,
    opexRetentionRatio: effectiveAssumptions.opexRetentionRatio,
    years: 10,
  })
  const paybackRangeYears = {
    conservative: simulateDecisionCashFlows({
      ...simBase,
      dailyEnergyKwh: Math.round(baseDailyEnergyKwh * UTILIZATION_SCENARIO_FACTORS.conservative),
    }).dynamicPaybackYears,
    base: simulateDecisionCashFlows({
      ...simBase,
      dailyEnergyKwh: baseDailyEnergyKwh,
    }).dynamicPaybackYears,
    optimistic: simulateDecisionCashFlows({
      ...simBase,
      dailyEnergyKwh: Math.round(baseDailyEnergyKwh * UTILIZATION_SCENARIO_FACTORS.optimistic),
    }).dynamicPaybackYears,
  }

  // 5. 透明双碳分账（减绕行确定性减碳 + 补盲电动化潜力减碳）
  const detourSavedKmPerDay = Math.max(0, Math.round(dailySessions * Math.max(0, beforeDrive - afterDrive) * 0.56))
  const annualDetourCo2Tons = roundTo((detourSavedKmPerDay * DAYS_PER_YEAR * DETOUR_CO2_KG_PER_KM) / 1000, 1)
  const annualInfillCo2Tons = roundTo(
    (dailyEnergyKwh * (infillPct / 100) * DAYS_PER_YEAR * NET_CO2_KG_PER_KWH) / 1000,
    1,
  )

  // 6. 一句话综合体检判决
  let verdict = {
    grade: 'A',
    label: '优选落点',
    tone: 'emerald',
    summary: `健康增量 ${healthyTotalPct}%、每车省 ${savedTotalMin} 分钟，${modeMeta.label}模式动态回本 ${dynamicPaybackYears ? `${dynamicPaybackYears} 年` : '>10 年'}。`,
  }
  if (cannibalPct >= 40) {
    verdict = {
      grade: 'D',
      label: '蚕食预警',
      tone: 'danger',
      summary: `${cannibalPct}% 客流属低负荷老站存量蚕食（${cannibalCount} 座老站被分流），建议改选外围缺口格。`,
    }
  } else if (revivedCount > 0 && dynamicPaybackYears !== null && dynamicPaybackYears <= 6.5) {
    verdict = {
      grade: 'A+',
      label: '优先立项',
      tone: 'emerald',
      summary: `复活 ${revivedCount} 座过载老站、健康增量 ${healthyTotalPct}%，${modeMeta.label}模式 ${dynamicPaybackYears} 年动态回本。`,
    }
  } else if (dynamicPaybackYears === null || dynamicPaybackYears > 7.5) {
    verdict = {
      grade: 'B',
      label: '建议调优',
      tone: 'amber',
      summary: `片区提效明显（省 ${savedTotalMin} 分），但回本偏长（${dynamicPaybackYears ? `${dynamicPaybackYears} 年` : '>10 年'}），建议切换合作分成或调整站型。`,
    }
  }

  return {
    siteCount: validCandidates.length,
    landMode: modeMeta.key,
    landModeLabel: modeMeta.label,
    nearestSubstation,
    journey: {
      beforeDrive,
      afterDrive,
      beforeQueue,
      afterQueue,
      beforeTotalMin,
      afterTotalMin,
      savedTotalMin,
    },
    concreteSources,
    flows: {
      infillPct,
      healthyReliefPct,
      cannibalPct,
      healthyTotalPct,
      dailySessions,
      dailyEnergyKwh,
    },
    neighbors: {
      list: neighborStations,
      revivedCount,
      cannibalCount,
      totalShiftedOwners: roundTo(totalShiftedOwners, 1),
    },
    finance: {
      capexItems,
      estimatedCapex,
      totalCapexWan,
      gridUpgradeExtraWan,
      dailyEnergyKwh,
      annualGrossRevY1Wan,
      annualNetY1Wan,
      staticPaybackYears,
      dynamicPaybackYears,
      npv10Wan,
      npvSeries,
      maxAnnualGrossRevWan,
      capacityCappedIn10Yr,
      sessionKwhBasis: EVCIPA_SESSION_KWH,
      irrPct,
      breakEvenDailyKwhPerGun,
      paybackRangeYears,
      assumptions: {
        netServiceMarginYuanPerKwh: effectiveAssumptions.netServiceMarginYuanPerKwh,
        opexRetentionRatio: effectiveAssumptions.opexRetentionRatio,
        discountRatePct: effectiveAssumptions.discountRatePct,
        utilizationScenario: effectiveAssumptions.utilizationScenario,
        gridUpgradeExtraWan: effectiveAssumptions.gridUpgradeExtraWan,
        annualRentPerGunWan: effectiveAssumptions.annualRentPerGunWan,
        revSharePct: effectiveAssumptions.revSharePct,
        equipCostWan: effectiveAssumptions.equipCostWan,
        transformerCostWan: effectiveAssumptions.transformerCostWan,
        gridLineCostWan: effectiveAssumptions.gridLineCostWan,
        civilCostWan: effectiveAssumptions.civilCostWan,
        landCapexWan: effectiveAssumptions.landCapexWan,
        isCustom: effectiveAssumptions.isCustom,
      },
    },
    carbon: {
      annualDetourCo2Tons,
      annualInfillCo2Tons,
      totalCo2Tons: roundTo(annualDetourCo2Tons + annualInfillCo2Tons, 1),
    },
    verdict,
  }
}

const SCENARIO_DAY_LABELS = { weekday: '工作日', weekend: '周末' }

/**
 * 同一候选组合 8 情景（工作日/周末 × 凌晨/上午/下午/夜间）全时段校验：
 * 逐情景评估建前/建后覆盖率、净增缺口消减与剩余缺口，自动标出最薄弱时段。
 */
export function evaluatePlanAcrossScenarios({
  selectedCandidateIds = [],
  candidates = [],
  zoneGridIds = [],
  scenariosByKey = {},
  demandByScenario = {},
  twoStepAccessByScenario = {},
  resourceByCandidateId = null,
  sitingMode = 'capacity_gap',
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
} = {}) {
  const safeSelected = [...new Set((Array.isArray(selectedCandidateIds) ? selectedCandidateIds : []).filter(Boolean))]
  const rows = []
  let readyCount = 0

  for (const item of PLAN_FINANCE_SCENARIOS) {
    const label = `${SCENARIO_DAY_LABELS[item.dayType] || item.dayType} · ${TIME_PERIOD_LABELS[item.timePeriod] || item.timePeriod}`
    const scData = scenariosByKey?.[item.key]
    if (!scData || !scData.gridBaselines) {
      rows.push({
        key: item.key,
        dayType: item.dayType,
        timePeriod: item.timePeriod,
        label,
        ready: false,
        baselineCoveragePct: null,
        afterCoveragePct: null,
        gainPctPoints: null,
        gainedDemand: null,
        remainingGapDemand: null,
        newlyCoveredGridCount: null,
        isWeakest: false,
      })
      continue
    }

    const evalRes = evaluateSitePlan({
      zoneGridIds,
      gridBaselines: scData.gridBaselines,
      candidateTravelMinutes: scData.candidateTravelMinutes || {},
      demandByGridId: demandByScenario?.[item.key] || {},
      selectedCandidateIds: safeSelected,
      travelLimitMinutes,
      sitingMode,
      twoStepAccess: twoStepAccessByScenario?.[item.key] || null,
      resourceByCandidateId,
      candidates,
    })
    readyCount += 1
    rows.push({
      key: item.key,
      dayType: item.dayType,
      timePeriod: item.timePeriod,
      label,
      ready: true,
      sitingMode: evalRes.sitingMode,
      baselineCoveragePct: evalRes.baselineCoveragePct,
      afterCoveragePct: evalRes.planCoveragePct,
      gainPctPoints: evalRes.gainPctPoints,
      gainedDemand: evalRes.gainedDemand,
      remainingGapDemand: evalRes.remainingGapDemand,
      newlyCoveredGridCount: evalRes.newlyCoveredGridCount,
      isWeakest: false,
    })
  }

  const readyRows = rows.filter(r => r.ready)
  let weakestScenario = null
  let strongestScenario = null
  for (const row of readyRows) {
    if (
      !weakestScenario
      || row.remainingGapDemand > weakestScenario.remainingGapDemand + 1e-6
      || (
        Math.abs(row.remainingGapDemand - weakestScenario.remainingGapDemand) <= 1e-6
        && row.afterCoveragePct < weakestScenario.afterCoveragePct
      )
    ) {
      weakestScenario = row
    }
    if (
      !strongestScenario
      || row.gainedDemand > strongestScenario.gainedDemand + 1e-6
      || (
        Math.abs(row.gainedDemand - strongestScenario.gainedDemand) <= 1e-6
        && row.gainPctPoints > strongestScenario.gainPctPoints
      )
    ) {
      strongestScenario = row
    }
  }
  if (weakestScenario) weakestScenario.isWeakest = true

  const covVals = readyRows.map(r => r.afterCoveragePct).filter(v => typeof v === 'number' && Number.isFinite(v))
  return {
    selectedCandidateIds: safeSelected,
    scenarios: rows,
    readyCount,
    totalCount: PLAN_FINANCE_SCENARIOS.length,
    isComplete: readyCount === PLAN_FINANCE_SCENARIOS.length,
    weakestScenario,
    strongestScenario,
    minCoveragePct: covVals.length ? roundTo(Math.min(...covVals), 1) : null,
    maxCoveragePct: covVals.length ? roundTo(Math.max(...covVals), 1) : null,
    avgCoveragePct: covVals.length ? roundTo(covVals.reduce((s, v) => s + v, 0) / covVals.length, 1) : null,
  }
}
