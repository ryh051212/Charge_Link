import fs from 'node:fs'
import path from 'node:path'
import {
  ASSET_FILES,
  assetRoot,
  DEFAULT_REGION_ID,
  loadRegionsRegistry,
  resolveRegionAssetFile,
} from './source-paths.mjs'
import {
  computeFreeFlowSpeedKmh,
  roundTo,
  SCENARIO_DEFINITIONS,
} from './road-speed-model.mjs'
import { buildSmoothIsochroneGeometry } from './voronoi-grid.mjs'
import {
  computeHexPoiWeightedCentroid,
  generateWeiduHexGrid,
  HEX_SIDE_DEFAULT_M,
  pointInPolygonRings,
} from '../../frontend/src/features/map/models/hexGrid.js'
import { PUBLIC_CHARGING_FACTOR } from '../../frontend/src/features/map/models/gridDemand.js'

// 魏都区「新增选址」共享有向路网路由与实时可建性判别引擎：
// 1. 统一定义魏都区 5 个互斥、全覆盖（182 格）的内部地理片区划分标准；
// 2. 构建并缓存 S06 8 情景有向路网（尊重单行与禁转约束，固定 10 分钟覆盖阈值 / 30 分钟探索上限）；
// 3. 供离线脚本（build-site-selection-scenarios.mjs）与 Vite 实时点选接口（/api/site-selection/evaluate-point）共用，
//    保证手动点击选址与预设候选使用 100% 相同的道路耗时和可建性判别标准。

export const L01_SITE_SELECTION_VERSION = 'L01_site_selection_10min_20261204_v3'
export const FIXED_TRAVEL_LIMIT_MIN = 10
export const TRAVEL_LIMIT_SEC = FIXED_TRAVEL_LIMIT_MIN * 60
export const MAX_EXPLORE_SEC = 1800

const EARTH_RADIUS_M = 6371008.8
const DEFAULT_REF_LNG = 113.82
const DEFAULT_REF_LAT = 34.03
const DEFAULT_METERS_PER_DEG_LAT = (Math.PI * EARTH_RADIUS_M) / 180
const DEFAULT_METERS_PER_DEG_LNG = DEFAULT_METERS_PER_DEG_LAT * Math.cos((DEFAULT_REF_LAT * Math.PI) / 180)

export const STATION_SNAP_MAX_M = 300
export const CANDIDATE_SNAP_MAX_M = 350
export const HEX_STRICT_SNAP_MAX_M = 450
export const HEX_EXTENDED_SNAP_MAX_M = 1200
// 接入速度按小区/支路出车 15 km/h 标定（封顶 90s），替代此前偏失真的 10 km/h；仅作情景估算非实测遥测
export const ACCESS_CONNECTOR_SPEED_MPS = 15 / 3.6
export const MAX_CONNECTOR_SECONDS = 90
export const MIN_EXISTING_STATION_CLEARANCE_M = 150
export const DEFAULT_STATION_CLEARANCE_M = 200
export const MAX_STATION_CLEARANCE_M = 500
export const NEARBY_PARKING_MATCH_M = 180
export const DEFAULT_SEARCH_RADIUS_M = 1000
export const MIN_SEARCH_RADIUS_M = 250
export const MAX_SEARCH_RADIUS_M = 2500
export const BUILDABLE_ROAD_CORRIDOR_M = 240
export const MIN_ROAD_CORRIDOR_M = 45
export const MAX_ROAD_CORRIDOR_M = 350
const MOTORWAY_SETBACK_M = 75
const BASE_BUILDING_SETBACK_M = 8
const WATER_SETBACK_M = 6
const FUEL_STATION_SETBACK_M = 50
const RESTRICTED_LANDUSE_SETBACK_M = 10
const CONGESTED_ROAD_TTI_THRESHOLD = 1.9
const SCAN_CELL_STEP_M = 22
const WEIDU_CORE_WGS84 = [113.822, 34.034]
const RESTRICTED_LANDUSE_TYPES = new Set(['railway', 'military', 'cemetery', 'religious'])

// 站点建设等级预设（依据 S04 同时率 0.60 / 功率因数 0.90 估算配变容量与情景参考造价）
export const STATION_TIER_PRESETS = {
  micro: {
    key: 'micro',
    label: '微型便民站',
    defaultGunCount: 4,
    defaultGunPowerKw: 60,
    minAreaM2: 150,
    note: '适合社区支路、小型公共停车场补盲',
  },
  standard: {
    key: 'standard',
    label: '标准中型站',
    defaultGunCount: 10,
    defaultGunPowerKw: 120,
    minAreaM2: 380,
    note: '适合片区主次干道与公共停车场主力补强',
  },
  hub: {
    key: 'hub',
    label: '大型枢纽超充站',
    defaultGunCount: 20,
    defaultGunPowerKw: 240,
    minAreaM2: 800,
    note: '适合商圈、园区与干道枢纽大功率快充',
  },
}

const STANDARD_TRANSFORMER_KVA = [100, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000]

const ZONE_BASE_LAND_PRICE_PER_M2 = {
  zone_center: 3450,
  zone_east: 2950,
  zone_south: 2250,
  zone_north: 1950,
  zone_west: 1580,
}

const POI_CATEGORY_LABELS = {
  residential: '居住社区',
  work: '产业办公',
  commercial: '商服商圈',
  public: '公共文教',
  leisure: '休闲文旅',
}

export function normalizeStationConfig(raw = {}) {
  const tierKey = STATION_TIER_PRESETS[raw?.tier] ? raw.tier : 'standard'
  const preset = STATION_TIER_PRESETS[tierKey]
  const gunCount = Math.max(2, Math.min(32, Math.round(Number(raw?.gunCount) || preset.defaultGunCount)))
  const rawPower = Number(raw?.gunPowerKw) || preset.defaultGunPowerKw
  const allowedPowers = [60, 120, 180, 240]
  const gunPowerKw = allowedPowers.reduce((best, cur) => (
    Math.abs(cur - rawPower) < Math.abs(best - rawPower) ? cur : best
  ), preset.defaultGunPowerKw)

  const totalPowerKw = gunCount * gunPowerKw
  const rawKva = (totalPowerKw * 0.6) / 0.9
  const transformerKva = STANDARD_TRANSFORMER_KVA.find(v => v >= rawKva) || Math.ceil(rawKva / 500) * 500
  const requiredAreaM2 = Math.max(preset.minAreaM2, Math.round(gunCount * 32 + 40))
  const unitGunCostWan = gunPowerKw <= 60 ? 4.2 : (gunPowerKw <= 120 ? 7.2 : (gunPowerKw <= 180 ? 9.8 : 12.8))
  const equipmentCostWan = roundTo(gunCount * unitGunCostWan + transformerKva * 0.032, 1)

  return {
    tier: tierKey,
    tierLabel: preset.label,
    gunCount,
    gunPowerKw,
    totalPowerKw,
    transformerKva,
    requiredAreaM2,
    equipmentCostWan,
  }
}

export function estimateScenarioLandEconomics({
  coordsWgs84,
  zoneId,
  roadDistM = 80,
  hasParkingSupport = false,
  landUseContext = '综合用地',
  stationConfig = null,
}) {
  const cfg = normalizeStationConfig(stationConfig || {})
  const customZonePrices = activeRegionContext?.landPriceByZone
  const customPrice = customZonePrices && Number.isFinite(Number(customZonePrices[zoneId]))
    ? Number(customZonePrices[zoneId])
    : null
  const basePrice = customPrice ?? ZONE_BASE_LAND_PRICE_PER_M2[zoneId] ?? 2150
  const coreCoords = activeRegionContext.coreWgs84 || WEIDU_CORE_WGS84
  const distToCoreKm = Array.isArray(coordsWgs84) ? metricDistance(coordsWgs84, coreCoords) / 1000 : 3
  // 核心区越近地价越高，外围适度衰减（情景参考系数 0.86~1.12）
  const distFactor = Math.max(0.86, Math.min(1.12, 1.12 - distToCoreKm * 0.045))
  const roadFactor = roadDistM <= 65 ? 1.04 : (roadDistM <= 140 ? 1.0 : 0.94)
  const parkingFactor = hasParkingSupport ? 0.86 : 1.0
  const useFactor = landUseContext.includes('商服') ? 1.08 : (landUseContext.includes('城郊') ? 0.9 : 1.0)

  const estimatedLandPricePerM2 = Math.round((basePrice * distFactor * roadFactor * parkingFactor * useFactor) / 50) * 50
  const landPriceTier = estimatedLandPricePerM2 <= 2000
    ? '偏低'
    : (estimatedLandPricePerM2 <= 2750 ? '适中' : '偏高')

  // 按参考基准地价折算场地用地参考成本（公共停车场按等效租赁系数 0.35，新建地块按 0.65）
  const landShareFactor = hasParkingSupport ? 0.35 : 0.65
  const estimatedLandCostWan = roundTo((cfg.requiredAreaM2 * estimatedLandPricePerM2 * landShareFactor) / 10000, 1)
  const estimatedTotalCostWan = roundTo(cfg.equipmentCostWan + estimatedLandCostWan, 1)

  let costPerformanceLabel = '性价比适中'
  let costPerformanceScore = 72
  if (estimatedLandPricePerM2 <= 2150 || (hasParkingSupport && estimatedLandPricePerM2 <= 2650)) {
    costPerformanceLabel = '地价高性价比'
    costPerformanceScore = hasParkingSupport ? 92 : 86
  } else if (estimatedLandPricePerM2 >= 3100 && !hasParkingSupport) {
    costPerformanceLabel = '地价偏高'
    costPerformanceScore = 54
  }

  return {
    estimatedLandPricePerM2,
    landPriceTier,
    estimatedLandCostWan,
    estimatedTotalCostWan,
    costPerformanceLabel,
    costPerformanceScore,
    priceNote: '情景参考地价（非实测成交价）',
  }
}

function computeRingAreaM2(ringWgs84 = []) {
  if (!Array.isArray(ringWgs84) || ringWgs84.length < 3) return 0
  let sum = 0
  for (let i = 0; i < ringWgs84.length; i += 1) {
    const [x1, y1] = toMeters(ringWgs84[i])
    const [x2, y2] = toMeters(ringWgs84[(i + 1) % ringWgs84.length])
    sum += x1 * y2 - x2 * y1
  }
  return Math.abs(sum) / 2
}

function computePolygonRingsAreaM2(rings = []) {
  if (!Array.isArray(rings) || rings.length === 0) return 0
  let area = computeRingAreaM2(rings[0])
  for (let i = 1; i < rings.length; i += 1) {
    area -= computeRingAreaM2(rings[i])
  }
  return Math.max(0, Math.round(area))
}

function computeRingCentroidWgs84(ringWgs84 = []) {
  if (!Array.isArray(ringWgs84) || ringWgs84.length === 0) return null
  let sumLng = 0
  let sumLat = 0
  const n = ringWgs84.length > 1
    && ringWgs84[0][0] === ringWgs84[ringWgs84.length - 1][0]
    && ringWgs84[0][1] === ringWgs84[ringWgs84.length - 1][1]
    ? ringWgs84.length - 1
    : ringWgs84.length
  if (n <= 0) return null
  for (let i = 0; i < n; i += 1) {
    sumLng += ringWgs84[i][0]
    sumLat += ringWgs84[i][1]
  }
  return [roundTo(sumLng / n, 6), roundTo(sumLat / n, 6)]
}

const SCENARIO_CLOCK_HOURS = {
  early_morning: 2,
  morning: 9,
  afternoon: 15,
  night: 20,
}

// 许昌市魏都区 5 大内部地理片区标准（互斥、空间连通、全覆盖 182 格）
export const WEIDU_INTERNAL_ZONES = [
  {
    id: 'zone_north',
    code: '魏北片区',
    name: '魏北片区 · 三国湖 / 建安北',
    subtitle: '魏都区北部拓展带与三国湖周边区域（lat ≥ 34.058）',
    defaultBudget: 2,
    maxRecommendedBudget: 3,
    maxZoneCandidates: 4,
  },
  {
    id: 'zone_west',
    code: '西部片区',
    name: '西部片区 · 灞陵 / 西环',
    subtitle: '魏都区西部灞陵与西环通道片区（lng < 113.785）',
    defaultBudget: 2,
    maxRecommendedBudget: 3,
    maxZoneCandidates: 4,
  },
  {
    id: 'zone_south',
    code: '南部片区',
    name: '南部片区 · 南关 / 文峰',
    subtitle: '魏都区南部南关大街与文峰周边片区（lat < 34.012）',
    defaultBudget: 2,
    maxRecommendedBudget: 3,
    maxZoneCandidates: 4,
  },
  {
    id: 'zone_center',
    code: '中心老城',
    name: '中心老城 · 曹魏古城 / 七一路',
    subtitle: '魏都区核心老城商业与居住集聚片区',
    defaultBudget: 2,
    maxRecommendedBudget: 3,
    maxZoneCandidates: 3,
  },
  {
    id: 'zone_east',
    code: '东城片区',
    name: '东城片区 · 许昌学院 / 万达',
    subtitle: '魏都区东部高校、文教与万达商圈片区（lng ≥ 113.840）',
    defaultBudget: 2,
    maxRecommendedBudget: 3,
    maxZoneCandidates: 3,
  },
]

export function computeGeoJsonBBox(geojson) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity

  function visitCoords(node) {
    if (!Array.isArray(node) || node.length === 0) return
    if (typeof node[0] === 'number' && typeof node[1] === 'number') {
      const [lng, lat] = node
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        if (lng < minLng) minLng = lng
        if (lat < minLat) minLat = lat
        if (lng > maxLng) maxLng = lng
        if (lat > maxLat) maxLat = lat
      }
      return
    }
    for (const item of node) visitCoords(item)
  }

  function visitGeo(node) {
    if (!node) return
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      node.features.forEach(visitGeo)
    } else if (node.type === 'Feature') {
      visitGeo(node.geometry)
    } else if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      node.geometries.forEach(visitGeo)
    } else if (node.coordinates) {
      visitCoords(node.coordinates)
    }
  }

  visitGeo(geojson)
  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return null
  return {
    minLng,
    minLat,
    maxLng,
    maxLat,
    centerLng: (minLng + maxLng) / 2,
    centerLat: (minLat + maxLat) / 2,
  }
}

