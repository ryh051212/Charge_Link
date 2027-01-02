// 新增选址工程经济性与周边载体纯计算模块（零 Vue / DOM 依赖）：
// 单向依赖 siteConstants.js，供 siteSelection.js 及上层模块统一复用，杜绝循环依赖。

import {
  CIVIL_COST_WAN_PER_GUN,
  GRID_SIMULTANEITY_FACTOR,
  LAND_ACQUISITION_MODES,
  LINE_COST_WAN_PER_KM,
  STANDARD_TRANSFORMER_KVA,
  STATION_TIER_OPTIONS,
  WEIDU_CORE_LAT,
  WEIDU_CORE_LNG,
  ZONE_BASE_LAND_PRICE_PER_M2,
} from './siteConstants.js'

const METERS_PER_DEG_LAT = (Math.PI * 6371008.8) / 180

export function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function approxMetersBetween(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity
  const midLatRad = (((a[1] + b[1]) / 2) * Math.PI) / 180
  const dx = (a[0] - b[0]) * METERS_PER_DEG_LAT * Math.max(0.1, Math.cos(midLatRad))
  const dy = (a[1] - b[1]) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

// 选定站点后，基于真实高德 POI 查询周边地上公共停车场与地下车库/地下室载体（仅作选后查勘参考，不作前置过滤约束）
export function findNearbyParkingCarriers(coordsWgs84, rawPoisGeojson, radiusM = 450) {
  const empty = {
    searchRadiusM: radiusM,
    surfaceParkings: [],
    undergroundParkings: [],
    surfaceCount: 0,
    undergroundCount: 0,
    osmParkingCount: 0,
  }
  if (!Array.isArray(coordsWgs84) || coordsWgs84.length < 2) return empty
  const features = rawPoisGeojson?.features || []
  if (features.length === 0) return empty

  const [lng0, lat0] = coordsWgs84
  const cosLat = Math.cos((lat0 * Math.PI) / 180)
  const surface = []
  const underground = []

  for (const feat of features) {
    const props = feat?.properties || {}
    const coords = feat?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const rawCat = String(props.raw_category || '')
    const name = String(props.name || '')
    if (!rawCat.includes('停车场') && !name.includes('停车场') && !name.includes('地下车库')) continue

    const dx = (coords[0] - lng0) * 111320 * cosLat
    const dy = (coords[1] - lat0) * 111320
    const distM = Math.round(Math.hypot(dx, dy))
    if (distM > radiusM) continue

    const isUnderground = name.includes('地下') || rawCat.includes('地下')
    const item = {
      id: String(props.id || props.source_id || `${name}_${distM}`),
      name: name || (isUnderground ? '地下停车场' : '公共停车场'),
      address: String(props.address || ''),
      distM,
      kind: isUnderground ? 'underground' : 'surface',
      coordinates: coords,
    }
    if (isUnderground) underground.push(item)
    else surface.push(item)
  }

  surface.sort((a, b) => a.distM - b.distM)
  underground.sort((a, b) => a.distM - b.distM)

  return {
    searchRadiusM: radiusM,
    surfaceParkings: surface.slice(0, 4),
    undergroundParkings: underground.slice(0, 4),
    surfaceCount: surface.length,
    undergroundCount: underground.length,
    osmParkingCount: 0,
  }
}

// 根据站点等级、充电枪数与单枪额定功率计算装机规模、S04 口径配变参考容量、建议场地面积与设备参考投入
export function computeStationConfigMetrics(raw = {}) {
  const preset = STATION_TIER_OPTIONS.find(t => t.key === raw?.tier) || STATION_TIER_OPTIONS[1]
  const gunCount = Math.max(2, Math.min(32, Math.round(Number(raw?.gunCount) || preset.defaultGunCount)))
  const rawPower = Number(raw?.gunPowerKw) || preset.defaultGunPowerKw
  const chargeMode = preset.chargeMode || 'dc'
  const allowedPowers = chargeMode === 'ac' ? [7] : [60, 120, 180, 240]
  const gunPowerKw = allowedPowers.reduce((best, cur) => (
    Math.abs(cur - rawPower) < Math.abs(best - rawPower) ? cur : best
  ), preset.defaultGunPowerKw)

  const dcGunCount = chargeMode === 'ac' ? 0 : (chargeMode === 'mixed' ? Math.ceil(gunCount / 2) : gunCount)
  const acGunCount = chargeMode === 'ac' ? gunCount : (chargeMode === 'mixed' ? Math.floor(gunCount / 2) : 0)
  const totalPowerKw = dcGunCount * gunPowerKw + acGunCount * 7
  const rawKva = (totalPowerKw * GRID_SIMULTANEITY_FACTOR) / 0.9
  const transformerKva = STANDARD_TRANSFORMER_KVA.find(v => v >= rawKva) || Math.ceil(rawKva / 500) * 500
  const requiredAreaM2 = Math.max(preset.minAreaM2, Math.round(gunCount * 32 + 40))
  const unitDcCostWan = gunPowerKw <= 60 ? 4.2 : (gunPowerKw <= 120 ? 7.2 : (gunPowerKw <= 180 ? 9.8 : 12.8))
  const unitAcCostWan = 0.65
  const equipmentCostWan = roundTo(dcGunCount * unitDcCostWan + acGunCount * unitAcCostWan + transformerKva * 0.032, 1)

  return {
    tier: preset.key,
    tierLabel: preset.label,
    chargeMode,
    gunCount,
    dcGunCount,
    acGunCount,
    gunPowerKw,
    totalPowerKw,
    transformerKva,
    requiredAreaM2,
    equipmentCostWan,
  }
}

function approxKmToWeiduCore(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return 3
  const dx = (coords[0] - WEIDU_CORE_LNG) * 92.2
  const dy = (coords[1] - WEIDU_CORE_LAT) * 111.2
  return Math.hypot(dx, dy)
}

// 统一估算任意候选场地的透明情景参考地价（元/㎡）与地价性价比标签（若已有后端轮廓估值则直接沿用）
export function estimateCandidateLandEconomics(candidate, gridDetail = null) {
  if (typeof candidate?.estimatedLandPricePerM2 === 'number' && Number.isFinite(candidate.estimatedLandPricePerM2)) {
    return {
      estimatedLandPricePerM2: candidate.estimatedLandPricePerM2,
      landPriceTier: candidate.landPriceTier || (candidate.estimatedLandPricePerM2 <= 2000 ? '偏低' : (candidate.estimatedLandPricePerM2 <= 2750 ? '适中' : '偏高')),
      costPerformanceLabel: candidate.costPerformanceLabel || (candidate.estimatedLandPricePerM2 <= 2350 ? '地价高性价比' : '性价比适中'),
      landUseContext: candidate.landUseContext || gridDetail?.dominantZone || '综合用地',
    }
  }
  const basePrice = ZONE_BASE_LAND_PRICE_PER_M2[candidate?.zoneId] ?? 2150
  const distKm = approxKmToWeiduCore(candidate?.coordinates)
  const distFactor = Math.max(0.86, Math.min(1.12, 1.12 - distKm * 0.045))
  const roadDist = typeof candidate?.snapDistM === 'number' ? candidate.snapDistM : 85
  const roadFactor = roadDist <= 65 ? 1.04 : (roadDist <= 140 ? 1.0 : 0.94)
  const hasParking = candidate?.sourceType === 'amap_parking_poi' || Boolean(candidate?.nearbyParking)
  const parkingFactor = hasParking ? 0.86 : 1.0
  const landUseContext = gridDetail?.dominantZone || (hasParking ? '公共停车设施' : '综合用地')
  const useFactor = String(landUseContext).includes('商') ? 1.08 : (String(landUseContext).includes('郊') ? 0.9 : 1.0)

  const estimatedLandPricePerM2 = Math.round((basePrice * distFactor * roadFactor * parkingFactor * useFactor) / 50) * 50
  const landPriceTier = estimatedLandPricePerM2 <= 2000
    ? '偏低'
    : (estimatedLandPricePerM2 <= 2750 ? '适中' : '偏高')
  const costPerformanceLabel = (estimatedLandPricePerM2 <= 2150 || (hasParking && estimatedLandPricePerM2 <= 2650))
    ? '地价高性价比'
    : (estimatedLandPricePerM2 >= 3100 && !hasParking ? '地价偏高' : '性价比适中')

  return {
    estimatedLandPricePerM2,
    landPriceTier,
    costPerformanceLabel,
    landUseContext,
  }
}

export function findNearestSubstationInfo(coordinates, substations = []) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null
  const list = Array.isArray(substations)
    ? substations
    : (Array.isArray(substations?.features) ? substations.features : [])
  if (list.length === 0) return null

  let best = null
  for (const item of list) {
    const coords = Array.isArray(item)
      ? item
      : (item?.geometry?.coordinates || item?.coordinates)
    if (!Array.isArray(coords) || coords.length < 2) continue
    const distM = approxMetersBetween(coordinates, coords)
    if (!Number.isFinite(distM)) continue
    if (!best || distM < best.distM) {
      const props = item?.properties || item || {}
      const kv = Number(props.voltage_kv_max) || null
      const kvText = kv ? `${kv}kV` : '10kV+'
      const roadHint = typeof props.nearest_roads_hint === 'string'
        ? props.nearest_roads_hint.split('、')[0]
        : ''
      const name = props.name || (roadHint ? `${kvText} 变电站（${roadHint}）` : `${kvText} 变电站`)
      best = {
        name,
        voltageKv: kv,
        coordinates: [Number(coords[0]), Number(coords[1])],
        distM: Math.round(distM),
        distKm: roundTo(distM / 1000, 2),
      }
    }
  }
  if (!best) return null
  return {
    ...best,
    lineCostWan: roundTo(Math.max(4, best.distKm * LINE_COST_WAN_PER_KM), 1),
  }
}

