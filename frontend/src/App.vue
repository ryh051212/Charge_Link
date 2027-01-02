<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, provide, proxyRefs, ref, shallowRef, watch } from 'vue'
import { createAsyncPanel, createAsyncPanelOptions } from './shared/layout/asyncPanel.js'
import { useAppAuthSession } from './features/auth/composables/useAppAuthSession.js'
import { createServiceMapContext, useMap3DAndView } from './features/map/composables/useMap3DAndView.js'
import { useMainMapCollabSync } from './features/map/composables/useMainMapCollabSync.js'
import { useLiveTraffic } from './features/service/composables/useLiveTraffic.js'
import { useSiteWorkspace } from './features/sites/composables/useSiteWorkspace.js'
import { useAllPeriodBaseline } from './features/sites/composables/useAllPeriodBaseline.js'
import { clearAllPeriodBaselineCache, clearStationTravelCache } from './features/sites/api/sitingApi.js'
import { useStationReliability } from './features/inbox/composables/useStationReliability.js'
import { fetchRegions, fetchWeiduBoundary, fetchWeiduStations } from './features/map/api/mapData.js'
import { summarizeServiceStations } from './features/service/models/serviceMap.js'
import { useServiceStationLoads } from './features/service/composables/useServiceStationLoads.js'
import { useDemandTwoStepAccess } from './features/map/composables/useDemandTwoStepAccess.js'
import { DEFAULT_TRAVEL_TIME_MIN, SERVICE_DATA_SCOPE } from './features/service/models/serviceNav.js'
import { getTimePeriodHourRange, hourToTimePeriod } from './features/service/models/serviceHourlyCurve.js'
import { DISTRICT_ALL_ZONE_ID } from './features/sites/models/siteSelection.js'
import SiteLeftToolRail from './features/sites/components/SiteLeftToolRail.vue'
import LoginView from './features/auth/components/LoginView.vue'

const TopNavBar = createAsyncPanel(() => import('./shared/layout/TopNavBar.vue'), { title: '顶部导航栏', variant: 'overlay' })
const DemandMapCard = createAsyncPanel(() => import('./features/map/components/DemandMapCard.vue'), { title: '地图分析画布', variant: 'overlay' })
const SiteWorkspaceOverlays = createAsyncPanel(() => import('./features/sites/components/SiteWorkspaceOverlays.vue'), { title: '新增选址面板', variant: 'island' })
const AiAssistantPanel = createAsyncPanel(() => import('./features/ai/components/AiAssistantPanel.vue'), { title: 'AI 助手面板', variant: 'overlay' })
const opsCollabStateFactory = shallowRef(null)
const OpsCollabShell = createAsyncPanel(async () => {
  const [shellMod, collabMod] = await Promise.all([
    import('./features/inbox/components/OpsCollabShell.vue'),
    import('./features/service/composables/useMobileCollabState.js'),
  ])
  opsCollabStateFactory.value = collabMod.useMobileCollabState
  return shellMod.default
}, { title: '运维协同台', variant: 'overlay' })
const DemandGridDrawer = createAsyncPanel(() => import('./features/map/components/DemandGridDrawer.vue'), { title: '需求网格详情抽屉', variant: 'overlay' })
const HourlyDemandCurveCard = createAsyncPanel(() => import('./features/map/components/HourlyDemandCurveCard.vue'), { title: '24 小时需求曲线卡', variant: 'overlay' })
const ServiceHourlyCurveCard = createAsyncPanel(() => import('./features/service/components/ServiceHourlyCurveCard.vue'), { title: '24 小时服务曲线卡', variant: 'overlay' })
const RegionCompareModal = createAsyncPanel(() => import('./features/map/components/RegionCompareModal.vue'), { title: '跨地区对比弹窗', variant: 'overlay' })
const SitePlansModal = createAsyncPanel(() => import('./features/sites/components/SitePlansModal.vue'), { title: '方案库与导入弹窗', variant: 'overlay' })
const ServiceStationDrawer = createAsyncPanel(() => import('./features/service/components/ServiceStationDrawer.vue'), { title: '服务站详情抽屉', variant: 'overlay' })
const ServiceGridCoverageDrawer = createAsyncPanel(() => import('./features/service/components/ServiceGridCoverageDrawer.vue'), { title: '网格保障详情抽屉', variant: 'overlay' })
const Queue3DBottomBar = defineAsyncComponent(createAsyncPanelOptions(() => import('./features/map/components/Queue3DBottomBar.vue'), { title: '3D 排队推演条', variant: 'overlay' }))

const pagePreloads = []
function definePage(tab, load, title) {
  const makeAsync = () => createAsyncPanel(load, {
    title,
    variant: 'island',
    onRetry: () => { page.value = makeAsync() },
  })
  const page = shallowRef(makeAsync())
  pagePreloads.push(async () => {
    const module = await load()
    // 已打开时保留原实例，其他页面下次进入时可以直接同步渲染。
    if (activeTab.value !== tab) page.value = module.default
  })
  return page
}
const DemandLeftIsland = definePage('demand', () => import('./features/map/components/DemandLeftIsland.vue'), '需求分析侧栏')
const ServiceLeftIsland = definePage('monitoring', () => import('./features/service/components/ServiceLeftIsland.vue'), '服务分析侧栏')
const NAV_TABS = [
  { key: 'sites', label: '新增选址', hash: '#/planning/sites', role: 'decision' },
  { key: 'demand', label: '需求分析', hash: '#/planning/overview', role: 'diagnostic' },
  { key: 'monitoring', label: '服务分析', hash: '#/monitoring/stations', role: 'diagnostic' },
]
const APP_ROUTES = [...NAV_TABS, { key: 'inbox', hash: '#/collab/inbox' }]
const DEFAULT_ROUTE_HASH = NAV_TABS[0].hash
const DAY_TYPE_OPTIONS = [{ value: 'weekday', label: '工作日' }, { value: 'weekend', label: '周末' }]
const TIME_OPTIONS = [
  { value: 'early_morning', label: '凌晨' },
  { value: 'morning', label: '上午' },
  { value: 'afternoon', label: '下午' },
  { value: 'night', label: '夜间' },
]