export function buildGenericRegionZones(regionName = '当前研究区') {
  const label = String(regionName || '当前研究区').trim()
  return [
    {
      id: 'zone_north',
      code: '北区',
      name: `${label} · 北部片区`,
      subtitle: `${label}北部外围拓展片区`,
      defaultBudget: 2,
      maxRecommendedBudget: 3,
      maxZoneCandidates: 4,
    },
    {
      id: 'zone_west',
      code: '西区',
      name: `${label} · 西部片区`,
      subtitle: `${label}西部连接通道片区`,
      defaultBudget: 2,
      maxRecommendedBudget: 3,
      maxZoneCandidates: 4,
    },
    {
      id: 'zone_south',
      code: '南区',
      name: `${label} · 南部片区`,
      subtitle: `${label}南部片区`,
      defaultBudget: 2,
      maxRecommendedBudget: 3,
      maxZoneCandidates: 4,
    },
    {
      id: 'zone_center',
      code: '中心区',
      name: `${label} · 核心片区`,
      subtitle: `${label}核心商业与居住集聚片区`,
      defaultBudget: 2,
      maxRecommendedBudget: 3,
      maxZoneCandidates: 3,
    },
    {
      id: 'zone_east',
      code: '东区',
      name: `${label} · 东部片区`,
      subtitle: `${label}东部片区`,
      defaultBudget: 2,
      maxRecommendedBudget: 3,
      maxZoneCandidates: 3,
    },
  ]
}

export function createRegionRouterContext({
  regionId = DEFAULT_REGION_ID,
  regionName = '魏都区',
  boundaryGeoJSON = null,
  coreWgs84 = null,
  economics = null,
  analysisGridSideM = HEX_SIDE_DEFAULT_M,
} = {}) {
  const safeId = String(regionId || DEFAULT_REGION_ID).trim() || DEFAULT_REGION_ID
  const useWeiduThresholds = safeId === DEFAULT_REGION_ID
  const landPriceByZone = economics && typeof economics.base_land_price_per_m2 === 'object'
    ? economics.base_land_price_per_m2
    : null
  const resolvedGridSideM = Number.isFinite(Number(analysisGridSideM)) && Number(analysisGridSideM) >= HEX_SIDE_DEFAULT_M
    ? Number(analysisGridSideM)
    : HEX_SIDE_DEFAULT_M

  if (useWeiduThresholds && !boundaryGeoJSON) {
    return {
      regionId: DEFAULT_REGION_ID,
      regionName: '魏都区',
      useWeiduThresholds: true,
      refLng: DEFAULT_REF_LNG,
      refLat: DEFAULT_REF_LAT,
      metersPerDegLat: DEFAULT_METERS_PER_DEG_LAT,
      metersPerDegLng: DEFAULT_METERS_PER_DEG_LNG,
      coreWgs84: WEIDU_CORE_WGS84,
      bbox: null,
      zones: WEIDU_INTERNAL_ZONES,
      landPriceByZone,
      analysisGridSideM: resolvedGridSideM,
    }
  }

  const bbox = boundaryGeoJSON ? computeGeoJsonBBox(boundaryGeoJSON) : null
  const refLng = useWeiduThresholds ? DEFAULT_REF_LNG : (bbox?.centerLng ?? DEFAULT_REF_LNG)
  const refLat = useWeiduThresholds ? DEFAULT_REF_LAT : (bbox?.centerLat ?? DEFAULT_REF_LAT)
  const metersPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180
  const metersPerDegLng = metersPerDegLat * Math.cos((refLat * Math.PI) / 180)
  const resolvedCore = Array.isArray(coreWgs84) && coreWgs84.length >= 2
    ? coreWgs84
    : (useWeiduThresholds ? WEIDU_CORE_WGS84 : [refLng, refLat])

  return {
    regionId: safeId,
    regionName,
    useWeiduThresholds,
    refLng,
    refLat,
    metersPerDegLat,
    metersPerDegLng,
    coreWgs84: resolvedCore,
    bbox,
    zones: useWeiduThresholds ? WEIDU_INTERNAL_ZONES : buildGenericRegionZones(regionName),
    landPriceByZone,
    analysisGridSideM: resolvedGridSideM,
  }
}

let activeRegionContext = createRegionRouterContext({ regionId: DEFAULT_REGION_ID })

export function setActiveRegionRouterContext(context) {
  if (context && typeof context === 'object') {
    activeRegionContext = context
  }
  return activeRegionContext
}

export function getActiveRegionRouterContext() {
  return activeRegionContext
}

export function classifyRegionInternalZone(lng, lat, context = activeRegionContext) {
  if (context?.useWeiduThresholds !== false) {
    if (lat >= 34.058) return 'zone_north'
    if (lng < 113.785) return 'zone_west'
    if (lat < 34.012) return 'zone_south'
    if (lng >= 113.840) return 'zone_east'
    return 'zone_center'
  }
  const bbox = context?.bbox
  if (!bbox) return 'zone_center'
  const spanLng = Math.max(1e-6, bbox.maxLng - bbox.minLng)
  const spanLat = Math.max(1e-6, bbox.maxLat - bbox.minLat)
  const normLng = (lng - bbox.centerLng) / (spanLng * 0.5)
  const normLat = (lat - bbox.centerLat) / (spanLat * 0.5)
  if (Math.abs(normLng) <= 0.35 && Math.abs(normLat) <= 0.35) {
    return 'zone_center'
  }
  if (Math.abs(normLat) >= Math.abs(normLng)) {
    return normLat >= 0 ? 'zone_north' : 'zone_south'
  }
  return normLng >= 0 ? 'zone_east' : 'zone_west'
}

export function classifyWeiduInternalZone(lng, lat) {
  return classifyRegionInternalZone(lng, lat, activeRegionContext)
}

export function toMeters([lng, lat]) {
  return [
    (lng - activeRegionContext.refLng) * activeRegionContext.metersPerDegLng,
    (lat - activeRegionContext.refLat) * activeRegionContext.metersPerDegLat,
  ]
}

export function fromMeters([x, y]) {
  return [
    activeRegionContext.refLng + x / activeRegionContext.metersPerDegLng,
    activeRegionContext.refLat + y / activeRegionContext.metersPerDegLat,
  ]
}

export function metricDistance(coordsA, coordsB) {
  const [ax, ay] = toMeters(coordsA)
  const [bx, by] = toMeters(coordsB)
  return Math.hypot(ax - bx, ay - by)
}

function pointToSegmentInfo(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq <= 1e-9) {
    return { dist: Math.hypot(px - ax, py - ay), fraction: 0, projX: ax, projY: ay }
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  const projX = ax + t * dx
  const projY = ay + t * dy
  return { dist: Math.hypot(px - projX, py - projY), fraction: t, projX, projY }
}

// 将遥感提取的建筑/水体 GeoJSON 多边形预投影为平面米制坐标并建立包围盒，供 SDF 毫秒级剔除使用
function indexGeoJsonPolygonsMetric(geojson) {
  const result = []
  const features = geojson?.features || []
  for (const feat of features) {
    const geom = feat?.geometry
    if (!geom) continue
    const polyCoordsList = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    for (const ringsWgs of polyCoordsList) {
      if (!Array.isArray(ringsWgs) || !Array.isArray(ringsWgs[0]) || ringsWgs[0].length < 3) continue
      const rings = []
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      for (const ring of ringsWgs) {
        const mRing = []
        for (const pt of ring) {
          if (!Array.isArray(pt) || pt.length < 2) continue
          const [mx, my] = toMeters(pt)
          mRing.push([mx, my])
          if (mx < minX) minX = mx
          if (mx > maxX) maxX = mx
          if (my < minY) minY = my
          if (my > maxY) maxY = my
        }
        if (mRing.length >= 3) rings.push(mRing)
      }
      if (rings.length > 0 && Number.isFinite(minX)) {
        result.push({
          rings,
          minX,
          maxX,
          minY,
          maxY,
        })
      }
    }
  }
  return result
}

function pointInMetricRing(px, py, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const intersects = ((yi > py) !== (yj > py))
      && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)
    if (intersects) inside = !inside
  }
  return inside
}

function pointInMetricRings(px, py, rings) {
  if (!rings || rings.length === 0) return false
  if (!pointInMetricRing(px, py, rings[0])) return false
  for (let i = 1; i < rings.length; i += 1) {
    if (pointInMetricRing(px, py, rings[i])) return false
  }
  return true
}

// 计算点到平面米制多边形的有符号距离：多边形内部为负值，外部为正值（遍历外环与全部内洞）
export function signedDistanceToMetricPolygon(px, py, poly, margin) {
  if (
    px < poly.minX - margin
    || px > poly.maxX + margin
    || py < poly.minY - margin
    || py > poly.maxY + margin
  ) {
    return Infinity
  }
  const inside = pointInMetricRings(px, py, poly.rings)
  let minDist = Infinity
  for (let r = 0; r < poly.rings.length; r += 1) {
    const ring = poly.rings[r]
    for (let i = 0; i < ring.length; i += 1) {
      const [ax, ay] = ring[i]
      const [bx, by] = ring[(i + 1) % ring.length]
      const d = pointToSegmentInfo(px, py, ax, ay, bx, by).dist
      if (d < minDist) minDist = d
    }
  }
  return inside ? -minDist : minDist
}

// 栅格像元级情景参考地价估算（与 estimateScenarioLandEconomics 同口径，支持非默认城市自定义地价）
function estimateCellScenarioLandPrice(ptWgs, roadDistM) {
  const zoneId = classifyWeiduInternalZone(ptWgs[0], ptWgs[1])
  const customZonePrices = activeRegionContext?.landPriceByZone
  const customPrice = customZonePrices && Number.isFinite(Number(customZonePrices[zoneId]))
    ? Number(customZonePrices[zoneId])
    : null
  const basePrice = customPrice ?? ZONE_BASE_LAND_PRICE_PER_M2[zoneId] ?? 2150
  const coreCoords = activeRegionContext.coreWgs84 || WEIDU_CORE_WGS84
  const distToCoreKm = metricDistance(ptWgs, coreCoords) / 1000
  const distFactor = Math.max(0.86, Math.min(1.12, 1.12 - distToCoreKm * 0.045))
  const roadFactor = roadDistM <= 65 ? 1.04 : (roadDistM <= 140 ? 1.0 : 0.94)
  return basePrice * distFactor * roadFactor
}

// 按站型规模与装机功率计算遥感建筑退距（国家消防间距 + 场内车位回转缓冲）
function computeBuildingSetbackM(normalizedStationConfig) {
  const tierBonus = normalizedStationConfig.tier === 'hub'
    ? 6
    : (normalizedStationConfig.tier === 'standard' ? 2 : 0)
  const gunBonus = Math.max(0, Math.min(6, Math.floor((normalizedStationConfig.gunCount - 4) / 6) * 2))
  return BASE_BUILDING_SETBACK_M + tierBonus + gunBonus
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

  // 按包围盒（AABB）将线段/面要素写入所跨越的全部空间桶，彻底避免超长直线路段按中点入桶被漏检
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

  queryBoxRadius(x, y, radiusM) {
    const minCx = Math.floor((x - radiusM) / this.cellSize)
    const maxCx = Math.floor((x + radiusM) / this.cellSize)
    const minCy = Math.floor((y - radiusM) / this.cellSize)
    const maxCy = Math.floor((y + radiusM) / this.cellSize)
    const seen = new Set()
    const results = []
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
          results.push(entry)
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

export function buildTurnRestrictions(rawRestrictions = []) {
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
    const rType = String(tags.restriction || tags['restriction:motorcar'] || tags['restriction:motor_vehicle'] || '').trim()
    if (!fromWay || !toWay || !viaNode || !rType) continue
    const fromStr = String(fromWay)
    const toStr = String(toWay)
    const key = `${viaNode}|${fromStr}`
    if (rType.startsWith('no_u_turn')) {
      if (fromStr === toStr) {
        // 单线双向路原地掉头：仅禁止沿同一道路折返
        noUturn.add(key)
      } else {
        // 双幅隔离主干道掉头（平行两单行道）：直接禁止由 fromWay 驶入 toWay
        if (!forbidden.has(key)) forbidden.set(key, new Set())
        forbidden.get(key).add(toStr)
      }
    } else if (rType.startsWith('only_u_turn')) {
      if (fromStr === toStr) {
        // 单线双向路强制掉头：除原地掉头外，其余所有出边（含直行与其他岔路）一律禁止
        onlyUturn.add(key)
      } else {
        // 双幅分隔道路强制掉头：仅允许驶入指定 toWay
        if (!only.has(key)) only.set(key, new Set())
        only.get(key).add(toStr)
      }
    } else if (rType.startsWith('no_')) {
      if (!forbidden.has(key)) forbidden.set(key, new Set())
      forbidden.get(key).add(toStr)
    } else if (rType.startsWith('only_')) {
      if (!only.has(key)) only.set(key, new Set())
      only.get(key).add(toStr)
    }
  }
  return { forbidden, only, noUturn, onlyUturn }
}

export function allowedTurn(restrictions, viaNodeId, incomingEdge, nextEdgeIdx, edges) {
  if (nextEdgeIdx < 0) return true
  const nextEdge = edges[nextEdgeIdx]
  const fromWay = String(incomingEdge.osmWayId)
  const toWay = String(nextEdge.osmWayId)
  const key = `${viaNodeId}|${fromWay}`
  const isSameWayUturn = incomingEdge.aIdx === nextEdge.bIdx && fromWay === toWay

  if (restrictions.noUturn.has(key) && isSameWayUturn) return false
  if (restrictions.onlyUturn.has(key) && !isSameWayUturn) return false
  const onlySet = restrictions.only.get(key)
  if (onlySet && !onlySet.has(toWay)) return false
  const forbidSet = restrictions.forbidden.get(key)
  if (forbidSet && forbidSet.has(toWay)) return false
  return true
}

export function isStationAvailableAtScenario(props = {}, timePeriod = 'morning') {
  if (props.inside_boundary === false) return false
  if (props.public_access === false) return false
  if (props.operation_status === 'offline' || props.operation_status === 'closed') return false

  const text = String(props.opening_hours ?? '').trim() || String(props.open_hours ?? '').trim()
  if (text === '暂停开放' || props.daily_open_hours === 0) return false

  const sampleHour = (SCENARIO_CLOCK_HOURS[timePeriod] ?? 9) + 0.5
  const range = text.match(/(\d{1,2}):(\d{2})\s*[-–~至]\s*(\d{1,2}):(\d{2})/)
  if (range) {
    const startHour = Number(range[1]) + Number(range[2]) / 60
    const endHour = Number(range[3]) + Number(range[4]) / 60
    if (startHour === endHour) return true
    if (startHour < endHour) return sampleHour >= startHour && sampleHour < endHour
    return sampleHour >= startHour || sampleHour < endHour
  }

  // 只有每日时长时，沿用服务看板从 08:00 起算的情景窗口。
  const dailyHours = props.daily_open_hours ?? Number(text.match(/(\d{1,2})\s*h/i)?.[1])
  if (dailyHours > 0 && dailyHours < 24) {
    return sampleHour >= 8 && sampleHour < Math.min(24, 8 + dailyHours)
  }
  return true
}

export function isParkingPoi(props = {}) {
  const srcCats = Array.isArray(props.source_categories) ? props.source_categories : []
  const rawCategory = String(props.raw_category || '')
  const name = String(props.name || '')
  if (srcCats.includes('parking') || rawCategory.includes('停车场')) {
    if (/\(出入口\)|出入口$/.test(name)) return false
    return true
  }
  return false
}

export function buildSegmentIndex(edges, nodeCoordsMetric) {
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
      const minX = Math.min(ax, bx)
      const maxX = Math.max(ax, bx)
      const minY = Math.min(ay, by)
      const maxY = Math.max(ay, by)
      pair = {
        aIdx: e.aIdx,
        bIdx: e.bIdx,
        ax,
        ay,
        bx,
        by,
        minX,
        maxX,
        minY,
        maxY,
        midX: (ax + bx) / 2,
        midY: (ay + by) / 2,
        edgeIndices: [],
      }
      segmentsByPair.set(pairKey, pair)
      segGrid.insertBox(minX, minY, maxX, maxY, pair)
    }
    pair.edgeIndices.push(i)
  }
  return segGrid
}

