// 仿 Felt 风格空间测量纯计算模型（统一使用 WGS84 经纬度 [lng, lat]）：
// - 标点测坐标（pin）：读取精确经纬度并检索最近既有充电站；
// - 直线测距（line）：基于 Haversine 球面大圆距离计算各分段长度与累计总长；
// - 多边形测面积（polygon）：基于局部等距投影 Shoelace 公式计算闭合面积、周长与圈内充电站数；
// - 半径测圈（circle）：由圆心与半径点量算半径、直径、覆盖面积与圈内充电站数。

const EARTH_RADIUS_M = 6371008.8

export const MEASURE_TOOL_OPTIONS = [
  {
    id: 'pin',
    label: '标点测坐标',
    englishLabel: 'Pin',
    shortcut: 'P',
    hint: '点击地图任意位置标记坐标，并查看最近充电站距离',
  },
  {
    id: 'line',
    label: '直线测距',
    englishLabel: 'Line',
    shortcut: 'L',
    hint: '连续点击地图量算多段折线距离，双击或按 Enter 完成',
  },
  {
    id: 'polygon',
    label: '多边形测面积',
    englishLabel: 'Polygon',
    shortcut: 'O',
    hint: '依次点击绘制闭合区域，实时计算面积、周长与圈内站点数',
  },
  {
    id: 'circle',
    label: '半径测圈',
    englishLabel: 'Circle',
    shortcut: 'I',
    hint: '先点定圆心、再点定半径，实时统计圆面积与圈内充电站数',
  },
]

function isValidCoord(coord) {
  if (!Array.isArray(coord) || coord.length < 2) return false
  const rawLng = coord[0]
  const rawLat = coord[1]
  if (rawLng === null || rawLng === '' || typeof rawLng === 'boolean') return false
  if (rawLat === null || rawLat === '' || typeof rawLat === 'boolean') return false
  const lng = Number(rawLng)
  const lat = Number(rawLat)
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90
}

// Haversine 球面距离（米）
export function haversineDistanceM(coordA, coordB) {
  if (!isValidCoord(coordA) || !isValidCoord(coordB)) return 0
  const lng1 = Number(coordA[0])
  const lat1 = Number(coordA[1])
  const lng2 = Number(coordB[0])
  const lat2 = Number(coordB[1])

  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const radLat1 = (lat1 * Math.PI) / 180
  const radLat2 = (lat2 * Math.PI) / 180

  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const a = sinLat * sinLat + Math.cos(radLat1) * Math.cos(radLat2) * sinLng * sinLng
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  return EARTH_RADIUS_M * c
}

export function formatMeasureDistance(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '—'
  if (meters >= 1000) {
    const km = meters / 1000
    return `${km >= 10 ? km.toFixed(1) : km.toFixed(2)} km`
  }
  return `${Math.round(meters)} m`
}

export function formatMeasureArea(areaM2) {
  if (!Number.isFinite(areaM2) || areaM2 < 0) return '—'
  if (areaM2 === 0) return '0 ㎡'
  if (areaM2 >= 1_000_000) {
    return `${(areaM2 / 1_000_000).toFixed(2)} km²`
  }
  if (areaM2 >= 10_000) {
    return `${(areaM2 / 10_000).toFixed(2)} 万㎡`
  }
  return `${Math.round(areaM2).toLocaleString('zh-CN')} ㎡`
}

export function formatCoordPair(coord) {
  if (!isValidCoord(coord)) return '—'
  const lng = Number(coord[0]).toFixed(5)
  const lat = Number(coord[1]).toFixed(5)
  return `${lng}°E, ${lat}°N`
}

// 折线分段长度与总长
export function computePolylineMetrics(coords = []) {
  const valid = coords.filter(isValidCoord)
  if (valid.length < 2) {
    return {
      pointCount: valid.length,
      segmentLengthsM: [],
      totalLengthM: 0,
      formattedTotal: '0 m',
    }
  }
  const segmentLengthsM = []
  let totalLengthM = 0
  for (let i = 1; i < valid.length; i += 1) {
    const segM = haversineDistanceM(valid[i - 1], valid[i])
    segmentLengthsM.push(segM)
    totalLengthM += segM
  }
  return {
    pointCount: valid.length,
    segmentLengthsM,
    totalLengthM,
    formattedTotal: formatMeasureDistance(totalLengthM),
  }
}

// 射线法判断点是否在简单多边形内
export function isPointInPolygonRing(point, ring = []) {
  if (!isValidCoord(point) || !Array.isArray(ring) || ring.length < 3) return false
  const px = Number(point[0])
  const py = Number(point[1])
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = Number(ring[i][0])
    const yi = Number(ring[i][1])
    const xj = Number(ring[j][0])
    const yj = Number(ring[j][1])
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)
    if (intersects) inside = !inside
  }
  return inside
}

