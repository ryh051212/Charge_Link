import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  classifyAmapTti,
  classifyStationServiceCapability,
  computeAmapFrictionProfile,
  computeFreeFlowSpeedKmh,
  computeRoadScenarioMetrics,
  matchGovernmentCorridorRule,
  SCENARIO_DEFINITIONS,
} from '../../scripts/lib/road-speed-model.mjs'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import {
  buildGridRegionGeometry,
  buildSmoothIsochroneGeometry,
  buildSmoothPartitionGeometries,
} from '../../scripts/lib/voronoi-grid.mjs'
import { summarizeServiceStations } from '../../frontend/src/features/service/models/serviceMap.js'
import {
  buildDistrictRoadCapabilitySummary,
  buildRoadScenarioKey,
  buildStationVoronoiAnalysis,
  extractRoadFeatureScenarioView,
  extractStationVoronoiMetrics,
  indexPoisByVoronoiStation,
  isServiceStationMarkerVisible,
  pickDefaultSingleVoronoiStationId,
  pointInGeoJSONGeometry,
  resolveStationRoadAnnotation,
} from '../../frontend/src/features/service/models/serviceRoadNetwork.js'

test('computeFreeFlowSpeedKmh honors CJJ37 tiers, lane rules, ramp caps, and OSM maxspeed', () => {
  const primaryDefault = computeFreeFlowSpeedKmh({ highway: 'primary', lanes: '3' })
  assert.equal(primaryDefault.freeFlowKmh, 48)

  const primaryCapped = computeFreeFlowSpeedKmh({ highway: 'primary', lanes: '3', maxspeed: '40' })
  assert.equal(primaryCapped.freeFlowKmh, 40)
  assert.equal(primaryCapped.parsedMaxspeedKmh, 40)

  const ramp = computeFreeFlowSpeedKmh({ highway: 'motorway_link', maxspeed: '' })
  assert.equal(ramp.freeFlowKmh, 30)

  const singleLaneSecondary = computeFreeFlowSpeedKmh({ highway: 'secondary', lanes: '1' })
  assert.equal(singleLaneSecondary.freeFlowKmh, 34)

  assert.equal(computeFreeFlowSpeedKmh({ highway: 'footway' }), null)
})

test('computeRoadScenarioMetrics differentiates green-wave corridors and commercial bottlenecks across 8 scenarios', () => {
  const greenWaveRule = matchGovernmentCorridorRule('天宝东路')
  assert.equal(greenWaveRule.isGreenWave, true)

  const bottleneckRule = matchGovernmentCorridorRule('七一路')
  assert.equal(bottleneckRule.isCommercialBottleneck, true)

  const freeFlow = computeFreeFlowSpeedKmh({ highway: 'primary', lanes: '3' })
  const lowFriction = computeAmapFrictionProfile({ commercial: 1, busStops: 1 })
  const highCommercialFriction = computeAmapFrictionProfile({ commercial: 18, parkingLots: 5, busStops: 4 })

  const greenMetrics = computeRoadScenarioMetrics({
    osmId: '1001',
    roadName: '天宝东路',
    freeFlowProfile: freeFlow,
    govRule: greenWaveRule,
    amapFriction: lowFriction,
  })
  const hotspotMetrics = computeRoadScenarioMetrics({
    osmId: '1002',
    roadName: '七一路',
    freeFlowProfile: freeFlow,
    govRule: bottleneckRule,
    amapFriction: highCommercialFriction,
  })

  assert.equal(Object.keys(greenMetrics).length, SCENARIO_DEFINITIONS.length)
  assert.ok(hotspotMetrics.weekend_afternoon.tti > greenMetrics.weekday_afternoon.tti)
  assert.ok(hotspotMetrics.weekday_early_morning.speedKmh > hotspotMetrics.weekday_morning.speedKmh)
  assert.equal(classifyAmapTti(1.25).key, 'smooth')
  assert.equal(classifyAmapTti(1.65).key, 'slow')
  assert.equal(classifyAmapTti(2.4).key, 'congested')
})

