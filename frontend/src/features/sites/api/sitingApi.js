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
    const rawBaseline = gridBaselines?.[gid]?.minMinutes
    return {
      grid_id: String(gid),
      demand: rawDemand == null || !Number.isFinite(Number(rawDemand)) ? null : Math.max(0, Number(rawDemand)),
      baseline_travel_minutes: rawBaseline == null || !Number.isFinite(Number(rawBaseline))
        ? null
        : Math.max(0, Number(rawBaseline)),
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
