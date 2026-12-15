import fs from 'node:fs'
import path from 'node:path'
import { generateWeiduHexGrid, HEX_SIDE_DEFAULT_M, pointInPolygonRings } from '../../frontend/src/features/map/models/hexGrid.js'
import { buildGridDemandSnapshot, spatialIndexPointsToHexGrid } from '../../frontend/src/features/map/models/gridDemand.js'
import {
  classifyAmapTti,
  classifyStationServiceCapability,
  computeAmapFrictionProfile,
  computeFreeFlowSpeedKmh,
  computeRoadScenarioMetrics,
  isRoutableHighway,
  roundTo,
  SCENARIO_DEFINITIONS,
} from './road-speed-model.mjs'
import {
  buildSmoothIsochroneGeometry,
  buildSmoothPartitionGeometries,
  cleanLabelSpeckles,
  pickVoronoiColor,
  pickVoronoiFillColor,
} from './voronoi-grid.mjs'
import {
  CANDIDATE_SNAP_MAX_M,
  clearSiteSelectionRouterCache,
  computeGeoJsonBBox,
  computeTravelSecondsFromSnap,
  createRegionRouterContext,
  FIXED_TRAVEL_LIMIT_MIN,
  getSiteSelectionRouter,
  HEX_EXTENDED_SNAP_MAX_M,
  isStationAvailableAtScenario,
  L01_SITE_SELECTION_VERSION,
  MAX_EXPLORE_SEC,
  metricDistance,
  MIN_EXISTING_STATION_CLEARANCE_M,
  runMultiSourceReverseNodeCosts,
  runReverseNodeCosts,
  setActiveRegionRouterContext,
  snapMetricPoint,
  toMeters,
  TRAVEL_LIMIT_SEC,
} from './site-selection-router.mjs'
import {
  estimateBoundaryGeometryStats,
  extractBoundaryPolygons,
  normalizeCoordToWgs84,
  parseCsvRows,
  recommendRegionScaleProfile,
  VALID_POI_CATEGORIES,
} from './region-validator.mjs'
import { DEFAULT_REGION_ID, REGIONS_MANIFEST_REL_PATH } from './source-paths.mjs'

export { parseCsvRows, normalizeCoordToWgs84 }

// 通用多城市 ETL 管线模块（兼容中小示范区与大型城市）：
// 将标准数据包（boundary / roads / pois / stations 及可选建筑/水系/红线/变电站）转换为
// ChargeLink 全模块可直接加载的 S04 / S06 / S07 / L01 与 region_summary.json，并登记至 regions.json。

const EARTH_RADIUS_M = 6371008.8
const SCENARIO_CLOCK_HOURS = { early_morning: 2, morning: 9, afternoon: 15, night: 20 }
const MAX_VORONOI_SLOTS = 90000

// ----------------- 基础字段与空间投影辅助 -----------------

function parseOptionalNumber(raw) {
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim()
  if (!text) return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

function parseOptionalBool(raw, defaultValue = null) {
  if (typeof raw === 'boolean') return raw
  const text = String(raw ?? '').trim().toLowerCase()
  if (!text) return defaultValue
  if (['true', '1', 'yes', 'y', '是'].includes(text)) return true
  if (['false', '0', 'no', 'n', '否'].includes(text)) return false
  return defaultValue
}

function isInsideBoundary(coordsWgs84, boundaryPolygons) {
  return boundaryPolygons.some(rings => pointInPolygonRings(coordsWgs84, rings))
}

function createProjection(refLng, refLat) {
  const mLat = (Math.PI * EARTH_RADIUS_M) / 180
  const mLng = mLat * Math.cos((refLat * Math.PI) / 180)
  return {
    toMeters: ([lng, lat]) => [(lng - refLng) * mLng, (lat - refLat) * mLat],
    fromMeters: ([x, y]) => [refLng + x / mLng, refLat + y / mLat],
  }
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

  // 按包围盒（AABB）将线段写入所跨越的全部空间桶，彻底避免超长直线路段按中点入桶漏吸
  insertBox(minX, minY, maxX, maxY, item) {
    const minCx = Math.floor(minX / this.cellSize)
    const maxCx = Math.floor(maxX / this.cellSize)
    const minCy = Math.floor(minY / this.cellSize)
    const maxCy = Math.floor(maxY / this.cellSize)
    const entry = { minX, minY, maxX, maxY, item }
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const key = `${cx}:${cy}`
        let list = this.buckets.get(key)
        if (!list) {
          list = []
          this.buckets.set(key, list)
        }
        list.push(entry)
      }
    }
  }

  queryRadius(x, y, radiusM) {
    const minCx = Math.floor((x - radiusM) / this.cellSize)
    const maxCx = Math.floor((x + radiusM) / this.cellSize)
    const minCy = Math.floor((y - radiusM) / this.cellSize)
    const maxCy = Math.floor((y + radiusM) / this.cellSize)
    const hits = []
    const rSq = radiusM * radiusM
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const list = this.buckets.get(`${cx}:${cy}`)
        if (!list) continue
        for (const entry of list) {
          const dx = entry.x - x
          const dy = entry.y - y
          if (dx * dx + dy * dy <= rSq) hits.push(entry)
        }
      }
    }
    return hits
  }

  queryBoxRadius(x, y, radiusM) {
    const minCx = Math.floor((x - radiusM) / this.cellSize)
    const maxCx = Math.floor((x + radiusM) / this.cellSize)
    const minCy = Math.floor((y - radiusM) / this.cellSize)
    const maxCy = Math.floor((y + radiusM) / this.cellSize)
    const seen = new Set()
    const hits = []
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const list = this.buckets.get(`${cx}:${cy}`)
        if (!list) continue
        for (const entry of list) {
          if (seen.has(entry.item)) continue
          if (
            x < entry.minX - radiusM
            || x > entry.maxX + radiusM
            || y < entry.minY - radiusM
            || y > entry.maxY + radiusM
          ) {
            continue
          }
          seen.add(entry.item)
          hits.push(entry)
        }
      }
    }
    return hits
  }
}

class MinHeap {
  constructor() {
    this.items = []
  }

  get size() {
    return this.items.length
  }

  push(node, cost) {
    const item = { node, cost }
    this.items.push(item)
    let i = this.items.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.items[p].cost <= item.cost) break
      this.items[i] = this.items[p]
      i = p
    }
    this.items[i] = item
  }

  pop() {
    if (this.items.length === 0) return null
    const top = this.items[0]
    const last = this.items.pop()
    if (this.items.length > 0) {
      this.items[0] = last
      let i = 0
      const len = this.items.length
      while (true) {
        const l = i * 2 + 1
        const r = l + 1
        let smallest = i
        if (l < len && this.items[l].cost < this.items[smallest].cost) smallest = l
        if (r < len && this.items[r].cost < this.items[smallest].cost) smallest = r
        if (smallest === i) break
        const tmp = this.items[i]
        this.items[i] = this.items[smallest]
        this.items[smallest] = tmp
        i = smallest
      }
    }
    return top
  }
}

// ----------------- 输入标准转换：POI / 站点 / 路网 -----------------

export function convertPoisCsvToGeoJSON(csvText, boundaryGeoJSON = null) {
  const rows = parseCsvRows(csvText)
  const polys = boundaryGeoJSON ? extractBoundaryPolygons(boundaryGeoJSON) : []
  const features = []

  rows.forEach((row, index) => {
    const category = String(row.category || '').trim()
    if (!VALID_POI_CATEGORIES.has(category)) return
    const coords = normalizeCoordToWgs84(row.lng, row.lat, row.coord_system)
    if (!coords) return
    if (polys.length > 0 && !isInsideBoundary(coords, polys)) return

    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: coords },
      properties: {
        id: row.id || `poi-${index + 1}`,
        name: row.name || `未命名地点-${index + 1}`,
        address: row.address || '',
        category,
        categories: [category],
        source: row.source || 'csv_import',
        original_crs: row.coord_system || 'WGS84',
        crs: 'EPSG:4326',
        is_simulated: parseOptionalBool(row.is_simulated, false),
        notes: row.notes || '',
      },
    })
  })

  return { type: 'FeatureCollection', features }
}

