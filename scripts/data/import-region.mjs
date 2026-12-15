import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assetRoot } from '../lib/source-paths.mjs'
import { readShapefileAsGeoJSON } from '../lib/shapefile-reader.mjs'
import {
  convertPoisCsvToGeoJSON,
  convertStationsCsvToGeoJSON,
  runRegionImportPipeline,
} from '../lib/region-etl.mjs'
import {
  formatValidationReport,
  validateRegionInputDir,
} from '../lib/region-validator.mjs'
import { computeGeoJsonBBox } from '../lib/site-selection-router.mjs'
import { roundTo } from '../lib/road-speed-model.mjs'

// 通用研究区导入脚本（闭环 3）：
// 1. 支持任意外部标准化四件套目录（boundary.geojson / roads.geojson / pois.csv / stations.csv）；
// 2. 支持 --preset-longzihu 直接从本地河南 OSM Shapefile 裁剪「郑州郑东新区龙子湖大学城」3.6×3.5 km 迷你对照区。

const LONGZIHU_BBOX = [113.776, 34.772, 113.816, 34.804]
const LONGZIHU_ROAD_BUFFER_DEG = 0.025

function parseCliArgs(argv) {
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
  return [roundTo(sumLng / coords.length, 6), roundTo(sumLat / coords.length, 6)]
}

