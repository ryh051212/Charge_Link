// 服务分析单站 3 / 6 / 9 分钟分阶段排队时长与周边站点对比纯模型（零 Vue/DOM 依赖）：
// 1. 口径（Sun 2026-12-24 确认）：累计圈（≤3 / ≤6 / ≤9 分钟），包含本站；若本站排队最短标「本站最优」；
// 2. 与 ServiceStationDrawer 复用同一套排队估算与封锁降容口径，严守 null ≠ 0（闭站/封锁/缺数不参选最优）；
// 3. 优先消费后端 OSM 真路网等时圈（source='road_network'），不可用时诚实降级为道路情景均速估算圈（source='speed_estimate'）。

import {
  applyOperationalImpactToQueue,
  estimateStationQueueMetrics,
  formatQueueShortText,
} from './serviceQueueModel.js'
import { parseOpeningHoursMask } from './serviceStationProfile.js'
import { buildServiceHourlySeries, normalizeHourIndex } from './serviceHourlyCurve.js'
import { resolveStationRoadAnnotation } from './serviceRoadNetwork.js'
import { stationLoadAtHour } from './serviceStationLoad.js'

export const SERVICE_STAGE_MINUTES = [3, 6, 9]
const DETOUR_FACTOR = 1.32
const FALLBACK_SPEED_KMH = 28

function haversineMeters(lng1, lat1, lng2, lat2) {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLng = (lng2 - lng1) * rad
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, a))))
}

function buildCirclePolygonWgs84(lng, lat, radiusM, segments = 48) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !(radiusM > 0)) return null
  const latDegPerM = 1 / 111320
  const lngDegPerM = 1 / (111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  const ring = []
  for (let i = 0; i <= segments; i += 1) {
    const angle = (i / segments) * Math.PI * 2
    ring.push([
      Number((lng + Math.cos(angle) * radiusM * lngDegPerM).toFixed(6)),
      Number((lat + Math.sin(angle) * radiusM * latDegPerM).toFixed(6)),
    ])
  }
  return { type: 'Polygon', coordinates: [ring] }
}

/**
 * 后端路网等时圈不可用时的透明降级估算：基于附近道路情景均速与绕行系数估算 3/6/9 分钟范围与车程。
 */
