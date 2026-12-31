import { computed, shallowRef, toValue, watch } from 'vue'
import { buildGridDemandSnapshot, getDistrictHourlyDemandCurve } from '../../map/models/gridDemand.js'
import { abortStationTravel, fetchStationTravel } from '../../sites/api/sitingApi.js'
import { applyServiceRestrictions } from '../models/serviceCapacity.js'
import { computeStationServiceLoads } from '../models/serviceStationLoad.js'

const DAY_PERIODS = ['early_morning', 'morning', 'afternoon', 'night']

export function useServiceStationLoads({
  authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
  networkStations, gridPanelContext, operationalImpact, reliability, liveTrafficFactor = null,
  allPeriodBaseline = null, selectedStationId = null, evTotalVehicles = null,
}) {
  const routes = shallowRef(null)
  const extraPeriodRoutes = shallowRef({})
  const isAllPeriodLocked = computed(() => Boolean(allPeriodBaseline?.allPeriodMode?.value))
  const enabled = computed(() => (
    authState.value === 'authenticated'
    && activeTab.value === 'monitoring'
    && !isAllPeriodLocked.value
  ))
  const dayPeriodsEnabled = computed(() => Boolean(enabled.value && toValue(selectedStationId)))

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

  // 选中充电站查看单站 24h 时，按需补齐当天全部 4 个时段的 10 分钟路网矩阵（复用跨模块 LRU 缓存与在途合并，切区/切日型自动取消）
  watch([dayPeriodsEnabled, activeRegionId, regionEpoch, dayType], ([active, region, epoch, day], _, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    extraPeriodRoutes.value = {}
    if (!active || !region) return

    for (const period of DAY_PERIODS) {
      const scenario = `${day}_${period}`
      fetchStationTravel(region, scenario, controller.signal, { epoch })
        .then(data => {
          if (controller.signal.aborted) return
          extraPeriodRoutes.value = { ...extraPeriodRoutes.value, [period]: data }
        })
        .catch(() => {
          // 单个互补时段矩阵失败时静默降级为该时段待加载，不阻断当前主视图
        })
    }
  }, { immediate: true })

  return computed(() => {
    if (isAllPeriodLocked.value && allPeriodBaseline?.stationLoads?.value) {
      return allPeriodBaseline.stationLoads.value
    }
    const restrictedStations = applyServiceRestrictions(networkStations.value, operationalImpact.value)
    const reliabilityById = reliability.longReliabilityFactors.value.factorsById
    const trafficFactor = liveTrafficFactor?.value ?? 1
    const day = dayType.value
    const currentPeriod = timePeriod.value
    const siteAnalysis = gridPanelContext.value?.siteAnalysis
    const currentLoads = computeStationServiceLoads({
      stations: restrictedStations,
      dayType: day,
      timePeriod: currentPeriod,
      stationMinutesByGrid: routes.value,
      demandSnapshot: siteAnalysis?.demandSnapshot,
      reliabilityById,
      trafficFactor,
    })

    const spatialIndex = siteAnalysis?.spatialIndex || null
    const extraRoutes = extraPeriodRoutes.value
    const evTotal = toValue(evTotalVehicles)
    const periodLoadsByPeriod = { [currentPeriod]: currentLoads }

    if (spatialIndex && Object.keys(extraRoutes).length > 0) {
      for (const period of DAY_PERIODS) {
        if (period === currentPeriod) continue
        const periodRoutes = extraRoutes[period]
        if (!periodRoutes) continue
        const periodDemand = buildGridDemandSnapshot(spatialIndex, day, period, {
          evTotalVehicles: evTotal,
        })
        periodLoadsByPeriod[period] = computeStationServiceLoads({
          stations: restrictedStations,
          dayType: day,
          timePeriod: period,
          stationMinutesByGrid: periodRoutes,
          demandSnapshot: periodDemand,
          reliabilityById,
          trafficFactor,
        })
      }
    }

    const hourlyDemandVehicles = getDistrictHourlyDemandCurve(day, {
      evTotalVehicles: evTotal,
    }).hours.map(h => h.totalVehicles)

    return {
      ...currentLoads,
      periodLoadsByPeriod,
      hourlyDemandVehicles,
    }
  })
}
