import { hourToTimePeriod } from '../../map/models/gridDemand.js'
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
    row.supplyRatio = accessRow.supplyRatio
    row.dcSupplyRatio = accessRow.dcSupplyRatio ?? (channel === 'dc' ? accessRow.supplyRatio : null)
    row.acSupplyRatio = accessRow.acSupplyRatio ?? (channel === 'ac' ? accessRow.supplyRatio : null)
  }

  return {
    ...result,
    source: 'network',
    sourceLabel: decayMode === 'uniform' ? '10 分钟路网分配 · 时段负荷' : '10 分钟 E2SFCA 路网分配 · 时段负荷',
    unassignedVehicles: twoStepAccess.unassignedVehicles ?? null,
    twoStepAccess,
    queueFeedbackApplied,
    queueMinutesByStationId: appliedQueueMap,
  }
}

// 时段供需比仅在本情景的营业小时有效。其他时段不借用当前矩阵，也不凭可用率再改全区均值。
export function stationLoadAtHour(loads, stationId, hour, districtLoadPct) {
  const station = loads?.byId.get(String(stationId))
  if (!(station?.hourlyCapacityVehicles[hour] > 0)) return { loadPct: null, sourceLabel: '' }
  if (hourToTimePeriod(hour) !== loads.timePeriod) {
    return { loadPct: districtLoadPct, sourceLabel: MATRIX_PENDING }
  }
  return {
    loadPct: loads.source === 'network' ? station.loadPct : districtLoadPct,
    sourceLabel: loads.sourceLabel,
  }
}
