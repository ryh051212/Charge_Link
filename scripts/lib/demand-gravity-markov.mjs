// 路网阻抗、双约束重力模型与非齐次马尔可夫转移模块（P2，纯 JS 零依赖）
// 职责：
// 1. 复用 road_network.json 与 S06 分时速度情景构建有向加权路网，计算 N×N 格间最短耗时 c_ij(min) 与距离 d_ij(km)；
// 2. 构建工作日/周末 4 时段非齐次马尔可夫 5×5 功能区转移矩阵 P(k→k'|d,t)，严格守恒总车辆数；
// 3. 通过双约束重力模型（Furness / IPF）在无真实 OD 条件下合成跨六边形流矩阵 T_ij(d,t)。

import { ROAD_CLASS_PLANNING_SPECS } from './road-speed-model.mjs'
import { DEMAND_ZONE_IDS } from './hex-gfa-dasymetric.mjs'

const EARTH_RADIUS_M = 6371008.8
const EPS = 1e-12

function createLocalProjection(refLng, refLat) {
  const metersPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180
  const metersPerDegLng = metersPerDegLat * Math.cos((refLat * Math.PI) / 180)
  return {
    toMeters([lng, lat]) {
      return [(lng - refLng) * metersPerDegLng, (lat - refLat) * metersPerDegLat]
    },
    distanceM(a, b) {
      const dx = (a[0] - b[0]) * metersPerDegLng
      const dy = (a[1] - b[1]) * metersPerDegLat
      return Math.hypot(dx, dy)
    },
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
    let i = this.items.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.items[p].t <= this.items[i].t) break
      const tmp = this.items[p]
      this.items[p] = this.items[i]
      this.items[i] = tmp
      i = p
    }
  }

  pop() {
    if (!this.items.length) return null
    const top = this.items[0]
    const last = this.items.pop()
    if (this.items.length) {
      this.items[0] = last
      let i = 0
      const n = this.items.length
      while (true) {
        let smallest = i
        const left = (i << 1) + 1
        const right = left + 1
        if (left < n && this.items[left].t < this.items[smallest].t) smallest = left
        if (right < n && this.items[right].t < this.items[smallest].t) smallest = right
        if (smallest === i) break
        const tmp = this.items[smallest]
        this.items[smallest] = this.items[i]
        this.items[i] = tmp
        i = smallest
      }
    }
    return top
  }
}

// 场景兜底拥堵系数（仅在 road_network 边未命中 S06 osmId 时使用）
const FALLBACK_TTI_BY_SCENARIO = Object.freeze({
  weekday_early_morning: 1.02,
  weekday_morning: 1.32,
  weekday_afternoon: 1.18,
  weekday_night: 1.30,
  weekend_early_morning: 1.02,
  weekend_morning: 1.14,
  weekend_afternoon: 1.26,
  weekend_night: 1.18,
})

function buildRoadSpeedLookup(roadSpeedsGeoJSON) {
  const byOsmId = new Map()
  const features = Array.isArray(roadSpeedsGeoJSON?.features) ? roadSpeedsGeoJSON.features : []
  for (const feat of features) {
    const props = feat?.properties || {}
    const osmId = String(props.osmId ?? '').trim()
    if (!osmId || !props.scenarios) continue
    byOsmId.set(osmId, props.scenarios)
  }
  return byOsmId
}

/**
 * 构建指定情景的有向加权路网（nodeId -> outgoing edges [{ to, sec, m }]）。
 */
