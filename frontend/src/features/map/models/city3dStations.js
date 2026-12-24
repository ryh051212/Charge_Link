import {
  buildServiceHourlySeries,
  normalizeHourIndex,
} from '../../service/models/serviceHourlyCurve.js'
import {
  estimateStationQueueMetrics,
  parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'
import { createStationTwinState, formatSimClock } from '../../service/models/stationTwinSim.js'
import { QUEUE_STEP, simulateStationDay, stationSnapshot } from './city3dQueue.js'
import {
  getStationLockedBays,
  normalizeBayCode,
} from '../../service/composables/useMobileCollabState.js'

import { stationPadSize, STATION_BAYS_PER_PAGE } from './city3dPlacement.js'

export const BAY_3D_STATUS_STYLES = {
  charging: { outline: '#2563eb', inner: '#1e3a5f', beacon: '#3b82f6', shortLabel: '在充', pillBg: '#1d4ed8' },
  idle: { outline: '#16a34a', inner: '#1b4332', beacon: '#22c55e', shortLabel: '空闲', pillBg: '#15803d' },
  free: { outline: '#16a34a', inner: '#1b4332', beacon: '#22c55e', shortLabel: '空闲', pillBg: '#15803d' },
  occupied: { outline: '#f59e0b', inner: '#5c3b14', beacon: '#f59e0b', shortLabel: '占位', pillBg: '#b45309' },
  fault: { outline: '#ef4444', inner: '#691b1f', beacon: '#ef4444', shortLabel: '故障', pillBg: '#dc2626' },
  locked: { outline: '#dc2626', inner: '#7f1d1d', beacon: '#ff2d2d', shortLabel: '封锁', pillBg: '#b91c1c' },
  offline: { outline: '#64748b', inner: '#334155', beacon: '#94a3b8', shortLabel: '失联', pillBg: '#475569' },
  closed: { outline: '#94a3b8', inner: '#334155', beacon: '#64748b', shortLabel: '闭站', pillBg: '#475569' },
}

// 站点情景状态与三维几何分开计算，保持远景与逐车近景口径一致。
const METERS_PER_DEG_LAT = 111200
const COS_WEIDU_LAT = Math.cos((34.035 * Math.PI) / 180)
const INDOOR_NAME_KEYWORDS = ['地下', '负一层', '负二层', '地库', 'B1', 'B2', 'b1', 'b2', '室内停车场']

export const STATION_3D_STATUS_COLORS = {
  smooth: { primary: '#10b981', glow: '#34d399', soft: '#a7f3d0', label: '平稳在充' },
  busy: { primary: '#f59e0b', glow: '#fbbf24', soft: '#fde68a', label: '繁忙高载' },
  congested: { primary: '#ef4444', glow: '#f87171', soft: '#fecaca', label: '满载排队' },
  closed: { primary: '#94a3b8', glow: '#cbd5e1', soft: '#e2e8f0', label: '闭站/暂停' },
  proposed: { primary: '#2563eb', glow: '#38bdf8', soft: '#bfdbfe', label: '拟建新站' },
}

// 同一站点与枪位在刷新后保持相同漆色。
const EV_BODY_COLORS = ['#eff4fa', '#427eaa', '#4c6079', '#39847f', '#b65743']

function metricDistM(aLng, aLat, bLng, bLat) {
  return Math.hypot(
    (aLng - bLng) * METERS_PER_DEG_LAT * COS_WEIDU_LAT,
    (aLat - bLat) * METERS_PER_DEG_LAT,
  )
}

function metersToLngLat(centerLng, centerLat, dxM, dyM, headingRad = 0) {
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180))
  const cosH = Math.cos(headingRad)
  const sinH = Math.sin(headingRad)
  const rx = dxM * cosH - dyM * sinH
  const ry = dxM * sinH + dyM * cosH
  return [
    Number((centerLng + rx / (METERS_PER_DEG_LAT * cosLat)).toFixed(7)),
    Number((centerLat + ry / METERS_PER_DEG_LAT).toFixed(7)),
  ]
}

// 车体在车头、车尾收角。设备保持矩形，所有顶点沿同一站场轴线旋转。
function makeFootprint(lng, lat, x, y, w, d, heading, vehicle) {
  const corners = vehicle
    ? [[-0.78, -1], [0.78, -1], [1, -0.8], [1, 0.8], [0.78, 1], [-0.78, 1], [-1, 0.8], [-1, -0.8]]
    : [[-1, -1], [1, -1], [1, 1], [-1, 1]]
  const ring = corners.map(([dx, dy]) => metersToLngLat(lng, lat, x + dx * w, y + dy * d, heading))
  ring.push(ring[0])
  return { type: 'Polygon', coordinates: [ring] }
}

function makeCircleRing(lng, lat, radiusM, segments = 64) {
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180))
  const ring = []
  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2
    ring.push([
      Number((lng + (Math.cos(theta) * radiusM) / (METERS_PER_DEG_LAT * cosLat)).toFixed(7)),
      Number((lat + (Math.sin(theta) * radiusM) / METERS_PER_DEG_LAT).toFixed(7)),
    ])
  }
  return ring
}