/** 统一计算单站 5 项 CAPEX 明细，供求解器预算约束与建后回本看板共用。 */
export function estimateCandidateCapexBreakdown({
  candidate,
  stationConfig = null,
  landMode = 'coop',
  substations = [],
} = {}) {
  const cfg = computeStationConfigMetrics(candidate?.stationConfig || stationConfig || {})
  const landEcon = estimateCandidateLandEconomics(candidate)
  const modeMeta = LAND_ACQUISITION_MODES.find(m => m.key === landMode) || LAND_ACQUISITION_MODES[0]
  const nearestSubstation = findNearestSubstationInfo(candidate?.coordinates, substations)

  // 统一与 computeStationConfigMetrics 使用 0.032 万/kVA 配变单价，确保设备费 = 桩体 + 配变精确守恒
  const transformerCostWan = roundTo(cfg.transformerKva * 0.032, 1)
  const gunEquipWan = roundTo(Math.max(0, cfg.equipmentCostWan - transformerCostWan), 1)
  const lineCostWan = nearestSubstation ? nearestSubstation.lineCostWan : 16.5
  const civilCostWan = roundTo(cfg.gunCount * CIVIL_COST_WAN_PER_GUN, 1)
  const landCapexWan = roundTo((cfg.requiredAreaM2 * landEcon.estimatedLandPricePerM2 * modeMeta.capexFactor) / 10000, 1)
  const capexWan = roundTo(gunEquipWan + transformerCostWan + lineCostWan + civilCostWan + landCapexWan, 1)

  return {
    cfg,
    nearestSubstation,
    gunEquipWan,
    transformerCostWan,
    lineCostWan,
    civilCostWan,
    landCapexWan,
    capexWan,
  }
}

