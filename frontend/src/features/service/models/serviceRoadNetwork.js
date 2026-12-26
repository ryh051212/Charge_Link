// 服务监控「路网运行与充电服务能力标注」纯数据模型（无 DOM 与高德地图实例副作用）：
// 1. 解析 /api/road-speeds 返回的 OSM + 政府 + 高德融合路网 GeoJSON；
// 2. 按日型 × 时段映射每条道路的高德 TTI 拥堵分级样式、行驶速度与致堵/绿波依据；
// 3. 结合 /api/station-service-annotations，为 247 座充电站提供 10 分钟有向路网可达与服务能力标注。

import { POI_CATEGORIES } from '../../map/models/poiLayers.js'

export const ROAD_CONGESTION_STATUS = {
  smooth: {
    key: 'smooth',
    label: '畅通',
    ttiRange: 'TTI ≤ 1.4',
    color: '#10b981',
    badgeBg: '#ecfdf5',
    badgeBorder: '#a7f3d0',
    badgeText: '#047857',
  },
  slow: {
    key: 'slow',
    label: '缓行',
    ttiRange: '1.4 < TTI ≤ 1.9',
    color: '#f59e0b',
    badgeBg: '#fffbeb',
    badgeBorder: '#fde68a',
    badgeText: '#b45309',
  },
  congested: {
    key: 'congested',
    label: '拥堵',
    ttiRange: '1.9 < TTI ≤ 3.9',
    color: '#ef4444',
    badgeBg: '#fef2f2',
    badgeBorder: '#fecaca',
    badgeText: '#b91c1c',
  },
  severe: {
    key: 'severe',
    label: '严重拥堵',
    ttiRange: 'TTI > 3.9',
    color: '#991b1b',
    badgeBg: '#fef2f2',
    badgeBorder: '#fca5a5',
    badgeText: '#7f1d1d',
  },
}

// 地图快捷栏和图层面板共用名称，说明里保留路网泰森的专业口径。
export const SERVICE_VORONOI_MODES = [
  { key: 'single', label: '单站服务区', note: '优先显示本站的路网泰森分区，也可查看本站可达范围。' },
  { key: 'voronoi', label: '全区服务分区', note: '路网泰森分区按情景车程将可达区域分配给更近的可用站。' },
]

// 10 分钟可重叠覆盖深度图例（按同时可达可用站数分层，与光滑重叠面一致）
export const OVERLAP_DEPTH_LEGEND = [
  { key: 'band_1_5', label: '1–5站', color: '#dbeafe' },
  { key: 'band_6_15', label: '6–15站', color: '#93c5fd' },
  { key: 'band_16_35', label: '16–35站', color: '#38bdf8' },
  { key: 'band_36_70', label: '36–70站', color: '#0284c7' },
  { key: 'band_71_plus', label: '71+站', color: '#0f766e' },
]

// 多站固定叠图对比的区分色板
export const PINNED_OVERLAP_COLORS = ['#0f766e', '#2563eb', '#d97706', '#7c3aed', '#db2777', '#059669']

export function pickPinnedOverlapColor(index) {
  return PINNED_OVERLAP_COLORS[Math.abs(Math.floor(Number(index) || 0)) % PINNED_OVERLAP_COLORS.length]
}

// 提取指定充电站在当前情景 10 分钟泰森与可重叠影响范围数据中的指标摘要
export function extractStationVoronoiMetrics(voronoiPayload, stationId) {
  if (!voronoiPayload || !stationId) return null
  const sid = String(stationId)
  const areaFeature = voronoiPayload.stationServiceAreas?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  ) || null
  const voronoiFeature = voronoiPayload.voronoi?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  ) || null

  if (!areaFeature && !voronoiFeature) return null
  return {
    stationId: sid,
    hasServiceArea: Boolean(areaFeature),
    serviceAreaKm2: areaFeature?.properties?.areaKm2 ?? null,
    serviceCoveragePct: areaFeature?.properties?.coverageSharePct ?? null,
    serviceAvgTravelMin: areaFeature?.properties?.avgTravelMin ?? null,
    hasVoronoiRegion: Boolean(voronoiFeature),
    voronoiAreaKm2: voronoiFeature?.properties?.areaKm2 ?? null,
    voronoiAvgTravelMin: voronoiFeature?.properties?.avgTravelMin ?? null,
    voronoiAvgOverlap: voronoiFeature?.properties?.avgOverlapCount ?? null,
  }
}

