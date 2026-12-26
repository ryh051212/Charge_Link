import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { computeTwoStepAccess } from '../../frontend/src/features/service/models/twoStepAccess.js'
import {
  buildCandidateImpactSummary,
  buildComparisonPlans,
  buildDistrictAllZone,
  buildDistrictDemandServiceGap,
  buildSiteExportPayload,
  buildSubstationActionRecommendation,
  compareSitingSolvers,
  computeStationConfigMetrics,
  enrichCandidatesWithPlanningSignals,
  estimateCandidateSitingResources,
  evaluateCandidateVerification,
  evaluateSitePlan,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
  getNextChecklistStatus,
  rankOptimalCandidates,
  solveConstrainedGreedyMaxCoverage,
  solveExactMaxCoverage,
  solveGreedyMaxCoverage,
} from '../../frontend/src/features/sites/models/siteSelection.js'

// 极小教学手算样例（3 个需求格 + 2 个候选点，存在 1 个重叠覆盖格）：
// - G1：需求 20，既有 8 分钟覆盖（现状已覆盖）
// - G2：需求 30，既有 13 分钟（盲区）；A 到站 6 分钟，B 到站 7 分钟（A、B 重叠覆盖 G2！）
// - G3：需求 50，既有 15 分钟（盲区）；A 不可达（12 分钟），B 到站 8 分钟
// 手算预期（总需求 = 100）：
// - 现状覆盖率 = 20 / 100 = 20.0%，剩余缺口 = 80.0
// - 仅建 A：新增 G2(+30)，覆盖率 = 50.0% (+30.0 百分点)，剩余缺口 = 50.0
// - 仅建 B：新增 G2+G3(+80)，覆盖率 = 100.0% (+80.0 百分点)，剩余缺口 = 0.0
// - A + B 并集去重：覆盖率仍为 100.0%（G2 不重复累加！）
// - 贪心（预算 2 站）：第 1 轮选 B(+80)，第 2 轮 A 边际增益 = 0 → 提前停止（stoppedReason = 'no_positive_gain'），只选 [B]！
test('hand-calculated 3-grid 2-candidate example verifies union deduplication and greedy early stop', () => {
  const zoneGridIds = ['G1', 'G2', 'G3']
  const demandByGridId = { G1: 20, G2: 30, G3: 50 }
  const gridBaselines = {
    G1: { gridId: 'G1', baselineMinutes: 8.0, baselineCovered: true, routeStatus: 'ok' },
    G2: { gridId: 'G2', baselineMinutes: 13.0, baselineCovered: false, routeStatus: 'ok' },
    G3: { gridId: 'G3', baselineMinutes: 15.0, baselineCovered: false, routeStatus: 'ok' },
  }
  const candidates = [
    { id: 'cand_A', code: 'A', name: '候选A', sourceType: 'amap_parking_poi', defaultChecklist: { parking: 'pending', land: 'pending', roadAccess: 'pending', power: 'pending' } },
    { id: 'cand_B', code: 'B', name: '候选B', sourceType: 'road_node_demo', defaultChecklist: { parking: 'pending', land: 'pending', roadAccess: 'pending', power: 'pending' } },
  ]
  const candidateTravelMinutes = {
    cand_A: { G1: 5.0, G2: 6.0, G3: 12.0 },
    cand_B: { G1: 9.0, G2: 7.0, G3: 8.0 },
  }

  const baseEval = evaluateSitePlan({ zoneGridIds, gridBaselines, candidateTravelMinutes, demandByGridId, selectedCandidateIds: [] })
  assert.equal(baseEval.baselineCoveragePct, 20.0)
  assert.equal(baseEval.planCoveragePct, 20.0)
  assert.equal(baseEval.remainingGapDemand, 80.0)

  const evalA = evaluateSitePlan({ zoneGridIds, gridBaselines, candidateTravelMinutes, demandByGridId, selectedCandidateIds: ['cand_A'] })
  assert.equal(evalA.planCoveragePct, 50.0)
  assert.equal(evalA.gainPctPoints, 30.0)
  assert.deepEqual(evalA.newlyCoveredGridIds, ['G2'])

  const evalB = evaluateSitePlan({ zoneGridIds, gridBaselines, candidateTravelMinutes, demandByGridId, selectedCandidateIds: ['cand_B'] })
  assert.equal(evalB.planCoveragePct, 100.0)
  assert.equal(evalB.gainPctPoints, 80.0)
  assert.deepEqual(evalB.newlyCoveredGridIds, ['G2', 'G3'])

  // 并集去重：A+B 不把 G2 重复计算两次
  const evalAB = evaluateSitePlan({ zoneGridIds, gridBaselines, candidateTravelMinutes, demandByGridId, selectedCandidateIds: ['cand_A', 'cand_B'] })
  assert.equal(evalAB.planCoveragePct, 100.0)
  assert.equal(evalAB.newlyCoveredGridCount, 2)

  // 贪心求解：第 1 轮选 B，第 2 轮无正增益提前停止，不为了凑满 2 站硬选 A
  const greedy = solveGreedyMaxCoverage({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
  })
  assert.deepEqual(greedy.selectedIds, ['cand_B'])
  assert.equal(greedy.stoppedReason, 'no_positive_gain')
  assert.equal(greedy.rounds.length, 1)

  // L2 硬约束：将 B 的配电条件标为 blocked（受限）后，贪心自动排除 B 改选 A
  const greedyAfterBlock = solveGreedyMaxCoverage({
    zoneGridIds,
    candidates,
    checklistByCandidateId: { cand_B: { power: 'blocked' } },
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
  })
  assert.deepEqual(greedyAfterBlock.selectedIds, ['cand_A'])
  assert.equal(evaluateCandidateVerification(candidates[1], { power: 'blocked' }).eligible, false)
})

