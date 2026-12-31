// 六边形网格建筑体量（GFA）精确相交与守恒高斯平滑模块（P1，纯 JS 零依赖）
// 职责：
// 1. 将 buildings_all.geojson（Polygon）按与平顶正六边形的实际相交面积比例精确切分（Sutherland–Hodgman）；
// 2. 可选对靠近边界的建筑施加短半径高斯核平滑（严格限制在本核与 1 圈 6 邻格内，权重和严格 = 1）；
// 3. 保留 parking_hub 原始体量与 5 类功能区映射，严守全区 GFA 守恒（格内 + 边界外 === 输入总量）；
// 4. 支持 500 / 650 / 800 m 多尺度 MAUP 稳健性对比（Top-10 Jaccard 与 Spearman 相关系数）。

import { generateWeiduHexGrid, HEX_SIDE_DEFAULT_M } from '../../frontend/src/features/map/models/hexGrid.js'

const EARTH_RADIUS_M = 6371008.8
const EPS = 1e-9

export const DEMAND_ZONE_IDS = Object.freeze([
  'residential',
  'work',
  'commercial',
  'leisure',
  'public_service',
])

// buildings_all.geojson 原始 fz 标签 -> 五类标准功能区映射（parking_hub 单独处理并保留原值）
export const BUILDING_FZ_TO_ZONE = Object.freeze({
  residential: 'residential',
  work_ind: 'work',
  commercial: 'commercial',
  leisure_park: 'leisure',
  public_edu: 'public_service',
})

// 平顶正六边形奇偶列偏移（odd-q，奇数列纵向向上错开半行，对齐 hexGrid.js）
const EVEN_COL_NEIGHBOR_OFFSETS = Object.freeze([
  [1, 0], [1, -1], [0, -1], [-1, -1], [-1, 0], [0, 1],
])
const ODD_COL_NEIGHBOR_OFFSETS = Object.freeze([
  [1, 1], [1, 0], [0, -1], [-1, 0], [-1, 1], [0, 1],
])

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
  }
}

function signedRingArea(ring) {
  let sum = 0
  const n = ring.length
  if (n < 3) return 0
  for (let i = 0; i < n; i += 1) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % n]
    sum += x1 * y2 - x2 * y1
  }
  return sum * 0.5
}

function ringCentroidAndArea(ring) {
  const n = ring.length
  if (n < 3) return { area: 0, cx: 0, cy: 0 }
  let signed2 = 0
  let cxSum = 0
  let cySum = 0
  for (let i = 0; i < n; i += 1) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[(i + 1) % n]
    const cross = x1 * y2 - x2 * y1
    signed2 += cross
    cxSum += (x1 + x2) * cross
    cySum += (y1 + y2) * cross
  }
  const area = Math.abs(signed2) * 0.5
  if (area <= EPS) {
    let sx = 0
    let sy = 0
    for (const [x, y] of ring) {
      sx += x
      sy += y
    }
    return { area: 0, cx: sx / n, cy: sy / n }
  }
  const factor = 1 / (3 * signed2)
  return { area, cx: cxSum * factor, cy: cySum * factor }
}

function normalizeOpenRing(rawRing) {
  if (!Array.isArray(rawRing) || rawRing.length < 3) return []
  const pts = []
  for (const coord of rawRing) {
    if (!Array.isArray(coord) || coord.length < 2) continue
    const x = Number(coord[0])
    const y = Number(coord[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    pts.push([x, y])
  }
  if (pts.length > 1) {
    const first = pts[0]
    const last = pts[pts.length - 1]
    if (Math.abs(first[0] - last[0]) <= EPS && Math.abs(first[1] - last[1]) <= EPS) {
      pts.pop()
    }
  }
  return pts.length >= 3 ? pts : []
}

function computeBBox(pts) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of pts) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return [minX, minY, maxX, maxY]
}

