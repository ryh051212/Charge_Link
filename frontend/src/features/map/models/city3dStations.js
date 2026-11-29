import {
  buildServiceHourlySeries,
  normalizeHourIndex,
} from '../../service/models/serviceHourlyCurve.js'
import {
  estimateStationQueueMetrics,
  parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'

// 全城 3D 实景沙盘充电站建筑、实时在充车辆与选址缓冲区/待建设区纯几何模型：
// 1. 严格复用 serviceHourlyCurve.js 与 serviceLiveStatus.js 的真实分时负荷与排队口径，不另造独立随机数；
// 2. 支持 S08 物理去重与地库识别字段，同时内置 <=38m 运行时防穿模聚合兜底，彻底杜绝 3D 雨棚重叠打架；
// 3. 采用「后置悬臂式光伏顶棚 + 前区全敞开充电车位」建筑设计，确保从任意 3D 俯视/斜视角度均 100% 看清：
//    - 每一辆正在充电的 3D 新能源车（底盘 / 车身 / 玻璃座舱 / 前灯带）、
//    - 连接直流桩与车头的发光充电枪线与呼吸脉冲电流光块、
//    - 悬浮于每辆在充车顶的 3D 实时充电进度条（SOC 电量柱）、
//    - 空闲车位清晰标线与候充排队车辆、
//    - 随实时负荷率按比例升降的 3D 站口能量负荷塔（远景即可一眼分辨满载/繁忙/平稳）；
// 4. 楼内/地库配套站坐落于所属建筑屋顶（>= hostBuildingHeightM），严防穿墙。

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

// 计算单座充电站在指定日型与小时下的真实实时充电占用、负荷状态与排队车辆数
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

function deterministicHeadingDeg(idText) {
  let hash = 0
  const str = String(idText || '')
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0
  }
  const presets = [0, 8, -8, 12, -12, 86]
  return presets[Math.abs(hash) % presets.length]
}

// 为单辆在充车辆生成确定性的当前电量 SOC 比例（0.35..0.92），随小时平滑推进
function computeVehicleSocFraction(stationId, bayIndex, hourIndex) {
  let hash = bayIndex * 31 + hourIndex * 17
  const str = String(stationId || '')
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 3) - hash + str.charCodeAt(i)) | 0
  }
  return 0.35 + ((Math.abs(hash) % 58) / 100)
}

// 楼内 / 地下车库配套站专属 3D 屋顶负荷能量塔 + 微缩在充车位阵（完全坐落于所属大楼屋顶之上，严防穿墙！）
function appendUndergroundStation3D({
  structures,
  vehicles,
  pulseBars,
  sharedProps,
  lng,
  lat,
  palette,
  stateKey,
  loadPct,
  totalGuns,
  occupiedGuns,
  hostBuildingHeightM,
  headingRad,
}) {
  const roofBase = Math.max(8, Number(hostBuildingHeightM) || 14) + 0.4
  const bayCount = Math.max(4, Math.min(8, totalGuns >= 16 ? 8 : (totalGuns >= 8 ? 6 : 4)))
  const occupiedBays = stateKey === 'closed'
    ? 0
    : Math.max(occupiedGuns > 0 ? 1 : 0, Math.min(bayCount, Math.round((occupiedGuns / Math.max(1, totalGuns)) * bayCount)))

  const pushStruct = (cx, cy, hw, hd, base, height, color, part) => {
    structures.push({
      type: 'Feature',
      properties: { ...sharedProps, part, base, height, color },
      geometry: makeBoxPolygon(lng, lat, cx, cy, hw, hd, headingRad),
    })
  }

  // 1. 屋顶深灰充电信息基座平台 + 状态围边
  const deckW = Math.max(5.6, bayCount * 1.15 + 2.2)
  pushStruct(0, 0, deckW / 2, 3.1, roofBase, roofBase + 0.7, '#1e293b', 'indoor_roof_deck')
  pushStruct(0, 0, deckW / 2 + 0.35, 3.45, roofBase + 0.15, roofBase + 0.55, palette.primary, 'indoor_status_rim')

  // 2. 屋顶按实时负荷率升降的 3D 负荷能量塔（背壳标尺 + 前侧彩色实时负荷柱）
  const gaugeMaxH = 7.2
  const fillH = stateKey === 'closed' ? 0.4 : Math.max(0.9, (Math.min(100, Math.max(0, loadPct)) / 100) * gaugeMaxH)
  pushStruct(0, 1.0, 0.85, 0.65, roofBase + 0.7, roofBase + 0.7 + gaugeMaxH, '#e2e8f0', 'indoor_gauge_shell')
  pushStruct(0, 0.45, 0.92, 0.48, roofBase + 0.7, roofBase + 0.7 + fillH, palette.primary, 'indoor_gauge_fill')

  // 3. 屋顶微缩实时在充车位状态阵（实心亮高柱=正在充电，扁蓝块=空闲待充）
  const slotPitch = 1.15
  for (let i = 0; i < bayCount; i += 1) {
    const sx = -((bayCount - 1) * slotPitch) / 2 + i * slotPitch
    const isOcc = i < occupiedBays
    vehicles.push({
      type: 'Feature',
      properties: {
        ...sharedProps,
        part: isOcc ? 'indoor_bay_charging' : 'indoor_bay_idle',
        base: roofBase + 0.7,
        height: isOcc ? roofBase + 2.15 : roofBase + 1.05,
        color: isOcc ? palette.glow : '#93c5fd',
      },
      geometry: makeBoxPolygon(lng, lat, sx, -1.25, 0.42, 0.82, headingRad),
    })
  }

  // 4. 能量塔顶脉冲光冠（地下有车充电时柔和呼吸）
  if (occupiedBays > 0) {
    pulseBars.push({
      type: 'Feature',
      properties: {
        ...sharedProps,
        part: 'indoor_pulse_crown',
        base: roofBase + 0.7 + fillH,
        height: roofBase + 1.65 + fillH,
        color: palette.glow,
      },
      geometry: makeBoxPolygon(lng, lat, 0, 0.45, 1.05, 0.62, headingRad),
    })
  }
}