// ============================================================================
// 约束前 vs 约束后摘要对比 + 年化综合社会成本权衡曲线（统一量纲：万元/年）
// - 严守 null ≠ 0：任一必需子项缺失时保留 null，且总额同步保持 null，绝不按 0 填补；
// - 暂缺真实配电网拓扑时，网损成本默认关闭并显式标注「未含真实配网潮流 / 暂不计入」。
// ============================================================================

export const ANNUALIZED_SOCIAL_COST_PARAMS = Object.freeze({
  discountRate: 0.08, // 与 DEFAULT_FINANCE_ASSUMPTIONS.discountRatePct = 8% 同源
  projectYears: 10, // 10 年折旧周期，与 10 年 NPV/盈亏平衡同源
  daysPerYear: 365,
  annualMaintRateOfEquip: 0.042, // 与 sitePostImpact.js 设备年维护率一致
  annualFixedOpsPerStationWan: 1.8, // 与 sitePostImpact.js 单站年固定运维一致（万元/站·年）
  avgAccessSpeedKmh: 25, // 城区寻桩平均车速（km/h）
  evKwhPer100Km: 16, // 百公里综合电耗（kWh/100km），与双碳口径一致
  electricityPriceYuanPerKwh: 1.05, // 充电/转移综合电价（元/kWh）
  valueOfTimeYuanPerHour: 45, // 车主排队时间机会成本（元/小时）
  optionalGridLossRate: 0.035, // 可选网损粗估率（默认关闭，仅用户主动开启时参考）
  optionalGridSupplyPriceYuanPerKwh: 0.65, // 购电侧估算单价（元/kWh）
  unreachableDrivePenaltyMinutes: 30, // 未覆盖盲区等效寻桩耗时（与 sitePostImpact.js 同源）
  defaultBaselineQueueMinutes: 6.5, // 无邻站实测队列时的默认高峰排队基线（分钟）
  evcipaSessionKwh: 25.9, // EVCIPA 单次充电量（kWh/次）
})