// Sutherland–Hodgman：用逆时针凸多边形 clipRing 裁剪任意简单多边形 subjectRing
function clipPolygonByConvex(subjectRing, clipRing) {
  let output = subjectRing
  const clipCount = clipRing.length
  if (clipCount < 3 || output.length < 3) return []

  for (let c = 0; c < clipCount; c += 1) {
    const a = clipRing[c]
    const b = clipRing[(c + 1) % clipCount]
    const abx = b[0] - a[0]
    const aby = b[1] - a[1]
    const input = output
    output = []
    if (!input.length) break

    let prev = input[input.length - 1]
    let prevCross = abx * (prev[1] - a[1]) - aby * (prev[0] - a[0])
    let prevInside = prevCross >= -EPS

    for (let i = 0; i < input.length; i += 1) {
      const curr = input[i]
      const currCross = abx * (curr[1] - a[1]) - aby * (curr[0] - a[0])
      const currInside = currCross >= -EPS

      if (currInside) {
        if (!prevInside) {
          const denom = prevCross - currCross
          if (Math.abs(denom) > EPS) {
            const t = prevCross / denom
            output.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])])
          }
        }
        output.push(curr)
      } else if (prevInside) {
        const denom = prevCross - currCross
        if (Math.abs(denom) > EPS) {
          const t = prevCross / denom
          output.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])])
        }
      }

      prev = curr
      prevCross = currCross
      prevInside = currInside
    }
  }
  return output.length >= 3 ? output : []
}

function buildHexNeighborMap(hexEntries) {
  const byColRow = new Map()
  for (const entry of hexEntries) {
    byColRow.set(`${entry.col}:${entry.row}`, entry)
  }
  const neighborsByGridId = new Map()
  for (const entry of hexEntries) {
    const offsets = (entry.col & 1) !== 0 ? ODD_COL_NEIGHBOR_OFFSETS : EVEN_COL_NEIGHBOR_OFFSETS
    const list = []
    for (const [dc, dr] of offsets) {
      const neighbor = byColRow.get(`${entry.col + dc}:${entry.row + dr}`)
      if (neighbor) list.push(neighbor)
    }
    neighborsByGridId.set(entry.gridId, list)
  }
  return neighborsByGridId
}

function createZeroZoneMap() {
  return Object.fromEntries(DEMAND_ZONE_IDS.map(id => [id, 0]))
}

function buildSpatialBuckets(hexEntries, stepM) {
  const buckets = new Map()
  for (const entry of hexEntries) {
    const [minX, minY, maxX, maxY] = entry.bbox
    const x0 = Math.floor(minX / stepM)
    const x1 = Math.floor(maxX / stepM)
    const y0 = Math.floor(minY / stepM)
    const y1 = Math.floor(maxY / stepM)
    for (let bx = x0; bx <= x1; bx += 1) {
      for (let by = y0; by <= y1; by += 1) {
        const key = `${bx}:${by}`
        let list = buckets.get(key)
        if (!list) {
          list = []
          buckets.set(key, list)
        }
        list.push(entry)
      }
    }
  }
  return buckets
}

function collectCandidateHexes(bbox, buckets, stepM) {
  const [minX, minY, maxX, maxY] = bbox
  const x0 = Math.floor(minX / stepM)
  const x1 = Math.floor(maxX / stepM)
  const y0 = Math.floor(minY / stepM)
  const y1 = Math.floor(maxY / stepM)
  const seen = new Set()
  const result = []
  for (let bx = x0; bx <= x1; bx += 1) {
    for (let by = y0; by <= y1; by += 1) {
      const list = buckets.get(`${bx}:${by}`)
      if (!list) continue
      for (const entry of list) {
        if (seen.has(entry.gridId)) continue
        const [hMinX, hMinY, hMaxX, hMaxY] = entry.bbox
        if (maxX < hMinX || minX > hMaxX || maxY < hMinY || minY > hMaxY) continue
        seen.add(entry.gridId)
        result.push(entry)
      }
    }
  }
  return result
}

function extractBuildingPolygons(feature) {
  const geom = feature?.geometry
  if (!geom || !Array.isArray(geom.coordinates)) return []
  if (geom.type === 'Polygon') return [geom.coordinates]
  if (geom.type === 'MultiPolygon') return geom.coordinates
  return []
}

function blendParkingHubIntoZones(rawZones, parkingHubGfa, fallbackTotals) {
  const out = { ...rawZones }
  if (!(parkingHubGfa > 0)) return out
  let localSum = 0
  for (const id of DEMAND_ZONE_IDS) localSum += out[id]
  if (localSum > 0) {
    for (const id of DEMAND_ZONE_IDS) {
      out[id] += parkingHubGfa * (out[id] / localSum)
    }
    return out
  }
  // 格内仅有停车场建筑而无其它建筑时，按商服/工作/公服全区参考比例守恒分配，不凭空丢弃体量
  const refIds = ['commercial', 'work', 'public_service']
  const refSum = refIds.reduce((sum, id) => sum + (fallbackTotals[id] || 0), 0)
  if (refSum > 0) {
    for (const id of refIds) {
      out[id] += parkingHubGfa * ((fallbackTotals[id] || 0) / refSum)
    }
  } else {
    out.commercial += parkingHubGfa
  }
  return out
}

