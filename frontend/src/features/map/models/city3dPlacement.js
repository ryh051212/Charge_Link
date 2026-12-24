import { pointInPolygonRings } from './hexGrid.js'
import { DISTRICT_RADIUS_M, THEATER_KEY } from './xuduDistrict.js'

export const STATION_DETAIL_ZOOM = 17
export const STATION_BAYS_PER_PAGE = 16

const LAT_M = 111200
const LNG_M = LAT_M * Math.cos(34.035 * Math.PI / 180)
const PLACEMENT_SCALES = [1, 0.85, 0.72, 0.6, 0.48, 0.36, 0.25]

// 按 OSM 道路等级估算半幅路宽（米），确保露天充电车位完全退让出机动车道与路口
export const ROAD_HALF_WIDTH_BY_CLS = {
  motorway: 14,
  trunk: 13,
  primary: 10.5,
  secondary: 8.5,
  tertiary: 6.5,
  unclassified: 5.2,
  residential: 4.8,
  service: 4.2,
  standard_gauge: 7.5,
}

export function stationPadSize(totalGuns) {
  const count = Math.min(STATION_BAYS_PER_PAGE, Math.max(1, totalGuns))
  const rows = count > 6 ? 2 : 1
  return {
    rows,
    columns: Math.ceil(count / rows),
    halfWidth: Math.ceil(count / rows) * 1.48 + 0.65,
    halfDepth: rows === 2 ? 9.2 : 5.8,
  }
}

// 空间匹配只负责模型展示坐标，不修改站点的业务经纬度。
function localPoint([lng, lat], origin, angle = 0) {
  const x = (lng - origin[0]) * LNG_M
  const y = (lat - origin[1]) * LAT_M
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [x * c + y * s, -x * s + y * c]
}

function geoPoint(origin, x, y, angle) {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [origin[0] + (x * c - y * s) / LNG_M, origin[1] + (x * s + y * c) / LAT_M]
}

function indexPolygons(data) {
  const entries = []
  for (const f of data?.features || []) {
    const type = f.geometry?.type
    if (type !== 'Polygon' && type !== 'MultiPolygon') continue
    const polygons = type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
    for (const rings of polygons) {
      if (!rings[0] || rings[0].length < 4) continue
      const xs = rings[0].map(p => p[0])
      const ys = rings[0].map(p => p[1])
      const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      entries.push({ rings, bounds, properties: f.properties || {}, area: (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]) })
    }
  }
  return entries
}

function overlaps([a, b, c, d], [w, s, e, n]) {
  return a <= e && c >= w && b <= n && d >= s
}

function bufferedPoint([lng, lat], meters) {
  return [lng - meters / LNG_M, lat - meters / LAT_M, lng + meters / LNG_M, lat + meters / LAT_M]
}

function contains(entry, point) {
  return overlaps(entry.bounds, [...point, ...point]) && pointInPolygonRings(point, entry.rings)
}

function wallHeading(ring) {
  let length = 0
  let angle = 0
  for (let i = 1; i < ring.length; i += 1) {
    const [dx, dy] = localPoint(ring[i], ring[i - 1])
    const size = Math.hypot(dx, dy)
    if (size <= length) continue
    length = size
    angle = Math.atan2(dy, dx)
  }
  // 统一同一轴线的相反方向，使相邻建筑里的车位编号方向一致。
  return (angle + 1.5 * Math.PI) % Math.PI - Math.PI / 2
}

function indexLineSegments(data, { skipFootways = true, defaultHalfWidth = 5.0 } = {}) {
  const segments = []
  for (const f of data?.features || []) {
    const cls = String(f.properties?.cls || '')
    if (skipFootways && ['footway', 'cycleway', 'steps', 'pedestrian', 'path'].includes(cls)) continue
    const type = f.geometry?.type
    if (type !== 'LineString' && type !== 'MultiLineString') continue
    const halfWidth = ROAD_HALF_WIDTH_BY_CLS[cls] ?? defaultHalfWidth
    const lines = type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates
    for (const line of lines) {
      for (let i = 1; i < line.length; i += 1) {
        const a = line[i - 1]
        const b = line[i]
        const [dx, dy] = localPoint(b, a)
        const length2 = dx ** 2 + dy ** 2
        if (length2 < 4) continue
        const bounds = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]
        segments.push({ a, b, dx, dy, length2, bounds, halfWidth, cls })
      }
    }
  }
  return segments
}

