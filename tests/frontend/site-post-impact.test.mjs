import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSiteDecisionImpact,
  buildSitePostConstructionImpact,
  classifyNeighborStationOutcome,
  classifyReliefImpactTier,
  computeGiniCoefficient,
  computeLocalHexImpact,
  computeLorenzCurve,
  computeMarginalCoverageSeries,
  computePlanInvestment,
  computePlanStationRelief,
  computeSpatialCoverageAndEquity,
  computeZoneAccessibilityComparison,
  findNearestSubstationInfo,
  LAND_ACQUISITION_MODES,
  PLAN_FINANCE_SCENARIOS,
  selectVisibleReliefStations,
} from '../../frontend/src/features/sites/models/sitePostImpact.js'

test('computeGiniCoefficient 对极小样例满足手算解析值', () => {
  assert.equal(computeGiniCoefficient([5, 5, 5, 5]), 0)
  // [0, 0, 10]：sum=10, n=3, weighted=(-2*0 + 0*0 + 2*10)=20 -> 20 / 30 = 0.667
  assert.equal(computeGiniCoefficient([0, 0, 10]), 0.667)
  assert.equal(computeGiniCoefficient([]), 0)
})

test('组合分流每格只分给更快的一站，盲区与未提速需求不转移', () => {
  const oldStation = {
    id: 'old', lng: 113.8, lat: 34, dcGuns: 8, acGuns: 0, publicAccess: true, dailyOpenHours: 24,
    effectiveGuns: 8, simultaneousFactor: 1, installedPowerKw: 960, siteCapacityLimitKw: 960,
  }
  const candidates = [
    { id: 'a', code: 'A', coordinates: [113.81, 34] },
    { id: 'b', code: 'B', coordinates: [113.82, 34] },
  ]
  const zoneGridIds = ['east', 'west', 'same', 'blind', 'east']
  const gridBaselines = {
    east: { baselineStationId: 'old', baselineMinutes: 8 },
    west: { baselineStationId: 'old', baselineMinutes: 8 },
    same: { baselineStationId: 'old', baselineMinutes: 8 },
    blind: { baselineStationId: 'old', baselineMinutes: 12 },
  }
  const candidateTravelMinutes = {
    a: { east: 4, west: 6, same: 8, blind: 1 },
    b: { east: 6, west: 4, same: 10, blind: 2 },
  }
  const demandSnapshot = {
    detailsByGridId: new Map(zoneGridIds.map(id => [id, { estimatedOwnerScale: 100 }])),
  }
  const options = { candidates, zoneGridIds, gridBaselines, candidateTravelMinutes, demandSnapshot, stations: [oldStation] }
  const report = computePlanStationRelief(options)
  assert.equal(report.status, 'ready')
  assert.equal(report.shiftedOwners, 42)
  assert.equal(report.relievedStations.length, 1)
  const [row] = report.relievedStations
  assert.deepEqual(row.coordinates, [113.8, 34])
  assert.deepEqual(row.destinations.map(target => [target.code, target.shiftedOwners]), [['A', 21], ['B', 21]])
  assert.equal(row.offloadPct, 14)
  assert.equal(row.afterLoadPct, Number((row.beforeLoadPct * 0.86).toFixed(1)))
  assert.ok(row.afterQueueMin <= row.beforeQueueMin)

  const oneStation = computePlanStationRelief({ ...options, candidates: candidates.slice(0, 1) })
  assert.equal(oneStation.shiftedOwners, 31.5)
  const limited = computePlanStationRelief({ ...options, stationConfig: { gunCount: 2 } })
  assert.ok(Math.abs(limited.shiftedOwners - 4 * 360 / 35) < 1e-10)
  assert.equal(computePlanStationRelief({ ...options, candidates: [] }).status, 'baseline')
  assert.equal(computePlanStationRelief({ ...options, stations: [] }).status, 'unavailable')
  assert.equal(computePlanStationRelief({ ...options, candidateTravelMinutes: {} }).status, 'unavailable')
  assert.equal(computePlanStationRelief({ ...options, candidateTravelMinutes: { a: {}, b: {} } }).status, 'ready')
})