/**
 * 基于 buildings_all.geojson 为指定边长的平顶正六边形网格计算 GFA 体量与五类份额。
 * - sigmaM = 0 时为纯精确相交面积切分；
 * - sigmaM > 0 时，对靠近边线的建筑片段在「自身格 + 1 圈 6 邻格」内施加守恒高斯平滑，
 *   距离阈值 = apothem + spillEdgeMarginM（边线上 50/50 连续过渡，格心建筑几乎零过度平滑）。
 */
export function buildHexGfaWeights({
  boundaryGeoJSON,
  buildingsGeoJSON,
  sideLengthM = HEX_SIDE_DEFAULT_M,
  sigmaM = 200,
  spillEdgeMarginM = 250,
  gfaExponent = 1,
  parkingHubMode = 'blend',
} = {}) {
  const hexGrid = generateWeiduHexGrid(boundaryGeoJSON, sideLengthM, { allowLargeScale: true })
  const features = hexGrid.features
  if (!features.length) {
    throw new Error(`研究区边界无法生成边长 ${sideLengthM} m 的六边形网格`)
  }

  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const feat of features) {
    const ring = feat.geometry.coordinates[0]
    for (const [lng, lat] of ring) {
      if (lng < minLng) minLng = lng
      if (lng > maxLng) maxLng = lng
      if (lat < minLat) minLat = lat
      if (lat > maxLat) maxLat = lat
    }
  }
  const projection = createLocalProjection((minLng + maxLng) / 2, (minLat + maxLat) / 2)

  const hexEntries = features.map(feat => {
    const openRaw = normalizeOpenRing(feat.geometry.coordinates[0].map(pt => projection.toMeters(pt)))
    const ring = signedRingArea(openRaw) >= 0 ? openRaw : [...openRaw].reverse()
    const [cx, cy] = projection.toMeters([feat.properties.centerLng, feat.properties.centerLat])
    return {
      gridId: feat.properties.gridId,
      col: feat.properties.col,
      row: feat.properties.row,
      cx,
      cy,
      centerLng: feat.properties.centerLng,
      centerLat: feat.properties.centerLat,
      ring,
      bbox: computeBBox(ring),
    }
  })

  const stepM = Math.max(250, sideLengthM * 1.5)
  const buckets = buildSpatialBuckets(hexEntries, stepM)
  const neighborsByGridId = buildHexNeighborMap(hexEntries)
  const apothemM = (Math.sqrt(3) * sideLengthM) / 2
  const maxCenterDistM = apothemM + Math.max(0, spillEdgeMarginM)
  const useSmoothing = Number.isFinite(sigmaM) && sigmaM > 0
  const twoSigmaSq = useSmoothing ? 2 * sigmaM * sigmaM : 1

  const exactByGrid = new Map()
  const smoothedByGrid = new Map()
  const parkingRawByGrid = new Map()
  const parkingSmoothedByGrid = new Map()
  const buildingCountByGrid = new Map()
  const buildingSourceCounts = {}

  for (const entry of hexEntries) {
    exactByGrid.set(entry.gridId, createZeroZoneMap())
    smoothedByGrid.set(entry.gridId, createZeroZoneMap())
    parkingRawByGrid.set(entry.gridId, 0)
    parkingSmoothedByGrid.set(entry.gridId, 0)
    buildingCountByGrid.set(entry.gridId, 0)
  }

  const totalInputGfa = { ...createZeroZoneMap(), parking_hub: 0, unmapped: 0 }
  const outOfBoundaryGfa = { ...createZeroZoneMap(), parking_hub: 0, unmapped: 0 }
  let totalBuildings = 0
  let straddlingBuildings = 0
  let clippedBuildingCount = 0

  const bldFeatures = Array.isArray(buildingsGeoJSON?.features) ? buildingsGeoJSON.features : []
  for (const feature of bldFeatures) {
    const props = feature?.properties || {}
    const rawGfa = Number(props.gfa)
    if (!Number.isFinite(rawGfa) || rawGfa <= 0) continue

    const fz = String(props.fz || '')
    const mappedKey = BUILDING_FZ_TO_ZONE[fz] || (fz === 'parking_hub' ? 'parking_hub' : 'unmapped')
    const weightGfa = gfaExponent === 1 ? rawGfa : Math.pow(rawGfa, gfaExponent)
    totalInputGfa[mappedKey] += weightGfa
    totalBuildings += 1
    const src = String(props.src || 'unknown')
    buildingSourceCounts[src] = (buildingSourceCounts[src] || 0) + 1

    const polygons = extractBuildingPolygons(feature)
    if (!polygons.length) {
      outOfBoundaryGfa[mappedKey] += weightGfa
      continue
    }

    // 投影并计算建筑总面积与质心
    const projPolys = []
    let totalArea = 0
    let weightedCx = 0
    let weightedCy = 0
    for (const polyCoords of polygons) {
      if (!Array.isArray(polyCoords) || !polyCoords.length) continue
      const outerRaw = normalizeOpenRing(polyCoords[0].map(pt => projection.toMeters(pt)))
      if (!outerRaw.length) continue
      const outerInfo = ringCentroidAndArea(outerRaw)
      if (outerInfo.area <= EPS) continue
      const holes = []
      let holeArea = 0
      for (let h = 1; h < polyCoords.length; h += 1) {
        const holeRaw = normalizeOpenRing(polyCoords[h].map(pt => projection.toMeters(pt)))
        if (!holeRaw.length) continue
        const holeInfo = ringCentroidAndArea(holeRaw)
        holes.push(holeRaw)
        holeArea += holeInfo.area
      }
      const netArea = Math.max(0, outerInfo.area - holeArea)
      if (netArea <= EPS) continue
      totalArea += netArea
      weightedCx += outerInfo.cx * netArea
      weightedCy += outerInfo.cy * netArea
      projPolys.push({ outer: outerRaw, holes, bbox: computeBBox(outerRaw) })
    }

    if (totalArea <= EPS || !projPolys.length) {
      outOfBoundaryGfa[mappedKey] += weightGfa
      continue
    }

    const bx = weightedCx / totalArea
    const by = weightedCy / totalArea

    // 汇总建筑与每个候选六边形的精确相交面积
    const hitAreaByHex = new Map()
    for (const poly of projPolys) {
      const candidates = collectCandidateHexes(poly.bbox, buckets, stepM)
      for (const hex of candidates) {
        const clippedOuter = clipPolygonByConvex(poly.outer, hex.ring)
        if (!clippedOuter.length) continue
        let area = Math.abs(signedRingArea(clippedOuter))
        if (area <= EPS) continue
        for (const hole of poly.holes) {
          const clippedHole = clipPolygonByConvex(hole, hex.ring)
          if (clippedHole.length) {
            area -= Math.abs(signedRingArea(clippedHole))
          }
        }
        if (area <= EPS) continue
        hitAreaByHex.set(hex.gridId, (hitAreaByHex.get(hex.gridId) || 0) + area)
      }
    }

    let inAreaSum = 0
    for (const a of hitAreaByHex.values()) inAreaSum += a
    if (inAreaSum <= EPS) {
      outOfBoundaryGfa[mappedKey] += weightGfa
      continue
    }

    clippedBuildingCount += 1
    if (hitAreaByHex.size > 1) straddlingBuildings += 1

    const clampedInRatio = Math.min(1, inAreaSum / totalArea)
    const inBoundaryGfa = weightGfa * clampedInRatio
    const outGfa = weightGfa - inBoundaryGfa
    outOfBoundaryGfa[mappedKey] += outGfa

    const hexById = new Map(hexEntries.map(e => [e.gridId, e]))
    // 1) 记录纯精确相交结果（σ = 0 对照基准）
    for (const [gid, area] of hitAreaByHex.entries()) {
      const pieceGfa = inBoundaryGfa * (area / inAreaSum)
      buildingCountByGrid.set(gid, buildingCountByGrid.get(gid) + 1)
      if (mappedKey === 'parking_hub') {
        parkingRawByGrid.set(gid, parkingRawByGrid.get(gid) + pieceGfa)
      } else if (mappedKey !== 'unmapped') {
        exactByGrid.get(gid)[mappedKey] += pieceGfa
      }
    }

    // 2) 记录短半径高斯核平滑结果（严守 pieceGfa 归一化守恒）
    if (!useSmoothing) {
      for (const [gid, area] of hitAreaByHex.entries()) {
        const pieceGfa = inBoundaryGfa * (area / inAreaSum)
        if (mappedKey === 'parking_hub') {
          parkingSmoothedByGrid.set(gid, parkingSmoothedByGrid.get(gid) + pieceGfa)
        } else if (mappedKey !== 'unmapped') {
          smoothedByGrid.get(gid)[mappedKey] += pieceGfa
        }
      }
    } else {
      for (const [gid, area] of hitAreaByHex.entries()) {
        const pieceGfa = inBoundaryGfa * (area / inAreaSum)
        const ownHex = hexEntries.find(e => e.gridId === gid)
        const neighborList = neighborsByGridId.get(gid) || []
        const kernelCandidates = [{ hex: ownHex, dist: Math.hypot(bx - ownHex.cx, by - ownHex.cy) }]
        for (const nb of neighborList) {
          const dist = Math.hypot(bx - nb.cx, by - nb.cy)
          if (dist <= maxCenterDistM) {
            kernelCandidates.push({ hex: nb, dist })
          }
        }
        // 以最小距离作数值稳定平移：exp(-(d^2 - dMin^2)/(2σ^2))，确保边界上严格 50/50
        let minDistSq = Infinity
        for (const item of kernelCandidates) {
          const dSq = item.dist * item.dist
          if (dSq < minDistSq) minDistSq = dSq
        }
        let weightSum = 0
        const weights = kernelCandidates.map(item => {
          const w = Math.exp(-(item.dist * item.dist - minDistSq) / twoSigmaSq)
          weightSum += w
          return w
        })
        for (let i = 0; i < kernelCandidates.length; i += 1) {
          const targetId = kernelCandidates[i].hex.gridId
          const share = weightSum > 0 ? weights[i] / weightSum : (i === 0 ? 1 : 0)
          const alloc = pieceGfa * share
          if (mappedKey === 'parking_hub') {
            parkingSmoothedByGrid.set(targetId, parkingSmoothedByGrid.get(targetId) + alloc)
          } else if (mappedKey !== 'unmapped') {
            smoothedByGrid.get(targetId)[mappedKey] += alloc
          }
        }
      }
    }
  }

  // 计算未混入 parking_hub 前的 5 类全区总 GFA，供纯停车场网格兜底分摊
  const rawFiveZoneTotalsExact = createZeroZoneMap()
  const rawFiveZoneTotalsSmoothed = createZeroZoneMap()
  for (const entry of hexEntries) {
    const ex = exactByGrid.get(entry.gridId)
    const sm = smoothedByGrid.get(entry.gridId)
    for (const id of DEMAND_ZONE_IDS) {
      rawFiveZoneTotalsExact[id] += ex[id]
      rawFiveZoneTotalsSmoothed[id] += sm[id]
    }
  }

  const finalExactTotals = createZeroZoneMap()
  const finalSmoothedTotals = createZeroZoneMap()
  const grids = []
  for (const entry of hexEntries) {
    const gid = entry.gridId
    const exBase = exactByGrid.get(gid)
    const smBase = smoothedByGrid.get(gid)
    const pRaw = parkingRawByGrid.get(gid)
    const pSm = parkingSmoothedByGrid.get(gid)
    const exFinal = parkingHubMode === 'blend'
      ? blendParkingHubIntoZones(exBase, pRaw, rawFiveZoneTotalsExact)
      : { ...exBase }
    const smFinal = parkingHubMode === 'blend'
      ? blendParkingHubIntoZones(smBase, pSm, rawFiveZoneTotalsSmoothed)
      : { ...smBase }
    for (const id of DEMAND_ZONE_IDS) {
      finalExactTotals[id] += exFinal[id]
      finalSmoothedTotals[id] += smFinal[id]
    }
    grids.push({
      gridId: gid,
      col: entry.col,
      row: entry.row,
      centerLng: entry.centerLng,
      centerLat: entry.centerLat,
      buildingCount: buildingCountByGrid.get(gid),
      parkingHubGfaExact: pRaw,
      parkingHubGfaSmoothed: pSm,
      gfaExact: exFinal,
      gfaSmoothed: smFinal,
      sharesExact: {},
      sharesSmoothed: {},
      totalGfaExact: 0,
      totalGfaSmoothed: 0,
      neighborGridIds: (neighborsByGridId.get(gid) || []).map(nb => nb.gridId),
    })
  }

  for (const g of grids) {
    let totEx = 0
    let totSm = 0
    for (const id of DEMAND_ZONE_IDS) {
      g.sharesExact[id] = finalExactTotals[id] > 0 ? g.gfaExact[id] / finalExactTotals[id] : 0
      g.sharesSmoothed[id] = finalSmoothedTotals[id] > 0 ? g.gfaSmoothed[id] / finalSmoothedTotals[id] : 0
      totEx += g.gfaExact[id]
      totSm += g.gfaSmoothed[id]
    }
    g.totalGfaExact = totEx
    g.totalGfaSmoothed = totSm
  }

  // 硬守恒检查：格内五类合计 + 边界外合计 === 全区输入合计（含 parking_hub 混入时）
  const expectedInFiveSum = DEMAND_ZONE_IDS.reduce(
    (s, id) => s + (totalInputGfa[id] - outOfBoundaryGfa[id]),
    0,
  ) + (parkingHubMode === 'blend' ? (totalInputGfa.parking_hub - outOfBoundaryGfa.parking_hub) : 0)
  const actualExactSum = DEMAND_ZONE_IDS.reduce((s, id) => s + finalExactTotals[id], 0)
  const actualSmoothedSum = DEMAND_ZONE_IDS.reduce((s, id) => s + finalSmoothedTotals[id], 0)
  const exactRelError = expectedInFiveSum > 0 ? Math.abs(actualExactSum - expectedInFiveSum) / expectedInFiveSum : 0
  const smoothedRelError = expectedInFiveSum > 0 ? Math.abs(actualSmoothedSum - expectedInFiveSum) / expectedInFiveSum : 0

  return {
    sideLengthM,
    sigmaM: useSmoothing ? sigmaM : 0,
    spillEdgeMarginM: useSmoothing ? spillEdgeMarginM : 0,
    maxCenterDistM: useSmoothing ? Number(maxCenterDistM.toFixed(1)) : 0,
    gfaExponent,
    parkingHubMode,
    gridCount: grids.length,
    gridVersion: `hex_${sideLengthM}m_${grids.length}_${grids[0].gridId}_${grids[grids.length - 1].gridId}`,
    areaKm2PerCell: hexGrid.metadata.areaKm2PerCell,
    totalBuildings,
    clippedBuildingCount,
    straddlingBuildings,
    buildingSourceCounts,
    totalInputGfa,
    outOfBoundaryGfa,
    inBoundaryTotalsExact: finalExactTotals,
    inBoundaryTotalsSmoothed: finalSmoothedTotals,
    conservation: {
      expectedInFiveSum,
      actualExactSum,
      actualSmoothedSum,
      exactRelError,
      smoothedRelError,
      passed: exactRelError < 1e-6 && smoothedRelError < 1e-6,
    },
    hexGrid,
    grids,
  }
}