function mapOsmToFiveCategory(sourceKind, fclass = '', type = '') {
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

function buildLongzihuStationsCsv() {
  return [
    'id,name,address,lng,lat,coord_system,operator,public_access,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,elec_fee_flat_cny_kwh,service_fee_cny_kwh,is_simulated,notes',
    'lz-sta-01,龙子湖地铁站西侧超充站（示范）,明理路平安大道交叉口西南角,113.797200,34.786800,WGS84,示范充电运营,true,16,120,4,7,00:00-24:00,24,0.64,0.40,true,环绕龙子湖核心交通节点示范站',
    'lz-sta-02,正商博雅广场地下充电站（示范）,龙子湖南路博学路正商博雅广场B1,113.790500,34.777800,WGS84,示范充电运营,true,12,120,6,7,07:00-23:00,16,0.68,0.45,true,南侧商圈补能示范站（非24小时开放）',
    'lz-sta-03,华北水利水电大学南门站（示范）,金水东路136号华水南门外侧,113.788800,34.774600,WGS84,示范充电运营,true,10,60,6,7,00:00-24:00,24,0.62,0.36,true,金水东路沿线高校公共站',
    'lz-sta-04,永和时光里商业充电站（示范）,平安大道龙子湖西路交叉口,113.784800,34.787500,WGS84,示范充电运营,true,12,120,4,7,00:00-24:00,24,0.66,0.42,true,西侧商圈与文苑片区示范站',
    'lz-sta-05,河南农业大学龙子湖西门站（示范）,平安大道文苑西路东侧,113.781200,34.793200,WGS84,示范充电运营,true,8,60,8,7,06:30-22:30,16,0.60,0.35,true,西北部高校片区示范站',
    'lz-sta-06,龙岗新城社区慢充站（示范）,龙岗新城社区地面车位区,113.781600,34.778800,WGS84,示范充电运营,true,4,60,12,7,00:00-24:00,24,0.58,0.30,true,西南居住社区夜间补能示范站',
    'lz-sta-07,河南中医药大学东门站（示范）,金水东路156号中医大东侧停车场,113.798800,34.775200,WGS84,示范充电运营,true,10,120,4,7,00:00-24:00,24,0.63,0.38,true,南侧科研就医综合示范站',
    'lz-sta-08,市体育中心东广场快充站（示范）,明理路金水东路东北侧,113.803500,34.774800,WGS84,示范充电运营,true,14,120,2,7,00:00-24:00,24,0.65,0.40,true,东南地铁接驳与体育场馆示范站',
    'lz-sta-09,瀚海晴宇居住区示范站（示范）,相济路文苑西路西北角,113.785200,34.797500,WGS84,示范充电运营,true,6,60,10,7,00:00-24:00,24,0.59,0.32,true,北侧高密居住小区示范站',
    'lz-sta-10,龙子湖高校园区内部专用站（示范）,高校园区内部教职工停车场,113.806800,34.789500,WGS84,校内后勤,false,4,60,8,7,07:00-20:00,13,,,true,非公开内部站（用于测试服务监控非公开筛选）',
  ].join('\n')
}

function buildLongzihuPresetInputs(rootDir) {
  const osmDir = path.join(rootDir, 'ARC数据', 'osm', 'henan-261110-free.shp')
  if (!fs.existsSync(osmDir)) {
    throw new Error(`未找到本地河南 OSM Shapefile 目录：${osmDir}`)
  }

  const [minLng, minLat, maxLng, maxLat] = LONGZIHU_BBOX
  const boundaryGeoJSON = {
    type: 'FeatureCollection',
    metadata: {
      region_id: 'zhengzhou_longzihu',
      name: '郑州·龙子湖大学城迷你区',
      crs: 'EPSG:4326',
      source: '边界范围按龙子湖高校园区 3.6×3.5 km 划定，内部路网/建筑/水系/POI 源自本地 OpenStreetMap 实测切片',
    },
    features: [
      {
        type: 'Feature',
        properties: { region_id: 'zhengzhou_longzihu', name: '龙子湖大学城', adcode: '410105', crs: 'EPSG:4326' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
        },
      },
    ],
  }

  const roadBbox = [
    minLng - LONGZIHU_ROAD_BUFFER_DEG,
    minLat - LONGZIHU_ROAD_BUFFER_DEG,
    maxLng + LONGZIHU_ROAD_BUFFER_DEG,
    maxLat + LONGZIHU_ROAD_BUFFER_DEG,
  ]
  const roadsGeoJSON = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_roads_free_1'), { bbox: roadBbox })
  const buildingsRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_buildings_a_free_1'), { bbox: LONGZIHU_BBOX })
  const waterRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_water_a_free_1'), { bbox: LONGZIHU_BBOX })
  const landuseRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_landuse_a_free_1'), { bbox: LONGZIHU_BBOX })
  const poisPtRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_pois_free_1'), { bbox: LONGZIHU_BBOX })
  const poisPolyRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_pois_a_free_1'), { bbox: LONGZIHU_BBOX })
  const transportRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_transport_free_1'), { bbox: LONGZIHU_BBOX })
  const trafficPolyRaw = readShapefileAsGeoJSON(path.join(osmDir, 'gis_osm_traffic_a_free_1'), { bbox: LONGZIHU_BBOX })

  // 合并提取五类功能 POI（100% 源自本地 OSM 点/面/建筑/用地真实测绘坐标）
  const poiFeatures = []
  const seenKeys = new Set()

  function pushPoi(id, name, category, coords, rawClass) {
    if (!coords || !VALID_COORD(coords)) return
    const key = `${category}:${coords[0].toFixed(5)},${coords[1].toFixed(5)}:${name}`
    if (seenKeys.has(key)) return
    seenKeys.add(key)
    poiFeatures.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: coords },
      properties: {
        id,
        name,
        address: '郑东新区龙子湖园区',
        category,
        categories: [category],
        raw_category: rawClass,
        source: 'OpenStreetMap',
        original_crs: 'WGS84',
        crs: 'EPSG:4326',
        is_simulated: false,
      },
    })
  }

  function VALID_COORD(c) {
    return Array.isArray(c) && c.length >= 2 && c[0] >= minLng && c[0] <= maxLng && c[1] >= minLat && c[1] <= maxLat
  }

  for (const f of [...poisPtRaw.features, ...poisPolyRaw.features, ...transportRaw.features]) {
    const p = f.properties || {}
    const cat = mapOsmToFiveCategory('poi', p.fclass, '')
    if (!cat) continue
    const coords = ringCentroid(f.geometry)
    const displayName = p.name || `${p.fclass || '设施'}`
    pushPoi(`osm:${p.osm_id || poiFeatures.length + 1}`, displayName, cat, coords, p.fclass)
  }

  for (const f of landuseRaw.features) {
    const p = f.properties || {}
    const cat = mapOsmToFiveCategory('landuse', p.fclass, '')
    if (!cat) continue
    const coords = ringCentroid(f.geometry)
    pushPoi(`osm-lu:${p.osm_id || poiFeatures.length + 1}`, p.name || `${p.fclass}用地`, cat, coords, p.fclass)
  }

  for (const f of buildingsRaw.features) {
    const p = f.properties || {}
    const cat = mapOsmToFiveCategory('building', p.fclass, p.type)
    if (!cat) continue
    const coords = ringCentroid(f.geometry)
    const label = p.name || (cat === 'residential' ? '园区公寓宿舍楼' : (cat === 'work' ? '高校教学科研楼' : '公共建筑'))
    pushPoi(`osm-bld:${p.osm_id || poiFeatures.length + 1}`, label, cat, coords, p.type || p.fclass)
  }

  const buildingsGeoJSON = {
    type: 'FeatureCollection',
    features: buildingsRaw.features.map(f => ({
      ...f,
      properties: {
        ...f.properties,
        height: f.properties?.type === 'apartments' ? 36 : (f.properties?.type === 'university' ? 24 : 18),
      },
    })),
  }

  const sitingContextFeatures = [
    ...landuseRaw.features.map(f => ({
      ...f,
      properties: {
        category: 'landuse',
        landuse: f.properties?.fclass || '',
        name: f.properties?.name || '',
      },
    })),
    ...trafficPolyRaw.features
      .filter(f => f.properties?.fclass === 'parking')
      .map(f => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: ringCentroid(f.geometry) },
        properties: {
          category: 'parking',
          name: f.properties?.name || 'OSM 公共停车场',
        },
      }))
      .filter(f => f.geometry.coordinates),
  ]

  const stationsCsvText = buildLongzihuStationsCsv()
  const stationsGeoJSON = convertStationsCsvToGeoJSON(stationsCsvText, boundaryGeoJSON)

  return {
    regionId: 'zhengzhou_longzihu',
    regionName: '龙子湖大学城',
    city: '郑州市',
    district: '郑东新区',
    evTotalVehicles: 3200,
    isSimulated: true,
    description: '郑东新区龙子湖大学城 3.6×3.5 km 迷你对照区（OSM 真实路网/高校/水系/建筑 + 10 座示范站）。',
    outputRelDir: '99_新数据待整理/郑州龙子湖大学城迷你示例区_20261211',
    boundaryGeoJSON,
    roadsGeoJSON,
    poisGeoJSON: { type: 'FeatureCollection', features: poiFeatures },
    stationsGeoJSON,
    stationsCsvText,
    buildingsGeoJSON,
    waterGeoJSON: waterRaw,
    sitingContextGeoJSON: { type: 'FeatureCollection', features: sitingContextFeatures },
  }
}

