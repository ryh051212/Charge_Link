// 六边形空间网格生成模型（纯 JS 算法模块，零 Vue/DOM 依赖）：
// 基于研究区行政边界（WGS84）在局部平面米制投影下生成正六边形网格，
// 并支持在安全范围内动态调节六边形边长（默认 500 米，可调范围 500 ~ 800 米）。

// 地球平均半径（米），用于把研究区局部米制偏移换算为经纬度增量
const EARTH_RADIUS_M = 6371008.8

// 六边形边长限制范围（单位：米）：
// - 默认研究区滑块限定在 500 ~ 800 m；大城市模式通过 allowLargeScale 放宽至 500 ~ 2000 m。
export const HEX_SIDE_MIN_M = 500
export const HEX_SIDE_MAX_M = 800
export const HEX_SIDE_LARGE_MAX_M = 2000
export const HEX_SIDE_STEP_M = 50
export const HEX_SIDE_DEFAULT_M = 500

// 把任意用户输入或程序传入的边长约束到安全区间内
export function clampHexSideLength(value, options = {}) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return HEX_SIDE_DEFAULT_M
  const maxSide = options?.allowLargeScale ? HEX_SIDE_LARGE_MAX_M : HEX_SIDE_MAX_M
  const rounded = Math.round(numeric)
  if (rounded < HEX_SIDE_MIN_M) return HEX_SIDE_MIN_M
  if (rounded > maxSide) return maxSide
  return rounded
}

// 计算给定边长（米）的正六边形理论面积（平方千米）：Area = (3 * sqrt(3) / 2) * s^2
export function hexAreaKm2(sideLengthM) {
  const sKm = sideLengthM / 1000
  return (3 * Math.sqrt(3) * sKm * sKm) / 2
}

// 计算研究区参考纬度处的「每度对应米数」，避免直接用经纬度当成平面距离画出扁六边形
function createLocalProjection(refLng, refLat) {
  const metersPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180
  const metersPerDegLng = metersPerDegLat * Math.cos((refLat * Math.PI) / 180)
  return {
    toMeters([lng, lat]) {
      return [
        (lng - refLng) * metersPerDegLng,
        (lat - refLat) * metersPerDegLat,
      ]
    },
    toLngLat([x, y]) {
      return [
        refLng + x / metersPerDegLng,
        refLat + y / metersPerDegLat,
      ]
    },
  }
}

// 射线法判断二维点 [x, y] 是否落在单个闭合环 ring 内部
function pointInRing(point, ring) {
  const [px, py] = point
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const intersects = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

// 判断点是否落在多边形内（rings[0] 为外环，rings[1..] 为可能存在的挖孔内环）
export function pointInPolygonRings(point, rings) {
  if (!rings.length || !pointInRing(point, rings[0])) return false
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(point, rings[i])) return false
  }
  return true
}

// 叉积符号工具：判断点 c 相对有向线段 ab 的位置（>0 左侧，<0 右侧，=0 共线）
function crossProduct(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function pointOnSegment(a, b, p) {
  return Math.min(a[0], b[0]) <= p[0] + 1e-9
    && p[0] <= Math.max(a[0], b[0]) + 1e-9
    && Math.min(a[1], b[1]) <= p[1] + 1e-9
    && p[1] <= Math.max(a[1], b[1]) + 1e-9
}

// 判断两条线段 ab 与 cd 是否相交（含端点接触与共线重叠）
function segmentsIntersect(a, b, c, d) {
  const d1 = crossProduct(a, b, c)
  const d2 = crossProduct(a, b, d)
  const d3 = crossProduct(c, d, a)
  const d4 = crossProduct(c, d, b)

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0))
    && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  if (d1 === 0 && pointOnSegment(a, b, c)) return true
  if (d2 === 0 && pointOnSegment(a, b, d)) return true
  if (d3 === 0 && pointOnSegment(c, d, a)) return true
  if (d4 === 0 && pointOnSegment(c, d, b)) return true
  return false
}

// 计算一组多边形环的外包盒 [minX, minY, maxX, maxY]
function computeRingsBBox(rings) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const ring of rings) {
    for (const [x, y] of ring) {
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
  }
  return [minX, minY, maxX, maxY]
}

