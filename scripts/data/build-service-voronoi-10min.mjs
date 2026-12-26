import fs from 'node:fs'
import path from 'node:path'
import { assetRoot } from '../lib/source-paths.mjs'
import {
  computeFreeFlowSpeedKmh,
  roundTo,
  SCENARIO_DEFINITIONS,
} from '../lib/road-speed-model.mjs'
import {
  buildSmoothIsochroneGeometry,
  buildSmoothPartitionGeometries,
  cleanLabelSpeckles,
  pickVoronoiColor,
  pickVoronoiFillColor,
  pointInRing,
} from '../lib/voronoi-grid.mjs'

// 魏都区纯道路耗时（不计排队时间）10 分钟平滑路网泰森多边形与光滑可重叠影响范围生成脚本：
// 1. 以每座当前时段公开可用的魏都区充电站为基准，严格不计排队/等待时间，仅计算纯驾车道路耗时（≤ 600 秒）；
// 2. 沿 OSM 有向路网（尊重单行与禁转约束）结合 S06 8 情景分时速度执行反向 Dijkstra；
// 3. 在 60m 精细采样场（约 25,100 格）上输出三套零锯齿光滑多边形图层：
//    - voronoi：共享拓扑弧平滑 + Douglas-Peucker 折线化简的 10 分钟路网时间泰森多边形（相邻零缝隙、边界随路况真实偏移）；
//    - stationServiceAreas：每座可用站基于 Marching Squares 提取的 10 分钟光滑可重叠等时圈多边形；
//    - overlapBands：10 分钟内被多座可用站重叠覆盖的 5 档光滑重叠深度面。

export const S07_VORONOI_VERSION = 'S07_voronoi_10min_smooth_20261124'

const EARTH_RADIUS_M = 6371008.8
const REF_LNG = 113.82
const REF_LAT = 34.03
const METERS_PER_DEG_LAT = (Math.PI * EARTH_RADIUS_M) / 180
const METERS_PER_DEG_LNG = METERS_PER_DEG_LAT * Math.cos((REF_LAT * Math.PI) / 180)

const CELL_SIZE_M = 60
const CELL_AREA_KM2 = (CELL_SIZE_M * CELL_SIZE_M) / 1_000_000
const TRAVEL_LIMIT_SEC = 600 // 固定 10 分钟纯道路耗时阈值（不计排队）
const STATION_SNAP_MAX_M = 300
const CELL_SNAP_MAX_M = 400
// 校准为支路出车 15 km/h（封顶 90s），替代此前偏失真的 10 km/h，并加主干交叉口轻度信号灯延迟（15s）
const ACCESS_CONNECTOR_SPEED_MPS = 15 / 3.6
const MAX_CONNECTOR_SECONDS = 90
const MAJOR_INTERSECTION_DELAY_SEC = 15
const MAJOR_HIGHWAY_SET = new Set(['trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link'])
const SMALL_HOLE_MAX_CELLS = 10

const SCENARIO_CLOCK_HOURS = {
  early_morning: 2,
  morning: 9,
  afternoon: 15,
  night: 20,
}

const OVERLAP_BAND_SPECS = [
  { key: 'band_1_5', label: '1–5 站重叠', min: 1, max: 5, color: '#dbeafe' },
  { key: 'band_6_15', label: '6–15 站重叠', min: 6, max: 15, color: '#93c5fd' },
  { key: 'band_16_35', label: '16–35 站重叠', min: 16, max: 35, color: '#38bdf8' },
  { key: 'band_36_70', label: '36–70 站重叠', min: 36, max: 70, color: '#0284c7' },
  { key: 'band_71_plus', label: '71+ 站重叠', min: 71, max: Infinity, color: '#0f766e' },
]

function toMeters([lng, lat]) {
  return [(lng - REF_LNG) * METERS_PER_DEG_LNG, (lat - REF_LAT) * METERS_PER_DEG_LAT]
}

function fromMeters([x, y]) {
  return [REF_LNG + x / METERS_PER_DEG_LNG, REF_LAT + y / METERS_PER_DEG_LAT]
}

function pointToSegmentInfo(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-9) {
    return { dist: Math.hypot(px - ax, py - ay), fraction: 0 }
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  return { dist: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), fraction: t }
}

class SpatialGrid {
  constructor(cellSizeM = 250) {
    this.cellSize = cellSizeM
    this.buckets = new Map()
  }

  insertPoint(x, y, item) {
    const key = `${Math.floor(x / this.cellSize)}:${Math.floor(y / this.cellSize)}`
    let list = this.buckets.get(key)
    if (!list) {
      list = []
      this.buckets.set(key, list)
    }
    list.push({ x, y, item })
  }

  queryRadius(x, y, radiusM) {
    const minCx = Math.floor((x - radiusM) / this.cellSize)
    const maxCx = Math.floor((x + radiusM) / this.cellSize)
    const minCy = Math.floor((y - radiusM) / this.cellSize)
    const maxCy = Math.floor((y + radiusM) / this.cellSize)
    const results = []
    const rSq = radiusM * radiusM
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const list = this.buckets.get(`${cx}:${cy}`)
        if (!list) continue
        for (const entry of list) {
          const dx = entry.x - x
          const dy = entry.y - y
          if (dx * dx + dy * dy <= rSq) results.push(entry)
        }
      }
    }
    return results
  }
}

class MinHeap {
  constructor() {
    this.items = []
  }

  get size() {
    return this.items.length
  }

