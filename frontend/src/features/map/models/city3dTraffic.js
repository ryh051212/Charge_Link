import { ROAD_HALF_WIDTH_BY_CLS } from './city3dPlacement.js'

export const TRAFFIC_ZOOM = 15
export const MAX_CARS = 160

// 只在明确的机动车道上布车。道路归档缺少单行信息时，按双向靠右示意。
const ROAD_SPEED = {
  motorway: 1.45, trunk: 1.3, primary: 1.15, secondary: 1, tertiary: 0.9,
  unclassified: 0.75, residential: 0.62, service: 0.5,
}

export function buildTrafficPaths(roads, center, bounds, loadPct, speedKmh) {
  const [lng, lat] = center
  const mx = 111320 * Math.cos(lat * Math.PI / 180)
  const my = 111320
  const [west, south, east, north] = bounds
  const radius = Math.max((east - west) * mx, (north - south) * my) / 2 + 80
  const density = 0.32 + loadPct / 100
  const speed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 36 - 0.12 * loadPct
  const paths = []
  for (const [id, road] of (roads?.features || []).entries()) {
    const cls = road.properties?.cls ?? road.properties?.highway
    const factor = ROAD_SPEED[cls]
    if (!factor) continue
    const { type, coordinates } = road.geometry || {}
    if (type !== 'LineString' && type !== 'MultiLineString') continue
    const lines = type === 'LineString' ? [coordinates] : coordinates
    const oneWay = String(road.properties?.oneway ?? '')
    let directions = [1, -1]
    if (['1', 'yes', 'true'].includes(oneWay)) directions = [1]
    if (oneWay === '-1') directions = [-1]
    for (const line of lines) {
      const points = []
      let length = 0
      let distance = Infinity
      let nearest = 0
      for (const [x, y] of line) {
        const px = (x - lng) * mx
        const py = (y - lat) * my
        const prev = points.at(-1)
        if (prev) {
          const dx = px - prev.x
          const dy = py - prev.y
          const size = Math.hypot(dx, dy)
          if (size < 0.1) continue
          const t = Math.max(0, Math.min(1, -(prev.x * dx + prev.y * dy) / (size * size)))
          const dist = Math.hypot(prev.x + t * dx, prev.y + t * dy)
          if (dist < distance) {
            distance = dist
            nearest = length + size * t
          }
          length += size
        }
        points.push({ x: px, y: py, at: length })
      }
      if (distance > radius || length < 28) continue
      const start = Math.max(0, nearest - radius)
      const span = Math.min(length, nearest + radius) - start
      const count = Math.max(1, Math.round(span * density * factor / 85))
      for (const direction of directions) {
        const phase = ((id + 1) * 0.618 + direction * 0.21) % 1
        paths.push({
          points, start, span, count, phase, direction, distance,
          speed: speed / 3.6 * factor, lane: Math.min(3.5, ROAD_HALF_WIDTH_BY_CLS[cls] * 0.42),
        })
      }
    }
  }
  paths.sort((a, b) => a.distance - b.distance)
  const cars = []
  for (const path of paths) {
    for (let i = 0; i < path.count; i++) {
      cars.push({ path, offset: (i + path.phase) * path.span / path.count, paint: i + Math.floor(path.phase * 100) })
      if (cars.length === MAX_CARS) return cars
    }
  }
  return cars
}

function pointAt(path, at) {
  const { points } = path
  let low = 0
  let high = points.length - 1
  while (high - low > 1) {
    const mid = (low + high) >> 1
    if (points[mid].at > at) high = mid
    else low = mid
  }
  const a = points[low]
  const b = points[high]
  const t = (at - a.at) / (b.at - a.at)
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
}

export function carPose({ path, offset }, seconds) {
  const along = (offset + seconds * path.speed) % path.span
  const at = path.start + (path.direction === 1 ? along : path.span - along)
  const point = pointAt(path, at)
  // 车头车尾各取一个采样点，经过折线拐点时渐转。
  const front = pointAt(path, at + 2 * path.direction)
  const rear = pointAt(path, at - 2 * path.direction)
  const angle = Math.atan2(front.y - rear.y, front.x - rear.x)
  return {
    x: point.x + path.lane * Math.sin(angle),
    y: point.y - path.lane * Math.cos(angle),
    angle,
  }
}