function nearestRoadHeading(segments, origin) {
  const bounds = bufferedPoint(origin, 110)
  let nearest = 110 ** 2
  let angle = 0
  for (const road of segments) {
    if (!overlaps(bounds, road.bounds)) continue
    const [x, y] = localPoint(origin, road.a)
    const { dx, dy, length2 } = road
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / length2))
    const distance = (x - t * dx) ** 2 + (y - t * dy) ** 2
    if (distance >= nearest) continue
    nearest = distance
    angle = Math.atan2(dy, dx)
    if (dx * y - dy * x < 0) angle += Math.PI
  }
  return angle
}

function segmentTouchesBox(a, b, w, h) {
  let start = 0
  let end = 1
  for (const [axis, half] of [[0, w], [1, h]]) {
    const delta = b[axis] - a[axis]
    if (Math.abs(delta) < 1e-8) {
      if (Math.abs(a[axis]) > half) return false
      continue
    }
    const near = (-half - a[axis]) / delta
    const far = (half - a[axis]) / delta
    start = Math.max(start, Math.min(near, far))
    end = Math.min(end, Math.max(near, far))
    if (start > end) return false
  }
  return true
}

function footprintFits({ center, angle, width, depth, nearby, host, roadSegments = [], waterPolygons = [], waterLines = [] }) {
  const radius = Math.hypot(width, depth)
  const bounds = bufferedPoint(center, radius)

  // 1. 校验建筑与地标轮廓：室内站须位于宿主轮廓内，露天站严禁侵入建筑
  for (const entry of nearby) {
    if (!overlaps(bounds, entry.bounds)) continue
    const inside = contains(entry, center)
    if (entry === host && !inside) return false
    if (entry !== host && inside) return false
    for (const ring of entry.rings) {
      const localRing = ring.map(p => localPoint(p, center, angle))
      for (let i = 1; i < localRing.length; i += 1) {
        if (segmentTouchesBox(localRing[i - 1], localRing[i], width, depth)) return false
      }
    }
  }
  if (host) return contains(host, center)

  // 2. 露天站严禁落入机动车道、路口或铁路路基
  if (roadSegments.length > 0) {
    const roadBounds = bufferedPoint(center, radius + 16)
    for (const seg of roadSegments) {
      if (!overlaps(roadBounds, seg.bounds)) continue
      const la = localPoint(seg.a, center, angle)
      const lb = localPoint(seg.b, center, angle)
      const padMargin = seg.halfWidth + 0.6
      if (segmentTouchesBox(la, lb, width + padMargin, depth + padMargin)) return false
    }
  }

  // 3. 露天站严禁落入河湖水体
  if (waterPolygons.length > 0) {
    for (const wPoly of waterPolygons) {
      if (!overlaps(bounds, wPoly.bounds)) continue
      if (contains(wPoly, center)) return false
      for (const ring of wPoly.rings) {
        // 长河道可跨越全区，先排除与局部矩形包围盒分离的岸线段。
        const reach = Math.hypot(width + 1, depth + 1)
        const [w, s, e, n] = bufferedPoint(center, reach)
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1]
          const b = ring[i]
          if (Math.max(a[0], b[0]) < w || Math.min(a[0], b[0]) > e) continue
          if (Math.max(a[1], b[1]) < s || Math.min(a[1], b[1]) > n) continue
          if (segmentTouchesBox(localPoint(a, center, angle), localPoint(b, center, angle), width + 1, depth + 1)) return false
        }
      }
    }
  }
  if (waterLines.length > 0) {
    const waterBounds = bufferedPoint(center, radius + 10)
    for (const seg of waterLines) {
      if (!overlaps(waterBounds, seg.bounds)) continue
      const la = localPoint(seg.a, center, angle)
      const lb = localPoint(seg.b, center, angle)
      if (segmentTouchesBox(la, lb, width + 6.5, depth + 6.5)) return false
    }
  }

  return true
}

// 按距原点由近及远生成退让偏移序列（优先沿道路法线方向移出路面进入侧翼空地）
const OUTDOOR_CANDIDATE_OFFSETS = (() => {
  const pts = []
  const ys = [0, 6, -6, 11, -11, 16, -16, 22, -22, 28, -28, 35, -35]
  const xs = [0, 6, -6, 12, -12, 18, -18, 25, -25]
  for (const y of ys) {
    for (const x of xs) {
      if (Math.hypot(x, y) <= 42) pts.push([x, y])
    }
  }
  pts.sort((a, b) => (a[0] ** 2 + a[1] ** 2) - (b[0] ** 2 + b[1] ** 2))
  return pts
})()

const INDOOR_CANDIDATE_OFFSETS = [[0, 0], [0, 5], [5, 0], [-5, 0], [0, -5], [0, 10], [-10, 0], [10, 0], [0, -10]]