  push(item) {
    this.items.push(item)
    let idx = this.items.length - 1
    while (idx > 0) {
      const parent = (idx - 1) >> 1
      if (this.items[parent].cost <= this.items[idx].cost) break
      const tmp = this.items[parent]
      this.items[parent] = this.items[idx]
      this.items[idx] = tmp
      idx = parent
    }
  }

  pop() {
    if (this.items.length === 0) return null
    const top = this.items[0]
    const last = this.items.pop()
    if (this.items.length > 0) {
      this.items[0] = last
      const len = this.items.length
      let idx = 0
      while (true) {
        const left = idx * 2 + 1
        const right = left + 1
        let smallest = idx
        if (left < len && this.items[left].cost < this.items[smallest].cost) smallest = left
        if (right < len && this.items[right].cost < this.items[smallest].cost) smallest = right
        if (smallest === idx) break
        const tmp = this.items[idx]
        this.items[idx] = this.items[smallest]
        this.items[smallest] = tmp
        idx = smallest
      }
    }
    return top
  }
}

function isBlockedNode(tags = {}) {
  const explicitAccess = tags.motorcar || tags.motor_vehicle || tags.access
  if (explicitAccess === 'yes' || explicitAccess === 'permissive') return false
  if (['bollard', 'block', 'bus_trap', 'cycle_barrier', 'gate', 'lift_gate'].includes(tags.barrier)) {
    return true
  }
  return tags.access === 'no' || tags.access === 'private'
}

function buildTurnRestrictions(rawRestrictions = []) {
  const forbidden = new Map()
  const only = new Map()
  const noUturn = new Set()
  const onlyUturn = new Set()

  for (const rel of rawRestrictions) {
    const members = rel.members || []
    const fromWay = members.find(m => m.role === 'from')?.ref
    const toWay = members.find(m => m.role === 'to')?.ref
    const viaNode = members.find(m => m.role === 'via' && m.type === 'node')?.ref
    const tags = rel.tags || {}
    const type = String(tags.restriction || '')
    if (!fromWay || !toWay || !viaNode || tags['restriction:conditional'] || tags.except) continue
    const key = `${viaNode}:${fromWay}`
    if (type === 'no_u_turn' && String(fromWay) === String(toWay)) noUturn.add(key)
    else if (type === 'only_u_turn' && String(fromWay) === String(toWay)) onlyUturn.add(key)
    else if (type.startsWith('no_')) {
      if (!forbidden.has(key)) forbidden.set(key, new Set())
      forbidden.get(key).add(String(toWay))
    } else if (type.startsWith('only_')) {
      if (!only.has(key)) only.set(key, new Set())
      only.get(key).add(String(toWay))
    }
  }
  return { forbidden, only, noUturn, onlyUturn }
}

function allowedTurn(restrictions, nodeIdStr, incomingEdge, outgoingEdgeIndex, edges) {
  if (outgoingEdgeIndex === -1) return true
  const outgoing = edges[outgoingEdgeIndex]
  const key = `${nodeIdStr}:${incomingEdge.way}`
  const isUturn = incomingEdge.aIdx === outgoing.bIdx && incomingEdge.way === outgoing.way
  if (restrictions.noUturn.has(key) && isUturn) return false
  if (restrictions.onlyUturn.has(key) && !isUturn) return false
  const forb = restrictions.forbidden.get(key)
  if (forb && forb.has(outgoing.way)) return false
  const onlySet = restrictions.only.get(key)
  if (onlySet && !onlySet.has(outgoing.way)) return false
  return true
}

function extractBoundaryPolygonsMetric(boundaryGeoJSON) {
  const polygons = []
  for (const feat of boundaryGeoJSON.features || []) {
    const geom = feat?.geometry
    if (!geom) continue
    const polyList = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    for (const rings of polyList) {
      polygons.push(rings.map(ring => ring.map(pt => toMeters(pt))))
    }
  }
  return polygons
}

function pointInBoundaryMetric(pt, boundaryPolygonsMetric) {
  for (const rings of boundaryPolygonsMetric) {
    if (!pointInRing(pt, rings[0])) continue
    let inHole = false
    for (let i = 1; i < rings.length; i += 1) {
      if (pointInRing(pt, rings[i])) {
        inHole = true
        break
      }
    }
    if (!inHole) return true
  }
  return false
}

// 判定充电站在指定时段是否属于魏都区内可用公开站（剔除区外、暂停、非公开与范围待核站）
function isAvailableStationAtScenario(props, timePeriod) {
  if (props.inside_boundary === false || props.public_access !== true) return false
  const flags = Array.isArray(props.scope_review_flags) ? props.scope_review_flags.filter(Boolean) : []
  if (flags.length > 0) return false
  const hour = SCENARIO_CLOCK_HOURS[timePeriod] ?? 9
  const rawHours = String(props.opening_hours || '').trim()
  if (rawHours === '暂停开放' || props.daily_open_hours === 0) return false
  const m = rawHours.match(/(\d{1,2}):(\d{2})\s*[-–~至]\s*(\d{1,2}):(\d{2})/)
  if (m) {
    const startH = Number(m[1]) + Number(m[2]) / 60
    const endH = Number(m[3]) + Number(m[4]) / 60
    if (endH > startH) return hour + 0.5 >= startH && hour + 0.5 <= endH
  }
  return true
}