export function convertStationsCsvToGeoJSON(csvText, boundaryGeoJSON = null) {
  const rows = parseCsvRows(csvText)
  const polys = boundaryGeoJSON ? extractBoundaryPolygons(boundaryGeoJSON) : []
  const features = []

  rows.forEach((row, index) => {
    const coords = normalizeCoordToWgs84(row.lng, row.lat, row.coord_system)
    if (!coords) return
    const inside = polys.length > 0 ? isInsideBoundary(coords, polys) : true
    const dcGuns = parseOptionalNumber(row.dc_guns)
    const acGuns = parseOptionalNumber(row.ac_guns)
    const dcKw = parseOptionalNumber(row.dc_gun_rated_kw)
    const acKw = parseOptionalNumber(row.ac_gun_rated_kw)
    const gunCount = dcGuns !== null || acGuns !== null
      ? (dcGuns ?? 0) + (acGuns ?? 0)
      : parseOptionalNumber(row.gun_count)
    const maxKw = dcKw !== null && dcKw > 0
      ? dcKw
      : (acKw !== null && acKw > 0 ? acKw : null)
    const installedKw = (dcGuns ?? 0) * (dcKw ?? 0) + (acGuns ?? 0) * (acKw ?? 0)
    const elecFee = parseOptionalNumber(row.elec_fee_flat_cny_kwh)
    const svcFee = parseOptionalNumber(row.service_fee_cny_kwh)
    // 严格区分缺失值与默认价：仅在电费与服务费均已知时合成综合分时电价
    const totalFee = elecFee !== null && svcFee !== null
      ? roundTo(elecFee + svcFee, 2)
      : null

    let acDcType = null
    let chargeType = null
    if (dcGuns && acGuns) {
      acDcType = 'DC/AC混充'
      chargeType = 'mixed'
    } else if (dcGuns && dcGuns > 0) {
      acDcType = 'DC直流'
      chargeType = 'fast'
    } else if (acGuns && acGuns > 0) {
      acDcType = 'AC交流'
      chargeType = 'slow'
    }

    const publicAccess = parseOptionalBool(row.public_access, true)
    const isSimulated = parseOptionalBool(row.is_simulated, true)
    const openHours = String(row.opening_hours || '').trim() || null
    const dailyOpenHours = parseOptionalNumber(row.daily_open_hours)

    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: coords },
      properties: {
        id: row.id || `station-${index + 1}`,
        source_id: row.id || `station-${index + 1}`,
        name: row.name || `充电站-${index + 1}`,
        address: row.address || '',
        operator: row.operator || null,
        public_access: publicAccess,
        access_policy: publicAccess === false ? '非公开/内部专用' : (isSimulated ? '示范情景模拟站' : '公开可用'),
        gun_count: gunCount,
        dc_guns: dcGuns,
        ac_guns: acGuns,
        ac_dc_type: acDcType,
        charge_type: chargeType,
        dc_gun_rated_kw: dcKw,
        ac_gun_rated_kw: acKw,
        max_gun_power_kw: maxKw,
        installed_power_kw: installedKw > 0 ? installedKw : null,
        site_capacity_limit_kw: installedKw > 0 ? Math.round(installedKw * 0.65) : null,
        simultaneous_factor: 0.6,
        availability_rate: 0.92,
        opening_hours: openHours,
        daily_open_hours: dailyOpenHours,
        elec_fee_flat_cny_kwh: elecFee,
        service_fee_cny_kwh: svcFee,
        total_price_by_period: totalFee !== null
          ? {
            early_morning: roundTo(totalFee * 0.78, 2),
            morning: roundTo(totalFee * 1.05, 2),
            afternoon: roundTo(totalFee * 1.12, 2),
            night: roundTo(totalFee * 0.95, 2),
          }
          : null,
        inside_boundary: inside,
        is_simulated: isSimulated,
        scope_review_flags: [],
        source: row.source || 'csv_import',
        original_crs: row.coord_system || 'WGS84',
        crs: 'EPSG:4326',
        notes: row.notes || '',
      },
    })
  })

  return {
    type: 'FeatureCollection',
    metadata: {
      station_count: features.length,
      crs: 'EPSG:4326',
      generated_at: new Date().toISOString(),
    },
    features,
  }
}

function normalizeOnewayFlag(rawOneway, highway) {
  const val = String(rawOneway || '').trim().toUpperCase()
  if (val === 'F' || val === 'YES' || val === '1' || val === 'TRUE') return 'forward'
  if (val === 'T' || val === '-1' || val === 'REVERSE') return 'reverse'
  if (val === 'B' || val === 'NO' || val === '0' || val === 'FALSE') return 'both'
  if (highway === 'motorway' || highway === 'motorway_link') return 'forward'
  return 'both'
}

/**
 * 从标准 OSM 路网 GeoJSON（兼容 Geofabrik fclass/oneway 或 Overpass highway/oneway）
 * 提取带共有节点编号的拓扑图 road_network.json，供有向最短路与 8 情景速度模型使用。
 */
export function buildRoadTopologyFromGeoJSON(roadsGeoJSON, refCenter) {
  const proj = createProjection(refCenter[0], refCenter[1])
  const nodeIndexByCoord = new Map()
  const nodes = []
  const edges = []
  const normalizedFeatures = []

  function ensureNode(coord) {
    const lng = roundTo(coord[0], 6)
    const lat = roundTo(coord[1], 6)
    const key = `${lng.toFixed(6)},${lat.toFixed(6)}`
    let id = nodeIndexByCoord.get(key)
    if (!id) {
      id = `N${nodes.length + 1}`
      nodeIndexByCoord.set(key, id)
      nodes.push({ id, coordinates: [lng, lat], tags: {} })
    }
    return id
  }

  for (let fIdx = 0; fIdx < (roadsGeoJSON?.features || []).length; fIdx += 1) {
    const feat = roadsGeoJSON.features[fIdx]
    const props = feat?.properties || {}
    const geom = feat?.geometry
    if (!geom) continue

    const highway = String(props.highway || props.fclass || '').trim().toLowerCase()
    if (!highway) continue
    const osmWayId = String(props.osmId || props.osm_id || feat.id || `way_${fIdx + 1}`)
    const onewayMode = normalizeOnewayFlag(props.oneway, highway)
    const lineList = geom.type === 'LineString'
      ? [geom.coordinates]
      : (geom.type === 'MultiLineString' ? geom.coordinates : [])

    for (let lIdx = 0; lIdx < lineList.length; lIdx += 1) {
      const coords = lineList[lIdx]
      if (!Array.isArray(coords) || coords.length < 2) continue

      let totalLenM = 0
      const segNodeIds = []
      for (let i = 0; i < coords.length; i += 1) {
        const nid = ensureNode(coords[i])
        segNodeIds.push(nid)
        if (i > 0) {
          const [x1, y1] = proj.toMeters(coords[i - 1])
          const [x2, y2] = proj.toMeters(coords[i])
          const segLen = Math.hypot(x2 - x1, y2 - y1)
          totalLenM += segLen
          if (segLen < 0.5) continue

          const routable = isRoutableHighway(highway)
          const commonEdge = {
            osmWayId,
            name: props.name || '',
            highway,
            lengthM: roundTo(segLen, 2),
            motorVehicleCandidate: routable,
            directionKnown: true,
            motorAccess: routable ? 'yes' : 'restricted',
          }
          const prevId = segNodeIds[i - 1]
          if (onewayMode === 'forward' || onewayMode === 'both') {
            edges.push({ ...commonEdge, from: prevId, to: nid })
          }
          if (onewayMode === 'reverse' || onewayMode === 'both') {
            edges.push({ ...commonEdge, from: nid, to: prevId })
          }
        }
      }

      normalizedFeatures.push({
        type: 'Feature',
        id: osmWayId,
        geometry: { type: 'LineString', coordinates: coords.map(c => [roundTo(c[0], 6), roundTo(c[1], 6)]) },
        properties: {
          osmId: osmWayId,
          name: props.name || '',
          highway,
          oneway: onewayMode === 'both' ? 'no' : 'yes',
          lanes: props.lanes || '',
          maxspeed: props.maxspeed || 0,
          lengthM: roundTo(totalLenM, 2),
          motorVehicleCandidate: isRoutableHighway(highway),
        },
      })
    }
  }

  return {
    roadNetwork: {
      nodes,
      edges,
      turnRestrictions: [],
    },
    roadsGeoJSON: {
      type: 'FeatureCollection',
      features: normalizedFeatures,
    },
  }
}

// ----------------- 情景计算：S06 路网速度 + S07 泰森等时圈 -----------------

export function isStationOpenAtPeriod(props, timePeriod) {
  if (props.inside_boundary === false || props.public_access !== true) return false
  const flags = Array.isArray(props.scope_review_flags) ? props.scope_review_flags.filter(Boolean) : []
  if (flags.length > 0) return false
  const sampleHour = (SCENARIO_CLOCK_HOURS[timePeriod] ?? 9) + 0.5
  const rawHours = String(props.opening_hours || '').trim()
  if (rawHours === '暂停开放' || props.daily_open_hours === 0) return false
  const m = rawHours.match(/(\d{1,2}):(\d{2})\s*[-–~至]\s*(\d{1,2}):(\d{2})/)
  if (m) {
    const startH = Number(m[1]) + Number(m[2]) / 60
    const endH = Number(m[3]) + Number(m[4]) / 60
    if (startH === endH) return true
    if (endH > startH) return sampleHour >= startH && sampleHour < endH
    // 跨午夜时段（例如 18:00-06:00）：晚间起点之后或次日终点之前均在营业窗口内
    return sampleHour >= startH || sampleHour < endH
  }
  return true
}

