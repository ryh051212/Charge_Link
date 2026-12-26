import { computed, ref, shallowRef, watch } from 'vue'
import { abortAllPeriodBaseline, fetchAllPeriodBaseline } from '../api/sitingApi.js'
import { FIVE_G_META } from '../../service/models/twoStepAccess.js'

/**
 * 纯函数适配器：把后端 GET /api/site-selection/all-period-baseline 响应
 * 转换为需求分析 / 服务分析 / 新增选址三模块完全同构的单一真源（路径 B per_scenario）。
 */
export function adaptAllPeriodBaselinePayload(payload) {
  if (!payload || typeof payload !== 'object' || !payload.per_scenario?.grids) {
    return null
  }

  const perSc = payload.per_scenario
  const gridById = new Map()
  for (const [gid, row] of Object.entries(perSc.grids || {})) {
    if (!row) continue
    const gClass = row.gClass || 'G0'
    gridById.set(String(gid), {
      ...row,
      gridId: String(gid),
      gClass,
      gMeta: FIVE_G_META[gClass] || FIVE_G_META.G0,
      reachableStations: Array.isArray(row.reachableStations) ? row.reachableStations : [],
    })
  }

  const stationById = new Map()
  for (const [sid, st] of Object.entries(payload.station_summary || {})) {
    if (!st) continue
    stationById.set(String(sid), {
      ...st,
      stationId: String(sid),
    })
  }

  const validCount = Number(payload.valid_scenario_count ?? 0)
  const totalCount = Number(payload.total_scenario_count ?? 8)
  const missingScenarios = Array.isArray(payload.missing_scenarios) ? payload.missing_scenarios : []
  const hasMissing = missingScenarios.length > 0 || validCount < totalCount
  const statusLabel = hasMissing
    ? `已锁定 · ${validCount}/${totalCount} 情景有效`
    : `已锁定 · 全 ${totalCount} 情景综合`

  const twoStepAccess = {
    decayMode: 'e2sfca',
    thresholdMinutes: payload.threshold_minutes ?? 10,
    highDemandPercentile: 0.75,
    highDemandThreshold: perSc.highDemandThreshold ?? 0,
    channel: 'combined',
    baselineMode: 'all_period_per_scenario',
    gridById,
    stationById,
    gClassCounts: perSc.gClassCounts || { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G0: 0 },
    summary: perSc.summary || {},
    allPeriodMeta: {
      regionId: payload.region_id,
      assetVersion: payload.asset_version,
      stat: payload.stat || 'weighted_mean',
      weightProfile: payload.weight_profile || 'standard',
      validScenarioCount: validCount,
      totalScenarioCount: totalCount,
      missingScenarios,
      statusLabel,
    },
  }

  const stationLoads = {
    byId: stationById,
    dayType: 'all',
    timePeriod: 'all',
    hourlyCapacityVehicles: null,
    source: 'network',
    sourceLabel: hasMissing
      ? `全时段综合（${validCount}/${totalCount} 情景 · 路径 B）`
      : '全时段 8 情景综合 · 路径 B 真源',
    unassignedVehicles: null,
    twoStepAccess,
    queueFeedbackApplied: false,
    queueMinutesByStationId: null,
    isAllPeriodLocked: true,
  }

  const jensenSensitivity = {
    jensenBias: payload.jensen_bias || null,
    preAggregateSummary: payload.pre_aggregate?.summary || null,
    perScenarioSummary: perSc.summary || null,
    candidateRobustness: payload.candidate_robustness || null,
    validScenarioCount: validCount,
    totalScenarioCount: totalCount,
    missingScenarios,
    weightProfile: payload.weight_profile || 'standard',
    stat: payload.stat || 'weighted_mean',
  }

  return {
    raw: payload,
    statusLabel,
    validScenarioCount: validCount,
    totalScenarioCount: totalCount,
    missingScenarios,
    twoStepAccess,
    stationLoads,
    jensenSensitivity,
    candidateTravelMinutes: payload.candidate_travel_minutes || {},
    candidateRobustnessById: payload.candidate_robustness?.by_candidate_id || {},
  }
}

/**
 * 方案 1C 顶栏全局「全时段综合」冻结状态源（跨需求 / 服务 / 选址三页共享单一请求与缓存）。
 */
export function useAllPeriodBaseline({
  authState,
  activeRegionId,
  regionEpoch,
  defaultStat = 'weighted_mean',
  defaultWeightProfile = 'standard',
  pThreshold = 0.10,
} = {}) {
  const allPeriodMode = ref(false)
  const stat = ref(defaultStat)
  const weightProfile = ref(defaultWeightProfile)
  const loading = ref(false)
  const error = ref('')
  const rawPayload = shallowRef(null)

  const adapted = computed(() => (
    allPeriodMode.value && rawPayload.value
      ? adaptAllPeriodBaselinePayload(rawPayload.value)
      : null
  ))

  function toggleAllPeriodMode(nextVal) {
    allPeriodMode.value = typeof nextVal === 'boolean' ? nextVal : !allPeriodMode.value
  }

  function setStat(nextStat) {
    if (nextStat === 'weighted_mean' || nextStat === 'p90' || nextStat === 'max') {
      stat.value = nextStat
    }
  }

  function setWeightProfile(nextProfile) {
    if (nextProfile === 'standard' || nextProfile === 'peak') {
      weightProfile.value = nextProfile
    }
  }

  watch(
    [allPeriodMode, () => authState?.value, () => activeRegionId?.value, () => regionEpoch?.value, stat, weightProfile],
    async ([enabled, auth, region, epoch, st, wp], _, onCleanup) => {
      error.value = ''
      if (!enabled || auth !== 'authenticated' || !region) {
        loading.value = false
        rawPayload.value = null
        return
      }
      loading.value = true
      const controller = new AbortController()
      onCleanup(() => {
        controller.abort()
        abortAllPeriodBaseline(region, { stat: st, weightProfile: wp, pThreshold, epoch })
      })
      try {
        const data = await fetchAllPeriodBaseline(region, {
          stat: st,
          weightProfile: wp,
          pThreshold,
          signal: controller.signal,
          epoch,
        })
        if (!controller.signal.aborted) {
          rawPayload.value = data
          loading.value = false
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          rawPayload.value = null
          loading.value = false
          error.value = err?.message || '全时段综合基线加载失败'
        }
      }
    },
    { immediate: true },
  )

  return {
    allPeriodMode,
    stat,
    weightProfile,
    loading,
    error,
    rawPayload,
    adapted,
    twoStepAccess: computed(() => adapted.value?.twoStepAccess ?? null),
    stationLoads: computed(() => adapted.value?.stationLoads ?? null),
    jensenSensitivity: computed(() => adapted.value?.jensenSensitivity ?? null),
    candidateTravelMinutes: computed(() => adapted.value?.candidateTravelMinutes ?? null),
    candidateRobustnessById: computed(() => adapted.value?.candidateRobustnessById ?? {}),
    statusLabel: computed(() => {
      if (!allPeriodMode.value) return ''
      if (loading.value) return '正在预聚合全 8 情景…'
      if (error.value) return '全时段基线加载失败'
      return adapted.value?.statusLabel || '已锁定 · 全 8 情景综合'
    }),
    toggleAllPeriodMode,
    setStat,
    setWeightProfile,
  }
}