test('组合投资按各站配置相加，单站回本与组合回本使用各自测算状态', () => {
  const candidates = [
    { id: 'a', code: 'A', estimatedLandPricePerM2: 1400, stationConfig: { gunCount: 6 } },
    { id: 'b', code: 'B', estimatedLandPricePerM2: 2300, stationConfig: { gunCount: 12 } },
  ]
  const stations = [{
    publicAccess: true, dailyOpenHours: 24, dcGuns: 20, acGuns: 0, effectiveGuns: 18,
    simultaneousFactor: 0.6, installedPowerKw: 2400, siteCapacityLimitKw: 1440,
  }]
  const first = computePlanInvestment({ stations, candidates: candidates.slice(0, 1) })
  const second = computePlanInvestment({ stations, candidates: candidates.slice(1) })
  assert.equal(computePlanInvestment({ candidates: candidates.slice(0, 1) }).financeStatus, 'unavailable')
  const combined = computePlanInvestment({ candidates })
  assert.deepEqual(combined.sites.map(site => site.id), ['a', 'b'])
  assert.equal(combined.totalInvestWan, Number((first.totalInvestWan + second.totalInvestWan).toFixed(1)))
  assert.ok(first.paybackYears > 0)
  assert.equal(combined.paybackYears, undefined)
  assert.equal(combined.financeStatus, 'unavailable')
  assert.equal(computePlanInvestment(), null)
})

test('组合按分时车程区分补盲和分流，去重后折算全天用电与年净收益', () => {
  const candidates = [
    { id: 'a', code: 'A', estimatedLandPricePerM2: 1400 },
    { id: 'b', code: 'B', estimatedLandPricePerM2: 2300 },
  ]
  const zoneGridIds = ['infill', 'diverted', 'infill']
  const demandSnapshot = {
    detailsByGridId: new Map([
      ['infill', { ownerScaleBreakdown: [{ id: 'work', poiCount: 1, totalCategoryPois: 4 }] }],
      ['diverted', { ownerScaleBreakdown: [{ id: 'work', poiCount: 2, totalCategoryPois: 4 }] }],
    ]),
  }
  const gridBaselines = {
    infill: { baselineCovered: false, baselineMinutes: 14, baselineStationId: 'distant' },
    diverted: { baselineCovered: true, baselineMinutes: 8, baselineStationId: 'old' },
  }
  const financeScenarios = Object.fromEntries(PLAN_FINANCE_SCENARIOS.map(({ key }) => [key, {
    gridBaselines,
    candidateTravelMinutes: { a: {}, b: {} },
  }]))
  financeScenarios.weekday_morning.candidateTravelMinutes = {
    a: { infill: 4, diverted: 6 },
    b: { infill: 5, diverted: 4 },
  }
  financeScenarios.weekend_afternoon.candidateTravelMinutes = {
    a: { infill: 4, diverted: 8 },
    b: { infill: 4, diverted: 9 },
  }
  const options = { candidates, zoneGridIds, demandSnapshot, financeScenarios }
  const report = computePlanInvestment(options)
  const [siteA, siteB] = report.sites
  const weekdayInfill = 226.59 / 4
  const weekdayDiverted = 226.59 / 2 * 0.21
  const weekdayEnergy = (weekdayInfill + weekdayDiverted) * 36
  const weekendEnergy = 217.57 / 4 * 36
  const annualRevenue = (weekdayEnergy * 5 + weekendEnergy * 2) / 7 * 0.38 * 0.78 * 365 / 10000

  assert.equal(report.financeStatus, 'ready')
  assert.equal(siteA.infillStarts, weekdayInfill)
  assert.equal(siteA.divertedStarts, 0)
  assert.equal(siteB.infillStarts, 0)
  assert.ok(Math.abs(siteB.divertedStarts - weekdayDiverted) < 1e-10)
  assert.ok(Math.abs(report.dailyEnergyKwh - weekdayEnergy) < 1e-10)
  assert.ok(Math.abs(report.annualNetRevenueWan - annualRevenue) < 1e-10)
  assert.ok(Math.abs(report.paybackYears - report.totalInvestWan / annualRevenue) < 1e-10)

  const weekend = computePlanInvestment({ ...options, dayType: 'weekend', candidates: [...candidates].reverse() })
  assert.equal(weekend.dailyEnergyKwh, weekendEnergy)
  assert.equal(weekend.sites.find(site => site.id === 'b').dailyEnergyKwh, 0)
  assert.equal(weekend.annualNetRevenueWan, report.annualNetRevenueWan)

  // 两类需求使用同一承接上限，低功率方案由时段电量上限约束。
  financeScenarios.weekday_morning.candidateTravelMinutes.b = {}
  const limited = computePlanInvestment({ ...options, stationConfig: { gunCount: 2, gunPowerKw: 60 } })
  // 同站同时率已全项目统一为 0.60：单日限流上限为 2 * 60 * 0.60 * 6 kWh
  assert.ok(Math.abs(limited.dailyEnergyKwh - 2 * 60 * 0.6 * 6) < 1e-10)
  assert.ok(limited.infillStarts > 0 && limited.divertedStarts > 0)
  assert.ok(Math.abs(limited.infillStarts / limited.divertedStarts - weekdayInfill / (weekdayDiverted / 2)) < 1e-10)

  for (const scenario of Object.values(financeScenarios)) scenario.candidateTravelMinutes = { a: {}, b: {} }
  const zeroDemand = computePlanInvestment(options)
  assert.equal(zeroDemand.financeStatus, 'ready')
  assert.equal(zeroDemand.annualNetRevenueWan, 0)
  assert.equal(zeroDemand.paybackYears, null)
  delete financeScenarios.weekend_night
  assert.equal(computePlanInvestment(options).financeStatus, 'unavailable')
})