function buildSegmentIndex(edges, nodeCoordsMetric) {
  const segGrid = new SpatialGrid(250)
  const segmentsByPair = new Map()
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const pairKey = e.aIdx < e.bIdx ? `${e.aIdx}|${e.bIdx}` : `${e.bIdx}|${e.aIdx}`
    let pair = segmentsByPair.get(pairKey)
    if (!pair) {
      const na = nodeCoordsMetric[e.aIdx]
      const nb = nodeCoordsMetric[e.bIdx]
      if (!na || !nb) continue
      const [ax, ay] = na
      const [bx, by] = nb
      pair = {
        aIdx: e.aIdx,
        bIdx: e.bIdx,
        ax,
        ay,
        bx,
        by,
        midX: (ax + bx) / 2,
        midY: (ay + by) / 2,
        edgeIndices: [],
      }
      segmentsByPair.set(pairKey, pair)
      segGrid.insertPoint(pair.midX, pair.midY, pair)
    }
    pair.edgeIndices.push(i)
  }
  return segGrid
}

// 无向 BFS 识别可通行路网最大连通分量边集合，防止采样格/站点落入断头路孤岛产生假破洞
function computeMainComponentEdgeSet(edges = []) {
  const undir = new Map()
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    if (!e) continue
    let la = undir.get(e.aIdx)
    if (!la) { la = []; undir.set(e.aIdx, la) }
    la.push(e.bIdx)
    let lb = undir.get(e.bIdx)
    if (!lb) { lb = []; undir.set(e.bIdx, lb) }
    lb.push(e.aIdx)
  }
  const compOf = new Map()
  let bestComp = 0
  let bestSize = 0
  let cid = 0
  for (const start of undir.keys()) {
    if (compOf.has(start)) continue
    cid += 1
    const stack = [start]
    compOf.set(start, cid)
    let sz = 0
    while (stack.length > 0) {
      const u = stack.pop()
      sz += 1
      const nbrs = undir.get(u) || []
      for (let k = 0; k < nbrs.length; k += 1) {
        const v = nbrs[k]
        if (!compOf.has(v)) {
          compOf.set(v, cid)
          stack.push(v)
        }
      }
    }
    if (sz > bestSize) {
      bestSize = sz
      bestComp = cid
    }
  }
  const allowed = new Set()
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    if (e && compOf.get(e.aIdx) === bestComp) allowed.add(i)
  }
  return allowed
}

function snapMetricPoint(px, py, maxDistM, segGrid, edges, allowedEdgeSet = null) {
  const candidates = segGrid.queryRadius(px, py, maxDistM + 550)
  let best = null
  for (const entry of candidates) {
    const seg = entry.item
    if (allowedEdgeSet && !seg.edgeIndices.some(idx => allowedEdgeSet.has(idx))) continue
    const info = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by)
    if (info.dist <= maxDistM && (!best || info.dist < best.distM)) {
      best = { seg, distM: info.dist, fraction: info.fraction }
    }
  }
  if (!best) return null
  const validIndices = allowedEdgeSet
    ? best.seg.edgeIndices.filter(idx => allowedEdgeSet.has(idx))
    : best.seg.edgeIndices
  const branches = validIndices.map(edgeIdx => {
    const edge = edges[edgeIdx]
    const f = edge.aIdx === best.seg.aIdx ? best.fraction : 1 - best.fraction
    return { edgeIdx, fraction: f, bIdx: edge.bIdx }
  })
  return {
    distM: best.distM,
    connectorSeconds: Math.min(MAX_CONNECTOR_SECONDS, best.distM / ACCESS_CONNECTOR_SPEED_MPS),
    branches,
  }
}

// 仅填充完全被可达格包围的极小封闭不可达空洞（≤ maxHoleCells 格），消除采样离散导致的碎洞
function fillTinyInternalHoles(timeField, cols, rows, limitSec, maxHoleCells = SMALL_HOLE_MAX_CELLS) {
  const total = cols * rows
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)

  for (let idx = 0; idx < total; idx += 1) {
    if (timeField[idx] <= limitSec || visited[idx]) continue
    let head = 0
    let tail = 0
    let touchesBorder = false
    let neighborSum = 0
    let neighborCount = 0
    const hole = []

    visited[idx] = 1
    queue[tail++] = idx

    while (head < tail) {
      const cur = queue[head++]
      hole.push(cur)
      const c = cur % cols
      const r = (cur - c) / cols
      if (c === 0 || c === cols - 1 || r === 0 || r === rows - 1) touchesBorder = true

      const neighbors = []
      if (c > 0) neighbors.push(cur - 1)
      if (c + 1 < cols) neighbors.push(cur + 1)
      if (r > 0) neighbors.push(cur - cols)
      if (r + 1 < rows) neighbors.push(cur + cols)

      for (const nIdx of neighbors) {
        if (timeField[nIdx] <= limitSec) {
          neighborSum += timeField[nIdx]
          neighborCount += 1
        } else if (!visited[nIdx]) {
          visited[nIdx] = 1
          queue[tail++] = nIdx
        }
      }
    }

    if (!touchesBorder && hole.length <= maxHoleCells && neighborCount > 0) {
      const fillVal = Math.min(limitSec, neighborSum / neighborCount)
      for (const cellIdx of hole) timeField[cellIdx] = fillVal
    }
  }
}

