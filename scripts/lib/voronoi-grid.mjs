// 纯道路耗时（不计排队）10 分钟路网时间泰森多边形与光滑等时圈几何构造模块（零外部空间库依赖）：
// 1. buildSmoothPartitionGeometries：基于共享拓扑弧（Shared-Arc）提取分区边界，对每条共享边界执行
//    固定端点的拉普拉斯平滑 + Douglas-Peucker 折线化简，彻底消除栅格锯齿并保证相邻泰森分区零缝隙无缝衔接；
// 2. buildSmoothIsochroneGeometry：基于 Marching Squares 在连续路网耗时标量场上插值提取 10 分钟光滑等时圈；
// 3. cleanLabelSpeckles：清理离散路网采样导致的孤立飞地噪点，同时严格保护每座充电站自身主格不被误删。

// 计算二维环的带符号面积（鞋带公式：>0 为逆时针外环，<0 为顺时针内洞）
export function ringSignedArea(ring) {
  let area2 = 0
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x1, y1] = ring[i]
    const [x2, y2] = ring[i + 1]
    area2 += x1 * y2 - x2 * y1
  }
  return area2 / 2
}

// 合并同一水平或竖直线上的共线冗余顶点，保持直角网格边界几何完全不变
export function simplifyOrthogonalRing(points) {
  if (points.length <= 4) return points
  const open = points.slice(0, -1)
  const simplified = []
  const n = open.length
  for (let i = 0; i < n; i += 1) {
    const prev = open[(i - 1 + n) % n]
    const curr = open[i]
    const next = open[(i + 1) % n]
    const sameX = prev[0] === curr[0] && curr[0] === next[0]
    const sameY = prev[1] === curr[1] && curr[1] === next[1]
    if (!sameX && !sameY) {
      simplified.push(curr)
    }
  }
  if (simplified.length < 3) return points
  simplified.push(simplified[0])
  return simplified
}

// 判断点是否在二维简单多边形内（射线法，用于将内洞准确归属到对应外环）
export function pointInRing(pt, ring) {
  const [px, py] = pt
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const intersects = (yi > py) !== (yj > py)
      && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

// 固定端点拉普拉斯平滑（0.25 / 0.5 / 0.25），把直角阶梯边界平滑为自然折线，同时保持交汇节点不动
export function smoothPolyline(points, iterations = 4, closed = false) {
  if (!Array.isArray(points) || points.length <= 2) return points
  if (closed) {
    let open = points.slice(0, -1)
    if (open.length < 3) return points
    for (let iter = 0; iter < iterations; iter += 1) {
      const n = open.length
      const next = new Array(n)
      for (let i = 0; i < n; i += 1) {
        const prev = open[(i - 1 + n) % n]
        const curr = open[i]
        const nxt = open[(i + 1) % n]
        next[i] = [
          0.25 * prev[0] + 0.5 * curr[0] + 0.25 * nxt[0],
          0.25 * prev[1] + 0.5 * curr[1] + 0.25 * nxt[1],
        ]
      }
      open = next
    }
    return [...open, open[0]]
  }

  let cur = points.map(pt => [pt[0], pt[1]])
  for (let iter = 0; iter < iterations; iter += 1) {
    const next = new Array(cur.length)
    next[0] = cur[0]
    next[cur.length - 1] = cur[cur.length - 1]
    for (let i = 1; i < cur.length - 1; i += 1) {
      next[i] = [
        0.25 * cur[i - 1][0] + 0.5 * cur[i][0] + 0.25 * cur[i + 1][0],
        0.25 * cur[i - 1][1] + 0.5 * cur[i][1] + 0.25 * cur[i + 1][1],
      ]
    }
    cur = next
  }
  return cur
}

function pointToSegmentDistSq(pt, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-12) {
    return (pt[0] - a[0]) ** 2 + (pt[1] - a[1]) ** 2
  }
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq))
  const px = a[0] + t * dx
  const py = a[1] + t * dy
  return (pt[0] - px) ** 2 + (pt[1] - py) ** 2
}