test('buildSitePostConstructionImpact 完整输出四维建后影响评估且严格处理不可建候选', () => {
  // 1. 不可建候选返回 null
  assert.equal(
    buildSitePostConstructionImpact({
      candidate: { id: 'bad', code: 'P0', feasible: false },
    }),
    null,
  )

  // 2. 构造可控教学样例：3 个网格（H1 盲区高需 0 站、H2 已覆盖、H3 盲区 0 站）+ 2 座既有高负荷老站 + 1 条 S06 拥堵道路
  const zoneGridIds = ['H1', 'H2', 'H3']
  const gridBaselines = {
    H1: { gridId: 'H1', baselineMinutes: 14.0, baselineCovered: false },
    H2: { gridId: 'H2', baselineMinutes: 3.5, baselineCovered: true, baselineStationId: 'st_near_busy' },
    H3: { gridId: 'H3', baselineMinutes: 12.5, baselineCovered: false },
  }
  const candidateTravelMinutes = {
    cand_p1: { H1: 2.5, H2: 3.2, H3: 6.0 },
  }
  const demandByGridId = { H1: 30, H2: 20, H3: 10 }
  const demandSnapshot = {
    districtMeanIndex: 15,
    detailsByGridId: new Map([
      ['H1', { demandIndex: 24, stations: [] }],
      ['H2', { demandIndex: 18, estimatedOwnerScale: 20, stations: [{ id: 'st_near_busy' }] }],
      ['H3', { demandIndex: 10, stations: [] }],
    ]),
  }

  const stations = [
    {
      id: 'st_near_busy',
      name: '近邻高负荷既有站',
      coordinates: [113.822, 34.036],
      insideBoundary: true,
      statusKey: 'available',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 6,
      acGuns: 0,
      gunCount: 6, simultaneousFactor: 0.6, installedPowerKw: 720, siteCapacityLimitKw: 432,
      availabilityRate: 0.85,
    },
    {
      id: 'st_mid',
      name: '中距既有站',
      coordinates: [113.83, 34.041],
      insideBoundary: true,
      statusKey: 'available',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 12,
      acGuns: 4,
      gunCount: 16, simultaneousFactor: 0.6, installedPowerKw: 1468, siteCapacityLimitKw: 880,
      availabilityRate: 0.94,
    },
    {
      id: 'st_closed',
      name: '停运站（应被过滤）',
      coordinates: [113.821, 34.035],
      insideBoundary: true,
      statusKey: 'unavailable',
      publicAccess: false,
      dcGuns: 8,
      acGuns: 0,
    },
  ]

  const roadSpeedsGeojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          osmId: '1001',
          name: '七一路',
          highway: 'primary',
          freeflowSpeedKmh: 50,
          scenarios: {
            weekday_morning: {
              speedKmh: 22.5,
              tti: 2.22,
              statusKey: 'congested',
            },
          },
        },
        geometry: {
          type: 'LineString',
          coordinates: [[113.819, 34.034], [113.824, 34.034]],
        },
      },
    ],
  }

  const impact = buildSitePostConstructionImpact({
    candidate: {
      id: 'cand_p1',
      code: 'P1',
      gridId: 'H1',
      coordinates: [113.82, 34.034],
      snappedRoadName: '七一路',
      estimatedLandPricePerM2: 2400,
      feasible: true,
    },
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    demandSnapshot,
    stations,
    roadSpeedsGeojson,
    dayType: 'weekday',
    timePeriod: 'morning',
  })

  assert.ok(impact, '可建候选应返回完整四维评估对象')

  // 维度 1：空间覆盖与公平性
  assert.equal(impact.spatial.newlyCoveredGridCount, 2)
  assert.equal(impact.spatial.afterBlindCount, 0)
  assert.ok(impact.spatial.afterCoveragePct > impact.spatial.beforeCoveragePct)
  assert.ok(impact.spatial.avgMinutesDrop > 0)
  assert.ok(impact.spatial.afterGini < impact.spatial.beforeGini, '补盲后空间可达性基尼系数应下降')
  assert.equal(impact.spatial.highDemandZeroImproved, 1)
  assert.equal(impact.spatial.gridDemandChanges.length, 3)
  assert.equal(impact.spatial.gridDemandChanges.filter(g => g.newlyCovered).length, 2)
  assert.ok(impact.spatial.gridDemandChanges.some(g => g.pressureDrop > 0), '补盲/提速网格应产生正向需求减压')

  // 只有原来覆盖 H2 的既有站有可分流需求，两格盲区只计入覆盖改善。
  assert.equal(impact.relief.relievedStations.length, 1)
  assert.equal(impact.relief.relievedStations[0].id, 'st_near_busy')
  assert.ok(impact.relief.relievedStations[0].loadDropPct > 0)
  assert.ok(impact.relief.relievedStations[0].afterLoadPct < impact.relief.relievedStations[0].beforeLoadPct)
  assert.ok(['strong', 'medium', 'mild'].includes(impact.relief.relievedStations[0].impactTier))
  assert.ok(impact.relief.relievedStations[0].impactStyle.strokeWeight > 0)
  assert.ok(impact.relief.avgLoadDropPct > 0)

  const strongTier = classifyReliefImpactTier({ loadDropPct: 16, queueDropMin: 4 })
  const mediumTier = classifyReliefImpactTier({ loadDropPct: 10, queueDropMin: 1 })
  const mildTier = classifyReliefImpactTier({ loadDropPct: 4, queueDropMin: 0 })
  assert.equal(strongTier.key, 'strong')
  assert.equal(mediumTier.key, 'medium')
  assert.equal(mildTier.key, 'mild')
  assert.ok(strongTier.strokeWeight > mediumTier.strokeWeight && mediumTier.strokeWeight > mildTier.strokeWeight)
  assert.notEqual(strongTier.strokeColor, mediumTier.strokeColor)
  assert.notEqual(mediumTier.strokeColor, mildTier.strokeColor)

  // 维度 3：24h 负荷曲线 + 配电容量 + 静态投资构成
  assert.equal(impact.loadEcon.hourlyCurve.length, 24)
  assert.ok(impact.loadEcon.dailyEnergyKwh > 0)
  assert.ok(impact.loadEcon.transformerKva >= 800)
  assert.equal(
    Number((impact.loadEcon.equipmentCostWan + impact.loadEcon.landCostWan).toFixed(1)),
    impact.loadEcon.totalInvestWan,
  )
  assert.ok(impact.loadEcon.paybackYears > 0)

  // 维度 4：S06 真实路网 TTI + 拥堵缓冲建议 + 双碳估算
  assert.equal(impact.trafficCarbon.accessRoad.roadName, '七一路')
  assert.equal(impact.trafficCarbon.accessRoad.fromRealS06, true)
  assert.ok(impact.trafficCarbon.accessRoad.tti > 1.9)
  assert.equal(impact.trafficCarbon.adviceTone, 'congested')
  assert.match(impact.trafficCarbon.bufferAdvice, /缓冲段/)
  assert.ok(impact.trafficCarbon.dailySavedDetourKm > 0)
  assert.ok(impact.trafficCarbon.annualCo2ReductionTons > 0)
  assert.match(impact.trafficCarbon.scenarioFootnote, /情景估算/)
})