test('方案切换保留所有单站选项和推荐组合，备用组合遵守站数上限', () => {
  const candidates = ['A', 'B', 'C', 'D', 'E', 'F'].map(code => ({ id: code, code }))
  const greedyResult = { selectedIds: ['E', 'F'] }
  const plans = buildComparisonPlans({ candidates, greedyResult, maxStations: 2 })
  assert.deepEqual(plans.filter(plan => plan.selectedIds.length === 1).map(plan => plan.key),
    ['only_A', 'only_B', 'only_C', 'only_D', 'only_E', 'only_F'])
  assert.deepEqual(plans.find(plan => plan.isGreedyMatch).selectedIds, ['E', 'F'])
  assert.ok(buildComparisonPlans({ candidates, maxStations: 1 }).every(plan => plan.selectedIds.length <= 1))
})

test('verification status cycle, deterministic tie-breaking, and real L01 Zone B H124 overlap', () => {
  assert.equal(FIXED_SITE_TRAVEL_LIMIT_MIN, 10)
  assert.equal(getNextChecklistStatus('pending'), 'passed')
  assert.equal(getNextChecklistStatus('passed'), 'blocked')
  assert.equal(getNextChecklistStatus('blocked'), 'pending')

  // 确定性破平：两个候选收益完全相同时按 candidate.id 升序稳定选出第一个
  const tieResult = solveGreedyMaxCoverage({
    zoneGridIds: ['G1'],
    candidates: [
      { id: 'c_2', code: 'B', name: 'B' },
      { id: 'c_1', code: 'A', name: 'A' },
    ],
    gridBaselines: { G1: { gridId: 'G1', baselineMinutes: 14, baselineCovered: false } },
    candidateTravelMinutes: { c_2: { G1: 5 }, c_1: { G1: 5 } },
    demandByGridId: { G1: 10 },
    maxStations: 1,
  })
  assert.deepEqual(tieResult.selectedIds, ['c_1'])

  // 核对真实 L01 v2 南部片区（zone_south）：5 大内部片区均合法，且 rankOptimalCandidates 拦截不可建自定义点
  const l01Path = resolveAssetFile('siteSelection_weekday_night')
  assert.ok(l01Path && fs.existsSync(l01Path))
  const l01 = JSON.parse(fs.readFileSync(l01Path, 'utf8'))
  const zoneSouth = l01.zones.find(z => z.id === 'zone_south')
  assert.ok(zoneSouth)
  const zoneSouthCands = l01.candidates.filter(c => zoneSouth.candidateIds.includes(c.id))
  assert.ok(zoneSouthCands.length >= 2)

  const greedySouth = solveGreedyMaxCoverage({
    zoneGridIds: zoneSouth.gridIds,
    candidates: zoneSouthCands,
    gridBaselines: l01.gridBaselines,
    candidateTravelMinutes: l01.candidateTravelMinutes,
    demandByGridId: {},
    maxStations: 2,
  })
  assert.ok(greedySouth.selectedIds.length >= 1)

  const plans = buildComparisonPlans({
    zoneGridIds: zoneSouth.gridIds,
    candidates: zoneSouthCands,
    gridBaselines: l01.gridBaselines,
    candidateTravelMinutes: l01.candidateTravelMinutes,
    demandByGridId: {},
    greedyResult: greedySouth,
  })
  assert.equal(plans[0].label, '现状')
  assert.ok(plans.length >= 3)

  // 验证 rankOptimalCandidates：即使某自定义点名义覆盖最多，但 feasible=false 不可建时绝不会排第一
  const blockedCustom = {
    id: 'custom_P1',
    code: 'P1',
    name: '区外选点',
    sourceType: 'custom_map_pick',
    feasible: false,
    blockReasons: ['超出魏都区边界'],
  }
  const ranking = rankOptimalCandidates({
    zoneGridIds: zoneSouth.gridIds,
    candidates: [blockedCustom, ...zoneSouthCands],
    gridBaselines: l01.gridBaselines,
    candidateTravelMinutes: l01.candidateTravelMinutes,
    demandByGridId: {},
  })
  assert.notEqual(ranking.bestCandidateId, 'custom_P1')
  assert.ok(ranking.bestCandidateId)

  const impactA = buildCandidateImpactSummary({
    candidate: zoneSouthCands[0],
    verification: evaluateCandidateVerification(zoneSouthCands[0]),
    zoneGridIds: zoneSouth.gridIds,
    gridBaselines: l01.gridBaselines,
    candidateTravelMinutes: l01.candidateTravelMinutes,
    demandByGridId: {},
  })
  assert.ok(impactA)

  const allZone = buildDistrictAllZone(l01)
  assert.equal(allZone.gridCount, 182)
  const exported = buildSiteExportPayload({
    scenarioMetadata: l01.metadata,
    zone: zoneSouth,
    dayType: 'weekday',
    timePeriod: 'night',
    maxStations: 2,
    activePlan: plans[1],
    greedyResult: greedySouth,
    candidates: zoneSouthCands,
    checklistByCandidateId: {},
  })
  assert.equal(exported.parameters.travelLimitMinutes, 10)
})

