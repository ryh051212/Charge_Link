import fs from 'node:fs'
import path from 'node:path'
import coordtransform from 'coordtransform'
import { generateWeiduHexGrid, HEX_SIDE_DEFAULT_M } from '../../frontend/src/features/map/models/hexGrid.js'
import { assetRoot } from '../lib/source-paths.mjs'
import {
  classifyAmapTti,
  classifyStationServiceCapability,
  computeAmapFrictionProfile,
  computeFreeFlowSpeedKmh,
  computeRoadScenarioMetrics,
  isRoutableHighway,
  matchGovernmentCorridorRule,
  ROAD_SPEED_SCENARIO_VERSION,
  roundTo,
  SCENARIO_DEFINITIONS,
} from '../lib/road-speed-model.mjs'

// 魏都区多源融合路网速度规划与充电服务能力标注生成脚本：
// 1. 以 OSM 道路网（roads.geojson + road_network.json）为基础，保留拓扑、单向与禁转约束；
// 2. 融合国家规范（CJJ37-2012 + 道交法实施条例）与许昌政府公开绿波带/堵点治理台账；
// 3. 融合本地高德 POI（1,993 条）与交通/政府设施（225 条，GCJ-02→WGS84 纠偏）计算分时 TTI 拥堵；
// 4. 在 10 分钟（600 秒）有向最短路基线下，为 247 座 S04 充电站生成分时充电服务能力标注。

const EARTH_RADIUS_M = 6371008.8
const REF_LNG = 113.82
const REF_LAT = 34.03
const METERS_PER_DEG_LAT = (Math.PI * EARTH_RADIUS_M) / 180
const METERS_PER_DEG_LNG = METERS_PER_DEG_LAT * Math.cos((REF_LAT * Math.PI) / 180)
const TRAVEL_LIMIT_SEC = 600
const STATION_SNAP_MAX_M = 300
const POI_SNAP_MAX_M = 250
const HEX_SNAP_MAX_M = 450
const ACCESS_WALK_SPEED_MPS = 10 / 3.6
const STUDY_BUFFER_DEG = 0.018 // 研究区边界外约 1.8km 缓冲，兼顾边缘绕行展示与前端体积

const SCENARIO_CLOCK_HOURS = {
  early_morning: 2,
  morning: 9,
  afternoon: 15,
  night: 20,
}

function isStationInServiceAtScenario(props, timePeriod) {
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

function toMeters([lng, lat]) {
  return [(lng - REF_LNG) * METERS_PER_DEG_LNG, (lat - REF_LAT) * METERS_PER_DEG_LAT]
}

function distMeters(a, b) {
  const [ax, ay] = toMeters(a)
  const [bx, by] = toMeters(b)
  return Math.hypot(ax - bx, ay - by)
}

function pointToSegmentInfo(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-9) {
    return { dist: Math.hypot(px - ax, py - ay), fraction: 0 }
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  const projX = ax + t * dx
  const projY = ay + t * dy
  return { dist: Math.hypot(px - projX, py - projY), fraction: t }
}

function escapeCsvCell(val) {
  if (val == null) return ''
  const str = String(val)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

// 简单空间网格索引（按米制 cellSize 分桶）
class SpatialGrid {
  constructor(cellSizeM = 250) {
    this.cellSize = cellSizeM
    this.buckets = new Map()
  }

  _key(cx, cy) {
    return `${cx}:${cy}`
  }

  insertPoint(x, y, item) {
    const cx = Math.floor(x / this.cellSize)
    const cy = Math.floor(y / this.cellSize)
    const key = this._key(cx, cy)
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
        const list = this.buckets.get(this._key(cx, cy))
        if (!list) continue
        for (const entry of list) {
          const dx = entry.x - x
          const dy = entry.y - y
          if (dx * dx + dy * dy <= rSq) {
            results.push(entry)
          }
        }
      }
    }
    return results
  }
}

// 轻量二进制最小堆（用于高速 Dijkstra）
class MinHeap {
  constructor() {
    this.items = []
  }

  get size() {
    return this.items.length
  }

  push(item) {
    this.items.push(item)
    this._bubbleUp(this.items.length - 1)
  }

  pop() {
    if (this.items.length === 0) return null
    const top = this.items[0]
    const last = this.items.pop()
    if (this.items.length > 0) {
      this.items[0] = last
      this._sinkDown(0)
    }
    return top
  }

  _bubbleUp(idx) {
    while (idx > 0) {
      const parent = (idx - 1) >> 1
      if (this.items[parent].cost <= this.items[idx].cost) break
      const tmp = this.items[parent]
      this.items[parent] = this.items[idx]
      this.items[idx] = tmp
      idx = parent
    }
  }

  _sinkDown(idx) {
    const len = this.items.length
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
}

function computeStudyBbox(boundaryGeoJSON) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  const visit = coords => {
    if (typeof coords[0] === 'number') {
      if (coords[0] < minLng) minLng = coords[0]
      if (coords[0] > maxLng) maxLng = coords[0]
      if (coords[1] < minLat) minLat = coords[1]
      if (coords[1] > maxLat) maxLat = coords[1]
      return
    }
    for (const child of coords) visit(child)
  }
  for (const feature of boundaryGeoJSON.features || []) {
    if (feature?.geometry?.coordinates) visit(feature.geometry.coordinates)
  }
  return {
    minLng: minLng - STUDY_BUFFER_DEG,
    minLat: minLat - STUDY_BUFFER_DEG,
    maxLng: maxLng + STUDY_BUFFER_DEG,
    maxLat: maxLat + STUDY_BUFFER_DEG,
  }
}

