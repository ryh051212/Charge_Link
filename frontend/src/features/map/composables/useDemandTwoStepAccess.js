import { computed, shallowRef, watch } from 'vue'
import { fetchStationTravel } from '../../sites/api/sitingApi.js'
import { applyServiceRestrictions, computeDistrictServiceCapacity } from '../../service/models/serviceCapacity.js'
import {
  computeDualChannelTwoStepAccess,
  DEFAULT_ACCESS_THRESHOLD_MIN,
  DEFAULT_HIGH_DEMAND_PERCENTILE,
  hasMatchingGridRoutes,
  scaleStationMinutesByGrid,
} from '../../service/models/twoStepAccess.js'

const LOCAL_SCOPE = 'local_grid_snapshot'
const NETWORK_SCOPE = 'e2sfca_10min'

/**
 * 需求分析页双通道 E2SFCA 真实入口（纯函数，零 Vue/DOM 依赖）：
 * - 与服务分析、新增选址复用同一份 gridDemand.js / serviceCapacity.js / twoStepAccess.js；
 * - 仅当展示边长与基准分析边长一致且路网矩阵与网格版本匹配时启用 10 分钟双通道 E2SFCA；
 * - 自定义边长、矩阵未就绪或网格编号无法配对时，显式降级为「格内供需快照」。
 */
export function computeDemandTwoStepAccess({
  demandSnapshot = null,
  stations = [],
  stationMinutesByGrid = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  displaySideM = null,
  analysisSideM = null,
  reliabilityById = null,
  utilizationFactor,
  trafficFactor = 1,
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  channel = 'combined',
  queueMinutesByStationId = null,
} = {}) {
  const supply = computeDistrictServiceCapacity(stations, {
    dayType,
    timePeriod,
    longReliabilityById: reliabilityById,
    utilizationFactor,
  })
  const makeFallback = (fallbackReason, scopeLabel) => ({
    scope: LOCAL_SCOPE,
    scopeLabel,
    fallbackReason,
    dayType,
    timePeriod,
    twoStepAccess: null,
    supply,
  })

  if (
    displaySideM != null
    && analysisSideM != null
    && Number.isFinite(Number(displaySideM))
    && Number.isFinite(Number(analysisSideM))
    && Number(displaySideM) !== Number(analysisSideM)
  ) {
    return makeFallback('scale_mismatch', '格内供需快照（自定义边长不混用基准路网矩阵）')
  }

  if (!stationMinutesByGrid || !Object.keys(stationMinutesByGrid).length) {
    return makeFallback('matrix_pending', '格内供需快照（待加载 10 分钟路网矩阵）')
  }

  const grids = demandSnapshot?.detailsByGridId
  if (
    !(grids instanceof Map)
    || !grids.size
    || demandSnapshot.poisLoaded === false
    || (demandSnapshot.dayType && demandSnapshot.dayType !== dayType)
    || (demandSnapshot.timePeriod && demandSnapshot.timePeriod !== timePeriod)
  ) {
    return makeFallback('demand_pending', '格内供需快照（待加载当前情景需求）')
  }

  if (!Array.isArray(stations) || !stations.length) {
    return makeFallback('stations_pending', '格内供需快照（待加载站点供给）')
  }

  if (!hasMatchingGridRoutes(grids, stationMinutesByGrid)) {
    return makeFallback('grid_version_mismatch', '格内供需快照（路网矩阵与网格版本不匹配）')
  }

  const scaledRoutes = scaleStationMinutesByGrid(stationMinutesByGrid, trafficFactor)
  const twoStepAccess = computeDualChannelTwoStepAccess({
    grids,
    stations: supply.stationCapacities,
    stationMinutesByGrid: scaledRoutes,
    queueMinutesByStationId,
    thresholdMinutes: DEFAULT_ACCESS_THRESHOLD_MIN,
    decayMode: 'e2sfca',
    highDemandPercentile,
    channel,
  })

  return {
    scope: NETWORK_SCOPE,
    scopeLabel: '10 分钟双通道 E2SFCA',
    fallbackReason: null,
    dayType,
    timePeriod,
    twoStepAccess,
    supply,
  }
}

/** 需求分析页响应式入口：按 (region, dayType, timePeriod) 拉取 10 分钟路网矩阵并复用双通道 E2SFCA。 */
export function useDemandTwoStepAccess({
  authState,
  activeTab,
  activeRegionId,
  regionEpoch,
  dayType,
  timePeriod,
  networkStations,
  gridPanelContext,
  operationalImpact,
  reliability,
  liveTrafficFactor = null,
  highDemandPercentile = null,
  channel = null,
}) {
  const routes = shallowRef(null)
  const cache = new Map()
  const isBaselineScale = computed(() => gridPanelContext.value?.isBaselineScale !== false)
  const enabled = computed(() => (
    authState.value === 'authenticated'
    && activeTab.value === 'demand'
    && isBaselineScale.value
  ))

  watch(
    [enabled, activeRegionId, regionEpoch, dayType, timePeriod],
    async ([active, region, epoch, day, period], _, onCleanup) => {
      routes.value = null
      if (!active || !region) return
      const scenario = `${day}_${period}`
      const cacheKey = `${region}:${epoch}:${scenario}`
      if (cache.has(cacheKey)) {
        routes.value = cache.get(cacheKey)
        return
      }
      const controller = new AbortController()
      onCleanup(() => controller.abort())
      try {
        const data = await fetchStationTravel(region, scenario, controller.signal)
        if (!controller.signal.aborted) {
          cache.set(cacheKey, data)
          routes.value = data
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn('[需求分析] 路网矩阵不可用，降级为格内供需快照', error)
        }
      }
    },
    { immediate: true },
  )

  return computed(() => computeDemandTwoStepAccess({
    demandSnapshot: gridPanelContext.value?.demandSnapshot ?? gridPanelContext.value?.siteAnalysis?.demandSnapshot ?? null,
    stations: applyServiceRestrictions(networkStations.value, operationalImpact?.value ?? null),
    stationMinutesByGrid: routes.value,
    dayType: dayType.value,
    timePeriod: timePeriod.value,
    displaySideM: gridPanelContext.value?.hexSideLengthM ?? null,
    analysisSideM: gridPanelContext.value?.analysisSideM ?? gridPanelContext.value?.siteAnalysis?.analysisSideM ?? null,
    reliabilityById: reliability?.longReliabilityFactors?.value?.factorsById ?? null,
    trafficFactor: liveTrafficFactor?.value ?? 1,
    highDemandPercentile: highDemandPercentile?.value ?? DEFAULT_HIGH_DEMAND_PERCENTILE,
    channel: channel?.value ?? 'combined',
  }))
}