// 反向有向 Dijkstra（仅纯道路耗时 ≤ 600s，不计排队时间；含主干交叉口轻度信号灯延迟）
function runReverseNodeCosts(targetSnap, edges, reverseAdj, nodeIdsStr, nodeCount, restrictions, scenarioKey, signalNodeFlags = null) {
  if (!targetSnap) return null
  const keyStride = Math.max(65536, edges.length + 2)
  const costs = new Map()
  const heap = new MinHeap()
  const reachedNodeCosts = new Float32Array(nodeCount)
  reachedNodeCosts.fill(Infinity)
  const reachedIncomingEdgeCosts = new Float32Array(edges.length)
  reachedIncomingEdgeCosts.fill(Infinity)

  for (const branch of targetSnap.branches) {
    const edge = edges[branch.edgeIdx]
    const edgeTime = edge.secondsByScenario[scenarioKey]
    const nextIdx = branch.fraction > 1e-6 ? branch.edgeIdx : -1
    const key = edge.aIdx * keyStride + (nextIdx + 1)
    const cost = branch.fraction * edgeTime + targetSnap.connectorSeconds
    if (cost <= TRAVEL_LIMIT_SEC && cost < (costs.get(key) ?? Infinity)) {
      costs.set(key, cost)
      heap.push({ cost, nodeIdx: edge.aIdx, nextIdx })
    }
    if (branch.fraction >= 1 - 1e-6) {
      const endKey = edge.bIdx * keyStride
      const endCost = targetSnap.connectorSeconds
      if (endCost <= TRAVEL_LIMIT_SEC && endCost < (costs.get(endKey) ?? Infinity)) {
        costs.set(endKey, endCost)
        heap.push({ cost: endCost, nodeIdx: edge.bIdx, nextIdx: -1 })
      }
    }
  }

  while (heap.size > 0) {
    const current = heap.pop()
    const curKey = current.nodeIdx * keyStride + (current.nextIdx + 1)
    if (current.cost !== costs.get(curKey)) continue

    if (current.cost < reachedNodeCosts[current.nodeIdx]) {
      reachedNodeCosts[current.nodeIdx] = current.cost
    }

    const incomingIndices = reverseAdj[current.nodeIdx]
    if (!incomingIndices) continue
    const nodeIdStr = nodeIdsStr[current.nodeIdx]
    for (let i = 0; i < incomingIndices.length; i += 1) {
      const inIdx = incomingIndices[i]
      const inEdge = edges[inIdx]
      if (!allowedTurn(restrictions, nodeIdStr, inEdge, current.nextIdx, edges)) continue
      if (current.cost < reachedIncomingEdgeCosts[inIdx]) {
        reachedIncomingEdgeCosts[inIdx] = current.cost
      }
      const nextEdge = current.nextIdx >= 0 ? edges[current.nextIdx] : null
      const signalDelay = (
        signalNodeFlags
        && signalNodeFlags[current.nodeIdx]
        && nextEdge
        && inEdge.way !== nextEdge.way
      )
        ? MAJOR_INTERSECTION_DELAY_SEC
        : 0
      const total = current.cost + inEdge.secondsByScenario[scenarioKey] + signalDelay
      if (total > TRAVEL_LIMIT_SEC) continue
      const nextKey = inEdge.aIdx * keyStride + (inIdx + 1)
      if (total < (costs.get(nextKey) ?? Infinity)) {
        costs.set(nextKey, total)
        heap.push({ cost: total, nodeIdx: inEdge.aIdx, nextIdx: inIdx })
      }
    }
  }

  reachedNodeCosts.byIncomingEdge = reachedIncomingEdgeCosts
  return reachedNodeCosts
}