function lineIntersectsBbox(coords, bbox) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [lng, lat] of coords) {
    if (lng < minX) minX = lng
    if (lng > maxX) maxX = lng
    if (lat < minY) minY = lat
    if (lat > maxY) maxY = lat
  }
  return !(maxX < bbox.minLng || minX > bbox.maxLng || maxY < bbox.minLat || minY > bbox.maxLat)
}

function buildAmapSpatialIndex(poisGeoJSON, amapGovTransport) {
  const index = new SpatialGrid(250)
  const poiPoints = []

  // 1. 接入 1,993 条高德五类功能 POI（已为 WGS84）
  for (const feat of poisGeoJSON.features || []) {
    const coords = feat?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const [x, y] = toMeters(coords)
    const category = feat?.properties?.category || 'other'
    index.insertPoint(x, y, { kind: 'poi', category })
    poiPoints.push({
      id: feat?.properties?.id || feat?.properties?.source_id || `poi-${poiPoints.length}`,
      category,
      lng: coords[0],
      lat: coords[1],
      x,
      y,
    })
  }

  // 2. 接入 225 条高德政府与交通设施（原始坐标为 GCJ-02，必须先纠偏至 WGS84）
  const govPois = amapGovTransport?.queries?.government_transport?.pois || []
  let convertedGovCount = 0
  for (const rec of govPois) {
    if (!rec?.location || typeof rec.location !== 'string') continue
    const [lngStr, latStr] = rec.location.split(',')
    const gcjLng = Number(lngStr)
    const gcjLat = Number(latStr)
    if (!Number.isFinite(gcjLng) || !Number.isFinite(gcjLat)) continue
    const [wgsLng, wgsLat] = coordtransform.gcj02towgs84(gcjLng, gcjLat)
    const [x, y] = toMeters([wgsLng, wgsLat])
    const typeText = String(rec.type || '')
    let kind = 'govOrPolice'
    if (typeText.includes('公交车站')) kind = 'busStops'
    else if (typeText.includes('停车场')) kind = 'parkingLots'
    index.insertPoint(x, y, { kind })
    convertedGovCount += 1
  }

  return { index, poiPoints, convertedGovCount }
}

function countAmapFrictionAlongRoad(coords, amapGrid) {
  // 对沿线节点与中点采样做半径 250m 去重统计，避免长路段重复累加同一 POI
  const samplePoints = []
  for (let i = 0; i < coords.length; i += 1) {
    samplePoints.push(toMeters(coords[i]))
    if (i < coords.length - 1) {
      const midLng = (coords[i][0] + coords[i + 1][0]) / 2
      const midLat = (coords[i][1] + coords[i + 1][1]) / 2
      samplePoints.push(toMeters([midLng, midLat]))
    }
  }

  const seenEntries = new Set()
  const counts = {
    commercial: 0,
    work: 0,
    residential: 0,
    public_service: 0,
    leisure: 0,
    busStops: 0,
    parkingLots: 0,
    govOrPolice: 0,
  }

  for (const [sx, sy] of samplePoints) {
    const hits = amapGrid.queryRadius(sx, sy, 250)
    for (const hit of hits) {
      if (seenEntries.has(hit)) continue
      seenEntries.add(hit)
      if (hit.item.kind === 'poi') {
        const cat = hit.item.category
        if (counts[cat] !== undefined) counts[cat] += 1
      } else if (counts[hit.item.kind] !== undefined) {
        counts[hit.item.kind] += 1
      }
    }
  }

  return computeAmapFrictionProfile(counts)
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
  let unsupported = 0

  for (const rel of rawRestrictions) {
    const members = rel.members || []
    const fromWay = members.find(m => m.role === 'from')?.ref
    const toWay = members.find(m => m.role === 'to')?.ref
    const viaNode = members.find(m => m.role === 'via' && m.type === 'node')?.ref
    const tags = rel.tags || {}
    const type = String(tags.restriction || '')
    if (!fromWay || !toWay || !viaNode || tags['restriction:conditional'] || tags.except) {
      unsupported += 1
      continue
    }
    const key = `${viaNode}:${fromWay}`
    if (type === 'no_u_turn' && String(fromWay) === String(toWay)) {
      noUturn.add(key)
    } else if (type === 'only_u_turn' && String(fromWay) === String(toWay)) {
      onlyUturn.add(key)
    } else if (type.startsWith('no_')) {
      if (!forbidden.has(key)) forbidden.set(key, new Set())
      forbidden.get(key).add(String(toWay))
    } else if (type.startsWith('only_')) {
      if (!only.has(key)) only.set(key, new Set())
      only.get(key).add(String(toWay))
    }
  }

  return { forbidden, only, noUturn, onlyUturn, unsupported }
}

function allowedTurn(restrictions, nodeId, incomingEdge, outgoingEdgeIndex, edges) {
  if (outgoingEdgeIndex === -1) return true
  const outgoing = edges[outgoingEdgeIndex]
  const key = `${nodeId}:${incomingEdge.way}`
  const isUturn = incomingEdge.a === outgoing.b && incomingEdge.way === outgoing.way
  if (restrictions.noUturn.has(key) && isUturn) return false
  if (restrictions.onlyUturn.has(key) && !isUturn) return false
  const forb = restrictions.forbidden.get(key)
  if (forb && forb.has(outgoing.way)) return false
  const onlySet = restrictions.only.get(key)
  if (onlySet && !onlySet.has(outgoing.way)) return false
  return true
}