export function buildFallbackStageRingData(
  station,
  stations = [],
  {
    stationRoadAnnotations = null,
    dayType = 'weekday',
    timePeriod = 'morning',
    liveTrafficFactor = 1,
    thresholds = SERVICE_STAGE_MINUTES,
  } = {},
) {
  const originLng = Number(station?.lng)
  const originLat = Number(station?.lat)
  if (!station?.id || !Number.isFinite(originLng) || !Number.isFinite(originLat)) {
    return {
      stationId: String(station?.id || ''),
      source: 'unavailable',
      thresholds,
      rings: Object.fromEntries(thresholds.map(m => [String(m), null])),
      stations: [],
    }
  }

  const speedFor = (id) => {
    const val = resolveStationRoadAnnotation(id, stationRoadAnnotations, dayType, timePeriod)?.nearbyAvgSpeedKmh
    return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null
  }
  const factor = Number.isFinite(liveTrafficFactor) && liveTrafficFactor > 0 ? liveTrafficFactor : 1
  const originSpeed = speedFor(station.id) ?? FALLBACK_SPEED_KMH
  const effectiveOriginSpeed = Math.max(8, originSpeed / factor)
  const maxMin = Math.max(...thresholds)

  const rings = {}
  for (const m of thresholds) {
    const straightRadiusM = ((effectiveOriginSpeed * 1000) / 60) * m / DETOUR_FACTOR
    rings[String(m)] = buildCirclePolygonWgs84(originLng, originLat, straightRadiusM)
  }

  const nearby = [{ stationId: String(station.id), driveMinutes: 0 }]
  for (const candidate of stations) {
    if (!candidate?.id || String(candidate.id) === String(station.id)) continue
    const lng = Number(candidate.lng)
    const lat = Number(candidate.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const distM = haversineMeters(originLng, originLat, lng, lat)
    const candSpeed = speedFor(candidate.id)
    const avgSpeed = candSpeed ? (originSpeed + candSpeed) / 2 : originSpeed
    const driveMinutes = Number((((distM * DETOUR_FACTOR) / 1000) / Math.max(8, avgSpeed / factor) * 60).toFixed(1))
    if (driveMinutes <= maxMin) {
      nearby.push({ stationId: String(candidate.id), driveMinutes })
    }
  }
  nearby.sort((a, b) => a.driveMinutes - b.driveMinutes || a.stationId.localeCompare(b.stationId))

  return {
    stationId: String(station.id),
    source: 'speed_estimate',
    thresholds,
    rings,
    stations: nearby,
  }
}

/**
 * 复用统一排队与封锁口径计算单站当前时刻排队指标，严守 null ≠ 0。
 */
export function evaluateStationQueueEntry(
  station,
  {
    activeHour = 9,
    stationLoads = null,
    districtLoadPct = null,
    operationalImpact = null,
    liveTrafficFactor = 1,
  } = {},
) {
  const sid = String(station?.id || '')
  const ops = operationalImpact?.stationImpactsById?.[sid] || null
  const mask = parseOpeningHoursMask({
    openingHours: station?.openingHours,
    dailyOpenHours: station?.dailyOpenHours ?? null,
    publicAccess: station?.publicAccess,
  })
  const isOpen = station?.statusKey !== 'unavailable'
    && station?.publicAccess !== false
    && (!mask.known || mask.hours[activeHour] !== false)

  const trafficScale = Number.isFinite(liveTrafficFactor) && Math.abs(liveTrafficFactor - 1) >= 0.005
    ? Math.max(0.88, Math.min(1.22, 1 + (liveTrafficFactor - 1) * 0.45))
    : 1

  let effectiveLoadPct = null
  if (isOpen) {
    const loadObj = stationLoads
      ? stationLoadAtHour(stationLoads, sid, activeHour, districtLoadPct)
      : { loadPct: districtLoadPct }
    if (typeof loadObj?.loadPct === 'number' && Number.isFinite(loadObj.loadPct)) {
      effectiveLoadPct = Number(Math.max(0, loadObj.loadPct * trafficScale).toFixed(1))
    }
  }

  const baseQueue = estimateStationQueueMetrics({
    isOpen,
    statusKey: station?.statusKey,
    accessPolicy: station?.accessPolicy,
    currentLoadPct: effectiveLoadPct,
    dcGuns: station?.dcGuns ?? null,
    acGuns: station?.acGuns ?? null,
    effectiveGuns: station?.effectiveGuns ?? null,
    dcGunRatedKw: station?.dcGunRatedKw ?? null,
    acGunRatedKw: station?.acGunRatedKw ?? null,
  })

  if (ops?.fullStationSealed || (ops?.serviceAffected && effectiveLoadPct != null)) {
    const impacted = applyOperationalImpactToQueue(baseQueue, { ops, effectiveLoadPct })
    return {
      estimatedMinutes: impacted.estimatedMinutes,
      rawEstimatedMinutes: impacted.rawEstimatedMinutes,
      isCapped: Boolean(impacted.isCapped),
      isOverloaded: Boolean(impacted.isOverloaded),
      effectiveLoadPct: ops?.fullStationSealed ? null : effectiveLoadPct,
      level: impacted.level,
      label: impacted.label,
      displayValue: impacted.displayValue,
      shortDisplayValue: impacted.shortDisplayValue,
      detail: impacted.detail,
      eligible: Boolean(impacted.eligible),
    }
  }

  const eligible = isOpen
    && typeof baseQueue.estimatedMinutes === 'number'
    && Number.isFinite(baseQueue.estimatedMinutes)

  return {
    estimatedMinutes: baseQueue.estimatedMinutes,
    rawEstimatedMinutes: baseQueue.rawEstimatedMinutes,
    isCapped: Boolean(baseQueue.isCapped),
    isOverloaded: Boolean(baseQueue.isOverloaded),
    effectiveLoadPct,
    level: baseQueue.level,
    label: baseQueue.estimatedMinutes === 0 ? '低负荷情景' : baseQueue.label,
    displayValue: baseQueue.estimatedMinutes === 0 ? '预计无需排队' : baseQueue.displayValue,
    shortDisplayValue: baseQueue.shortDisplayValue,
    detail: baseQueue.detail,
    eligible,
  }
}

function compareEligibleEntries(a, b) {
  // 严重超载（达 45 分钟展示上限）按未截断 rawEstimatedMinutes 区分轻重，避免爆仓站并列混淆
  const waitA = a.rawEstimatedMinutes ?? a.estimatedMinutes
  const waitB = b.rawEstimatedMinutes ?? b.estimatedMinutes
  if (waitA !== waitB) return waitA - waitB
  const loadA = Number.isFinite(a.effectiveLoadPct) ? a.effectiveLoadPct : Infinity
  const loadB = Number.isFinite(b.effectiveLoadPct) ? b.effectiveLoadPct : Infinity
  if (loadA !== loadB) return loadA - loadB
  if (a.driveMinutes !== b.driveMinutes) return a.driveMinutes - b.driveMinutes
  if (a.isCurrentStation !== b.isCurrentStation) return a.isCurrentStation ? -1 : 1
  return a.id.localeCompare(b.id)
}

function resolveStageTone(bestStation) {
  if (!bestStation || bestStation.estimatedMinutes === null) return 'unknown'
  if (bestStation.estimatedMinutes === 0) return 'smooth'
  if (bestStation.isOverloaded || bestStation.isCapped || bestStation.estimatedMinutes > 12) return 'congested'
  if (bestStation.estimatedMinutes <= 5) return 'mild'
  return 'busy'
}

function formatStageShortWait(bestStation) {
  if (!bestStation || bestStation.estimatedMinutes === null) return '暂无可用'
  return formatQueueShortText(bestStation)
}

/**
 * 汇总当前站点 3 / 6 / 9 分钟累计圈内的站点排队时长、最短排队站与其余站点清单。
 */
export function buildServiceStageQueueSummary({
  station,
  stations = [],
  ringsPayload = null,
  stationLoads = null,
  operationalImpact = null,
  stationRoadAnnotations = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  activeHour = 9,
  evTotalVehicles = null,
  districtLoadPct = null,
  liveTrafficFactor = 1,
  thresholds = SERVICE_STAGE_MINUTES,
} = {}) {
  if (!station?.id) {
    return { source: 'unavailable', sourceLabel: '暂不可用', stages: [], stagesByMinute: {} }
  }

  let resolvedDistrictLoadPct = districtLoadPct
  if (typeof resolvedDistrictLoadPct !== 'number' || !Number.isFinite(resolvedDistrictLoadPct)) {
    const safeHour = normalizeHourIndex(activeHour)
    const { hours } = buildServiceHourlySeries(dayType, {
      stations,
      evTotalVehicles,
      hourlyCapacityVehicles: stationLoads?.hourlyCapacityVehicles,
    })
    resolvedDistrictLoadPct = hours[safeHour]?.loadPct ?? null
  }

  const currentId = String(station.id)
  const useNetwork = Boolean(
    ringsPayload
    && String(ringsPayload.stationId || '') === currentId
    && Array.isArray(ringsPayload.stations)
    && ringsPayload.source === 'road_network',
  )
  const effectivePayload = useNetwork
    ? ringsPayload
    : buildFallbackStageRingData(station, stations, {
        stationRoadAnnotations,
        dayType,
        timePeriod,
        liveTrafficFactor,
        thresholds,
      })

  const stationById = new Map()
  stationById.set(currentId, station)
  for (const st of stations || []) {
    if (st?.id != null) stationById.set(String(st.id), st)
  }

  // 合并并确保本站（0 分钟）始终在累计圈内
  const driveById = new Map([[currentId, 0]])
  for (const item of effectivePayload.stations || []) {
    const sid = String(item?.stationId || '')
    const mins = Number(item?.driveMinutes)
    if (!sid || !Number.isFinite(mins) || mins < 0) continue
    if (!stationById.has(sid)) continue
    const prev = driveById.get(sid)
    if (prev === undefined || mins < prev) driveById.set(sid, mins)
  }

  const evaluatedAll = []
  for (const [sid, driveMinutes] of driveById.entries()) {
    const stObj = stationById.get(sid)
    if (!stObj) continue
    const q = evaluateStationQueueEntry(stObj, {
      activeHour,
      stationLoads,
      districtLoadPct: resolvedDistrictLoadPct,
      operationalImpact,
      liveTrafficFactor,
    })
    evaluatedAll.push({
      id: sid,
      station: stObj,
      name: stObj.name || '未命名充电站',
      lng: stObj.lng,
      lat: stObj.lat,
      dcGuns: stObj.dcGuns ?? null,
      acGuns: stObj.acGuns ?? null,
      gunCount: stObj.gunCount ?? null,
      driveMinutes: Number(driveMinutes.toFixed(1)),
      isCurrentStation: sid === currentId,
      ...q,
    })
  }

  const stages = thresholds.map((minutes) => {
    const inStage = evaluatedAll.filter(item => item.driveMinutes <= minutes + 1e-6)
    const eligible = inStage.filter(item => item.eligible).sort(compareEligibleEntries)
    const ineligible = inStage
      .filter(item => !item.eligible)
      .sort((a, b) => a.driveMinutes - b.driveMinutes || a.id.localeCompare(b.id))
    const bestStation = eligible[0] || null
    const isSelfBest = Boolean(bestStation && bestStation.isCurrentStation)
    const orderedAll = [...eligible, ...ineligible]
    const otherStations = bestStation
      ? orderedAll.filter(item => item.id !== bestStation.id)
      : orderedAll

    return {
      minutes,
      label: `${minutes} 分钟`,
      shortLabel: `${minutes}分`,
      tone: resolveStageTone(bestStation),
      shortWaitText: formatStageShortWait(bestStation),
      bestStation,
      isSelfBest,
      totalCount: inStage.length,
      eligibleCount: eligible.length,
      otherCount: otherStations.length,
      stations: orderedAll,
      otherStations,
      ringGeojson: effectivePayload.rings?.[String(minutes)] || null,
    }
  })

  const stagesByMinute = Object.fromEntries(stages.map(s => [s.minutes, s]))
  const source = effectivePayload.source || 'unavailable'
  const sourceLabel = source === 'road_network'
    ? 'OSM 路网等时圈'
    : (source === 'speed_estimate' ? '道路均速估算' : '暂不可用')

  return {
    source,
    sourceLabel,
    direction: effectivePayload.direction || 'from_station',
    stages,
    stagesByMinute,
  }
}