function spearmanCorrelation(valuesA, valuesB) {
  const n = valuesA.length
  if (n < 2) return null
  const rank = arr => {
    const indexed = arr.map((v, i) => ({ v, i })).sort((a, b) => b.v - a.v)
    const ranks = Array(n).fill(0)
    let i = 0
    while (i < n) {
      let j = i
      while (j + 1 < n && indexed[j + 1].v === indexed[i].v) j += 1
      const avgRank = (i + j) / 2 + 1
      for (let k = i; k <= j; k += 1) ranks[indexed[k].i] = avgRank
      i = j + 1
    }
    return ranks
  }
  const rA = rank(valuesA)
  const rB = rank(valuesB)
  const meanA = rA.reduce((s, v) => s + v, 0) / n
  const meanB = rB.reduce((s, v) => s + v, 0) / n
  let num = 0
  let denA = 0
  let denB = 0
  for (let i = 0; i < n; i += 1) {
    const da = rA[i] - meanA
    const db = rB[i] - meanB
    num += da * db
    denA += da * da
    denB += db * db
  }
  if (denA <= EPS || denB <= EPS) return null
  return num / Math.sqrt(denA * denB)
}

/**
 * 对比同一套网格上「POI 计数法」「纯精确相交 GFA」「GFA + 高斯平滑」的排序相关性与 Top-10 重合率。
 */
