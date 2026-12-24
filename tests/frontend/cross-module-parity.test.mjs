import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { buildGridDemandSnapshot, spatialIndexPointsToHexGrid } from '../../frontend/src/features/map/models/gridDemand.js'
import { computeDemandTwoStepAccess } from '../../frontend/src/features/map/composables/useDemandTwoStepAccess.js'
import { computeStationServiceLoads } from '../../frontend/src/features/service/models/serviceStationLoad.js'
import {
  buildComparisonPlans,
  compareSitingSolvers,
  computeCandidateServiceCapacity,
  computeSiteTwoStepAccess,
  estimateCandidateSitingResources,
  evaluateSitePlan,
  rankOptimalCandidates,
} from '../../frontend/src/features/sites/models/siteSelection.js'
import { buildOptimizeSitingPayload } from '../../frontend/src/features/sites/api/sitingApi.js'
import { coverageComparisonNote } from '../../frontend/src/features/sites/models/planCoverage.js'

function makeMiniHexGrid() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { gridId: 'H01', col: 0, row: 0, sideLengthM: 500 },
        geometry: { type: 'Polygon', coordinates: [[[113.80, 34.00], [113.82, 34.00], [113.82, 34.02], [113.80, 34.02], [113.80, 34.00]]] },
      },
      {
        type: 'Feature',
        properties: { gridId: 'H02', col: 1, row: 0, sideLengthM: 500 },
        geometry: { type: 'Polygon', coordinates: [[[113.82, 34.00], [113.84, 34.00], [113.84, 34.02], [113.82, 34.02], [113.82, 34.00]]] },
      },
      {
        type: 'Feature',
        properties: { gridId: 'H03', col: 2, row: 0, sideLengthM: 500 },
        geometry: { type: 'Polygon', coordinates: [[[113.84, 34.00], [113.86, 34.00], [113.86, 34.02], [113.84, 34.02], [113.84, 34.00]]] },
      },
      {
        type: 'Feature',
        properties: { gridId: 'H04', col: 3, row: 0, sideLengthM: 500 },
        geometry: { type: 'Polygon', coordinates: [[[113.86, 34.00], [113.88, 34.00], [113.88, 34.02], [113.86, 34.02], [113.86, 34.00]]] },
      },
    ],
  }
}

function makeMiniStations() {
  return [
    {
      id: 'S_SMALL_DC', name: '4枪小快充站', publicAccess: true, openingHours: '24h',
      effectiveGuns: 4, gunCount: 4, dcGuns: 4, acGuns: 0,
      dcGunRatedKw: 60, acGunRatedKw: 0, simultaneousFactor: 0.6,
      installedPowerKw: 240, siteCapacityLimitKw: 240,
    },
    {
      id: 'S_LARGE_DC', name: '20枪大快充站', publicAccess: true, openingHours: '24h',
      effectiveGuns: 20, gunCount: 20, dcGuns: 20, acGuns: 0,
      dcGunRatedKw: 120, acGunRatedKw: 0, simultaneousFactor: 0.6,
      installedPowerKw: 2400, siteCapacityLimitKw: 2400,
    },
    {
      id: 'S_MIXED', name: '交直流混合站', publicAccess: true, openingHours: '24h',
      effectiveGuns: 12, gunCount: 12, dcGuns: 6, acGuns: 6,
      dcGunRatedKw: 120, acGunRatedKw: 7, simultaneousFactor: 0.6,
      installedPowerKw: 762, siteCapacityLimitKw: 762,
    },
    {
      id: 'S_CLOSED', name: '闭站零能力', publicAccess: true, openingHours: '18:00-22:00',
      effectiveGuns: 8, gunCount: 8, dcGuns: 8, acGuns: 0,
      dcGunRatedKw: 120, acGunRatedKw: 0, simultaneousFactor: 0.6,
      installedPowerKw: 960, siteCapacityLimitKw: 960,
    },
    {
      id: 'S_MISSING', name: '缺字段站', publicAccess: true, openingHours: '24h',
      effectiveGuns: null, gunCount: null, dcGuns: 4, acGuns: 0,
      dcGunRatedKw: 60, acGunRatedKw: 0, simultaneousFactor: 0.6,
      installedPowerKw: 240, siteCapacityLimitKw: 240,
    },
  ]
}