test('computeLocalHexImpact 聚焦建设所在六边形局域减压并识别真正减轻压力的主方向', () => {
  const makeHex = (gridId, cLng, cLat) => ({
    type: 'Feature',
    properties: { gridId },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [cLng - 0.002, cLat - 0.002],
        [cLng + 0.002, cLat - 0.002],
        [cLng + 0.002, cLat + 0.002],
        [cLng - 0.002, cLat + 0.002],
        [cLng - 0.002, cLat - 0.002],
      ]],
    },
  })

  // 中心建站格 H0（已有覆盖但高需求），正东高需紧缺格 H_E（0.74km），正西低需格 H_W（0.74km），远郊 4km 格 H_FAR（应被局域排除）
  const hexGridGeojson = {
    type: 'FeatureCollection',
    features: [
      makeHex('H0', 113.820, 34.035),
      makeHex('H_E', 113.828, 34.035),
      makeHex('H_W', 113.812, 34.035),
      makeHex('H_FAR', 113.870, 34.035),
    ],
  }

  const spatialImpact = {
    gridDemandChanges: [
      { gridId: 'H0', demand: 60, demandNorm: 0.9, beforeMinutes: 3.2, afterMinutes: 1.0, dropMin: 2.2, baselineCovered: true, coveredAfter: true, newlyCovered: false },
      { gridId: 'H_E', demand: 70, demandNorm: 1.0, beforeMinutes: 5.0, afterMinutes: 2.8, dropMin: 2.2, baselineCovered: true, coveredAfter: true, newlyCovered: false },
      { gridId: 'H_W', demand: 10, demandNorm: 0.15, beforeMinutes: 3.0, afterMinutes: 2.8, dropMin: 0.2, baselineCovered: true, coveredAfter: true, newlyCovered: false },
      { gridId: 'H_FAR', demand: 50, demandNorm: 0.75, beforeMinutes: 6.0, afterMinutes: 6.0, dropMin: 0, baselineCovered: true, coveredAfter: true, newlyCovered: false },
    ],
  }

  const candidate = {
    id: 'p1',
    code: 'P1',
    gridId: 'H0',
    coordinates: [113.820, 34.035],
    shortName: '自选中心站',
  }

  const local = computeLocalHexImpact({
    anchorCandidate: candidate,
    planCandidates: [candidate],
    hexGridGeojson,
    spatialImpact,
    stations: [
      { id: 's_old', coordinates: [113.819, 34.035], insideBoundary: true, statusKey: 'available', publicAccess: true, dcGuns: 8, acGuns: 0 },
    ],
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
  })

  assert.ok(local)
  assert.equal(local.anchorGridId, 'H0')
  // 4km 外的 H_FAR 不应混入局域影响圈
  assert.equal(local.localGridCount, 3)
  assert.equal(local.localGrids.some(g => g.gridId === 'H_FAR'), false)
  // 即使全区原本 100% 几何覆盖，所在格与局域供给压力仍显著下降
  assert.ok(local.summary.anchorAfterPressure < local.summary.anchorBeforePressure)
  assert.ok(local.summary.anchorReliefPct > 20)
  assert.ok(local.summary.localAfterGuns > local.summary.localBeforeGuns)
  assert.ok(local.summary.affectedGridCount >= 2)
  // 高需求的「正东」方向应排在首位为主减压方向
  assert.equal(local.primaryDirections[0].key, 'E')
  assert.equal(local.primaryDirections[0].label, '正东')
})

