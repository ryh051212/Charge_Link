import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildRoadTopologyFromGeoJSON,
  convertPoisCsvToGeoJSON,
  convertStationsCsvToGeoJSON,
  isStationOpenAtPeriod,
  normalizeCoordToWgs84,
  parseCsvRows,
} from '../../scripts/lib/region-etl.mjs'
import {
  recommendRegionScaleProfile,
  validateRegionInputDir,
} from '../../scripts/lib/region-validator.mjs'
import {
  buildSmoothPartitionGeometries,
} from '../../scripts/lib/voronoi-grid.mjs'
import { importRegionFromDirectory } from '../../scripts/data/import-region.mjs'
import { assetRoot, REGIONS_MANIFEST_REL_PATH, resolveRegionAssetFile } from '../../scripts/lib/source-paths.mjs'

test('parseCsvRows handles quoted commas, BOM and blank lines cleanly', () => {
  const csv = '\uFEFFid,name,notes\n1,"站A, 主入口","正常""双引号"""\n\n2,站B,普通\n'
  const rows = parseCsvRows(csv)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].name, '站A, 主入口')
  assert.equal(rows[0].notes, '正常"双引号"')
  assert.equal(rows[1].id, '2')
})

test('normalizeCoordToWgs84 converts GCJ-02 and preserves WGS84', () => {
  const wgs = normalizeCoordToWgs84(113.796, 34.788, 'WGS84')
  assert.deepEqual(wgs, [113.796, 34.788])

  const converted = normalizeCoordToWgs84(113.802, 34.787, 'GCJ-02')
  assert.ok(Math.abs(converted[0] - 113.802) > 0.001)
  assert.ok(Math.abs(converted[1] - 34.787) < 0.01)

  // 空单元格、null、boolean 不得静默转成合法的 [0, 0] 坐标
  assert.equal(normalizeCoordToWgs84('', '', 'WGS84'), null)
  assert.equal(normalizeCoordToWgs84('   ', '34.788', 'WGS84'), null)
  assert.equal(normalizeCoordToWgs84(null, 34.788, 'WGS84'), null)
  assert.equal(normalizeCoordToWgs84(false, true, 'WGS84'), null)
})

test('isStationOpenAtPeriod supports overnight opening windows', () => {
  const overnightStation = {
    inside_boundary: true,
    public_access: true,
    opening_hours: '18:00-06:00',
  }
  assert.equal(isStationOpenAtPeriod(overnightStation, 'early_morning'), true)
  assert.equal(isStationOpenAtPeriod(overnightStation, 'night'), true)
  assert.equal(isStationOpenAtPeriod(overnightStation, 'morning'), false)
  assert.equal(isStationOpenAtPeriod(overnightStation, 'afternoon'), false)
})

test('convertStationsCsvToGeoJSON preserves missing numeric fields as null instead of zero', () => {
  const csv = [
    'id,name,lng,lat,coord_system,operator,public_access,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,elec_fee_flat_cny_kwh,service_fee_cny_kwh,is_simulated,notes',
    's1,已知站,113.80,34.78,WGS84,某运营,true,8,120,0,0,00:00-24:00,24,0.6,0.4,false,全量已知',
    's2,缺失站,113.80,34.78,WGS84,,true,4,60,,,,,,,true,部分缺失',
  ].join('\n')
  const geo = convertStationsCsvToGeoJSON(csv)
  assert.equal(geo.features.length, 2)
  assert.equal(geo.features[0].properties.dc_guns, 8)
  assert.equal(geo.features[0].properties.ac_guns, 0)
  assert.equal(geo.features[1].properties.ac_guns, null)
  assert.equal(geo.features[1].properties.daily_open_hours, null)
  assert.equal(geo.features[1].properties.total_price_by_period, null)
})

test('convertPoisCsvToGeoJSON filters invalid categories and out-of-boundary points', () => {
  const boundary = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[113.78, 34.77], [113.81, 34.77], [113.81, 34.80], [113.78, 34.80], [113.78, 34.77]]],
      },
    }],
  }
  const csv = [
    'id,name,category,lng,lat,coord_system',
    'p1,高校,public_service,113.79,34.78,WGS84',
    'p2,界外点,work,114.00,34.78,WGS84',
    'p3,非法分类,invalid_cat,113.79,34.78,WGS84',
  ].join('\n')
  const geo = convertPoisCsvToGeoJSON(csv, boundary)
  assert.equal(geo.features.length, 1)
  assert.equal(geo.features[0].properties.id, 'p1')
})