function buildSegmentSpatialIndex(edges, nodesById) {
  const segGrid = new SpatialGrid(250)
  const segmentsByPair = new Map()

  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i]
    const pairKey = e.a < e.b ? `${e.a}|${e.b}` : `${e.b}|${e.a}`
    let pair = segmentsByPair.get(pairKey)
    if (!pair) {
      const na = nodesById.get(e.a)
      const nb = nodesById.get(e.b)
      if (!na || !nb) continue
      const [ax, ay] = toMeters(na.coordinates)
      const [bx, by] = toMeters(nb.coordinates)
      pair = {
        pairKey,
        a: e.a,
        b: e.b,
        ax,
        ay,
        bx,
        by,
        midX: (ax + bx) / 2,
        midY: (ay + by) / 2,
        lengthM: e.lengthM,
        wayId: e.way,
        edgeIndices: [],
      }
      segmentsByPair.set(pairKey, pair)
      segGrid.insertPoint(pair.midX, pair.midY, pair)
    }
    pair.edgeIndices.push(i)
  }

  return { segGrid, segmentsByPair }
}

function snapCoordinateToNetwork(lng, lat, maxDistM, segGrid, edges) {
  const [px, py] = toMeters([lng, lat])
  // 查询半径加半个路段典型长度，避免长段中点漏检
  const candidates = segGrid.queryRadius(px, py, maxDistM + 600)
  let best = null
  for (const entry of candidates) {
    const seg = entry.item
    const info = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by)
    if (info.dist <= maxDistM && (!best || info.dist < best.distM)) {
      best = { seg, distM: info.dist, fraction: info.fraction }
    }
  }
  if (!best) return null

  const branches = best.seg.edgeIndices.map(edgeIdx => {
    const edge = edges[edgeIdx]
    const f = edge.a === best.seg.a ? best.fraction : 1 - best.fraction
    return { edgeIdx, fraction: f }
  })

  return {
    distM: roundTo(best.distM, 1),
    connectorSeconds: best.distM / ACCESS_WALK_SPEED_MPS,
    wayId: best.seg.wayId,
    branches,
    x: px,
    y: py,
  }
}

// 反向有向 Dijkstra：从充电站反向搜索 ≤ 600s 的所有可达有向边与节点（对应「需求点 → 充电站」驾车方向）
function runReverseReachability(targetSnap, edges, reverseAdj, restrictions, scenarioKey) {
  if (!targetSnap) return null
  const costs = new Map()
  const heap = new MinHeap()
  const reachedNodes = new Map()
  const reachedSegments = new Set()

  for (const branch of targetSnap.branches) {
    const edge = edges[branch.edgeIdx]
    const edgeTime = edge.secondsByScenario[scenarioKey]
    const nextIdx = branch.fraction > 1e-6 ? branch.edgeIdx : -1
    const key = `${edge.a}|${nextIdx}`
    const cost = branch.fraction * edgeTime + targetSnap.connectorSeconds
    if (cost <= TRAVEL_LIMIT_SEC && cost < (costs.get(key) ?? Infinity)) {
      costs.set(key, cost)
      heap.push({ cost, node: edge.a, nextIdx })
    }
    if (branch.fraction >= 1 - 1e-6) {
      const endKey = `${edge.b}|-1`
      const endCost = targetSnap.connectorSeconds
      if (endCost <= TRAVEL_LIMIT_SEC && endCost < (costs.get(endKey) ?? Infinity)) {
        costs.set(endKey, endCost)
        heap.push({ cost: endCost, node: edge.b, nextIdx: -1 })
      }
    }
    if (targetSnap.connectorSeconds <= TRAVEL_LIMIT_SEC) {
      reachedSegments.add(edge.segKey)
    }
  }

  while (heap.size > 0) {
    const current = heap.pop()
    const curKey = `${current.node}|${current.nextIdx}`
    if (current.cost !== costs.get(curKey)) continue

    const prevNodeCost = reachedNodes.get(current.node)
    if (prevNodeCost === undefined || current.cost < prevNodeCost) {
      reachedNodes.set(current.node, current.cost)
    }

    const incomingIndices = reverseAdj.get(current.node) || []
    for (const inIdx of incomingIndices) {
      const inEdge = edges[inIdx]
      if (!allowedTurn(restrictions, current.node, inEdge, current.nextIdx, edges)) continue
      const total = current.cost + inEdge.secondsByScenario[scenarioKey]
      if (total > TRAVEL_LIMIT_SEC) continue
      reachedSegments.add(inEdge.segKey)
      const nextKey = `${inEdge.a}|${inIdx}`
      if (total < (costs.get(nextKey) ?? Infinity)) {
        costs.set(nextKey, total)
        heap.push({ cost: total, node: inEdge.a, nextIdx: inIdx })
      }
    }
  }

  return { reachedNodes, reachedSegments }
}