test('洛伦兹曲线、圈层可达性对比与边际递增曲线满足手算样例', () => {
  // 1. 洛伦兹曲线手算：[1, 1, 2, 6]，sum=10，4段采样：0, 0.1, 0.2, 0.4, 1.0
  assert.deepEqual(computeLorenzCurve([1, 1, 2, 6], 4), [
    { x: 0, y: 0 },
    { x: 0.25, y: 0.1 },
    { x: 0.5, y: 0.2 },
    { x: 0.75, y: 0.4 },
    { x: 1, y: 1 },
  ])
  assert.deepEqual(computeLorenzCurve([]), [{ x: 0, y: 0 }, { x: 1, y: 1 }])

  // 2. 圈层可达性分组均值
  const zoneBars = computeZoneAccessibilityComparison([
    { baselineCovered: true, beforeMinutes: 3.0, afterMinutes: 3.0 },
    { baselineCovered: true, beforeMinutes: 8.5, afterMinutes: 5.5 },
    { baselineCovered: false, beforeMinutes: 14.0, afterMinutes: 6.0 },
    { baselineCovered: false, beforeMinutes: null, afterMinutes: null },
  ])
  assert.equal(zoneBars.find(b => b.key === 'core').beforeAvgMin, 3)
  assert.equal(zoneBars.find(b => b.key === 'near').beforeAvgMin, null)
  assert.equal(zoneBars.find(b => b.key === 'edge').dropMin, 3)
  assert.equal(zoneBars.find(b => b.key === 'blind').gridCount, 2)
  assert.equal(zoneBars.find(b => b.key === 'blind').dropMin, 8)

  // 3. 边际递增与完整空间评估集成
  const spatial = computeSpatialCoverageAndEquity({
    zoneGridIds: ['g1', 'g2'],
    gridBaselines: {
      g1: { baselineCovered: false, baselineMinutes: 14 },
      g2: { baselineCovered: false, baselineMinutes: 15 },
    },
    candidateTravelMinutes: {
      c1: { g1: 4, g2: 12 },
      c2: { g1: 8, g2: 5 },
    },
    demandByGridId: { g1: 10, g2: 10 },
    selectedCandidateIds: ['c1', 'c2'],
  })
  assert.deepEqual(spatial.marginalCoverageSeries.map(s => [s.step, s.coveragePct, s.marginalGainPct]), [
    [0, 0, 0],
    [1, 50, 50],
    [2, 100, 50],
  ])
  assert.ok(spatial.lorenzCurve.before.length >= 2)
  assert.ok(spatial.lorenzCurve.after.length >= 2)
  assert.equal(spatial.zoneAccessibilityBars.length, 4)
})