function formatDateTag(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return { compact: `${y}${m}${d}`, dashed: `${y}-${m}-${d}` }
}

function readOptionalGeoJson(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''))
}

function writeAuditDocs(rootDir, outputRelDir, summary, isPresetLongzihu) {
  const outDir = path.resolve(rootDir, outputRelDir)
  const dateTag = formatDateTag()
  const gridSideM = summary.scaleProfile?.analysisGridSideM || 500
  const readmeLines = [
    `研究区名称：${summary.regionId}`,
    `生成日期：${dateTag.dashed}`,
    `坐标系：EPSG:4326（WGS84）`,
    `中心坐标：${summary.centerWgs84.join(', ')}`,
    `规模分级：${summary.scaleProfile?.scaleTier || 'district'}（分析网格 ${gridSideM}m，泰森步长 ${summary.scaleProfile?.voronoiCellSizeM || 60}m）`,
    '',
    '一、要素规模统计',
    `- ${gridSideM}m 需求六边形网格：${summary.gridCount} 格`,
    `- 五类功能 POI：${summary.poiCount} 条`,
    `- 充电站数量：${summary.stationCount} 座`,
    `- 路网路段：${summary.roadCount} 条（含外延缓冲）`,
    `- 建筑轮廓：${summary.buildingCount} 栋，水系：${summary.waterCount} 处`,
    `- 工作日上午 10 分钟服务面积覆盖率：${summary.voronoiMorningCoveragePct}%`,
    `- 工作日上午 L01 既有覆盖网格：${summary.l01MorningBaselineCovered}/${summary.gridCount}，候选位：${summary.l01MorningCandidateCount} 处`,
    '',
    '二、数据来源与模拟边界说明',
    isPresetLongzihu
      ? '- 边界外包范围人工划定于龙子湖大学城 3.6×3.5 km 核心圈；道路、建筑、水系、用地与高校 POI 100% 裁剪自本地 OpenStreetMap 实测库（henan-261110-free.shp）；10 座充电站与 3,200 辆电动车体量为明确标明 is_simulated=true 的示范对照情景，不作为实际工程施工依据。'
      : '- 由标准多城市外部数据包导入管线 scripts/data/import-region.mjs 生成，数据真实/模拟属性继承源 region.json 及 CSV/GeoJSON 标记。',
  ]
  fs.writeFileSync(path.join(outDir, '整理与说明.txt'), `${readmeLines.join('\r\n')}\r\n`, 'utf8')

  const regFileName = isPresetLongzihu
    ? '新增数据登记_20261211_郑州龙子湖大学城迷你示例区.txt'
    : `新增数据登记_${dateTag.compact}_${summary.regionId}.txt`
  const regPath = path.join(rootDir, '00_清单与使用说明', regFileName)
  fs.mkdirSync(path.dirname(regPath), { recursive: true })
  fs.writeFileSync(
    regPath,
    [
      `登记日期：${dateTag.dashed}`,
      `研究区 ID：${summary.regionId}`,
      `存放位置：${outputRelDir}/`,
      `登记注册表：01_业务数据/managed/regions.json`,
      `生成脚本：scripts/data/import-region.mjs`,
      `统计摘要：${summary.gridCount} 格（${gridSideM}m）/ ${summary.poiCount} POI / ${summary.stationCount} 站 / ${summary.roadCount} 路 / 早高峰覆盖 ${summary.voronoiMorningCoveragePct}%`,
    ].join('\r\n') + '\r\n',
    'utf8',
  )
}

