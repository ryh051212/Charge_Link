// 新增选址贪心计算前端请求层（对接 FastAPI POST /api/siting/greedy）
import { evaluateCandidateVerification, FIXED_SITE_TRAVEL_LIMIT_MIN, reachableReliability } from '../models/siteSelection.js'

const STATION_TRAVEL_CACHE_MAX = 16
const ALL_PERIOD_CACHE_MAX = 8
const stationTravelStoreByFetch = new WeakMap()
const allPeriodStoreByFetch = new WeakMap()

function getAllPeriodStore() {
  const fetchFn = globalThis.fetch
  if (typeof fetchFn !== 'function') return null
  let store = allPeriodStoreByFetch.get(fetchFn)
  if (!store) {
    store = { resolved: new Map(), inflight: new Map() }
    allPeriodStoreByFetch.set(fetchFn, store)
  }
  return store
}

function buildAllPeriodKey(region, stat, weightProfile, pThreshold, epoch = '') {
  return `${region}:${epoch ?? ''}:${stat}:${weightProfile}:${pThreshold}`
}

export function abortAllPeriodBaseline(region, { stat = 'weighted_mean', weightProfile = 'standard', pThreshold = 0.1, epoch = '' } = {}) {
  const store = getAllPeriodStore()
  if (!store) return
  const key = buildAllPeriodKey(region, stat, weightProfile, pThreshold, epoch)
  const entry = store.inflight.get(key)
  if (entry) {
    store.inflight.delete(key)
    entry.controller.abort()
  }
}

export function clearAllPeriodBaselineCache() {
  const store = getAllPeriodStore()
  if (!store) return
  for (const entry of store.inflight.values()) entry.controller.abort()
  store.inflight.clear()
  store.resolved.clear()
}

/** 单接口获取 8 情景预聚合双口径基线（路径 B 默认真源 + 路径 A 琴生/VSS 对照），同情景并发只发 1 次请求。 */
export async function fetchAllPeriodBaseline(
  region,
  { stat = 'weighted_mean', weightProfile = 'standard', pThreshold = 0.1, signal = null, epoch = '' } = {},
) {
  if (signal?.aborted) throw createAbortError()
  const store = getAllPeriodStore()
  const key = buildAllPeriodKey(region, stat, weightProfile, pThreshold, epoch)

  if (store?.resolved.has(key)) {
    const cached = store.resolved.get(key)
    store.resolved.delete(key)
    store.resolved.set(key, cached)
    return cached
  }

  let entry = store?.inflight.get(key)
  if (!entry) {
    const controller = new AbortController()
    const query = new URLSearchParams({
      region,
      stat,
      weight_profile: weightProfile,
      p_threshold: String(pThreshold),
    })
    const promise = (async () => {
      const response = await fetch(`/api/site-selection/all-period-baseline?${query}`, { signal: controller.signal })
      if (!response.ok) throw new Error(`加载全时段综合基线失败（HTTP ${response.status}）`)
      const data = await response.json()
      if (!data || typeof data !== 'object' || !data.per_scenario || !data.per_scenario.grids) {
        throw new Error('全时段综合基线格式无效')
      }
      if (store && !controller.signal.aborted) {
        store.resolved.set(key, data)
        while (store.resolved.size > ALL_PERIOD_CACHE_MAX) {
          const oldestKey = store.resolved.keys().next().value
          store.resolved.delete(oldestKey)
        }
      }
      return data
    })().finally(() => {
      if (store && store.inflight.get(key) === entry) {
        store.inflight.delete(key)
      }
    })
    entry = { controller, promise }
    store?.inflight.set(key, entry)
  }

  return bindCallerSignal(entry.promise, signal)
}

function getStationTravelStore() {
  const fetchFn = globalThis.fetch
  if (typeof fetchFn !== 'function') return null
  let store = stationTravelStoreByFetch.get(fetchFn)
  if (!store) {
    store = { resolved: new Map(), inflight: new Map() }
    stationTravelStoreByFetch.set(fetchFn, store)
  }
  return store
}

function buildStationTravelKey(region, scenario, epoch = '') {
  return `${region}:${epoch ?? ''}:${scenario}`
}

function createAbortError() {
  const err = new Error('The operation was aborted.')
  err.name = 'AbortError'
  return err
}