test('station config metrics and high-demand-low-supply / land-value planning tags work accurately', () => {
  const std = computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 })
  assert.equal(std.totalPowerKw, 1200)
  assert.equal(std.transformerKva, 800)
  assert.ok(std.requiredAreaM2 >= 360)
  assert.ok(std.equipmentCostWan > 0)

  const demandSnapshot = {
    detailsByGridId: new Map([
      ['G1', { estimatedChargingVehicles: 42, demandIndex: 42, stations: [], dominantZone: '居住社区' }],
      ['G2', { estimatedChargingVehicles: 10, demandIndex: 10, stations: [{ id: 's1' }, { id: 's2' }], dominantZone: '商服商圈' }],
    ]),
  }
  const enriched = enrichCandidatesWithPlanningSignals({
    candidates: [
      { id: 'c1', code: 'A', gridId: 'G1', zoneId: 'zone_west', coordinates: [113.76, 34.04], sourceType: 'amap_parking_poi', feasible: true },
      { id: 'c2', code: 'B', gridId: 'G2', zoneId: 'zone_center', coordinates: [113.822, 34.034], sourceType: 'road_node_demo', feasible: false },
    ],
    demandSnapshot,
    gridBaselines: {
      G1: { gridId: 'G1', baselineMinutes: 12.5, baselineCovered: false },
      G2: { gridId: 'G2', baselineMinutes: 3.1, baselineCovered: true },
    },
    zoneGridIds: ['G1', 'G2'],
  })

  assert.equal(enriched[0].isHighDemandLowSupply, true)
  assert.equal(enriched[0].isHighValueLandPrice, true)
  assert.equal(enriched[0].meetsConstruction, true)
  assert.equal(enriched[0].existingStationCount, 0)
  assert.ok(enriched[0].planningTags.some(t => t.key === 'high_demand_low_supply'))
  assert.ok(enriched[0].planningTags.some(t => t.key === 'high_value_land'))

  assert.equal(enriched[1].meetsConstruction, false)
  assert.equal(enriched[1].isHighDemandLowSupply, false)
  assert.ok(enriched[1].estimatedLandPricePerM2 > enriched[0].estimatedLandPricePerM2)
})