const DEFAULT_STATE = { tab: 'sites', dayType: 'weekday', timePeriod: 'morning' }
const THEME_STORAGE_KEY = 'chargelink_theme'
function readInitialTheme() {
  try { return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light' } catch { return 'light' }
}
const uiTheme = ref(readInitialTheme())
const isDarkTheme = computed(() => uiTheme.value === 'dark')
watch(uiTheme, (nextTheme) => {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = nextTheme
  try { window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme) } catch {}
}, { immediate: true })
function toggleTheme() { uiTheme.value = uiTheme.value === 'dark' ? 'light' : 'dark' }

const activeMeasureTool = ref('')
const measureCount = ref(0)
const handleSelectMeasureTool = toolId => { activeMeasureTool.value = toolId || '' }
const handleClearMeasurements = () => demandMapRef.value?.clearMeasurements?.()
function handleMeasureStateChange(payload) {
  if (typeof payload?.activeTool === 'string') activeMeasureTool.value = payload.activeTool
  if (Number.isFinite(payload?.count)) measureCount.value = payload.count
}

const activeTab = ref(DEFAULT_STATE.tab)
const dayType = ref(DEFAULT_STATE.dayType)
const timePeriod = ref(DEFAULT_STATE.timePeriod)
const analysisHour = ref(getTimePeriodHourRange(DEFAULT_STATE.timePeriod).defaultHour)
const demandMapRef = ref(null)
const sseConnected = ref(false)
const aiPanelOpen = ref(false)
const hasOpenedAiPanel = ref(false)
watch(aiPanelOpen, (isOpen) => {
  if (isOpen) hasOpenedAiPanel.value = true
})
const availableRegions = ref([])
const activeRegionId = ref('weidu')
const regionCompareOpen = ref(false)
const regionRevision = ref(0)
const regionEpoch = ref(0)
const regionRefreshError = ref('')
const gridPanelContext = shallowRef({})
const serviceMapContext = shallowRef(createServiceMapContext())

const clearTravelCaches = () => { clearStationTravelCache(); clearAllPeriodBaselineCache() }
const currentRouteHash = computed(() => APP_ROUTES.find(tab => tab.key === activeTab.value)?.hash ?? DEFAULT_ROUTE_HASH)
const { authState, authUser, authNotice, loggingOut, verifySessionOnBoot, handleLoginSuccess, handleLogout, selectTab } = useAppAuthSession({
  appRoutes: APP_ROUTES, defaultRouteHash: DEFAULT_ROUTE_HASH, activeTab, currentRouteHash,
  onBeforeLogout() {
    aiPanelOpen.value = false; activeMeasureTool.value = ''; demandGridOrigin.value = null
    clearTravelCaches(); siteWorkspace.resetForLogout()
  },
})
// 登录后只预取模块。组件挂载、业务请求和监听仍由实际进入的页面负责。
watch(authState, (state, _, onCleanup) => {
  if (state !== 'authenticated' || navigator.connection?.saveData) return
  const preload = () => Promise.allSettled(pagePreloads.map(load => load()))
  if (window.requestIdleCallback) {
    const id = window.requestIdleCallback(preload, { timeout: 1500 })
    onCleanup(() => window.cancelIdleCallback(id))
  } else {
    const id = window.setTimeout(preload, 500)
    onCleanup(() => window.clearTimeout(id))
  }
}, { flush: 'post' })

function changeDayType(nextDayType) { dayType.value = nextDayType }
function changeTimePeriod(nextPeriod) {
  timePeriod.value = nextPeriod
  if (hourToTimePeriod(analysisHour.value) !== nextPeriod) analysisHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
}
function changeAnalysisHour(nextHour) {
  if (!Number.isFinite(nextHour)) return
  analysisHour.value = Math.max(0, Math.min(23, Math.floor(nextHour)))
  timePeriod.value = hourToTimePeriod(analysisHour.value)
}

async function handleRegionImported({ regionId, publishedOnly = false } = {}) {
  regionRefreshError.value = ''
  if (!await loadAvailableRegions()) {
    regionRefreshError.value = '地区已发布，但列表刷新失败。请重试切换或刷新页面。'
    return
  }
  if (publishedOnly) return
  if (regionId) handleSelectRegion(regionId)
  site.sitePlansModalOpen = false
}
const activeRegionMeta = computed(() => (
  availableRegions.value.find(item => item.id === activeRegionId.value) || null
))
const activeRegionEvTotal = computed(() => {
  const val = Number(activeRegionMeta.value?.ev_total_vehicles ?? activeRegionMeta.value?.evTotalVehicles)
  return Number.isFinite(val) && val > 0 ? val : null
})