function fitPlacement(origin, angle, totalGuns, nearby, host, roadSegments, waterPolygons, waterLines, theaterConflict) {
  const { halfWidth, halfDepth } = stationPadSize(totalGuns)
  let offsets = host ? INDOOR_CANDIDATE_OFFSETS : OUTDOOR_CANDIDATE_OFFSETS
  // 剧院半深 45 米，原有 42 米搜索范围可能无法将整块站坪移出建筑。
  if (theaterConflict) {
    offsets = [...offsets]
    for (let radius = 42; radius <= 60; radius += 3) {
      for (let i = 0; i < 24; i++) {
        const theta = i * Math.PI / 12
        offsets.push([radius * Math.cos(theta), radius * Math.sin(theta)])
      }
    }
  }
  for (const scale of PLACEMENT_SCALES) {
    for (const [x, y] of offsets) {
      const center = geoPoint(origin, x, y, angle)
      if (!footprintFits({
        center,
        angle,
        width: halfWidth * scale + 0.15,
        depth: halfDepth * scale + 0.15,
        nearby,
        host,
        roadSegments: host ? [] : roadSegments,
        waterPolygons: host ? [] : waterPolygons,
        waterLines: host ? [] : waterLines,
      })) continue
      return { center, headingRad: angle, scale }
    }
  }
  return null
}

// 同一区域内的站坪、窗带和行道树共用轮廓和线段索引。
export function indexCityGeometry({ buildings, landmarks, roads, water, landuse }) {
  return {
    buildingIndex: indexPolygons(buildings),
    // 排除覆盖多省的背景绿地，避免把整个城区当作公园种树。
    gardens: indexPolygons(landuse).filter(({ properties, bounds: [w, s, e, n] }) =>
      ['park', 'forest', 'green', 'horticulture'].includes(properties.kind) && e - w < 0.1 && n - s < 0.1),
    landmarkParts: indexPolygons(landmarks),
    roadSegments: indexLineSegments(roads),
    waterPolygons: indexPolygons(water),
    waterLines: indexLineSegments(water, { skipFootways: false, defaultHalfWidth: 6.5 }),
  }
}

// 树位沿道路线段等距取样，沿用站坪的避让检查。树冠半径与间距只用于显示。
export function streetTreePositions(index, placements, view) {
  const { buildingIndex, landmarkParts, roadSegments, waterLines, waterPolygons } = index
  const [w, s, e, n] = view
  const margin = [w - 30 / LNG_M, s - 30 / LAT_M, e + 30 / LNG_M, n + 30 / LAT_M]
  const nearby = buildingIndex.filter(entry => overlaps(margin, entry.bounds))
  nearby.push(...landmarkParts)
  const roads = roadSegments.filter(seg => overlaps(margin, seg.bounds))
  const rivers = waterLines.filter(seg => overlaps(margin, seg.bounds))
  const lakes = waterPolygons.filter(poly => overlaps(margin, poly.bounds))
  const stations = Array.from(placements.values()).filter(p => overlaps(margin, [...p.center, ...p.center]))
  const trees = []
  function canPlant(center, angle) {
    if (stations.some(p => Math.hypot(...localPoint(center, p.center)) < 19)) return false
    if (trees.some(p => Math.abs(p[0] - center[0]) * LNG_M < 6 && Math.abs(p[1] - center[1]) * LAT_M < 6)) return false
    return footprintFits({
      center, angle, width: 2.5, depth: 2.5, nearby, roadSegments: roads, waterPolygons: lakes, waterLines: rivers,
    })
  }
  for (const { a, dx, dy, length2, halfWidth, cls } of roads) {
    if (!['trunk', 'primary', 'secondary', 'tertiary'].includes(cls)) continue
    const length = Math.sqrt(length2)
    const angle = Math.atan2(dy, dx)
    for (let along = 6; along < length - 4; along += 10) {
      for (const side of [-1, 1]) {
        const center = geoPoint(a, along, side * (halfWidth + 3.6), angle)
        if (!overlaps(view, [...center, ...center])) continue
        if (!canPlant(center, angle)) continue
        // 第三个值指向路面，供路灯的悬臂定向，坐标仍为经纬度。
        trees.push([...center, angle - side * Math.PI / 2])
        if (trees.length >= 240) return trees
      }
    }
  }
  // 林地和公园按固定米制网格错落采样，保留内环空地，和路边树共用上限。
  for (const garden of index.gardens) {
    const [x0, y0, x1, y1] = garden.bounds
    if (!overlaps(view, garden.bounds)) continue
    const spacing = garden.properties.kind === 'forest' ? 11 : 17
    const startX = Math.floor(Math.max(w, x0) * LNG_M / spacing)
    const startY = Math.floor(Math.max(s, y0) * LAT_M / spacing)
    for (let i = startX; i * spacing < Math.min(e, x1) * LNG_M; i++) {
      for (let j = startY; j * spacing < Math.min(n, y1) * LAT_M; j++) {
        const x = (i * spacing + (i * 17 + j * 7) % 9) / LNG_M
        const y = (j * spacing + (j * 23 + i * 13) % 11) / LAT_M
        const center = [x, y]
        if (x > e || y > n || x < w || y < s || !contains(garden, center) || !canPlant(center, 0)) continue
        trees.push(center)
        if (trees.length >= 240) return trees
      }
    }
  }
  return trees
}