// 无向 BFS 识别可通行路网的最大连通分量边集合，防止网格/站点吸附进断头路孤岛造成虚假盲区
export function computeMainComponentEdgeSet(edges = []) {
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

export function snapMetricPoint(
  px,
  py,
  maxDistM,
  segGrid,
  edges,
  { excludeMotorway = false, allowedEdgeSet = null } = {},
) {
  const candidates = segGrid.queryBoxRadius(px, py, maxDistM)
  let best = null
  for (const entry of candidates) {
    const seg = entry.item
    const hasValidEdge = seg.edgeIndices.some(idx => {
      if (allowedEdgeSet && !allowedEdgeSet.has(idx)) return false
      if (excludeMotorway) {
        const hw = edges[idx]?.highway || ''
        if (hw === 'motorway' || hw === 'motorway_link') return false
      }
      return true
    })
    if (!hasValidEdge) continue
    const info = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by)
    if (info.dist <= maxDistM && (!best || info.dist < best.distM)) {
      best = {
        seg,
        distM: info.dist,
        fraction: info.fraction,
        projX: info.projX,
        projY: info.projY,
      }
    }
  }
  if (!best) return null
  const validEdgeIndices = best.seg.edgeIndices.filter(idx => {
    if (allowedEdgeSet && !allowedEdgeSet.has(idx)) return false
    if (excludeMotorway) {
      const hw = edges[idx]?.highway || ''
      if (hw === 'motorway' || hw === 'motorway_link') return false
    }
    return true
  })
  const branches = validEdgeIndices.map(edgeIdx => {
    const edge = edges[edgeIdx]
    const f = edge.aIdx === best.seg.aIdx ? best.fraction : 1 - best.fraction
    return { edgeIdx, fraction: f, bIdx: edge.bIdx }
  })
  const firstEdge = edges[validEdgeIndices[0]]
  return {
    distM: best.distM,
    connectorSeconds: Math.min(MAX_CONNECTOR_SECONDS, best.distM / ACCESS_CONNECTOR_SPEED_MPS),
    projectedWgs84: fromMeters([best.projX, best.projY]),
    wayId: firstEdge?.osmWayId ? String(firstEdge.osmWayId) : null,
    roadName: firstEdge?.roadName || null,
    highway: firstEdge?.highway || null,
    branches,
  }
}

