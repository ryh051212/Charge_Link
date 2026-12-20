<script setup>
import { useStationReliability } from './features/inbox/composables/useStationReliability.js'
// 从 vue 导入组合式 API：
// - computed：定义依赖其他状态自动重新计算的计算属性
// - onBeforeUnmount：组件卸载前执行的清理钩子
// - onMounted：组件首次挂载到真实 DOM 后执行的生命周期钩子
// - ref：创建带 .value 的响应式状态容器
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue'
// 会话通过后才加载顶栏，账号菜单中的弹窗仍由顶栏按需加载。
const TopNavBar = defineAsyncComponent(() => import('./shared/layout/TopNavBar.vue'))
// 导入需求分析核心地图与带模板 ref 的抽屉/时间轴；非默认页签与重型弹窗统一按需懒加载以压缩首屏主包
import DemandGridDrawer from './features/map/components/DemandGridDrawer.vue'
import { prepareSavedPlan } from './features/sites/models/restorePlan.js'
import DemandMapCard from './features/map/components/DemandMapCard.vue'
import HourlyDemandCurveCard from './features/map/components/HourlyDemandCurveCard.vue'
const AiAssistantPanel = defineAsyncComponent(() => import('./features/ai/components/AiAssistantPanel.vue'))
const pagePreloads = []
function definePage(tab, load) {
  const page = shallowRef(defineAsyncComponent(load))
  pagePreloads.push(async () => {
    const module = await load()
    // 已打开时保留原实例，其他页面下次进入时可以直接同步渲染。
    if (activeTab.value !== tab) page.value = module.default
  })
  return page
}

const OpsCollabShell = defineAsyncComponent(() => import('./features/inbox/components/OpsCollabShell.vue'))
const DemandLeftIsland = definePage('demand', () => import('./features/map/components/DemandLeftIsland.vue'))
const RegionCompareModal = defineAsyncComponent(() => import('./features/map/components/RegionCompareModal.vue'))
// 导入新增选址 L01 情景接口、纯算法模型与 Atlas 悬浮组件
import {
  evaluateSiteSelectionPoint,
  fetchDistrictBuildableOverview,
  fetchLiveTrafficStatus,
  fetchRegions,
  fetchSiteSelectionScenario,
  fetchWeiduBoundary,
  fetchWeiduStations,
} from './features/map/api/mapData.js'
import { summarizeServiceStations } from './features/service/models/serviceMap.js'
import {
  applyLiveTrafficToRoadAnnotations,
  applyLiveTrafficToSitingData,
  computeLiveTrafficFactor,
  formatLiveTrafficSummary,
  resolveBeijingTimeSnapshot,
  scaleTravelMinutesMap,
} from './features/service/models/liveClock.js'
import { pointInPolygonRings } from './features/map/models/hexGrid.js'
import { createDefault3DConfig } from './features/map/models/map3dStyle.js'
import {
  buildCandidateImpactSummary,
  buildComparisonPlans,
  buildDistrictAllZone,
  buildDistrictDemandServiceGap,
  buildGridDemandValueMap,
  buildSiteExportPayload,
  attachStationReliability,
  compareSitingSolvers,
  computeStationConfigMetrics,
  DEFAULT_SITE_STATION_CLEARANCE_M,
  DISTRICT_ALL_ZONE_ID,
  enrichCandidatesWithPlanningSignals,
  estimateCandidateCapexBreakdown,
  estimateCandidateSitingResources,
  evaluateCandidateVerification,
  findNearbyParkingCarriers,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
  rankOptimalCandidates,
  STATION_TIER_OPTIONS,
} from './features/sites/models/siteSelection.js'
import {
  buildOptimizeSitingPayload,
  fetchStationTravel,
  mergeRemoteOptimizeResult,
  solveOptimizeSitingRemote,
} from './features/sites/api/sitingApi.js'
import {
  fetchCollabSiteSuggestions,
  updateSiteSuggestionProgress,
} from './features/sites/api/publicReflowApi.js'
import {
  buildSiteDecisionImpact,
  buildSitePostConstructionImpact,
  computeLocalHexImpact,
  computePlanInvestment,
  computePlanStationRelief,
  computeSpatialCoverageAndEquity,
  DEFAULT_FINANCE_ASSUMPTIONS,
  PLAN_FINANCE_SCENARIOS,
} from './features/sites/models/sitePostImpact.js'
import {
  downloadMarkdownAssessmentReport,
  openPrintablePdfAssessmentReport,
} from './features/sites/models/siteReportBuilder.js'
import SiteLeftIsland from './features/sites/components/SiteLeftIsland.vue'
import SiteLeftToolRail from './features/sites/components/SiteLeftToolRail.vue'
import SiteCandidateDrawer from './features/sites/components/SiteCandidateDrawer.vue'
import SiteBottomDock from './features/sites/components/SiteBottomDock.vue'
import {
  buildFinancePatchFromSurvey,
  extractPendingEpcSurveys,
  matchCandidatePlotSurvey,
} from './features/sites/models/fieldSurveyReflow.js'
import LoginView from './features/auth/components/LoginView.vue'
import { fetchCollabSurveys } from './features/auth/api/errorReportsApi.js'
const SiteStationConfigModal = defineAsyncComponent(() => import('./features/sites/components/SiteStationConfigModal.vue'))
const SiteLocal3DModal = defineAsyncComponent(() => import('./features/sites/components/SiteLocal3DModal.vue'))
const SitePlansModal = defineAsyncComponent(() => import('./features/sites/components/SitePlansModal.vue'))
const SiteSuggestionDetailCard = defineAsyncComponent(() => import('./features/sites/components/SiteSuggestionDetailCard.vue'))
import {
  checkAuth,
  LOGIN_ROUTE_HASH,
  logout as logoutAuth,
  resolveAuthGuardTarget,
} from './features/auth/api/authApi.js'
// 导入服务监控顶栏情景参数模型（固定 10 分钟车程基线、分时路网情景、数据口径常量）
import {
  DEFAULT_TRAVEL_TIME_MIN,
  resolveRoadTrafficScenario,
  SERVICE_DATA_SCOPE,
} from './features/service/models/serviceNav.js'
// 导入服务监控双形态 24 小时悬浮时间轴（带 ref）；左侧悬浮岛与单站详情抽屉按页签懒加载
import ServiceHourlyCurveCard from './features/service/components/ServiceHourlyCurveCard.vue'
const ServiceLeftIsland = definePage('monitoring', () => import('./features/service/components/ServiceLeftIsland.vue'))
const ServiceStationDrawer = defineAsyncComponent(() => import('./features/service/components/ServiceStationDrawer.vue'))
// 导入服务监控小时与四时段双向映射工具
import {
  getTimePeriodHourRange,
  hourToTimePeriod,
} from './features/service/models/serviceHourlyCurve.js'

// 主导航模块字典：将核心决策工作台「新增选址」置于首位，后面的「需求分析」「服务分析」作为独立参考视图
const NAV_TABS = [
  // 默认核心决策工作台：新增选址分析
  { key: 'sites', label: '新增选址', hash: '#/planning/sites', role: 'decision' },
  // 独立参考视图 1：需求分析（完整全区车辆规模、雷达与 24h 曲线）
  { key: 'demand', label: '需求分析', hash: '#/planning/overview', role: 'diagnostic' },
  // 独立参考视图 2：服务分析（完整 247 站监控与 TTI 路网）
  { key: 'monitoring', label: '服务分析', hash: '#/monitoring/stations', role: 'diagnostic' },
]
const APP_ROUTES = [...NAV_TABS, { key: 'inbox', hash: '#/collab/inbox' }]

const DEFAULT_ROUTE_HASH = '#/planning/sites'

// 日型筛选项字典：value 用于程序逻辑判断，label 用于界面中文展示
const DAY_TYPE_OPTIONS = [
  { value: 'weekday', label: '工作日' },
  { value: 'weekend', label: '周末' },
]

// 时段筛选项字典：按一天的时间顺序排列，后续可用于分时需求曲线联动
const TIME_OPTIONS = [
  { value: 'early_morning', label: '凌晨' },
  { value: 'morning', label: '上午' },
  { value: 'afternoon', label: '下午' },
  { value: 'night', label: '夜间' },
]

// 初始默认状态集中配置：登录后默认进入新增选址工作台，需求与服务作为前置参考
const DEFAULT_STATE = {
  tab: 'sites',
  dayType: 'weekday',
  timePeriod: 'morning',
}

// 全局配色主题（light 纯净 Felt 浅色 ⇄ dark 仿国外 Atlas 黑曜石深色系）
const THEME_STORAGE_KEY = 'chargelink_theme'
function readInitialTheme() {
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}
const uiTheme = ref(readInitialTheme())
const isDarkTheme = computed(() => uiTheme.value === 'dark')

watch(
  uiTheme,
  (nextTheme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = nextTheme
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme)
    } catch {
      // 忽略无痕/受限存储异常
    }
  },
  { immediate: true },
)

function toggleTheme() {
  uiTheme.value = uiTheme.value === 'dark' ? 'light' : 'dark'
}

// 仿 Felt 空间测量工具状态（由顶栏选择，与主地图画布双向同步）
const activeMeasureTool = ref('')
const measureCount = ref(0)

function handleSelectMeasureTool(toolId) {
  activeMeasureTool.value = toolId || ''
}

function handleClearMeasurements() {
  demandMapRef.value?.clearMeasurements?.()
}

function handleMeasureStateChange(payload) {
  if (!payload) return
  if (typeof payload.activeTool === 'string') {
    activeMeasureTool.value = payload.activeTool
  }
  if (Number.isFinite(payload.count)) {
    measureCount.value = payload.count
  }
}

// 当前激活的导航模块 key（由 App.vue 统一持有，遵循单向数据流，后续供地图/图表共同读取）
const activeTab = ref(DEFAULT_STATE.tab)
// 当前选中的日型（默认工作日）
const dayType = ref(DEFAULT_STATE.dayType)
// 当前选中的时段（默认上午）
const timePeriod = ref(DEFAULT_STATE.timePeriod)
// 需求与服务曲线共用已选小时，顶栏继续控制分四段的地图情景。
const analysisHour = ref(getTimePeriodHourRange(DEFAULT_STATE.timePeriod).defaultHour)
// 服务监控专用：点击「刷新」按钮递增的序号，供后续 S1–S4 面板监听重算或重载数据
const serviceRefreshCount = ref(0)
// 服务监控专用：「刷新」按钮的短暂视觉反馈状态与对应定时器句柄
const serviceRefreshing = ref(false)
let serviceRefreshTimer = null
// 右侧「分析设置」按钮的开关状态（true 表示已开启，false 表示关闭）
const settingsOpen = ref(false)
// 【① 跨组件核心状态】当前在地图（点击/自动定位）、搜索框或 Top 5 榜单中选中的六边形网格摘要（未选中时为 null），由 App.vue 统一持有
const selectedGrid = ref(null)
const demandGridOrigin = ref(null)
// 【② 子组件实例引用】持有 DemandMapCard 与 24 小时分析面板实例
const demandMapRef = ref(null)
const sseConnected = ref(false)
const aiPanelOpen = ref(false)
// AI 助手首次展开后再按需加载并保活实例，避免关闭重开丢失当前会话记录
const hasOpenedAiPanel = ref(false)
watch(aiPanelOpen, (isOpen) => {
  if (isOpen) hasOpenedAiPanel.value = true
})
// 多城市/可迁移片区注册表状态：默认保持许昌魏都区，可在顶栏切换不同示例区或打开跨区横向对比面板
const availableRegions = ref([])
const activeRegionId = ref('weidu')
const regionCompareOpen = ref(false)
const sitePlansInitialTab = ref('plans')

function openPlansOrImportModal(initialTab = 'plans') {
  sitePlansInitialTab.value = initialTab === 'region-import' ? 'region-import' : 'plans'
  if (sitePlansInitialTab.value === 'plans' && activeTab.value !== 'sites') {
    selectTab('sites')
  }
  sitePlansModalOpen.value = true
}

const regionRevision = ref(0)
const regionEpoch = ref(0)
const regionRefreshError = ref('')
async function handleRegionImported({ regionId, publishedOnly = false } = {}) {
  regionRefreshError.value = ''
  if (!await loadAvailableRegions()) {
    regionRefreshError.value = '地区已发布，但列表刷新失败。请重试切换或刷新页面。'
    return
  }
  if (publishedOnly) return
  if (regionId) handleSelectRegion(regionId)
  sitePlansModalOpen.value = false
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
  siteScenarioCache.clear()
  siteFetchSeq += 1
  siteLoading.value = false
  siteDistrictBuildableLoading.value = false
  gridPanelContext.value = {}
  inboxStationsSyncController?.abort()
  inboxStationsSyncController = null
  serviceMapContext.value = { ...serviceMapContext.value, stationsLoaded: false, stations: [], selectedStation: null }
  siteFetchController?.abort()
  siteFetchController = null
  sitePickController?.abort()
  sitePickController = null
  siteDistrictBuildableController?.abort()
  siteDistrictBuildableController = null
  sitePickOperation.value = ''
  sitePickError.value = ''
  sitePickHint.value = ''
  siteError.value = ''
  siteDistrictBuildableError.value = ''
  activeRegionId.value = normalized
  selectedGrid.value = null
  demandGridOrigin.value = null
  rawSiteScenarioData.value = null
  siteDistrictBuildable.value = null
  siteInspectedImpact.value = null
  siteCustomCandidates.value = []
  siteCustomTravelById.value = {}
  site3dPreviewOpen.value = false
  handleResetSitePlan()
}

function handleExecuteAiActions(actions, region, epoch) {
  if (!Array.isArray(actions) || !aiPanelOpen.value || activeTab.value === 'inbox') return
  for (const act of actions) {
    if (region !== activeRegionId.value || epoch !== regionEpoch.value) return
    if (act?.region && act.region !== region && act.type !== 'switch_region') continue
    if (act?.type === 'fly_to' && typeof act.lng === 'number' && typeof act.lat === 'number') {
      demandMapRef.value?.flyToCoordinates?.({
        lng: act.lng,
        lat: act.lat,
        zoom: typeof act.zoom === 'number' ? act.zoom : 16,
      })
    } else if ((act?.type === 'siting_plan' || act?.type === 'siting_optimize') && Array.isArray(act.sites) && act.sites.length) {
      if (activeTab.value !== 'sites') {
        selectTab('sites')
      }
      const firstSite = act.sites[0]
      if (typeof firstSite?.lng === 'number' && typeof firstSite?.lat === 'number') {
        demandMapRef.value?.flyToCoordinates?.({
          lng: firstSite.lng,
          lat: firstSite.lat,
          zoom: 15,
        })
      }
    } else if (act?.type === 'switch_region' && typeof act.region_id === 'string' && act.region_id.trim()) {
      const target = act.region_id.trim()
      if (availableRegions.value.some(item => item.id === target)) handleSelectRegion(target)
    } else if (act?.type === 'open_plans') {
      if (activeTab.value !== 'sites') {
        selectTab('sites')
      }
      sitePlansModalOpen.value = true
    }
  }
}
const demandGridDrawerRef = ref(null)
const demandCurveRef = ref(null)
const serviceCurveRef = ref(null)
// 【③ 左侧面板实时上下文】接收 DemandMapCard 算好后上抛的快照、选中格详情、Top 5 榜单及加载/错误状态，再下发给 DemandLeftIsland 与 DemandGridDrawer
// 地图按整份快照上报，避免给站点、路网和网格坐标逐层创建响应式代理。
const gridPanelContext = shallowRef({})
// 服务监控地图上报的站点统计、全量站点列表、路网服务标注、图层模式与当前选中站点上下文
const serviceMapContext = shallowRef({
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
  voronoiMode: 'single',
  voronoiMeta: null,
  visibleServiceStatusKeys: ['available', 'unavailable', 'review'],
  basemapStyle: 'whitesmoke',
  is3DMode: false,
})

// 北京时间仅用于路况系数，不覆盖手动选择的日型和时段。
const liveClockSnapshot = ref(resolveBeijingTimeSnapshot())
const liveTrafficVisible = ref(false)
const liveTrafficData = ref(null)

const liveTrafficFactorInfo = computed(() => computeLiveTrafficFactor({
  enabled: liveTrafficVisible.value,
  trafficPayload: liveTrafficData.value,
  beijingSnapshot: liveClockSnapshot.value,
}))
const liveTrafficFactor = computed(() => liveTrafficFactorInfo.value.factor)
const liveTrafficSummary = computed(() => formatLiveTrafficSummary(liveTrafficData.value, liveTrafficFactorInfo.value))

const effectiveStationRoadAnnotations = computed(() => applyLiveTrafficToRoadAnnotations(
  serviceMapContext.value.stationRoadAnnotations,
  liveTrafficFactor.value,
  { dayType: dayType.value, timePeriod: timePeriod.value },
))

// ==================== 新增选址模块状态（全区供需缺口诊断 → 空白地址发现 → 仿 Atlas 风电缓冲区扫查） ====================
const siteLeftIslandOpen = ref(true)
const siteLayerState = ref({
  showDemandHex: false,
  showServiceVoronoi: false,
  showSubstations: true,
  stationsVisible: false,
  poiVisible: false,
  enabledPoiCategories: [],
})
const siteRailLayerState = computed(() => ({
  ...siteLayerState.value,
  showRoads: liveTrafficVisible.value,
  showSiteSuggestions: siteSuggestionsVisible.value,
}))
const rawSiteScenarioData = shallowRef(null)
const siteTrafficData = computed(() => applyLiveTrafficToSitingData(
  rawSiteScenarioData.value,
  liveTrafficFactor.value,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
))
const siteLoading = ref(false)
const siteError = ref('')
const siteActiveZoneId = ref(DISTRICT_ALL_ZONE_ID)
const siteMaxStations = ref(2)
const siteChecklistByCandidateId = ref({})
const siteActivePlanKey = ref('')
// 用户主动加入「当前方案」的站点 ID 列表（高亮暂存、支持多站自由增删，不自动保存，由用户主动点击方案库保存）
const siteStagedCandidateIds = ref([])
const siteSelectedCandidateId = ref('')
const siteDrawerOpen = ref(false)
const siteInspectedImpact = ref(null)
const site3dPreviewOpen = ref(false)
const sitePlansModalOpen = ref(false)
// 市民建站建议（民意参考层）：仅在用户打开图层开关时按需拉取，进度保存走 PC 管理员接口
const siteSuggestionsVisible = ref(false)
const siteSuggestionsPayload = shallowRef(null)
const selectedSiteSuggestionId = ref(null)
const siteSuggestionsLoading = ref(false)
const siteSuggestionsError = ref('')
const siteSuggestionSaving = ref(false)
const siteSuggestionSaveError = ref('')
let siteSuggestionsController = null
let siteSuggestionSaveController = null
const selectedSiteSuggestion = computed(() => {
  const items = siteSuggestionsPayload.value?.items
  const targetId = selectedSiteSuggestionId.value
  if (!Array.isArray(items) || targetId == null) return null
  return items.find(item => String(item?.id) === String(targetId)) || null
})
// 登录门禁与路由守卫状态：checking（校验中） | unauthenticated（拦截进 #/login） | authenticated（放行）
const authState = ref('checking')
// 登录后只预取模块。组件挂载、业务请求和监听仍由实际进入的页面负责。
watch(authState, (state, _, onCleanup) => {
  if (state !== 'authenticated' || navigator.connection?.saveData) return
  const preload = () => {
    void Promise.allSettled(pagePreloads.map(load => load()))
  }
  if (window.requestIdleCallback) {
    const id = window.requestIdleCallback(preload, { timeout: 1500 })
    onCleanup(() => window.cancelIdleCallback(id))
  } else {
    const id = window.setTimeout(preload, 500)
    onCleanup(() => window.clearTimeout(id))
  }
}, { flush: 'post' })