// 提取 GeoJSON 中全部 Polygon（兼容 FeatureCollection / Feature / Polygon / MultiPolygon）
function extractPolygonList(geojson) {
  const polygons = []
  function visit(node) {
    if (!node) return
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      node.features.forEach(visit)
    } else if (node.type === 'Feature') {
      visit(node.geometry)
    } else if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      node.geometries.forEach(visit)
    } else if (node.type === 'Polygon' && Array.isArray(node.coordinates)) {
      polygons.push(node.coordinates)
    } else if (node.type === 'MultiPolygon' && Array.isArray(node.coordinates)) {
      for (const polyCoords of node.coordinates) polygons.push(polyCoords)
    }
  }
  visit(geojson)
  return polygons
}

// 判断平顶正六边形（中心与 6 顶点，平面米制坐标）是否与任意研究区多边形相交
function hexIntersectsPolygons(hexCenter, hexRing, projectedPolygons) {
  for (const { rings, bbox } of projectedPolygons) {
    // 快速外包盒排斥：若连外包盒都不重叠，肯定不相交
    const [bMinX, bMinY, bMaxX, bMaxY] = bbox
    const hMinX = hexRing[3][0]
    const hMaxX = hexRing[0][0]
    const hMinY = hexRing[4][1]
    const hMaxY = hexRing[1][1]
    if (hMaxX < bMinX || hMinX > bMaxX || hMaxY < bMinY || hMinY > bMaxY) {
      continue
    }

    // 条件 1：六边形中心或任一顶点落在研究区多边形内部
    if (pointInPolygonRings(hexCenter, rings)) return true
    for (let i = 0; i < 6; i++) {
      if (pointInPolygonRings(hexRing[i], rings)) return true
    }

    // 条件 2：研究区多边形的任一顶点落在当前六边形内部（防极小边界完全被大六边形包住）
    for (const ring of rings) {
      for (const pt of ring) {
        if (pointInRing(pt, hexRing)) return true
      }
    }

    // 条件 3：六边形的 6 条边与研究区边界的任意边发生交叉
    for (let i = 0; i < 6; i++) {
      const a = hexRing[i]
      const b = hexRing[i + 1]
      for (const ring of rings) {
        for (let k = 0; k < ring.length - 1; k++) {
          if (segmentsIntersect(a, b, ring[k], ring[k + 1])) return true
        }
      }
    }
  }
  return false
}