export function compareAllocationMethods(gfaResult, poiTotalsByGridMap, periodTotalsByCategory) {
  const computeScores = getter => gfaResult.grids.map(g => {
    const shares = getter(g)
    let sum = 0
    for (const id of DEMAND_ZONE_IDS) sum += (periodTotalsByCategory[id] || 0) * (shares[id] || 0)
    return { gridId: g.gridId, value: sum }
  })

  const poiList = computeScores(g => poiTotalsByGridMap.get(g.gridId) || {})
  const exactList = computeScores(g => g.sharesExact)
  const smoothList = computeScores(g => g.sharesSmoothed)

  const topK = (list, k = 10) => new Set([...list].sort((a, b) => b.value - a.value).slice(0, k).map(x => x.gridId))
  const jaccard = (a, b) => {
    let inter = 0
    for (const x of a) if (b.has(x)) inter += 1
    const union = new Set([...a, ...b]).size
    return union > 0 ? inter / union : 1
  }

  const topPoi = topK(poiList)
  const topExact = topK(exactList)
  const topSmooth = topK(smoothList)

  return {
    top10Poi: [...topPoi],
    top10Exact: [...topExact],
    top10Smoothed: [...topSmooth],
    jaccardPoiVsExact: Number(jaccard(topPoi, topExact).toFixed(3)),
    jaccardPoiVsSmoothed: Number(jaccard(topPoi, topSmooth).toFixed(3)),
    jaccardExactVsSmoothed: Number(jaccard(topExact, topSmooth).toFixed(3)),
    spearmanPoiVsExact: Number((spearmanCorrelation(poiList.map(x => x.value), exactList.map(x => x.value)) ?? 0).toFixed(4)),
    spearmanPoiVsSmoothed: Number((spearmanCorrelation(poiList.map(x => x.value), smoothList.map(x => x.value)) ?? 0).toFixed(4)),
    spearmanExactVsSmoothed: Number((spearmanCorrelation(exactList.map(x => x.value), smoothList.map(x => x.value)) ?? 0).toFixed(4)),
  }
}