export function buildScenarioRoadGraph(roadNetwork, roadSpeedsGeoJSON, scenarioKey = 'weekday_morning') {
  const nodes = Array.isArray(roadNetwork?.nodes) ? roadNetwork.nodes : []
  const edges = Array.isArray(roadNetwork?.edges) ? roadNetwork.edges : []
  const speedLookup = buildRoadSpeedLookup(roadSpeedsGeoJSON)
  const fallbackTti = FALLBACK_TTI_BY_SCENARIO[scenarioKey] ?? 1.2

  const nodeCoordsById = new Map()
  for (const node of nodes) {
    if (!node || !Array.isArray(node.coordinates) || node.coordinates.length < 2) continue
    const id = String(node.id)
    nodeCoordsById.set(id, [Number(node.coordinates[0]), Number(node.coordinates[1])])
  }

  const adj = new Map()
  let s06MatchedEdges = 0
  let totalUsableEdges = 0
  let weightedSpeedM = 0
  let totalEdgeM = 0
  const ensureList = id => {
    let list = adj.get(id)
    if (!list) {
      list = []
      adj.set(id, list)
    }
    return list
  }

  for (const edge of edges) {
    if (!edge || edge.motorAccess === false) continue
    const from = String(edge.from)
    const to = String(edge.to)
    if (!nodeCoordsById.has(from) || !nodeCoordsById.has(to)) continue
    const lengthM = Number(edge.lengthM)
    if (!Number.isFinite(lengthM) || lengthM <= 0) continue

    const osmWayId = String(edge.osmWayId ?? '').trim()
    const scenarios = speedLookup.get(osmWayId)
    let speedKmh = Number(scenarios?.[scenarioKey]?.speedKmh)
    if (Number.isFinite(speedKmh) && speedKmh > 0) {
      s06MatchedEdges += 1
    } else {
      const spec = ROAD_CLASS_PLANNING_SPECS[edge.highway] || ROAD_CLASS_PLANNING_SPECS.road
      speedKmh = Math.max(8, spec.baseFreeFlowKmh / fallbackTti)
    }
    const sec = lengthM / (speedKmh / 3.6)
    totalUsableEdges += 1
    weightedSpeedM += speedKmh * lengthM
    totalEdgeM += lengthM

    ensureList(from).push({ to, sec, m: lengthM, speedKmh })
    // directionKnown 为 true 时 road_network 的有向边已按单/双向展开；否则保守补反向边
    if (!edge.directionKnown) {
      ensureList(to).push({ to: from, sec, m: lengthM, speedKmh })
    }
  }

  // 计算最大弱连通分量，保证六边形吸附节点尽量落入主网
  const undirected = new Map()
  for (const [u, list] of adj.entries()) {
    if (!undirected.has(u)) undirected.set(u, [])
    for (const e of list) {
      undirected.get(u).push(e.to)
      if (!undirected.has(e.to)) undirected.set(e.to, [])
      undirected.get(e.to).push(u)
    }
  }
  const visited = new Set()
  let mainComponent = new Set()
  for (const start of undirected.keys()) {
    if (visited.has(start)) continue
    const comp = new Set()
    const stack = [start]
    visited.add(start)
    while (stack.length) {
      const curr = stack.pop()
      comp.add(curr)
      for (const nb of undirected.get(curr) || []) {
        if (!visited.has(nb)) {
          visited.add(nb)
          stack.push(nb)
        }
      }
    }
    if (comp.size > mainComponent.size) mainComponent = comp
  }

  const snapNodes = []
  for (const id of mainComponent) {
    const coords = nodeCoordsById.get(id)
    if (coords) snapNodes.push({ id, lng: coords[0], lat: coords[1] })
  }

  const avgRoadSpeedKmh = totalEdgeM > 0 ? Number((weightedSpeedM / totalEdgeM).toFixed(2)) : 25

  return {
    scenarioKey,
    adj,
    snapNodes,
    nodeCoordsById,
    s06MatchedEdges,
    totalUsableEdges,
    avgRoadSpeedKmh,
    mainComponentSize: mainComponent.size,
  }
}

/**
 * 计算 N×N 六边形中心间的路网最短耗时（min）与最短距离（km）。
 * 未能吸附或不可达的对显式标注回退方式（road / metric_fallback），并保留 roadSnappedCount 统计。
 */
