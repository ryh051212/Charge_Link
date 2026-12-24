import { computed, shallowRef, watch } from 'vue'
import { fetchStationTravel } from '../../sites/api/sitingApi.js'
import { applyServiceRestrictions } from '../models/serviceCapacity.js'
import { computeStationServiceLoads } from '../models/serviceStationLoad.js'

export function useServiceStationLoads({
  authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
  networkStations, gridPanelContext, operationalImpact, reliability, liveTrafficFactor = null,
}) {
  const routes = shallowRef(null)
  const enabled = computed(() => authState.value === 'authenticated' && activeTab.value === 'monitoring')
  watch([enabled, activeRegionId, regionEpoch, dayType, timePeriod], async ([active, region, , day, period], _, onCleanup) => {
    routes.value = null
    if (!active || !region) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const data = await fetchStationTravel(region, `${day}_${period}`, controller.signal)
      if (!controller.signal.aborted) routes.value = data
    } catch (error) {
      if (!controller.signal.aborted) console.warn('[服务分析] 路网矩阵不可用，显示全区均值', error)
    }
  }, { immediate: true })

  return computed(() => computeStationServiceLoads({
    stations: applyServiceRestrictions(networkStations.value, operationalImpact.value),
    dayType: dayType.value,
    timePeriod: timePeriod.value,
    stationMinutesByGrid: routes.value,
    demandSnapshot: gridPanelContext.value?.siteAnalysis?.demandSnapshot,
    reliabilityById: reliability.longReliabilityFactors.value.factorsById,
    trafficFactor: liveTrafficFactor?.value ?? 1,
  }))
}
