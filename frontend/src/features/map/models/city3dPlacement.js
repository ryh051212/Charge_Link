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

const PATH_CLASSES = new Set(['footway', 'cycleway', 'steps', 'pedestrian', 'path'])
const GARDEN_KINDS = new Set(['park', 'forest', 'green', 'horticulture'])
const EXCLUDED_KINDS = new Set([...GARDEN_KINDS, 'recreation', 'cemetery', 'military', 'pedestrian'])

// 与近景道路外沿共用同一套米制宽度。步道和未分类线按 17 级的 6 和 19 像素估算。
export function roadCasingHalfWidth(cls) {
  if (PATH_CLASSES.has(cls)) return 1.5
  const half = ROAD_HALF_WIDTH_BY_CLS[cls]
  if (half == null) return 4.7
  return half + (half >= 6.5 ? 4.3 : 1.4)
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

function indexLineSegments(data, water = false) {
  const segments = []
  for (const f of data?.features || []) {
    const cls = f.properties?.cls ?? f.properties?.highway ?? 'residential'
    const type = f.geometry?.type
    if (type !== 'LineString' && type !== 'MultiLineString') continue
    const halfWidth = water ? 6.5 : (ROAD_HALF_WIDTH_BY_CLS[cls] ?? roadCasingHalfWidth(cls))
    const lines = type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates
    for (const line of lines) {
      for (let i = 1; i < line.length; i += 1) {
        const a = line[i - 1]
        const b = line[i]
        const [dx, dy] = localPoint(b, a)
        const length2 = dx ** 2 + dy ** 2
        if (length2 === 0) continue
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
    if (PATH_CLASSES.has(road.cls) || road.cls === 'standard_gauge' || !overlaps(bounds, road.bounds)) continue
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

function crossesBoundary(entry, center, angle, width, depth, [w, s, e, n]) {
  for (const ring of entry.rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]
      const b = ring[i]
      if (Math.max(a[0], b[0]) < w || Math.min(a[0], b[0]) > e) continue
      if (Math.max(a[1], b[1]) < s || Math.min(a[1], b[1]) > n) continue
      if (segmentTouchesBox(localPoint(a, center, angle), localPoint(b, center, angle), width, depth)) return true
    }
  }
  return false
}

// 从墙外少许开始检查，在两楼之间为对向外挑构件也预留同样的进深。
export function facadeHasClearance(a, b, outward, projection, buildings) {
  const [dx, dy] = localPoint(b, a)
  const angle = Math.atan2(dy, dx)
  const width = Math.hypot(dx, dy) / 2
  const depth = projection + 0.05
  const center = geoPoint(a, width, outward * (depth + 0.04), angle)
  const bounds = bufferedPoint(center, Math.hypot(width, depth))
  return clearOfBuildings(buildings, center, angle, width, depth, bounds)
}

function clearOfBuildings(buildings, center, angle, width, depth, bounds) {
  for (const entry of buildings) {
    if (!overlaps(bounds, entry.bounds)) continue
    if (contains(entry, center) || crossesBoundary(entry, center, angle, width, depth, bounds)) return false
  }
  return true
}

function footprintFits({ center, angle, width, depth, nearby, host, roadSegments, waterPolygons, waterLines, station = false }) {
  // 树可栽在人行道上，站坪需退到人行道外。斜向站坪按扩大后的对角线筛选路段。
  for (const lines of [roadSegments, waterLines]) {
    for (const seg of lines) {
      let margin = seg.halfWidth
      if (lines === roadSegments) margin = (station ? roadCasingHalfWidth(seg.cls) : seg.halfWidth) + 0.6
      const reach = Math.hypot(width + margin, depth + margin)
      if (!overlaps(bufferedPoint(center, reach), seg.bounds)) continue
      const a = localPoint(seg.a, center, angle)
      const b = localPoint(seg.b, center, angle)
      if (segmentTouchesBox(a, b, width + margin, depth + margin)) return false
    }
  }

  const bounds = bufferedPoint(center, Math.hypot(width, depth))
  if (host && (!contains(host, center) || crossesBoundary(host, center, angle, width, depth, bounds))) return false
  if (!clearOfBuildings(nearby, center, angle, width, depth, bounds)) return false
  const bank = bufferedPoint(center, Math.hypot(width + 1, depth + 1))
  for (const entry of waterPolygons) {
    if (!overlaps(bank, entry.bounds)) continue
    if (contains(entry, center) || crossesBoundary(entry, center, angle, width + 1, depth + 1, bank)) return false
  }
  return true
}

// 只在有限范围内搜索。优先沿道路法线向同侧退让，比例每缩小 10% 相当于多移动 5 米。
function placementCandidates(radius, step, scales) {
  const candidates = []
  for (let x = 0; x <= radius; x += step) {
    for (let y = 0; y <= radius; y += step) {
      const distance = Math.hypot(x, y)
      if (distance > radius) continue
      for (const scale of scales) {
        const cost = distance + (1 - scale) * 50
        for (const dx of x ? [x, -x] : [0]) {
          for (const dy of y ? [y, -y] : [0]) candidates.push({ dx, dy, scale, cost })
        }
      }
    }
  }
  return candidates.sort((a, b) => a.cost - b.cost || b.scale - a.scale)
}

const OUTDOOR = placementCandidates(42, 3, PLACEMENT_SCALES)
const INDOOR = placementCandidates(10, 1, PLACEMENT_SCALES)
// 剧院基座半深 45 米，需要比普通地块更大的搜索范围。
const THEATER = placementCandidates(60, 3, PLACEMENT_SCALES)

function fitPlacement(origin, heading, size, candidates, obstacles, manualAngle) {
  // 手动旋转只改变站坪朝向，空地搜索仍沿道路方向，避免围绕点击点画圆。
  const angles = Number.isFinite(manualAngle) ? [manualAngle] : [heading, heading + Math.PI / 2]
  for (const { dx, dy, scale } of candidates) {
    const center = geoPoint(origin, dx, dy, heading)
    const width = size.halfWidth * scale + 0.15
    const depth = size.halfDepth * scale + 0.15
    for (const angle of angles) {
      if (footprintFits({ center, angle, width, depth, ...obstacles, station: true })) {
        return { center, headingRad: angle, scale }
      }
    }
  }
  return null
}

function occupiedPad({ center, headingRad, scale }, size) {
  const w = size.halfWidth * scale + 0.5
  const h = size.halfDepth * scale + 0.5
  const ring = [[-w, -h], [w, -h], [w, h], [-w, h], [-w, -h]]
    .map(([x, y]) => geoPoint(center, x, y, headingRad))
  return { rings: [ring], bounds: bufferedPoint(center, Math.hypot(w, h)) }
}

// 同一区域内的站坪、窗带和行道树共用轮廓和线段索引。
export function indexCityGeometry({ buildings, landmarks, roads, water, landuse }) {
  // 排除跨省背景绿地，保留地块内环，避免把全城当作公园。
  const excludedLand = indexPolygons(landuse).filter(({ properties, bounds: [w, s, e, n] }) =>
    EXCLUDED_KINDS.has(properties.kind) && (properties.kind !== 'green' || (e - w < 0.1 && n - s < 0.1)))
  return {
    buildingIndex: indexPolygons(buildings),
    excludedLand,
    gardens: excludedLand.filter(entry => GARDEN_KINDS.has(entry.properties.kind)),
    landmarkParts: indexPolygons(landmarks),
    roadSegments: indexLineSegments(roads),
    waterPolygons: indexPolygons(water),
    waterLines: indexLineSegments(water, true),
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
  const { buildingIndex, landmarkParts, roadSegments, waterPolygons, waterLines, excludedLand } = input.index || indexCityGeometry(input)
  const theater = district && indexPolygons({ features: [district.footprint] })[0]
  const placements = new Map(input.base?.placements)
  const hitFeatures = input.base ? [...input.base.indoorHits.features] : []

  // 既有站优先占位，拟建站旋转时也要避开这些轮廓。
  const occupied = input.base ? [...input.base.occupied] : []
  const ordered = [...stations].sort((a, b) => {
    if (Boolean(a.isProposed) !== Boolean(b.isProposed)) return a.isProposed ? 1 : -1
    return String(a.id).localeCompare(String(b.id))
  })
  for (const station of ordered) {
    const origin = station.coordinates || [station.lng, station.lat]
    const id = String(station.id ?? '')
    if (!id || !Number.isFinite(origin[0]) || !Number.isFinite(origin[1])) continue
    const inDistrict = Boolean(district && district.distance(origin) <= DISTRICT_RADIUS_M)
    // 最远退让距离加上站坪半对角线和最宽道路外缘。
    const bounds = bufferedPoint(origin, 100)
    const nearby = buildingIndex.filter(entry => overlaps(bounds, entry.bounds))
    const host = nearby.filter(entry => contains(entry, origin)).sort((a, b) => {
      const aMatches = a.properties.n === station.hostBuildingName || a.properties.cl === station.hostBuildingName
      const bMatches = b.properties.n === station.hostBuildingName || b.properties.cl === station.hostBuildingName
      return Number(bMatches) - Number(aMatches) || a.area - b.area
    })[0]
    const nearbyLandmarks = landmarkParts.filter(entry => overlaps(bounds, entry.bounds))
    const landmark = nearbyLandmarks.filter(entry => entry.properties.key && contains(entry, origin))
      .sort((a, b) => (a.properties.base || 0) - (b.properties.base || 0) || b.area - a.area)[0]
    const indoor = !station.isProposed && (station.placementType === 'underground_or_indoor'
      || (!station.placementType && Boolean(host || landmark)))
    const footprint = indoor ? (host || landmark) : null
    const theaterConflict = !indoor && (landmark?.properties.key === THEATER_KEY || (inDistrict && contains(theater, origin)))
    if (inDistrict && !indoor) nearbyLandmarks.push(theater)
    const manualAngle = station.isProposed ? station.headingRad : null
    const heading = footprint ? wallHeading(footprint.rings[0]) : nearestRoadHeading(roadSegments, origin)
    const gunCount = (Number(station.dcGuns) || 0) + (Number(station.acGuns) || 0) || Number(station.gunCount) || 1
    const size = stationPadSize(gunCount)
    const inRange = entry => overlaps(bounds, entry.bounds)
    // 具体建筑轮廓比整片公园、绿地分区更精确，剖视可用其内部空间。
    const blocked = excludedLand.filter(entry => inRange(entry)
      && !(footprint && GARDEN_KINDS.has(entry.properties.kind)))
    const obstacles = {
      host: footprint,
      nearby: [...blocked, ...occupied.filter(inRange)],
      roadSegments: roadSegments.filter(inRange),
      waterPolygons: waterPolygons.filter(inRange),
      waterLines: waterLines.filter(inRange),
    }
    if (!footprint) obstacles.nearby.push(...nearby, ...nearbyLandmarks)
    let candidates = footprint ? INDOOR : OUTDOOR
    if (theaterConflict) candidates = THEATER
    const model = fitPlacement(origin, heading, size, candidates, obstacles, manualAngle)
    if (!model) continue
    occupied.push(occupiedPad(model, size))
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
      hostName: indoor ? (station.hostBuildingName || host?.properties.n || landmark?.properties.name || '') : '',
      hasHost: occluders.length > 0,
    })
  }
  return { placements, occupied, indoorHits: { type: 'FeatureCollection', features: hitFeatures } }
}