// 迭代式 Douglas-Peucker 折线简化（严格保留起止交汇节点，适合将平滑后的泰森边收敛为利落多边形直线段）
export function rdpSimplify(points, epsilon = 0.45) {
  if (!Array.isArray(points) || points.length <= 2 || epsilon <= 0) return points
  const epsSq = epsilon * epsilon
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1

  const stack = [[0, points.length - 1]]
  while (stack.length > 0) {
    const [start, end] = stack.pop()
    if (end - start <= 1) continue
    let maxDistSq = -1
    let maxIdx = -1
    const a = points[start]
    const b = points[end]
    for (let i = start + 1; i < end; i += 1) {
      const dSq = pointToSegmentDistSq(points[i], a, b)
      if (dSq > maxDistSq) {
        maxDistSq = dSq
        maxIdx = i
      }
    }
    if (maxDistSq > epsSq && maxIdx > start) {
      keep[maxIdx] = 1
      stack.push([start, maxIdx], [maxIdx, end])
    }
  }

  const out = []
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) out.push(points[i])
  }
  return out
}

// 对闭合环执行 Douglas-Peucker 简化（从最远两点切开，保证不退化且保留闭环轮廓）
export function rdpSimplifyRing(ring, epsilon = 0.4) {
  if (!Array.isArray(ring) || ring.length <= 5 || epsilon <= 0) return ring
  const open = ring.slice(0, -1)
  const n = open.length
  let idxA = 0
  let idxB = Math.floor(n / 2)
  let maxDistSq = -1
  for (let i = 0; i < n; i += 1) {
    const dx = open[i][0] - open[0][0]
    const dy = open[i][1] - open[0][1]
    const dSq = dx * dx + dy * dy
    if (dSq > maxDistSq) {
      maxDistSq = dSq
      idxA = i
    }
  }
  maxDistSq = -1
  for (let i = 0; i < n; i += 1) {
    const dx = open[i][0] - open[idxA][0]
    const dy = open[i][1] - open[idxA][1]
    const dSq = dx * dx + dy * dy
    if (dSq > maxDistSq) {
      maxDistSq = dSq
      idxB = i
    }
  }
  if (idxA === idxB) return ring

  const half1 = []
  for (let i = idxA; ; i = (i + 1) % n) {
    half1.push(open[i])
    if (i === idxB) break
  }
  const half2 = []
  for (let i = idxB; ; i = (i + 1) % n) {
    half2.push(open[i])
    if (i === idxA) break
  }

  const s1 = rdpSimplify(half1, epsilon)
  const s2 = rdpSimplify(half2, epsilon)
  const merged = [...s1.slice(0, -1), ...s2.slice(0, -1)]
  if (merged.length < 3) return ring
  merged.push(merged[0])
  return merged
}

