import assert from 'node:assert/strict'
import test from 'node:test'

import {
  abortStationTravel,
  buildGreedySitingPayload,
  buildOptimizeSitingPayload,
  clearStationTravelCache,
  fetchStationTravel,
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

test('buildOptimizeSitingPayload 在 capacity_gap 模式下携带 baseline_satisfaction、is_blind 并隔离 G0 缺失格', () => {
  const twoStepAccess = {
    gridById: new Map([
      ['A', { gClass: 'G2', satisfaction: 0.2, isBlind: false }],
      ['B', { gClass: 'G1', satisfaction: 0, isBlind: true }],
      ['G0', { gClass: 'G0', satisfaction: null, isBlind: false }],
    ]),
  }
  const payload = buildOptimizeSitingPayload({
    zoneGridIds: ['A', 'B', 'G0'],
    candidates: [{ id: 'C1', feasible: true }],
    gridBaselines: {
      A: { baselineMinutes: 3, baselineCovered: true },
      B: { baselineMinutes: null, baselineCovered: false },
      G0: { baselineMinutes: 4, baselineCovered: true },
    },
    candidateTravelMinutes: { C1: { A: 2, B: 4, G0: 5 } },
    demandByGridId: { A: 100, B: 50, G0: null },
    sitingMode: 'capacity_gap',
    twoStepAccess,
  })

  assert.equal(payload.mode, 'capacity_gap')
  assert.equal(payload.grids[0].baseline_satisfaction, 0.2)
  assert.equal(payload.grids[0].is_blind, false)
  assert.equal(payload.grids[1].baseline_satisfaction, 0)
  assert.equal(payload.grids[1].is_blind, true)
  assert.equal(payload.grids[2].demand, null)
  assert.equal(payload.grids[2].baseline_satisfaction, undefined)
})

test('buildOptimizeSitingPayload 透传 service_capacity_vehicles（保留 0 与 null），未证明最优时不误标 isGreedyOptimal', () => {
  const payload = buildOptimizeSitingPayload({
    zoneGridIds: ['A'],
    candidates: [
      { id: 'C1', feasible: true },
      { id: 'C0', feasible: true },
      { id: 'CN', feasible: true },
    ],
    gridBaselines: { A: { baselineMinutes: 3, baselineCovered: true } },
    candidateTravelMinutes: { C1: { A: 2 }, C0: { A: 2 }, CN: { A: 2 } },
    demandByGridId: { A: 100 },
    sitingMode: 'capacity_gap',
    twoStepAccess: { gridById: new Map([['A', { gClass: 'G2', satisfaction: 0.2, isBlind: false }]]) },
    resourceByCandidateId: {
      C1: { serviceCapacityVehicles: 50, capexWan: 80 },
      C0: { serviceCapacityVehicles: 0, capexWan: 40 },
      CN: { serviceCapacityVehicles: null, capexWan: 60 },
    },
  })

  assert.equal(payload.candidates[0].service_capacity_vehicles, 50)
  assert.equal(payload.candidates[1].service_capacity_vehicles, 0)
  assert.equal(payload.candidates[2].service_capacity_vehicles, null)

  const merged = mergeRemoteOptimizeResult(
    { greedy: { selectedIds: ['C1'], boundedCapacity: true }, exact: null, comparison: { boundedCapacity: true } },
    {
      greedy: { selected_candidate_ids: ['C1'], added_covered_demand: 50, rounds: [] },
      exact: { selected_candidate_ids: ['C1'], optimal: false, nodes_explored: 0 },
      comparison: { is_greedy_optimal: true, exact_proven_optimal: false, optimality_gap_demand: 0 },
      rejected_candidates: [{ candidate_id: 'CN', reasons: ['missing_service_capacity'] }],
    },
  )
  assert.equal(merged.comparison.exactProvenOptimal, false)
  assert.equal(merged.comparison.isGreedyOptimal, false)
  assert.equal(merged.comparison.boundedCapacity, true)
  assert.deepEqual(merged.rejectedCandidates, [{ candidateId: 'CN', reasons: ['missing_service_capacity'] }])
})

test('审计回归 II.1：fetchStationTravel 跨模块共享在途请求与结果缓存，切页不误杀且切区立即取消', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = (url, { signal }) => new Promise((resolve, reject) => {
    const entry = {
      url,
      signal,
      send: data => resolve(new Response(JSON.stringify({ stationMinutesByGrid: data }), { status: 200 })),
    }
    signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true })
    calls.push(entry)
  })

  try {
    // 1) 同区同情景并发拉取（模拟快速切页）只触发 1 次底层请求；先离开的页签 abort 自己不影响后进入页签
    const tabA = new AbortController()
    const tabB = new AbortController()
    const pA = fetchStationTravel('weidu', 'weekday_morning', tabA.signal, { epoch: 1 })
    const pB = fetchStationTravel('weidu', 'weekday_morning', tabB.signal, { epoch: 1 })
    assert.equal(calls.length, 1)

    tabA.abort()
    await assert.rejects(pA, err => err?.name === 'AbortError')
    assert.equal(calls[0].signal.aborted, false)

    calls[0].send({ H1: { S1: 2.5 } })
    const resB = await pB
    assert.deepEqual(resB, { H1: { S1: 2.5 } })

    // 2) 再次进入直接命中缓存，不发新请求
    const resC = await fetchStationTravel('weidu', 'weekday_morning', undefined, { epoch: 1 })
    assert.deepEqual(resC, { H1: { S1: 2.5 } })
    assert.equal(calls.length, 1)

    // 3) 切换地区/情景调用 abortStationTravel 立即中止旧在途请求
    const pOther = fetchStationTravel('other', 'weekday_afternoon', undefined, { epoch: 1 })
    assert.equal(calls.length, 2)
    abortStationTravel('other', 'weekday_afternoon', { epoch: 1 })
    assert.equal(calls[1].signal.aborted, true)
    await assert.rejects(pOther, err => err?.name === 'AbortError')

    // 4) clearStationTravelCache 会清空已缓存结果并中止全部在途请求（切区/登出保护）
    const pThird = fetchStationTravel('weidu', 'weekday_night', undefined, { epoch: 2 })
    assert.equal(calls.length, 3)
    clearStationTravelCache()
    assert.equal(calls[2].signal.aborted, true)
    await assert.rejects(pThird, err => err?.name === 'AbortError')

    // 5) 清空缓存后再请求同区同情景，必须重新发起网络请求而非返回旧数据
    const pReload = fetchStationTravel('weidu', 'weekday_morning', undefined, { epoch: 1 })
    assert.equal(calls.length, 4)
    calls[3].send({ H1: { S1: 4.2 } })
    assert.deepEqual(await pReload, { H1: { S1: 4.2 } })
    clearStationTravelCache()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fetchStationTravel 请求失败不污染缓存，后续调用可正常重试恢复', async () => {
  const originalFetch = globalThis.fetch
  let attempt = 0
  globalThis.fetch = async () => {
    attempt += 1
    if (attempt === 1) {
      return new Response(JSON.stringify({ error: 'temporary 503' }), { status: 503 })
    }
    return new Response(JSON.stringify({ stationMinutesByGrid: { H1: { S1: 1.8 } } }), { status: 200 })
  }

  try {
    await assert.rejects(
      fetchStationTravel('weidu', 'weekday_morning', undefined, { epoch: 9 }),
      /HTTP 503/,
    )
    const recovered = await fetchStationTravel('weidu', 'weekday_morning', undefined, { epoch: 9 })
    assert.deepEqual(recovered, { H1: { S1: 1.8 } })
    assert.equal(attempt, 2)
    clearStationTravelCache()
  } finally {
    globalThis.fetch = originalFetch
  }
})