function readStationCoords(st) {
  const lng = Array.isArray(st?.coordinates) ? Number(st.coordinates[0]) : Number(st?.lng)
  const lat = Array.isArray(st?.coordinates) ? Number(st.coordinates[1]) : Number(st?.lat)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  return [lng, lat]
}

/**
 * 3D 防穿模同址聚合：若未提前经 S08 物理去重或仍有 <= minSpacingM 贴近点，自动归并为 1 座物理场站
 * （枪数取组内最大值避免聚合平台翻倍，并保留 mergedPoiCount 与合并站名溯源）
 */
export function deduplicateNearbyStationsFor3D(stations = [], minSpacingM = 38) {
  const valid = []
  for (const st of stations || []) {
    if (!st) continue
    const name = String(st.name || '')
    if (name.includes('换电站')) continue
    const coords = readStationCoords(st)
    if (!coords) continue
    valid.push({ st, coords })
  }

  const n = valid.length
  const adj = Array.from({ length: n }, () => [])
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (metricDistM(valid[i].coords[0], valid[i].coords[1], valid[j].coords[0], valid[j].coords[1]) <= minSpacingM) {
        adj[i].push(j)
        adj[j].push(i)
      }
    }
  }

  const visited = new Set()
  const merged = []
  for (let i = 0; i < n; i += 1) {
    if (visited.has(i)) continue
    const group = []
    const queue = [i]
    visited.add(i)
    while (queue.length > 0) {
      const u = queue.shift()
      group.push(valid[u])
      for (const v of adj[u]) {
        if (!visited.has(v)) {
          visited.add(v)
          queue.push(v)
        }
      }
    }

    if (group.length === 1) {
      const { st } = group[0]
      const nameHintsIndoor = INDOOR_NAME_KEYWORDS.some(kw => String(st.name || '').includes(kw))
      merged.push({
        ...st,
        placementType: st.placementType || (nameHintsIndoor ? 'underground_or_indoor' : 'outdoor_canopy'),
        hostBuildingName: st.hostBuildingName || (nameHintsIndoor ? '商业体/地下车库' : null),
        hostBuildingHeightM: st.hostBuildingHeightM ?? (nameHintsIndoor ? 16 : null),
        mergedPoiCount: st.mergedPoiCount || 1,
        mergedPoiNames: Array.isArray(st.mergedPoiNames) ? st.mergedPoiNames : [st.name || '充电站'],
      })
      continue
    }

    group.sort((a, b) => {
      const openA = a.st.publicAccess === true && a.st.statusKey !== 'unavailable' ? 1 : 0
      const openB = b.st.publicAccess === true && b.st.statusKey !== 'unavailable' ? 1 : 0
      if (openB !== openA) return openB - openA
      const gunA = Number(a.st.gunCount || (a.st.dcGuns || 0) + (a.st.acGuns || 0)) || 0
      const gunB = Number(b.st.gunCount || (b.st.dcGuns || 0) + (b.st.acGuns || 0)) || 0
      return gunB - gunA
    })

    const primary = group[0].st
    const allNames = group.flatMap(g => (Array.isArray(g.st.mergedPoiNames) ? g.st.mergedPoiNames : [g.st.name || '充电站']))
    const maxDc = Math.max(...group.map(g => Number(g.st.dcGuns) || 0))
    const maxAc = Math.max(...group.map(g => Number(g.st.acGuns) || 0))
    const maxGuns = Math.max(maxDc + maxAc, ...group.map(g => Number(g.st.gunCount) || 0))
    const indoorItem = group.find(g => g.st.placementType === 'underground_or_indoor')
    const nameHintsIndoor = allNames.some(nm => INDOOR_NAME_KEYWORDS.some(kw => String(nm).includes(kw)))

    merged.push({
      ...primary,
      dcGuns: maxDc,
      acGuns: maxAc,
      gunCount: maxGuns,
      placementType: indoorItem ? 'underground_or_indoor' : (nameHintsIndoor ? 'underground_or_indoor' : 'outdoor_canopy'),
      hostBuildingName: indoorItem?.st.hostBuildingName || primary.hostBuildingName || (nameHintsIndoor ? '商业体/地下车库' : null),
      hostBuildingHeightM: indoorItem?.st.hostBuildingHeightM ?? primary.hostBuildingHeightM ?? (nameHintsIndoor ? 16 : null),
      mergedPoiCount: group.reduce((acc, g) => acc + (Number(g.st.mergedPoiCount) || 1), 0),
      mergedPoiNames: [...new Set(allNames)],
      subBrands: [...new Set(group.flatMap(g => (Array.isArray(g.st.subBrands) ? g.st.subBrands : [])))],
    })
  }

  return merged
}