/**
 * 从外部标准数据包目录执行「预检 → 转换 → ETL 构建 → 注册表更新 → 登记单落盘」完整闭环。
 */
export function importRegionFromDirectory({
  inputDir,
  assetRootDir = assetRoot(),
  overrides = {},
  outputRelDir = null,
  dryRun = false,
} = {}) {
  const validation = validateRegionInputDir(inputDir, overrides)
  if (!validation.ok) {
    return { ok: false, validation, summary: null }
  }
  if (dryRun) {
    return { ok: true, dryRun: true, validation, summary: null }
  }

  const files = validation.detectedFiles
  const boundaryGeoJSON = readOptionalGeoJson(files.boundary)
  const bbox = computeGeoJsonBBox(boundaryGeoJSON)
  if (!bbox) {
    throw new Error('boundary.geojson 缺少有效坐标')
  }

  let roadsGeoJSON = null
  if (files.roadsFormat === 'shapefile') {
    const padDeg = 0.05
    roadsGeoJSON = readShapefileAsGeoJSON(files.roads, {
      bbox: [bbox.minLng - padDeg, bbox.minLat - padDeg, bbox.maxLng + padDeg, bbox.maxLat + padDeg],
    })
  } else {
    roadsGeoJSON = readOptionalGeoJson(files.roads)
  }

  const poisGeoJSON = files.poisFormat === 'geojson'
    ? readOptionalGeoJson(files.pois)
    : convertPoisCsvToGeoJSON(fs.readFileSync(files.pois, 'utf8'), boundaryGeoJSON)

  const stationsGeoJSON = files.stationsFormat === 'geojson'
    ? readOptionalGeoJson(files.stations)
    : convertStationsCsvToGeoJSON(fs.readFileSync(files.stations, 'utf8'), boundaryGeoJSON)

  const buildingsGeoJSON = readOptionalGeoJson(files.buildings)
  const waterGeoJSON = readOptionalGeoJson(files.water)
  const sitingContextGeoJSON = readOptionalGeoJson(files.sitingContext)
  const substationsPointsGeoJSON = readOptionalGeoJson(files.substationsPoints)
  const substationsPolygonsGeoJSON = readOptionalGeoJson(files.substationsPolygons)

  const cfg = validation.resolvedConfig
  const dateTag = formatDateTag()
  const finalOutputRelDir = outputRelDir || `99_新数据待整理/${cfg.regionId}_${dateTag.compact}`

  const summary = runRegionImportPipeline({
    regionId: cfg.regionId,
    regionName: cfg.regionName,
    city: cfg.city,
    district: cfg.district,
    evTotalVehicles: cfg.evTotalVehicles,
    isSimulated: cfg.isSimulated,
    description: cfg.description,
    economics: cfg.economics,
    scaleOverrides: {
      analysisGridSideM: validation.scaleProfile?.analysisGridSideM,
      voronoiCellSizeM: validation.scaleProfile?.voronoiCellSizeM,
      maxCandidates: validation.scaleProfile?.maxCandidates,
      defaultZoom: validation.scaleProfile?.defaultZoom,
      embedStationIsochrones: validation.scaleProfile?.embedStationIsochrones,
    },
    assetRootDir,
    outputRelDir: finalOutputRelDir,
    boundaryGeoJSON,
    roadsGeoJSON,
    poisGeoJSON,
    stationsGeoJSON,
    buildingsGeoJSON,
    waterGeoJSON,
    sitingContextGeoJSON,
    substationsPointsGeoJSON,
    substationsPolygonsGeoJSON,
  })
  writeAuditDocs(assetRootDir, finalOutputRelDir, summary, false)
  return { ok: true, dryRun: false, validation, summary, outputRelDir: finalOutputRelDir }
}