// 射线法判断 WGS84 经纬度点是否落在单个闭合环内
function pointInGeoJSONRing(lng, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 4) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i][0]
    const yi = ring[i][1]
    const xj = ring[j][0]
    const yj = ring[j][1]
    const intersects = (yi > lat) !== (yj > lat)
      && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

function computeGeometryBBox(geometry) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  const polyList = geometry?.type === 'Polygon'
    ? [geometry.coordinates]
    : (geometry?.type === 'MultiPolygon' ? geometry.coordinates : [])
  for (const rings of polyList) {
    const outer = rings?.[0]
    if (!Array.isArray(outer)) continue
    for (const pt of outer) {
      if (pt[0] < minLng) minLng = pt[0]
      if (pt[0] > maxLng) maxLng = pt[0]
      if (pt[1] < minLat) minLat = pt[1]
      if (pt[1] > maxLat) maxLat = pt[1]
    }
  }
  return { minLng, minLat, maxLng, maxLat, polyList }
}

// 判断经纬度点是否在 Polygon / MultiPolygon 内（准确排除内洞）
export function pointInGeoJSONGeometry(lng, lat, geometry, cachedBBox = null) {
  const box = cachedBBox || computeGeometryBBox(geometry)
  if (!box.polyList.length) return false
  if (lng < box.minLng || lng > box.maxLng || lat < box.minLat || lat > box.maxLat) return false

  for (const rings of box.polyList) {
    if (!pointInGeoJSONRing(lng, lat, rings[0])) continue
    let inHole = false
    for (let i = 1; i < rings.length; i += 1) {
      if (pointInGeoJSONRing(lng, lat, rings[i])) {
        inHole = true
        break
      }
    }
    if (!inHole) return true
  }
  return false
}

// 为「单站泰森」首次加载挑选最靠近魏都中心、形态清晰的一座可用充电站作为默认展示目标
export function pickDefaultSingleVoronoiStationId(voronoiPayload, centerLngLat = [113.828, 34.035]) {
  const features = voronoiPayload?.voronoi?.features
  if (!Array.isArray(features) || features.length === 0) return ''
  const [cLng, cLat] = centerLngLat
  let bestId = ''
  let bestDistSq = Infinity

  for (const feat of features) {
    const props = feat?.properties
    const sid = String(props?.stationId || '')
    if (!sid) continue
    if (Number(props?.areaKm2 || 0) < 0.25) continue
    const dx = Number(props.stationLng) - cLng
    const dy = Number(props.stationLat) - cLat
    const dSq = dx * dx + dy * dy
    if (dSq < bestDistSq) {
      bestDistSq = dSq
      bestId = sid
    }
  }
  return bestId || String(features[0]?.properties?.stationId || '')
}

// 按充电站建立「本站泰森多边形（无独立泰森格时回退 10 分钟服务面）→ 内部 5 类 POI 点位」空间索引
export function indexPoisByVoronoiStation(voronoiPayload, poisGeoJSON) {
  const index = new Map()
  const pois = Array.isArray(poisGeoJSON?.features) ? poisGeoJSON.features : []
  if (!voronoiPayload) return index

  const voronoiById = new Map()
  for (const feat of voronoiPayload.voronoi?.features || []) {
    const sid = String(feat?.properties?.stationId || '')
    if (sid) voronoiById.set(sid, feat)
  }

  const areaById = new Map()
  for (const feat of voronoiPayload.stationServiceAreas?.features || []) {
    const sid = String(feat?.properties?.stationId || '')
    if (sid) areaById.set(sid, feat)
  }

  const stationIds = new Set([...voronoiById.keys(), ...areaById.keys()])
  const preparedPois = []
  for (const poi of pois) {
    const coords = poi?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    preparedPois.push({ feature: poi, lng: coords[0], lat: coords[1] })
  }

  for (const sid of stationIds) {
    const voronoiFeat = voronoiById.get(sid) || null
    const areaFeat = areaById.get(sid) || null
    const targetFeat = voronoiFeat || areaFeat
    const scope = voronoiFeat ? 'voronoi' : 'serviceArea'
    if (!targetFeat?.geometry) {
      index.set(sid, { scope, count: 0, poiFeatures: [] })
      continue
    }
    const bbox = computeGeometryBBox(targetFeat.geometry)
    const matched = []
    for (let i = 0; i < preparedPois.length; i += 1) {
      const p = preparedPois[i]
      if (pointInGeoJSONGeometry(p.lng, p.lat, targetFeat.geometry, bbox)) {
        matched.push(p.feature)
      }
    }
    index.set(sid, { scope, count: matched.length, poiFeatures: matched })
  }

  return index
}