// 清理路网采样分区中的孤立细碎飞地（< minIslandCells 格且不含站点主格），使泰森分区整洁连贯
export function cleanLabelSpeckles(labelGrid, cols, rows, protectedIndices = new Set(), minIslandCells = 6) {
  const total = cols * rows
  const visited = new Uint8Array(total)
  const componentsByLabel = new Map()
  const queue = new Int32Array(total)

  for (let idx = 0; idx < total; idx += 1) {
    const label = labelGrid[idx]
    if (label < 0 || visited[idx]) continue

    let head = 0
    let tail = 0
    queue[tail++] = idx
    visited[idx] = 1
    const cells = []
    let hasProtected = false

    while (head < tail) {
      const cur = queue[head++]
      cells.push(cur)
      if (protectedIndices.has(cur)) hasProtected = true
      const c = cur % cols
      const r = (cur - c) / cols

      if (c > 0 && !visited[cur - 1] && labelGrid[cur - 1] === label) {
        visited[cur - 1] = 1
        queue[tail++] = cur - 1
      }
      if (c + 1 < cols && !visited[cur + 1] && labelGrid[cur + 1] === label) {
        visited[cur + 1] = 1
        queue[tail++] = cur + 1
      }
      if (r > 0 && !visited[cur - cols] && labelGrid[cur - cols] === label) {
        visited[cur - cols] = 1
        queue[tail++] = cur - cols
      }
      if (r + 1 < rows && !visited[cur + cols] && labelGrid[cur + cols] === label) {
        visited[cur + cols] = 1
        queue[tail++] = cur + cols
      }
    }

    let list = componentsByLabel.get(label)
    if (!list) {
      list = []
      componentsByLabel.set(label, list)
    }
    list.push({ cells, hasProtected })
  }

  // 每个站点保留含站点主格或最大的主连通块，以及面积足够的子块；极小孤立飞地就近并入相邻分区
  for (const [label, list] of componentsByLabel.entries()) {
    if (list.length <= 1) continue
    let primaryIdx = list.findIndex(item => item.hasProtected)
    if (primaryIdx < 0) {
      primaryIdx = 0
      for (let i = 1; i < list.length; i += 1) {
        if (list[i].cells.length > list[primaryIdx].cells.length) primaryIdx = i
      }
    }

    for (let i = 0; i < list.length; i += 1) {
      if (i === primaryIdx) continue
      const comp = list[i]
      if (comp.hasProtected || comp.cells.length >= minIslandCells) continue

      const neighborCounts = new Map()
      for (const cur of comp.cells) {
        const c = cur % cols
        const r = (cur - c) / cols
        const neighbors = []
        if (c > 0) neighbors.push(labelGrid[cur - 1])
        if (c + 1 < cols) neighbors.push(labelGrid[cur + 1])
        if (r > 0) neighbors.push(labelGrid[cur - cols])
        if (r + 1 < rows) neighbors.push(labelGrid[cur + cols])
        for (const nLabel of neighbors) {
          if (nLabel >= 0 && nLabel !== label) {
            neighborCounts.set(nLabel, (neighborCounts.get(nLabel) || 0) + 1)
          }
        }
      }

      let bestNeighbor = -1
      let bestCount = 0
      for (const [nLabel, cnt] of neighborCounts.entries()) {
        if (cnt > bestCount) {
          bestCount = cnt
          bestNeighbor = nLabel
        }
      }
      if (bestNeighbor >= 0) {
        for (const cur of comp.cells) {
          labelGrid[cur] = bestNeighbor
        }
      }
    }
  }

  // 一轮 4 邻域多数平滑：消除边界处 1 格突刺（严格不改写受保护主格）
  const nextGrid = new Int32Array(labelGrid)
  for (let r = 1; r < rows - 1; r += 1) {
    for (let c = 1; c < cols - 1; c += 1) {
      const idx = r * cols + c
      const curLabel = labelGrid[idx]
      if (curLabel < 0 || protectedIndices.has(idx)) continue
      const n1 = labelGrid[idx - 1]
      const n2 = labelGrid[idx + 1]
      const n3 = labelGrid[idx - cols]
      const n4 = labelGrid[idx + cols]
      const candidates = [n1, n2, n3, n4].filter(v => v >= 0 && v !== curLabel)
      if (candidates.length < 3) continue
      const freq = new Map()
      for (const v of candidates) {
        freq.set(v, (freq.get(v) || 0) + 1)
      }
      for (const [v, cnt] of freq.entries()) {
        if (cnt >= 3) {
          nextGrid[idx] = v
          break
        }
      }
    }
  }
  labelGrid.set(nextGrid)
  return labelGrid
}

// 为内洞寻找一个可靠的代表点（优先取非端点内移点，确保洞与外环共点时也能准确归属）
function pickHoleSamplePoint(holeRing) {
  let sx = 0
  let sy = 0
  const n = Math.max(1, holeRing.length - 1)
  for (let i = 0; i < n; i += 1) {
    sx += holeRing[i][0]
    sy += holeRing[i][1]
  }
  const centroid = [sx / n, sy / n]
  if (pointInRing(centroid, holeRing)) return centroid

  // 退化凹洞：取第一条边的中点向内法线微移（顺时针内洞的右侧为洞内部）
  const [x1, y1] = holeRing[0]
  const [x2, y2] = holeRing[1]
  const mx = (x1 + x2) / 2
  const my = (y1 + y2) / 2
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy) || 1
  return [mx + (dy / len) * 0.02, my - (dx / len) * 0.02]
}

