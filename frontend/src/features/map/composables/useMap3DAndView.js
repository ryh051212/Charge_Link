import { computed, nextTick, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { createDefault3DConfig } from '../models/map3dStyle.js'
import { summarizeDemandServiceGaps } from '../models/gridDemand.js'
import {
  compareWhatIfAgainstBaseline,
  DEFAULT_WHAT_IF_PARAMS,
  isWhatIfActive,
  normalizeWhatIfParams,
} from '../models/demandScenario.js'
import { resolve3DLeftIslandState, resolve3DStationFocusView } from '../models/scene3dWorkspaceState.js'
import { fetchCollabSurveys } from '../../auth/api/errorReportsApi.js'
import { getTimePeriodHourRange } from '../../service/models/serviceHourlyCurve.js'

// 地图和协同台都可能先写入快照；由根组件持有同一个 shallowRef。
export function createServiceMapContext() {
  return {
    mapLoaded: false,
    stationsLoaded: false,
    loading: false,
    error: '',
    counts: { total: 0, available: 0, unavailable: 0, review: 0, insideBoundary: 0, outsideBoundary: 0 },
    stations: [],
    selectedStation: null,
    stationVoronoiAnalysis: null,
    stationRoadAnnotations: null,
    serviceMapMode: 'partition',
    roadLayerVisible: false,
    serviceGridMetric: 'sat',
    selectedServiceGridId: '',
    voronoiBasis: 'travel_time',
    capabilityVoronoiAvailable: false,
    voronoiMeta: null,
    visibleServiceStatusKeys: ['available', 'unavailable', 'review'],
    basemapStyle: 'whitesmoke',
    is3DMode: false,
  }
}

export function useMap3DAndView({
  activeTab, selectTab, activeRegionId, regionEpoch, authUser, opsActive, opsShell,
  dayType, timePeriod, analysisHour, defaults, activeMeasureTool,
  demandMapRef, serviceMapContext, gridPanelContext, demandTwoStepAccess = null,
  siteWorkspace: { siteDrawerOpen, siteInspectedImpact, siteShowRightDrawer, siteLayerState, runAtlasBufferScan, handleJumpToSitingWithParams },
}) {
  // 服务监控专用：点击「刷新」按钮递增的序号，供后续 S1–S4 面板监听重算或重载数据
  const serviceRefreshCount = ref(0)
  // 服务监控专用：「刷新」按钮的短暂视觉反馈状态与对应定时器句柄
  const serviceRefreshing = ref(false)
  let serviceRefreshTimer = null
  // 右侧「分析设置」按钮的开关状态（true 表示已开启，false 表示关闭）
  const settingsOpen = ref(false)

  const selectedGrid = ref(null)
  const demandGridOrigin = ref(null)

  const demandGridDrawerRef = ref(null)
  const demandCurveRef = ref(null)
  const serviceCurveRef = ref(null)

  // 仅用户在服务分析中选站后补读踏勘档案，不为此启动协同台或订阅事件。
  const selectedStationSurvey = shallowRef(null)
  watch([() => serviceMapContext.value.selectedStation?.id, activeTab, regionEpoch, authUser], async (
    [id, tab, , user], _, onCleanup,
  ) => {
    selectedStationSurvey.value = null
    if (!user || tab !== 'monitoring' || !id) return
    const station = serviceMapContext.value.selectedStation
    if (station.stationSurvey) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const { getStationLatestSurvey } = await import('../../service/composables/useMobileCollabState.js')
      if (controller.signal.aborted) return
      const result = await fetchCollabSurveys({ limit: 100, offset: 0, signal: controller.signal })
      if (!controller.signal.aborted) selectedStationSurvey.value = getStationLatestSurvey(station, result?.items)
    } catch (err) {
      if (!controller.signal.aborted && err?.status !== 404) console.warn('[ChargeLink] 踏勘档案读取失败', err)
    }
  })

  // 清除服务监控地图当前选中的站点（切回全区情景汇总）
  function clearServiceStation() {
    demandMapRef.value?.clearServiceStation?.()
  }

  // 点击非研究范围地图区域时，收起右侧详情抽屉（含左缘调宽手柄）
  function handleClickOutsideStudyArea() {
    if (activeTab.value === 'sites') {
      siteDrawerOpen.value = false
      siteInspectedImpact.value = null
      return
    }
    if (activeTab.value === 'monitoring') {
      clearServiceStation()
      return
    }
    selectGrid(null)
  }

  // 点击「监控告警」中的站点项：在服务监控地图中选中高亮并飞至该站点，同时同步左上角「情景实况」
  function handleFocusServiceStation(station) {
    demandMapRef.value?.focusServiceStation?.(station)
  }

  // 点击「监控告警」中的拥堵路段项：独立开启道路耗时图层并飞往对应瓶颈路段，不切走主视图
  function handleFocusServiceRoad(roadSummary) {
    demandMapRef.value?.setRoadLayerVisible?.(true)
    demandMapRef.value?.focusRoad?.(roadSummary)
  }

  // 左侧悬浮岛「图层视图」联动控制地图模式、道路叠加图层、网格保障指标、站点显隐、底图与 3D 建筑
  function handleChangeServiceMapMode(modeKey) {
    demandMapRef.value?.setServiceMapMode?.(modeKey)
  }

  function handleToggleServiceRoadLayer(forceValue) {
    if (typeof forceValue === 'boolean') {
      demandMapRef.value?.setRoadLayerVisible?.(forceValue)
    } else {
      demandMapRef.value?.toggleRoadLayerVisibility?.()
    }
  }

  function handleChangeServiceGridMetric(metricKey) {
    demandMapRef.value?.setServiceGridMetric?.(metricKey)
  }

  function handleSelectServiceGrid(gridId) {
    demandMapRef.value?.selectServiceGrid?.(gridId)
    if (!gridId) demandMapRef.value?.highlightServiceStation?.('')
  }

  function handleHoverServiceStation(stationOrId) {
    demandMapRef.value?.highlightServiceStation?.(stationOrId)
  }

  function handleFilterServiceGauge(payload) {
    demandMapRef.value?.setServiceGaugeFilter?.(payload?.stationIds ?? null)
  }

  function handleChangeVoronoiBasis(basisKey) {
    demandMapRef.value?.setVoronoiBasis?.(basisKey)
  }

  function handleToggleServiceStatusVisibility(statusKey) {
    demandMapRef.value?.toggleServiceStatusVisibility?.(statusKey)
  }

  function handleSelectServiceBasemap(styleId) {
    demandMapRef.value?.selectBasemapStyle?.(styleId)
  }

  function handleToggleService3D() {
    demandMapRef.value?.toggle3DMode?.()
  }

  // 需求分析 Atlas 左侧悬浮岛与右侧网格抽屉事件回调
  function handleSelectSearchSuggestion(item) {
    demandMapRef.value?.handleSelectSearchSuggestion?.(item)
  }

  function handleChangeHexSide(nextSide) {
    demandMapRef.value?.setHexSideLength?.(nextSide)
  }

  function handleToggleBoundary() {
    demandMapRef.value?.toggleBoundaryVisibility?.()
  }

  function handleToggleHexGrid() {
    demandMapRef.value?.toggleHexGridVisibility?.()
  }

  function handleToggleStations() {
    demandMapRef.value?.toggleStationsVisibility?.()
  }

  function handleTogglePoiAll() {
    demandMapRef.value?.togglePoiVisibility?.()
  }

  function handleTogglePoiCategory(categoryId) {
    demandMapRef.value?.togglePoiCategory?.(categoryId)
  }

  function handleCloseDemandDrawer() {
    demand3DDrawerOpen.value = false
    selectGrid(null)
  }

  // 3D 模式设计与右侧抽屉联动：进入 3D 界面默认打开右侧 3D 设计侧边栏
  const map3DConfig = ref(createDefault3DConfig())
  const current3DPitch = ref(56)
  const demand3DDrawerOpen = ref(false)

  // CL-RFC-19 & CL-RFC-24/27：统一双通道 E2SFCA 供需诊断真源（未就绪或非基准尺度自动降级格内快照）与 2D/3D 状态机
  const baselineDemandGapSummary = computed(() => summarizeDemandServiceGaps(
    gridPanelContext.value?.demandSnapshot,
    { twoStepAccessResult: demandTwoStepAccess?.value || null },
  ))
  const whatIfParams = ref({ ...DEFAULT_WHAT_IF_PARAMS })
  const whatIfActive = computed(() => activeTab.value === 'demand' && isWhatIfActive(whatIfParams.value))
  const whatIfComparison = computed(() => {
    if (!whatIfActive.value) return null
    const baselineSnapshot = gridPanelContext.value?.demandSnapshot || null
    if (!baselineSnapshot) return null
    const accessBundle = demandTwoStepAccess?.value || null
    return compareWhatIfAgainstBaseline({
      baselineSnapshot,
      baselineGapSummary: baselineDemandGapSummary.value,
      baselineTwoStepAccess: accessBundle?.twoStepAccess || null,
      whatIfParams: whatIfParams.value,
      stations: accessBundle?.stations || serviceMapContext.value?.stations || [],
      stationMinutesByGrid: accessBundle?.stationMinutesByGrid || null,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      reliabilityById: accessBundle?.reliabilityById || null,
      trafficFactor: accessBundle?.trafficFactor ?? 1,
      isBaselineScale: gridPanelContext.value?.isBaselineScale !== false,
    })
  })
  // What-If 推演结果仅用于需求页地图与左岛/右抽屉对照，绝不回写全局 siteDemand / 服务页 / 选址页基线
  const demandGapSummary = computed(() => whatIfComparison.value?.whatIfGapSummary || baselineDemandGapSummary.value)
  const demandWhatIfDegradedIds = computed(() => whatIfComparison.value?.degradedGridIds || [])
  const demandMapMetric = ref('index')
  const demandCurtainOpen = ref(false)
  const demandActiveGapTier = ref('')

  function handleChangeDemandMapMetric(nextMetric) {
    demandMapMetric.value = nextMetric === 'gap' || nextMetric === 'charge_mix' ? nextMetric : 'index'
  }

  function handleUpdateWhatIfParams(patch) {
    whatIfParams.value = normalizeWhatIfParams({
      ...whatIfParams.value,
      ...(patch && typeof patch === 'object' ? patch : {}),
    })
    if (isWhatIfActive(whatIfParams.value) && demandMapMetric.value === 'index') {
      demandMapMetric.value = 'gap'
    }
  }

  function handleResetWhatIfParams() {
    whatIfParams.value = { ...DEFAULT_WHAT_IF_PARAMS }
  }

  // 切研究区时自动清零 What-If 推演沙盘，防止跨区串参
  watch([activeRegionId, regionEpoch], () => {
    whatIfParams.value = { ...DEFAULT_WHAT_IF_PARAMS }
  })
  const scene3DContext = shallowRef(null)
  const is3DStationFocusView = ref(false)
  const userPinnedLeftInStation = ref(false)
  const last3DFocusedStationId = ref('')
  const leftIslandAutoCollapsed = ref(false)

  function reset3DStationWorkbenchState() {
    scene3DContext.value = null
    is3DStationFocusView.value = false
    userPinnedLeftInStation.value = false
    last3DFocusedStationId.value = ''
    leftIslandAutoCollapsed.value = false
  }

  function sync3DLeftIslandState(focusedStationId = '') {
    const next = resolve3DLeftIslandState({
      is3DMode: Boolean(serviceMapContext.value?.is3DMode),
      isStationFocusView: is3DStationFocusView.value,
      focusedStationId,
      prevStationId: last3DFocusedStationId.value,
      userPinnedLeftInStation: userPinnedLeftInStation.value,
    })
    leftIslandAutoCollapsed.value = next.autoCollapsed
    userPinnedLeftInStation.value = next.nextPinned
    last3DFocusedStationId.value = next.nextStationId
  }

  function handleScene3DContextChange(ctx) {
    if (!ctx || activeTab.value === 'inbox') return
    scene3DContext.value = ctx
    const focusedStation = ctx.focusedStation || null
    const nextFocus = resolve3DStationFocusView({
      is3DMode: Boolean(serviceMapContext.value?.is3DMode) && Boolean(ctx.active),
      zoom: ctx.zoom,
      hasFocusedStation: Boolean(focusedStation),
      prevFocusView: is3DStationFocusView.value,
    })
    is3DStationFocusView.value = nextFocus
    sync3DLeftIslandState(focusedStation?.stationId || '')
    if (nextFocus && focusedStation && !demand3DDrawerOpen.value) {
      demand3DDrawerOpen.value = true
    }
  }

  function handleExpand3DLeftIsland() {
    if (is3DStationFocusView.value) {
      userPinnedLeftInStation.value = true
      leftIslandAutoCollapsed.value = false
    }
  }

  function handleToggleDemandCurtain(nextOpen) {
    if (serviceMapContext.value?.is3DMode) {
      demandCurtainOpen.value = false
      return
    }
    const target = typeof nextOpen === 'boolean' ? nextOpen : !demandCurtainOpen.value
    demandCurtainOpen.value = target
    if (target) {
      demandMapRef.value?.setDemandGridPoiCategory?.('')
    }
  }

  function findGridSummaryById(gridId) {
    const features = gridPanelContext.value?.rawHexGridWgs84?.features
    if (!gridId || !Array.isArray(features)) return null
    const hit = features.find(f => String(f?.properties?.gridId || '') === String(gridId))
    if (!hit?.properties) return null
    const p = hit.properties
    return {
      gridId: String(p.gridId),
      sideLengthM: typeof p.sideLengthM === 'number' ? p.sideLengthM : null,
      areaKm2: typeof p.areaKm2 === 'number' ? p.areaKm2 : null,
      centerLng: typeof p.centerLng === 'number' ? p.centerLng : null,
      centerLat: typeof p.centerLat === 'number' ? p.centerLat : null,
    }
  }

  function handleSelectGapTier(tierId) {
    const normalized = String(tierId || '')
    if (!normalized || demandActiveGapTier.value === normalized) {
      demandActiveGapTier.value = ''
      return
    }
    demandActiveGapTier.value = normalized
    if (demandMapMetric.value === 'index') {
      demandMapMetric.value = 'gap'
    }
    if (!selectedGrid.value) {
      const tier = demandGapSummary.value.tiers.find(t => t.id === normalized)
      const firstSummary = tier?.firstGridId ? findGridSummaryById(tier.firstGridId) : null
      if (firstSummary) void handleFocusGrid(firstSummary)
    }
  }

  function handle3DSeekQueueTime(hour, minuteOfHour) {
    demandMapRef.value?.seek3DQueueTime?.(hour, minuteOfHour)
  }

  function handle3DToggleQueuePlayback() {
    demandMapRef.value?.toggle3DQueuePlayback?.()
  }

  function handle3DToggleTrafficPaused() {
    demandMapRef.value?.toggle3DTrafficPaused?.()
  }

  function handle3DSetTopView() {
    demandMapRef.value?.set3DTopView?.()
  }

  function handle3DReturnToDistrict() {
    demandMapRef.value?.return3DToDistrict?.()
  }

  function handle3DCloseStationDetail() {
    demandMapRef.value?.close3DStationDetail?.()
  }

  function handle3DSelectBay(stationId, bayNumber) {
    demandMapRef.value?.select3DBay?.(stationId, bayNumber)
  }

  const show3DQueueBottomBar = computed(() => (
    Boolean(serviceMapContext.value?.is3DMode)
    && activeTab.value !== 'inbox'
    && (activeRegionId?.value || 'weidu') === 'weidu'
    && Boolean(scene3DContext.value?.simulationActive)
  ))

  // 2D ⇄ 3D 互斥守卫：进 3D 关闭 2D 卷帘（保留 selectedGrid / demandActiveGapTier 供退回 2D 恢复）
  watch(
    () => Boolean(serviceMapContext.value?.is3DMode),
    (in3D) => {
      demand3DDrawerOpen.value = in3D
      if (in3D) {
        demandCurtainOpen.value = false
      } else {
        reset3DStationWorkbenchState()
      }
    },
  )

  // 切研究区或切主导航自动重置临时状态并清理临时 POI 高亮（含 What-If 推演沙盘，防止切回需求页后隐身生效）
  watch([activeTab, regionEpoch], () => {
    demandCurtainOpen.value = false
    demandActiveGapTier.value = ''
    demandMapMetric.value = 'index'
    whatIfParams.value = { ...DEFAULT_WHAT_IF_PARAMS }
    reset3DStationWorkbenchState()
    demandMapRef.value?.setDemandGridPoiCategory?.('')
  })

  const showDemandRightDrawer = computed(() => (
    Boolean(selectedGrid.value) || (Boolean(serviceMapContext.value?.is3DMode) && demand3DDrawerOpen.value)
  ))

  const showStandalone3DDesignDrawer = computed(() => {
    if (activeTab.value === 'demand' || activeTab.value === 'inbox') return false
    if (!serviceMapContext.value?.is3DMode || !demand3DDrawerOpen.value) return false
    if (activeTab.value === 'sites' && siteShowRightDrawer.value && !is3DStationFocusView.value) return false
    return true
  })

  function handleUpdate3DConfig(patch) {
    const prev = map3DConfig.value
    map3DConfig.value = {
      ...prev,
      ...patch,
      modelLayers: patch?.modelLayers
        ? { ...(prev.modelLayers || {}), ...patch.modelLayers }
        : prev.modelLayers,
    }
  }

  function handleUpdate3DPitch(pitchVal) {
    current3DPitch.value = Math.max(20, Math.min(72, Number(pitchVal) || 56))
    demandMapRef.value?.set3DPitch?.(current3DPitch.value)
  }

  function handleApply3DCameraPreset(preset) {
    demandMapRef.value?.apply3DCameraPreset?.(preset)
  }

  function handleReset3DConfig() {
    map3DConfig.value = createDefault3DConfig()
    current3DPitch.value = 56
    demandMapRef.value?.set3DPitch?.(56)
  }

  function handleOpenFull24hGridView() {
    demandCurveRef.value?.openExpandedGridView?.()
  }

  // 右侧单站详情抽屉点击「展开完整分析 ↗」：弹出底部 24h 单站对比面板
  function handleOpenFull24hStationView() {
    serviceCurveRef.value?.openExpandedStationView?.()
  }

  function stopServiceRefresh() {
    if (serviceRefreshTimer !== null) window.clearTimeout(serviceRefreshTimer)
    serviceRefreshTimer = null
    serviceRefreshing.value = false
  }
  watch([regionEpoch, authUser], stopServiceRefresh, { flush: 'sync' })
  onScopeDispose(stopServiceRefresh)

  // 触发服务监控或站点回传刷新：按当前模块执行同步，并附带短暂视觉反馈与安全定时器清理
  function refreshServiceView() {
    if (activeTab.value === 'inbox') {
      opsShell.value?.syncNow()
    } else {
      serviceRefreshCount.value += 1
    }
    stopServiceRefresh()
    serviceRefreshing.value = true
    serviceRefreshTimer = window.setTimeout(stopServiceRefresh, 450)
  }

  // 接收服务监控地图上报的站点供给统计与选中站点详情
  function handleServiceMapContext(nextContext) {
    if (!nextContext) return
    const prev = serviceMapContext.value
    const incomingEmpty = (!nextContext.stationsLoaded || opsActive.value)
      && (!Array.isArray(nextContext.stations) || nextContext.stations.length === 0)
    const hasSyncedStations = prev.stationsLoaded && Array.isArray(prev.stations) && prev.stations.length > 0
    if (incomingEmpty && hasSyncedStations) {
      // 主地图尚未拉完前保留已同步的真实站点和边界，避免回写把协同台清成 0 站
      serviceMapContext.value = {
        ...nextContext,
        stationsLoaded: prev.stationsLoaded,
        loading: false,
        counts: prev.counts,
        stations: prev.stations,
        boundaryGeojson: nextContext.boundaryGeojson || prev.boundaryGeojson || null,
      }
    } else {
      serviceMapContext.value = nextContext
    }
    if (nextContext.siteLayerState) {
      siteLayerState.value = nextContext.siteLayerState
    }
  }

  // 切换「分析设置」开关状态（响应子组件 toggle-settings 事件）
  function toggleSettings() {
    settingsOpen.value = !settingsOpen.value
  }

  // 【步骤 A：统一收口网格选中态】更新当前选中的六边形网格
  // 1. 触发来源：地图点击、搜索联想选中、Top 5 定位、取消按钮或改网格边长清理
  // 2. 执行效果：写入 selectedGrid 后，Vue 自动把新的 :selected-grid 同步给 DemandMapCard（高亮）与 DemandLeftIsland / DemandGridDrawer
  function selectGrid(gridInfo) {
    if (demandGridOrigin.value !== gridInfo) demandGridOrigin.value = null
    selectedGrid.value = gridInfo || null
  }

  function openDemandGridAnalysis(target) {
    const nextTab = typeof target === 'string' ? target : target?.tab
    const grid = selectedGrid.value
    if (!Number.isFinite(grid?.centerLng) || !Number.isFinite(grid?.centerLat)) return
    if (nextTab !== 'monitoring' && nextTab !== 'sites') return

    demandGridOrigin.value = grid
    if (nextTab === 'sites' && typeof handleJumpToSitingWithParams === 'function') {
      const gridBalance = demandGapSummary.value?.byGridId instanceof Map
        ? demandGapSummary.value.byGridId.get(grid.gridId)
        : null
      const recommendedChannel = (typeof target === 'object' && target?.recommendedChannel)
        || gridBalance?.recommendedStationType
        || ''
      handleJumpToSitingWithParams({
        focusGridId: (typeof target === 'object' && target?.focusGridId) || grid.gridId,
        coordinates: [grid.centerLng, grid.centerLat],
        recommendedChannel,
        dayType: (typeof target === 'object' && target?.dayType) || dayType.value,
        timePeriod: (typeof target === 'object' && target?.timePeriod) || timePeriod.value,
      })
      return
    }

    selectTab(nextTab)
    if (nextTab === 'monitoring') {
      demandMapRef.value?.setServiceMapMode?.('grid_coverage')
      if (grid?.gridId) demandMapRef.value?.selectServiceGrid?.(grid.gridId)
    }
  }

  function returnToDemandGrid() {
    const grid = demandGridOrigin.value
    if (!grid) return
    selectTab('demand')
    demandMapRef.value?.focusGrid(grid)
  }

  // 从服务监控跳转新增选址时先清掉此前残留的需求网格来源条，避免跨源串上下文
  function handleJumpServiceToSiting(params) {
    demandGridOrigin.value = null
    handleJumpToSitingWithParams?.(params)
  }

  function scanAroundDemandGrid() {
    const grid = demandGridOrigin.value
    if (activeTab.value !== 'sites' || !grid) return
    void runAtlasBufferScan({ lng: grid.centerLng, lat: grid.centerLat })
  }

  // 【步骤 B：接收空间计算结果】响应 DemandMapCard 的 panel-context-change 事件，把打包好的上下文存入 gridPanelContext 供左侧 DemandLeftIsland 渲染
  function handlePanelContextChange(nextContext) {
    gridPanelContext.value = nextContext || {}
  }

  // 【步骤 C1：左侧电站「定位」→ 地图飞行】调用 DemandMapCard 暴露的 focusStation，把视角飞到指定充电站坐标
  function handleFocusStation(station) {
    demandMapRef.value?.focusStation(station)
  }

  function handleHoverStation(station) {
    demandMapRef.value?.highlightDemandStation(station)
  }

  function handleSelectGridPoiCategory(categoryId) {
    demandMapRef.value?.setDemandGridPoiCategory(categoryId)
  }

  // 热点定位恢复网格显示，选中后打开格内信息页。
  async function handleFocusGrid(gridSummary) {
    demandMapRef.value?.focusGrid(gridSummary, { showGrid: true })
    await nextTick()
    demandGridDrawerRef.value?.openGridDetails()
  }

  // 【步骤 C3：左侧错误「重试」→ 重拉 POI】调用 DemandMapCard 暴露的 retryPois 重新请求 /api/pois
  function handleRetryPois() {
    demandMapRef.value?.retryPois()
  }

  // 【步骤 C4：左侧错误「重试」→ 重拉充电站】调用 DemandMapCard 暴露的 retryStations 重新请求 /api/stations
  function handleRetryStations() {
    demandMapRef.value?.retryStations()
  }

  // 处理「导出分析」点击事件（当前阶段仅输出选中上下文到控制台用于调试验证）
  function exportAnalysis() {
    // 待后续接入真实网格需求计算结果后，再在这里替换成导出 JSON/CSV 文件逻辑
    console.info('[ChargeLink] 导出分析占位触发', {
      activeTab: activeTab.value,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
      selectedGridId: selectedGrid.value?.gridId || null,
    })
  }

  // 处理需求页「重置」点击事件：留在当前页签恢复默认日型/时段、网格边长、POI 筛选、选中网格与测量结果
  function resetFilters() {
    // 恢复默认日型与时段（不强行切走当前需求页签）
    dayType.value = defaults.dayType
    timePeriod.value = defaults.timePeriod
    analysisHour.value = getTimePeriodHourRange(defaults.timePeriod).defaultHour
    // 关闭设置按钮的激活态
    settingsOpen.value = false
    // 同步清空地图选中的网格高亮、POI 勾选筛选、边长与测量标注
    selectGrid(null)
    demandActiveGapTier.value = ''
    demandMapMetric.value = 'index'
    whatIfParams.value = { ...DEFAULT_WHAT_IF_PARAMS }
    activeMeasureTool.value = ''
    demandMapRef.value?.clearMeasurements?.()
    demandMapRef.value?.resetDemandFilters?.()
  }

  // 从网格保障抽屉点击某座可达站 → 切回单站服务区并聚焦该站
  function handleJumpServiceGridToStation(item) {
    const station = item?.station
      || serviceMapContext.value?.stations?.find(st => String(st.id) === String(item?.stationId || ''))
      || null
    demandMapRef.value?.selectServiceGrid?.('')
    demandMapRef.value?.setServiceMapMode?.('partition')
    if (station) demandMapRef.value?.focusServiceStation?.(station)
  }

  function handleJumpServiceGridToDemand(detail) {
    if (!detail?.gridId) return
    const summary = findGridSummaryById(detail.gridId) || {
      gridId: detail.gridId,
      centerLng: detail.centerLng,
      centerLat: detail.centerLat,
    }
    demandMapRef.value?.selectServiceGrid?.('')
    selectTab('demand')
    nextTick(() => {
      demandMapRef.value?.focusGrid?.(summary, { showGrid: true })
    })
  }

  function handleJumpServiceGridToSiting(detail) {
    if (!detail?.gridId) return
    demandMapRef.value?.selectServiceGrid?.('')
    demandGridOrigin.value = null
    handleJumpToSitingWithParams?.({
      focusGridId: detail.gridId,
      coordinates: (typeof detail.centerLng === 'number' && typeof detail.centerLat === 'number')
        ? [detail.centerLng, detail.centerLat]
        : null,
      dayType: dayType.value,
      timePeriod: timePeriod.value,
    })
  }

  const workbench = {
    demandGapSummary,
    demandMapMetric,
    demandCurtainOpen,
    demandActiveGapTier,
    whatIfParams,
    whatIfActive,
    whatIfComparison,
    demandWhatIfDegradedIds,
    scene3DContext,
    is3DStationFocusView,
    leftIslandAutoCollapsed,
    show3DQueueBottomBar,
    handleScene3DContextChange,
    handleChangeDemandMapMetric,
    handleUpdateWhatIfParams,
    handleResetWhatIfParams,
    handleToggleDemandCurtain,
    handleSelectGapTier,
    handleExpand3DLeftIsland,
    handle3DSeekQueueTime,
    handle3DToggleQueuePlayback,
    handle3DToggleTrafficPaused,
    handle3DSetTopView,
    handle3DReturnToDistrict,
    handle3DCloseStationDetail,
    handle3DSelectBay,
    handleJumpServiceToSiting,
    handleJumpServiceGridToStation,
    handleJumpServiceGridToDemand,
    handleJumpServiceGridToSiting,
  }

  return {
    workbench,
    serviceRefreshCount, serviceRefreshing, settingsOpen, selectedGrid, demandGridOrigin,
    demandGridDrawerRef, demandCurveRef, serviceCurveRef, selectedStationSurvey, clearServiceStation,
    handleClickOutsideStudyArea, handleFocusServiceStation, handleFocusServiceRoad,
    handleChangeServiceMapMode, handleToggleServiceRoadLayer, handleChangeServiceGridMetric, handleSelectServiceGrid,
    handleHoverServiceStation, handleFilterServiceGauge,
    handleChangeVoronoiBasis, handleToggleServiceStatusVisibility,
    handleSelectServiceBasemap, handleToggleService3D, handleSelectSearchSuggestion,
    handleChangeHexSide, handleToggleBoundary, handleToggleHexGrid, handleToggleStations,
    handleTogglePoiAll, handleTogglePoiCategory, handleCloseDemandDrawer, map3DConfig, current3DPitch,
    demand3DDrawerOpen, showDemandRightDrawer, showStandalone3DDesignDrawer, handleUpdate3DConfig,
    handleUpdate3DPitch, handleApply3DCameraPreset, handleReset3DConfig, handleOpenFull24hGridView,
    handleOpenFull24hStationView, refreshServiceView, handleServiceMapContext, toggleSettings,
    selectGrid, openDemandGridAnalysis, returnToDemandGrid, scanAroundDemandGrid,
    handlePanelContextChange, handleFocusStation, handleHoverStation, handleSelectGridPoiCategory,
    handleFocusGrid, handleRetryPois, handleRetryStations,
    exportAnalysis, resetFilters,
  }
}