// 根据研究区边界（WGS84）和指定边长（米），生成覆盖边界内的平顶正六边形 GeoJSON（WGS84）
export function generateWeiduHexGrid(boundaryGeoJSON, requestedSideLengthM = HEX_SIDE_DEFAULT_M, options = {}) {
  const sideLengthM = clampHexSideLength(requestedSideLengthM, options)
  const rawPolygons = extractPolygonList(boundaryGeoJSON)

  if (rawPolygons.length === 0) {
    return {
      type: 'FeatureCollection',
      features: [],
      metadata: {
        sideLengthM,
        cellCount: 0,
        areaKm2PerCell: hexAreaKm2(sideLengthM),
        crs: 'EPSG:4326',
      },
    }
  }

  // 先算出整个边界的 WGS84 中心，作为局部米制投影的原点 (0, 0)
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const poly of rawPolygons) {
    for (const ring of poly) {
      for (const [lng, lat] of ring) {
        if (lng < minLng) minLng = lng
        if (lat < minLat) minLat = lat
        if (lng > maxLng) maxLng = lng
        if (lat > maxLat) maxLat = lat
      }
    }
  }
  const refLng = (minLng + maxLng) / 2
  const refLat = (minLat + maxLat) / 2
  const projection = createLocalProjection(refLng, refLat)

  // 把研究区边界全部投影到平面米制坐标，并预计算各块外包盒加速相交判断
  const projectedPolygons = rawPolygons.map(poly => {
    const rings = poly.map(ring => ring.map(pt => projection.toMeters(pt)))
    return { rings, bbox: computeRingsBBox(rings) }
  })

  // 汇总边界在米制平面下的总体跨度
  let gMinX = Infinity
  let gMinY = Infinity
  let gMaxX = -Infinity
  let gMaxY = -Infinity
  for (const { bbox } of projectedPolygons) {
    if (bbox[0] < gMinX) gMinX = bbox[0]
    if (bbox[1] < gMinY) gMinY = bbox[1]
    if (bbox[2] > gMaxX) gMaxX = bbox[2]
    if (bbox[3] > gMaxY) gMaxY = bbox[3]
  }

  // 平顶正六边形关键几何参数（半径 = 边长 s）：
  // - 水平列距 colStep = 1.5 * s
  // - 垂直行距 rowStep = sqrt(3) * s
  // - 奇数列中心在纵向上向上错开 halfRow = rowStep / 2
  const s = sideLengthM
  const halfHeight = (Math.sqrt(3) * s) / 2
  const colStep = 1.5 * s
  const rowStep = Math.sqrt(3) * s

  // 起点与终点往外各扩出 1 个网格步长，确保边缘交叉的六边形不会被漏切
  const startCol = Math.floor((gMinX - s) / colStep)
  const endCol = Math.ceil((gMaxX + s) / colStep)
  const startRow = Math.floor((gMinY - halfHeight) / rowStep)
  const endRow = Math.ceil((gMaxY + halfHeight) / rowStep)

  // 平顶正六边形从最右侧顶点起逆时针排列 6 个角：0°, 60°, 120°, 180°, 240°, 300°
  const cornerOffsets = [
    [s, 0],
    [s / 2, halfHeight],
    [-s / 2, halfHeight],
    [-s, 0],
    [-s / 2, -halfHeight],
    [s / 2, -halfHeight],
  ]

  const features = []
  let seq = 0

  for (let col = startCol; col <= endCol; col++) {
    const cx = col * colStep
    // 奇数列（兼容负数列号，用 & 1 判断奇偶）纵向错开半行高度
    const yOffset = (col & 1) !== 0 ? halfHeight : 0

    for (let row = startRow; row <= endRow; row++) {
      const cy = row * rowStep + yOffset
      const hexCenter = [cx, cy]
      const hexRingMeters = cornerOffsets.map(([dx, dy]) => [cx + dx, cy + dy])
      // 闭合环首尾同点（共 7 个坐标）
      hexRingMeters.push([...hexRingMeters[0]])

      if (!hexIntersectsPolygons(hexCenter, hexRingMeters, projectedPolygons)) {
        continue
      }

      seq += 1
      const gridId = `H${String(seq).padStart(3, '0')}`
      const ringLngLat = hexRingMeters.map(pt => projection.toLngLat(pt))
      const centerLngLat = projection.toLngLat(hexCenter)

      features.push({
        type: 'Feature',
        id: seq,
        properties: {
          id: seq,
          gridId,
          col,
          row,
          sideLengthM: s,
          areaKm2: Number(hexAreaKm2(s).toFixed(4)),
          centerLng: Number(centerLngLat[0].toFixed(6)),
          centerLat: Number(centerLngLat[1].toFixed(6)),
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ringLngLat],
        },
      })
    }
  }

  return {
    type: 'FeatureCollection',
    features,
    metadata: {
      sideLengthM: s,
      cellCount: features.length,
      areaKm2PerCell: Number(hexAreaKm2(s).toFixed(4)),
      crs: 'EPSG:4326',
      minSideM: HEX_SIDE_MIN_M,
      maxSideM: HEX_SIDE_MAX_M,
    },
  }
}

// 解析数字字段：仅在原值确实存在且为有限数字时转换，不把未知值静默填成 0
function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

// 从 MapLibre 点击或查询得到的要素中提取精简网格摘要，隔离底层几何与冗余属性
export function extractGridFeatureSummary(feature) {
  const props = feature?.properties
  if (!props || typeof props.gridId !== 'string' || !props.gridId.trim()) {
    return null
  }
  return {
    gridId: props.gridId.trim(),
    sideLengthM: toFiniteNumberOrNull(props.sideLengthM),
    areaKm2: toFiniteNumberOrNull(props.areaKm2),
    centerLng: toFiniteNumberOrNull(props.centerLng),
    centerLat: toFiniteNumberOrNull(props.centerLat),
  }
}