test('第一批 1.1：需求 / 服务 / 选址三页真实入口在同一情景下逐格、逐站结果 100% 一致', () => {
  const hexGrid = makeMiniHexGrid()
  const pois = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'p1', category: 'commercial', name: '商圈A' }, geometry: { type: 'Point', coordinates: [113.81, 34.01] } },
      { type: 'Feature', properties: { id: 'p2', category: 'commercial', name: '商圈B' }, geometry: { type: 'Point', coordinates: [113.81, 34.01] } },
      { type: 'Feature', properties: { id: 'p3', category: 'residential', name: '小区C' }, geometry: { type: 'Point', coordinates: [113.83, 34.01] } },
      { type: 'Feature', properties: { id: 'p4', category: 'work', name: '园区D' }, geometry: { type: 'Point', coordinates: [113.85, 34.01] } },
    ],
  }
  const index = spatialIndexPointsToHexGrid(hexGrid, pois, { type: 'FeatureCollection', features: [] })
  const baseSnapshot = buildGridDemandSnapshot(index, 'weekday', 'morning')
  // 额外注入一个缺失需求格 G0，验证三页对 null ≠ 0 的一致隔离
  const detailsByGridId = new Map(baseSnapshot.detailsByGridId)
  detailsByGridId.set('H05_MISSING', { gridId: 'H05_MISSING', estimatedChargingVehicles: null, dcDemandVehicles: null, acDemandVehicles: null })
  const demandSnapshot = { ...baseSnapshot, detailsByGridId }

  const stations = makeMiniStations()
  const stationMinutesByGrid = {
    H01: { S_SMALL_DC: 2.5, S_LARGE_DC: 5.0, S_CLOSED: 1.5 },
    H02: { S_LARGE_DC: 2.0 }, // 仅有纯快充站，无慢充供给，验证纯快充不虚抵慢充缺口
    H03: { S_MIXED: 4.0 },
    H04: { S_MIXED: 12.5 }, // >10 分钟不可达
    H05_MISSING: { S_SMALL_DC: 12.0, S_MISSING: 2.0 },
  }

  const common = {
    demandSnapshot,
    stations,
    stationMinutesByGrid,
    dayType: 'weekday',
    timePeriod: 'morning',
    reliabilityById: { S_SMALL_DC: 0.9 },
    trafficFactor: 1.15,
    highDemandPercentile: 0.75,
    channel: 'combined',
  }

  const demandRes = computeDemandTwoStepAccess({ ...common, displaySideM: 500, analysisSideM: 500 })
  const serviceRes = computeStationServiceLoads(common)
  const siteRes = computeSiteTwoStepAccess(common)

  assert.equal(demandRes.scope, 'e2sfca_10min')
  assert.equal(serviceRes.source, 'network')
  assert.ok(siteRes)

  // 逐格一致性：G1–G5/G0、保障率、DC/AC 缺口在三页严格相等
  for (const gid of demandSnapshot.detailsByGridId.keys()) {
    const gDemand = demandRes.twoStepAccess.gridById.get(gid)
    const gService = serviceRes.twoStepAccess.gridById.get(gid)
    const gSite = siteRes.gridById.get(gid)

    assert.equal(gDemand.gClass, gService.gClass)
    assert.equal(gDemand.gClass, gSite.gClass)
    assert.equal(gDemand.gClassDc, gSite.gClassDc)
    assert.equal(gDemand.gClassAc, gSite.gClassAc)

    for (const field of ['satisfaction', 'gapVehicles', 'gapDc', 'gapAc', 'servedDc', 'servedAc']) {
      if (gDemand[field] === null) {
        assert.equal(gService[field], null)
        assert.equal(gSite[field], null)
      } else {
        assert.ok(Math.abs(gDemand[field] - gService[field]) < 1e-9, `${gid}.${field} demand vs service`)
        assert.ok(Math.abs(gDemand[field] - gSite[field]) < 1e-9, `${gid}.${field} demand vs site`)
      }
    }
  }

  // H02 只有纯快充站 S_LARGE_DC 可达：慢充缺口必须全部保留，不得被纯快充供给虚抵
  const h02 = demandRes.twoStepAccess.gridById.get('H02')
  assert.ok(h02.acDemandVehicles > 0)
  assert.ok(Math.abs(h02.gapAc - h02.acDemandVehicles) < 1e-9)
  assert.equal(h02.hasReachableAc, false)

  // H05_MISSING 必须保持 G0，且所有数值为 null（严守 null ≠ 0）
  assert.equal(demandRes.twoStepAccess.gridById.get('H05_MISSING').gClass, 'G0')
  assert.equal(demandRes.twoStepAccess.gridById.get('H05_MISSING').gapVehicles, null)

  // 逐站一致性：服务页 byId 与需求/选址 stationById 逐站相等
  for (const st of stations) {
    const sDemand = demandRes.twoStepAccess.stationById.get(st.id)
    const sService = serviceRes.byId.get(st.id)
    const sSite = siteRes.stationById.get(st.id)
    for (const field of [
      'capacityVehicles', 'dcCapacityVehicles', 'acCapacityVehicles',
      'allocatedVehicles', 'dcAllocatedVehicles', 'acAllocatedVehicles',
      'loadPct', 'dcLoadPct', 'acLoadPct',
    ]) {
      if (sDemand[field] === null) {
        assert.equal(sService[field], null, `${st.id}.${field} service null`)
        assert.equal(sSite[field], null, `${st.id}.${field} site null`)
      } else {
        assert.ok(Math.abs(sDemand[field] - sService[field]) < 1e-9, `${st.id}.${field} demand vs service`)
        assert.ok(Math.abs(sDemand[field] - sSite[field]) < 1e-9, `${st.id}.${field} demand vs site`)
      }
    }
  }

  // 闭站 = 0，缺字段站 = null
  assert.equal(serviceRes.byId.get('S_CLOSED').capacityVehicles, 0)
  assert.equal(serviceRes.byId.get('S_CLOSED').loadPct, null)
  assert.equal(serviceRes.byId.get('S_MISSING').capacityVehicles, null)
  assert.equal(serviceRes.byId.get('S_MISSING').loadPct, null)

  // 双通道守恒
  assert.equal(demandRes.twoStepAccess.summary.dcConserved, true)
  assert.equal(demandRes.twoStepAccess.summary.acConserved, true)
  assert.equal(demandRes.twoStepAccess.summary.conserved, true)
})