test('buildDistrictDemandServiceGap diagnoses 4-tier supply-demand gaps and clusters blank spots district-wide', () => {
  const demandSnapshot = {
    detailsByGridId: new Map([
      ['H01', { estimatedOwnerScale: 48, stations: [], poiCount: 18, dominantZone: { id: 'residential', label: '居住主导' } }],
      ['H02', { estimatedOwnerScale: 36, stations: [], poiCount: 12, dominantZone: { id: 'commercial', label: '商服主导' } }],
      ['H03', { estimatedOwnerScale: 0, stations: [], poiCount: 0, dominantZone: { id: 'empty', label: '无功能 POI' } }],
      ['H04', { estimatedOwnerScale: 24, stations: [{ id: 's1' }], poiCount: 15, dominantZone: { id: 'work', label: '办公主导' } }],
    ]),
  }
  const hexFeaturesById = new Map([
    ['H01', { properties: { gridId: 'H01', centerLng: 113.78, centerLat: 34.07 } }],
    ['H02', { properties: { gridId: 'H02', centerLng: 113.84, centerLat: 34.04 } }],
    ['H03', { properties: { gridId: 'H03', centerLng: 113.75, centerLat: 34.01 } }],
    ['H04', { properties: { gridId: 'H04', centerLng: 113.82, centerLat: 34.03 } }],
  ])
  const gap = buildDistrictDemandServiceGap({
    gridIds: ['H01', 'H02', 'H03', 'H04'],
    gridBaselines: {
      H01: { gridId: 'H01', baselineMinutes: 13.4, baselineCovered: false },
      H02: { gridId: 'H02', baselineMinutes: 5.8, baselineCovered: true },
      H03: { gridId: 'H03', baselineMinutes: null, baselineCovered: false },
      H04: { gridId: 'H04', baselineMinutes: 2.4, baselineCovered: true },
    },
    demandSnapshot,
    hexFeaturesById,
  })

  assert.equal(gap.gridGapById.H01.gapTier, 'critical_blank')
  assert.equal(gap.gridGapById.H02.gapTier, 'underserved')
  assert.equal(gap.gridGapById.H03.gapTier, 'low_demand_blank')
  assert.equal(gap.gridGapById.H04.gapTier, 'served')
  assert.equal(gap.quadrantCounts.critical_blank, 1)
  assert.equal(gap.quadrantCounts.underserved, 1)
  assert.equal(gap.quadrantCounts.low_demand_blank, 1)
  assert.equal(gap.quadrantCounts.served, 1)
  assert.equal(gap.blankSpots[0].gridId, 'H01')
  assert.equal(gap.blankSpots[0].code, 'G1')
  assert.ok(gap.blankSpots[0].title.includes('居住主导'))
  assert.deepEqual(gap.blankSpots[0].centerWgs84, [113.78, 34.07])
})

