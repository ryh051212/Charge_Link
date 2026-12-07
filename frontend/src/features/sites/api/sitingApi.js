// 新增选址贪心计算前端请求层（对接 FastAPI POST /api/siting/greedy）
import { evaluateCandidateVerification, FIXED_SITE_TRAVEL_LIMIT_MIN } from '../models/siteSelection.js'

export function buildGreedySitingPayload({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  maxStations = 2,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
} = {}) {
  const budget = Math.max(1, Math.min(20, Math.floor(Number(maxStations) || 2)))
  const threshold = Number.isFinite(Number(travelLimitMinutes)) && Number(travelLimitMinutes) > 0
    ? Number(travelLimitMinutes)
    : FIXED_SITE_TRAVEL_LIMIT_MIN

  const grids = (zoneGridIds || []).map((gid) => {
    const rawDemand = demandByGridId?.[gid]
    const baseline = gridBaselines?.[gid]
    const baselineMinutes = baseline?.baselineMinutes
    // L01 还要求严格吸附，不能只按四舍五入后的车程把未覆盖格传给后端。
    const coveredBaseline = baseline?.baselineCovered === true && Number.isFinite(baselineMinutes) && baselineMinutes >= 0
    return {
      grid_id: String(gid),
      demand: rawDemand == null || !Number.isFinite(Number(rawDemand)) ? null : Math.max(0, Number(rawDemand)),
      baseline_travel_minutes: coveredBaseline ? baselineMinutes : null,
    }
  })

  const eligibleCandidates = (candidates || []).filter(cand => (
    cand && evaluateCandidateVerification(cand, checklistByCandidateId?.[cand.id]).eligible
  ))

  const candidateItems = eligibleCandidates.map((cand) => {
    const rawMinutesMap = candidateTravelMinutes?.[cand.id] || {}
    const travelMinutesByGrid = {}
    for (const gid of zoneGridIds || []) {
      const m = rawMinutesMap[gid]
      travelMinutesByGrid[String(gid)] = m == null || !Number.isFinite(Number(m))
        ? null
        : Math.max(0, Number(m))
    }
    return {
      candidate_id: String(cand.id),
      travel_minutes_by_grid: travelMinutesByGrid,
    }
  })

  return {
    threshold_minutes: threshold,
    max_stations: budget,
    grids,
    candidates: candidateItems,
  }
}

export async function solveGreedySitingRemote(payload, { signal } = {}) {
  const response = await fetch('/api/siting/greedy', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    if (response.status === 502) {
      throw new Error('后端贪心选址不可用（HTTP 502）')
    }
    throw new Error(`后端贪心选址失败（HTTP ${response.status}）`)
  }

  const data = await response.json()
  if (!data || !Array.isArray(data.selected_candidate_ids)) {
    throw new Error('后端贪心选址响应格式无效')
  }
  return data
}

// 将后端返回的结果与本地评价对象对齐合并，保留完整 evaluation 字段供前端对比表复用
export function mergeRemoteGreedyResult(localResult, remoteData) {
  if (!localResult || !remoteData) return localResult
  const remoteIds = Array.isArray(remoteData.selected_candidate_ids)
    ? remoteData.selected_candidate_ids.map(String)
    : localResult.selectedIds

  return {
    ...localResult,
    selectedIds: remoteIds,
    stoppedReason: remoteData.stop_reason || localResult.stoppedReason,
    solverSource: 'backend',
    backendSummary: {
      method: remoteData.method || 'greedy_max_coverage',
      baselineCoverageRate: remoteData.baseline_coverage_rate ?? null,
      finalCoverageRate: remoteData.final_coverage_rate ?? null,
      addedCoveredDemand: remoteData.added_covered_demand ?? 0,
      roundsCount: Array.isArray(remoteData.rounds) ? remoteData.rounds.length : 0,
    },
  }
}