function buildScenarioSpeedRoadsAndAnnotations({
  roadsGeoJSON,
  roadNetwork,
  poisGeoJSON,
  stationsGeoJSON,
  refCenter,
}) {
  const proj = createProjection(refCenter[0], refCenter[1])
  const poiGrid = new SpatialGrid(250)
  for (const feat of poisGeoJSON?.features || []) {
    const coords = feat?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const [mx, my] = proj.toMeters(coords)
    poiGrid.insertPoint(mx, my, feat.properties?.category || 'work')
  }

  const speedFeatures = []
  const wayScenariosMap = new Map()

  for (const feat of roadsGeoJSON.features || []) {
    const p = feat.properties || {}
    const coords = feat.geometry?.coordinates || []
    if (coords.length < 2) continue
    const midCoord = coords[Math.floor(coords.length / 2)]
    const [mx, my] = proj.toMeters(midCoord)
    const nearbyPois = poiGrid.queryRadius(mx, my, 350)
    const counts = {
      commercial: 0,
      work: 0,
      residential: 0,
      public_service: 0,
      leisure: 0,
    }
    for (const hit of nearbyPois) {
      if (Object.hasOwn(counts, hit.item)) counts[hit.item] += 1
    }
    const amapFriction = computeAmapFrictionProfile(counts)

    const freeFlowProfile = computeFreeFlowSpeedKmh({
      highway: p.highway,
      lanes: p.lanes,
      maxspeed: p.maxspeed,
    })

    let scenarios = null
    if (freeFlowProfile) {
      const rawScenarios = computeRoadScenarioMetrics({
        osmId: p.osmId,
        roadName: p.name || '',
        freeFlowProfile,
        govRule: {
          isGreenWave: false,
          isCommuterArterial: false,
          isCommercialBottleneck: false,
          isHospitalSchoolNode: false,
        },
        amapFriction,
      })
      scenarios = {}
      for (const sc of SCENARIO_DEFINITIONS) {
        const item = rawScenarios[sc.key]
        const speedKmh = item?.speedKmh || freeFlowProfile.freeFlowKmh
        scenarios[sc.key] = {
          speedKmh,
          tti: item?.tti || 1.0,
          statusKey: item?.statusKey || 'smooth',
          statusLabel: item?.statusLabel || '畅通',
          travelSeconds: roundTo((p.lengthM || 100) / (speedKmh / 3.6), 1),
          reasons: item?.reasons || [],
        }
      }
    } else {
      scenarios = Object.fromEntries(
        SCENARIO_DEFINITIONS.map(sc => [sc.key, { speedKmh: null, tti: null, travelSeconds: null }]),
      )
    }

    wayScenariosMap.set(String(p.osmId), scenarios)
    speedFeatures.push({
      ...feat,
      properties: {
        ...p,
        freeFlowSpeedKmh: freeFlowProfile ? freeFlowProfile.freeFlowKmh : null,
        scenarios,
      },
    })
  }

  // 构建 300m 吸附与按站 8 情景路况标注
  const nodeIndex = new Map()
  const nodeCoordsMetric = []
  roadNetwork.nodes.forEach((n, idx) => {
    nodeIndex.set(String(n.id), idx)
    nodeCoordsMetric.push(proj.toMeters(n.coordinates))
  })

  const segGrid = new SpatialGrid(250)
  const routableEdges = []
  const reverseAdj = Array.from({ length: roadNetwork.nodes.length }, () => [])
  const segmentsByPair = new Map()

  for (const e of roadNetwork.edges) {
    if (!e.motorVehicleCandidate) continue
    const aIdx = nodeIndex.get(String(e.from))
    const bIdx = nodeIndex.get(String(e.to))
    if (aIdx === undefined || bIdx === undefined) continue
    const scMap = wayScenariosMap.get(String(e.osmWayId))
    const fallbackFree = computeFreeFlowSpeedKmh({ highway: e.highway })?.freeFlowKmh || 30
    const secBySc = {}
    const ttiBySc = {}
    const speedBySc = {}
    for (const sc of SCENARIO_DEFINITIONS) {
      const spd = scMap?.[sc.key]?.speedKmh || fallbackFree
      secBySc[sc.key] = (e.lengthM || 10) / (spd / 3.6)
      ttiBySc[sc.key] = scMap?.[sc.key]?.tti || 1.05
      speedBySc[sc.key] = spd
    }
    const edgeIdx = routableEdges.length
    const [ax, ay] = nodeCoordsMetric[aIdx]
    const [bx, by] = nodeCoordsMetric[bIdx]
    routableEdges.push({
      edgeIdx,
      aIdx,
      bIdx,
      ax,
      ay,
      bx,
      by,
      roadName: e.name || '',
      highway: e.highway || '',
      secBySc,
      ttiBySc,
      speedBySc,
    })
    reverseAdj[bIdx].push(edgeIdx)

    // 按无向节点对聚合同一物理路段上的全部有向边（双向路 2 条、单行道 1 条），按 AABB 入桶防超长路段漏吸
    const pairKey = aIdx < bIdx ? `${aIdx}|${bIdx}` : `${bIdx}|${aIdx}`
    let seg = segmentsByPair.get(pairKey)
    if (!seg) {
      const minX = Math.min(ax, bx)
      const maxX = Math.max(ax, bx)
      const minY = Math.min(ay, by)
      const maxY = Math.max(ay, by)
      seg = { aIdx, bIdx, ax, ay, bx, by, minX, maxX, minY, maxY, edgeIndices: [] }
      segmentsByPair.set(pairKey, seg)
      segGrid.insertBox(minX, minY, maxX, maxY, seg)
    }
    seg.edgeIndices.push(edgeIdx)
  }

  const stationAnnotations = {}
  const capabilityCountsByScenario = Object.fromEntries(SCENARIO_DEFINITIONS.map(sc => [sc.key, {}]))
  for (const stFeat of stationsGeoJSON.features || []) {
    const sp = stFeat.properties || {}
    const stId = String(sp.id || sp.source_id)
    const coords = stFeat.geometry?.coordinates
    if (!coords) continue
    const [sx, sy] = proj.toMeters(coords)
    const hits = segGrid.queryBoxRadius(sx, sy, 350)
    let bestEdge = null
    let bestDist = Infinity
    for (const h of hits) {
      const seg = h.item
      const dx = seg.bx - seg.ax
      const dy = seg.by - seg.ay
      const lenSq = dx * dx + dy * dy
      const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((sx - seg.ax) * dx + (sy - seg.ay) * dy) / lenSq)) : 0
      const d = Math.hypot(sx - (seg.ax + t * dx), sy - (seg.ay + t * dy))
      if (d <= 350 && d < bestDist) {
        bestDist = d
        bestEdge = routableEdges[seg.edgeIndices[0]]
      }
    }

    const byScenario = {}
    for (const sc of SCENARIO_DEFINITIONS) {
      const tti = bestEdge ? roundTo(bestEdge.ttiBySc[sc.key], 2) : null
      const ttiMeta = tti !== null ? classifyAmapTti(tti) : { key: 'unknown', label: '未知' }
      const speedKmh = bestEdge ? roundTo(bestEdge.speedBySc[sc.key], 1) : null
      const inService = isStationOpenAtPeriod(sp, sc.timePeriod)
      const reachableKm = inService && speedKmh !== null ? roundTo((speedKmh / 6) * 1.2, 1) : 0
      const cap = classifyStationServiceCapability({
        insideBoundary: sp.inside_boundary !== false,
        publicAccess: inService ? true : (sp.public_access === false ? false : null),
        effectiveGuns: sp.gun_count,
        installedPowerKw: sp.installed_power_kw,
        nearbyAvgTti: tti,
        nearbyStatusKey: ttiMeta.key,
        reachable10MinRoadKm: reachableKm,
        peakShrinkPct: null,
      })
      capabilityCountsByScenario[sc.key][cap.tierKey] = (capabilityCountsByScenario[sc.key][cap.tierKey] || 0) + 1
      byScenario[sc.key] = {
        inService,
        nearbyAvgTti: tti,
        nearbyAvgSpeedKmh: speedKmh,
        nearbyStatusKey: ttiMeta.key,
        nearbyStatusLabel: ttiMeta.label,
        reachable10MinRoadKm: reachableKm,
        peakShrinkPct: null,
        serviceCapabilityTier: cap.tierKey,
        serviceCapabilityLabel: cap.tierLabel,
        serviceCapabilityTone: cap.tone,
        serviceCapabilitySummary: cap.summary || '',
      }
    }
    stationAnnotations[stId] = {
      stationId: stId,
      name: sp.name,
      snapStatus: bestEdge ? 'snapped' : 'unmatched',
      snapDistanceM: bestEdge ? Math.round(bestDist) : null,
      snappedRoadName: bestEdge?.roadName || null,
      snappedHighwayLabel: bestEdge?.highway || null,
      snappedGovTags: [],
      byScenario,
    }
  }

  // 与前端 serviceRoadNetwork.js::buildDistrictRoadCapabilitySummary 保持同结构汇总
  const districtSummaryByScenario = {}
  for (const sc of SCENARIO_DEFINITIONS) {
    let speedSum = 0
    let ttiSum = 0
    let validCount = 0
    const statusCounts = { smooth: 0, slow: 0, congested: 0, severe: 0 }
    for (const feat of speedFeatures) {
      const scVal = feat?.properties?.scenarios?.[sc.key]
      if (!scVal || !Number.isFinite(scVal.speedKmh) || !Number.isFinite(scVal.tti)) continue
      speedSum += scVal.speedKmh
      ttiSum += scVal.tti
      validCount += 1
      if (Object.hasOwn(statusCounts, scVal.statusKey)) {
        statusCounts[scVal.statusKey] += 1
      }
    }
    districtSummaryByScenario[sc.key] = {
      label: sc.label,
      studyRoadCount: validCount,
      avgSpeedKmh: validCount > 0 ? roundTo(speedSum / validCount, 1) : null,
      avgTti: validCount > 0 ? roundTo(ttiSum / validCount, 2) : null,
      statusCounts,
      topBottlenecks: [],
      capabilityCounts: capabilityCountsByScenario[sc.key],
    }
  }

  return {
    roadSpeedsGeoJSON: {
      type: 'FeatureCollection',
      metadata: {
        generatedAt: new Date().toISOString(),
        roadCount: speedFeatures.length,
        crs: 'EPSG:4326',
      },
      features: speedFeatures,
    },
    stationRoadAnnotations: {
      metadata: {
        generatedAt: new Date().toISOString(),
        stationCount: Object.keys(stationAnnotations).length,
      },
      districtSummaryByScenario,
      stations: stationAnnotations,
    },
    graph: { proj, nodeCoordsMetric, routableEdges, reverseAdj, segGrid },
  }
}

