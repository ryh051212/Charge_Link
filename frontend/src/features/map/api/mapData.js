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

// 请求许昌市魏都区充电地点 GeoJSON
export function fetchWeiduStations({ signal } = {}) {
  return fetchControlledGeoJSON('/api/stations', '魏都区充电站点', {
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