/** 构造 POST /api/siting/optimize 请求体（附带预算、配变与排队约束及候选工程资源指标）。 */
export function buildOptimizeSitingPayload({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  maxStations = 2,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  constraints = null,
  resourceByCandidateId = {},
  includeExactComparison = true,
} = {}) {
  const base = buildGreedySitingPayload({
    zoneGridIds,
    candidates,
    checklistByCandidateId,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations,
    travelLimitMinutes,
  })

  const enrichedCandidates = base.candidates.map((item) => {
    const res = resourceByCandidateId?.[item.candidate_id] || {}
    return {
      ...item,
      capex_wan: Number.isFinite(Number(res.capexWan)) ? Math.max(0, Number(res.capexWan)) : null,
      transformer_load_kva: Number.isFinite(Number(res.transformerLoadKva)) ? Math.max(0, Number(res.transformerLoadKva)) : null,
      transformer_capacity_kva: Number.isFinite(Number(res.transformerCapacityKva)) ? Math.max(0, Number(res.transformerCapacityKva)) : null,
      estimated_queue_minutes: Number.isFinite(Number(res.estimatedQueueMinutes)) ? Math.max(0, Number(res.estimatedQueueMinutes)) : null,
    }
  })

  return {
    ...base,
    candidates: enrichedCandidates,
    constraints: {
      max_budget_wan: constraints?.maxBudgetWan ?? null,
      max_total_transformer_kva: constraints?.maxTotalTransformerKva ?? null,
      max_queue_minutes: constraints?.maxQueueMinutes ?? null,
    },
    include_exact_comparison: includeExactComparison !== false,
  }
}

/** 调用后端 POST /api/siting/optimize，同时获取带约束贪心结果与分支定界全局精确对照。 */
export async function solveOptimizeSitingRemote(payload, { signal } = {}) {
  const response = await fetch('/api/siting/optimize', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    if (response.status === 502) {
      throw new Error('后端优化选址不可用（HTTP 502）')
    }
    throw new Error(`后端优化选址失败（HTTP ${response.status}）`)
  }

  const data = await response.json()
  if (!data || !data.greedy || !Array.isArray(data.greedy.selected_candidate_ids)) {
    throw new Error('后端优化选址响应格式无效')
  }
  return data
}

/** 将后端 /api/siting/optimize 返回的贪心 + 精确全局最优对比合并进本地选址状态。 */
export function mergeRemoteOptimizeResult(localBundle, remoteData) {
  if (!localBundle || !remoteData?.greedy) return localBundle
  const greedyMerged = mergeRemoteGreedyResult(localBundle.greedy, remoteData.greedy)
  const exactRemote = remoteData.exact
  const localExact = localBundle.exact || null
  const exactMerged = exactRemote
    ? {
        ...(localExact || {}),
        selectedIds: Array.isArray(exactRemote.selected_candidate_ids)
          ? exactRemote.selected_candidate_ids.map(String)
          : (localExact?.selectedIds || []),
        optimal: Boolean(exactRemote.optimal),
        nodesExplored: exactRemote.nodes_explored ?? localExact?.nodesExplored ?? 0,
        solverMs: exactRemote.solver_ms ?? null,
        resourceUsage: exactRemote.resource_usage
          ? {
              stationCount: exactRemote.resource_usage.station_count,
              totalCapexWan: exactRemote.resource_usage.total_capex_wan,
              totalTransformerKva: exactRemote.resource_usage.total_transformer_kva,
              maxStationQueueMinutes: exactRemote.resource_usage.max_station_queue_minutes,
            }
          : (localExact?.resourceUsage || null),
      }
    : localExact

  const cmpRemote = remoteData.comparison
  const comparison = cmpRemote
    ? {
        isGreedyOptimal: Boolean(cmpRemote.is_greedy_optimal),
        optimalityGapDemand: cmpRemote.optimality_gap_demand ?? 0,
        optimalityGapRatePct: cmpRemote.optimality_gap_rate_pct ?? 0,
        optimalityGapPct: cmpRemote.optimality_gap_pct ?? 0,
        exactProvenOptimal: Boolean(cmpRemote.exact_proven_optimal),
        solverMs: cmpRemote.solver_ms ?? null,
      }
    : localBundle.comparison

  const rejectedCandidates = Array.isArray(remoteData.rejected_candidates)
    ? remoteData.rejected_candidates.map(item => ({
        candidateId: String(item.candidate_id),
        reasons: Array.isArray(item.reasons) ? item.reasons : [],
      }))
    : (greedyMerged.rejectedCandidates || [])

  return {
    greedy: {
      ...greedyMerged,
      rejectedCandidates,
    },
    exact: exactMerged,
    comparison,
    rejectedCandidates,
  }
}