function snapMetricToEdge(sx, sy, maxDistM, graph) {
  const hits = graph.segGrid.queryBoxRadius(sx, sy, maxDistM)
  let best = null
  let bestDist = maxDistM
  for (const h of hits) {
    const seg = h.item
    const dx = seg.bx - seg.ax
    const dy = seg.by - seg.ay
    const lenSq = dx * dx + dy * dy
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((sx - seg.ax) * dx + (sy - seg.ay) * dy) / lenSq)) : 0
    const px = seg.ax + t * dx
    const py = seg.ay + t * dy
    const d = Math.hypot(sx - px, sy - py)
    if (d <= bestDist) {
      bestDist = d
      best = { seg, fraction: t, distM: d }
    }
  }
  if (!best) return null
  // 保留该物理路段上的全部合法有向边分支（双向路含正反两条，单行道仅含顺行一条）
  const branches = best.seg.edgeIndices.map(edgeIdx => {
    const edge = graph.routableEdges[edgeIdx]
    const fraction = edge.aIdx === best.seg.aIdx ? best.fraction : 1 - best.fraction
    return { edgeIdx, edge, fraction }
  })
  return { distM: best.distM, branches }
}

function buildSmoothVoronoiScenarios({
  boundaryGeoJSON,
  stationsGeoJSON,
  graph,
  bbox,
  voronoiCellSizeM = 60,
  embedStationIsochrones = true,
}) {
  const polys = extractBoundaryPolygons(boundaryGeoJSON)
  const [minX, minY] = graph.proj.toMeters([bbox.minLng, bbox.minLat])
  const [maxX, maxY] = graph.proj.toMeters([bbox.maxLng, bbox.maxLat])
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)

  // 自适应栅格步长并限制总栅格上限，避免超大城市出现百万级采样数组导致 OOM
  let cellSizeM = Math.max(40, Math.round(Number(voronoiCellSizeM) || 60))
  const minSafeCell = Math.ceil(Math.sqrt((spanX * spanY) / MAX_VORONOI_SLOTS))
  if (cellSizeM < minSafeCell) {
    cellSizeM = minSafeCell
  }
  const cellAreaKm2 = (cellSizeM * cellSizeM) / 1_000_000
  const cols = Math.max(1, Math.ceil(spanX / cellSizeM))
  const rows = Math.max(1, Math.ceil(spanY / cellSizeM))
  const totalSlots = rows * cols

  const cornerToLngLat = (vx, vy) => {
    const [lng, lat] = graph.proj.fromMeters([minX + vx * cellSizeM, minY + vy * cellSizeM])
    return [roundTo(lng, 6), roundTo(lat, 6)]
  }

  const cells = []
  const snapSearchRadiusM = Math.max(400, cellSizeM * 2)
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cx = minX + (c + 0.5) * cellSizeM
      const cy = minY + (r + 0.5) * cellSizeM
      const wgs = graph.proj.fromMeters([cx, cy])
      if (!isInsideBoundary(wgs, polys)) continue
      const snap = snapMetricToEdge(cx, cy, snapSearchRadiusM, graph)
      cells.push({ row: r, col: c, gridIdx: r * cols + c, cx, cy, wgs, snap })
    }
  }

  const stationNodes = (stationsGeoJSON.features || []).map(feat => {
    const p = feat.properties || {}
    const coords = feat.geometry?.coordinates
    const [sx, sy] = graph.proj.toMeters(coords)
    return {
      id: String(p.id || p.source_id),
      name: String(p.name || ''),
      address: String(p.address || ''),
      lng: roundTo(coords[0], 6),
      lat: roundTo(coords[1], 6),
      props: p,
      coords,
      snap: snapMetricToEdge(sx, sy, 350, graph),
    }
  })

  const results = {}
  const accessWalkMps = 10 / 3.6
  const nodeCount = graph.nodeCoordsMetric.length

  for (const sc of SCENARIO_DEFINITIONS) {
    const available = stationNodes.filter(st => st.snap && isStationOpenAtPeriod(st.props, sc.timePeriod))
    const nearestSecGrid = new Float64Array(totalSlots).fill(Infinity)
    const nearestStationGrid = new Int32Array(totalSlots).fill(-1)

    // 1) 单次多源反向 Dijkstra：一次遍历算出全城全部道路节点到最近营业站的最短车程与归属站
    const multiDist = new Float64Array(nodeCount).fill(Infinity)
    const multiOwner = new Int32Array(nodeCount).fill(-1)
    const multiHeap = new MinHeap()
    const stationsByEdge = new Map()

    for (let stIdx = 0; stIdx < available.length; stIdx += 1) {
      const stSnap = available[stIdx].snap
      const stWalkSec = stSnap.distM / accessWalkMps
      for (const br of stSnap.branches) {
        const edgeSec = br.edge.secBySc[sc.key]
        // 仅允许沿有向边 aIdx -> bIdx 顺行 fraction 段抵达站点，绝不逆行单行道
        const baseCostA = stWalkSec + br.fraction * edgeSec
        if (baseCostA <= TRAVEL_LIMIT_SEC && baseCostA < multiDist[br.edge.aIdx]) {
          multiDist[br.edge.aIdx] = baseCostA
          multiOwner[br.edge.aIdx] = stIdx
          multiHeap.push(br.edge.aIdx, baseCostA)
        }
        // 若站点正好吸附在有向边终点 bIdx（fraction === 1），同步从 bIdx 起播避免交叉支路被迫绕行
        if (br.fraction >= 1 - 1e-6 && stWalkSec <= TRAVEL_LIMIT_SEC && stWalkSec < multiDist[br.edge.bIdx]) {
          multiDist[br.edge.bIdx] = stWalkSec
          multiOwner[br.edge.bIdx] = stIdx
          multiHeap.push(br.edge.bIdx, stWalkSec)
        }
        let list = stationsByEdge.get(br.edgeIdx)
        if (!list) {
          list = []
          stationsByEdge.set(br.edgeIdx, list)
        }
        list.push({ stIdx, fraction: br.fraction, walkSec: stWalkSec })
      }
    }

    while (multiHeap.size > 0) {
      const cur = multiHeap.pop()
      if (cur.cost > multiDist[cur.node]) continue
      const curOwner = multiOwner[cur.node]
      for (const edgeIdx of graph.reverseAdj[cur.node]) {
        const edge = graph.routableEdges[edgeIdx]
        const nextCost = cur.cost + edge.secBySc[sc.key]
        if (nextCost <= TRAVEL_LIMIT_SEC && nextCost < multiDist[edge.aIdx]) {
          multiDist[edge.aIdx] = nextCost
          multiOwner[edge.aIdx] = curOwner
          multiHeap.push(edge.aIdx, nextCost)
        }
      }
    }

    // 一次遍历把全城采样格直接分配到最近营业站
    for (let idx = 0; idx < cells.length; idx += 1) {
      const cell = cells[idx]
      if (!cell.snap) continue
      const cs = cell.snap
      const walkSec = cs.distM / accessWalkMps

      let bestSec = Infinity
      let bestOwner = -1

      for (const oBr of cs.branches) {
        const edgeSec = oBr.edge.secBySc[sc.key]
        // 从采样格出发沿有向边 aIdx -> bIdx 顺行剩余 (1 - fraction) 段到达终点 bIdx
        const viaB = multiDist[oBr.edge.bIdx] + (1 - oBr.fraction) * edgeSec + walkSec
        if (viaB < bestSec && multiOwner[oBr.edge.bIdx] >= 0) {
          bestSec = viaB
          bestOwner = multiOwner[oBr.edge.bIdx]
        }

        // 同有向边直达情形：仅当站点位于车辆顺行前方（fraction >= oBr.fraction）时可直达
        const sameEdgeStations = stationsByEdge.get(oBr.edgeIdx)
        if (sameEdgeStations) {
          for (const stEntry of sameEdgeStations) {
            if (stEntry.fraction < oBr.fraction) continue
            const directSec = (stEntry.fraction - oBr.fraction) * edgeSec + walkSec + stEntry.walkSec
            if (directSec < bestSec) {
              bestSec = directSec
              bestOwner = stEntry.stIdx
            }
          }
        }
      }

      if (bestSec <= TRAVEL_LIMIT_SEC && bestOwner >= 0) {
        nearestSecGrid[cell.gridIdx] = bestSec
        nearestStationGrid[cell.gridIdx] = bestOwner
      }
    }

    // 2) 仅在中小规模研究区嵌入单站可重叠等时圈；大城市（>300 站）自动跳过整包嵌入以防文件膨胀
    const stationAreas = []
    if (embedStationIsochrones) {
      for (let stIdx = 0; stIdx < available.length; stIdx += 1) {
        const st = available[stIdx]
        const distNode = new Float64Array(nodeCount).fill(Infinity)
        const heap = new MinHeap()
        const stSnap = st.snap
        const stWalkSec = stSnap.distM / accessWalkMps
        const stBranchByEdgeIdx = new Map()
        for (const br of stSnap.branches) {
          const baseCostA = stWalkSec + br.fraction * br.edge.secBySc[sc.key]
          if (baseCostA <= TRAVEL_LIMIT_SEC && baseCostA < distNode[br.edge.aIdx]) {
            distNode[br.edge.aIdx] = baseCostA
            heap.push(br.edge.aIdx, baseCostA)
          }
          if (br.fraction >= 1 - 1e-6 && stWalkSec <= TRAVEL_LIMIT_SEC && stWalkSec < distNode[br.edge.bIdx]) {
            distNode[br.edge.bIdx] = stWalkSec
            heap.push(br.edge.bIdx, stWalkSec)
          }
          stBranchByEdgeIdx.set(br.edgeIdx, br)
        }

        while (heap.size > 0) {
          const cur = heap.pop()
          if (cur.cost > distNode[cur.node]) continue
          for (const edgeIdx of graph.reverseAdj[cur.node]) {
            const edge = graph.routableEdges[edgeIdx]
            const nextCost = cur.cost + edge.secBySc[sc.key]
            if (nextCost <= TRAVEL_LIMIT_SEC && nextCost < distNode[edge.aIdx]) {
              distNode[edge.aIdx] = nextCost
              heap.push(edge.aIdx, nextCost)
            }
          }
        }

        const scalarField = new Float64Array(totalSlots).fill(TRAVEL_LIMIT_SEC + 180)
        let reachableCount = 0
        for (let idx = 0; idx < cells.length; idx += 1) {
          const cell = cells[idx]
          if (!cell.snap) continue
          const cs = cell.snap
          const cellWalkSec = cs.distM / accessWalkMps
          let sec = Infinity
          for (const oBr of cs.branches) {
            const edgeSec = oBr.edge.secBySc[sc.key]
            const viaB = distNode[oBr.edge.bIdx] + (1 - oBr.fraction) * edgeSec + cellWalkSec
            if (viaB < sec) sec = viaB
            const sameStBr = stBranchByEdgeIdx.get(oBr.edgeIdx)
            if (sameStBr && sameStBr.fraction >= oBr.fraction) {
              const directSec = (sameStBr.fraction - oBr.fraction) * edgeSec + cellWalkSec + stWalkSec
              if (directSec < sec) sec = directSec
            }
          }
          if (sec <= TRAVEL_LIMIT_SEC) {
            scalarField[cell.gridIdx] = sec
            reachableCount += 1
          }
        }

        const isoGeom = buildSmoothIsochroneGeometry(
          scalarField,
          cols,
          rows,
          TRAVEL_LIMIT_SEC,
          cornerToLngLat,
          {
            outsideFallback: TRAVEL_LIMIT_SEC + 180,
            smoothIterations: 3,
            epsilon: 0.45,
            minRingArea: 0.08,
          },
        )
        if (isoGeom) {
          stationAreas.push({
            type: 'Feature',
            id: st.id,
            geometry: isoGeom,
            properties: {
              stationId: st.id,
              stationName: st.name,
              address: st.address,
              reachableAreaKm2: roundTo(reachableCount * cellAreaKm2, 2),
              color: pickVoronoiColor(stIdx),
            },
          })
        }
      }
    }

    // 保护各营业充电站自身主格不被 4 邻域平滑或碎块清理误抹
    const protectedIndices = new Set()
    for (let stIdx = 0; stIdx < available.length; stIdx += 1) {
      const [sx, sy] = graph.proj.toMeters(available[stIdx].coords)
      const scCol = Math.floor((sx - minX) / cellSizeM)
      const scRow = Math.floor((sy - minY) / cellSizeM)
      if (scCol >= 0 && scCol < cols && scRow >= 0 && scRow < rows) {
        const gIdx = scRow * cols + scCol
        if (nearestStationGrid[gIdx] === stIdx) {
          protectedIndices.add(gIdx)
        }
      }
    }

    cleanLabelSpeckles(nearestStationGrid, cols, rows, protectedIndices, 6)
    const voronoiGeomsByIdx = buildSmoothPartitionGeometries(
      nearestStationGrid,
      cols,
      rows,
      cornerToLngLat,
      {
        smoothIterations: 4,
        internalEpsilon: 0.65,
        outerEpsilon: 0.4,
        minRingArea: 0.1,
      },
    )

    const cellCountByIdx = new Map()
    let coveredCells = 0
    for (let idx = 0; idx < cells.length; idx += 1) {
      const ownerIdx = nearestStationGrid[cells[idx].gridIdx]
      if (ownerIdx < 0) continue
      coveredCells += 1
      cellCountByIdx.set(ownerIdx, (cellCountByIdx.get(ownerIdx) || 0) + 1)
    }

    const voronoiFeatures = []
    for (const [ownerIdx, geom] of voronoiGeomsByIdx.entries()) {
      const st = available[ownerIdx]
      const cnt = cellCountByIdx.get(ownerIdx) || 0
      if (!st || cnt === 0) continue
      voronoiFeatures.push({
        type: 'Feature',
        id: st.id,
        geometry: geom,
        properties: {
          stationId: st.id,
          stationName: st.name,
          address: st.address,
          stationLng: st.lng,
          stationLat: st.lat,
          cellCount: cnt,
          areaKm2: roundTo(cnt * cellAreaKm2, 2),
          color: pickVoronoiColor(ownerIdx),
          fillColor: pickVoronoiFillColor(ownerIdx),
        },
      })
    }

    const coveredAreaPct = cells.length > 0 ? roundTo((coveredCells / cells.length) * 100, 1) : 0
    results[sc.key] = {
      metadata: {
        version: 'S07_region_etl_v2',
        scenarioKey: sc.key,
        label: sc.label,
        crs: 'EPSG:4326',
        cellSizeM,
        stationIsochronesMode: embedStationIsochrones ? 'embedded' : 'on_demand',
        travelTimeLimitMin: 10,
        queueTimeIncluded: false,
        availableStationCount: available.length,
        voronoiRegionCount: voronoiFeatures.length,
        stationAreaCount: stationAreas.length,
        totalCellsInBoundary: cells.length,
        totalBoundaryAreaKm2: roundTo(cells.length * cellAreaKm2, 2),
        coveredCells10Min: coveredCells,
        coveredAreaKm2: roundTo(coveredCells * cellAreaKm2, 2),
        coveredAreaPct,
      },
      voronoi: { type: 'FeatureCollection', features: voronoiFeatures },
      stationServiceAreas: { type: 'FeatureCollection', features: stationAreas },
      overlapBands: { type: 'FeatureCollection', features: [] },
    }
  }

  return results
}