export function computeHexTravelMatrices({
  grids,
  roadGraph,
  sideLengthM = 500,
  maxSnapM = 1200,
} = {}) {
  const n = grids.length
  if (!n) return { gridIds: [], minutes: [], km: [], speedKmh: [], snappedCount: 0, fallbackPairs: 0, unsnappedGridIds: [], avgRoadSpeedKmh: null }

  let refLng = 0
  let refLat = 0
  for (const g of grids) {
    refLng += g.centerLng
    refLat += g.centerLat
  }
  const projection = createLocalProjection(refLng / n, refLat / n)

  // 将每个六边形中心吸附到主连通分量最近道路节点
  const snappedNodeByIdx = []
  const unsnappedGridIds = []
  let snappedCount = 0
  const nodeIndex = new Map()
  for (let i = 0; i < n; i += 1) {
    const g = grids[i]
    let bestId = null
    let bestDist = Infinity
    for (const node of roadGraph.snapNodes) {
      const d = projection.distanceM([g.centerLng, g.centerLat], [node.lng, node.lat])
      if (d < bestDist) {
        bestDist = d
        bestId = node.id
      }
    }
    if (bestId && bestDist <= maxSnapM) {
      snappedNodeByIdx.push({ id: bestId, distM: bestDist })
      snappedCount += 1
      if (!nodeIndex.has(bestId)) nodeIndex.set(bestId, [])
      nodeIndex.get(bestId).push(i)
    } else {
      snappedNodeByIdx.push(null)
      unsnappedGridIds.push(g.gridId)
    }
  }

  const minutes = Array.from({ length: n }, () => new Float32Array(n))
  const km = Array.from({ length: n }, () => new Float32Array(n))
  const speedKmh = Array.from({ length: n }, () => new Float32Array(n))
  const intraKm = Math.max(0.1, (sideLengthM * 0.35) / 1000)
  const graphAvgSpeedKmh = Number.isFinite(roadGraph.avgRoadSpeedKmh) && roadGraph.avgRoadSpeedKmh > 0
    ? roadGraph.avgRoadSpeedKmh
    : 25
  let fallbackPairs = 0

  // 计算每个吸附节点的局部出边加权平均 S06 车速，供同格短途（i === j）使用，避免被占位 1 min 扭曲为 10.5 km/h
  const localSpeedByNodeId = new Map()
  for (const [nodeId, outEdges] of roadGraph.adj.entries()) {
    let wSum = 0
    let mSum = 0
    for (const edge of outEdges) {
      if (Number.isFinite(edge.speedKmh) && edge.speedKmh > 0 && edge.m > 0) {
        wSum += edge.speedKmh * edge.m
        mSum += edge.m
      }
    }
    if (mSum > 0) localSpeedByNodeId.set(nodeId, wSum / mSum)
  }

  // 对每个唯一吸附节点执行一次 Dijkstra，避免重复计算
  const uniqueSources = [...nodeIndex.keys()]
  const distSecBySource = new Map()
  const distMBySource = new Map()
  const targetNodeSet = new Set(uniqueSources)

  for (const srcId of uniqueSources) {
    const distSec = new Map([[srcId, 0]])
    const distM = new Map([[srcId, 0]])
    const heap = new MinHeap()
    heap.push({ id: srcId, t: 0 })
    let remaining = targetNodeSet.size

    while (heap.size > 0) {
      const curr = heap.pop()
      const best = distSec.get(curr.id)
      if (curr.t > best + 1e-9) continue
      if (targetNodeSet.has(curr.id)) {
        remaining -= 1
        if (remaining <= 0) break
      }
      const out = roadGraph.adj.get(curr.id)
      if (!out) continue
      const currM = distM.get(curr.id) || 0
      for (const edge of out) {
        const nextT = curr.t + edge.sec
        const prevT = distSec.get(edge.to)
        if (prevT === undefined || nextT < prevT) {
          distSec.set(edge.to, nextT)
          distM.set(edge.to, currM + edge.m)
          heap.push({ id: edge.to, t: nextT })
        }
      }
    }
    distSecBySource.set(srcId, distSec)
    distMBySource.set(srcId, distM)
  }

  const connectorSpeedMps = 15 / 3.6
  for (let i = 0; i < n; i += 1) {
    const gi = grids[i]
    const si = snappedNodeByIdx[i]
    const secMap = si ? distSecBySource.get(si.id) : null
    const mMap = si ? distMBySource.get(si.id) : null
    const localNodeSpeed = (si && localSpeedByNodeId.get(si.id)) || graphAvgSpeedKmh
    for (let j = 0; j < n; j += 1) {
      if (i === j) {
        minutes[i][j] = 1.0
        km[i][j] = intraKm
        speedKmh[i][j] = localNodeSpeed
        continue
      }
      const gj = grids[j]
      const sj = snappedNodeByIdx[j]
      const roadSec = (secMap && sj) ? secMap.get(sj.id) : undefined
      if (roadSec !== undefined && Number.isFinite(roadSec)) {
        const roadM = mMap.get(sj.id) || 0
        const connSec = Math.min(90, si.distM / connectorSpeedMps) + Math.min(90, sj.distM / connectorSpeedMps)
        minutes[i][j] = (roadSec + connSec) / 60
        km[i][j] = (roadM + si.distM + sj.distM) / 1000
        // 纯路网段平均通行速度（排除吸附接驳段），若两点吸附到同一路网节点则用局部节点 S06 车速
        speedKmh[i][j] = roadSec > 1e-6 && roadM > 0
          ? (roadM / roadSec) * 3.6
          : localNodeSpeed
      } else {
        // 断网/未吸附格显式以绕行系数 1.3 × 直线距离 / 25 km/h 兜底，并计入 fallbackPairs 统计
        const euclidM = projection.distanceM([gi.centerLng, gi.centerLat], [gj.centerLng, gj.centerLat])
        const detourKm = (euclidM * 1.3) / 1000
        minutes[i][j] = (detourKm / 25) * 60
        km[i][j] = Math.max(intraKm, detourKm)
        speedKmh[i][j] = 25
        fallbackPairs += 1
      }
    }
  }

  return {
    scenarioKey: roadGraph.scenarioKey,
    gridIds: grids.map(g => g.gridId),
    minutes,
    km,
    speedKmh,
    avgRoadSpeedKmh: graphAvgSpeedKmh,
    snappedCount,
    totalGrids: n,
    unsnappedGridIds,
    fallbackPairs,
    s06MatchedEdges: roadGraph.s06MatchedEdges,
    totalUsableEdges: roadGraph.totalUsableEdges,
  }
}

