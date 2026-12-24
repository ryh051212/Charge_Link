import { clamp3DViewportBounds } from './map3dStyle.js'

const MAIN_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary'])
const LAT_M = 111200

// 将附近道路投到当前线段的纵横轴，识别分离车行道、路口和支路出入口。
// 归档路网只有道路等级，标线均为展示用估算，不改变通行方向或分析路网。
function surroundings(road, roads, length, lngM) {
  let pair = 0
  let start = 0
  let end = length
  const gaps = []
  let atStart = false
  let atEnd = false
  const u = road.dx / length
  const v = road.dy / length
  for (const other of roads) {
    if (road === other) continue
    const x = (other.a[0] - road.a[0]) * lngM
    const y = (other.a[1] - road.a[1]) * LAT_M
    const along = x * u + y * v
    const across = y * u - x * v
    const du = other.dx * u + other.dy * v
    const dv = other.dy * u - other.dx * v
    if (Math.abs(dv) < Math.abs(du) * 0.085) {
      if (other.cls !== road.cls || Math.abs(du) < 5) continue
      const t = (length / 2 - along) / du
      if (t < -0.1 || t > 1.1) continue
      const gap = across + t * dv
      if (Math.abs(gap) < 4 || Math.abs(gap) > 2 * road.halfWidth + 2) continue
      if (!pair || Math.abs(gap) < Math.abs(pair)) pair = gap
      continue
    }
    if (Math.abs(dv) < Math.abs(du) * 0.55) continue
    const t = -across / dv
    // 路网分段取到 5 位小数，为接点舍入和斜交保留两米误差。
    if (t < -2 / Math.abs(dv) || t > 1 + 2 / Math.abs(dv)) continue
    const intersection = along + du * t
    const clear = other.halfWidth + 1.3
    // T 形路口的直行段可能没有在路口切段，留出横向来路的宽度。
    if (intersection > clear + 4 && intersection < length - clear - 4) {
      gaps.push([intersection - clear, intersection + clear])
    }
    if (Math.abs(intersection) < clear + 4) {
      start = Math.max(start, intersection + clear)
      if (MAIN_ROADS.has(other.cls)) atStart = true
    }
    if (Math.abs(intersection - length) < clear + 4) {
      end = Math.min(end, intersection - clear)
      if (MAIN_ROADS.has(other.cls)) atEnd = true
    }
  }
  gaps.sort((a, b) => a[0] - b[0])
  return { pair, start, end, atStart, atEnd, gaps }
}

export function buildRoadMarkings(segments, center, bounds, zoom) {
  const features = []
  const result = { type: 'FeatureCollection', features }
  const view = clamp3DViewportBounds(bounds, center, zoom)
  if (!view || zoom < 17) return result
  const [west, south, east, north] = view
  const roads = segments.filter(({ cls, bounds: [w, s, e, n] }) =>
    cls !== 'standard_gauge' && w < east + 0.0005 && e > west - 0.0005 && n > south - 0.0005 && s < north + 0.0005)
  const lngM = LAT_M * Math.cos(34.035 * Math.PI / 180)
  const stripes = { edge: [], median: [], lane: [], crossing: [] }
  for (const road of roads) {
    if (!MAIN_ROADS.has(road.cls)) continue
    const { a, dx, dy, length2, halfWidth } = road
    const length = Math.sqrt(length2)
    if (length < 9) continue
    const { pair, start, end, atStart, atEnd, gaps } = surroundings(road, roads, length, lngM)
    if (end - start < 9) continue
    const left = pair > 0 ? pair / 2 : halfWidth
    const right = pair < 0 ? pair / 2 : -halfWidth
    const point = (d, r) => [
      a[0] + (d * dx - r * dy) / length / lngM,
      a[1] + (d * dy + r * dx) / length / LAT_M,
    ]
    function stripe(kind, from, to, offset) {
      let cursor = from
      for (const [lo, hi] of gaps) {
        if (lo >= to) break
        if (lo > cursor) stripes[kind].push([point(cursor, offset), point(lo, offset)])
        cursor = Math.max(cursor, hi)
        if (cursor >= to) return
      }
      stripes[kind].push([point(cursor, offset), point(to, offset)])
    }
    const crossing = end - start > 21 && road.cls !== 'motorway'
    const from = start + (crossing && atStart ? 4.8 : 0)
    const to = end - (crossing && atEnd ? 4.8 : 0)
    if (crossing && (atStart || atEnd)) {
      for (let r = right + 0.88; r < left - 0.5; r += 1.08) {
        if (atStart) stripe('crossing', start, start + 3.35, r)
        if (atEnd) stripe('crossing', end - 3.35, end, r)
      }
    }
    if (pair <= 0) stripe('edge', from, to, left - 0.45)
    if (pair >= 0) stripe('edge', from, to, right + 0.45)
    if (pair) {
      stripe('median', from, to, pair / 2 - Math.sign(pair) * 0.19)
    } else {
      for (const side of [-1, 1]) stripe('median', from, to, side * 0.19)
    }
    const lanes = pair ? [(left + right) / 2] : [left / 2, right / 2]
    for (const offset of lanes) {
      for (let d = from + 0.6; d < to - 1; d += 8) {
        stripe('lane', d, Math.min(to, d + 3.55), offset)
      }
    }
  }
  for (const [kind, coordinates] of Object.entries(stripes)) {
    if (!coordinates.length) continue
    features.push({
      type: 'Feature',
      properties: { kind, width: kind === 'crossing' ? 0.55 : 0.16 },
      geometry: { type: 'MultiLineString', coordinates },
    })
  }
  return result
}