// 为单座露天/地上充电站生成「后置悬臂雨棚 + 前区全敞开在充车辆 + 车顶 SOC 电量条 + 实时负荷塔」立体 3D 建筑
function appendSingleStation3D({
  structures,
  vehicles,
  pulseBars,
  stationId,
  stationName,
  lng,
  lat,
  stateKey,
  totalGuns,
  occupiedGuns,
  queueVehicles,
  loadPct,
  hourIndex = 9,
  placementType = 'outdoor_canopy',
  hostBuildingName = null,
  hostBuildingHeightM = null,
  mergedPoiCount = 1,
  subBrands = [],
  isProposed = false,
  isSelected = false,
  headingDeg = 0,
}) {
  const palette = STATION_3D_STATUS_COLORS[isProposed ? 'proposed' : stateKey] || STATION_3D_STATUS_COLORS.smooth
  const headingRad = (headingDeg * Math.PI) / 180
  const safeGuns = Math.max(2, totalGuns || 6)

  const sharedProps = {
    stationId,
    stationName,
    stateKey: isProposed ? 'proposed' : stateKey,
    loadPct,
    occupiedGuns,
    totalGuns: safeGuns,
    queueVehicles,
    placementType: isProposed ? 'outdoor_canopy' : placementType,
    hostBuildingName: hostBuildingName || '',
    hostBuildingHeightM: hostBuildingHeightM ?? 0,
    mergedPoiCount,
    subBrandsText: Array.isArray(subBrands) && subBrands.length > 0 ? subBrands.join(' / ') : '',
    isProposed,
    isSelected,
  }

  // 楼内 / 地下车库配套站：走屋顶状态能量塔建模，严防穿墙
  if (!isProposed && placementType === 'underground_or_indoor') {
    appendUndergroundStation3D({
      structures,
      vehicles,
      pulseBars,
      sharedProps,
      lng,
      lat,
      palette,
      stateKey,
      loadPct,
      totalGuns: safeGuns,
      occupiedGuns,
      hostBuildingHeightM,
      headingRad,
    })
    return
  }

  // 按站规模确定可视代表车位数（微型 4 / 中型 6 / 大型 8–10），每个车位宽 3.2m 让车辆轮廓清晰利落
  const bayCount = isProposed
    ? Math.max(4, Math.min(10, Math.round(safeGuns / 2) * 2))
    : (safeGuns >= 20 ? 8 : (safeGuns >= 10 ? 6 : 4))
  const occupiedBays = stateKey === 'closed'
    ? 0
    : Math.max(
      occupiedGuns > 0 ? 1 : 0,
      Math.min(bayCount, Math.round((occupiedGuns / Math.max(1, safeGuns)) * bayCount)),
    )

  const bayPitch = 3.2
  const rowSpanW = bayCount * bayPitch
  const padHalfW = rowSpanW / 2 + 2.8
  const padHalfD = isProposed ? 7.6 : 6.8

  // 【核心空间布局】后置悬臂雨棚仅覆于桩排后侧（y = +2.2m .. +4.6m），
  // 前区车位带（y = -3.4m .. +2.0m）100% 露天敞开，从任意 3D 俯斜视角完整露出每一辆在充 EV、枪线与车顶电量条！
  const canopyCenterY = 3.45
  const canopyHalfW = rowSpanW / 2 + 1.15
  const canopyHalfD = 1.25
  const chargerY = 2.65
  const carCenterY = -0.75

  const pushStruct = (cx, cy, hw, hd, base, height, color, part) => {
    structures.push({
      type: 'Feature',
      properties: { ...sharedProps, part, base, height, color },
      geometry: makeBoxPolygon(lng, lat, cx, cy, hw, hd, headingRad),
    })
  }

  // 1. 硬化站坪（深石板灰高对比地坪 + 选中/拟建外发光围框）
  if (isSelected || isProposed) {
    pushStruct(0, 0, padHalfW + 1.0, padHalfD + 1.0, 0, 0.18, palette.glow, 'selection_rim')
  }
  pushStruct(0, 0, padHalfW, padHalfD, 0, 0.3, '#273449', 'pad')
  // 站坪前沿状态引导光边条
  pushStruct(0, -padHalfD + 0.3, padHalfW - 0.3, 0.28, 0.3, 0.42, palette.primary, 'pad_front_trim')

  // 2. 后置悬臂式光伏雨棚（不遮挡前区车辆！包含钢立柱、斜翼棚顶、光伏板与实时状态灯带）
  const colXs = [-canopyHalfW + 1.0, canopyHalfW - 1.0]
  if (bayCount >= 6) colXs.push(0)
  for (const cx of colXs) {
    pushStruct(cx, canopyCenterY + 0.65, 0.32, 0.32, 0.3, 4.4, '#cbd5e1', 'column')
  }
  pushStruct(
    0,
    canopyCenterY,
    canopyHalfW,
    canopyHalfD,
    4.4,
    4.85,
    isProposed ? '#1d4ed8' : '#1e293b',
    'canopy_roof',
  )
  pushStruct(
    0,
    canopyCenterY + 0.12,
    canopyHalfW - 0.55,
    canopyHalfD - 0.35,
    4.85,
    5.05,
    isProposed ? '#3b82f6' : '#334155',
    'solar_panel',
  )
  // 悬臂前缘宽幅实时负荷 LED 状态灯带
  pushStruct(
    0,
    canopyCenterY - canopyHalfD + 0.24,
    canopyHalfW,
    0.26,
    4.46,
    5.12,
    palette.primary,
    'status_led',
  )

  // 3. 站口「3D 实时负荷能量塔」（背板为 100% 满载标尺，前柱随 loadPct 实时升降，远景即可读懂负荷！）
  const gaugeMaxH = isProposed ? 9.2 : (isSelected ? 8.8 : 7.8)
  const gaugeFillH = stateKey === 'closed'
    ? 0.45
    : Math.max(1.0, (Math.min(100, Math.max(0, loadPct)) / 100) * gaugeMaxH)
  const totemX = -padHalfW + 1.25
  const totemY = -padHalfD + 1.45
  pushStruct(totemX, totemY + 0.35, 0.62, 0.42, 0.3, 0.3 + gaugeMaxH, '#e2e8f0', 'totem_gauge_shell')
  pushStruct(totemX, totemY - 0.12, 0.72, 0.44, 0.3, 0.3 + gaugeFillH, palette.primary, 'totem_gauge_fill')
  if (occupiedBays > 0) {
    pulseBars.push({
      type: 'Feature',
      properties: {
        ...sharedProps,
        part: 'totem_pulse_cap',
        base: 0.3 + gaugeFillH,
        height: 1.05 + gaugeFillH,
        color: palette.glow,
      },
      geometry: makeBoxPolygon(lng, lat, totemX, totemY - 0.12, 0.82, 0.52, headingRad),
    })
  }

  // 4. 配电箱变（位于站坪右侧后角）
  pushStruct(padHalfW - 1.35, canopyCenterY + 0.25, 1.0, 0.9, 0.3, 2.55, '#94a3b8', 'transformer')

  // 5. 逐车位：直流超充桩 + 敞开式地面车位框 + 精细 3D 新能源车 + 发光充电枪线 + 车顶实时 SOC 电量条
  for (let i = 0; i < bayCount; i += 1) {
    const bx = -((bayCount - 1) * bayPitch) / 2 + i * bayPitch
    const isOccupied = i < occupiedBays

    // 直流超充桩机柜（白机身 + 前脸发光交互屏）
    pushStruct(bx, chargerY, 0.42, 0.3, 0.3, 2.45, '#f8fafc', 'charger_body')
    pushStruct(
      bx,
      chargerY - 0.32,
      0.34,
      0.12,
      1.15,
      2.35,
      isOccupied ? palette.primary : '#38bdf8',
      'charger_screen',
    )

    // 敞开式地面车位标线框（空闲=清新亮蓝绿可停区 / 在充=发光充电底座）
    vehicles.push({
      type: 'Feature',
      properties: {
        ...sharedProps,
        part: isOccupied ? 'bay_charging' : 'bay_idle',
        base: 0.3,
        height: 0.4,
        color: isOccupied ? palette.primary : '#93c5fd',
      },
      geometry: makeBoxPolygon(lng, lat, bx, carCenterY, 1.24, 2.5, headingRad),
    })
    if (!isOccupied) {
      // 空闲车位内芯浅色底板，形成一眼可辨的“空车位框”
      vehicles.push({
        type: 'Feature',
        properties: {
          ...sharedProps,
          part: 'bay_idle_inner',
          base: 0.4,
          height: 0.45,
          color: '#e0f2fe',
        },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY, 0.96, 2.15, headingRad),
      })
    }

    if (isOccupied) {
      const carColor = EV_BODY_COLORS[(i + Math.abs(Math.round(lng * 1000))) % EV_BODY_COLORS.length]
      const socFrac = computeVehicleSocFraction(stationId, i, hourIndex)

      // 精细 4 层 3D 新能源轿车：
      // (a) 轮胎底盘阴影层
      vehicles.push({
        type: 'Feature',
        properties: { ...sharedProps, part: 'ev_chassis', base: 0.4, height: 0.62, color: '#1e293b' },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY, 0.96, 2.18, headingRad),
      })
      // (b) 雕塑感流线车身
      vehicles.push({
        type: 'Feature',
        properties: { ...sharedProps, part: 'ev_body', base: 0.62, height: 1.38, color: carColor },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY, 0.98, 2.24, headingRad),
      })
      // (c) 全景深色玻璃座舱
      vehicles.push({
        type: 'Feature',
        properties: { ...sharedProps, part: 'ev_cabin', base: 1.38, height: 1.94, color: '#1e293b' },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY - 0.18, 0.82, 1.18, headingRad),
      })
      // (d) 贯穿式新能源前灯带（朝向充电桩侧，清晰标出车头方向）
      vehicles.push({
        type: 'Feature',
        properties: { ...sharedProps, part: 'ev_headlight', base: 0.88, height: 1.12, color: '#38bdf8' },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY + 2.22, 0.82, 0.14, headingRad),
      })

      // (e) 桩头 → 车头发光充电枪线与呼吸能量光束（粗壮清晰，俯视一目了然）
      pulseBars.push({
        type: 'Feature',
        properties: {
          ...sharedProps,
          part: 'charge_beam',
          base: 0.65,
          height: 1.48,
          color: isProposed ? '#38bdf8' : palette.glow,
        },
        geometry: makeBoxPolygon(lng, lat, bx, (chargerY + carCenterY + 2.24) / 2, 0.28, 0.56, headingRad),
      })

      // (f) 悬浮于车顶正上方的「3D 实时 SOC 充电电量条」（深色电池槽 + 按当前电量填充的发光绿/青电芯）
      const socTotalLen = 1.72
      const socFilledLen = Math.max(0.45, socTotalLen * socFrac)
      vehicles.push({
        type: 'Feature',
        properties: { ...sharedProps, part: 'ev_soc_track', base: 2.15, height: 2.48, color: '#0f172a' },
        geometry: makeBoxPolygon(lng, lat, bx, carCenterY - 0.15, 0.34, socTotalLen / 2, headingRad),
      })
      pulseBars.push({
        type: 'Feature',
        properties: {
          ...sharedProps,
          part: 'ev_soc_fill',
          base: 2.2,
          height: 2.66,
          color: isProposed ? '#38bdf8' : palette.glow,
        },
        geometry: makeBoxPolygon(
          lng,
          lat,
          bx,
          carCenterY - 0.15 - (socTotalLen - socFilledLen) / 2,
          0.38,
          socFilledLen / 2,
          headingRad,
        ),
      })
    }
  }

  // 6. 高载排队车辆：位于入口车道，配醒目琥珀色顶灯，一眼看出站点正在排队
  const queueCarCount = (!isProposed && stateKey === 'congested')
    ? Math.max(1, Math.min(2, queueVehicles || 1))
    : 0
  for (let q = 0; q < queueCarCount; q += 1) {
    const qx = -padHalfW + 4.0 + q * 5.2
    const qy = -padHalfD + 1.5
    vehicles.push({
      type: 'Feature',
      properties: { ...sharedProps, part: 'ev_queue_body', base: 0.38, height: 1.32, color: '#fef3c7' },
      geometry: makeBoxPolygon(lng, lat, qx, qy, 2.15, 0.94, headingRad),
    })
    vehicles.push({
      type: 'Feature',
      properties: { ...sharedProps, part: 'ev_queue_cabin', base: 1.32, height: 1.84, color: '#92400e' },
      geometry: makeBoxPolygon(lng, lat, qx - 0.2, qy, 1.12, 0.78, headingRad),
    })
    pulseBars.push({
      type: 'Feature',
      properties: { ...sharedProps, part: 'queue_beacon', base: 1.9, height: 2.55, color: '#f59e0b' },
      geometry: makeBoxPolygon(lng, lat, qx + 0.9, qy, 0.44, 0.44, headingRad),
    })
  }
}

