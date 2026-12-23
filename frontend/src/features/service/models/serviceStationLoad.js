import { hourToTimePeriod } from '../../map/models/gridDemand.js'
import { computeDistrictServiceCapacity } from './serviceCapacity.js'

const MATRIX_PENDING = '全区均值估算（待加载路网矩阵）'
const DEMAND_PENDING = '全区均值估算（待加载网格需求）'

// 路网矩阵使用基准分析网格，不可用展示网格、几何距离或最近站字段替代。
export function computeStationServiceLoads({
  stations, dayType = 'weekday', timePeriod = 'morning', demandSnapshot, stationMinutesByGrid,
  reliabilityById, utilizationFactor,
}) {
  const supply = computeDistrictServiceCapacity(stations, {
    dayType, timePeriod, longReliabilityById: reliabilityById, utilizationFactor,
  })
  const byId = new Map()
  for (const capacity of supply.stationCapacities) {
    if (capacity.stationId == null) continue
    byId.set(String(capacity.stationId), { ...capacity, allocatedVehicles: null, loadPct: null })
  }
  const result = {
    byId, dayType, timePeriod, hourlyCapacityVehicles: supply.hourlyCapacityVehicles,
    source: 'district', sourceLabel: MATRIX_PENDING, unassignedVehicles: null,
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
  for (const row of byId.values()) {
    if (row.capacityVehicles > 0) row.allocatedVehicles = 0
  }
  let unassignedVehicles = 0
  for (const [gridId, detail] of grids) {
    const demand = detail?.estimatedChargingVehicles
    const eligible = []
    for (const [stationId, minutes] of Object.entries(stationMinutesByGrid[gridId] ?? {})) {
      if (!Number.isFinite(minutes) || minutes < 0 || minutes > 10) continue
      const row = byId.get(stationId)
      if (row?.capacityVehicles > 0) eligible.push(row)
    }
    if (!Number.isFinite(demand) || demand < 0) {
      // 本格缺数只污染它能抵达的站，不能把漏算的份额当成 0。
      for (const row of eligible) row.allocatedVehicles = null
      if (!eligible.length) unassignedVehicles = null
      continue
    }
    if (!eligible.length) {
      if (unassignedVehicles !== null) unassignedVehicles += demand
      continue
    }
    // 无偏好数据时在 10 分钟内的在服站间等分，一格只分一次；不按容量配重抵消负荷差异。
    const share = demand / eligible.length
    for (const row of eligible) {
      if (row.allocatedVehicles !== null) row.allocatedVehicles += share
    }
  }
  for (const row of byId.values()) {
    if (row.allocatedVehicles !== null) row.loadPct = row.allocatedVehicles / row.capacityVehicles * 100
  }
  return { ...result, source: 'network', sourceLabel: '10 分钟路网分配 · 时段负荷', unassignedVehicles }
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
