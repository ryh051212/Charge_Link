// 供需对齐公共纯函数引擎（2SFCA / E2SFCA + 五类 G 分型）：
// - 零 Vue / DOM 依赖，同时服务「服务分析单站负荷」与「新增选址真实能力缺口」；
// - 严守同一六边形网格 + 同一 (dayType, timePeriod) + 同一物理单位（辆/时段）；
// - 严守 null ≠ 0（绝不混用 0–100 相对热力分 demandIndex，也不把缺数站/缺数格填 0）；
// - 严守能力守恒：Σ Served_i <= Σ S_j；排队时长 q_j 仅进入广义耗时 t_eff = t_ij + q_j，不二次折减 S_j。

export const DEFAULT_ACCESS_THRESHOLD_MIN = 10
export const DEFAULT_HIGH_DEMAND_PERCENTILE = 0.75

// 截断高斯衰减分母常数（1 - exp(-0.5)），保证 G(0) = 1、G(T) = 0 且全程连续无台阶跳变
const GAUSSIAN_EDGE = Math.exp(-0.5)
const GAUSSIAN_DENOM = 1 - GAUSSIAN_EDGE

// E2SFCA 三档参考圈层标签（兼容 'step' 手算对照模式与地图 3/6/10 渐变圈层展示）
export const E2SFCA_DECAY_BANDS = [
  { maxRatio: 0.3, maxMinutesAt10: 3, weight: 1.0, label: '0–3 分钟' },
  { maxRatio: 0.6, maxMinutesAt10: 6, weight: 0.7, label: '3–6 分钟' },
  { maxRatio: 1.0, maxMinutesAt10: 10, weight: 0.35, label: '6–10 分钟' },
]

export const HIGH_DEMAND_PERCENTILE_OPTIONS = [
  { value: 0.5, label: 'P50 中位数' },
  { value: 0.65, label: 'P65 偏高位' },
  { value: 0.75, label: 'P75 高需位' },
  { value: 0.85, label: 'P85 核心热区' },
]

// 五类 G 供需分型元数据（+ G0 缺失/待核灰态）
export const FIVE_G_META = {
  G1: {
    code: 'G1',
    label: '高需纯盲区',
    shortLabel: 'G1 补盲',
    gapTier: 'critical_blank',
    actionLabel: '最高优补盲新建',
    desc: '高需求且 10 分钟无可达在服站（Sat = 0）',
    fill: '#ea580c',
    fillOpacity: 0.48,
    stroke: '#c2410c',
    strokeWidth: 1.35,
    tone: 'danger',
  },
  G2: {
    code: 'G2',
    label: '高需低供',
    shortLabel: 'G2 扩容',
    gapTier: 'underserved',
    actionLabel: '原地增容或新建分流',
    desc: '高需求且有可达站，但保障率 Sat < 60%',
    fill: '#f59e0b',
    fillOpacity: 0.38,
    stroke: '#b45309',
    strokeWidth: 1.15,
    tone: 'amber',
  },
  G3: {
    code: 'G3',
    label: '低需纯盲区',
    shortLabel: 'G3 远郊',
    gapTier: 'low_demand_blank',
    actionLabel: '低优备选微型便民站',
    desc: '低需求且 10 分钟无可达在服站（Sat = 0）',
    fill: '#94a3b8',
    fillOpacity: 0.28,
    stroke: '#64748b',
    strokeWidth: 0.9,
    tone: 'neutral',
  },
  G4: {
    code: 'G4',
    label: '高需高供',
    shortLabel: 'G4 平衡',
    gapTier: 'served',
    actionLabel: '维持运维·防重复投建',
    desc: '高需求且保障率达标（≥85% 高供，60–85% 过渡平衡）',
    fill: '#34d399',
    fillOpacity: 0.22,
    stroke: '#059669',
    strokeWidth: 0.85,
    tone: 'emerald',
  },
  G5: {
    code: 'G5',
    label: '低需高供',
    shortLabel: 'G5 充裕',
    gapTier: 'served',
    actionLabel: '控制重复建设·错峰引流',
    desc: '低需求且已有可达站点保障（≥95% 偏闲置）',
    fill: '#cbd5e1',
    fillOpacity: 0.14,
    stroke: '#94a3b8',
    strokeWidth: 0.65,
    tone: 'neutral',
  },
  G0: {
    code: 'G0',
    label: '缺失/待核',
    shortLabel: 'G0 待核',
    gapTier: 'missing',
    actionLabel: '补齐数据后再诊断',
    desc: '需求或关键供给字段缺失（严守 null ≠ 0）',
    fill: '#e2e8f0',
    fillOpacity: 0.32,
    stroke: '#64748b',
    strokeWidth: 0.95,
    tone: 'neutral',
  },
}

function toNonNegativeFiniteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : null
}

/** 按交通修正因子等比缩放路网车程矩阵，不修改原始矩阵对象。 */
export function scaleStationMinutesByGrid(stationMinutesByGrid, trafficFactor = 1) {
  if (!stationMinutesByGrid || typeof stationMinutesByGrid !== 'object') return stationMinutesByGrid
  const factor = Number.isFinite(trafficFactor) && trafficFactor > 0 ? trafficFactor : 1
  if (Math.abs(factor - 1) < 1e-6) return stationMinutesByGrid
  const scaled = {}
  for (const [gridId, row] of Object.entries(stationMinutesByGrid)) {
    if (!row || typeof row !== 'object') {
      scaled[gridId] = row
      continue
    }
    const nextRow = {}
    for (const [stationId, minutes] of Object.entries(row)) {
      nextRow[stationId] = typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0
        ? minutes * factor
        : minutes
    }
    scaled[gridId] = nextRow
  }
  return scaled
}