// 过滤并精炼单个 POI 名称作为泰森区内「代表区域/地标」展示（去除过长括号尾缀并优先挑选社区/商圈/公服地标）
const LANDMARK_PRIORITY_PATTERN = /(小区|花园|家园|社区|广场|大厦|中心|医院|学校|小学|中学|学院|公园|商场|市场|万达|政府|局|站)/

function normalizePlaceLabel(rawName) {
  const safe = String(rawName || '').trim()
  if (!safe) return ''
  // 去掉括号里的门牌/分店冗余尾缀，保留核心地标名
  const stripped = safe.replace(/\([^()]{1,20}\)$/, '').replace(/（[^（）]{1,20}）$/, '').trim()
  const label = stripped.length >= 2 ? stripped : safe
  return label.length > 12 ? `${label.slice(0, 12)}…` : label
}

// 计算单座充电站的 10 分钟泰森多边形完整信息分析：
// 1. 泰森主区面积、占研究区比例、10 分钟总覆盖面积、平均/最远车程（均取真实 S07 字段，缺失保持 null）；
// 2. 统计真实落入该泰森多边形内的五类功能区域（住宅/商业/办公/休闲/公服）数量与占比，并提取代表性地标区域名称。
export function buildStationVoronoiAnalysis({
  voronoiPayload,
  poisGeoJSON,
  station,
} = {}) {
  if (!station) return null
  const sid = String(station.id || '')
  if (!sid) return null

  const rawBoundaryArea = Number(voronoiPayload?.metadata?.totalBoundaryAreaKm2)
  const totalBoundaryAreaKm2 = Number.isFinite(rawBoundaryArea) && rawBoundaryArea > 0 ? rawBoundaryArea : null
  const vorFeat = voronoiPayload?.voronoi?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  ) || null
  const areaFeat = voronoiPayload?.stationServiceAreas?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  ) || null

  const hasVoronoiRegion = Boolean(vorFeat?.geometry)
  const hasServiceArea = Boolean(areaFeat?.geometry)

  if (!hasVoronoiRegion && !hasServiceArea) {
    return {
      stationId: sid,
      stationName: station.name || '未命名充电站',
      statusKey: station.statusKey || 'review',
      statusLabel: station.statusLabel || '待核查',
      statusReason: station.statusReason || '暂未划定 10 分钟泰森服务区',
      scope: 'none',
      hasVoronoiRegion: false,
      hasServiceArea: false,
      voronoiAreaKm2: null,
      voronoiSharePct: null,
      serviceAreaKm2: null,
      serviceCoveragePct: null,
      avgTravelMin: null,
      maxTravelMin: null,
      poiTotalCount: 0,
      dominantZoneLabel: null,
      functionalZones: [],
      samplePlaces: [],
    }
  }

  const targetFeat = vorFeat || areaFeat
  const scope = hasVoronoiRegion ? 'voronoi' : 'serviceArea'
  const voronoiAreaKm2 = hasVoronoiRegion ? (vorFeat.properties?.areaKm2 ?? null) : null
  const voronoiSharePct = voronoiAreaKm2 != null && totalBoundaryAreaKm2 > 0
    ? Number(((voronoiAreaKm2 / totalBoundaryAreaKm2) * 100).toFixed(1))
    : null
  const serviceAreaKm2 = hasServiceArea ? (areaFeat.properties?.areaKm2 ?? null) : null
  const serviceCoveragePct = hasServiceArea ? (areaFeat.properties?.coverageSharePct ?? null) : null
  const avgTravelMin = hasVoronoiRegion
    ? (vorFeat.properties?.avgTravelMin ?? null)
    : (areaFeat.properties?.avgTravelMin ?? null)
  const maxTravelMin = hasVoronoiRegion
    ? (vorFeat.properties?.maxTravelMin ?? null)
    : (areaFeat.properties?.maxTravelMin ?? null)

  // 统计真实落入该泰森区（或回退 10 分钟服务面）的五类功能 POI 与代表地点
  const countsByCategory = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, 0]))
  const placesByCategory = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, []]))
  const pois = Array.isArray(poisGeoJSON?.features) ? poisGeoJSON.features : []
  const bbox = computeGeometryBBox(targetFeat.geometry)

  let poiTotalCount = 0
  for (let i = 0; i < pois.length; i += 1) {
    const poi = pois[i]
    const coords = poi?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    if (!pointInGeoJSONGeometry(coords[0], coords[1], targetFeat.geometry, bbox)) continue
    poiTotalCount += 1
    const catId = typeof poi?.properties?.category === 'string' ? poi.properties.category : ''
    if (Object.hasOwn(countsByCategory, catId)) {
      countsByCategory[catId] += 1
      const name = String(poi?.properties?.name || '').trim()
      if (name) placesByCategory[catId].push(name)
    }
  }

  const functionalZones = POI_CATEGORIES
    .map(cat => {
      const count = countsByCategory[cat.id] ?? 0
      const sharePct = poiTotalCount > 0 ? Number(((count / poiTotalCount) * 100).toFixed(1)) : 0
      return {
        id: cat.id,
        label: cat.label,
        color: cat.color,
        count,
        sharePct,
      }
    })
    .filter(item => item.count > 0)
    .sort((a, b) => b.count - a.count)

  // 按功能区占比均衡挑选最多 5 个不重复的代表区域/地标名，优先包含小区/商圈/医院/学校等地标
  const samplePlaces = []
  const seenLabels = new Set()
  for (const zone of functionalZones) {
    const rawList = placesByCategory[zone.id] || []
    const prioritized = [...rawList].sort((a, b) => {
      const scoreA = LANDMARK_PRIORITY_PATTERN.test(a) ? 1 : 0
      const scoreB = LANDMARK_PRIORITY_PATTERN.test(b) ? 1 : 0
      if (scoreB !== scoreA) return scoreB - scoreA
      return a.length - b.length
    })
    for (const rawName of prioritized) {
      const label = normalizePlaceLabel(rawName)
      if (!label || seenLabels.has(label)) continue
      seenLabels.add(label)
      samplePlaces.push({
        name: label,
        fullName: rawName,
        categoryId: zone.id,
        categoryLabel: zone.label,
        color: zone.color,
      })
      if (samplePlaces.length >= 5) break
    }
    if (samplePlaces.length >= 5) break
  }

  const dominantZoneLabel = functionalZones.length > 0
    ? `${functionalZones[0].label}主导`
    : '无功能 POI'

  return {
    stationId: sid,
    stationName: station.name || '未命名充电站',
    statusKey: station.statusKey || 'available',
    statusLabel: station.statusLabel || '公开可用（情景）',
    statusReason: station.statusReason || '',
    scope,
    hasVoronoiRegion,
    hasServiceArea,
    voronoiAreaKm2,
    voronoiSharePct,
    serviceAreaKm2,
    serviceCoveragePct,
    avgTravelMin,
    maxTravelMin,
    poiTotalCount,
    dominantZoneLabel,
    functionalZones,
    samplePlaces,
  }
}