const authUser = ref(null)
const authNotice = ref('')
const pendingTargetHash = ref('')
const loggingOut = ref(false)
let authCheckController = null

const topNav = ref(null)
const opsShell = shallowRef(null)
const collabSyncedAt = ref('')
const pendingTicket = ref('')
const arrivalReport = shallowRef(null)
const opsActive = computed(() => activeTab.value === 'inbox' && Boolean(authUser.value))
const emptyOverlay = { openFaultReports: [], activeDispatch: null, bayLocks: [], fieldSurveys: [] }
const mapBridge = computed(() => opsActive.value ? opsShell.value : null)
const collabMapOverlayPayload = computed(() => mapBridge.value?.collabMapOverlayPayload ?? emptyOverlay)
const operationalImpact = computed(() => mapBridge.value?.operationalImpact ?? null)

// 弹窗和协同壳共享同一名单。失效后不允许迟到的模块加载再发起请求。
const profileRoster = shallowRef(null)
const currentRoster = computed(() => mapBridge.value?.roster ?? profileRoster.value)
let staffEpoch = 0
async function loadRoster() {
  if (opsActive.value) return mapBridge.value?.roster
  const epoch = staffEpoch
  const { useStaffRoster } = await import('./features/service/composables/useStaffRoster.js')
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

const networkStations = computed(() => serviceMapContext.value.stations || [])
const reliability = useStationReliability(networkStations, authUser, regionEpoch, collabSyncedAt)
provide('stationReliability', reliability)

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
  const requestedRegion = activeRegionId.value
  const requestedEpoch = regionEpoch.value

  try {
    const [stationsResult, boundaryResult] = await Promise.allSettled([
      fetchWeiduStations({ region: requestedRegion, signal: controller.signal }),
      serviceMapContext.value.boundaryGeojson
        ? Promise.resolve(serviceMapContext.value.boundaryGeojson)
        : fetchWeiduBoundary({ region: requestedRegion, signal: controller.signal }),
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
      stationsLoaded: true,
      loading: false,
      error: '',
      counts: summary.counts,
      stations: summary.stations,
      boundaryGeojson: nextBoundary || null,
    }
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.warn('[ChargeLink] 运维协同台同步真实站点失败', err)
    }
  } finally {
    if (inboxStationsSyncController === controller) {
      inboxStationsSyncController = null
    }
  }
}

watch(
  [opsActive, arrivalReport, regionEpoch],
  ([active, report], _, onCleanup) => {
    if (active) aiPanelOpen.value = false
    if (!active && !report) return
    void ensureSharedStationsSynced()
    onCleanup(() => inboxStationsSyncController?.abort())
  },
  { immediate: true },
)

function openInboxReport(ticketCode) {
  pendingTicket.value = ticketCode
  selectTab('inbox')
}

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
    const { getStationLatestSurvey } = await import('./features/service/composables/useMobileCollabState.js')
    if (controller.signal.aborted) return
    const result = await fetchCollabSurveys({ limit: 100, offset: 0, signal: controller.signal })
    if (!controller.signal.aborted) selectedStationSurvey.value = getStationLatestSurvey(station, result?.items)
  } catch (err) {
    if (!controller.signal.aborted && err?.status !== 404) console.warn('[ChargeLink] 踏勘档案读取失败', err)
  }
})

// N6/N7 外业踏勘记录：仅在登录且进入「新增选址」时按需拉取一次，404/关闭态静默降级为空数组，不建立 SSE
const siteCollabSurveys = ref([])
const sitePromotedEpcSurveyIds = ref([])
const siteNeedsCollabSurveys = computed(() => authState.value === 'authenticated' && activeTab.value === 'sites')
watch([siteNeedsCollabSurveys, regionEpoch], async ([needed], _, onCleanup) => {
  if (!needed) {
    siteCollabSurveys.value = []
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const result = await fetchCollabSurveys({ limit: 100, offset: 0, signal: controller.signal })
    if (controller.signal.aborted) return
    siteCollabSurveys.value = Array.isArray(result?.items) ? result.items : []
  } catch (err) {
    if (controller.signal.aborted) return
    if (err?.status !== 404) console.warn('[ChargeLink] 选址踏勘记录读取失败', err)
    siteCollabSurveys.value = []
  }
}, { immediate: true })

const siteDrawerRef = ref(null)
const sitePickMode = ref(false)
const siteSearchRadiusM = ref(1000)
const siteStationClearanceM = ref(DEFAULT_SITE_STATION_CLEARANCE_M)
const siteMaxLandPricePerM2 = ref(null)
const siteStationConfig = ref(computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 }))
// 求解器工程硬约束（预算上限/配变负荷上限/单站排队上限，null 表示不限制）
const siteMaxBudgetWan = ref(null)
const siteMaxTransformerKva = ref(null)
const siteMaxQueueMinutes = ref(null)
// 新增选址用地商业模式（coop: 合作分成 | lease: 年租金 | buy: 自建购地）与主地图建前/建后卷帘对比开关
const siteLandMode = ref('coop')
// D3-A 可调财务投决假设（净服务费、折现率、利用率情景、增容附加、运维留存等）
const siteFinanceAssumptions = ref({ ...DEFAULT_FINANCE_ASSUMPTIONS })
function handleUpdateSiteFinanceAssumptions(nextAssumptions) {
  siteFinanceAssumptions.value = {
    ...DEFAULT_FINANCE_ASSUMPTIONS,
    ...(nextAssumptions && typeof nextAssumptions === 'object' ? nextAssumptions : {}),
  }
}
function handleResetSiteFinanceAssumptions() {
  siteFinanceAssumptions.value = { ...DEFAULT_FINANCE_ASSUMPTIONS }
}
const siteCurtainOpen = ref(false)
let sitePanelsBeforeCurtain = { left: true, right: true }
const siteActiveGapTierFilter = ref('all')
const siteActiveBlankSpotGridId = ref('')
const siteBufferFitKey = ref('')
const sitePickOperation = ref('')
const sitePickingLoading = computed(() => Boolean(sitePickOperation.value))
const sitePickError = ref('')
const sitePickHint = ref('')
const sitePendingPickCoords = ref(null)
const siteSelectedContourRegion = ref(null)
const siteContourViewMode = ref('vector') // 默认规划底图（仿 Atlas 清爽底图），支持按需切 satellite / terrain3d
const siteBufferZone = ref(null) // 第一步生成的探索缓冲区（暖橙圆环 + 蓝色可建空地，不自动固定站点）
const siteCustomCandidates = ref([]) // 第二步用户在蓝色可建空地内亲手落点的新增站点 P1
const siteCustomTravelById = ref({})
const siteScenarioKey = computed(() => `${dayType.value}_${timePeriod.value}`)
const siteStationTravel = shallowRef(null)
const siteTravelStatus = ref('')
const siteReliabilityNotice = computed(() => {
  if (reliability.status.value === 'loading') return '核对设备历史中'
  if (reliability.status.value === 'error') return '历史缺失，仅计盲区'
  return siteTravelStatus.value
})
const longReliabilityById = computed((previous) => {
  const factors = {}
  // 兼容 Lane B 双轨可靠性：若 useStationReliability 暴露了 longReliabilityFactors（含人工/CSV 标定），优先消费；
  // 未提供时回退到原有实时工单 scores 计算，保持两路解耦。
  const laneB = reliability.longReliabilityFactors
  const laneBValue = laneB && typeof laneB === 'object' && 'value' in laneB ? laneB.value : laneB
  const laneBFactors = laneBValue?.factorsById && typeof laneBValue.factorsById === 'object'
    ? laneBValue.factorsById
    : (laneBValue && typeof laneBValue === 'object' && !('factorsById' in laneBValue) ? laneBValue : null)
  if (laneBFactors) {
    for (const [id, factor] of Object.entries(laneBFactors)) {
      if (Number.isFinite(factor) && factor < 1) factors[id] = factor
    }
  } else {
    for (const [id, score] of Object.entries(reliability.scores.value)) {
      if (Number.isFinite(score.longFactor) && score.longFactor < 1) factors[id] = score.longFactor
    }
  }
  // 短期封锁不会改变规划系数，避免为此反复取消并重发求解请求。
  return JSON.stringify(factors) === JSON.stringify(previous) ? previous : factors
})
const siteNeedsRoutes = computed(() => authState.value === 'authenticated'
  && activeTab.value === 'sites' && Object.keys(longReliabilityById.value).length > 0)

watch([siteNeedsRoutes, activeRegionId, regionEpoch, siteScenarioKey], async ([needed, region, , scenario], _, onCleanup) => {
  siteStationTravel.value = null
  siteTravelStatus.value = ''
  if (!needed) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  siteTravelStatus.value = '核对备用站车程中'
  try {
    const routes = await fetchStationTravel(region, scenario, controller.signal)
    if (controller.signal.aborted) return
    siteStationTravel.value = routes
    siteTravelStatus.value = ''
  } catch {
    if (!controller.signal.aborted) siteTravelStatus.value = '车程缺失，仅计盲区'
  }
}, { immediate: true })

const siteScenarioData = computed(() => attachStationReliability(
  siteTrafficData.value, siteStationTravel.value, longReliabilityById.value,
))
const planFinanceRoutes = shallowRef(null)
const planFinanceRetry = ref(0)
const siteScenarioCache = new Map()
const siteMapMode = ref('demand_gap')
const siteDistrictBuildable = ref(null)
const siteDistrictBuildableLoading = ref(false)
const siteDistrictBuildableError = ref('')
let siteFetchController = null
let siteFetchSeq = 0
let restoredScenario = null
let sitePickController = null
let siteDistrictBuildableController = null

const DAY_LABEL_MAP = { weekday: '工作日', weekend: '周末' }
const PERIOD_LABEL_MAP = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const siteScenarioTag = computed(() => (
  `${DAY_LABEL_MAP[dayType.value] || '工作日'} · ${PERIOD_LABEL_MAP[timePeriod.value] || '上午'}`
))

const siteScenarioSummary = computed(() => (
  `${DAY_LABEL_MAP[dayType.value] || '工作日'}${PERIOD_LABEL_MAP[timePeriod.value] || '上午'}`
))

const siteInternalZones = computed(() => (siteScenarioData.value?.zones || []))

const siteZonesList = computed(() => {
  if (!siteScenarioData.value) return []
  const list = [...siteInternalZones.value]
  const allZone = buildDistrictAllZone(siteScenarioData.value)
  if (allZone) list.push(allZone)
  return list
})

const siteActiveZone = computed(() => (
  siteScenarioData.value ? buildDistrictAllZone(siteScenarioData.value) : null
))

const siteAnalysis = computed(() => gridPanelContext.value?.siteAnalysis || null)

const siteGapAnalysis = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return null
  const hexFeatures = siteAnalysis.value?.hexGrid?.features || []
  const hexFeaturesById = new Map()
  for (const feat of hexFeatures) {
    const gid = feat?.properties?.gridId
    if (gid) hexFeaturesById.set(String(gid), feat)
  }
  return buildDistrictDemandServiceGap({
    gridIds: zone.gridIds || [],
    gridBaselines: data.gridBaselines || {},
    demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
    hexFeaturesById,
  })
})

const siteBufferCandidate = computed(() => siteBufferZone.value || null)

const savedPresetConfigs = shallowRef(new Map())
const siteZoneCandidatesBase = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return []
  const preset = (data.candidates || []).map(candidate => {
    const config = savedPresetConfigs.value.get(candidate.id)
    return config ? { ...candidate, stationConfig: config } : candidate
  })
  const custom = siteCustomCandidates.value
  return enrichCandidatesWithPlanningSignals({
    candidates: [...custom, ...preset],
    demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
    gridBaselines: data.gridBaselines || {},
    checklistByCandidateId: siteChecklistByCandidateId.value,
    zoneGridIds: zone.gridIds || [],
  })
})

const siteHasSavedRange = computed(() => Boolean(siteBufferZone.value || siteCustomCandidates.value.length > 0))

const siteMergedTravelMinutes = computed(() => ({
  ...(siteScenarioData.value?.candidateTravelMinutes || {}),
  ...Object.fromEntries(
    Object.entries(siteCustomTravelById.value)
      .filter(([, result]) => result.scenarioKey === siteScenarioKey.value)
      .map(([id, result]) => [id, scaleTravelMinutesMap(result.minutes, liveTrafficFactor.value)]),
  ),
}))

const siteDemandByGridId = computed(() => {
  const zone = siteActiveZone.value
  if (!zone) return {}
  return buildGridDemandValueMap(zone.gridIds, siteAnalysis.value?.demandSnapshot || null)
})

const siteOptimalRanking = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return { ranked: [], bestCandidateId: null, bestReason: '' }
  return rankOptimalCandidates({
    zoneGridIds: zone.gridIds,
    candidates: siteZoneCandidatesBase.value,
    checklistByCandidateId: siteChecklistByCandidateId.value,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
})

const siteZoneCandidates = computed(() => {
  const gains = new Map()
  for (const { candidate, eligible, evaluation } of siteOptimalRanking.value.ranked) {
    if (!eligible || !siteMergedTravelMinutes.value[candidate.id]) continue
    const { blindGain, replacementGain } = evaluation.coverage
    gains.set(candidate.id, { blindGain, replacementGain, unit: evaluation.demandUnitLabel })
  }
  return siteZoneCandidatesBase.value.map(candidate => ({ ...candidate, gains: gains.get(candidate.id) }))
})

const siteSolverConstraints = computed(() => ({
  maxBudgetWan: siteMaxBudgetWan.value,
  maxTotalTransformerKva: siteMaxTransformerKva.value,
  maxQueueMinutes: siteMaxQueueMinutes.value,
}))

const siteCandidateResources = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return {}
  const substations = serviceMapContext.value?.substationsGeojson || []
  const map = {}
  for (const cand of siteZoneCandidates.value) {
    map[cand.id] = estimateCandidateSitingResources({
      candidate: cand,
      stationConfig: siteStationConfig.value,
      landMode: siteLandMode.value,
      substations,
      zoneGridIds: zone.gridIds,
      gridBaselines: data.gridBaselines,
      demandByGridId: siteDemandByGridId.value,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    })
  }
  return map
})

const siteOptimizeLocalBundle = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return null
  return compareSitingSolvers({
    zoneGridIds: zone.gridIds,
    candidates: siteZoneCandidates.value,
    checklistByCandidateId: siteChecklistByCandidateId.value,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    maxStations: siteMaxStations.value,
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    constraints: siteSolverConstraints.value,
    resourceByCandidateId: siteCandidateResources.value,
    includeExact: true,
  })
})

// 后端 POST /api/siting/optimize 求解结果（本地计算 0ms 瞬时预览，后端返回带约束贪心 + 精确分支定界对照后自动接管）
const siteRemoteOptimizeBundle = ref(null)
let greedySitingController = null

async function syncGreedySitingWithBackend(localSnapshot) {
  greedySitingController?.abort()
  greedySitingController = null
  siteRemoteOptimizeBundle.value = null

  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone || !localSnapshot) return
  // 等权网格仅为本地空间展示，不能当作固定需求提交给后端。
  if (localSnapshot.greedy.evaluation.demandBasis === 'grid_count_fallback') return

  const controller = new AbortController()
  greedySitingController = controller
  try {
    const payload = buildOptimizeSitingPayload({
      zoneGridIds: zone.gridIds,
      candidates: siteZoneCandidates.value,
      checklistByCandidateId: siteChecklistByCandidateId.value,
      gridBaselines: data.gridBaselines,
      candidateTravelMinutes: siteMergedTravelMinutes.value,
      demandByGridId: siteDemandByGridId.value,
      maxStations: siteMaxStations.value,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      constraints: siteSolverConstraints.value,
      resourceByCandidateId: siteCandidateResources.value,
      includeExactComparison: true,
    })
    const remote = await solveOptimizeSitingRemote(payload, { signal: controller.signal })
    if (controller.signal.aborted) return
    siteRemoteOptimizeBundle.value = mergeRemoteOptimizeResult(localSnapshot, remote)
  } catch (error) {
    if (error?.name === 'AbortError') return
    // 后端离线时静默保留本地求解结果，不阻塞页面交互
  }
}

watch(
  siteOptimizeLocalBundle,
  (nextLocal) => {
    void syncGreedySitingWithBackend(nextLocal)
  },
  { immediate: true },
)

const siteOptimizeBundle = computed(() => siteRemoteOptimizeBundle.value || siteOptimizeLocalBundle.value)
const siteGreedyResult = computed(() => siteOptimizeBundle.value?.greedy || null)
const siteExactResult = computed(() => siteOptimizeBundle.value?.exact || null)
const siteSolverComparison = computed(() => siteOptimizeBundle.value?.comparison || null)
const siteRejectedCandidates = computed(() => siteOptimizeBundle.value?.rejectedCandidates || [])

const siteComparisonPlans = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return []
  return buildComparisonPlans({
    zoneGridIds: zone.gridIds,
    candidates: siteZoneCandidates.value,
    checklistByCandidateId: siteChecklistByCandidateId.value,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    greedyResult: siteGreedyResult.value,
    exactResult: siteExactResult.value,
    stagedCandidateIds: siteStagedCandidateIds.value,
    maxStations: siteMaxStations.value,
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
})

const siteStagedCandidates = computed(() => {
  const byId = new Map(siteZoneCandidates.value.map(c => [c.id, c]))
  return siteStagedCandidateIds.value.map(id => byId.get(id)).filter(Boolean)
})

const siteStagedLabels = computed(() => siteStagedCandidates.value.map(c => c.code || c.id))

const siteActivePlan = computed(() => {
  const plans = siteComparisonPlans.value
  if (plans.length === 0) return null
  const matched = plans.find(p => p.key === siteActivePlanKey.value)
  if (matched) return matched
  const firstEligibleSingle = plans.find(p => p.key !== 'baseline' && !p.hasExcluded)
  return firstEligibleSingle || plans[1] || plans[0]
})

const sitePlanCandidates = computed(() => (
  (siteActivePlan.value?.selectedIds || [])
    .map(id => siteZoneCandidates.value.find(candidate => candidate.id === id))
    .filter(Boolean)
))

function syncSiteLayerStateFromMap() {
  const next = demandMapRef.value?.getSiteLayerState?.()
  if (next) {
    siteLayerState.value = next
  }
}

function handleToggleSiteDemandHex() {
  demandMapRef.value?.toggleSiteDemandHex?.()
  syncSiteLayerStateFromMap()
}