export function runReverseNodeCosts(targetSnap, router, scenarioKey, maxSec = MAX_EXPLORE_SEC) {
  if (!targetSnap) return null
  const { routableEdges: edges, reverseAdj, nodeIdsStr, nodeCount, restrictions } = router
  // 动态步长防止大城市路网超过 65,535 条有向边时发生键冲突
  const keyStride = Math.max(65536, edges.length + 2)
  const costs = new Map()
  const heap = new MinHeap()
  const reachedNodeCosts = new Float32Array(nodeCount)
  reachedNodeCosts.fill(Infinity)
  // 按「进入路口的有向边」记录合法转向后的最短剩余耗时，确保起点第一段边也严格遵守禁转约束
  const reachedIncomingEdgeCosts = new Float32Array(edges.length)
  reachedIncomingEdgeCosts.fill(Infinity)

  for (const branch of targetSnap.branches) {
    const edge = edges[branch.edgeIdx]
    const edgeTime = edge.secondsByScenario[scenarioKey]
    const nextIdx = branch.fraction > 1e-6 ? branch.edgeIdx : -1
    const key = edge.aIdx * keyStride + (nextIdx + 1)
    const cost = branch.fraction * edgeTime + targetSnap.connectorSeconds
    if (cost <= maxSec && cost < (costs.get(key) ?? Infinity)) {
      costs.set(key, cost)
      heap.push({ cost, nodeIdx: edge.aIdx, nextIdx })
    }
    // 目标点正好吸附在有向边终点（fraction === 1，如单行道末端路口）时，同步从终点 bIdx 无转向限制起播
    if (branch.fraction >= 1 - 1e-6) {
      const endKey = edge.bIdx * keyStride
      const endCost = targetSnap.connectorSeconds
      if (endCost <= maxSec && endCost < (costs.get(endKey) ?? Infinity)) {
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
      const total = current.cost + inEdge.secondsByScenario[scenarioKey]
      if (total > maxSec) continue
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

/**
 * 单源正向 Dijkstra：求从起点 originSnap 出发沿有向路网前往全图节点及各出边的最短车程，
 * 严格遵守单行道方向与转向限制，用于「从本站出发前往备选站」3/6/9 分钟等时圈计算。
 */
export function runForwardNodeCosts(originSnap, router, scenarioKey, maxSec = MAX_EXPLORE_SEC) {
  if (!originSnap) return null
  const { routableEdges: edges, forwardAdj, nodeIdsStr, nodeCount, restrictions } = router
  const keyStride = Math.max(65536, edges.length + 2)
  const costs = new Map()
  const heap = new MinHeap()
  const reachedNodeCosts = new Float32Array(nodeCount)
  reachedNodeCosts.fill(Infinity)
  // 按「驶入出边」记录合法转向后的最短到达耗时，确保终点所在边严格遵守禁转约束
  const reachedOutgoingEdgeCosts = new Float32Array(edges.length)
  reachedOutgoingEdgeCosts.fill(Infinity)

  for (const branch of originSnap.branches) {
    const edge = edges[branch.edgeIdx]
    const edgeTime = edge.secondsByScenario[scenarioKey]
    const prevIdx = branch.fraction < 1 - 1e-6 ? branch.edgeIdx : -1
    const key = edge.bIdx * keyStride + (prevIdx + 1)
    const cost = (1 - branch.fraction) * edgeTime + originSnap.connectorSeconds
    if (cost <= maxSec && cost < (costs.get(key) ?? Infinity)) {
      costs.set(key, cost)
      heap.push({ cost, nodeIdx: edge.bIdx, prevIdx })
    }
    // 起点正好吸附在有向边起点（fraction === 0）时，同步从起点 aIdx 无转向限制起播
    if (branch.fraction <= 1e-6) {
      const startKey = edge.aIdx * keyStride
      const startCost = originSnap.connectorSeconds
      if (startCost <= maxSec && startCost < (costs.get(startKey) ?? Infinity)) {
        costs.set(startKey, startCost)
        heap.push({ cost: startCost, nodeIdx: edge.aIdx, prevIdx: -1 })
      }
    }
  }

  while (heap.size > 0) {
    const current = heap.pop()
    const curKey = current.nodeIdx * keyStride + (current.prevIdx + 1)
    if (current.cost !== costs.get(curKey)) continue

    if (current.cost < reachedNodeCosts[current.nodeIdx]) {
      reachedNodeCosts[current.nodeIdx] = current.cost
    }

    const outgoingIndices = forwardAdj?.[current.nodeIdx]
    if (!outgoingIndices) continue
    const nodeIdStr = nodeIdsStr[current.nodeIdx]
    const inEdge = current.prevIdx >= 0 ? edges[current.prevIdx] : null
    for (let i = 0; i < outgoingIndices.length; i += 1) {
      const outIdx = outgoingIndices[i]
      if (inEdge && !allowedTurn(restrictions, nodeIdStr, inEdge, outIdx, edges)) continue
      if (current.cost < reachedOutgoingEdgeCosts[outIdx]) {
        reachedOutgoingEdgeCosts[outIdx] = current.cost
      }
      const outEdge = edges[outIdx]
      const total = current.cost + outEdge.secondsByScenario[scenarioKey]
      if (total > maxSec) continue
      const nextKey = outEdge.bIdx * keyStride + (outIdx + 1)
      if (total < (costs.get(nextKey) ?? Infinity)) {
        costs.set(nextKey, total)
        heap.push({ cost: total, nodeIdx: outEdge.bIdx, prevIdx: outIdx })
      }
    }
  }

  reachedNodeCosts.byOutgoingEdge = reachedOutgoingEdgeCosts
  return reachedNodeCosts
}

/** 配合 runForwardNodeCosts，计算从 originSnap 正向驾驶到 targetSnap 的最短秒数。 */
export function computeForwardTravelSecondsToSnap(originSnap, targetSnap, reachedNodeCosts, edges, scenarioKey) {
  if (!originSnap || !targetSnap || !reachedNodeCosts) return Infinity
  let bestSec = Infinity

  for (const oBr of originSnap.branches) {
    for (const tBr of targetSnap.branches) {
      if (oBr.edgeIdx === tBr.edgeIdx && tBr.fraction >= oBr.fraction) {
        const edgeTime = edges[oBr.edgeIdx].secondsByScenario[scenarioKey]
        const directSec = (tBr.fraction - oBr.fraction) * edgeTime + originSnap.connectorSeconds + targetSnap.connectorSeconds
        if (directSec < bestSec) bestSec = directSec
      }
    }
  }

  const byOutgoingEdge = reachedNodeCosts.byOutgoingEdge || null
  for (const br of targetSnap.branches) {
    const edge = edges[br.edgeIdx]
    const edgeEntryCost = byOutgoingEdge ? byOutgoingEdge[br.edgeIdx] : reachedNodeCosts[edge.aIdx]
    if (!Number.isFinite(edgeEntryCost)) continue
    const totalSec = edgeEntryCost + br.fraction * edge.secondsByScenario[scenarioKey] + targetSnap.connectorSeconds
    if (totalSec < bestSec) bestSec = totalSec
  }

  return bestSec
}

/**
 * 多源反向 Dijkstra：一次遍历同时求出全图各节点与各入射边到最近目标点（如全部在营充电站）的最短车程与归属索引，
 * 把大城市既有覆盖基线求解从 O(站点数 × 路网规模) 降至 O(路网规模)。
 */
export function runMultiSourceReverseNodeCosts(targetSnaps, router, scenarioKey, maxSec = MAX_EXPLORE_SEC) {
  const { routableEdges: edges, reverseAdj, nodeIdsStr, nodeCount, restrictions } = router
  const reachedNodeCosts = new Float32Array(nodeCount)
  reachedNodeCosts.fill(Infinity)
  const reachedNodeOwner = new Int32Array(nodeCount)
  reachedNodeOwner.fill(-1)
  const reachedIncomingEdgeCosts = new Float32Array(edges.length)
  reachedIncomingEdgeCosts.fill(Infinity)
  const reachedIncomingEdgeOwner = new Int32Array(edges.length)
  reachedIncomingEdgeOwner.fill(-1)
  if (!Array.isArray(targetSnaps) || targetSnaps.length === 0) {
    return {
      nodeCosts: reachedNodeCosts,
      nodeOwnerIdx: reachedNodeOwner,
      edgeCosts: reachedIncomingEdgeCosts,
      edgeOwnerIdx: reachedIncomingEdgeOwner,
    }
  }

  const keyStride = Math.max(65536, edges.length + 2)
  const costs = new Map()
  const heap = new MinHeap()

  for (let ownerIdx = 0; ownerIdx < targetSnaps.length; ownerIdx += 1) {
    const snap = targetSnaps[ownerIdx]
    if (!snap) continue
    for (const branch of snap.branches) {
      const edge = edges[branch.edgeIdx]
      const edgeTime = edge.secondsByScenario[scenarioKey]
      const nextIdx = branch.fraction > 1e-6 ? branch.edgeIdx : -1
      const key = edge.aIdx * keyStride + (nextIdx + 1)
      const cost = branch.fraction * edgeTime + snap.connectorSeconds
      if (cost <= maxSec && cost < (costs.get(key) ?? Infinity)) {
        costs.set(key, cost)
        heap.push({ cost, nodeIdx: edge.aIdx, nextIdx, ownerIdx })
      }
      if (branch.fraction >= 1 - 1e-6) {
        const endKey = edge.bIdx * keyStride
        const endCost = snap.connectorSeconds
        if (endCost <= maxSec && endCost < (costs.get(endKey) ?? Infinity)) {
          costs.set(endKey, endCost)
          heap.push({ cost: endCost, nodeIdx: edge.bIdx, nextIdx: -1, ownerIdx })
        }
      }
    }
  }

  while (heap.size > 0) {
    const current = heap.pop()
    const curKey = current.nodeIdx * keyStride + (current.nextIdx + 1)
    if (current.cost !== costs.get(curKey)) continue

    if (current.cost < reachedNodeCosts[current.nodeIdx]) {
      reachedNodeCosts[current.nodeIdx] = current.cost
      reachedNodeOwner[current.nodeIdx] = current.ownerIdx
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
        reachedIncomingEdgeOwner[inIdx] = current.ownerIdx
      }
      const total = current.cost + inEdge.secondsByScenario[scenarioKey]
      if (total > maxSec) continue
      const nextKey = inEdge.aIdx * keyStride + (inIdx + 1)
      if (total < (costs.get(nextKey) ?? Infinity)) {
        costs.set(nextKey, total)
        heap.push({ cost: total, nodeIdx: inEdge.aIdx, nextIdx: inIdx, ownerIdx: current.ownerIdx })
      }
    }
  }

  return {
    nodeCosts: reachedNodeCosts,
    nodeOwnerIdx: reachedNodeOwner,
    edgeCosts: reachedIncomingEdgeCosts,
    edgeOwnerIdx: reachedIncomingEdgeOwner,
  }
}

export function computeTravelSecondsFromSnap(originSnap, targetSnap, reachedNodeCosts, edges, scenarioKey) {
  if (!originSnap || !reachedNodeCosts) return Infinity
  let bestSec = Infinity

  if (targetSnap) {
    for (const oBr of originSnap.branches) {
      for (const tBr of targetSnap.branches) {
        if (oBr.edgeIdx === tBr.edgeIdx && tBr.fraction >= oBr.fraction) {
          const edgeTime = edges[oBr.edgeIdx].secondsByScenario[scenarioKey]
          const directSec = (tBr.fraction - oBr.fraction) * edgeTime + originSnap.connectorSeconds + targetSnap.connectorSeconds
          if (directSec < bestSec) bestSec = directSec
        }
      }
    }
  }

  const byIncomingEdge = reachedNodeCosts.byIncomingEdge || null
  for (const br of originSnap.branches) {
    const edge = edges[br.edgeIdx]
    const nodeCost = byIncomingEdge ? byIncomingEdge[br.edgeIdx] : reachedNodeCosts[edge.bIdx]
    if (!Number.isFinite(nodeCost)) continue
    const totalSec = nodeCost + (1 - br.fraction) * edge.secondsByScenario[scenarioKey] + originSnap.connectorSeconds
    if (totalSec < bestSec) bestSec = totalSec
  }

  return bestSec
}

function isPointInsideBoundary(coords, boundaryGeoJSON) {
  for (const feat of boundaryGeoJSON?.features || []) {
    const geom = feat?.geometry
    if (!geom) continue
    if (geom.type === 'Polygon') {
      if (pointInPolygonRings(coords, geom.coordinates)) return true
    } else if (geom.type === 'MultiPolygon') {
      for (const rings of geom.coordinates) {
        if (pointInPolygonRings(coords, rings)) return true
      }
    }
  }
  return false
}

export function findNearestGrid(coords, hexItems) {
  let best = null
  let bestDist = Infinity
  for (const h of hexItems) {
    const d = metricDistance(coords, h.centerWgs84)
    if (d < bestDist) {
      bestDist = d
      best = h
    }
  }
  return best
}

const MAX_CACHED_ROUTERS = 2
const cachedRoutersByKey = new Map()

export function clearSiteSelectionRouterCache() {
  cachedRoutersByKey.clear()
}

export function getSiteSelectionRouter(regionId = DEFAULT_REGION_ID) {
  const root = assetRoot()
  const { defaultRegion, regions } = loadRegionsRegistry()
  const targetRegion = typeof regionId === 'string' && regionId.trim() ? regionId.trim() : defaultRegion
  const cacheKey = `${root}::${targetRegion}`
  if (cachedRoutersByKey.has(cacheKey)) {
    const existing = cachedRoutersByKey.get(cacheKey)
    // 刷新 LRU 顺序，避免频繁切大城市造成常驻进程内存堆积
    cachedRoutersByKey.delete(cacheKey)
    cachedRoutersByKey.set(cacheKey, existing)
    if (existing?.regionContext) {
      setActiveRegionRouterContext(existing.regionContext)
    }
    return existing
  }

  const boundaryPath = resolveRegionAssetFile(targetRegion, 'boundary')
  const poisPath = resolveRegionAssetFile(targetRegion, 'pois')
  const networkPath = resolveRegionAssetFile(targetRegion, 'roadNetwork')
  const s06RoadsPath = resolveRegionAssetFile(targetRegion, 'roadSpeeds')
  const stationsPath = resolveRegionAssetFile(targetRegion, 'stations')
  const buildingsPath = resolveRegionAssetFile(targetRegion, 'buildings3d')
  const waterPath = resolveRegionAssetFile(targetRegion, 'waterPolygons')
  const sitingContextPath = resolveRegionAssetFile(targetRegion, 'sitingContext')

  if (!boundaryPath || !poisPath || !networkPath || !s06RoadsPath || !stationsPath) {
    throw new Error(`研究区 ${targetRegion} 缺少必要的选址核心资产配置`)
  }

  const boundaryGeoJSON = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const regionMeta = regions[targetRegion] || {}
  const analysisGridSideM = Number.isFinite(Number(regionMeta.analysis_grid_side_m))
    && Number(regionMeta.analysis_grid_side_m) >= HEX_SIDE_DEFAULT_M
    ? Number(regionMeta.analysis_grid_side_m)
    : HEX_SIDE_DEFAULT_M
  const regionContext = createRegionRouterContext({
    regionId: targetRegion,
    regionName: regionMeta.name || targetRegion,
    boundaryGeoJSON,
    coreWgs84: regionMeta.center_wgs84,
    economics: regionMeta.economics || null,
    analysisGridSideM,
  })
  setActiveRegionRouterContext(regionContext)

  const poisGeoJSON = JSON.parse(fs.readFileSync(poisPath, 'utf8'))
  const networkJSON = JSON.parse(fs.readFileSync(networkPath, 'utf8'))
  const s06RoadsGeoJSON = JSON.parse(fs.readFileSync(s06RoadsPath, 'utf8'))
  const stationsGeoJSON = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))
  const buildingPolys = buildingsPath && fs.existsSync(buildingsPath)
    ? indexGeoJsonPolygonsMetric(JSON.parse(fs.readFileSync(buildingsPath, 'utf8')))
    : []
  const waterPolys = waterPath && fs.existsSync(waterPath)
    ? indexGeoJsonPolygonsMetric(JSON.parse(fs.readFileSync(waterPath, 'utf8')))
    : []

  // 解析 OSM 真实居住区、铁路/军事/墓园禁建区、加油站安全红线与停车设施
  const residentialPolys = []
  const restrictedLandusePolys = []
  const fuelHazardPoints = []
  const osmParkingPoints = []
  if (sitingContextPath && fs.existsSync(sitingContextPath)) {
    const sitingGeo = JSON.parse(fs.readFileSync(sitingContextPath, 'utf8'))
    const resFeatures = []
    const restrictedFeatures = []
    for (const feat of sitingGeo.features || []) {
      const p = feat.properties || {}
      const geom = feat.geometry
      if (!geom) continue
      if (p.category === 'landuse' && (geom.type === 'Polygon' || geom.type === 'MultiPolygon')) {
        const lu = String(p.landuse || p.tags?.landuse || '').toLowerCase()
        if (lu === 'residential') {
          resFeatures.push(feat)
        } else if (RESTRICTED_LANDUSE_TYPES.has(lu)) {
          restrictedFeatures.push(feat)
        }
      } else if (p.category === 'safety' && p.tags?.amenity === 'fuel' && geom.type === 'Point') {
        const [fx, fy] = toMeters(geom.coordinates)
        fuelHazardPoints.push({ x: fx, y: fy, name: p.name || '加油站' })
      } else if (p.category === 'parking' && geom.type === 'Point') {
        const [px, py] = toMeters(geom.coordinates)
        osmParkingPoints.push({
          x: px,
          y: py,
          name: p.name || 'OSM 停车位',
          coordinates: [roundTo(geom.coordinates[0], 6), roundTo(geom.coordinates[1], 6)],
        })
      }
    }
    residentialPolys.push(...indexGeoJsonPolygonsMetric({ features: resFeatures }))
    restrictedLandusePolys.push(...indexGeoJsonPolygonsMetric({ features: restrictedFeatures }))
  }

  const s06SpeedByWayId = new Map()
  const roadNameByWayId = new Map()
  for (const feat of s06RoadsGeoJSON.features || []) {
    const p = feat.properties || {}
    if (p.osmId && p.scenarios) {
      s06SpeedByWayId.set(String(p.osmId), p.scenarios)
      if (p.name) roadNameByWayId.set(String(p.osmId), String(p.name))
    }
  }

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
  const forwardAdj = new Array(nodeCount)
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
    const ttiByScenario = {}
    const lengthM = Math.max(1, Number(rawEdge.lengthM || 1))
    for (const sc of SCENARIO_DEFINITIONS) {
      const speedKmh = s06Scenarios ? s06Scenarios[sc.key].speedKmh : fallbackFree
      secondsByScenario[sc.key] = lengthM / (speedKmh / 3.6)
      ttiByScenario[sc.key] = s06Scenarios ? Number(s06Scenarios[sc.key].tti || 1) : 1
    }

    const edgeIdx = routableEdges.length
    routableEdges.push({
      aIdx,
      bIdx,
      osmWayId: wayId,
      highway: rawEdge.highway || null,
      roadName: roadNameByWayId.get(wayId) || rawEdge.name || null,
      lengthM,
      secondsByScenario,
      ttiByScenario,
    })
    if (!forwardAdj[aIdx]) forwardAdj[aIdx] = []
    forwardAdj[aIdx].push(edgeIdx)
    if (!reverseAdj[bIdx]) reverseAdj[bIdx] = []
    reverseAdj[bIdx].push(edgeIdx)
  }

  const segGrid = buildSegmentIndex(routableEdges, nodeCoordsMetric)
  const mainComponentEdgeSet = computeMainComponentEdgeSet(routableEdges)
  const poiFeatureList = Array.isArray(poisGeoJSON?.features) ? poisGeoJSON.features : []

  const hexGridGeo = generateWeiduHexGrid(boundaryGeoJSON, analysisGridSideM, { allowLargeScale: true })
  const hexItems = (hexGridGeo.features || []).map(feat => {
    const p = feat.properties || {}
    const centerWgs84 = [p.centerLng, p.centerLat]
    const origin = computeHexPoiWeightedCentroid(feat, poiFeatureList, {
      weightByCategory: PUBLIC_CHARGING_FACTOR,
    })
    const originWgs84 = [origin.originLng, origin.originLat]
    const [mx, my] = toMeters(originWgs84)
    const strictSnap = snapMetricPoint(mx, my, HEX_STRICT_SNAP_MAX_M, segGrid, routableEdges, {
      allowedEdgeSet: mainComponentEdgeSet,
    })
    const extendedSnap = strictSnap || snapMetricPoint(mx, my, HEX_EXTENDED_SNAP_MAX_M, segGrid, routableEdges, {
      allowedEdgeSet: mainComponentEdgeSet,
    })
    const zoneId = classifyWeiduInternalZone(origin.originLng, origin.originLat)
    return {
      gridId: String(p.gridId),
      numericId: Number(p.id),
      zoneId,
      centerWgs84,
      originWgs84,
      originMethod: origin.originMethod,
      originPoiCount: origin.originPoiCount,
      originShiftM: origin.originShiftM,
      strictSnap,
      extendedSnap,
      snapDistM: extendedSnap ? Math.round(extendedSnap.distM) : null,
      isStrictSnapped: Boolean(strictSnap),
    }
  })

  const stationItems = []
  for (const feat of stationsGeoJSON.features || []) {
    const props = feat.properties || {}
    const coords = feat.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const [mx, my] = toMeters(coords)
    const nearHex = findNearestGrid(coords, hexItems)
    stationItems.push({
      id: String(props.id || props.source_id),
      name: String(props.name || '未命名站点'),
      address: String(props.address || ''),
      coordsWgs84: [roundTo(coords[0], 6), roundTo(coords[1], 6)],
      props,
      snap: snapMetricPoint(mx, my, STATION_SNAP_MAX_M, segGrid, routableEdges, {
        allowedEdgeSet: mainComponentEdgeSet,
      }),
      gridId: nearHex?.gridId || null,
      zoneId: nearHex?.zoneId || classifyWeiduInternalZone(coords[0], coords[1]),
    })
  }

  const availableBaseStations = stationItems.filter(st => (
    st.props.inside_boundary !== false && st.props.public_access !== false
  ))

  const parkingPois = []
  const residentialPois = []
  const poiGrid = new SpatialGrid(400)
  for (const feat of poisGeoJSON.features || []) {
    const props = feat.properties || {}
    const coords = feat.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const [pmx, pmy] = toMeters(coords)
    if (props.category) {
      poiGrid.insertPoint(pmx, pmy, String(props.category))
    }
    if (props.category === 'residential') {
      residentialPois.push({
        x: pmx,
        y: pmy,
        name: String(props.name || '居住小区'),
      })
    }
    if (!isParkingPoi(props)) continue
    const nameStr = String(props.name || '公共停车场')
    const rawCatStr = String(props.raw_category || '交通设施服务;停车场;公共停车场')
    const isUnderground = nameStr.includes('地下') || rawCatStr.includes('地下')
    parkingPois.push({
      id: String(props.id || props.source_id),
      name: nameStr,
      address: String(props.address || ''),
      rawCategory: rawCatStr,
      carrierKind: isUnderground ? 'underground' : 'surface',
      coordinates: [roundTo(coords[0], 6), roundTo(coords[1], 6)],
    })
  }

  const routerObj = {
    root,
    regionId: targetRegion,
    regionContext,
    boundaryGeoJSON,
    poisGeoJSON,
    poiGrid,
    buildingPolys,
    waterPolys,
    residentialPolys,
    restrictedLandusePolys,
    fuelHazardPoints,
    osmParkingPoints,
    residentialPois,
    routableEdges,
    forwardAdj,
    reverseAdj,
    nodeIdsStr,
    nodeCoordsMetric,
    nodeCount,
    restrictions,
    segGrid,
    mainComponentEdgeSet,
    hexItems,
    hexById: new Map(hexItems.map(h => [h.gridId, h])),
    stationItems,
    availableBaseStations,
    parkingPois,
  }
  while (cachedRoutersByKey.size >= MAX_CACHED_ROUTERS) {
    const oldestKey = cachedRoutersByKey.keys().next().value
    if (oldestKey === undefined) break
    cachedRoutersByKey.delete(oldestKey)
  }
  cachedRoutersByKey.set(cacheKey, routerObj)
  return routerObj
}

function resolveLandUseContext(coordsWgs84, poiGrid) {
  if (!poiGrid || !Array.isArray(coordsWgs84)) return '综合用地'
  const [mx, my] = toMeters(coordsWgs84)
  const hits = poiGrid.queryRadius(mx, my, 450)
  if (hits.length === 0) return '城郊拓展用地'
  const counts = {}
  for (const h of hits) {
    const cat = h.item
    counts[cat] = (counts[cat] || 0) + 1
  }
  let topCat = ''
  let topCount = 0
  for (const [cat, cnt] of Object.entries(counts)) {
    if (cnt > topCount) {
      topCat = cat
      topCount = cnt
    }
  }
  return POI_CATEGORY_LABELS[topCat] || '综合用地'
}

const VALID_SCENARIO_KEYS = new Set(SCENARIO_DEFINITIONS.map(s => s.key))

const DEFAULT_STAGE_THRESHOLDS_MIN = [3, 6, 9]

/**
 * 基于已加载的 OSM 有向路网，以单次 9 分钟正向 Dijkstra（从本站出发前往周边备选站）同时生成某充电站的
 * 3 / 6 / 9 分钟光滑等时圈（Marching Squares）及圈内全部充电站精确有向路网车程。
 */