// 将带外环与内洞的环列表组装为 GeoJSON Polygon / MultiPolygon
function assembleRingsToGeoJSON(loops, cornerToLngLat, minRingArea = 0.04) {
  const outers = []
  const holes = []
  for (const loop of loops) {
    if (!loop || loop.length < 4) continue
    const area = ringSignedArea(loop)
    if (area > minRingArea) {
      outers.push({ ring: loop, area, holes: [] })
    } else if (area < -minRingArea) {
      holes.push({ ring: loop, area: Math.abs(area) })
    }
  }
  if (outers.length === 0) return null
  outers.sort((a, b) => a.area - b.area)

  for (const hole of holes) {
    const samplePt = pickHoleSamplePoint(hole.ring)
    const host = outers.find(outer => pointInRing(samplePt, outer.ring))
    if (host) host.holes.push(hole.ring)
  }

  const convertRing = ring => ring.map(([c, r]) => {
    const [lng, lat] = cornerToLngLat(c, r)
    return [Number(lng.toFixed(6)), Number(lat.toFixed(6))]
  })

  if (outers.length === 1) {
    return {
      type: 'Polygon',
      coordinates: [convertRing(outers[0].ring), ...outers[0].holes.map(convertRing)],
    }
  }

  return {
    type: 'MultiPolygon',
    coordinates: outers.map(outer => [convertRing(outer.ring), ...outer.holes.map(convertRing)]),
  }
}

