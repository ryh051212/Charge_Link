// 3D 踏勘空间测量与标注绘图纯函数模型（无 DOM 与 MapLibre 副作用）

export const DRAW_TOOL_OPTIONS = [
  { key: 'pin', label: '标点', hint: '单击落点并测距' },
  { key: 'line', label: '测距', hint: '逐点绘制，双击结束' },
  { key: 'polygon', label: '测面', hint: '逐点围合，双击结束' },
  { key: 'circle', label: '画圆', hint: '先点圆心，再点半径' },
]

export const DRAW_COLOR_PRESETS = [
  { key: 'blue', label: '电光蓝', value: '#2563eb' },
  { key: 'emerald', label: '翡翠绿', value: '#10b981' },
  { key: 'orange', label: '警示橙', value: '#f97316' },
  { key: 'red', label: '亮红', value: '#ef4444' },
  { key: 'violet', label: '紫罗兰', value: '#8b5cf6' },
  { key: 'amber', label: '高亮黄', value: '#eab308' },
]

export function createDefaultDrawStyle() {
  return {
    color: '#2563eb',
    strokeWidth: 3,
    pointSize: 7,
    fillOpacity: 0.22,
  }
}

const EARTH_RADIUS_M = 6371008.8

export function calcDistanceMeters(ptA, ptB) {
  if (!Array.isArray(ptA) || !Array.isArray(ptB) || ptA.length < 2 || ptB.length < 2) return 0
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(ptB[1] - ptA[1])
  const dLng = toRad(ptB[0] - ptA[0])
  const lat1 = toRad(ptA[1])
  const lat2 = toRad(ptB[1])
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)))
}

export function calcPolylineMeters(points) {
  if (!Array.isArray(points) || points.length < 2) return 0
  let total = 0
  for (let i = 1; i < points.length; i += 1) {
    total += calcDistanceMeters(points[i - 1], points[i])
  }
  return total
}

// 采用局部等距平面鞋带公式计算闭合多边形面积（㎡）
export function calcPolygonAreaM2(points) {
  if (!Array.isArray(points) || points.length < 3) return 0
  const refLng = points[0][0]
  const refLat = points[0][1]
  const cosLat = Math.cos((refLat * Math.PI) / 180)
  const projected = points.map((pt) => ([
    (pt[0] - refLng) * 111320 * cosLat,
    (pt[1] - refLat) * 110540,
  ]))

  let twiceArea = 0
  for (let i = 0; i < projected.length; i += 1) {
    const curr = projected[i]
    const next = projected[(i + 1) % projected.length]
    twiceArea += curr[0] * next[1] - next[0] * curr[1]
  }
  return Math.abs(twiceArea) / 2
}

export function buildCircleRingWgs84(center, radiusM, segments = 48) {
  if (!Array.isArray(center) || center.length < 2 || !Number.isFinite(radiusM) || radiusM <= 0) {
    return []
  }
  const [lng0, lat0] = center
  const cosLat = Math.max(0.1, Math.cos((lat0 * Math.PI) / 180))
  const dLat = radiusM / 110540
  const dLng = radiusM / (111320 * cosLat)
  const ring = []
  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2
    ring.push([lng0 + Math.cos(theta) * dLng, lat0 + Math.sin(theta) * dLat])
  }
  return ring
}