/**
 * 构建全城物理去重后充电站 3D 建筑、屋顶地库灯塔、实时在充车辆、脉冲光束与点位标牌 GeoJSON
 */
export function buildLiveChargingStations3D({
  stations = [],
  dayType = 'weekday',
  activeHour = 9,
  selectedStationId = '',
  proposedStation = null,
  stationConfig = null,
  proposedHeadingDeg = 12,
  minSpacingM = 38,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const series = buildServiceHourlySeries(dayType)
  const baseLoadPct = series.hours[safeHour]?.loadPct ?? 50
  const physicalStations = deduplicateNearbyStationsFor3D(stations, minSpacingM)

  const pointFeatures = []
  const structureFeatures = []
  const vehicleFeatures = []
  const pulseFeatures = []

  let totalChargingVehicles = 0
  let totalQueueVehicles = 0
  let openStationCount = 0
  let insidePhysicalCount = 0
  let indoorStationCount = 0
  let mergedClusterCount = 0
  let congestedCount = 0
  let busyCount = 0

  for (const st of physicalStations) {
    const coords = readStationCoords(st)
    if (!coords) continue
    const [lng, lat] = coords

    if (st.insideBoundary !== false) insidePhysicalCount += 1
    if (st.placementType === 'underground_or_indoor') indoorStationCount += 1
    if ((st.mergedPoiCount || 1) > 1) mergedClusterCount += 1

    const live = evaluateStationLiveChargingState(st, { baseLoadPct, hourIndex: safeHour })
    if (live.isOpen) openStationCount += 1
    if (live.stateKey === 'congested') congestedCount += 1
    else if (live.stateKey === 'busy') busyCount += 1
    totalChargingVehicles += live.occupiedGuns
    totalQueueVehicles += live.queueVehicles

    const color = STATION_3D_STATUS_COLORS[live.stateKey]?.primary || '#10b981'
    const isSelected = Boolean(selectedStationId && String(st.id) === String(selectedStationId))

    pointFeatures.push({
      type: 'Feature',
      properties: {
        stationId: String(st.id || ''),
        name: st.name || '充电站',
        stateKey: live.stateKey,
        statusLabel: live.statusLabel,
        loadPct: live.loadPct,
        occupiedGuns: live.occupiedGuns,
        totalGuns: live.totalGuns,
        freeGuns: live.freeGuns,
        queueVehicles: live.queueVehicles,
        placementType: st.placementType || 'outdoor_canopy',
        hostBuildingName: st.hostBuildingName || '',
        hostBuildingHeightM: st.hostBuildingHeightM ?? 0,
        mergedPoiCount: st.mergedPoiCount || 1,
        subBrandsText: Array.isArray(st.subBrands) && st.subBrands.length > 0 ? st.subBrands.join(' / ') : '',
        color,
        isSelected,
        isProposed: false,
      },
      geometry: {
        type: 'Point',
        coordinates: [lng, lat],
      },
    })

    appendSingleStation3D({
      structures: structureFeatures,
      vehicles: vehicleFeatures,
      pulseBars: pulseFeatures,
      stationId: String(st.id || ''),
      stationName: st.name || '充电站',
      lng,
      lat,
      stateKey: live.stateKey,
      totalGuns: live.totalGuns || 6,
      occupiedGuns: live.occupiedGuns,
      queueVehicles: live.queueVehicles,
      loadPct: live.loadPct,
      hourIndex: safeHour,
      placementType: st.placementType || 'outdoor_canopy',
      hostBuildingName: st.hostBuildingName || null,
      hostBuildingHeightM: st.hostBuildingHeightM ?? null,
      mergedPoiCount: st.mergedPoiCount || 1,
      subBrands: st.subBrands || [],
      isProposed: false,
      isSelected,
      headingDeg: deterministicHeadingDeg(st.id || st.name),
    })
  }

  // 叠加新增选址已落点或选中的拟建充电站 3D 建筑 + 模拟实时在充车辆
  if (Array.isArray(proposedStation?.coordinates) && proposedStation.coordinates.length >= 2) {
    const [pLng, pLat] = proposedStation.coordinates.map(Number)
    if (Number.isFinite(pLng) && Number.isFinite(pLat)) {
      const pGuns = Math.max(4, Number(stationConfig?.gunCount) || 10)
      const pOccupied = Math.max(1, Math.min(pGuns, Math.round((pGuns * baseLoadPct) / 100)))
      const pName = proposedStation.shortName || proposedStation.name || '拟建充电站 P1'
      const pCode = proposedStation.code || 'P1'

      pointFeatures.push({
        type: 'Feature',
        properties: {
          stationId: String(proposedStation.id || 'proposed_p1'),
          name: `${pCode} · ${pName}`,
          stateKey: 'proposed',
          statusLabel: '拟建新站',
          loadPct: baseLoadPct,
          occupiedGuns: pOccupied,
          totalGuns: pGuns,
          freeGuns: Math.max(0, pGuns - pOccupied),
          queueVehicles: 0,
          placementType: 'outdoor_canopy',
          hostBuildingName: '',
          hostBuildingHeightM: 0,
          mergedPoiCount: 1,
          subBrandsText: '',
          color: STATION_3D_STATUS_COLORS.proposed.primary,
          isSelected: true,
          isProposed: true,
        },
        geometry: {
          type: 'Point',
          coordinates: [pLng, pLat],
        },
      })

      appendSingleStation3D({
        structures: structureFeatures,
        vehicles: vehicleFeatures,
        pulseBars: pulseFeatures,
        stationId: String(proposedStation.id || 'proposed_p1'),
        stationName: `${pCode} · ${pName}`,
        lng: pLng,
        lat: pLat,
        stateKey: 'smooth',
        totalGuns: pGuns,
        occupiedGuns: pOccupied,
        queueVehicles: 0,
        loadPct: baseLoadPct,
        hourIndex: safeHour,
        placementType: 'outdoor_canopy',
        isProposed: true,
        isSelected: true,
        headingDeg: proposedHeadingDeg,
      })
    }
  }

  return {
    summary: {
      rawInputCount: stations?.length || 0,
      stationCount: physicalStations.length,
      physicalStationCount: physicalStations.length,
      insidePhysicalCount,
      indoorStationCount,
      mergedClusterCount,
      openStationCount,
      totalChargingVehicles,
      totalQueueVehicles,
      busyCount,
      congestedCount,
      baseLoadPct,
      hourLabel: `${String(safeHour).padStart(2, '0')}:00`,
    },
    stationPoints: { type: 'FeatureCollection', features: pointFeatures },
    stationStructures: { type: 'FeatureCollection', features: structureFeatures },
    liveVehicles: { type: 'FeatureCollection', features: vehicleFeatures },
    chargePulse: { type: 'FeatureCollection', features: pulseFeatures },
  }
}

/**
 * 将新增选址的适宜性缓冲区（暖橙光幕围栏）与待建设蓝区（3D 可建台地）转化为 3D GeoJSON
 */
export function buildSiteBuffer3DGeoJSON({
  bufferZone = null,
  selectedContourRegionId = '',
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

  if (addedFromRegions === 0 && bufferZone?.buildableGeometry) {
    const raw = bufferZone.buildableGeometry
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
          label: `待建设区 ${i + 1}`,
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