/** 校验路网耗时矩阵与网格需求集合的网格 ID 版本一致性，区分合法稀疏矩阵与跨版本错配。 */
export function hasMatchingGridRoutes(grids, stationMinutesByGrid) {
  if (!stationMinutesByGrid || typeof stationMinutesByGrid !== 'object') return false
  const routeKeys = Object.keys(stationMinutesByGrid)
  if (!routeKeys.length) return false

  let gridIdSet = null
  if (grids instanceof Map) {
    gridIdSet = new Set([...grids.keys()].map(String))
  } else if (Array.isArray(grids)) {
    gridIdSet = new Set(grids.filter(g => g && g.gridId != null).map(g => String(g.gridId)))
  } else if (grids && typeof grids === 'object') {
    gridIdSet = new Set(Object.keys(grids))
  }
  if (!gridIdSet || !gridIdSet.size) return false

  let matched = 0
  for (const id of routeKeys) {
    if (gridIdSet.has(id)) matched += 1
  }
  if (matched === 0) return false
  // 合法矩阵满足：全部矩阵行均属于当前网格集（含未吸附格省略的稀疏矩阵），或当前子片区全部被全区矩阵覆盖
  return matched === routeKeys.length || matched === gridIdSet.size
}

/**
 * 计算 E2SFCA / 标准 2SFCA 距离衰减权重 G(t_eff)。
 * - effectiveMinutes = t_ij(d,t) + q_j(d,t)
 * - decayMode = 'gaussian'（或默认别名 'e2sfca'）：截断高斯连续衰减，G(0)=1、G(T)=0，消除分段台阶跳变；
 * - decayMode = 'step'：旧版三档分段 0–3 分 1.00 / 3–6 分 0.70 / 6–10 分 0.35 / >10 分 0（对照验证用）；
 * - decayMode = 'uniform'：0–threshold 均为 1.00，>threshold 为 0（用于标准 2SFCA 手算对照）。
 */
export function e2sfcaWeight(
  effectiveMinutes,
  { thresholdMinutes = DEFAULT_ACCESS_THRESHOLD_MIN, decayMode = 'gaussian' } = {},
) {
  if (typeof effectiveMinutes !== 'number' || !Number.isFinite(effectiveMinutes) || effectiveMinutes < 0) {
    return 0
  }
  const limit = Number.isFinite(thresholdMinutes) && thresholdMinutes > 0
    ? thresholdMinutes
    : DEFAULT_ACCESS_THRESHOLD_MIN
  if (effectiveMinutes > limit + 1e-9) return 0
  if (decayMode === 'uniform') return 1

  const ratio = effectiveMinutes / limit
  if (decayMode === 'step') {
    if (ratio <= 0.3 + 1e-9) return 1.0
    if (ratio <= 0.6 + 1e-9) return 0.7
    return 0.35
  }

  if (ratio >= 1 - 1e-12) return 0
  return Math.max(0, (Math.exp(-0.5 * ratio * ratio) - GAUSSIAN_EDGE) / GAUSSIAN_DENOM)
}

/**
 * 计算正值数组的分位数阈值（线性插值 R-7 方法，默认 P75）。
 * 无有效值时返回 null。
 */
export function percentileThreshold(values, percentile = DEFAULT_HIGH_DEMAND_PERCENTILE) {
  const valid = []
  for (const raw of values || []) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      valid.push(raw)
    }
  }
  if (valid.length === 0) return null
  valid.sort((a, b) => a - b)
  const p = Number.isFinite(percentile) ? Math.max(0, Math.min(1, percentile)) : DEFAULT_HIGH_DEMAND_PERCENTILE
  const idx = p * (valid.length - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return valid[lo]
  return valid[lo] + (valid[hi] - valid[lo]) * (idx - lo)
}

/**
 * 按 CL-RFC-17 五类 G 规则对单个六边形网格分类（+ G0 缺失/待核）。
 */
export function classifyFiveG({
  demandVehicles,
  hasReachableStation = false,
  satisfaction = null,
  highDemandThreshold = null,
  missingSupply = false,
  missingRoute = false,
}) {
  if (demandVehicles === null || !Number.isFinite(demandVehicles) || missingSupply || missingRoute) {
    const subClass = demandVehicles === null
      ? 'missing_demand'
      : (missingRoute ? 'missing_route' : 'missing_supply')
    const subLabel = demandVehicles === null
      ? '需求缺失'
      : (missingRoute ? '路网未匹配' : '供给字段缺失')
    return {
      gClass: 'G0',
      subClass,
      subLabel,
      isBalancedTransition: false,
      isOverSupplied: false,
      meta: FIVE_G_META.G0,
    }
  }

  const threshold = Number.isFinite(highDemandThreshold) && highDemandThreshold > 0
    ? highDemandThreshold
    : 0
  const isHighDemand = demandVehicles > 0 && demandVehicles >= threshold

  if (!hasReachableStation) {
    const code = isHighDemand ? 'G1' : 'G3'
    return {
      gClass: code,
      subClass: code,
      subLabel: FIVE_G_META[code].label,
      isBalancedTransition: false,
      isOverSupplied: false,
      meta: FIVE_G_META[code],
    }
  }

  const sat = typeof satisfaction === 'number' && Number.isFinite(satisfaction) ? satisfaction : 0

  if (isHighDemand) {
    if (sat < 0.6) {
      return {
        gClass: 'G2',
        subClass: 'G2',
        subLabel: FIVE_G_META.G2.label,
        isBalancedTransition: false,
        isOverSupplied: false,
        meta: FIVE_G_META.G2,
      }
    }
    const isBalancedTransition = sat < 0.85
    return {
      gClass: 'G4',
      subClass: isBalancedTransition ? 'G4_balanced' : 'G4_high',
      subLabel: isBalancedTransition ? '高需基本平衡' : '高需高供',
      isBalancedTransition,
      isOverSupplied: false,
      meta: FIVE_G_META.G4,
    }
  }

  const isOverSupplied = sat >= 0.95
  return {
    gClass: 'G5',
    subClass: isOverSupplied ? 'G5_idle' : 'G5_covered',
    subLabel: isOverSupplied ? '低需高供（偏闲置）' : '低需已覆盖',
    isBalancedTransition: false,
    isOverSupplied,
    meta: FIVE_G_META.G5,
  }
}

