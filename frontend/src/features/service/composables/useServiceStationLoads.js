import { computed, shallowRef, watch } from 'vue'
import { abortStationTravel, fetchStationTravel } from '../../sites/api/sitingApi.js'
import { applyServiceRestrictions } from '../models/serviceCapacity.js'
import { computeStationServiceLoads } from '../models/serviceStationLoad.js'

export function useServiceStationLoads({
  authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
  networkStations, gridPanelContext, operationalImpact, reliability, liveTrafficFactor = null,
  allPeriodBaseline = null,
}) {
  const routes = shallowRef(null)
  const isAllPeriodLocked = computed(() => Boolean(allPeriodBaseline?.allPeriodMode?.value))
  const enabled = computed(() => (
    authState.value === 'authenticated'
    && activeTab.value === 'monitoring'
    && !isAllPeriodLocked.value
  ))
  watch([enabled, activeRegionId, regionEpoch, dayType, timePeriod], async ([active, region, epoch, day, period], _, onCleanup) => {
    routes.value = null
    if (!active || !region) return
    const scenario = `${day}_${period}`
    const controller = new AbortController()
    onCleanup(() => {
      controller.abort()
      // 仅在地区、版本、情景切换或登出时中止底层请求；同情景切页保留在途请求供三模块共享
      const sameContext = authState.value === 'authenticated'
        && activeRegionId.value === region
        && regionEpoch.value === epoch
        && `${dayType.value}_${timePeriod.value}` === scenario
      if (!sameContext) abortStationTravel(region, scenario, { epoch })
    })
    try {
      const data = await fetchStationTravel(region, scenario, controller.signal, { epoch })
      if (!controller.signal.aborted) routes.value = data
    } catch (error) {
      if (!controller.signal.aborted) console.warn('[服务分析] 路网矩阵不可用，显示全区均值', error)
    }
  }, { immediate: true })

  return computed(() => {
    if (isAllPeriodLocked.value && allPeriodBaseline?.stationLoads?.value) {
      return allPeriodBaseline.stationLoads.value
    }
    return computeStationServiceLoads({
      stations: applyServiceRestrictions(networkStations.value, operationalImpact.value),
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      stationMinutesByGrid: routes.value,
      demandSnapshot: gridPanelContext.value?.siteAnalysis?.demandSnapshot,
      reliabilityById: reliability.longReliabilityFactors.value.factorsById,
      trafficFactor: liveTrafficFactor?.value ?? 1,
    })
  })
}