// 共享拓扑弧平滑分区构造器：
// 把整张二维整数分区标签栅格一次性提取为“节点-共享弧”拓扑图，对每条唯一共享边界做平滑 + Douglas-Peucker 化简，
// 再按各区域正/反方向重新拼装多边形，彻底消除锯齿且数学保证相邻泰森分区零缝隙、零错位。
export function buildSmoothPartitionGeometries(
  labelGrid,
  cols,
  rows,
  cornerToLngLat,
  {
    smoothIterations = 4,
    internalEpsilon = 0.55,
    outerEpsilon = 0.35,
    minRingArea = 0.08,
  } = {},
) {
  const getLabel = (c, r) => {
    if (c < 0 || c >= cols || r < 0 || r >= rows) return -1
    return labelGrid[r * cols + c]
  }

  const vCols = cols + 1
  const vKey = (c, r) => r * vCols + c
  const vCoords = key => [key % vCols, Math.floor(key / vCols)]

  // 1. 提取全部唯一的无向边界边（同时记录标准正向的左右标签）
  const edges = []
  const incidentByVertex = new Map()
  const pushEdge = (u, v, leftLabel, rightLabel) => {
    const id = edges.length
    edges.push({ id, u, v, leftLabel, rightLabel, used: false })
    let listU = incidentByVertex.get(u)
    if (!listU) {
      listU = []
      incidentByVertex.set(u, listU)
    }
    listU.push(id)
    let listV = incidentByVertex.get(v)
    if (!listV) {
      listV = []
      incidentByVertex.set(v, listV)
    }
    listV.push(id)
  }

  // 水平边：(c, r) -> (c+1, r)，左侧为格 (c, r)，右侧为格 (c, r-1)
  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const topL = getLabel(c, r)
      const botR = getLabel(c, r - 1)
      if (topL !== botR) {
        pushEdge(vKey(c, r), vKey(c + 1, r), topL, botR)
      }
    }
  }

  // 竖直边：(c, r) -> (c, r+1)，左侧为格 (c-1, r)，右侧为格 (c, r)
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c <= cols; c += 1) {
      const leftL = getLabel(c - 1, r)
      const rightR = getLabel(c, r)
      if (leftL !== rightR) {
        pushEdge(vKey(c, r), vKey(c, r + 1), leftL, rightR)
      }
    }
  }

  if (edges.length === 0) return new Map()

  const isJunction = v => (incidentByVertex.get(v)?.length || 0) !== 2
  const sharedArcs = []

  const stepFromVertex = (edgeId, fromV) => {
    const e = edges[edgeId]
    if (e.u === fromV) {
      return { toV: e.v, leftLabel: e.leftLabel, rightLabel: e.rightLabel }
    }
    return { toV: e.u, leftLabel: e.rightLabel, rightLabel: e.leftLabel }
  }

  // 2a. 从全部交汇点（度 >= 3 的泰森顶点）出发追踪开放共享弧
  for (const [startV, incIds] of incidentByVertex.entries()) {
    if (incIds.length === 2) continue
    for (const firstEdgeId of incIds) {
      if (edges[firstEdgeId].used) continue
      edges[firstEdgeId].used = true
      const firstStep = stepFromVertex(firstEdgeId, startV)
      const pts = [vCoords(startV), vCoords(firstStep.toV)]
      let curV = firstStep.toV

      while (!isJunction(curV)) {
        const nextIds = incidentByVertex.get(curV) || []
        const nextEdgeId = nextIds.find(id => !edges[id].used)
        if (nextEdgeId === undefined) break
        edges[nextEdgeId].used = true
        const step = stepFromVertex(nextEdgeId, curV)
        pts.push(vCoords(step.toV))
        curV = step.toV
      }

      sharedArcs.push({
        startV,
        endV: curV,
        closed: false,
        leftLabel: firstStep.leftLabel,
        rightLabel: firstStep.rightLabel,
        points: pts,
      })
    }
  }

  // 2b. 追踪无交汇点的独立闭环共享弧（孤岛或内洞）
  for (const e of edges) {
    if (e.used) continue
    e.used = true
    const startV = e.u
    const pts = [vCoords(startV), vCoords(e.v)]
    let curV = e.v

    while (curV !== startV) {
      const nextIds = incidentByVertex.get(curV) || []
      const nextEdgeId = nextIds.find(id => !edges[id].used)
      if (nextEdgeId === undefined) break
      edges[nextEdgeId].used = true
      const step = stepFromVertex(nextEdgeId, curV)
      pts.push(vCoords(step.toV))
      curV = step.toV
    }

    if (curV === startV && pts.length >= 4) {
      sharedArcs.push({
        startV,
        endV: startV,
        closed: true,
        leftLabel: e.leftLabel,
        rightLabel: e.rightLabel,
        points: pts,
      })
    }
  }

  // 3. 对每条唯一共享弧一次性做平滑 + 折线化简，然后分发给左右两个区域
  const closedLoopsByLabel = new Map()
  const openArcsByLabel = new Map()

  const addClosedLoop = (label, ring) => {
    if (label < 0) return
    let list = closedLoopsByLabel.get(label)
    if (!list) {
      list = []
      closedLoopsByLabel.set(label, list)
    }
    list.push(ring)
  }

  const addOpenArc = (label, startV, endV, pts, startDir, endDir) => {
    if (label < 0) return
    let list = openArcsByLabel.get(label)
    if (!list) {
      list = []
      openArcsByLabel.set(label, list)
    }
    list.push({ startV, endV, points: pts, startDir, endDir, used: false })
  }

  for (const arc of sharedArcs) {
    const isOuter = arc.leftLabel < 0 || arc.rightLabel < 0
    const eps = isOuter ? outerEpsilon : internalEpsilon
    if (arc.closed) {
      const smoothed = smoothPolyline(arc.points, smoothIterations, true)
      const simplified = rdpSimplifyRing(smoothed, eps)
      if (arc.leftLabel >= 0) addClosedLoop(arc.leftLabel, simplified)
      if (arc.rightLabel >= 0) addClosedLoop(arc.rightLabel, [...simplified].reverse())
    } else {
      // 在平滑与 RDP 化简前保存原始网格边首尾切向，供 4 度棋盘交汇点精准判别右转角，避免弦向量漂移导致自交
      const rawPts = arc.points
      const rawStartDir = rawPts.length >= 2
        ? [rawPts[1][0] - rawPts[0][0], rawPts[1][1] - rawPts[0][1]]
        : [1, 0]
      const rawEndDir = rawPts.length >= 2
        ? [rawPts[rawPts.length - 1][0] - rawPts[rawPts.length - 2][0], rawPts[rawPts.length - 1][1] - rawPts[rawPts.length - 2][1]]
        : [1, 0]
      const smoothed = smoothPolyline(rawPts, smoothIterations, false)
      const simplified = rdpSimplify(smoothed, eps)
      if (arc.leftLabel >= 0) {
        addOpenArc(arc.leftLabel, arc.startV, arc.endV, simplified, rawStartDir, rawEndDir)
      }
      if (arc.rightLabel >= 0) {
        addOpenArc(
          arc.rightLabel,
          arc.endV,
          arc.startV,
          [...simplified].reverse(),
          [-rawEndDir[0], -rawEndDir[1]],
          [-rawStartDir[0], -rawStartDir[1]],
        )
      }
    }
  }

  // 4. 为每个有效分区把有向共享弧头尾相接拼成闭合环并生成 GeoJSON
  const allLabels = new Set([...closedLoopsByLabel.keys(), ...openArcsByLabel.keys()])
  const geometriesByLabel = new Map()

  const pickBestNextArc = (candidates, prevDx, prevDy) => {
    if (candidates.length === 1) return candidates[0]
    let best = candidates[0]
    let bestSweep = Infinity
    // 有向弧始终保持当前分区在左侧（外环逆时针、内洞顺时针）：
    // 在 4 度棋盘交汇点从入边反方向顺时针扫过的最小正夹角（最左转）紧贴同一连通块，避免跨角拼成自交 8 字环
    const backAngle = Math.atan2(-prevDy, -prevDx)
    const twoPi = 2 * Math.PI
    for (const cand of candidates) {
      const p0 = cand.points[0]
      const p1 = cand.points[1] || p0
      const outDx = cand.startDir ? cand.startDir[0] : (p1[0] - p0[0])
      const outDy = cand.startDir ? cand.startDir[1] : (p1[1] - p0[1])
      const outAngle = Math.atan2(outDy, outDx)
      let cwSweep = (backAngle - outAngle) % twoPi
      if (cwSweep <= 1e-9) cwSweep += twoPi
      if (cwSweep < bestSweep) {
        bestSweep = cwSweep
        best = cand
      }
    }
    return best
  }

  for (const label of allLabels) {
    const loops = [...(closedLoopsByLabel.get(label) || [])]
    const openArcs = openArcsByLabel.get(label) || []

    if (openArcs.length > 0) {
      const outMap = new Map()
      for (const arc of openArcs) {
        let list = outMap.get(arc.startV)
        if (!list) {
          list = []
          outMap.set(arc.startV, list)
        }
        list.push(arc)
      }

      for (const startArc of openArcs) {
        if (startArc.used) continue
        const ring = []
        let cur = startArc
        let guard = 0
        const originV = startArc.startV

        while (cur && guard <= openArcs.length + 2) {
          guard += 1
          cur.used = true
          if (ring.length === 0) {
            ring.push(...cur.points)
          } else {
            ring.push(...cur.points.slice(1))
          }
          if (cur.endV === originV) break
          const nextCandidates = (outMap.get(cur.endV) || []).filter(a => !a.used)
          if (nextCandidates.length === 0) break
          const lastA = cur.points[cur.points.length - 2] || cur.points[0]
          const lastB = cur.points[cur.points.length - 1]
          const prevDx = cur.endDir ? cur.endDir[0] : (lastB[0] - lastA[0])
          const prevDy = cur.endDir ? cur.endDir[1] : (lastB[1] - lastA[1])
          cur = pickBestNextArc(nextCandidates, prevDx, prevDy)
        }

        if (ring.length >= 4 && cur && cur.endV === originV) {
          ring[ring.length - 1] = ring[0]
          loops.push(ring)
        }
      }
    }

    const geom = assembleRingsToGeoJSON(loops, cornerToLngLat, minRingArea)
    if (geom) {
      geometriesByLabel.set(label, geom)
    }
  }

  return geometriesByLabel
}