test('buildSiteDecisionImpact 正确识别老站复活与存量蚕食、挂钩变电站外线并区分三模式 CAPEX', () => {
  assert.equal(LAND_ACQUISITION_MODES.length, 3)
  assert.equal(classifyNeighborStationOutcome({ beforeLoadPct: 92, afterLoadPct: 74, offloadPct: 19 }).key, 'revived')
  assert.equal(classifyNeighborStationOutcome({ beforeLoadPct: 48, afterLoadPct: 39, offloadPct: 18 }).key, 'cannibal')
  assert.equal(classifyNeighborStationOutcome({ beforeLoadPct: 76, afterLoadPct: 65, offloadPct: 14 }).key, 'relieved')
  assert.equal(classifyNeighborStationOutcome({ beforeLoadPct: 62, afterLoadPct: 59, offloadPct: 4 }).key, 'mild')

  const subFeatures = [
    {
      geometry: { coordinates: [113.83, 34.04] },
      properties: { name: '魏都东变电站', voltage_kv_max: 110 },
    },
    {
      geometry: { coordinates: [113.9, 34.1] },
      properties: { name: '远郊变电站', voltage_kv_max: 220 },
    },
  ]
  const nearest = findNearestSubstationInfo([113.82, 34.035], subFeatures)
  assert.equal(nearest.name, '魏都东变电站')
  assert.ok(nearest.distKm > 0.5 && nearest.distKm < 2.0)
  assert.ok(nearest.lineCostWan >= 4)

  const baseInput = {
    candidates: [{ id: 'S09', code: 'S09', coordinates: [113.82, 34.035], estimatedLandPricePerM2: 2600 }],
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    localImpact: {
      summary: { beforeAvgMin: 7.4, afterAvgMin: 4.8, newlyCoveredCount: 3 },
      localGrids: [
        { gridId: 'H042', isAnchor: true, newlyCovered: false, beforeMinutes: 7.4, afterMinutes: 1.2, dropMin: 6.2, reliefPct: 48, centroid: [113.82, 34.035] },
        { gridId: 'H043', isAnchor: false, newlyCovered: true, beforeMinutes: 12.1, afterMinutes: 4.3, dropMin: 7.8, reliefPct: 60, centroid: [113.825, 34.036] },
      ],
    },
    stationRelief: {
      relievedStations: [
        { id: 'st1', name: '过载老站', shiftedOwners: 32, offloadPct: 19, beforeLoadPct: 91, afterLoadPct: 73, beforeQueueMin: 12, afterQueueMin: 2, coordinates: [113.818, 34.032] },
      ],
    },
    investment: { dailyEnergyKwh: 3200, infillStarts: 24, divertedStarts: 56 },
    substations: subFeatures,
  }
  const coopReport = buildSiteDecisionImpact({ ...baseInput, landMode: 'coop' })
  const buyReport = buildSiteDecisionImpact({ ...baseInput, landMode: 'buy' })

  assert.equal(coopReport.neighbors.revivedCount, 1)
  assert.equal(coopReport.neighbors.cannibalCount, 0)
  assert.equal(coopReport.flows.infillPct + coopReport.flows.healthyReliefPct + coopReport.flows.cannibalPct, 100)
  assert.equal(coopReport.journey.beforeTotalMin, Number((coopReport.journey.beforeDrive + coopReport.journey.beforeQueue).toFixed(1)))
  assert.equal(coopReport.journey.afterTotalMin, Number((coopReport.journey.afterDrive + coopReport.journey.afterQueue).toFixed(1)))
  assert.ok(coopReport.journey.savedTotalMin > 0)
  assert.ok(coopReport.concreteSources.some(s => s.kind === 'station' && s.label === '过载老站'))
  assert.ok(coopReport.concreteSources.some(s => s.kind === 'grid' && s.label.includes('H043')))
  assert.equal(coopReport.finance.npvSeries.length, 11)
  assert.ok(buyReport.finance.totalCapexWan > coopReport.finance.totalCapexWan)
  assert.equal(coopReport.nearestSubstation.name, '魏都东变电站')

  // 低负荷老站大比例分流应触发蚕食预警
  const cannibalReport = buildSiteDecisionImpact({
    ...baseInput,
    localImpact: { summary: { beforeAvgMin: 4.0, afterAvgMin: 3.5, newlyCoveredCount: 0 } },
    investment: { dailyEnergyKwh: 1200, infillStarts: 0, divertedStarts: 40 },
    stationRelief: {
      relievedStations: [
        { id: 'st2', name: '空闲老站', shiftedOwners: 40, offloadPct: 18, beforeLoadPct: 45, afterLoadPct: 37, beforeQueueMin: 0, afterQueueMin: 0 },
      ],
    },
  })
  assert.equal(cannibalReport.neighbors.cannibalCount, 1)
  assert.equal(cannibalReport.verdict.grade, 'D')
  assert.equal(buildSiteDecisionImpact({ candidates: [] }), null)
})

