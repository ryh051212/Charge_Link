import assert from 'node:assert/strict'
import test from 'node:test'
import {
  attachStationReliability, compareSitingSolvers, evaluateSitePlan, rankOptimalCandidates,
} from '../../frontend/src/features/sites/models/siteSelection.js'
import { solveSensitivityGreedy } from '../../frontend/src/features/sites/models/siteSensitivity.js'
import { buildOptimizeSitingPayload } from '../../frontend/src/features/sites/api/sitingApi.js'
import { coverageComparisonNote, coverageReportRows } from '../../frontend/src/features/sites/models/planCoverage.js'

const base = { baselineStationId: 'B', baselineMinutes: 4, baselineCovered: true }
const data = { gridBaselines: {
  G1: base,
  G2: { nearestStationId: 'B', baselineMinutes: 4, baselineCovered: true },
  G3: { baselineMinutes: null, baselineCovered: false },
} }
const routes = { G1: { B: 4, A: 11 }, G2: { B: 4, A: 10 } }
const factors = { B: 0.62, A: 0.965 }
const input = {
  ...attachStationReliability(data, routes, factors),
  zoneGridIds: ['G1', 'G2', 'G3'],
  demandByGridId: { G1: 100, G2: 100, G3: 20 },
  candidates: [{ id: 'X' }, { id: 'Y' }],
  candidateTravelMinutes: { X: { G1: 6, G2: 8 }, Y: { G2: 7, G3: 8 } },
  maxStations: 1,
}

test('CL-OPS v2 两格需求不变，最佳备用站将缺口从 38 降为 3.5，组合重叠只补一次', () => {
  const result = evaluateSitePlan({ ...input, selectedCandidateIds: ['X', 'Y'] })
  assert.equal(result.gridStates.G1.reliableGap, 38)
  assert.ok(Math.abs(result.gridStates.G2.reliableGap - 3.5) < 1e-8)
  assert.deepEqual(result.coverage.demand, { before: 158.5, after: 220, total: 220 })
  assert.deepEqual(result.coverage.grid, { before: 2, after: 3, total: 3 })
  assert.deepEqual(result.newlyCoveredGridIds, ['G3'])
  assert.equal(result.coverage.blindGain, 20)
  assert.equal(result.coverage.replacementGain, 41.5)
  assert.equal(base.routes, undefined)
  const rows = coverageReportRows({ ...result.coverage, basis: result.demandBasis }, {})
  assert.match(rows[1].detail, /纯盲区 \+20.00，长期替代 \+41.50.*换桩/)
})

test('贪心、精确、候选推荐、L5 与 API 使用同一按阈值筛选的可靠缺口', () => {
  const { greedy, exact } = compareSitingSolvers(input)
  for (const result of [greedy, exact]) {
    assert.deepEqual(result.selectedIds, ['X'])
    assert.equal(result.evaluation.gainedDemand, 41.5)
    assert.equal(result.evaluation.newlyCoveredGridCount, 0)
  }
  assert.equal(greedy.rounds[0].replacementGain, 41.5)
  assert.equal(rankOptimalCandidates(input).bestCandidateId, 'X')
  const l5 = solveSensitivityGreedy(input)
  assert.deepEqual(l5.selectedIds, ['X'])
  assert.equal(l5.blindClearedCount, 0)
  assert.equal(l5.finalCoveragePct, 90.9)
  assert.deepEqual(solveSensitivityGreedy({ ...input, thresholdMinutes: 12 }).selectedIds, ['Y'])
  const { grids } = buildOptimizeSitingPayload(input)
  assert.deepEqual(grids[0].reachable_reliability_by_station, { B: 0.62 })
  assert.deepEqual(grids[1].reachable_reliability_by_station, factors)
  assert.equal(grids[0].demand, 100)
  assert.deepEqual(grids[2].reachable_reliability_by_station, {})
})

test('稳定备用站、矩阵缺失与非法系数不产生替代收益，交通倍率改变备用站是否可达', () => {
  for (const scenario of [
    attachStationReliability(data, null, factors),
    attachStationReliability(data, routes, { B: 0.1 }),
    attachStationReliability(data, { ...routes, G1: { B: 4, A: 9 } }, { B: 0.62 }),
  ]) {
    const result = evaluateSitePlan({ ...input, ...scenario, selectedCandidateIds: ['X'] })
    assert.equal(result.coverage.replacementGain, 0)
  }
  const slower = attachStationReliability({ ...data, liveTrafficFactor: 1.1 }, routes, factors)
  const result = evaluateSitePlan({ ...input, ...slower, selectedCandidateIds: ['X'] })
  assert.equal(result.coverage.replacementGain, 76)
})

test('零需求与缺失需求分开标记，几何兜底不能造出替代收益', () => {
  const result = evaluateSitePlan({
    ...input, demandByGridId: { G1: null, G2: 0, G3: 0 }, selectedCandidateIds: ['X', 'Y'],
  })
  assert.equal(result.demandBasis, 'grid_count_fallback')
  assert.equal(result.gridStates.G1.reliableGap, null)
  assert.equal(result.gridStates.G2.reliableGap, 0)
  assert.equal(result.coverage.demand, null)
  assert.equal(result.coverage.blindGain, 1)
  assert.equal(result.coverage.replacementGain, 0)
})

test('CL-RFC-17 方案快照隔离：capacity_gap 与 geometry_reliability 严禁混口径标优，旧方案照常回放', () => {
  const baseCov = {
    region: 'weidu',
    scenario: 'weekday_morning',
    thresholdMinutes: 10,
    assetVersion: 'v1',
    trafficSource: 'static',
    trafficFactor: 1,
    basis: 'estimated_demand',
    grid: { before: 10, after: 12, total: 20 },
    demand: { before: 60, after: 80, total: 100 },
  }
  const legacyPlan = {
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    snapshot: { coverage: { ...baseCov } },
  }
  const e2sfcaPlan = {
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    snapshot: {
      coverage: {
        ...baseCov,
        mode: 'capacity_gap',
        blindGain: 10,
        capacityGapGain: 10,
        g1RelievedCount: 1,
        g2RelievedCount: 2,
      },
    },
  }

  assert.equal(coverageComparisonNote([legacyPlan, legacyPlan]), '')
  assert.equal(coverageComparisonNote([e2sfcaPlan, e2sfcaPlan]), '')
  assert.match(coverageComparisonNote([legacyPlan, e2sfcaPlan]), /口径不同.*仅并列展示/)

  const rows = coverageReportRows(e2sfcaPlan.snapshot.coverage, {})
  assert.equal(rows[1].label, '供需能力保障率（E2SFCA）')
  assert.match(rows[1].detail, /辆\/时段.*纯盲区 \+10\.00，能力缺口 \+10\.00（缓解 G1 1 格、缓解 G2 2 格）/)
})