let regionListSequence = 0
async function loadAvailableRegions() {
  const request = ++regionListSequence
  try {
    const payload = await fetchRegions()
    if (request !== regionListSequence || !Array.isArray(payload?.regions)) return false
    const previous = activeRegionMeta.value
    availableRegions.value = payload.regions
    if (previous && activeRegionMeta.value && previous.asset_version !== activeRegionMeta.value.asset_version) {
      handleSelectRegion(activeRegionId.value, true)
    }
    return true
  } catch (err) {
    console.warn('[ChargeLink] 加载城市片区注册表失败', err)
    return false
  }
}

function handleSelectRegion(nextRegionId, replaced = false) {
  const normalized = String(nextRegionId || '').trim()
  if (!normalized || (!replaced && normalized === activeRegionId.value)) return
  regionEpoch.value += 1
  if (replaced) regionRevision.value += 1
  clearTravelCaches()
  gridPanelContext.value = {}
  inboxStationsSyncController?.abort(); inboxStationsSyncController = null
  serviceMapContext.value = { ...serviceMapContext.value, stationsLoaded: false, stations: [], selectedStation: null }
  activeRegionId.value = normalized; selectedGrid.value = null; demandGridOrigin.value = null
  siteWorkspace.resetForRegionChange()
}

function handleExecuteAiActions(actions, region, epoch) {
  if (!Array.isArray(actions) || !aiPanelOpen.value || activeTab.value === 'inbox') return
  for (const act of actions) {
    if (region !== activeRegionId.value || epoch !== regionEpoch.value) return
    if (act?.region && act.region !== region && act.type !== 'switch_region') continue
    if (act?.type === 'fly_to' && typeof act.lng === 'number' && typeof act.lat === 'number') {
      const zoom = typeof act.zoom === 'number' ? act.zoom : 16
      demandMapRef.value?.flyToCoordinates?.({ lng: act.lng, lat: act.lat, zoom })
    } else if (act?.type === 'siting_plan' || act?.type === 'siting_optimize') {
      if (!Array.isArray(act.sites) || !act.sites.length) continue
      if (activeTab.value !== 'sites') selectTab('sites')
      const first = act.sites[0]
      if (typeof first?.lng === 'number' && typeof first?.lat === 'number') {
        demandMapRef.value?.flyToCoordinates?.({ lng: first.lng, lat: first.lat, zoom: 15 })
      }
    } else if (act?.type === 'switch_region' && typeof act.region_id === 'string' && act.region_id.trim()) {
      const target = act.region_id.trim()
      if (availableRegions.value.some(item => item.id === target)) handleSelectRegion(target)
    } else if (act?.type === 'open_plans') {
      if (activeTab.value !== 'sites') selectTab('sites')
      site.sitePlansModalOpen = true
    }
  }
}

const topNav = ref(null)
const opsShell = shallowRef(null)
const collabSyncedAt = ref('')
const pendingTicket = ref('')
const arrivalReport = shallowRef(null)
const opsActive = computed(() => activeTab.value === 'inbox' && Boolean(authUser.value))
const mapBridge = computed(() => opsActive.value ? opsShell.value : null)

// 弹窗和协同壳共享同一名单。失效后不允许迟到的模块加载再发起请求。
const profileRoster = shallowRef(null)
const currentRoster = computed(() => mapBridge.value?.roster ?? profileRoster.value)
let staffEpoch = 0
async function loadRoster() {
  if (opsActive.value) return mapBridge.value?.roster
  const epoch = staffEpoch
  const { useStaffRoster } = await import('./features/service/composables/useMobileCollabState.js')
  if (!authUser.value || epoch !== staffEpoch) return null
  profileRoster.value ??= useStaffRoster(roster.openStaffReview)
  return profileRoster.value
}
const roster = {
  get staffList() { return currentRoster.value?.staffList ?? [] },
  get pendingStaffCount() { return currentRoster.value?.pendingStaffCount ?? 0 },
  get activeOpsStaff() { return currentRoster.value?.activeOpsStaff ?? [] },
  get activeSurveyStaff() { return currentRoster.value?.activeSurveyStaff ?? [] },
  get staffLoading() { return currentRoster.value?.staffLoading ?? false },
  get staffError() { return currentRoster.value?.staffError ?? '' },
  get reviewingId() { return currentRoster.value?.reviewingId ?? '' },
  openStaffReview: () => topNav.value?.handleOpenProfileMore('staff'),
  async refresh() { return (await loadRoster())?.refresh() },
  async review(...args) { return (await loadRoster())?.review(...args) },
  clear() {
    staffEpoch++
    profileRoster.value?.clear()
    profileRoster.value = null
  },
}
provide('collabStaff', roster)

const { liveTrafficVisible, liveTrafficFactorInfo, liveTrafficFactor, liveTrafficSummary, currentRoadScenario, effectiveStationRoadAnnotations, toggleLiveTraffic } = useLiveTraffic({ authState, activeRegionId, regionRevision, serviceMapContext, dayType, timePeriod })

const networkStations = computed(() => serviceMapContext.value.stations || [])
const reliability = useStationReliability(networkStations, authUser, regionEpoch, collabSyncedAt)
provide('stationReliability', reliability)
const mainCollab = useMainMapCollabSync({ authUser, opsActive, regionEpoch, serviceMapContext, reliability, onOpenStaffReview: roster.openStaffReview })
const collabMapOverlayPayload = computed(() => mapBridge.value?.collabMapOverlayPayload ?? mainCollab.collabMapOverlayPayload.value)
const operationalImpact = computed(() => mapBridge.value?.operationalImpact ?? mainCollab.operationalImpact.value)
const allPeriodBaseline = useAllPeriodBaseline({ authState, activeRegionId, regionEpoch })
provide('allPeriodBaseline', allPeriodBaseline)
const stationLoads = useServiceStationLoads({
  authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
  networkStations, gridPanelContext, operationalImpact, reliability, liveTrafficFactor, allPeriodBaseline,
  selectedStationId: computed(() => serviceMapContext.value.selectedStation?.id || ''),
  evTotalVehicles: activeRegionEvTotal,
})
const demandTwoStepAccess = useDemandTwoStepAccess({
  authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
  networkStations, gridPanelContext, operationalImpact, reliability, liveTrafficFactor, allPeriodBaseline,
})
provide('demandTwoStepAccess', demandTwoStepAccess)