function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const rootDir = assetRoot()

  if (args['preset-longzihu']) {
    const preset = buildLongzihuPresetInputs(rootDir)
    const summary = runRegionImportPipeline({
      ...preset,
      assetRootDir: rootDir,
    })
    fs.writeFileSync(path.join(rootDir, preset.outputRelDir, 'stations_input.csv'), preset.stationsCsvText, 'utf8')
    writeAuditDocs(rootDir, preset.outputRelDir, summary, true)
    console.log('Imported Longzihu preset region:', JSON.stringify(summary, null, 2))
    return
  }

  const inputDir = args['input-dir']
  if (!inputDir) {
    console.error(
      '用法：\n'
      + '  1) 预设龙子湖迷你区：node scripts/data/import-region.mjs --preset-longzihu\n'
      + '  2) 通用目录导入（支持内置 region.json 与可选 3D/水系/红线/变电站）：\n'
      + '     node scripts/data/import-region.mjs --input-dir <目录> [--region-id <id>] [--name <名称>] [--city <市>] [--district <区>] [--ev-vehicles <数>] [--grid-side <500|800|1000|1500|2000>] [--voronoi-cell <米>] [--max-candidates <数>] [--no-station-isochrones] [--dry-run]',
    )
    process.exitCode = 1
    return
  }

  const overrides = {
    regionId: args['region-id'],
    regionName: args.name,
    city: args.city,
    district: args.district,
    evTotalVehicles: args['ev-vehicles'] ? Number(args['ev-vehicles']) : undefined,
    isSimulated: args.simulated === undefined ? undefined : args.simulated !== 'false',
    analysisGridSideM: args['grid-side'] ? Number(args['grid-side']) : undefined,
    voronoiCellSizeM: args['voronoi-cell'] ? Number(args['voronoi-cell']) : undefined,
    maxCandidates: args['max-candidates'] ? Number(args['max-candidates']) : undefined,
    embedStationIsochrones: args['no-station-isochrones'] ? false : undefined,
  }

  const result = importRegionFromDirectory({
    inputDir,
    assetRootDir: rootDir,
    overrides,
    outputRelDir: args['output-dir'] ? String(args['output-dir']) : null,
    dryRun: Boolean(args['dry-run']),
  })

  console.log(formatValidationReport(result.validation))
  if (!result.ok) {
    process.exitCode = 1
    return
  }
  if (result.dryRun) {
    console.log('\n[dry-run] 预检通过，未写入任何资产文件。')
    return
  }

  console.log('\n导入成功：', JSON.stringify(result.summary, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