/**
 * 双约束重力模型（Furness / IPF 迭代平衡）：
 * - 输入出发总量 origins[N]、吸引权重 destinations[N]（内部按 origins 总量对齐）、耗时 costMinutes[N][N]；
 * - 返回 row-sum ≈ origins[i]、col-sum ≈ scaledDest[j] 的流矩阵 T[i][j] 与行归一化转移概率 P[i][j]。
 */
export function solveDoublyConstrainedGravity({
  origins,
  destinations,
  costMinutes,
  beta = 0.14,
  maxIterations = 80,
  tolerance = 1e-8,
}) {
  const n = origins.length
  const totalO = origins.reduce((s, v) => s + Math.max(0, v), 0)
  const totalD = destinations.reduce((s, v) => s + Math.max(0, v), 0)
  if (n === 0 || totalO <= EPS || totalD <= EPS) {
    return {
      flows: Array.from({ length: n }, () => new Float64Array(n)),
      probs: Array.from({ length: n }, () => new Float64Array(n)),
      iterations: 0,
      maxRelError: 0,
      totalFlow: 0,
    }
  }

  const O = origins.map(v => Math.max(0, v))
  const D = destinations.map(v => (Math.max(0, v) / totalD) * totalO)

  // 预计算阻抗核 K_ij = exp(-β * c_ij)
  const K = Array.from({ length: n }, (_, i) => {
    const row = new Float64Array(n)
    const cRow = costMinutes[i]
    for (let j = 0; j < n; j += 1) {
      row[j] = Math.exp(-beta * Math.max(0, cRow[j]))
    }
    return row
  })

  const A = new Float64Array(n).fill(1)
  const B = new Float64Array(n).fill(1)
  let iterations = 0
  let maxRelError = 0

  for (let iter = 0; iter < maxIterations; iter += 1) {
    iterations = iter + 1
    // 更新 A_i 使行和逼近 O_i
    for (let i = 0; i < n; i += 1) {
      if (O[i] <= EPS) {
        A[i] = 0
        continue
      }
      let denom = 0
      const kRow = K[i]
      for (let j = 0; j < n; j += 1) denom += B[j] * D[j] * kRow[j]
      A[i] = denom > EPS ? 1 / denom : 0
    }
    // 更新 B_j 使列和逼近 D_j
    for (let j = 0; j < n; j += 1) {
      if (D[j] <= EPS) {
        B[j] = 0
        continue
      }
      let denom = 0
      for (let i = 0; i < n; i += 1) denom += A[i] * O[i] * K[i][j]
      B[j] = denom > EPS ? 1 / denom : 0
    }
    // 收敛检测（行、列相对误差）
    maxRelError = 0
    for (let i = 0; i < n; i += 1) {
      if (O[i] <= EPS) continue
      let rowSum = 0
      const kRow = K[i]
      for (let j = 0; j < n; j += 1) rowSum += A[i] * O[i] * B[j] * D[j] * kRow[j]
      const err = Math.abs(rowSum - O[i]) / Math.max(O[i], 1e-6)
      if (err > maxRelError) maxRelError = err
    }
    for (let j = 0; j < n; j += 1) {
      if (D[j] <= EPS) continue
      let colSum = 0
      for (let i = 0; i < n; i += 1) colSum += A[i] * O[i] * B[j] * D[j] * K[i][j]
      const err = Math.abs(colSum - D[j]) / Math.max(D[j], 1e-6)
      if (err > maxRelError) maxRelError = err
    }
    if (maxRelError < tolerance) break
  }

  const flows = Array.from({ length: n }, () => new Float64Array(n))
  const probs = Array.from({ length: n }, () => new Float64Array(n))
  let totalFlow = 0
  for (let i = 0; i < n; i += 1) {
    let rowSum = 0
    for (let j = 0; j < n; j += 1) {
      const f = A[i] * O[i] * B[j] * D[j] * K[i][j]
      flows[i][j] = f
      rowSum += f
      totalFlow += f
    }
    if (rowSum > EPS) {
      for (let j = 0; j < n; j += 1) probs[i][j] = flows[i][j] / rowSum
    } else {
      probs[i][i] = 1
    }
  }

  return { flows, probs, iterations, maxRelError, totalFlow }
}