// 判定服务监控模式下某座充电站自身点位是否可见（同时支持状态分组显隐与单站单独显隐）
export function isServiceStationMarkerVisible(
  stationId,
  statusKey,
  { visibleStatusKeys = null, hiddenStationIds = null } = {},
) {
  if (visibleStatusKeys && !visibleStatusKeys.includes(statusKey)) return false
  if (hiddenStationIds && hiddenStationIds.includes(String(stationId || ''))) return false
  return true
}

export const SERVICE_CAPABILITY_GROUPS = [
  {
    key: 'strong_smooth',
    label: '强供给 · 畅通',
    color: '#047857',
    bg: '#ecfdf5',
    border: '#a7f3d0',
  },
  {
    key: 'strong_congested',
    label: '强供给 · 易堵受限',
    color: '#b45309',
    bg: '#fffbeb',
    border: '#fde68a',
  },
  {
    key: 'moderate_accessible',
    label: '常规 · 可达平稳',
    color: '#0369a1',
    bg: '#f0f9ff',
    border: '#bae6fd',
  },
  {
    key: 'moderate_congested',
    label: '常规 · 拥堵承压',
    color: '#c2410c',
    bg: '#fff7ed',
    border: '#fed7aa',
  },
  {
    key: 'constrained_supply',
    label: '供给偏少',
    color: '#475569',
    bg: '#f8fafc',
    border: '#cbd5e1',
  },
  {
    key: 'unavailable',
    label: '非公开 / 暂停',
    color: '#b91c1c',
    bg: '#fef2f2',
    border: '#fecaca',
  },
  {
    key: 'outside_boundary',
    label: '区外 / 待核查',
    color: '#92400e',
    bg: '#fffbeb',
    border: '#fde68a',
  },
]

