import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildGreedySitingPayload,
  mergeRemoteGreedyResult,
  solveGreedySitingRemote,
} from '../../frontend/src/features/sites/api/sitingApi.js'

test('buildGreedySitingPayload 仅打包可建候选点并保留 null 与 0 区别', () => {
  const payload = buildGreedySitingPayload({
    zoneGridIds: ['G1', 'G2'],
    candidates: [
      { id: 'C1', feasible: true },
      { id: 'C_BAD', feasible: false },
    ],
    checklistByCandidateId: {},
    gridBaselines: { G1: { minMinutes: 0 }, G2: { minMinutes: null } },
    candidateTravelMinutes: { C1: { G1: 2.5, G2: null } },
    demandByGridId: { G1: 10, G2: null },
    maxStations: 3,
    travelLimitMinutes: 10,
  })

  assert.equal(payload.max_stations, 3)
  assert.equal(payload.grids[0].baseline_travel_minutes, 0)
  assert.equal(payload.grids[1].demand, null)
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