test('classifyStationServiceCapability separates smooth strong supply, congested bottleneck, constrained supply, and unavailable', () => {
  const strongSmooth = classifyStationServiceCapability({
    insideBoundary: true,
    publicAccess: true,
    effectiveGuns: 12,
    installedPowerKw: 960,
    nearbyAvgTti: 1.15,
    nearbyStatusKey: 'smooth',
    reachable10MinRoadKm: 180,
    peakShrinkPct: 12,
  })
  assert.equal(strongSmooth.tierKey, 'strong_smooth')

  const strongCongested = classifyStationServiceCapability({
    insideBoundary: true,
    publicAccess: true,
    effectiveGuns: 12,
    installedPowerKw: 960,
    nearbyAvgTti: 2.1,
    nearbyStatusKey: 'congested',
    reachable10MinRoadKm: 80,
    peakShrinkPct: 68,
  })
  assert.equal(strongCongested.tierKey, 'strong_congested')

  const weakSmooth = classifyStationServiceCapability({
    insideBoundary: true,
    publicAccess: true,
    effectiveGuns: 2,
    installedPowerKw: 14,
    nearbyAvgTti: 1.18,
    nearbyStatusKey: 'smooth',
    reachable10MinRoadKm: 120,
    peakShrinkPct: 10,
  })
  assert.equal(weakSmooth.tierKey, 'constrained_supply')

  const paused = classifyStationServiceCapability({
    insideBoundary: true,
    publicAccess: false,
    effectiveGuns: 0,
    installedPowerKw: 240,
    nearbyAvgTti: 1.1,
    nearbyStatusKey: 'smooth',
    reachable10MinRoadKm: 100,
    peakShrinkPct: 0,
  })
  assert.equal(paused.tierKey, 'unavailable')
})

test('serviceRoadNetwork and serviceMap merge real S06 Weidu road speeds and 247 station annotations cleanly', () => {
  assert.equal(buildRoadScenarioKey('invalid', 'afternoon'), 'weekday_afternoon')

  const roadGeo = JSON.parse(fs.readFileSync(resolveAssetFile('roadSpeeds'), 'utf8'))
  const annotations = JSON.parse(fs.readFileSync(resolveAssetFile('stationRoadAnnotations'), 'utf8'))
  const stationsGeo = JSON.parse(fs.readFileSync(resolveAssetFile('stations'), 'utf8'))

  assert.equal(roadGeo.type, 'FeatureCollection')
  assert.ok(roadGeo.features.length >= 750)
  assert.equal(Object.keys(annotations.stations).length, 247)

  const sampleRoad = roadGeo.features.find(f => f.properties?.name === '七一路')
  assert.ok(sampleRoad, 'expected 七一路 in roadSpeeds GeoJSON')
  const earlyView = extractRoadFeatureScenarioView(sampleRoad, 'weekday', 'early_morning')
  const peakView = extractRoadFeatureScenarioView(sampleRoad, 'weekend', 'afternoon')
  assert.ok(earlyView.speedKmh > peakView.speedKmh)
  assert.ok(peakView.tti > earlyView.tti)

  const morningSummary = buildDistrictRoadCapabilitySummary(annotations, 'weekday', 'morning')
  const earlySummary = buildDistrictRoadCapabilitySummary(annotations, 'weekday', 'early_morning')
  assert.equal(morningSummary.loaded, true)
  assert.ok(earlySummary.avgSpeedKmh > morningSummary.avgSpeedKmh)
  assert.ok(morningSummary.topBottlenecks.length >= 4)

  const mergedStations = summarizeServiceStations(stationsGeo, 'morning', {
    dayType: 'weekday',
    stationRoadAnnotations: annotations,
  })
  assert.equal(mergedStations.counts.total, 247)
  const firstAnnotated = mergedStations.stations[0].roadAnnotation
  assert.ok(firstAnnotated && typeof firstAnnotated.reachable10MinRoadKm === 'number')

  const directAnn = resolveStationRoadAnnotation(mergedStations.stations[0].id, annotations, 'weekday', 'morning')
  assert.equal(directAnn.serviceCapabilityLabel, firstAnnotated.serviceCapabilityLabel)
})