test('第一批 1.1：网格边长不一致或矩阵网格版本不配对时，显式降级为格内供需快照', () => {
  const demandSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    poisLoaded: true,
    detailsByGridId: new Map([
      ['H01', { estimatedChargingVehicles: 40, dcDemandVehicles: 24, acDemandVehicles: 16 }],
    ]),
  }
  const stations = makeMiniStations().slice(0, 1)

  const scaleMismatch = computeDemandTwoStepAccess({
    demandSnapshot,
    stations,
    stationMinutesByGrid: { H01: { S_SMALL_DC: 3 } },
    displaySideM: 800,
    analysisSideM: 500,
  })
  assert.equal(scaleMismatch.scope, 'local_grid_snapshot')
  assert.equal(scaleMismatch.fallbackReason, 'scale_mismatch')
  assert.equal(scaleMismatch.twoStepAccess, null)

  const versionMismatch = computeDemandTwoStepAccess({
    demandSnapshot,
    stations,
    stationMinutesByGrid: { H999: { S_SMALL_DC: 3 } },
    displaySideM: 500,
    analysisSideM: 500,
  })
  assert.equal(versionMismatch.scope, 'local_grid_snapshot')
  assert.equal(versionMismatch.fallbackReason, 'grid_version_mismatch')
  assert.equal(versionMismatch.twoStepAccess, null)
})

