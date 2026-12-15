import fs from 'node:fs'
import path from 'node:path'
import coordtransform from 'coordtransform'
import { hexAreaKm2, pointInPolygonRings } from '../../frontend/src/features/map/models/hexGrid.js'
import { isValidRegionId } from './source-paths.mjs'

// 外部多城市标准数据包体检与尺度推荐模块：
// 1. 定义外部数据包（region.json + 必填四件套 + 可选 3D/水系/红线/变电站）的统一解析与校验口径；
// 2. 在耗时 ETL 执行前先完成文件、坐标系、边界内外比例与缺失值规矩体检；
// 3. 按研究区真实面积与站点/路网规模自动给出自适应网格边长、泰森采样步长、候选点上限与缩放级别，
//    确保从小示范区到大城市（数百至上千 km²）均能稳定构建与流畅运行。

const EARTH_RADIUS_M = 6371008.8
export const VALID_POI_CATEGORIES = new Set(['residential', 'work', 'commercial', 'leisure', 'public_service'])
export const ALLOWED_ANALYSIS_GRID_SIDES_M = [500, 800, 1000, 1500, 2000]

export function parseCsvRows(csvText) {
  const lines = String(csvText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(line => line.trim().length > 0)
  if (lines.length === 0) return []

  function splitLine(line) {
    const cells = []
    let current = ''
    let inQuotes = false
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = !inQuotes
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim())
        current = ''
      } else {
        current += ch
      }
    }
    cells.push(current.trim())
    return cells
  }

  const headers = splitLine(lines[0])
  const rows = []
  for (let r = 1; r < lines.length; r += 1) {
    const values = splitLine(lines[r])
    if (values.every(v => v === '')) continue
    const row = {}
    headers.forEach((header, idx) => {
      row[header] = values[idx] ?? ''
    })
    rows.push(row)
  }
  return rows
}

function parseStrictCoordNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

export function normalizeCoordToWgs84(lng, lat, coordSystem = 'WGS84') {
  const numLng = parseStrictCoordNumber(lng)
  const numLat = parseStrictCoordNumber(lat)
  if (numLng === null || numLat === null) return null
  if (numLng < -180 || numLng > 180 || numLat < -90 || numLat > 90) return null

  const crs = String(coordSystem || 'WGS84').trim().toUpperCase()
  if (crs === 'GCJ-02' || crs === 'GCJ02' || crs === 'AMAP') {
    const [wLng, wLat] = coordtransform.gcj02towgs84(numLng, numLat)
    return [Number(wLng.toFixed(6)), Number(wLat.toFixed(6))]
  }
  if (crs === 'BD-09' || crs === 'BD09') {
    const [gLng, gLat] = coordtransform.bd09togcj02(numLng, numLat)
    const [wLng, wLat] = coordtransform.gcj02towgs84(gLng, gLat)
    return [Number(wLng.toFixed(6)), Number(wLat.toFixed(6))]
  }
  return [Number(numLng.toFixed(6)), Number(numLat.toFixed(6))]
}

export function extractBoundaryPolygons(boundaryGeoJSON) {
  const polygons = []
  const visit = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      node.features.forEach(visit)
    } else if (node.type === 'Feature') {
      visit(node.geometry)
    } else if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      node.geometries.forEach(visit)
    } else if (node.type === 'Polygon' && Array.isArray(node.coordinates)) {
      polygons.push(node.coordinates)
    } else if (node.type === 'MultiPolygon' && Array.isArray(node.coordinates)) {
      for (const poly of node.coordinates) {
        if (Array.isArray(poly)) polygons.push(poly)
      }
    }
  }
  visit(boundaryGeoJSON)
  return polygons
}

/**
 * 估算研究区边界的平面近似面积（km²）、跨度（km）与 WGS84 包围盒。
 */