function main() {
  const root = assetRoot()
  const boundaryPath = path.join(root, '02_研究区基础数据/boundary/weidu_boundary.geojson')
  const roadsPath = path.join(root, '02_研究区基础数据/roads/roads.geojson')
  const networkPath = path.join(root, '02_研究区基础数据/roads/road_network.json')
  const poisPath = path.join(root, '02_研究区基础数据/pois/pois.geojson')
  const amapGovPath = path.join(root, '02_研究区基础数据/raw/amap_government_transport.json')
  const stationsPath = path.join(root, '99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson')

  const outDir = path.join(root, '99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124')
  const regPath = path.join(root, '00_清单与使用说明/新增数据登记_20261124_路网速度与充电服务标注S06.txt')

  const boundaryGeoJSON = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const roadsGeoJSON = JSON.parse(fs.readFileSync(roadsPath, 'utf8'))
  const networkJSON = JSON.parse(fs.readFileSync(networkPath, 'utf8'))
  const poisGeoJSON = JSON.parse(fs.readFileSync(poisPath, 'utf8'))
  const amapGovJSON = JSON.parse(fs.readFileSync(amapGovPath, 'utf8'))
  const stationsGeoJSON = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))

  const studyBbox = computeStudyBbox(boundaryGeoJSON)
  const { index: amapGrid, poiPoints, convertedGovCount } = buildAmapSpatialIndex(poisGeoJSON, amapGovJSON)

  // 1. 计算全部可机动通行 OSM 道路的分等级自由流速度与 8 情景速度/TTI
  const roadByWayId = new Map()
  const excludedWays = []
  const displayFeatures = []
  const csvRows = []

  for (const feat of roadsGeoJSON.features || []) {
    const props = feat.properties || {}
    const osmId = String(props.osmId)
    const highway = String(props.highway || '')
    const roadName = String(props.name || '')
    const coords = feat.geometry?.coordinates || []

    const freeFlowProfile = computeFreeFlowSpeedKmh({
      highway,
      maxspeed: props.maxspeed,
      lanes: props.lanes,
    })

    const motorAccess = props.motorAccess || 'unspecified'
    const isMotorCandidate = Boolean(props.motorVehicleCandidate) && Boolean(freeFlowProfile)
    const accessOk = motorAccess !== 'prohibited' && motorAccess !== 'restricted'

    if (!isMotorCandidate || !accessOk || coords.length < 2) {
      excludedWays.push({ osmId, highway, motorAccess })
      continue
    }

    const govRule = matchGovernmentCorridorRule(roadName)
    const amapFriction = countAmapFrictionAlongRoad(coords, amapGrid)
    const scenarios = computeRoadScenarioMetrics({
      osmId,
      roadName,
      freeFlowProfile,
      govRule,
      amapFriction,
    })

    const enrichedRoad = {
      osmId,
      name: roadName,
      highway,
      highwayLabel: freeFlowProfile.labelZh,
      tier: freeFlowProfile.tier,
      direction: props.direction || 'both',
      lanes: freeFlowProfile.laneCount,
      parsedMaxspeedKmh: freeFlowProfile.parsedMaxspeedKmh,
      freeFlowKmh: freeFlowProfile.freeFlowKmh,
      speedBasis: freeFlowProfile.speedBasis,
      lengthM: Number(props.lengthM || 0),
      intersectsStudyArea: Boolean(props.intersectsStudyArea),
      govTags: govRule.govTags,
      amapFriction,
      scenarios,
      coordinates: coords,
    }
    roadByWayId.set(osmId, enrichedRoad)

    if (enrichedRoad.intersectsStudyArea || lineIntersectsBbox(coords, studyBbox)) {
      displayFeatures.push({
        type: 'Feature',
        id: Number(osmId),
        geometry: feat.geometry,
        properties: {
          osmId,
          name: roadName || null,
          highway,
          highwayLabel: freeFlowProfile.labelZh,
          tier: freeFlowProfile.tier,
          direction: enrichedRoad.direction,
          lanes: freeFlowProfile.laneCount,
          osmMaxspeedKmh: freeFlowProfile.parsedMaxspeedKmh,
          freeFlowKmh: freeFlowProfile.freeFlowKmh,
          speedBasis: freeFlowProfile.speedBasis,
          lengthM: roundTo(enrichedRoad.lengthM, 1),
          intersectsStudyArea: enrichedRoad.intersectsStudyArea,
          govTags: govRule.govTags,
          amapCounts: amapFriction.rawCounts,
          scenarios,
        },
      })
    }

    csvRows.push([
      osmId,
      roadName,
      highway,
      freeFlowProfile.labelZh,
      enrichedRoad.direction,
      freeFlowProfile.laneCount ?? '',
      freeFlowProfile.parsedMaxspeedKmh ?? '',
      freeFlowProfile.freeFlowKmh,
      roundTo(enrichedRoad.lengthM, 1),
      enrichedRoad.intersectsStudyArea ? '是' : '否',
      govRule.govTags.join('；'),
      amapFriction.rawCounts.commercial,
      amapFriction.rawCounts.busStops,
      amapFriction.rawCounts.parkingLots,
      scenarios.weekday_early_morning.speedKmh,
      scenarios.weekday_morning.speedKmh,
      scenarios.weekday_morning.tti,
      scenarios.weekday_morning.statusLabel,
      scenarios.weekday_afternoon.speedKmh,
      scenarios.weekday_night.speedKmh,
      scenarios.weekend_afternoon.speedKmh,
      scenarios.weekend_afternoon.tti,
      scenarios.weekend_afternoon.statusLabel,
      freeFlowProfile.speedBasis,
      ROAD_SPEED_SCENARIO_VERSION,
    ])
  }

  // 2. 构建用于 10 分钟可达计算的真实有向路网拓扑
  const nodesById = new Map()
  for (const node of networkJSON.nodes || []) {
    nodesById.set(String(node.id), node)
  }

  const restrictions = buildTurnRestrictions(networkJSON.turnRestrictions || [])
  const routableEdges = []
  const reverseAdj = new Map()
  let excludedEdgeCount = 0

  for (const rawEdge of networkJSON.edges || []) {
    const wayId = String(rawEdge.osmWayId)
    const road = roadByWayId.get(wayId)
    if (!road || !rawEdge.directionKnown) {
      excludedEdgeCount += 1
      continue
    }
    const a = String(rawEdge.from)
    const b = String(rawEdge.to)
    const na = nodesById.get(a)
    const nb = nodesById.get(b)
    if (!na || !nb || isBlockedNode(na.tags) || isBlockedNode(nb.tags)) {
      excludedEdgeCount += 1
      continue
    }

    const secondsByScenario = {}
    for (const sc of SCENARIO_DEFINITIONS) {
      const speedKmh = road.scenarios[sc.key].speedKmh
      secondsByScenario[sc.key] = rawEdge.lengthM / (speedKmh / 3.6)
    }

    const segKey = a < b ? `${a}|${b}` : `${b}|${a}`
    const edgeObj = {
      id: rawEdge.id,
      a,
      b,
      way: wayId,
      segKey,
      highway: road.highway,
      lengthM: Number(rawEdge.lengthM),
      secondsByScenario,
    }
    const idx = routableEdges.length
    routableEdges.push(edgeObj)
    if (!reverseAdj.has(b)) reverseAdj.set(b, [])
    reverseAdj.get(b).push(idx)
  }

  const { segGrid, segmentsByPair } = buildSegmentSpatialIndex(routableEdges, nodesById)

  // 将 1,993 条高德 POI 与 182 个 500m 六边形网格代表点提前吸附到可通行路网边
  const poiSnaps = poiPoints.map(p => ({
    ...p,
    snap: snapCoordinateToNetwork(p.lng, p.lat, POI_SNAP_MAX_M, segGrid, routableEdges),
  }))

  const hexGridGeo = generateWeiduHexGrid(boundaryGeoJSON, HEX_SIDE_DEFAULT_M)
  const hexSnaps = (hexGridGeo.features || []).map(f => {
    const p = f.properties || {}
    return {
      gridId: String(p.id || p.gridId),
      lng: p.centerLng,
      lat: p.centerLat,
      snap: snapCoordinateToNetwork(p.centerLng, p.centerLat, HEX_SNAP_MAX_M, segGrid, routableEdges),
    }
  })

  const minHexSecByScenario = {}
  for (const sc of SCENARIO_DEFINITIONS) {
    minHexSecByScenario[sc.key] = new Map()
  }

  // 3. 构建分日型分时段的站点 500m 周边道路索引 & 10 分钟有向路网服务能力标注
  const roadMidGrid = new SpatialGrid(250)
  for (const feat of displayFeatures) {
    const coords = feat.geometry.coordinates
    const mid = coords[Math.floor(coords.length / 2)]
    const [mx, my] = toMeters(mid)
    roadMidGrid.insertPoint(mx, my, feat)
  }

  const stationAnnotations = {}
  const stationFeatureList = stationsGeoJSON.features || []

  for (const stFeat of stationFeatureList) {
    const props = stFeat.properties || {}
    const coords = stFeat.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const stationId = String(props.id || props.source_id)
    const [lng, lat] = coords
    const [sx, sy] = toMeters([lng, lat])

    const stationSnap = snapCoordinateToNetwork(lng, lat, STATION_SNAP_MAX_M, segGrid, routableEdges)
    const snappedRoad = stationSnap ? roadByWayId.get(stationSnap.wayId) : null

    // 查找站点周边 500 m 内的路网要素
    const nearbyRoadHits = roadMidGrid.queryRadius(sx, sy, 500)
    const nearbyFeatures = nearbyRoadHits.map(h => h.item)

    let nearestNamedRoadName = null
    if (!snappedRoad?.name) {
      let bestNamedDist = Infinity
      for (const hit of nearbyRoadHits) {
        const rName = hit.item?.properties?.name
        if (!rName) continue
        const d = Math.hypot(hit.x - sx, hit.y - sy)
        if (d < bestNamedDist) {
          bestNamedDist = d
          nearestNamedRoadName = rName
        }
      }
    }

    const byScenario = {}
    let earlyMorningRoadKm = null

    for (const sc of SCENARIO_DEFINITIONS) {
      // 3a. 站周 500m 路况加权统计
      let totalLen = 0
      let weightedSpeed = 0
      let weightedTti = 0
      let congestedLen = 0

      for (const rf of nearbyFeatures) {
        const len = Math.max(20, Number(rf.properties.lengthM || 50))
        const scMetrics = rf.properties.scenarios[sc.key]
        totalLen += len
        weightedSpeed += scMetrics.speedKmh * len
        weightedTti += scMetrics.tti * len
        if (scMetrics.statusKey === 'slow' || scMetrics.statusKey === 'congested' || scMetrics.statusKey === 'severe') {
          congestedLen += len
        }
      }

      const nearbyAvgSpeedKmh = totalLen > 0
        ? roundTo(weightedSpeed / totalLen, 1)
        : (snappedRoad ? snappedRoad.scenarios[sc.key].speedKmh : null)
      const nearbyAvgTti = totalLen > 0
        ? roundTo(weightedTti / totalLen, 2)
        : (snappedRoad ? snappedRoad.scenarios[sc.key].tti : null)
      const nearbyCongestedSharePct = totalLen > 0 ? roundTo((congestedLen / totalLen) * 100, 1) : 0
      const nearbyStatus = nearbyAvgTti != null ? classifyAmapTti(nearbyAvgTti) : null

      // 3b. 10 分钟有向路网反向最短路可达性
      const reach = runReverseReachability(stationSnap, routableEdges, reverseAdj, restrictions, sc.key)
      let reachableRoadM = 0
      let reachablePoiCount = 0

      if (reach) {
        for (const segKey of reach.reachedSegments) {
          const seg = segmentsByPair.get(segKey)
          if (seg) reachableRoadM += seg.lengthM
        }
        for (const pItem of poiSnaps) {
          if (!pItem.snap) continue
          const hit = pItem.snap.branches.some(br => {
            const edge = routableEdges[br.edgeIdx]
            const nodeCost = reach.reachedNodes.get(edge.b)
            if (nodeCost === undefined) return false
            const remTime = (1 - br.fraction) * edge.secondsByScenario[sc.key] + pItem.snap.connectorSeconds
            return nodeCost + remTime <= TRAVEL_LIMIT_SEC
          })
          if (hit) reachablePoiCount += 1
        }

        if (isStationInServiceAtScenario(props, sc.timePeriod)) {
          const minMap = minHexSecByScenario[sc.key]
          for (const hItem of hexSnaps) {
            if (!hItem.snap) continue
            let bestSec = Infinity
            for (const br of hItem.snap.branches) {
              const edge = routableEdges[br.edgeIdx]
              const nodeCost = reach.reachedNodes.get(edge.b)
              if (nodeCost === undefined) continue
              const totalSec = nodeCost + (1 - br.fraction) * edge.secondsByScenario[sc.key] + hItem.snap.connectorSeconds
              if (totalSec < bestSec) bestSec = totalSec
            }
            if (bestSec <= TRAVEL_LIMIT_SEC) {
              const prev = minMap.get(hItem.gridId)
              if (prev === undefined || bestSec < prev) {
                minMap.set(hItem.gridId, bestSec)
              }
            }
          }
        }
      }

      const reachable10MinRoadKm = roundTo(reachableRoadM / 1000, 2)
      if (sc.key === 'weekday_early_morning') {
        earlyMorningRoadKm = reachable10MinRoadKm
      }
      const peakShrinkPct = earlyMorningRoadKm && earlyMorningRoadKm > 0
        ? roundTo(Math.max(0, ((earlyMorningRoadKm - reachable10MinRoadKm) / earlyMorningRoadKm) * 100), 1)
        : 0

      const capability = classifyStationServiceCapability({
        insideBoundary: props.inside_boundary !== false,
        publicAccess: props.public_access,
        effectiveGuns: props.effective_guns,
        installedPowerKw: props.installed_power_kw,
        nearbyAvgTti,
        nearbyStatusKey: nearbyStatus?.key || null,
        reachable10MinRoadKm,
        peakShrinkPct,
      })

      byScenario[sc.key] = {
        nearbyAvgSpeedKmh,
        nearbyAvgTti,
        nearbyStatusKey: nearbyStatus?.key || 'unknown',
        nearbyStatusLabel: nearbyStatus?.label || '未知',
        nearbyCongestedSharePct,
        reachable10MinRoadKm,
        reachable10MinPoiCount: reachablePoiCount,
        peakShrinkPct,
        serviceCapabilityTier: capability.tierKey,
        serviceCapabilityLabel: capability.tierLabel,
        serviceCapabilityTone: capability.tone,
        serviceCapabilitySummary: capability.summary,
      }
    }

    stationAnnotations[stationId] = {
      stationId,
      name: props.name || '未命名充电站',
      insideBoundary: props.inside_boundary !== false,
      snapStatus: stationSnap ? 'snapped' : 'unconnected',
      snapDistanceM: stationSnap ? stationSnap.distM : null,
      snappedRoadName: snappedRoad?.name || (nearestNamedRoadName ? `${nearestNamedRoadName}旁支路` : null),
      nearestNamedRoadName: snappedRoad?.name || nearestNamedRoadName,
      snappedHighway: snappedRoad?.highway || null,
      snappedHighwayLabel: snappedRoad?.highwayLabel || null,
      snappedGovTags: snappedRoad?.govTags || [],
      byScenario,
    }
  }

  // 4. 汇总全区 8 个情景路网运行概况、Top 拥堵瓶颈路与站点服务能力分布
  const studyRoads = displayFeatures.filter(f => f.properties.intersectsStudyArea)
  const districtSummaryByScenario = {}

  for (const sc of SCENARIO_DEFINITIONS) {
    let totalLen = 0
    let weightedSpeed = 0
    let weightedTti = 0
    const statusCounts = { smooth: 0, slow: 0, congested: 0, severe: 0 }

    for (const rf of studyRoads) {
      const len = Math.max(10, Number(rf.properties.lengthM || 10))
      const m = rf.properties.scenarios[sc.key]
      totalLen += len
      weightedSpeed += m.speedKmh * len
      weightedTti += m.tti * len
      statusCounts[m.statusKey] = (statusCounts[m.statusKey] || 0) + 1
    }

    // 聚合命名道路的平均拥堵排名（识别真实拥堵瓶颈路段）
    const byRoadName = new Map()
    for (const rf of studyRoads) {
      const rName = rf.properties.name
      if (!rName) continue
      const len = Math.max(10, Number(rf.properties.lengthM || 10))
      const m = rf.properties.scenarios[sc.key]
      let rec = byRoadName.get(rName)
      if (!rec) {
        rec = {
          name: rName,
          highwayLabel: rf.properties.highwayLabel,
          totalLen: 0,
          weightedTti: 0,
          weightedSpeed: 0,
          govTags: rf.properties.govTags || [],
          reasons: new Set(),
          sampleCoord: rf.geometry.coordinates[Math.floor(rf.geometry.coordinates.length / 2)],
        }
        byRoadName.set(rName, rec)
      }
      rec.totalLen += len
      rec.weightedTti += m.tti * len
      rec.weightedSpeed += m.speedKmh * len
      for (const r of m.reasons || []) rec.reasons.add(r)
    }

    const topBottlenecks = Array.from(byRoadName.values())
      .map(item => {
        const avgTti = roundTo(item.weightedTti / item.totalLen, 2)
        const avgSpeed = roundTo(item.weightedSpeed / item.totalLen, 1)
        const st = classifyAmapTti(avgTti)
        return {
          name: item.name,
          highwayLabel: item.highwayLabel,
          avgTti,
          avgSpeedKmh: avgSpeed,
          statusKey: st.key,
          statusLabel: st.label,
          govTags: item.govTags,
          reasons: Array.from(item.reasons).slice(0, 3),
          centerWgs84: item.sampleCoord,
        }
      })
      .sort((a, b) => b.avgTti - a.avgTti || a.avgSpeedKmh - b.avgSpeedKmh)
      .slice(0, 8)

    const capabilityCounts = {}
    for (const ann of Object.values(stationAnnotations)) {
      const tier = ann.byScenario[sc.key].serviceCapabilityTier
      capabilityCounts[tier] = (capabilityCounts[tier] || 0) + 1
    }

    const minMap = minHexSecByScenario[sc.key]
    const hexTotalCount = hexSnaps.length
    const hexCovered10MinCount = minMap.size
    const hexCovered10MinPct = hexTotalCount > 0 ? roundTo((hexCovered10MinCount / hexTotalCount) * 100, 1) : null
    const hexUncoveredItems = hexSnaps
      .filter(h => !minMap.has(h.gridId))
      .map(h => ({ gridId: h.gridId, centerWgs84: [h.lng, h.lat], snapConnected: Boolean(h.snap) }))
    let secSum = 0
    for (const sec of minMap.values()) secSum += sec
    const avgReachableMinutes = hexCovered10MinCount > 0
      ? roundTo(secSum / hexCovered10MinCount / 60, 2)
      : null

    districtSummaryByScenario[sc.key] = {
      scenarioKey: sc.key,
      label: sc.label,
      studyRoadCount: studyRoads.length,
      avgSpeedKmh: totalLen > 0 ? roundTo(weightedSpeed / totalLen, 1) : null,
      avgTti: totalLen > 0 ? roundTo(weightedTti / totalLen, 2) : null,
      statusCounts,
      topBottlenecks,
      capabilityCounts,
      hexCoverage: {
        totalGrids: hexTotalCount,
        covered10MinCount: hexCovered10MinCount,
        covered10MinPct: hexCovered10MinPct,
        uncoveredCount: hexUncoveredItems.length,
        uncoveredGridIds: hexUncoveredItems.map(item => item.gridId),
        firstUncoveredCenterWgs84: hexUncoveredItems[0]?.centerWgs84 || null,
        avgReachableMinutes,
      },
    }
  }

  // 5. 写出所有产物至 Cl资产整理/99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/
  fs.mkdirSync(outDir, { recursive: true })

  const outRoadsGeoJSON = {
    type: 'FeatureCollection',
    metadata: {
      dataset_name: '魏都区多源融合路网速度规划与拥堵情景',
      version: ROAD_SPEED_SCENARIO_VERSION,
      generated_at: new Date().toISOString(),
      crs: 'EPSG:4326',
      data_nature: 'OSM实采几何与拓扑 + 政府交通规范/绿波带/堵点台账 + 高德POI/公交/停车空间摩擦标定情景（非高德实时车速遥测）',
      amap_traffic_api_note: '高德矩形交通态势接口未覆盖许昌（实测返回 infocode=20003），采用高德TTI四级指数体系与高德空间要素密度进行情景标定',
      sources: [
        '02_研究区基础数据/roads/roads.geojson (OSM 2026-10-27)',
        '02_研究区基础数据/roads/road_network.json (OSM 拓扑)',
        '02_研究区基础数据/pois/pois.geojson (高德 1,993 POI)',
        '02_研究区基础数据/raw/amap_government_transport.json (高德公交/停车/政府 225 点位，GCJ-02→WGS84纠偏)',
        'CJJ 37-2012《城市道路工程设计规范》及《道路交通安全法实施条例》第45条',
        '许昌市政府/交管公开资料（天宝路/文峰路/魏文路绿波带，七一路/老城区/医院学校重点堵点治理）',
      ],
      road_count: displayFeatures.length,
      study_area_road_count: studyRoads.length,
    },
    features: displayFeatures,
  }
  fs.writeFileSync(
    path.join(outDir, 'weidu_roads_speed_scenarios.geojson'),
    JSON.stringify(outRoadsGeoJSON),
    'utf8',
  )

  const csvHeader = [
    'osm_way_id', 'road_name', 'highway', 'highway_label', 'direction', 'lanes', 'osm_maxspeed_kmh',
    'free_flow_kmh', 'length_m', 'intersects_study_area', 'gov_tags',
    'amap_commercial_250m', 'amap_bus_250m', 'amap_parking_250m',
    'speed_weekday_early_morning_kmh', 'speed_weekday_morning_kmh', 'tti_weekday_morning', 'status_weekday_morning',
    'speed_weekday_afternoon_kmh', 'speed_weekday_night_kmh',
    'speed_weekend_afternoon_kmh', 'tti_weekend_afternoon', 'status_weekend_afternoon',
    'speed_basis', 'version',
  ]
  const csvContent = [csvHeader.join(','), ...csvRows.map(r => r.map(escapeCsvCell).join(','))].join('\r\n')
  fs.writeFileSync(path.join(outDir, 'weidu_road_speed_table.csv'), `\uFEFF${csvContent}\r\n`, 'utf8')

  const outStationAnnotations = {
    metadata: {
      dataset_name: '魏都区 247 座充电站分时路网运行与服务能力标注',
      version: ROAD_SPEED_SCENARIO_VERSION,
      generated_at: new Date().toISOString(),
      travel_time_threshold_min: 10,
      station_count: Object.keys(stationAnnotations).length,
      data_nature: 'S04 供给数据 + 有向路网 10 分钟反向 Dijkstra 可达计算 + 政府/高德空间拥堵标注（非实时枪端/车速遥测）',
    },
    districtSummaryByScenario,
    stations: stationAnnotations,
  }
  fs.writeFileSync(
    path.join(outDir, 'station_service_road_annotations.json'),
    JSON.stringify(outStationAnnotations, null, 2),
    'utf8',
  )

  const validationReport = {
    version: ROAD_SPEED_SCENARIO_VERSION,
    inputWays: (roadsGeoJSON.features || []).length,
    routableWaysTotal: roadByWayId.size,
    excludedWaysTotal: excludedWays.length,
    displayWaysBuffered: displayFeatures.length,
    studyAreaRoutableWays: studyRoads.length,
    routableDirectedEdges: routableEdges.length,
    excludedEdges: excludedEdgeCount,
    turnRestrictionsTotal: (networkJSON.turnRestrictions || []).length,
    amapGovTransportConvertedWgs84: convertedGovCount,
    amapPoisIndexed: poiPoints.length,
    stationCount: Object.keys(stationAnnotations).length,
    snappedStations: Object.values(stationAnnotations).filter(s => s.snapStatus === 'snapped').length,
    unconnectedStations: Object.values(stationAnnotations).filter(s => s.snapStatus !== 'snapped').length,
    weekdayMorningSummary: districtSummaryByScenario.weekday_morning,
    weekendAfternoonSummary: districtSummaryByScenario.weekend_afternoon,
  }
  fs.writeFileSync(
    path.join(outDir, 'road_network_validation.json'),
    `${JSON.stringify(validationReport, null, 2)}\n`,
    'utf8',
  )

  const readmeTxt = [
    '魏都区多源融合路网速度规划与充电服务能力标注说明（S06_20261124）',
    '生成日期：2026-11-24',
    '坐标系：EPSG:4326（WGS84）；高德政府/交通点位已由 GCJ-02 纠偏至 WGS84 后参与空间匹配',
    '',
    '一、多源数据融合口径（严禁将情景估计冒充高德实时交通态势）',
    '1. OSM 基础路网：02_研究区基础数据/roads/roads.geojson 与 road_network.json（2,987 条道路、16,804 节点、28,705 有向边），保留单向与禁转关系。',
    '2. 政府规范与治堵资料：',
    '   - 《城市道路工程设计规范 CJJ 37-2012》与《道路交通安全法实施条例》第45条分等级确定自由流速度上限；',
    '   - 许昌市政府/交管公开台账：天宝路、文峰路、魏文路绿波带协调提效；七一路、建设路、东/西/南/北大街、许继大道、八一路、莲城大道、华佗路/学院北路等潮汐通勤与商圈/医院节点附加延时因子。',
    '3. 高德数据融合：',
    '   - 高德《中国主要城市交通分析报告》TTI 四级拥堵标准（畅通<=1.4、缓行1.4~1.9、拥堵1.9~3.9、严重拥堵>3.9）；',
    '   - 实测高德交通态势矩形接口未覆盖许昌（amap-traffic-verification.json 返回 infocode=20003），因此采用本地 1,993 条高德 POI 与 225 条公交/停车场/政府设施计算 250m 路网空间摩擦因子，标定 8 个「日型×时段」路况情景。',
    '',
    '二、充电服务能力标注方法（10 分钟有向路网基线）',
    '1. 沿允许机动通行方向构建有向路网，对 247 座 S04 充电站按「需求点→充电站」方向执行 600 秒反向 Dijkstra；',
    '2. 结合站内有效枪数/装机功率、周边 500m 路网平均速度/TTI、10 分钟可达路网里程与高峰收缩率，标注每座站的服务能力等级。',
    '',
    '三、主要输出文件',
    '1. weidu_roads_speed_scenarios.geojson（前端服务监控路网渲染与路段详情）',
    '2. weidu_road_speed_table.csv（UTF-8 BOM 全量可通行道路分时速度表）',
    '3. station_service_road_annotations.json（247 座充电站 8 情景路网可达与服务能力标注）',
    '4. road_network_validation.json（处理计数与核验摘要）',
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(path.join(outDir, '整理与说明.txt'), readmeTxt, 'utf8')

  const regTxt = [
    '新增数据：魏都区多源融合路网速度规划与充电服务能力标注（S06_20261124）',
    '登记日期：2026-11-24',
    '目录：99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124',
    '坐标系：EPSG:4326（WGS84）',
    '',
    '用途：以 OSM 路网为基础，融合 CJJ37/道交法规范、许昌市政府绿波带与堵点治理资料、高德 POI/公交/停车场空间密度及高德 TTI 拥堵标准，生成 8 个日型×时段路网运行情景，并在 10 分钟有向路网基线下为 247 座充电站标注服务能力。',
    '',
    `汇总核对：可通行 OSM 道路 ${roadByWayId.size} 条（研究区及 1.8km 缓冲输出 ${displayFeatures.length} 条，区内 ${studyRoads.length} 条），有向边 ${routableEdges.length} 条，247 座充电站成功吸附 ${validationReport.snappedStations} 座。`,
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(regPath, regTxt, 'utf8')

  console.log(JSON.stringify(validationReport, null, 2))
}

main()
