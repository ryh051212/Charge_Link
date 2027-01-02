// 服务监控地图纯数据模型（无 DOM 与 AMap 副作用）：
// 1. 依据 /api/stations（S04 情景补全集）的真实字段对站点进行供给可用性分类，不编造假负荷或假排队时长；
// 2. 结合 /api/station-service-annotations 为站点挂载分时路网速度、10 分钟可达范围与服务能力标注；
// 3. 严格区分缺失值 null 与已知零值 0，并保留「区外备选」「待核」「暂停/非公开」边界。

import { resolveStationRoadAnnotation } from './serviceRoadNetwork.js'

// 服务监控地图主视图模式（方案 3C：仅保留单站服务区与网格保障，道路耗时下沉为独立图层开关）
export const SERVICE_MAP_MODES = [
  { key: 'partition', label: '单站服务区' },
  { key: 'grid_coverage', label: '网格保障' },
]

// 站点供给状态分类色标与图例定义
export const SERVICE_STATION_STATUS = {
  available: {
    key: 'available',
    label: '公开可用（情景）',
    color: '#2563eb',
    badgeBg: '#eff6ff',
    badgeBorder: '#bfdbfe',
    badgeText: '#1d4ed8',
  },
  unavailable: {
    key: 'unavailable',
    label: '暂停 / 非公开',
    color: '#dc2626',
    badgeBg: '#fef2f2',
    badgeBorder: '#fecaca',
    badgeText: '#b91c1c',
  },
  review: {
    key: 'review',
    label: '区外 / 待核查',
    color: '#d97706',
    badgeBg: '#fff7ed',
    badgeBorder: '#fed7aa',
    badgeText: '#b45309',
  },
}

function toFiniteOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

// 判定单个 GeoJSON 站点要素的供给状态分类（优先识别区外、明确不可用与关键词待核）
export function classifyServiceStation(feature) {
  const props = feature?.properties || {}
  const insideBoundary = props.inside_boundary !== false
  const reviewFlags = Array.isArray(props.scope_review_flags) ? props.scope_review_flags.filter(Boolean) : []

  if (!insideBoundary) {
    return {
      ...SERVICE_STATION_STATUS.review,
      reason: '位于魏都区研究边界外（周边缓冲站点）',
    }
  }

  if (props.public_access === false) {
    return {
      ...SERVICE_STATION_STATUS.unavailable,
      reason: props.access_policy || '暂停开放或不对外开放',
    }
  }

  if (reviewFlags.length > 0) {
    return {
      ...SERVICE_STATION_STATUS.review,
      reason: `含范围待核标记：${reviewFlags.join('、')}`,
    }
  }

  if (props.public_access === true) {
    return {
      ...SERVICE_STATION_STATUS.available,
      reason: props.access_policy || '情景公开可用',
    }
  }

  return {
    ...SERVICE_STATION_STATUS.review,
    reason: '开放状态未知，未默认认定公开运营',
  }
}