function bindCallerSignal(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(createAbortError())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(createAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

export function abortStationTravel(region, scenario, { epoch = '' } = {}) {
  const store = getStationTravelStore()
  if (!store) return
  const key = buildStationTravelKey(region, scenario, epoch)
  const entry = store.inflight.get(key)
  if (entry) {
    store.inflight.delete(key)
    entry.controller.abort()
  }
}

export function clearStationTravelCache() {
  const store = getStationTravelStore()
  if (!store) return
  for (const entry of store.inflight.values()) entry.controller.abort()
  store.inflight.clear()
  store.resolved.clear()
}

export async function fetchStationTravel(region, scenario, signal, { epoch = '' } = {}) {
  if (signal?.aborted) throw createAbortError()
  const store = getStationTravelStore()
  const key = buildStationTravelKey(region, scenario, epoch)

  if (store?.resolved.has(key)) {
    const cached = store.resolved.get(key)
    store.resolved.delete(key)
    store.resolved.set(key, cached)
    return cached
  }

  let entry = store?.inflight.get(key)
  if (!entry) {
    const controller = new AbortController()
    const query = new URLSearchParams({ region, scenario })
    const promise = (async () => {
      const response = await fetch(`/api/site-selection/station-travel?${query}`, { signal: controller.signal })
      if (!response.ok) throw new Error(`加载既有站路网车程失败（HTTP ${response.status}）`)
      const { stationMinutesByGrid } = await response.json()
      if (!stationMinutesByGrid || typeof stationMinutesByGrid !== 'object' || Array.isArray(stationMinutesByGrid)) {
        throw new Error('既有站路网车程格式无效')
      }
      if (store && !controller.signal.aborted) {
        store.resolved.set(key, stationMinutesByGrid)
        while (store.resolved.size > STATION_TRAVEL_CACHE_MAX) {
          const oldestKey = store.resolved.keys().next().value
          store.resolved.delete(oldestKey)
        }
      }
      return stationMinutesByGrid
    })().finally(() => {
      if (store && store.inflight.get(key) === entry) {
        store.inflight.delete(key)
      }
    })
    entry = { controller, promise }
    store?.inflight.set(key, entry)
  }

  return bindCallerSignal(entry.promise, signal)
}

// 仅转换真实非负有限数字，严格拦截 null / undefined / 空串 / 布尔值，防止 Number(null) 静默变 0
function toNonNegativeOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : null
}

export function buildGreedySitingPayload({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  maxStations = 2,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  resourceByCandidateId = null,
} = {}) {
  const budget = Math.max(1, Math.min(20, Math.floor(Number(maxStations) || 2)))
  const threshold = Number.isFinite(Number(travelLimitMinutes)) && Number(travelLimitMinutes) > 0
    ? Number(travelLimitMinutes)
    : FIXED_SITE_TRAVEL_LIMIT_MIN
  const accessGridMap = sitingMode === 'capacity_gap' && twoStepAccess?.gridById instanceof Map
    ? twoStepAccess.gridById
    : null
  const useCapacityGap = Boolean(accessGridMap && (zoneGridIds || []).some(gid => accessGridMap.has(gid)))
  const resolvedMode = useCapacityGap ? 'capacity_gap' : 'geometry_reliability'

  const grids = (zoneGridIds || []).map((gid) => {
    const acc = useCapacityGap ? accessGridMap.get(gid) : null
    const channel = twoStepAccess?.channel || 'combined'
    const rawDemand = acc?.gClass === 'G0'
      ? null
      : (
          useCapacityGap
          && acc
          && (channel === 'dc' || channel === 'ac')
          && typeof acc.demandVehicles === 'number'
          && Number.isFinite(acc.demandVehicles)
            ? Math.max(0, acc.demandVehicles)
            : demandByGridId?.[gid]
        )
    const baseline = gridBaselines?.[gid]
    const baselineMinutes = toNonNegativeOrNull(baseline?.baselineMinutes)
    // 10 分钟标准严格沿用 L01 baselineCovered（已含严格吸附判定）；其余阈值剔除 distant_snap 后保留真实车程
    const useBaselineMinutes = Math.abs(threshold - FIXED_SITE_TRAVEL_LIMIT_MIN) < 1e-6
      ? (baseline?.baselineCovered === true && baselineMinutes !== null)
      : (baseline?.routeStatus !== 'distant_snap' && baselineMinutes !== null)
    const item = {
      grid_id: String(gid),
      demand: toNonNegativeOrNull(rawDemand),
      baseline_travel_minutes: useBaselineMinutes ? baselineMinutes : null,
      reachable_reliability_by_station: reachableReliability(baseline, threshold),
    }
    if (useCapacityGap && acc && acc.gClass !== 'G0' && typeof acc.satisfaction === 'number' && Number.isFinite(acc.satisfaction)) {
      item.baseline_satisfaction = Math.max(0, Math.min(1, acc.satisfaction))
      const rawGap = typeof acc.gapVehicles === 'number' && Number.isFinite(acc.gapVehicles) ? Math.max(0, acc.gapVehicles) : null
      if (channel === 'dc') {
        const dcBlind = typeof acc.isBlind === 'boolean' ? acc.isBlind : !acc.hasReachableStation
        item.is_blind = dcBlind
        item.dc_is_blind = dcBlind
        item.ac_is_blind = false
        if (rawGap !== null) {
          item.dc_gap = rawGap
          item.ac_gap = 0
        }
      } else if (channel === 'ac') {
        const acBlind = typeof acc.isBlind === 'boolean' ? acc.isBlind : !acc.hasReachableStation
        item.is_blind = acBlind
        item.dc_is_blind = false
        item.ac_is_blind = acBlind
        if (rawGap !== null) {
          item.dc_gap = 0
          item.ac_gap = rawGap
        }
      } else {
        if (typeof acc.hasReachableDc === 'boolean' || typeof acc.hasReachableAc === 'boolean') {
          const dcBlind = typeof acc.hasReachableDc === 'boolean' ? !acc.hasReachableDc : Boolean(acc.isBlind)
          const acBlind = typeof acc.hasReachableAc === 'boolean' ? !acc.hasReachableAc : Boolean(acc.isBlind)
          item.dc_is_blind = dcBlind
          item.ac_is_blind = acBlind
          const hasBlindDcGap = dcBlind && (acc.gapDc ?? 0) > 1e-9
          const hasCapDcGap = !dcBlind && (acc.gapDc ?? 0) > 1e-9
          const hasBlindAcGap = acBlind && (acc.gapAc ?? 0) > 1e-9
          const hasCapAcGap = !acBlind && (acc.gapAc ?? 0) > 1e-9
          item.is_blind = Boolean(
            !acc.hasReachableStation
            || ((hasBlindDcGap || hasBlindAcGap) && !hasCapDcGap && !hasCapAcGap),
          )
        } else {
          item.is_blind = Boolean(acc.isBlind)
        }
        if (typeof acc.gapDc === 'number' && Number.isFinite(acc.gapDc) && typeof acc.gapAc === 'number' && Number.isFinite(acc.gapAc)) {
          item.dc_gap = Math.max(0, acc.gapDc)
          item.ac_gap = Math.max(0, acc.gapAc)
        }
      }
    }
    return item
  })

  const eligibleCandidates = (candidates || []).filter(cand => (
    cand && evaluateCandidateVerification(cand, checklistByCandidateId?.[cand.id]).eligible
  ))

  const candidateItems = eligibleCandidates.map((cand) => {
    const rawMinutesMap = candidateTravelMinutes?.[cand.id] || {}
    const travelMinutesByGrid = {}
    for (const gid of zoneGridIds || []) {
      const m = rawMinutesMap[gid]
      travelMinutesByGrid[String(gid)] = toNonNegativeOrNull(m)
    }
    const res = resourceByCandidateId?.[cand.id]
    const hasCapField = Boolean(
      (res && Object.hasOwn(res, 'serviceCapacityVehicles'))
      || Object.hasOwn(cand, 'serviceCapacityVehicles'),
    )
    const hasDcCapField = Boolean(
      (res && Object.hasOwn(res, 'dcServiceCapacityVehicles'))
      || Object.hasOwn(cand, 'dcServiceCapacityVehicles'),
    )
    const hasAcCapField = Boolean(
      (res && Object.hasOwn(res, 'acServiceCapacityVehicles'))
      || Object.hasOwn(cand, 'acServiceCapacityVehicles'),
    )
    const item = {
      candidate_id: String(cand.id),
      travel_minutes_by_grid: travelMinutesByGrid,
    }
    if (hasCapField) {
      const rawCap = res && Object.hasOwn(res, 'serviceCapacityVehicles')
        ? res.serviceCapacityVehicles
        : cand.serviceCapacityVehicles
      item.service_capacity_vehicles = toNonNegativeOrNull(rawCap)
    }
    if (hasDcCapField) {
      const rawDc = res && Object.hasOwn(res, 'dcServiceCapacityVehicles')
        ? res.dcServiceCapacityVehicles
        : cand.dcServiceCapacityVehicles
      item.dc_service_capacity_vehicles = toNonNegativeOrNull(rawDc)
    }
    if (hasAcCapField) {
      const rawAc = res && Object.hasOwn(res, 'acServiceCapacityVehicles')
        ? res.acServiceCapacityVehicles
        : cand.acServiceCapacityVehicles
      item.ac_service_capacity_vehicles = toNonNegativeOrNull(rawAc)
    }
    return item
  })

  return {
    mode: resolvedMode,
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
      mode: remoteData.mode || localResult.sitingMode || 'geometry_reliability',
      method: remoteData.method || 'greedy_max_coverage',
      baselineCoverageRate: remoteData.baseline_coverage_rate ?? null,
      finalCoverageRate: remoteData.final_coverage_rate ?? null,
      addedCoveredDemand: remoteData.added_covered_demand ?? 0,
      blindGain: remoteData.blind_gain ?? null,
      capacityGapGain: remoteData.capacity_gap_gain ?? null,
      replacementGain: remoteData.replacement_gain ?? null,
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
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  baselineMode = 'single_scenario',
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
    sitingMode,
    twoStepAccess,
    resourceByCandidateId,
  })

  const enrichedCandidates = base.candidates.map((item) => {
    const res = resourceByCandidateId?.[item.candidate_id] || {}
    const enriched = {
      ...item,
      capex_wan: toNonNegativeOrNull(res.capexWan),
      transformer_load_kva: toNonNegativeOrNull(res.transformerLoadKva),
      transformer_capacity_kva: toNonNegativeOrNull(res.transformerCapacityKva),
      estimated_queue_minutes: toNonNegativeOrNull(res.estimatedQueueMinutes),
    }
    if (Object.hasOwn(res, 'serviceCapacityVehicles') || Object.hasOwn(item, 'service_capacity_vehicles')) {
      const rawCap = Object.hasOwn(res, 'serviceCapacityVehicles')
        ? res.serviceCapacityVehicles
        : item.service_capacity_vehicles
      enriched.service_capacity_vehicles = toNonNegativeOrNull(rawCap)
    }
    if (Object.hasOwn(res, 'dcServiceCapacityVehicles') || Object.hasOwn(item, 'dc_service_capacity_vehicles')) {
      const rawDc = Object.hasOwn(res, 'dcServiceCapacityVehicles')
        ? res.dcServiceCapacityVehicles
        : item.dc_service_capacity_vehicles
      enriched.dc_service_capacity_vehicles = toNonNegativeOrNull(rawDc)
    }
    if (Object.hasOwn(res, 'acServiceCapacityVehicles') || Object.hasOwn(item, 'ac_service_capacity_vehicles')) {
      const rawAc = Object.hasOwn(res, 'acServiceCapacityVehicles')
        ? res.acServiceCapacityVehicles
        : item.ac_service_capacity_vehicles
      enriched.ac_service_capacity_vehicles = toNonNegativeOrNull(rawAc)
    }
    return enriched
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
    baseline_mode: baselineMode === 'all_period_per_scenario' || baselineMode === 'all_period_pre_aggregate'
      ? baselineMode
      : 'single_scenario',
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
        method: exactRemote.method || localExact?.method || null,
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
        isGreedyOptimal: Boolean(cmpRemote.exact_proven_optimal) && Boolean(cmpRemote.is_greedy_optimal),
        optimalityGapDemand: cmpRemote.optimality_gap_demand ?? 0,
        optimalityGapRatePct: cmpRemote.optimality_gap_rate_pct ?? 0,
        optimalityGapPct: cmpRemote.optimality_gap_pct ?? 0,
        exactProvenOptimal: Boolean(cmpRemote.exact_proven_optimal),
        boundedCapacity: Boolean(localBundle.comparison?.boundedCapacity || localBundle.greedy?.boundedCapacity),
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
    baselineMode: remoteData.baseline_mode || 'single_scenario',
    greedy: {
      ...greedyMerged,
      rejectedCandidates,
    },
    exact: exactMerged,
    comparison,
    rejectedCandidates,
  }
}