// ----------------- 主导出入口：一键执行全部研究区资产构建 -----------------

export function runRegionImportPipeline({
  regionId,
  regionName,
  city = '',
  district = '',
  evTotalVehicles = 3200,
  isSimulated = true,
  description = '',
  economics = null,
  scaleOverrides = {},
  assetRootDir,
  outputRelDir,
  boundaryGeoJSON,
  roadsGeoJSON,
  poisGeoJSON,
  stationsGeoJSON,
  buildingsGeoJSON = null,
  waterGeoJSON = null,
  sitingContextGeoJSON = null,
  substationsPointsGeoJSON = null,
  substationsPolygonsGeoJSON = null,
}) {
  const startMs = Date.now()
  const boundaryStats = estimateBoundaryGeometryStats(boundaryGeoJSON)
  const bbox = boundaryStats?.bbox || computeGeoJsonBBox(boundaryGeoJSON)
  if (!bbox) throw new Error('研究区边界 GeoJSON 坐标无效')

  const scaleProfile = recommendRegionScaleProfile({
    areaKm2: boundaryStats?.areaKm2 || 12,
    diagonalKm: boundaryStats?.diagonalKm || 5,
    stationCount: (stationsGeoJSON?.features || []).length,
    buildingCount: (buildingsGeoJSON?.features || []).length,
    overrides: scaleOverrides,
  })

  const centerWgs84 = [roundTo(bbox.centerLng, 5), roundTo(bbox.centerLat, 5)]
  const outDir = path.resolve(assetRootDir, outputRelDir)
  fs.mkdirSync(outDir, { recursive: true })

  // 1. 写入核心基础四件套与可选 3D/水系/红线/变电站辅助图层
  const { roadNetwork, roadsGeoJSON: normRoads } = buildRoadTopologyFromGeoJSON(roadsGeoJSON, centerWgs84)
  fs.writeFileSync(path.join(outDir, 'boundary.geojson'), JSON.stringify(boundaryGeoJSON), 'utf8')
  fs.writeFileSync(path.join(outDir, 'pois.geojson'), JSON.stringify(poisGeoJSON), 'utf8')
  fs.writeFileSync(path.join(outDir, 'stations.geojson'), JSON.stringify(stationsGeoJSON), 'utf8')
  fs.writeFileSync(path.join(outDir, 'stations_dedup.geojson'), JSON.stringify(stationsGeoJSON), 'utf8')
  fs.writeFileSync(path.join(outDir, 'road_network.json'), JSON.stringify(roadNetwork), 'utf8')
  if (buildingsGeoJSON) {
    fs.writeFileSync(path.join(outDir, 'buildings.geojson'), JSON.stringify(buildingsGeoJSON), 'utf8')
  }
  if (waterGeoJSON) {
    fs.writeFileSync(path.join(outDir, 'water.geojson'), JSON.stringify(waterGeoJSON), 'utf8')
  }
  if (sitingContextGeoJSON) {
    fs.writeFileSync(path.join(outDir, 'siting_context.geojson'), JSON.stringify(sitingContextGeoJSON), 'utf8')
  }
  if (substationsPointsGeoJSON) {
    fs.writeFileSync(path.join(outDir, 'substations_points.geojson'), JSON.stringify(substationsPointsGeoJSON), 'utf8')
  }
  if (substationsPolygonsGeoJSON) {
    fs.writeFileSync(path.join(outDir, 'substations_polygons.geojson'), JSON.stringify(substationsPolygonsGeoJSON), 'utf8')
  }

  // 2. 生成 S06 路网速度与站点服务能力标注
  const s06Result = buildScenarioSpeedRoadsAndAnnotations({
    roadsGeoJSON: normRoads,
    roadNetwork,
    poisGeoJSON,
    stationsGeoJSON,
    refCenter: centerWgs84,
  })
  fs.writeFileSync(
    path.join(outDir, 'roads_speed_scenarios.geojson'),
    JSON.stringify(s06Result.roadSpeedsGeoJSON),
    'utf8',
  )
  fs.writeFileSync(
    path.join(outDir, 'station_service_road_annotations.json'),
    JSON.stringify(s06Result.stationRoadAnnotations),
    'utf8',
  )

  // 3. 生成 S07 8 情景平滑路网泰森分区（多源反向 Dijkstra + 自适应步长）
  const voronoiScenarios = buildSmoothVoronoiScenarios({
    boundaryGeoJSON,
    stationsGeoJSON,
    graph: s06Result.graph,
    bbox,
    voronoiCellSizeM: scaleProfile.voronoiCellSizeM,
    embedStationIsochrones: scaleProfile.embedStationIsochrones,
  })
  for (const [scKey, payload] of Object.entries(voronoiScenarios)) {
    fs.writeFileSync(path.join(outDir, `service_voronoi_10min_${scKey}.json`), JSON.stringify(payload), 'utf8')
  }

  // 4. 注册至 regions.json（先写入元信息与自适应尺度，再供 site-selection-router.mjs 同步读取生成 L01）
  const regionEntry = {
    id: regionId,
    name: regionName,
    city,
    district,
    center_wgs84: centerWgs84,
    default_zoom: scaleProfile.defaultZoom,
    ev_total_vehicles: evTotalVehicles,
    is_simulated: isSimulated,
    scale_tier: scaleProfile.scaleTier,
    is_large_city: scaleProfile.isLargeCity,
    analysis_grid_side_m: scaleProfile.analysisGridSideM,
    voronoi_cell_m: scaleProfile.voronoiCellSizeM,
    building_count: (buildingsGeoJSON?.features || []).length,
    description: description || `${city}${district}${regionName}（标准多城市导入管线生成）`,
    ...(economics ? { economics } : {}),
    assets: {
      boundary: `${outputRelDir}/boundary.geojson`,
      pois: `${outputRelDir}/pois.geojson`,
      stations: `${outputRelDir}/stations.geojson`,
      stationsDedup: `${outputRelDir}/stations_dedup.geojson`,
      roadNetwork: `${outputRelDir}/road_network.json`,
      roadSpeeds: `${outputRelDir}/roads_speed_scenarios.geojson`,
      stationRoadAnnotations: `${outputRelDir}/station_service_road_annotations.json`,
      regionSummary: `${outputRelDir}/region_summary.json`,
      serviceVoronoiPattern: `${outputRelDir}/service_voronoi_10min_{scenario}.json`,
      siteSelectionPattern: `${outputRelDir}/site_selection_10min_{scenario}.json`,
      ...(buildingsGeoJSON ? { buildings3d: `${outputRelDir}/buildings.geojson`, city3dBuildings: `${outputRelDir}/buildings.geojson` } : {}),
      ...(waterGeoJSON ? { waterPolygons: `${outputRelDir}/water.geojson`, city3dWater: `${outputRelDir}/water.geojson` } : {}),
      ...(sitingContextGeoJSON ? { sitingContext: `${outputRelDir}/siting_context.geojson` } : {}),
      ...(substationsPointsGeoJSON ? { substationsPoints: `${outputRelDir}/substations_points.geojson` } : {}),
      ...(substationsPolygonsGeoJSON ? { substationsPolygons: `${outputRelDir}/substations_polygons.geojson` } : {}),
      city3dRoads: `${outputRelDir}/roads_speed_scenarios.geojson`,
      city3dBoundary: `${outputRelDir}/boundary.geojson`,
    },
  }
  upsertRegionInManifest(assetRootDir, regionEntry)

  // 5. 基于已注册区域生成 L01 8 情景新增选址资产（多源反向 Dijkstra + 自适应候选数）
  const l01Summary = generateSiteSelectionForRegion({
    regionId,
    regionName,
    outDir,
    assetRootDir,
    scaleProfile,
  })

  // 6. 生成轻量 region_summary.json，供 /api/regions/compare 毫秒直读，避免大城市现场重算
  const scenariosSummary = {}
  for (const sc of SCENARIO_DEFINITIONS) {
    const vMeta = voronoiScenarios[sc.key]?.metadata || {}
    const lMeta = l01Summary.scenarioStats?.[sc.key] || {}
    scenariosSummary[sc.key] = {
      voronoi_area_coverage_pct: vMeta.coveredAreaPct ?? null,
      blind_grid_count: lMeta.blindGridCount ?? null,
      candidate_count: lMeta.candidateCount ?? null,
      demand_coverage_baseline_pct: lMeta.baselineGridCoveragePct ?? null,
      demand_coverage_after_2_pct: lMeta.afterTwoGridCoveragePct ?? null,
      two_station_gain_pct: lMeta.twoStationGainPct ?? null,
      recommended_2_sites: lMeta.recommended2Sites || [],
    }
  }
  const regionSummaryPayload = {
    version: '1.0',
    generated_at: new Date().toISOString(),
    region_id: regionId,
    scale_tier: scaleProfile.scaleTier,
    is_large_city: scaleProfile.isLargeCity,
    analysis_grid_side_m: scaleProfile.analysisGridSideM,
    area_km2: voronoiScenarios.weekday_morning?.metadata?.totalBoundaryAreaKm2 ?? boundaryStats?.areaKm2 ?? null,
    grid_count: l01Summary.gridCount,
    poi_count: (poisGeoJSON.features || []).length,
    station_count: (stationsGeoJSON.features || []).length,
    road_count: normRoads.features.length,
    building_count: (buildingsGeoJSON?.features || []).length,
    scenarios: scenariosSummary,
  }
  fs.writeFileSync(path.join(outDir, 'region_summary.json'), `${JSON.stringify(regionSummaryPayload, null, 2)}\n`, 'utf8')

  return {
    regionId,
    centerWgs84,
    scaleProfile,
    areaKm2: regionSummaryPayload.area_km2,
    gridCount: l01Summary.gridCount,
    poiCount: (poisGeoJSON.features || []).length,
    stationCount: (stationsGeoJSON.features || []).length,
    roadCount: normRoads.features.length,
    buildingCount: (buildingsGeoJSON?.features || []).length,
    waterCount: (waterGeoJSON?.features || []).length,
    voronoiMorningCoveragePct: voronoiScenarios.weekday_morning?.metadata?.coveredAreaPct ?? null,
    l01MorningBaselineCovered: l01Summary.morningCoveredCount,
    l01MorningCandidateCount: l01Summary.candidateCount,
    elapsedMs: Date.now() - startMs,
  }
}