// 局部等距平面投影 Shoelace 计算多边形面积、周长与圈内站点数
export function computePolygonMetrics(coords = [], stations = []) {
  const valid = coords.filter(isValidCoord)
  if (valid.length < 3) {
    const lineMetrics = computePolylineMetrics(valid)
    return {
      pointCount: valid.length,
      perimeterM: lineMetrics.totalLengthM,
      areaM2: 0,
      areaKm2: 0,
      stationsInsideCount: 0,
      formattedPerimeter: lineMetrics.formattedTotal,
      formattedArea: '0 ㎡',
    }
  }

  let meanLng = 0
  let meanLat = 0
  for (const [lng, lat] of valid) {
    meanLng += Number(lng)
    meanLat += Number(lat)
  }
  meanLng /= valid.length
  meanLat /= valid.length

  const cosLat = Math.cos((meanLat * Math.PI) / 180)
  const metersPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180
  const metersPerDegLng = metersPerDegLat * cosLat

  const projected = valid.map(([lng, lat]) => [
    (Number(lng) - meanLng) * metersPerDegLng,
    (Number(lat) - meanLat) * metersPerDegLat,
  ])

  let twiceArea = 0
  let perimeterM = 0
  for (let i = 0; i < valid.length; i += 1) {
    const nextIdx = (i + 1) % valid.length
    const [x1, y1] = projected[i]
    const [x2, y2] = projected[nextIdx]
    twiceArea += x1 * y2 - x2 * y1
    perimeterM += haversineDistanceM(valid[i], valid[nextIdx])
  }

  const areaM2 = Math.abs(twiceArea) / 2
  let stationsInsideCount = 0
  if (Array.isArray(stations) && stations.length > 0) {
    for (const st of stations) {
      const stCoord = Array.isArray(st?.coordinates)
        ? st.coordinates
        : [st?.lng, st?.lat]
      if (isValidCoord(stCoord) && isPointInPolygonRing(stCoord, valid)) {
        stationsInsideCount += 1
      }
    }
  }

  return {
    pointCount: valid.length,
    perimeterM,
    areaM2,
    areaKm2: areaM2 / 1_000_000,
    stationsInsideCount,
    formattedPerimeter: formatMeasureDistance(perimeterM),
    formattedArea: formatMeasureArea(areaM2),
  }
}

// 半径测圈指标与圈内充电站计数
export function computeCircleMetrics(center, edgePoint, stations = []) {
  if (!isValidCoord(center) || !isValidCoord(edgePoint)) {
    return {
      radiusM: 0,
      diameterM: 0,
      areaM2: 0,
      areaKm2: 0,
      stationsInsideCount: 0,
      formattedRadius: '0 m',
      formattedDiameter: '0 m',
      formattedArea: '0 ㎡',
    }
  }
  const radiusM = haversineDistanceM(center, edgePoint)
  const areaM2 = Math.PI * radiusM * radiusM
  let stationsInsideCount = 0
  if (Array.isArray(stations) && stations.length > 0) {
    for (const st of stations) {
      const stCoord = Array.isArray(st?.coordinates)
        ? st.coordinates
        : [st?.lng, st?.lat]
      if (isValidCoord(stCoord) && haversineDistanceM(center, stCoord) <= radiusM) {
        stationsInsideCount += 1
      }
    }
  }

  return {
    radiusM,
    diameterM: radiusM * 2,
    areaM2,
    areaKm2: areaM2 / 1_000_000,
    stationsInsideCount,
    formattedRadius: formatMeasureDistance(radiusM),
    formattedDiameter: formatMeasureDistance(radiusM * 2),
    formattedArea: formatMeasureArea(areaM2),
  }
}

// 标点检索最近充电站
export function findNearestStationFromCoord(coord, stations = []) {
  if (!isValidCoord(coord) || !Array.isArray(stations) || stations.length === 0) {
    return null
  }
  let best = null
  let bestDist = Infinity
  for (const st of stations) {
    const stCoord = Array.isArray(st?.coordinates)
      ? st.coordinates
      : [st?.lng, st?.lat]
    if (!isValidCoord(stCoord)) continue
    const d = haversineDistanceM(coord, stCoord)
    if (d < bestDist) {
      bestDist = d
      best = st
    }
  }
  if (!best) return null
  return {
    name: best.name || best.properties?.name || '充电站',
    distanceM: bestDist,
    formattedDistance: formatMeasureDistance(bestDist),
  }
}
