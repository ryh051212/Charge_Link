import { ROAD_HALF_WIDTH_BY_CLS, streetTreePositions } from './city3dPlacement.js'
import { clamp3DViewportBounds } from './map3dStyle.js'

export const CITY_DETAIL_ZOOM = 16
const LAT_M = 111200
const MAX_BUILDINGS = 360
const MAX_PARTS = 10000
const WINDOW_BUDGET = 6500

// 分格和窗台均为示意。高度取原始楼高与层数，不按类别猜测缺失楼层。
const WINDOW_TYPES = {
  residential: { spacing: 3.5, width: 0.54, sill: 0.28, top: 0.79 },
  commercial: { spacing: 5, width: 0.91, sill: 0.14, top: 0.9 },
  public_edu: { spacing: 4.2, width: 0.76, sill: 0.22, top: 0.78 },
  work_ind: { spacing: 6, width: 0.82, sill: 0.53, top: 0.84 },
  parking_hub: { spacing: 5, width: 0.8, sill: 0.32, top: 0.69 },
}

// 沿任意方向的墙边按米取垂线，避免经纬度比例不同导致窗带斜切墙面。
function wallParts(ring, lngM, style, close) {
  const windows = []
  const eaves = []
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1]
    const dx = ring[i][0] - x
    const dy = ring[i][1] - y
    const length = Math.hypot(dx * lngM, dy * LAT_M)
    if (length < 2.8) continue
    const nx = -dy * LAT_M / length / lngM
    const ny = dx * lngM / length / LAT_M
    function strip(start, end, depth) {
      const point = (t, d) => [x + dx * t + nx * d, y + dy * t + ny * d]
      const first = point(start, -depth)
      return [[first, point(end, -depth), point(end, depth), point(start, depth), first]]
    }
    eaves.push(strip(0.01, 0.99, 0.24))
    const count = close ? Math.min(24, Math.max(1, Math.floor(length / style.spacing))) : 1
    const width = close ? style.width : 0.83
    for (let j = 0; j < count; j++) {
      const center = (j + 0.5) / count
      const half = width / count / 2
      windows.push(strip(center - half, center + half, 0.16))
    }
  }
  return { windows, eaves }
}

// 仅在凸四边形屋顶内插设备间。凹面、带孔屋顶和窄房不放置，避免设备悬空。
function roofRoom(rings, lngM) {
  const ring = rings[0]
  if (rings.length !== 1 || ring.length !== 5) return null
  let direction = 0
  for (let i = 0; i < 4; i++) {
    const [x, y] = ring[i]
    const [u, v] = ring[i + 1]
    const [a, b] = ring[(i + 2) % 4]
    const turn = Math.sign((u - x) * (b - v) - (v - y) * (a - u))
    if (!turn || (direction && turn !== direction)) return null
    if (Math.hypot((u - x) * lngM, (v - y) * LAT_M) < 9) return null
    direction = turn
  }
  const cx = (ring[0][0] + ring[1][0] + ring[2][0] + ring[3][0]) / 4
  const cy = (ring[0][1] + ring[1][1] + ring[2][1] + ring[3][1]) / 4
  const inset = ring.map(([x, y]) => [cx + (x - cx) * 0.22, cy + (y - cy) * 0.22])
  return [[inset]]
}

export function buildCityDetails(buildingIndex, center, bounds, zoom) {
  const features = []
  const result = { type: 'FeatureCollection', features }
  if (!buildingIndex?.length || zoom < CITY_DETAIL_ZOOM) return result
  const view = clamp3DViewportBounds(bounds, center, zoom)
  if (!view) return result
  const [west, south, east, north] = view
  const lngM = LAT_M * Math.cos(center[1] * Math.PI / 180)
  const nearby = []
  for (const entry of buildingIndex) {
    const [w, s, e, n] = entry.bounds
    if (w > east || e < west || s > north || n < south) continue
    const dx = ((w + e) / 2 - center[0]) * lngM
    const dy = ((s + n) / 2 - center[1]) * LAT_M
    nearby.push({ entry, distance2: dx * dx + dy * dy })
  }
  nearby.sort((a, b) => a.distance2 - b.distance2)

  // 镜头中心优先，按整栋分配预算。相同楼层共用平面坐标，避免每扇窗单独建要素。
  let remaining = MAX_PARTS
  let windowBudget = WINDOW_BUDGET
  for (const { entry, distance2 } of nearby.slice(0, MAX_BUILDINGS)) {
    const { id, f, fz, h, height } = entry.properties
    const roof = h ?? height
    if (id == null || !Number.isFinite(roof) || roof < 2.5 || !Number.isInteger(f) || f < 1 || f > 80) continue
    const style = WINDOW_TYPES[fz] || WINDOW_TYPES.residential
    const close = zoom >= 17 && distance2 < 240 ** 2
    const ring = entry.rings[0]
    // 为外围楼栋保留连续窗带的预算，避免中心高楼占满所有分格。
    let parts = wallParts(ring, lngM, style, close && windowBudget > 0)
    if (close && windowBudget > 0) {
      const cost = parts.windows.length * f
      if (cost > windowBudget) {
        parts = wallParts(ring, lngM, style, false)
        windowBudget = 0
      } else {
        windowBudget -= cost
      }
    }
    const { windows, eaves } = parts
    if (!windows.length) continue
    const room = close && f >= 4 ? roofRoom(entry.rings, lngM) : null
    const cost = windows.length * f + eaves.length + (room ? 1 : 0)
    if (cost > remaining) break
    remaining -= cost
    function add(part, coordinates, base, top) {
      features.push({
        type: 'Feature',
        properties: { id, part, base, height: top },
        geometry: { type: 'MultiPolygon', coordinates },
      })
    }
    const floorHeight = roof / f
    const glazing = fz === 'commercial' ? 'glass' : 'window'
    for (let level = 0; level < f; level++) {
      add(glazing, windows, (level + style.sill) * floorHeight, (level + style.top) * floorHeight)
    }
    add('eave', eaves, roof - 0.24, roof + 0.18)
    if (room) add('roofRoom', room, roof, roof + 1.35)
  }
  return result
}