// 统一归一化网格需求输入，严守仅认真实辆/时段，绝不回落 demandIndex。
function normalizeGridDemandEntries(grids) {
  const entries = []
  if (grids instanceof Map) {
    for (const [gridId, detail] of grids) {
      const demand = typeof detail === 'number'
        ? toNonNegativeFiniteOrNull(detail)
        : toNonNegativeFiniteOrNull(detail?.estimatedChargingVehicles ?? detail?.demandVehicles)
      entries.push([String(gridId), demand])
    }
    return entries
  }
  if (Array.isArray(grids)) {
    for (const item of grids) {
      if (!item || item.gridId == null) continue
      const demand = toNonNegativeFiniteOrNull(item.estimatedChargingVehicles ?? item.demandVehicles)
      entries.push([String(item.gridId), demand])
    }
    return entries
  }
  if (grids && typeof grids === 'object') {
    for (const [gridId, value] of Object.entries(grids)) {
      const demand = typeof value === 'number' || value === null || value === undefined
        ? toNonNegativeFiniteOrNull(value)
        : toNonNegativeFiniteOrNull(value?.estimatedChargingVehicles ?? value?.demandVehicles)
      entries.push([String(gridId), demand])
    }
  }
  return entries
}

// 统一归一化站点有效服务能力 S_j（辆/时段），保留 null 与 0 的区分。
function normalizeStationCapacities(stations) {
  const byId = new Map()
  if (stations instanceof Map) {
    for (const [id, row] of stations) {
      const cap = typeof row === 'number' || row === null || row === undefined
        ? toNonNegativeFiniteOrNull(row)
        : toNonNegativeFiniteOrNull(row?.capacityVehicles)
      byId.set(String(id), {
        stationId: String(id),
        capacityVehicles: cap,
        powerLimitFactor: row?.capacityBreakdown?.powerLimitFactor ?? row?.powerLimitFactor ?? null,
      })
    }
    return byId
  }
  for (const item of Array.isArray(stations) ? stations : []) {
    const id = item?.stationId ?? item?.id ?? item?.properties?.id ?? item?.properties?.source_id
    if (id == null) continue
    const sid = String(id)
    byId.set(sid, {
      stationId: sid,
      capacityVehicles: toNonNegativeFiniteOrNull(item?.capacityVehicles),
      powerLimitFactor: item?.capacityBreakdown?.powerLimitFactor ?? item?.powerLimitFactor ?? null,
    })
  }
  return byId
}

/**
 * 公共供需对齐纯函数（2SFCA / E2SFCA + 五类 G 分型 + 单站距离衰减分流负荷）：
 *
 * Step 1（站视角）：
 *   W_j = Σ_i D_i · G(t_ij + q_j)
 *   R_j = min(1, S_j / W_j) （W_j = 0 时取 1）
 *
 * Step 2（格视角）：
 *   Sat_i = min(1, Σ_j R_j · G(t_ij + q_j))
 *   Served_i = D_i · Sat_i
 *   Gap_i = D_i · (1 - Sat_i)
 *
 * 守恒保证：Σ Served_i <= Σ S_j。
 */