export function upsertRegionInManifest(assetRootDir, regionEntry) {
  const manifestPath = path.resolve(assetRootDir, REGIONS_MANIFEST_REL_PATH)
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true })
  let manifest = { version: '1.0', default_region: DEFAULT_REGION_ID, regions: {} }
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (parsed && typeof parsed === 'object') manifest = parsed
    } catch {
      // ignore corrupted file
    }
  }
  if (!manifest.regions || typeof manifest.regions !== 'object') manifest.regions = {}
  manifest.regions[regionEntry.id] = regionEntry
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

function solveQuickTwoStationSummary(
  hexItems,
  gridBaselines,
  candidates,
  candidateTravelMinutes,
  demandByGridId = null,
) {
  const totalGrids = hexItems.length
  if (totalGrids === 0) {
    return { baselineGridCoveragePct: null, afterTwoGridCoveragePct: null, twoStationGainPct: null, recommended2Sites: [] }
  }

  // 与 backend/routers/data.py 和 backend/ai.py 保持一致的需求加权覆盖口径（盲区总需求为 0 时回退等权网格数）
  const hasDemandMap = demandByGridId && typeof demandByGridId === 'object'
  let rawTotalDemand = 0
  let rawBlindDemand = 0
  let hasAnyBlind = false
  for (const h of hexItems) {
    const val = hasDemandMap ? Number(demandByGridId[h.gridId]) : NaN
    const d = Number.isFinite(val) && val >= 0 ? val : 0
    rawTotalDemand += d
    if (!gridBaselines[h.gridId]?.baselineCovered) {
      hasAnyBlind = true
      rawBlindDemand += d
    }
  }
  const useDemandWeight = hasDemandMap && rawTotalDemand > 1e-6 && (!hasAnyBlind || rawBlindDemand > 1e-6)

  const weightByGridId = new Map()
  let totalWeight = 0
  const covered = new Set()
  let baselineWeight = 0
  for (const h of hexItems) {
    const raw = hasDemandMap ? Number(demandByGridId[h.gridId]) : 0
    const w = useDemandWeight ? (Number.isFinite(raw) && raw >= 0 ? raw : 0) : 1
    weightByGridId.set(h.gridId, w)
    totalWeight += w
    if (gridBaselines[h.gridId]?.baselineCovered) {
      covered.add(h.gridId)
      baselineWeight += w
    }
  }

  let currentCoveredWeight = baselineWeight
  const selectedNames = []
  const usedIds = new Set()

  for (let round = 0; round < 2; round += 1) {
    let bestCand = null
    let bestGain = 0
    let bestNewIds = []
    for (const cand of candidates) {
      if (usedIds.has(cand.id)) continue
      const minsMap = candidateTravelMinutes[cand.id] || {}
      const newlyCovered = []
      let gain = 0
      for (const [gid, mins] of Object.entries(minsMap)) {
        if (mins <= FIXED_TRAVEL_LIMIT_MIN && !covered.has(gid) && weightByGridId.has(gid)) {
          newlyCovered.push(gid)
          gain += weightByGridId.get(gid) || 0
        }
      }
      if (gain > bestGain + 1e-9) {
        bestGain = gain
        bestCand = cand
        bestNewIds = newlyCovered
      }
    }
    if (!bestCand || bestGain <= 1e-9) break
    usedIds.add(bestCand.id)
    selectedNames.push(bestCand.shortName || bestCand.name || bestCand.id)
    for (const gid of bestNewIds) covered.add(gid)
    currentCoveredWeight += bestGain
  }

  const baseRate = totalWeight > 0 ? baselineWeight / totalWeight : 0
  const afterRate = totalWeight > 0 ? currentCoveredWeight / totalWeight : 0
  return {
    baselineGridCoveragePct: roundTo(baseRate * 100, 1),
    afterTwoGridCoveragePct: roundTo(afterRate * 100, 1),
    // 基于未舍入覆盖率差值舍入，避免二次舍入误差
    twoStationGainPct: roundTo((afterRate - baseRate) * 100, 1),
    recommended2Sites: selectedNames,
  }
}

