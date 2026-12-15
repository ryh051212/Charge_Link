import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildGreedySitingPayload,
  buildOptimizeSitingPayload,
  mergeRemoteGreedyResult,
  mergeRemoteOptimizeResult,
  solveGreedySitingRemote,
  solveOptimizeSitingRemote,
} from '../../frontend/src/features/sites/api/sitingApi.js'

test('buildGreedySitingPayload 仅打包可建候选点并保留 null 与 0 区别', () => {
  const payload = buildGreedySitingPayload({
    zoneGridIds: ['G1', 'G2', 'G3', 'G4'],
    candidates: [
      { id: 'C1', feasible: true },
      { id: 'C_BAD', feasible: false },
    ],
    checklistByCandidateId: {},
    gridBaselines: {
      G1: { baselineMinutes: 0, baselineCovered: true },
      G2: { baselineMinutes: null, baselineCovered: false },
      G3: { baselineMinutes: 9.8, baselineCovered: false, routeStatus: 'distant_snap' },
      G4: { baselineMinutes: 3.1, baselineCovered: true, routeStatus: 'ok' },
    },
    candidateTravelMinutes: { C1: { G1: 2.5, G2: null } },
    demandByGridId: { G1: 10, G2: null },
    maxStations: 3,
    travelLimitMinutes: 10,
  })

  assert.equal(payload.max_stations, 3)
  assert.equal(payload.grids[0].baseline_travel_minutes, 0)
  assert.equal(payload.grids[1].baseline_travel_minutes, null)
  assert.equal(payload.grids[1].demand, null)
  assert.equal(payload.grids[2].baseline_travel_minutes, null)
  assert.equal(payload.grids[3].baseline_travel_minutes, 3.1)
  assert.equal(payload.candidates.length, 1)
  assert.equal(payload.candidates[0].candidate_id, 'C1')
  assert.equal(payload.candidates[0].travel_minutes_by_grid.G2, null)
})

test('solveGreedySitingRemote 发送 POST /api/siting/greedy 并能合并本地评价对象', async () => {
  const originalFetch = globalThis.fetch
  let capturedMethod = ''
  globalThis.fetch = async (url, init) => {
    capturedMethod = init?.method || ''
    assert.equal(url, '/api/siting/greedy')
    return new Response(
      JSON.stringify({
        method: 'greedy_max_coverage',
        selected_candidate_ids: ['C1'],
        stop_reason: 'no_positive_gain',
        baseline_coverage_rate: 0.2,
        final_coverage_rate: 1.0,
        added_covered_demand: 80,
        rounds: [{ round: 1, selected_candidate_id: 'C1' }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const remote = await solveGreedySitingRemote({ max_stations: 2, grids: [], candidates: [] })
    assert.equal(capturedMethod, 'POST')
    const merged = mergeRemoteGreedyResult(
      { selectedIds: ['C1'], stoppedReason: 'budget_reached', evaluation: { planCoveragePct: 100 } },
      remote,
    )
    assert.equal(merged.solverSource, 'backend')
    assert.equal(merged.stoppedReason, 'no_positive_gain')
    assert.equal(merged.backendSummary.finalCoverageRate, 1.0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('buildOptimizeSitingPayload 与 solveOptimizeSitingRemote 对接 /api/siting/optimize 并合并对照结果', async () => {
  const payload = buildOptimizeSitingPayload({
    zoneGridIds: ['G1', 'G2'],
    candidates: [{ id: 'C1', feasible: true }],
    gridBaselines: {
      G1: { baselineMinutes: 15, baselineCovered: false },
      G2: { baselineMinutes: 15, baselineCovered: false },
    },
    candidateTravelMinutes: { C1: { G1: 5, G2: 6 } },
    demandByGridId: { G1: 10, G2: 20 },
    maxStations: 2,
    constraints: { maxBudgetWan: 200, maxTotalTransformerKva: 1200, maxQueueMinutes: 8 },
    resourceByCandidateId: { C1: { capexWan: 110, transformerLoadKva: 630, estimatedQueueMinutes: 4.5 } },
  })
  assert.equal(payload.constraints.max_budget_wan, 200)
  assert.equal(payload.candidates[0].capex_wan, 110)
  // 缺失字段不得经 Number(null) 静默转为 0
  assert.equal(payload.candidates[0].transformer_capacity_kva, null)

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/siting/optimize')
    assert.equal(init?.method, 'POST')
    return new Response(
      JSON.stringify({
        greedy: {
          method: 'constrained_greedy_max_coverage',
          selected_candidate_ids: ['C1'],
          stop_reason: 'no_candidates_left',
          baseline_coverage_rate: 0.0,
          final_coverage_rate: 1.0,
          added_covered_demand: 30,
          rounds: [],
        },
        exact: {
          method: 'exact_branch_and_bound',
          selected_candidate_ids: ['C1'],
          optimal: true,
          nodes_explored: 3,
          solver_ms: 0.4,
          resource_usage: { station_count: 1, total_capex_wan: 110, total_transformer_kva: 630, max_station_queue_minutes: 4.5 },
        },
        comparison: {
          is_greedy_optimal: true,
          optimality_gap_demand: 0,
          optimality_gap_rate_pct: 0,
          optimality_gap_pct: 0,
          exact_proven_optimal: true,
          solver_ms: 0.4,
        },
        rejected_candidates: [],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const remote = await solveOptimizeSitingRemote(payload)
    const merged = mergeRemoteOptimizeResult(
      { greedy: { selectedIds: ['C1'] }, exact: { selectedIds: ['C1'] }, comparison: null },
      remote,
    )
    assert.equal(merged.greedy.solverSource, 'backend')
    assert.equal(merged.exact.optimal, true)
    assert.equal(merged.comparison.isGreedyOptimal, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})
