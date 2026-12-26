import { facadeHasClearance, ROAD_HALF_WIDTH_BY_CLS, roadCasingHalfWidth, streetTreePositions } from './city3dPlacement.js'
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
  const walls = []
  const windows = []
  const eaves = []
  const piers = []
  const frames = []
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1]
    const dx = ring[i][0] - x
    const dy = ring[i][1] - y
    const length = Math.hypot(dx * lngM, dy * LAT_M)
    if (length < 2.8) continue
    const nx = -dy * LAT_M / length / lngM
    const ny = dx * lngM / length / LAT_M
    const point = (t, d) => [x + dx * t + nx * d, y + dy * t + ny * d]
    function strip(start, end, depth) {
      const first = point(start, -depth)
      return [[first, point(end, -depth), point(end, depth), point(start, depth), first]]
    }
    eaves.push(strip(0.003, 0.997, 0.32))
    if (close && length >= 6) {
      const inset = Math.min(0.08, 0.48 / length)
      piers.push(strip(0.006, inset, 0.23), strip(1 - inset, 0.994, 0.23))
    }
    const count = close ? Math.min(24, Math.max(1, Math.floor(length / style.spacing))) : 1
    if (close && length >= 10) walls.push({ length, count, point })
    const width = close ? style.width : 0.83
    for (let j = 0; j < count; j++) {
      const center = (j + 0.5) / count
      const half = width / count / 2
      windows.push(strip(center - half, center + half, 0.14))
      if (close && length / count > 3) {
        const split = 0.06 / length
        frames.push(strip(center - split, center + split, 0.205))
      }
    }
  }
  return { windows, eaves, piers, frames, walls }
}

// 原始轮廓有两种绕向。以首点为原点计算有向面积，确定墙外一侧。
function facadeAccents({ ring, walls, f, fz, roof }, buildings) {
  const [x, y] = ring[0]
  let area = 0
  for (let i = 1; i < ring.length; i++) {
    const [a, b] = ring[i - 1]
    const [c, d] = ring[i]
    area += (a - x) * (d - y) - (c - x) * (b - y)
  }
  if (!area) return []
  const outward = -Math.sign(area)
  const storey = roof / f
  const rows = []
  function row(part, coordinates, base, top) {
    if (coordinates.length) rows.push({ part, coordinates, base, top })
  }

  // 首层入口与窗格对齐。长条住宅允许两侧入口，短边不重复设门。
  let entrances = 0
  for (const { length, count, point } of walls.sort((a, b) => b.length - a.length)) {
    const bay = length / count
    const at = (u, v) => point(u / length, outward * v)
    function panel(left, right, front, back = -0.08) {
      const start = at(left, back)
      return [[start, at(right, back), at(right, front), at(left, front), start]]
    }
    if (!facadeHasClearance(at(1, 0), at(length - 1, 0), outward, 1.65, buildings)) continue
    const fins = []
    if (fz === 'public_edu' || fz === 'commercial') {
      for (let i = 1; i < count; i++) {
        fins.push(panel(bay * i - 0.13, bay * i + 0.13, 0.52))
      }
    }
    if (fz === 'commercial') {
      const jambs = []
      for (let i = 0; i < count; i++) {
        const mid = (i + 0.5) * bay
        jambs.push(panel(mid - 0.09, mid + 0.09, 0.54))
      }
      if (f > 1) row('trim', fins, storey * 0.96, roof - 0.32)
      row('stone', fins, 0.04, storey * 0.82)
      row('reveal', jambs, 0.04, storey * 0.82)
      row('trim', [panel(1, length - 1, 0.47)], storey * 0.62, storey * 0.66)
      row('shopfront', [panel(1, length - 1, 0.36)], 0.06, storey * 0.82)
      row('canopy', [panel(1, length - 1, 1.65)], storey * 0.82, storey * 0.9)
      row('reveal', [panel(1.04, length - 1.04, 1.58)], storey * 0.9, storey * 0.96)
      continue
    }
    if (fz === 'work_ind' || fz === 'parking_hub') {
      const slats = [panel(1, length - 1, 0.55)]
      for (let i = 0; i < f; i++) {
        const base = (i + (fz === 'work_ind' ? 0.42 : 0.72)) * storey
        row('louver', slats, base, base + 0.16)
        row('louver', slats, base + 0.26, base + 0.4)
      }
      continue
    }
    if (fz === 'public_edu') {
      row('stone', fins, 0.4, roof - 0.31)
      const shade = [panel(1, length - 1, 0.89)]
      for (let i = 1; i < f; i++) {
        const base = (i + 0.79) * storey
        row('shade', shade, base, base + 0.17)
      }
    }
    const secondEntrance = entrances === 1 && fz === 'residential' && length >= 24
    if ((entrances === 0 || secondEntrance) && (fz === 'residential' || fz === 'public_edu')) {
      const mid = Math.min(length - 3, (Math.floor(count / 2) + 0.5) * bay)
      const h = Math.min(3.25, storey - 0.43)
      row('reveal', [panel(mid - 1.48, mid + 1.48, 0.42)], 0.02, h)
      row('trim', [panel(mid - 0.07, mid + 0.07, 0.51)], 0.03, h)
      row('stone', [panel(mid - 1.76, mid - 1.44, 1.23), panel(mid + 1.44, mid + 1.76, 1.23)], 0, h)
      row('canopy', [panel(mid - 1.94, mid + 1.94, 1.65)], h, h + 0.2)
      row('shopfront', [panel(mid - 1.42, mid + 1.42, 0.48)], h * 0.77, h * 0.91)
      row('stone', [panel(mid - 1.85, mid + 1.85, 1.51)], 0.01, 0.16)
      entrances++
    }
    if (fz !== 'residential' || f < 2 || count < 4) continue
    const headers = [panel(1, length - 1, 0.235)]
    for (let i = 0; i < f; i++) {
      const top = (i + WINDOW_TYPES.residential.top) * storey
      row('lintel', headers, top, top + 0.14)
    }
    addBalconies(row, panel, count, bay, f, storey)
  }
  return rows
}

