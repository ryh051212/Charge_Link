// 地图基础数据请求模块：统一管理前端对受控空间数据接口的读取与格式校验

// 共用 GeoJSON 请求函数：统一处理 HTTP 错误提取、AbortSignal 取消与 FeatureCollection 校验
async function fetchControlledGeoJSON(url, label, { signal, requireNonEmpty = false } = {}) {
  const response = await fetch(url, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/geo+json, application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 响应体不是 JSON 时保留 HTTP 状态码提示即可
    }
    throw new Error(`加载${label}失败（${detail}）`)
  }

  const geojson = await response.json()

  if (geojson?.type !== 'FeatureCollection' || !Array.isArray(geojson.features)) {
    throw new Error(`${label}格式无效：缺少 FeatureCollection 结构`)
  }
  if (requireNonEmpty && geojson.features.length === 0) {
    throw new Error(`${label}格式无效：要素数组为空`)
  }

  return geojson
}

// 请求许昌市魏都区研究边界 GeoJSON
export function fetchWeiduBoundary({ signal } = {}) {
  return fetchControlledGeoJSON('/api/boundary', '魏都区边界', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求许昌市魏都区五类高德 POI 点位 GeoJSON
export function fetchWeiduPois({ signal } = {}) {
  return fetchControlledGeoJSON('/api/pois', '魏都区 POI 点位', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求许昌市魏都区充电地点 GeoJSON（原 S04 247 站点口径）
export function fetchWeiduStations({ signal } = {}) {
  return fetchControlledGeoJSON('/api/stations', '魏都区充电站点', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求 S08 物理去重与地库识别后的实体充电站 GeoJSON（用于 3D 城市场景防穿模与去重展示）
export function fetchWeiduDedupStations({ signal } = {}) {
  return fetchControlledGeoJSON('/api/stations-dedup', '魏都区物理去重充电站点', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求许昌市魏都区多源融合路网速度与拥堵情景 GeoJSON
export function fetchWeiduRoadSpeeds({ signal } = {}) {
  return fetchControlledGeoJSON('/api/road-speeds', '魏都区路网速度情景', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求 247 座充电站分时路网服务能力标注 JSON
export async function fetchStationRoadAnnotations({ signal } = {}) {
  const response = await fetch('/api/station-service-annotations', {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`加载站点路网服务能力标注失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || typeof data !== 'object' || !data.stations || typeof data.stations !== 'object') {
    throw new Error('站点路网服务能力标注格式无效：缺少 stations 字段')
  }
  return data
}

// 请求指定日型×时段情景的纯道路耗时（不计排队）10 分钟路网泰森分区与可重叠影响范围 JSON
export async function fetchServiceVoronoi(scenarioKey = 'weekday_morning', { signal } = {}) {
  const safeKey = encodeURIComponent(String(scenarioKey || 'weekday_morning'))
  const response = await fetch(`/api/service-voronoi?scenario=${safeKey}`, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`加载 10 分钟路网泰森分区失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || !data.voronoi || !data.stationServiceAreas) {
    throw new Error('10 分钟路网泰森分区数据格式无效：缺少 voronoi 或 stationServiceAreas')
  }
  return data
}

// 请求指定日型×时段情景的固定 10 分钟新增选址片区、候选场地与耗时矩阵 JSON（L01）
export async function fetchSiteSelectionScenario(scenarioKey = 'weekday_night', { signal } = {}) {
  const safeKey = encodeURIComponent(String(scenarioKey || 'weekday_night'))
  const response = await fetch(`/api/site-selection?scenario=${safeKey}`, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`加载新增选址情景数据失败（${detail}）`)
  }

  const data = await response.json()
  if (
    !data
    || !Array.isArray(data.zones)
    || !Array.isArray(data.candidates)
    || !data.gridBaselines
    || !data.candidateTravelMinutes
  ) {
    throw new Error('新增选址情景数据格式无效：缺少 zones、candidates、gridBaselines 或 candidateTravelMinutes')
  }
  return data
}

// 实时评估以地图点击点为边界中心的探索范围内可建设区域轮廓（GeoJSON）及范围内最优推荐落点
export async function evaluateSiteSelectionPoint({
  lng,
  lat,
  scenarioKey = 'weekday_morning',
  radiusM = 1000,
  roadCorridorM = null,
  stationClearanceM = null,
  maxLandPricePerM2 = null,
  excludeBuildings = true,
  onlyFitArea = true,
  requireParkingOnly = false,
  avoidCongestedRoads = false,
  pinExact = false,
  stationConfig = null,
  signal,
} = {}) {
  const params = new URLSearchParams({
    lng: String(lng),
    lat: String(lat),
    scenario: String(scenarioKey || 'weekday_morning'),
    radiusM: String(radiusM || 1000),
  })
  if (roadCorridorM != null) params.set('roadCorridorM', String(roadCorridorM))
  if (stationClearanceM != null) params.set('stationClearanceM', String(stationClearanceM))
  if (maxLandPricePerM2 != null && Number.isFinite(Number(maxLandPricePerM2))) {
    params.set('maxLandPricePerM2', String(Math.round(Number(maxLandPricePerM2))))
  }
  if (excludeBuildings === false) params.set('excludeBuildings', '0')
  if (onlyFitArea === false) params.set('onlyFitArea', '0')
  if (requireParkingOnly === true) params.set('requireParkingOnly', '1')
  if (avoidCongestedRoads === true) params.set('avoidCongestedRoads', '1')
  if (pinExact === true) params.set('pinExact', '1')
  if (stationConfig?.tier) params.set('tier', String(stationConfig.tier))
  if (stationConfig?.gunCount) params.set('gunCount', String(stationConfig.gunCount))
  if (stationConfig?.gunPowerKw) params.set('gunPowerKw', String(stationConfig.gunPowerKw))
  const response = await fetch(`/api/site-selection/evaluate-point?${params.toString()}`, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`选点可建性判别失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || typeof data.feasible !== 'boolean' || !Array.isArray(data.checks)) {
    throw new Error('选点可建性判别响应格式无效')
  }
  return data
}

// 获取全魏都区满足当前约束条件的可建设空间光滑轮廓 GeoJSON（供「可建空间」模式直接展示全图可建区域）
export async function fetchDistrictBuildableOverview({
  scenarioKey = 'weekday_morning',
  stationClearanceM = null,
  roadCorridorM = null,
  stationTier = 'medium',
  excludeBuildings = true,
  avoidCongestedRoads = false,
  signal,
} = {}) {
  const params = new URLSearchParams({
    scenario: String(scenarioKey || 'weekday_morning'),
    stationTier: String(stationTier || 'medium'),
    excludeBuildings: excludeBuildings === false ? '0' : '1',
    avoidCongestedRoads: avoidCongestedRoads === true ? '1' : '0',
  })
  if (stationClearanceM != null) params.set('stationClearanceM', String(stationClearanceM))
  if (roadCorridorM != null) params.set('roadCorridorM', String(roadCorridorM))

  const response = await fetch(`/api/site-selection/buildable-overview?${params.toString()}`, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })
  if (!response.ok) {
    throw new Error(`全区可建空间获取失败（HTTP ${response.status}）`)
  }
  const data = await response.json()
  if (!data || typeof data.buildableAreaKm2 !== 'number') {
    throw new Error('全区可建空间响应格式无效')
  }
  return data
}

// 获取选址坐标周边 1km（可调半径）魏都区实测 3D 建筑、分层地标、路网与水系局部场景（WGS84）
export async function fetchLocalCity3DScene({
  lng,
  lat,
  radiusM = 1000,
  signal,
} = {}) {
  const params = new URLSearchParams({
    lng: String(lng),
    lat: String(lat),
    radiusM: String(radiusM || 1000),
  })
  const response = await fetch(`/api/city3d/local-scene?${params.toString()}`, {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`加载局部 3D 城市建筑数据失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || !data.buildings || !data.stats) {
    throw new Error('局部 3D 场景响应格式无效：缺少 buildings 或 stats')
  }
  return data
}

// A2：调用后端 PostGIS 空间索引接口 GET /api/stations/nearby，按真实地球球面距离返回指定半径内的最近充电站
export async function fetchNearbyStations({
  lng,
  lat,
  radiusM = 1500,
  limit = 5,
  publicOnly = false,
  signal,
} = {}) {
  const safeRadius = Math.max(50, Math.min(20000, Math.round(Number(radiusM) || 1500)))
  const safeLimit = Math.max(1, Math.min(100, Math.round(Number(limit) || 5)))
  const params = new URLSearchParams({
    lng: String(lng),
    lat: String(lat),
    radius_m: String(safeRadius),
    limit: String(safeLimit),
    public_only: publicOnly ? 'true' : 'false',
  })

  const response = await fetch(`/api/stations/nearby?${params.toString()}`, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })

  if (!response.ok) {
    if (response.status === 502) {
      throw new Error('PostGIS 附近站查询失败：无法连接 Python 后端（HTTP 502）')
    }
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (typeof payload?.error === 'string' && payload.error.trim()) {
        detail = payload.error.trim()
      } else if (typeof payload?.detail === 'string' && payload.detail.trim()) {
        detail = payload.detail.trim()
      }
    } catch {
      // 保留状态码提示
    }
    throw new Error(`PostGIS 附近站查询失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || !Array.isArray(data.items) || typeof data.total !== 'number') {
    throw new Error('附近充电站响应格式无效：缺少 items 或 total 字段')
  }
  return data
}

/**
 * 读取魏都区及周边 21 座变电站 GeoJSON（EPSG:4326）
 * @param {{ shape?: 'points'|'polygons', signal?: AbortSignal }} [options]
 */
export async function fetchWeiduSubstations({ shape = 'points', signal } = {}) {
  const safeShape = shape === 'polygons' ? 'polygons' : 'points'
  const res = await fetch(`/api/substations?shape=${safeShape}`, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    throw new Error(`加载变电站数据失败（HTTP ${res.status}）`)
  }
  const geojson = await res.json()
  if (!geojson || geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features)) {
    throw new Error('变电站 GeoJSON 格式无效')
  }
  return geojson
}
