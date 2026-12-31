// 地图基础数据请求模块：统一管理前端对受控空间数据接口的读取与格式校验

// 仅当显式传入非空研究区 ID 时追加 ?region= 查询参数，保持默认请求路径向后兼容
export function appendRegionQuery(url, region = null) {
  const cleaned = typeof region === 'string' ? region.trim() : ''
  if (!cleaned) return url
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}region=${encodeURIComponent(cleaned)}`
}

// 获取已注册研究区在指定情景下的空间规模、覆盖率与推荐 2 站增益对比数据
export async function fetchRegionComparison({ scenario = 'weekday_morning', signal } = {}) {
  const safeScenario = encodeURIComponent(String(scenario || 'weekday_morning'))
  const response = await fetch(`/api/regions/compare?scenario=${safeScenario}`, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`加载跨区对比数据失败（HTTP ${response.status}）`)
  }
  const data = await response.json()
  if (!data || !Array.isArray(data.regions)) {
    throw new Error('跨区对比响应格式无效：缺少 regions 数组')
  }
  return data
}

// 获取当前后端注册的全部可用研究区与各模块能力探测列表
export async function fetchRegions({ signal } = {}) {
  const response = await fetch('/api/regions', {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`加载研究区列表失败（HTTP ${response.status}）`)
  }
  const data = await response.json()
  if (!data || !Array.isArray(data.regions)) {
    throw new Error('研究区列表响应格式无效：缺少 regions 数组')
  }
  return data
}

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

// 请求研究区边界 GeoJSON（默认许昌市魏都区，支持按 region 切换）
export function fetchWeiduBoundary({ region = null, signal } = {}) {
  return fetchControlledGeoJSON(appendRegionQuery('/api/boundary', region), '研究区边界', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求研究区五类功能 POI 点位 GeoJSON
export function fetchWeiduPois({ region = null, signal } = {}) {
  return fetchControlledGeoJSON(appendRegionQuery('/api/pois', region), '研究区 POI 点位', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求研究区充电地点 GeoJSON（默认 S04 247 站点口径）
export function fetchWeiduStations({ region = null, signal } = {}) {
  return fetchControlledGeoJSON(appendRegionQuery('/api/stations', region), '研究区充电站点', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求物理去重与地库识别后的实体充电站 GeoJSON（用于 3D 城市场景防穿模与去重展示）
export function fetchWeiduDedupStations({ region = null, signal } = {}) {
  return fetchControlledGeoJSON(appendRegionQuery('/api/stations-dedup', region), '研究区物理去重充电站点', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求研究区多源融合路网速度与拥堵情景 GeoJSON
export function fetchWeiduRoadSpeeds({ region = null, signal } = {}) {
  return fetchControlledGeoJSON(appendRegionQuery('/api/road-speeds', region), '研究区路网速度情景', {
    signal,
    requireNonEmpty: true,
  })
}

// 请求充电站分时路网服务能力标注 JSON
export async function fetchStationRoadAnnotations({ region = null, signal } = {}) {
  const response = await fetch(appendRegionQuery('/api/station-service-annotations', region), {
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

// 请求高德实时交通态势摘要（180 秒缓存；未配置 Web 服务 Key 时返回 amap_tile_only 状态）
export async function fetchLiveTrafficStatus({ region = null, force = false, signal } = {}) {
  const base = force ? '/api/traffic/live?force=true' : '/api/traffic/live'
  const response = await fetch(appendRegionQuery(base, region), {
    method: 'GET',
    signal,
    headers: {
      Accept: 'application/json',
    },
  })
  if (!response.ok) {
    throw new Error(`加载高德实时路况摘要失败（HTTP ${response.status}）`)
  }
  return response.json()
}

// 请求指定日型×时段情景的路网泰森分区 JSON：
// - mode='travel_time'（默认）：S07 10 分钟纯道路耗时（不计排队）
// - mode='capability'：S08 15 分钟含排队离线能力加权对照（无文件时后端返回 404）
export async function fetchServiceVoronoi(scenarioKey = 'weekday_morning', { region = null, mode = 'travel_time', signal } = {}) {
  const safeKey = encodeURIComponent(String(scenarioKey || 'weekday_morning'))
  const safeMode = mode === 'capability' ? 'capability' : 'travel_time'
  const queryPath = safeMode === 'capability'
    ? `/api/service-voronoi?scenario=${safeKey}&mode=capability`
    : `/api/service-voronoi?scenario=${safeKey}`
  const response = await fetch(appendRegionQuery(queryPath, region), {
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
    const err = new Error(`加载路网泰森分区失败（${detail}）`)
    err.status = response.status
    throw err
  }

  const data = await response.json()
  if (!data || !data.voronoi || !data.stationServiceAreas) {
    throw new Error('10 分钟路网泰森分区数据格式无效：缺少 voronoi 或 stationServiceAreas')
  }
  return data
}

// 请求服务分析单站 3 / 6 / 9 分钟有向路网等时圈与圈内站点精确车程
export async function fetchServiceStationRings(
  stationId,
  scenarioKey = 'weekday_morning',
  { region = null, signal } = {},
) {
  const sid = encodeURIComponent(String(stationId || '').trim())
  const safeKey = encodeURIComponent(String(scenarioKey || 'weekday_morning'))
  const response = await fetch(
    appendRegionQuery(`/api/service/station-rings?station_id=${sid}&scenario=${safeKey}`, region),
    {
      method: 'GET',
      signal,
      headers: {
        Accept: 'application/json',
      },
    },
  )

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (payload?.error) detail = payload.error
    } catch {
      // 保留 HTTP 状态码提示
    }
    throw new Error(`加载单站 3/6/9 分钟范围失败（${detail}）`)
  }

  const data = await response.json()
  if (!data || typeof data !== 'object' || !Array.isArray(data.stations)) {
    throw new Error('单站 3/6/9 分钟范围数据格式无效：缺少 stations 数组')
  }
  return data
}

// 请求指定日型×时段情景的固定 10 分钟新增选址片区、候选场地与耗时矩阵 JSON（L01）
export async function fetchSiteSelectionScenario(scenarioKey = 'weekday_night', { region = null, signal } = {}) {
  const safeKey = encodeURIComponent(String(scenarioKey || 'weekday_night'))
  const response = await fetch(appendRegionQuery(`/api/site-selection?scenario=${safeKey}`, region), {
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
  region = null,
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
  if (typeof region === 'string' && region.trim()) params.set('region', region.trim())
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

// 获取指定研究区满足当前约束条件的可建设空间光滑轮廓 GeoJSON（供「可建空间」模式直接展示全图可建区域）
export async function fetchDistrictBuildableOverview({
  region = null,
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
  if (typeof region === 'string' && region.trim()) params.set('region', region.trim())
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

// 获取选址坐标周边 1km（可调半径）局部 3D 建筑、分层地标、路网与水系局部场景（WGS84）
export async function fetchLocalCity3DScene({
  lng,
  lat,
  radiusM = 1000,
  region = null,
  signal,
} = {}) {
  const params = new URLSearchParams({
    lng: String(lng),
    lat: String(lat),
    radiusM: String(radiusM || 1000),
  })
  if (typeof region === 'string' && region.trim()) params.set('region', region.trim())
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
  region = '',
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
  if (typeof region === 'string' && region.trim() && region.trim() !== 'weidu') {
    params.set('region', region.trim())
  }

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
export async function fetchWeiduSubstations({ shape = 'points', region = null, signal } = {}) {
  const safeShape = shape === 'polygons' ? 'polygons' : 'points'
  const res = await fetch(appendRegionQuery(`/api/substations?shape=${safeShape}`, region), {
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

/**
 * 读取 D01 纯潜在需求快照（建筑 GFA 精确相交 + 200m 平滑 + 重力马尔可夫 + SOC 蒙特卡洛）。
 * 严格纯需求边界：不包含任何充电站、有效枪数、配变限值或排队字段。
 */
export async function fetchDemandMcsScenario({ scenario = 'weekday_morning', region = null, signal } = {}) {
  const safeScenario = encodeURIComponent(String(scenario || 'weekday_morning'))
  const res = await fetch(appendRegionQuery(`/api/demand-mcs?scenario=${safeScenario}`, region), {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    throw new Error(`加载 D01 蒙特卡洛纯需求快照失败（HTTP ${res.status}）`)
  }
  const data = await res.json()
  if (!data || data.method !== 'gfa_mcs' || !Array.isArray(data.grids)) {
    throw new Error('D01 纯需求响应格式无效：缺少 gfa_mcs grids 数组')
  }
  return data
}

export async function fetchDemandMcsMeta({ region = null, signal } = {}) {
  const res = await fetch(appendRegionQuery('/api/demand-mcs/meta', region), {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    throw new Error(`加载 D01 纯需求索引元数据失败（HTTP ${res.status}）`)
  }
  return res.json()
}

export async function fetchDemandMcsTraces({ region = null, signal } = {}) {
  const res = await fetch(appendRegionQuery('/api/demand-mcs/traces', region), {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) {
    throw new Error(`加载 D01 虚拟代表车行程卡失败（HTTP ${res.status}）`)
  }
  return res.json()
}