// 计算单座充电站在指定日型与小时下的情景占用、负荷状态与排队数。
export function evaluateStationLiveChargingState(station, {
  baseLoadPct = 50,
  hourIndex = 9,
} = {}) {
  const safeHour = normalizeHourIndex(hourIndex)
  const dcGuns = typeof station?.dcGuns === 'number' && Number.isFinite(station.dcGuns) ? Math.max(0, Math.round(station.dcGuns)) : 0
  const acGuns = typeof station?.acGuns === 'number' && Number.isFinite(station.acGuns) ? Math.max(0, Math.round(station.acGuns)) : 0
  const fallbackGuns = typeof station?.gunCount === 'number' && Number.isFinite(station.gunCount) ? Math.max(0, Math.round(station.gunCount)) : 0
  const totalGuns = (dcGuns + acGuns) > 0 ? (dcGuns + acGuns) : fallbackGuns

  const isUnavailable = station?.statusKey === 'unavailable' || station?.publicAccess === false
  const openingMask = parseOpeningHoursMask({
    openingHours: station?.openingHours,
    dailyOpenHours: station?.dailyOpenHours,
    publicAccess: station?.publicAccess,
  })
  const isOpen = !isUnavailable && openingMask.hours[safeHour] !== false

  if (!isOpen) {
    return {
      isOpen: false,
      stateKey: 'closed',
      statusLabel: isUnavailable ? '暂停开放' : '当前闭站',
      loadPct: 0,
      totalGuns,
      occupiedGuns: 0,
      freeGuns: 0,
      queueVehicles: 0,
      waitMinutes: null,
    }
  }

  const availRate = typeof station?.availabilityRate === 'number' && Number.isFinite(station.availabilityRate)
    ? station.availabilityRate
    : null
  const availFactor = availRate !== null
    ? Math.max(0.85, Math.min(1.15, 0.92 / Math.max(availRate, 0.5)))
    : 1
  const loadPct = Number(Math.max(0, Math.min(100, baseLoadPct * availFactor)).toFixed(1))
  const occupiedGuns = totalGuns > 0
    ? Math.max(0, Math.min(totalGuns, Math.round((totalGuns * loadPct) / 100)))
    : 0
  const freeGuns = Math.max(0, totalGuns - occupiedGuns)

  const queue = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: station?.statusKey || 'available',
    accessPolicy: station?.accessPolicy,
    currentLoadPct: loadPct,
    dcGuns: dcGuns > 0 ? dcGuns : (acGuns === 0 ? totalGuns : 0),
    acGuns,
    effectiveGuns: station?.effectiveGuns ?? totalGuns,
  })

  const stateKey = loadPct >= 85
    ? 'congested'
    : (loadPct >= 75 ? 'busy' : 'smooth')

  return {
    isOpen: true,
    stateKey,
    statusLabel: STATION_3D_STATUS_COLORS[stateKey].label,
    loadPct,
    totalGuns,
    occupiedGuns,
    freeGuns,
    queueVehicles: typeof queue.queueVehicles === 'number' ? queue.queueVehicles : 0,
    waitMinutes: queue.estimatedMinutes,
  }
}

// SOC 来自情景演示，按站、车位与时刻确定，便于时间轴反复回看同一情景。
function computeVehicleSocFraction(stationId, bayIndex, hourIndex) {
  let hash = bayIndex * 31 + hourIndex * 17
  for (const character of stationId) {
    hash = ((hash << 3) - hash + character.charCodeAt(0)) | 0
  }
  return 0.35 + ((Math.abs(hash) % 58) / 100)
}

export const STATION_3D_POWER_BANDS = [
  [60, '#14b8a6'], [120, '#3b82f6'], [250, '#f59e0b'], [Infinity, '#e85b80'],
]