function addBalconies(row, panel, count, bay, f, storey) {
  const roof = f * storey
  const decks = []
  const rails = []
  const posts = []
  const screens = []
  const doors = []
  // 选择对称的开间，宽墙上限仍按原窗格数控制。侧墙与栏板均落在挑板上。
  for (let j = 1; j < count - 1; j++) {
    if ((Math.min(j, count - 1 - j) - 1) % 3 !== 0) continue
    const mid = (j + 0.5) * bay
    const half = Math.min(1.9, bay * 0.46)
    const left = mid - half
    const right = mid + half
    decks.push(panel(left, right, 1.48))
    rails.push(panel(left + 0.2, right - 0.2, 1.41, 1.21))
    posts.push(panel(mid - 0.065, mid + 0.065, 1.45, 1.19))
    screens.push(panel(left + 0.02, left + 0.2, 1.42), panel(right - 0.2, right - 0.02, 1.42))
    doors.push(panel(mid - 0.96, mid + 0.96, 0.25))
  }
  row('stone', screens, storey, roof - 0.12)
  for (let i = 1; i < f; i++) {
    const base = i * storey
    row('balcony', decks, base - 0.2, base + 0.04)
    row('rail', rails, base + 0.04, base + 0.91)
    row('trim', rails, base + 0.91, base + 1.03)
    row('trim', posts, base + 0.05, base + 1.02)
    row('reveal', doors, base + 0.04, base + storey * 0.29)
  }
  row('balcony', decks, roof - 0.2, roof + 0.06)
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
  const buildings = []
  // 视口边缘也要检查墙外净空，避免邻楼刚好在画面外时误放阳台。
  const marginX = 4 / lngM
  const marginY = 4 / LAT_M
  for (const entry of buildingIndex) {
    const [w, s, e, n] = entry.bounds
    if (w > east + marginX || e < west - marginX || s > north + marginY || n < south - marginY) continue
    buildings.push(entry)
    if (w > east || e < west || s > north || n < south) continue
    const dx = ((w + e) / 2 - center[0]) * lngM
    const dy = ((s + n) / 2 - center[1]) * LAT_M
    nearby.push({ entry, distance2: dx * dx + dy * dy })
  }
  nearby.sort((a, b) => a.distance2 - b.distance2)

  // 镜头中心优先，按整栋分配预算。相同楼层共用平面坐标，避免每扇窗单独建要素。
  const scheduled = []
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
    scheduled.push({ id, f, fz, roof, style, room, ...parts, ring, distance2 })
  }

  // 先为所有入选楼栋预留完整窗带，再按距离分配整栋装饰，拥挤时不拆分亮窗组。
  for (const building of scheduled) {
    const { id, f, fz, roof, style, room, windows, eaves, frames, piers } = building
    const cost = piers.length + eaves.length + f * (frames.length + eaves.length) + (room ? 1 : 0)
    const detailed = frames.length > 0 && roof / f >= 2.4 && cost <= remaining
    function add(part, coordinates, base, top) {
      features.push({
        type: 'Feature',
        properties: { id, part, base, height: top, fz },
        geometry: { type: 'MultiPolygon', coordinates },
      })
    }
    const floorHeight = roof / f
    const glazing = fz === 'commercial' ? 'glass' : 'window'
    const seed = [...String(id)].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 0)
    for (let level = 0; level < f; level++) {
      const base = (level + style.sill) * floorHeight
      const top = (level + style.top) * floorHeight
      // 每层将少量窗格独立分组以便夜间点亮。复用原轮廓，不在玻璃上再叠一层。
      if (detailed && fz !== 'work_ind') {
        const warm = []
        const cool = []
        windows.forEach((window, i) => {
          const group = (seed + i * 13 + level * 7 + i * level * 3) % 17
          if (group < 4) warm.push(window)
          else cool.push(window)
        })
        if (cool.length) add(glazing, cool, base, top)
        if (warm.length) add('lit', warm, base, top)
      } else {
        add(glazing, windows, base, top)
      }
    }
    add('eave', eaves, roof - 0.27, roof + 0.36)
    if (room) add('roofRoom', room, roof, roof + 1.35)
    if (!detailed) continue
    remaining -= cost
    if (room) add('metal', room, roof + 1.35, roof + 1.52)
    if (piers.length) add('pier', piers, 0.1, roof - 0.29)
    add('plinth', eaves, 0, 0.38)
    for (let level = 0; level < f; level++) {
      const base = (level + style.sill) * floorHeight
      const top = (level + style.top) * floorHeight
      add('frame', frames, base, top)
      add(fz === 'commercial' ? 'metal' : 'sill', eaves, base - 0.115, base + 0.018)
    }
    if (zoom < 18 || building.distance2 > 145 ** 2 || remaining === 0) continue
    const accents = facadeAccents(building, buildings)
    const extraCost = accents.reduce((sum, row) => sum + row.coordinates.length, 0)
    if (extraCost > remaining) continue
    remaining -= extraCost
    for (const row of accents) add(row.part, row.coordinates, row.base, row.top)
  }
  return result
}

