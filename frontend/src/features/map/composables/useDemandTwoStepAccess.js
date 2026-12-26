import { computed, shallowRef, watch } from 'vue'
import { abortStationTravel, fetchStationTravel } from '../../sites/api/sitingApi.js'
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
  allPeriodBaseline = null,
}) {
  const routes = shallowRef(null)
  const isBaselineScale = computed(() => gridPanelContext.value?.isBaselineScale !== false)
  const isAllPeriodLocked = computed(() => Boolean(allPeriodBaseline?.allPeriodMode?.value))
  const enabled = computed(() => (
    authState.value === 'authenticated'
    && activeTab.value === 'demand'
    && isBaselineScale.value
    && !isAllPeriodLocked.value
  ))

  watch(
    [enabled, activeRegionId, regionEpoch, dayType, timePeriod],
    async ([active, region, epoch, day, period], _, onCleanup) => {
      routes.value = null
      if (!active || !region) return
      const scenario = `${day}_${period}`
      const controller = new AbortController()
      onCleanup(() => {
        controller.abort()
        const sameContext = authState.value === 'authenticated'
          && activeRegionId.value === region
          && regionEpoch.value === epoch
          && `${dayType.value}_${timePeriod.value}` === scenario
        if (!sameContext) abortStationTravel(region, scenario, { epoch })
      })
      try {
        const data = await fetchStationTravel(region, scenario, controller.signal, { epoch })
        if (!controller.signal.aborted) {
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

  return computed(() => {
    if (isAllPeriodLocked.value) {
      const lockedAccess = allPeriodBaseline?.twoStepAccess?.value || null
      return {
        scope: lockedAccess ? NETWORK_SCOPE : LOCAL_SCOPE,
        scopeLabel: lockedAccess
          ? (lockedAccess.allPeriodMeta?.statusLabel || '全时段 8 情景综合 · 路径 B')
          : '全时段综合基线加载中…',
        fallbackReason: lockedAccess ? null : 'all_period_pending',
        dayType: 'all',
        timePeriod: 'all',
        twoStepAccess: lockedAccess,
        supply: null,
        stationMinutesByGrid: null,
        stations: networkStations.value,
        reliabilityById: reliability?.longReliabilityFactors?.value?.factorsById ?? null,
        trafficFactor: 1,
        isAllPeriodLocked: true,
      }
    }
    const stations = applyServiceRestrictions(networkStations.value, operationalImpact?.value ?? null)
    const reliabilityById = reliability?.longReliabilityFactors?.value?.factorsById ?? null
    const trafficFactor = liveTrafficFactor?.value ?? 1
    const base = computeDemandTwoStepAccess({
      demandSnapshot: gridPanelContext.value?.demandSnapshot ?? gridPanelContext.value?.siteAnalysis?.demandSnapshot ?? null,
      stations,
      stationMinutesByGrid: routes.value,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      displaySideM: gridPanelContext.value?.hexSideLengthM ?? null,
      analysisSideM: gridPanelContext.value?.analysisSideM ?? gridPanelContext.value?.siteAnalysis?.analysisSideM ?? null,
      reliabilityById,
      trafficFactor,
      highDemandPercentile: highDemandPercentile?.value ?? DEFAULT_HIGH_DEMAND_PERCENTILE,
      channel: channel?.value ?? 'combined',
    })
    return {
      ...base,
      stationMinutesByGrid: routes.value,
      stations,
      reliabilityById,
      trafficFactor,
    }
  })
}