export function estimateBoundaryGeometryStats(boundaryGeoJSON) {
  const polygons = extractBoundaryPolygons(boundaryGeoJSON)
  if (polygons.length === 0) return null

  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const poly of polygons) {
    for (const ring of poly) {
      for (const pt of ring) {
        if (!Array.isArray(pt) || pt.length < 2) continue
        const lng = Number(pt[0])
        const lat = Number(pt[1])
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
        if (lng < minLng) minLng = lng
        if (lat < minLat) minLat = lat
        if (lng > maxLng) maxLng = lng
        if (lat > maxLat) maxLat = lat
      }
    }
  }
  if (!Number.isFinite(minLng)) return null

  const centerLng = (minLng + maxLng) / 2
  const centerLat = (minLat + maxLat) / 2
  const mPerDegLat = (Math.PI * EARTH_RADIUS_M) / 180
  const mPerDegLng = mPerDegLat * Math.cos((centerLat * Math.PI) / 180)
  const toMeters = ([lng, lat]) => [(lng - centerLng) * mPerDegLng, (lat - centerLat) * mPerDegLat]

  const ringAreaM2 = (ring) => {
    if (!Array.isArray(ring) || ring.length < 3) return 0
    let sum = 0
    for (let i = 0; i < ring.length; i += 1) {
      const [x1, y1] = toMeters(ring[i])
      const [x2, y2] = toMeters(ring[(i + 1) % ring.length])
      sum += x1 * y2 - x2 * y1
    }
    return Math.abs(sum) / 2
  }

  let totalAreaM2 = 0
  for (const poly of polygons) {
    if (!poly.length) continue
    let area = ringAreaM2(poly[0])
    for (let i = 1; i < poly.length; i += 1) {
      area -= ringAreaM2(poly[i])
    }
    totalAreaM2 += Math.max(0, area)
  }

  const widthKm = ((maxLng - minLng) * mPerDegLng) / 1000
  const heightKm = ((maxLat - minLat) * mPerDegLat) / 1000
  const diagonalKm = Math.hypot(widthKm, heightKm)

  return {
    areaKm2: Number((totalAreaM2 / 1_000_000).toFixed(2)),
    widthKm: Number(widthKm.toFixed(2)),
    heightKm: Number(heightKm.toFixed(2)),
    diagonalKm: Number(diagonalKm.toFixed(2)),
    bbox: { minLng, minLat, maxLng, maxLat, centerLng, centerLat },
    centerWgs84: [Number(centerLng.toFixed(5)), Number(centerLat.toFixed(5))],
    polygonCount: polygons.length,
  }
}

function snapAnalysisGridSideM(rawValue) {
  const num = Number(rawValue)
  if (!Number.isFinite(num) || num <= 0) return null
  return ALLOWED_ANALYSIS_GRID_SIDES_M.reduce((best, cur) => (
    Math.abs(cur - num) < Math.abs(best - num) ? cur : best
  ), ALLOWED_ANALYSIS_GRID_SIDES_M[0])
}

/**
 * 按研究区面积、跨度与站点数推荐大城市自适应构建参数。
 * 小研究区（<= 180 km²）保持 500m 网格与完整单站等时圈，完全兼容魏都/龙子湖既有口径；
 * 中大型城市自动放宽网格边长、泰森采样步长与候选上限，避免 OOM 与单文件过大。
 */