const VALID_DAY_TYPES = new Set(['weekday', 'weekend'])
const VALID_PERIODS = new Set(['early_morning', 'morning', 'afternoon', 'night'])

export function buildRoadScenarioKey(dayType = 'weekday', timePeriod = 'morning') {
  const safeDay = VALID_DAY_TYPES.has(dayType) ? dayType : 'weekday'
  const safePeriod = VALID_PERIODS.has(timePeriod) ? timePeriod : 'morning'
  return `${safeDay}_${safePeriod}`
}

export function getCongestionStatusMeta(statusKey) {
  return ROAD_CONGESTION_STATUS[statusKey] || ROAD_CONGESTION_STATUS.smooth
}

function resolveRoadStrokeStyle(tier, statusKey) {
  const isBottleneck = statusKey === 'congested' || statusKey === 'severe'
  const isSlow = statusKey === 'slow'
  if (tier === 'express') {
    return { strokeWeight: isBottleneck ? 4.4 : 3.2, strokeOpacity: isBottleneck ? 0.92 : 0.72 }
  }
  if (tier === 'arterial') {
    return { strokeWeight: isBottleneck ? 4.2 : (isSlow ? 3.4 : 2.8), strokeOpacity: isBottleneck ? 0.94 : 0.80 }
  }
  if (tier === 'secondary') {
    return { strokeWeight: isBottleneck ? 3.5 : 2.3, strokeOpacity: isBottleneck ? 0.90 : 0.72 }
  }
  return { strokeWeight: isBottleneck ? 2.6 : 1.5, strokeOpacity: isBottleneck ? 0.84 : 0.48 }
}

// 提取单条道路在指定日型与时段下的速度、TTI 与渲染样式
export function extractRoadFeatureScenarioView(feature, dayType = 'weekday', timePeriod = 'morning') {
  const props = feature?.properties || {}
  const scenarioKey = buildRoadScenarioKey(dayType, timePeriod)
  const sc = props.scenarios?.[scenarioKey] || null
  if (!sc) return null

  const statusMeta = getCongestionStatusMeta(sc.statusKey)
  const stroke = resolveRoadStrokeStyle(props.tier, sc.statusKey)

  return {
    osmId: String(props.osmId || ''),
    name: props.name || `${props.highwayLabel || '道路'}（未命名路段）`,
    hasRealName: Boolean(props.name),
    highway: props.highway || '',
    highwayLabel: props.highwayLabel || props.highway || '道路',
    tier: props.tier || 'local',
    direction: props.direction || 'both',
    lanes: props.lanes ?? null,
    osmMaxspeedKmh: props.osmMaxspeedKmh ?? null,
    freeFlowKmh: props.freeFlowKmh ?? null,
    speedBasis: props.speedBasis || '',
    lengthM: props.lengthM ?? null,
    intersectsStudyArea: Boolean(props.intersectsStudyArea),
    govTags: Array.isArray(props.govTags) ? props.govTags : [],
    amapCounts: props.amapCounts || null,
    scenarioKey,
    speedKmh: sc.speedKmh,
    tti: sc.tti,
    statusKey: statusMeta.key,
    statusLabel: statusMeta.label,
    statusColor: statusMeta.color,
    badgeBg: statusMeta.badgeBg,
    badgeBorder: statusMeta.badgeBorder,
    badgeText: statusMeta.badgeText,
    reasons: Array.isArray(sc.reasons) ? sc.reasons : [],
    strokeWeight: stroke.strokeWeight,
    strokeOpacity: stroke.strokeOpacity,
  }
}