// 转移先验偏好矩阵（按「前时段 → 后时段」编码非齐次功能区迁移倾向）
const TRANSITION_PRIOR = Object.freeze({
  early_morning_to_morning: [
    [0.36, 0.34, 0.08, 0.09, 0.13], // residential -> ...
    [0.08, 0.62, 0.08, 0.08, 0.14], // work -> ...
    [0.10, 0.25, 0.35, 0.15, 0.15], // commercial -> ...
    [0.10, 0.22, 0.16, 0.36, 0.16], // leisure -> ...
    [0.10, 0.24, 0.12, 0.14, 0.40], // public_service -> ...
  ],
  morning_to_afternoon: [
    [0.24, 0.30, 0.22, 0.14, 0.10],
    [0.04, 0.58, 0.16, 0.12, 0.10],
    [0.05, 0.16, 0.45, 0.22, 0.12],
    [0.06, 0.14, 0.24, 0.44, 0.12],
    [0.06, 0.20, 0.20, 0.18, 0.36],
  ],
  afternoon_to_night: [
    [0.62, 0.06, 0.14, 0.14, 0.04],
    [0.44, 0.20, 0.18, 0.12, 0.06],
    [0.34, 0.06, 0.34, 0.20, 0.06],
    [0.32, 0.06, 0.22, 0.34, 0.06],
    [0.40, 0.08, 0.18, 0.16, 0.18],
  ],
  night_to_early_morning: [
    [0.78, 0.07, 0.04, 0.06, 0.05],
    [0.52, 0.32, 0.04, 0.05, 0.07],
    [0.56, 0.12, 0.14, 0.10, 0.08],
    [0.54, 0.10, 0.08, 0.20, 0.08],
    [0.50, 0.14, 0.06, 0.08, 0.22],
  ],
})