test('compareSitingSolvers 校验前端分支定界全局精确解胜过局部贪心并支持预算/配变/排队硬约束', () => {
  const zoneGridIds = ['G1', 'G2', 'G3', 'G4']
  const demandByGridId = { G1: 6, G2: 6, G3: 5, G4: 5 }
  const gridBaselines = {
    G1: { gridId: 'G1', baselineMinutes: 15, baselineCovered: false },
    G2: { gridId: 'G2', baselineMinutes: 15, baselineCovered: false },
    G3: { gridId: 'G3', baselineMinutes: 15, baselineCovered: false },
    G4: { gridId: 'G4', baselineMinutes: 15, baselineCovered: false },
  }
  const candidates = [
    { id: 'A', code: 'A', name: '候选A', defaultChecklist: {} },
    { id: 'B', code: 'B', name: '候选B', defaultChecklist: {} },
    { id: 'C', code: 'C', name: '候选C', defaultChecklist: {} },
    { id: 'D_queue', code: 'D', name: '高排队站', defaultChecklist: {} },
  ]
  const candidateTravelMinutes = {
    A: { G1: 5, G2: 5 },
    B: { G1: 5, G3: 5 },
    C: { G2: 5, G4: 5 },
    D_queue: { G1: 5, G2: 5, G3: 5, G4: 5 },
  }
  const resourceByCandidateId = {
    A: { capexWan: 100, transformerLoadKva: 630, estimatedQueueMinutes: 4 },
    B: { capexWan: 110, transformerLoadKva: 630, estimatedQueueMinutes: 4 },
    C: { capexWan: 110, transformerLoadKva: 630, estimatedQueueMinutes: 4 },
    D_queue: { capexWan: 120, transformerLoadKva: 630, estimatedQueueMinutes: 15 },
  }

  const cmp = compareSitingSolvers({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
    constraints: {
      maxBudgetWan: 240,
      maxTotalTransformerKva: 1400,
      maxQueueMinutes: 8,
    },
    resourceByCandidateId,
  })

  assert.deepEqual(cmp.greedy.selectedIds, ['A', 'B'])
  assert.deepEqual(cmp.exact.selectedIds, ['B', 'C'])
  assert.equal(cmp.exact.optimal, true)
  assert.equal(cmp.comparison.isGreedyOptimal, false)
  assert.equal(cmp.comparison.optimalityGapDemand, 5)
  assert.equal(cmp.greedy.rejectedCandidates[0].candidateId, 'D_queue')

  const plans = buildComparisonPlans({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    greedyResult: cmp.greedy,
    exactResult: cmp.exact,
    maxStations: 2,
  })
  const exactPlan = plans.find(p => p.isExactMatch)
  assert.ok(exactPlan)
  assert.deepEqual(exactPlan.selectedIds, ['B', 'C'])
})

test('buildComparisonPlans 支持将用户多选暂存站点聚合为当前方案且自动去重与过滤无效ID', () => {
  const zoneGridIds = ['G1', 'G2', 'G3']
  const gridBaselines = {
    G1: { minMinutes: 15 },
    G2: { minMinutes: 16 },
    G3: { minMinutes: 18 },
  }
  const demandByGridId = { G1: 10, G2: 20, G3: 10 }
  const candidates = [
    { id: 'c_a', code: 'S01', defaultChecklist: { parking: 'passed', land: 'passed', roadAccess: 'passed', power: 'passed' } },
    { id: 'c_b', code: 'S02', defaultChecklist: { parking: 'passed', land: 'passed', roadAccess: 'passed', power: 'passed' } },
  ]
  const candidateTravelMinutes = {
    c_a: { G1: 5, G2: 14, G3: 15 },
    c_b: { G1: 14, G2: 6, G3: 15 },
  }

  const plans = buildComparisonPlans({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    stagedCandidateIds: ['c_a', 'unknown_id', 'c_b', 'c_a'],
    maxStations: 2,
  })
  const stagedPlan = plans.find(p => p.key === 'staged_current')
  assert.ok(stagedPlan)
  assert.equal(stagedPlan.isStagedCustom, true)
  assert.deepEqual(stagedPlan.selectedIds, ['c_a', 'c_b'])
  assert.equal(stagedPlan.label, '当前方案（S01 + S02）')
  assert.equal(stagedPlan.evaluation.planCoveragePct, 75)
})