export function recommendRegionScaleProfile({
  areaKm2 = 0,
  diagonalKm = 0,
  stationCount = 0,
  buildingCount = 0,
  overrides = {},
} = {}) {
  const safeArea = Number.isFinite(areaKm2) && areaKm2 > 0 ? areaKm2 : 10
  const safeDiag = Number.isFinite(diagonalKm) && diagonalKm > 0 ? diagonalKm : Math.sqrt(safeArea * 2)
  const safeStations = Math.max(0, Number(stationCount) || 0)
  const safeBuildings = Math.max(0, Number(buildingCount) || 0)

  let scaleTier = 'district'
  let analysisGridSideM = 500
  let voronoiCellSizeM = 80
  let maxCandidates = 10

  if (safeArea <= 30) {
    scaleTier = 'mini'
    analysisGridSideM = 500
    voronoiCellSizeM = 60
    maxCandidates = 10
  } else if (safeArea <= 180) {
    scaleTier = 'district'
    analysisGridSideM = 500
    voronoiCellSizeM = 80
    maxCandidates = 12
  } else if (safeArea <= 600) {
    scaleTier = 'city'
    analysisGridSideM = 1000
    voronoiCellSizeM = 150
    maxCandidates = 20
  } else if (safeArea <= 1500) {
    scaleTier = 'megacity'
    analysisGridSideM = 1500
    voronoiCellSizeM = 200
    maxCandidates = 28
  } else {
    scaleTier = 'megacity'
    analysisGridSideM = 2000
    voronoiCellSizeM = 260
    maxCandidates = 36
  }

  let defaultZoom = 12
  if (safeDiag <= 6) defaultZoom = 14
  else if (safeDiag <= 14) defaultZoom = 13
  else if (safeDiag <= 28) defaultZoom = 12
  else if (safeDiag <= 55) defaultZoom = 11
  else defaultZoom = 10

  const customGrid = snapAnalysisGridSideM(overrides.analysisGridSideM)
  if (customGrid) analysisGridSideM = customGrid

  const customCell = Number(overrides.voronoiCellSizeM)
  if (Number.isFinite(customCell) && customCell >= 40 && customCell <= 500) {
    voronoiCellSizeM = Math.round(customCell)
  }

  const customMaxCand = Number(overrides.maxCandidates)
  if (Number.isFinite(customMaxCand) && customMaxCand >= 4 && customMaxCand <= 60) {
    maxCandidates = Math.round(customMaxCand)
  }

  const customZoom = Number(overrides.defaultZoom)
  if (Number.isFinite(customZoom) && customZoom >= 8 && customZoom <= 16) {
    defaultZoom = Math.round(customZoom)
  }

  const estimatedGridCount = Math.max(1, Math.round(safeArea / hexAreaKm2(analysisGridSideM)))
  const isLargeCity = safeArea > 180 || safeStations > 300 || safeBuildings > 50000
  const embedStationIsochrones = typeof overrides.embedStationIsochrones === 'boolean'
    ? overrides.embedStationIsochrones
    : safeStations <= 300

  return {
    scaleTier,
    isLargeCity,
    analysisGridSideM,
    voronoiCellSizeM,
    maxCandidates,
    defaultZoom,
    estimatedGridCount,
    embedStationIsochrones,
  }
}

/**
 * 读取外部数据包目录内的可选 region.json 元信息文件。
 */
export function readRegionMetaJson(inputDir) {
  const metaPath = path.join(inputDir, 'region.json')
  if (!fs.existsSync(metaPath)) {
    return { exists: false, path: metaPath, data: null, error: null }
  }
  try {
    const raw = fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, path: metaPath, data: null, error: 'region.json 根节点必须为 JSON 对象' }
    }
    return { exists: true, path: metaPath, data: parsed, error: null }
  } catch (err) {
    return { exists: true, path: metaPath, data: null, error: `region.json 解析失败：${err.message}` }
  }
}

function readJsonFileSafe(filePath, label) {
  try {
    const stat = fs.statSync(filePath)
    if (stat.size > 480 * 1024 * 1024) {
      return {
        data: null,
        sizeBytes: stat.size,
        error: `${label} 文件体积 ${(stat.size / 1024 / 1024).toFixed(1)} MB 超过单文件安全读取上限（480 MB），请先按区县切分或转为 Shapefile`,
      }
    }
    const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
    return { data: JSON.parse(text), sizeBytes: stat.size, error: null }
  } catch (err) {
    return { data: null, sizeBytes: 0, error: `读取 ${label} 失败：${err.message}` }
  }
}

function resolveOptionalPath(inputDir, candidates) {
  for (const name of candidates) {
    const full = path.join(inputDir, name)
    if (fs.existsSync(full)) return full
  }
  return null
}