export function evaluateStationIsochroneRings({
  stationId = '',
  scenario = 'weekday_morning',
  region = DEFAULT_REGION_ID,
  thresholds = DEFAULT_STAGE_THRESHOLDS_MIN,
} = {}) {
  const safeStationId = String(stationId || '').trim()
  if (!safeStationId) throw new Error('缺少 station_id 参数')
  const safeScenario = VALID_SCENARIO_KEYS.has(scenario) ? scenario : 'weekday_morning'
  const cleanThresholds = (Array.isArray(thresholds) && thresholds.length ? thresholds : DEFAULT_STAGE_THRESHOLDS_MIN)
    .map(v => Number(v))
    .filter(v => Number.isFinite(v) && v > 0 && v <= 30)
    .sort((a, b) => a - b)
  const stageMins = cleanThresholds.length ? cleanThresholds : DEFAULT_STAGE_THRESHOLDS_MIN
  const maxMin = stageMins[stageMins.length - 1]
  const maxSec = maxMin * 60

  const router = getSiteSelectionRouter(region)
  setActiveRegionRouterContext(router.regionContext)
  const origin = router.stationItems.find(st => st.id === safeStationId) || null
  if (!origin) throw new Error(`未找到充电站：${safeStationId}`)

  const [originMx, originMy] = toMeters(origin.coordsWgs84)
  if (!origin.snap) {
    return {
      stationId: origin.id,
      scenario: safeScenario,
      region: router.regionId,
      direction: 'from_station',
      source: 'unconnected',
      thresholds: stageMins,
      rings: Object.fromEntries(stageMins.map(m => [String(m), null])),
      stations: [{ stationId: origin.id, driveMinutes: 0 }],
    }
  }

  const reachedNodeCosts = runForwardNodeCosts(origin.snap, router, safeScenario, maxSec + 45)
  const stations = []
  for (const st of router.stationItems) {
    if (st.id === origin.id) {
      stations.push({ stationId: st.id, driveMinutes: 0 })
      continue
    }
    if (!st.snap) continue
    const sec = computeForwardTravelSecondsToSnap(origin.snap, st.snap, reachedNodeCosts, router.routableEdges, safeScenario)
    if (!Number.isFinite(sec) || sec < 0 || sec > maxSec) continue
    stations.push({
      stationId: st.id,
      driveMinutes: roundTo(sec / 60, 1),
    })
  }
  stations.sort((a, b) => a.driveMinutes - b.driveMinutes || a.stationId.localeCompare(b.stationId))

  // 在可达节点外包框内构建局部 120m 连续耗时场，用既有 Marching Squares 提取 3 / 6 / 9 分钟光滑轮廓
  let minX = originMx
  let maxX = originMx
  let minY = originMy
  let maxY = originMy
  const reachedSamples = [{ x: originMx, y: originMy, cost: 0 }]
  for (let i = 0; i < router.nodeCount; i += 1) {
    const cost = reachedNodeCosts[i]
    if (!Number.isFinite(cost) || cost > maxSec + 30) continue
    const coord = router.nodeCoordsMetric[i]
    if (!coord) continue
    const [nx, ny] = coord
    if (nx < minX) minX = nx
    if (nx > maxX) maxX = nx
    if (ny < minY) minY = ny
    if (ny > maxY) maxY = ny
    reachedSamples.push({ x: nx, y: ny, cost })
  }

  const padM = 360
  const spanM = Math.max(maxX - minX + padM * 2, maxY - minY + padM * 2)
  const cellSizeM = Math.max(90, Math.min(180, Math.ceil(spanM / 96)))
  const startX = minX - padM
  const startY = minY - padM
  const cols = Math.max(4, Math.ceil((maxX - minX + padM * 2) / cellSizeM))
  const rows = Math.max(4, Math.ceil((maxY - minY + padM * 2) / cellSizeM))
  const field = new Float32Array(cols * rows)
  field.fill(Infinity)

  const influenceM = Math.max(240, cellSizeM * 2.2)
  const influenceCells = Math.ceil(influenceM / cellSizeM)
  const connectorSpeedMps = 18 / 3.6 // 与路网吸附步速口径一致（18 km/h）

  for (let s = 0; s < reachedSamples.length; s += 1) {
    const sample = reachedSamples[s]
    const cx = Math.floor((sample.x - startX) / cellSizeM)
    const cy = Math.floor((sample.y - startY) / cellSizeM)
    const c0 = Math.max(0, cx - influenceCells)
    const c1 = Math.min(cols - 1, cx + influenceCells)
    const r0 = Math.max(0, cy - influenceCells)
    const r1 = Math.min(rows - 1, cy + influenceCells)
    for (let r = r0; r <= r1; r += 1) {
      const gy = startY + (r + 0.5) * cellSizeM
      const dy = gy - sample.y
      for (let c = c0; c <= c1; c += 1) {
        const gx = startX + (c + 0.5) * cellSizeM
        const dx = gx - sample.x
        const dist = Math.hypot(dx, dy)
        if (dist > influenceM) continue
        const total = sample.cost + dist / connectorSpeedMps
        const idx = r * cols + c
        if (total < field[idx]) field[idx] = total
      }
    }
  }

  const cornerToLngLat = (gx, gy) => fromMeters([
    startX + gx * cellSizeM,
    startY + gy * cellSizeM,
  ])

  const rings = {}
  for (const m of stageMins) {
    rings[String(m)] = buildSmoothIsochroneGeometry(
      field,
      cols,
      rows,
      m * 60,
      cornerToLngLat,
      { outsideFallback: maxSec + 180, smoothIterations: 2, epsilon: 0.45, minRingArea: 0.08 },
    )
  }

  return {
    stationId: origin.id,
    scenario: safeScenario,
    region: router.regionId,
    direction: 'from_station',
    source: 'road_network',
    thresholds: stageMins,
    rings,
    stations,
  }
}