export function formatDistanceLabel(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '0 m'
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`
  return `${Math.round(meters)} m`
}

export function formatAreaLabel(areaM2) {
  if (!Number.isFinite(areaM2) || areaM2 <= 0) return '0 ㎡'
  if (areaM2 >= 10000) return `${(areaM2 / 10000).toFixed(2)} 公顷`
  return `${Math.round(areaM2).toLocaleString()} ㎡`
}

// 计算单个图形的标签文字与锚点坐标（用于 DOM 读数浮标）
export function summarizeDrawItem(item, anchorCoords = null) {
  if (!item || !Array.isArray(item.points) || item.points.length === 0) return null
  const pts = item.points

  if (item.tool === 'pin') {
    const pt = pts[0]
    const distToAnchor = anchorCoords ? calcDistanceMeters(anchorCoords, pt) : null
    const label = distToAnchor != null
      ? `距拟建站 ${formatDistanceLabel(distToAnchor)}`
      : `${pt[1].toFixed(4)}°N, ${pt[0].toFixed(4)}°E`
    return {
      label,
      metricText: label,
      anchor: pt,
    }
  }

  if (item.tool === 'line') {
    const totalM = calcPolylineMeters(pts)
    const label = formatDistanceLabel(totalM)
    return {
      label,
      metricText: `长 ${label}`,
      anchor: pts[pts.length - 1],
    }
  }

  if (item.tool === 'polygon') {
    const areaM2 = calcPolygonAreaM2(pts)
    const label = formatAreaLabel(areaM2)
    const avgLng = pts.reduce((s, p) => s + p[0], 0) / pts.length
    const avgLat = pts.reduce((s, p) => s + p[1], 0) / pts.length
    return {
      label,
      metricText: `面 ${label}`,
      anchor: [avgLng, avgLat],
    }
  }

  if (item.tool === 'circle' && pts.length >= 2) {
    const radiusM = calcDistanceMeters(pts[0], pts[1])
    const areaM2 = Math.PI * radiusM * radiusM
    const rText = formatDistanceLabel(radiusM)
    return {
      label: `R ${rText} · ${formatAreaLabel(areaM2)}`,
      metricText: `半径 ${rText}`,
      anchor: pts[0],
    }
  }

  return null
}

// 将已完成图形与当前绘制草稿统一打包为 MapLibre GeoJSON（携带每个图形独立的颜色、线宽、点大小与填充透明度）
export function buildDrawFeaturesGeoJSON(items = [], draft = null) {
  const features = []
  const all = draft ? [...items, { ...draft, isDraft: true }] : [...items]

  for (const item of all) {
    if (!item || !Array.isArray(item.points) || item.points.length === 0) continue
    const style = item.style || createDefaultDrawStyle()
    const baseProps = {
      id: item.id || 'draft',
      tool: item.tool,
      color: style.color || '#2563eb',
      strokeWidth: Number(style.strokeWidth) || 3,
      pointSize: Number(style.pointSize) || 7,
      fillOpacity: Number(style.fillOpacity ?? 0.22),
      isDraft: Boolean(item.isDraft),
    }

    if (item.tool === 'pin') {
      features.push({
        type: 'Feature',
        properties: { ...baseProps, kind: 'point' },
        geometry: { type: 'Point', coordinates: item.points[0] },
      })
      continue
    }

    if (item.tool === 'line') {
      for (const pt of item.points) {
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'vertex', pointSize: Math.max(3.5, baseProps.pointSize * 0.62) },
          geometry: { type: 'Point', coordinates: pt },
        })
      }
      if (item.points.length >= 2) {
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'line' },
          geometry: { type: 'LineString', coordinates: item.points },
        })
      }
      continue
    }

    if (item.tool === 'polygon') {
      for (const pt of item.points) {
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'vertex', pointSize: Math.max(3.5, baseProps.pointSize * 0.62) },
          geometry: { type: 'Point', coordinates: pt },
        })
      }
      if (item.points.length >= 3) {
        const ring = [...item.points, item.points[0]]
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'fill' },
          geometry: { type: 'Polygon', coordinates: [ring] },
        })
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'line' },
          geometry: { type: 'LineString', coordinates: ring },
        })
      } else if (item.points.length === 2) {
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'line' },
          geometry: { type: 'LineString', coordinates: item.points },
        })
      }
      continue
    }

    if (item.tool === 'circle') {
      const center = item.points[0]
      features.push({
        type: 'Feature',
        properties: { ...baseProps, kind: 'vertex', pointSize: Math.max(4, baseProps.pointSize * 0.7) },
        geometry: { type: 'Point', coordinates: center },
      })
      if (item.points.length >= 2) {
        const edge = item.points[1]
        const radiusM = calcDistanceMeters(center, edge)
        const ring = buildCircleRingWgs84(center, radiusM)
        if (ring.length >= 4) {
          features.push({
            type: 'Feature',
            properties: { ...baseProps, kind: 'fill' },
            geometry: { type: 'Polygon', coordinates: [ring] },
          })
          features.push({
            type: 'Feature',
            properties: { ...baseProps, kind: 'line' },
            geometry: { type: 'LineString', coordinates: ring },
          })
        }
        features.push({
          type: 'Feature',
          properties: { ...baseProps, kind: 'line', strokeWidth: Math.max(1.5, baseProps.strokeWidth * 0.65) },
          geometry: { type: 'LineString', coordinates: [center, edge] },
        })
      }
    }
  }

  return { type: 'FeatureCollection', features }
}