function detectSwappedCoord(lng, lat) {
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) > 90 && Math.abs(lng) <= 90
}

/**
 * 对外部标准数据包目录执行导入前体检（不修改任何磁盘文件）。
 * 支持必填四件套 + 可选 region.json + 可选建筑/水系/选址红线/变电站图层。
 */
export function validateRegionInputDir(inputDir, overrides = {}) {
  const errors = []
  const warnings = []
  const resolvedDir = path.resolve(String(inputDir || ''))

  if (!inputDir || !fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
    return {
      ok: false,
      inputDir: resolvedDir,
      errors: [`输入目录不存在或不是有效文件夹：${resolvedDir}`],
      warnings,
      detectedFiles: {},
      stats: null,
      scaleProfile: null,
      resolvedConfig: null,
    }
  }

  // 1. 读取可选 region.json 并与命令行覆盖参数合并
  const metaRes = readRegionMetaJson(resolvedDir)
  if (metaRes.error) errors.push(metaRes.error)
  const meta = metaRes.data || {}

  const regionId = String(overrides.regionId ?? meta.region_id ?? meta.id ?? '').trim()
  const regionName = String(overrides.regionName ?? meta.name ?? '').trim()
  const city = String(overrides.city ?? meta.city ?? '').trim()
  const district = String(overrides.district ?? meta.district ?? '').trim()
  const rawEv = overrides.evTotalVehicles ?? meta.ev_total_vehicles
  const evTotalVehicles = Number.isFinite(Number(rawEv)) && Number(rawEv) > 0 ? Number(rawEv) : null

  if (!regionId) {
    errors.push('缺少研究区 ID（请在 region.json 填写 region_id 或通过 --region-id 传入）')
  } else if (!isValidRegionId(regionId)) {
    errors.push(`研究区 ID 不合法「${regionId}」：仅允许小写字母、数字、下划线与短横线，且须以字母或数字开头`)
  }
  if (!regionName) {
    errors.push('缺少研究区名称（请在 region.json 填写 name 或通过 --name 传入）')
  }
  if (evTotalVehicles === null) {
    warnings.push('未提供有效电动车保有量 ev_total_vehicles，导入时将按面积估算或回退默认值 3200（建议在 region.json 中明确填写）')
  }

  // 2. 探测必填四件套与可选增强文件
  const boundaryPath = resolveOptionalPath(resolvedDir, ['boundary.geojson'])
  const roadsGeoPath = resolveOptionalPath(resolvedDir, ['roads.geojson'])
  const roadsShpPath = resolveOptionalPath(resolvedDir, ['roads.shp'])
  const roadsDbfPath = resolveOptionalPath(resolvedDir, ['roads.dbf'])
  const poisGeoPath = resolveOptionalPath(resolvedDir, ['pois.geojson'])
  const poisCsvPath = resolveOptionalPath(resolvedDir, ['pois.csv'])
  const stationsGeoPath = resolveOptionalPath(resolvedDir, ['stations.geojson'])
  const stationsCsvPath = resolveOptionalPath(resolvedDir, ['stations.csv'])

  const buildingsPath = resolveOptionalPath(resolvedDir, ['buildings.geojson', 'city3d_buildings.geojson'])
  const waterPath = resolveOptionalPath(resolvedDir, ['water.geojson', 'city3d_water.geojson'])
  const sitingContextPath = resolveOptionalPath(resolvedDir, ['siting_context.geojson'])
  const substationsPointsPath = resolveOptionalPath(resolvedDir, ['substations_points.geojson', 'substations.geojson'])
  const substationsPolygonsPath = resolveOptionalPath(resolvedDir, ['substations_polygons.geojson'])

  const detectedFiles = {
    regionMeta: metaRes.exists ? metaRes.path : null,
    boundary: boundaryPath,
    roads: roadsGeoPath || (roadsShpPath && roadsDbfPath ? roadsShpPath : null),
    roadsFormat: roadsGeoPath ? 'geojson' : (roadsShpPath && roadsDbfPath ? 'shapefile' : null),
    pois: poisGeoPath || poisCsvPath,
    poisFormat: poisGeoPath ? 'geojson' : (poisCsvPath ? 'csv' : null),
    stations: stationsGeoPath || stationsCsvPath,
    stationsFormat: stationsGeoPath ? 'geojson' : (stationsCsvPath ? 'csv' : null),
    buildings: buildingsPath,
    water: waterPath,
    sitingContext: sitingContextPath,
    substationsPoints: substationsPointsPath,
    substationsPolygons: substationsPolygonsPath,
  }

  if (!boundaryPath) errors.push('缺少必填文件：boundary.geojson')
  if (!detectedFiles.roads) {
    errors.push('缺少必填路网文件：roads.geojson（或配套的 roads.shp + roads.dbf）')
  }
  if (!detectedFiles.pois) errors.push('缺少必填 POI 文件：pois.csv 或 pois.geojson')
  if (!detectedFiles.stations) errors.push('缺少必填充电站文件：stations.csv 或 stations.geojson')

  // 3. 校验研究区边界
  let boundaryStats = null
  let boundaryPolygons = []
  if (boundaryPath) {
    const bRes = readJsonFileSafe(boundaryPath, 'boundary.geojson')
    if (bRes.error) {
      errors.push(bRes.error)
    } else {
      boundaryPolygons = extractBoundaryPolygons(bRes.data)
      boundaryStats = estimateBoundaryGeometryStats(bRes.data)
      if (!boundaryStats || boundaryPolygons.length === 0) {
        errors.push('boundary.geojson 中未找到有效的 Polygon / MultiPolygon 要素')
      } else {
        const { minLng, maxLng, minLat, maxLat } = boundaryStats.bbox
        if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) {
          errors.push('boundary.geojson 坐标超出 WGS84 合法经纬度范围 [-180..180, -90..90]，请确认不是投影米制坐标')
        }
        if (boundaryStats.areaKm2 < 0.2) {
          warnings.push(`研究区边界估算面积偏小（${boundaryStats.areaKm2} km²），请核对坐标单位是否为 WGS84 度`)
        }
      }
    }
  }

  // 4. 校验 POI 数据
  let poiTotalRows = 0
  let poiValidCount = 0
  let poiInsideCount = 0
  let poiInvalidCategoryCount = 0
  let poiSwappedCount = 0
  if (detectedFiles.pois) {
    if (detectedFiles.poisFormat === 'geojson') {
      const pRes = readJsonFileSafe(poisGeoPath, 'pois.geojson')
      if (pRes.error) {
        errors.push(pRes.error)
      } else if (!Array.isArray(pRes.data?.features)) {
        errors.push('pois.geojson 缺少 features 数组')
      } else {
        poiTotalRows = pRes.data.features.length
        for (const feat of pRes.data.features) {
          const cat = String(feat?.properties?.category || '').trim()
          const coords = feat?.geometry?.coordinates
          if (!VALID_POI_CATEGORIES.has(cat)) {
            poiInvalidCategoryCount += 1
            continue
          }
          if (!Array.isArray(coords) || coords.length < 2) continue
          if (detectSwappedCoord(Number(coords[0]), Number(coords[1]))) {
            poiSwappedCount += 1
            continue
          }
          const norm = normalizeCoordToWgs84(coords[0], coords[1], feat?.properties?.coord_system || 'WGS84')
          if (!norm) continue
          poiValidCount += 1
          if (boundaryPolygons.length === 0 || boundaryPolygons.some(rings => pointInPolygonRings(norm, rings))) {
            poiInsideCount += 1
          }
        }
      }
    } else {
      try {
        const rows = parseCsvRows(fs.readFileSync(poisCsvPath, 'utf8'))
        poiTotalRows = rows.length
        if (rows.length === 0) {
          errors.push('pois.csv 不包含任何数据行')
        } else {
          const sampleKeys = new Set(Object.keys(rows[0]))
          for (const reqCol of ['category', 'lng', 'lat']) {
            if (!sampleKeys.has(reqCol)) {
              errors.push(`pois.csv 缺少必填列：${reqCol}`)
            }
          }
          for (const row of rows) {
            const cat = String(row.category || '').trim()
            if (!VALID_POI_CATEGORIES.has(cat)) {
              poiInvalidCategoryCount += 1
              continue
            }
            if (detectSwappedCoord(Number(row.lng), Number(row.lat))) {
              poiSwappedCount += 1
              continue
            }
            const norm = normalizeCoordToWgs84(row.lng, row.lat, row.coord_system)
            if (!norm) continue
            poiValidCount += 1
            if (boundaryPolygons.length === 0 || boundaryPolygons.some(rings => pointInPolygonRings(norm, rings))) {
              poiInsideCount += 1
            }
          }
        }
      } catch (err) {
        errors.push(`读取 pois.csv 失败：${err.message}`)
      }
    }

    if (poiSwappedCount > 0) {
      errors.push(`POI 数据发现 ${poiSwappedCount} 条疑似经纬度写反（|lat| > 90），请确认顺序为 lng(经度), lat(纬度)`)
    }
    if (poiInvalidCategoryCount > 0) {
      warnings.push(`POI 数据有 ${poiInvalidCategoryCount}/${poiTotalRows} 条分类不在 5 类规范枚举内（residential/work/commercial/leisure/public_service），导入时将被自动跳过`)
    }
    if (poiValidCount === 0 && poiTotalRows > 0) {
      errors.push('POI 数据无有效可用点位，无法计算需求网格')
    } else if (boundaryPolygons.length > 0 && poiInsideCount === 0 && poiValidCount > 0) {
      errors.push('全部有效 POI 均落在研究区边界之外，请检查边界文件与 POI 坐标系是否一致')
    } else if (poiValidCount > 0 && poiInsideCount / poiValidCount < 0.5) {
      warnings.push(`仅 ${poiInsideCount}/${poiValidCount} 条 POI 落在研究区边界内（低于 50%），请确认边界或坐标系是否匹配`)
    }
  }

  // 5. 校验充电站数据（含缺失值不填零提醒）
  let stationTotalRows = 0
  let stationValidCount = 0
  let stationInsideCount = 0
  let stationZeroGunSuspects = 0
  let stationSwappedCount = 0
  if (detectedFiles.stations) {
    if (detectedFiles.stationsFormat === 'geojson') {
      const sRes = readJsonFileSafe(stationsGeoPath, 'stations.geojson')
      if (sRes.error) {
        errors.push(sRes.error)
      } else if (!Array.isArray(sRes.data?.features)) {
        errors.push('stations.geojson 缺少 features 数组')
      } else {
        stationTotalRows = sRes.data.features.length
        for (const feat of sRes.data.features) {
          const coords = feat?.geometry?.coordinates
          if (!Array.isArray(coords) || coords.length < 2) continue
          if (detectSwappedCoord(Number(coords[0]), Number(coords[1]))) {
            stationSwappedCount += 1
            continue
          }
          const norm = normalizeCoordToWgs84(coords[0], coords[1], feat?.properties?.coord_system || 'WGS84')
          if (!norm) continue
          stationValidCount += 1
          if (boundaryPolygons.length === 0 || boundaryPolygons.some(rings => pointInPolygonRings(norm, rings))) {
            stationInsideCount += 1
          }
        }
      }
    } else {
      try {
        const rows = parseCsvRows(fs.readFileSync(stationsCsvPath, 'utf8'))
        stationTotalRows = rows.length
        if (rows.length === 0) {
          errors.push('stations.csv 不包含任何数据行')
        } else {
          const sampleKeys = new Set(Object.keys(rows[0]))
          for (const reqCol of ['name', 'lng', 'lat']) {
            if (!sampleKeys.has(reqCol)) {
              errors.push(`stations.csv 缺少必填列：${reqCol}`)
            }
          }
          for (const row of rows) {
            if (detectSwappedCoord(Number(row.lng), Number(row.lat))) {
              stationSwappedCount += 1
              continue
            }
            const norm = normalizeCoordToWgs84(row.lng, row.lat, row.coord_system)
            if (!norm) continue
            stationValidCount += 1
            if (boundaryPolygons.length === 0 || boundaryPolygons.some(rings => pointInPolygonRings(norm, rings))) {
              stationInsideCount += 1
            }
            const dcText = String(row.dc_guns ?? '').trim()
            const acText = String(row.ac_guns ?? '').trim()
            if (dcText === '0' && acText === '0') {
              stationZeroGunSuspects += 1
            }
          }
        }
      } catch (err) {
        errors.push(`读取 stations.csv 失败：${err.message}`)
      }
    }

    if (stationSwappedCount > 0) {
      errors.push(`充电站数据发现 ${stationSwappedCount} 条疑似经纬度写反（|lat| > 90）`)
    }
    if (stationValidCount === 0 && stationTotalRows > 0) {
      errors.push('充电站数据无有效坐标点位')
    } else if (boundaryPolygons.length > 0 && stationInsideCount === 0 && stationValidCount > 0) {
      errors.push('全部充电站均落在研究区边界之外，请核对坐标与边界匹配关系')
    }
    if (stationZeroGunSuspects > 0) {
      warnings.push(`检测到 ${stationZeroGunSuspects} 座站点的 dc_guns 与 ac_guns 同时为 0；按项目口径，资料缺失必须留空（null）而非填 0`)
    }
  }

  // 6. 校验路网与可选建筑文件基本信息
  let roadFeatureCount = null
  if (detectedFiles.roadsFormat === 'geojson') {
    const rRes = readJsonFileSafe(roadsGeoPath, 'roads.geojson')
    if (rRes.error) {
      errors.push(rRes.error)
    } else if (!Array.isArray(rRes.data?.features) || rRes.data.features.length === 0) {
      errors.push('roads.geojson 缺少有效的道路 features')
    } else {
      roadFeatureCount = rRes.data.features.length
      const hasClassCount = rRes.data.features.slice(0, 200).filter(f => f?.properties?.highway || f?.properties?.fclass).length
      if (hasClassCount === 0) {
        errors.push('roads.geojson 前 200 条要素均缺少 highway 或 fclass 道路等级属性，无法赋速建模')
      }
    }
  }

  let buildingCount = 0
  if (buildingsPath) {
    const bldStat = fs.statSync(buildingsPath)
    if (bldStat.size > 150 * 1024 * 1024) {
      warnings.push(`buildings.geojson 体积达 ${(bldStat.size / 1024 / 1024).toFixed(1)} MB，大城市模式下 3D 沙盘将自动切换为 1.6km 视口局部裁剪`)
      buildingCount = Math.round(bldStat.size / 600)
    } else {
      const bldRes = readJsonFileSafe(buildingsPath, 'buildings.geojson')
      if (bldRes.error) warnings.push(bldRes.error)
      else buildingCount = Array.isArray(bldRes.data?.features) ? bldRes.data.features.length : 0
    }
  }

  // 7. 推荐大城市尺度与合并最终配置
  const scaleProfile = boundaryStats
    ? recommendRegionScaleProfile({
      areaKm2: boundaryStats.areaKm2,
      diagonalKm: boundaryStats.diagonalKm,
      stationCount: stationInsideCount || stationValidCount,
      buildingCount,
      overrides: {
        analysisGridSideM: overrides.analysisGridSideM ?? meta.analysis_grid_side_m ?? meta.grid_side_m,
        voronoiCellSizeM: overrides.voronoiCellSizeM ?? meta.voronoi_cell_m,
        maxCandidates: overrides.maxCandidates ?? meta.max_candidates,
        defaultZoom: overrides.defaultZoom ?? meta.default_zoom,
        embedStationIsochrones: overrides.embedStationIsochrones ?? meta.embed_station_isochrones,
      },
    })
    : null

  if (scaleProfile?.isLargeCity) {
    warnings.push(
      `检测到中大型城市规模（面积 ${boundaryStats.areaKm2} km²，${stationInsideCount} 站）：`
      + `已自动启用自适应尺度（分析网格 ${scaleProfile.analysisGridSideM}m ≈ ${scaleProfile.estimatedGridCount} 格，`
      + `泰森步长 ${scaleProfile.voronoiCellSizeM}m，候选上限 ${scaleProfile.maxCandidates} 处，`
      + `${scaleProfile.embedStationIsochrones ? '保留单站等时圈' : '精简单站等时圈以防文件膨胀'}）`,
    )
  }

  const economics = meta.economics && typeof meta.economics === 'object' && !Array.isArray(meta.economics)
    ? meta.economics
    : null

  const resolvedConfig = {
    regionId,
    regionName,
    city,
    district,
    evTotalVehicles: evTotalVehicles ?? Math.max(3200, Math.round((boundaryStats?.areaKm2 || 12) * 180)),
    isSimulated: overrides.isSimulated !== undefined
      ? Boolean(overrides.isSimulated)
      : (typeof meta.is_simulated === 'boolean' ? meta.is_simulated : true),
    description: String(overrides.description ?? meta.description ?? '').trim(),
    economics,
  }

  return {
    ok: errors.length === 0,
    inputDir: resolvedDir,
    errors,
    warnings,
    detectedFiles,
    stats: {
      boundary: boundaryStats,
      poiTotalRows,
      poiValidCount,
      poiInsideCount,
      poiInvalidCategoryCount,
      stationTotalRows,
      stationValidCount,
      stationInsideCount,
      roadFeatureCount,
      buildingCount,
    },
    scaleProfile,
    resolvedConfig,
  }
}