// 提取单座充电站用于服务监控地图标记与详情浮窗的结构化信息（缺失保持 null）
export function extractServiceStationDetail(feature, timePeriod = 'morning', options = {}) {
  const coords = feature?.geometry?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  const lng = toFiniteOrNull(coords[0])
  const lat = toFiniteOrNull(coords[1])
  if (lng == null || lat == null) return null

  const props = feature?.properties || {}
  const status = classifyServiceStation(feature)
  const reviewFlags = Array.isArray(props.scope_review_flags) ? props.scope_review_flags.filter(Boolean) : []
  const priceMap = props.total_price_by_period && typeof props.total_price_by_period === 'object'
    ? props.total_price_by_period
    : null
  const currentPeriodPrice = priceMap ? toFiniteOrNull(priceMap[timePeriod]) : null
  const stationId = String(props.id || props.source_id || `${lng.toFixed(5)},${lat.toFixed(5)}`)
  const roadAnnotation = resolveStationRoadAnnotation(
    stationId,
    options?.stationRoadAnnotations || null,
    options?.dayType || 'weekday',
    timePeriod,
  )

  return {
    id: stationId,
    name: props.name || '未命名充电站',
    address: props.address || null,
    lng,
    lat,
    insideBoundary: props.inside_boundary !== false,
    publicAccess: typeof props.public_access === 'boolean' ? props.public_access : null,
    accessPolicy: props.access_policy || null,
    scopeReviewFlags: reviewFlags,
    statusKey: status.key,
    statusLabel: status.label,
    statusColor: status.color,
    statusBadgeBg: status.badgeBg,
    statusBadgeBorder: status.badgeBorder,
    statusBadgeText: status.badgeText,
    statusReason: status.reason,
    chargeType: props.charge_type || null,
    acDcType: props.ac_dc_type || null,
    gunCount: toFiniteOrNull(props.gun_count),
    dcGuns: toFiniteOrNull(props.dc_guns),
    acGuns: toFiniteOrNull(props.ac_guns),
    effectiveGuns: toFiniteOrNull(props.effective_guns),
    dcGunRatedKw: toFiniteOrNull(props.dc_gun_rated_kw),
    acGunRatedKw: toFiniteOrNull(props.ac_gun_rated_kw),
    maxGunPowerKw: toFiniteOrNull(props.max_gun_power_kw),
    simultaneousFactor: toFiniteOrNull(props.simultaneous_factor),
    installedPowerKw: toFiniteOrNull(props.installed_power_kw),
    siteCapacityLimitKw: toFiniteOrNull(props.site_capacity_limit_kw),
    openingHours: props.opening_hours || null,
    dailyOpenHours: toFiniteOrNull(props.daily_open_hours),
    availabilityRate: toFiniteOrNull(props.availability_rate),
    serviceFee: toFiniteOrNull(props.service_fee_cny_kwh),
    currentPeriodPrice,
    totalPriceByPeriod: priceMap,
    parkingFeePerHour: toFiniteOrNull(props.parking_fee_cny_per_hour),
    freeParkingMinutes: toFiniteOrNull(props.free_parking_minutes),
    isSimulated: Boolean(props.is_simulated),
    simulatedFields: Array.isArray(props.simulated_fields) ? props.simulated_fields : null,
    dataNature: props.data_nature || null,
    placementType: props.placement_type || null,
    hostBuildingName: props.host_building_name || null,
    hostBuildingHeightM: toFiniteOrNull(props.host_building_height_m),
    mergedPoiCount: toFiniteOrNull(props.merged_poi_count),
    mergedPoiNames: Array.isArray(props.merged_poi_names) ? props.merged_poi_names : null,
    subBrands: Array.isArray(props.sub_brands) ? props.sub_brands : null,
    mergeReason: props.merge_reason || null,
    roadAnnotation,
  }
}

// 汇总整份充电站 GeoJSON 的服务供给分布与结构化列表
export function summarizeServiceStations(geojson, timePeriod = 'morning', options = {}) {
  const features = Array.isArray(geojson?.features) ? geojson.features : []
  const stations = []
  const counts = {
    total: 0,
    available: 0,
    unavailable: 0,
    review: 0,
    insideBoundary: 0,
    outsideBoundary: 0,
  }

  for (const feature of features) {
    const detail = extractServiceStationDetail(feature, timePeriod, options)
    if (!detail) continue
    stations.push(detail)
    counts.total += 1
    counts[detail.statusKey] += 1
    if (detail.insideBoundary) counts.insideBoundary += 1
    else counts.outsideBoundary += 1
  }

  return { stations, counts }
}

// 按站名、地址或编号搜索站点建议（最多返回 limit 条）
export function searchServiceStations(stations, query, limit = 5) {
  const list = Array.isArray(stations) ? stations : []
  const keyword = String(query || '').trim().toLowerCase()
  if (!keyword) return []

  const matched = []
  for (const station of list) {
    const haystack = `${station.name} ${station.address || ''} ${station.id}`.toLowerCase()
    if (haystack.includes(keyword)) {
      matched.push(station)
      if (matched.length >= limit) break
    }
  }
  return matched
}