// Marching Squares 连续等时线多边形提取器：
// 在 (cols × rows) 连续道路耗时标量场上按 threshold（如 600 秒）精确线性插值提取光滑 10 分钟影响范围
export function buildSmoothIsochroneGeometry(
  field,
  cols,
  rows,
  threshold,
  cornerToLngLat,
  {
    outsideFallback = threshold + 120,
    smoothIterations = 2,
    epsilon = 0.45,
    minRingArea = 0.08,
  } = {},
) {
  const sampleVal = (c, r) => {
    if (c < 0 || c >= cols || r < 0 || r >= rows) return outsideFallback
    const v = field[r * cols + c]
    if (!Number.isFinite(v)) return outsideFallback
    return v
  }

  const interp = (v1, v2) => {
    const denom = v2 - v1
    if (Math.abs(denom) <= 1e-6) return 0.5
    const t = (threshold - v1) / denom
    return Math.max(0.05, Math.min(0.95, t))
  }

  const segments = []
  const edgePt = (c, r, edgeIdx, v0, v1, v2, v3) => {
    // 格心位于 (c + 0.5, r + 0.5)
    if (edgeIdx === 0) return [c + 0.5 + interp(v0, v1), r + 0.5]
    if (edgeIdx === 1) return [c + 1.5, r + 0.5 + interp(v1, v2)]
    if (edgeIdx === 2) return [c + 1.5 - interp(v2, v3), r + 1.5]
    return [c + 0.5, r + 1.5 - interp(v3, v0)]
  }

  // 遍历包含 1 圈外扩哨兵的双格网，保证贴近行政边界的等时圈也能完整闭合
  for (let r = -1; r < rows; r += 1) {
    for (let c = -1; c < cols; c += 1) {
      const v0 = sampleVal(c, r)
      const v1 = sampleVal(c + 1, r)
      const v2 = sampleVal(c + 1, r + 1)
      const v3 = sampleVal(c, r + 1)

      const b0 = v0 <= threshold ? 1 : 0
      const b1 = v1 <= threshold ? 2 : 0
      const b2 = v2 <= threshold ? 4 : 0
      const b3 = v3 <= threshold ? 8 : 0
      const mask = b0 | b1 | b2 | b3
      if (mask === 0 || mask === 15) continue

      const emit = (eStart, eEnd) => {
        segments.push([
          edgePt(c, r, eStart, v0, v1, v2, v3),
          edgePt(c, r, eEnd, v0, v1, v2, v3),
        ])
      }

      if (mask === 1) emit(0, 3)
      else if (mask === 2) emit(1, 0)
      else if (mask === 3) emit(1, 3)
      else if (mask === 4) emit(2, 1)
      else if (mask === 5) {
        const centerInside = (v0 + v1 + v2 + v3) * 0.25 <= threshold
        if (centerInside) {
          emit(2, 3)
          emit(0, 1)
        } else {
          emit(0, 3)
          emit(2, 1)
        }
      } else if (mask === 6) emit(2, 0)
      else if (mask === 7) emit(2, 3)
      else if (mask === 8) emit(3, 2)
      else if (mask === 9) emit(0, 2)
      else if (mask === 10) {
        const centerInside = (v0 + v1 + v2 + v3) * 0.25 <= threshold
        if (centerInside) {
          emit(3, 0)
          emit(1, 2)
        } else {
          emit(1, 0)
          emit(3, 2)
        }
      } else if (mask === 11) emit(1, 2)
      else if (mask === 12) emit(3, 1)
      else if (mask === 13) emit(0, 1)
      else if (mask === 14) emit(3, 0)
    }
  }

  if (segments.length === 0) return null

  const ptKey = pt => `${Math.round(pt[0] * 10000)},${Math.round(pt[1] * 10000)}`
  const outByKey = new Map()
  for (let i = 0; i < segments.length; i += 1) {
    const k = ptKey(segments[i][0])
    let list = outByKey.get(k)
    if (!list) {
      list = []
      outByKey.set(k, list)
    }
    list.push({ idx: i, seg: segments[i], used: false })
  }

  const loops = []
  for (const list of outByKey.values()) {
    for (const startItem of list) {
      if (startItem.used) continue
      const ring = [startItem.seg[0]]
      let cur = startItem
      const originKey = ptKey(startItem.seg[0])
      let guard = 0
      while (cur && guard <= segments.length + 2) {
        guard += 1
        cur.used = true
        const endPt = cur.seg[1]
        ring.push(endPt)
        const endKey = ptKey(endPt)
        if (endKey === originKey) break
        const nextList = (outByKey.get(endKey) || []).filter(item => !item.used)
        cur = nextList[0] || null
      }
      if (ring.length >= 4 && ptKey(ring[ring.length - 1]) === originKey) {
        ring[ring.length - 1] = ring[0]
        const smoothed = smoothIterations > 0 ? smoothPolyline(ring, smoothIterations, true) : ring
        loops.push(rdpSimplifyRing(smoothed, epsilon))
      }
    }
  }

  return assembleRingsToGeoJSON(loops, cornerToLngLat, minRingArea)
}