function main() {
  const startMs = Date.now()
  const root = assetRoot()
  const boundaryPath = path.join(root, '02_研究区基础数据/boundary/weidu_boundary.geojson')
  const networkPath = path.join(root, '02_研究区基础数据/roads/road_network.json')
  const s06RoadsPath = path.join(root, '99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/weidu_roads_speed_scenarios.geojson')
  const stationsPath = path.join(root, '99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson')

  const outDir = path.join(root, '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124')
  const regPath = path.join(root, '00_清单与使用说明/新增数据登记_20261124_路网泰森分区与10分钟范围S07.txt')

  const boundaryGeoJSON = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const networkJSON = JSON.parse(fs.readFileSync(networkPath, 'utf8'))
  const s06RoadsGeoJSON = JSON.parse(fs.readFileSync(s06RoadsPath, 'utf8'))
  const stationsGeoJSON = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))

  // 1. 索引 S06 情景速度表（研究区 + 1.8km 缓冲全覆盖），外围远端路段按自由流分级兜底
  const s06SpeedByWayId = new Map()
  for (const feat of s06RoadsGeoJSON.features || []) {
    const p = feat.properties || {}
    if (p.osmId && p.scenarios) {
      s06SpeedByWayId.set(String(p.osmId), p.scenarios)
    }
  }

  // 为全部路网节点建立紧凑整数下标，显著加速 60m 精细格网反向最短路查询
  const rawNodes = networkJSON.nodes || []
  const nodeCount = rawNodes.length
  const nodeIndexById = new Map()
  const nodeIdsStr = new Array(nodeCount)
  const nodeCoordsMetric = new Array(nodeCount)
  const nodeBlocked = new Uint8Array(nodeCount)

  for (let i = 0; i < nodeCount; i += 1) {
    const node = rawNodes[i]
    const idStr = String(node.id)
    nodeIndexById.set(idStr, i)
    nodeIdsStr[i] = idStr
    nodeCoordsMetric[i] = toMeters(node.coordinates)
    if (isBlockedNode(node.tags)) nodeBlocked[i] = 1
  }

  const restrictions = buildTurnRestrictions(networkJSON.turnRestrictions || [])
  const routableEdges = []
  const reverseAdj = new Array(nodeCount)

  for (const rawEdge of networkJSON.edges || []) {
    if (!rawEdge.motorVehicleCandidate || !rawEdge.directionKnown) continue
    if (rawEdge.motorAccess === 'prohibited' || rawEdge.motorAccess === 'restricted') continue
    const aIdx = nodeIndexById.get(String(rawEdge.from))
    const bIdx = nodeIndexById.get(String(rawEdge.to))
    if (aIdx === undefined || bIdx === undefined || nodeBlocked[aIdx] || nodeBlocked[bIdx]) continue

    const wayId = String(rawEdge.osmWayId)
    const s06Scenarios = s06SpeedByWayId.get(wayId)
    const fallbackFree = s06Scenarios ? null : computeFreeFlowSpeedKmh({ highway: rawEdge.highway })
    if (!s06Scenarios && !fallbackFree) continue

    const secondsByScenario = {}
    for (const sc of SCENARIO_DEFINITIONS) {
      const speedKmh = s06Scenarios
        ? s06Scenarios[sc.key].speedKmh
        : fallbackFree.freeFlowKmh
      secondsByScenario[sc.key] = rawEdge.lengthM / (speedKmh / 3.6)
    }

    const idx = routableEdges.length
    routableEdges.push({
      id: rawEdge.id,
      aIdx,
      bIdx,
      way: wayId,
      highway: rawEdge.highway || null,
      lengthM: Number(rawEdge.lengthM),
      secondsByScenario,
    })
    if (!reverseAdj[bIdx]) reverseAdj[bIdx] = []
    reverseAdj[bIdx].push(idx)
  }

  const segGrid = buildSegmentIndex(routableEdges, nodeCoordsMetric)
  const mainComponentEdgeSet = computeMainComponentEdgeSet(routableEdges)
  // 识别主干交叉口节点（≥3 条关联边且含 trunk/primary/secondary），仅在不同道路间转向/切换时计入 15s 信号灯延迟
  const nodeWaySets = new Array(nodeCount)
  const nodeHasMajorEdge = new Uint8Array(nodeCount)
  for (const e of routableEdges) {
    if (MAJOR_HIGHWAY_SET.has(e.highway)) {
      nodeHasMajorEdge[e.aIdx] = 1
      nodeHasMajorEdge[e.bIdx] = 1
    }
    if (!nodeWaySets[e.aIdx]) nodeWaySets[e.aIdx] = new Set()
    if (!nodeWaySets[e.bIdx]) nodeWaySets[e.bIdx] = new Set()
    nodeWaySets[e.aIdx].add(e.way)
    nodeWaySets[e.bIdx].add(e.way)
  }
  const signalNodeFlags = new Uint8Array(nodeCount)
  for (let i = 0; i < nodeCount; i += 1) {
    if (nodeHasMajorEdge[i] && nodeWaySets[i] && nodeWaySets[i].size >= 2) {
      signalNodeFlags[i] = 1
    }
  }

  // 2. 在魏都区行政边界内生成 60m 精细采样场并吸附到有向路网
  const boundaryPolygonsMetric = extractBoundaryPolygonsMetric(boundaryGeoJSON)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const rings of boundaryPolygonsMetric) {
    for (const [x, y] of rings[0]) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }

  const originX = Math.floor(minX / CELL_SIZE_M) * CELL_SIZE_M
  const originY = Math.floor(minY / CELL_SIZE_M) * CELL_SIZE_M
  const cols = Math.ceil((maxX - originX) / CELL_SIZE_M)
  const rows = Math.ceil((maxY - originY) / CELL_SIZE_M)
  const totalGridSlots = cols * rows

  const cornerToLngLat = (col, row) => fromMeters([originX + col * CELL_SIZE_M, originY + row * CELL_SIZE_M])

  const cells = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const cx = originX + (col + 0.5) * CELL_SIZE_M
      const cy = originY + (row + 0.5) * CELL_SIZE_M
      if (!pointInBoundaryMetric([cx, cy], boundaryPolygonsMetric)) continue
      const snap = snapMetricPoint(cx, cy, CELL_SNAP_MAX_M, segGrid, routableEdges, mainComponentEdgeSet)
      cells.push({ col, row, gridIdx: row * cols + col, cx, cy, snap })
    }
  }

  // 3. 提前吸附所有魏都区内充电站并计算其所处 60m 主格
  const stationEntries = []
  let colorCursor = 0
  for (const feat of stationsGeoJSON.features || []) {
    const props = feat.properties || {}
    const coords = feat.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const [sx, sy] = toMeters(coords)
    const snap = snapMetricPoint(sx, sy, STATION_SNAP_MAX_M, segGrid, routableEdges, mainComponentEdgeSet)
    const homeCol = Math.floor((sx - originX) / CELL_SIZE_M)
    const homeRow = Math.floor((sy - originY) / CELL_SIZE_M)
    const homeGridIdx = (homeCol >= 0 && homeCol < cols && homeRow >= 0 && homeRow < rows)
      ? homeRow * cols + homeCol
      : -1
    stationEntries.push({
      stationId: String(props.id || props.source_id),
      name: props.name || '未命名充电站',
      address: props.address || null,
      lng: coords[0],
      lat: coords[1],
      homeGridIdx,
      props,
      snap,
      fillColor: pickVoronoiFillColor(colorCursor),
      color: pickVoronoiColor(colorCursor),
    })
    colorCursor += 1
  }

  fs.mkdirSync(outDir, { recursive: true })
  const scenarioIndex = {}
  const stationTimeField = new Float32Array(totalGridSlots)

  // 4. 针对全部 8 个日型 × 时段情景分别生成光滑路网泰森分区与光滑 10 分钟可重叠等时圈
  for (const sc of SCENARIO_DEFINITIONS) {
    const availableStations = stationEntries.filter(st => isAvailableStationAtScenario(st.props, sc.timePeriod) && st.snap)

    const nearestStationGrid = new Int32Array(totalGridSlots).fill(-1)
    const nearestSecGrid = new Float32Array(totalGridSlots).fill(Infinity)
    const overlapCountGrid = new Int32Array(totalGridSlots).fill(0)
    const protectedHomeGridIndices = new Set()

    const stationAreaFeatures = []

    for (let sIdx = 0; sIdx < availableStations.length; sIdx += 1) {
      const st = availableStations[sIdx]
      if (st.homeGridIdx >= 0) protectedHomeGridIndices.add(st.homeGridIdx)
      const reachedNodes = runReverseNodeCosts(
        st.snap,
        routableEdges,
        reverseAdj,
        nodeIdsStr,
        nodeCount,
        restrictions,
        sc.key,
        signalNodeFlags,
      )
      if (!reachedNodes) continue

      stationTimeField.fill(Infinity)
      let reachableCount = 0
      let secSum = 0
      let maxSec = 0

      for (let cIdx = 0; cIdx < cells.length; cIdx += 1) {
        const cell = cells[cIdx]
        if (!cell.snap) continue
        let bestSec = Infinity
        const branches = cell.snap.branches
        for (let b = 0; b < branches.length; b += 1) {
          const br = branches[b]
          const nodeCost = reachedNodes.byIncomingEdge
            ? reachedNodes.byIncomingEdge[br.edgeIdx]
            : reachedNodes[br.bIdx]
          if (nodeCost === Infinity) continue
          const edge = routableEdges[br.edgeIdx]
          const totalSec = nodeCost + (1 - br.fraction) * edge.secondsByScenario[sc.key] + cell.snap.connectorSeconds
          if (totalSec < bestSec) bestSec = totalSec
        }
        // 站点自身所在格保底可达（接入耗时 ≤ 600s）
        if (cell.gridIdx === st.homeGridIdx && st.snap.connectorSeconds < bestSec) {
          bestSec = st.snap.connectorSeconds
        }

        if (bestSec <= TRAVEL_LIMIT_SEC) {
          const gIdx = cell.gridIdx
          stationTimeField[gIdx] = bestSec
          reachableCount += 1
          secSum += bestSec
          if (bestSec > maxSec) maxSec = bestSec
          overlapCountGrid[gIdx] += 1
          if (bestSec < nearestSecGrid[gIdx]) {
            nearestSecGrid[gIdx] = bestSec
            nearestStationGrid[gIdx] = sIdx
          }
        }
      }

      if (reachableCount > 0) {
        // 先填充被可达格完全包围的极小封闭空洞，再用 Marching Squares 提取 3/6/10 分钟三层光滑衰减等时圈
        fillTinyInternalHoles(stationTimeField, cols, rows, TRAVEL_LIMIT_SEC, SMALL_HOLE_MAX_CELLS)
        const isoGeom = buildSmoothIsochroneGeometry(
          stationTimeField,
          cols,
          rows,
          TRAVEL_LIMIT_SEC,
          cornerToLngLat,
          {
            outsideFallback: TRAVEL_LIMIT_SEC + 90,
            smoothIterations: 3,
            epsilon: 0.75,
            minRingArea: 0.25,
          },
        )
        const iso3Geom = buildSmoothIsochroneGeometry(
          stationTimeField,
          cols,
          rows,
          180,
          cornerToLngLat,
          {
            outsideFallback: 240,
            smoothIterations: 3,
            epsilon: 0.6,
            minRingArea: 0.12,
          },
        )
        const iso6Geom = buildSmoothIsochroneGeometry(
          stationTimeField,
          cols,
          rows,
          360,
          cornerToLngLat,
          {
            outsideFallback: 420,
            smoothIterations: 3,
            epsilon: 0.65,
            minRingArea: 0.18,
          },
        )
        const decayBands = []
        if (iso6Geom) decayBands.push({ minutes: 6, label: '3–6 分钟', geometry: iso6Geom })
        if (iso3Geom) decayBands.push({ minutes: 3, label: '0–3 分钟', geometry: iso3Geom })
        if (isoGeom) {
          stationAreaFeatures.push({
            type: 'Feature',
            id: st.stationId,
            geometry: isoGeom,
            properties: {
              stationId: st.stationId,
              stationName: st.name,
              address: st.address,
              color: st.color,
              fillColor: st.fillColor,
              stationLng: st.lng,
              stationLat: st.lat,
              cellCount: reachableCount,
              areaKm2: roundTo(reachableCount * CELL_AREA_KM2, 2),
              coverageSharePct: roundTo((reachableCount / cells.length) * 100, 1),
              avgTravelMin: roundTo(secSum / reachableCount / 60, 2),
              maxTravelMin: roundTo(maxSec / 60, 2),
              decayBands,
            },
          })
        }
      }
    }

    // 4a. 清理孤立微碎飞地噪点（保留每座站点自身主格），再用共享拓扑弧一次性提取平滑无锯齿泰森多边形
    cleanLabelSpeckles(nearestStationGrid, cols, rows, protectedHomeGridIndices, 8)
    const voronoiGeomsByStationIdx = buildSmoothPartitionGeometries(
      nearestStationGrid,
      cols,
      rows,
      cornerToLngLat,
      {
        smoothIterations: 5,
        internalEpsilon: 0.72, // 约 43m，令相邻站分界收敛为干脆利落的泰森多边形折线
        outerEpsilon: 0.45, // 约 27m，贴合魏都区与 10 分钟真实可达外廓
        minRingArea: 0.12,
      },
    )

    // 按清洗后的最终泰森标签精确统计各分区面积与到站耗时
    const statsByOwner = new Map()
    let coveredCells = 0
    let overlapSum = 0
    let maxOverlap = 0
    let nearestSecSum = 0

    for (let cIdx = 0; cIdx < cells.length; cIdx += 1) {
      const gIdx = cells[cIdx].gridIdx
      const ownerIdx = nearestStationGrid[gIdx]
      if (ownerIdx < 0) continue
      coveredCells += 1
      const ov = overlapCountGrid[gIdx]
      overlapSum += ov
      if (ov > maxOverlap) maxOverlap = ov
      const sec = nearestSecGrid[gIdx]
      if (Number.isFinite(sec)) nearestSecSum += sec

      let bucket = statsByOwner.get(ownerIdx)
      if (!bucket) {
        bucket = {
          count: 0,
          secSum: 0,
          minSec: Infinity,
          maxSec: 0,
          overlapSum: 0,
          maxOverlap: 0,
        }
        statsByOwner.set(ownerIdx, bucket)
      }
      bucket.count += 1
      if (Number.isFinite(sec)) {
        bucket.secSum += sec
        if (sec < bucket.minSec) bucket.minSec = sec
        if (sec > bucket.maxSec) bucket.maxSec = sec
      }
      bucket.overlapSum += ov
      if (ov > bucket.maxOverlap) bucket.maxOverlap = ov
    }

    const voronoiFeatures = []
    for (const [ownerIdx, geom] of voronoiGeomsByStationIdx.entries()) {
      const st = availableStations[ownerIdx]
      const bucket = statsByOwner.get(ownerIdx)
      if (!st || !bucket || bucket.count === 0) continue
      voronoiFeatures.push({
        type: 'Feature',
        id: st.stationId,
        geometry: geom,
        properties: {
          stationId: st.stationId,
          stationName: st.name,
          address: st.address,
          fillColor: st.fillColor,
          color: st.color,
          stationLng: st.lng,
          stationLat: st.lat,
          cellCount: bucket.count,
          areaKm2: roundTo(bucket.count * CELL_AREA_KM2, 2),
          minTravelMin: Number.isFinite(bucket.minSec) ? roundTo(bucket.minSec / 60, 2) : 0,
          avgTravelMin: roundTo(bucket.secSum / bucket.count / 60, 2),
          maxTravelMin: roundTo(bucket.maxSec / 60, 2),
          avgOverlapCount: roundTo(bucket.overlapSum / bucket.count, 1),
          maxOverlapCount: bucket.maxOverlap,
        },
      })
    }

    // 4b. 构建 5 档光滑重叠覆盖深度面（共享拓扑弧平滑，零方块锯齿）
    const bandLabelGrid = new Int32Array(totalGridSlots).fill(-1)
    const bandCellCounts = new Int32Array(OVERLAP_BAND_SPECS.length)
    for (let cIdx = 0; cIdx < cells.length; cIdx += 1) {
      const gIdx = cells[cIdx].gridIdx
      const ov = overlapCountGrid[gIdx]
      if (ov <= 0) continue
      for (let bIdx = 0; bIdx < OVERLAP_BAND_SPECS.length; bIdx += 1) {
        const spec = OVERLAP_BAND_SPECS[bIdx]
        if (ov >= spec.min && ov <= spec.max) {
          bandLabelGrid[gIdx] = bIdx
          bandCellCounts[bIdx] += 1
          break
        }
      }
    }
    cleanLabelSpeckles(bandLabelGrid, cols, rows, new Set(), 6)
    const bandGeoms = buildSmoothPartitionGeometries(
      bandLabelGrid,
      cols,
      rows,
      cornerToLngLat,
      {
        smoothIterations: 5,
        internalEpsilon: 0.65,
        outerEpsilon: 0.45,
        minRingArea: 0.15,
      },
    )

    const overlapBandFeatures = []
    for (let bIdx = 0; bIdx < OVERLAP_BAND_SPECS.length; bIdx += 1) {
      const geom = bandGeoms.get(bIdx)
      if (!geom) continue
      const band = OVERLAP_BAND_SPECS[bIdx]
      const cnt = bandCellCounts[bIdx]
      overlapBandFeatures.push({
        type: 'Feature',
        id: band.key,
        geometry: geom,
        properties: {
          bandKey: band.key,
          label: band.label,
          minStations: band.min,
          maxStations: Number.isFinite(band.max) ? band.max : null,
          color: band.color,
          cellCount: cnt,
          areaKm2: roundTo(cnt * CELL_AREA_KM2, 2),
          areaSharePct: roundTo((cnt / cells.length) * 100, 1),
        },
      })
    }

    const meta = {
      version: S07_VORONOI_VERSION,
      scenarioKey: sc.key,
      label: sc.label,
      generatedAt: new Date().toISOString(),
      crs: 'EPSG:4326',
      travelTimeLimitMin: 10,
      queueTimeIncluded: false,
      cellSizeM: CELL_SIZE_M,
      geometryMethod: 'shared_arc_smooth_voronoi_and_marching_squares_isochrone',
      availableStationCount: availableStations.length,
      voronoiRegionCount: voronoiFeatures.length,
      stationAreaCount: stationAreaFeatures.length,
      totalCellsInBoundary: cells.length,
      totalBoundaryAreaKm2: roundTo(cells.length * CELL_AREA_KM2, 2),
      coveredCells10Min: coveredCells,
      coveredAreaKm2: roundTo(coveredCells * CELL_AREA_KM2, 2),
      coveredAreaPct: roundTo((coveredCells / cells.length) * 100, 1),
      avgOverlapStations: coveredCells > 0 ? roundTo(overlapSum / coveredCells, 1) : 0,
      maxOverlapStations: maxOverlap,
      avgNearestTravelMin: coveredCells > 0 ? roundTo(nearestSecSum / coveredCells / 60, 2) : null,
      dataNature: '纯道路耗时（不计排队时间）：基于 60m 精细有向路网反向 Dijkstra + 共享拓扑弧平滑泰森分区 & Marching Squares 光滑 10 分钟等时圈',
    }

    const payload = {
      metadata: meta,
      voronoi: {
        type: 'FeatureCollection',
        features: voronoiFeatures,
      },
      stationServiceAreas: {
        type: 'FeatureCollection',
        features: stationAreaFeatures,
      },
      overlapBands: {
        type: 'FeatureCollection',
        features: overlapBandFeatures,
      },
    }

    const scFilename = `service_voronoi_10min_${sc.key}.json`
    fs.writeFileSync(path.join(outDir, scFilename), JSON.stringify(payload), 'utf8')
    scenarioIndex[sc.key] = { ...meta, file: scFilename }
  }

  fs.writeFileSync(
    path.join(outDir, 'index.json'),
    `${JSON.stringify({ version: S07_VORONOI_VERSION, scenarios: scenarioIndex }, null, 2)}\n`,
    'utf8',
  )

  const readmeTxt = [
    '魏都区纯道路耗时（不计排队）10 分钟平滑路网泰森分区与光滑可重叠影响范围说明（S07_20261124）',
    '更新日期：2026-11-24',
    '坐标系：EPSG:4326（WGS84）',
    '',
    '一、计算与几何平滑口径',
    '1. 严禁计入排队/等待时间：仅计算 OSM 有向路网纯驾车耗时（边长 / S06 分时速度 + 末端接入步行耗时 ≤ 600 秒）。',
    '2. 基准站集合：仅纳入魏都区研究边界内、当前时段公开可用且无待核标记的在服充电站（如工作日上午 168 座）。',
    '3. 零锯齿平滑几何：',
    '   - 泰森分区（voronoi）：基于 60m 精细采样场 + 孤立飞地清理（保护各站主格）+ 共享拓扑弧（Shared-Arc）平滑与 Douglas-Peucker 折线化简，彻底消除像素阶梯锯齿，相邻分区严格零缝隙拼接，且边界随路况与 10 分钟阈值真实移动；',
    '   - 可重叠影响范围（stationServiceAreas）：基于 Marching Squares 在连续路网耗时标量场上线性插值提取光滑 10 分钟等时圈多边形，每座可用站独立保留，允许自由重叠与多站叠图对比；',
    '   - 重叠深度面（overlapBands）：5 档重叠站数分层（1–5 / 6–15 / 16–35 / 36–70 / 71+ 站），同样经共享拓扑弧平滑。',
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(path.join(outDir, '整理与说明.txt'), readmeTxt, 'utf8')

  const wm = scenarioIndex.weekday_morning
  const em = scenarioIndex.weekday_early_morning
  const regTxt = [
    '新增数据：魏都区纯道路耗时 10 分钟平滑路网泰森分区与可重叠等时圈（S07_20261124）',
    '登记日期：2026-11-24',
    '目录：99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124',
    '坐标系：EPSG:4326（WGS84）',
    '',
    '用途：不考虑排队时间，单纯按有向路网行驶耗时（≤10分钟）为每座可用充电站生成零锯齿平滑泰森多边形与光滑可重叠 10 分钟等时圈，供 ChargeLink 地图直接渲染。',
    '',
    `汇总核对：60m 精细采样场共 ${wm.totalCellsInBoundary} 采样点（${wm.totalBoundaryAreaKm2} km²）；工作日早高峰 ${wm.availableStationCount} 座可用站生成 ${wm.voronoiRegionCount} 个平滑泰森分区与 ${wm.stationAreaCount} 个光滑可重叠 10 分钟等时圈，10 分钟覆盖面积 ${wm.coveredAreaKm2} km²（${wm.coveredAreaPct}%），平均重叠覆盖 ${wm.avgOverlapStations} 站（最高 ${wm.maxOverlapStations} 站），平均最短到站车程 ${wm.avgNearestTravelMin} 分钟；凌晨畅通期覆盖率升至 ${em.coveredAreaPct}%（平均车程 ${em.avgNearestTravelMin} 分钟）。`,
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(regPath, regTxt, 'utf8')

  const elapsedSec = roundTo((Date.now() - startMs) / 1000, 1)
  console.log(`Built smooth S07 Voronoi & isochrones in ${elapsedSec}s`)
  console.log(JSON.stringify(scenarioIndex, null, 2))
}

main()