test('需求加权基尼系数与不可达盲区解锁车程改善符合解析口径', () => {
  // 加权基尼手算：[0, 10] 权重 [1, 9] -> W=10, sum(wx)=90, num=9*10*(20-9-10)=90 -> 90/900 = 0.1
  assert.equal(computeGiniCoefficient([0, 10], [1, 9]), 0.1)
  assert.equal(computeGiniCoefficient([0, 10], [1, 1]), 0.5)

  // 建前完全不可达（baselineMinutes: null）的盲区格建后 4 分钟可达，应计入平均车程改善与 unlockedUnreachableCount
  const spatial = computeSpatialCoverageAndEquity({
    zoneGridIds: ['g_unreach', 'g_ok'],
    gridBaselines: {
      g_unreach: { baselineCovered: false, baselineMinutes: null, routeStatus: 'unreachable' },
      g_ok: { baselineCovered: true, baselineMinutes: 4, routeStatus: 'ok' },
    },
    candidateTravelMinutes: { c1: { g_unreach: 4 } },
    demandByGridId: { g_unreach: 20, g_ok: 20 },
    selectedCandidateIds: ['c1'],
  })
  assert.equal(spatial.unlockedUnreachableCount, 1)
  // 建前加权均值=(30*20+4*20)/40=17.0，建后=(4*20+4*20)/40=4.0，降幅 13.0 分
  assert.equal(spatial.beforeAvgMinutes, 17)
  assert.equal(spatial.afterAvgMinutes, 4)
  assert.equal(spatial.avgMinutesDrop, 13)
  assert.equal(spatial.afterGini, 0)
  assert.ok(spatial.beforeGini > spatial.afterGini)
})

test('多站投资透传研究区 EV 保有量缩放，且单站功率积分电量不被误打折、10 年 NPV 受物理装机上限封顶', () => {
  // 1. 多站投资按研究区 EV 保有量（2 倍魏都）等比缩放
  const candidates = [
    { id: 'a', code: 'A', estimatedLandPricePerM2: 1400 },
    { id: 'b', code: 'B', estimatedLandPricePerM2: 2300 },
  ]
  const demandSnapshot = {
    detailsByGridId: new Map([
      ['infill', { ownerScaleBreakdown: [{ id: 'work', poiCount: 1, totalCategoryPois: 40 }] }],
    ]),
  }
  const gridBaselines = {
    infill: { baselineCovered: false, baselineMinutes: 14, baselineStationId: 'distant' },
  }
  const financeScenarios = Object.fromEntries(PLAN_FINANCE_SCENARIOS.map(({ key }) => [key, {
    gridBaselines,
    candidateTravelMinutes: { a: { infill: 4 }, b: {} },
  }]))
  const base1x = computePlanInvestment({
    candidates,
    zoneGridIds: ['infill'],
    demandSnapshot,
    financeScenarios,
    evTotalVehicles: 13311.1,
  })
  const scaled2x = computePlanInvestment({
    candidates,
    zoneGridIds: ['infill'],
    demandSnapshot,
    financeScenarios,
    evTotalVehicles: 26622.2,
  })
  assert.ok(Math.abs(scaled2x.dailyEnergyKwh - base1x.dailyEnergyKwh * 2) < 1e-6)

  // 2. 单站功率积分电量（无 infillStarts/divertedStarts）不得误乘 25.9/36，且 10 年收入受装机物理上限封顶
  const singlePowerReport = buildSiteDecisionImpact({
    candidates: [{ id: 'S1', code: 'S1', coordinates: [113.82, 34.035], estimatedLandPricePerM2: 2000 }],
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 }, // totalPowerKw=240, maxDaily=240*0.6*24*0.85=2937.6 kWh
    investment: { dailyEnergyKwh: 2400 },
  })
  // 物理积分电量应原样保留 2400 kWh，不被误砍至 1727 kWh
  assert.equal(singlePowerReport.finance.dailyEnergyKwh, 2400)
  // Y1 2400 kWh 按年增 6% 到 Y10 约 4055 kWh > 物理上限 2937.6 kWh，必触发物理封顶
  assert.equal(singlePowerReport.finance.capacityCappedIn10Yr, true)
  assert.ok(singlePowerReport.finance.maxAnnualGrossRevWan > 0)
})