provide('openArrivalDecision', report => { arrivalReport.value = report })
watch([regionEpoch, authUser, activeTab], () => {
  arrivalReport.value = null
  if (!opsActive.value) pendingTicket.value = ''
})
watch([authUser, opsActive], roster.clear)

function handleLiveCollabEventFromTopBar(evt) {
  if (!authUser.value || !evt?.name) return
  if (evt.name.startsWith('fault.')) reliability.refresh()
  if (!opsActive.value && evt.name.startsWith('staff.')) {
    profileRoster.value?.applyStaff(evt.payload?.staff)
    return
  }
  opsShell.value?.handleLiveEvent(evt)
}

let inboxStationsSyncController = null
// 直达 #/collab/inbox 时，若主地图尚未回传真实站点，直接通过共用接口拉取 /api/stations 与边界并回写 serviceMapContext
async function ensureSharedStationsSynced() {
  if (serviceMapContext.value.stationsLoaded && serviceMapContext.value.stations.length > 0) return
  inboxStationsSyncController?.abort()
  const controller = new AbortController()
  inboxStationsSyncController = controller
  const request = { region: activeRegionId.value, signal: controller.signal }
  const requestedEpoch = regionEpoch.value
  try {
    const [stationsResult, boundaryResult] = await Promise.allSettled([
      fetchWeiduStations(request),
      serviceMapContext.value.boundaryGeojson || fetchWeiduBoundary(request),
    ])
    if (controller.signal.aborted || requestedEpoch !== regionEpoch.value) return
    if (stationsResult.status !== 'fulfilled') return

    const summary = summarizeServiceStations(stationsResult.value, timePeriod.value, {
      dayType: dayType.value,
      stationRoadAnnotations: serviceMapContext.value.stationRoadAnnotations,
    })
    const nextBoundary = boundaryResult.status === 'fulfilled'
      ? boundaryResult.value
      : serviceMapContext.value.boundaryGeojson

    serviceMapContext.value = {
      ...serviceMapContext.value,
      stationsLoaded: true, loading: false, error: '',
      counts: summary.counts, stations: summary.stations,
      boundaryGeojson: nextBoundary || null,
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.warn('[ChargeLink] 运维协同台同步真实站点失败', err)
    }
  } finally {
    if (inboxStationsSyncController === controller) inboxStationsSyncController = null
  }
}

watch([opsActive, arrivalReport, regionEpoch], ([active, report], _, onCleanup) => {
  if (active) aiPanelOpen.value = false
  if (!active && !report) return
  void ensureSharedStationsSynced()
  onCleanup(() => inboxStationsSyncController?.abort())
}, { immediate: true })

function openInboxReport(ticketCode) {
  pendingTicket.value = ticketCode
  selectTab('inbox')
}

const siteWorkspace = useSiteWorkspace({
  activeTab, authState, dayType, timePeriod, changeTimePeriod, selectTab,
  availableRegions, activeRegionId, activeRegionMeta, regionEpoch, regionRevision,
  handleSelectRegion, loadAvailableRegions, serviceMapContext, gridPanelContext, demandMapRef,
  liveTrafficVisible, liveTrafficFactor, liveTrafficFactorInfo, reliability, allPeriodBaseline,
})
const site = proxyRefs(siteWorkspace)
const {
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
} = useMap3DAndView({
  activeTab, selectTab, activeRegionId, regionEpoch, authUser, opsActive, opsShell,
  dayType, timePeriod, analysisHour, defaults: DEFAULT_STATE, activeMeasureTool,
  demandMapRef, serviceMapContext, gridPanelContext, demandTwoStepAccess, siteWorkspace,
})
const wb = proxyRefs(workbench)

onBeforeUnmount(() => {
  regionListSequence++; roster.clear(); inboxStationsSyncController?.abort()
  clearTravelCaches(); siteWorkspace.dispose()
})
</script>