test('solveExactMaxCoverage 不因 0.1 舍入误剪全局最优解，并在非 10 分钟阈值下正确重算基线', () => {
  // 反例 1：A 增益 10.16（0.1 舍入后为 10.2），B+C 合计增益 10.19（> 10.16 但 < 10.2），精确求解不得剪掉 B+C
  const roundingExact = solveExactMaxCoverage({
    zoneGridIds: ['G1', 'G2', 'G3'],
    gridBaselines: {
      G1: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
      G2: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
      G3: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
    },
    demandByGridId: { G1: 10.16, G2: 5.1, G3: 5.09 },
    candidates: [
      { id: 'A', code: 'A', name: 'A', feasible: true, capexWan: 100 },
      { id: 'B', code: 'B', name: 'B', feasible: true, capexWan: 50 },
      { id: 'C', code: 'C', name: 'C', feasible: true, capexWan: 50 },
    ],
    candidateTravelMinutes: { A: { G1: 5 }, B: { G2: 5 }, C: { G3: 5 } },
    maxStations: 2,
    constraints: { maxBudgetWan: 100 },
  })
  assert.deepEqual(roundingExact.selectedIds, ['B', 'C'])
  assert.equal(roundingExact.optimal, true)

  // 反例 2：6 分钟阈值下，现状 8 分钟的 G1/G3 变为盲区，精确求解应按 6 分钟基线找到最优 B+C（200 > A 的 105）
  const exact6Min = solveExactMaxCoverage({
    zoneGridIds: ['G1', 'G2', 'G3'],
    gridBaselines: {
      G1: { baselineCovered: true, baselineMinutes: 8, routeStatus: 'ok' },
      G2: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
      G3: { baselineCovered: true, baselineMinutes: 8, routeStatus: 'ok' },
    },
    demandByGridId: { G1: 100, G2: 5, G3: 100 },
    candidates: [
      { id: 'A', code: 'A', name: 'A', feasible: true, capexWan: 100 },
      { id: 'B', code: 'B', name: 'B', feasible: true, capexWan: 50 },
      { id: 'C', code: 'C', name: 'C', feasible: true, capexWan: 50 },
    ],
    candidateTravelMinutes: {
      A: { G1: 4, G2: 4 },
      B: { G1: 4 },
      C: { G3: 4 },
    },
    maxStations: 2,
    travelLimitMinutes: 6,
    constraints: { maxBudgetWan: 100 },
  })
  assert.deepEqual(exact6Min.selectedIds, ['B', 'C'])
  assert.equal(exact6Min.evaluation.gainedDemand, 200)
})

test('solveConstrainedGreedyMaxCoverage 保留极小正增益且在预算约束下通过性价比双路选出更优组合', () => {
  // 0.04 极小正增益不得因 0.1 舍入被截断为 0
  const tiny = solveGreedyMaxCoverage({
    zoneGridIds: ['G1', 'G2'],
    gridBaselines: {
      G1: { baselineCovered: true, baselineMinutes: 4, routeStatus: 'ok' },
      G2: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
    },
    demandByGridId: { G1: 10, G2: 0.04 },
    candidates: [{ id: 'C1', code: 'C1', name: 'C1', feasible: true }],
    candidateTravelMinutes: { C1: { G2: 5 } },
    maxStations: 1,
  })
  assert.deepEqual(tiny.selectedIds, ['C1'])

  // 预算 100 万下：A(100万, 增益12) vs B(50万, 增益10) + C(50万, 增益10) -> 双路贪心应选 B+C(20)
  const knapsack = solveConstrainedGreedyMaxCoverage({
    zoneGridIds: ['G1', 'G2', 'G3'],
    gridBaselines: {
      G1: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
      G2: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
      G3: { baselineCovered: false, baselineMinutes: 15, routeStatus: 'ok' },
    },
    demandByGridId: { G1: 12, G2: 10, G3: 10 },
    candidates: [
      { id: 'A', code: 'A', name: '高价站', feasible: true, capexWan: 100 },
      { id: 'B', code: 'B', name: '高性价比1', feasible: true, capexWan: 50 },
      { id: 'C', code: 'C', name: '高性价比2', feasible: true, capexWan: 50 },
    ],
    candidateTravelMinutes: { A: { G1: 5 }, B: { G2: 5 }, C: { G3: 5 } },
    maxStations: 2,
    constraints: { maxBudgetWan: 100 },
  })
  assert.deepEqual(knapsack.selectedIds, ['B', 'C'])
  assert.equal(knapsack.evaluation.gainedDemand, 20)
})