test('buildRoadTopologyFromGeoJSON respects oneway F/T/B directions', () => {
  const roads = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'w1',
        geometry: { type: 'LineString', coordinates: [[113.79, 34.78], [113.795, 34.78]] },
        properties: { osm_id: 'w1', fclass: 'primary', oneway: 'F', name: '单向路' },
      },
      {
        type: 'Feature',
        id: 'w2',
        geometry: { type: 'LineString', coordinates: [[113.795, 34.78], [113.795, 34.785]] },
        properties: { osm_id: 'w2', fclass: 'secondary', oneway: 'B', name: '双向路' },
      },
    ],
  }
  const { roadNetwork } = buildRoadTopologyFromGeoJSON(roads, [113.795, 34.782])
  assert.equal(roadNetwork.nodes.length, 3)
  // w1 单向产生 1 条边 + w2 双向产生 2 条边 = 3 条有向边
  assert.equal(roadNetwork.edges.length, 3)
})

test('zhengzhou_longzihu preset assets are registered and readable when Cl资产整理 is present', (t) => {
  const boundaryFile = resolveRegionAssetFile('zhengzhou_longzihu', 'boundary')
  if (!boundaryFile || !fs.existsSync(boundaryFile)) {
    t.skip(`未找到资产目录 ${assetRoot()} 下的龙子湖数据，跳过真数据校验`)
    return
  }
  const siteSelFile = resolveRegionAssetFile('zhengzhou_longzihu', 'siteSelection_weekday_morning')
  const voronoiFile = resolveRegionAssetFile('zhengzhou_longzihu', 'serviceVoronoi_weekday_morning')
  assert.ok(siteSelFile && fs.existsSync(siteSelFile))
  assert.ok(voronoiFile && fs.existsSync(voronoiFile))

  const siteSel = JSON.parse(fs.readFileSync(siteSelFile, 'utf8'))
  assert.equal(siteSel.metadata.totalGridCount, 35)
  assert.ok(siteSel.candidates.length >= 5)
  assert.ok(siteSel.metadata.baselineBlindGridCount >= 1)
  assert.equal(path.basename(boundaryFile), 'boundary.geojson')
})

test('recommendRegionScaleProfile scales grid, voronoi cell, candidates and isochrones mode by city size', () => {
  const mini = recommendRegionScaleProfile({ areaKm2: 12, diagonalKm: 5, stationCount: 15 })
  assert.equal(mini.scaleTier, 'mini')
  assert.equal(mini.isLargeCity, false)
  assert.equal(mini.analysisGridSideM, 500)
  assert.equal(mini.voronoiCellSizeM, 60)
  assert.equal(mini.defaultZoom, 14)
  assert.equal(mini.embedStationIsochrones, true)

  const megacity = recommendRegionScaleProfile({ areaKm2: 950, diagonalKm: 42, stationCount: 620, buildingCount: 80000 })
  assert.equal(megacity.scaleTier, 'megacity')
  assert.equal(megacity.isLargeCity, true)
  assert.equal(megacity.analysisGridSideM, 1500)
  assert.equal(megacity.voronoiCellSizeM, 200)
  assert.equal(megacity.maxCandidates, 28)
  assert.equal(megacity.defaultZoom, 11)
  assert.equal(megacity.embedStationIsochrones, false)
})