// 查询单座充电站在指定日型 × 时段下的路网服务能力标注
export function resolveStationRoadAnnotation(stationId, stationAnnotations, dayType = 'weekday', timePeriod = 'morning') {
  if (!stationId || !stationAnnotations?.stations) return null
  const record = stationAnnotations.stations[String(stationId)]
  if (!record) return null
  const scenarioKey = buildRoadScenarioKey(dayType, timePeriod)
  const sc = record.byScenario?.[scenarioKey] || null
  if (!sc) return null

  const statusMeta = getCongestionStatusMeta(sc.nearbyStatusKey)
  return {
    stationId: record.stationId,
    snapStatus: record.snapStatus,
    snapDistanceM: record.snapDistanceM,
    snappedRoadName: record.snappedRoadName || null,
    snappedHighwayLabel: record.snappedHighwayLabel || null,
    snappedGovTags: Array.isArray(record.snappedGovTags) ? record.snappedGovTags : [],
    scenarioKey,
    nearbyAvgSpeedKmh: sc.nearbyAvgSpeedKmh ?? null,
    nearbyAvgTti: sc.nearbyAvgTti ?? null,
    nearbyStatusKey: sc.nearbyStatusKey || 'unknown',
    nearbyStatusLabel: sc.nearbyStatusLabel || '未知',
    nearbyStatusColor: statusMeta.color,
    nearbyBadgeBg: statusMeta.badgeBg,
    nearbyBadgeBorder: statusMeta.badgeBorder,
    nearbyBadgeText: statusMeta.badgeText,
    nearbyCongestedSharePct: sc.nearbyCongestedSharePct ?? null,
    reachable10MinRoadKm: sc.reachable10MinRoadKm ?? null,
    reachable10MinPoiCount: sc.reachable10MinPoiCount ?? null,
    peakShrinkPct: sc.peakShrinkPct ?? null,
    serviceCapabilityTier: sc.serviceCapabilityTier || 'review_required',
    serviceCapabilityLabel: sc.serviceCapabilityLabel || '待核查',
    serviceCapabilityTone: sc.serviceCapabilityTone || 'review',
    serviceCapabilitySummary: sc.serviceCapabilitySummary || '',
  }
}

// 汇总当前情景的全区路网运行态势、拥堵瓶颈路与 247 座充电站服务能力分布
export function buildDistrictRoadCapabilitySummary(stationAnnotations, dayType = 'weekday', timePeriod = 'morning') {
  const scenarioKey = buildRoadScenarioKey(dayType, timePeriod)
  const raw = stationAnnotations?.districtSummaryByScenario?.[scenarioKey] || null
  if (!raw) {
    return {
      loaded: false,
      scenarioKey,
      label: '',
      studyRoadCount: 0,
      avgSpeedKmh: null,
      avgTti: null,
      statusCounts: { smooth: 0, slow: 0, congested: 0, severe: 0 },
      topBottlenecks: [],
      capabilityItems: [],
      constrainedStationCount: 0,
      smoothServiceStationCount: 0,
    }
  }

  const counts = raw.capabilityCounts || {}
  const capabilityItems = SERVICE_CAPABILITY_GROUPS.map(group => {
    let count = counts[group.key] || 0
    if (group.key === 'outside_boundary') {
      count += counts.review_required || 0
    }
    return {
      ...group,
      count,
    }
  })

  const constrainedStationCount = (counts.strong_congested || 0) + (counts.moderate_congested || 0)
  const smoothServiceStationCount = (counts.strong_smooth || 0) + (counts.moderate_accessible || 0)

  return {
    loaded: true,
    scenarioKey,
    label: raw.label || scenarioKey,
    studyRoadCount: raw.studyRoadCount || 0,
    avgSpeedKmh: raw.avgSpeedKmh ?? null,
    avgTti: raw.avgTti ?? null,
    statusCounts: {
      smooth: raw.statusCounts?.smooth || 0,
      slow: raw.statusCounts?.slow || 0,
      congested: raw.statusCounts?.congested || 0,
      severe: raw.statusCounts?.severe || 0,
    },
    topBottlenecks: Array.isArray(raw.topBottlenecks) ? raw.topBottlenecks : [],
    capabilityItems,
    constrainedStationCount,
    smoothServiceStationCount,
    hexCoverage: raw.hexCoverage || null,
  }
}

