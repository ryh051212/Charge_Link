import fs from 'node:fs'
import { resolveAssetFile } from './source-paths.mjs'

// 魏都区 3D 城市建模 1km 局部裁剪与内存空间索引模块：
// 1. 首次请求按受控白名单读取 08_魏都区3D城市建模（37,071 栋实测建筑、14 处分层精模、道路、水系与用地），缓存轻量化 BBox 索引；
// 2. 每次请求按给定选址经纬度与半径（600–1500m）毫秒级裁剪局部 3D 场景并返回建筑密度/高度统计，避免向浏览器传输全区 12MB 数据。

const METERS_PER_DEG_LAT = 111200
const METERS_PER_DEG_LNG = 92200

let cachedIndex = null

function computeFeatureBBox(geometry) {
  if (!geometry) return null
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity

  function visit(coords) {
    if (!Array.isArray(coords) || coords.length === 0) return
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      if (coords[0] < minLng) minLng = coords[0]
      if (coords[0] > maxLng) maxLng = coords[0]
      if (coords[1] < minLat) minLat = coords[1]
      if (coords[1] > maxLat) maxLat = coords[1]
      return
    }
    for (const child of coords) {
      visit(child)
    }
  }

  visit(geometry.coordinates)
  if (!Number.isFinite(minLng)) return null
  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    cLng: (minLng + maxLng) / 2,
    cLat: (minLat + maxLat) / 2,
  }
}

function loadIndexedGeoJSON(assetKey) {
  const filePath = resolveAssetFile(assetKey)
  if (!filePath || !fs.existsSync(filePath)) return []
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const features = Array.isArray(raw?.features) ? raw.features : []
  const indexed = []
  for (const feat of features) {
    const bbox = computeFeatureBBox(feat?.geometry)
    if (!bbox) continue
    indexed.push({ feat, bbox })
  }
  return indexed
}

function getOrBuildCity3DIndex() {
  if (cachedIndex) return cachedIndex
  cachedIndex = {
    buildings: loadIndexedGeoJSON('city3dBuildings'),
    landmarks: loadIndexedGeoJSON('city3dLandmarks'),
    roads: loadIndexedGeoJSON('city3dRoads'),
    water: loadIndexedGeoJSON('city3dWater'),
    landuse: loadIndexedGeoJSON('city3dLanduse'),
  }
  return cachedIndex
}

export function resetCity3DIndexCache() {
  cachedIndex = null
}

function intersectsBBox(a, b) {
  return !(a.maxLng < b.minLng || a.minLng > b.maxLng || a.maxLat < b.minLat || a.minLat > b.maxLat)
}

function distanceMeters(lngA, latA, lngB, latB) {
  return Math.hypot((lngA - lngB) * METERS_PER_DEG_LNG, (latA - latB) * METERS_PER_DEG_LAT)
}

export function clipLocalCity3DScene({
  lng,
  lat,
  radiusM = 1000,
} = {}) {
  const safeLng = Number(lng)
  const safeLat = Number(lat)
  if (!Number.isFinite(safeLng) || !Number.isFinite(safeLat)) {
    throw new Error('缺少有效的经纬度坐标（lng / lat）')
  }

  const clampedRadiusM = Math.max(400, Math.min(1600, Math.round(Number(radiusM) || 1000)))
  const padRadiusM = clampedRadiusM + 120
  const dLng = padRadiusM / METERS_PER_DEG_LNG
  const dLat = padRadiusM / METERS_PER_DEG_LAT
  const queryBox = {
    minLng: safeLng - dLng,
    maxLng: safeLng + dLng,
    minLat: safeLat - dLat,
    maxLat: safeLat + dLat,
  }

  const idx = getOrBuildCity3DIndex()

  // 1. 建筑：严格按中心距离 ≤ radiusM + 60m 裁剪，并同步统计高度与实名覆盖
  const buildings = []
  let namedBuildingCount = 0
  let heightSum = 0
  let maxHeightM = 0
  let tallestName = ''
  let totalFootprintAreaM2 = 0

  for (const item of idx.buildings) {
    if (!intersectsBBox(item.bbox, queryBox)) continue
    if (distanceMeters(item.bbox.cLng, item.bbox.cLat, safeLng, safeLat) > clampedRadiusM + 60) continue
    buildings.push(item.feat)
    const props = item.feat.properties || {}
    const h = typeof props.h === 'number' && Number.isFinite(props.h) ? props.h : 0
    const area = typeof props.a === 'number' && Number.isFinite(props.a) ? props.a : 0
    const name = typeof props.n === 'string' ? props.n.trim() : ''
    if (name) namedBuildingCount += 1
    heightSum += h
    totalFootprintAreaM2 += area
    if (h > maxHeightM) {
      maxHeightM = h
      tallestName = name || props.cl || ''
    }
  }

  // 2. 分层特色地标：按查询包围盒保留附近 1.25 倍半径内的全部地标体块，保证标志建筑不被切半
  const landmarkBox = {
    minLng: safeLng - dLng * 1.25,
    maxLng: safeLng + dLng * 1.25,
    minLat: safeLat - dLat * 1.25,
    maxLat: safeLat + dLat * 1.25,
  }
  const landmarks = []
  const landmarkNames = new Set()
  for (const item of idx.landmarks) {
    if (!intersectsBBox(item.bbox, landmarkBox)) continue
    landmarks.push(item.feat)
    if (item.feat.properties?.name) landmarkNames.add(item.feat.properties.name)
  }

  // 3. 道路、水系、用地：按外扩包围盒裁剪保证边界衔接完整
  const roads = idx.roads.filter(item => intersectsBBox(item.bbox, queryBox)).map(item => item.feat)
  const water = idx.water.filter(item => intersectsBBox(item.bbox, queryBox)).map(item => item.feat)
  const landuse = idx.landuse.filter(item => intersectsBBox(item.bbox, queryBox)).map(item => item.feat)

  const avgHeightM = buildings.length > 0 ? Number((heightSum / buildings.length).toFixed(1)) : 0
  const circleAreaM2 = Math.PI * clampedRadiusM * clampedRadiusM
  const buildingDensityPct = circleAreaM2 > 0
    ? Number(Math.min(100, (totalFootprintAreaM2 / circleAreaM2) * 100).toFixed(1))
    : 0

  return {
    center: [Number(safeLng.toFixed(6)), Number(safeLat.toFixed(6))],
    radiusM: clampedRadiusM,
    stats: {
      buildingCount: buildings.length,
      namedBuildingCount,
      landmarkCount: landmarkNames.size,
      landmarkNames: Array.from(landmarkNames),
      avgHeightM,
      maxHeightM: Number(maxHeightM.toFixed(1)),
      tallestName,
      buildingDensityPct,
      roadCount: roads.length,
    },
    buildings: { type: 'FeatureCollection', features: buildings },
    landmarks: { type: 'FeatureCollection', features: landmarks },
    roads: { type: 'FeatureCollection', features: roads },
    water: { type: 'FeatureCollection', features: water },
    landuse: { type: 'FeatureCollection', features: landuse },
  }
}