export function buildStreetTrees(index, placements, center, bounds, zoom) {
  const features = []
  const result = { type: 'FeatureCollection', features }
  const view = clamp3DViewportBounds(bounds, center, zoom)
  if (!view || !index || !placements || zoom < CITY_DETAIL_ZOOM) return result
  const trees = streetTreePositions(index, placements, view)
  if (!trees.length) return result
  const lngM = LAT_M * Math.cos(center[1] * Math.PI / 180)
  // 每一层树冠共用一个要素，不为每棵树单独添加图层。
  function layer(part, radius, base, height) {
    const coordinates = []
    for (const [x, y] of trees) {
      const ring = []
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4
        ring.push([x + radius * Math.cos(angle) / lngM, y + radius * Math.sin(angle) / LAT_M])
      }
      ring.push(ring[0])
      coordinates.push([ring])
    }
    features.push({ type: 'Feature', properties: { part, base, height }, geometry: { type: 'MultiPolygon', coordinates } })
  }
  layer('trunk', 0.24, 0, 2.4)
  layer('crown', 2.35, 2.4, 4.9)
  layer('top', 1.65, 4.9, 5.95)
  return result
}

export function treeColor(dark) {
  return ['match', ['get', 'part'],
    'trunk', dark ? '#665546' : '#856947',
    'crown', dark ? '#254d42' : '#659d80',
    dark ? '#39705c' : '#8dbb8b',
  ]
}

export function cityDetailColor(dark) {
  return ['match', ['get', 'part'],
    'glass', dark ? '#397986' : '#5f91a1',
    'window', dark ? '#536b81' : '#859bab',
    'roofRoom', dark ? '#4b5461' : '#b6c3ca',
    dark ? '#606b78' : '#cad4dc',
  ]
}

// 远景按制图宽度显示，街区近景按魏都纬度和站坪退让采用的估算路宽换算像素。
export const ROAD_CLASS = ['coalesce', ['get', 'cls'], ['get', 'highway'], 'residential']

export function roadWidth(casing) {
  const pixelsPerMeter = 512 * 2 ** 17 / (360 * LAT_M * Math.cos(34.035 * Math.PI / 180))
  const widths = ['match', ROAD_CLASS]
  for (const [cls, half] of Object.entries(ROAD_HALF_WIDTH_BY_CLS)) {
    widths.push(cls, (2 * half + (casing ? 1.4 : 0)) * pixelsPerMeter)
  }
  widths.push(['footway', 'steps', 'path', 'cycleway', 'pedestrian'], casing ? 6 : 4, casing ? 19 : 16)
  return ['interpolate', ['exponential', 2], ['zoom'],
    12, ['match', ROAD_CLASS, ['trunk', 'primary'], casing ? 3.2 : 2, 'secondary', casing ? 2 : 1.2, casing ? 0.8 : 0.4],
    15, ['match', ROAD_CLASS, ['trunk', 'primary'], casing ? 9 : 7, 'secondary', casing ? 6 : 4.5, casing ? 3 : 1.8],
    17, widths,
    21, ['*', 16, widths],
  ]
}

export function landuseColor(dark) {
  return ['match', ['get', 'kind'],
    ['park', 'green', 'horticulture'], dark ? '#152b24' : '#cce6d1',
    'forest', dark ? '#10251e' : '#b8d9c0',
    'recreation', dark ? '#192d29' : '#d9eadb',
    ['school', 'education'], dark ? '#202333' : '#e3e7f1',
    ['commercial', 'entertainment'], dark ? '#2a2226' : '#f3e9e2',
    'residential', dark ? '#1c1d24' : '#eeeae4',
    'medical', dark ? '#2e2129' : '#f2e1e5',
    dark ? '#141417' : '#ebeff5',
  ]
}

export function roadColor(dark) {
  return ['interpolate', ['linear'], ['zoom'],
    14, dark ? '#24252b' : '#ffffff',
    17, ['match', ROAD_CLASS,
      ['trunk', 'primary', 'secondary', 'tertiary'], dark ? '#353d49' : '#aebac5',
      ['footway', 'steps', 'path', 'cycleway', 'pedestrian'], dark ? '#544c44' : '#e6d8c7',
      dark ? '#2b3039' : '#cbd3d9',
    ],
  ]
}