// 以用户点击点为圆心，结合遥感影像提取建筑与水体先去除不可建实体，再叠加魏都区边界、既有站避让、高速退让、
// 地价上限、站型规模（面积/消防退距）、停车载体与路网拥堵等附加条件，通过 Marching Squares 动态勾勒实时变化的可建设空白区域。
export function evaluateCustomSitePoint({
  lng,
  lat,
  region = DEFAULT_REGION_ID,
  scenarioKey = 'weekday_morning',
  radiusM = DEFAULT_SEARCH_RADIUS_M,
  roadCorridorM = BUILDABLE_ROAD_CORRIDOR_M,
  stationClearanceM = DEFAULT_STATION_CLEARANCE_M,
  maxLandPricePerM2 = null,
  excludeBuildings = true,
  onlyFitArea = true,
  requireParkingOnly = false,
  avoidCongestedRoads = false,
  pinExact = false,
  stationConfig = null,
}) {
  const numLng = Number(lng)
  const numLat = Number(lat)
  if (!Number.isFinite(numLng) || !Number.isFinite(numLat) || numLng < -180 || numLng > 180 || numLat < -90 || numLat > 90) {
    throw new Error('选点经纬度参数无效')
  }

  const normalizedStationConfig = normalizeStationConfig(stationConfig || {})
  const safeRadiusM = Math.max(
    MIN_SEARCH_RADIUS_M,
    Math.min(MAX_SEARCH_RADIUS_M, Math.round(Number(radiusM) || DEFAULT_SEARCH_RADIUS_M)),
  )
  const safeRoadCorridorM = Math.max(
    MIN_ROAD_CORRIDOR_M,
    Math.min(MAX_ROAD_CORRIDOR_M, Math.round(Number(roadCorridorM) || BUILDABLE_ROAD_CORRIDOR_M)),
  )
  const safeStationClearanceM = Math.max(
    MIN_EXISTING_STATION_CLEARANCE_M,
    Math.min(MAX_STATION_CLEARANCE_M, Math.round(Number(stationClearanceM) || DEFAULT_STATION_CLEARANCE_M)),
  )
  const safeMaxLandPricePerM2 = (
    maxLandPricePerM2 != null
    && Number.isFinite(Number(maxLandPricePerM2))
    && Number(maxLandPricePerM2) > 0
  )
    ? Math.max(1000, Math.min(6000, Math.round(Number(maxLandPricePerM2))))
    : null
  const safeExcludeBuildings = excludeBuildings !== false
  const safeOnlyFitArea = onlyFitArea !== false
  const safeRequireParkingOnly = requireParkingOnly === true
  const safeAvoidCongestedRoads = avoidCongestedRoads === true
  const buildingSetbackM = computeBuildingSetbackM(normalizedStationConfig)
  // 标准中型站与大型枢纽超充站严禁落入居住区内部；微型便民站允许社区边缘便民补盲
  const excludeResidentialZones = normalizedStationConfig.tier !== 'micro'
  const residentialPolySetbackM = normalizedStationConfig.tier === 'hub' ? 20 : 10
  const residentialPoiRadiusM = normalizedStationConfig.tier === 'hub'
    ? 85
    : (normalizedStationConfig.tier === 'standard' ? 55 : 20)

  const safeScenario = VALID_SCENARIO_KEYS.has(scenarioKey) ? scenarioKey : 'weekday_morning'
  const router = getSiteSelectionRouter(region)
  const clickCoords = [roundTo(numLng, 6), roundTo(numLat, 6)]
  const [cx, cy] = toMeters(clickCoords)

  // 快速模式（pinExact = true）：用户在蓝色可建空地内亲手点选精确落点，
  // 严格锁定用户点击坐标进行路网耗时、最近既有站、周边地上/地下停车载体与参考地价评估（不自动漂移到其他点）。
  if (pinExact === true) {
    const insideBoundary = isPointInsideBoundary(clickCoords, router.boundaryGeoJSON)
    const snap = snapMetricPoint(cx, cy, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
      excludeMotorway: true,
    })
    const targetHex = findNearestGrid(clickCoords, router.hexItems)
    const zoneId = insideBoundary
      ? (targetHex?.zoneId || classifyWeiduInternalZone(clickCoords[0], clickCoords[1]))
      : null
    const zoneMeta = (activeRegionContext.zones || WEIDU_INTERNAL_ZONES).find(z => z.id === zoneId) || null

    let nearestStation = null
    let nearestStationDistM = Infinity
    for (const st of router.availableBaseStations) {
      const d = metricDistance(clickCoords, st.coordsWgs84)
      if (d < nearestStationDistM) {
        nearestStationDistM = d
        nearestStation = st
      }
    }
    const roundedStationDist = Number.isFinite(nearestStationDistM) ? Math.round(nearestStationDistM) : null

    const surfaceParkings = []
    const undergroundParkings = []
    for (const park of router.parkingPois) {
      const d = Math.round(metricDistance(clickCoords, park.coordinates))
      if (d > 450) continue
      const item = {
        id: park.id,
        name: park.name,
        address: park.address,
        distM: d,
        kind: park.carrierKind || 'surface',
        coordinates: park.coordinates,
      }
      if (item.kind === 'underground') undergroundParkings.push(item)
      else surfaceParkings.push(item)
    }
    surfaceParkings.sort((a, b) => a.distM - b.distM)
    undergroundParkings.sort((a, b) => a.distM - b.distM)
    let osmParkingCount = 0
    for (const op of router.osmParkingPoints || []) {
      if (Math.hypot(op.x - cx, op.y - cy) <= 350) osmParkingCount += 1
    }
    const nearbyCarriers = {
      searchRadiusM: 450,
      surfaceParkings: surfaceParkings.slice(0, 4),
      undergroundParkings: undergroundParkings.slice(0, 4),
      surfaceCount: surfaceParkings.length,
      undergroundCount: undergroundParkings.length,
      osmParkingCount,
    }
    const nearbyParking = surfaceParkings[0] && surfaceParkings[0].distM <= 180
      ? surfaceParkings[0]
      : (undergroundParkings[0] && undergroundParkings[0].distM <= 180 ? undergroundParkings[0] : null)

    const primaryLandUse = resolveLandUseContext(clickCoords, router.poiGrid)
    const primaryEconomics = estimateScenarioLandEconomics({
      coordsWgs84: clickCoords,
      zoneId: zoneId || 'zone_north',
      roadDistM: snap ? Math.round(snap.distM) : 100,
      hasParkingSupport: Boolean(nearbyParking),
      landUseContext: primaryLandUse,
      stationConfig: normalizedStationConfig,
    })

    const checks = [
      {
        key: 'boundary',
        label: '行政区划核验',
        passed: insideBoundary,
        isSoft: false,
        detail: insideBoundary
          ? `自选落点位于${zoneMeta?.code || '魏都区'}（网格 ${targetHex?.gridId || '—'}）`
          : '自选落点超出魏都区研究边界',
      },
      {
        key: 'spacing',
        label: '既有站避让',
        // 显示距离可取整，判定必须使用原始米数。
        passed: nearestStationDistM >= safeStationClearanceM,
        isSoft: false,
        detail: nearestStation
          ? `距最近既有公开站「${nearestStation.name}」${roundedStationDist} m`
          : '周边无紧邻既有公开站',
      },
      {
        key: 'road_access',
        label: '普通道路接入',
        passed: Boolean(snap),
        isSoft: false,
        detail: snap ? '自选落点可接入普通道路' : '自选落点无法接入普通道路',
      },
    ]
    const blockReasons = checks.filter(check => !check.isSoft && !check.passed).map(check => check.detail)
    const feasible = blockReasons.length === 0
    const travelMinutes = {}
    if (feasible) {
      const nodeCosts = runReverseNodeCosts(snap, router, safeScenario, MAX_EXPLORE_SEC)
      if (nodeCosts) {
        for (const h of router.hexItems) {
          if (!h.extendedSnap) continue
          const sec = computeTravelSecondsFromSnap(
            h.extendedSnap, snap, nodeCosts, router.routableEdges, safeScenario,
          )
          if (sec <= MAX_EXPLORE_SEC) travelMinutes[h.gridId] = roundTo(sec / 60, 1)
        }
      }
    }

    return {
      pinExact: true,
      clickCoordinates: clickCoords,
      coordinates: clickCoords,
      searchRadiusM: safeRadiusM,
      roadCorridorM: safeRoadCorridorM,
      stationClearanceM: safeStationClearanceM,
      stationConfig: normalizedStationConfig,
      nearbyCarriers,
      landUseContext: primaryLandUse,
      ...primaryEconomics,
      scenarioKey: safeScenario,
      travelLimitMinutes: FIXED_TRAVEL_LIMIT_MIN,
      insideBoundary,
      zoneId,
      zoneCode: zoneMeta?.code || null,
      gridId: insideBoundary ? (targetHex?.gridId || null) : null,
      feasible,
      verdictKey: feasible ? 'feasible_pending' : 'blocked',
      verdictLabel: feasible ? '自选空地落点 · 待踏勘' : blockReasons[0],
      checks,
      blockReasons,
      snapDistM: snap ? Math.round(snap.distM) : null,
      snappedRoadName: snap?.roadName || null,
      nearestExistingStation: nearestStation ? {
        id: nearestStation.id,
        name: nearestStation.name,
        distM: roundedStationDist,
      } : null,
      nearbyParking,
      parkingsInBuildableCount: surfaceParkings.length + undergroundParkings.length,
      travelMinutes,
    }
  }

  // 预筛探索圆及退距缓冲内的遥感建筑、河湖水体、居住区用地、禁建区与加油站安全红线
  const localBuildings = []
  const localWaters = []
  const localResidentialPolys = []
  const localRestrictedPolys = []
  const localResidentialPois = []
  const localFuelHazards = []
  if (safeExcludeBuildings) {
    const bPad = safeRadiusM + buildingSetbackM + 40
    for (const poly of router.buildingPolys || []) {
      if (poly.maxX < cx - bPad || poly.minX > cx + bPad || poly.maxY < cy - bPad || poly.minY > cy + bPad) continue
      localBuildings.push(poly)
    }
    const wPad = safeRadiusM + WATER_SETBACK_M + 40
    for (const poly of router.waterPolys || []) {
      if (poly.maxX < cx - wPad || poly.minX > cx + wPad || poly.maxY < cy - wPad || poly.minY > cy + wPad) continue
      localWaters.push(poly)
    }
    const resPad = safeRadiusM + residentialPolySetbackM + 40
    if (excludeResidentialZones) {
      for (const poly of router.residentialPolys || []) {
        if (poly.maxX < cx - resPad || poly.minX > cx + resPad || poly.maxY < cy - resPad || poly.minY > cy + resPad) continue
        localResidentialPolys.push(poly)
      }
    }
    const poiResPad = safeRadiusM + residentialPoiRadiusM + 40
    for (const rp of router.residentialPois || []) {
      if (Math.hypot(rp.x - cx, rp.y - cy) <= poiResPad) localResidentialPois.push(rp)
    }
    const rstPad = safeRadiusM + RESTRICTED_LANDUSE_SETBACK_M + 40
    for (const poly of router.restrictedLandusePolys || []) {
      if (poly.maxX < cx - rstPad || poly.minX > cx + rstPad || poly.maxY < cy - rstPad || poly.minY > cy + rstPad) continue
      localRestrictedPolys.push(poly)
    }
    const fuelPad = safeRadiusM + FUEL_STATION_SETBACK_M + 40
    for (const fp of router.fuelHazardPoints || []) {
      if (Math.hypot(fp.x - cx, fp.y - cy) <= fuelPad) localFuelHazards.push(fp)
    }
  }

  // 预筛探索圆及外扩缓冲内的既有公开站与普通非高速/高速路段，使精细场扫描保持毫秒级响应
  const nearbyStations = []
  for (const st of router.availableBaseStations) {
    const [sx, sy] = toMeters(st.coordsWgs84)
    const d = Math.hypot(sx - cx, sy - cy)
    if (d <= safeRadiusM + safeStationClearanceM + 200) {
      nearbyStations.push({ st, x: sx, y: sy })
    }
  }

  // 收集探索范围 + 道路可达范围内的非高速普通道路与高速主线几何段（附带 S06 场景拥堵 TTI）
  const segHits = router.segGrid.queryBoxRadius(cx, cy, safeRadiusM + Math.max(safeRoadCorridorM, MOTORWAY_SETBACK_M) + 60)
  const normalRoadSegments = []
  const motorwaySegments = []
  const allRoadSegments = []
  for (const entry of segHits) {
    const seg = entry.item
    allRoadSegments.push(seg)
    let hasNormal = false
    let hasMotorway = false
    let maxTti = 1
    for (const idx of seg.edgeIndices) {
      const edge = router.routableEdges[idx]
      const hw = edge?.highway || ''
      if (hw === 'motorway' || hw === 'motorway_link') {
        hasMotorway = true
      } else {
        hasNormal = true
        const tti = edge?.ttiByScenario?.[safeScenario] ?? 1
        if (tti > maxTti) maxTti = tti
      }
    }
    if (hasNormal) normalRoadSegments.push({ seg, tti: maxTti })
    if (hasMotorway && !hasNormal) motorwaySegments.push(seg)
  }

  // 1. 构建精细栅格上的连续可建性有符号距离场（sdf <= 0 表示扣除建筑/水体后且满足附加条件的可建空白区）
  const step = safeRadiusM <= 1050 ? SCAN_CELL_STEP_M : (safeRadiusM <= 1600 ? 30 : 38)
  const halfExtent = safeRadiusM + step * 2
  const minX = cx - halfExtent
  const minY = cy - halfExtent
  const cols = Math.ceil((halfExtent * 2) / step)
  const rows = cols
  const sdfField = new Float32Array(cols * rows)

  let totalInCircleCells = 0
  let insideBoundaryCells = 0
  let blockedByBuildingCells = 0
  let blockedByWaterCells = 0
  let blockedByResidentialCells = 0
  let blockedByHazardCells = 0
  let blockedByStationCells = 0
  let blockedByRoadCells = 0
  let blockedByPriceCells = 0
  let blockedByCongestionCells = 0
  let buildableCells = 0
  const buildableSamples = []

  for (let r = 0; r < rows; r += 1) {
    const py = minY + (r + 0.5) * step
    for (let c = 0; c < cols; c += 1) {
      const px = minX + (c + 0.5) * step
      const idx = r * cols + c
      const distFromCenter = Math.hypot(px - cx, py - cy)
      const dCircle = distFromCenter - safeRadiusM
      if (dCircle > step * 1.5) {
        sdfField[idx] = dCircle
        continue
      }

      const ptWgs = fromMeters([px, py])
      const inBoundary = isPointInsideBoundary(ptWgs, router.boundaryGeoJSON)
      const dBoundary = inBoundary ? -120 : 140

      // 优先扣除遥感提取建筑物（含站型消防与回转退距）与河湖水体
      let dBuilding = -200
      if (safeExcludeBuildings && localBuildings.length > 0) {
        let minBuildingSignedDist = Infinity
        for (let i = 0; i < localBuildings.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, localBuildings[i], buildingSetbackM + step)
          if (sd < minBuildingSignedDist) minBuildingSignedDist = sd
        }
        if (Number.isFinite(minBuildingSignedDist)) {
          dBuilding = buildingSetbackM - minBuildingSignedDist
        }
      }

      let dWater = -200
      if (safeExcludeBuildings && localWaters.length > 0) {
        let minWaterSignedDist = Infinity
        for (let i = 0; i < localWaters.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, localWaters[i], WATER_SETBACK_M + step)
          if (sd < minWaterSignedDist) minWaterSignedDist = sd
        }
        if (Number.isFinite(minWaterSignedDist)) {
          dWater = WATER_SETBACK_M - minWaterSignedDist
        }
      }

      // 扣除居住区内部用地与小区核心区（标准中型/大型超充严禁建于居住区内部）
      let dResidential = -200
      if (safeExcludeBuildings) {
        if (excludeResidentialZones && localResidentialPolys.length > 0) {
          let minResPolySd = Infinity
          for (let i = 0; i < localResidentialPolys.length; i += 1) {
            const sd = signedDistanceToMetricPolygon(px, py, localResidentialPolys[i], residentialPolySetbackM + step)
            if (sd < minResPolySd) minResPolySd = sd
          }
          if (Number.isFinite(minResPolySd)) {
            dResidential = Math.max(dResidential, residentialPolySetbackM - minResPolySd)
          }
        }
        if (localResidentialPois.length > 0) {
          let minResPoiDist = Infinity
          for (let i = 0; i < localResidentialPois.length; i += 1) {
            const d = Math.hypot(px - localResidentialPois[i].x, py - localResidentialPois[i].y)
            if (d < minResPoiDist) minResPoiDist = d
          }
          if (Number.isFinite(minResPoiDist)) {
            dResidential = Math.max(dResidential, residentialPoiRadiusM - minResPoiDist)
          }
        }
      }

      // 扣除铁路/军事/墓园/宗教禁建用地与加油站 50m 安全红线
      let dHazard = -200
      if (safeExcludeBuildings) {
        if (localRestrictedPolys.length > 0) {
          let minRstSd = Infinity
          for (let i = 0; i < localRestrictedPolys.length; i += 1) {
            const sd = signedDistanceToMetricPolygon(px, py, localRestrictedPolys[i], RESTRICTED_LANDUSE_SETBACK_M + step)
            if (sd < minRstSd) minRstSd = sd
          }
          if (Number.isFinite(minRstSd)) {
            dHazard = Math.max(dHazard, RESTRICTED_LANDUSE_SETBACK_M - minRstSd)
          }
        }
        if (localFuelHazards.length > 0) {
          let minFuelDist = Infinity
          for (let i = 0; i < localFuelHazards.length; i += 1) {
            const d = Math.hypot(px - localFuelHazards[i].x, py - localFuelHazards[i].y)
            if (d < minFuelDist) minFuelDist = d
          }
          if (Number.isFinite(minFuelDist)) {
            dHazard = Math.max(dHazard, FUEL_STATION_SETBACK_M - minFuelDist)
          }
        }
      }

      let minStationDist = Infinity
      for (let i = 0; i < nearbyStations.length; i += 1) {
        const s = nearbyStations[i]
        const d = Math.hypot(px - s.x, py - s.y)
        if (d < minStationDist) minStationDist = d
      }
      const dStation = Number.isFinite(minStationDist)
        ? safeStationClearanceM - minStationDist
        : -200

      let minNormalRoadDist = Infinity
      let nearestRoadTti = 1
      const roadPad = safeRoadCorridorM + step * 2
      for (let i = 0; i < normalRoadSegments.length; i += 1) {
        const { seg, tti } = normalRoadSegments[i]
        if (
          px < seg.minX - roadPad
          || px > seg.maxX + roadPad
          || py < seg.minY - roadPad
          || py > seg.maxY + roadPad
        ) {
          continue
        }
        const info = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by)
        if (info.dist < minNormalRoadDist) {
          minNormalRoadDist = info.dist
          nearestRoadTti = tti
        }
      }
      const dRoad = Number.isFinite(minNormalRoadDist)
        ? minNormalRoadDist - safeRoadCorridorM
        : 240

      let minMotorwayDist = Infinity
      const motorwayPad = MOTORWAY_SETBACK_M + step * 2
      for (let i = 0; i < motorwaySegments.length; i += 1) {
        const seg = motorwaySegments[i]
        if (
          px < seg.minX - motorwayPad
          || px > seg.maxX + motorwayPad
          || py < seg.minY - motorwayPad
          || py > seg.maxY + motorwayPad
        ) {
          continue
        }
        const info = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by)
        if (info.dist < minMotorwayDist) minMotorwayDist = info.dist
      }
      const dMotorway = Number.isFinite(minMotorwayDist)
        ? MOTORWAY_SETBACK_M - minMotorwayDist
        : -200

      // 附加条件 1：最高参考地价上限动态裁切蓝区
      let dPrice = -200
      if (safeMaxLandPricePerM2 != null) {
        const cellPrice = estimateCellScenarioLandPrice(ptWgs, Number.isFinite(minNormalRoadDist) ? minNormalRoadDist : 120)
        dPrice = ((cellPrice - safeMaxLandPricePerM2) / 300) * step * 2.4
      }

      // 附加条件 2：避开高峰拥堵路段（TTI > 1.9）
      const dCongestion = (safeAvoidCongestedRoads && nearestRoadTti > CONGESTED_ROAD_TTI_THRESHOLD)
        ? 45
        : -200

      const sdf = Math.max(
        dCircle,
        dBoundary,
        dBuilding,
        dWater,
        dResidential,
        dHazard,
        dStation,
        dRoad,
        dMotorway,
        dPrice,
        dCongestion,
      )
      sdfField[idx] = sdf

      if (dCircle <= 0) {
        totalInCircleCells += 1
        if (inBoundary) {
          insideBoundaryCells += 1
          if (dBuilding > 0) blockedByBuildingCells += 1
          if (dWater > 0) blockedByWaterCells += 1
          if (dResidential > 0) blockedByResidentialCells += 1
          if (dHazard > 0) blockedByHazardCells += 1
          if (dStation > 0) blockedByStationCells += 1
          if (dRoad > 0) blockedByRoadCells += 1
          if (dPrice > 0) blockedByPriceCells += 1
          if (dCongestion > 0) blockedByCongestionCells += 1
        }
        if (sdf <= 0) {
          buildableCells += 1
          buildableSamples.push({
            px,
            py,
            coords: [roundTo(ptWgs[0], 6), roundTo(ptWgs[1], 6)],
            sdf,
            roadDistM: minNormalRoadDist,
            roadTti: nearestRoadTti,
            distFromCenter,
          })
        }
      }
    }
  }

  // 2. 使用 Marching Squares 提取零锯齿光滑可建设区域轮廓（自动支持多片区与建筑/既有站避让内洞）
  const cornerToLngLat = (gc, gr) => {
    const x = minX + gc * step
    const y = minY + gr * step
    const [outLng, outLat] = fromMeters([x, y])
    return [roundTo(outLng, 6), roundTo(outLat, 6)]
  }
  const rawBuildableGeometry = buildableCells >= 2
    ? buildSmoothIsochroneGeometry(sdfField, cols, rows, 0, cornerToLngLat, {
      outsideFallback: 180,
      smoothIterations: 2,
      epsilon: 0.25,
      minRingArea: 0.05,
    })
    : null

  const cellAreaKm2 = (step * step) / 1_000_000
  const searchAreaKm2 = roundTo((Math.PI * safeRadiusM * safeRadiusM) / 1_000_000, 3)

  // 3. 筛选落入可建设范围内的真实高德公共停车场 POI（同样尊重建筑/水体与既有站退距）
  const parkingsInBuildable = []
  for (const park of router.parkingPois) {
    const [pkX, pkY] = toMeters(park.coordinates)
    const dCenter = Math.hypot(pkX - cx, pkY - cy)
    if (dCenter > safeRadiusM) continue
    if (!isPointInsideBoundary(park.coordinates, router.boundaryGeoJSON)) continue

    let minStDist = Infinity
    for (const s of nearbyStations) {
      const d = Math.hypot(pkX - s.x, pkY - s.y)
      if (d < minStDist) minStDist = d
    }
    if (minStDist < safeStationClearanceM) continue

    const snap = snapMetricPoint(pkX, pkY, safeRoadCorridorM, router.segGrid, router.routableEdges, {
      excludeMotorway: true,
    })
    if (!snap) continue

    parkingsInBuildable.push({
      id: park.id,
      name: park.name,
      address: park.address,
      coordinates: park.coordinates,
      distFromClickM: Math.round(dCenter),
      snap,
    })
  }
  parkingsInBuildable.sort((a, b) => a.distFromClickM - b.distFromClickM)

  // 4. 先为每一处提取出的轮廓计算真实面积、地价、停车载体与站型适配性，并按附加条件实时过滤轮廓与重建蓝区几何
  const rawContourRegions = []
  if (rawBuildableGeometry) {
    const polyList = rawBuildableGeometry.type === 'MultiPolygon'
      ? rawBuildableGeometry.coordinates
      : (rawBuildableGeometry.type === 'Polygon' ? [rawBuildableGeometry.coordinates] : [])

    for (let i = 0; i < polyList.length; i += 1) {
      const rings = polyList[i]
      const outerRing = rings?.[0]
      if (!Array.isArray(outerRing) || outerRing.length < 3) continue
      const areaM2 = computePolygonRingsAreaM2(rings)
      if (areaM2 < 40) continue

      let centerWgs84 = computeRingCentroidWgs84(outerRing) || clickCoords
      if (!pointInPolygonRings(centerWgs84, rings)) {
        const insideSample = buildableSamples.find(sm => pointInPolygonRings(sm.coords, rings))
        if (insideSample) centerWgs84 = insideSample.coords
      }

      const [rmx, rmy] = toMeters(centerWgs84)
      const rHex = findNearestGrid(centerWgs84, router.hexItems)
      const rZoneId = rHex?.zoneId || classifyWeiduInternalZone(centerWgs84[0], centerWgs84[1])
      const rZoneMeta = (activeRegionContext.zones || WEIDU_INTERNAL_ZONES).find(z => z.id === rZoneId) || null
      const rSnap = snapMetricPoint(rmx, rmy, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
        excludeMotorway: true,
      })

      let rNearestStation = null
      let rNearestStationDist = Infinity
      for (const st of router.availableBaseStations) {
        const d = metricDistance(centerWgs84, st.coordsWgs84)
        if (d < rNearestStationDist) {
          rNearestStationDist = d
          rNearestStation = st
        }
      }

      const regionParking = parkingsInBuildable.find(pk => (
        pointInPolygonRings(pk.coordinates, rings) || metricDistance(pk.coordinates, centerWgs84) <= 140
      )) || null
      const landUseContext = resolveLandUseContext(centerWgs84, router.poiGrid)
      const economics = estimateScenarioLandEconomics({
        coordsWgs84: centerWgs84,
        zoneId: rZoneId,
        roadDistM: rSnap ? Math.round(rSnap.distM) : 90,
        hasParkingSupport: Boolean(regionParking),
        landUseContext,
        stationConfig: normalizedStationConfig,
      })

      const fitsStationArea = areaM2 >= normalizedStationConfig.requiredAreaM2
      const regionSample = buildableSamples.find(sm => pointInPolygonRings(sm.coords, rings))
      rawContourRegions.push({
        centerWgs84,
        areaM2,
        areaWanM2: roundTo(areaM2 / 10000, 2),
        zoneId: rZoneId,
        zoneCode: rZoneMeta?.code || '魏都区',
        gridId: rHex?.gridId || null,
        snappedRoadName: rSnap?.roadName || '片区支路',
        roadDistM: rSnap ? Math.round(rSnap.distM) : null,
        roadTti: regionSample ? roundTo(regionSample.roadTti, 2) : null,
        nearestStationName: rNearestStation?.name || null,
        nearestStationDistM: Number.isFinite(rNearestStationDist) ? Math.round(rNearestStationDist) : null,
        nearbyParkingName: regionParking?.name || null,
        regionParking,
        landUseContext,
        fitsStationArea,
        areaFitNote: fitsStationArea
          ? `面积满足${normalizedStationConfig.tierLabel}（需 ≥${normalizedStationConfig.requiredAreaM2} ㎡）`
          : `局部轮廓偏小（需 ≥${normalizedStationConfig.requiredAreaM2} ㎡，建议改微型站或并块）`,
        stationConfig: normalizedStationConfig,
        ...economics,
        ringsWgs84: rings,
      })
    }
  }

  // 按站型面积、公共停车场载体与参考地价上限对轮廓做一致性二次筛选，使主图蓝区与面板列表 100% 同步变化
  const survivingRawRegions = rawContourRegions.filter((reg) => {
    if (safeOnlyFitArea && !reg.fitsStationArea) return false
    if (safeRequireParkingOnly && !reg.nearbyParkingName) return false
    if (safeMaxLandPricePerM2 != null && reg.estimatedLandPricePerM2 > safeMaxLandPricePerM2) return false
    return true
  })

  const contourRegions = survivingRawRegions.map((reg, idx) => {
    const regionIndex = idx + 1
    const { regionParking: _omit, ...rest } = reg
    return {
      ...rest,
      regionId: `R${regionIndex}`,
      regionIndex,
      label: `可建轮廓 #${regionIndex}`,
    }
  })

  const regionFilteredOutCount = rawContourRegions.length - contourRegions.length
  const buildableGeometry = contourRegions.length === 0
    ? null
    : (contourRegions.length === 1
      ? { type: 'Polygon', coordinates: contourRegions[0].ringsWgs84 }
      : { type: 'MultiPolygon', coordinates: contourRegions.map(r => r.ringsWgs84) })

  const totalSurvivingAreaM2 = contourRegions.reduce((acc, r) => acc + r.areaM2, 0)
  const buildableAreaKm2 = contourRegions.length > 0
    ? roundTo(totalSurvivingAreaM2 / 1_000_000, 3)
    : 0
  const buildableSharePct = searchAreaKm2 > 0
    ? roundTo(Math.min(100, (buildableAreaKm2 / searchAreaKm2) * 100), 1)
    : 0
  const buildableRegionCount = contourRegions.length

  // 5. 在最终 surviving 轮廓内部自动优选最佳落点（优先轮廓内真实高德停车场；否则挑选轮廓内道路接入优、居中开阔、10 分钟可达最多的点）
  const candidateProbes = []
  const survivingParkings = survivingRawRegions
    .map(r => r.regionParking)
    .filter(Boolean)
    .filter((pk, idx, arr) => arr.findIndex(x => x.id === pk.id) === idx)

  for (const park of survivingParkings.slice(0, 2)) {
    candidateProbes.push({
      coords: park.coordinates,
      snap: park.snap,
      nearbyParking: {
        id: park.id,
        name: park.name,
        address: park.address,
        distM: park.distFromClickM,
      },
      isParking: true,
    })
  }

  const isInSurvivingContour = (coords) => (
    contourRegions.some(reg => pointInPolygonRings(coords, reg.ringsWgs84))
  )

  const sortedSamples = buildableSamples
    .filter(sm => contourRegions.length > 0 && isInSurvivingContour(sm.coords))
    .sort((a, b) => (
      (a.roadDistM * 1.4 + a.distFromCenter * 0.45 + a.sdf * 0.5)
      - (b.roadDistM * 1.4 + b.distFromCenter * 0.45 + b.sdf * 0.5)
    ))
  const chosenSampleProbes = []
  for (const sm of sortedSamples) {
    if (chosenSampleProbes.length >= 3) break
    const tooClose = chosenSampleProbes.some(p => Math.hypot(p.px - sm.px, p.py - sm.py) < 220)
    if (tooClose) continue
    const snap = snapMetricPoint(sm.px, sm.py, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
      excludeMotorway: true,
    })
    if (!snap) continue
    chosenSampleProbes.push({ ...sm, snap })
    candidateProbes.push({
      coords: sm.coords,
      snap,
      nearbyParking: null,
      isParking: false,
    })
  }

  // 若精细采样点稀疏但仍有通过筛选的大块轮廓，补用轮廓中心点作为探针避免误判不可建
  if (candidateProbes.length === 0 && contourRegions.length > 0) {
    for (const reg of contourRegions.slice(0, 2)) {
      const [rmx, rmy] = toMeters(reg.centerWgs84)
      const snap = snapMetricPoint(rmx, rmy, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
        excludeMotorway: true,
      })
      if (!snap) continue
      candidateProbes.push({
        coords: reg.centerWgs84,
        snap,
        nearbyParking: null,
        isParking: false,
      })
    }
  }

  let bestProbeResult = null
  for (const probe of candidateProbes) {
    const nodeCosts = runReverseNodeCosts(probe.snap, router, safeScenario, MAX_EXPLORE_SEC)
    if (!nodeCosts) continue
    const travelMinutes = {}
    let reachable10MinCount = 0
    for (const h of router.hexItems) {
      if (!h.extendedSnap) continue
      const sec = computeTravelSecondsFromSnap(
        h.extendedSnap,
        probe.snap,
        nodeCosts,
        router.routableEdges,
        safeScenario,
      )
      if (sec <= MAX_EXPLORE_SEC) {
        const mins = roundTo(sec / 60, 1)
        travelMinutes[h.gridId] = mins
        if (sec <= TRAVEL_LIMIT_SEC) reachable10MinCount += 1
      }
    }
    const probeScore = reachable10MinCount * 10 + (probe.isParking ? 15 : 0) - probe.snap.distM * 0.02
    if (!bestProbeResult || probeScore > bestProbeResult.score) {
      bestProbeResult = {
        ...probe,
        travelMinutes,
        reachable10MinCount,
        score: probeScore,
      }
    }
  }

  const feasible = Boolean(buildableGeometry && bestProbeResult)
  const recommendedCoords = bestProbeResult ? bestProbeResult.coords : clickCoords
  const targetHex = findNearestGrid(recommendedCoords, router.hexItems)
  const insideAnyBoundary = insideBoundaryCells > 0
  const zoneId = insideAnyBoundary
    ? (targetHex?.zoneId || classifyWeiduInternalZone(recommendedCoords[0], recommendedCoords[1]))
    : null
  const zoneMeta = (activeRegionContext.zones || WEIDU_INTERNAL_ZONES).find(z => z.id === zoneId) || null

  // 计算推荐点（或点击点）距最近既有公开站的距离用于证据说明
  let nearestStation = null
  let nearestStationDistM = Infinity
  for (const st of router.availableBaseStations) {
    const d = metricDistance(recommendedCoords, st.coordsWgs84)
    if (d < nearestStationDistM) {
      nearestStationDistM = d
      nearestStation = st
    }
  }
  const roundedStationDist = Number.isFinite(nearestStationDistM) ? Math.round(nearestStationDistM) : null
  const onlyMotorwayInCircle = normalRoadSegments.length === 0 && allRoadSegments.length > 0
  const blockedByBuildingPct = insideBoundaryCells > 0
    ? roundTo((blockedByBuildingCells / insideBoundaryCells) * 100, 1)
    : 0
  const blockedByWaterPct = insideBoundaryCells > 0
    ? roundTo((blockedByWaterCells / insideBoundaryCells) * 100, 1)
    : 0
  const blockedByResidentialPct = insideBoundaryCells > 0
    ? roundTo((blockedByResidentialCells / insideBoundaryCells) * 100, 1)
    : 0

  // 选点后查看周边可用停车载体（地上公共停车场 + 地下车库/地下室 + OSM 停车设施），不作为前置过滤约束
  const [recX, recY] = toMeters(recommendedCoords)
  const surfaceParkings = []
  const undergroundParkings = []
  for (const park of router.parkingPois) {
    const d = Math.round(metricDistance(recommendedCoords, park.coordinates))
    if (d > 450) continue
    const item = {
      id: park.id,
      name: park.name,
      address: park.address,
      distM: d,
      kind: park.carrierKind || 'surface',
      coordinates: park.coordinates,
    }
    if (item.kind === 'underground') undergroundParkings.push(item)
    else surfaceParkings.push(item)
  }
  surfaceParkings.sort((a, b) => a.distM - b.distM)
  undergroundParkings.sort((a, b) => a.distM - b.distM)
  let osmParkingCount = 0
  for (const op of router.osmParkingPoints || []) {
    if (Math.hypot(op.x - recX, op.y - recY) <= 350) osmParkingCount += 1
  }
  const nearbyCarriers = {
    searchRadiusM: 450,
    surfaceParkings: surfaceParkings.slice(0, 4),
    undergroundParkings: undergroundParkings.slice(0, 4),
    surfaceCount: surfaceParkings.length,
    undergroundCount: undergroundParkings.length,
    osmParkingCount,
  }

  const checks = [
    {
      key: 'boundary',
      label: '探索范围边界',
      passed: insideAnyBoundary,
      isSoft: false,
      detail: insideAnyBoundary
        ? `半径 ${safeRadiusM} m 范围落入${zoneMeta?.code || '魏都区'}（含有效区内地块 ${roundTo((insideBoundaryCells / Math.max(1, totalInCircleCells)) * 100, 0)}%）`
        : `半径 ${safeRadiusM} m 探索范围完全超出许昌市魏都区边界`,
    },
    {
      key: 'remote_sensing_clear',
      label: '遥感建筑与水体剔除',
      passed: !safeExcludeBuildings || feasible || blockedByBuildingCells + blockedByWaterCells < insideBoundaryCells,
      isSoft: false,
      detail: safeExcludeBuildings
        ? `已依据遥感轮廓扣除 ${localBuildings.length} 栋建筑（退距 ${buildingSetbackM}m，占 ${blockedByBuildingPct}%）与 ${localWaters.length} 处水体（占 ${blockedByWaterPct}%）`
        : '当前已临时关闭建筑与水体自动剔除（仅作范围对照）',
    },
    {
      key: 'residential_zone',
      label: '居住区与安全红线避让',
      passed: !safeExcludeBuildings || feasible || blockedByResidentialCells + blockedByHazardCells < insideBoundaryCells,
      isSoft: false,
      detail: excludeResidentialZones
        ? `中大型站点已自动避让 ${localResidentialPolys.length} 处居住区地块与 ${localResidentialPois.length} 处小区核心（占 ${blockedByResidentialPct}%），并扣除加油站 50m 与禁建红线`
        : `微型便民站允许社区边缘配建，已扣除小区核心点、加油站 50m 与铁路/军事等禁建红线`,
    },
    {
      key: 'buildable_contour',
      label: '可建设空白轮廓',
      passed: feasible,
      isSoft: false,
      detail: feasible
        ? `已勾勒 ${buildableRegionCount} 处可建设空白区，合计 ${roundTo(buildableAreaKm2 * 100, 1)} 万㎡（占探索圆 ${buildableSharePct}%）`
        : (onlyMotorwayInCircle
          ? `范围内仅邻近高速主线，未识别出可开口接入的普通道路可建区`
          : (safeMaxLandPricePerM2 != null || safeRequireParkingOnly || safeAvoidCongestedRoads
            ? `已按当前附加条件收紧，范围内暂无同时满足的空白可建区`
            : `范围内已剔除建筑与居住区内部，暂无满足${normalizedStationConfig.tierLabel}的可建空白地块`)),
    },
    {
      key: 'spacing',
      label: '既有站避让',
      passed: feasible || blockedByStationCells < insideBoundaryCells,
      isSoft: false,
      detail: blockedByStationCells > 0
        ? `已自动挖空周边既有站 ${safeStationClearanceM} m 避让圈（占 ${roundTo((blockedByStationCells / Math.max(1, totalInCircleCells)) * 100, 0)}%），推荐落点距最近站 ${roundedStationDist ?? '—'} m`
        : (nearestStation
          ? `范围内无既有站冲突，距最近既有站「${nearestStation.name}」${roundedStationDist} m`
          : '范围内无紧邻既有公开充电站'),
    },
  ]

  const blockReasons = checks.filter(c => !c.isSoft && !c.passed).map(c => c.detail)

  const primaryLandUse = resolveLandUseContext(recommendedCoords, router.poiGrid)
  const primaryEconomics = estimateScenarioLandEconomics({
    coordsWgs84: recommendedCoords,
    zoneId: zoneId || 'zone_north',
    roadDistM: bestProbeResult ? Math.round(bestProbeResult.snap.distM) : 100,
    hasParkingSupport: Boolean(bestProbeResult?.nearbyParking || survivingParkings[0]),
    landUseContext: primaryLandUse,
    stationConfig: normalizedStationConfig,
  })

  return {
    clickCoordinates: clickCoords,
    coordinates: recommendedCoords,
    searchRadiusM: safeRadiusM,
    roadCorridorM: safeRoadCorridorM,
    stationClearanceM: safeStationClearanceM,
    searchAreaKm2,
    buildableAreaKm2,
    buildableSharePct,
    buildableRegionCount,
    buildableGeometry,
    contourRegions,
    stationConfig: normalizedStationConfig,
    activeConstraints: {
      excludeBuildings: safeExcludeBuildings,
      buildingSetbackM,
      maxLandPricePerM2: safeMaxLandPricePerM2,
      onlyFitArea: safeOnlyFitArea,
      requireParkingOnly: safeRequireParkingOnly,
      avoidCongestedRoads: safeAvoidCongestedRoads,
    },
    remoteSensingStats: {
      excludeBuildings: safeExcludeBuildings,
      excludeResidentialZones,
      excludedBuildingCount: localBuildings.length,
      excludedWaterCount: localWaters.length,
      excludedResidentialCount: localResidentialPolys.length,
      excludedResidentialPoiCount: localResidentialPois.length,
      excludedHazardCount: localRestrictedPolys.length + localFuelHazards.length,
      buildingSetbackM,
      blockedByBuildingPct,
      blockedByWaterPct,
      blockedByResidentialPct,
      blockedByPriceCells,
      blockedByCongestionCells,
      totalDistrictBuildings: router.buildingPolys?.length || 0,
      totalDistrictWaters: router.waterPolys?.length || 0,
    },
    nearbyCarriers,
    landUseContext: primaryLandUse,
    ...primaryEconomics,
    scenarioKey: safeScenario,
    travelLimitMinutes: FIXED_TRAVEL_LIMIT_MIN,
    insideBoundary: insideAnyBoundary,
    zoneId,
    zoneCode: zoneMeta?.code || null,
    gridId: insideAnyBoundary ? (targetHex?.gridId || null) : null,
    feasible,
    verdictKey: feasible ? 'feasible_pending' : 'blocked',
    verdictLabel: feasible
      ? `已识别可建空白区（${roundTo(buildableAreaKm2 * 100, 1)} 万㎡）`
      : `半径 ${safeRadiusM} m 内无满足条件的可建区`,
    checks,
    blockReasons,
    snapDistM: bestProbeResult ? Math.round(bestProbeResult.snap.distM) : null,
    snappedRoadName: bestProbeResult?.snap?.roadName || null,
    nearestExistingStation: nearestStation ? {
      id: nearestStation.id,
      name: nearestStation.name,
      distM: roundedStationDist,
    } : null,
    nearbyParking: bestProbeResult?.nearbyParking || survivingParkings[0] || null,
    parkingsInBuildableCount: survivingParkings.length,
    travelMinutes: bestProbeResult?.travelMinutes || {},
  }
}