// 保留基础直角格网有向边对消提取器（供精确离散格网测试与校验复用）
export function buildGridRegionGeometry(cells, cornerToLngLat) {
  if (!Array.isArray(cells) || cells.length === 0) return null

  const edgeSet = new Map()
  const addDirectedEdge = (x1, y1, x2, y2) => {
    const revKey = `${x2},${y2}|${x1},${y1}`
    if (edgeSet.has(revKey)) {
      edgeSet.delete(revKey)
      return
    }
    edgeSet.set(`${x1},${y1}|${x2},${y2}`, [x1, y1, x2, y2])
  }

  for (const { col, row } of cells) {
    addDirectedEdge(col, row, col + 1, row)
    addDirectedEdge(col + 1, row, col + 1, row + 1)
    addDirectedEdge(col + 1, row + 1, col, row + 1)
    addDirectedEdge(col, row + 1, col, row)
  }

  if (edgeSet.size === 0) return null

  const outgoingByVertex = new Map()
  for (const edge of edgeSet.values()) {
    const startKey = `${edge[0]},${edge[1]}`
    let list = outgoingByVertex.get(startKey)
    if (!list) {
      list = []
      outgoingByVertex.set(startKey, list)
    }
    list.push({ edge, used: false })
  }

  const pickNextOutgoing = (candidates, prevDx, prevDy) => {
    if (candidates.length === 1 || (prevDx === 0 && prevDy === 0)) return candidates[0]
    let best = candidates[0]
    let bestRank = 99
    for (const item of candidates) {
      const ndx = item.edge[2] - item.edge[0]
      const ndy = item.edge[3] - item.edge[1]
      const cross = prevDx * ndy - prevDy * ndx
      const dot = prevDx * ndx + prevDy * ndy
      let rank = 3
      if (cross < 0) rank = 0
      else if (dot > 0) rank = 1
      else if (cross > 0) rank = 2
      if (rank < bestRank) {
        bestRank = rank
        best = item
      }
    }
    return best
  }

  const loops = []
  for (const items of outgoingByVertex.values()) {
    for (const startItem of items) {
      if (startItem.used) continue
      const loop = [[startItem.edge[0], startItem.edge[1]]]
      let current = startItem
      let guard = 0
      while (current && guard <= edgeSet.size + 2) {
        guard += 1
        current.used = true
        const [x1, y1, x2, y2] = current.edge
        loop.push([x2, y2])
        if (x2 === loop[0][0] && y2 === loop[0][1]) break
        const nextList = (outgoingByVertex.get(`${x2},${y2}`) || []).filter(item => !item.used)
        if (nextList.length === 0) break
        current = pickNextOutgoing(nextList, x2 - x1, y2 - y1)
      }
      if (loop.length >= 4 && loop[0][0] === loop[loop.length - 1][0] && loop[0][1] === loop[loop.length - 1][1]) {
        loops.push(simplifyOrthogonalRing(loop))
      }
    }
  }

  return assembleRingsToGeoJSON(loops, cornerToLngLat, 0)
}

// 素雅泰森多边形浅色调色板（极浅冰蓝/薄荷灰蓝/淡青系，呼应教科书级泰森分区风格）
export const VORONOI_PASTEL_PALETTE = [
  '#dbeafe', '#e0f2fe', '#d1fae5', '#e2e8f0', '#cffafe',
  '#dcfce7', '#e0e7ff', '#f1f5f9', '#ccfbf1', '#bae6fd',
]

// 强调色（用于单站叠图高亮与多站对比边框）
export const VORONOI_PALETTE = [
  '#0f766e', '#0284c7', '#2563eb', '#0d9488', '#0891b2',
  '#059669', '#4f46e5', '#0369a1', '#15803d', '#0e7490',
  '#1d4ed8', '#047857',
]

export function pickVoronoiFillColor(index) {
  const safe = Math.abs(Math.floor(Number(index) || 0))
  return VORONOI_PASTEL_PALETTE[(safe * 3) % VORONOI_PASTEL_PALETTE.length]
}

export function pickVoronoiColor(index) {
  const safe = Math.abs(Math.floor(Number(index) || 0))
  return VORONOI_PALETTE[(safe * 5) % VORONOI_PALETTE.length]
}