// 泰森服务区承载压力着色档位（与服务负荷率 75% / 85% / 100% 预警口径严格一致，单真源复用）
export const VORONOI_LOAD_TIERS = [
  { key: 'normal', label: '宽裕 <75%', color: '#a7f3d0', stroke: '#059669' },
  { key: 'caution', label: '偏紧 75–85%', color: '#fde68a', stroke: '#d97706' },
  { key: 'warning', label: '警戒 85–100%', color: '#fdba74', stroke: '#ea580c' },
  { key: 'overload', label: '超载 >100%', color: '#fca5a5', stroke: '#dc2626' },
  { key: 'unknown', label: '待核', color: '#e2e8f0', stroke: '#64748b' },
]

/**
 * 将单站 6h 负荷率与运行影响等级映射为泰森分区样式。
 * 无路网矩阵（hasNetworkSource=false）或 loadPct 缺失时返回中性「待核」，严禁把缺失当宽裕或零。
 */
export function resolveVoronoiLoadStyle({
  loadPct = null,
  serviceLevel = null,
  hasNetworkSource = false,
  isSingle = false,
} = {}) {
  const isOutage = serviceLevel === 'outage'
  const isDegraded = serviceLevel === 'degraded'
  if (isOutage) {
    return {
      tier: 'outage',
      label: '停摆',
      fillColor: '#fca5a5',
      fillOpacity: isSingle ? 0.48 : 0.52,
      strokeColor: '#dc2626',
      strokeWeight: isSingle ? 2.6 : 2.2,
      strokeOpacity: 0.96,
      strokeStyle: 'dashed',
      zIndex: isSingle ? 26 : 24,
    }
  }

  const validLoad = hasNetworkSource && typeof loadPct === 'number' && Number.isFinite(loadPct)
  if (!validLoad) {
    if (isDegraded) {
      return {
        tier: 'degraded',
        label: '降级待核',
        fillColor: '#fde68a',
        fillOpacity: isSingle ? 0.44 : 0.48,
        strokeColor: '#d97706',
        strokeWeight: isSingle ? 2.5 : 1.9,
        strokeOpacity: 0.94,
        strokeStyle: 'dashed',
        zIndex: isSingle ? 24 : 21,
      }
    }
    return {
      tier: 'unknown',
      label: '待核',
      fillColor: '#e2e8f0',
      fillOpacity: isSingle ? 0.36 : 0.32,
      strokeColor: '#64748b',
      strokeWeight: isSingle ? 2.0 : 1.1,
      strokeOpacity: isSingle ? 0.88 : 0.65,
      strokeStyle: 'dashed',
      zIndex: isSingle ? 22 : 16,
    }
  }

  let tier = 'normal'
  let label = '宽裕'
  let fillColor = '#a7f3d0'
  let strokeColor = '#059669'
  let baseOpacity = 0.38
  let baseWeight = 1.2
  let baseZIndex = 18

  if (loadPct > 100) {
    tier = 'overload'
    label = '超载'
    fillColor = '#fca5a5'
    strokeColor = '#dc2626'
    baseOpacity = 0.50
    baseWeight = 1.6
    baseZIndex = 22
  } else if (loadPct >= 85) {
    tier = 'warning'
    label = '警戒'
    fillColor = '#fdba74'
    strokeColor = '#ea580c'
    baseOpacity = 0.48
    baseWeight = 1.45
    baseZIndex = 20
  } else if (loadPct >= 75) {
    tier = 'caution'
    label = '偏紧'
    fillColor = '#fde68a'
    strokeColor = '#d97706'
    baseOpacity = 0.44
    baseWeight = 1.35
    baseZIndex = 19
  }

  return {
    tier,
    label,
    fillColor,
    fillOpacity: isSingle ? Math.min(0.56, baseOpacity + 0.08) : baseOpacity,
    strokeColor: isDegraded ? '#d97706' : strokeColor,
    strokeWeight: isSingle ? Math.max(2.2, baseWeight + 0.7) : (isDegraded ? Math.max(1.9, baseWeight) : baseWeight),
    strokeOpacity: isSingle || isDegraded ? 0.94 : 0.78,
    strokeStyle: isDegraded ? 'dashed' : 'solid',
    zIndex: isSingle ? 24 : (isDegraded ? Math.max(21, baseZIndex) : baseZIndex),
  }
}