export function computeTwoStepAccess({
  grids,
  stations,
  stationMinutesByGrid = null,
  queueMinutesByStationId = null,
  queueFeedbackMode = 'effective_time',
  queueDamping = 0.5,
  thresholdMinutes = DEFAULT_ACCESS_THRESHOLD_MIN,
  decayMode = 'e2sfca',
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  fixedHighDemandThreshold = null,
} = {}) {
  const limit = Number.isFinite(thresholdMinutes) && thresholdMinutes > 0
    ? thresholdMinutes
    : DEFAULT_ACCESS_THRESHOLD_MIN
  const resolvedDecayMode = decayMode === 'uniform'
    ? 'uniform'
    : (decayMode === 'step' ? 'step' : 'gaussian')
  const reweightReachableOnly = queueFeedbackMode === 'reweight_reachable'
  const damping = Number.isFinite(queueDamping) && queueDamping > 0 ? queueDamping : 0.5
  const gridEntries = normalizeGridDemandEntries(grids)
  const stationMap = normalizeStationCapacities(stations)

  const stationById = new Map()
  let totalKnownCapacity = 0
  for (const [sid, info] of stationMap) {
    const inService = info.capacityVehicles !== null && info.capacityVehicles > 0
    if (inService) totalKnownCapacity += info.capacityVehicles
    const queueMinutes = toNonNegativeFiniteOrNull(queueMinutesByStationId?.[sid]) ?? 0
    stationById.set(sid, {
      stationId: sid,
      capacityVehicles: info.capacityVehicles,
      powerLimitFactor: info.powerLimitFactor,
      queueMinutes,
      weightedDemand: inService ? 0 : null,
      supplyRatio: inService ? 1 : null,
      allocatedVehicles: inService ? 0 : null,
      loadPct: null,
      reachableGridCount: 0,
      hasMissingDemandReach: false,
    })
  }

  // 第一遍扫描：收集每个网格在广义耗时 t_eff = t_ij + q_j 下的可达站权重，累计各站竞争需求 W_j 与单站分流负荷
  const gridLinks = new Map()
  let unassignedVehicles = 0
  const positiveDemands = []

  for (const [gridId, demandVehicles] of gridEntries) {
    const hasRouteRow = Boolean(
      stationMinutesByGrid
      && Object.hasOwn(stationMinutesByGrid, gridId)
      && stationMinutesByGrid[gridId] !== null
      && typeof stationMinutesByGrid[gridId] === 'object',
    )
    const missingRoute = !hasRouteRow
    const rawTimes = hasRouteRow ? stationMinutesByGrid[gridId] : {}
    const reachableInService = []
    const missingSupplyStationIds = []
    let minTravelMinutes = null
    let minEffectiveMinutes = null
    let totalWeight = 0
    let totalAttraction = 0

    for (const [rawStationId, rawMinutes] of Object.entries(rawTimes)) {
      const travelMinutes = toNonNegativeFiniteOrNull(rawMinutes)
      if (travelMinutes === null || travelMinutes > limit + 1e-9) continue
      const st = stationById.get(String(rawStationId))
      if (!st) continue

      const effectiveMinutes = travelMinutes + st.queueMinutes
      let weight
      if (reweightReachableOnly) {
        // 纯车程判定 10 分钟路网可达性；排队时长仅在可达站之间阻尼调整分流权重，绝不把可达站踢成盲区
        const travelWeight = e2sfcaWeight(travelMinutes, { thresholdMinutes: limit, decayMode: resolvedDecayMode })
        weight = travelWeight > 0
          ? travelWeight / (1 + damping * (st.queueMinutes / limit))
          : 0
      } else {
        weight = e2sfcaWeight(effectiveMinutes, { thresholdMinutes: limit, decayMode: resolvedDecayMode })
      }
      if (weight <= 0) continue

      if (st.capacityVehicles === null) {
        missingSupplyStationIds.push(st.stationId)
        continue
      }
      if (st.capacityVehicles <= 0) continue

      const attraction = weight * st.capacityVehicles
      reachableInService.push({
        station: st,
        travelMinutes,
        effectiveMinutes,
        weight,
        attraction,
      })
      totalWeight += weight
      totalAttraction += attraction
      if (minTravelMinutes === null || travelMinutes < minTravelMinutes) minTravelMinutes = travelMinutes
      if (minEffectiveMinutes === null || effectiveMinutes < minEffectiveMinutes) {
        minEffectiveMinutes = effectiveMinutes
      }
    }

    gridLinks.set(gridId, {
      demandVehicles,
      missingRoute,
      reachableInService,
      missingSupplyStationIds,
      minTravelMinutes,
      minEffectiveMinutes,
      totalWeight,
      totalAttraction,
    })

    if (missingRoute) continue

    if (demandVehicles === null) {
      // 严守 null ≠ 0：缺数网格污染它能抵达的在服站负荷（不能把漏算需求当成 0）
      for (const link of reachableInService) {
        link.station.allocatedVehicles = null
        link.station.hasMissingDemandReach = true
      }
      if (reachableInService.length === 0) {
        unassignedVehicles = null
      }
      continue
    }

    if (demandVehicles > 0) positiveDemands.push(demandVehicles)

    if (reachableInService.length === 0) {
      if (unassignedVehicles !== null) unassignedVehicles += demandVehicles
      continue
    }

    for (const link of reachableInService) {
      const st = link.station
      st.reachableGridCount += 1
      st.weightedDemand += demandVehicles * link.weight
      // 按站点有效服务能力 × 距离衰减权重（Huff 引力）分流负荷，与 E2SFCA 保障率同口径，避免大容量差异放大小站过载
      if (st.allocatedVehicles !== null && totalAttraction > 0) {
        st.allocatedVehicles += demandVehicles * (link.attraction / totalAttraction)
      }
    }
  }

  // Step 1：计算各站供需比 R_j = min(1, S_j / W_j) 与负荷率 loadPct
  for (const st of stationById.values()) {
    if (st.capacityVehicles === null || st.capacityVehicles <= 0) continue
    st.supplyRatio = st.weightedDemand > 0
      ? Math.min(1, st.capacityVehicles / st.weightedDemand)
      : 1
    if (st.allocatedVehicles !== null) {
      st.loadPct = (st.allocatedVehicles / st.capacityVehicles) * 100
    }
  }

  // 计算高需分位门槛 D_high（默认 P75；What-If 可固定基线门槛防止漂移）
  const highDemandThreshold = (
    typeof fixedHighDemandThreshold === 'number'
    && Number.isFinite(fixedHighDemandThreshold)
    && fixedHighDemandThreshold > 0
  )
    ? fixedHighDemandThreshold
    : percentileThreshold(positiveDemands, highDemandPercentile)

  // Step 2：计算每个网格保障率 Sat_i、已满足量 Served_i、真实缺口 Gap_i 与五类 G 分型
  const gridById = new Map()
  const gClassCounts = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G0: 0 }
  let totalValidDemand = 0
  let totalServedDemand = 0
  let totalGapDemand = 0
  let blindGapDemand = 0
  let capacityGapDemand = 0
  let validGridCount = 0
  let missingGridCount = 0
  let missingRouteGridCount = 0

  for (const [gridId, link] of gridLinks) {
    const {
      demandVehicles,
      missingRoute,
      reachableInService,
      missingSupplyStationIds,
      minTravelMinutes,
      minEffectiveMinutes,
    } = link
    const hasReachableStation = !missingRoute && reachableInService.length > 0
    const missingSupply = !missingRoute && !hasReachableStation && missingSupplyStationIds.length > 0

    let rawAccessibility = null
    let satisfaction = null
    let servedVehicles = null
    let gapVehicles = null

    if (demandVehicles !== null && !missingSupply && !missingRoute) {
      let sumWeightedRatio = 0
      for (const item of reachableInService) {
        sumWeightedRatio += (item.station.supplyRatio ?? 0) * item.weight
      }
      rawAccessibility = sumWeightedRatio
      satisfaction = Math.min(1, sumWeightedRatio)
      servedVehicles = demandVehicles * satisfaction
      gapVehicles = demandVehicles * (1 - satisfaction)

      validGridCount += 1
      totalValidDemand += demandVehicles
      totalServedDemand += servedVehicles
      totalGapDemand += gapVehicles
      if (!hasReachableStation) {
        blindGapDemand += gapVehicles
      } else {
        capacityGapDemand += gapVehicles
      }
    } else {
      missingGridCount += 1
      if (missingRoute) missingRouteGridCount += 1
    }

    const classified = classifyFiveG({
      demandVehicles,
      hasReachableStation,
      satisfaction,
      highDemandThreshold,
      missingSupply,
      missingRoute,
    })
    gClassCounts[classified.gClass] += 1

    const reachableStations = reachableInService.map(item => ({
      stationId: item.station.stationId,
      travelMinutes: item.travelMinutes,
      effectiveMinutes: item.effectiveMinutes,
      weight: item.weight,
      supplyRatio: item.station.supplyRatio,
      capacityVehicles: item.station.capacityVehicles,
      powerLimitFactor: item.station.powerLimitFactor,
    }))

    gridById.set(gridId, {
      gridId,
      demandVehicles,
      missingRoute,
      hasReachableStation,
      isBlind: !hasReachableStation && !missingSupply && !missingRoute,
      reachableStationCount: reachableInService.length,
      reachableStations,
      missingSupplyStationIds,
      hasPartialMissingSupply: hasReachableStation && missingSupplyStationIds.length > 0,
      minTravelMinutes,
      minEffectiveMinutes,
      rawAccessibility,
      satisfaction,
      servedVehicles,
      gapVehicles,
      gClass: classified.gClass,
      gSubClass: classified.subClass,
      gSubLabel: classified.subLabel,
      gMeta: classified.meta,
      isBalancedTransition: classified.isBalancedTransition,
      isOverSupplied: classified.isOverSupplied,
    })
  }

  return {
    decayMode: resolvedDecayMode,
    thresholdMinutes: limit,
    highDemandPercentile,
    highDemandThreshold,
    gridById,
    stationById,
    gClassCounts,
    unassignedVehicles,
    summary: {
      totalGridCount: gridLinks.size,
      validGridCount,
      missingGridCount,
      missingRouteGridCount,
      totalValidDemand,
      totalServedDemand,
      totalGapDemand,
      blindGapDemand,
      capacityGapDemand,
      overallSatisfactionRate: totalValidDemand > 0 ? totalServedDemand / totalValidDemand : null,
      totalKnownCapacity,
      conserved: totalServedDemand <= totalKnownCapacity + 1e-6,
    },
  }
}