test('第一批 1.2：候选站有限容量 S_c 计算、透传、80/50 限额、0 容量、缺失剔除与重叠不重复消减', () => {
  // 1. 同一套输入驱动 S_c：4 枪 60kW vs 20 枪 240kW、0 配变 = 0、缺配置 = null
  const cap4 = computeCandidateServiceCapacity({
    candidate: { id: 'C_4' },
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
  })
  const cap20 = computeCandidateServiceCapacity({
    candidate: { id: 'C_20' },
    stationConfig: { tier: 'hub', gunCount: 20, gunPowerKw: 240 },
  })
  const capZero = computeCandidateServiceCapacity({
    candidate: { id: 'C_0', transformerCapacityKva: 0 },
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
  })
  const capMissing = computeCandidateServiceCapacity({
    candidate: { id: 'C_NULL' },
    stationConfig: null,
  })
  assert.ok(cap4.capacityVehicles > 0 && cap20.capacityVehicles > cap4.capacityVehicles)
  assert.equal(capZero.capacityVehicles, 0)
  assert.equal(capMissing.capacityVehicles, null)

  // estimateCandidateSitingResources 暴露同源容量
  const res4 = estimateCandidateSitingResources({
    candidate: { id: 'C_4', coordinates: [113.82, 34.03] },
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
  })
  assert.equal(res4.serviceCapacityVehicles, cap4.capacityVehicles)
  assert.equal(res4.capacityPending, false)

  // 2. 80 辆缺口 + 50 辆容量 + 0 容量 + 缺失容量（null）+ 重叠候选
  const twoStepAccess = {
    gridById: new Map([
      ['A', { gClass: 'G2', satisfaction: 0.2, isBlind: false }], // 100 * (1 - 0.2) = 80 缺口
      ['B', { gClass: 'G1', satisfaction: 0, isBlind: true }],    // 10 盲区缺口
    ]),
  }
  const zoneGridIds = ['A', 'B']
  const gridBaselines = {
    A: { baselineMinutes: 3, baselineCovered: true },
    B: { baselineMinutes: null, baselineCovered: false },
  }
  const demandByGridId = { A: 100, B: 10 }
  const candidates = [
    { id: 'C_50_1', code: 'S01', feasible: true },
    { id: 'C_50_2', code: 'S02', feasible: true },
    { id: 'C_ZERO', code: 'S03', feasible: true },
    { id: 'C_PENDING', code: 'S04', feasible: true },
  ]
  const candidateTravelMinutes = {
    C_50_1: { A: 2, B: 12 },
    C_50_2: { A: 2.5, B: 12 },
    C_ZERO: { A: 1, B: 1 },
    C_PENDING: { A: 1, B: 1 },
  }
  const resourceByCandidateId = {
    C_50_1: { serviceCapacityVehicles: 50 },
    C_50_2: { serviceCapacityVehicles: 50 },
    C_ZERO: { serviceCapacityVehicles: 0 },
    C_PENDING: { serviceCapacityVehicles: null },
  }

  // 前端请求层准确透传 service_capacity_vehicles（50 / 0 / null）
  const payload = buildOptimizeSitingPayload({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  const capById = Object.fromEntries(payload.candidates.map(c => [c.candidate_id, c.service_capacity_vehicles]))
  assert.deepEqual(capById, { C_50_1: 50, C_50_2: 50, C_ZERO: 0, C_PENDING: null })

  // 本地求解器：1 站最多消减 50、剩余 >= 30；C_PENDING 被排除、不得靠隐式无限容量获选；C_ZERO 增益 0
  const oneStation = compareSitingSolvers({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 1,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  assert.deepEqual(oneStation.greedy.selectedIds, ['C_50_1'])
  assert.equal(oneStation.greedy.boundedCapacity, true)
  assert.equal(oneStation.greedy.evaluation.boundedCapacity, true)
  assert.equal(oneStation.greedy.evaluation.gainedDemand, 50)
  assert.ok(oneStation.greedy.evaluation.remainingGapDemand >= 30)
  assert.deepEqual(
    oneStation.greedy.rejectedCandidates,
    [{ candidateId: 'C_PENDING', reasons: ['missing_service_capacity'] }],
  )
  // 有限容量分支返回贪心可行解时，显式标明未证明全局最优
  assert.equal(oneStation.exact.optimal, false)
  assert.equal(oneStation.comparison.exactProvenOptimal, false)
  assert.equal(oneStation.comparison.isGreedyOptimal, false)
  assert.equal(oneStation.comparison.boundedCapacity, true)

  // 重叠两站（C_50_1 + C_50_2）覆盖同一 80 缺口格：第 1 站消减 50、第 2 站仅消减剩余 30，不重复消减
  const twoStations = compareSitingSolvers({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  assert.deepEqual(twoStations.greedy.selectedIds, ['C_50_1', 'C_50_2'])
  assert.equal(twoStations.greedy.rounds[0].marginalDemand, 50)
  assert.equal(twoStations.greedy.rounds[1].marginalDemand, 30)
  assert.equal(twoStations.greedy.evaluation.gainedDemand, 80)

  // 单站评估：0 容量候选增益为 0
  const zeroEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: ['C_ZERO'],
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
    candidates,
  })
  assert.equal(zeroEval.gainedDemand, 0)

  // 排名与对比方案：缺失容量标 capacityPending 且排除出最优排名
  const ranking = rankOptimalCandidates({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  assert.equal(ranking.bestCandidateId, 'C_50_1')
  const pendingRank = ranking.ranked.find(r => r.candidate.id === 'C_PENDING')
  assert.equal(pendingRank.capacityPending, true)
  assert.equal(pendingRank.eligible, false)

  const plans = buildComparisonPlans({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    greedyResult: oneStation.greedy,
    exactResult: oneStation.exact,
    maxStations: 1,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  const only50 = plans.find(p => p.key === 'only_C_50_1')
  assert.equal(only50.evaluation.gainedDemand, 50)

  // 快照跨口径隔离：有限容量 vs 旧无限容量不得混口径标优
  const basePlan = {
    region: 'weidu',
    scenario: 'weekday_morning',
    thresholdMinutes: 10,
    snapshot: {
      coverage: {
        region: 'weidu',
        scenario: 'weekday_morning',
        assetVersion: 'v1',
        trafficSource: 'static',
        trafficFactor: 1,
        thresholdMinutes: 10,
        basis: 'estimated_demand',
        mode: 'capacity_gap',
        boundedCapacity: true,
        grid: { before: 1, after: 1, total: 2 },
        demand: { before: 20, after: 70, total: 110 },
      },
    },
  }
  const legacyUnlimitedPlan = {
    ...basePlan,
    snapshot: { coverage: { ...basePlan.snapshot.coverage, boundedCapacity: false } },
  }
  assert.equal(coverageComparisonNote([basePlan, basePlan]), '')
  assert.match(coverageComparisonNote([basePlan, legacyUnlimitedPlan]), /容量口径不同.*仅并列展示/)
})

test('共享 JSON 样例：前端有限容量求解与后端共用同一份契约预期', () => {
  const fixturePath = new URL('../fixtures/siting_bounded_capacity.json', import.meta.url)
  const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))

  for (const tc of fixture.cases) {
    const zoneGridIds = tc.grids.map(g => g.grid_id)
    const demandByGridId = Object.fromEntries(tc.grids.map(g => [g.grid_id, g.demand]))
    const gridBaselines = Object.fromEntries(
      tc.grids.map(g => [
        g.grid_id,
        {
          baselineMinutes: g.baseline_travel_minutes,
          baselineCovered: g.baseline_travel_minutes !== null && g.baseline_travel_minutes <= fixture.threshold_minutes,
        },
      ]),
    )
    const twoStepAccess = {
      gridById: new Map(
        tc.grids.map(g => [
          g.grid_id,
          {
            gClass: g.is_blind ? 'G1' : 'G2',
            satisfaction: g.baseline_satisfaction,
            isBlind: g.is_blind,
          },
        ]),
      ),
    }
    const candidates = tc.candidates.map(c => ({ id: c.candidate_id, code: c.candidate_id, feasible: true }))
    const candidateTravelMinutes = Object.fromEntries(
      tc.candidates.map(c => [c.candidate_id, c.travel_minutes_by_grid]),
    )
    const resourceByCandidateId = Object.fromEntries(
      tc.candidates.map(c => [c.candidate_id, { serviceCapacityVehicles: c.service_capacity_vehicles }]),
    )

    const result = compareSitingSolvers({
      zoneGridIds,
      candidates,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      travelLimitMinutes: fixture.threshold_minutes,
      maxStations: tc.max_stations,
      sitingMode: fixture.mode,
      twoStepAccess,
      resourceByCandidateId,
    })

    const exp = tc.expected
    assert.deepEqual(result.greedy.selectedIds, exp.selected_candidate_ids, `${tc.id}: selectedIds`)
    assert.deepEqual(
      result.greedy.rounds.map(r => r.marginalDemand),
      exp.round_marginal_gains,
      `${tc.id}: round marginal gains`,
    )
    assert.equal(result.greedy.evaluation.gainedDemand, exp.added_covered_demand, `${tc.id}: gainedDemand`)
    assert.equal(
      result.greedy.evaluation.remainingGapDemand,
      exp.remaining_uncovered_demand,
      `${tc.id}: remainingGapDemand`,
    )
    assert.deepEqual(
      result.greedy.rejectedCandidates.map(r => ({ candidate_id: r.candidateId, reasons: r.reasons })),
      exp.rejected_candidates,
      `${tc.id}: rejectedCandidates`,
    )
    assert.equal(result.exact.optimal, exp.exact_optimal, `${tc.id}: exact.optimal`)
    assert.equal(result.comparison.isGreedyOptimal, exp.is_greedy_optimal, `${tc.id}: isGreedyOptimal`)
  }
})