function buildPolygonSpatialBuckets(polys, cellSizeM = 300) {
  const buckets = new Map()
  for (const poly of polys || []) {
    if (!poly) continue
    const minCx = Math.floor(poly.minX / cellSizeM)
    const maxCx = Math.floor(poly.maxX / cellSizeM)
    const minCy = Math.floor(poly.minY / cellSizeM)
    const maxCy = Math.floor(poly.maxY / cellSizeM)
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const key = `${cx}:${cy}`
        let list = buckets.get(key)
        if (!list) {
          list = []
          buckets.set(key, list)
        }
        list.push(poly)
      }
    }
  }
  return { cellSize: cellSizeM, buckets }
}

function queryPolygonBuckets(index, x, y, padM = 80) {
  const minCx = Math.floor((x - padM) / index.cellSize)
  const maxCx = Math.floor((x + padM) / index.cellSize)
  const minCy = Math.floor((y - padM) / index.cellSize)
  const maxCy = Math.floor((y + padM) / index.cellSize)
  const seen = new Set()
  const out = []
  for (let cx = minCx; cx <= maxCx; cx += 1) {
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const list = index.buckets.get(`${cx}:${cy}`)
      if (!list) continue
      for (const poly of list) {
        if (seen.has(poly)) continue
        seen.add(poly)
        out.push(poly)
      }
    }
  }
  return out
}