// 根据 WGS84 坐标点查找其所在的六边形网格摘要；若坐标不在任何网格内则返回 null
export function findHexGridSummaryAtLngLat(hexGridWgs84, lngLat) {
  if (!Array.isArray(hexGridWgs84?.features) || !Array.isArray(lngLat) || lngLat.length < 2) {
    return null
  }
  const lng = Number(lngLat[0])
  const lat = Number(lngLat[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return null
  }

  const point = [lng, lat]
  for (const feature of hexGridWgs84.features) {
    const geom = feature?.geometry
    if (!geom || geom.type !== 'Polygon' || !Array.isArray(geom.coordinates)) continue
    if (pointInPolygonRings(point, geom.coordinates)) {
      return extractGridFeatureSummary(feature)
    }
  }
  return null
}

// 判断 WGS84 坐标点是否位于研究区行政边界 GeoJSON（Polygon / MultiPolygon / FeatureCollection）内
export function isPointInsideBoundaryGeoJSON(boundaryGeojson, lngLat) {
  if (!boundaryGeojson || !Array.isArray(lngLat) || lngLat.length < 2) {
    return false
  }
  const lng = Number(lngLat[0])
  const lat = Number(lngLat[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return false
  }

  const point = [lng, lat]
  const polygons = extractPolygonList(boundaryGeojson)
  for (const rings of polygons) {
    if (pointInPolygonRings(point, rings)) {
      return true
    }
  }
  return false
}

// 为六边形网格计算静态 POI 需求加权质心（纯函数，无 Vue/DOM 依赖）：
// - 按格内有效 POI 点的静态权重（默认对接 PUBLIC_CHARGING_FACTOR）计算加权平均坐标；
// - 凸六边形内任意正权重 POI 的加权质心必落于六边形内部；
// - 格内无有效 POI 时诚实回退到几何中心，并显式返回 originMethod 与偏移距离 originShiftM（米）。
export function computeHexPoiWeightedCentroid(
  hexFeature,
  poiFeatures = [],
  { weightByCategory = null, defaultWeight = 1 } = {},
) {
  const props = hexFeature?.properties || {}
  const centerLng = toFiniteNumberOrNull(props.centerLng)
  const centerLat = toFiniteNumberOrNull(props.centerLat)
  const rings = hexFeature?.geometry?.type === 'Polygon' && Array.isArray(hexFeature.geometry.coordinates)
    ? hexFeature.geometry.coordinates
    : []

  if (centerLng === null || centerLat === null || rings.length === 0) {
    return {
      originLng: centerLng,
      originLat: centerLat,
      originMethod: 'geometric_centroid',
      originPoiCount: 0,
      originShiftM: 0,
    }
  }

  let wSum = 0
  let lngSum = 0
  let latSum = 0
  let poiCount = 0

  for (const poi of Array.isArray(poiFeatures) ? poiFeatures : []) {
    const coords = poi?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const lng = Number(coords[0])
    const lat = Number(coords[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    if (!pointInPolygonRings([lng, lat], rings)) continue
    const cat = poi?.properties?.category || poi?.properties?.categoryId || ''
    const rawWeight = weightByCategory && typeof weightByCategory[cat] === 'number'
      ? weightByCategory[cat]
      : defaultWeight
    if (!Number.isFinite(rawWeight) || rawWeight <= 0) continue
    wSum += rawWeight
    lngSum += lng * rawWeight
    latSum += lat * rawWeight
    poiCount += 1
  }

  if (wSum <= 0 || poiCount === 0) {
    return {
      originLng: centerLng,
      originLat: centerLat,
      originMethod: 'geometric_centroid',
      originPoiCount: 0,
      originShiftM: 0,
    }
  }

  const originLng = Number((lngSum / wSum).toFixed(6))
  const originLat = Number((latSum / wSum).toFixed(6))
  const projection = createLocalProjection(centerLng, centerLat)
  const [dx, dy] = projection.toMeters([originLng, originLat])

  return {
    originLng,
    originLat,
    originMethod: 'poi_weighted_centroid',
    originPoiCount: poiCount,
    originShiftM: Number(Math.hypot(dx, dy).toFixed(1)),
  }
}
