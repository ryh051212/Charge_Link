import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assetRoot } from '../lib/source-paths.mjs'
import { readShapefileAsGeoJSON } from '../lib/shapefile-reader.mjs'
import { computeGeoJsonBBox } from '../lib/site-selection-router.mjs'
import { pointInPolygonRings } from '../../frontend/src/features/map/models/hexGrid.js'
import { extractBoundaryPolygons } from '../lib/region-validator.mjs'

// 本地省域 OSM Shapefile 流式裁剪器（闭环 B · local_assets 优先通道）：
// 用法：node scripts/data/clip-local-osm.mjs --boundary <boundary.geojson> --out-dir <draft_dir> [--layers roads,buildings,water,siting_context,pois] [--json]
// 若目标边界落在本地已归档 OSM Shapefile 范围内（如 Cl资产整理/ARC数据/osm/henan-*.shp），秒级流式裁剪并落盘；
// 若目标地区不在本地省域覆盖范围内，返回 matched: false，由后端自动降级至 OSM Overpass / 高德 Web API。

const ROAD_BUFFER_DEG = 0.03

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) {
      args[key] = true
    } else {
      args[key] = next
      i += 1
    }
  }
  return args
}

function findLocalOsmShpDirs(rootDir) {
  const osmRoot = path.join(rootDir, 'ARC数据', 'osm')
  if (!fs.existsSync(osmRoot)) return []
  const dirs = []
  for (const entry of fs.readdirSync(osmRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const fullDir = path.join(osmRoot, entry.name)
    if (fs.existsSync(path.join(fullDir, 'gis_osm_roads_free_1.shp'))) {
      dirs.push(fullDir)
    }
  }
  return dirs.sort()
}

function ringCentroid(geometry) {
  let coords = []
  if (geometry?.type === 'Point') return geometry.coordinates
  if (geometry?.type === 'Polygon') coords = geometry.coordinates?.[0] || []
  else if (geometry?.type === 'MultiPolygon') coords = geometry.coordinates?.[0]?.[0] || []
  if (!coords.length) return null
  let sumLng = 0
  let sumLat = 0
  for (const pt of coords) {
    sumLng += pt[0]
    sumLat += pt[1]
  }
  return [Number((sumLng / coords.length).toFixed(6)), Number((sumLat / coords.length).toFixed(6))]
}

function mapOsmFclassToCategory(sourceKind, fclass = '', type = '') {
  const f = String(fclass).toLowerCase()
  const t = String(type).toLowerCase()
  if (sourceKind === 'building') {
    if (t === 'apartments' || t === 'residential' || t === 'dormitory') return 'residential'
    if (t === 'university' || t === 'office' || t === 'commercial' || t === 'industrial') return 'work'
    if (t === 'public') return 'public_service'
    return null
  }
  if (sourceKind === 'landuse') {
    if (f === 'residential') return 'residential'
    if (f === 'commercial' || f === 'retail') return 'commercial'
    if (f === 'park' || f === 'recreation_ground') return 'leisure'
    if (f === 'industrial') return 'work'
    return null
  }
  if (['mall', 'supermarket', 'marketplace', 'restaurant', 'cafe', 'fast_food', 'bank', 'convenience'].includes(f)) {
    return 'commercial'
  }
  if (['park', 'pitch', 'sports_centre', 'attraction', 'stadium'].includes(f)) {
    return 'leisure'
  }
  if (['university', 'college', 'school', 'hospital', 'police', 'railway_station', 'bus_stop', 'parking', 'public_building', 'library'].includes(f)) {
    return 'public_service'
  }
  return null
}

function escapeCsvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`
  }
  return text
}

function clipFromLocalOsm({ boundaryPath, outDir, layers }) {
  const rootDir = assetRoot()
  const shpDirs = findLocalOsmShpDirs(rootDir)
  if (shpDirs.length === 0) {
    return { matched: false, reason: '本地 Cl资产整理/ARC数据/osm 未发现省域 OSM Shapefile', clipped: {} }
  }

  const boundaryGeoJSON = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const bbox = computeGeoJsonBBox(boundaryGeoJSON)
  const boundaryPolygons = extractBoundaryPolygons(boundaryGeoJSON)
  if (!bbox || boundaryPolygons.length === 0) {
    throw new Error('boundary.geojson 缺少有效多边形坐标')
  }

  const tightBbox = [bbox.minLng, bbox.minLat, bbox.maxLng, bbox.maxLat]
  const roadBbox = [
    bbox.minLng - ROAD_BUFFER_DEG,
    bbox.minLat - ROAD_BUFFER_DEG,
    bbox.maxLng + ROAD_BUFFER_DEG,
    bbox.maxLat + ROAD_BUFFER_DEG,
  ]

  // 逐目录探测哪个本地省域 SHP 覆盖当前边界
  let matchedDir = null
  let roadsClipped = null
  for (const dir of shpDirs) {
    const candidateRoads = readShapefileAsGeoJSON(path.join(dir, 'gis_osm_roads_free_1'), { bbox: roadBbox })
    if (candidateRoads.features.length > 0) {
      matchedDir = dir
      roadsClipped = candidateRoads
      break
    }
  }

  if (!matchedDir) {
    return {
      matched: false,
      reason: '目标边界不在本机已有省域 OSM Shapefile 覆盖范围内',
      clipped: {},
    }
  }

  fs.mkdirSync(outDir, { recursive: true })
  const wanted = new Set(layers)
  const clipped = {}

  if (wanted.has('roads') && roadsClipped) {
    // 标准化 OSM Shapefile 属性字段以对齐 road-speed-model.mjs
    const normalizedRoads = {
      type: 'FeatureCollection',
      features: roadsClipped.features.map((f, idx) => {
        const p = f.properties || {}
        return {
          type: 'Feature',
          properties: {
            osmId: p.osm_id || idx + 1,
            name: p.name || '',
            highway: p.fclass || p.highway || 'unclassified',
            oneway: p.oneway || 'no',
            maxspeed: Number(p.maxspeed) > 0 ? Number(p.maxspeed) : undefined,
          },
          geometry: f.geometry,
        }
      }),
    }
    const outFile = path.join(outDir, 'roads.geojson')
    fs.writeFileSync(outFile, JSON.stringify(normalizedRoads), 'utf8')
    clipped.roads = { filename: 'roads.geojson', count: normalizedRoads.features.length, sourceDir: path.basename(matchedDir) }
  }

  if (wanted.has('buildings') && fs.existsSync(path.join(matchedDir, 'gis_osm_buildings_a_free_1.shp'))) {
    const raw = readShapefileAsGeoJSON(path.join(matchedDir, 'gis_osm_buildings_a_free_1'), { bbox: tightBbox })
    if (raw.features.length > 0) {
      const normalized = {
        type: 'FeatureCollection',
        features: raw.features.map(f => ({
          ...f,
          properties: {
            ...f.properties,
            height: f.properties?.type === 'apartments' ? 36 : (f.properties?.type === 'university' ? 24 : 18),
          },
        })),
      }
      fs.writeFileSync(path.join(outDir, 'buildings.geojson'), JSON.stringify(normalized), 'utf8')
      clipped.buildings = { filename: 'buildings.geojson', count: normalized.features.length, sourceDir: path.basename(matchedDir) }
    }
  }

  if (wanted.has('water') && fs.existsSync(path.join(matchedDir, 'gis_osm_water_a_free_1.shp'))) {
    const raw = readShapefileAsGeoJSON(path.join(matchedDir, 'gis_osm_water_a_free_1'), { bbox: tightBbox })
    if (raw.features.length > 0) {
      fs.writeFileSync(path.join(outDir, 'water.geojson'), JSON.stringify(raw), 'utf8')
      clipped.water = { filename: 'water.geojson', count: raw.features.length, sourceDir: path.basename(matchedDir) }
    }
  }

  if (wanted.has('siting_context')) {
    const contextFeatures = []
    if (fs.existsSync(path.join(matchedDir, 'gis_osm_landuse_a_free_1.shp'))) {
      const lu = readShapefileAsGeoJSON(path.join(matchedDir, 'gis_osm_landuse_a_free_1'), { bbox: tightBbox })
      for (const f of lu.features) {
        const fc = String(f.properties?.fclass || '').toLowerCase()
        if (['residential', 'military', 'industrial', 'commercial', 'retail', 'park'].includes(fc)) {
          contextFeatures.push({
            type: 'Feature',
            properties: { kind: fc === 'residential' ? 'residential_zone' : fc, name: f.properties?.name || '' },
            geometry: f.geometry,
          })
        }
      }
    }
    if (fs.existsSync(path.join(matchedDir, 'gis_osm_traffic_a_free_1.shp'))) {
      const tr = readShapefileAsGeoJSON(path.join(matchedDir, 'gis_osm_traffic_a_free_1'), { bbox: tightBbox })
      for (const f of tr.features) {
        const fc = String(f.properties?.fclass || '').toLowerCase()
        if (fc.includes('parking') || fc.includes('fuel')) {
          contextFeatures.push({
            type: 'Feature',
            properties: { kind: fc.includes('fuel') ? 'fuel_station' : 'parking', name: f.properties?.name || '' },
            geometry: f.geometry,
          })
        }
      }
    }
    if (contextFeatures.length > 0) {
      fs.writeFileSync(
        path.join(outDir, 'siting_context.geojson'),
        JSON.stringify({ type: 'FeatureCollection', features: contextFeatures }),
        'utf8',
      )
      clipped.siting_context = { filename: 'siting_context.geojson', count: contextFeatures.length, sourceDir: path.basename(matchedDir) }
    }
  }

  if (wanted.has('pois')) {
    const rows = []
    const seen = new Set()
    const inBoundary = (pt) => boundaryPolygons.some(rings => pointInPolygonRings(pt, rings))
    const addPoi = (id, name, category, coords) => {
      if (!coords || !inBoundary(coords)) return
      const key = `${category}:${coords[0].toFixed(5)},${coords[1].toFixed(5)}:${name}`
      if (seen.has(key)) return
      seen.add(key)
      rows.push([id, name, category, coords[0].toFixed(6), coords[1].toFixed(6), 'WGS84', '', 'local_osm_shp', 'false', '本地省域 OSM 裁剪'])
    }

    for (const baseName of ['gis_osm_pois_free_1', 'gis_osm_pois_a_free_1', 'gis_osm_transport_free_1']) {
      if (!fs.existsSync(path.join(matchedDir, `${baseName}.shp`))) continue
      const raw = readShapefileAsGeoJSON(path.join(matchedDir, baseName), { bbox: tightBbox })
      for (const f of raw.features) {
        const p = f.properties || {}
        const cat = mapOsmFclassToCategory('poi', p.fclass, '')
        if (!cat) continue
        addPoi(`osm:${p.osm_id || rows.length + 1}`, p.name || p.fclass || '设施', cat, ringCentroid(f.geometry))
      }
    }
    if (rows.length > 0) {
      const header = 'id,name,category,lng,lat,coord_system,address,source,is_simulated,notes\n'
      const body = rows.map(r => r.map(escapeCsvCell).join(',')).join('\n') + '\n'
      fs.writeFileSync(path.join(outDir, 'pois.csv'), header + body, 'utf8')
      clipped.pois = { filename: 'pois.csv', count: rows.length, sourceDir: path.basename(matchedDir) }
    }
  }

  return {
    matched: true,
    sourceDir: path.basename(matchedDir),
    clipped,
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.boundary || !args['out-dir']) {
    console.error('用法：node scripts/data/clip-local-osm.mjs --boundary <boundary.geojson> --out-dir <目录> [--layers roads,buildings,water,siting_context,pois] [--json]')
    process.exitCode = 1
    return
  }
  const layers = String(args.layers || 'roads,buildings,water,siting_context')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const result = clipFromLocalOsm({
    boundaryPath: path.resolve(args.boundary),
    outDir: path.resolve(args['out-dir']),
    layers,
  })
  console.log(JSON.stringify(result, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