const CONSTRAINT_REASON_LABELS = Object.freeze({
  budget_exceeded: '超预算上限',
  missing_capex_for_budget: '缺投资估值',
  total_transformer_exceeded: '超配变上限',
  transformer_capacity_exceeded: '超单站配变',
  missing_transformer_load: '缺配变负荷',
  queue_limit_exceeded: '超排队上限',
  missing_service_capacity: '缺有效能力',
  redline_blocked: '空间红线/核验未过',
})

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function toNonNegativeOrNull(value) {
  const num = toFiniteNumberOrNull(value)
  return num !== null && num >= 0 ? num : null
}

function roundNullable(value, digits = 2) {
  const num = toFiniteNumberOrNull(value)
  if (num === null) return null
  const factor = 10 ** digits
  const rounded = Math.round(num * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

/** 等额资金回收系数 CRF(r, T)，r=0 时退化为 1/T；非法参数返回 null。 */
export function computeCapitalRecoveryFactor(
  discountRate = ANNUALIZED_SOCIAL_COST_PARAMS.discountRate,
  projectYears = ANNUALIZED_SOCIAL_COST_PARAMS.projectYears,
) {
  const r = toNonNegativeOrNull(discountRate)
  const years = toFiniteNumberOrNull(projectYears)
  if (r === null || years === null || years <= 0) return null
  if (r === 0) return 1 / years
  const pow = (1 + r) ** years
  return (r * pow) / (pow - 1)
}

/**
 * 汇总「约束前（无硬约束）vs 约束后（当前硬约束）」摘要对比：
 * 比较推荐站数、覆盖率、淘汰候选总数与按原因分类计数，不改变既有求解器返回结构。
 */
export function buildConstraintBeforeAfterSummary({
  unconstrainedResult = null,
  constrainedResult = null,
  constraints = null,
  candidates = [],
  checklistByCandidateId = {},
} = {}) {
  const c = constraints && typeof constraints === 'object' ? constraints : {}
  const maxBudgetWan = toNonNegativeOrNull(c.maxBudgetWan)
  const maxTotalTransformerKva = toNonNegativeOrNull(c.maxTotalTransformerKva)
  const maxQueueMinutes = toNonNegativeOrNull(c.maxQueueMinutes)
  const hasActiveConstraints = maxBudgetWan !== null || maxTotalTransformerKva !== null || maxQueueMinutes !== null

  const constraintLabels = []
  if (maxBudgetWan !== null) constraintLabels.push(`预算 ≤${maxBudgetWan}万`)
  if (maxTotalTransformerKva !== null) constraintLabels.push(`配变 ≤${maxTotalTransformerKva}kVA`)
  if (maxQueueMinutes !== null) constraintLabels.push(`排队 ≤${maxQueueMinutes}分`)
  constraintLabels.push('空间红线')

  const extractSide = (result) => {
    if (!result || typeof result !== 'object') {
      return {
        stationCount: null,
        coveragePct: null,
        gainedDemand: null,
        totalCapexWan: null,
        selectedIds: [],
      }
    }
    const selectedIds = Array.isArray(result.selectedIds) ? result.selectedIds : []
    const covPct = toFiniteNumberOrNull(result.evaluation?.planCoveragePct)
    const gainedDemand = toFiniteNumberOrNull(result.evaluation?.gainedDemand)
    const totalCapexWan = toFiniteNumberOrNull(result.resourceUsage?.totalCapexWan)
    return {
      stationCount: selectedIds.length,
      coveragePct: roundNullable(covPct, 1),
      gainedDemand: roundNullable(gainedDemand, 2),
      totalCapexWan: roundNullable(totalCapexWan, 1),
      selectedIds,
    }
  }

  const before = extractSide(unconstrainedResult)
  const after = extractSide(constrainedResult)

  const deltaStationCount = before.stationCount !== null && after.stationCount !== null
    ? after.stationCount - before.stationCount
    : null
  const deltaCoveragePctPoints = before.coveragePct !== null && after.coveragePct !== null
    ? roundNullable(after.coveragePct - before.coveragePct, 1)
    : null

  // 统计硬约束淘汰 + 红线/核验拦截（按 candidateId 去重计数，同时保留各原因命中次数）
  const reasonMap = new Map()
  const hardRejectedIds = new Set()
  const rawRejected = Array.isArray(constrainedResult?.rejectedCandidates)
    ? constrainedResult.rejectedCandidates
    : []
  for (const item of rawRejected) {
    if (!item || !item.candidateId) continue
    hardRejectedIds.add(String(item.candidateId))
    const reasons = Array.isArray(item.reasons) && item.reasons.length > 0 ? item.reasons : ['budget_exceeded']
    for (const reasonKey of reasons) {
      reasonMap.set(reasonKey, (reasonMap.get(reasonKey) || 0) + 1)
    }
  }

  const redlineBlockedIds = new Set()
  for (const cand of Array.isArray(candidates) ? candidates : []) {
    if (!cand || !cand.id) continue
    const override = checklistByCandidateId?.[cand.id] || {}
    const hasBlockedCheck = Object.values(override).some(v => v === 'blocked')
    if (cand.feasible === false || hasBlockedCheck) {
      redlineBlockedIds.add(String(cand.id))
    }
  }
  if (redlineBlockedIds.size > 0) {
    reasonMap.set('redline_blocked', redlineBlockedIds.size)
  }

  const allRejectedIds = new Set([...hardRejectedIds, ...redlineBlockedIds])
  const reasonCounts = [...reasonMap.entries()]
    .map(([key, count]) => ({
      key,
      label: CONSTRAINT_REASON_LABELS[key] || key,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))

  return {
    hasActiveConstraints,
    constraintLabels,
    before,
    after,
    delta: {
      stationCount: deltaStationCount,
      coveragePctPoints: deltaCoveragePctPoints,
    },
    rejectedTotalCount: allRejectedIds.size,
    hardConstraintRejectedCount: hardRejectedIds.size,
    redlineBlockedCount: redlineBlockedIds.size,
    reasonCounts,
  }
}

/**
 * 计算单一站数方案的「年化综合社会成本（万元/年）」：
 * - 必填 4 项：年化固定投资 + 年化运维 + 用户转移耗电 + 排队时间成本；
 * - 可选 1 项：网损粗估（includeOptionalGridLoss 默认 false，关闭时为 null 并标注未含真实配网潮流）；
 * - 严格保证：任一必需项为 null 时保留 null 且 totalAnnualCostWan = null；全齐时各项之和与总额严格一致。
 */
export function computeAnnualizedSocialCost({
  stationCount = 0,
  totalCapexWan = null,
  equipCostWan = null,
  annualRentWan = 0,
  dailyTrips = null,
  avgDriveMinutes = null,
  avgQueueMinutes = null,
  dailyEnergyKwh = null,
  includeOptionalGridLoss = false,
  params = null,
} = {}) {
  const p = { ...ANNUALIZED_SOCIAL_COST_PARAMS, ...(params && typeof params === 'object' ? params : {}) }
  const n = toNonNegativeOrNull(stationCount)
  const crf = computeCapitalRecoveryFactor(p.discountRate, p.projectYears)

  const capex = toNonNegativeOrNull(totalCapexWan)
  const equip = toNonNegativeOrNull(equipCostWan)
  const rent = toNonNegativeOrNull(annualRentWan) ?? 0
  const trips = toNonNegativeOrNull(dailyTrips)
  const driveMin = toNonNegativeOrNull(avgDriveMinutes)
  const queueMin = toNonNegativeOrNull(avgQueueMinutes)
  const energyKwh = toNonNegativeOrNull(dailyEnergyKwh)

  // 1. 年化固定投资（万元/年）= CAPEX × CRF(r, T)
  const annualizedCapexWan = capex !== null && crf !== null
    ? roundNullable(capex * crf, 2)
    : null

  // 2. 年化运维（万元/年）= 设备费 × 4.2% + 站数 × 1.8 + 年租金（0 站为 0）
  let annualOmWan = null
  if (n === 0) {
    annualOmWan = 0
  } else if (n !== null && equip !== null) {
    annualOmWan = roundNullable(
      equip * p.annualMaintRateOfEquip + n * p.annualFixedOpsPerStationWan + rent,
      2,
    )
  }

  // 3. 用户转移耗电成本（万元/年）= 日车次 × 365 × (车程/60 × 均速 × 百公里电耗/100) × 电价 / 10000
  let annualDetourEnergyWan = null
  if (trips !== null && driveMin !== null) {
    const tripKm = (driveMin / 60) * p.avgAccessSpeedKmh
    const tripKwh = tripKm * (p.evKwhPer100Km / 100)
    annualDetourEnergyWan = roundNullable(
      (trips * p.daysPerYear * tripKwh * p.electricityPriceYuanPerKwh) / 10000,
      2,
    )
  }

  // 4. 排队时间成本（万元/年）= 日车次 × 365 × (排队分钟/60) × 时间价值 / 10000
  let annualQueueTimeWan = null
  if (trips !== null && queueMin !== null) {
    annualQueueTimeWan = roundNullable(
      (trips * p.daysPerYear * (queueMin / 60) * p.valueOfTimeYuanPerHour) / 10000,
      2,
    )
  }

  // 5. 网损成本：默认关闭（缺真实配网拓扑，严禁伪造精确潮流）；仅显式开启可选估算时按线损率粗估
  const gridLossIncluded = Boolean(includeOptionalGridLoss)
  let annualGridLossWan = null
  if (gridLossIncluded && energyKwh !== null) {
    annualGridLossWan = roundNullable(
      (energyKwh * p.daysPerYear * p.optionalGridLossRate * p.optionalGridSupplyPriceYuanPerKwh) / 10000,
      2,
    )
  }
  const gridLossNote = gridLossIncluded
    ? `可选网损粗估（${(p.optionalGridLossRate * 100).toFixed(1)}% 线损率，非真实配网潮流）`
    : '未含真实配网潮流 / 暂不计入'

  const missingComponents = []
  if (annualizedCapexWan === null) missingComponents.push('annualizedCapexWan')
  if (annualOmWan === null) missingComponents.push('annualOmWan')
  if (annualDetourEnergyWan === null) missingComponents.push('annualDetourEnergyWan')
  if (annualQueueTimeWan === null) missingComponents.push('annualQueueTimeWan')
  if (gridLossIncluded && annualGridLossWan === null) missingComponents.push('annualGridLossWan')

  // 总额直接由已舍入的各项求和，确保表格/图表逐项相加与总额严格一致（零舍入尾差）
  const totalAnnualCostWan = missingComponents.length === 0
    ? roundNullable(
        annualizedCapexWan
        + annualOmWan
        + annualDetourEnergyWan
        + annualQueueTimeWan
        + (gridLossIncluded ? annualGridLossWan : 0),
        2,
      )
    : null

  return {
    unit: '万元/年',
    stationCount: n,
    crf: crf !== null ? roundNullable(crf, 6) : null,
    annualizedCapexWan,
    annualOmWan,
    annualDetourEnergyWan,
    annualQueueTimeWan,
    annualGridLossWan,
    gridLossIncluded,
    gridLossNote,
    totalAnnualCostWan,
    missingComponents,
  }
}

/**
 * 按推荐站数 N = 0..maxN 生成「年化综合社会成本（万元/年）」权衡曲线：
 * - 复用候选点排序/约束求解顺序，逐级增加推荐站数 N；
 * - 随 N 增大，年化固定投资与运维单调上升，用户转移耗电与排队时间成本随可达性提升而下降，形成 U 型权衡曲线；
 * - 缺失核心输入（如需求总量或车程基线）时严格保留 null，不虚构数字。
 */
export function buildAnnualizedSocialCostCurve({
  orderedCandidates = [],
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  stationConfig = null,
  landMode = 'coop',
  substations = [],
  resourceByCandidateId = {},
  travelLimitMinutes = 10,
  maxN = 5,
  dailyTripsOverride = null,
  baselineQueueMinutes = null,
  includeOptionalGridLoss = false,
  params = null,
} = {}) {
  const p = { ...ANNUALIZED_SOCIAL_COST_PARAMS, ...(params && typeof params === 'object' ? params : {}) }
  const modeMeta = LAND_ACQUISITION_MODES.find(m => m.key === landMode) || LAND_ACQUISITION_MODES[0]
  const usableCandidates = (Array.isArray(orderedCandidates) ? orderedCandidates : [])
    .filter(c => c && c.id && c.feasible !== false)
  const capN = Math.max(0, Math.min(usableCandidates.length, Math.floor(Number(maxN) || 5)))
  const grids = Array.isArray(zoneGridIds) ? zoneGridIds : []

  // 统计区域有效需求权重与日均车次（若外部直接传入 dailyTripsOverride 则优先采用；否则由时段有效需求折算日车次）
  let totalDemandWeight = 0
  let hasValidGridDemand = false
  let hasAnyBaseline = false
  for (const gid of grids) {
    const d = toNonNegativeOrNull(demandByGridId?.[gid])
    if (d !== null && d > 0) {
      totalDemandWeight += d
      hasValidGridDemand = true
    }
    const base = gridBaselines?.[gid]
    if (base && (typeof base.baselineCovered === 'boolean' || toNonNegativeOrNull(base.baselineMinutes) !== null)) {
      hasAnyBaseline = true
    }
  }

  // 6 小时单时段需求折算全天车次（典型系数 ~2.6，与全天 4 时段分布同量级）；缺需求时保持 null
  const resolvedDailyTrips = toNonNegativeOrNull(dailyTripsOverride)
    ?? (hasValidGridDemand ? roundNullable(totalDemandWeight * 2.6, 1) : null)

  const crf = computeCapitalRecoveryFactor(p.discountRate, p.projectYears)

  // 预计算每个候选点的单站投资与设备费用
  const capexByCandId = new Map()
  for (const cand of usableCandidates.slice(0, capN)) {
    const breakdown = estimateCandidateCapexBreakdown({
      candidate: cand,
      stationConfig,
      landMode,
      substations,
    })
    const res = resourceByCandidateId?.[cand.id]
    const totalCapexWan = toNonNegativeOrNull(res?.capexWan) ?? breakdown.capexWan
    const equipCostWan = breakdown.gunEquipWan + breakdown.transformerCostWan
    const annualRentWan = breakdown.cfg.gunCount * (modeMeta.annualRentPerGunWan || 0)
    const queueMin = toNonNegativeOrNull(res?.estimatedQueueMinutes)
    capexByCandId.set(cand.id, {
      totalCapexWan,
      equipCostWan,
      annualRentWan,
      queueMin,
    })
  }

  // 基线覆盖率与车程，供队列缓解比例计算
  function evaluateStepAccess(selectedIds) {
    if (grids.length === 0 || !hasAnyBaseline) {
      return { coveragePct: null, avgDriveMinutes: null, coveredWeightRatio: null }
    }
    let weightedDrive = 0
    let coveredWeight = 0
    let totalWeight = 0

    for (const gid of grids) {
      const base = gridBaselines?.[gid]
      const d = toNonNegativeOrNull(demandByGridId?.[gid])
      const w = hasValidGridDemand ? (d ?? 0) : 1
      if (w <= 0) continue

      let bestMin = base?.baselineCovered && toNonNegativeOrNull(base?.baselineMinutes) !== null
        ? Number(base.baselineMinutes)
        : null
      for (const cid of selectedIds) {
        const m = toNonNegativeOrNull(candidateTravelMinutes?.[cid]?.[gid])
        if (m !== null && m <= travelLimitMinutes) {
          if (bestMin === null || m < bestMin) bestMin = m
        }
      }
      const isCovered = bestMin !== null && bestMin <= travelLimitMinutes
      if (isCovered) coveredWeight += w
      weightedDrive += w * (isCovered ? bestMin : p.unreachableDrivePenaltyMinutes)
      totalWeight += w
    }

    if (totalWeight <= 0) {
      return { coveragePct: null, avgDriveMinutes: null, coveredWeightRatio: null }
    }
    const coveredRatio = coveredWeight / totalWeight
    return {
      coveragePct: roundNullable(coveredRatio * 100, 1),
      avgDriveMinutes: roundNullable(weightedDrive / totalWeight, 2),
      coveredWeightRatio: coveredRatio,
    }
  }

  const baseAccess = evaluateStepAccess([])
  const resolvedBaseQueueMin = toNonNegativeOrNull(baselineQueueMinutes)
    ?? (baseAccess.coveredWeightRatio !== null
      ? roundNullable(p.defaultBaselineQueueMinutes + (1 - baseAccess.coveredWeightRatio) * 6, 2)
      : null)

  const points = []
  let bestPoint = null

  for (let n = 0; n <= capN; n += 1) {
    const picked = usableCandidates.slice(0, n)
    const selectedIds = picked.map(c => c.id)

    let totalCapexWan = 0
    let equipCostWan = 0
    let annualRentWan = 0
    let newQueueSum = 0
    let newQueueCount = 0
    for (const cand of picked) {
      const info = capexByCandId.get(cand.id)
      totalCapexWan += info.totalCapexWan
      equipCostWan += info.equipCostWan
      annualRentWan += info.annualRentWan
      if (info.queueMin !== null) {
        newQueueSum += info.queueMin
        newQueueCount += 1
      }
    }
    totalCapexWan = roundNullable(totalCapexWan, 1)
    equipCostWan = roundNullable(equipCostWan, 1)
    annualRentWan = roundNullable(annualRentWan, 2)

    const stepAccess = n === 0 ? baseAccess : evaluateStepAccess(selectedIds)
    // 排队时长随建站数量增加按新站分流与余量平滑下降（保持非负单调缓解趋势）
    let avgQueueMinutes = null
    if (resolvedBaseQueueMin !== null) {
      if (n === 0) {
        avgQueueMinutes = resolvedBaseQueueMin
      } else {
        const gainRatio = baseAccess.coveredWeightRatio !== null && stepAccess.coveredWeightRatio !== null
          ? Math.max(0, stepAccess.coveredWeightRatio - baseAccess.coveredWeightRatio)
          : 0
        const reliefFactor = Math.max(0.28, 1 - 0.16 * Math.min(n, 5) - gainRatio * 0.45)
        const relievedBase = resolvedBaseQueueMin * reliefFactor
        const newStationQueue = newQueueCount > 0 ? newQueueSum / newQueueCount : relievedBase
        avgQueueMinutes = roundNullable(Math.max(0, relievedBase * 0.75 + newStationQueue * 0.25), 2)
      }
    }

    const dailyEnergyKwh = resolvedDailyTrips !== null
      ? roundNullable(resolvedDailyTrips * p.evcipaSessionKwh, 1)
      : null

    const cost = computeAnnualizedSocialCost({
      stationCount: n,
      totalCapexWan,
      equipCostWan,
      annualRentWan,
      dailyTrips: resolvedDailyTrips,
      avgDriveMinutes: stepAccess.avgDriveMinutes,
      avgQueueMinutes,
      dailyEnergyKwh,
      includeOptionalGridLoss,
      params: p,
    })

    const point = {
      n,
      label: n === 0 ? '现状 (0站)' : `建 ${n} 站`,
      selectedIds,
      coveragePct: stepAccess.coveragePct,
      totalCapexWan,
      avgDriveMinutes: stepAccess.avgDriveMinutes,
      avgQueueMinutes,
      dailyTrips: resolvedDailyTrips,
      ...cost,
      isOptimal: false,
    }
    points.push(point)

    if (
      point.totalAnnualCostWan !== null
      && (!bestPoint || point.totalAnnualCostWan < bestPoint.totalAnnualCostWan - 1e-6)
    ) {
      bestPoint = point
    }
  }

  if (bestPoint) bestPoint.isOptimal = true

  return {
    unit: '万元/年',
    discountRate: p.discountRate,
    projectYears: p.projectYears,
    crf: crf !== null ? roundNullable(crf, 6) : null,
    includeOptionalGridLoss: Boolean(includeOptionalGridLoss),
    gridLossNote: includeOptionalGridLoss
      ? `可选网损粗估（${(p.optionalGridLossRate * 100).toFixed(1)}% 线损率，非真实配网潮流）`
      : '未含真实配网潮流 / 暂不计入',
    optimalN: bestPoint ? bestPoint.n : null,
    optimalTotalCostWan: bestPoint ? bestPoint.totalAnnualCostWan : null,
    points,
  }
}
