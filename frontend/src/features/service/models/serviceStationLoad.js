import { hourToTimePeriod } from '../../map/models/gridDemand.js'
import { computeDistrictServiceCapacity } from './serviceCapacity.js'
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
export function computeStationServiceLoads({
  stations, dayType = 'weekday', timePeriod = 'morning', demandSnapshot, stationMinutesByGrid,
  reliabilityById, utilizationFactor, queueMinutesByStationId = null,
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
    twoStepAccess: null,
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
  const twoStepAccess = computeDualChannelTwoStepAccess({
    grids,
    stations: supply.stationCapacities,
    stationMinutesByGrid: scaledRoutes,
    queueMinutesByStationId,
    thresholdMinutes: DEFAULT_ACCESS_THRESHOLD_MIN,
    decayMode,
    highDemandPercentile,
    channel,
  })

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
