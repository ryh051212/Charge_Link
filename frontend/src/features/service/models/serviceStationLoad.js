import { getTimePeriodHourRange, hourToTimePeriod } from '../../map/models/gridDemand.js'
import { computeDistrictServiceCapacity } from './serviceCapacity.js'
import { estimateQueueWaitMinutes } from './serviceQueueModel.js'
import {
  computeDualChannelTwoStepAccess,
  DEFAULT_ACCESS_THRESHOLD_MIN,
  DEFAULT_HIGH_DEMAND_PERCENTILE,
  hasMatchingGridRoutes,
  scaleStationMinutesByGrid,
} from './twoStepAccess.js'

const MATRIX_PENDING = '全区均值估算（待加载路网矩阵）'
const DEMAND_PENDING = '全区均值估算（待加载网格需求）'

// 路网矩阵使用基准分析网格，不可用展示网格、几何距离或最近站字段替代。
// 与需求分析、新增选址共用 computeDualChannelTwoStepAccess()（双通道 E2SFCA），DC/AC 各自独立守恒、互不虚抵。
// 排队反馈默认关闭（enableQueueFeedback=false）；开启时仅在纯车程可达站之间阻尼调整分流权重，不改变 10 分钟路网可达集合。
export function computeStationServiceLoads({
  stations, dayType = 'weekday', timePeriod = 'morning', demandSnapshot, stationMinutesByGrid,
  reliabilityById, utilizationFactor, queueMinutesByStationId = null,
  enableQueueFeedback = false, queueFeedbackMode = null, queueDamping = 0.5,
  decayMode = 'e2sfca', highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  channel = 'combined', trafficFactor = 1,
}) {
  const supply = computeDistrictServiceCapacity(stations, {
    dayType, timePeriod, longReliabilityById: reliabilityById, utilizationFactor,
  })
  const byId = new Map()
  for (const capacity of supply.stationCapacities) {
    if (capacity.stationId == null) continue
    byId.set(String(capacity.stationId), {
      ...capacity,
      allocatedVehicles: null,
      dcAllocatedVehicles: null,
      acAllocatedVehicles: null,
      loadPct: null,
      dcLoadPct: null,
      acLoadPct: null,
      supplyRatio: null,
      dcSupplyRatio: null,
      acSupplyRatio: null,
    })
  }
  const result = {
    byId, dayType, timePeriod, hourlyCapacityVehicles: supply.hourlyCapacityVehicles,
    source: 'district', sourceLabel: MATRIX_PENDING, unassignedVehicles: null,
    twoStepAccess: null, queueFeedbackApplied: false, queueMinutesByStationId: null,
  }
  if (!stationMinutesByGrid || !Object.keys(stationMinutesByGrid).length) return result
  const grids = demandSnapshot?.detailsByGridId
  if (!(grids instanceof Map) || !grids.size || demandSnapshot.poisLoaded === false
    || (demandSnapshot.dayType && demandSnapshot.dayType !== dayType)
    || (demandSnapshot.timePeriod && demandSnapshot.timePeriod !== timePeriod)) {
    return { ...result, sourceLabel: DEMAND_PENDING }
  }
  // 未吸附到路网的网格在稀疏矩阵里没有行；整套编号不匹配则不能视为零需求。
  if (!hasMatchingGridRoutes(grids, stationMinutesByGrid)) return result

  const scaledRoutes = scaleStationMinutesByGrid(stationMinutesByGrid, trafficFactor)
  let twoStepAccess = computeDualChannelTwoStepAccess({
    grids,
    stations: supply.stationCapacities,
    stationMinutesByGrid: scaledRoutes,
    queueMinutesByStationId,
    queueFeedbackMode: queueFeedbackMode ?? (queueMinutesByStationId ? 'reweight_reachable' : 'effective_time'),
    queueDamping,
    thresholdMinutes: DEFAULT_ACCESS_THRESHOLD_MIN,
    decayMode,
    highDemandPercentile,
    channel,
  })

  let appliedQueueMap = queueMinutesByStationId || null
  let queueFeedbackApplied = Boolean(queueMinutesByStationId && Object.keys(queueMinutesByStationId).length)

  if (enableQueueFeedback && !queueMinutesByStationId) {
    const derivedQueue = {}
    let hasPositiveQueue = false
    for (const [stationId, row] of byId) {
      const accessRow = twoStepAccess.stationById?.get(stationId)
      if (!accessRow || accessRow.loadPct === null) continue
      const bd = row.capacityBreakdown
      const q = estimateQueueWaitMinutes({
        isOpen: true,
        statusKey: 'available',
        currentLoadPct: accessRow.loadPct,
        dcGuns: bd?.dcGuns ?? null,
        acGuns: bd?.acGuns ?? null,
        effectiveGuns: bd?.effectiveGuns ?? null,
        dcGunRatedKw: bd?.dcGunRatedKw ?? null,
        acGunRatedKw: bd?.acGunRatedKw ?? null,
      })
      const mins = q.rawEstimatedMinutes ?? q.estimatedMinutes
      if (typeof mins === 'number' && Number.isFinite(mins) && mins > 0) {
        derivedQueue[stationId] = mins
        hasPositiveQueue = true
      }
    }
    appliedQueueMap = derivedQueue
    queueFeedbackApplied = true
    if (hasPositiveQueue) {
      twoStepAccess = computeDualChannelTwoStepAccess({
        grids,
        stations: supply.stationCapacities,
        stationMinutesByGrid: scaledRoutes,
        queueMinutesByStationId: derivedQueue,
        queueFeedbackMode: 'reweight_reachable',
        queueDamping,
        thresholdMinutes: DEFAULT_ACCESS_THRESHOLD_MIN,
        decayMode,
        highDemandPercentile,
        channel,
      })
    }
  }

  for (const [stationId, row] of byId) {
    const accessRow = twoStepAccess.stationById?.get(stationId)
    if (!accessRow) continue
    row.allocatedVehicles = accessRow.allocatedVehicles
    row.dcAllocatedVehicles = accessRow.dcAllocatedVehicles ?? (channel === 'dc' ? accessRow.allocatedVehicles : null)
    row.acAllocatedVehicles = accessRow.acAllocatedVehicles ?? (channel === 'ac' ? accessRow.allocatedVehicles : null)
    row.loadPct = accessRow.loadPct
    row.dcLoadPct = accessRow.dcLoadPct ?? (channel === 'dc' ? accessRow.loadPct : null)
    row.acLoadPct = accessRow.acLoadPct ?? (channel === 'ac' ? accessRow.loadPct : null)
    row.physLoadPct = row.maxCapacityVehicles > 0 && row.allocatedVehicles !== null
      ? (row.allocatedVehicles / row.maxCapacityVehicles) * 100
      : null
    row.dcPhysLoadPct = row.dcMaxCapacityVehicles > 0 && row.dcAllocatedVehicles !== null
      ? (row.dcAllocatedVehicles / row.dcMaxCapacityVehicles) * 100
      : null
    row.acPhysLoadPct = row.acMaxCapacityVehicles > 0 && row.acAllocatedVehicles !== null
      ? (row.acAllocatedVehicles / row.acMaxCapacityVehicles) * 100
      : null
    row.supplyRatio = accessRow.supplyRatio
    row.dcSupplyRatio = accessRow.dcSupplyRatio ?? (channel === 'dc' ? accessRow.supplyRatio : null)
    row.acSupplyRatio = accessRow.acSupplyRatio ?? (channel === 'ac' ? accessRow.supplyRatio : null)
  }

  return {
    ...result,
    source: 'network',
    sourceLabel: '10 分钟路网分配 · 时段负荷',
    unassignedVehicles: twoStepAccess.unassignedVehicles ?? null,
    twoStepAccess,
    queueFeedbackApplied,
    queueMinutesByStationId: appliedQueueMap,
  }
}