test('validateRegionInputDir catches missing files, swapped coordinates, out-of-boundary points and zero-gun warnings', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chargelink-val-'))
  try {
    fs.writeFileSync(path.join(tmpDir, 'region.json'), JSON.stringify({
      region_id: 'bad_demo',
      name: '校验测试区',
      ev_total_vehicles: 5000,
    }), 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'boundary.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [[[116.30, 39.85], [116.40, 39.85], [116.40, 39.95], [116.30, 39.95], [116.30, 39.85]]],
        },
      }],
    }), 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'roads.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { osmId: 'r1', highway: 'primary', oneway: 'no' },
        geometry: { type: 'LineString', coordinates: [[116.31, 39.90], [116.39, 39.90]] },
      }],
    }), 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'pois.csv'), [
      'id,name,category,lng,lat,coord_system',
      'p1,写反坐标点,work,39.90,116.35,WGS84',
      'p2,正常商圈,commercial,116.35,39.90,WGS84',
    ].join('\n'), 'utf8')
    fs.writeFileSync(path.join(tmpDir, 'stations.csv'), [
      'id,name,lng,lat,coord_system,dc_guns,ac_guns',
      's1,全零枪测试站,116.35,39.90,WGS84,0,0',
    ].join('\n'), 'utf8')

    const report = validateRegionInputDir(tmpDir)
    assert.equal(report.ok, false)
    assert.ok(report.errors.some(e => e.includes('经纬度写反')))
    assert.ok(report.warnings.some(w => w.includes('同时为 0')))
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('importRegionFromDirectory handles synthetic megacity (625 km2, 120 stations, 1500 POIs, optional buildings/water) end-to-end quickly', () => {
  const tmpInput = fs.mkdtempSync(path.join(os.tmpdir(), 'chargelink-mega-in-'))
  const tmpAssetRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chargelink-mega-out-'))
  try {
    // 构造约 25 km × 25 km（约 625 km²）大城市合成外包框（约 0.28° 经度 × 0.225° 纬度）
    const minLng = 114.00
    const maxLng = 114.28
    const minLat = 30.45
    const maxLat = 30.675

    fs.writeFileSync(path.join(tmpInput, 'region.json'), JSON.stringify({
      region_id: 'synth_megacity',
      name: '合成大都市主城',
      city: '合成市',
      district: '主城区',
      ev_total_vehicles: 120000,
      is_simulated: true,
      economics: {
        base_land_price_per_m2: {
          zone_center: 7200,
          zone_east: 5400,
          zone_south: 4800,
          zone_north: 4500,
          zone_west: 4100,
        },
      },
    }), 'utf8')

    fs.writeFileSync(path.join(tmpInput, 'boundary.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { region_id: 'synth_megacity', name: '合成大都市主城' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[minLng, minLat], [maxLng, minLat], [maxLng, maxLat], [minLng, maxLat], [minLng, minLat]]],
        },
      }],
    }), 'utf8')

    // 构造 16 × 16 棋盘路网（约 480 条主次干道，完全连通）
    const gridN = 16
    const roadFeatures = []
    let waySeq = 0
    for (let r = 0; r < gridN; r += 1) {
      const lat = minLat + ((maxLat - minLat) * r) / (gridN - 1)
      for (let c = 0; c < gridN - 1; c += 1) {
        const lng1 = minLng + ((maxLng - minLng) * c) / (gridN - 1)
        const lng2 = minLng + ((maxLng - minLng) * (c + 1)) / (gridN - 1)
        waySeq += 1
        roadFeatures.push({
          type: 'Feature',
          id: `w${waySeq}`,
          properties: { osmId: `w${waySeq}`, name: `东西干道${r}号`, highway: r % 3 === 0 ? 'primary' : 'secondary', oneway: 'no' },
          geometry: { type: 'LineString', coordinates: [[lng1, lat], [lng2, lat]] },
        })
      }
    }
    for (let c = 0; c < gridN; c += 1) {
      const lng = minLng + ((maxLng - minLng) * c) / (gridN - 1)
      for (let r = 0; r < gridN - 1; r += 1) {
        const lat1 = minLat + ((maxLat - minLat) * r) / (gridN - 1)
        const lat2 = minLat + ((maxLat - minLat) * (r + 1)) / (gridN - 1)
        waySeq += 1
        roadFeatures.push({
          type: 'Feature',
          id: `w${waySeq}`,
          properties: { osmId: `w${waySeq}`, name: `南北干道${c}号`, highway: c % 3 === 0 ? 'primary' : 'secondary', oneway: 'no' },
          geometry: { type: 'LineString', coordinates: [[lng, lat1], [lng, lat2]] },
        })
      }
    }
    fs.writeFileSync(path.join(tmpInput, 'roads.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: roadFeatures,
    }), 'utf8')

    // 构造 1,500 条五类 POI
    const cats = ['residential', 'work', 'commercial', 'leisure', 'public_service']
    const poiLines = ['id,name,category,lng,lat,coord_system']
    for (let i = 0; i < 1500; i += 1) {
      const lng = minLng + 0.005 + ((i * 73) % 1000) / 1000 * (maxLng - minLng - 0.01)
      const lat = minLat + 0.005 + ((i * 137) % 1000) / 1000 * (maxLat - minLat - 0.01)
      poiLines.push(`p${i + 1},POI点${i + 1},${cats[i % cats.length]},${lng.toFixed(6)},${lat.toFixed(6)},WGS84`)
    }
    fs.writeFileSync(path.join(tmpInput, 'pois.csv'), poiLines.join('\n'), 'utf8')

    // 构造 120 座分布于城市中北部的充电站（故意留出外围盲区用于候选选址）
    const stLines = ['id,name,lng,lat,coord_system,public_access,dc_guns,dc_gun_rated_kw,ac_guns,ac_gun_rated_kw,opening_hours,daily_open_hours,is_simulated']
    for (let i = 0; i < 120; i += 1) {
      const col = i % 12
      const row = Math.floor(i / 12)
      const lng = minLng + 0.02 + (col / 11) * (maxLng - minLng - 0.06)
      const lat = minLat + 0.02 + (row / 9) * (maxLat - minLat - 0.06)
      stLines.push(`ms-${i + 1},大城示范站${i + 1},${lng.toFixed(6)},${lat.toFixed(6)},WGS84,true,12,120,4,7,00:00-24:00,24,true`)
    }
    fs.writeFileSync(path.join(tmpInput, 'stations.csv'), stLines.join('\n'), 'utf8')

    // 附加可选建筑与水系图层
    fs.writeFileSync(path.join(tmpInput, 'buildings.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { name: '合成地标大厦', height: 88 },
        geometry: {
          type: 'Polygon',
          coordinates: [[[114.13, 30.55], [114.131, 30.55], [114.131, 30.551], [114.13, 30.551], [114.13, 30.55]]],
        },
      }],
    }), 'utf8')
    fs.writeFileSync(path.join(tmpInput, 'water.geojson'), JSON.stringify({
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { name: '合成内湖' },
        geometry: {
          type: 'Polygon',
          coordinates: [[[114.15, 30.56], [114.16, 30.56], [114.16, 30.57], [114.15, 30.57], [114.15, 30.56]]],
        },
      }],
    }), 'utf8')

    const res = importRegionFromDirectory({
      inputDir: tmpInput,
      assetRootDir: tmpAssetRoot,
      overrides: { embedStationIsochrones: false },
    })

    assert.equal(res.ok, true)
    assert.equal(res.dryRun, false)
    assert.ok(res.summary.elapsedMs < 20000, `大城市合成压测耗时过长：${res.summary.elapsedMs}ms`)
    assert.equal(res.summary.scaleProfile.isLargeCity, true)
    assert.equal(res.summary.scaleProfile.analysisGridSideM, 1500)
    assert.equal(res.summary.buildingCount, 1)
    assert.equal(res.summary.waterCount, 1)
    assert.ok(res.summary.l01MorningCandidateCount > 10, `大城市候选点应突破 10 上限，实际为 ${res.summary.l01MorningCandidateCount}`)

    const manifest = JSON.parse(fs.readFileSync(path.join(tmpAssetRoot, REGIONS_MANIFEST_REL_PATH), 'utf8'))
    const reg = manifest.regions.synth_megacity
    assert.equal(reg.is_large_city, true)
    assert.equal(reg.analysis_grid_side_m, 1500)
    assert.equal(reg.economics.base_land_price_per_m2.zone_center, 7200)
    assert.ok(reg.assets.regionSummary)
    assert.ok(reg.assets.city3dBuildings)
    assert.ok(reg.assets.city3dWater)

    const summaryJson = JSON.parse(fs.readFileSync(path.join(tmpAssetRoot, reg.assets.regionSummary), 'utf8'))
    assert.equal(summaryJson.region_id, 'synth_megacity')
    assert.equal(summaryJson.poi_count, 1500)
    assert.equal(summaryJson.station_count, 120)
    assert.ok(summaryJson.scenarios.weekday_morning.candidate_count > 10)

    // 校验 L01 gridBaselines 补齐 routeStatus，便于非 10 分钟阈值识别 distant_snap
    const l01MorningPath = path.join(tmpAssetRoot, reg.assets.siteSelectionPattern.replace('{scenario}', 'weekday_morning'))
    const l01Morning = JSON.parse(fs.readFileSync(l01MorningPath, 'utf8'))
    const sampleBase = Object.values(l01Morning.gridBaselines)[0]
    assert.ok(['ok', 'distant_snap', 'unreachable'].includes(sampleBase.routeStatus))
  } finally {
    fs.rmSync(tmpInput, { recursive: true, force: true })
    fs.rmSync(tmpAssetRoot, { recursive: true, force: true })
  }
})

test('buildSmoothPartitionGeometries handles 4-way checkerboard junction without losing rings', () => {
  // 4x4 棋盘格交汇：左上/右下同为 0，左下/右上分别为 1 与 2，测试 4 度节点按原始切向正确拼环
  const labelGrid = new Int32Array([
    0, 0, 1, 1,
    0, 0, 1, 1,
    2, 2, 0, 0,
    2, 2, 0, 0,
  ])
  const geoms = buildSmoothPartitionGeometries(labelGrid, 4, 4, (c, r) => [113.8 + c * 0.001, 34.0 + r * 0.001], {
    smoothIterations: 2,
    internalEpsilon: 0.4,
    outerEpsilon: 0.25,
    minRingArea: 0.05,
  })
  assert.ok(geoms.has(0))
  assert.ok(geoms.has(1))
  assert.ok(geoms.has(2))
  // 标签 0 位于对角两块，应组装为 MultiPolygon（2 个独立外环）而非自交 8 字单环
  assert.equal(geoms.get(0).type, 'MultiPolygon')
  assert.equal(geoms.get(0).coordinates.length, 2)
})