test('smooth Voronoi shared-arc builder, Marching Squares isochrone, and S07 data validate pure 10-min road areas', () => {
  // 1. 构造 3x3 挖去中心格的环形区域，验证精确外环 + 1 个内洞提取（不生成虚假凸包）
  const ringCells = []
  for (let c = 0; c < 3; c += 1) {
    for (let r = 0; r < 3; r += 1) {
      if (c === 1 && r === 1) continue
      ringCells.push({ col: c, row: r })
    }
  }
  const geom = buildGridRegionGeometry(ringCells, (c, r) => [113.8 + c * 0.001, 34.0 + r * 0.001])
  assert.equal(geom.type, 'Polygon')
  assert.equal(geom.coordinates.length, 2, 'outer ring + 1 inner hole')

  // 2. 验证共享拓扑弧平滑分区：4x4 棋盘按斜线分为两区，相邻共享边平滑无锯齿且零缝隙
  const cols = 8
  const rows = 8
  const labels = new Int32Array(cols * rows)
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      labels[r * cols + c] = c + r < 7 ? 0 : 1
    }
  }
  const smoothParts = buildSmoothPartitionGeometries(
    labels,
    cols,
    rows,
    (c, r) => [113.8 + c * 0.001, 34.0 + r * 0.001],
    { smoothIterations: 3, internalEpsilon: 0.4, outerEpsilon: 0.3 },
  )
  assert.equal(smoothParts.size, 2)
  assert.equal(smoothParts.get(0).type, 'Polygon')
  assert.equal(smoothParts.get(1).type, 'Polygon')

  // 3. 验证 Marching Squares 连续等时圈：从中心向外扩散的标量场应生成光滑闭合多边形
  const field = new Float32Array(cols * rows)
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      field[r * cols + c] = Math.hypot(c - 3.5, r - 3.5) * 200
    }
  }
  const iso = buildSmoothIsochroneGeometry(
    field,
    cols,
    rows,
    500,
    (c, r) => [113.8 + c * 0.001, 34.0 + r * 0.001],
  )
  assert.equal(iso.type, 'Polygon')
  assert.ok(iso.coordinates[0].length >= 6)

  // 4. 核对真实 S07 平滑路网泰森与可重叠等时圈成果
  const voronoiMorningPath = resolveAssetFile('serviceVoronoi_weekday_morning')
  const voronoiPayload = JSON.parse(fs.readFileSync(voronoiMorningPath, 'utf8'))
  assert.equal(voronoiPayload.metadata.travelTimeLimitMin, 10)
  assert.equal(voronoiPayload.metadata.queueTimeIncluded, false)
  assert.equal(voronoiPayload.metadata.geometryMethod, 'shared_arc_smooth_voronoi_and_marching_squares_isochrone')
  assert.equal(voronoiPayload.metadata.availableStationCount, 168)
  assert.equal(voronoiPayload.stationServiceAreas.features.length, 168)
  assert.ok(voronoiPayload.voronoi.features.length >= 120)
  assert.ok(voronoiPayload.metadata.avgOverlapStations > 10)

  const sampleStationId = voronoiPayload.voronoi.features[0].properties.stationId
  const metrics = extractStationVoronoiMetrics(voronoiPayload, sampleStationId)
  assert.equal(metrics.hasServiceArea, true)
  assert.equal(metrics.hasVoronoiRegion, true)
  assert.ok(metrics.serviceAreaKm2 >= metrics.voronoiAreaKm2)

  // 5. 验证单站默认泰森选站、分站 POI 空间归属与站点独立显隐控制
  const defaultSingleId = pickDefaultSingleVoronoiStationId(voronoiPayload)
  assert.ok(defaultSingleId)
  assert.equal(pointInGeoJSONGeometry(113.8005, 34.0005, geom), true)
  assert.equal(pointInGeoJSONGeometry(113.8015, 34.0015, geom), false, 'point inside hole should be excluded')

  const poisPath = resolveAssetFile('pois')
  const poisGeo = JSON.parse(fs.readFileSync(poisPath, 'utf8'))
  const poiIndex = indexPoisByVoronoiStation(voronoiPayload, poisGeo)
  assert.equal(poiIndex.size, 168)
  const stationsWithPois = [...poiIndex.values()].filter(entry => entry.count > 0)
  assert.ok(stationsWithPois.length >= 90, 'most Voronoi zones should contain real POIs')

  assert.equal(
    isServiceStationMarkerVisible('st-1', 'available', {
      visibleStatusKeys: ['available'],
      hiddenStationIds: ['st-2'],
    }),
    true,
  )
  assert.equal(
    isServiceStationMarkerVisible('st-2', 'available', {
      visibleStatusKeys: ['available'],
      hiddenStationIds: ['st-2'],
    }),
    false,
  )
  assert.equal(
    isServiceStationMarkerVisible('st-3', 'unavailable', {
      visibleStatusKeys: ['available'],
      hiddenStationIds: [],
    }),
    false,
  )

  // 6. 验证单站泰森多边形完整分析（面积、占比、功能区构成与代表地标，以及暂停站无服务区边界）
  const analysis = buildStationVoronoiAnalysis({
    voronoiPayload,
    poisGeoJSON: poisGeo,
    station: {
      id: defaultSingleId,
      name: '默认单站泰森样本站',
      statusKey: 'available',
      statusLabel: '公开可用（情景）',
    },
  })
  assert.equal(analysis.scope, 'voronoi')
  assert.ok(analysis.voronoiAreaKm2 > 0)
  assert.ok(analysis.serviceAreaKm2 >= analysis.voronoiAreaKm2)
  assert.ok(analysis.voronoiSharePct > 0)
  assert.ok(analysis.poiTotalCount > 0)
  assert.ok(analysis.functionalZones.length > 0)
  assert.ok(analysis.samplePlaces.length > 0 && analysis.samplePlaces.length <= 5)

  const noAreaAnalysis = buildStationVoronoiAnalysis({
    voronoiPayload,
    poisGeoJSON: poisGeo,
    station: {
      id: 'non-existent-paused-station',
      name: '某暂停站点',
      statusKey: 'unavailable',
      statusLabel: '暂停 / 非公开',
      statusReason: '暂停开放',
    },
  })
  assert.equal(noAreaAnalysis.scope, 'none')
  assert.equal(noAreaAnalysis.voronoiAreaKm2, null)
  assert.equal(noAreaAnalysis.samplePlaces.length, 0)
})
