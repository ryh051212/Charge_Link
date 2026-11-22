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