test('estimateCandidateSitingResources 排队估算量纲合理且随站型规模单调递减', () => {
  const zoneGridIds = Array.from({ length: 60 }, (_, i) => `H${i}`)
  const demandByGridId = Object.fromEntries(zoneGridIds.map(gid => [gid, 20]))
  const candidateTravelMinutes = {
    C1: Object.fromEntries(zoneGridIds.map(gid => [gid, 5])),
  }
  const gridBaselines = Object.fromEntries(
    zoneGridIds.map((gid, i) => [
      gid,
      i < 4
        ? { baselineCovered: false, baselineMinutes: 14, routeStatus: 'ok' }
        : { baselineCovered: true, baselineMinutes: 4, routeStatus: 'ok' },
    ]),
  )
  const microRes = estimateCandidateSitingResources({
    candidate: { id: 'C1', coordinates: [113.82, 34.03] },
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
    zoneGridIds,
    gridBaselines,
    demandByGridId,
    candidateTravelMinutes,
  })
  const stdRes = estimateCandidateSitingResources({
    candidate: { id: 'C1', coordinates: [113.82, 34.03] },
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    zoneGridIds,
    gridBaselines,
    demandByGridId,
    candidateTravelMinutes,
  })
  const hubRes = estimateCandidateSitingResources({
    candidate: { id: 'C1', coordinates: [113.82, 34.03] },
    stationConfig: { tier: 'hub', gunCount: 20, gunPowerKw: 240 },
    zoneGridIds,
    gridBaselines,
    demandByGridId,
    candidateTravelMinutes,
  })
  assert.ok(stdRes.estimatedQueueMinutes >= 0 && stdRes.estimatedQueueMinutes <= 15)
  assert.ok(microRes.estimatedQueueMinutes > stdRes.estimatedQueueMinutes)
  assert.ok(stdRes.estimatedQueueMinutes > hubRes.estimatedQueueMinutes)
  assert.ok(microRes.estimatedQueueMinutes <= 45)
})