export const ACCESS_CHANNEL_OPTIONS = [
  { key: 'combined', label: '综合五类 G（快+慢）', shortLabel: '综合' },
  { key: 'dc', label: '直流快充（DC）', shortLabel: '仅快充' },
  { key: 'ac', label: '交流慢充（AC）', shortLabel: '仅慢充' },
]

export const RECOMMENDED_STATION_TYPE_META = {
  dc_fast: { key: 'dc_fast', label: '直流快充站', shortLabel: '建快充' },
  ac_slow: { key: 'ac_slow', label: '交流慢充站', shortLabel: '建慢充' },
  mixed: { key: 'mixed', label: '交直流混合站', shortLabel: '建混合' },
  none: { key: 'none', label: '暂不新建', shortLabel: '无需新建' },
}

// 综合五类 G 合成规则（双通道短板显性 + 方案 A：低需单通道盲区不抢占 G1/G2 核心建站优先级）
export function classifyCompositeFiveG({
  totalDemand,
  dcGrid,
  acGrid,
  highDemandThreshold = null,
}) {
  if (
    totalDemand === null
    || !Number.isFinite(totalDemand)
    || !dcGrid
    || !acGrid
    || dcGrid.gClass === 'G0'
    || acGrid.gClass === 'G0'
  ) {
    return {
      gClass: 'G0',
      subClass: 'G0',
      subLabel: '缺失/待核',
      shortfallTag: '待补数',
      lowDemandGapHint: '',
      isBalancedTransition: false,
      isOverSupplied: false,
      recommendedStationType: 'none',
      meta: FIVE_G_META.G0,
    }
  }

  const servedDc = dcGrid.servedVehicles ?? 0
  const servedAc = acGrid.servedVehicles ?? 0
  const gapDc = dcGrid.gapVehicles ?? 0
  const gapAc = acGrid.gapVehicles ?? 0
  const servedTotal = servedDc + servedAc
  const gapTotal = gapDc + gapAc
  const satEff = totalDemand > 0 ? Math.min(1, servedTotal / totalDemand) : 1
  const threshold = Number.isFinite(highDemandThreshold) && highDemandThreshold > 0 ? highDemandThreshold : 0
  const isTotalHigh = totalDemand > 0 && totalDemand >= threshold

  let recommendedStationType = 'none'
  if (gapTotal > 1e-6) {
    const dcRatio = gapDc / gapTotal
    if (dcRatio >= 0.72) recommendedStationType = 'dc_fast'
    else if (dcRatio <= 0.28) recommendedStationType = 'ac_slow'
    else recommendedStationType = 'mixed'
  }

  // 1. G1：快充或慢充任一通道为高需纯盲区
  if (dcGrid.gClass === 'G1' || acGrid.gClass === 'G1') {
    const shortfallTag = dcGrid.gClass === 'G1' && acGrid.gClass === 'G1'
      ? '快慢双盲'
      : (dcGrid.gClass === 'G1' ? '缺快充' : '缺慢充')
    return {
      gClass: 'G1',
      subClass: 'G1',
      subLabel: `高需纯盲区（${shortfallTag}）`,
      shortfallTag,
      lowDemandGapHint: '',
      isBalancedTransition: false,
      isOverSupplied: false,
      recommendedStationType,
      meta: FIVE_G_META.G1,
    }
  }

  // 2. G2：非 G1，任一通道为高需低供，或总量高需且有效保障率 < 60%
  if (dcGrid.gClass === 'G2' || acGrid.gClass === 'G2' || (isTotalHigh && satEff < 0.6)) {
    const dcWeak = dcGrid.gClass === 'G2' || (dcGrid.demandVehicles > 0 && (dcGrid.satisfaction ?? 0) < 0.6)
    const acWeak = acGrid.gClass === 'G2' || (acGrid.demandVehicles > 0 && (acGrid.satisfaction ?? 0) < 0.6)
    const shortfallTag = dcWeak && acWeak
      ? '快慢双缺'
      : (dcWeak ? '快充不足' : (acWeak ? '慢充不足' : '能力不足'))
    return {
      gClass: 'G2',
      subClass: 'G2',
      subLabel: `高需低供（${shortfallTag}）`,
      shortfallTag,
      lowDemandGapHint: '',
      isBalancedTransition: false,
      isOverSupplied: false,
      recommendedStationType,
      meta: FIVE_G_META.G2,
    }
  }

  // 3. G3：非 G1/G2 且双通道均无可达在服站（全盲）
  if (!dcGrid.hasReachableStation && !acGrid.hasReachableStation) {
    return {
      gClass: 'G3',
      subClass: 'G3',
      subLabel: '低需纯盲区',
      shortfallTag: '远郊双盲',
      lowDemandGapHint: '',
      isBalancedTransition: false,
      isOverSupplied: false,
      recommendedStationType,
      meta: FIVE_G_META.G3,
    }
  }

  // 低需单通道盲区提示（方案 A：不抢占 G1/G2 核心优先级，在详情中透明留痕）
  let lowDemandGapHint = ''
  if (!acGrid.hasReachableStation && (acGrid.demandVehicles ?? 0) > 0) {
    lowDemandGapHint = '低需慢充待补'
  } else if (!dcGrid.hasReachableStation && (dcGrid.demandVehicles ?? 0) > 0) {
    lowDemandGapHint = '低需快充待补'
  }

  // 4. G4：高需且高需通道均达标
  if (isTotalHigh || dcGrid.gClass === 'G4' || acGrid.gClass === 'G4') {
    const isBalancedTransition = satEff < 0.85
    return {
      gClass: 'G4',
      subClass: isBalancedTransition ? 'G4_balanced' : 'G4_high',
      subLabel: isBalancedTransition ? '高需基本平衡' : '高需高供',
      shortfallTag: lowDemandGapHint,
      lowDemandGapHint,
      isBalancedTransition,
      isOverSupplied: false,
      recommendedStationType: gapTotal > 1e-6 ? recommendedStationType : 'none',
      meta: FIVE_G_META.G4,
    }
  }

  // 5. G5：低需高供 / 低需已覆盖
  const isOverSupplied = satEff >= 0.95 && !lowDemandGapHint
  return {
    gClass: 'G5',
    subClass: isOverSupplied ? 'G5_idle' : 'G5_covered',
    subLabel: isOverSupplied ? '低需高供（偏闲置）' : '低需已覆盖',
    shortfallTag: lowDemandGapHint,
    lowDemandGapHint,
    isBalancedTransition: false,
    isOverSupplied,
    recommendedStationType: 'none',
    meta: FIVE_G_META.G5,
  }
}