function handleToggleSiteServiceVoronoi() {
  demandMapRef.value?.toggleSiteServiceVoronoi?.()
  syncSiteLayerStateFromMap()
}

function handleToggleSiteSubstations() {
  demandMapRef.value?.toggleSiteSubstations?.()
  syncSiteLayerStateFromMap()
}

function handleToggleSiteStations() {
  demandMapRef.value?.toggleStationsVisibility?.()
  syncSiteLayerStateFromMap()
}

function handleToggleSitePoiVisible() {
  demandMapRef.value?.togglePoiVisibility?.()
  syncSiteLayerStateFromMap()
}

function handleToggleSitePoiCategory(categoryId) {
  demandMapRef.value?.togglePoiCategory?.(categoryId)
  syncSiteLayerStateFromMap()
}

function resetSiteSuggestionSelection() {
  selectedSiteSuggestionId.value = null
  siteSuggestionSaveError.value = ''
}

// 退出登录或会话失效时清空民意参考层，避免下一位登录者看到上一会话的缓存数据。
function clearSiteSuggestions() {
  siteSuggestionsController?.abort()
  siteSuggestionsController = null
  siteSuggestionSaveController?.abort()
  siteSuggestionSaveController = null
  siteSuggestionsVisible.value = false
  siteSuggestionsPayload.value = null
  siteSuggestionsLoading.value = false
  siteSuggestionsError.value = ''
  siteSuggestionSaving.value = false
  resetSiteSuggestionSelection()
}

watch(authState, (state) => {
  if (state === 'unauthenticated') clearSiteSuggestions()
})

// 按需拉取 PC 管理员民意快照；每次开启都刷新，便于看到其他管理员刚更新的规划进度。
async function loadSiteSuggestions() {
  siteSuggestionsController?.abort()
  const controller = new AbortController()
  siteSuggestionsController = controller
  siteSuggestionsLoading.value = true
  siteSuggestionsError.value = ''
  try {
    const data = await fetchCollabSiteSuggestions({ signal: controller.signal })
    if (controller.signal.aborted) return
    siteSuggestionsPayload.value = data
  } catch (error) {
    if (!controller.signal.aborted) {
      siteSuggestionsError.value = error?.message || '加载市民建站建议失败'
    }
  } finally {
    if (siteSuggestionsController === controller) {
      siteSuggestionsLoading.value = false
      siteSuggestionsController = null
    }
  }
}

function handleToggleSiteSuggestions() {
  if (siteSuggestionsVisible.value) {
    siteSuggestionsVisible.value = false
    resetSiteSuggestionSelection()
    return
  }
  siteSuggestionsVisible.value = true
  void loadSiteSuggestions()
}

function handleSelectSiteSuggestion(item) {
  if (!item || item.id == null) return
  selectedSiteSuggestionId.value = item.id
  siteSuggestionSaveError.value = ''
}

function handleCloseSiteSuggestionDetail() {
  resetSiteSuggestionSelection()
}

// 保存规划阶段与公开回复，并用后端返回记录就地更新快照与详情卡状态。
async function handleSaveSiteSuggestionProgress(payload) {
  if (!payload || payload.id == null || siteSuggestionSaving.value) return
  siteSuggestionSaveController?.abort()
  const controller = new AbortController()
  siteSuggestionSaveController = controller
  siteSuggestionSaving.value = true
  siteSuggestionSaveError.value = ''
  try {
    const updated = await updateSiteSuggestionProgress(payload.id, {
      progress_stage: payload.progress_stage,
      public_reply: payload.public_reply,
    }, { signal: controller.signal })
    if (controller.signal.aborted) return
    const current = siteSuggestionsPayload.value
    if (current && Array.isArray(current.items)) {
      const items = current.items.map(item => (
        String(item?.id) === String(payload.id)
          ? {
              ...item,
              ...updated,
              wgs84_lng: updated.wgs84_lng ?? item.wgs84_lng,
              wgs84_lat: updated.wgs84_lat ?? item.wgs84_lat,
            }
          : item
      ))
      siteSuggestionsPayload.value = { ...current, items }
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      siteSuggestionSaveError.value = error?.message || '保存规划进度失败'
    }
  } finally {
    if (siteSuggestionSaveController === controller) {
      siteSuggestionSaving.value = false
      siteSuggestionSaveController = null
    }
  }
}

// 三处界面共用当前方案标识。圈选和落点评估期间保留底层对比选项，暂时收起结果和待保存草稿。
const sitePlanStatus = computed(() => {
  if (sitePickOperation.value === 'scan') {
    return { label: '正在圈选', message: '正在筛查圈内可选空地。', hasResult: false }
  }
  if (sitePickOperation.value === 'place') {
    return { label: '正在评估自选 P1', message: '正在计算该落点的选址结果。', hasResult: false }
  }
  if (siteBufferZone.value && siteCustomCandidates.value.length === 0) {
    if (siteBufferZone.value.feasible === false) {
      return { label: '圈选 · 暂无可选落点', message: '可调整参数或重新圈选。', hasResult: false }
    }
    return { label: '圈选 · 等待落点', message: '请在地图蓝色区域内选择新站位置。', hasResult: false }
  }
  if (siteLoading.value) {
    return { label: '正在加载选址情景', hasResult: false }
  }
  if (siteError.value || !siteActivePlan.value) {
    return { label: '暂无选址结果', message: siteError.value, hasResult: false }
  }

  const placed = siteCustomCandidates.value[0]
  if (siteBufferZone.value && placed?.feasible === false) {
    return { label: '自选 P1 · 待调整', message: '可查看右侧详情，或在蓝色区域内重新选点。', hasResult: false }
  }

  const candidates = sitePlanCandidates.value
  let label = '现状基线'
  if (siteActivePlan.value?.isStagedCustom && candidates.length > 0) {
    const codes = candidates.map(c => c.code || c.id).join(' + ')
    label = `当前方案（已选 ${candidates.length} 站：${codes}）`
  } else if (candidates.length === 1) {
    const [candidate] = candidates
    const source = candidate.sourceType === 'custom_map_pick' ? '自选' : '预设'
    label = `${source} ${candidate.code}`
    if (candidate.gridId) label += ` · ${candidate.gridId}`
  } else if (candidates.length > 1) {
    label = `组合方案 ${siteActivePlan.value.label}`
  }
  return { label, hasResult: true }
})

const siteSelectedCandidate = computed(() => {
  const list = siteZoneCandidates.value
  if (list.length === 0) return null
  return list.find(c => c.id === siteSelectedCandidateId.value) || list[0]
})

// N6：当前选中候选点匹配的 candidate_plot 踏勘记录（无匹配返回 null，抽屉整栏不渲染）
const siteSelectedPlotSurvey = computed(() => (
  matchCandidatePlotSurvey(siteSelectedCandidate.value, siteCollabSurveys.value)
))

// N7：待审 EPC 速勘列表（剔除已本地转候选的速勘点）
const sitePendingEpcSurveys = computed(() => extractPendingEpcSurveys(siteCollabSurveys.value).filter(
  survey => !sitePromotedEpcSurveyIds.value.includes(String(survey?.survey_id || survey?.id || '')),
))

const siteSelectedCandidateImpact = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  const cand = siteSelectedCandidate.value
  if (!data || !zone || !cand) return null
  const verification = evaluateCandidateVerification(cand, siteChecklistByCandidateId.value[cand.id])
  return buildCandidateImpactSummary({
    candidate: cand,
    verification,
    zoneGridIds: zone.gridIds,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
})

