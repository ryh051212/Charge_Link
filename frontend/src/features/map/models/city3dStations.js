import {
  buildServiceHourlySeries,
  normalizeHourIndex,
} from '../../service/models/serviceHourlyCurve.js'
import {
  estimateStationQueueMetrics,
  parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'

import { stationPadSize, STATION_BAYS_PER_PAGE } from './city3dPlacement.js'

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

// 现代新能源车清透漆面色板（在深灰站坪与浅灰背景建筑间保持极高辨识度）
const EV_BODY_COLORS = ['#ffffff', '#e0f2fe', '#dbeafe', '#ecfdf5', '#f1f5f9']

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

function makeBoxPolygon(centerLng, centerLat, cx, cy, halfW, halfD, headingRad) {
  const corners = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
    [-halfW, -halfD],
  ].map(([lx, ly]) => metersToLngLat(centerLng, centerLat, cx + lx, cy + ly, headingRad))
  return {
    type: 'Polygon',
    coordinates: [corners],
  }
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

function appendStationModel({
  station, point, placement, live, structures, vehicles, pulseBars, bayLabels, details, hour, detailed, cutaway, page,
}) {
  const common = point.properties
  const indoor = common.placementType === 'underground_or_indoor'
  const palette = STATION_3D_STATUS_COLORS[common.stateKey]
  const [lng, lat] = placement?.center || point.geometry.coordinates
  const scale = placement?.scale ?? 1
  const heightScale = indoor && !cutaway ? 1 : Math.sqrt(scale)
  const heading = placement?.headingRad ?? 0
  const { totalGuns, occupiedGuns, queueVehicles, isOpen } = live
  const { rows, columns, halfWidth, halfDepth } = stationPadSize(totalGuns)

  function box(target, part, [x, y, w, d], base, height, color, extra = {}) {
    target.push({
      type: 'Feature',
      properties: { ...common, ...extra, part, base: base * heightScale, height: height * heightScale, color },
      geometry: makeBoxPolygon(lng, lat, x * scale, y * scale, w * scale, d * scale, heading),
    })
  }

  if (indoor && !cutaway) {
    if (!placement?.hasHost && !station.hostBuildingHeightM) return
    const roof = common.hostBuildingHeightM + 0.3
    box(structures, 'indoor_roof_deck', [0, 0, 1.9, 1.35], roof, roof + 0.3, '#1e293b')
    box(structures, 'indoor_gauge_shell', [0, 0, 0.95, 0.95], roof + 0.3, roof + 4.5, '#dbe3ea')
    box(structures, 'indoor_gauge_fill', [0, -0.08, 1, 1], roof + 0.3, roof + 0.6 + live.loadPct * 0.04, palette.primary)
    return
  }

  // 城市尺度只有站区轮廓与负荷提示。车、桩和编号只在近景或主动查看时生成。
  box(structures, 'pad', [0, 0, halfWidth, halfDepth], 0, 0.24, indoor ? '#405369' : '#263548')
  box(structures, 'pad_front_trim', [0, -halfDepth + 0.22, halfWidth - 0.16, 0.14], 0.24, 0.34, palette.primary)
  const sides = rows === 2 ? [1, -1] : [1]
  if (!indoor) {
    for (const side of sides) {
      const canopyY = rows === 2 ? side * 8.67 : 3.65
      box(structures, 'canopy_roof', [0, canopyY, halfWidth - 0.24, 0.6], 3.4, 3.65, '#26364d')
      if (!detailed) continue
      box(structures, 'solar_panel', [0, canopyY, halfWidth - 0.58, 0.43], 3.65, 3.74, '#38526b')
      for (const x of [0.34 - halfWidth, halfWidth - 0.34]) {
        box(structures, 'column', [x, canopyY, 0.11, 0.16], 0.24, 3.4, '#adc1cf')
      }
    }
  }
  if (!detailed) return

  const count = Math.max(0, Math.min(STATION_BAYS_PER_PAGE, totalGuns - page * STATION_BAYS_PER_PAGE))
  const firstRowCount = Math.ceil(count / rows)
  const aisleY = rows === 2 ? 0 : -4.95
  for (let col = 0; col < columns; col += 1) {
    box(vehicles, 'aisle_mark', [(col - (columns - 1) / 2) * 2.96, aisleY, 0.57, 0.04], 0.24, 0.253, '#a0afbb')
  }
  if (!indoor) {
    const gaugeHeight = 0.55 + live.loadPct * 0.046
    const gaugeY = rows === 2 ? -8.6 : 4.62
    box(structures, 'totem_gauge_shell', [0.42 - halfWidth, gaugeY, 0.2, 0.21], 0.24, 5.4, '#e2e8f0')
    box(structures, 'totem_gauge_fill', [0.42 - halfWidth, gaugeY, 0.21, 0.25], 0.25, gaugeHeight, palette.primary)
  }
  for (let i = 0; i < count; i += 1) {
    const bayIndex = page * STATION_BAYS_PER_PAGE + i
    const row = i < firstRowCount ? 0 : 1
    const side = sides[row]
    const rowCount = row === 0 ? firstRowCount : count - firstRowCount
    const x = ((row === 0 ? i : i - firstRowCount) - (rowCount - 1) / 2) * 2.96
    const y = rows === 2 ? side * 5.45 : -0.75
    const chargerY = y + side * 2.83
    // 将各站时段占用在所有车位中均匀展开，整站计数与既有负荷模型一致。
    const charging = isOpen && Math.floor((bayIndex + 1) * occupiedGuns / totalGuns) > Math.floor(bayIndex * occupiedGuns / totalGuns)
    const bayState = charging ? 'charging' : (isOpen ? 'free' : 'closed')
    const itemId = 'bay-' + (bayIndex + 1)
    const { ratedPowerKw, gunType } = gunInfo(station, bayIndex)
    const powerColor = ratedPowerKw ? STATION_3D_POWER_BANDS.find(([upper]) => ratedPowerKw <= upper)[1] : '#94a3b8'
    const statusColor = charging ? '#34d399' : (isOpen ? '#8ecbf9' : '#94a3b8')
    const soc = charging ? computeVehicleSocFraction(common.stationId, bayIndex, hour) : null
    const item = { itemId, bayNumber: bayIndex + 1, bayState, ratedPowerKw, gunType, socPercent: soc === null ? null : Math.round(soc * 100) }
    details.push({ ...item, stationId: common.stationId })
    const hit = { itemId }
    bayLabels.push({
      type: 'Feature',
      properties: { stationId: common.stationId, itemId, label: String(bayIndex + 1).padStart(2, '0') },
      geometry: { type: 'Point', coordinates: metersToLngLat(lng, lat, x * scale, (y - side * 2.91) * scale, heading) },
    })
    box(vehicles, 'bay_outline', [x, y, 1.36, 2.52], 0.24, 0.27, statusColor, hit)
    box(vehicles, 'bay_inner', [x, y, 1.25, 2.42], 0.27, 0.3, indoor ? '#51657a' : '#405569', hit)
    box(vehicles, 'bay_power_strip', [x, y - side * 2.2, 1.24, 0.2], 0.3, 0.32, powerColor, hit)
    box(structures, 'charger_body', [x, chargerY, 0.37, 0.29], 0.24, 1.92, '#f8fafc', hit)
    box(structures, 'charger_cap', [x, chargerY, 0.38, 0.3], 1.92, 2.09, '#e15761', hit)
    box(structures, 'charger_screen', [x, chargerY - side * 0.28, 0.25, 0.045], 0.98, 1.62, '#263648', hit)
    box(structures, 'charger_status', [x, chargerY - side * 0.28, 0.22, 0.06], 1.68, 1.77, statusColor, hit)
    if (!charging) continue

    const bodyColor = EV_BODY_COLORS[(bayIndex + Math.abs(Math.round(lng * 1000))) % EV_BODY_COLORS.length]
    box(vehicles, 'ev_chassis', [x, y, 0.92, 2.12], 0.3, 0.53, '#182632', hit)
    box(vehicles, 'ev_body', [x, y, 0.96, 2.18], 0.53, 1.14, bodyColor, hit)
    box(vehicles, 'ev_cabin', [x, y - side * 0.08, 0.76, 1.16], 1.14, 1.68, '#263b50', hit)
    box(vehicles, 'ev_headlight', [x, y + side * 2.16, 0.79, 0.08], 0.85, 0.98, '#7dd3fc', hit)
    box(pulseBars, 'charge_beam', [x, y + side * 2.48, 0.1, 0.33], 0.52, 0.68, palette.glow, hit)
    box(vehicles, 'ev_soc_track', [x, y, 0.82, 0.17], 1.85, 1.96, '#0d1723', hit)
    box(pulseBars, 'ev_soc_fill', [x - (1 - soc) * 0.78, y, soc * 0.78, 0.125], 1.96, 2.02, '#34d399', hit)
  }

  // 排队车辆也允许点选，队列车型沿车道摆放。实际队列总数仍显示在站点卡片。
  const shownQueue = Math.min(columns >= 4 ? 2 : 1, queueVehicles)
  for (let i = 0; i < shownQueue; i += 1) {
    const itemId = 'queue-' + (i + 1)
    const x = (i - (shownQueue - 1) / 2) * 4.6
    details.push({ stationId: common.stationId, itemId, bayState: 'queue', queueNumber: i + 1, waitMinutes: live.waitMinutes })
    const hit = { itemId }
    box(vehicles, 'ev_queue_body', [x, aisleY, 2.08, 0.88], 0.31, 1.12, '#fde7b1', hit)
    box(vehicles, 'ev_queue_cabin', [x, aisleY, 1.06, 0.71], 1.12, 1.66, '#75472b', hit)
  }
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
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const baseLoadPct = buildServiceHourlySeries(dayType).hours[safeHour]?.loadPct ?? 50
  const physical = physicalStations ?? deduplicateNearbyStationsFor3D(stations, minSpacingM)
  const points = []
  const structures = []
  const vehicles = []
  const pulseBars = []
  const bayLabels = []
  const details = []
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
    hourLabel: String(safeHour).padStart(2, '0') + ':00',
  }

  function addStation(station, coords, live, isProposed = false) {
    const stationId = String(station.id || '')
    const placement = placements?.get(stationId)
    const indoor = !isProposed && (placement?.indoor || station.placementType === 'underground_or_indoor')
    const stateKey = isProposed ? 'proposed' : live.stateKey
    const isSelected = isProposed || Boolean(selectedStationId && stationId === String(selectedStationId))
    const cutaway = indoor && Boolean(cutawayStationId && cutawayStationId === stationId)
    const focused = focusedDetail?.stationId === stationId
    const point = {
      type: 'Feature',
      properties: {
        stationId,
        name: station.name || '充电站',
        stateKey,
        statusLabel: STATION_3D_STATUS_COLORS[stateKey].label,
        loadPct: live.loadPct,
        occupiedGuns: live.occupiedGuns,
        totalGuns: live.totalGuns,
        freeGuns: live.freeGuns,
        queueVehicles: live.queueVehicles,
        placementType: indoor ? 'underground_or_indoor' : 'outdoor_canopy',
        hostBuildingName: placement?.hostName || station.hostBuildingName || '',
        hostBuildingHeightM: placement?.roofHeight ?? station.hostBuildingHeightM ?? 0,
        hasHost: placement?.hasHost ?? false,
        mergedPoiCount: station.mergedPoiCount || 1,
        subBrandsText: Array.isArray(station.subBrands) ? station.subBrands.join(' / ') : '',
        color: STATION_3D_STATUS_COLORS[stateKey].primary,
        isSelected,
        isProposed,
      },
      geometry: { type: 'Point', coordinates: coords },
    }
    points.push(point)
    if (live.totalGuns <= 0 || (placements && !placement && !isProposed)) return point
    const detailed = cutaway || (!indoor && (focused || canShowDetail(coords, detailBounds)))
    const pageCount = Math.max(1, Math.ceil(live.totalGuns / STATION_BAYS_PER_PAGE))
    const page = focused ? Math.max(0, Math.min(pageCount - 1, focusedDetail.page || 0)) : 0
    appendStationModel({
      station, point, placement, live, structures, vehicles, pulseBars, bayLabels, details, page, detailed, cutaway, hour: safeHour,
    })
    return point
  }

  for (const station of physical) {
    const coords = readStationCoords(station)
    if (!coords) continue
    const live = evaluateStationLiveChargingState(station, { baseLoadPct, hourIndex: safeHour })
    const point = addStation(station, coords, live)
    if (station.insideBoundary !== false) summary.insidePhysicalCount += 1
    if (point.properties.placementType === 'underground_or_indoor') summary.indoorStationCount += 1
    if ((station.mergedPoiCount || 1) > 1) summary.mergedClusterCount += 1
    if (live.isOpen) summary.openStationCount += 1
    if (live.stateKey === 'congested') summary.congestedCount += 1
    if (live.stateKey === 'busy') summary.busyCount += 1
    summary.totalChargingVehicles += live.occupiedGuns
    summary.totalQueueVehicles += live.queueVehicles
  }

  const proposalCoords = readStationCoords(proposedStation)
  if (proposedStation && proposalCoords) {
    const stationId = String(proposedStation.id || 'proposed_p1')
    const totalGuns = Math.max(1, Math.round(Number(stationConfig?.gunCount) || 10))
    const occupiedGuns = Math.round(totalGuns * baseLoadPct / 100)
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
    summary, details,
    stationPoints: { type: 'FeatureCollection', features: points },
    stationStructures: { type: 'FeatureCollection', features: structures },
    liveVehicles: { type: 'FeatureCollection', features: vehicles },
    chargePulse: { type: 'FeatureCollection', features: pulseBars },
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
