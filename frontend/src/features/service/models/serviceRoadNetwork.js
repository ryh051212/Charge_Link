// 服务监控「路网运行与充电服务能力标注」纯数据模型（无 DOM 与高德地图实例副作用）：
// 1. 解析 /api/road-speeds 返回的 OSM + 政府 + 高德融合路网 GeoJSON；
// 2. 按日型 × 时段映射每条道路的高德 TTI 拥堵分级样式、行驶速度与致堵/绿波依据；
// 3. 结合 /api/station-service-annotations，为 247 座充电站提供 10 分钟有向路网可达与服务能力标注。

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

// 服务分区子图层模式：不计排队时间、支持单站泰森多边形 / 全区泰森分区 / 可重叠影响范围切换
export const SERVICE_VORONOI_MODES = [
  { key: 'single', label: '单站泰森' },
  { key: 'voronoi', label: '全区泰森' },
  { key: 'overlap', label: '可重叠范围' },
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