/**
 * 构建非齐次马尔可夫 5×5 转移矩阵 P(k→k'|d,t)：
 * 通过双侧 Sinkhorn 缩放，同时保留行为先验结构并严格满足 prevPool × P === nextPool。
 */
export function buildNonHomogeneousMarkovMatrix(prevPool, nextPool, transitionKey = 'early_morning_to_morning') {
  const m = DEMAND_ZONE_IDS.length
  const totalPrev = prevPool.reduce((s, v) => s + Math.max(0, v), 0)
  const totalNext = nextPool.reduce((s, v) => s + Math.max(0, v), 0)
  const prior = TRANSITION_PRIOR[transitionKey] || TRANSITION_PRIOR.morning_to_afternoon

  const rowTargets = prevPool.map(v => Math.max(0, v))
  const colTargets = nextPool.map(v => (totalNext > EPS ? (Math.max(0, v) / totalNext) * totalPrev : 0))

  const mat = prior.map((row, i) => row.map((w, j) => Math.max(1e-4, w) * rowTargets[i]))
  for (let iter = 0; iter < 80; iter += 1) {
    let maxErr = 0
    for (let i = 0; i < m; i += 1) {
      const s = mat[i].reduce((a, b) => a + b, 0)
      if (s > EPS) {
        const f = rowTargets[i] / s
        for (let j = 0; j < m; j += 1) mat[i][j] *= f
      }
    }
    for (let j = 0; j < m; j += 1) {
      let s = 0
      for (let i = 0; i < m; i += 1) s += mat[i][j]
      if (s > EPS) {
        const f = colTargets[j] / s
        for (let i = 0; i < m; i += 1) mat[i][j] *= f
      }
    }
    for (let i = 0; i < m; i += 1) {
      if (rowTargets[i] <= EPS) continue
      const s = mat[i].reduce((a, b) => a + b, 0)
      maxErr = Math.max(maxErr, Math.abs(s - rowTargets[i]) / rowTargets[i])
    }
    if (maxErr < 1e-10) break
  }

  const probs = mat.map((row, i) => {
    const s = row.reduce((a, b) => a + b, 0)
    return row.map((v, j) => (s > EPS ? v / s : (i === j ? 1 : 0)))
  })

  // 验证行归一化与目标守恒
  let maxColRelError = 0
  for (let j = 0; j < m; j += 1) {
    if (colTargets[j] <= EPS) continue
    let got = 0
    for (let i = 0; i < m; i += 1) got += rowTargets[i] * probs[i][j]
    maxColRelError = Math.max(maxColRelError, Math.abs(got - colTargets[j]) / colTargets[j])
  }

  return {
    transitionKey,
    zones: [...DEMAND_ZONE_IDS],
    probs,
    maxColRelError,
  }
}
