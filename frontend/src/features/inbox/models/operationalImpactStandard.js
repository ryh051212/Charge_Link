import { scoreStation } from './stationReliability.js'

export const OPS_IMPACT_STANDARD = {
  code: 'CL-OPS-STD v2.0',
  title: '固定潜在需求与可靠供给',
}

export function shortStationName(name) {
  return String(name || '').replace(/(汽车充电站|超充站|快充站|充电站|站)$/, '').trim() || String(name || '')
}

/**
 * 为存在排队或故障的站点寻找距离最近的健康空闲站，用于在 2D 地图无活跃调度时提供建议分流弧线。
 */
export function findNearestIdleReliefStation(sourceStation, allSnapshots = []) {
  if (!sourceStation || !Number.isFinite(sourceStation.lng) || !Number.isFinite(sourceStation.lat)) {
    return null
  }
  let best = null
  let bestDist = Infinity

  for (const snap of (allSnapshots || [])) {
    const candidate = snap?.station
    if (!candidate || candidate.id === sourceStation.id) continue
    if (snap.idle < 2 || snap.fault > 0 || snap.queue > 0) continue
    const d = Math.hypot(
      (candidate.lng - sourceStation.lng) * 92000,
      (candidate.lat - sourceStation.lat) * 111320,
    )
    if (d < 80 || d > 6000) continue
    if (d < bestDist) {
      bestDist = d
      best = {
        station: candidate,
        idle: snap.idle,
        distanceM: Math.round(d),
      }
    }
  }
  return best
}

function round2(value) {
  return Number((Number(value) || 0).toFixed(2))
}

function extractVoronoiAreaKm2ByStation(voronoiPayload) {
  const map = new Map()
  const vorFeats = voronoiPayload?.voronoi?.features || []
  for (const feat of vorFeats) {
    const sid = String(feat?.properties?.stationId || '')
    const area = Number(feat?.properties?.areaKm2 ?? feat?.properties?.voronoiAreaKm2)
    if (sid && Number.isFinite(area) && area > 0) {
      map.set(sid, area)
    }
  }
  const areaFeats = voronoiPayload?.stationServiceAreas?.features || []
  for (const feat of areaFeats) {
    const sid = String(feat?.properties?.stationId || '')
    if (!sid || map.has(sid)) continue
    const area = Number(feat?.properties?.areaKm2 ?? feat?.properties?.serviceAreaKm2)
    if (Number.isFinite(area) && area > 0) {
      map.set(sid, area)
    }
  }
  return map
}

export function computeStationOperationalImpact(snapshot, {
  reliability,
  voronoiAreaKm2 = null,
  allSnapshots = [],
} = {}) {
  const st = snapshot?.station
  if (!st) return null

  const totalGuns = snapshot.bays?.length || st.totalGuns || st.gunCount || 0
  // 非营业时段的整站离线由营业掩码处理，不能当作故障。
  const offline = snapshot.stationClosed ? 0 : snapshot.offline || 0
  const sealedGuns = Math.max(0, (snapshot.fault || 0) + offline)
  const sealedRatio = totalGuns > 0 ? Math.min(1, sealedGuns / totalGuns) : 0
  const fullStationSealed = sealedRatio === 1
  const scores = reliability ?? scoreStation([], totalGuns, 0)
  const serviceCapacityFactor = (1 - sealedRatio) * scores.factor
  let serviceLevel = 'normal'
  if (sealedRatio >= 0.5 || sealedGuns >= 3) serviceLevel = 'outage'
  else if (serviceCapacityFactor < 1) serviceLevel = 'degraded'
  const serviceAffected = serviceLevel !== 'normal'

  // 保留原服务地图的收缩情景，再乘设备可靠系数。面积估算不进入路网选址。
  let retention = 1
  if (fullStationSealed) retention = 0
  else if (serviceLevel === 'outage') retention = Math.max(0.28, 1 - sealedRatio * 0.78)
  else if (sealedGuns) retention = Math.max(0.68, 1 - sealedRatio * 0.55)
  const coverageRetention = retention * scores.factor
  const coverageLossPct = Math.round((1 - coverageRetention) * 100)
  const baselineAreaKm2 = voronoiAreaKm2 > 0 ? voronoiAreaKm2 : 1.85
  const lostAreaKm2 = round2(baselineAreaKm2 * (1 - coverageRetention))
  const reliefStation = serviceAffected ? findNearestIdleReliefStation(st, allSnapshots) : null

  return {
    stationId: st.id,
    stationName: st.name,
    shortName: shortStationName(st.name),
    lng: st.lng,
    lat: st.lat,
    totalGuns,
    sealedGuns,
    blockedGuns: snapshot.blocked || 0,
    sealedRatio: round2(sealedRatio),
    fullStationSealed,
    reliability: scores,
    serviceLevel,
    serviceAffected,
    serviceCapacityFactor,
    coverageRetention,
    coverageLossPct,
    baselineAreaKm2,
    lostAreaKm2,
    reliefStation,
    capacityLabel: totalGuns ? (serviceCapacityFactor * 100).toFixed(1) + '%' : '枪数待核',
  }
}

export function buildOperationalImpactSnapshot({
  allSnapshots = [], scores = {}, voronoiPayload = null, historyStatus = 'ready',
} = {}) {
  const areas = extractVoronoiAreaKm2ByStation(voronoiPayload)
  const stationImpactsById = Object.create(null)
  const serviceAffectedStations = []
  const longReliabilityById = {}
  const longTermStations = []
  for (const snapshot of allSnapshots) {
    const id = snapshot.station.id
    const impact = computeStationOperationalImpact(snapshot, {
      reliability: scores[id], voronoiAreaKm2: areas.get(String(id)), allSnapshots,
    })
    stationImpactsById[id] = impact
    if (impact.serviceAffected) serviceAffectedStations.push(impact)
    if (impact.reliability.longFactor < 1) {
      longReliabilityById[id] = impact.reliability.longFactor
      longTermStations.push(impact)
    }
  }
  serviceAffectedStations.sort((a, b) => (
    Number(b.serviceLevel === 'outage') - Number(a.serviceLevel === 'outage')
    || b.lostAreaKm2 - a.lostAreaKm2
    || b.sealedRatio - a.sealedRatio
  ))
  return {
    standard: OPS_IMPACT_STANDARD,
    historyStatus,
    stationImpactsById,
    serviceAffectedStations,
    longReliabilityById,
    longTermStations,
    outageStations: serviceAffectedStations.filter(item => item.serviceLevel === 'outage'),
    degradedStations: serviceAffectedStations.filter(item => item.serviceLevel === 'degraded'),
    totalLostCoverageKm2: round2(serviceAffectedStations.reduce((sum, item) => sum + item.lostAreaKm2, 0)),
    hasAnyImpact: serviceAffectedStations.length > 0 || longTermStations.length > 0,
  }
}