export function buildStationModelPlacements(input = {}) {
  const { stations = [], district } = input
  const { buildingIndex, landmarkParts, roadSegments, waterPolygons, waterLines } = input.index || indexCityGeometry(input)
  const theater = district && indexPolygons({ features: [district.footprint] })[0]
  const placements = new Map()
  const hitFeatures = []

  for (const station of stations) {
    const origin = station.coordinates || [station.lng, station.lat]
    const id = String(station.id ?? '')
    if (!id || !origin.every(Number.isFinite)) continue
    const inDistrict = Boolean(district && district.distance(origin) <= DISTRICT_RADIUS_M)
    const bounds = bufferedPoint(origin, inDistrict ? 100 : 72)
    const nearby = buildingIndex.filter(entry => overlaps(bounds, entry.bounds))
    const host = nearby.filter(entry => contains(entry, origin)).sort((a, b) => {
      const aMatches = a.properties.n === station.hostBuildingName || a.properties.cl === station.hostBuildingName
      const bMatches = b.properties.n === station.hostBuildingName || b.properties.cl === station.hostBuildingName
      return Number(bMatches) - Number(aMatches) || a.area - b.area
    })[0]
    const nearbyLandmarks = landmarkParts.filter(entry => overlaps(bounds, entry.bounds))
    const landmark = nearbyLandmarks.filter(entry => entry.properties.key && contains(entry, origin))
      .sort((a, b) => (a.properties.base || 0) - (b.properties.base || 0) || b.area - a.area)[0]
    const theaterConflict = inDistrict && station.placementType === 'outdoor_canopy'
      && (landmark?.properties.key === THEATER_KEY || contains(theater, origin))
    const indoor = !station.isProposed && !theaterConflict && Boolean(host || landmark || station.placementType === 'underground_or_indoor')
    if (inDistrict && !indoor) nearbyLandmarks.push(theater)
    const footprint = indoor ? (host || landmark) : null
    const heading = footprint ? wallHeading(footprint.rings[0]) : nearestRoadHeading(roadSegments, origin)
    const gunCount = (Number(station.dcGuns) || 0) + (Number(station.acGuns) || 0) || Number(station.gunCount) || 1
    const nearbyRoads = footprint ? [] : roadSegments.filter(seg => overlaps(bounds, seg.bounds))
    const nearbyWaterPolys = footprint ? [] : waterPolygons.filter(wp => overlaps(bounds, wp.bounds))
    const nearbyWaterLines = footprint ? [] : waterLines.filter(wl => overlaps(bounds, wl.bounds))
    const spot = fitPlacement(
      origin,
      heading,
      gunCount,
      footprint ? [footprint] : [...nearby, ...nearbyLandmarks],
      footprint,
      nearbyRoads,
      nearbyWaterPolys,
      nearbyWaterLines,
      theaterConflict,
    )
    if (!spot && !indoor) continue
    const model = spot || { center: origin, headingRad: heading, scale: 0.13 }
    let roofHeight = Math.max(0, Number(station.hostBuildingHeightM) || 0)
    const hostIds = host && indoor && host.properties.id != null ? [host.properties.id] : []
    const landmarkKey = indoor ? landmark?.properties.key : null
    const occluders = hostIds.length ? buildingIndex.filter(entry => hostIds.includes(entry.properties.id)) : []
    if (landmarkKey) occluders.push(...landmarkParts.filter(entry => entry.properties.key === landmarkKey))
    for (const entry of occluders) {
      const height = Number(entry.properties.h ?? entry.properties.height) || 10
      roofHeight = Math.max(roofHeight, height)
      hitFeatures.push({
        type: 'Feature',
        properties: { stationId: id, height, base: entry.properties.base || 0 },
        geometry: { type: 'Polygon', coordinates: entry.rings },
      })
    }
    placements.set(id, {
      ...model, indoor, roofHeight, hostIds, landmarkKey,
      inDistrict,
      offsetM: Math.round(Math.hypot(...localPoint(model.center, origin))),
      hostName: station.hostBuildingName || host?.properties.n || landmark?.properties.name || '',
      hasHost: occluders.length > 0,
    })
  }
  return { placements, indoorHits: { type: 'FeatureCollection', features: hitFeatures } }
}
