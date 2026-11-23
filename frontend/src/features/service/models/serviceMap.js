// 服务监控地图纯数据模型（无 DOM 与 AMap 副作用）：
// 1. 依据 /api/stations（S04 情景补全集）的真实字段对站点进行供给可用性分类，不编造假负荷或假排队时长；
// 2. 严格区分缺失值 null 与已知零值 0，并保留「区外备选」「待核」「暂停/非公开」边界。

// 服务监控地图展示模式（对齐参考图顶栏切换结构；S2/S3 路网耗时等时圈在后续步骤接入）
export const SERVICE_MAP_MODES = [
  { key: 'partition', label: '服务分区' },
  { key: 'travel_time', label: '道路耗时' },
  { key: 'trend', label: '运行趋势' },
]

// 站点供给状态分类色标与图例定义
export const SERVICE_STATION_STATUS = {
  available: {
    key: 'available',
    label: '公开可用（情景）',
    color: '#0f766e',
    badgeBg: '#ecfdf5',
    badgeBorder: '#a7f3d0',
    badgeText: '#047857',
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
export function extractServiceStationDetail(feature, timePeriod = 'morning') {
  const coords = feature?.geometry?.coordinates
  if (!Array.isArray(coords) || coords.length < 2) return null
  const lng = toFiniteOrNull(coords[0])
  const lat = toFiniteOrNull(coords[1])
  if (lng == null || lat == null) return null

  const props = feature?.properties || {}
  const status = classifyServiceStation(feature)
  const priceMap = props.total_price_by_period && typeof props.total_price_by_period === 'object'
    ? props.total_price_by_period
    : null
  const currentPeriodPrice = priceMap ? toFiniteOrNull(priceMap[timePeriod]) : null

  return {
    id: String(props.id || props.source_id || `${lng.toFixed(5)},${lat.toFixed(5)}`),
    name: props.name || '未命名充电站',
    address: props.address || null,
    lng,
    lat,
    insideBoundary: props.inside_boundary !== false,
    publicAccess: typeof props.public_access === 'boolean' ? props.public_access : null,
    accessPolicy: props.access_policy || null,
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
    maxGunPowerKw: toFiniteOrNull(props.max_gun_power_kw),
    installedPowerKw: toFiniteOrNull(props.installed_power_kw),
    siteCapacityLimitKw: toFiniteOrNull(props.site_capacity_limit_kw),
    openingHours: props.opening_hours || null,
    dailyOpenHours: toFiniteOrNull(props.daily_open_hours),
    availabilityRate: toFiniteOrNull(props.availability_rate),
    currentPeriodPrice,
    totalPriceByPeriod: priceMap,
    parkingFeePerHour: toFiniteOrNull(props.parking_fee_cny_per_hour),
    freeParkingMinutes: toFiniteOrNull(props.free_parking_minutes),
    isSimulated: Boolean(props.is_simulated),
    dataNature: props.data_nature || null,
  }
}

// 汇总整份充电站 GeoJSON 的服务供给分布与结构化列表
export function summarizeServiceStations(geojson, timePeriod = 'morning') {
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
    const detail = extractServiceStationDetail(feature, timePeriod)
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