export function streetLayout(index, placements, center, bounds, zoom) {
  const view = clamp3DViewportBounds(bounds, center, zoom)
  if (!view || !index || !placements || zoom < CITY_DETAIL_ZOOM) return null
  const trees = streetTreePositions(index, placements, view)
  if (!trees.length) return null
  return { trees, center }
}

export function buildStreetTrees(index, placements, center, bounds, zoom) {
  return fallbackTrees(streetLayout(index, placements, center, bounds, zoom))
}

export function fallbackTrees(layout) {
  const features = []
  const result = { type: 'FeatureCollection', features }
  if (!layout) return result
  const { center, trees } = layout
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
    'glass', dark ? '#245367' : '#356678',
    'window', dark ? '#2f435a' : ['match', ['get', 'fz'],
      'public_edu', '#527383', 'work_ind', '#788c94', 'residential', '#546879', '#607988'],
    'lit', dark ? '#ffce84' : '#739097',
    'pier', dark ? '#45515f' : '#c5b69f',
    'plinth', dark ? '#222b3a' : '#817d76',
    'frame', dark ? '#23303d' : '#becad0',
    'metal', dark ? '#56677c' : '#9fb1bb',
    'sill', dark ? '#414d5e' : '#ede5d7',
    'lintel', dark ? '#212c40' : '#87959d',
    'stone', dark ? '#535564' : '#e9dcca',
    'balcony', dark ? '#414a5b' : '#f5ede1',
    'rail', dark ? '#274253' : '#577681',
    'trim', dark ? '#788695' : '#ccd5d6',
    'reveal', dark ? '#142334' : '#344c5b',
    'canopy', dark ? '#856448' : '#b4885f',
    'shopfront', dark ? '#ffc47c' : '#426374',
    'shade', dark ? '#526274' : '#d6e3e6',
    'louver', dark ? '#455468' : '#94a5aa',
    'roofRoom', dark ? '#4b5461' : '#9ba7ae',
    dark ? '#5e6879' : '#b0bbc0',
  ]
}

// 远景按制图宽度显示，街区近景按魏都纬度和站坪退让采用的估算路宽换算像素。
export const ROAD_CLASS = ['coalesce', ['get', 'cls'], ['get', 'highway'], 'residential']

export function roadWidth(casing) {
  const pixelsPerMeter = 512 * 2 ** 17 / (360 * LAT_M * Math.cos(34.035 * Math.PI / 180))
  const widths = ['match', ROAD_CLASS]
  for (const [cls, half] of Object.entries(ROAD_HALF_WIDTH_BY_CLS)) {
    widths.push(cls, 2 * (casing ? roadCasingHalfWidth(cls) : half) * pixelsPerMeter)
  }
  widths.push(['footway', 'steps', 'path', 'cycleway', 'pedestrian'], casing ? 6 : 4, casing ? 19 : 16)
  return ['interpolate', ['exponential', 2], ['zoom'],
    12, ['match', ROAD_CLASS, ['trunk', 'primary'], casing ? 3.2 : 2, 'secondary', casing ? 2 : 1.2, casing ? 0.8 : 0.4],
    15, ['match', ROAD_CLASS, ['trunk', 'primary'], casing ? 9 : 7, 'secondary', casing ? 6 : 4.5, casing ? 3 : 1.8],
    17, widths,
    23, ['*', 64, widths],
  ]
}

export function landuseColor(dark) {
  return ['match', ['get', 'kind'],
    ['park', 'green', 'horticulture'], dark ? '#142e27' : '#b5d5ab',
    'forest', dark ? '#10251e' : '#90bc96',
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
      ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], dark ? '#303946' : '#515d6a',
      ['footway', 'steps', 'path', 'cycleway', 'pedestrian'], dark ? '#544c44' : '#e6d8c7',
      dark ? '#262f3a' : '#84909a',
    ],
  ]
}