test('CL-RFC-17 E-2/E-3 闭环：capacity_gap 破解 A/B 反例，五类 G 驱动候选标签与变电余量建议', () => {
  const demandSnapshot = {
    detailsByGridId: new Map([
      ['A', { estimatedChargingVehicles: 100, stations: [{ id: 'S_small' }], dominantZone: '核心商圈' }],
      ['B', { estimatedChargingVehicles: 10, stations: [], dominantZone: '远郊居住' }],
      ['C', { estimatedChargingVehicles: 80, stations: [], dominantZone: '高需高供邻格' }],
    ]),
  }
  const twoStepAccess = computeTwoStepAccess({
    grids: demandSnapshot.detailsByGridId,
    stations: [
      { id: 'S_small', capacityVehicles: 20, powerLimitFactor: 0.72 },
      { id: 'S_hub', capacityVehicles: 120, powerLimitFactor: 1.0 },
    ],
    stationMinutesByGrid: {
      A: { S_small: 2.5 },
      B: { S_small: 12.0 },
      C: { S_hub: 2.0 },
    },
    decayMode: 'e2sfca',
    highDemandPercentile: 0.5,
  })
  // A: G2（高需低供 Sat=0.2, Gap=80）；B: G3（低需纯盲区 Gap=10）；C: G4（高需高供 Sat=1.0, Gap=0，格内虽 0 站但邻格有大站）
  assert.equal(twoStepAccess.gridById.get('A').gClass, 'G2')
  assert.equal(twoStepAccess.gridById.get('B').gClass, 'G3')
  assert.equal(twoStepAccess.gridById.get('C').gClass, 'G4')

  const gridBaselines = {
    A: { gridId: 'A', baselineMinutes: 2.5, baselineCovered: true },
    B: { gridId: 'B', baselineMinutes: 12.0, baselineCovered: false },
    C: { gridId: 'C', baselineMinutes: 2.0, baselineCovered: true },
  }
  const candidates = [
    { id: 'C_A', code: 'A', gridId: 'A', coordinates: [113.82, 34.03], feasible: true },
    { id: 'C_B', code: 'B', gridId: 'B', coordinates: [113.76, 34.01], feasible: true },
    { id: 'C_C', code: 'C', gridId: 'C', coordinates: [113.84, 34.04], feasible: true },
  ]
  const candidateTravelMinutes = {
    C_A: { A: 2.0 },
    C_B: { B: 2.0 },
    C_C: { C: 2.0 },
  }
  const demandByGridId = { A: 100, B: 10, C: 80 }

  // E-3：C 格虽格内 0 站，但因邻格大站已满额保障（G4），绝不被误标为「高需求·低供给」；A 格属 G2 且周边站配变受限 → 建议新建分流站
  const enriched = enrichCandidatesWithPlanningSignals({
    candidates,
    demandSnapshot,
    gridBaselines,
    zoneGridIds: ['A', 'B', 'C'],
    twoStepAccess,
  })
  assert.equal(enriched[0].gClass, 'G2')
  assert.equal(enriched[0].isHighDemandLowSupply, true)
  assert.equal(enriched[0].signalSource, 'e2sfca_five_g')
  assert.equal(enriched[0].substationAction.action, 'new_diversion_station')
  assert.equal(enriched[1].gClass, 'G3')
  assert.equal(enriched[1].isHighDemandLowSupply, false)
  assert.equal(enriched[2].gClass, 'G4')
  assert.equal(enriched[2].isHighDemandLowSupply, false)

  // 配变有余量时 G2 建议先原地增容
  const expandAdvice = buildSubstationActionRecommendation({
    gClass: 'G2',
    reachableStations: [{ powerLimitFactor: 1.0 }],
  })
  assert.equal(expandAdvice.action, 'expand_or_upgrade')

  // E-2：capacity_gap 模式首轮必选 C_A（能力缺口收益 80），而旧 geometry_reliability 口径只看盲区会选 C_B
  const capCmp = compareSitingSolvers({
    zoneGridIds: ['A', 'B', 'C'],
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 1,
    sitingMode: 'capacity_gap',
    twoStepAccess,
  })
  assert.deepEqual(capCmp.greedy.selectedIds, ['C_A'])
  assert.deepEqual(capCmp.exact.selectedIds, ['C_A'])
  assert.equal(capCmp.greedy.evaluation.coverage.capacityGapGain, 80)
  assert.equal(capCmp.greedy.evaluation.coverage.blindGain, 0)
  assert.equal(capCmp.greedy.evaluation.coverage.g2RelievedCount, 1)

  const geoCmp = compareSitingSolvers({
    zoneGridIds: ['A', 'B', 'C'],
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 1,
    sitingMode: 'geometry_reliability',
    twoStepAccess,
  })
  assert.deepEqual(geoCmp.greedy.selectedIds, ['C_B'])

  // buildDistrictDemandServiceGap 直接消费 twoStepAccess 的五类 G
  const districtGap = buildDistrictDemandServiceGap({
    gridIds: ['A', 'B', 'C'],
    gridBaselines,
    demandSnapshot,
    twoStepAccess,
  })
  assert.equal(districtGap.source, 'e2sfca_five_g')
  assert.equal(districtGap.gClassCounts.G2, 1)
  assert.equal(districtGap.gClassCounts.G3, 1)
  assert.equal(districtGap.gClassCounts.G4, 1)
  assert.equal(districtGap.gridGapById.A.gClass, 'G2')
  assert.equal(districtGap.gridGapById.A.gapVehicles, 80)
})