function generateSiteSelectionForRegion({ regionId, regionName, outDir, assetRootDir, scaleProfile }) {
  const prevEnv = process.env.CHARGELINK_ASSET_ROOT
  process.env.CHARGELINK_ASSET_ROOT = assetRootDir
  clearSiteSelectionRouterCache()
  try {
    const router = getSiteSelectionRouter(regionId)
    const analysisGridSideM = scaleProfile?.analysisGridSideM || router.regionContext?.analysisGridSideM || HEX_SIDE_DEFAULT_M
    const maxCandidates = Math.max(4, Number(scaleProfile?.maxCandidates) || 10)
    const ctx = createRegionRouterContext({
      regionId,
      regionName,
      boundaryGeoJSON: router.boundaryGeoJSON,
      coreWgs84: router.regionContext?.coreWgs84,
      analysisGridSideM,
    })
    setActiveRegionRouterContext(ctx)

    const zones = ctx.zones.map(def => {
      const zoneGrids = router.hexItems.filter(h => h.zoneId === def.id)
      const zoneGridIds = zoneGrids.map(g => g.gridId)
      const sumLng = zoneGrids.reduce((acc, g) => acc + g.centerWgs84[0], 0)
      const sumLat = zoneGrids.reduce((acc, g) => acc + g.centerWgs84[1], 0)
      return {
        ...def,
        gridIds: zoneGridIds,
        gridCount: zoneGridIds.length,
        centerWgs84: [
          roundTo(sumLng / Math.max(1, zoneGrids.length), 6),
          roundTo(sumLat / Math.max(1, zoneGrids.length), 6),
        ],
        candidateIds: [],
      }
    }).filter(z => z.gridCount > 0)

    // 从普通道路可吸附网格中按片区均衡挑选代表性候选点（互距 >= 420m，大城市自动扩容上限）
    const pickedCandidates = []
    const usedCoords = []
    const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']
    const perZoneQuota = Math.max(2, Math.ceil(maxCandidates / Math.max(1, zones.length)))
    const minCandidateSpacingM = analysisGridSideM >= 1000 ? 800 : 420

    // 预建既有站空间网格，避免大城市排序时 O(网格 × 站点) 双层遍历
    const stationSpatial = new SpatialGrid(Math.max(1000, analysisGridSideM * 2))
    const stationMetrics = router.availableBaseStations.map(st => {
      const [sx, sy] = toMeters(st.coordsWgs84)
      stationSpatial.insertPoint(sx, sy, st)
      return { st, sx, sy }
    })

    function nearestExistingStationDistM(coordsWgs84) {
      if (stationMetrics.length === 0) return Infinity
      const [gx, gy] = toMeters(coordsWgs84)
      for (const radius of [1500, 4000, 12000]) {
        const hits = stationSpatial.queryRadius(gx, gy, radius)
        if (hits.length > 0) {
          let best = Infinity
          for (const h of hits) {
            const d = Math.hypot(h.x - gx, h.y - gy)
            if (d < best) best = d
          }
          return best
        }
      }
      let best = Infinity
      for (const item of stationMetrics) {
        const d = Math.hypot(item.sx - gx, item.sy - gy)
        if (d < best) best = d
      }
      return best
    }

    for (const z of zones) {
      const zoneGrids = router.hexItems.filter(h => h.zoneId === z.id)
      const distByGridId = new Map(zoneGrids.map(g => [g.gridId, nearestExistingStationDistM(g.centerWgs84)]))
      const sortedGrids = [...zoneGrids].sort((a, b) => (
        (distByGridId.get(b.gridId) ?? 0) - (distByGridId.get(a.gridId) ?? 0) || a.gridId.localeCompare(b.gridId)
      ))

      let addedInZone = 0
      for (const h of sortedGrids) {
        if (addedInZone >= perZoneQuota || pickedCandidates.length >= maxCandidates) break
        const [mx, my] = toMeters(h.centerWgs84)
        const snap = snapMetricPoint(mx, my, HEX_EXTENDED_SNAP_MAX_M, router.segGrid, router.routableEdges, {
          excludeMotorway: true,
        })
        if (!snap) continue
        const coords = [roundTo(snap.projectedWgs84[0], 6), roundTo(snap.projectedWgs84[1], 6)]
        const tooCloseExisting = nearestExistingStationDistM(coords) < MIN_EXISTING_STATION_CLEARANCE_M
        const tooCloseCand = usedCoords.some(c => metricDistance(coords, c) < minCandidateSpacingM)
        if (tooCloseExisting || tooCloseCand) continue

        const [cx, cy] = toMeters(coords)
        const candSnap = snapMetricPoint(cx, cy, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
          excludeMotorway: true,
        })
        if (!candSnap) continue

        const idx = pickedCandidates.length
        const tag = idx < LETTERS.length ? LETTERS[idx] : `C${idx + 1}`
        const code = `${z.code}·${tag}`
        const roadName = candSnap.roadName ? `${candSnap.roadName}沿线` : `${h.gridId} 道路节点`
        const cid = `${regionId}_cand_${idx + 1}`
        pickedCandidates.push({
          id: cid,
          code,
          name: `${roadName}（拟选址点）`,
          shortName: `${roadName} ${code}`,
          address: `${z.name} · 网格 ${h.gridId}`,
          coordinates: coords,
          gridId: h.gridId,
          zoneId: z.id,
          sourceType: 'road_node_demo',
          sourceLabel: '道路接入候选（示范情景）',
          feasible: true,
          checklist: { parking: 'pending', land: 'pending', roadAccess: 'pending', power: 'pending' },
          snap: candSnap,
        })
        usedCoords.push(coords)
        z.candidateIds.push(cid)
        addedInZone += 1
      }
    }

    // 预建六边形 POI 空间索引，供 region_summary.json 按与后端/前端完全一致的 S04 需求指数加权核算覆盖率
    const hexGridForDemand = generateWeiduHexGrid(router.boundaryGeoJSON, analysisGridSideM, { allowLargeScale: true })
    const hexDemandSpatialIndex = spatialIndexPointsToHexGrid(hexGridForDemand, router.poisGeoJSON, null)

    let morningCoveredCount = 0
    const scenarioStats = {}
    for (const sc of SCENARIO_DEFINITIONS) {
      const available = router.availableBaseStations.filter(st => st.snap && isStationAvailableAtScenario(st.props, sc.timePeriod))
      const gridBaselines = {}

      // 单次多源反向 Dijkstra 一次性求解全城所有网格的既有覆盖最短耗时与最近营业站（按入射边保留首段禁转合法性）
      const { nodeCosts, nodeOwnerIdx, edgeCosts, edgeOwnerIdx } = runMultiSourceReverseNodeCosts(
        available.map(st => st.snap),
        router,
        sc.key,
        MAX_EXPLORE_SEC,
      )
      const stationsByEdgeIdx = new Map()
      for (let stIdx = 0; stIdx < available.length; stIdx += 1) {
        for (const br of available[stIdx].snap.branches) {
          let list = stationsByEdgeIdx.get(br.edgeIdx)
          if (!list) {
            list = []
            stationsByEdgeIdx.set(br.edgeIdx, list)
          }
          list.push({ stIdx, br, snap: available[stIdx].snap })
        }
      }

      let coveredCount = 0
      for (const h of router.hexItems) {
        let bestSec = Infinity
        let bestStation = null
        if (h.extendedSnap) {
          for (const oBr of h.extendedSnap.branches) {
            const edge = router.routableEdges[oBr.edgeIdx]
            const edgeTime = edge.secondsByScenario[sc.key]
            const bCost = edgeCosts ? edgeCosts[oBr.edgeIdx] : nodeCosts[edge.bIdx]
            const bOwner = edgeOwnerIdx ? edgeOwnerIdx[oBr.edgeIdx] : nodeOwnerIdx[edge.bIdx]
            if (Number.isFinite(bCost) && bOwner >= 0) {
              const total = bCost + (1 - oBr.fraction) * edgeTime + h.extendedSnap.connectorSeconds
              if (total < bestSec) {
                bestSec = total
                bestStation = available[bOwner]
              }
            }
            const sameEdgeHits = stationsByEdgeIdx.get(oBr.edgeIdx)
            if (sameEdgeHits) {
              for (const item of sameEdgeHits) {
                if (item.br.fraction >= oBr.fraction) {
                  const directSec = (item.br.fraction - oBr.fraction) * edgeTime
                    + h.extendedSnap.connectorSeconds
                    + item.snap.connectorSeconds
                  if (directSec < bestSec) {
                    bestSec = directSec
                    bestStation = available[item.stIdx]
                  }
                }
              }
            }
          }
        }

        const hasValidSec = Number.isFinite(bestSec) && bestSec <= MAX_EXPLORE_SEC
        const covered = h.isStrictSnapped && hasValidSec && bestSec <= TRAVEL_LIMIT_SEC
        if (covered) coveredCount += 1
        const routeStatus = !hasValidSec
          ? 'unreachable'
          : (h.isStrictSnapped ? 'ok' : 'distant_snap')
        gridBaselines[h.gridId] = {
          gridId: h.gridId,
          zoneId: h.zoneId,
          baselineCovered: covered,
          baselineMinutes: hasValidSec ? roundTo(bestSec / 60, 2) : null,
          routeStatus,
          nearestStationId: hasValidSec && bestStation ? bestStation.id : null,
          nearestStationName: hasValidSec && bestStation ? bestStation.name : null,
        }
      }
      if (sc.key === 'weekday_morning') morningCoveredCount = coveredCount

      const candidateTravelMinutes = {}
      for (const cand of pickedCandidates) {
        const nodeCostsCand = runReverseNodeCosts(cand.snap, router, sc.key, MAX_EXPLORE_SEC)
        const minsMap = {}
        if (nodeCostsCand) {
          for (const h of router.hexItems) {
            if (!h.extendedSnap) continue
            const sec = computeTravelSecondsFromSnap(h.extendedSnap, cand.snap, nodeCostsCand, router.routableEdges, sc.key)
            if (sec <= MAX_EXPLORE_SEC) minsMap[h.gridId] = roundTo(sec / 60, 2)
          }
        }
        candidateTravelMinutes[cand.id] = minsMap
      }

      const serializableCands = pickedCandidates.map(({ snap, ...rest }) => rest)
      const serializableZones = zones.map(z => ({
        ...z,
        baselineCoveredGridCount: z.gridIds.filter(id => gridBaselines[id]?.baselineCovered).length,
        baselineBlindGridCount: z.gridIds.filter(id => !gridBaselines[id]?.baselineCovered).length,
      }))

      const demandSnap = buildGridDemandSnapshot(hexDemandSpatialIndex, sc.dayType, sc.timePeriod)
      const demandByGridId = {}
      // buildGridDemandSnapshot 返回的 detailsByGridId 为 Map，同时兼容普通对象，避免 Object.entries(Map) 恒空
      const detailsEntries = demandSnap?.detailsByGridId instanceof Map
        ? demandSnap.detailsByGridId.entries()
        : Object.entries(demandSnap?.detailsByGridId || {})
      for (const [gid, detail] of detailsEntries) {
        if (typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)) {
          demandByGridId[gid] = detail.demandIndex
        }
      }
      const twoSta = solveQuickTwoStationSummary(
        router.hexItems,
        gridBaselines,
        serializableCands,
        candidateTravelMinutes,
        demandByGridId,
      )
      scenarioStats[sc.key] = {
        blindGridCount: router.hexItems.length - coveredCount,
        candidateCount: serializableCands.length,
        ...twoSta,
      }

      const payload = {
        metadata: {
          version: `${L01_SITE_SELECTION_VERSION}_${regionId}`,
          generatedAt: new Date().toISOString(),
          scenarioKey: sc.key,
          scenarioLabel: sc.label,
          dayType: sc.dayType,
          timePeriod: sc.timePeriod,
          travelLimitMinutes: FIXED_TRAVEL_LIMIT_MIN,
          hexSideLengthM: analysisGridSideM,
          totalGridCount: router.hexItems.length,
          zoneCount: serializableZones.length,
          availableStationCount: available.length,
          baselineCoveredGridCount: coveredCount,
          baselineBlindGridCount: router.hexItems.length - coveredCount,
          selectedCandidateCount: serializableCands.length,
          crs: 'EPSG:4326',
        },
        zones: serializableZones,
        candidates: serializableCands,
        gridBaselines,
        candidateTravelMinutes,
      }
      fs.writeFileSync(path.join(outDir, `site_selection_10min_${sc.key}.json`), JSON.stringify(payload), 'utf8')
    }

    return {
      gridCount: router.hexItems.length,
      morningCoveredCount,
      candidateCount: pickedCandidates.length,
      scenarioStats,
    }
  } finally {
    if (prevEnv === undefined) delete process.env.CHARGELINK_ASSET_ROOT
    else process.env.CHARGELINK_ASSET_ROOT = prevEnv
  }
}