<template>
  <div v-if="authState === 'checking'" class="auth-checking-shell" role="status">
    正在校验登录状态…
  </div>

  <LoginView
    v-else-if="authState === 'unauthenticated'"
    :initial-message="authNotice" :is-dark-theme="isDarkTheme"
    @login-success="handleLoginSuccess" @toggle-theme="toggleTheme"
  />

  <template v-else>
    <TopNavBar
      ref="topNav"
      v-show="activeTab !== 'inbox'"
      :active-tab="activeTab" :route-hash="currentRouteHash"
      :day-type="dayType" :time-period="timePeriod"
      :settings-open="settingsOpen" :nav-tabs="NAV_TABS"
      :day-type-options="DAY_TYPE_OPTIONS" :time-period-options="TIME_OPTIONS"
      :road-scenario="currentRoadScenario" :refreshing="serviceRefreshing"
      :data-scope-label="SERVICE_DATA_SCOPE.label" :data-scope-note="SERVICE_DATA_SCOPE.note"
      :site-is-district-all="site.siteActiveZoneId === DISTRICT_ALL_ZONE_ID"
      :site-plan-ready="site.sitePlanStatus.hasResult"
      :dark-theme="isDarkTheme" :ai-open="aiPanelOpen"
      :active-measure-tool="activeMeasureTool" :measure-count="measureCount"
      :auth-user="authUser" :logging-out="loggingOut"
      :profile-workspace="site.profileWorkspaceSummary"
      :regions="availableRegions" :active-region-id="activeRegionId"
      :all-period-mode="allPeriodBaseline.allPeriodMode.value" :all-period-loading="allPeriodBaseline.loading.value"
      :all-period-status-label="allPeriodBaseline.statusLabel.value"
      @select-tab="selectTab" @select-region="handleSelectRegion" @toggle-all-period="allPeriodBaseline.toggleAllPeriodMode"
      @open-region-compare="regionCompareOpen = true"
      @open-region-import="site.openPlansOrImportModal('region-import')"
      @change-day-type="changeDayType" @change-time-period="changeTimePeriod"
      @refresh-service="refreshServiceView" @toggle-settings="toggleSettings"
      @export-analysis="exportAnalysis" @reset-filters="resetFilters"
      @toggle-site-index="site.handleToggleSiteIndex"
      @open-site-plans="site.openPlansOrImportModal('plans')" @export-site-plan="site.handleExportSitePlan"
      @reset-view="() => demandMapRef?.resetDistrictView?.()"
      @toggle-theme="toggleTheme" @toggle-ai-panel="aiPanelOpen = !aiPanelOpen"
      @select-measure-tool="handleSelectMeasureTool" @clear-measurements="handleClearMeasurements"
      @collab-live-event="handleLiveCollabEventFromTopBar"
      @sse-status-change="val => { sseConnected = val }"
      @session-expired="verifySessionOnBoot" @logout="handleLogout"
    />

    <main class="workspace-shell">
      <section class="center-map-column" aria-label="全屏地理空间分析画布">
        <DemandMapCard
          :key="regionRevision" ref="demandMapRef" class="center-map-card"
          :active-tab="activeTab"
          v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
          :travel-time-minutes="DEFAULT_TRAVEL_TIME_MIN" :refresh-trigger="serviceRefreshCount"
          :selected-grid="selectedGrid" :demand-grid-origin="demandGridOrigin"
          :site-selection-context="activeTab === 'sites' ? site.siteMapPayload : null"
          :dark-theme="isDarkTheme" :active-measure-tool="activeMeasureTool"
          :map3d-config="map3DConfig" :collab-overlay="collabMapOverlayPayload"
          :bay-overrides-by-station="mapBridge?.bayOverridesFor3D ?? null"
          :inbox-selected-station-id="mapBridge?.inboxSelectedStationId ?? ''"
          :operational-impact="operationalImpact" :station-loads="stationLoads" :live-traffic-visible="liveTrafficVisible"
          :active-region-id="activeRegionId" :active-region-meta="activeRegionMeta"
          :live-traffic-summary="liveTrafficSummary" :live-traffic-factor="liveTrafficFactor"
          :site-suggestions="site.siteSuggestionsPayload" :show-site-suggestions="site.siteSuggestionsVisible"
          :demand-curtain-open="wb.demandCurtainOpen" :demand-map-metric="wb.demandMapMetric" :demand-active-gap-tier="wb.demandActiveGapTier" :demand-gap-summary="wb.demandGapSummary" :demand-what-if-degraded-ids="wb.demandWhatIfDegradedIds"
          :demand-two-step-access="demandTwoStepAccess.twoStepAccess" :all-period-meta="allPeriodBaseline.twoStepAccess.value?.allPeriodMeta || null"
          :virtual-collab-active="mainCollab.virtualCollabActive.value"
          @trigger-virtual-collab="mainCollab.triggerVirtualCollabScenario" @clear-virtual-collab="mainCollab.clearVirtualCollabScenario"
          @select-site-suggestion="site.handleSelectSiteSuggestion" @toggle-live-traffic="toggleLiveTraffic"
          @exit-demand-curtain="wb.handleToggleDemandCurtain(false)" @select-gap-tier="wb.handleSelectGapTier"
          @change-hour="changeAnalysisHour" @select-grid="selectGrid"
          @select-inbox-station="mapBridge?.selectStationFromMap($event)"
          @select-3d-bay="mapBridge?.handle3DBaySelected($event)" @return-to-demand-grid="returnToDemandGrid"
          @clear-demand-grid-origin="demandGridOrigin = null" @scan-around-demand-grid="scanAroundDemandGrid"
          @panel-context-change="handlePanelContextChange" @service-map-context="handleServiceMapContext"
          @select-site-candidate="site.handleSelectSiteCandidate"
          @place-site-in-buffer="site.handlePlaceSiteInBuffer"
          @select-contour-region="site.handleSelectContourRegion"
          @change-site-map-mode="mode => { site.siteMapMode = mode }"
          @select-site-zone="site.handleSelectSiteZone" @pick-site-point="site.handlePickSitePoint"
          @scan-blank-spot="site.handleScanBlankSpot" @measure-state-change="handleMeasureStateChange"
          @click-outside-study-area="handleClickOutsideStudyArea"
          @3d-pitch-change="pitch => { current3DPitch = pitch }"
          @scene-3d-context-change="wb.handleScene3DContextChange"
          @exit-site-curtain="site.handleToggleSiteCurtain(false)"
          @inspect-site-impact="payload => { site.siteInspectedImpact = payload; site.siteDrawerOpen = true }"
        />

        <SiteLeftToolRail
          v-show="activeTab !== 'inbox'"
          :active-tab="activeTab" :left-island-open="site.siteLeftIslandOpen"
          :site-map-mode="site.siteMapMode" :has-active-plan="Boolean(site.siteActivePlan)"
          :has-saved-range="Boolean(site.siteBufferCandidate)" :contour-view-mode="site.siteContourViewMode"
          :layer-state="site.siteRailLayerState" :active-measure-tool="activeMeasureTool"
          :measure-count="measureCount" :site-plan-ready="Boolean(site.sitePlanStatus.hasResult)"
          :staged-count="site.siteStagedCandidateIds.length" :staged-labels="site.siteStagedLabels"
          :curtain-open="activeTab === 'demand' ? wb.demandCurtainOpen : site.siteCurtainOpen"
          :curtain-enabled="activeTab === 'demand' ? !serviceMapContext.is3DMode : site.siteCurtainEnabled"
          :station-count="serviceMapContext.stations?.length ?? null"
          :substation-count="serviceMapContext.substationsGeojson?.features?.length ?? null"
          @select-tab="selectTab" @toggle-left-island="site.siteLeftIslandOpen = !site.siteLeftIslandOpen"
          @close-left-island="site.siteLeftIslandOpen = false"
          @toggle-curtain="activeTab === 'demand' ? wb.handleToggleDemandCurtain() : site.handleToggleSiteCurtain()"
          @change-map-mode="mode => { site.siteMapMode = mode }"
          @change-contour-view-mode="site.handleChangeSiteContourViewMode"
          @toggle-demand-hex="site.handleToggleSiteDemandHex"
          @toggle-roads="toggleLiveTraffic"
          @toggle-substations="site.handleToggleSiteSubstations"
          @toggle-stations="site.handleToggleSiteStations"
          @toggle-site-suggestions="site.handleToggleSiteSuggestions"
          @toggle-poi-visible="site.handleToggleSitePoiVisible"
          @toggle-poi-category="site.handleToggleSitePoiCategory"
          @reset-site-view="site.handleToggleSiteIndex"
          @select-measure-tool="handleSelectMeasureTool" @clear-measurements="handleClearMeasurements"
          @open-site-plans="site.openPlansOrImportModal('plans')"
          @open-region-import="site.openPlansOrImportModal('region-import')"
          @export-site-plan="site.handleExportSitePlan"
        />

        <template v-if="activeTab === 'monitoring'">
          <ServiceLeftIsland
            :ev-total-vehicles="activeRegionEvTotal" :station-loads="stationLoads"
            :stations="serviceMapContext.stations" :selected-station-id="serviceMapContext.selectedStation?.id || ''"
            v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
            :loading="serviceMapContext.loading" :error="serviceMapContext.error"
            :station-road-annotations="effectiveStationRoadAnnotations"
            :service-map-mode="serviceMapContext.serviceMapMode" :road-layer-visible="Boolean(serviceMapContext.roadLayerVisible)"
            :service-grid-metric="serviceMapContext.serviceGridMetric || 'sat'" :voronoi-basis="serviceMapContext.voronoiBasis"
            :capability-voronoi-available="Boolean(serviceMapContext.capabilityVoronoiAvailable && activeRegionMeta?.capabilities?.has_capability_voronoi !== false)"
            :voronoi-meta="serviceMapContext.voronoiMeta" :visible-status-keys="serviceMapContext.visibleServiceStatusKeys"
            :basemap-style="serviceMapContext.basemapStyle" :is3d-mode="serviceMapContext.is3DMode"
            :region-name="activeRegionMeta?.name || '魏都区'" :live-traffic-factor="liveTrafficFactor"
            :operational-impact="operationalImpact" :auto-collapsed-3d="wb.leftIslandAutoCollapsed" :focused-station-3d="wb.scene3DContext?.focusedStation || null"
            @select-station="handleFocusServiceStation" @focus-road="handleFocusServiceRoad" @retry="handleRetryStations"
            @change-map-mode="handleChangeServiceMapMode" @toggle-road-layer="handleToggleServiceRoadLayer"
            @change-grid-metric="handleChangeServiceGridMetric" @change-voronoi-basis="handleChangeVoronoiBasis"
            @toggle-status-visibility="handleToggleServiceStatusVisibility" @filter-gauge-bucket="handleFilterServiceGauge" @select-basemap="handleSelectServiceBasemap"
            @toggle-3d="handleToggleService3D" @open-inbox="selectTab('inbox')" @expand-3d-left="wb.handleExpand3DLeftIsland" @jump-to-siting="wb.handleJumpServiceToSiting"
          />

          <ServiceStationDrawer
            v-if="serviceMapContext.selectedStation && !serviceMapContext.is3DMode"
            :station="serviceMapContext.selectedStation" :stations="serviceMapContext.stations"
            :ev-total-vehicles="activeRegionEvTotal" :station-loads="stationLoads"
            v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
            :service-map-mode="serviceMapContext.serviceMapMode" :voronoi-analysis="serviceMapContext.stationVoronoiAnalysis"
            :station-road-annotations="effectiveStationRoadAnnotations" :station-survey="serviceMapContext.selectedStation.stationSurvey ?? selectedStationSurvey"
            :locked-bays="serviceMapContext.selectedStation.lockedBays ?? mainCollab.getLockedBays(serviceMapContext.selectedStation)" :operational-impact="operationalImpact"
            :live-traffic-factor="liveTrafficFactor" :active-region-id="activeRegionId"
            @close="clearServiceStation" @change-hour="changeAnalysisHour" @open-full-24h="handleOpenFull24hStationView"
            @open-report="openInboxReport" @select-stage-ring="payload => demandMapRef?.setServiceStageRing?.(payload)"
            @select-station="handleFocusServiceStation" @jump-to-siting="wb.handleJumpServiceToSiting"
          />

          <ServiceGridCoverageDrawer
            v-else-if="serviceMapContext.serviceMapMode === 'grid_coverage' && serviceMapContext.selectedServiceGridDetail && !serviceMapContext.is3DMode"
            :detail="serviceMapContext.selectedServiceGridDetail" :all-period-locked="allPeriodBaseline.allPeriodMode.value" :dark-theme="isDarkTheme"
            @close="handleSelectServiceGrid('')" @focus-station="wb.handleJumpServiceGridToStation"
            @hover-station="handleHoverServiceStation"
            @jump-to-demand="wb.handleJumpServiceGridToDemand" @jump-to-siting="wb.handleJumpServiceGridToSiting"
          />

          <ServiceHourlyCurveCard
            v-if="!wb.show3DQueueBottomBar"
            ref="serviceCurveRef" :operational-impact="operationalImpact"
            :ev-total-vehicles="activeRegionEvTotal" :station-loads="stationLoads"
            v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
            :selected-station="serviceMapContext.selectedStation" :stations="serviceMapContext.stations"
            :station-road-annotations="effectiveStationRoadAnnotations"
            :has-right-drawer="Boolean(serviceMapContext.selectedStation)"
            @change-hour="changeAnalysisHour" @change-day-type="changeDayType"
          />
        </template>

        <SiteWorkspaceOverlays
          v-else-if="activeTab === 'sites'"
          :site="siteWorkspace" :service-map-context="serviceMapContext"
          :active-region-meta="activeRegionMeta" :active-region-id="activeRegionId"
          :is-dark-theme="isDarkTheme" :map3DConfig="map3DConfig"
          :day-type="dayType" :analysis-hour="analysisHour"
          :collab-map-overlay-payload="collabMapOverlayPayload"
          :hide-bottom-dock="wb.show3DQueueBottomBar"
          :hide-candidate-drawer="wb.is3DStationFocusView && demand3DDrawerOpen"
          :auto-collapsed-3d="wb.leftIslandAutoCollapsed" :focused-station-3d="wb.scene3DContext?.focusedStation || null"
          @expand-3d-left="wb.handleExpand3DLeftIsland"
        />

        <template v-else-if="activeTab === 'demand'">
          <DemandLeftIsland
            v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
            :selected-grid="selectedGrid" :panel-context="gridPanelContext"
            :region-name="activeRegionMeta?.name || '魏都区'" :ev-total-vehicles="activeRegionEvTotal" :operational-impact="operationalImpact"
            :gap-summary="wb.demandGapSummary" :map-metric="wb.demandMapMetric" :active-gap-tier="wb.demandActiveGapTier" :what-if-params="wb.whatIfParams" :what-if-comparison="wb.whatIfComparison"
            :auto-collapsed-3d="wb.leftIslandAutoCollapsed" :focused-station-3d="wb.scene3DContext?.focusedStation || null"
            @change-hour="changeAnalysisHour" @focus-grid="handleFocusGrid" @select-search-suggestion="handleSelectSearchSuggestion"
            @open-full-24h="handleOpenFull24hGridView" @change-hex-side="handleChangeHexSide" @toggle-boundary="handleToggleBoundary"
            @toggle-hex-grid="handleToggleHexGrid" @toggle-stations="handleToggleStations" @toggle-poi-all="handleTogglePoiAll"
            @toggle-poi-category="handleTogglePoiCategory" @select-basemap="handleSelectServiceBasemap" @toggle-3d="handleToggleService3D"
            @retry-pois="handleRetryPois" @retry-stations="handleRetryStations" @focus-coords="coords => demandMapRef?.flyToCoordinates?.(coords)"
            @select-gap-tier="wb.handleSelectGapTier" @change-map-metric="wb.handleChangeDemandMapMetric"
            @update-what-if="wb.handleUpdateWhatIfParams" @reset-what-if="wb.handleResetWhatIfParams" @expand-3d-left="wb.handleExpand3DLeftIsland"
          />

          <DemandGridDrawer
            v-if="showDemandRightDrawer" ref="demandGridDrawerRef"
            :selected-grid="selectedGrid" :grid-detail="gridPanelContext.gridDetail || null"
            :demand-snapshot="gridPanelContext.demandSnapshot || null" :day-type="dayType" :time-period="timePeriod"
            :is3d-mode="Boolean(serviceMapContext.is3DMode)" :active-tab="activeTab" :map3d-config="map3DConfig" :pitch3d="current3DPitch"
            :demand-curtain-open="wb.demandCurtainOpen" :demand-gap-summary="wb.demandGapSummary"
            :substations-geojson="serviceMapContext.substationsGeojson || null" :scene3d-context="wb.scene3DContext"
            @close="handleCloseDemandDrawer" @focus-station="handleFocusStation" @hover-station="handleHoverStation"
            @select-grid-poi-category="handleSelectGridPoiCategory" @open-grid-analysis="openDemandGridAnalysis"
            @update-3d-config="handleUpdate3DConfig" @update-3d-pitch="handleUpdate3DPitch" @apply-3d-preset="handleApply3DCameraPreset"
            @reset-3d-config="handleReset3DConfig" @select-3d-bay="p => wb.handle3DSelectBay(p.stationId, p.bayNumber)"
            @set-3d-top-view="wb.handle3DSetTopView" @close-3d-station="wb.handle3DCloseStationDetail" @return-3d-district="wb.handle3DReturnToDistrict"
          />

          <HourlyDemandCurveCard
            v-if="!wb.show3DQueueBottomBar"
            ref="demandCurveRef"
            v-bind="{ dayType, timePeriod, activeHour: analysisHour }"
            :selected-grid="selectedGrid" :grid-detail="gridPanelContext.gridDetail || null"
            :has-right-drawer="showDemandRightDrawer" :ev-total-vehicles="activeRegionEvTotal"
            @change-hour="changeAnalysisHour" @change-day-type="changeDayType"
          />
        </template>

        <DemandGridDrawer
          v-if="showStandalone3DDesignDrawer"
          :selected-grid="null" :is3d-mode="true"
          :active-tab="activeTab" :map3d-config="map3DConfig" :pitch3d="current3DPitch"
          :scene3d-context="wb.scene3DContext"
          @close="demand3DDrawerOpen = false" @update-3d-config="handleUpdate3DConfig"
          @update-3d-pitch="handleUpdate3DPitch" @apply-3d-preset="handleApply3DCameraPreset"
          @reset-3d-config="handleReset3DConfig"
          @select-3d-bay="p => wb.handle3DSelectBay(p.stationId, p.bayNumber)"
          @set-3d-top-view="wb.handle3DSetTopView" @close-3d-station="wb.handle3DCloseStationDetail"
          @return-3d-district="wb.handle3DReturnToDistrict"
        />
        <Queue3DBottomBar
          v-if="wb.show3DQueueBottomBar && wb.scene3DContext"
          :scene3d-context="wb.scene3DContext"
          :has-right-drawer="showDemandRightDrawer || showStandalone3DDesignDrawer"
          @toggle-playback="wb.handle3DToggleQueuePlayback"
          @seek-time="p => wb.handle3DSeekQueueTime(p.hour, p.minute)"
          @toggle-traffic="wb.handle3DToggleTrafficPaused"
        />
      </section>
    </main>

    <AiAssistantPanel
      v-if="hasOpenedAiPanel"
      :active-tab="activeTab"
      :open="aiPanelOpen && activeTab !== 'inbox'" :region-epoch="regionEpoch"
      :dark-theme="isDarkTheme" :active-region-id="activeRegionId"
      :active-region-meta="activeRegionMeta"
      @close="aiPanelOpen = false" @execute-actions="handleExecuteAiActions"
    />

    <SitePlansModal
      v-if="site.sitePlansModalOpen"
      :open="site.sitePlansModalOpen" :initial-tab="site.sitePlansInitialTab"
      :plan-status="site.sitePlanStatus" :current-draft="site.siteCurrentPlanDraft"
      :regions="availableRegions" :active-region-id="activeRegionId"
      :dark-theme="isDarkTheme"
      @close="site.sitePlansModalOpen = false"
      :restore-message="site.restoreMessage" :restore-pending="Boolean(site.restoreController)"
      :region-refresh-error="regionRefreshError"
      @cancel-restore="site.cancelPlanRestore" @apply-plan="site.handleApplySavedPlan"
      @region-imported="handleRegionImported"
    />

    <RegionCompareModal
      v-if="regionCompareOpen"
      :open="regionCompareOpen" :active-region-id="activeRegionId"
      :scenario-key="site.siteScenarioKey" :scenario-label="site.siteScenarioSummary"
      @close="regionCompareOpen = false"
      @select-region="id => { handleSelectRegion(id); regionCompareOpen = false }"
    />

    <OpsCollabShell
      v-if="opsActive || arrivalReport"
      :key="`${regionEpoch}:${authUser?.username}:${opsActive}`"
      ref="opsShell"
      :workspace="opsActive" :service-map-context="serviceMapContext"
      :collab-state-factory="opsCollabStateFactory"
      :day-type="dayType" :time-period="timePeriod"
      :analysis-hour="analysisHour" :live-traffic-factor-info="liveTrafficFactorInfo"
      :is-dark-theme="isDarkTheme" :sse-connected="sseConnected"
      :arrival-report="arrivalReport" :ticket="pendingTicket"
      @ticket-opened="pendingTicket = ''" @close-arrival="arrivalReport = null"
      @synced="collabSyncedAt = $event" @focus-station="demandMapRef?.focus3DStation?.($event)"
      @select-bay="demandMapRef?.select3DBay?.($event.stationId, $event.bayNumber)"
      @toggle-theme="toggleTheme" @select-app-tab="selectTab"
      @jump-to-siting="wb.handleJumpServiceToSiting"
    />
  </template>
</template>

<style scoped>
.auth-checking-shell {
  position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
  background: var(--surface-page, #f1f5f9); color: var(--text-secondary, #475569); font-size: 13px; font-weight: 500;
}
/* 全应用 Felt 全屏地图工作区：地图画布 100vw × 100vh 铺底，雾化导航栏与悬浮岛全部浮于画布上方 */
.workspace-shell { position: absolute; inset: 0; width: 100%; height: 100%; min-height: 0; padding: 0; }
.center-map-column { position: relative; width: 100%; height: 100%; min-height: 0; display: flex; flex-direction: column; }
.center-map-card { flex: 1; min-height: 0; height: auto !important; }
</style>