/**
 * 快充（DC）× 慢充（AC）双通道独立 E2SFCA + 综合五类 G 供需对齐引擎：
 * - DC 与 AC 互不虚抵：快充富余不能抵消无快充口车辆的慢充缺口，慢充富余也不能抵消快充缺口；
 * - 各自独立满足守恒：Σ Served^DC <= Σ S^DC 且 Σ Served^AC <= Σ S^AC；
 * - 支持 channel = 'combined' | 'dc' | 'ac' 三视图切换，供地图、排序与求解器共享。
 */
export function computeDualChannelTwoStepAccess({
  grids,
  stations,
  stationMinutesByGrid = null,
  queueMinutesByStationId = null,
  queueFeedbackMode = 'effective_time',
  queueDamping = 0.5,
  thresholdMinutes = DEFAULT_ACCESS_THRESHOLD_MIN,
  decayMode = 'e2sfca',
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  fixedHighDemandThreshold = null,
  fixedDcHighDemandThreshold = null,
  fixedAcHighDemandThreshold = null,
  channel = 'combined',
} = {}) {
  const dcGridMap = new Map()
  const acGridMap = new Map()
  const totalDemandByGrid = new Map()
  const positiveTotalDemands = []

  const iterGrids = grids instanceof Map
    ? [...grids.entries()]
    : (Array.isArray(grids)
        ? grids.filter(g => g && g.gridId != null).map(g => [String(g.gridId), g])
        : Object.entries(grids || {}))

  for (const [rawId, detail] of iterGrids) {
    const gid = String(rawId)
    const total = toNonNegativeFiniteOrNull(detail?.estimatedChargingVehicles ?? detail?.demandVehicles)
    let dcD = toNonNegativeFiniteOrNull(detail?.dcDemandVehicles)
    let acD = toNonNegativeFiniteOrNull(detail?.acDemandVehicles)
    if (total !== null && dcD === null && acD === null) {
      // 若调用方仅提供总量未拆快慢，按中性 60/40 保底拆轨（避免静默崩溃）
      dcD = total * 0.6
      acD = total * 0.4
    }
    dcGridMap.set(gid, dcD)
    acGridMap.set(gid, acD)
    totalDemandByGrid.set(gid, total)
    if (total !== null && total > 0) {
      const hasRouteRow = Boolean(
        stationMinutesByGrid
        && Object.hasOwn(stationMinutesByGrid, gid)
        && stationMinutesByGrid[gid] !== null
        && typeof stationMinutesByGrid[gid] === 'object',
      )
      if (hasRouteRow) positiveTotalDemands.push(total)
    }
  }

  const dcStations = []
  const acStations = []
  const stationArr = Array.isArray(stations) ? stations : []
  for (const st of stationArr) {
    const sid = st?.stationId ?? st?.id ?? st?.properties?.id
    if (sid == null) continue
    const powerLimitFactor = st?.capacityBreakdown?.powerLimitFactor ?? st?.powerLimitFactor ?? null
    dcStations.push({
      stationId: String(sid),
      capacityVehicles: toNonNegativeFiniteOrNull(st?.dcCapacityVehicles),
      powerLimitFactor,
    })
    acStations.push({
      stationId: String(sid),
      capacityVehicles: toNonNegativeFiniteOrNull(st?.acCapacityVehicles),
      powerLimitFactor,
    })
  }

  const dcAccess = computeTwoStepAccess({
    grids: dcGridMap,
    stations: dcStations,
    stationMinutesByGrid,
    queueMinutesByStationId,
    queueFeedbackMode,
    queueDamping,
    thresholdMinutes,
    decayMode,
    highDemandPercentile,
    fixedHighDemandThreshold: fixedDcHighDemandThreshold,
  })
  const acAccess = computeTwoStepAccess({
    grids: acGridMap,
    stations: acStations,
    stationMinutesByGrid,
    queueMinutesByStationId,
    queueFeedbackMode,
    queueDamping,
    thresholdMinutes,
    decayMode,
    highDemandPercentile,
    fixedHighDemandThreshold: fixedAcHighDemandThreshold,
  })

  const totalHighThreshold = (
    typeof fixedHighDemandThreshold === 'number'
    && Number.isFinite(fixedHighDemandThreshold)
    && fixedHighDemandThreshold > 0
  )
    ? fixedHighDemandThreshold
    : percentileThreshold(positiveTotalDemands, highDemandPercentile)
  const combinedGridById = new Map()
  const gClassCounts = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G0: 0 }
  let totalValidDemand = 0
  let totalServedDemand = 0
  let totalGapDemand = 0
  let blindGapDemand = 0
  let capacityGapDemand = 0
  let validGridCount = 0
  let missingGridCount = 0

  for (const [gid, totalDemand] of totalDemandByGrid) {
    const dcGrid = dcAccess.gridById.get(gid)
    const acGrid = acAccess.gridById.get(gid)
    const classified = classifyCompositeFiveG({
      totalDemand,
      dcGrid,
      acGrid,
      highDemandThreshold: totalHighThreshold,
    })
    gClassCounts[classified.gClass] += 1

    const isMissing = classified.gClass === 'G0'
    const missingRoute = Boolean(dcGrid?.missingRoute || acGrid?.missingRoute)
    const hasReachableAny = !missingRoute && Boolean(dcGrid?.hasReachableStation || acGrid?.hasReachableStation)
    const isDcBlind = !isMissing && !dcGrid?.hasReachableStation
    const isAcBlind = !isMissing && !acGrid?.hasReachableStation
    const servedDc = isMissing ? null : (dcGrid.servedVehicles ?? 0)
    const servedAc = isMissing ? null : (acGrid.servedVehicles ?? 0)
    const gapDc = isMissing ? null : (dcGrid.gapVehicles ?? 0)
    const gapAc = isMissing ? null : (acGrid.gapVehicles ?? 0)
    const servedVehicles = isMissing ? null : servedDc + servedAc
    const gapVehicles = isMissing ? null : gapDc + gapAc
    // 与各通道汇总及选址归因保持同一口径：单通道无可达在服站的缺口归入补盲缺口，可达但容量不足归入能力缺口
    const blindGapVehicles = isMissing ? null : ((isDcBlind ? gapDc : 0) + (isAcBlind ? gapAc : 0))
    const capacityGapVehicles = isMissing ? null : Math.max(0, gapVehicles - blindGapVehicles)
    const isBlind = !isMissing && (
      !hasReachableAny
      || (blindGapVehicles > 1e-9 && capacityGapVehicles <= 1e-9)
    )
    const satisfaction = isMissing
      ? null
      : (totalDemand > 0 ? Math.min(1, servedVehicles / totalDemand) : 1)

    if (!isMissing) {
      validGridCount += 1
      totalValidDemand += totalDemand
      totalServedDemand += servedVehicles
      totalGapDemand += gapVehicles
      blindGapDemand += blindGapVehicles
      capacityGapDemand += capacityGapVehicles
    } else {
      missingGridCount += 1
    }

    // 合并可达站列表（去重，供变电配变瓶颈分析使用）
    const seenStationIds = new Set()
    const reachableStations = []
    for (const item of [...(dcGrid?.reachableStations || []), ...(acGrid?.reachableStations || [])]) {
      if (seenStationIds.has(item.stationId)) continue
      seenStationIds.add(item.stationId)
      reachableStations.push(item)
    }

    const minTravelCandidates = [dcGrid?.minTravelMinutes, acGrid?.minTravelMinutes]
      .filter(v => typeof v === 'number' && Number.isFinite(v))
    const minTravelMinutes = minTravelCandidates.length ? Math.min(...minTravelCandidates) : null

    combinedGridById.set(gid, {
      gridId: gid,
      demandVehicles: totalDemand,
      dcDemandVehicles: dcGrid?.demandVehicles ?? null,
      acDemandVehicles: acGrid?.demandVehicles ?? null,
      missingRoute,
      hasReachableStation: hasReachableAny,
      hasReachableDc: Boolean(dcGrid?.hasReachableStation),
      hasReachableAc: Boolean(acGrid?.hasReachableStation),
      isBlind,
      isDcBlind,
      isAcBlind,
      blindGapVehicles,
      capacityGapVehicles,
      reachableStationCount: reachableStations.length,
      reachableStations,
      minTravelMinutes,
      satisfaction,
      servedVehicles,
      gapVehicles,
      satDc: dcGrid?.satisfaction ?? null,
      satAc: acGrid?.satisfaction ?? null,
      servedDc,
      servedAc,
      gapDc,
      gapAc,
      gClass: classified.gClass,
      gClassDc: dcGrid?.gClass ?? 'G0',
      gClassAc: acGrid?.gClass ?? 'G0',
      gSubClass: missingRoute ? 'missing_route' : classified.subClass,
      gSubLabel: missingRoute ? '路网未匹配' : classified.subLabel,
      shortfallTag: classified.shortfallTag,
      lowDemandGapHint: classified.lowDemandGapHint,
      recommendedStationType: classified.recommendedStationType,
      gMeta: classified.meta,
      isBalancedTransition: classified.isBalancedTransition,
      isOverSupplied: classified.isOverSupplied,
    })
  }

  // 合并站侧双通道结果：严守 null ≠ 0，纯快充站不因 AC=0 被误标缺失，缺数格污染按通道透传至总盘。
  const combinedStationById = new Map()
  for (const sid of new Set([...dcAccess.stationById.keys(), ...acAccess.stationById.keys()])) {
    const dcRow = dcAccess.stationById.get(sid) || null
    const acRow = acAccess.stationById.get(sid) || null
    const dcCap = dcRow?.capacityVehicles ?? null
    const acCap = acRow?.capacityVehicles ?? null
    const hasMissingCap = dcCap === null || acCap === null
    const capacityVehicles = hasMissingCap ? null : dcCap + acCap
    const dcInService = dcCap !== null && dcCap > 0
    const acInService = acCap !== null && acCap > 0
    const inService = !hasMissingCap && capacityVehicles > 0

    let allocatedVehicles = null
    let loadPct = null
    let weightedDemand = null
    let supplyRatio = null
    if (inService) {
      const missingAlloc = (dcInService && dcRow.allocatedVehicles === null)
        || (acInService && acRow.allocatedVehicles === null)
      if (!missingAlloc) {
        allocatedVehicles = (dcInService ? dcRow.allocatedVehicles : 0)
          + (acInService ? acRow.allocatedVehicles : 0)
        loadPct = (allocatedVehicles / capacityVehicles) * 100
      }
      weightedDemand = (dcInService ? (dcRow.weightedDemand ?? 0) : 0)
        + (acInService ? (acRow.weightedDemand ?? 0) : 0)
      supplyRatio = weightedDemand > 0 ? Math.min(1, capacityVehicles / weightedDemand) : 1
    }

    combinedStationById.set(sid, {
      stationId: sid,
      capacityVehicles,
      dcCapacityVehicles: dcCap,
      acCapacityVehicles: acCap,
      powerLimitFactor: dcRow?.powerLimitFactor ?? acRow?.powerLimitFactor ?? null,
      queueMinutes: dcRow?.queueMinutes ?? acRow?.queueMinutes ?? 0,
      weightedDemand,
      supplyRatio,
      dcSupplyRatio: dcRow?.supplyRatio ?? null,
      acSupplyRatio: acRow?.supplyRatio ?? null,
      allocatedVehicles,
      dcAllocatedVehicles: dcRow?.allocatedVehicles ?? null,
      acAllocatedVehicles: acRow?.allocatedVehicles ?? null,
      loadPct,
      dcLoadPct: dcRow?.loadPct ?? null,
      acLoadPct: acRow?.loadPct ?? null,
      reachableGridCount: Math.max(dcRow?.reachableGridCount ?? 0, acRow?.reachableGridCount ?? 0),
      hasMissingDemandReach: Boolean(dcRow?.hasMissingDemandReach || acRow?.hasMissingDemandReach),
    })
  }

  const unassignedVehicles = dcAccess.unassignedVehicles === null || acAccess.unassignedVehicles === null
    ? null
    : dcAccess.unassignedVehicles + acAccess.unassignedVehicles

  const combinedResult = {
    channel: 'combined',
    decayMode: dcAccess.decayMode,
    thresholdMinutes: dcAccess.thresholdMinutes,
    highDemandPercentile,
    highDemandThreshold: totalHighThreshold,
    dcHighDemandThreshold: dcAccess.highDemandThreshold,
    acHighDemandThreshold: acAccess.highDemandThreshold,
    gridById: combinedGridById,
    stationById: combinedStationById,
    unassignedVehicles,
    gClassCounts,
    summary: {
      totalGridCount: totalDemandByGrid.size,
      validGridCount,
      missingGridCount,
      totalValidDemand,
      totalServedDemand,
      totalGapDemand,
      blindGapDemand,
      capacityGapDemand,
      overallSatisfactionRate: totalValidDemand > 0 ? totalServedDemand / totalValidDemand : null,
      totalKnownCapacity: dcAccess.summary.totalKnownCapacity + acAccess.summary.totalKnownCapacity,
      totalDcCapacity: dcAccess.summary.totalKnownCapacity,
      totalAcCapacity: acAccess.summary.totalKnownCapacity,
      dcConserved: dcAccess.summary.conserved,
      acConserved: acAccess.summary.conserved,
      conserved: dcAccess.summary.conserved && acAccess.summary.conserved,
    },
    channels: {
      dc: dcAccess,
      ac: acAccess,
    },
  }

  if (channel === 'dc') {
    return { ...dcAccess, channel: 'dc', channels: { combined: combinedResult, dc: dcAccess, ac: acAccess } }
  }
  if (channel === 'ac') {
    return { ...acAccess, channel: 'ac', channels: { combined: combinedResult, dc: dcAccess, ac: acAccess } }
  }
  return combinedResult
}