// 在所属 6 小时时段的营业小时内，按 24 小时需求曲线守恒调制单小时负荷率：
// 严格满足 Σ(L_h * C_h) / Σ(C_h) === periodLoadPct，不篡改时段总供需；0 与 null 语义严格保留。
export function modulateStationHourlyLoadPct(periodLoadPct, hourlyCapacityVehicles, hour, hourlyDemandVehicles) {
  if (typeof periodLoadPct !== 'number' || !Number.isFinite(periodLoadPct)) return null
  if (periodLoadPct === 0) return 0
  if (!Array.isArray(hourlyDemandVehicles) || hourlyDemandVehicles.length < 24) return periodLoadPct
  if (!Array.isArray(hourlyCapacityVehicles) || !(hourlyCapacityVehicles[hour] > 0)) return null
  const hourDemand = hourlyDemandVehicles[hour]
  if (typeof hourDemand !== 'number' || !Number.isFinite(hourDemand) || hourDemand < 0) return periodLoadPct

  const period = hourToTimePeriod(hour)
  const { startHour, endHour } = getTimePeriodHourRange(period)
  let demandSum = 0
  let capacitySum = 0
  for (let h = startHour; h <= endHour; h += 1) {
    const cap = hourlyCapacityVehicles[h]
    if (!(cap > 0)) continue
    const dem = hourlyDemandVehicles[h]
    if (typeof dem !== 'number' || !Number.isFinite(dem) || dem < 0) return periodLoadPct
    demandSum += dem
    capacitySum += cap
  }
  if (!(demandSum > 0) || !(capacitySum > 0)) return periodLoadPct
  const avgIntensity = demandSum / capacitySum
  const hourIntensity = hourDemand / hourlyCapacityVehicles[hour]
  return Number((periodLoadPct * (hourIntensity / avgIntensity)).toFixed(1))
}