// 单站详情和单站方案共用同一套测算，分别传入正在查看的候选点、方案选中的候选点。
function buildCandidatePostImpact(candidate) {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone || !candidate || candidate.feasible === false) return null
  return buildSitePostConstructionImpact({
    candidate,
    stationConfig: siteStationConfig.value,
    zoneGridIds: zone.gridIds,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
    stations: serviceMapContext.value?.stations || [],
    roadSpeedsGeojson: serviceMapContext.value?.rawRoadSpeeds || null,
    dayType: dayType.value,
    timePeriod: timePeriod.value,
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
}

const sitePostImpact = computed(() => buildCandidatePostImpact(siteSelectedCandidate.value))

const sitePlanSingleImpact = computed(() => {
  if (!sitePlanStatus.value.hasResult || sitePlanCandidates.value.length !== 1) return null
  const [candidate] = sitePlanCandidates.value
  if (candidate.id === siteSelectedCandidate.value?.id) return sitePostImpact.value
  return buildCandidatePostImpact(candidate)
})

const sitePlanStationRelief = computed(() => {
  if (!sitePlanStatus.value.hasResult) return null
  const candidates = sitePlanCandidates.value
  if (candidates.length === 0) return { status: 'baseline' }
  if (siteActivePlan.value.hasExcluded) return { status: 'unavailable' }

  const stationContext = serviceMapContext.value
  const demandSnapshot = siteAnalysis.value?.demandSnapshot
  if (stationContext.error || gridPanelContext.value?.poiError) return { status: 'unavailable' }
  if (!stationContext.stationsLoaded || !demandSnapshot?.poisLoaded) return { status: 'loading' }
  if (candidates.length === 1) return sitePlanSingleImpact.value?.relief || { status: 'unavailable' }

  return computePlanStationRelief({
    candidates,
    stationConfig: siteStationConfig.value,
    zoneGridIds: siteActiveZone.value?.gridIds,
    gridBaselines: siteScenarioData.value?.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandSnapshot,
    stations: stationContext.stations,
    dayType: dayType.value,
    timePeriod: timePeriod.value,
  })
})

const planFinanceCandidateKey = computed(() => {
  const candidates = sitePlanCandidates.value
  if (candidates.length < 2 || siteActivePlan.value?.hasExcluded) return ''
  return JSON.stringify(candidates.map(candidate => candidate.id))
})

watch(
  [activeTab, authState, planFinanceCandidateKey, planFinanceRetry, activeRegionId, regionRevision],
  async ([tab, auth, candidateKey], _previous, onCleanup) => {
    if (tab !== 'sites' || auth !== 'authenticated' || !candidateKey) {
      planFinanceRoutes.value = null
      return
    }

    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    planFinanceRoutes.value = { candidateKey, status: 'loading' }
    const candidates = sitePlanCandidates.value

    const regionId = activeRegionId.value
    try {
      const results = await Promise.all(PLAN_FINANCE_SCENARIOS.map(async ({ key }) => {
        const cacheKey = `${regionId}::${key}`
        let data = siteScenarioCache.get(cacheKey)
        if (!data) {
          data = await fetchSiteSelectionScenario(key, { region: regionId, signal })
          if (!signal.aborted && regionId === activeRegionId.value) {
            siteScenarioCache.set(cacheKey, data)
          }
        }
        const travelMinutes = { ...data.candidateTravelMinutes }
        for (const candidate of candidates) {
          if (candidate.sourceType !== 'custom_map_pick') continue
          const cached = siteCustomTravelById.value[candidate.id]
          if (cached?.scenarioKey === key) {
            travelMinutes[candidate.id] = cached.minutes
            continue
          }
          const result = await evaluateSiteSelectionPoint({
            lng: candidate.coordinates[0],
            lat: candidate.coordinates[1],
            radiusM: candidate.searchRadiusM || siteSearchRadiusM.value,
            stationClearanceM: candidate.stationClearanceM ?? siteStationClearanceM.value,
            maxLandPricePerM2: siteMaxLandPricePerM2.value,
            stationConfig: candidate.stationConfig || siteStationConfig.value,
            pinExact: true,
            scenarioKey: key,
            region: regionId,
            signal,
          })
          if (result.feasible === false) throw new Error('自选站未通过全天车程核验')
          travelMinutes[candidate.id] = result.travelMinutes || {}
        }
        return [key, { gridBaselines: data.gridBaselines, candidateTravelMinutes: travelMinutes }]
      }))
      if (!signal.aborted) {
        planFinanceRoutes.value = { candidateKey, status: 'ready', scenarios: Object.fromEntries(results) }
      }
    } catch {
      if (signal.aborted) return
      planFinanceRoutes.value = { candidateKey, status: 'failed' }
      controller.abort()
    }
  },
)

const sitePlanInvestment = computed(() => {
  if (!sitePlanStatus.value.hasResult || siteActivePlan.value.hasExcluded) return null
  const candidates = sitePlanCandidates.value
  if (candidates.length === 1) return sitePlanSingleImpact.value?.loadEcon || null
  const demandSnapshot = siteAnalysis.value?.demandSnapshot || null
  const routes = planFinanceRoutes.value
  let financeStatus = 'loading'
  let financeScenarios = null
  if (gridPanelContext.value?.poiError) {
    financeStatus = 'unavailable'
  } else if (routes?.candidateKey === planFinanceCandidateKey.value) {
    if (routes.status === 'failed') financeStatus = 'failed'
    if (routes.status === 'ready' && demandSnapshot?.poisLoaded) financeScenarios = routes.scenarios
  }
  return computePlanInvestment({
    candidates,
    stationConfig: siteStationConfig.value,
    demandSnapshot,
    dayType: dayType.value,
    zoneGridIds: siteActiveZone.value?.gridIds,
    financeScenarios,
    financeStatus,
  })
})

// 底部看板专用：按当前激活建设方案（现状 / 仅建 P1 / 仅建 A / 组合）实时计算空间覆盖与公平性对比
const siteActivePlanSpatialImpact = computed(() => {
  if (!sitePlanStatus.value.hasResult) return null
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  const plan = siteActivePlan.value
  if (!data || !zone) return null
  return computeSpatialCoverageAndEquity({
    zoneGridIds: zone.gridIds,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
    selectedCandidateIds: plan?.selectedIds || [],
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
})

// 个人选址工作台大面板（Carrow）实时数据聚合：
// 直接复用主工作区真实情景、六边形需求快照、既有站点与当前激活新增方案，绝不独立造假数据；
// 当尚未新增站点时，仅输出真实现状基线指标与既有站点，不虚构任何新增点或增量收益。
const siteBaselineSpatialImpact = computed(() => {
  const data = siteScenarioData.value
  const zone = siteActiveZone.value
  if (!data || !zone) return null
  return computeSpatialCoverageAndEquity({
    zoneGridIds: zone.gridIds,
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    demandSnapshot: siteAnalysis.value?.demandSnapshot || null,
    selectedCandidateIds: [],
    travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
  })
})

const profileWorkspaceSummary = computed(() => {
  const selectedIds = sitePlanStatus.value.hasResult
    ? (siteActivePlan.value?.selectedIds || [])
    : []
  const hasAddedStations = selectedIds.length > 0
  const addedStations = hasAddedStations ? (sitePlanCandidates.value || []) : []
  const relievedStations = hasAddedStations
    ? (sitePlanStationRelief.value?.relievedStations || [])
    : []

  return {
    regionName: activeRegionMeta.value?.name || activeRegionId.value,
    scenarioLabel: siteScenarioTag.value || '工作日 · 上午',
    planTitle: hasAddedStations
      ? (siteActivePlan.value?.label || sitePlanStatus.value.title || '当前新增方案')
      : '现状基线（未新增站点）',
    hasAddedStations,
    thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    maxStations: siteMaxStations.value,
    spatialImpact: hasAddedStations
      ? (siteActivePlanSpatialImpact.value || siteBaselineSpatialImpact.value)
      : siteBaselineSpatialImpact.value,
    addedStations,
    relievedStations,
    investment: hasAddedStations ? sitePlanInvestment.value : null,
    solverComparison: hasAddedStations ? siteSolverComparison.value : null,
    currentDraft: hasAddedStations ? siteCurrentPlanDraft.value : null,
    hexGridGeojson: siteAnalysis.value?.hexGrid || null,
    demandDetailsByGridId: siteAnalysis.value?.demandSnapshot?.detailsByGridId || null,
    existingStations: serviceMapContext.value.stations || [],
  }
})

// 方案库弹窗草稿：把当前地图情景、预算、已选候选点、覆盖率（0..1）与完整评估快照打包透传给 SitePlansModal 与评估报告
const siteCurrentPlanDraft = computed(() => {
  if (!sitePlanStatus.value.hasResult) return null
  const spatial = siteActivePlanSpatialImpact.value
  const decision = siteDecisionImpact.value
  const invest = sitePlanInvestment.value
  const rawPct = spatial?.afterCoveragePct
  const coverageRate = Number.isFinite(rawPct)
    ? Math.max(0, Math.min(1, Number((rawPct / 100).toFixed(4))))
    : null
  const selectedIds = siteActivePlan.value.selectedIds
  const substations = serviceMapContext.value?.substationsGeojson || []
  const snapshotCandidates = sitePlanCandidates.value
    .map(cand => {
      const cfg = cand.stationConfig || siteStationConfig.value
      const capexBreakdown = estimateCandidateCapexBreakdown({
        candidate: cand,
        stationConfig: cfg,
        landMode: siteLandMode.value,
        substations,
      })
      const capexTotalWan = Number.isFinite(capexBreakdown?.capexWan)
        ? capexBreakdown.capexWan
        : (cand.estimatedTotalCostWan ?? null)
      return {
        id: cand.id,
        name: cand.name || cand.shortName || cand.id,
        coordinates: Array.isArray(cand.coordinates) ? cand.coordinates : null,
        isCustom: cand.sourceType === 'custom_map_pick' || String(cand.id).startsWith('custom_'),
        searchRadiusM: cand.searchRadiusM || siteSearchRadiusM.value,
        stationConfig: cfg,
        capexTotalWan,
        estimatedTotalCostWan: capexTotalWan,
      }
    })

  const totalTransformerKva = snapshotCandidates.reduce(
    (sum, item) => sum + (Number(item?.stationConfig?.transformerKva) || 0),
    0,
  )
  // 先基于全量受分流老站计算总数与解压站数，再取前 6 项供报告明细展示，避免统计截断
  const allRelievedRows = (decision?.neighbors?.list || sitePlanStationRelief.value?.relievedStations || [])
    .map(st => ({
      id: st.id,
      name: st.name,
      beforeLoadPct: st.beforeLoadPct ?? null,
      afterLoadPct: st.afterLoadPct ?? null,
      loadDropPct: st.loadDropPct ?? null,
      queueDropMin: st.queueDropMin ?? null,
    }))
  const relievedRows = allRelievedRows.slice(0, 6)

  const dailyAddedKwh = invest?.financeStatus === 'ready'
    ? (Number.isFinite(invest.dailyAddedKwh) ? invest.dailyAddedKwh : null)
    : (Number.isFinite(decision?.finance?.dailyAddedKwh) ? decision.finance.dailyAddedKwh : null)
  const annualNetRevenueWan = invest?.financeStatus === 'ready'
    ? (Number.isFinite(invest.annualNetRevenueWan) ? invest.annualNetRevenueWan : null)
    : (Number.isFinite(decision?.finance?.annualNetRevenueWan) ? decision.finance.annualNetRevenueWan : null)
  const hasStaticPayback = invest?.financeStatus === 'ready' && Number.isFinite(invest.paybackYears)
  const paybackMode = hasStaticPayback ? 'static' : (Number.isFinite(decision?.finance?.dynamicPaybackYears) ? 'dynamic' : 'static')
  const paybackYears = hasStaticPayback
    ? invest.paybackYears
    : (Number.isFinite(decision?.finance?.dynamicPaybackYears) ? decision.finance.dynamicPaybackYears : null)

  return {
    regionId: activeRegionId.value,
    scenario: `${dayType.value}_${timePeriod.value}`,
    scenarioLabel: siteScenarioTag.value,
    thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    maxStations: Math.max(1, Math.min(20, Math.max(siteMaxStations.value, selectedIds.length))),
    selectedCandidateIds: selectedIds,
    coverageRate,
    snapshot: {
      regionName: activeRegionMeta.value?.name || activeRegionId.value,
      coverage: {
        ...siteActivePlan.value.evaluation.coverage,
        reliabilityPending: Boolean(siteReliabilityNotice.value),
        basis: siteActivePlan.value.evaluation.demandBasis,
        region: activeRegionId.value,
        scenario: siteScenarioKey.value,
        thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
        assetVersion: activeRegionMeta.value?.asset_version ?? 'baseline',
        trafficSource: liveTrafficFactorInfo.value.basis,
        trafficFactor: liveTrafficFactor.value,
      },
      stationConfig: siteStationConfig.value,
      candidates: snapshotCandidates,
      constraints: {
        maxBudgetWan: siteMaxBudgetWan.value,
        maxTotalTransformerKva: siteMaxTransformerKva.value,
        maxQueueMinutes: siteMaxQueueMinutes.value,
        landModeLabel: decision?.landModeLabel || siteLandMode.value,
        landMode: siteLandMode.value,
        maxLandPricePerM2: siteMaxLandPricePerM2.value,
        stationClearanceM: siteStationClearanceM.value,
      },
      metrics: {
        baselineCoveragePct: Number.isFinite(spatial?.beforeCoveragePct) ? spatial.beforeCoveragePct : null,
        afterCoveragePct: Number.isFinite(rawPct) ? rawPct : null,
        addedCoveragePct: Number.isFinite(spatial?.gainPctPoints) ? spatial.gainPctPoints : null,
        blindClearedCount: Number.isFinite(spatial?.newlyCoveredGridCount) ? spatial.newlyCoveredGridCount : null,
        remainingBlindCount: Number.isFinite(spatial?.afterBlindCount) ? spatial.afterBlindCount : null,
        beforeGini: Number.isFinite(spatial?.beforeGini) ? spatial.beforeGini : null,
        afterGini: Number.isFinite(spatial?.afterGini) ? spatial.afterGini : null,
        giniDelta: Number.isFinite(spatial?.giniDelta) ? spatial.giniDelta : null,
        savedJourneyMin: Number.isFinite(decision?.journey?.savedTotalMin) ? decision.journey.savedTotalMin : null,
        totalCapexWan: Number.isFinite(invest?.totalCapexWan)
          ? invest.totalCapexWan
          : (Number.isFinite(decision?.finance?.totalCapexWan) ? decision.finance.totalCapexWan : null),
        totalTransformerKva: totalTransformerKva > 0 ? totalTransformerKva : null,
        dailyAddedKwh,
        annualNetRevenueWan,
        paybackYears,
        paybackMode,
        irrPct: Number.isFinite(decision?.finance?.irrPct) ? decision.finance.irrPct : null,
        breakEvenDailyKwhPerGun: Number.isFinite(decision?.finance?.breakEvenDailyKwhPerGun)
          ? decision.finance.breakEvenDailyKwhPerGun
          : null,
        npv10Wan: Number.isFinite(decision?.finance?.npv10Wan) ? decision.finance.npv10Wan : null,
        paybackRangeYears: decision?.finance?.paybackRangeYears
          ? { ...decision.finance.paybackRangeYears }
          : null,
        financeAssumptions: decision?.finance?.assumptions
          ? { ...decision.finance.assumptions }
          : null,
        relievedStationCount: allRelievedRows.length,
        overloadRelievedCount: allRelievedRows.filter(st => st.beforeLoadPct >= 80 && st.afterLoadPct < 80).length,
        relievedStations: relievedRows,
        isGreedyOptimal: siteSolverComparison.value?.isGreedyOptimal ?? null,
        optimalityGapRatePct: siteSolverComparison.value?.optimalityGapRatePct ?? null,
        rejectedCount: siteRejectedCandidates.value?.length ?? 0,
      },
    },
  }
})

// L5 敏感性分析输入包：复用当前片区范围、L01 耗时矩阵、S04 需求权重与三模式全口径 CAPEX
const siteSensitivityInput = computed(() => {
  const data = siteScenarioData.value
  if (!data?.gridBaselines) return null
  const substations = serviceMapContext.value?.substationsGeojson || []
  const activeZone = siteActiveZone.value
  const zoneGridIds = activeZone && !activeZone.isDistrictAll && Array.isArray(activeZone.gridIds)
    ? activeZone.gridIds
    : null
  const costedCandidates = siteZoneCandidates.value.map(cand => {
    const cfg = cand.stationConfig || siteStationConfig.value
    const capex = estimateCandidateCapexBreakdown({
      candidate: cand,
      stationConfig: cfg,
      landMode: siteLandMode.value,
      substations,
    })
    return {
      ...cand,
      capexTotalWan: Number.isFinite(capex?.capexWan) ? capex.capexWan : cand.estimatedTotalCostWan,
    }
  })
  const fallbackCapex = estimateCandidateCapexBreakdown({
    candidate: {},
    stationConfig: siteStationConfig.value,
    landMode: siteLandMode.value,
    substations,
  })
  return {
    gridBaselines: data.gridBaselines,
    candidateTravelMinutes: siteMergedTravelMinutes.value,
    demandByGridId: siteDemandByGridId.value,
    candidates: costedCandidates,
    zoneGridIds,
    thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    maxBudgetWan: siteMaxBudgetWan.value,
    defaultCapexWan: Number.isFinite(fallbackCapex?.capexWan)
      ? fallbackCapex.capexWan
      : (Number(siteStationConfig.value?.equipmentCostWan) || 110),
  }
})

// 底部看板专用：聚焦「建设所在六边形及周边可影响局域」（不按全区稀释），量化真实局部减压幅度与 8 方位主减压方向
const siteLocalHexImpact = computed(() => {
  if (!sitePlanStatus.value.hasResult) return null
  const spatial = siteActivePlanSpatialImpact.value
  const planCandidates = sitePlanCandidates.value
  const currentCand = siteSelectedCandidate.value
  const anchorCandidate = planCandidates.find(c => c.id === currentCand?.id)
    || planCandidates[0]
    || currentCand
    || null
  if (!anchorCandidate) return null

  return computeLocalHexImpact({
    anchorCandidate,
    planCandidates,
    hexGridGeojson: siteAnalysis.value?.hexGrid || null,
    spatialImpact: spatial,
    stations: serviceMapContext.value?.stations || [],
    stationConfig: siteStationConfig.value,
  })
})

const siteCurtainEnabled = computed(() => Boolean(
  sitePlanStatus.value.hasResult
  && sitePlanCandidates.value.length > 0
  && siteLocalHexImpact.value,
))

// 建后五维综合决策指标（旅程耗时、老站复活/蚕食、因果流构成、21座变电站外线与三模式10年折现NPV）
const siteDecisionImpact = computed(() => {
  if (!sitePlanStatus.value.hasResult || sitePlanCandidates.value.length === 0) return null
  return buildSiteDecisionImpact({
    candidates: sitePlanCandidates.value,
    stationConfig: siteStationConfig.value,
    landMode: siteLandMode.value,
    spatialImpact: siteActivePlanSpatialImpact.value,
    localImpact: siteLocalHexImpact.value,
    stationRelief: sitePlanStationRelief.value,
    investment: sitePlanInvestment.value,
    substations: serviceMapContext.value?.substationsGeojson || [],
    financeAssumptions: siteFinanceAssumptions.value,
  })
})

function handleToggleSiteCurtain(forceNext = null) {
  if (!siteCurtainEnabled.value) {
    siteCurtainOpen.value = false
    return
  }
  const next = typeof forceNext === 'boolean' ? forceNext : !siteCurtainOpen.value
  if (next === siteCurtainOpen.value) return
  if (next) {
    sitePanelsBeforeCurtain = {
      left: siteLeftIslandOpen.value,
      right: siteDrawerOpen.value,
    }
    siteLeftIslandOpen.value = false
    siteDrawerOpen.value = false
    siteCurtainOpen.value = true
  } else {
    siteCurtainOpen.value = false
    siteLeftIslandOpen.value = sitePanelsBeforeCurtain.left
    siteDrawerOpen.value = sitePanelsBeforeCurtain.right
  }
}

watch(
  () => [activeTab.value, siteCurtainEnabled.value, Boolean(serviceMapContext.value?.is3DMode)],
  ([tab, enabled, in3D]) => {
    if (siteCurtainOpen.value && (tab !== 'sites' || !enabled || in3D)) {
      siteCurtainOpen.value = false
      siteLeftIslandOpen.value = sitePanelsBeforeCurtain.left
      siteDrawerOpen.value = sitePanelsBeforeCurtain.right
    }
  },
)

const siteShowRightDrawer = computed(() => (
  Boolean(siteInspectedImpact.value || (siteDrawerOpen.value && (siteSelectedCandidateImpact.value || siteSelectedContourRegion.value)))
))

// 选点后查看周边可用停车载体（地上公共停车场 + 地下车库/地下室，不作前置过滤约束）
const siteSelectedNearbyCarriers = computed(() => {
  const cand = siteSelectedCandidate.value
  if (!cand) return null
  if (cand.nearbyCarriers) return cand.nearbyCarriers
  return findNearbyParkingCarriers(cand.coordinates, gridPanelContext.value?.rawPoisWgs84, 450)
})

const siteMapPayload = computed(() => ({
  loading: siteLoading.value,
  error: siteError.value,
  scenarioTag: siteScenarioTag.value,
  scenarioSummary: siteScenarioSummary.value,
  zone: siteActiveZone.value,
  gapAnalysis: siteGapAnalysis.value,
  activeGapTierFilter: siteActiveGapTierFilter.value,
  activeBlankSpotGridId: siteActiveBlankSpotGridId.value,
  bufferFitKey: siteBufferFitKey.value,
  bufferZone: siteBufferZone.value,
  stationConfig: siteStationConfig.value,
  candidates: siteZoneCandidates.value,
  bestCandidateId: siteOptimalRanking.value.bestCandidateId || '',
  checklistByCandidateId: siteChecklistByCandidateId.value,
  activePlan: sitePlanStatus.value.hasResult ? siteActivePlan.value : null,
  stagedCandidateIds: siteStagedCandidateIds.value,
  selectedCandidateId: siteSelectedCandidate.value?.id || '',
  selectedContourRegion: siteSelectedContourRegion.value,
  relievedStations: sitePlanStationRelief.value?.relievedStations || [],
  pickMode: sitePickMode.value,
  hasSavedRange: siteHasSavedRange.value,
  contourViewMode: siteContourViewMode.value,
  searchRadiusM: siteSearchRadiusM.value,
  pickingLoading: sitePickingLoading.value,
  pickError: sitePickError.value,
  districtBuildable: siteDistrictBuildable.value,
  districtBuildableLoading: siteDistrictBuildableLoading.value,
  districtBuildableError: siteDistrictBuildableError.value,
  mapMode: siteMapMode.value,
  showDistrictBuildable: siteMapMode.value === 'blank_spots',
  curtainOpen: siteCurtainOpen.value && siteCurtainEnabled.value,
  localImpact: siteLocalHexImpact.value,
  decisionImpact: siteDecisionImpact.value,
  spatialImpact: siteActivePlanSpatialImpact.value,
  curtainLeftOffsetPx: siteLeftIslandOpen.value ? 404 : 66,
  curtainRightOffsetPx: siteShowRightDrawer.value ? 364 : 18,
}))

async function loadDistrictBuildableOverview() {
  if (activeTab.value !== 'sites' || siteMapMode.value !== 'blank_spots') return
  siteDistrictBuildableController?.abort()
  const controller = new AbortController()
  siteDistrictBuildableController = controller
  siteDistrictBuildableLoading.value = true
  siteDistrictBuildableError.value = ''

  try {
    const regionId = activeRegionId.value
    const data = await fetchDistrictBuildableOverview({
      scenarioKey: `${dayType.value}_${timePeriod.value}`,
      stationClearanceM: siteStationClearanceM.value,
      stationTier: siteStationConfig.value?.tier || 'standard',
      excludeBuildings: true,
      avoidCongestedRoads: false,
      region: regionId,
      signal: controller.signal,
    })
    if (controller.signal.aborted || regionId !== activeRegionId.value) return
    siteDistrictBuildable.value = data
  } catch (error) {
    if (controller.signal.aborted) return
    siteDistrictBuildableError.value = error?.message || '全区可建空间加载失败'
  } finally {
    if (!controller.signal.aborted) {
      siteDistrictBuildableLoading.value = false
    }
  }
}

watch(
  [
    activeTab,
    siteMapMode,
    dayType,
    timePeriod,
    () => siteStationConfig.value?.tier || 'standard',
    siteStationClearanceM,
    activeRegionId,
    regionRevision,
  ],
  ([tab, mode]) => {
    if (tab === 'sites' && mode === 'blank_spots') {
      void loadDistrictBuildableOverview()
    }
  },
  { immediate: true },
)

async function refreshCustomCandidateForScenario(scenarioKey, signal) {
  const candidates = siteCustomCandidates.value
  if (!candidates.length) return
  const pending = candidates.filter(
    cand => Array.isArray(cand?.coordinates)
      && cand.coordinates.length >= 2
      && siteCustomTravelById.value[cand.id]?.scenarioKey !== scenarioKey,
  )
  if (!pending.length) return
  const regionId = activeRegionId.value
  const settled = await Promise.allSettled(
    pending.map(async candidate => {
      const result = await evaluateSiteSelectionPoint({
        lng: candidate.coordinates[0],
        lat: candidate.coordinates[1],
        radiusM: candidate.searchRadiusM || siteSearchRadiusM.value,
        stationClearanceM: siteStationClearanceM.value,
        maxLandPricePerM2: siteMaxLandPricePerM2.value,
        pinExact: true,
        stationConfig: candidate.stationConfig || siteStationConfig.value,
        scenarioKey,
        region: regionId,
        signal,
      })
      return { id: candidate.id, minutes: result.travelMinutes || {} }
    }),
  )
  if (signal.aborted || regionId !== activeRegionId.value || scenarioKey !== siteScenarioKey.value) return
  const currentIds = new Set(siteCustomCandidates.value.map(c => c.id))
  const nextTravel = {}
  for (const [id, entry] of Object.entries(siteCustomTravelById.value)) {
    if (currentIds.has(id) && entry?.scenarioKey === scenarioKey) {
      nextTravel[id] = entry
    }
  }
  for (const item of settled) {
    if (item.status === 'fulfilled' && currentIds.has(item.value.id)) {
      nextTravel[item.value.id] = { scenarioKey, minutes: item.value.minutes }
    }
  }
  siteCustomTravelById.value = nextTravel
}

async function loadSiteSelectionData() {
  siteFetchController?.abort()
  const controller = new AbortController()
  siteFetchController = controller
  const requestId = ++siteFetchSeq
  const scenarioKey = siteScenarioKey.value

  const regionId = activeRegionId.value
  const cacheKey = `${regionId}::${scenarioKey}`

  siteLoading.value = true
  siteError.value = ''

  try {
    const data = await fetchSiteSelectionScenario(scenarioKey, { region: regionId, signal: controller.signal })
    if (requestId !== siteFetchSeq || regionId !== activeRegionId.value) return
    siteScenarioCache.set(cacheKey, data)
    rawSiteScenarioData.value = data

    const zones = [...(data.zones || []), buildDistrictAllZone(data)].filter(Boolean)
    if (!zones.some(z => z.id === siteActiveZoneId.value)) {
      siteActiveZoneId.value = zones[0]?.id || 'zone_north'
    }
    const zone = zones.find(z => z.id === siteActiveZoneId.value) || zones[0]
    const validIds = new Set([
      ...(zone?.candidateIds || []),
      ...siteCustomCandidates.value.map(c => c.id),
    ])
    if (zone && !validIds.has(siteSelectedCandidateId.value)) {
      siteSelectedCandidateId.value = zone.candidateIds[0] || ''
    }
    await refreshCustomCandidateForScenario(scenarioKey, controller.signal)
  } catch (error) {
    if (error?.name === 'AbortError' || requestId !== siteFetchSeq) return
    siteError.value = error?.message || '加载新增选址情景数据失败'
  } finally {
    if (requestId === siteFetchSeq) {
      siteLoading.value = false
    }
  }
}



function handleSelectSiteZone(zoneId) {
  if (!zoneId || zoneId === siteActiveZoneId.value) return
  siteActiveZoneId.value = zoneId
  const nextZone = siteZonesList.value.find(z => z.id === zoneId)
  if (nextZone) {
    siteMaxStations.value = nextZone.defaultBudget || 2
    const nextCustom = siteCustomCandidates.value.find(c => nextZone.isDistrictAll || c.zoneId === zoneId)
    siteSelectedCandidateId.value = nextCustom?.id || nextZone.candidateIds?.[0] || ''
    siteSelectedContourRegion.value = null
    siteActivePlanKey.value = ''
  }
}

function handleToggleSiteIndex() {
  handleResetSitePlan()
  demandMapRef.value?.resetDistrictView?.()
}

function handleChangeSiteMaxStations(nextCount) {
  const upper = siteActiveZone.value?.maxRecommendedBudget || 5
  siteMaxStations.value = Math.max(1, Math.min(upper, Number(nextCount) || 1))
}

function handleGenerateSitePlan() {
  const greedy = siteGreedyResult.value
  const bestId = siteOptimalRanking.value.bestCandidateId

  let plan
  if (greedy?.selectedIds.length > 0) {
    plan = siteComparisonPlans.value.find(p => (
      p.selectedIds.length === greedy.selectedIds.length
      && p.selectedIds.every((id, idx) => id === greedy.selectedIds[idx])
    ))
  }
  handleSelectSitePlan(plan?.key || (bestId ? `only_${bestId}` : 'baseline'), { showCandidate: true })
}

function handleSelectSitePlan(key, { showCandidate = false } = {}) {
  const plan = siteComparisonPlans.value.find(item => item.key === key)
  if (!plan) return

  siteActivePlanKey.value = key
  siteSelectedContourRegion.value = null
  const candidate = sitePlanCandidates.value[0]
  if (!candidate) {
    siteDrawerOpen.value = false
    return
  }
  siteSelectedCandidateId.value = candidate.id
  if (showCandidate || siteDrawerOpen.value) {
    siteDrawerOpen.value = true
    demandMapRef.value?.focusSiteCandidate?.(candidate)
  }
}

function handleResetSitePlan() {
  savedPresetConfigs.value = new Map()
  siteStagedCandidateIds.value = []
  handleClearSiteBuffer()
  siteChecklistByCandidateId.value = {}
  sitePickMode.value = false
  siteActiveGapTierFilter.value = 'all'
  siteActiveBlankSpotGridId.value = ''
  siteSearchRadiusM.value = 1000
  siteStationClearanceM.value = DEFAULT_SITE_STATION_CLEARANCE_M
  siteMaxLandPricePerM2.value = null
  siteStationConfig.value = computeStationConfigMetrics({ tier: 'standard', gunCount: 10, gunPowerKw: 120 })
  siteMaxBudgetWan.value = null
  siteMaxTransformerKva.value = null
  siteMaxQueueMinutes.value = null
  siteMaxStations.value = 2
  siteSelectedCandidateId.value = siteActiveZone.value?.candidateIds?.[0] || ''
  siteActivePlanKey.value = ''
}

const restoreMessage = ref('')
const restoreController = shallowRef(null)
function cancelPlanRestore() {
  restoreController.value?.abort()
  restoreController.value = null
  restoreMessage.value = ''
}

watch([sitePlansModalOpen, activeRegionId, regionRevision, activeTab, authState], cancelPlanRestore, { flush: 'sync' })

async function handleApplySavedPlan(plan) {
  cancelPlanRestore()
  const controller = new AbortController()
  restoreController.value = controller
  restoreMessage.value = '正在核对站点和约束…'
  try {
    const next = await prepareSavedPlan(plan, availableRegions.value, controller.signal)
    if (controller.signal.aborted || restoreController.value !== controller) return
    restoreController.value = null
    siteFetchController?.abort()
    siteFetchSeq += 1
    siteLoading.value = false
    if (siteCurtainOpen.value) handleToggleSiteCurtain(false)
    if (activeTab.value !== 'sites') selectTab('sites')
    if (plan.region !== activeRegionId.value) handleSelectRegion(plan.region)
    else handleResetSitePlan()
    const [day, ...period] = plan.scenario.split('_')
    dayType.value = day
    changeTimePeriod(period.join('_'))
    restoredScenario = next.data
    rawSiteScenarioData.value = next.data
    // 情景切换的 watch 不应再请求一次并覆盖刚核验过的站点。
    nextTick(() => { restoredScenario = null })
    siteScenarioCache.set(`${plan.region}::${plan.scenario}`, next.data)
    siteError.value = ''
    siteMaxBudgetWan.value = next.constraints.budget
    siteMaxTransformerKva.value = next.constraints.transformer
    siteMaxQueueMinutes.value = next.constraints.queue
    siteStationClearanceM.value = next.constraints.clearance
    siteMaxLandPricePerM2.value = next.constraints.landPrice
    siteLandMode.value = next.constraints.landMode
    savedPresetConfigs.value = next.configs
    siteStationConfig.value = next.config
    siteMaxStations.value = next.maxStations
    siteCustomCandidates.value = next.custom
    siteCustomTravelById.value = next.travel
    siteStagedCandidateIds.value = next.ids
    siteActivePlanKey.value = next.ids.length ? 'staged_current' : 'baseline'
    siteSelectedCandidateId.value = next.ids[0] || ''
    siteDrawerOpen.value = next.ids.length > 0
    sitePlansModalOpen.value = false
    sitePickHint.value = plan.threshold_minutes === FIXED_SITE_TRAVEL_LIMIT_MIN
      ? `已加载「${plan.name}」`
      : `已按 10 分钟重算「${plan.name}」副本，另存后入库，原方案未修改`
    if (liveTrafficVisible.value) sitePickHint.value += ' · 当前按实时路况重算'
    const first = siteZoneCandidates.value.find(c => c.id === next.ids[0])
    if (first) demandMapRef.value?.focusSiteCandidate?.(first)
  } catch (error) {
    if (restoreController.value !== controller || controller.signal.aborted) return
    restoreMessage.value = error?.message || '加载失败，原工作台未改变'
    restoreController.value = null
  }
}

function handleClearSiteBuffer() {
  sitePickController?.abort()
  sitePickController = null
  sitePickOperation.value = ''
  siteBufferZone.value = null
  // 清除缓冲区时保留用户已加入「当前方案」的自选站点，仅剥离缓冲区轮廓覆盖物
  const stagedSet = new Set(siteStagedCandidateIds.value)
  const keptCustom = siteCustomCandidates.value
    .filter(c => stagedSet.has(c.id))
    .map(c => ({
      ...c,
      clickCoordinates: null,
      contourRegions: [],
      buildableGeometry: null,
    }))
  siteCustomCandidates.value = keptCustom
  const nextTravel = {}
  for (const c of keptCustom) {
    if (siteCustomTravelById.value[c.id]) {
      nextTravel[c.id] = siteCustomTravelById.value[c.id]
    }
  }
  siteCustomTravelById.value = nextTravel
  siteSelectedContourRegion.value = null
  sitePendingPickCoords.value = null
  siteContourViewMode.value = 'vector'
  sitePickError.value = ''
  sitePickHint.value = ''
  siteBufferFitKey.value = ''
  if (siteStagedCandidateIds.value.length > 0) {
    siteActivePlanKey.value = 'staged_current'
  } else if (siteActivePlanKey.value.startsWith('only_custom_') || siteActivePlanKey.value.startsWith('combo_')) {
    siteActivePlanKey.value = ''
  }
  siteInspectedImpact.value = null
  siteDrawerOpen.value = false
}

function handleFocusBlankSpot(spot) {
  if (!spot) return
  siteActiveBlankSpotGridId.value = spot.gridId
  if (Array.isArray(spot.centerWgs84) && spot.centerWgs84.length >= 2) {
    demandMapRef.value?.focusSiteCandidate?.({ coordinates: spot.centerWgs84 })
  }
}

function handleScanBlankSpot(spot) {
  if (!spot || !Array.isArray(spot.centerWgs84) || spot.centerWgs84.length < 2) return
  siteActiveBlankSpotGridId.value = spot.gridId
  void runAtlasBufferScan({
    lng: spot.centerWgs84[0],
    lat: spot.centerWgs84[1],
    refit: true,
  })
}

function approxMetricDistM(coordsA, coordsB) {
  if (!Array.isArray(coordsA) || !Array.isArray(coordsB)) return Infinity
  const cosLat = Math.cos((((coordsA[1] + coordsB[1]) * 0.5) * Math.PI) / 180)
  const dx = (coordsA[0] - coordsB[0]) * 111320 * cosLat
  const dy = (coordsA[1] - coordsB[1]) * 111320
  return Math.hypot(dx, dy)
}

function isCoordsInsideBufferRegions(coords, bufferZone) {
  if (!Array.isArray(coords) || !bufferZone) return false
  const regions = Array.isArray(bufferZone.contourRegions) ? bufferZone.contourRegions : []
  return regions.some(reg => Array.isArray(reg.ringsWgs84) && pointInPolygonRings(coords, reg.ringsWgs84))
}

function rescanActiveBufferIfPresent({ refit = false } = {}) {
  const existing = siteBufferZone.value
  const center = existing?.clickCoordinates
  if (!Array.isArray(center) || center.length < 2) return
  void runAtlasBufferScan({
    lng: center[0],
    lat: center[1],
    refit,
    preservePlacedPin: true,
  })
}

function handleChangeSiteSearchRadius(nextRadiusM) {
  siteSearchRadiusM.value = Math.max(250, Math.min(2500, Math.round(Number(nextRadiusM) || 1000)))
  rescanActiveBufferIfPresent({ refit: true })
}

function handleChangeSiteStationClearance(nextClearanceM) {
  siteStationClearanceM.value = Math.max(150, Math.min(500, Math.round(Number(nextClearanceM) || DEFAULT_SITE_STATION_CLEARANCE_M)))
  rescanActiveBufferIfPresent({ refit: false })
}

function handleChangeSiteMaxLandPrice(nextCap) {
  siteMaxLandPricePerM2.value = nextCap == null ? null : Math.max(1000, Math.min(6000, Math.round(Number(nextCap))))
  rescanActiveBufferIfPresent({ refit: false })
}

function syncCustomCandidatesStationConfig(nextConfig) {
  if (siteCustomCandidates.value.length === 0) return
  siteCustomCandidates.value = siteCustomCandidates.value.map(cand => ({
    ...cand,
    stationConfig: nextConfig,
  }))
}

function handleSelectStationTier(tierKey) {
  const preset = STATION_TIER_OPTIONS.find(t => t.key === tierKey)
  if (!preset) return
  const nextConfig = computeStationConfigMetrics({
    tier: preset.key,
    gunCount: preset.defaultGunCount,
    gunPowerKw: preset.defaultGunPowerKw,
  })
  siteStationConfig.value = nextConfig
  syncCustomCandidatesStationConfig(nextConfig)
  rescanActiveBufferIfPresent({ refit: false })
}

function handleChangeSiteStationConfig(partial) {
  const nextConfig = computeStationConfigMetrics({
    ...siteStationConfig.value,
    ...(partial || {}),
  })
  siteStationConfig.value = nextConfig
  syncCustomCandidatesStationConfig(nextConfig)
  rescanActiveBufferIfPresent({ refit: false })
}

// N6 外业踏勘回填：写入财务增容附加，并按实测可建快慢枪数回填站型枪数
function handleApplyPlotSurvey(payload) {
  const survey = payload?.survey || payload
  const patch = payload?.patch && typeof payload.patch === 'object'
    ? payload.patch
    : buildFinancePatchFromSurvey(survey)
  if (!patch || typeof patch !== 'object') return
  if (Object.hasOwn(patch, 'gridUpgradeExtraWan')) {
    siteFinanceAssumptions.value = {
      ...DEFAULT_FINANCE_ASSUMPTIONS,
      ...siteFinanceAssumptions.value,
      gridUpgradeExtraWan: patch.gridUpgradeExtraWan,
    }
  }
  const hasDc = Object.hasOwn(patch, 'dcGuns')
  const hasAc = Object.hasOwn(patch, 'acGuns')
  if (!hasDc && !hasAc) return
  const totalGuns = (hasDc ? Number(patch.dcGuns) : 0) + (hasAc ? Number(patch.acGuns) : 0)
  if (!Number.isFinite(totalGuns) || totalGuns <= 0) return
  const nextConfig = computeStationConfigMetrics({
    ...siteStationConfig.value,
    gunCount: totalGuns,
  })
  siteStationConfig.value = nextConfig
  syncCustomCandidatesStationConfig(nextConfig)
  rescanActiveBufferIfPresent({ refit: false })
}

// N7 EPC 速勘转候选点：按踏勘坐标复用现有自选落点评估逻辑
function handlePromoteEpcSurvey(survey) {
  if (!survey) return
  const key = String(survey.survey_id || survey.id || '')
  if (key && !sitePromotedEpcSurveyIds.value.includes(key)) {
    sitePromotedEpcSurveyIds.value = [...sitePromotedEpcSurveyIds.value, key]
  }
  const lng = Number(survey.lng)
  const lat = Number(survey.lat)
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  void handlePlaceSiteInBuffer({ lng, lat, region: null })
}

function handleResetSpatialFilters() {
  siteSearchRadiusM.value = 1000
  siteStationClearanceM.value = DEFAULT_SITE_STATION_CLEARANCE_M
  siteMaxLandPricePerM2.value = null
  rescanActiveBufferIfPresent({ refit: false })
}

function handleChangeSiteMaxBudgetWan(nextVal) {
  siteMaxBudgetWan.value = nextVal == null ? null : Math.max(10, Math.min(5000, Math.round(Number(nextVal))))
}

function handleChangeSiteMaxTransformerKva(nextVal) {
  siteMaxTransformerKva.value = nextVal == null ? null : Math.max(100, Math.min(20000, Math.round(Number(nextVal))))
}

function handleChangeSiteMaxQueueMinutes(nextVal) {
  siteMaxQueueMinutes.value = nextVal == null ? null : Math.max(1, Math.min(60, Math.round(Number(nextVal) * 10) / 10))
}

function handleResetSolverConstraints() {
  siteMaxBudgetWan.value = null
  siteMaxTransformerKva.value = null
  siteMaxQueueMinutes.value = null
}

async function handleOpenSiteParamsTab() {
  if (!siteSelectedCandidateId.value && siteZoneCandidates.value.length > 0) {
    siteSelectedCandidateId.value = siteZoneCandidates.value[0].id
  }
  siteSelectedContourRegion.value = null
  siteDrawerOpen.value = true
  await nextTick()
  siteDrawerRef.value?.openTab?.('params')
}

function handlePickSitePoint({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  sitePickError.value = ''
  // 若当前已生成探索缓冲区且点击落在圆内非蓝区（已被建筑/水体/居住区剔除），仅轻提示请在蓝色可建空地内落点
  const buf = siteBufferZone.value
  if (buf && Array.isArray(buf.clickCoordinates)) {
    const distM = approxMetricDistM([lng, lat], buf.clickCoordinates)
    if (distM <= (buf.searchRadiusM || siteSearchRadiusM.value)) {
      if (isCoordsInsideBufferRegions([lng, lat], buf)) {
        void handlePlaceSiteInBuffer({ lng, lat })
      } else {
        sitePickHint.value = '此处已被建筑/水体/居住区占用，请在蓝色可建空地内点击选择落点'
      }
      return
    }
  }
  // 无缓冲区或点击在当前缓冲区之外 → 在新位置生成新的探索缓冲区（不自动固定站点）
  void runAtlasBufferScan({ lng, lat, refit: true, preservePlacedPin: false })
}

// 第二步：用户在蓝色可建空地内亲手点击选择新增站点精确位置
async function handlePlaceSiteInBuffer({ lng, lat, region = null }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  sitePickController?.abort()
  const controller = new AbortController()
  sitePickController = controller
  sitePickOperation.value = 'place'
  sitePickError.value = ''
  sitePickHint.value = ''

  const targetRegion = activeRegionId.value
  try {
    const scenarioKey = `${dayType.value}_${timePeriod.value}`
    const result = await evaluateSiteSelectionPoint({
      lng,
      lat,
      radiusM: siteSearchRadiusM.value,
      stationClearanceM: siteStationClearanceM.value,
      maxLandPricePerM2: siteMaxLandPricePerM2.value,
      pinExact: true,
      stationConfig: siteStationConfig.value,
      scenarioKey,
      region: targetRegion,
      signal: controller.signal,
    })
    if (controller.signal.aborted || targetRegion !== activeRegionId.value) return

    const buf = siteBufferZone.value
    const stagedSet = new Set(siteStagedCandidateIds.value)
    const keptStagedCustom = siteCustomCandidates.value.filter(c => stagedSet.has(c.id))
    const usedCodes = new Set(keptStagedCustom.map(c => c.code))
    let seq = 1
    while (usedCodes.has(`P${seq}`)) seq += 1
    const code = `P${seq}`
    const candidateId = `custom_${code}_${Date.now()}`
    const placeName = result.nearbyParking
      ? result.nearbyParking.name
      : (result.snappedRoadName
        ? `${result.snappedRoadName}自选空地`
        : (result.gridId ? `${result.gridId} 自选空地` : '自选空地落点'))

    const pinnedCandidate = {
      id: candidateId,
      code,
      zoneId: result.zoneId || buf?.zoneId || DISTRICT_ALL_ZONE_ID,
      zoneCode: `${activeRegionMeta.value?.name || '当前'}全区`,
      rawId: candidateId,
      name: `${placeName}（自选落点）`,
      shortName: `自选 ${code} · ${placeName}`,
      address: `${result.snappedRoadName || '片区道路'}旁自选空地（${Number(lng).toFixed(4)}°E, ${Number(lat).toFixed(4)}°N）`,
      sourceType: 'custom_map_pick',
      sourceLabel: '蓝区自选落点',
      gridId: result.gridId || region?.gridId || buf?.gridId || null,
      clickCoordinates: buf?.clickCoordinates || [lng, lat],
      coordinates: result.coordinates || [lng, lat],
      searchRadiusM: buf?.searchRadiusM || siteSearchRadiusM.value,
      stationClearanceM: siteStationClearanceM.value,
      remoteSensingStats: buf?.remoteSensingStats || null,
      activeConstraints: buf?.activeConstraints || null,
      nearbyCarriers: result.nearbyCarriers || null,
      searchAreaKm2: buf?.searchAreaKm2 || 0,
      buildableAreaKm2: buf?.buildableAreaKm2 || 0,
      buildableSharePct: buf?.buildableSharePct || 0,
      buildableRegionCount: buf?.buildableRegionCount || 0,
      buildableGeometry: buf?.buildableGeometry || null,
      contourRegions: buf?.contourRegions || [],
      stationConfig: result.stationConfig || siteStationConfig.value,
      landUseContext: result.landUseContext || region?.landUseContext || '综合用地',
      estimatedLandPricePerM2: result.estimatedLandPricePerM2 ?? region?.estimatedLandPricePerM2 ?? null,
      landPriceTier: result.landPriceTier || region?.landPriceTier || null,
      estimatedLandCostWan: result.estimatedLandCostWan ?? null,
      estimatedTotalCostWan: result.estimatedTotalCostWan ?? null,
      costPerformanceLabel: result.costPerformanceLabel || null,
      costPerformanceScore: result.costPerformanceScore ?? null,
      parkingsInBuildableCount: result.parkingsInBuildableCount || 0,
      snapDistM: result.snapDistM,
      snappedRoadName: result.snappedRoadName,
      feasible: result.feasible !== false,
      blockReasons: result.blockReasons || [],
      feasibilityChecks: buf?.feasibilityChecks || result.checks || [],
      nearbyParking: result.nearbyParking || null,
      nearestExistingStation: result.nearestExistingStation || null,
      defaultChecklist: {
        parking: result.nearbyParking ? 'passed' : 'pending',
        land: 'pending',
        roadAccess: result.feasible !== false ? 'passed' : 'blocked',
        power: 'pending',
      },
    }

    siteCustomCandidates.value = [pinnedCandidate, ...keptStagedCustom]
    const nextCustomTravel = {}
    for (const c of keptStagedCustom) {
      if (siteCustomTravelById.value[c.id]) {
        nextCustomTravel[c.id] = siteCustomTravelById.value[c.id]
      }
    }
    nextCustomTravel[candidateId] = { scenarioKey, minutes: result.travelMinutes || {} }
    siteCustomTravelById.value = nextCustomTravel
    if (scenarioKey !== siteScenarioKey.value && siteFetchController) {
      void refreshCustomCandidateForScenario(siteScenarioKey.value, siteFetchController.signal)
    }
    siteSelectedContourRegion.value = null
    siteSelectedCandidateId.value = candidateId
    siteInspectedImpact.value = null
    siteDrawerOpen.value = true
    if (pinnedCandidate.feasible && siteStagedCandidateIds.value.length === 0) {
      siteActivePlanKey.value = `only_${candidateId}`
    }
  } catch (error) {
    if (controller.signal.aborted || error?.name === 'AbortError') return
    sitePickError.value = error?.message || '自选空地落点评估失败，请重试'
  } finally {
    if (sitePickController === controller) {
      sitePickController = null
      sitePickOperation.value = ''
    }
  }
}

function handleCancelSiteConfig() {
  sitePendingPickCoords.value = null
}

async function handleConfirmSiteConfig({ lng, lat, radiusM, stationConfig }) {
  sitePendingPickCoords.value = null
  if (radiusM) {
    siteSearchRadiusM.value = Math.max(250, Math.min(2500, Math.round(Number(radiusM) || 1000)))
  }
  if (stationConfig) {
    siteStationConfig.value = computeStationConfigMetrics(stationConfig)
  }
  await runAtlasBufferScan({ lng, lat, refit: true, preservePlacedPin: false })
}

// 第一步：点击地图或「圈选缓冲」仅生成探索缓冲区与蓝色可建空地，不自动固定新增站点，交由用户在空地内自由落点
async function runAtlasBufferScan({ lng, lat, refit = true, preservePlacedPin = false }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

  sitePickController?.abort()
  const controller = new AbortController()
  sitePickController = controller
  sitePickOperation.value = 'scan'
  sitePickError.value = ''
  sitePickHint.value = ''

  const targetRegion = activeRegionId.value
  try {
    const scenarioKey = `${dayType.value}_${timePeriod.value}`
    const result = await evaluateSiteSelectionPoint({
      lng,
      lat,
      radiusM: siteSearchRadiusM.value,
      stationClearanceM: siteStationClearanceM.value,
      maxLandPricePerM2: siteMaxLandPricePerM2.value,
      pinExact: false,
      stationConfig: siteStationConfig.value,
      scenarioKey,
      region: targetRegion,
      signal: controller.signal,
    })
    if (controller.signal.aborted || targetRegion !== activeRegionId.value) return

    const nextBuffer = {
      id: `buffer_${Date.now()}`,
      clickCoordinates: result.clickCoordinates || [lng, lat],
      coordinates: result.coordinates || [lng, lat],
      searchRadiusM: result.searchRadiusM || siteSearchRadiusM.value,
      stationClearanceM: result.stationClearanceM || siteStationClearanceM.value,
      remoteSensingStats: result.remoteSensingStats || null,
      activeConstraints: result.activeConstraints || null,
      searchAreaKm2: result.searchAreaKm2 || 0,
      buildableAreaKm2: result.buildableAreaKm2 || 0,
      buildableSharePct: result.buildableSharePct || 0,
      buildableRegionCount: result.buildableRegionCount || 0,
      buildableGeometry: result.buildableGeometry || null,
      contourRegions: result.contourRegions || [],
      stationConfig: result.stationConfig || siteStationConfig.value,
      landUseContext: result.landUseContext || '综合用地',
      estimatedLandPricePerM2: result.estimatedLandPricePerM2 ?? null,
      zoneId: result.zoneId || DISTRICT_ALL_ZONE_ID,
      zoneCode: `${activeRegionMeta.value?.name || '当前'}全区`,
      gridId: result.gridId || null,
      feasible: result.feasible,
      feasibilityChecks: result.checks || [],
      blockReasons: result.blockReasons || [],
    }

    siteBufferZone.value = nextBuffer
    siteSelectedContourRegion.value = null
    sitePickMode.value = false
    if (refit) {
      siteBufferFitKey.value = `${lng.toFixed(4)}_${lat.toFixed(4)}_${siteSearchRadiusM.value}`
    }

    const stagedSet = new Set(siteStagedCandidateIds.value)
    const existingPin = preservePlacedPin
      ? siteCustomCandidates.value.find(c => !stagedSet.has(c.id)) || siteCustomCandidates.value[0]
      : null
    if (existingPin && isCoordsInsideBufferRegions(existingPin.coordinates, nextBuffer)) {
      // 参数微调后原自选落点仍在蓝色可建空地内：保留落点并同步刷新评估
      void handlePlaceSiteInBuffer({
        lng: existingPin.coordinates[0],
        lat: existingPin.coordinates[1],
      })
    } else {
      // 首次生成缓冲区或参数收紧导致原落点不可建：仅清空未入方案的临时落点，保留已加入当前方案的自选站点
      const keptCustom = siteCustomCandidates.value
        .filter(c => stagedSet.has(c.id))
        .map(c => ({ ...c, clickCoordinates: null, contourRegions: [], buildableGeometry: null }))
      siteCustomCandidates.value = keptCustom
      const keptTravel = {}
      for (const c of keptCustom) {
        if (siteCustomTravelById.value[c.id]) {
          keptTravel[c.id] = siteCustomTravelById.value[c.id]
        }
      }
      siteCustomTravelById.value = keptTravel
      if (siteStagedCandidateIds.value.length > 0) {
        siteActivePlanKey.value = 'staged_current'
      } else if (siteActivePlanKey.value.startsWith('only_custom_')) {
        siteActivePlanKey.value = ''
      }
      if (!preservePlacedPin) {
        siteDrawerOpen.value = false
      }
      sitePickHint.value = nextBuffer.feasible
        ? (preservePlacedPin && existingPin
          ? '筛选条件收紧后原落点不再可建，请在蓝色可建空地内重新选点'
          : '已生成缓冲区，请点击地图蓝色可建空地自由选择新站位置')
        : `半径 ${nextBuffer.searchRadiusM}m 内暂无满足条件的可建空地，请调整参数或点击其他区域`
    }
  } catch (error) {
    if (controller.signal.aborted || error?.name === 'AbortError') return
    sitePickError.value = error?.message || '缓冲区可建性扫描失败，请重试'
  } finally {
    if (sitePickController === controller) {
      sitePickController = null
      sitePickOperation.value = ''
    }
  }
}

function handleRemoveCustomCandidate(candidateId) {
  siteCustomCandidates.value = siteCustomCandidates.value.filter(c => c.id !== candidateId)
  if (siteStagedCandidateIds.value.includes(candidateId)) {
    siteStagedCandidateIds.value = siteStagedCandidateIds.value.filter(id => id !== candidateId)
  }
  const nextTravel = { ...siteCustomTravelById.value }
  delete nextTravel[candidateId]
  siteCustomTravelById.value = nextTravel
  siteSelectedContourRegion.value = null
  if (siteCustomCandidates.value.length === 0) {
    siteContourViewMode.value = 'vector'
  }
  if (siteSelectedCandidateId.value === candidateId) {
    siteSelectedCandidateId.value = siteZoneCandidates.value[0]?.id || ''
  }
  if (siteStagedCandidateIds.value.length > 0) {
    siteActivePlanKey.value = 'staged_current'
  } else if (siteActivePlanKey.value === 'staged_current' || siteActivePlanKey.value === `only_${candidateId}` || siteActivePlanKey.value.startsWith('combo_')) {
    siteActivePlanKey.value = ''
  }
  siteInspectedImpact.value = null
}

function handleSelectContourRegion({ candidateId, region }) {
  if (!region) return
  if (candidateId) siteSelectedCandidateId.value = candidateId
  siteSelectedContourRegion.value = region
  siteDrawerOpen.value = true
}

function handleClearContourRegion() {
  siteSelectedContourRegion.value = null
}

function handleChangeSiteContourViewMode(nextMode) {
  if (['satellite', 'terrain3d', 'vector'].includes(nextMode)) {
    siteContourViewMode.value = nextMode
  }
}

function handleSiteKeydown(event) {
  const tag = event.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  if (activeTab.value === 'inbox') return
  if (
    event.key === 'Escape'
    && !event.defaultPrevented
    && activeTab.value === 'sites'
    && !site3dPreviewOpen.value
    && !sitePlansModalOpen.value
    && !sitePendingPickCoords.value
    && siteHasSavedRange.value
  ) {
    handleClearSiteBuffer()
  }
}

// 局部 1km 3D 实景踏勘目标站点：优先采用当前高亮可建地块中心，其次当前候选站，再次局域锚点
const site3dPreviewCandidate = computed(() => {
  const region = siteSelectedContourRegion.value
  if (Array.isArray(region?.centerWgs84) && region.centerWgs84.length >= 2) {
    return {
      code: region.label || '地块',
      shortName: `${region.gridId || '魏都区'} · ${region.label || '可建地块'}`,
      name: `${region.gridId || '魏都区'} · ${region.label || '可建地块'}`,
      coordinates: region.centerWgs84,
    }
  }
  if (siteSelectedCandidate.value?.coordinates) {
    return siteSelectedCandidate.value
  }
  const impact = siteLocalHexImpact.value
  if (Array.isArray(impact?.anchorCoords) && impact.anchorCoords.length >= 2) {
    return {
      code: impact.anchorCode || 'P1',
      shortName: `${impact.anchorGridId || '魏都区'} 拟建站`,
      name: `${impact.anchorGridId || '魏都区'} 拟建站`,
      coordinates: impact.anchorCoords,
    }
  }
  return null
})

function handleOpenSite3DPreview() {
  if (!site3dPreviewCandidate.value?.coordinates) return
  site3dPreviewOpen.value = true
}

function syncActivePlanToCandidate(cand) {
  if (!cand || cand.feasible === false) return
  // 若当前方案中已暂存多站/已选站点，浏览其他站点详情时不覆盖当前方案，方便继续多选比较
  if (siteStagedCandidateIds.value.length > 0) return
  const onlyKey = `only_${cand.id}`
  if (siteComparisonPlans.value.some(p => p.key === onlyKey)) {
    siteActivePlanKey.value = onlyKey
  }
}

function handleSelectSiteCandidate(candidateId) {
  if (!candidateId) return
  siteSelectedCandidateId.value = candidateId
  siteSelectedContourRegion.value = null
  siteInspectedImpact.value = null
  siteDrawerOpen.value = true
  const cand = siteZoneCandidates.value.find(c => c.id === candidateId)
  if (cand) {
    syncActivePlanToCandidate(cand)
    demandMapRef.value?.focusSiteCandidate?.(cand)
  }
}

function handleFocusSiteCandidate(candidate) {
  if (!candidate) return
  siteSelectedCandidateId.value = candidate.id
  siteSelectedContourRegion.value = null
  siteInspectedImpact.value = null
  siteDrawerOpen.value = true
  syncActivePlanToCandidate(candidate)
  demandMapRef.value?.focusSiteCandidate?.(candidate)
}

function handleFocusSiteCompareLocation(payload) {
  if (!payload?.coordinates) return
  demandMapRef.value?.focusSiteLocation?.(payload.coordinates, {
    zoom: payload.zoom ?? 16.2,
  })
}

async function handleFocusNearestSubstation(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return
  await demandMapRef.value?.focusNearestSubstation?.(coordinates)
  syncSiteLayerStateFromMap()
}

function handleToggleStageCandidate(candidateId) {
  if (!candidateId) return
  const cand = siteZoneCandidates.value.find(c => c.id === candidateId)
  if (!cand || cand.feasible === false) return

  const exists = siteStagedCandidateIds.value.includes(candidateId)
  if (exists) {
    const nextIds = siteStagedCandidateIds.value.filter(id => id !== candidateId)
    siteStagedCandidateIds.value = nextIds
    if (nextIds.length > 0) {
      siteActivePlanKey.value = 'staged_current'
    } else {
      const onlyKey = `only_${candidateId}`
      siteActivePlanKey.value = siteComparisonPlans.value.some(p => p.key === onlyKey) ? onlyKey : ''
    }
  } else {
    siteStagedCandidateIds.value = [...siteStagedCandidateIds.value, candidateId]
    siteActivePlanKey.value = 'staged_current'
  }
}

function handleClearStagedPlan() {
  siteStagedCandidateIds.value = []
  const currentId = siteSelectedCandidate.value?.id
  if (currentId && siteComparisonPlans.value.some(p => p.key === `only_${currentId}`)) {
    siteActivePlanKey.value = `only_${currentId}`
  } else {
    siteActivePlanKey.value = ''
  }
}

function handleUpdateSiteChecklist({ candidateId, dimensionKey, nextStatus }) {
  if (!candidateId || !dimensionKey) return
  const prev = siteChecklistByCandidateId.value[candidateId] || {}
  siteChecklistByCandidateId.value = {
    ...siteChecklistByCandidateId.value,
    [candidateId]: { ...prev, [dimensionKey]: nextStatus },
  }
}

function handleExportSitePlan(format = 'json') {
  if (!sitePlanStatus.value.hasResult) return
  if (format === 'md' || format === 'pdf') {
    const draft = siteCurrentPlanDraft.value
    if (!draft) return
    const reportOpts = {
      regionName: activeRegionMeta.value?.name || activeRegionId.value,
      planTitle: `${draft.scenarioLabel || ''} · ${sitePlanStatus.value.label || '选址规划方案'}`,
      financeDecision: siteDecisionImpact.value,
    }
    if (format === 'pdf') {
      const res = openPrintablePdfAssessmentReport(draft, reportOpts)
      if (res.blocked) {
        sitePickError.value = '浏览器拦截了 PDF 打印窗口，请允许当前站点弹窗后重试'
      }
      return
    }
    downloadMarkdownAssessmentReport(draft, reportOpts)
    return
  }

  const payload = buildSiteExportPayload({
    scenarioMetadata: siteScenarioData.value?.metadata,
    zone: siteActiveZone.value,
    dayType: dayType.value,
    timePeriod: timePeriod.value,
    maxStations: siteMaxStations.value,
    activePlan: siteActivePlan.value,
    greedyResult: siteGreedyResult.value,
    candidates: siteZoneCandidates.value,
    checklistByCandidateId: siteChecklistByCandidateId.value,
  })
  const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
    type: 'application/json;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `chargelink-site-plan-${siteActiveZone.value?.id || 'zone'}-${dayType.value}-${timePeriod.value}.json`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

watch(
  [activeTab, dayType, timePeriod, authState, activeRegionId, regionRevision],
  ([nextTab, , , nextAuth], [prevTab, , , prevAuth]) => {
    if (nextAuth !== 'authenticated') return
    if (availableRegions.value.length === 0) {
      void loadAvailableRegions()
    }
    if (nextTab === 'sites') {
      if (restoredScenario && restoredScenario === rawSiteScenarioData.value) return
      // 只复用当前已完成的同地区、同时段情景。换区会清空缓存，失败后仍可重试。
      const cached = siteScenarioCache.get(`${activeRegionId.value}::${siteScenarioKey.value}`)
      const returning = prevTab !== nextTab && prevAuth === nextAuth
      const canReuse = cached && cached === rawSiteScenarioData.value && !siteLoading.value && !siteError.value
      if (returning && canReuse && !siteCustomCandidates.value.length) return
      void loadSiteSelectionData()
    } else {
      if (nextTab === 'demand' && !siteScenarioData.value) {
        void loadSiteSelectionData()
      }
      sitePendingPickCoords.value = null
      site3dPreviewOpen.value = false
      siteContourViewMode.value = 'vector'
    }
  },
  { immediate: true },
)

// 计算属性：根据 activeTab 动态查找对应的 hash 字符串（如 '#/planning/overview'）
const currentRouteHash = computed(() => {
  // 在模块字典中查找 key 与当前 activeTab 相等的那一项
  const matched = APP_ROUTES.find(tab => tab.key === activeTab.value)
  // 若找到则取其 hash；若意外未命中则回退到第一项默认 hash，防止界面出现 undefined
  return matched ? matched.hash : NAV_TABS[0].hash
})

// 服务监控派生情景：开启实时路况时实时反映高德拥堵态势系数，关闭时沿用分时段情景标签
const currentRoadScenario = computed(() => {
  if (liveTrafficVisible.value) {
    const toneMap = { ok: 'smooth', warn: 'slow', danger: 'congested' }
    return {
      label: liveTrafficFactorInfo.value.label || '实时路况',
      tone: toneMap[liveTrafficFactorInfo.value.tone] || 'slow',
      note: liveTrafficSummary.value,
    }
  }
  return resolveRoadTrafficScenario(dayType.value, timePeriod.value)
})

// 从浏览器地址栏同步激活页签与登录路由守卫（用于初次打开带 hash 的链接，或用户手动修改 URL / 前进后退）
function syncHashFromUrl() {
  const hash = window.location.hash
  const validHashes = APP_ROUTES.map(tab => tab.hash)

  // 未登录前一律由路由守卫拦回 #/login，但先记住用户本来想访问的业务路由
  if (authState.value !== 'authenticated') {
    const decision = resolveAuthGuardTarget({
      authenticated: false,
      currentHash: hash,
      defaultHash: DEFAULT_ROUTE_HASH,
      pendingHash: pendingTargetHash.value,
      validHashes,
    })
    pendingTargetHash.value = decision.pendingHash
    if (decision.redirectHash && window.location.hash !== decision.redirectHash) {
      window.history.replaceState(null, '', decision.redirectHash)
    }
    return
  }

  // 已登录若停留在 #/login，则自动放行跳回目标页或默认页
  if (hash === LOGIN_ROUTE_HASH || !hash) {
    const decision = resolveAuthGuardTarget({
      authenticated: true,
      currentHash: hash,
      defaultHash: currentRouteHash.value,
      pendingHash: pendingTargetHash.value,
      validHashes,
    })
    pendingTargetHash.value = ''
    const targetHash = decision.redirectHash || currentRouteHash.value
    const matchedTarget = APP_ROUTES.find(tab => tab.hash === targetHash)
    if (matchedTarget) activeTab.value = matchedTarget.key
    if (window.location.hash !== targetHash) {
      window.history.replaceState(null, '', targetHash)
    }
    return
  }

  const matched = APP_ROUTES.find(tab => tab.hash === hash)
  if (matched) activeTab.value = matched.key
}

// 等待一小段时间并支持外部取消，用于桥接后端热重载瞬断
function waitAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('The operation was aborted')
      err.name = 'AbortError'
      reject(err)
      return
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      window.clearTimeout(timer)
      const err = new Error('The operation was aborted')
      err.name = 'AbortError'
      reject(err)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// 首次挂载校验会话：命中 Cookie 放行并进入目标页，否则拦截跳至 #/login
async function verifySessionOnBoot() {
  authCheckController?.abort()
  const controller = new AbortController()
  authCheckController = controller

  try {
    let status
    try {
      status = await checkAuth({ signal: controller.signal })
    } catch (firstError) {
      // uvicorn --reload 切换工作进程期间代理会短暂返回 502，延迟 600ms 重试一次避免误踢回登录页
      if (firstError?.status !== 502 || controller.signal.aborted) {
        throw firstError
      }
      await waitAbortable(600, controller.signal)
      status = await checkAuth({ signal: controller.signal })
    }
    if (controller.signal.aborted) return

    if (status.authenticated) {
      authUser.value = status.user
      authNotice.value = ''
      authState.value = 'authenticated'
      syncHashFromUrl()
    } else {
      // 首次进入未登录保持登录页静默干净，仅在已有会话失效或服务异常时提示原因
      const hadSessionBefore = Boolean(authUser.value)
      authUser.value = null
      authNotice.value = hadSessionBefore ? (status.message || '当前登录会话已失效，请重新登录') : ''
      authState.value = 'unauthenticated'
      syncHashFromUrl()
    }
  } catch (error) {
    if (error?.name === 'AbortError') return
    authUser.value = null
    authNotice.value = error?.message || '无法连接登录服务，请先运行 npm run dev:backend'
    authState.value = 'unauthenticated'
    syncHashFromUrl()
  }
}

// 登录成功回调：刷新状态并跳转到用户原本想去的页签
function handleLoginSuccess(user) {
  authUser.value = user || { username: 'admin' }
  authNotice.value = ''
  authState.value = 'authenticated'
  syncHashFromUrl()
}

// 退出登录：清理后端会话与 Cookie，并由路由守卫切回 #/login
async function handleLogout() {
  if (loggingOut.value) return
  loggingOut.value = true
  try {
    await logoutAuth()
  } catch {
    // 即使后端已重启离线，前端仍切回登录页防止卡死
  } finally {
    loggingOut.value = false
    aiPanelOpen.value = false
    siteCurtainOpen.value = false
    site3dPreviewOpen.value = false
    sitePendingPickCoords.value = null
    sitePlansModalOpen.value = false
    siteInspectedImpact.value = null
    activeMeasureTool.value = ''
    demandGridOrigin.value = null
    authUser.value = null
    authNotice.value = '已安全退出登录'
    authState.value = 'unauthenticated'
    pendingTargetHash.value = currentRouteHash.value
    if (window.location.hash !== LOGIN_ROUTE_HASH) {
      window.history.replaceState(null, '', LOGIN_ROUTE_HASH)
    }
  }
}

// 切换当前导航模块（响应子组件 TopNavBar 触发的 select-tab 事件）
function selectTab(tabKey) {
  // 先在字典里校验传入的 tabKey 是否存在
  const matched = APP_ROUTES.find(tab => tab.key === tabKey)
  // 无效 key 直接提前返回，避免写入非法状态
  if (!matched) return
  // 更新响应式状态 activeTab，会立刻触发 currentRouteHash 重算与界面重新渲染
  activeTab.value = matched.key
  // 仅当浏览器当前 hash 与目标不一致时才压入历史记录，防止反复点同一页签产生冗余后退步骤
  if (window.location.hash !== matched.hash) {
    // 使用 pushState 修改地址栏 hash，不触发页面整体刷新
    window.history.pushState(null, '', matched.hash)
  }
}

let liveTrafficTimer = null
let liveTrafficController = null

function stopLiveTrafficRefresh() {
  if (liveTrafficTimer !== null) {
    window.clearInterval(liveTrafficTimer)
    liveTrafficTimer = null
  }
  liveTrafficController?.abort()
  liveTrafficController = null
}

async function refreshLiveTrafficData({ force = false } = {}) {
  liveTrafficController?.abort()
  const controller = new AbortController()
  liveTrafficController = controller
  const targetRegion = activeRegionId.value
  try {
    const payload = await fetchLiveTrafficStatus({
      region: targetRegion,
      force,
      signal: controller.signal,
    })
    if (controller.signal.aborted || targetRegion !== activeRegionId.value) return
    liveTrafficData.value = payload
  } catch (err) {
    if (controller.signal.aborted || err?.name === 'AbortError' || targetRegion !== activeRegionId.value) return
    liveTrafficData.value = { ok: false, configured: false }
  } finally {
    if (liveTrafficController === controller) liveTrafficController = null
  }
}

function toggleLiveTraffic() {
  const next = !liveTrafficVisible.value
  liveTrafficVisible.value = next
  stopLiveTrafficRefresh()
  liveTrafficData.value = null
  if (next) {
    liveClockSnapshot.value = resolveBeijingTimeSnapshot()
    void refreshLiveTrafficData()
    liveTrafficTimer = window.setInterval(() => {
      if (liveTrafficVisible.value) {
        liveClockSnapshot.value = resolveBeijingTimeSnapshot()
        void refreshLiveTrafficData()
      }
    }, 180000)
  }
}

watch([activeRegionId, regionRevision], () => {
  liveTrafficController?.abort()
  liveTrafficData.value = null
  if (liveTrafficVisible.value) void refreshLiveTrafficData()
}, { flush: 'sync' })

function changeDayType(nextDayType) {
  dayType.value = nextDayType
}

// 更新时段筛选状态（响应子组件 change-time-period 事件）
function changeTimePeriod(nextPeriod) {
  timePeriod.value = nextPeriod
  if (hourToTimePeriod(analysisHour.value) !== nextPeriod) {
    analysisHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
  }
}

function changeAnalysisHour(nextHour) {
  if (!Number.isFinite(nextHour)) return
  analysisHour.value = Math.max(0, Math.min(23, Math.floor(nextHour)))
  timePeriod.value = hourToTimePeriod(analysisHour.value)
}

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

// 点击「10 分钟路网覆盖」或「路网盲区」：切至地图「道路耗时」视图展示 TTI 拥堵分级路网
function handleOpenServiceTravelMode() {
  demandMapRef.value?.setServiceMapMode?.('travel_time')
}

// 点击「监控告警」中的拥堵路段项：切至「道路耗时」视图并飞往对应瓶颈路段
function handleFocusServiceRoad(roadSummary) {
  demandMapRef.value?.setServiceMapMode?.('travel_time')
  demandMapRef.value?.focusRoad?.(roadSummary)
}

// 左侧悬浮岛「图层视图」联动控制地图模式、泰森分区、站点显隐、底图与 3D 建筑
function handleChangeServiceMapMode(modeKey) {
  demandMapRef.value?.setServiceMapMode?.(modeKey)
}

function handleChangeVoronoiMode(modeKey) {
  demandMapRef.value?.setVoronoiMode?.(modeKey)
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

watch(
  () => Boolean(serviceMapContext.value?.is3DMode),
  (in3D) => {
    demand3DDrawerOpen.value = in3D
  },
)

const showDemandRightDrawer = computed(() => (
  Boolean(selectedGrid.value) || (Boolean(serviceMapContext.value?.is3DMode) && demand3DDrawerOpen.value)
))

const showStandalone3DDesignDrawer = computed(() => {
  if (activeTab.value === 'demand' || activeTab.value === 'inbox') return false
  if (!serviceMapContext.value?.is3DMode || !demand3DDrawerOpen.value) return false
  if (activeTab.value === 'monitoring' && serviceMapContext.value?.selectedStation) return false
  if (activeTab.value === 'sites' && siteShowRightDrawer.value) return false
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

// 触发服务监控或站点回传刷新：按当前模块执行同步，并附带短暂视觉反馈与安全定时器清理
function refreshServiceView() {
  if (activeTab.value === 'inbox') {
    opsShell.value?.syncNow()
  } else {
    serviceRefreshCount.value += 1
  }
  serviceRefreshing.value = true
  if (serviceRefreshTimer !== null) {
    window.clearTimeout(serviceRefreshTimer)
  }
  serviceRefreshTimer = window.setTimeout(() => {
    serviceRefreshing.value = false
    serviceRefreshTimer = null
  }, 450)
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

function openDemandGridAnalysis(nextTab) {
  const grid = selectedGrid.value
  if (!Number.isFinite(grid?.centerLng) || !Number.isFinite(grid?.centerLat)) return
  if (nextTab !== 'monitoring' && nextTab !== 'sites') return

  demandGridOrigin.value = grid
  selectTab(nextTab)
  if (nextTab === 'monitoring') demandMapRef.value?.setVoronoiMode('voronoi')
}

function returnToDemandGrid() {
  const grid = demandGridOrigin.value
  if (!grid) return
  selectTab('demand')
  demandMapRef.value?.focusGrid(grid)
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
  dayType.value = DEFAULT_STATE.dayType
  timePeriod.value = DEFAULT_STATE.timePeriod
  analysisHour.value = getTimePeriodHourRange(DEFAULT_STATE.timePeriod).defaultHour
  // 关闭设置按钮的激活态
  settingsOpen.value = false
  // 同步清空地图选中的网格高亮、POI 勾选筛选、边长与测量标注
  selectGrid(null)
  activeMeasureTool.value = ''
  demandMapRef.value?.clearMeasurements?.()
  demandMapRef.value?.resetDemandFilters?.()
}

// 生命周期钩子：组件首次挂载到页面 DOM 后执行
onMounted(() => {
  // 先记录用户初始带进来的业务 hash，再由路由守卫调用 GET /api/check-auth 校验登录态
  syncHashFromUrl()
  verifySessionOnBoot()
  // 监听浏览器的 hashchange（防止未登录时手动修改 URL 绕过路由守卫）
  window.addEventListener('hashchange', syncHashFromUrl)
  window.addEventListener('keydown', handleSiteKeydown)
})

// 生命周期钩子：组件即将从页面卸载销毁前执行
onBeforeUnmount(() => {
  roster.clear()
  cancelPlanRestore()
  // 移除挂载时注册的全局事件监听，防止内存泄漏或卸载后误触发回调
  window.removeEventListener('hashchange', syncHashFromUrl)
  window.removeEventListener('keydown', handleSiteKeydown)
  stopLiveTrafficRefresh()
  authCheckController?.abort()
  authCheckController = null
  inboxStationsSyncController?.abort()
  inboxStationsSyncController = null
  greedySitingController?.abort()
  greedySitingController = null
  // 清理服务监控刷新按钮可能尚未触发的定时器，避免组件卸载后悬空回调
  if (serviceRefreshTimer !== null) {
    window.clearTimeout(serviceRefreshTimer)
    serviceRefreshTimer = null
  }
  if (siteFetchController) {
    siteFetchController.abort()
    siteFetchController = null
  }
  if (sitePickController) {
    sitePickController.abort()
    sitePickController = null
  }
  if (siteDistrictBuildableController) {
    siteDistrictBuildableController.abort()
    siteDistrictBuildableController = null
  }
  if (siteSuggestionsController) {
    siteSuggestionsController.abort()
    siteSuggestionsController = null
  }
  if (siteSuggestionSaveController) {
    siteSuggestionSaveController.abort()
    siteSuggestionSaveController = null
  }
})
</script>

<template>
  <!-- 路由守卫分支 1：首次挂载校验 Cookie 会话中，暂不挂载重型地图组件 -->
  <div v-if="authState === 'checking'" class="auth-checking-shell" role="status">
    正在校验登录状态…
  </div>

  <!-- 路由守卫分支 2：未登录统一拦截展示 #/login 登录页 -->
  <LoginView
    v-else-if="authState === 'unauthenticated'"
    :initial-message="authNotice"
    :is-dark-theme="isDarkTheme"
    @login-success="handleLoginSuccess"
    @toggle-theme="toggleTheme"
  />

  <!-- 路由守卫分支 3：认证通过后才挂载顶栏与全屏地图工作区 -->
  <template v-else>
  <!-- 顶部全局导航栏：在需求分析与服务监控之间按模块切换专属情景控件 -->
  <TopNavBar
    ref="topNav"
    v-show="activeTab !== 'inbox'"
    :active-tab="activeTab"
    :route-hash="currentRouteHash"
    :day-type="dayType"
    :time-period="timePeriod"
    :settings-open="settingsOpen"
    :nav-tabs="NAV_TABS"
    :day-type-options="DAY_TYPE_OPTIONS"
    :time-period-options="TIME_OPTIONS"
    :road-scenario="currentRoadScenario"
    :data-scope-label="SERVICE_DATA_SCOPE.label"
    :data-scope-note="SERVICE_DATA_SCOPE.note"
    :refreshing="serviceRefreshing"
    :site-is-district-all="siteActiveZoneId === DISTRICT_ALL_ZONE_ID"
    :site-plan-ready="sitePlanStatus.hasResult"
    :is3d-mode="serviceMapContext.is3DMode"
    :dark-theme="isDarkTheme"
    :ai-open="aiPanelOpen"
    :active-measure-tool="activeMeasureTool"
    :measure-count="measureCount"
    :auth-user="authUser"
    :logging-out="loggingOut"
    :profile-workspace="profileWorkspaceSummary"
    :regions="availableRegions"
    :active-region-id="activeRegionId"
    @select-tab="selectTab"
    @select-region="handleSelectRegion"
    @open-region-compare="regionCompareOpen = true"
    @open-region-import="openPlansOrImportModal('region-import')"
    @change-day-type="changeDayType"
    @change-time-period="changeTimePeriod"
    @refresh-service="refreshServiceView"
    @toggle-settings="toggleSettings"
    @export-analysis="exportAnalysis"
    @reset-filters="resetFilters"
    @toggle-site-index="handleToggleSiteIndex"
    @open-site-plans="openPlansOrImportModal('plans')"
    @export-site-plan="handleExportSitePlan"
    @toggle-3d="handleToggleService3D"
    @reset-view="() => demandMapRef?.resetDistrictView?.()"
    @toggle-theme="toggleTheme"
    @toggle-ai-panel="aiPanelOpen = !aiPanelOpen"
    @select-measure-tool="handleSelectMeasureTool"
    @clear-measurements="handleClearMeasurements"
    @collab-live-event="handleLiveCollabEventFromTopBar"
    @sse-status-change="val => { sseConnected = val }"
    @session-expired="verifySessionOnBoot"
    @logout="handleLogout"
  />

  <!-- 全应用 Atlas 全屏地图画布工作区：需求分析、服务监控与新增选址共享同一个 DemandMapCard 实例零重载，左右悬浮岛与底部时间轴随页签无缝切换 -->
  <main class="workspace-shell">
    <section class="center-map-column" aria-label="全屏地理空间分析画布">
      <DemandMapCard
        :key="regionRevision"
        ref="demandMapRef"
        class="center-map-card"
        :active-tab="activeTab"
        :day-type="dayType"
        :time-period="timePeriod"
        :active-hour="analysisHour"
        :travel-time-minutes="DEFAULT_TRAVEL_TIME_MIN"
        :refresh-trigger="serviceRefreshCount"
        :selected-grid="selectedGrid"
        :demand-grid-origin="demandGridOrigin"
        :site-selection-context="activeTab === 'sites' ? siteMapPayload : null"
        :dark-theme="isDarkTheme"
        :active-measure-tool="activeMeasureTool"
        :map3d-config="map3DConfig"
        :collab-overlay="collabMapOverlayPayload"
        :bay-overrides-by-station="mapBridge?.bayOverridesFor3D ?? null"
        :inbox-selected-station-id="mapBridge?.inboxSelectedStationId ?? ''"
        :operational-impact="operationalImpact"
        :active-region-id="activeRegionId"
        :active-region-meta="activeRegionMeta"
        :live-traffic-visible="liveTrafficVisible"
        :live-traffic-summary="liveTrafficSummary"
        :live-traffic-factor="liveTrafficFactor"
        :site-suggestions="siteSuggestionsPayload"
        :show-site-suggestions="siteSuggestionsVisible"
        @select-site-suggestion="handleSelectSiteSuggestion"
        @toggle-live-traffic="toggleLiveTraffic"
        @change-hour="changeAnalysisHour"
        @select-grid="selectGrid"
        @select-inbox-station="mapBridge?.selectStationFromMap($event)"
        @select-3d-bay="mapBridge?.handle3DBaySelected($event)"
        @return-to-demand-grid="returnToDemandGrid"
        @clear-demand-grid-origin="demandGridOrigin = null"
        @scan-around-demand-grid="scanAroundDemandGrid"
        @panel-context-change="handlePanelContextChange"
        @service-map-context="handleServiceMapContext"
        @select-site-candidate="handleSelectSiteCandidate"
        @place-site-in-buffer="handlePlaceSiteInBuffer"
        @select-contour-region="handleSelectContourRegion"
        @change-site-map-mode="mode => { siteMapMode = mode }"
        @select-site-zone="handleSelectSiteZone"
        @pick-site-point="handlePickSitePoint"
        @scan-blank-spot="handleScanBlankSpot"
        @measure-state-change="handleMeasureStateChange"
        @click-outside-study-area="handleClickOutsideStudyArea"
        @3d-pitch-change="pitch => { current3DPitch = pitch }"
        @exit-site-curtain="handleToggleSiteCurtain(false)"
        @inspect-site-impact="payload => { siteInspectedImpact = payload; siteDrawerOpen = true }"
      />

      <!-- 左侧全局固定图标栏：上半区为选址与地图工具，中间留白分区，下半区为需求分析与服务分析入口 -->
      <SiteLeftToolRail
        v-show="activeTab !== 'inbox'"
        :active-tab="activeTab"
        :left-island-open="siteLeftIslandOpen"
        :site-map-mode="siteMapMode"
        :has-active-plan="Boolean(siteActivePlan)"
        :has-saved-range="Boolean(siteBufferCandidate)"
        :contour-view-mode="siteContourViewMode"
        :layer-state="siteRailLayerState"
        :active-measure-tool="activeMeasureTool"
        :measure-count="measureCount"
        :site-plan-ready="Boolean(sitePlanStatus.hasResult)"
        :staged-count="siteStagedCandidateIds.length"
        :staged-labels="siteStagedLabels"
        :curtain-open="siteCurtainOpen"
        :curtain-enabled="siteCurtainEnabled"
        :station-count="serviceMapContext.stations?.length ?? null"
        :substation-count="serviceMapContext.substationsGeojson?.features?.length ?? null"
        @select-tab="selectTab"
        @toggle-left-island="siteLeftIslandOpen = !siteLeftIslandOpen"
        @close-left-island="siteLeftIslandOpen = false"
        @toggle-curtain="handleToggleSiteCurtain"
        @change-map-mode="mode => { siteMapMode = mode }"
        @change-contour-view-mode="handleChangeSiteContourViewMode"
        @toggle-demand-hex="handleToggleSiteDemandHex"
        @toggle-service-voronoi="handleToggleSiteServiceVoronoi"
        @toggle-roads="toggleLiveTraffic"
        @toggle-substations="handleToggleSiteSubstations"
        @toggle-stations="handleToggleSiteStations"
        @toggle-site-suggestions="handleToggleSiteSuggestions"
        @toggle-poi-visible="handleToggleSitePoiVisible"
        @toggle-poi-category="handleToggleSitePoiCategory"
        @reset-site-view="handleToggleSiteIndex"
        @select-measure-tool="handleSelectMeasureTool"
        @clear-measurements="handleClearMeasurements"
        @open-site-plans="openPlansOrImportModal('plans')"
        @open-region-import="openPlansOrImportModal('region-import')"
        @export-site-plan="handleExportSitePlan"
      />

      <!-- 服务监控全屏悬浮层：Atlas 左侧悬浮岛 + 按需滑出右侧单站抽屉 + 底部可展开 24h 时间轴 -->
      <template v-if="activeTab === 'monitoring'">
        <ServiceLeftIsland
          :stations="serviceMapContext.stations"
          :selected-station-id="serviceMapContext.selectedStation?.id || ''"
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="analysisHour"
          :loading="serviceMapContext.loading"
          :error="serviceMapContext.error"
          :station-road-annotations="effectiveStationRoadAnnotations"
          :service-map-mode="serviceMapContext.serviceMapMode"
          :voronoi-mode="serviceMapContext.voronoiMode"
          :voronoi-meta="serviceMapContext.voronoiMeta"
          :visible-status-keys="serviceMapContext.visibleServiceStatusKeys"
          :basemap-style="serviceMapContext.basemapStyle"
          :is3d-mode="serviceMapContext.is3DMode"
          :region-name="activeRegionMeta?.name || '魏都区'"
          :live-traffic-factor="liveTrafficFactor"
          :operational-impact="operationalImpact"
          @select-station="handleFocusServiceStation"
          @focus-road="handleFocusServiceRoad"
          @retry="handleRetryStations"
          @change-map-mode="handleChangeServiceMapMode"
          @change-voronoi-mode="handleChangeVoronoiMode"
          @toggle-status-visibility="handleToggleServiceStatusVisibility"
          @select-basemap="handleSelectServiceBasemap"
          @toggle-3d="handleToggleService3D"
          @open-inbox="selectTab('inbox')"
        />

        <ServiceStationDrawer
          v-if="serviceMapContext.selectedStation"
          :station="serviceMapContext.selectedStation"
          :stations="serviceMapContext.stations"
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="analysisHour"
          :service-map-mode="serviceMapContext.serviceMapMode"
          :voronoi-analysis="serviceMapContext.stationVoronoiAnalysis"
          :station-road-annotations="effectiveStationRoadAnnotations"
          :station-survey="serviceMapContext.selectedStation.stationSurvey ?? selectedStationSurvey"
          :locked-bays="serviceMapContext.selectedStation.lockedBays ?? []"
          :operational-impact="operationalImpact"
          :live-traffic-factor="liveTrafficFactor"
          @close="clearServiceStation"
          @change-hour="changeAnalysisHour"
          @open-full-24h="handleOpenFull24hStationView"
          @open-report="openInboxReport"
        />

        <ServiceHourlyCurveCard
          ref="serviceCurveRef"
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="analysisHour"
          :selected-station="serviceMapContext.selectedStation"
          :stations="serviceMapContext.stations"
          :station-road-annotations="effectiveStationRoadAnnotations"
          :has-right-drawer="Boolean(serviceMapContext.selectedStation)"
          @change-hour="changeAnalysisHour"
          @change-day-type="changeDayType"
        />
      </template>

      <!-- 新增选址全屏悬浮层：候选站点工作台 + 右抽屉 + 底部雾化看板 -->
      <template v-else-if="activeTab === 'sites'">
        <SiteLeftIsland
          :open="siteLeftIslandOpen"
          :plan-status="sitePlanStatus"
          :boundary-geojson="serviceMapContext.boundaryGeojson"
          :hex-grid-geojson="siteAnalysis?.hexGrid"
          :stations="serviceMapContext.stations"
          :buffer-candidate="siteBufferCandidate"
          :impact-source-coords="sitePlanCandidates[0]?.coordinates || null"
          :buffer-scanning="sitePickingLoading"
          :buffer-error="sitePickError"
          :buffer-hint="sitePickHint"
          :buffer-radius-m="siteSearchRadiusM"
          :max-land-price-per-m2="siteMaxLandPricePerM2"
          :selected-contour-region-id="siteSelectedContourRegion?.regionId || ''"
          :candidates="siteZoneCandidates"
          :selected-candidate-id="siteSelectedCandidate?.id || ''"
          :staged-candidate-ids="siteStagedCandidateIds"
          :best-candidate-id="siteOptimalRanking.bestCandidateId || ''"
          :post-impact="sitePlanSingleImpact"
          :spatial-impact="siteActivePlanSpatialImpact"
          :reliability-notice="siteReliabilityNotice"
          :has-long-discount="siteNeedsRoutes"
          :epc-quick-surveys="sitePendingEpcSurveys"
          :loading="siteLoading"
          :region-label="activeRegionMeta ? `${String(activeRegionMeta.city || '').replace(/市$/, '')}${activeRegionMeta.city ? ' · ' : ''}${activeRegionMeta.name}` : '许昌 · 魏都区'"
          @scan-point="handlePickSitePoint"
          @clear-buffer="handleClearSiteBuffer"
          @select-contour-region="handleSelectContourRegion"
          @place-in-region="({ region }) => region?.centerWgs84 && handlePlaceSiteInBuffer({ lng: region.centerWgs84[0], lat: region.centerWgs84[1], region })"
          @select-candidate="handleFocusSiteCandidate"
          @toggle-stage-candidate="handleToggleStageCandidate"
          @clear-staged-plan="handleClearStagedPlan"
          @open-site-plans="openPlansOrImportModal('plans')"
          @open-params-tab="handleOpenSiteParamsTab"
          @promote-epc-survey="handlePromoteEpcSurvey"
          @close="siteLeftIslandOpen = false"
        />

        <SiteCandidateDrawer
          v-if="siteShowRightDrawer"
          ref="siteDrawerRef"
          :impact="siteSelectedCandidateImpact"
          :post-impact="sitePostImpact"
          :decision-impact="siteDecisionImpact"
          :land-mode="siteLandMode"
          :checklist-override="siteSelectedCandidate ? siteChecklistByCandidateId[siteSelectedCandidate.id] : null"
          :contour-region="siteSelectedContourRegion"
          :contour-view-mode="siteContourViewMode"
          :station-config="siteStationConfig"
          :nearby-carriers="siteSelectedNearbyCarriers"
          :buffer-radius-m="siteSearchRadiusM"
          :buffer-station-clearance-m="siteStationClearanceM"
          :max-land-price-per-m2="siteMaxLandPricePerM2"
          :max-budget-wan="siteMaxBudgetWan"
          :max-transformer-kva="siteMaxTransformerKva"
          :max-queue-minutes="siteMaxQueueMinutes"
          :rejected-candidates="siteRejectedCandidates"
          :solver-comparison="siteSolverComparison"
          :is-best="Boolean(siteOptimalRanking.bestCandidateId && siteSelectedCandidateImpact?.candidate?.id === siteOptimalRanking.bestCandidateId)"
          :staged-candidate-ids="siteStagedCandidateIds"
          :inspected-impact="siteInspectedImpact"
          :plot-survey="siteSelectedPlotSurvey"
          @close="siteDrawerOpen = false; siteInspectedImpact = null"
          @clear-inspected-impact="siteInspectedImpact = null"
          @clear-contour-region="handleClearContourRegion"
          @change-contour-view-mode="handleChangeSiteContourViewMode"
          @toggle-stage-candidate="handleToggleStageCandidate"
          @remove-custom-candidate="handleRemoveCustomCandidate"
          @update-checklist="handleUpdateSiteChecklist"
          @select-station-tier="handleSelectStationTier"
          @change-station-config="handleChangeSiteStationConfig"
          @change-land-mode="mode => { siteLandMode = mode }"
          @change-buffer-radius="handleChangeSiteSearchRadius"
          @change-station-clearance="handleChangeSiteStationClearance"
          @change-max-land-price="handleChangeSiteMaxLandPrice"
          @reset-spatial-filters="handleResetSpatialFilters"
          @change-max-budget-wan="handleChangeSiteMaxBudgetWan"
          @change-max-transformer-kva="handleChangeSiteMaxTransformerKva"
          @change-max-queue-minutes="handleChangeSiteMaxQueueMinutes"
          @reset-solver-constraints="handleResetSolverConstraints"
          @open-3d-preview="handleOpenSite3DPreview"
          @focus-location="handleFocusSiteCompareLocation"
          @focus-nearest-substation="handleFocusNearestSubstation"
          @apply-plot-survey="handleApplyPlotSurvey"
        />

        <SiteBottomDock
          :plan-status="sitePlanStatus"
          :plans="siteComparisonPlans"
          :active-plan="siteActivePlan"
          :local-impact="siteLocalHexImpact"
          :spatial-impact="siteActivePlanSpatialImpact"
          :station-relief="sitePlanStationRelief"
          :investment="sitePlanInvestment"
          :decision-impact="siteDecisionImpact"
          :curtain-open="siteCurtainOpen"
          :curtain-enabled="siteCurtainEnabled"
          :day-type="dayType"
          :boundary-geojson="serviceMapContext.boundaryGeojson"
          :hex-grid-geojson="siteAnalysis?.hexGrid"
          :stations="serviceMapContext.stations"
          :candidates="siteZoneCandidates"
          :max-stations="siteMaxStations"
          :has-right-drawer="siteShowRightDrawer"
          :inspected-impact="siteInspectedImpact"
          :solver-comparison="siteSolverComparison"
          :exact-result="siteExactResult"
          :rejected-candidates="siteRejectedCandidates"
          :sensitivity-input="siteSensitivityInput"
          :selected-candidate="siteSelectedCandidate"
          :finance-assumptions="siteFinanceAssumptions"
          @select-plan="key => { siteInspectedImpact = null; handleSelectSitePlan(key) }"
          @generate-plan="handleGenerateSitePlan"
          @retry-finance="planFinanceRetry++"
          @change-max-stations="handleChangeSiteMaxStations"
          @focus-location="handleFocusSiteCompareLocation"
          @open-3d-preview="handleOpenSite3DPreview"
          @inspect-impact="payload => { siteInspectedImpact = payload }"
          @toggle-curtain="handleToggleSiteCurtain"
          @update-finance-assumptions="handleUpdateSiteFinanceAssumptions"
          @reset-finance-assumptions="handleResetSiteFinanceAssumptions"
        />

        <p
          v-if="siteSuggestionsVisible && (siteSuggestionsLoading || siteSuggestionsError)"
          class="site-suggestions-notice"
          :class="{ 'is-error': Boolean(siteSuggestionsError) && !siteSuggestionsLoading }"
          role="status"
        >
          {{ siteSuggestionsLoading ? '正在加载市民建站建议（民意参考层）…' : siteSuggestionsError }}
        </p>

        <div v-if="selectedSiteSuggestion" class="site-suggestion-card-slot">
          <SiteSuggestionDetailCard
            :suggestion="selectedSiteSuggestion"
            :summary="siteSuggestionsPayload || {}"
            :saving="siteSuggestionSaving"
            :error="siteSuggestionSaveError"
            @close="handleCloseSiteSuggestionDetail"
            @save-progress="handleSaveSiteSuggestionProgress"
          />
        </div>

        <SiteStationConfigModal
          v-if="Boolean(sitePendingPickCoords)"
          :open="Boolean(sitePendingPickCoords)"
          :coords="sitePendingPickCoords"
          :initial-radius-m="siteSearchRadiusM"
          :has-saved-range="siteHasSavedRange"
          @confirm="handleConfirmSiteConfig"
          @cancel="handleCancelSiteConfig"
        />

        <SiteLocal3DModal
          v-if="site3dPreviewOpen"
          :open="site3dPreviewOpen"
          :candidate="site3dPreviewCandidate"
          :station-config="siteStationConfig"
          :local-impact="siteLocalHexImpact"
          :post-impact="sitePostImpact"
          :decision-impact="siteDecisionImpact"
          :land-mode="siteLandMode"
          :checklist-override="site3dPreviewCandidate ? siteChecklistByCandidateId[site3dPreviewCandidate.id] : null"
          :nearby-carriers="siteSelectedNearbyCarriers"
          :buffer-station-clearance-m="siteStationClearanceM"
          :max-land-price-per-m2="siteMaxLandPricePerM2"
          :max-budget-wan="siteMaxBudgetWan"
          :max-transformer-kva="siteMaxTransformerKva"
          :max-queue-minutes="siteMaxQueueMinutes"
          :rejected-candidates="siteRejectedCandidates"
          :solver-comparison="siteSolverComparison"
          :stations="serviceMapContext.stations"
          :boundary-geojson="serviceMapContext.boundaryGeojson"
          :dark-theme="isDarkTheme"
          :radius-m="siteSearchRadiusM"
          :region-id="activeRegionId"
          :map3d-config="map3DConfig"
          :day-type="dayType"
          :active-hour="analysisHour"
          :open-fault-reports="collabMapOverlayPayload.openFaultReports"
          @close="site3dPreviewOpen = false"
          @select-station-tier="handleSelectStationTier"
          @change-station-config="handleChangeSiteStationConfig"
          @change-land-mode="mode => { siteLandMode = mode }"
          @change-buffer-radius="handleChangeSiteSearchRadius"
          @change-station-clearance="handleChangeSiteStationClearance"
          @change-max-land-price="handleChangeSiteMaxLandPrice"
          @reset-spatial-filters="handleResetSpatialFilters"
          @change-max-budget-wan="handleChangeSiteMaxBudgetWan"
          @change-max-transformer-kva="handleChangeSiteMaxTransformerKva"
          @change-max-queue-minutes="handleChangeSiteMaxQueueMinutes"
          @reset-solver-constraints="handleResetSolverConstraints"
          @update-checklist="handleUpdateSiteChecklist"
        />
      </template>

      <!-- 需求分析全屏悬浮层：Atlas 左侧悬浮岛 + 按需滑出右侧六边形网格抽屉 + 底部可展开 24h 需求时间轴 -->
      <template v-else-if="activeTab === 'demand'">
        <DemandLeftIsland
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="analysisHour"
          :selected-grid="selectedGrid"
          :panel-context="gridPanelContext"
          :region-name="activeRegionMeta?.name || '魏都区'"
          :operational-impact="operationalImpact"
          @change-hour="changeAnalysisHour"
          @focus-grid="handleFocusGrid"
          @select-search-suggestion="handleSelectSearchSuggestion"
          @open-full-24h="handleOpenFull24hGridView"
          @change-hex-side="handleChangeHexSide"
          @toggle-boundary="handleToggleBoundary"
          @toggle-hex-grid="handleToggleHexGrid"
          @toggle-stations="handleToggleStations"
          @toggle-poi-all="handleTogglePoiAll"
          @toggle-poi-category="handleTogglePoiCategory"
          @select-basemap="handleSelectServiceBasemap"
          @toggle-3d="handleToggleService3D"
          @retry-pois="handleRetryPois"
          @retry-stations="handleRetryStations"
          @focus-coords="coords => demandMapRef?.flyToCoordinates?.(coords)"
        />

        <DemandGridDrawer
          v-if="showDemandRightDrawer"
          ref="demandGridDrawerRef"
          :selected-grid="selectedGrid"
          :grid-detail="gridPanelContext.gridDetail || null"
          :demand-snapshot="gridPanelContext.demandSnapshot || null"
          :day-type="dayType"
          :time-period="timePeriod"
          :is3d-mode="Boolean(serviceMapContext.is3DMode)"
          :active-tab="activeTab"
          :map3d-config="map3DConfig"
          :pitch3d="current3DPitch"
          @close="handleCloseDemandDrawer"
          @focus-station="handleFocusStation"
          @open-grid-analysis="openDemandGridAnalysis"
          @update-3d-config="handleUpdate3DConfig"
          @update-3d-pitch="handleUpdate3DPitch"
          @apply-3d-preset="handleApply3DCameraPreset"
          @reset-3d-config="handleReset3DConfig"
        />

        <HourlyDemandCurveCard
          ref="demandCurveRef"
          :day-type="dayType"
          :time-period="timePeriod"
          :active-hour="analysisHour"
          :selected-grid="selectedGrid"
          :grid-detail="gridPanelContext.gridDetail || null"
          :has-right-drawer="showDemandRightDrawer"
          :ev-total-vehicles="activeRegionEvTotal"
          @change-hour="changeAnalysisHour"
          @change-day-type="changeDayType"
        />
      </template>

      <!-- 非需求分析页签进入 3D 且未打开专属抽屉时，在右侧复用同一套极简 3D 设计侧边栏 -->
      <DemandGridDrawer
        v-if="showStandalone3DDesignDrawer"
        :selected-grid="null"
        :is3d-mode="true"
        :active-tab="activeTab"
        :map3d-config="map3DConfig"
        :pitch3d="current3DPitch"
        @close="demand3DDrawerOpen = false"
        @update-3d-config="handleUpdate3DConfig"
        @update-3d-pitch="handleUpdate3DPitch"
        @apply-3d-preset="handleApply3DCameraPreset"
        @reset-3d-config="handleReset3DConfig"
      />
    </section>
  </main>

  <AiAssistantPanel
    v-if="hasOpenedAiPanel"
    :open="aiPanelOpen && activeTab !== 'inbox'"
    :region-epoch="regionEpoch"
    :dark-theme="isDarkTheme"
    :active-region-id="activeRegionId"
    :active-region-meta="activeRegionMeta"
    @close="aiPanelOpen = false"
    @execute-actions="handleExecuteAiActions"
  />

  <SitePlansModal
    v-if="sitePlansModalOpen"
    :open="sitePlansModalOpen"
    :initial-tab="sitePlansInitialTab"
    :plan-status="sitePlanStatus"
    :current-draft="siteCurrentPlanDraft"
    :regions="availableRegions"
    :active-region-id="activeRegionId"
    :dark-theme="isDarkTheme"
    @close="sitePlansModalOpen = false"
    :restore-message="restoreMessage"
    :restore-pending="Boolean(restoreController)"
    :region-refresh-error="regionRefreshError"
    @cancel-restore="cancelPlanRestore"
    @apply-plan="handleApplySavedPlan"
    @region-imported="handleRegionImported"
  />

  <RegionCompareModal
    v-if="regionCompareOpen"
    :open="regionCompareOpen"
    :active-region-id="activeRegionId"
    :scenario-key="siteScenarioKey"
    :scenario-label="siteScenarioSummary"
    @close="regionCompareOpen = false"
    @select-region="id => { handleSelectRegion(id); regionCompareOpen = false }"
  />

  <OpsCollabShell
    v-if="opsActive || arrivalReport"
    :key="`${regionEpoch}:${authUser?.username}:${opsActive}`"
    ref="opsShell"
    :workspace="opsActive"
    :service-map-context="serviceMapContext"
    :day-type="dayType"
    :time-period="timePeriod"
    :analysis-hour="analysisHour"
    :live-traffic-factor-info="liveTrafficFactorInfo"
    :is-dark-theme="isDarkTheme"
    :sse-connected="sseConnected"
    :arrival-report="arrivalReport"
    :ticket="pendingTicket"
    @ticket-opened="pendingTicket = ''"
    @close-arrival="arrivalReport = null"
    @synced="collabSyncedAt = $event"
    @focus-station="demandMapRef?.focus3DStation?.($event)"
    @select-bay="demandMapRef?.select3DBay?.($event.stationId, $event.bayNumber)"
    @toggle-theme="toggleTheme"
    @select-app-tab="selectTab"
  />
  </template>
</template>

<style scoped>
.auth-checking-shell {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--surface-page, #f1f5f9);
  color: var(--text-secondary, #475569);
  font-size: 13px;
  font-weight: 500;
}

/* 全应用 Felt 全屏地图工作区：地图画布 100vw × 100vh 铺底，雾化导航栏与悬浮岛全部浮于画布上方 */
.workspace-shell {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: 0;
}

.center-map-column {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.center-map-card {
  flex: 1;
  min-height: 0;
  height: auto !important;
}

.site-suggestions-notice {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 26;
  margin: 0;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface-elevated, rgba(255, 255, 255, 0.96));
  box-shadow: var(--felt-shadow-sm, 0 4px 12px rgba(15, 23, 42, 0.1));
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
  white-space: nowrap;
  pointer-events: none;
}

.site-suggestions-notice.is-error {
  border-color: rgba(220, 38, 38, 0.32);
  color: var(--status-danger, #dc2626);
}

/* 民意详情卡停靠右侧，避开左侧工具轨与底部看板；关闭后不占用布局 */
.site-suggestion-card-slot {
  position: absolute;
  top: calc(var(--nav-float-offset, 60px) + 8px);
  right: 16px;
  z-index: 25;
  width: min(340px, calc(100vw - 32px));
}
</style>