function positivePower(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function gunInfo(station, index) {
  const acCount = Number(station.acGuns) || 0
  const dcCount = Number(station.dcGuns) || 0
  if (dcCount > 0 && index < dcCount) {
    return { gunType: '直流', ratedPowerKw: positivePower(station.dcGunRatedKw) ?? positivePower(station.maxGunPowerKw) }
  }
  if (acCount > 0 && index < dcCount + acCount) {
    return {
      gunType: '交流',
      ratedPowerKw: positivePower(station.acGunRatedKw) ?? (dcCount === 0 ? positivePower(station.maxGunPowerKw) : null),
    }
  }
  return { gunType: null, ratedPowerKw: positivePower(station.maxGunPowerKw) }
}

function formatShortBayCode(gunCode, bayIndex, gunType) {
  const norm = normalizeBayCode(gunCode)
  const m = norm.match(/^(DC|AC)-(\d+)$/)
  if (m) {
    return `${m[1] === 'AC' ? 'A' : 'D'}${m[2]}`
  }
  const prefix = gunType === '交流' ? 'A' : 'D'
  return `${prefix}${String(bayIndex + 1).padStart(2, '0')}`
}

function buildMergedTwinGuns(station, { dayType, activeHour, lockedBays, bayOverrides, baseLoadPctOverride }) {
  const twin = createStationTwinState({ station, dayType, activeHour, baseLoadPctOverride })
  const lockMap = new Map()
  for (const lk of (lockedBays || [])) {
    const code = normalizeBayCode(lk?.bayCode || lk?.rawBayId || '')
    if (code) lockMap.set(code, lk)
  }
  const guns = (twin.guns || []).map((gun) => {
    const code = normalizeBayCode(gun.code)
    const manual = bayOverrides && typeof bayOverrides === 'object' ? bayOverrides[code] : null
    if (manual) {
      return {
        ...gun,
        normCode: code,
        state: manual.state || gun.state,
        liveLocked: Boolean(manual.liveLocked),
        socPct: manual.socPct !== undefined ? manual.socPct : gun.socPct,
        actualPowerKw: manual.actualPowerKw !== undefined ? manual.actualPowerKw : gun.actualPowerKw,
        faultLabel: manual.faultLabel || '',
      }
    }
    const lock = lockMap.get(code)
    if (!lock) return { ...gun, normCode: code, liveLocked: false }
    return {
      ...gun,
      normCode: code,
      state: 'fault',
      liveLocked: true,
      ticketCode: lock.ticketCode || '',
      faultLabel: `移动端实况封锁 · ${(lock.faultLabels || []).join('、') || '设备故障'}`,
      actualPowerKw: null,
      socPct: null,
      remainingMinutes: null,
    }
  })
  return { twin, guns }
}

// 每个日型和工单版本只生成一次全天排程，地图平移、枪位翻页和切换时刻均复用。
export function buildQueueDay(stations, dayType, openFaultReports = [], serviceHours = null) {
  const hours = serviceHours ?? buildServiceHourlySeries(dayType, { stations }).hours
  const days = new Map()
  for (const station of stations) {
    const lockedBays = getStationLockedBays(station, openFaultReports)
    const { twin, guns } = buildMergedTwinGuns(station, {
      dayType, activeHour: 0, lockedBays, baseLoadPctOverride: 0,
    })
    const day = simulateStationDay(station, guns, hours, twin.siteCapacityLimitKw)
    days.set(String(station.id), { ...day, lockedBays })
  }
  return days
}

function buildStationBayItem({ station, common, live, twinGuns, bayIndex, hour }) {
  const twinGun = twinGuns?.[bayIndex] || null
  const { ratedPowerKw: fallbackKw, gunType: fallbackType } = gunInfo(station, bayIndex)
  const gunType = twinGun ? (twinGun.kind === 'ac' ? '交流' : '直流') : fallbackType
  const ratedPowerKw = twinGun?.ratedKw ?? fallbackKw
  const bayCode = twinGun?.normCode || `${gunType === '交流' ? 'AC' : 'DC'}-${String(bayIndex + 1).padStart(2, '0')}`
  const shortCode = formatShortBayCode(bayCode, bayIndex, gunType)

  let bayState = 'closed'
  if (twinGun?.liveLocked) {
    bayState = 'locked'
  } else if (!live.isOpen) {
    bayState = 'closed'
  } else if (twinGun?.state) {
    bayState = twinGun.state
  } else {
    const chargingFallback = Math.floor((bayIndex + 1) * live.occupiedGuns / live.totalGuns) > Math.floor(bayIndex * live.occupiedGuns / live.totalGuns)
    bayState = chargingFallback ? 'charging' : 'idle'
  }

  const socPct = bayState === 'charging'
    ? (typeof twinGun?.socPct === 'number'
      ? Math.round(twinGun.socPct)
      : Math.round(computeVehicleSocFraction(common.stationId, bayIndex, hour) * 100))
    : (bayState === 'occupied' && typeof twinGun?.socPct === 'number' ? Math.round(twinGun.socPct) : null)

  return {
    itemId: 'bay-' + (bayIndex + 1),
    bayNumber: bayIndex + 1,
    bayCode,
    shortCode,
    bayState,
    liveLocked: Boolean(twinGun?.liveLocked),
    ticketCode: twinGun?.ticketCode || '',
    faultLabel: twinGun?.faultLabel || '',
    ratedPowerKw,
    gunType,
    socPercent: socPct,
    actualPowerKw: bayState === 'charging' && typeof twinGun?.actualPowerKw === 'number' ? Number(twinGun.actualPowerKw.toFixed(1)) : null,
    remainingMinutes: bayState === 'charging' ? (twinGun?.remainingMinutes ?? null) : null,
  }
}

function appendStationModel({
  station, point, placement, live, twinGuns, structures, vehicles, bayLabels, details, hour, page, detailed, closeupBays,
}) {
  const common = point.properties
  const indoor = common.placementType === 'underground_or_indoor'
  const palette = STATION_3D_STATUS_COLORS[common.stateKey]
  const [lng, lat] = placement?.center || point.geometry.coordinates
  const scale = placement?.scale ?? 1
  const heading = placement?.headingRad ?? 0
  const { totalGuns, queueVehicles, isOpen } = live
  const { rows, columns, halfWidth, halfDepth } = stationPadSize(totalGuns)

  function addPart(target, part, [x, y, w, d], base, height, color, extra = {}, vehicle = false) {
    target.push({
      type: 'Feature',
      properties: { ...common, ...extra, part, base: base * scale, height: height * scale, color },
      geometry: makeFootprint(lng, lat, x * scale, y * scale, w * scale, d * scale, heading, vehicle),
    })
  }

  // 无棚顶开放式充电站地坪：避免棚顶遮挡俯视与斜视车位，清晰展示每一根枪与车位状态
  addPart(structures, 'pad', [0, 0, halfWidth, halfDepth], 0, 0.22, indoor ? '#334155' : '#1e293b')
  addPart(structures, 'pad_front_trim', [0, -halfDepth + 0.18, halfWidth - 0.14, 0.12], 0.22, 0.3, palette.primary)
  const sides = rows === 2 ? [1, -1] : [1]

  const count = Math.max(0, Math.min(STATION_BAYS_PER_PAGE, totalGuns - page * STATION_BAYS_PER_PAGE))
  const firstRowCount = Math.ceil(count / rows)
  const aisleY = rows === 2 ? 0 : -4.45
  for (let col = 0; col < columns; col += 1) {
    addPart(vehicles, 'aisle_mark', [(col - (columns - 1) / 2) * 2.96, aisleY, 0.57, 0.045], 0.22, 0.24, '#94a3b8')
  }

  for (let i = 0; i < count; i += 1) {
    const bayIndex = page * STATION_BAYS_PER_PAGE + i
    const row = i < firstRowCount ? 0 : 1
    const side = sides[row]
    const rowCount = row === 0 ? firstRowCount : count - firstRowCount
    const x = ((row === 0 ? i : i - firstRowCount) - (rowCount - 1) / 2) * 2.96
    const y = rows === 2 ? side * 5.25 : -0.65
    const chargerY = y + side * 2.82
    const item = buildStationBayItem({ station, common, live, twinGuns, bayIndex, hour })
    const { itemId, bayCode, shortCode, bayState, ratedPowerKw, socPercent: socPct, liveLocked } = item
    const stStyle = BAY_3D_STATUS_STYLES[bayState] || BAY_3D_STATUS_STYLES.idle
    const powerColor = ratedPowerKw ? STATION_3D_POWER_BANDS.find(([upper]) => ratedPowerKw <= upper)[1] : '#94a3b8'
    details.push({ ...item, stationId: common.stationId })
    const hit = { itemId, bayCode, bayState }
    // 精细模型与地图命中面共用本页枪位，避免切换时段或翻页后枪线错位。
    const bodyColor = bayState === 'charging'
      ? EV_BODY_COLORS[(bayIndex + Math.abs(Math.round(lng * 1000))) % EV_BODY_COLORS.length]
      : '#e2d6c3'
    closeupBays?.push({
      x, y, side, chargerY, bayState, itemId, bodyColor, beacon: stStyle.beacon,
      center: metersToLngLat(lng, lat, x * scale, y * scale, heading),
    })

    bayLabels.push({
      type: 'Feature',
      properties: {
        stationId: common.stationId,
        itemId,
        label: String(bayIndex + 1).padStart(2, '0'),
        shortCode,
        bayState,
        shortStatus: bayState === 'charging' && socPct != null ? `${socPct}%` : stStyle.shortLabel,
        pillBg: stStyle.pillBg,
        liveLocked,
      },
      geometry: { type: 'Point', coordinates: metersToLngLat(lng, lat, x * scale, (y - side * 2.95) * scale, heading) },
    })

    // 1. 车位状态边框、底面、限位轮挡与功率色带
    addPart(vehicles, 'bay_outline', [x, y, 1.38, 2.5], 0.22, 0.28, stStyle.outline, hit)
    addPart(vehicles, 'bay_inner', [x, y, 1.295, 2.42], 0.28, 0.31, closeupBays ? '#334354' : stStyle.inner, hit)
    addPart(vehicles, 'bay_power_strip', [x, y - side * 2.297, 1.17, 0.078], 0.31, 0.324, powerColor, hit)
    addPart(structures, 'wheel_stop', [x, y + side * 2.02, 0.94, 0.11], 0.31, 0.43, bayState === 'locked' || bayState === 'fault' ? '#dc2626' : '#202936', hit)

    // 2. 独立充电桩体 + 屏幕 + 状态灯带 + 顶部状态信标（封锁/故障时升高红灯凸显）
    const beaconTop = bayState === 'locked' ? 2.48 : (bayState === 'fault' ? 2.24 : 2.12)
    addPart(structures, 'charger_pedestal', [x, chargerY, 0.44, 0.34], 0.22, 0.38, '#475569', hit)
    addPart(structures, 'charger_body', [x, chargerY, 0.36, 0.28], 0.38, 1.88, '#f8fafc', hit)
    addPart(structures, 'charger_screen', [x, chargerY - side * 0.27, 0.24, 0.045], 1.0, 1.56, '#1e293b', hit)
    addPart(structures, 'charger_status', [x, chargerY - side * 0.27, 0.24, 0.06], 1.62, 1.76, stStyle.beacon, hit)
    addPart(structures, 'charger_cap', [x, chargerY, 0.38, 0.3], 1.88, beaconTop, stStyle.beacon, hit)
    const hasVehicle = bayState === 'charging' || bayState === 'occupied'
    if (detailed) {
      // 细部沿用枪号和朝向，剖视、分页及点选时仍命中同一枪位。
      for (const sign of [-1, 1]) {
        const postX = x + sign * 0.83
        addPart(structures, 'bollard', [postX, chargerY, 0.09, 0.09], 0.22, 0.97, '#334155', hit)
        addPart(structures, 'reflector', [postX, chargerY, 0.1, 0.1], 0.78, 0.91, '#fbbf24', hit)
      }
      addPart(structures, 'terminal', [x, chargerY - side * 0.32, 0.16, 0.04], 1.14, 1.42, '#75c9da', hit)
      addPart(structures, 'holster', [x + 0.41, chargerY, 0.08, 0.14], 0.96, 1.29, '#263549', hit)
      if (hasVehicle) {
        for (const sign of [-1, 1]) {
          const lightX = x + sign * 0.55
          addPart(vehicles, 'headlamp', [lightX, y - side * 2.13, 0.16, 0.05], 0.65, 0.82, '#fefce8', hit)
          addPart(vehicles, 'tail_lamp', [lightX, y + side * 2.13, 0.16, 0.05], 0.72, 0.88, '#dc4444', hit)
        }
      }
    }

    if (!hasVehicle) continue
    const cabinColor = bayState === 'charging' ? '#334155' : '#64748b'
    addPart(vehicles, 'ev_body', [x, y, 0.94, 2.14], 0.31, 1.04, bodyColor, hit, true)
    addPart(vehicles, 'ev_cabin', [x, y - side * 0.12, 0.77, 1.24], 1.04, 1.56, cabinColor, hit, true)
    if (bayState === 'charging') {
      addPart(vehicles, 'ev_charge_glow', [x, y - side * 0.12, 0.18, 0.72], 1.56, 1.64, '#38bdf8', hit)
    }
  }

  // 按站坪实际宽度排一列，超出部分只计入站牌，避免车身延伸到相邻建筑。
  const shownQueue = Math.min(Math.floor((halfWidth * 2 + 0.45) / 4.7), queueVehicles)
  for (let i = 0; i < shownQueue; i += 1) {
    const itemId = 'queue-' + (i + 1)
    const x = halfWidth - 2.13 - i * 4.7
    const waitMinutes = live.waits?.[i] ?? live.waitMinutes
    details.push({ stationId: common.stationId, itemId, bayState: 'queue', queueNumber: i + 1, waitMinutes })
    const hit = { itemId, bayState: 'queue' }
    addPart(vehicles, 'ev_queue_body', [x, aisleY, 2.04, 0.86], 0.25, 1.06, '#f6b447', hit, true)
    addPart(vehicles, 'ev_queue_cabin', [x, aisleY, 1.04, 0.68], 1.06, 1.58, '#58626a', hit, true)
    addPart(vehicles, 'ev_queue_brake', [x - 2, aisleY, 0.05, 0.6], 0.75, 0.94, '#ef4444', hit)
  }
}

// 碰撞计算和实际绘制必须使用同一枪数，避免跨过单排、双排的尺寸分界。
export function proposedStationGunCount(stationConfig) {
  return Math.max(1, Math.round(Number(stationConfig?.gunCount) || 10))
}

function canShowDetail([lng, lat], bounds) {
  if (bounds === null) return true
  if (bounds.length !== 4) return false
  return lng >= bounds[0] && lat >= bounds[1] && lng <= bounds[2] && lat <= bounds[3]
}

/** 从同一时段状态生成远景站点概况和可点选的近景车位。 */
export function buildLiveChargingStations3D({
  stations = [],
  physicalStations = null,
  queueDay = null,
  serviceHours = null,
  minute = 0,
  dayType = 'weekday',
  activeHour = 9,
  selectedStationId = '',
  proposedStation = null,
  stationConfig = null,
  minSpacingM = 38,
  placements = null,
  detailBounds = null,
  cutawayStationId = '',
  focusedDetail = null,
  detailedStations = false,
  openFaultReports = [],
  bayOverridesByStation = null,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const safeMinute = Number.isFinite(minute) ? Math.floor(Math.max(0, Math.min(59, minute)) / QUEUE_STEP) * QUEUE_STEP : 0
  const hours = serviceHours ?? buildServiceHourlySeries(dayType, { stations }).hours
  const baseLoadPct = hours[safeHour]?.loadPct ?? 50
  const physical = physicalStations ?? deduplicateNearbyStationsFor3D(stations, minSpacingM)
  const points = []
  const structures = []
  const vehicles = []
  const bayLabels = []
  const details = []
  const closeupBays = []
  let focusedAllBays = []
  const summary = {
    rawInputCount: stations?.length || 0,
    stationCount: physical.length,
    physicalStationCount: physical.length,
    insidePhysicalCount: 0,
    indoorStationCount: 0,
    mergedClusterCount: 0,
    openStationCount: 0,
    totalChargingVehicles: 0,
    totalQueueVehicles: 0,
    busyCount: 0,
    congestedCount: 0,
    baseLoadPct,
    hourLabel: formatSimClock(safeHour, safeMinute),
  }

  function addStation(station, coords, live, isProposed = false) {
    const stationId = String(station.id || '')
    const placement = placements?.get(stationId)
    const indoor = !isProposed && (placement?.indoor || station.placementType === 'underground_or_indoor')
    const stateKey = isProposed ? 'proposed' : live.stateKey
    const isSelected = isProposed || Boolean(selectedStationId && stationId === String(selectedStationId))
    const cutaway = indoor && Boolean(cutawayStationId && cutawayStationId === stationId)
    const focused = focusedDetail?.stationId === stationId
    const lockedBays = isProposed ? [] : live.lockedBays ?? getStationLockedBays(station, openFaultReports)
    const stationBayOverrides = !isProposed && bayOverridesByStation ? bayOverridesByStation[stationId] : null
    const twinGuns = live.guns ?? buildMergedTwinGuns(station, {
      dayType,
      activeHour: safeHour,
      lockedBays,
      bayOverrides: stationBayOverrides,
    }).guns
    const chargingGunsCount = live.isOpen ? twinGuns.filter(g => g.state === 'charging').length : 0
    const idleGunsCount = live.isOpen ? twinGuns.filter(g => g.state === 'idle').length : 0
    const occupiedOnlyCount = live.isOpen ? twinGuns.filter(g => g.state === 'occupied').length : 0
    const faultGunsCount = twinGuns.filter(g => g.state === 'fault' || g.liveLocked).length
    const hasLiveLock = lockedBays.length > 0 || (Boolean(stationBayOverrides) && faultGunsCount > 0)
    let statusLabel = STATION_3D_STATUS_COLORS[stateKey].label
    if (live.totalGuns === 0) statusLabel = '枪数待补'
    if (lockedBays.length) statusLabel += ` · 封锁 ${lockedBays.length} 枪`
    const offlineGunsCount = live.isOpen ? twinGuns.filter(g => g.state === 'offline').length : 0
    const point = {
      type: 'Feature',
      properties: {
        stationId,
        name: station.name || '充电站',
        stateKey,
        statusLabel,
        loadPct: live.loadPct,
        occupiedGuns: chargingGunsCount,
        totalGuns: live.totalGuns,
        freeGuns: idleGunsCount,
        idleGuns: idleGunsCount,
        occupiedOnlyGuns: occupiedOnlyCount,
        faultGuns: faultGunsCount,
        offlineGuns: offlineGunsCount,
        liveLockedCount: lockedBays.length,
        liveLockedBaysText: lockedBays.map(b => b.bayCode).join(' / '),
        queueVehicles: live.queueVehicles,
        waitMinutes: live.waitMinutes ?? null,
        placementType: indoor ? 'underground_or_indoor' : 'outdoor_canopy',
        hostBuildingName: placement?.hostName || station.hostBuildingName || '',
        hostBuildingHeightM: placement?.roofHeight ?? station.hostBuildingHeightM ?? 0,
        hasHost: placement?.hasHost ?? false,
        inDistrict: placement?.inDistrict ?? false,
        offsetM: placement?.offsetM ?? 0,
        markerOnly: Boolean(placements && !placement),
        mergedPoiCount: station.mergedPoiCount || 1,
        subBrandsText: Array.isArray(station.subBrands) ? station.subBrands.join(' / ') : '',
        color: hasLiveLock ? '#dc2626' : STATION_3D_STATUS_COLORS[stateKey].primary,
        isSelected,
        isProposed,
      },
      geometry: { type: 'Point', coordinates: placement?.center || coords },
    }
    points.push(point)
    if (focused && live.totalGuns > 0) {
      focusedAllBays = Array.from({ length: live.totalGuns }, (_, bayIndex) => ({
        ...buildStationBayItem({ station, common: point.properties, live, twinGuns, bayIndex, hour: safeHour }),
        stationId,
      }))
    }
    if (live.totalGuns <= 0 || (placements && !placement)) return point
    const visible = cutaway || (!indoor && (focused || canShowDetail(placement?.center || coords, detailBounds)))
    // 街区尺度用站点标记；地库只在打开剖视时生成实体。
    if (!visible) return point
    const detailed = Boolean(placement && (detailedStations || placement.inDistrict))
    const pageCount = Math.max(1, Math.ceil(live.totalGuns / STATION_BAYS_PER_PAGE))
    const page = focused ? Math.max(0, Math.min(pageCount - 1, focusedDetail.page || 0)) : 0
    appendStationModel({
      station, point, placement, live, twinGuns, structures, vehicles, bayLabels, details, page, hour: safeHour,
      detailed,
      closeupBays: focused && detailed ? closeupBays : null,
    })
    return point
  }

  for (const station of physical) {
    const coords = readStationCoords(station)
    if (!coords) continue
    const day = queueDay?.get(String(station.id))
    const live = day
      ? stationSnapshot(day, (safeHour * 60 + safeMinute) / QUEUE_STEP)
      : evaluateStationLiveChargingState(station, { baseLoadPct, hourIndex: safeHour })
    const point = addStation(station, coords, live)
    if (station.insideBoundary !== false) summary.insidePhysicalCount += 1
    if (point.properties.placementType === 'underground_or_indoor') summary.indoorStationCount += 1
    if ((station.mergedPoiCount || 1) > 1) summary.mergedClusterCount += 1
    if (live.isOpen) summary.openStationCount += 1
    if (live.stateKey === 'congested') summary.congestedCount += 1
    if (live.stateKey === 'busy') summary.busyCount += 1
    summary.totalChargingVehicles += point.properties.occupiedGuns
    summary.totalQueueVehicles += live.queueVehicles
  }

  const proposalCoords = readStationCoords(proposedStation)
  if (proposedStation && proposalCoords) {
    const stationId = String(proposedStation.id || 'proposed_p1')
    const totalGuns = proposedStationGunCount(stationConfig)
    const occupiedGuns = Math.min(totalGuns, Math.round(totalGuns * baseLoadPct / 100))
    addStation({
      id: stationId,
      name: (proposedStation.code || 'P1') + ' · ' + (proposedStation.shortName || proposedStation.name || '拟建充电站'),
      dcGuns: stationConfig?.acDcType === 'AC' ? 0 : totalGuns,
      acGuns: stationConfig?.acDcType === 'AC' ? totalGuns : 0,
      dcGunRatedKw: stationConfig?.gunPowerKw,
      acGunRatedKw: stationConfig?.gunPowerKw,
    }, proposalCoords, {
      totalGuns, occupiedGuns, freeGuns: totalGuns - occupiedGuns, queueVehicles: 0,
      isOpen: true, stateKey: 'smooth', loadPct: baseLoadPct,
    }, true)
  }

  return {
    summary, details, closeupBays, focusedAllBays,
    stationPoints: { type: 'FeatureCollection', features: points },
    stationStructures: { type: 'FeatureCollection', features: structures },
    liveVehicles: { type: 'FeatureCollection', features: vehicles },
    bayLabels: { type: 'FeatureCollection', features: bayLabels },
  }
}

/**
 * 将新增选址的适宜性缓冲区（暖橙光幕围栏）与待建设蓝区（3D 可建台地）转化为 3D GeoJSON
 */
export function buildSiteBuffer3DGeoJSON({
  bufferZone = null,
  selectedContourRegionId = '',
  districtBuildable = null,
} = {}) {
  const bufferFillFeatures = []
  const bufferWallFeatures = []
  const buildableFeatures = []

  const center = bufferZone?.clickCoordinates || bufferZone?.coordinates
  const radiusM = Number(bufferZone?.searchRadiusM) || 0
  if (Array.isArray(center) && center.length >= 2 && radiusM > 0) {
    const lng = Number(center[0])
    const lat = Number(center[1])
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      const outerRing = makeCircleRing(lng, lat, radiusM, 72)
      const innerWallRing = makeCircleRing(lng, lat, Math.max(20, radiusM - 8), 72).reverse()

      bufferFillFeatures.push({
        type: 'Feature',
        properties: { radiusM, kind: 'buffer_aura' },
        geometry: { type: 'Polygon', coordinates: [outerRing] },
      })

      bufferWallFeatures.push({
        type: 'Feature',
        properties: { radiusM, base: 0, height: 16, kind: 'buffer_wall' },
        geometry: { type: 'Polygon', coordinates: [outerRing, innerWallRing] },
      })
    }
  }

  // 待建设区域：优先按独立地块 contourRegions（支持 ringsWgs84 与 geometry）生成带交互属性的 3D 矢车菊蓝台地，缺失时兜底 buildableGeometry
  const contourRegions = Array.isArray(bufferZone?.contourRegions) ? bufferZone.contourRegions : []
  let addedFromRegions = 0
  for (const region of contourRegions) {
    const geom = region?.geometry
      || (Array.isArray(region?.ringsWgs84) && region.ringsWgs84.length > 0
        ? { type: 'Polygon', coordinates: region.ringsWgs84 }
        : null)
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue
    const isSelected = Boolean(selectedContourRegionId && String(region.regionId) === String(selectedContourRegionId))
    buildableFeatures.push({
      type: 'Feature',
      properties: {
        regionId: String(region.regionId || ''),
        label: region.label || '待建设区',
        areaWanM2: region.areaWanM2 ?? null,
        estimatedLandPricePerM2: region.estimatedLandPricePerM2 ?? null,
        isSelected,
        base: 0,
        height: isSelected ? 4.2 : 2.2,
      },
      geometry: geom,
    })
    addedFromRegions += 1
  }

  const fallbackGeom = bufferZone?.buildableGeometry || districtBuildable?.buildableGeometry || null
  if (addedFromRegions === 0 && fallbackGeom) {
    const raw = fallbackGeom
    const rawFeatures = raw.type === 'FeatureCollection'
      ? (raw.features || [])
      : (raw.type === 'Feature' ? [raw] : [{ type: 'Feature', properties: {}, geometry: raw }])
    for (let i = 0; i < rawFeatures.length; i += 1) {
      const feat = rawFeatures[i]
      if (!feat?.geometry) continue
      buildableFeatures.push({
        type: 'Feature',
        properties: {
          regionId: `buildable_${i + 1}`,
          label: bufferZone?.buildableGeometry ? `待建设区 ${i + 1}` : `全区可建区 ${i + 1}`,
          isSelected: false,
          base: 0,
          height: 2.2,
        },
        geometry: feat.geometry,
      })
    }
  }

  return {
    bufferFill: { type: 'FeatureCollection', features: bufferFillFeatures },
    bufferWall: { type: 'FeatureCollection', features: bufferWallFeatures },
    buildableZones: { type: 'FeatureCollection', features: buildableFeatures },
  }
}