test('selectVisibleReliefStations 过滤无共享格兜底并优先展示显著减压站点', () => {
  const dest = [{ id: 'c1', code: 'S07', coordinates: [113.82, 34.03] }]
  const mk = (id, tier, shiftedOwners, hasDest = true) => ({
    id,
    coordinates: [113.81, 34.04],
    impactTier: tier,
    shiftedOwners,
    loadDropPct: shiftedOwners,
    destinations: hasDest ? dest : [],
  })

  // 存在强/中减压时，不混入轻分流与无共享格站点，且按分流量降序最多取 10 座
  const mixed = [
    mk('no_dest', 'strong', 99, false),
    mk('mild_1', 'mild', 1),
    mk('med_1', 'medium', 4),
    mk('strong_1', 'strong', 12),
    ...Array.from({ length: 10 }, (_, i) => mk(`med_x_${i}`, 'medium', 2 + i * 0.1)),
  ]
  const picked = selectVisibleReliefStations(mixed)
  assert.equal(picked.length, 10)
  assert.equal(picked[0].id, 'strong_1')
  assert.ok(picked.every(item => item.impactTier === 'strong' || item.impactTier === 'medium'))
  assert.ok(!picked.some(item => item.id === 'no_dest' || item.id === 'mild_1'))

  // 仅存在轻分流时，最多回退展示分流量最大的 6 座
  const onlyMild = Array.from({ length: 9 }, (_, i) => mk(`m${i}`, 'mild', i + 0.2))
  const mildPicked = selectVisibleReliefStations(onlyMild)
  assert.equal(mildPicked.length, 6)
  assert.equal(mildPicked[0].id, 'm8')
  assert.equal(mildPicked[5].id, 'm3')
})

test('computePlanStationRelief 在 E2SFCA 二跳间接波及时不伪造兜底连线', () => {
  const makeStation = (id, lng) => ({
    id,
    name: id,
    lng,
    lat: 34.03,
    coordinates: [lng, 34.03],
    dcGuns: 2,
    acGuns: 0,
    effectiveGuns: 2,
    gunCount: 2,
    dcGunRatedKw: 120,
    acGunRatedKw: 0,
    simultaneousFactor: 1,
    installedPowerKw: 240,
    siteCapacityLimitKw: 240,
    publicAccess: true,
    insideBoundary: true,
    statusKey: 'available',
    openingHours: '00:00-24:00',
  })
  // G1 可达 mid 与 far；G2 可达 mid 与新站 c1。
  // c1 与 far 不共享任何 10 分钟需求格，但建后 mid 压力下降会通过 G1 把需求重分配给 far（或反向二跳影响）。
  const stations = [makeStation('mid', 113.81), makeStation('far', 113.83)]
  const demandSnapshot = {
    poisLoaded: true,
    detailsByGridId: new Map([
      ['G1', { estimatedChargingVehicles: 60, estimatedOwnerScale: 60, estimatedDcVehicles: 60, estimatedAcVehicles: 0 }],
      ['G2', { estimatedChargingVehicles: 60, estimatedOwnerScale: 60, estimatedDcVehicles: 60, estimatedAcVehicles: 0 }],
    ]),
  }
  const res = computePlanStationRelief({
    candidates: [{ id: 'c1', code: 'S07', coordinates: [113.80, 34.03] }],
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    zoneGridIds: ['G1', 'G2'],
    gridBaselines: {
      G1: { baselineStationId: 'mid', baselineMinutes: 3, baselineCovered: true },
      G2: { baselineStationId: 'mid', baselineMinutes: 3, baselineCovered: true },
    },
    candidateTravelMinutes: { c1: { G2: 2 } },
    demandSnapshot,
    stations,
    stationMinutesByGrid: {
      G1: { mid: 3, far: 4 },
      G2: { mid: 3 },
    },
    dayType: 'weekday',
    timePeriod: 'morning',
  })
  assert.equal(res.reliefBasis, 'e2sfca_recompute')
  const midRow = res.relievedStations.find(item => item.id === 'mid')
  assert.ok(midRow && midRow.destinations.length === 1, '直接共享 G2 的 mid 应有真实连线')
  const farRow = res.relievedStations.find(item => item.id === 'far')
  if (farRow) {
    assert.deepEqual(farRow.destinations, [], '无直接 10 分钟共享格的 far 不得强连到 S07')
  }
})