const districtBuildableCache = new Map()

// 全魏都区可建空间总览：复用与单点扫描一致的遥感建筑/水体/安全红线/既有站避让/路网走廊约束，
// 一次性提取全区连续光滑可建轮廓，供「可建空间」模式一键高亮整个地图的可建区域。
export function evaluateDistrictBuildableOverview({
  region = DEFAULT_REGION_ID,
  scenario = 'weekday_morning',
  stationClearanceM = DEFAULT_STATION_CLEARANCE_M,
  roadCorridorM = BUILDABLE_ROAD_CORRIDOR_M,
  stationTier = 'standard',
  excludeBuildings = true,
  avoidCongestedRoads = false,
} = {}) {
  const router = getSiteSelectionRouter(region)
  const safeScenario = typeof scenario === 'string' && scenario.trim() ? scenario.trim() : 'weekday_morning'
  const safeStationClearanceM = Math.max(
    MIN_EXISTING_STATION_CLEARANCE_M,
    Math.min(MAX_STATION_CLEARANCE_M, Math.round(Number(stationClearanceM) || DEFAULT_STATION_CLEARANCE_M)),
  )
  const safeRoadCorridorM = Math.max(
    MIN_ROAD_CORRIDOR_M,
    Math.min(MAX_ROAD_CORRIDOR_M, Math.round(Number(roadCorridorM) || BUILDABLE_ROAD_CORRIDOR_M)),
  )
  const safeExcludeBuildings = Boolean(excludeBuildings)
  const safeAvoidCongestedRoads = Boolean(avoidCongestedRoads)
  const normalizedStationConfig = normalizeStationConfig({ tier: stationTier })
  // 与单点可建性评估保持同一站型退距和居住区避让口径
  const buildingSetbackM = computeBuildingSetbackM(normalizedStationConfig)
  const excludeResidentialZones = normalizedStationConfig.tier !== 'micro'
  const residentialPolySetbackM = normalizedStationConfig.tier === 'hub' ? 20 : 10

  const cacheKey = [
    router.regionId || DEFAULT_REGION_ID,
    safeScenario,
    safeStationClearanceM,
    safeRoadCorridorM,
    normalizedStationConfig.tier,
    safeExcludeBuildings ? 1 : 0,
    safeAvoidCongestedRoads ? 1 : 0,
  ].join('|')
  if (districtBuildableCache.has(cacheKey)) {
    return districtBuildableCache.get(cacheKey)
  }

  if (!router.buildingBucketIndex) {
    router.buildingBucketIndex = buildPolygonSpatialBuckets(router.buildingPolys, 300)
    router.waterBucketIndex = buildPolygonSpatialBuckets(router.waterPolys, 400)
    router.residentialBucketIndex = buildPolygonSpatialBuckets(router.residentialPolys, 350)
    router.restrictedBucketIndex = buildPolygonSpatialBuckets(router.restrictedLandusePolys, 350)
    router.stationGridIndex = new SpatialGrid(600)
    for (const st of router.availableBaseStations || []) {
      const [sx, sy] = toMeters(st.coordsWgs84)
      router.stationGridIndex.insertPoint(sx, sy, { st, x: sx, y: sy })
    }
  }

  const boundaryPolys = indexGeoJsonPolygonsMetric(router.boundaryGeoJSON)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const bp of boundaryPolys) {
    if (bp.minX < minX) minX = bp.minX
    if (bp.minY < minY) minY = bp.minY
    if (bp.maxX > maxX) maxX = bp.maxX
    if (bp.maxY > maxY) maxY = bp.maxY
  }

  const step = 90
  minX -= step * 2
  minY -= step * 2
  maxX += step * 2
  maxY += step * 2
  const cols = Math.ceil((maxX - minX) / step)
  const rows = Math.ceil((maxY - minY) / step)
  const sdfField = new Float32Array(cols * rows)

  let insideBoundaryCells = 0
  let buildableCells = 0

  for (let r = 0; r < rows; r += 1) {
    const py = minY + (r + 0.5) * step
    for (let c = 0; c < cols; c += 1) {
      const px = minX + (c + 0.5) * step
      const idx = r * cols + c
      const ptWgs = fromMeters([px, py])
      if (!isPointInsideBoundary(ptWgs, router.boundaryGeoJSON)) {
        sdfField[idx] = 220
        continue
      }
      insideBoundaryCells += 1

      let dBuilding = -200
      if (safeExcludeBuildings) {
        const bCandidates = queryPolygonBuckets(router.buildingBucketIndex, px, py, buildingSetbackM + step)
        let minSd = Infinity
        for (let i = 0; i < bCandidates.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, bCandidates[i], buildingSetbackM + step)
          if (sd < minSd) minSd = sd
        }
        if (Number.isFinite(minSd)) dBuilding = buildingSetbackM - minSd
      }

      let dWater = -200
      if (safeExcludeBuildings) {
        const wCandidates = queryPolygonBuckets(router.waterBucketIndex, px, py, WATER_SETBACK_M + step)
        let minWd = Infinity
        for (let i = 0; i < wCandidates.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, wCandidates[i], WATER_SETBACK_M + step)
          if (sd < minWd) minWd = sd
        }
        if (Number.isFinite(minWd)) dWater = WATER_SETBACK_M - minWd
      }

      let dResidential = -200
      if (safeExcludeBuildings && excludeResidentialZones) {
        const resCandidates = queryPolygonBuckets(router.residentialBucketIndex, px, py, residentialPolySetbackM + step)
        let minRd = Infinity
        for (let i = 0; i < resCandidates.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, resCandidates[i], residentialPolySetbackM + step)
          if (sd < minRd) minRd = sd
        }
        if (Number.isFinite(minRd)) dResidential = residentialPolySetbackM - minRd
      }

      let dHazard = -200
      if (safeExcludeBuildings) {
        const rstCandidates = queryPolygonBuckets(router.restrictedBucketIndex, px, py, RESTRICTED_LANDUSE_SETBACK_M + step)
        for (let i = 0; i < rstCandidates.length; i += 1) {
          const sd = signedDistanceToMetricPolygon(px, py, rstCandidates[i], RESTRICTED_LANDUSE_SETBACK_M + step)
          if (RESTRICTED_LANDUSE_SETBACK_M - sd > dHazard) dHazard = RESTRICTED_LANDUSE_SETBACK_M - sd
        }
        for (let i = 0; i < (router.fuelHazardPoints || []).length; i += 1) {
          const fp = router.fuelHazardPoints[i]
          const val = FUEL_STATION_SETBACK_M - Math.hypot(px - fp.x, py - fp.y)
          if (val > dHazard) dHazard = val
        }
      }

      let dStation = -200
      const stHits = router.stationGridIndex.queryRadius(px, py, safeStationClearanceM + step)
      for (let i = 0; i < stHits.length; i += 1) {
        const val = safeStationClearanceM - Math.hypot(px - stHits[i].x, py - stHits[i].y)
        if (val > dStation) dStation = val
      }

      let minNormalRoadDist = Infinity
      let nearestRoadTti = 1
      const segHits = router.segGrid.queryBoxRadius(px, py, safeRoadCorridorM + step * 2)
      for (let i = 0; i < segHits.length; i += 1) {
        const seg = segHits[i].item
        let hasNormal = false
        let maxTti = 1
        for (const eIdx of seg.edgeIndices) {
          const edge = router.routableEdges[eIdx]
          const hw = edge?.highway || ''
          if (hw !== 'motorway' && hw !== 'motorway_link') {
            hasNormal = true
            const tti = edge?.ttiByScenario?.[safeScenario] ?? 1
            if (tti > maxTti) maxTti = tti
          }
        }
        if (!hasNormal) continue
        const d = pointToSegmentInfo(px, py, seg.ax, seg.ay, seg.bx, seg.by).dist
        if (d < minNormalRoadDist) {
          minNormalRoadDist = d
          nearestRoadTti = maxTti
        }
      }
      const dRoad = Number.isFinite(minNormalRoadDist) ? minNormalRoadDist - safeRoadCorridorM : 220
      const dCongestion = safeAvoidCongestedRoads && nearestRoadTti > CONGESTED_ROAD_TTI_THRESHOLD ? 60 : -120

      const sdf = Math.max(-90, dBuilding, dWater, dResidential, dHazard, dStation, dRoad, dCongestion)
      sdfField[idx] = sdf
      if (sdf <= 0) buildableCells += 1
    }
  }

  const cornerToLngLat = (gc, gr) => {
    const x = minX + gc * step
    const y = minY + gr * step
    const [outLng, outLat] = fromMeters([x, y])
    return [roundTo(outLng, 6), roundTo(outLat, 6)]
  }
  const buildableGeometry = buildableCells >= 2
    ? buildSmoothIsochroneGeometry(sdfField, cols, rows, 0, cornerToLngLat, {
      outsideFallback: 220,
      smoothIterations: 1,
      epsilon: 0.28,
      minRingArea: 0.08,
    })
    : null

  const polyList = !buildableGeometry
    ? []
    : (buildableGeometry.type === 'MultiPolygon'
      ? buildableGeometry.coordinates
      : (buildableGeometry.type === 'Polygon' ? [buildableGeometry.coordinates] : []))
  let totalAreaM2 = 0
  for (const rings of polyList) {
    totalAreaM2 += computePolygonRingsAreaM2(rings)
  }

  const cellAreaKm2 = (step * step) / 1_000_000
  const districtAreaKm2 = roundTo(insideBoundaryCells * cellAreaKm2, 2)
  const buildableAreaKm2 = roundTo(totalAreaM2 / 1_000_000, 2)
  const buildableSharePct = districtAreaKm2 > 0
    ? roundTo(Math.min(100, (buildableAreaKm2 / districtAreaKm2) * 100), 1)
    : 0

  const result = {
    scenarioKey: safeScenario,
    stepM: step,
    districtAreaKm2,
    buildableAreaKm2,
    buildableSharePct,
    buildableRegionCount: polyList.length,
    buildableGeometry,
  }
  districtBuildableCache.set(cacheKey, result)
  return result
}