// 时段供需比仅在本情景的营业小时有效；全时段综合基线（路径 B）按 station_summary 提供聚合能力与负荷，无逐小时容量数组。
// 当挂载了当天四时段 periodLoadsByPeriod 时，非当前时段也优先读取真实路网分配结果；
// 当挂载了 hourlyDemandVehicles 时，在 6 小时时段内按需求曲线做守恒调制，消除 6 小时齐平假象。
export function stationLoadAtHour(loads, stationId, hour, districtLoadPct) {
  if (!loads) return { loadPct: null, sourceLabel: '' }
  const sid = String(stationId)
  if (loads.isAllPeriodLocked || loads.timePeriod === 'all') {
    const station = loads.byId?.get(sid)
    if (!station || !(station.capacityVehicles > 0)) return { loadPct: null, sourceLabel: '' }
    const periodKey = hourToTimePeriod(hour)
    const periodRow = station.periodSummary?.[periodKey] || null
    const rawPeriodLoad = periodRow?.loadPct
    const loadPct = typeof rawPeriodLoad === 'number' && Number.isFinite(rawPeriodLoad)
      ? rawPeriodLoad
      : (typeof station.loadPct === 'number' && Number.isFinite(station.loadPct) ? station.loadPct : null)
    const label = periodRow && typeof rawPeriodLoad === 'number' && Number.isFinite(rawPeriodLoad)
      ? '全时段综合 · 代表时段均值'
      : loads.sourceLabel
    return { loadPct, sourceLabel: label }
  }

  const targetPeriod = hourToTimePeriod(hour)
  const effectiveLoads = targetPeriod === loads.timePeriod
    ? loads
    : (loads.periodLoadsByPeriod?.[targetPeriod] || null)

  if (!effectiveLoads) {
    const baseStation = loads.byId?.get(sid)
    if (!baseStation || !Array.isArray(baseStation.hourlyCapacityVehicles) || !(baseStation.hourlyCapacityVehicles[hour] > 0)) {
      return { loadPct: null, sourceLabel: '' }
    }
    return { loadPct: districtLoadPct, sourceLabel: MATRIX_PENDING }
  }

  const station = effectiveLoads.byId?.get(sid)
  if (!station || !Array.isArray(station.hourlyCapacityVehicles) || !(station.hourlyCapacityVehicles[hour] > 0)) {
    return { loadPct: null, sourceLabel: '' }
  }
  if (effectiveLoads.source !== 'network') {
    return { loadPct: districtLoadPct, sourceLabel: effectiveLoads.sourceLabel }
  }

  const hourlyDemandVehicles = loads.hourlyDemandVehicles || effectiveLoads.hourlyDemandVehicles || null
  if (Array.isArray(hourlyDemandVehicles) && hourlyDemandVehicles.length >= 24) {
    const modulated = modulateStationHourlyLoadPct(
      station.loadPct,
      station.hourlyCapacityVehicles,
      hour,
      hourlyDemandVehicles,
    )
    return {
      loadPct: modulated,
      sourceLabel: '10 分钟路网分配 · 分小时负荷',
    }
  }
  return {
    loadPct: station.loadPct,
    sourceLabel: effectiveLoads.sourceLabel,
  }
}