/**
 * 评估多尺度 MAUP 稳健性：将 650m / 800m 的高需 Top 区域中心与 500m 基准 Top 区域做邻近重叠核验。
 */
export function computeMaupSummary(resultsBySideM, baselineSideM = HEX_SIDE_DEFAULT_M, categoryTotals = null) {
  const weights = categoryTotals || {
    residential: 1, work: 1, commercial: 1, leisure: 1, public_service: 1,
  }
  const scoredTopCoords = result => {
    const ranked = result.grids.map(g => {
      let score = 0
      for (const id of DEMAND_ZONE_IDS) score += (weights[id] || 0) * (g.sharesSmoothed[id] || 0)
      // 归一化到每平方公里密度，避免大格子天然面积大拉高排名
      return { gridId: g.gridId, centerLng: g.centerLng, centerLat: g.centerLat, density: score / result.areaKm2PerCell }
    }).sort((a, b) => b.density - a.density)
    const topCount = Math.max(5, Math.round(result.grids.length * 0.1))
    return ranked.slice(0, topCount)
  }

  const base = resultsBySideM[baselineSideM]
  if (!base) return null
  const baseTop = scoredTopCoords(base)
  const projection = createLocalProjection(base.grids[0].centerLng, base.grids[0].centerLat)
  const basePts = baseTop.map(item => projection.toMeters([item.centerLng, item.centerLat]))

  const scales = {}
  for (const [sideStr, res] of Object.entries(resultsBySideM)) {
    const side = Number(sideStr)
    const top = scoredTopCoords(res)
    let matched = 0
    const matchRadiusM = Math.max(base.sideLengthM, res.sideLengthM) * 1.15
    for (const item of top) {
      const [x, y] = projection.toMeters([item.centerLng, item.centerLat])
      const hit = basePts.some(([bx, by]) => Math.hypot(x - bx, y - by) <= matchRadiusM)
      if (hit) matched += 1
    }
    scales[side] = {
      sideLengthM: side,
      gridCount: res.gridCount,
      areaKm2PerCell: res.areaKm2PerCell,
      straddlingBuildings: res.straddlingBuildings,
      conservationPassed: res.conservation.passed,
      exactRelError: res.conservation.exactRelError,
      smoothedRelError: res.conservation.smoothedRelError,
      top10PctCount: top.length,
      hotspotOverlapRate: top.length > 0 ? Number((matched / top.length).toFixed(3)) : null,
    }
  }
  return scales
}