// 从 GeoJSON Polygon / MultiPolygon 提取可供 AMap.Polygon 使用的环路径列表
export function extractGeoJSONPolygonPaths(geojson) {
  const paths = []
  const features = geojson?.type === 'FeatureCollection' ? geojson.features : [geojson]
  for (const feature of features) {
    const geom = feature?.geometry || feature
    if (!geom) continue
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      paths.push(geom.coordinates)
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const polyCoords of geom.coordinates) {
        paths.push(polyCoords)
      }
    }
  }
  return paths
}

function clampValue(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

// 计算「站点条件」浮窗四边到地图选中站点像素坐标的贝塞尔虚线电话线（电线）路径：
// - 若目标点缺失、超出画布可视范围或刚好被浮窗本体遮住，返回 { visible: false }；
// - 否则按浮窗中心指向站点像素点的方向自动选择最近侧边引出平滑三次贝塞尔曲线。
export function computePopoverWireLayout({
  cardRect,
  targetPoint,
  stageSize,
} = {}) {
  const tx = targetPoint?.x
  const ty = targetPoint?.y
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) {
    return { visible: false }
  }

  const stageW = Math.max(320, Number(stageSize?.width) || 800)
  const stageH = Math.max(240, Number(stageSize?.height) || 540)
  if (tx < -24 || tx > stageW + 24 || ty < -24 || ty > stageH + 24) {
    return { visible: false }
  }

  const left = Number(cardRect?.x) || 0
  const top = Number(cardRect?.y) || 0
  const width = Math.max(120, Number(cardRect?.width) || 272)
  const height = Math.max(80, Number(cardRect?.height) || 190)

  // 站点位于浮窗矩形内部时不画穿心线
  if (tx >= left && tx <= left + width && ty >= top && ty <= top + height) {
    return { visible: false }
  }

  const cx = left + width / 2
  const cy = top + height / 2
  const dx = tx - cx
  const dy = ty - cy
  const halfW = Math.max(1, width / 2)
  const halfH = Math.max(1, height / 2)
  const cornerInset = Math.min(22, halfW * 0.38, halfH * 0.38)

  let anchorX
  let anchorY
  let isHorizontalExit

  if (Math.abs(dx) / halfW >= Math.abs(dy) / halfH) {
    isHorizontalExit = true
    anchorX = dx >= 0 ? left + width : left
    const ratio = Math.abs(dx) > 1e-3 ? halfW / Math.abs(dx) : 0
    anchorY = clampValue(cy + dy * ratio, top + cornerInset, top + height - cornerInset)
  } else {
    isHorizontalExit = false
    anchorY = dy >= 0 ? top + height : top
    const ratio = Math.abs(dy) > 1e-3 ? halfH / Math.abs(dy) : 0
    anchorX = clampValue(cx + dx * ratio, left + cornerInset, left + width - cornerInset)
  }

  let wirePath
  if (isHorizontalExit) {
    const ctrlDx = (tx - anchorX) * 0.48
    wirePath = `M ${anchorX.toFixed(1)} ${anchorY.toFixed(1)} C ${(anchorX + ctrlDx).toFixed(1)} ${anchorY.toFixed(1)}, ${(tx - ctrlDx).toFixed(1)} ${ty.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`
  } else {
    const ctrlDy = (ty - anchorY) * 0.48
    wirePath = `M ${anchorX.toFixed(1)} ${anchorY.toFixed(1)} C ${anchorX.toFixed(1)} ${(anchorY + ctrlDy).toFixed(1)}, ${tx.toFixed(1)} ${(ty - ctrlDy).toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`
  }

  return {
    visible: true,
    anchorX,
    anchorY,
    tx,
    ty,
    wirePath,
  }
}
