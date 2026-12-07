import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { ref } from 'vue'
import { SCENARIO_DEFINITIONS } from '../../scripts/lib/road-speed-model.mjs'
import { ASSET_FILES, resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { evaluateCustomSitePoint, isStationAvailableAtScenario, L01_SITE_SELECTION_VERSION } from '../../scripts/lib/site-selection-router.mjs'
import {
  evaluateSiteSelectionPoint,
  fetchSiteSelectionScenario,
} from '../../frontend/src/features/map/api/mapData.js'
import { useDemandGrids } from '../../frontend/src/features/map/composables/useDemandGrids.js'
import {
  buildGridDemandValueMap,
  enrichCandidatesWithPlanningSignals,
  rankOptimalCandidates,
  solveGreedyMaxCoverage,
} from '../../frontend/src/features/sites/models/siteSelection.js'

test('L01 使用 S04 营业字段判断开放、停运和跨午夜', () => {
  const dayStation = { public_access: true, opening_hours: '08:30-18:30', open_hours: '全天' }
  assert.equal(isStationAvailableAtScenario(dayStation, 'morning'), true)
  assert.equal(isStationAvailableAtScenario(dayStation, 'night'), false)
  assert.equal(isStationAvailableAtScenario({ opening_hours: '22:00–06:00' }, 'early_morning'), true)
  assert.equal(isStationAvailableAtScenario({ opening_hours: '22:00–06:00' }, 'morning'), false)
  assert.equal(isStationAvailableAtScenario({ opening_hours: '暂停开放' }, 'morning'), false)
  assert.equal(isStationAvailableAtScenario({ opening_hours: '00:00-24:00', daily_open_hours: 0 }, 'morning'), false)
  assert.equal(isStationAvailableAtScenario({ open_hours: '08:30-18:30' }, 'night'), false)
  assert.equal(isStationAvailableAtScenario({ daily_open_hours: 6 }, 'night'), false)
})

test('L01 全部情景基线均来自当时营业的既有站', () => {
  const readAsset = key => JSON.parse(fs.readFileSync(resolveAssetFile(key), 'utf8'))
  const stations = readAsset('stations').features
  const stationsById = new Map(stations.map(feature => [
    String(feature.properties.id || feature.properties.source_id), feature.properties,
  ]))
  const index = readAsset('siteSelectionIndex')
  assert.equal(index.version, L01_SITE_SELECTION_VERSION)
  for (const { key, timePeriod } of SCENARIO_DEFINITIONS) {
    const scenario = readAsset(`siteSelection_${key}`)
    assert.equal(scenario.metadata.version, L01_SITE_SELECTION_VERSION)
    for (const baseline of Object.values(scenario.gridBaselines)) {
      if (!baseline.baselineStationId) continue
      const station = stationsById.get(baseline.baselineStationId)
      assert.ok(station && isStationAvailableAtScenario(station, timePeriod), `${key} 的 ${baseline.gridId} 必须对应营业站`)
    }
  }
})

test('changing the demand map from 500m to 800m preserves the L01 site ranking and selection order', () => {
  const readAsset = key => JSON.parse(fs.readFileSync(resolveAssetFile(key), 'utf8'))
  const displaySideM = ref(500)
  const dayType = ref('weekday')
  const timePeriod = ref('morning')
  const pois = ref(null)
  const { displayGrid, displayDemand, siteAnalysis } = useDemandGrids({
    boundary: readAsset('boundary'),
    displaySideM,
    pois,
    stations: readAsset('stations'),
    dayType,
    timePeriod,
  })
  const { candidates, gridBaselines, candidateTravelMinutes } = readAsset('siteSelection_weekday_morning')
  const zoneGridIds = Object.keys(gridBaselines)
  const firstGridId = zoneGridIds[0]
  assert.equal(buildGridDemandValueMap([firstGridId], siteAnalysis.value.demandSnapshot)[firstGridId], null)
  pois.value = readAsset('pois')

  function evaluateCurrentSites() {
    const { demandSnapshot } = siteAnalysis.value
    const demandByGridId = buildGridDemandValueMap(zoneGridIds, demandSnapshot)
    const inputs = {
      candidates: enrichCandidatesWithPlanningSignals({ candidates, demandSnapshot, gridBaselines, zoneGridIds }),
      zoneGridIds,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      maxStations: 2,
      travelLimitMinutes: 10,
    }
    return { demandByGridId, ranking: rankOptimalCandidates(inputs), result: solveGreedyMaxCoverage(inputs) }
  }

  const analysis500m = siteAnalysis.value
  assert.strictEqual(displayGrid.value, analysis500m.hexGrid)
  assert.strictEqual(displayDemand.value, analysis500m.demandSnapshot)
  assert.equal(analysis500m.hexGrid.features.length, zoneGridIds.length)
  const before = evaluateCurrentSites()
  assert.equal(before.result.evaluation.demandBasis, 'estimated_demand')
  assert.deepEqual(before.result.selectedIds, ['zone_center_B', 'zone_north_A'])

  displaySideM.value = 800
  assert.equal(displayGrid.value.metadata.sideLengthM, 800)
  assert.equal(displayDemand.value.totalGridCount, 79)
  assert.strictEqual(siteAnalysis.value, analysis500m)
  assert.deepEqual(evaluateCurrentSites(), before)

  timePeriod.value = 'night'
  assert.strictEqual(siteAnalysis.value.hexGrid, analysis500m.hexGrid)
  assert.equal(siteAnalysis.value.demandSnapshot.timePeriod, 'night')
})

test('source-paths registers all 8 L01 site-selection scenarios and rejects unknown keys', () => {
  assert.ok(ASSET_FILES.siteSelectionIndex)
  for (const sc of SCENARIO_DEFINITIONS) {
    const key = `siteSelection_${sc.key}`
    assert.ok(ASSET_FILES[key], `缺少 L01 白名单键：${key}`)
    const resolved = resolveAssetFile(key)
    assert.ok(resolved, `无法解析 L01 资产路径：${key}`)
  }
  assert.equal(resolveAssetFile('siteSelection_../secret'), null)
  assert.equal(resolveAssetFile('unknown_asset_key'), null)
})

test('generated L01 site-selection assets keep fixed 10-min baseline, unique candidates, and explicit sources', () => {
  const indexPath = resolveAssetFile('siteSelectionIndex')
  assert.ok(indexPath && fs.existsSync(indexPath), 'L01 index.json 应当存在')
  const indexData = JSON.parse(fs.readFileSync(indexPath, 'utf8'))
  assert.equal(indexData.travelLimitMinutes, 10)
  assert.equal(indexData.scenarios.length, 8)

  // 校验工作日晚高峰默认情景与工作日早高峰基准
  const nightPath = resolveAssetFile('siteSelection_weekday_night')
  const morningPath = resolveAssetFile('siteSelection_weekday_morning')
  assert.ok(nightPath && fs.existsSync(nightPath))
  assert.ok(morningPath && fs.existsSync(morningPath))

  const nightData = JSON.parse(fs.readFileSync(nightPath, 'utf8'))
  const morningData = JSON.parse(fs.readFileSync(morningPath, 'utf8'))

  assert.equal(nightData.metadata.travelLimitMinutes, 10)
  assert.equal(nightData.metadata.totalGridCount, 182)
  assert.equal(morningData.metadata.baselineCoveredGridCount, 157)
  assert.equal(morningData.metadata.baselineBlindGridCount, 25)
  assert.equal(nightData.zones.length, 5)

  // 验证 5 个内部片区互斥且无遗漏覆盖全部 182 个网格
  const coveredAcrossZones = new Set()
  for (const z of nightData.zones) {
    for (const gid of z.gridIds) {
      assert.ok(!coveredAcrossZones.has(gid), `网格 ${gid} 不应跨内部片区重复`)
      coveredAcrossZones.add(gid)
    }
  }
  assert.equal(coveredAcrossZones.size, 182)

  // 所有候选场地 rawId 跨片区唯一，且教学候选不落在高速主线上
  const seenRawIds = new Set()
  const seenCandidateIds = new Set()
  for (const cand of nightData.candidates) {
    assert.ok(!seenRawIds.has(cand.rawId), `候选 rawId 不应跨片区重复：${cand.rawId}`)
    assert.ok(!seenCandidateIds.has(cand.id), `候选 id 重复：${cand.id}`)
    seenRawIds.add(cand.rawId)
    seenCandidateIds.add(cand.id)

    assert.ok(
      cand.sourceType === 'amap_parking_poi' || cand.sourceType === 'road_node_demo',
      `候选来源类型未明确区分：${cand.sourceType}`,
    )
    if (cand.sourceType === 'road_node_demo') {
      assert.ok(!String(cand.name).includes('高速'), `教学候选不应吸附高速主线：${cand.name}`)
    }
    assert.deepEqual(cand.defaultChecklist, {
      parking: 'pending',
      land: 'pending',
      roadAccess: 'pending',
      power: 'pending',
    })

    const travelMap = nightData.candidateTravelMinutes[cand.id]
    assert.ok(travelMap && typeof travelMap === 'object')
    for (const [gridId, minutes] of Object.entries(travelMap)) {
      assert.ok(nightData.gridBaselines[gridId], `耗时矩阵包含未知网格：${gridId}`)
      assert.ok(typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0)
    }
  }

  // 每个片区网格 ID 均存在于 gridBaselines 且无重复
  for (const zone of nightData.zones) {
    assert.equal(new Set(zone.gridIds).size, zone.gridIds.length)
    assert.ok(zone.candidateIds.length >= 1, `片区 ${zone.id} 至少应有 1 处候选`)
    for (const gid of zone.gridIds) {
      const base = nightData.gridBaselines[gid]
      assert.ok(base, `片区 ${zone.id} 引用了不存在的网格 ${gid}`)
      if (base.routeStatus === 'unreachable') {
        assert.equal(base.baselineMinutes, null)
        assert.equal(base.baselineCovered, false)
      }
    }
  }
})

test('fetchSiteSelectionScenario validates response shape and surfaces API errors', async () => {
  const originalFetch = globalThis.fetch
  try {
    let requestedUrl = ''
    globalThis.fetch = async (url) => {
      requestedUrl = String(url)
      return {
        ok: true,
        async json() {
          return {
            metadata: { travelLimitMinutes: 10 },
            zones: [],
            candidates: [],
            gridBaselines: {},
            candidateTravelMinutes: {},
          }
        },
      }
    }

    const okResult = await fetchSiteSelectionScenario('weekday_night')
    assert.equal(requestedUrl, '/api/site-selection?scenario=weekday_night')
    assert.equal(okResult.metadata.travelLimitMinutes, 10)

    globalThis.fetch = async () => ({
      ok: false,
      status: 404,
      async json() {
        return { error: '未找到受控资产文件' }
      },
    })
    await assert.rejects(
      () => fetchSiteSelectionScenario('weekday_night'),
      /加载新增选址情景数据失败（未找到受控资产文件）/,
    )

    globalThis.fetch = async () => ({
      ok: true,
      async json() {
        return { metadata: {} }
      },
    })
    await assert.rejects(
      () => fetchSiteSelectionScenario('weekday_night'),
      /新增选址情景数据格式无效/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('evaluateCustomSitePoint scans search radius, extracts smooth buildable contours, and avoids existing stations', () => {
  // 1. 研究区外 600m 探索范围 → 无可建轮廓
  const outside = evaluateCustomSitePoint({ lng: 113.65, lat: 34.03, radiusM: 600, scenarioKey: 'weekday_morning' })
  assert.equal(outside.feasible, false)
  assert.equal(outside.insideBoundary, false)
  assert.equal(outside.buildableGeometry, null)
  assert.equal(outside.buildableAreaKm2, 0)

  // 2. 魏北片区普通道路周边 600m 探索范围 + 站点等级配置 → 勾勒轮廓并返回每块 contourRegions 地价/面积/适配详情
  const feasibleZone = evaluateCustomSitePoint({
    lng: 113.784,
    lat: 34.077,
    radiusM: 600,
    scenarioKey: 'weekday_morning',
    stationConfig: { tier: 'hub', gunCount: 16, gunPowerKw: 180 },
  })
  assert.equal(feasibleZone.insideBoundary, true)
  assert.equal(feasibleZone.zoneId, 'zone_north')
  assert.equal(feasibleZone.feasible, true)
  assert.ok(feasibleZone.buildableAreaKm2 > 0)
  assert.ok(feasibleZone.buildableGeometry && ['Polygon', 'MultiPolygon'].includes(feasibleZone.buildableGeometry.type))
  assert.ok(Object.keys(feasibleZone.travelMinutes).length > 5)
  assert.equal(feasibleZone.stationConfig.tier, 'hub')
  assert.equal(feasibleZone.stationConfig.totalPowerKw, 16 * 180)
  assert.ok(feasibleZone.stationConfig.transformerKva >= 2000)
  assert.ok(Array.isArray(feasibleZone.contourRegions) && feasibleZone.contourRegions.length >= 1)
  const firstRegion = feasibleZone.contourRegions[0]
  assert.ok(firstRegion.areaM2 > 0)
  assert.ok(firstRegion.estimatedLandPricePerM2 > 0)
  assert.ok(typeof firstRegion.costPerformanceLabel === 'string' && firstRegion.costPerformanceLabel.length > 0)
  assert.ok(Array.isArray(firstRegion.ringsWgs84) && firstRegion.ringsWgs84.length >= 1)

  // 3. 点击落在既有公开充电站上时：600m 探索范围自动挖空 150m 禁建圈并找到周边可建轮廓与推荐落点（推荐落点距既有站 >= 150m）
  const stationsPath = resolveAssetFile('stations')
  const stationsGeo = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))
  const samplePublicStation = stationsGeo.features.find(
    f => f.properties?.inside_boundary !== false && f.properties?.public_access !== false,
  )
  assert.ok(samplePublicStation)
  const [stLng, stLat] = samplePublicStation.geometry.coordinates
  const aroundStation = evaluateCustomSitePoint({ lng: stLng, lat: stLat, radiusM: 600, scenarioKey: 'weekday_morning' })
  assert.equal(aroundStation.feasible, true)
  assert.ok(aroundStation.buildableGeometry)
  assert.ok(aroundStation.nearestExistingStation.distM >= 150, '轮廓内自动推荐落点必须避开既有站禁建圈')

  const exactStation = evaluateCustomSitePoint({
    lng: 113.8000042,
    lat: 34.0623409,
    pinExact: true,
    stationClearanceM: 200,
    scenarioKey: 'weekday_morning',
  })
  const spacing = exactStation.checks.find(check => check.key === 'spacing')
  assert.equal(exactStation.insideBoundary, true)
  assert.equal(exactStation.nearestExistingStation.distM, 0)
  assert.equal(exactStation.checks.find(check => check.key === 'road_access').passed, true)
  assert.equal(spacing.passed, false)
  assert.equal(exactStation.feasible, false)
  assert.equal(exactStation.verdictKey, 'blocked')
  assert.ok(exactStation.blockReasons.includes(spacing.detail))
  assert.deepEqual(exactStation.travelMinutes, {})

  // 4. 仿 Atlas 动态约束因子：收窄道路走廊宽度会减少可建面积，扩大半径至 2000m 仍可正常输出平滑轮廓
  const wideCorridor = evaluateCustomSitePoint({
    lng: 113.784,
    lat: 34.077,
    radiusM: 1000,
    roadCorridorM: 180,
    stationClearanceM: 200,
    scenarioKey: 'weekday_morning',
  })
  const narrowCorridor = evaluateCustomSitePoint({
    lng: 113.784,
    lat: 34.077,
    radiusM: 1000,
    roadCorridorM: 70,
    stationClearanceM: 200,
    scenarioKey: 'weekday_morning',
  })
  assert.equal(wideCorridor.roadCorridorM, 180)
  assert.equal(narrowCorridor.roadCorridorM, 70)
  assert.ok(narrowCorridor.buildableAreaKm2 > 0 && narrowCorridor.buildableAreaKm2 < wideCorridor.buildableAreaKm2)

  const largeBuffer = evaluateCustomSitePoint({
    lng: 113.784,
    lat: 34.077,
    radiusM: 2000,
    roadCorridorM: 95,
    stationClearanceM: 250,
    scenarioKey: 'weekday_morning',
  })
  assert.equal(largeBuffer.searchRadiusM, 2000)
  assert.equal(largeBuffer.feasible, true)
  assert.ok(largeBuffer.buildableAreaKm2 > 0)
})

test('evaluateSiteSelectionPoint builds query string and validates response shape', async () => {
  const originalFetch = globalThis.fetch
  try {
    let calledUrl = ''
    globalThis.fetch = async (url) => {
      calledUrl = String(url)
      return {
        ok: true,
        async json() {
          return { feasible: true, checks: [], travelMinutes: {} }
        },
      }
    }
    const res = await evaluateSiteSelectionPoint({
      lng: 113.784,
      lat: 34.077,
      scenarioKey: 'weekday_morning',
      maxLandPricePerM2: 2200,
      requireParkingOnly: true,
      avoidCongestedRoads: true,
      stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    })
    assert.ok(calledUrl.includes('/api/site-selection/evaluate-point?'))
    assert.ok(calledUrl.includes('lng=113.784'))
    assert.ok(calledUrl.includes('maxLandPricePerM2=2200'))
    assert.ok(calledUrl.includes('requireParkingOnly=1'))
    assert.ok(calledUrl.includes('avoidCongestedRoads=1'))
    assert.ok(calledUrl.includes('tier=standard'))
    assert.ok(calledUrl.includes('gunCount=10'))
    assert.ok(calledUrl.includes('gunPowerKw=120'))
    assert.equal(res.feasible, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('evaluateCustomSitePoint excludes S05 remote-sensing buildings/water and reshapes buildable area by dynamic conditions', () => {
  // 校验 S05 遥感建筑、水体与 OSM 居住区/安全红线资产已登记在白名单并存在
  const bPath = resolveAssetFile('buildings3d')
  const wPath = resolveAssetFile('waterPolygons')
  const sPath = resolveAssetFile('sitingContext')
  assert.ok(bPath && fs.existsSync(bPath), 'S05 建筑轮廓文件应存在')
  assert.ok(wPath && fs.existsSync(wPath), 'S05 水体轮廓文件应存在')
  assert.ok(sPath && fs.existsSync(sPath), 'OSM 用地与安全红线文件应存在')

  // 选取主城建筑与居住区交错片区对比开启/关闭遥感建筑与居住区剔除
  const withBuildingClear = evaluateCustomSitePoint({
    lng: 113.848,
    lat: 34.036,
    radiusM: 1000,
    excludeBuildings: true,
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    scenarioKey: 'weekday_morning',
  })
  const withoutBuildingClear = evaluateCustomSitePoint({
    lng: 113.848,
    lat: 34.036,
    radiusM: 1000,
    excludeBuildings: false,
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    scenarioKey: 'weekday_morning',
  })
  assert.ok(withBuildingClear.remoteSensingStats.excludedBuildingCount > 10, '探索范围内应识别并扣除 S05 建筑')
  assert.equal(withBuildingClear.remoteSensingStats.excludeResidentialZones, true, '标准中型站应自动避让居住区内部')
  assert.ok(withBuildingClear.remoteSensingStats.excludedResidentialCount >= 1, '探索范围内应识别并扣除 OSM 居住区地块')
  assert.ok(
    withBuildingClear.buildableAreaKm2 < withoutBuildingClear.buildableAreaKm2,
    '开启遥感建筑与居住区剔除后，可建空白净面积应严格小于未剔除对照面积',
  )
  assert.ok(
    withBuildingClear.nearbyCarriers && typeof withBuildingClear.nearbyCarriers.surfaceCount === 'number'
      && typeof withBuildingClear.nearbyCarriers.undergroundCount === 'number',
    '应返回选点后周边地上/地下停车载体查勘摘要',
  )

  // 微型便民站允许社区边缘补盲，而大型枢纽超充站严格排除居住区内部且退距更大
  const microPlan = evaluateCustomSitePoint({
    lng: 113.79,
    lat: 34.065,
    radiusM: 1000,
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
    scenarioKey: 'weekday_morning',
  })
  const hubPlan = evaluateCustomSitePoint({
    lng: 113.79,
    lat: 34.065,
    radiusM: 1000,
    stationConfig: { tier: 'hub', gunCount: 20, gunPowerKw: 240 },
    scenarioKey: 'weekday_morning',
  })
  assert.equal(microPlan.remoteSensingStats.excludeResidentialZones, false)
  assert.equal(hubPlan.remoteSensingStats.excludeResidentialZones, true)
  assert.ok(
    hubPlan.buildableAreaKm2 < microPlan.buildableAreaKm2,
    '大型枢纽超充站自动排除居住区内部后，可建空白面积应显著小于微型便民站',
  )

  // 地价上限动态收紧会进一步缩小空白可建区域
  const tightLandPrice = evaluateCustomSitePoint({
    lng: 113.848,
    lat: 34.036,
    radiusM: 1000,
    excludeBuildings: true,
    maxLandPricePerM2: 2000,
    scenarioKey: 'weekday_morning',
  })
  assert.ok(
    tightLandPrice.buildableAreaKm2 < withBuildingClear.buildableAreaKm2,
    '收紧参考地价上限应动态削减高地价空白可建面积',
  )

  // pinExact 模式应严格保留用户点击的精确空地坐标（不自动漂移到其他点）
  const pinned = evaluateCustomSitePoint({
    lng: 113.792345,
    lat: 34.061234,
    pinExact: true,
    scenarioKey: 'weekday_morning',
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
  })
  assert.equal(pinned.pinExact, true)
  assert.deepEqual(pinned.coordinates, [113.792345, 34.061234])
  assert.equal(pinned.feasible, true)
  assert.ok(Object.keys(pinned.travelMinutes).length > 5)
  assert.ok(pinned.nearbyCarriers && typeof pinned.nearbyCarriers.surfaceCount === 'number')
})