export function formatValidationReport(result) {
  const lines = [
    `=== ChargeLink 外部研究区数据包体检报告 ===`,
    `输入目录：${result.inputDir}`,
    `体检结论：${result.ok ? '通过（可直接导入）' : '未通过（请先修正下列错误）'}`,
  ]
  if (result.resolvedConfig?.regionId) {
    lines.push(
      `研究区信息：${result.resolvedConfig.regionId} · ${result.resolvedConfig.regionName || '(未命名)'}`
      + `（${result.resolvedConfig.city || '未知城市'} ${result.resolvedConfig.district || ''}，保有量 ${result.resolvedConfig.evTotalVehicles} 辆）`,
    )
  }
  if (result.stats?.boundary) {
    const b = result.stats.boundary
    lines.push(
      `空间规模：面积 ${b.areaKm2} km²（${b.widthKm} × ${b.heightKm} km），中心 [${b.centerWgs84.join(', ')}]`,
      `要素统计：POI 有效 ${result.stats.poiInsideCount}/${result.stats.poiTotalRows}，`
      + `充电站界内 ${result.stats.stationInsideCount}/${result.stats.stationTotalRows}，`
      + `路段 ${result.stats.roadFeatureCount ?? 'Shapefile'}，建筑 ${result.stats.buildingCount}`,
    )
  }
  if (result.scaleProfile) {
    const sp = result.scaleProfile
    lines.push(
      `推荐尺度（${sp.scaleTier}）：分析网格 ${sp.analysisGridSideM}m（约 ${sp.estimatedGridCount} 格），`
      + `泰森步长 ${sp.voronoiCellSizeM}m，候选上限 ${sp.maxCandidates}，默认缩放 Z${sp.defaultZoom}`,
    )
  }
  if (result.errors.length > 0) {
    lines.push('', '错误（必须修复）：')
    result.errors.forEach((msg, idx) => lines.push(`  ${idx + 1}. ${msg}`))
  }
  if (result.warnings.length > 0) {
    lines.push('', '提醒（建议核对）：')
    result.warnings.forEach((msg, idx) => lines.push(`  ${idx + 1}. ${msg}`))
  }
  return lines.join('\n')
}
