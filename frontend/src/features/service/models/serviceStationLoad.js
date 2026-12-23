import { hourToTimePeriod } from '../../map/models/gridDemand.js'
import { computeDistrictServiceCapacity } from './serviceCapacity.js'
import { computeTwoStepAccess } from './twoStepAccess.js'

const MATRIX_PENDING = '全区均值估算（待加载路网矩阵）'
const DEMAND_PENDING = '全区均值估算（待加载网格需求）'

// 路网矩阵使用基准分析网格，不可用展示网格、几何距离或最近站字段替代。
// 与新增选址共用 computeTwoStepAccess()（E2SFCA 三档距离衰减），同时输出单站分流负荷与网格侧 Sat_i / Gap_i / 五类 G。
export function computeStationServiceLoads({
  stations, dayType = 'weekday', timePeriod = 'morning', demandSnapshot, stationMinutesByGrid,
  reliabilityById, utilizationFactor, queueMinutesByStationId = null,
  decayMode = 'e2sfca', highDemandPercentile = 0.75,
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
      loadPct: null,
      supplyRatio: null,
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
  if (!Object.keys(stationMinutesByGrid).some(id => grids.has(id))) return result

  const twoStepAccess = computeTwoStepAccess({
    grids,
    stations: supply.stationCapacities,
    stationMinutesByGrid,
    queueMinutesByStationId,
    thresholdMinutes: 10,
    decayMode,
    highDemandPercentile,
  })

  for (const [stationId, row] of byId) {
    const accessRow = twoStepAccess.stationById.get(stationId)
    if (!accessRow) continue
    row.allocatedVehicles = accessRow.allocatedVehicles
    row.loadPct = accessRow.loadPct
    row.supplyRatio = accessRow.supplyRatio
  }

  return {
    ...result,
    source: 'network',
    sourceLabel: decayMode === 'uniform' ? '10 分钟路网分配 · 时段负荷' : '10 分钟 E2SFCA 路网分配 · 时段负荷',
    unassignedVehicles: twoStepAccess.unassignedVehicles,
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
