<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { createAsyncPanel } from '../../../shared/layout/asyncPanel.js'
// 导入高德 JS API 2.0 单例加载器
import { loadAMapSDK } from '../config/amapLoader.js'
// 导入高德多套官方底图预设、坐标纠偏与核心工具
import {
  AMAP_BASEMAP_OPTIONS,
  DEFAULT_3D_MIN_ZOOM,
  DEFAULT_3D_PITCH,
  DEFAULT_3D_ROTATION,
  DEFAULT_BASEMAP_STYLE,
  DEFAULT_MAP_ZOOM,
  fromMapCoordinate,
  resolveAmapDisplayConfig,
  toMapCoordinate,
  WEIDU_CENTER_WGS84,
} from '../config/basemaps.js'
// 导入六边形点选空间判断工具
import {
  findHexGridSummaryAtLngLat,
  HEX_SIDE_DEFAULT_M,
  isPointInsideBoundaryGeoJSON,
} from '../models/hexGrid.js'
// 导入浏览器定位、空间测量、需求图层、服务图层、选址图层组合式函数
import { useMapLocation } from '../composables/useMapLocation.js'
import { useMapMeasureLayers } from '../composables/useMapMeasureLayers.js'
import { useCollabMapOverlay } from '../composables/useCollabMapOverlay.js'
import { useOperationalImpactOverlay } from '../composables/useOperationalImpactOverlay.js'
import { useSiteSuggestionsLayer } from '../composables/useSiteSuggestionsLayer.js'
import { findStationInList } from '../../service/models/mobileCollabHelpers.js'
import { useDemandMapLayers } from '../composables/useDemandMapLayers.js'
import { useServiceMapLayers } from '../../service/composables/useServiceMapLayers.js'
import { useSiteMapLayers } from '../../sites/composables/useSiteMapLayers.js'
// 导入底图切换，以及按需懒加载的 3D 沙盘、2D 参考小地图与主地图卷帘组件（首屏 2D 不加载 MapLibre）
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import MapBasemapSwitcher from './MapBasemapSwitcher.vue'
const Weidu3DCityCanvas = createAsyncPanel(() => import('./Weidu3DCityCanvas.vue'), { title: '3D 城市沙盘', variant: 'overlay' })
const Mini2DReferenceMap = createAsyncPanel(() => import('./Mini2DReferenceMap.vue'), { title: '2D 参考小地图', variant: 'overlay' })
const SiteCurtainOverlay = createAsyncPanel(() => import('../../sites/components/SiteCurtainOverlay.vue'), { title: '选址卷帘对比', variant: 'overlay' })
const DemandServiceCurtainOverlay = createAsyncPanel(() => import('./DemandServiceCurtainOverlay.vue'), { title: '供需双变量卷帘', variant: 'overlay' })
import { createDefault3DConfig, filterStationsInViewport } from '../models/map3dStyle.js'
// 导入模板中用到的服务监控与选址常量/格式化函数
import { formatStationShortTitle } from '../../service/models/serviceLiveStatus.js'
import { SERVICE_MAP_MODES, SERVICE_STATION_STATUS } from '../../service/models/serviceMap.js'
import {
  buildServiceGridCoverageDetail,
  SERVICE_GRID_COVERAGE_LEGENDS,
  SERVICE_GRID_COVERAGE_METRICS,
} from '../../service/models/serviceGridCoverage.js'
import {
  buildDistrictRoadCapabilitySummary,
  pointInGeoJSONGeometry,
  ROAD_CONGESTION_STATUS,
  VORONOI_LOAD_TIERS,
} from '../../service/models/serviceRoadNetwork.js'
import { FIVE_G_META } from '../../service/models/twoStepAccess.js'
import { SITE_HEX_COLORS, SITE_MAP_MODES } from '../../sites/models/siteSelection.js'

// 图例色块与地图六边形严格同源（单一真源 FIVE_G_META / SITE_HEX_COLORS），避免颜色漂移
function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '').replace('#', '')
  if (clean.length !== 6) return hex
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function makeFiveGLegendStyle(code) {
  const meta = FIVE_G_META[code] || FIVE_G_META.G0
  const alpha = Math.max(0.28, Math.min(0.85, (meta.fillOpacity ?? 0.3) + 0.16))
  return {
    backgroundColor: hexToRgba(meta.fill, alpha),
    borderColor: meta.stroke,
    borderStyle: code === 'G0' ? 'dashed' : 'solid',
  }
}

const DEMAND_GAP_LEGEND_ITEMS = [
  { code: 'G1', label: 'G1 盲区', style: makeFiveGLegendStyle('G1') },
  { code: 'G2', label: 'G2 低供', style: makeFiveGLegendStyle('G2') },
  { code: 'G3', label: 'G3 远郊', style: makeFiveGLegendStyle('G3') },
  { code: 'G4', label: 'G4 达标', style: makeFiveGLegendStyle('G4') },
  { code: 'G5', label: 'G5 充裕', style: makeFiveGLegendStyle('G5') },
  { code: 'G0', label: 'G0 待核', style: makeFiveGLegendStyle('G0') },
]

const SITE_BLANK_LEGEND_ITEMS = [
  { code: 'G1', label: '优先空白', style: makeFiveGLegendStyle('G1') },
  { code: 'G2', label: '高需低供', style: makeFiveGLegendStyle('G2') },
  { code: 'G3', label: '远郊盲区', style: makeFiveGLegendStyle('G3') },
  { code: 'dimmed', label: '其余已覆盖', style: { backgroundColor: 'rgba(241, 245, 249, 0.72)', borderColor: '#cbd5e1', borderStyle: 'solid' } },
]

const SITE_COVERAGE_LEGEND_ITEMS = [
  { key: 'existing', label: '既有覆盖', style: { backgroundColor: SITE_HEX_COLORS.existing_covered.fill, borderColor: SITE_HEX_COLORS.existing_covered.stroke } },
  { key: 'newly', label: '新增覆盖', style: { backgroundColor: SITE_HEX_COLORS.newly_covered.fill, borderColor: SITE_HEX_COLORS.newly_covered.stroke } },
  { key: 'uncovered', label: '仍未覆盖', style: { backgroundColor: SITE_HEX_COLORS.uncovered.fill, borderColor: SITE_HEX_COLORS.uncovered.stroke } },
]

const props = defineProps({
  activeTab: {
    type: String,
    required: true,
  },
  dayType: {
    type: String,
    required: true,
  },
  timePeriod: {
    type: String,
    required: true,
  },
  // 由父组件 App.vue 统一持有的当前选中六边形摘要（未选中时为 null）
  selectedGrid: {
    type: Object,
    default: null,
  },
  demandGridOrigin: { type: Object, default: null },
  // 服务监控专用：当前聚焦小时（0~23）、顶栏研究车程阈值（分钟）与刷新序号
  activeHour: {
    type: Number,
    default: 9,
  },
  travelTimeMinutes: {
    type: Number,
    default: 10,
  },
  refreshTrigger: {
    type: Number,
    default: 0,
  },
  // 新增选址专用：由 App.vue 打包下发的片区、候选、1km 扫查与方案上下文
  siteSelectionContext: {
    type: Object,
    default: null,
  },
  // 全局 Atlas 黑色系配色开关（驱动 2D 高德暗黑底图与 3D 暗夜城市白模）
  darkTheme: {
    type: Boolean,
    default: false,
  },
  // 仿 Felt 顶栏空间测量工具（'' | 'pin' | 'line' | 'polygon' | 'circle'）
  activeMeasureTool: {
    type: String,
    default: '',
  },
  // 右侧 3D 设计侧边栏下发的建筑配色与需求功能柱配置
  map3dConfig: {
    type: Object,
    default: () => createDefault3DConfig(),
  },
  // 移动端 × PC 端实时协同态势（未解决封枪告警 + 活跃动态改道飞线）
  collabOverlay: {
    type: Object,
    default: null,
  },
  // 站点回传工作台实时逐枪覆写（直接联动共享 3D 沙盘车位与枪位颜色/状态）
  bayOverridesByStation: {
    type: Object,
    default: null,
  },
  // 站点回传工作台当前选中站点 ID（用于主地图 2D/3D 双向高亮）
  inboxSelectedStationId: {
    type: String,
    default: '',
  },
  // CL-OPS-STD v2.0 跨模块运营封锁联动快照（有效服务能力与长期可靠供给）
  operationalImpact: {
    type: Object,
    default: null,
  },
  // 站级 6h 供给能力与路网分摊负荷（用于泰森服务区承载压力着色，与左岛/右抽屉同源）
  stationLoads: {
    type: Object,
    default: null,
  },
  // 多城市研究区切换（默认 weidu 许昌魏都区）
  activeRegionId: {
    type: String,
    default: 'weidu',
  },
  activeRegionMeta: {
    type: Object,
    default: null,
  },
  liveTrafficVisible: {
    type: Boolean,
    default: false,
  },
  liveTrafficSummary: {
    type: String,
    default: '',
  },
  liveTrafficFactor: {
    type: Number,
    default: 1,
  },
  // 市民建站建议民意快照（含 WGS84 转换坐标与共识点），仅作民意参考层
  siteSuggestions: {
    type: [Object, Array],
    default: null,
  },
  // 是否开启图层弹窗中的「市民建站建议（民意参考）」图层
  showSiteSuggestions: {
    type: Boolean,
    default: false,
  },
  // 需求分析 2D 供需对照与 S07 10 分钟泰森卷帘状态（由 App.vue 单一数据源下发）
  demandCurtainOpen: {
    type: Boolean,
    default: false,
  },
  demandMapMetric: {
    type: String,
    default: 'index',
  },
  demandActiveGapTier: {
    type: String,
    default: '',
  },
  demandGapSummary: {
    type: Object,
    default: null,
  },
  demandWhatIfDegradedIds: {
    type: Array,
    default: () => [],
  },
  demandTwoStepAccess: {
    type: Object,
    default: null,
  },
  allPeriodMeta: {
    type: Object,
    default: null,
  },
  virtualCollabActive: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'change-hour',
  'select-grid',
  'return-to-demand-grid',
  'clear-demand-grid-origin',
  'scan-around-demand-grid',
  'panel-context-change',
  'service-map-context',
  'toggle-live-traffic',
  'select-site-candidate',
  'place-site-in-buffer',
  'select-contour-region',
  'change-site-map-mode',
  'select-site-zone',
  'exit-site-curtain',
  'exit-demand-curtain',
  'select-gap-tier',
  'inspect-site-impact',
  'pick-site-point',
  'scan-blank-spot',
  'toggle-site-pick-mode',
  'measure-state-change',
  'click-outside-study-area',
  '3d-pitch-change',
  'scene-3d-context-change',
  'select-inbox-station',
  'select-3d-bay',
  'select-site-suggestion',
  'trigger-virtual-collab',
  'clear-virtual-collab',
])

const isMonitoringTab = computed(() => props.activeTab === 'monitoring')
const isSitesTab = computed(() => props.activeTab === 'sites')
const isDemandTab = computed(() => props.activeTab === 'demand')
const isInboxTab = computed(() => props.activeTab === 'inbox')
const activeGridOrigin = computed(() => (
  isMonitoringTab.value || isSitesTab.value ? props.demandGridOrigin : null
))

// 魏都区核心商圈默认 3D 观察点（未选中网格且当前视野过远时推进到这里展示高德全城 3D 建筑）
const DEFAULT_3D_FOCUS_WGS84 = [113.852, 34.035]
const ERROR_TOAST_DURATION_MS = 5000

// 【状态区 1：DOM 引用、地图核心实例与弹窗投影坐标】
const mapStageEl = ref(null)
const mapContainerEl = ref(null)
const hasEntered3D = ref(false)
const weidu3dRef = ref(null)
let pending3DEnterCamera = null

watch(weidu3dRef, (instance) => {
  if (instance && pending3DEnterCamera && is3DMode.value) {
    const payload = pending3DEnterCamera
    pending3DEnterCamera = null
    instance.enterFrom2DCamera?.(payload)
  }
})
const mapStageSize = ref({ width: 800, height: 540 })
const mapMounted = ref(false)
const mapLoaded = ref(false)
const mapError = ref('')
const currentZoom = ref(DEFAULT_MAP_ZOOM)
const currentResolutionM = ref(null)
const currentBearing = ref(0)
const helpMenuOpen = ref(false)
const helpMenuRef = ref(null)
const serviceLegendCollapsed = ref(true)

watch(
  () => props.activeTab,
  () => {
    serviceLegendCollapsed.value = true
  },
  { immediate: true },
)

// 【状态区 2：高德官方多套底图与全城 3D 建筑楼块状态】
const basemapVisible = ref(true)
const basemapStyle = ref(DEFAULT_BASEMAP_STYLE)
const roadNetVisible = ref(true)
const is3DMode = ref(false)
const selected3DStationId = ref('')
const viewportBounds2D = ref(null)
const viewportStationsOpen = ref(false)
const camera3DState = ref({
  lng: WEIDU_CENTER_WGS84[0],
  lat: WEIDU_CENTER_WGS84[1],
  zoom: 15.2,
  bearing: -14,
  bounds: null,
})

// 【状态区 3：跨模块共享原始空间要素与高德句柄】
const rawPoisWgs84 = shallowRef(null)
const rawStationsWgs84 = shallowRef(null)

let AMapRef = null
let map = null
let gridOriginMarker = null
let satelliteLayer = null
let roadNetLayer = null
let trafficLayer = null
let buildings3DLayer = null
let selected2DStationHighlightMarker = null
let resizeObserver = null
let projectionRafId = null
let isUnmounted = false
let savedDemandHexVisible = true
let isDarkBasemapActive = false
let pendingManualLocate = false

// 兼容 useMapLocation 契约的轻量高德 Marker 适配器
class AmapLocationMarkerAdapter {
  constructor({ element } = {}) {
    this.element = element
    this.marker = null
    this.coords = null
  }

  setLngLat(coords) {
    this.coords = coords
    if (this.marker) {
      this.marker.setPosition(coords)
    }
    return this
  }

  addTo(mapAdapter) {
    const rawMap = mapAdapter?.rawMap
    if (!AMapRef || !rawMap || !this.coords) return this
    this.marker = new AMapRef.Marker({
      position: this.coords,
      content: this.element,
      offset: new AMapRef.Pixel(-8, -8),
      zIndex: 120,
    })
    rawMap.add(this.marker)
    return this
  }

  remove() {
    if (this.marker && map) {
      map.remove(this.marker)
    }
    this.marker = null
  }
}

function getLocationMapAdapter() {
  if (!map) return null
  const isManualLocation = pendingManualLocate
  return {
    rawMap: map,
    flyTo({ center, zoom }) {
      if (!map || !Array.isArray(center)) return
      if (!isManualLocation && (activeGridOrigin.value || demandLayers.getUserHasManuallyChangedGrid())) return
      map.setZoomAndCenter(zoom ?? 15, center, false, 600)
    },
  }
}

function createUserLocationElement() {
  const dot = document.createElement('div')
  dot.className = 'user-location-dot'
  dot.title = '当前定位位置（WGS84 → GCJ-02）'
  return dot
}

const locationAbortController = new AbortController()
const userLocationWgs84Proxy = ref(null)

let demandLayers = null
let serviceLayers = null
let siteLayers = null

function updateSelectedGridProjection() {
  if (map) currentZoom.value = map.getZoom()
}

function updateSelectedServiceStationProjection() {}

function fitDistrictBounds({ immediate = false } = {}) {
  const boundaryPolygons = demandLayers?.getBoundaryPolygons() || []
  if (!map || boundaryPolygons.length === 0) return false
  map.setFitView(boundaryPolygons, immediate, [36, 36, 36, 36], 13.5)
  map.setPitch(is3DMode.value ? DEFAULT_3D_PITCH : 0, immediate, immediate ? 0 : 450)
  map.setRotation(is3DMode.value ? DEFAULT_3D_ROTATION : 0, immediate, immediate ? 0 : 450)
  return true
}

function focusStation(station) {
  if (!Number.isFinite(station?.lng) || !Number.isFinite(station?.lat)) return
  if (Math.abs(station.lng) > 180 || Math.abs(station.lat) > 90) return
  if (is3DMode.value) {
    weidu3dRef.value?.focusStationFrom2D?.(station)
  }
  if (!map) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15.5),
    toMapCoordinate([station.lng, station.lat], 'street'),
    false,
    500,
  )
}

function flyToCoordinates({ lng, lat, zoom = 16 } = {}) {
  if (typeof lng !== 'number' || typeof lat !== 'number') return
  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({ lng, lat, zoom: Math.max(16, zoom), pitch: 58 })
  }
  if (!map) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : zoom),
    toMapCoordinate([lng, lat], 'street'),
    false,
    600,
  )
}

// 1. 需求分析图层 composable
demandLayers = useDemandMapLayers({
  getMap: () => map,
  getAMap: () => AMapRef,
  mapLoaded,
  focusStation,
  isUnmounted: () => isUnmounted,
  dayType: () => props.dayType,
  timePeriod: () => props.timePeriod,
  selectedGrid: () => props.selectedGrid,
  activeMeasureTool: () => props.activeMeasureTool,
  isDemandTab,
  isMonitoringTab,
  isSitesTab,
  is3DMode,
  darkTheme: () => props.darkTheme,
  getIsDarkBasemapActive: () => isDarkBasemapActive,
  map3dConfig: () => props.map3dConfig,
  rawPoisWgs84,
  rawStationsWgs84,
  regionId: () => props.activeRegionId,
  evTotalVehicles: () => props.activeRegionMeta?.ev_total_vehicles ?? null,
  analysisGridSideM: () => props.activeRegionMeta?.analysis_grid_side_m ?? 500,
  getActiveGridOrigin: () => activeGridOrigin.value,
  getSiteShowDemandHex: () => siteLayers?.siteShowDemandHex.value ?? false,
  getLocating: () => locating.value,
  userLocationWgs84: userLocationWgs84Proxy,
  demandMapMetric: () => props.demandMapMetric,
  demandActiveGapTier: () => props.demandActiveGapTier,
  demandGapSummary: () => props.demandGapSummary,
  demandWhatIfDegradedIds: () => props.demandWhatIfDegradedIds,
  isServiceGridCoverageActive: () => isMonitoringTab.value && serviceLayers?.serviceActiveMode?.value === 'grid_coverage',
  getServiceGridCoverageAccess: () => props.stationLoads?.twoStepAccess ?? null,
  getServiceGridMetric: () => serviceLayers?.serviceGridMetric?.value || 'sat',
  getSelectedServiceGridId: () => serviceLayers?.selectedServiceGridId?.value || '',
  onSelectServiceGrid: gid => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (now - (serviceLayers?.getLastStationClickTimestamp?.() || 0) < 80) return
    serviceLayers?.selectServiceGrid?.(gid)
  },
  fitDistrictBounds,
  emitSelectGrid: summary => emit('select-grid', summary),
  updateSelectedGridProjection,
})

const {
  boundaryLoading,
  boundaryLoaded,
  boundaryError,
  boundaryVisible,
  hexSideLengthM,
  allowLargeScale,
  hexGridVisible,
  hexGridStats,
  calloutOpen,
  poiLoading,
  poiLoaded,
  poiError,
  poiVisible,
  poiCounts,
  poiTotalCount,
  enabledPoiCategories,
  rawBoundaryGeojson,
  rawHexGridWgs84,
  spatialGridIndex,
  demandSnapshot,
  siteGrid,
  siteAnalysis,
  analysisSideM,
  isBaselineScale,
  gridVersion,
  selectedGridDetail,
  topDemandGrids,
  showDemandScale,
  demandScaleGradient,
  demandScaleScenario,
  enrichedHexGridFor3D,
  hexZoneSectorsFor3D,
  poiCategoryItems,
  activePoiLegendCategories,
  syncHexDemandColors,
  syncBoundaryStrokeColor,
  toggleBoundaryVisibility,
  setHexGridOverlayVisibility,
  toggleHexGridVisibility,
  handleHexPolygonClick,
  rebuildHexGrid,
  setHexSideLength,
  handleHexSideInput,
  loadWeiduBoundary,
  togglePoiVisibility,
  togglePoiCategory,
  resetPoiFilters,
  loadWeiduPois,
  closeCalloutPopup,
} = demandLayers

const activeRegionName = computed(() => (
  props.activeRegionMeta?.name || (props.activeRegionId === 'weidu' ? '魏都区' : props.activeRegionId)
))
const activeRegionFullLabel = computed(() => {
  const city = String(props.activeRegionMeta?.city || '').replace(/市$/, '')
  const name = activeRegionName.value
  if (city && name && !name.includes(city)) return `${city}${name}`
  return name || '许昌魏都区'
})

// 2. 浏览器定位组合式函数
const {
  locating,
  locationError,
  userLocationWgs84,
  locateUser,
  dismissLocationError,
  disposeLocation,
} = useMapLocation({
  getMap: getLocationMapAdapter,
  signal: locationAbortController.signal,
  Marker: AmapLocationMarkerAdapter,
  createMarkerElement: createUserLocationElement,
  onLocateSuccess: wgs84 => {
    const isManual = pendingManualLocate
    pendingManualLocate = false
    if (!rawHexGridWgs84.value) return
    const locatedGrid = findHexGridSummaryAtLngLat(rawHexGridWgs84.value, wgs84)
    if (!locatedGrid) return
    if (
      isManual
      || (demandLayers.getAutoSelectionMode() === 'fallback' && !demandLayers.getUserHasManuallyChangedGrid())
      || (!props.selectedGrid && !demandLayers.getUserHasManuallyChangedGrid())
    ) {
      demandLayers.setAutoSelectionMode('location')
      emit('select-grid', locatedGrid)
    }
  },
  onInitialFailed: () => {
    pendingManualLocate = false
    if (!isSitesTab.value && !activeGridOrigin.value && !demandLayers.getUserHasManuallyChangedGrid()) {
      fitDistrictBounds({ immediate: true })
    }
  },
})

watch(userLocationWgs84, val => {
  userLocationWgs84Proxy.value = val
}, { immediate: true })

watch(locationError, (message, _previous, onCleanup) => {
  if (!message) return
  pendingManualLocate = false
  const timer = window.setTimeout(dismissLocationError, ERROR_TOAST_DURATION_MS)
  onCleanup(() => window.clearTimeout(timer))
}, { flush: 'sync' })

function handleLocateClick() {
  if (locating.value) return
  pendingManualLocate = true
  locateUser()
}

// 3. 服务监控图层 composable
serviceLayers = useServiceMapLayers({
  getMap: () => map,
  getAMap: () => AMapRef,
  isUnmounted: () => isUnmounted,
  dayType: () => props.dayType,
  timePeriod: () => props.timePeriod,
  darkTheme: () => props.darkTheme,
  activeMeasureTool: () => props.activeMeasureTool,
  isMonitoringTab,
  isSitesTab,
  isInboxTab,
  is3DMode,
  getWeidu3DRef: () => weidu3dRef.value,
  getSiteSelectionContext: () => props.siteSelectionContext,
  // 选址只显示高德路况，静态道路留给服务监控的「道路耗时」独立叠加开关。
  getSiteShowRoads: () => false,
  getOperationalImpact: () => props.operationalImpact,
  getStationLoads: () => props.stationLoads,
  rawStationsWgs84,
  rawPoisWgs84,
  regionId: () => props.activeRegionId,
  focusStation,
  onSelectInboxStation: (station) => {
    if (!station) return
    selected3DStationId.value = String(station.id || '')
    sync2DSelectedStationHighlight(station)
    emit('select-inbox-station', station)
  },
  updateSelectedServiceStationProjection,
})

const {
  serviceActiveMode,
  roadLayerVisible,
  serviceGridMetric,
  selectedServiceGridId,
  voronoiBasis,
  capabilityVoronoiAvailable,
  activeSingleVoronoiId,
  visibleServiceStatusKeys,
  selectedRoadOsmId,
  selectedServiceStationId,
  stationsLoading,
  stationsLoaded,
  stationsError,
  stationsVisible,
  stationTotalCount,
  rawRoadSpeedsWgs84,
  stationRoadAnnotations,
  serviceVoronoiPayload,
  serviceStationSummary,
  dedupStationsFor3D,
  selectedServiceStation,
  activeSingleVoronoiStationId,
  activeStationVoronoiAnalysis,
  voronoiMeta,
  selectedRoadDetail,
  activeVoronoiFor3D,
  syncSelectedServiceHalo,
  syncStationMarkerStyles,
  clearSelectedServiceStation,
  focusServiceStation,
  toggleStationsVisibility,
  showStationsOverlayGroup,
  rebuildStationMarkersIfReady,
  loadWeiduStations,
  syncRoadNetworkStyles,
  syncVoronoiVisibility,
  loadServiceVoronoiData,
  abortVoronoiFetch,
  clearVoronoiCache,
  toggleServiceStatusVisibility,
  rebuildRoadPolylinesIfReady,
  loadServiceRoadData,
  closeSelectedRoad,
  focusRoad,
  setServiceMapMode,
  setRoadLayerVisible,
  toggleRoadLayerVisibility,
  setServiceGridMetric,
  setGaugeFilterStationIds,
  setHoveredServiceStationId,
  selectServiceGrid,
  setVoronoiBasis,
  setServiceStageRing,
} = serviceLayers

const selectedServiceGridDetail = computed(() => {
  if (!isMonitoringTab.value || serviceActiveMode.value !== 'grid_coverage') return null
  const gid = selectedServiceGridId.value
  if (!gid) return null
  const feat = rawHexGridWgs84.value?.features?.find(f => String(f?.properties?.gridId || '') === gid)
  const p = feat?.properties || null
  const hexSummary = p
    ? { gridId: gid, centerLng: p.centerLng, centerLat: p.centerLat, sideLengthM: p.sideLengthM, areaKm2: p.areaKm2 }
    : null
  return buildServiceGridCoverageDetail({
    gridId: gid,
    twoStepAccess: props.stationLoads?.twoStepAccess ?? null,
    stationLoads: props.stationLoads,
    stations: serviceStationSummary.value.stations || [],
    demandSnapshot: siteAnalysis.value?.demandSnapshot ?? demandSnapshot.value ?? null,
    activeHour: props.activeHour,
    metric: serviceGridMetric.value,
    hexSummary,
  })
})

watch(
  [isMonitoringTab, serviceActiveMode, serviceGridMetric, selectedServiceGridId, () => props.stationLoads?.twoStepAccess],
  () => {
    if (!isMonitoringTab.value) return
    const showHex = serviceActiveMode.value === 'grid_coverage'
    setHexGridOverlayVisibility(showHex)
    if (showHex) syncHexDemandColors()
  },
  { flush: 'post' },
)

const roadSpeedKmh = computed(() => {
  const baseSpeed = buildDistrictRoadCapabilitySummary(
    stationRoadAnnotations.value,
    props.dayType,
    props.timePeriod,
  ).avgSpeedKmh
  if (typeof baseSpeed !== 'number' || !Number.isFinite(baseSpeed)) return baseSpeed
  const factor = Number.isFinite(props.liveTrafficFactor) && props.liveTrafficFactor > 0 ? props.liveTrafficFactor : 1
  return Number(Math.max(8, baseSpeed / factor).toFixed(1))
})

// 4. 新增选址图层 composable
function syncAmapDisplayLayers() {
  if (!map) return
  const cfg = resolveAmapDisplayConfig(basemapStyle.value, {
    basemapVisible: basemapVisible.value,
    roadNetVisible: roadNetVisible.value,
    is3DMode: is3DMode.value,
    darkTheme: props.darkTheme,
  })

  isDarkBasemapActive = cfg.isDarkBasemap
  map.setMapStyle(cfg.mapStyle)
  map.setFeatures(cfg.features)

  if (satelliteLayer) {
    if (cfg.showSatellite) satelliteLayer.show()
    else satelliteLayer.hide()
  }
  if (roadNetLayer) {
    if (cfg.showRoadNetTile) roadNetLayer.show()
    else roadNetLayer.hide()
  }
  if (buildings3DLayer) {
    if (cfg.show3DBuildings) buildings3DLayer.show()
    else buildings3DLayer.hide()
  }

  syncBoundaryStrokeColor(cfg.isDarkBasemap ? '#cbd5e1' : '#334155')
  syncHexDemandColors()
}

siteLayers = useSiteMapLayers({
  getMap: () => map,
  getAMap: () => AMapRef,
  getMapStageEl: () => mapStageEl.value,
  isUnmounted: () => isUnmounted,
  mapLoaded,
  isSitesTab,
  is3DMode,
  getWeidu3DRef: () => weidu3dRef.value,
  regionId: () => props.activeRegionId,
  siteSelectionContext: () => props.siteSelectionContext,
  siteGrid,
  getActiveGridOrigin: () => activeGridOrigin.value,
  basemapStyle,
  roadNetVisible,
  syncAmapDisplayLayers,
  stationsVisible,
  poiVisible,
  enabledPoiCategories,
  setHexGridOverlayVisibility,
  flyToCoordinates,
  emitSelectSiteCandidate: id => emit('select-site-candidate', id),
  emitPlaceSiteInBuffer: payload => emit('place-site-in-buffer', payload),
  emitScanBlankSpot: spot => emit('scan-blank-spot', spot),
  emitPickSitePoint: coords => emit('pick-site-point', coords),
})

const {
  siteActiveMode,
  siteShowDemandHex,
  siteShowSubstations,
  siteDisplayedMode,
  substationsPointsGeojson,
  curtainProjectionTick,
  curtainStageSize,
  syncCurtainStageSize,
  projectWgs84ToContainer,
  toggleSiteDemandHex,
  syncSubstationsVisibility,
  loadWeiduSubstations,
  toggleSiteSubstations,
  focusNearestSubstation,
  getSiteLayerState,
  focusSiteCandidate,
  focusSiteLocation,
} = siteLayers

const serviceModes = SERVICE_MAP_MODES.map(({ key, label }) => ({ value: key, label }))
const serviceView = computed({
  get: () => serviceActiveMode.value,
  set(mode) {
    setServiceMapMode(mode)
  },
})
const siteModes = computed(() => SITE_MAP_MODES.map(({ key, label }) => ({
  value: key,
  label,
  disabled: key === 'coverage_gain' && !props.siteSelectionContext?.activePlan,
})))

function selectSiteMode(mode) {
  siteActiveMode.value = mode
  emit('change-site-map-mode', mode)
}

// 5. 空间测量与 PostGIS 附近站检索 composable
const measureLayers = useMapMeasureLayers({
  getMap: () => map,
  getAMap: () => AMapRef,
  isUnmounted: () => isUnmounted,
  activeMeasureTool: () => props.activeMeasureTool,
  is3DMode,
  toggle3DMode,
  stationsList: computed(() => serviceStationSummary.value.stations || []),
  regionId: () => props.activeRegionId,
  emitMeasureStateChange: payload => emit('measure-state-change', payload),
  onMeasureToolChange: () => syncStationMarkerStyles(),
})

const {
  completedMeasurements,
  draftMeasurePoints,
  activeMeasureOption,
  liveMeasureSummary,
  canFinishMeasureDraft,
  postgisNearbyState,
  resetPostgisNearbyState,
  focusPostgisStation,
  exitMeasureMode,
  clearMeasurements,
  undoMeasurePoint,
  finishCurrentMeasure,
  handleMeasureClick,
  handleMeasureMouseMove,
  handleMeasureDblClick,
  handleMeasureKeydown,
} = measureLayers

// 选址卷帘开启态：仅保留相关线路与端点，隐藏无关的红点告警、运维联动、民意圈与顶部重叠加条
const isSiteCurtainActive = computed(() => Boolean(
  isSitesTab.value && !is3DMode.value && props.siteSelectionContext?.curtainOpen,
))

// 6. 移动端 × PC 端实时态势覆盖层（封枪告警脉冲 + 改道红绿飞线）
const {
  renderCollabOverlays,
  clearCollabOverlays,
} = useCollabMapOverlay({
  getMap: () => map,
  getAMap: () => AMapRef,
  isUnmounted: () => isUnmounted,
  isMonitoringTab,
  isInboxTab,
  isSitesTab: computed(() => isSitesTab.value && !isSiteCurtainActive.value),
  isDemandTab,
  is3DMode,
  stationsList: computed(() => serviceStationSummary.value.stations || []),
  collabOverlay: () => props.collabOverlay,
  onSelectStation: (station) => {
    if (!station) return
    if (isInboxTab.value) {
      selected3DStationId.value = String(station.id || '')
      selectedServiceStationId.value = station.id
      syncSelectedServiceHalo(station)
      sync2DSelectedStationHighlight(station)
      syncStationMarkerStyles()
      focusStation(station)
      emit('select-inbox-station', station)
      return
    }
    focusServiceStation(station)
  },
})

// 6.5 运营封锁跨模块联动标注覆盖层（服务覆盖收缩与长期低可靠站点）
const {
  renderOverlays: renderOpsImpactOverlays,
  clearOverlays: clearOpsImpactOverlays,
} = useOperationalImpactOverlay({
  getMap: () => map,
  getAMap: () => AMapRef,
  isUnmounted: () => isUnmounted,
  activeTab: () => (isSiteCurtainActive.value ? '' : props.activeTab),
  is3DMode,
  darkTheme: () => props.darkTheme,
  operationalImpact: () => props.operationalImpact,
  onSelectStation: (stImpact) => {
    if (!stImpact) return
    const matched = serviceStationSummary.value.stations.find(s => String(s.id) === String(stImpact.stationId))
    if (matched) {
      focusServiceStation(matched)
    } else if (Number.isFinite(stImpact.lng) && Number.isFinite(stImpact.lat)) {
      flyToCoordinates({ lng: stImpact.lng, lat: stImpact.lat, zoom: 15.6 })
    }
  },
  onFocusCoords: coords => flyToCoordinates(coords),
})

// 6.6 新增选址「市民建站建议（民意参考）」图层覆盖层（WGS84 圆圈 + 共识点）
const {
  renderSiteSuggestions,
  dispose: disposeSiteSuggestions,
} = useSiteSuggestionsLayer({
  getMap: () => map,
  getAMap: () => AMapRef,
  isUnmounted: () => isUnmounted,
  activeTab: () => (isSiteCurtainActive.value ? '' : props.activeTab),
  is3DMode,
  mapReady: () => mapLoaded.value,
  visible: () => props.showSiteSuggestions && !isSiteCurtainActive.value,
  suggestions: () => props.siteSuggestions,
  onSelectSuggestion: item => emit('select-site-suggestion', item),
})

// ==================== 共享上下文输出、错误浮条、比例尺与 2D/3D 视图联动 ====================
const activeErrorMessage = computed(() => (
  boundaryError.value || mapError.value || poiError.value || stationsError.value
))

const visibleErrorMessage = ref('')
const errorToastVersion = ref(0)
let errorToastTimer = null

function clearErrorToastTimer() {
  if (errorToastTimer !== null) {
    window.clearTimeout(errorToastTimer)
    errorToastTimer = null
  }
}

function dismissErrorBanner() {
  clearErrorToastTimer()
  visibleErrorMessage.value = ''
}

watch(
  activeErrorMessage,
  nextMessage => {
    clearErrorToastTimer()
    if (!nextMessage) {
      visibleErrorMessage.value = ''
      return
    }
    visibleErrorMessage.value = nextMessage
    errorToastVersion.value += 1
    errorToastTimer = window.setTimeout(() => {
      dismissErrorBanner()
    }, ERROR_TOAST_DURATION_MS)
  },
  { immediate: true },
)

const panelContext = computed(() => ({
  gridDetail: selectedGridDetail.value,
  demandSnapshot: demandSnapshot.value,
  siteAnalysis: siteAnalysis.value,
  topDemandGrids: topDemandGrids.value,
  hexGridStats: hexGridStats.value,
  hexSideLengthM: hexSideLengthM.value,
  analysisSideM: analysisSideM.value,
  isBaselineScale: isBaselineScale.value,
  gridVersion: gridVersion.value,
  allowLargeScale: allowLargeScale.value,
  boundaryVisible: boundaryVisible.value,
  hexGridVisible: hexGridVisible.value,
  stationsVisible: stationsVisible.value,
  poiVisible: poiVisible.value,
  poiCategories: poiCategoryItems.value,
  basemapStyle: basemapStyle.value,
  is3DMode: is3DMode.value,
  rawHexGridWgs84: rawHexGridWgs84.value,
  rawPoisWgs84: rawPoisWgs84.value,
  spatialGridIndex: spatialGridIndex.value,
  poiLoaded: poiLoaded.value,
  poisLoading: poiLoading.value,
  poiError: poiError.value,
  poiTotalCount: poiTotalCount.value,
  stationsLoaded: stationsLoaded.value,
  stationsLoading: stationsLoading.value,
  stationsError: stationsError.value,
  stationTotalCount: stationTotalCount.value,
}))

watch(
  panelContext,
  nextContext => {
    emit('panel-context-change', nextContext)
  },
  { immediate: true },
)

const gridOriginInStudyArea = computed(() => {
  const grid = activeGridOrigin.value
  const boundary = rawBoundaryGeojson.value
  if (!grid || !boundary) return null
  return isPointInsideBoundaryGeoJSON(boundary, [grid.centerLng, grid.centerLat])
})

const gridOriginServiceText = computed(() => {
  const grid = activeGridOrigin.value
  if (!grid) return ''
  if (gridOriginInStudyArea.value === false) return '格中心位于研究区外'
  if (!isMonitoringTab.value) return ''
  const features = serviceVoronoiPayload.value?.voronoi?.features
  if (!Array.isArray(features)) return '格中心的服务区暂未就绪'
  const area = features.find(feature => pointInGeoJSONGeometry(grid.centerLng, grid.centerLat, feature.geometry))
  if (!area) return '格中心在车程服务区外'
  return `格中心所在服务区 · ${formatStationShortTitle(area.properties?.stationName) || '可达站点'}`
})

const gridOriginTooltip = computed(() => {
  const grid = activeGridOrigin.value
  if (!grid) return ''
  const parts = [`需求格 ${grid.gridId}`]
  if (grid.sideLengthM) parts.push(`${grid.sideLengthM} m`)
  if (gridOriginServiceText.value) parts.push(gridOriginServiceText.value)
  return parts.join(' · ')
})

const showServiceGridLegendBar = computed(
  () => isMonitoringTab.value && serviceActiveMode.value === 'grid_coverage',
)

const showServicePartitionLegendBar = computed(
  () => isMonitoringTab.value && serviceActiveMode.value === 'partition',
)

const showSitesOverlayLegendBar = computed(
  () => isSitesTab.value && !is3DMode.value,
)

const showTopSecondLegendBar = computed(
  () => showServiceGridLegendBar.value || showServicePartitionLegendBar.value || showSitesOverlayLegendBar.value,
)

const servicePartitionLegendTitle = computed(() => (
  voronoiBasis.value === 'capability'
    ? '单站 15 分钟含排队（离线）· 承载压力'
    : `单站 ${props.travelTimeMinutes} 分钟纯车程 · 承载压力`
))

const serviceGridLegendItems = computed(
  () => SERVICE_GRID_COVERAGE_LEGENDS[serviceGridMetric.value] || SERVICE_GRID_COVERAGE_LEGENDS.sat,
)

// 顶部服务监控指标按钮悬停 0.5s 后才弹出解释气泡，避免快速划过时干扰地图操作。
const TOP_PILL_TOOLTIP_DELAY_MS = 500
const ROAD_LAYER_TOOLTIP_TEXT = '道路耗时（TTI）：叠加当前时段路网拥堵指数；TTI 为情景车程与畅通车程的比值，越大越拥堵。'
const activeTopPillTipKey = ref('')
let topPillTipTimer = null

function clearTopPillTip() {
  if (topPillTipTimer !== null) {
    clearTimeout(topPillTipTimer)
    topPillTipTimer = null
  }
  activeTopPillTipKey.value = ''
}

function scheduleTopPillTip(key) {
  if (isUnmounted) return
  clearTopPillTip()
  topPillTipTimer = window.setTimeout(() => {
    topPillTipTimer = null
    if (isUnmounted) return
    activeTopPillTipKey.value = key
  }, TOP_PILL_TOOLTIP_DELAY_MS)
}

watch([isMonitoringTab, serviceActiveMode], clearTopPillTip)

watch(
  [
    serviceStationSummary,
    selectedServiceStation,
    activeStationVoronoiAnalysis,
    rawBoundaryGeojson,
    rawRoadSpeedsWgs84,
    substationsPointsGeojson,
    stationRoadAnnotations,
    serviceActiveMode,
    roadLayerVisible,
    serviceGridMetric,
    selectedServiceGridId,
    selectedServiceGridDetail,
    voronoiBasis,
    capabilityVoronoiAvailable,
    voronoiMeta,
    visibleServiceStatusKeys,
    basemapStyle,
    is3DMode,
    mapLoaded,
    boundaryLoading,
    stationsLoading,
    stationsError,
    siteShowDemandHex,
    siteShowSubstations,
    stationsVisible,
    poiVisible,
    enabledPoiCategories,
  ],
  () => {
    emit('service-map-context', {
      mapLoaded: mapLoaded.value,
      stationsLoaded: stationsLoaded.value,
      loading: stationsLoading.value,
      error: stationsError.value,
      counts: serviceStationSummary.value.counts,
      stations: serviceStationSummary.value.stations,
      selectedStation: selectedServiceStation.value,
      stationVoronoiAnalysis: activeStationVoronoiAnalysis.value,
      boundaryGeojson: rawBoundaryGeojson.value,
      rawRoadSpeeds: rawRoadSpeedsWgs84.value,
      substationsGeojson: substationsPointsGeojson.value,
      stationRoadAnnotations: stationRoadAnnotations.value,
      serviceMapMode: serviceActiveMode.value,
      roadLayerVisible: roadLayerVisible.value,
      serviceGridMetric: serviceGridMetric.value,
      selectedServiceGridId: selectedServiceGridId.value,
      selectedServiceGridDetail: selectedServiceGridDetail.value,
      voronoiBasis: voronoiBasis.value,
      capabilityVoronoiAvailable: capabilityVoronoiAvailable.value,
      voronoiMeta: voronoiMeta.value,
      voronoiPayload: serviceVoronoiPayload.value,
      visibleServiceStatusKeys: visibleServiceStatusKeys.value,
      basemapStyle: basemapStyle.value,
      is3DMode: is3DMode.value,
      siteLayerState: getSiteLayerState(),
    })
  },
  { immediate: true },
)

function syncViewState() {
  if (!map || is3DMode.value) return
  currentZoom.value = map.getZoom()
  currentBearing.value = map.getRotation()
  if (typeof map.getResolution === 'function') {
    const res = Number(map.getResolution())
    currentResolutionM.value = Number.isFinite(res) && res > 0 ? res : null
  }
  const b = map.getBounds?.()
  const sw = b?.getSouthWest?.()
  const ne = b?.getNorthEast?.()
  if (sw && ne) {
    const [west, south] = fromMapCoordinate([sw.getLng(), sw.getLat()], 'street')
    const [east, north] = fromMapCoordinate([ne.getLng(), ne.getLat()], 'street')
    if ([west, south, east, north].every(Number.isFinite)) {
      viewportBounds2D.value = [west, south, east, north]
    }
  }
}

const FELT_SCALE_STEPS_M = [20, 40, 100, 200, 400, 1000, 2000, 4000, 10000, 20000]

function formatFeltScaleDistance(meters) {
  if (meters >= 1000) {
    const km = meters / 1000
    return `${Number.isInteger(km) ? km : km.toFixed(1)}km`
  }
  return `${Math.round(meters)}m`
}

const feltScaleBar = computed(() => {
  const zoom = Number.isFinite(currentZoom.value) ? currentZoom.value : DEFAULT_MAP_ZOOM
  const latRad = (WEIDU_CENTER_WGS84[1] * Math.PI) / 180
  let metersPerPx = (156543.03392 * Math.cos(latRad)) / Math.pow(2, zoom)
  if (is3DMode.value) {
    metersPerPx = (78271.51696 * Math.cos(latRad)) / Math.pow(2, zoom)
  } else if (Number.isFinite(currentResolutionM.value) && currentResolutionM.value > 0) {
    metersPerPx = currentResolutionM.value
  }

  let bestStep = FELT_SCALE_STEPS_M[FELT_SCALE_STEPS_M.length - 1]
  let bestDiff = Infinity
  for (const step of FELT_SCALE_STEPS_M) {
    const px = step / metersPerPx
    const diff = Math.abs(px - 108)
    if (px >= 72 && px <= 148 && diff < bestDiff) {
      bestDiff = diff
      bestStep = step
    }
  }
  if (!Number.isFinite(bestDiff)) {
    for (const step of FELT_SCALE_STEPS_M) {
      const px = step / metersPerPx
      const diff = Math.abs(px - 108)
      if (diff < bestDiff) {
        bestDiff = diff
        bestStep = step
      }
    }
  }
  const widthPx = Math.max(76, Math.min(136, Math.round(bestStep / metersPerPx)))
  return {
    zoomLabel: `${zoom.toFixed(1)}z`,
    halfLabel: formatFeltScaleDistance(bestStep / 2),
    fullLabel: formatFeltScaleDistance(bestStep),
    widthPx,
  }
})

const compassStyle = computed(() => ({
  transform: `rotate(${currentBearing.value}deg)`,
}))
const showCompassBtn = computed(() => Math.abs(Number(currentBearing.value) || 0) >= 1)

function toggleHelpMenu() {
  helpMenuOpen.value = !helpMenuOpen.value
}

function closeHelpMenu() {
  helpMenuOpen.value = false
}

function handleHelpMenuOutsideClick(event) {
  if (!helpMenuOpen.value) return
  if (helpMenuRef.value && !helpMenuRef.value.contains(event.target)) {
    helpMenuOpen.value = false
  }
}

function handleHelpMenuKeydown(event) {
  if (event.defaultPrevented) return
  if (event.key === 'Escape' && helpMenuOpen.value) {
    event.preventDefault()
    helpMenuOpen.value = false
    return
  }
  handleMeasureKeydown(event)
}

function runHelpAction(action) {
  closeHelpMenu()
  if (action === 'reset-district') resetDistrictView()
  else if (action === 'reset-north') resetNorthBearing()
  else if (action === 'toggle-3d') toggle3DMode()
  else if (action === 'toggle-legend') {
    serviceLegendCollapsed.value = !serviceLegendCollapsed.value
  }
}

watch(
  () => props.darkTheme,
  () => {
    syncAmapDisplayLayers()
    syncStationMarkerStyles()
  },
)

function selectBasemapStyle(styleId) {
  const option = AMAP_BASEMAP_OPTIONS.find(item => item.id === styleId)
  if (!option) return
  basemapStyle.value = option.id
  if (!basemapVisible.value) {
    basemapVisible.value = true
  }
  if (option.supportsRoadNet) {
    roadNetVisible.value = option.defaultRoadNet
  }
  syncAmapDisplayLayers()
}

function toggleRoadNetVisibility() {
  roadNetVisible.value = !roadNetVisible.value
  syncAmapDisplayLayers()
}
function toggleBasemapVisibility() {
 basemapVisible .value = !basemapVisible.value
  syncAmapDisplayLayers()
}


function resolveCurrent2DCameraWgs84() {
  if (!map) {
    return { lng: DEFAULT_3D_FOCUS_WGS84[0], lat: DEFAULT_3D_FOCUS_WGS84[1], zoom: 14.2 }
  }
  const center = map.getCenter?.()
  const rawZoom = typeof map.getZoom === 'function' ? map.getZoom() : 13.8
  const gcj = center ? [center.lng ?? center.getLng?.(), center.lat ?? center.getLat?.()] : null
  const wgs = gcj && Number.isFinite(gcj[0]) && Number.isFinite(gcj[1])
    ? fromMapCoordinate(gcj, 'street')
    : DEFAULT_3D_FOCUS_WGS84
  return { lng: wgs[0], lat: wgs[1], zoom: rawZoom }
}

const effective3DStationId = computed(() => (
  isInboxTab.value
    ? (props.inboxSelectedStationId || selected3DStationId.value || '')
    : (isMonitoringTab.value
      ? (selectedServiceStationId.value || selected3DStationId.value || '')
      : (selected3DStationId.value || selectedServiceStationId.value || ''))
))

function findStationByAnyId(stationId) {
  const sid = String(stationId || '')
  if (!sid) return null
  return dedupStationsFor3D.value.find(s => String(s.id ?? s.stationId ?? '') === sid)
    || serviceStationSummary.value.stations.find(s => String(s.id) === sid)
    || null
}

function sync2DSelectedStationHighlight(station) {
  if (!map || !AMapRef) return
  if (selected2DStationHighlightMarker) {
    map.remove(selected2DStationHighlightMarker)
    selected2DStationHighlightMarker = null
  }
  if (!station || !Number.isFinite(Number(station.lng)) || !Number.isFinite(Number(station.lat))) return

  const safeName = String(station.name || station.title || '选中充电站')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  const gcjPos = toMapCoordinate([Number(station.lng), Number(station.lat)], 'street')
  selected2DStationHighlightMarker = new AMapRef.Marker({
    position: gcjPos,
    content: `
      <div class="amap-2d-selected-pin">
        <span class="amap-2d-selected-label">${safeName}</span>
        <span class="amap-2d-selected-ring"></span>
        <span class="amap-2d-selected-core"></span>
      </div>
    `,
    offset: new AMapRef.Pixel(0, 0),
    anchor: 'bottom-center',
    zIndex: 135,
    bubble: true,
  })
  map.add(selected2DStationHighlightMarker)
}

function resolve3DBayFocusStation(cam) {
  // 1. 优先聚焦当前已选中的充电站
  const currentSelected = selectedServiceStation.value || findStationByAnyId(selected3DStationId.value)
  if (currentSelected && Number.isFinite(Number(currentSelected.lng ?? currentSelected.coordinates?.[0]))) {
    return currentSelected
  }
  const pool = dedupStationsFor3D.value.length > 0
    ? dedupStationsFor3D.value
    : (serviceStationSummary.value.stations || [])
  // 2. 其次聚焦存在移动端实况封枪告警的站点
  const openFaults = props.collabOverlay?.openFaultReports || []
  if (openFaults.length > 0) {
    const faultStation = findStationInList(pool, openFaults[0])
    if (faultStation) return faultStation
  }
  // 3. 兜底挑选距离当前 2D 视野中心最近的公开有枪充电站，确保切入 3D 立即可见车位与枪位状态
  let best = null
  let bestDist2 = Number.POSITIVE_INFINITY
  const cx = Number.isFinite(cam?.lng) ? cam.lng : DEFAULT_3D_FOCUS_WGS84[0]
  const cy = Number.isFinite(cam?.lat) ? cam.lat : DEFAULT_3D_FOCUS_WGS84[1]
  for (const st of pool) {
    const lng = Number(st?.lng ?? st?.coordinates?.[0])
    const lat = Number(st?.lat ?? st?.coordinates?.[1])
    const guns = (Number(st?.dcGuns) || 0) + (Number(st?.acGuns) || 0) || Number(st?.gunCount) || 0
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || guns <= 0) continue
    if (st?.publicAccess === false) continue
    const d2 = (lng - cx) ** 2 + (lat - cy) ** 2
    if (d2 < bestDist2) {
      bestDist2 = d2
      best = st
    }
  }
  return best
}

function toggle3DMode() {
  const next3D = !is3DMode.value
  is3DMode.value = next3D
  syncAmapDisplayLayers()

  if (next3D) {
    const cam = resolveCurrent2DCameraWgs84()
    let targetLng = cam.lng
    let targetLat = cam.lat
    let targetZoom = 19.3
    let focusStationId = ''

    const siteCtx = props.siteSelectionContext
    const activeBufferCenter = isSitesTab.value
      ? (siteCtx?.bufferZone?.clickCoordinates || siteCtx?.bufferZone?.coordinates || null)
      : null
    const siteFocusCandidate = isSitesTab.value
      ? (siteCtx?.candidates?.find(c => c?.isCustom)
        || siteCtx?.candidates?.find(c => c?.id === siteCtx?.selectedCandidateId)
        || null)
      : null

    if (siteFocusCandidate && Array.isArray(siteFocusCandidate.coordinates) && siteFocusCandidate.coordinates.length >= 2) {
      targetLng = Number(siteFocusCandidate.coordinates[0])
      targetLat = Number(siteFocusCandidate.coordinates[1])
      focusStationId = String(siteFocusCandidate.id || 'proposed_p1')
      targetZoom = 19.3
    } else if (Array.isArray(activeBufferCenter) && activeBufferCenter.length >= 2) {
      targetLng = Number(activeBufferCenter[0])
      targetLat = Number(activeBufferCenter[1])
      targetZoom = 15.2
    } else {
      const bayStation = resolve3DBayFocusStation(cam)
      if (bayStation) {
        const stLng = Number(bayStation.lng ?? bayStation.coordinates?.[0])
        const stLat = Number(bayStation.lat ?? bayStation.coordinates?.[1])
        targetLng = stLng
        targetLat = stLat
        focusStationId = String(bayStation.id ?? bayStation.stationId ?? '')
        if (focusStationId) selected3DStationId.value = focusStationId
        targetZoom = 19.3
      } else {
        targetLng = DEFAULT_3D_FOCUS_WGS84[0]
        targetLat = DEFAULT_3D_FOCUS_WGS84[1]
        targetZoom = 15.6
      }
    }

    camera3DState.value = {
      lng: targetLng,
      lat: targetLat,
      zoom: targetZoom,
      bearing: -14,
    }
    const enterPayload = {
      lng: targetLng,
      lat: targetLat,
      zoom: targetZoom,
      pitch: 54,
      bearing: -14,
      focusStationId,
    }
    hasEntered3D.value = true
    if (weidu3dRef.value?.enterFrom2DCamera) {
      weidu3dRef.value.enterFrom2DCamera(enterPayload)
    } else {
      pending3DEnterCamera = enterPayload
    }
    currentResolutionM.value = null
    currentZoom.value = targetZoom
    return
  }

  pending3DEnterCamera = null
  const exitCam = weidu3dRef.value?.easeToFlatForExit?.()
  if (map) {
    if (exitCam && Number.isFinite(exitCam.lng) && Number.isFinite(exitCam.lat)) {
      map.setZoomAndCenter(
        Math.max(11.2, Math.min(18.5, exitCam.zoom)),
        toMapCoordinate([exitCam.lng, exitCam.lat], 'street'),
        true,
      )
    }
    map.setPitch(0, true)
    map.setRotation(0, true)
    currentBearing.value = 0
    syncViewState()
    const activeSel = effective3DStationId.value ? findStationByAnyId(effective3DStationId.value) : null
    sync2DSelectedStationHighlight(activeSel)
  }
}

const viewport2DStationsState = computed(() => {
  const { inViewStations, selectedStation } = filterStationsInViewport(
    dedupStationsFor3D.value,
    viewportBounds2D.value,
    effective3DStationId.value,
  )
  let cLng = WEIDU_CENTER_WGS84[0]
  let cLat = WEIDU_CENTER_WGS84[1]
  if (Array.isArray(viewportBounds2D.value) && viewportBounds2D.value.length >= 4) {
    cLng = (viewportBounds2D.value[0] + viewportBounds2D.value[2]) / 2
    cLat = (viewportBounds2D.value[1] + viewportBounds2D.value[3]) / 2
  }
  const sorted = [...inViewStations].sort((a, b) => {
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1
    const da = (a.lng - cLng) ** 2 + (a.lat - cLat) ** 2
    const db = (b.lng - cLng) ** 2 + (b.lat - cLat) ** 2
    return da - db
  })
  return {
    inViewStations: sorted,
    selectedStation,
  }
})

function selectAndFocus2DStation(station) {
  if (!station || !map) return
  const sid = String(station.id ?? station.stationId ?? '')
  if (sid) {
    selected3DStationId.value = sid
    if (isMonitoringTab.value) {
      const matched = serviceStationSummary.value.stations.find(s => String(s.id) === sid)
      if (matched) {
        selectedServiceStationId.value = matched.id
        syncSelectedServiceHalo(matched)
      }
    }
  }
  sync2DSelectedStationHighlight(station)
  const gcj = toMapCoordinate([Number(station.lng), Number(station.lat)], 'street')
  map.setZoomAndCenter(Math.max(map.getZoom(), 15.8), gcj, false, 360)
}

function handle3DSelectStation(stationId) {
  const targetId = String(stationId || '')
  if (!targetId) return
  selected3DStationId.value = targetId
  const matchedAny = findStationByAnyId(targetId)
  if (matchedAny) {
    sync2DSelectedStationHighlight(matchedAny)
  }
  const matchedService = serviceStationSummary.value.stations.find(s => String(s.id) === targetId)
  if (matchedService && (isMonitoringTab.value || isInboxTab.value)) {
    selectedServiceStationId.value = matchedService.id
    syncSelectedServiceHalo(matchedService)
  }
  if (isInboxTab.value) {
    emit('select-inbox-station', matchedAny || matchedService || targetId)
  }
}

function handle3DSelectGridAt({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  const rawBoundaryWgs84 = demandLayers.getRawBoundaryWgs84()
  if (isMonitoringTab.value) {
    if (rawBoundaryWgs84 && !isPointInsideBoundaryGeoJSON(rawBoundaryWgs84, [lng, lat]) && selectedServiceStationId.value) {
      clearSelectedServiceStation()
    }
    return
  }
  if (!rawHexGridWgs84.value) return
  const located = findHexGridSummaryAtLngLat(rawHexGridWgs84.value, [lng, lat])
  if (!located) {
    if (props.selectedGrid) {
      demandLayers.setUserHasManuallyChangedGrid(true)
      calloutOpen.value = false
      emit('select-grid', null)
    }
    return
  }
  demandLayers.setUserHasManuallyChangedGrid(true)
  calloutOpen.value = true
  emit('select-grid', located)
}

function handleSitePointPick({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  const rawBoundaryWgs84 = demandLayers.getRawBoundaryWgs84()
  if (rawBoundaryWgs84 && !isPointInsideBoundaryGeoJSON(rawBoundaryWgs84, [lng, lat])) {
    emit('click-outside-study-area')
    return
  }
  emit('pick-site-point', { lng, lat })
}

function handle3DBearingChange(bearing) {
  if (Number.isFinite(bearing)) {
    currentBearing.value = -bearing
  }
}

function handle3DZoomChange(zoom) {
  if (is3DMode.value && Number.isFinite(zoom)) {
    currentZoom.value = zoom
  }
}

function handle3DCameraChange(cam) {
  if (!cam || !Number.isFinite(cam.lng) || !Number.isFinite(cam.lat)) return
  camera3DState.value = {
    lng: cam.lng,
    lat: cam.lat,
    zoom: Number.isFinite(cam.zoom) ? cam.zoom : camera3DState.value.zoom,
    bearing: Number.isFinite(cam.bearing) ? cam.bearing : camera3DState.value.bearing,
    bounds: Array.isArray(cam.bounds) && cam.bounds.length >= 4 ? cam.bounds : camera3DState.value.bounds,
  }
}

function handleMini2DJumpTo({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  weidu3dRef.value?.jumpToFrom2DMiniMap?.({ lng, lat })
}

function handleMini2DSelectStation(station) {
  if (!station) return
  const sid = String(station.id ?? station.stationId ?? '')
  if (sid) {
    selected3DStationId.value = sid
    if (isMonitoringTab.value) {
      const matched = serviceStationSummary.value.stations.find(s => String(s.id) === sid)
      if (matched) {
        selectedServiceStationId.value = matched.id
        syncSelectedServiceHalo(matched)
      }
    }
  }
  weidu3dRef.value?.focusStationFrom2D?.(station)
}

function handleMapClick(event) {
  if (!event?.lnglat) return
  const lng = typeof event.lnglat.getLng === 'function' ? event.lnglat.getLng() : event.lnglat.lng
  const lat = typeof event.lnglat.getLat === 'function' ? event.lnglat.getLat() : event.lnglat.lat
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  const wgs84Point = fromMapCoordinate([lng, lat], 'street')

  if (props.activeMeasureTool) {
    handleMeasureClick(wgs84Point)
    return
  }
  if (isSitesTab.value) {
    handleSitePointPick({ lng: wgs84Point[0], lat: wgs84Point[1] })
    return
  }

  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const rawBoundaryWgs84 = demandLayers.getRawBoundaryWgs84()
  if (isInboxTab.value) {
    return
  }
  if (isMonitoringTab.value) {
    if (now - serviceLayers.getLastStationClickTimestamp() < 80) return
    if (rawBoundaryWgs84 && !isPointInsideBoundaryGeoJSON(rawBoundaryWgs84, wgs84Point) && selectedServiceStationId.value) {
      clearSelectedServiceStation()
    }
    return
  }

  if (now - demandLayers.getLastHexClickTimestamp() < 80) return
  const hit = (hexGridVisible.value && rawHexGridWgs84.value)
    ? findHexGridSummaryAtLngLat(rawHexGridWgs84.value, wgs84Point)
    : null
  if (hit?.gridId) {
    handleHexPolygonClick(hit.gridId)
    return
  }
  if (props.selectedGrid) {
    demandLayers.setUserHasManuallyChangedGrid(true)
    calloutOpen.value = false
    emit('select-grid', null)
  }
}

function clearGridOriginMarker() {
  if (map && gridOriginMarker) map.remove(gridOriginMarker)
  gridOriginMarker = null
}

function focusGridOrigin() {
  const grid = activeGridOrigin.value
  if (!grid || !map) return
  const { centerLng: lng, centerLat: lat } = grid
  map.setZoomAndCenter(15.4, toMapCoordinate([lng, lat], 'street'), false, 420)
  if (is3DMode.value) weidu3dRef.value?.flyToLocation?.({ lng, lat, zoom: 15.8 })
}

watch([activeGridOrigin, () => props.activeTab, mapLoaded], () => {
  clearGridOriginMarker()
  const grid = activeGridOrigin.value
  if (!grid || !map || !AMapRef || !mapLoaded.value) return
  gridOriginMarker = new AMapRef.CircleMarker({
    center: toMapCoordinate([grid.centerLng, grid.centerLat], 'street'),
    radius: 12,
    strokeColor: '#6d28d9',
    strokeWeight: 3,
    strokeOpacity: 1,
    fillColor: '#a78bfa',
    fillOpacity: 0.28,
    zIndex: 132,
    bubble: true,
  })
  map.add(gridOriginMarker)
  focusGridOrigin()
}, { flush: 'post' })

// 一次页签变更只处理一次离场和入场，图层统一读取最终状态。
watch(() => props.activeTab, (tab, previous, onCleanup) => {
  if (previous === 'monitoring') {
    abortVoronoiFetch()
    selectedServiceStationId.value = ''
    selectedServiceGridId.value = ''
    selectedRoadOsmId.value = ''
    hexGridVisible.value = savedDemandHexVisible
  }
  if (previous === 'inbox') sync2DSelectedStationHighlight(null)

  if (tab === 'monitoring' || tab === 'inbox') {
    if (tab === 'monitoring') {
      savedDemandHexVisible = hexGridVisible.value
      hexGridVisible.value = false
    }
    if (!stationsVisible.value) {
      stationsVisible.value = true
      showStationsOverlayGroup()
    }
  }
  if (tab !== 'demand') calloutOpen.value = false
  if (tab === 'demand' && hexGridVisible.value) {
    // 先让面板完成一帧绘制，再显示全区网格。切走或卸载会取消未执行的回调。
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (isDemandTab.value && hexGridVisible.value) setHexGridOverlayVisibility(true)
      })
    })
    onCleanup(() => cancelAnimationFrame(frame))
  } else if (tab === 'monitoring' && serviceActiveMode.value === 'grid_coverage') {
    setHexGridOverlayVisibility(true)
    syncHexDemandColors()
  } else {
    setHexGridOverlayVisibility(isSitesTab.value && siteShowDemandHex.value)
  }
  if (tab === 'sites' || previous === 'sites') syncSubstationsVisibility()
  if (tab === 'sites') void loadWeiduSubstations()
  if (tab === 'sites' || tab === 'monitoring') {
    void loadServiceRoadData()
    if (tab === 'monitoring') void loadServiceVoronoiData()
  } else {
    syncRoadNetworkStyles()
  }
})

watch(
  [isInboxTab, () => props.inboxSelectedStationId],
  ([inbox, nextId]) => {
    if (!inbox) return
    const sid = String(nextId || '')
    selected3DStationId.value = sid
    selectedServiceStationId.value = sid
    sync2DSelectedStationHighlight(sid ? findStationByAnyId(sid) : null)
  },
)

watch(
  () => props.refreshTrigger,
  nextVal => {
    if (isMonitoringTab.value && nextVal > 0) {
      if (mapLoaded.value) {
        void loadWeiduBoundary()
      }
      void loadWeiduStations()
      void loadServiceRoadData({ force: true })
      clearVoronoiCache()
      void loadServiceVoronoiData({ force: true })
    }
  },
)

function scheduleSelectedGridProjection() {
  if (projectionRafId !== null) return
  projectionRafId = requestAnimationFrame(() => {
    projectionRafId = null
    syncViewState()
    if (
      (isSitesTab.value && props.siteSelectionContext?.curtainOpen)
      || (isDemandTab.value && !is3DMode.value && props.demandCurtainOpen)
    ) {
      syncCurtainStageSize()
      curtainProjectionTick.value += 1
    }
    if (props.selectedGrid) {
      updateSelectedGridProjection()
    }
    if (selectedServiceStation.value) {
      updateSelectedServiceStationProjection()
    }
  })
}

watch(
  [() => props.demandCurtainOpen, isDemandTab, is3DMode, () => props.dayType, () => props.timePeriod],
  ([open, demand, in3D]) => {
    if (!open || !demand || in3D) return
    syncCurtainStageSize()
    curtainProjectionTick.value += 1
  },
)

function resetDistrictView() {
  if (is3DMode.value) {
    weidu3dRef.value?.resetDistrict?.()
    return
  }
  if (!map) return
  if (fitDistrictBounds({ immediate: false })) return
  const fallbackCenter = Array.isArray(props.activeRegionMeta?.center_wgs84) && props.activeRegionMeta.center_wgs84.length >= 2
    ? props.activeRegionMeta.center_wgs84
    : WEIDU_CENTER_WGS84
  const fallbackZoom = Number.isFinite(Number(props.activeRegionMeta?.default_zoom))
    ? Number(props.activeRegionMeta.default_zoom)
    : DEFAULT_MAP_ZOOM
  map.setZoomAndCenter(fallbackZoom, toMapCoordinate(fallbackCenter, 'street'), false, 500)
  map.setPitch(0, false, 450)
  map.setRotation(0, false, 450)
}

watch(
  () => props.activeRegionId,
  (nextRegion, prevRegion) => {
    if (!nextRegion || nextRegion === prevRegion) return
    selected3DStationId.value = ''
    sync2DSelectedStationHighlight(null)
    demandLayers?.resetDemandOverlaysForRegionChange?.()
    serviceLayers?.resetServiceOverlaysForRegionChange?.()
    siteLayers?.resetSubstationsForRegionChange?.()
    siteLayers?.clearSiteSelectionOverlays?.()
    siteLayers?.clearSiteCompareFocusMarker?.()
    siteLayers?.resetLastFittedSiteZoneId?.()
    emit('select-grid', null)

    if (mapLoaded.value || mapError.value) {
      void loadWeiduBoundary({ forceFit: true })
      void loadWeiduPois()
      void loadWeiduStations()
      if (isMonitoringTab.value) {
        void loadServiceRoadData({ force: true })
        void loadServiceVoronoiData({ force: true })
      } else if (isSitesTab.value) {
        void loadServiceRoadData({ force: true })
        void loadWeiduSubstations()
      }
    }
  },
)

function resetNorthBearing() {
  if (is3DMode.value) {
    weidu3dRef.value?.resetNorth?.()
    return
  }
  if (!map) return
  map.setRotation(0, false, 300)
  map.setPitch(0, false, 300)
}

function zoomInMap() {
  if (is3DMode.value) {
    weidu3dRef.value?.zoomIn?.()
    return
  }
  if (!map) return
  map.zoomIn()
}

function zoomOutMap() {
  if (is3DMode.value) {
    weidu3dRef.value?.zoomOut?.()
    return
  }
  if (!map) return
  map.zoomOut()
}

function handleSelectSearchSuggestion(item) {
  if (!item || !map) return
  if (isMonitoringTab.value) {
    if (item.kind === 'station') {
      const matched = serviceStationSummary.value.stations.find(
        st => st.name === item.title
          || (Math.abs(st.lng - item.lng) < 1e-5 && Math.abs(st.lat - item.lat) < 1e-5),
      )
      if (matched) {
        selectedServiceStationId.value = matched.id
        syncSelectedServiceHalo(matched)
      }
    }
    const targetZoom = Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15)
    map.setZoomAndCenter(targetZoom, toMapCoordinate([item.lng, item.lat], 'street'), false, 600)
    return
  }
  demandLayers.setUserHasManuallyChangedGrid(true)
  if (item.gridSummary) {
    calloutOpen.value = true
    emit('select-grid', item.gridSummary)
  }
  const targetZoom = item.kind === 'grid'
    ? Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 13.5)
    : Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15)
  map.setZoomAndCenter(targetZoom, toMapCoordinate([item.lng, item.lat], 'street'), false, 600)
}

function focusGrid(gridSummary, { showGrid = false } = {}) {
  if (!gridSummary) return
  demandLayers.setUserHasManuallyChangedGrid(true)
  if (showGrid && !hexGridVisible.value) toggleHexGridVisibility()
  calloutOpen.value = true
  emit('select-grid', gridSummary)
  if (typeof gridSummary.centerLng !== 'number' || typeof gridSummary.centerLat !== 'number') return
  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({
      lng: gridSummary.centerLng,
      lat: gridSummary.centerLat,
      zoom: 15.6,
      pitch: 56,
    })
  }
  if (!map) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 13.8),
    toMapCoordinate([gridSummary.centerLng, gridSummary.centerLat], 'street'),
    false,
    550,
  )
}

function set3DPitch(pitchVal) {
  weidu3dRef.value?.setPitch?.(pitchVal)
}

function apply3DCameraPreset(preset) {
  weidu3dRef.value?.applyCameraPreset?.(preset)
}

function select3DBay(stationId, bayNumber) {
  weidu3dRef.value?.selectBayByNumber?.(stationId, bayNumber)
}

function set3DTopView() {
  weidu3dRef.value?.setStationTopView?.()
}

function seek3DQueueTime(hour, minuteOfHour) {
  weidu3dRef.value?.seekQueueTime?.(hour, minuteOfHour)
}

function toggle3DQueuePlayback() {
  weidu3dRef.value?.toggleQueuePlayback?.()
}

function toggle3DTrafficPaused() {
  weidu3dRef.value?.toggleTrafficPaused?.()
}

function close3DStationDetail() {
  weidu3dRef.value?.closeStationDetail?.()
}

function return3DToDistrict() {
  weidu3dRef.value?.returnToDistrictView?.()
}

function clear3DSelectedBay() {
  weidu3dRef.value?.clearSelectedBay?.()
}

function ensureServiceVoronoiLoaded() {
  return loadServiceVoronoiData()
}

function focus3DStation(station) {
  if (!station) return
  if (is3DMode.value) {
    weidu3dRef.value?.focusStationFrom2D?.(station)
  } else {
    focusStation(station)
  }
}

const showLiveTrafficLayer = computed(() => props.liveTrafficVisible
  && !is3DMode.value
  && !(isMonitoringTab.value && roadLayerVisible.value))

watch(showLiveTrafficLayer, function syncLiveTrafficLayer(visible) {
  if (!trafficLayer) return
  if (visible) trafficLayer.show()
  else trafficLayer.hide()
})

function resetDemandFilters() {
  resetPoiFilters()
  setHexSideLength(HEX_SIDE_DEFAULT_M)
  if (!boundaryVisible.value) toggleBoundaryVisibility()
  if (!hexGridVisible.value) toggleHexGridVisibility()
  resetDistrictView()
}

defineExpose({
  focusGrid,
  focusStation,
  highlightDemandStation: demandLayers.highlightDemandStation,
  setDemandGridPoiCategory: demandLayers.setDemandGridPoiCategory,
  focus3DStation,
  flyToCoordinates,
  focusServiceStation,
  focusRoad,
  focusSiteCandidate,
  focusSiteLocation,
  focusNearestSubstation,
  setHexSideLength,
  toggleBoundaryVisibility,
  toggleHexGridVisibility,
  toggleStationsVisibility,
  togglePoiVisibility,
  togglePoiCategory,
  resetDemandFilters,
  handleSelectSearchSuggestion,
  setServiceMapMode,
  setRoadLayerVisible,
  toggleRoadLayerVisibility,
  setServiceGridMetric,
  setServiceGaugeFilter: setGaugeFilterStationIds,
  highlightServiceStation: setHoveredServiceStationId,
  selectServiceGrid,
  setVoronoiBasis,
  setServiceStageRing,
  toggleServiceStatusVisibility,
  selectBasemapStyle,
  toggle3DMode,
  set3DPitch,
  apply3DCameraPreset,
  select3DBay,
  clear3DSelectedBay,
  set3DTopView,
  seek3DQueueTime,
  toggle3DQueuePlayback,
  toggle3DTrafficPaused,
  close3DStationDetail,
  return3DToDistrict,
  ensureServiceVoronoiLoaded,
  resetDistrictView,
  clearMeasurements,
  toggleSiteDemandHex,
  toggleSiteSubstations,
  getSiteLayerState,
  clearServiceStation: clearSelectedServiceStation,
  retryPois: loadWeiduPois,
  retryStations: loadWeiduStations,
})

// 【生命周期 1：组件挂载并异步加载高德 JS API 2.0】
onMounted(async () => {
  document.addEventListener('click', handleHelpMenuOutsideClick)
  document.addEventListener('keydown', handleHelpMenuKeydown)
  if (!mapContainerEl.value) {
  console.warn('地图容器引用不存在，初始化终止')
  return
}
  if (mapStageEl.value) {
    mapStageSize.value = {
      width: mapStageEl.value.clientWidth || 800,
      height: mapStageEl.value.clientHeight || 540,
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (mapStageEl.value) {
          mapStageSize.value = {
            width: mapStageEl.value.clientWidth || 800,
            height: mapStageEl.value.clientHeight || 540,
          }
          
        }
        map?.resize?.()
        weidu3dRef.value?.resize?.()
        syncCurtainStageSize()
        curtainProjectionTick.value += 1
        updateSelectedGridProjection()
        updateSelectedServiceStationProjection()
      })
      resizeObserver.observe(mapStageEl.value)
    }
  }

  // 并行先拉取真实充电站点数据，避免等待外网高德 SDK 阻塞运维协同台与主地图共用站网状态
  void loadWeiduStations()

  try {
    const AMap = await loadAMapSDK()
    if (isUnmounted || !mapContainerEl.value) return
    AMapRef = AMap

    const initCfg = resolveAmapDisplayConfig(basemapStyle.value, {
      basemapVisible: basemapVisible.value,
      roadNetVisible: roadNetVisible.value,
      is3DMode: is3DMode.value,
      darkTheme: props.darkTheme,
    })

    satelliteLayer = new AMap.TileLayer.Satellite({ zIndex: 2, visible: false })
    roadNetLayer = new AMap.TileLayer.RoadNet({ zIndex: 3, visible: false })
    trafficLayer = new AMap.TileLayer.Traffic({
      zIndex: 12,
      autoRefresh: true,
      interval: 180,
      visible: showLiveTrafficLayer.value,
    })
    buildings3DLayer = new AMap.Buildings({
      zooms: [14, 20],
      zIndex: 45,
      heightFactor: 1.35,
      opacity: 0.92,
      visible: false,
    })

    map = new AMap.Map(mapContainerEl.value, {
      viewMode: '3D',
      zoom: DEFAULT_MAP_ZOOM,
      zooms: [3, 20],
      center: toMapCoordinate(WEIDU_CENTER_WGS84, 'street'),
      pitch: 0,
      rotation: 0,
      pitchEnable: true,
      rotateEnable: true,
      showBuildingBlock: false,
      buildingAnimation: true,
      mapStyle: initCfg.mapStyle,
      features: initCfg.features,
      layers: [
        AMap.createDefaultLayer(),
        satelliteLayer,
        roadNetLayer,
        trafficLayer,
        buildings3DLayer,
      ],
    })

    mapMounted.value = true
    mapLoaded.value = true
    
    mapError.value = ''
    syncAmapDisplayLayers()
    syncViewState()
    renderCollabOverlays()
    renderOpsImpactOverlays()
    renderSiteSuggestions()

    map.on('mapmove', scheduleSelectedGridProjection)
    map.on('zoomchange', scheduleSelectedGridProjection)
    map.on('rotatechange', scheduleSelectedGridProjection)
    map.on('pitchchange', scheduleSelectedGridProjection)
    map.on('moveend', syncViewState)
    syncViewState()
    map.on('click', handleMapClick)
    map.on('mousemove', handleMeasureMouseMove)
    map.on('dblclick', handleMeasureDblClick)

    if (isMonitoringTab.value || isInboxTab.value) {
      if (isMonitoringTab.value) {
        savedDemandHexVisible = hexGridVisible.value
        hexGridVisible.value = false
      }
      stationsVisible.value = true
    }
    if (!isSitesTab.value && !isInboxTab.value) {
      locateUser({ isInitial: true })
    }
    void loadWeiduBoundary()
    void loadWeiduPois()
    if (stationsLoaded.value) {
      rebuildStationMarkersIfReady()
    } else if (!stationsLoading.value) {
      void loadWeiduStations()
    }
    if (isMonitoringTab.value) {
      void loadServiceRoadData()
      void loadServiceVoronoiData()
    } else if (isSitesTab.value) {
      void loadServiceRoadData()
      void loadWeiduSubstations()
    }
    rebuildRoadPolylinesIfReady()
  } catch (error) {
    if (!isUnmounted) {
      mapError.value = error?.message || '高德地图 JS API 2.0 初始化失败，请检查密钥与网络连接'
      void loadWeiduBoundary()
      void loadWeiduPois()
      if (!stationsLoaded.value && !stationsLoading.value) {
        void loadWeiduStations()
      }
      if (isMonitoringTab.value) {
        void loadServiceRoadData()
      }
    }
  }
})

// 【生命周期 2：组件卸载清理】
onBeforeUnmount(() => {
  isUnmounted = true
  mapMounted.value = false
  
  clearCollabOverlays()
  clearOpsImpactOverlays()
  clearErrorToastTimer()
  clearTopPillTip()
  document.removeEventListener('click', handleHelpMenuOutsideClick)
  document.removeEventListener('keydown', handleHelpMenuKeydown)
  if (projectionRafId !== null) {
    cancelAnimationFrame(projectionRafId)
    projectionRafId = null
  }
  locationAbortController.abort()
  if (map && selected2DStationHighlightMarker) {
    map.remove(selected2DStationHighlightMarker)
    selected2DStationHighlightMarker = null
  }
  disposeLocation()
  resizeObserver?.disconnect()
  resizeObserver = null
  if (map) {
    map.off('mapmove', scheduleSelectedGridProjection)
    map.off('zoomchange', scheduleSelectedGridProjection)
    map.off('rotatechange', scheduleSelectedGridProjection)
    map.off('pitchchange', scheduleSelectedGridProjection)
    map.off('moveend', syncViewState)
    map.off('click', handleMapClick)
    map.off('mousemove', handleMeasureMouseMove)
    map.off('dblclick', handleMeasureDblClick)
    clearGridOriginMarker()
  }
  measureLayers.dispose()
  demandLayers.dispose()
  serviceLayers.dispose()
  siteLayers.dispose()
  disposeSiteSuggestions()
  if (map) {
    map.destroy()
    map = null
  }
  satelliteLayer = null
  roadNetLayer = null
  trafficLayer = null
  buildings3DLayer = null
})

</script>

<template>
  <section
    class="demand-map-card is-atlas-fullbleed"
    :aria-label="isMonitoringTab ? '服务与监控地图' : (isSitesTab ? '片区候选选址地图' : '需求地图')"
  >
    <div
      ref="mapStageEl"
      class="map-stage"
      :class="{
        'is-site-picking': isSitesTab && props.siteSelectionContext?.pickMode,
        'is-measuring': Boolean(props.activeMeasureTool),
      }"
    >
      <div ref="mapContainerEl" class="map-canvas"></div>

      <!-- 主地图内置「建前 ← 卷帘 → 建后」地理投影对比层（新增选址后由独立开关控制） -->
      <SiteCurtainOverlay
        :active="Boolean(isSitesTab && !is3DMode && props.siteSelectionContext?.curtainOpen)"
        :project-point="projectWgs84ToContainer"
        :viewport-tick="curtainProjectionTick"
        :stage-width="curtainStageSize.w"
        :stage-height="curtainStageSize.h"
        :local-impact="props.siteSelectionContext?.localImpact || null"
        :decision-impact="props.siteSelectionContext?.decisionImpact || null"
        :spatial-impact="props.siteSelectionContext?.spatialImpact || null"
        :dark-theme="props.darkTheme"
        :left-offset-px="props.siteSelectionContext?.curtainLeftOffsetPx ?? 64"
        :right-offset-px="props.siteSelectionContext?.curtainRightOffsetPx ?? 18"
        @exit="emit('exit-site-curtain')"
        @inspect-station="payload => emit('inspect-site-impact', payload)"
      />

      <!-- 需求分析 2D「需求强度 ← 双变量卷帘 → E2SFCA 保障率/缺口 + 10 分钟可达站 OD 连线」对照层（方案 2A） -->
      <DemandServiceCurtainOverlay
        v-if="isDemandTab && !is3DMode && props.demandCurtainOpen"
        :active="true"
        :project-point="projectWgs84ToContainer"
        :viewport-tick="curtainProjectionTick"
        :stage-width="curtainStageSize.w"
        :stage-height="curtainStageSize.h"
        :hex-grid-geojson="rawHexGridWgs84"
        :two-step-access="props.demandTwoStepAccess"
        :stations-list="serviceStationSummary.stations"
        :voronoi-payload="serviceVoronoiPayload"
        :selected-grid="props.selectedGrid"
        :grid-detail="selectedGridDetail"
        :gap-summary="props.demandGapSummary"
        :active-gap-tier="props.demandActiveGapTier"
        :all-period-meta="props.allPeriodMeta"
        :dark-theme="props.darkTheme"
        @exit="emit('exit-demand-curtain')"
      />

      <!-- 全画布浅灰/暗黑 3D 城市空间沙盘（首次切入 3D 时按需加载，之后常驻保活便于 2D/3D 无缝切换） -->
      <Weidu3DCityCanvas
        v-if="hasEntered3D"
        ref="weidu3dRef"
        :active="is3DMode"
        :embedded="isInboxTab"
        :road-speed-kmh="roadSpeedKmh"
        @change-hour="hour => emit('change-hour', hour)"
        :dark-mode="props.darkTheme"
        :active-tab="props.activeTab"
        :day-type="props.dayType"
        :active-hour="props.activeHour"
        :stations="dedupStationsFor3D"
        :selected-station-id="effective3DStationId"
        :hex-grid-geojson="enrichedHexGridFor3D"
        :demand-zone-sectors-geojson="hexZoneSectorsFor3D"
        :selected-grid-id="props.selectedGrid?.gridId || ''"
        :demand-grid-origin="activeGridOrigin"
        :voronoi-geojson="activeVoronoiFor3D"
        :site-selection-context="props.siteSelectionContext"
        :map3d-config="props.map3dConfig"
        :open-fault-reports="props.collabOverlay?.openFaultReports || []"
        :bay-overrides-by-station="isInboxTab ? props.bayOverridesByStation : null"
        :region-id="props.activeRegionId"
        :region-center="props.activeRegionMeta?.center_wgs84 || null"
        :is-large-city="Boolean(props.activeRegionMeta?.is_large_city)"
        @bearing-change="handle3DBearingChange"
        @pitch-change="pitch => emit('3d-pitch-change', pitch)"
        @zoom-change="handle3DZoomChange"
        @camera-change="handle3DCameraChange"
        @scene-context-change="ctx => { if (!isInboxTab) emit('scene-3d-context-change', ctx) }"
        @select-station="handle3DSelectStation"
        @select-bay="payload => emit('select-3d-bay', payload)"
        @select-grid-at="handle3DSelectGridAt"
        @pick-site-point="handleSitePointPick"
        @place-site-in-buffer="coords => emit('place-site-in-buffer', coords)"
        @select-site-candidate="id => emit('select-site-candidate', id)"
      />

      <!-- 3D 模式专属 2D 参考小地图（站点回传工作台下右侧已有角色交互抽屉，隐藏小地图避免遮挡） -->
      <Mini2DReferenceMap
        v-if="is3DMode && !isInboxTab"
        :camera="camera3DState"
        :boundary-wgs84="rawBoundaryGeojson"
        :stations="dedupStationsFor3D"
        :selected-station-id="effective3DStationId"
        :dark-theme="props.darkTheme"
        @jump-to="handleMini2DJumpTo"
        @select-station="handleMini2DSelectStation"
        @switch-to-2d="toggle3DMode"
      />

      <!-- 全应用 Atlas 顶部居中悬浮条容器（垂直弹性排列；选址卷帘开启时隐藏，避免与卷帘控制条重叠） -->
      <div v-if="!isSiteCurtainActive" class="atlas-top-stack">
        <div
          v-if="isMonitoringTab"
          class="atlas-top-pill atlas-top-primary"
          role="region"
          aria-label="服务监控图层视图快捷切换"
        >
          <RubberSegment
            v-model="serviceView"
            class="map-view-segment"
            role="tablist"
            aria-label="视图模式"
            :items="serviceModes"
          />

          <template v-if="serviceActiveMode === 'partition'">
            <span v-if="!voronoiMeta" class="voronoi-meta-stat" role="status">当前情景单站服务区暂未就绪</span>
            <span v-else-if="!activeSingleVoronoiStationId" class="voronoi-meta-stat">点击站点查看单站服务区</span>
          </template>
          <div v-else-if="serviceActiveMode === 'grid_coverage'" class="service-grid-metric-pills" role="group" aria-label="网格保障指标">
            <span
              v-for="m in SERVICE_GRID_COVERAGE_METRICS"
              :key="m.key"
              class="sgm-tip-anchor"
            >
              <button
                type="button"
                class="sgm-pill-btn"
                :class="{ 'is-active': serviceGridMetric === m.key }"
                :aria-describedby="activeTopPillTipKey === m.key ? `top-pill-tip-${m.key}` : undefined"
                @click="clearTopPillTip(); setServiceGridMetric(m.key)"
                @mouseenter="scheduleTopPillTip(m.key)"
                @mouseleave="clearTopPillTip"
                @focus="scheduleTopPillTip(m.key)"
                @blur="clearTopPillTip"
              >
                {{ m.shortLabel }}
              </button>
              <span
                v-if="activeTopPillTipKey === m.key"
                :id="`top-pill-tip-${m.key}`"
                class="top-pill-tip"
                role="tooltip"
              >
                {{ m.description }}
              </span>
            </span>
          </div>
          <span class="sgm-tip-anchor">
            <button
              type="button"
              class="sgm-road-toggle"
              :class="{ 'is-active': roadLayerVisible }"
              :aria-pressed="roadLayerVisible"
              :aria-describedby="activeTopPillTipKey === 'road_tti' ? 'top-pill-tip-road-tti' : undefined"
              @click="clearTopPillTip(); toggleRoadLayerVisibility()"
              @mouseenter="scheduleTopPillTip('road_tti')"
              @mouseleave="clearTopPillTip"
              @focus="scheduleTopPillTip('road_tti')"
              @blur="clearTopPillTip"
            >
              {{ roadLayerVisible ? '路网 TTI ✓' : '+ 道路耗时' }}
            </button>
            <span
              v-if="activeTopPillTipKey === 'road_tti'"
              id="top-pill-tip-road-tti"
              class="top-pill-tip is-align-end"
              role="tooltip"
            >
              {{ ROAD_LAYER_TOOLTIP_TEXT }}
            </span>
          </span>
        </div>

        <div
          v-else-if="isSitesTab"
          class="atlas-top-pill atlas-top-primary"
          role="region"
          aria-label="新增选址地图视图快捷切换"
        >
          <RubberSegment
            class="map-view-segment"
            role="tablist"
            aria-label="选址视图模式"
            :items="siteModes"
            :model-value="siteDisplayedMode"
            :equal-slots="false"
            :stretch="100" :squash="3" :glide="75" draggable
            @update:model-value="selectSiteMode"
          />

          <span class="pill-divider" aria-hidden="true"></span>
          <button
            type="button"
            class="voronoi-seg-btn traffic-toggle"
            :class="{ 'is-active': props.liveTrafficVisible }"
            :aria-pressed="props.liveTrafficVisible"
            :title="props.liveTrafficSummary || '切换实时路况图层（高德实时拥堵，每 3 分钟自动刷新）'"
            @click="emit('toggle-live-traffic')"
          >
            <span>道路情况</span>
          </button>
        </div>

        <!-- 站点回传工作台 3D 轻量视角切换胶囊（仅 3D 模式下出现，2D 下保持中央画布完全通透） -->
        <div
          v-else-if="isInboxTab && is3DMode"
          class="atlas-top-pill atlas-top-primary"
          role="region"
          aria-label="站点回传 3D 视角快捷控制"
        >
          <div class="voronoi-seg-group">
            <button
              type="button"
              class="voronoi-seg-btn"
              @click="() => { const st = findStationByAnyId(effective3DStationId); if (st) focus3DStation(st) }"
            >
              <span>站景近看</span>
            </button>
            <button
              type="button"
              class="voronoi-seg-btn"
              @click="set3DTopView"
            >
              <span>正俯视</span>
            </button>
            <button
              type="button"
              class="voronoi-seg-btn"
              @click="resetDistrictView"
            >
              <span>全区鸟瞰</span>
            </button>
          </div>
          <span class="pill-divider" aria-hidden="true"></span>
          <button
            type="button"
            class="voronoi-seg-btn is-active"
            @click="toggle3DMode"
          >
            <span>切回 2D</span>
          </button>
        </div>

        <div v-else-if="showDemandScale && !props.demandCurtainOpen" class="atlas-top-pill atlas-top-primary demand-scale-guide" role="group" aria-label="需求分析地图图例">
          <template v-if="props.demandMapMetric === 'gap'">
            <strong>供需缺口</strong>
            <span
              v-for="item in DEMAND_GAP_LEGEND_ITEMS"
              :key="`dg-${item.code}`"
              class="demand-cat-chip"
            ><i :style="item.style"></i>{{ item.label }}</span>
            <span class="demand-scale-scenario">{{ props.demandGapSummary?.scopeLabel || demandScaleScenario }}</span>
          </template>
          <template v-else-if="props.demandMapMetric === 'charge_mix'">
            <strong>快慢充错配</strong>
            <span class="demand-cat-chip"><i style="background:#4f46e5"></i>缺快充</span>
            <span class="demand-cat-chip"><i style="background:#0d9488"></i>缺慢充</span>
            <span class="demand-cat-chip"><i style="background:#be123c"></i>双缺</span>
            <span class="demand-scale-scenario">{{ props.demandGapSummary?.scopeLabel || demandScaleScenario }}</span>
          </template>
          <template v-else>
            <strong>相对需求指数</strong>
            <template v-if="demandSnapshot?.poisLoaded">
              <span>低</span>
              <span class="demand-heat-bar" :style="{ background: demandScaleGradient }" aria-hidden="true"></span>
              <span>高</span>
            </template>
            <span v-else role="status">{{ poiError ? '暂不可用' : '计算中…' }}</span>
            <span class="demand-scale-scenario">{{ demandScaleScenario }}</span>
          </template>
        </div>

        <!-- 第二条悬浮条：所有非 POI 图层图例（网格保障 / 单站承载压力 / 选址缺口与缓冲区 / 老站分流）统一置顶到此 -->
        <div
          v-if="showTopSecondLegendBar || activeGridOrigin"
          class="atlas-top-pill atlas-second-bar"
          :class="{ 'grid-origin-pill': Boolean(activeGridOrigin) }"
          role="group"
          :aria-label="showTopSecondLegendBar ? '图层图例与网格定位' : '跨模块需求网格定位'"
        >
          <div v-if="showServiceGridLegendBar" class="sgm-inline-legend" aria-label="网格保障着色图例">
            <span
              v-for="item in serviceGridLegendItems"
              :key="item.label"
              class="sgm-legend-chip"
            >
              <i
                class="sgm-legend-swatch"
                :class="{ 'is-dashed': item.label.includes('待核') }"
                :style="{ backgroundColor: item.color, borderColor: item.color }"
                aria-hidden="true"
              ></i>
              <span>{{ item.label }}</span>
            </span>
          </div>

          <div v-else-if="showServicePartitionLegendBar" class="sgm-inline-legend" :title="servicePartitionLegendTitle" aria-label="单站服务区承载压力图例">
            <span v-for="tier in VORONOI_LOAD_TIERS" :key="tier.key" class="sgm-legend-chip">
              <i
                class="sgm-legend-swatch"
                :style="{
                  backgroundColor: tier.color,
                  borderColor: tier.stroke,
                  borderStyle: tier.key === 'unknown' ? 'dashed' : 'solid',
                }"
                aria-hidden="true"
              ></i>
              <span>{{ tier.label }}</span>
            </span>
          </div>

          <div v-else-if="showSitesOverlayLegendBar" class="sgm-inline-legend" aria-label="新增选址六边形片区与连线图例">
            <template v-if="siteDisplayedMode === 'coverage_gain'">
              <span
                v-for="item in SITE_COVERAGE_LEGEND_ITEMS"
                :key="`sc-${item.key}`"
                class="sgm-legend-chip"
              ><i class="service-legend-swatch" :style="item.style" aria-hidden="true"></i><span>{{ item.label }}</span></span>
            </template>
            <template v-else-if="siteDisplayedMode === 'blank_spots'">
              <span
                v-for="item in SITE_BLANK_LEGEND_ITEMS"
                :key="`sb-${item.code}`"
                class="sgm-legend-chip"
              ><i class="service-legend-swatch" :style="item.style" aria-hidden="true"></i><span>{{ item.label }}</span></span>
              <span class="pill-divider sgm-mini-divider" aria-hidden="true"></span>
              <span class="sgm-legend-chip"><i class="service-legend-swatch is-atlas-buffer" aria-hidden="true"></i><span>缓冲圆</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-swatch is-atlas-buildable" aria-hidden="true"></i><span>可建区</span></span>
            </template>
            <template v-else>
              <span class="sgm-legend-chip"><i class="service-legend-swatch" style="background:rgba(234,88,12,0.34);border-color:#c2410c" aria-hidden="true"></i><span>G1 高需盲区</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-swatch" style="background:rgba(245,158,11,0.32);border-color:#b45309" aria-hidden="true"></i><span>G2 高需低供</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-swatch" style="background:rgba(148,163,184,0.22);border-color:#64748b" aria-hidden="true"></i><span>G3 低需（参考）</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-swatch" style="background:rgba(52,211,153,0.18);border-color:#059669" aria-hidden="true"></i><span>G4/G5 已够用</span></span>
            </template>
            <span class="pill-divider sgm-mini-divider" aria-hidden="true"></span>
            <span class="sgm-legend-chip" title="老站负荷降 ≥14% 或排队降 ≥3 分钟"><i class="rl-line is-strong" aria-hidden="true"></i><span>强减压</span></span>
            <span class="sgm-legend-chip" title="老站负荷降 ≥8% 或排队降 ≥1 分钟"><i class="rl-line is-medium" aria-hidden="true"></i><span>中减压</span></span>
          </div>

          <template v-if="isMonitoringTab && roadLayerVisible">
            <span class="pill-divider sgm-mini-divider" aria-hidden="true"></span>
            <div class="sgm-inline-legend" aria-label="情景路况图例">
              <span class="sgm-legend-chip"><i class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.smooth.color }" aria-hidden="true"></i><span>畅通</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.slow.color }" aria-hidden="true"></i><span>缓行</span></span>
              <span class="sgm-legend-chip"><i class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.congested.color }" aria-hidden="true"></i><span>拥堵</span></span>
            </div>
          </template>

          <span
            v-if="showTopSecondLegendBar && activeGridOrigin"
            class="pill-divider"
            aria-hidden="true"
          ></span>

          <div v-if="activeGridOrigin" class="grid-origin-actions">
            <strong class="grid-origin-label" :title="gridOriginTooltip">需求格 {{ activeGridOrigin.gridId }}</strong>
            <button type="button" class="voronoi-seg-btn" @click="focusGridOrigin">定位</button>
            <button
              v-if="isSitesTab"
              type="button"
              class="voronoi-seg-btn is-active"
              :disabled="gridOriginInStudyArea !== true || props.siteSelectionContext?.pickingLoading"
              @click="emit('scan-around-demand-grid')"
            >按格中心圈选</button>
            <button type="button" class="voronoi-seg-btn" @click="emit('return-to-demand-grid')">返回需求分析</button>
            <button type="button" class="voronoi-seg-btn grid-origin-close" aria-label="清除网格定位" @click="emit('clear-demand-grid-origin')">×</button>
          </div>
        </div>
      </div>

      <!-- 仿 Felt 顶部悬浮空间测量状态条（仅在 2D 激活测量或存在测量标注时出现，位于顶部居中） -->
      <div
        v-if="!is3DMode && (props.activeMeasureTool || completedMeasurements.length > 0)"
        class="felt-measure-hud"
        :class="{
          'is-top-slot': isDemandTab && !showDemandScale,
          'is-after-grid-origin': Boolean(activeGridOrigin) || showTopSecondLegendBar,
          'is-after-demand-scale': showDemandScale && !activeGridOrigin,
        }"
        role="status"
        aria-label="空间测量状态与操作"
      >
        <span class="fmh-badge" :class="{ 'is-idle': !activeMeasureOption }">
          {{ activeMeasureOption ? activeMeasureOption.englishLabel : 'Measure' }}
        </span>
        <span class="fmh-reading">{{ liveMeasureSummary }}</span>
        <div class="fmh-actions">
          <button
            v-if="draftMeasurePoints.length > 0"
            type="button"
            class="fmh-btn"
            @click="undoMeasurePoint"
          >
            撤销
          </button>
          <button
            v-if="canFinishMeasureDraft"
            type="button"
            class="fmh-btn is-primary"
            @click="finishCurrentMeasure"
          >
            完成
          </button>
          <button
            v-if="completedMeasurements.length > 0 || draftMeasurePoints.length > 0"
            type="button"
            class="fmh-btn"
            @click="clearMeasurements"
          >
            清除
          </button>
          <button
            v-if="props.activeMeasureTool"
            type="button"
            class="fmh-btn"
            @click="exitMeasureMode"
          >
            退出
          </button>
        </div>
      </div>

      <!-- A2：PostGIS 空间半径检索结果卡片（Pin 标点 / Circle 测圈时实时调用 GET /api/stations/nearby） -->
      <aside
        v-if="!is3DMode && postgisNearbyState.open"
        class="postgis-nearby-card"
        :class="{ 'is-top-slot': !isMonitoringTab && !isSitesTab }"
        aria-label="PostGIS 附近充电站空间检索"
      >
        <div class="pnc-head">
          <span class="pnc-title">
            PostGIS 空间检索 · {{ Math.round(postgisNearbyState.radiusM) }}m 内最近 {{ postgisNearbyState.items.length }} 站
          </span>
          <button
            type="button"
            class="pnc-close"
            aria-label="关闭 PostGIS 附近站卡片"
            @click="resetPostgisNearbyState"
          >
            ×
          </button>
        </div>

        <p v-if="postgisNearbyState.loading" class="pnc-hint">
          正在执行 ST_DWithin / ST_Distance 球面空间查询…
        </p>
        <p v-else-if="postgisNearbyState.error" class="pnc-hint is-error">
          {{ postgisNearbyState.error }}
        </p>
        <p v-else-if="postgisNearbyState.items.length === 0" class="pnc-hint">
          该半径范围内暂无入库充电站（可在测量中放大测圈半径）
        </p>
        <ul v-else class="pnc-list">
          <li
            v-for="item in postgisNearbyState.items"
            :key="item.station_id"
            class="pnc-item"
            @click="focusPostgisStation(item)"
          >
            <div class="pnc-item-main">
              <strong class="pnc-name">{{ item.name }}</strong>
              <span class="pnc-meta">
                {{ item.gun_count != null ? `${item.gun_count} 枪` : '枪数未知' }}
                <template v-if="item.max_gun_power_kw"> · {{ item.max_gun_power_kw }}kW</template>
                · {{ item.public_access === true ? '公开可用' : item.public_access === false ? '非公开' : '待核' }}
              </span>
            </div>
            <span class="pnc-dist">{{ item.distance_m.toFixed(1) }} m</span>
          </li>
        </ul>
      </aside>

      <!-- 服务监控模式：点击任意路段弹出速度规划与致堵依据 -->
      <aside v-if="isMonitoringTab && selectedRoadDetail" class="road-inspect-pill" aria-label="选中路段情景详情">
        <div class="road-inspect-head">
          <div class="road-inspect-titles">
            <strong class="road-inspect-name">{{ selectedRoadDetail.name }}</strong>
            <span class="road-inspect-class">{{ selectedRoadDetail.highwayLabel }}</span>
          </div>
          <span
            class="road-inspect-badge"
            :style="{
              backgroundColor: selectedRoadDetail.badgeBg,
              borderColor: selectedRoadDetail.badgeBorder,
              color: selectedRoadDetail.badgeText,
            }"
          >
            {{ selectedRoadDetail.statusLabel }}
          </span>
          <button
            type="button"
            class="road-inspect-close"
            aria-label="关闭路段详情"
            @click="closeSelectedRoad"
          >
            ×
          </button>
        </div>
        <div class="road-inspect-metrics">
          <span>畅通 {{ selectedRoadDetail.freeFlowKmh }} → 情景 {{ selectedRoadDetail.speedKmh }} km/h</span>
          <span title="TTI 为情景车程与畅通车程的比值">TTI {{ selectedRoadDetail.tti.toFixed(2) }}</span>
        </div>
        <div v-if="selectedRoadDetail.reasons.length" class="road-inspect-reasons">
          {{ selectedRoadDetail.reasons.join(' · ') }}
        </div>
      </aside>

      <div
        v-if="showLiveTrafficLayer && !isInboxTab"
        class="live-traffic-hud"
        role="status"
        aria-label="高德实时路况状态"
      >
        <span class="live-traffic-swatches" aria-hidden="true">
          <i style="background:#10b981"></i>
          <i style="background:#f59e0b"></i>
          <i style="background:#ef4444"></i>
          <i style="background:#991b1b"></i>
        </span>
        <span>{{ props.liveTrafficSummary || '高德实时路况 · 每 3 分钟自动刷新' }}</span>
      </div>

      <!-- 仿 Felt 风格左下角统一比例尺（2D 高德与 3D MapLibre 实景模式共用，置于左侧浮岛右缘下方，与图例胶囊上下错开零遮挡） -->
      <div class="felt-scale-bar" aria-label="地图比例尺">
        <div class="felt-scale-ticks" :style="{ width: `${feltScaleBar.widthPx}px` }">
          <span class="felt-scale-zoom">{{ feltScaleBar.zoomLabel }}</span>
          <span class="felt-scale-half">{{ feltScaleBar.halfLabel }}</span>
          <span class="felt-scale-full">{{ feltScaleBar.fullLabel }}</span>
        </div>
        <div class="felt-scale-ruler" :style="{ width: `${feltScaleBar.widthPx}px` }" aria-hidden="true">
          <span class="felt-scale-seg is-first"></span>
          <span class="felt-scale-seg is-second"></span>
        </div>
        <div class="felt-scale-credit">ChargeLink · {{ activeRegionFullLabel }}</div>
      </div>

      <!-- 左下角胶囊行：非新增选址下与「图例」弹性并排永不重叠；新增选址下图例贴靠左侧边栏上方，视野站数胶囊独立靠左 -->
      <div class="bottom-left-pill-row" :class="{ 'is-sites-tab': isSitesTab }">
      <!-- 统一 Atlas / Felt 风格可折叠图例：新增选址下固定在比例尺正上方并采用 44px 侧边图标栏形态 -->
      <div
        class="service-legend-bar is-atlas-legend"
        :class="{
          'is-collapsed': serviceLegendCollapsed,
          'is-sites-sidebar': isSitesTab,
        }"
        :aria-label="isMonitoringTab ? '服务监控图层图例' : (isSitesTab ? '新增选址图层图例' : (isInboxTab ? '站点回传图层图例' : '需求分析图层图例'))"
      >
        <button
          type="button"
          class="atlas-legend-head"
          :class="{ 'is-icon-only': isSitesTab && serviceLegendCollapsed }"
          :title="serviceLegendCollapsed ? '展开图层图例' : '收起图层图例'"
          :aria-expanded="!serviceLegendCollapsed"
          @click="serviceLegendCollapsed = !serviceLegendCollapsed"
        >
          <span class="atlas-legend-label">
            <svg class="pill-sym" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="4.5" cy="4.5" r="1.5" fill="currentColor" />
              <path d="M8 4.5h5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
              <circle cx="4.5" cy="8.5" r="1.5" fill="currentColor" />
              <path d="M8 8.5h5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
              <circle cx="4.5" cy="12.5" r="1.5" fill="currentColor" />
              <path d="M8 12.5h5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
            </svg>
            <span v-if="!(isSitesTab && serviceLegendCollapsed)">图例</span>
          </span>
          <svg
            v-if="!(isSitesTab && serviceLegendCollapsed)"
            class="legend-chevron"
            viewBox="0 0 12 12"
            fill="none"
            aria-hidden="true"
          >
            <path
              :d="serviceLegendCollapsed ? 'M2.5 7.5 6 4l3.5 3.5' : 'M2.5 4.5 6 8l3.5-3.5'"
              stroke="currentColor"
              stroke-width="1.35"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </button>

        <template v-if="!serviceLegendCollapsed && isMonitoringTab">
          <div class="service-legend-section">
            <span class="service-legend-title">充电站点</span>
            <button
              type="button"
              class="service-legend-entry is-toggle"
              :class="{ 'is-muted': !visibleServiceStatusKeys.includes('available') }"
              title="点击切换可用充电站点位显示/隐藏"
              @click="toggleServiceStatusVisibility('available')"
            >
              <span class="service-legend-dot" :style="{ backgroundColor: props.darkTheme ? '#d91b6b' : SERVICE_STATION_STATUS.available.color }"></span>
              <span>公开可用 ({{ serviceStationSummary.counts.available }})</span>
            </button>
            <button
              type="button"
              class="service-legend-entry is-toggle"
              :class="{ 'is-muted': !visibleServiceStatusKeys.includes('unavailable') }"
              title="点击切换停运/非公开站点位显示/隐藏"
              @click="toggleServiceStatusVisibility('unavailable')"
            >
              <span class="service-legend-dot" :style="{ backgroundColor: SERVICE_STATION_STATUS.unavailable.color }"></span>
              <span>停运 / 非公开 ({{ serviceStationSummary.counts.unavailable }})</span>
            </button>
            <button
              type="button"
              class="service-legend-entry is-toggle"
              :class="{ 'is-muted': !visibleServiceStatusKeys.includes('review') }"
              title="点击切换区外/待核站点位显示/隐藏"
              @click="toggleServiceStatusVisibility('review')"
            >
              <span class="service-legend-dot" :style="{ backgroundColor: SERVICE_STATION_STATUS.review.color }"></span>
              <span>区外 / 待核 ({{ serviceStationSummary.counts.review }})</span>
            </button>
          </div>
        </template>

        <template v-else-if="!serviceLegendCollapsed && isSitesTab">
          <div class="service-legend-section sites-legend-wrap">
            <div class="sites-legend-group">
              <div class="sites-legend-cols">
                <span class="service-legend-entry">
                  <span class="service-legend-dot" style="background-color:#2563eb"></span>
                  <span>补盲新建</span>
                </span>
                <span class="service-legend-entry">
                  <span class="service-legend-dot" style="background-color:#d97706"></span>
                  <span>分流 / 加枪</span>
                </span>
                <span class="service-legend-entry">
                  <span class="legend-kv-badge" style="background:#9333ea" aria-hidden="true"><svg viewBox="0 0 12 12" width="9" height="9" fill="none"><path d="M7 1 2.8 7H6l-.6 4L9.2 5H6l1-4Z" fill="currentColor"/></svg></span>
                  <span>220kV 变电站</span>
                </span>
                <span class="service-legend-entry">
                  <span class="legend-kv-badge" style="background:#d97706" aria-hidden="true"><svg viewBox="0 0 12 12" width="9" height="9" fill="none"><path d="M7 1 2.8 7H6l-.6 4L9.2 5H6l1-4Z" fill="currentColor"/></svg></span>
                  <span>110kV 变电站</span>
                </span>
                <span class="service-legend-entry">
                  <span class="legend-kv-badge" style="background:#0284c7" aria-hidden="true"><svg viewBox="0 0 12 12" width="9" height="9" fill="none"><path d="M7 1 2.8 7H6l-.6 4L9.2 5H6l1-4Z" fill="currentColor"/></svg></span>
                  <span>35/10kV 变电站</span>
                </span>
              </div>
            </div>
          </div>
        </template>

        <template v-else-if="!serviceLegendCollapsed && isInboxTab">
          <div class="service-legend-section">
            <span class="service-legend-title">实时站点回传</span>
            <span class="service-legend-entry">
              <span class="service-legend-dot" :style="{ backgroundColor: props.darkTheme ? '#5e8cff' : '#2554c7' }"></span>
              <span>正常可用 ({{ serviceStationSummary.counts.available }})</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-dot" style="background-color:#b9382c"></span>
              <span>封枪 / 故障</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-dot" style="background-color:#a86408"></span>
              <span>锁桩 / 待核</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-dot" style="background-color:#0e7a56"></span>
              <span>勘察 / 分流目标</span>
            </span>
          </div>
        </template>

        <template v-else-if="!serviceLegendCollapsed">
          <div v-if="isDemandTab && !is3DMode && props.demandCurtainOpen && props.demandGapSummary?.ready" class="service-legend-section">
            <span class="service-legend-title">供需对照分类</span>
            <button
              v-for="tier in props.demandGapSummary.tiers"
              :key="tier.id"
              type="button"
              class="service-legend-entry is-toggle"
              :class="{ 'is-muted': props.demandActiveGapTier && props.demandActiveGapTier !== tier.id }"
              @click="emit('select-gap-tier', tier.id)"
            >
              <span class="service-legend-dot" :style="{ backgroundColor: tier.color }"></span>
              <span>{{ tier.label }} ({{ tier.count }})</span>
            </button>
            <span class="service-legend-divider" aria-hidden="true"></span>
            <span class="service-legend-entry" title="基于 S07 10 分钟路网泰森独占分区">
              <span class="service-legend-swatch is-voronoi-single"></span>
              <span>格内独占泰森</span>
            </span>
          </div>
          <div v-else class="service-legend-section">
            <span v-if="boundaryVisible" class="service-legend-entry">
              <span class="service-legend-swatch is-boundary-swatch"></span>
              <span>{{ activeRegionName }}界</span>
            </span>
            <span v-if="stationsVisible" class="service-legend-entry">
              <span class="service-legend-dot" :style="{ backgroundColor: props.darkTheme ? '#d91b6b' : '#2563eb' }"></span>
              <span>充电站 ({{ stationTotalCount }})</span>
            </span>
            <span v-for="cat in activePoiLegendCategories" :key="cat.id" class="service-legend-entry">
              <span class="service-legend-dot is-poi-dot" :style="{ backgroundColor: cat.color }"></span>
              <span>{{ cat.label }}</span>
            </span>
          </div>
        </template>
      </div>

      <!-- 2D 主地图视野范围内充电站胶囊与列表（站点回传工作台左侧已有完整清单，隐藏此胶囊避免与底部实况坞重叠） -->
      <div
        v-if="!is3DMode && !isInboxTab && dedupStationsFor3D.length > 0"
        class="viewport-stations-wrap"
        :class="{ 'is-open': viewportStationsOpen }"
      >
        <div v-if="viewportStationsOpen" class="viewport-stations-popover" role="region" aria-label="2D 视野内充电站列表">
          <div class="vsp-head">
            <span class="vsp-title">2D 视野内充电站（{{ viewport2DStationsState.inViewStations.length }}）</span>
            <button
              type="button"
              class="vsp-close"
              aria-label="收起视野充电站列表"
              @click="viewportStationsOpen = false"
            >
              ×
            </button>
          </div>
          <p v-if="viewport2DStationsState.inViewStations.length === 0" class="vsp-empty">
            当前视野范围内暂无充电站，可缩小或平移地图查看
          </p>
          <ul v-else class="vsp-list">
            <li
              v-for="st in viewport2DStationsState.inViewStations.slice(0, 14)"
              :key="st.id"
              class="vsp-item"
              :class="{ 'is-selected': st.isSelected }"
              @click="selectAndFocus2DStation(st)"
            >
              <span class="vsp-dot" :class="{ 'is-selected': st.isSelected }"></span>
              <span class="vsp-name">{{ st.name || st.title }}</span>
              <span class="vsp-meta">
                {{ st.totalGuns ?? st.gunCount ?? '—' }}枪
              </span>
            </li>
          </ul>
        </div>

        <div class="vsp-trigger-row">
          <button
            type="button"
            class="viewport-stations-pill"
            :class="{ 'has-selected': Boolean(viewport2DStationsState.selectedStation) }"
            @click="viewportStationsOpen = !viewportStationsOpen"
          >
            <span class="vsp-pill-dot" :class="{ 'is-selected': Boolean(viewport2DStationsState.selectedStation) }"></span>
            <span class="vsp-pill-count">视野内 {{ viewport2DStationsState.inViewStations.length }} 站</span>
            <span v-if="viewport2DStationsState.selectedStation" class="vsp-pill-sel">
              · {{ viewport2DStationsState.selectedStation.name }}
            </span>
          </button>

          <button
            type="button"
            class="virtual-collab-pill"
            :class="{ 'is-active': props.virtualCollabActive }"
            :aria-pressed="props.virtualCollabActive"
            :title="props.virtualCollabActive
              ? '当前正在主地图预览虚拟上报（含已封枪、待确认、锁桩、勘察、改道飞线），点击清空并恢复纯真实数据'
              : '在主地图注入一套隔离的虚拟运维上报预览（不写入数据库）'"
            @click="props.virtualCollabActive ? emit('clear-virtual-collab') : emit('trigger-virtual-collab')"
          >
            <span class="vcp-dot" aria-hidden="true"></span>
            <span>{{ props.virtualCollabActive ? '清空虚拟上报' : '虚拟上报' }}</span>
          </button>
        </div>
      </div>
      </div>

      <!-- 仿 Felt 风格右下角横向地图控制条：微缩底图 + 3D 切换 + (旋转时正北复位) + 蓝纸飞机定位 + 横向 − / + + 悬浮纯白圆 ? 菜单 -->
      <div class="felt-bottom-right-bar" role="toolbar" aria-label="地图底图、视角与缩放控制">
        <MapBasemapSwitcher
          :active-style="basemapStyle"
          :basemap-visible="basemapVisible"
          :road-net-visible="roadNetVisible"
          :is3d-mode="is3DMode"
          :boundary="boundaryVisible"
          @select-style="selectBasemapStyle"
          @toggle-basemap="toggleBasemapVisibility"
          @toggle-road-net="toggleRoadNetVisibility"
          @toggle-3d="toggle3DMode"
          @toggle-boundary="toggleBoundaryVisibility"
        />

        <button
          type="button"
          class="felt-map-pill-btn"
          :class="{ 'is-active': is3DMode }"
          :title="is3DMode ? '点击切回 2D 平面地图' : '切换至 3D 城市模型，查看充电车位与室内站点'"
          :aria-label="is3DMode ? '切回 2D 平面地图' : '切换至 3D 城市模型'"
          :aria-pressed="is3DMode"
          @click="toggle3DMode"
        >
          {{ is3DMode ? '2D' : '3D' }}
        </button>

        <button
          v-if="showCompassBtn"
          type="button"
          class="felt-map-icon-btn is-compass"
          title="点击重置正北方向"
          aria-label="重置正北方向"
          @click="resetNorthBearing"
        >
          <span class="compass-arrow" :style="compassStyle" aria-hidden="true">N↑</span>
        </button>

        <div class="felt-location-control">
          <button
            type="button"
            class="felt-map-icon-btn is-locate"
            :class="{ 'is-active': !!userLocationWgs84 && !locationError, 'is-locating': locating }"
            :disabled="locating"
            :title="locating ? '正在获取当前位置…' : '定位到我当前所在位置'"
            aria-label="定位当前位置"
            :aria-describedby="locationError ? 'map-location-feedback' : undefined"
            @click="handleLocateClick"
          >
            <svg class="felt-locate-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M17.2 2.8 9.9 17.1 8.3 11.7 2.9 10.1 17.2 2.8Z"
                stroke="currentColor"
                stroke-width="1.75"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          <div v-if="locationError" class="location-error-notice">
            <span id="map-location-feedback" role="status">{{ locationError }}</span>
            <button type="button" class="banner-close-btn" aria-label="关闭定位提示" @click="dismissLocationError">×</button>
          </div>
        </div>

        <button
          type="button"
          class="felt-map-icon-btn is-zoom"
          title="缩小一级"
          aria-label="缩小地图"
          @click="zoomOutMap"
        >
          <svg class="felt-zoom-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M4.5 10h11" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </button>

        <button
          type="button"
          class="felt-map-icon-btn is-zoom"
          title="放大一级"
          aria-label="放大地图"
          @click="zoomInMap"
        >
          <svg class="felt-zoom-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          </svg>
        </button>

        <div ref="helpMenuRef" class="felt-help-wrap">
          <button
            type="button"
            class="felt-help-circle-btn"
            :class="{ 'is-open': helpMenuOpen }"
            title="地图快捷操作与交互说明"
            aria-label="地图帮助与快捷操作"
            :aria-expanded="helpMenuOpen"
            aria-haspopup="menu"
            @click.stop="toggleHelpMenu"
          >
            <svg class="felt-help-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path
                d="M7.6 7.5a2.4 2.4 0 1 1 3.7 2c-.7.45-1.3.95-1.3 1.9v.4"
                stroke="currentColor"
                stroke-width="1.85"
                stroke-linecap="round"
              />
              <circle cx="10" cy="14.7" r="1.05" fill="currentColor" />
            </svg>
          </button>

          <div v-if="helpMenuOpen" class="felt-help-popover" role="menu" aria-label="地图帮助与视图操作">
            <div class="felt-help-section-label">VIEW ACTIONS</div>
            <button type="button" class="felt-help-item" role="menuitem" @click="runHelpAction('reset-district')">
              <span class="felt-help-item-main">
                <svg class="felt-help-item-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.35" />
                  <ellipse cx="8" cy="8" rx="2.6" ry="5.6" stroke="currentColor" stroke-width="1.2" />
                  <path d="M2.6 8h10.8" stroke="currentColor" stroke-width="1.15" />
                </svg>
                <span>复位{{ activeRegionName }}全景</span>
              </span>
              <span class="felt-help-hint">全景</span>
            </button>
            <button type="button" class="felt-help-item" role="menuitem" @click="runHelpAction('reset-north')">
              <span class="felt-help-item-main">
                <svg class="felt-help-item-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 2.4 10.6 12.6 8 10.7 5.4 12.6 8 2.4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                </svg>
                <span>重置正北方向</span>
              </span>
              <span class="felt-help-hint">N↑</span>
            </button>
            <button type="button" class="felt-help-item" role="menuitem" @click="runHelpAction('toggle-3d')">
              <span class="felt-help-item-main">
                <svg class="felt-help-item-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 2.2 13.2 5v6L8 13.8 2.8 11V5L8 2.2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M8 8v5.8M8 8 13.2 5M8 8 2.8 5" stroke="currentColor" stroke-width="1.2" />
                </svg>
                <span>{{ is3DMode ? '切回 2D 平面地图' : '切换浅灰 3D 实景模型' }}</span>
              </span>
              <span class="felt-help-hint">{{ is3DMode ? '2D' : '3D' }}</span>
            </button>
            <button type="button" class="felt-help-item" role="menuitem" @click="runHelpAction('toggle-legend')">
              <span class="felt-help-item-main">
                <svg class="felt-help-item-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 2.8 13.5 5.8 8 8.8 2.5 5.8 8 2.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                  <path d="M2.6 9.5 8 12.5l5.4-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <span>{{ serviceLegendCollapsed ? '展开图层图例' : '收起图层图例' }}</span>
              </span>
            </button>

            <div class="felt-help-divider" role="separator"></div>
            <div class="felt-help-section-label">MAP TIPS · {{ feltScaleBar.zoomLabel }}</div>
            <div class="felt-help-tip-row">滚轮缩放 · 左键拖拽平移画布</div>
            <div class="felt-help-tip-row">3D 模式下右键拖拽可旋转视角与仰角</div>
          </div>
        </div>
      </div>

      <div
        v-if="visibleErrorMessage"
        :key="`err-toast-${errorToastVersion}`"
        class="map-error-banner"
        role="alert"
      >
        <svg class="banner-alert-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.4" />
          <path d="M8 4.8v3.8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
          <circle cx="8" cy="11.1" r="0.8" fill="currentColor" />
        </svg>
        <span class="banner-msg">{{ visibleErrorMessage }}</span>
        <button
          type="button"
          class="banner-close-btn"
          aria-label="关闭报错提示"
          title="关闭"
          @click="dismissErrorBanner"
        >
          ×
        </button>
        <span class="banner-progress" aria-hidden="true"></span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.demand-map-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-card, #ffffff);
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  overflow: hidden;
}

/* 全应用 Atlas 全屏地图画布模式：取消外框圆角，释放满屏视野，并将高德比例尺移至左侧悬浮岛外侧 */
.demand-map-card.is-atlas-fullbleed {
  border: none;
  border-radius: 0;
  box-shadow: none;
}

.demand-map-card.is-atlas-fullbleed :deep(.amap-scalecontrol),
.demand-map-card.is-atlas-fullbleed :deep(.amap-logo),
.demand-map-card.is-atlas-fullbleed :deep(.amap-copyright) {
  display: none !important;
}

.map-stage {
  position: relative;
  flex: 1;
  min-height: 300px;
  background: #eef2f6;
  box-shadow: inset 0 2px 8px rgba(15, 23, 42, 0.08);
}

.map-canvas {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  background: #eef2f6;
}

/* 仿 Felt 左下角统一比例尺（2D/3D 共用，置于左侧浮岛下方专用底条，与右侧图例胶囊及居中时间栏零重叠） */
.felt-scale-bar {
  position: absolute;
  left: 16px;
  bottom: 10px;
  z-index: 16;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  pointer-events: none;
  user-select: none;
}

.felt-scale-ticks {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  min-width: 122px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.15;
  color: #111827;
  font-variant-numeric: tabular-nums;
  text-shadow:
    0 0 3px rgba(255, 255, 255, 0.96),
    0 1px 2px rgba(255, 255, 255, 0.92);
}

.felt-scale-zoom {
  font-weight: 700;
  color: #111827;
}

.felt-scale-half {
  color: #374151;
}

.felt-scale-full {
  color: #111827;
}

.felt-scale-ruler {
  display: grid;
  grid-template-columns: 1fr 1fr;
  height: 5px;
  border: 1px solid rgba(17, 24, 39, 0.45);
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.16);
  overflow: hidden;
}

.felt-scale-seg.is-first {
  background: rgba(17, 24, 39, 0.12);
  border-right: 1px solid rgba(17, 24, 39, 0.42);
}

.felt-scale-seg.is-second {
  background: #ffffff;
}

.felt-scale-credit {
  margin-top: 1px;
  font-size: 9.5px;
  font-weight: 500;
  line-height: 1.15;
  white-space: nowrap;
  color: #4b5563;
  text-shadow:
    0 0 3px rgba(255, 255, 255, 0.95),
    0 1px 2px rgba(255, 255, 255, 0.9);
}

.live-traffic-hud {
  position: absolute;
  top: 120px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 26;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.09);
  backdrop-filter: blur(12px);
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  pointer-events: none;
}

.live-traffic-swatches {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.live-traffic-swatches i {
  width: 8px;
  height: 4px;
  border-radius: 2px;
  display: inline-block;
}

:global(:root[data-theme="dark"]) .live-traffic-hud {
  background: rgba(24, 34, 48, 0.9);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

/* 仿 Felt 右下角横向地图控制条：微缩底图 + 3D + 蓝纸飞机定位 + 横向 − / + + 悬浮纯白圆 ? 按钮 */
.felt-bottom-right-bar {
  position: absolute;
  right: 16px;
  bottom: 14px;
  z-index: 30;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.felt-location-control { position: relative; display: inline-flex; }

.location-error-notice {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  display: flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: 272px;
  padding: 7px 8px 7px 10px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.12));
  border-radius: 9px;
  background: var(--surface-card, #fff);
  box-shadow: var(--felt-shadow);
  color: var(--text-primary, #0f172a);
  font-size: 11px;
  line-height: 1.4;
}

.felt-map-pill-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  min-width: 30px;
  padding: 0 7px;
  margin-left: 2px;
  border: 1px solid rgba(17, 24, 39, 0.14);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.1);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #111827;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.felt-map-pill-btn:hover {
  background: #ffffff;
  border-color: #2563eb;
  color: #2563eb;
}

.felt-map-pill-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.34);
}

.felt-map-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #111827;
  cursor: pointer;
  filter: drop-shadow(0 0 2px rgba(255, 255, 255, 0.92));
  transition: background-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
}

.felt-map-icon-btn:hover {
  background: rgba(255, 255, 255, 0.88);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.1);
}

.felt-map-icon-btn:active {
  transform: scale(0.95);
}

.felt-map-icon-btn:disabled {
  opacity: 0.55;
  cursor: wait;
}

.felt-map-icon-btn.is-locate {
  color: #2563eb;
}

.felt-map-icon-btn.is-locate:hover {
  color: #1d4ed8;
  background: rgba(239, 246, 255, 0.92);
}

.felt-map-icon-btn.is-locate.is-locating {
  color: #0284c7;
}

.felt-map-icon-btn.is-compass {
  width: auto;
  padding: 0 5px;
  font-size: 11px;
  font-weight: 700;
  color: #111827;
}

.felt-locate-svg,
.felt-zoom-svg {
  width: 17px;
  height: 17px;
  flex-shrink: 0;
}

.compass-arrow {
  display: inline-block;
  transition: transform 0.15s ease;
}

.felt-help-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin-left: 4px;
}

.felt-help-circle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 999px;
  background: #ffffff;
  color: #111827;
  cursor: pointer;
  box-shadow:
    0 2px 10px rgba(15, 23, 42, 0.14),
    0 1px 2px rgba(15, 23, 42, 0.06);
  transition: background-color 0.14s ease, box-shadow 0.14s ease, transform 0.12s ease;
}

.felt-help-circle-btn:hover,
.felt-help-circle-btn.is-open {
  background: #f9fafb;
  box-shadow:
    0 4px 14px rgba(15, 23, 42, 0.18),
    0 0 0 1px rgba(15, 23, 42, 0.1);
}

.felt-help-svg {
  width: 18px;
  height: 18px;
}

.felt-help-popover {
  position: absolute;
  right: 0;
  bottom: calc(100% + 10px);
  z-index: 30;
  width: 228px;
  padding: 6px;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
  background: #ffffff;
  box-shadow:
    0 12px 32px rgba(15, 23, 42, 0.14),
    0 2px 6px rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.felt-help-section-label {
  padding: 5px 8px 3px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #9ca3af;
  text-transform: uppercase;
}

.felt-help-item {
  width: 100%;
  height: 31px;
  padding: 0 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 500;
  color: #111827;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.felt-help-item:hover {
  background: #f3f4f6;
}

.felt-help-item-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.felt-help-item-icon {
  width: 15px;
  height: 15px;
  color: #111827;
  flex-shrink: 0;
}

.felt-help-hint {
  font-size: 10.5px;
  font-weight: 600;
  color: #9ca3af;
  font-variant-numeric: tabular-nums;
}

.felt-help-divider {
  height: 1px;
  margin: 4px 6px;
  background: #f1f5f9;
}

.felt-help-tip-row {
  padding: 3px 8px;
  font-size: 11px;
  line-height: 1.4;
  color: #6b7280;
}

.map-error-banner {
  position: fixed;
  top: 62px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 55;
  max-width: min(520px, calc(100vw - 48px));
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px 9px 12px;
  border: 1px solid rgba(220, 38, 38, 0.22);
  border-radius: 12px;
  background: rgba(254, 242, 242, 0.94);
  backdrop-filter: blur(16px) saturate(140%);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(220, 38, 38, 0.08);
  color: #b91c1c;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  overflow: hidden;
  animation: map-toast-in 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;
}

.banner-alert-ico {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: #dc2626;
}

.banner-msg {
  min-width: 0;
}

.banner-close-btn {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(185, 28, 28, 0.1);
  color: #991b1b;
  font-size: 14px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.banner-close-btn:hover {
  background: rgba(185, 28, 28, 0.2);
  color: #7f1d1d;
}

.banner-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: rgba(220, 38, 38, 0.45);
  transform-origin: left center;
  animation: map-toast-countdown 5s linear forwards;
}

@keyframes map-toast-in {
  from {
    opacity: 0;
    transform: translate(-50%, -8px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}

@keyframes map-toast-countdown {
  from {
    transform: scaleX(1);
  }
  to {
    transform: scaleX(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .map-error-banner {
    animation: none;
  }

  .banner-progress {
    display: none;
  }
}

:global(.user-location-dot) {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #2563eb;
  border: 2.5px solid #ffffff;
  box-shadow: 0 0 0 5px rgba(37, 99, 235, 0.24), 0 2px 6px rgba(15, 23, 42, 0.28);
}

/* 隐藏高德默认比例尺，统一使用自定义 Felt 风格 2D/3D 比例尺 */
:global(.amap-logo) {
  left: 12px !important;
  bottom: 8px !important;
  opacity: 0.68;
}

:global(.amap-copyright) {
  left: 88px !important;
  bottom: 8px !important;
  font-size: 10px !important;
  opacity: 0.68;
}

:global(.amap-scalecontrol) {
  display: none !important;
}

.service-legend-bar {
  position: absolute;
  left: 12px;
  bottom: 66px;
  z-index: 8;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  min-width: 118px;
  max-width: 168px;
  max-height: calc(100% - 196px);
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 13px;
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  box-shadow: var(--felt-shadow);
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #4b5565);
}

.bottom-left-pill-row {
  position: absolute;
  left: 168px;
  bottom: 14px;
  z-index: 26;
  display: flex;
  align-items: flex-end;
  gap: 10px;
  pointer-events: none;
}

.bottom-left-pill-row.is-sites-tab {
  position: static;
}

.service-legend-bar.is-atlas-legend {
  position: static;
  flex-shrink: 0;
  pointer-events: auto;
  min-width: 132px;
  max-width: 158px;
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.1);
}

.service-legend-bar.is-atlas-legend.is-collapsed {
  min-width: 78px;
  padding: 5px 10px;
  border-radius: 9px;
}

/* 新增选址下：将图例迁移到左下角比例尺正上方，采用与左侧工具栏一致的 44px 侧边栏图标触发形式 */
.service-legend-bar.is-atlas-legend.is-sites-sidebar {
  position: absolute;
  left: 14px;
  bottom: 56px;
  z-index: 24;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  border-radius: 14px;
  background: var(--felt-surface, rgba(252, 253, 255, 0.92));
  backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  -webkit-backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  box-shadow: var(--felt-shadow, 0 8px 24px rgba(15, 23, 42, 0.1));
}

.service-legend-bar.is-atlas-legend.is-sites-sidebar:not(.is-collapsed) {
  min-width: 244px;
  max-width: 312px;
  padding: 10px 12px;
  max-height: calc(100vh - 170px);
  overflow-y: auto;
}

.sites-legend-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sites-legend-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sites-legend-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}

.sites-legend-cols .service-legend-entry {
  white-space: nowrap;
}

.legend-kv-badge {
  width: 14px;
  height: 14px;
  border-radius: 4px;
  color: #ffffff;
  font-size: 9px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.service-legend-bar.is-atlas-legend.is-sites-sidebar.is-collapsed {
  width: 44px;
  min-width: 44px;
  height: 44px;
  padding: 5px;
  border-radius: 14px;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.atlas-legend-head.is-icon-only {
  width: 34px;
  height: 34px;
  border-radius: 11px;
  justify-content: center;
  color: var(--text-secondary, #475569);
}

.atlas-legend-head.is-icon-only:hover {
  background: rgba(15, 23, 42, 0.06);
  color: var(--text-primary, #0f172a);
}

.atlas-legend-head {
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  cursor: pointer;
}

.atlas-legend-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.pill-sym {
  width: 11.5px;
  height: 11.5px;
  flex-shrink: 0;
  opacity: 0.85;
}

.legend-chevron {
  width: 11px;
  height: 11px;
  color: #64748b;
}

.atlas-top-stack {
  position: absolute;
  top: var(--nav-float-offset, 72px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 14;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 32px);
  pointer-events: none;
}

.atlas-top-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 4px 8px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 12px;
  background: var(--control-glass-bg, rgba(255, 255, 255, 0.78));
  box-shadow: var(--felt-shadow);
  backdrop-filter: var(--control-glass-blur, blur(18px) saturate(165%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  pointer-events: auto;
}

.atlas-top-primary {
  z-index: 2;
}

.atlas-second-bar {
  z-index: 1;
  min-height: 32px;
  padding: 4px 10px;
  gap: 8px;
  flex-direction: row;
  flex-wrap: nowrap;
  max-width: 100%;
  font-size: 11px;
  color: var(--text-primary, #111827);
}

.grid-origin-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
  flex-shrink: 0;
}

.grid-origin-pill {
  gap: 6px;
  padding: 4px 6px 4px 10px;
  font-size: 11px;
  color: var(--text-primary, #111827);
}

.grid-origin-label { white-space: nowrap; color: var(--accent, #2563eb); }

.grid-origin-pill .voronoi-seg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.grid-origin-close { font-size: 14px; padding-inline: 7px; }
.felt-measure-hud.is-after-grid-origin { top: calc(var(--nav-float-offset, 72px) + 96px); }
.felt-measure-hud.is-after-demand-scale { top: calc(var(--nav-float-offset, 72px) + 46px); }

.service-legend-section {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}

.service-legend-title {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-primary, #111827);
}

.service-legend-entry {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  line-height: 1.3;
}

.service-legend-entry.is-toggle {
  width: 100%;
  padding: 1px 3px;
  margin: 0 -3px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: inherit;
  font-family: inherit;
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.service-legend-entry.is-toggle:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.service-legend-entry.is-toggle.is-muted {
  opacity: 0.42;
  text-decoration: line-through;
}

.service-legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.service-legend-dot.is-poi-dot {
  width: 7px;
  height: 7px;
  border: 1px solid rgba(15, 23, 42, 0.16);
}

.service-legend-divider {
  width: 100%;
  height: 1px;
  background: rgba(15, 23, 42, 0.08);
}

.service-legend-line {
  width: 12px;
  height: 3px;
  border-radius: 2px;
  flex-shrink: 0;
}

.road-inspect-pill {
  position: absolute;
  top: 116px;
  left: 396px;
  z-index: 22;
  width: 272px;
  padding: 9px 11px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 12px;
  background: var(--felt-surface, rgba(252, 253, 255, 0.76));
  box-shadow: var(--felt-shadow);
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.road-inspect-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.road-inspect-titles {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
}

.road-inspect-name {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.road-inspect-class {
  font-size: 10.5px;
  color: #64748b;
  white-space: nowrap;
  flex-shrink: 0;
}

.road-inspect-badge {
  padding: 1px 6px;
  border: 1px solid;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.road-inspect-close {
  border: none;
  background: transparent;
  font-size: 15px;
  line-height: 1;
  color: #64748b;
  cursor: pointer;
  padding: 0 2px;
}

.road-inspect-metrics {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-family: var(--font-mono);
  color: #334155;
}

.road-inspect-reasons {
  font-size: 10.5px;
  color: #64748b;
  line-height: 1.35;
}

.map-view-segment {
  --rs-track: rgba(15, 23, 42, 0.05);
  --rs-thumb: #2563eb;
  --rs-ink: #475569;
  --rs-ink-active: #ffffff;
  --rs-idle: 1;
  --rs-pad: 11px;
  --rs-weight: 600;
}

@media (prefers-reduced-motion: no-preference) {
  .voronoi-seg-btn.traffic-toggle {
    transition: background-color 160ms var(--ease-out), color 160ms var(--ease-out), transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
  }
  .traffic-toggle:active { transform: scale(0.96); }
}

.voronoi-seg-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.05);
}

.voronoi-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 11px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 160ms var(--ease-out), color 160ms var(--ease-out), transform 140ms var(--ease-out);
}

.voronoi-seg-btn.is-active {
  background: #2563eb;
  color: #ffffff;
}

.voronoi-meta-stat {
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: #475569;
  white-space: nowrap;
}

.service-legend-swatch {
  width: 11px;
  height: 9px;
  border-radius: 2px;
  flex-shrink: 0;
}

.service-legend-swatch.is-voronoi {
  background: conic-gradient(#ddd6fe 0 90deg, #a7f3d0 90deg 180deg, #fde68a 180deg 270deg, #fbcfe8 270deg 360deg);
  border: 1.4px solid #475569;
}

.service-legend-swatch.is-voronoi-single {
  background: rgba(221, 214, 254, 0.88);
  border: 2px solid #7c3aed;
}

.service-legend-swatch.is-boundary-swatch {
  background: rgba(100, 116, 139, 0.08);
  border: 1.8px solid #334155;
}

.demand-scale-guide {
  min-height: 32px;
  padding: 5px 10px;
  font-size: 11px;
  white-space: nowrap;
  color: var(--text-primary, #0f172a);
}

.demand-heat-bar {
  width: 92px;
  height: 7px;
  border-radius: 999px;
}

.demand-scale-scenario {
  padding-left: 8px;
  border-left: 1px solid var(--felt-border, rgba(15, 23, 42, 0.12));
  color: var(--text-muted, #64748b);
}

/* ==================== 新增选址 Atlas 地图标记与图例样式 ==================== */
.pill-divider {
  width: 1px;
  height: 16px;
  background: rgba(15, 23, 42, 0.12);
}

.map-stage.is-site-picking,
.map-stage.is-site-picking :deep(.amap-layers),
.map-stage.is-site-picking :deep(.amap-maps),
.map-stage.is-measuring,
.map-stage.is-measuring :deep(.amap-layers),
.map-stage.is-measuring :deep(.amap-maps) {
  cursor: crosshair !important;
}

/* ==================== Felt 空间测量悬浮状态条与地图测量标签 ==================== */
.felt-measure-hud {
  position: absolute;
  top: 112px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 22;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(640px, calc(100% - 720px));
  padding: 5px 8px 5px 6px;
  border: 1px solid rgba(217, 27, 107, 0.24);
  border-radius: 11px;
  background: rgba(245, 246, 248, 0.96);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(18px);
  font-size: 11.5px;
  color: #18181b;
  font-variant-numeric: tabular-nums;
}

.felt-measure-hud.is-top-slot {
  top: var(--nav-float-offset, 60px);
}

.fmh-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #fce7f3;
  color: #be185d;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.fmh-badge.is-idle {
  background: #f1f5f9;
  color: #475569;
}

.fmh-reading {
  font-size: 11.5px;
  font-weight: 500;
  color: #1f2937;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fmh-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.fmh-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  background: #ffffff;
  font-size: 11px;
  font-weight: 600;
  color: #374151;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.fmh-btn:hover {
  background: #f3f4f6;
  border-color: #d1d5db;
}

.fmh-btn.is-primary {
  background: #e11d48;
  border-color: #e11d48;
  color: #ffffff;
}

.fmh-btn.is-primary:hover {
  background: #be123c;
}

.postgis-nearby-card {
  position: absolute;
  top: 152px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 21;
  width: min(400px, calc(100% - 720px));
  min-width: 280px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(14px);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.12);
  color: #0f172a;
}

.postgis-nearby-card.is-top-slot {
  top: calc(var(--nav-float-offset, 60px) + 40px);
}

.pnc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.pnc-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #1d4ed8;
}

.pnc-close {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 4px;
}

.pnc-hint {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: #475569;
}

.pnc-hint.is-error {
  color: #b91c1c;
}

.pnc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.pnc-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 7px;
  border-radius: 8px;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.pnc-item:hover {
  background: rgba(37, 99, 235, 0.08);
}

.pnc-item-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.pnc-name {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pnc-meta {
  font-size: 10.5px;
  color: #64748b;
}

.pnc-dist {
  flex-shrink: 0;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #2563eb;
}

:global(:root[data-theme="dark"]) .postgis-nearby-card {
  background: rgba(24, 26, 32, 0.92);
  border-color: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .pnc-title,
:global(:root[data-theme="dark"]) .pnc-dist {
  color: #10e8a0;
}

:global(:root[data-theme="dark"]) .pnc-name {
  color: #f8fafc;
}

:global(:root[data-theme="dark"]) .pnc-meta,
:global(:root[data-theme="dark"]) .pnc-hint {
  color: #94a3b8;
}

.map-canvas :deep(.demand-grid-poi-pin) {
  position: relative;
  box-sizing: border-box;
  width: 9px;
  height: 9px;
  border: 1.5px solid #fff;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.18);
  transition: transform 140ms ease;
  cursor: help;
}

.map-canvas :deep(.demand-grid-poi-pin:hover) {
  transform: scale(1.28);
}

.map-canvas :deep(.demand-grid-poi-pin span) {
  display: none;
  position: absolute;
  bottom: calc(100% + 5px);
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 6px;
  background: #fff;
  color: #0f172a;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.16);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
}

.map-canvas :deep(.demand-grid-poi-pin:hover span) { display: block; }
[data-theme="dark"] .map-canvas :deep(.demand-grid-poi-pin) { border-color: #0f172a; }
[data-theme="dark"] .map-canvas :deep(.demand-grid-poi-pin span) {
  background: #1e293b;
  color: #f8fafc;
}

/* 选格站点固定 18px 透明锚点盒：常态 15px 白底细环空心微闪电，悬停/联动翻转实心蓝并展开至 18px。 */
.map-canvas :deep(.demand-station-pin) {
  --pin-ring: #059669;
  --pin-surface: rgba(255, 255, 255, 0.96);
  --pin-active: #2563eb;
  --pin-ink: #fff;
  --pin-bolt-idle: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 16'%3E%3Cpath fill='%23059669' d='M7.2 1L2 9h3.7L4.8 15 10 7H6.3L7.2 1z'/%3E%3C/svg%3E");
  --pin-bolt-active: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 16'%3E%3Cpath fill='%23ffffff' d='M7.2 1L2 9h3.7L4.8 15 10 7H6.3L7.2 1z'/%3E%3C/svg%3E");
  position: relative;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 18px;
  height: 18px;
  cursor: pointer;
}

[data-theme="dark"] .map-canvas :deep(.demand-station-pin) {
  --pin-ring: #34d399;
  --pin-surface: rgba(15, 23, 42, 0.92);
  --pin-active: #60a5fa;
  --pin-ink: #0f172a;
  --pin-bolt-idle: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 16'%3E%3Cpath fill='%2334d399' d='M7.2 1L2 9h3.7L4.8 15 10 7H6.3L7.2 1z'/%3E%3C/svg%3E");
  --pin-bolt-active: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 16'%3E%3Cpath fill='%230f172a' d='M7.2 1L2 9h3.7L4.8 15 10 7H6.3L7.2 1z'/%3E%3C/svg%3E");
}

.map-canvas :deep(.demand-station-pin::before) {
  content: '';
  box-sizing: border-box;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.5px solid var(--pin-ring);
  background-color: var(--pin-surface);
  background-image: var(--pin-bolt-idle);
  background-repeat: no-repeat;
  background-position: center;
  background-size: 7px 9px;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
  transition: width 160ms ease, height 160ms ease, background-color 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
}

.map-canvas :deep(.demand-station-pin.is-highlighted::before) {
  width: 18px;
  height: 18px;
  border-color: var(--pin-ink);
  background-color: var(--pin-active);
  background-image: var(--pin-bolt-active);
  background-size: 8px 11px;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.28);
}

.map-canvas :deep(.demand-station-pin.is-highlighted::after) {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1.5px solid var(--pin-active);
  border-radius: 50%;
  pointer-events: none;
  animation: amap2dPulse 1.5s ease-out infinite;
}

.map-canvas :deep(.demand-station-pin span) {
  display: none;
  position: absolute;
  bottom: calc(100% + 5px);
  left: 50%;
  transform: translateX(-50%);
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--pin-active);
  color: var(--pin-ink);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.18);
  font-size: 11px;
  line-height: 1.4;
  font-weight: 500;
  white-space: nowrap;
  pointer-events: none;
}

.map-canvas :deep(.demand-station-pin.is-highlighted span) { display: block; }

.map-canvas :deep(.demand-hex-reset-btn) {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid rgba(59, 110, 165, 0.28);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(10px);
  color: #365d8a;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
  cursor: pointer;
  transition: transform 140ms ease, background 140ms ease, border-color 140ms ease;
}

.map-canvas :deep(.demand-hex-reset-btn svg) {
  width: 14px;
  height: 14px;
}

.map-canvas :deep(.demand-hex-reset-btn:hover) {
  background: #eff6ff;
  border-color: rgba(59, 110, 165, 0.55);
  transform: scale(1.06);
}

.map-canvas :deep(.demand-hex-reset-btn:focus-visible) {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 1px;
}

[data-theme="dark"] .map-canvas :deep(.demand-hex-reset-btn) {
  background: rgba(24, 30, 40, 0.92);
  border-color: rgba(148, 186, 226, 0.35);
  color: #b4cde6;
}

[data-theme="dark"] .map-canvas :deep(.demand-hex-reset-btn:hover) {
  background: rgba(39, 52, 71, 0.95);
  border-color: rgba(148, 186, 226, 0.6);
}

@media (prefers-reduced-motion: reduce) {
  .map-canvas :deep(.demand-station-pin.is-highlighted::after) { animation: none; }
  .map-canvas :deep(.demand-station-pin::before),
  .map-canvas :deep(.demand-grid-poi-pin),
  .map-canvas :deep(.demand-hex-reset-btn) { transition: none; }
}

/* ==================== 2D 通用选中站脉冲高亮与视野内充电站胶囊 ==================== */
:deep(.amap-2d-selected-pin) {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  pointer-events: none;
}

:deep(.amap-2d-selected-label) {
  margin-bottom: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #f59e0b;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 0 4px 12px rgba(245, 158, 11, 0.35);
}

:deep(.amap-2d-selected-core) {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #f59e0b;
  border: 2.5px solid #ffffff;
  box-shadow: 0 2px 10px rgba(245, 158, 11, 0.55);
}

:deep(.amap-2d-selected-ring) {
  position: absolute;
  bottom: -6px;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid rgba(245, 158, 11, 0.72);
  animation: amap2dPulse 1.6s ease-out infinite;
}

@keyframes amap2dPulse {
  0% { transform: scale(0.75); opacity: 0.9; }
  100% { transform: scale(1.75); opacity: 0; }
}

/* 随左下角胶囊行与「图例」弹性并排，彻底避免重叠；新增选址下位于比例尺右侧 */
.viewport-stations-wrap {
  position: relative;
  left: auto;
  bottom: auto;
  transform: none;
  z-index: 22;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.bottom-left-pill-row.is-sites-tab .viewport-stations-wrap {
  position: absolute;
  left: 168px;
  bottom: 14px;
}

.vsp-trigger-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.virtual-collab-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px dashed rgba(217, 119, 6, 0.55);
  background: rgba(255, 251, 235, 0.92);
  backdrop-filter: blur(12px);
  color: #b45309;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 6px 16px rgba(15, 23, 42, 0.1);
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.virtual-collab-pill:hover {
  background: #fef3c7;
  border-color: rgba(180, 83, 9, 0.72);
}

.virtual-collab-pill.is-active {
  border-style: solid;
  border-color: rgba(217, 119, 6, 0.78);
  background: #d97706;
  color: #ffffff;
}

.vcp-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}

:global(:root[data-theme="dark"]) .virtual-collab-pill {
  background: rgba(120, 53, 15, 0.72);
  border-color: rgba(251, 191, 36, 0.55);
  color: #fde68a;
}

:global(:root[data-theme="dark"]) .virtual-collab-pill.is-active {
  background: #d97706;
  border-color: #fbbf24;
  color: #ffffff;
}

.viewport-stations-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.1);
  color: #0f172a;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  max-width: 196px;
}

.vsp-pill-count {
  white-space: nowrap;
  flex-shrink: 0;
}

.viewport-stations-pill.has-selected {
  border-color: rgba(245, 158, 11, 0.55);
}

.vsp-pill-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.vsp-pill-dot.is-selected {
  background: #f59e0b;
}

.vsp-pill-sel {
  color: #b45309;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.viewport-stations-popover {
  width: 280px;
  max-height: 260px;
  overflow-y: auto;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(14px);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.15);
}

.vsp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.vsp-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
}

.vsp-close {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 15px;
  cursor: pointer;
}

.vsp-empty {
  margin: 4px 0;
  font-size: 11.5px;
  color: #64748b;
}

.vsp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.vsp-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 11.5px;
  color: #0f172a;
}

.vsp-item:hover {
  background: rgba(37, 99, 235, 0.08);
}

.vsp-item.is-selected {
  background: rgba(245, 158, 11, 0.14);
  font-weight: 700;
}

.vsp-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.vsp-dot.is-selected {
  background: #f59e0b;
}

.vsp-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.vsp-meta {
  flex-shrink: 0;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

:global(:root[data-theme="dark"]) .viewport-stations-pill,
:global(:root[data-theme="dark"]) .viewport-stations-popover {
  background: rgba(24, 26, 32, 0.92);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .vsp-title,
:global(:root[data-theme="dark"]) .vsp-item {
  color: #f8fafc;
}

:global(:root[data-theme="dark"]) .vsp-pill-sel {
  color: #fbbf24;
}

:deep(.felt-measure-pin-wrap) {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  pointer-events: none;
}

:deep(.felt-measure-pin-dot) {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #e11d48;
  border: 2.5px solid #ffffff;
  box-shadow: 0 2px 8px rgba(225, 29, 72, 0.45);
}

:deep(.felt-measure-pill) {
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(225, 29, 72, 0.34);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.16);
  font-size: 11px;
  font-weight: 700;
  color: #9f1239;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

:deep(.felt-measure-pill.is-draft) {
  background: rgba(255, 241, 242, 0.94);
  color: #be123c;
  font-weight: 600;
}

.service-legend-swatch.is-site-dim {
  background: rgba(203, 213, 225, 0.55);
  border: 1px solid #94a3b8;
}

.service-legend-swatch.is-site-contour {
  background: rgba(16, 185, 129, 0.34);
  border: 1.6px solid #047857;
}

:deep(.site-hex-label) {
  width: 68px;
  text-align: center;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1.15;
  text-shadow: 0 1px 2px rgba(255, 255, 255, 0.92);
}

:deep(.site-hex-label strong) {
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

:deep(.site-hex-label span) {
  font-size: 9.5px;
  font-weight: 600;
}

:deep(.site-hex-label.is-existing) { color: #115e59; }
:deep(.site-hex-label.is-newly) { color: #1e3a8a; }
:deep(.site-hex-label.is-uncovered) { color: #78350f; }

:deep(.site-ref-station-pin) {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: #475569;
  color: #ffffff;
  border: 2px solid #ffffff;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.28);
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  display: flex;
  align-items: center;
  justify-content: center;
}

:deep(.site-cand-pin-wrap) {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

:deep(.site-cand-circle) {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #2563eb;
  color: #ffffff;
  border: 2px solid #ffffff;
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.35);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: transform 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}

:deep(.site-cand-pin-wrap.is-expand .site-cand-circle) {
  background: #d97706;
  box-shadow: 0 3px 10px rgba(217, 119, 6, 0.36);
}

:deep(.site-cand-pin-wrap.is-expand.is-focused .site-cand-circle) {
  box-shadow: 0 0 0 4px rgba(217, 119, 6, 0.28), 0 3px 10px rgba(217, 119, 6, 0.45);
}

:deep(.site-cand-pin-wrap.is-focused .site-cand-circle) {
  box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.28), 0 3px 10px rgba(37, 99, 235, 0.45);
  transform: scale(1.08);
}

:deep(.site-cand-pin-wrap.is-staged .site-cand-circle) {
  background: #059669;
  border-color: #ffffff;
  box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.34), 0 4px 14px rgba(5, 150, 105, 0.48);
  transform: scale(1.1);
}

:deep(.site-cand-pin-wrap.is-staged.is-focused .site-cand-circle) {
  background: #047857;
  box-shadow: 0 0 0 5px rgba(16, 185, 129, 0.42), 0 5px 16px rgba(4, 120, 87, 0.54);
  transform: scale(1.16);
}

:deep(.site-cand-check) {
  position: absolute;
  top: -5px;
  right: -5px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #10b981;
  color: #ffffff;
  border: 1.5px solid #ffffff;
  box-shadow: 0 2px 5px rgba(4, 120, 87, 0.4);
  font-size: 9px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

:deep(.site-cand-pin-wrap.is-excluded .site-cand-circle) {
  background: #94a3b8;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.22);
}

:deep(.site-cand-pin-wrap.is-custom .site-cand-circle) {
  background: #059669;
  box-shadow: 0 3px 10px rgba(5, 150, 105, 0.35);
}

:deep(.site-cand-pin-wrap.is-infeasible .site-cand-circle) {
  background: #dc2626;
  box-shadow: 0 3px 10px rgba(220, 38, 38, 0.35);
}

:deep(.site-cand-tag) {
  position: absolute;
  top: calc(100% + 2px);
  left: 50%;
  transform: translateX(-50%);
  background: rgba(255, 255, 255, 0.96);
  color: #1e293b;
  border: 1px solid #cbd5e1;
  border-radius: 999px;
  padding: 0.5px 5px;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.14);
  pointer-events: none;
}

:deep(.site-cand-pin-wrap.is-focused .site-cand-tag) {
  border-color: #2563eb;
  color: #1d4ed8;
}

:deep(.site-cand-pin-wrap.is-best .site-cand-tag) {
  border-color: #2563eb;
  background: #eff6ff;
  color: #1d4ed8;
}

:deep(.site-cand-pin-wrap.is-infeasible .site-cand-tag) {
  border-color: #fca5a5;
  background: #fef2f2;
  color: #b91c1c;
}

:deep(.site-dim-zone-tag) {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.55);
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.06);
}

:deep(.site-dim-zone-tag:hover) {
  background: rgba(255, 255, 255, 0.96);
  border-color: #2563eb;
  color: #2563eb;
}

:deep(.site-blank-pin) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.96);
  border: 1.5px solid #ea580c;
  color: #9a3412;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 8px rgba(234, 88, 12, 0.22);
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

:deep(.site-blank-pin strong) {
  color: #ea580c;
  font-weight: 700;
}

:deep(.site-blank-pin .sbp-pins) {
  font-style: normal;
  font-size: 9.5px;
  font-weight: 700;
  color: #1d4ed8;
  border-left: 1px solid rgba(148, 163, 184, 0.55);
  padding-left: 4px;
  margin-left: 1px;
}

:deep(.site-blank-pin.is-focused .sbp-pins),
:deep(.site-blank-pin:hover .sbp-pins) {
  border-left-color: rgba(255, 255, 255, 0.55);
  color: #ffffff;
}

:deep(.site-gap-link-label) {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.96);
  border: 1.2px solid #ea580c;
  color: #c2410c;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 6px rgba(234, 88, 12, 0.2);
  pointer-events: none;
}

:deep(.site-gap-link-label.is-custom) {
  border-color: #2563eb;
  color: #1d4ed8;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.2);
}

:deep(.site-blank-pin.is-underserved) {
  border-color: #d97706;
  color: #92400e;
  box-shadow: 0 2px 8px rgba(217, 119, 6, 0.18);
}

:deep(.site-blank-pin.is-underserved strong) {
  color: #d97706;
}

:deep(.site-blank-pin.is-focused),
:deep(.site-blank-pin:hover) {
  background: #ea580c;
  border-color: #c2410c;
  color: #ffffff;
  transform: scale(1.06);
}

:deep(.site-blank-pin.is-focused strong),
:deep(.site-blank-pin:hover strong) {
  color: #ffffff;
}

.service-legend-swatch.is-atlas-buffer {
  border-radius: 50%;
  background: rgba(251, 146, 60, 0.2);
  border-color: #ea580c;
}

.service-legend-swatch.is-atlas-buildable {
  background: rgba(129, 140, 248, 0.72);
  border-color: #4338ca;
}

.relief-legend-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.rl-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.8px;
  color: #334155;
  font-weight: 600;
}

.rl-line {
  display: inline-block;
  width: 14px;
  height: 0;
  border-top-style: dashed;
}

.rl-line.is-strong { border-top-width: 2.6px; border-top-color: #059669; }
.rl-line.is-medium { border-top-width: 2px; border-top-color: #0284c7; }
.rl-line.is-mild { border-top-width: 1.5px; border-top-color: #64748b; border-top-style: dotted; }

:deep(.site-contour-badge) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  border: 1.5px solid #047857;
  color: #064e3b;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.18);
}

:deep(.site-contour-badge.is-real) {
  background: rgba(6, 78, 59, 0.88);
  border-color: #4ade80;
  color: #ecfdf5;
}

:deep(.site-contour-badge.is-selected) {
  background: #facc15;
  border-color: #854d0e;
  color: #422006;
  transform: scale(1.06);
}

:global(.amap-substation-pin) {
  pointer-events: auto;
}

:global(.amap-substation-pin .sub-pin-diamond) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1.5px solid #ffffff;
  color: #ffffff;
  font-size: 9.5px;
  line-height: 1;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.25);
  cursor: pointer;
}

/* 双端实时协同态势标记（紧凑红色 ! 圆标，hover 展示完整状态浮层） */
:global(.cl-map-alert-pin) {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: #dc2626;
  color: #ffffff;
  border: 2px solid #ffffff;
  box-shadow: 0 4px 12px rgba(220, 38, 38, 0.42);
  cursor: pointer;
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

:global(.cl-map-alert-pin.is-virtual) {
  border-style: dashed;
}

:global(.cl-map-alert-pin:hover) {
  transform: scale(1.1);
  box-shadow: 0 6px 16px rgba(220, 38, 38, 0.52);
}

:global(.cl-map-alert-bang) {
  position: relative;
  z-index: 1;
  font-size: 14px;
  font-weight: 800;
  line-height: 1;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
}

:global(.cl-map-alert-ring) {
  position: absolute;
  inset: -2px;
  border-radius: 999px;
  border: 2px solid rgba(220, 38, 38, 0.55);
  animation: clAlertRingPulse 1.8s ease-out infinite;
  pointer-events: none;
}

:global(.cl-map-alert-pin.is-pending .cl-map-alert-ring) {
  animation-duration: 2.6s;
  border-color: rgba(220, 38, 38, 0.36);
}

@keyframes clAlertRingPulse {
  0% { transform: scale(1); opacity: 0.9; }
  80% { transform: scale(1.75); opacity: 0; }
  100% { transform: scale(1.75); opacity: 0; }
}

:global(.cl-map-alert-tip) {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 9px);
  transform: translate(-50%, 4px);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  min-width: 196px;
  max-width: 268px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.97);
  border: 1px solid rgba(15, 23, 42, 0.12);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.2);
  color: #0f172a;
  font-size: 11px;
  line-height: 1.4;
  text-align: left;
  white-space: normal;
  transition: opacity 0.14s ease, transform 0.14s ease, visibility 0.14s ease;
  z-index: 20;
}

:global(.cl-map-alert-pin:hover .cl-map-alert-tip) {
  opacity: 1;
  visibility: visible;
  transform: translate(-50%, 0);
}

:global(.cl-map-alert-tip-head) {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 5px;
}

:global(.cl-map-alert-tip-badge) {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  color: #ffffff;
  background: #dc2626;
}

:global(.cl-map-alert-tip-badge.is-pending) {
  background: #d97706;
}

:global(.cl-map-alert-tip-virt) {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px dashed rgba(217, 119, 6, 0.7);
  color: #b45309;
  font-size: 10px;
  font-weight: 600;
}

:global(.cl-map-alert-tip-title) {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.cl-map-alert-tip-row) {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 3px;
}

:global(.cl-map-alert-tip-state) {
  flex: none;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1.5;
}

:global(.cl-map-alert-tip-state.is-sealed) {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

:global(.cl-map-alert-tip-state.is-pending) {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

:global(.cl-map-alert-tip-text) {
  color: #334155;
  word-break: break-word;
}

:global(.cl-map-alert-tip-more),
:global(.cl-map-alert-tip-foot) {
  margin-top: 5px;
  padding-top: 4px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  font-size: 10px;
  color: #64748b;
}

:global(:root[data-theme="dark"] .cl-map-alert-tip) {
  background: rgba(24, 28, 35, 0.96);
  border-color: rgba(255, 255, 255, 0.14);
  color: #eef1f6;
}

:global(:root[data-theme="dark"] .cl-map-alert-tip-title) {
  color: #f8fafc;
}

:global(:root[data-theme="dark"] .cl-map-alert-tip-text) {
  color: #cbd5e1;
}

:global(:root[data-theme="dark"] .cl-map-alert-tip-virt) {
  color: #fcd34d;
  border-color: rgba(252, 211, 77, 0.6);
}

:global(:root[data-theme="dark"] .cl-map-alert-tip-more),
:global(:root[data-theme="dark"] .cl-map-alert-tip-foot) {
  border-top-color: rgba(255, 255, 255, 0.1);
  color: #94a3b8;
}

:global(.cl-map-reroute-dest) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(5, 150, 105, 0.94);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  border: 1.5px solid #ffffff;
  box-shadow: 0 4px 12px rgba(5, 150, 105, 0.36);
  cursor: pointer;
}

:global(.cl-map-dest-dot) {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #bbf7d0;
}

:global(.cl-map-dispatch-pill) {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  font-size: 10.5px;
  white-space: nowrap;
  border: 1px solid rgba(255, 255, 255, 0.25);
  box-shadow: 0 6px 16px rgba(15, 23, 42, 0.28);
  pointer-events: none;
}

:global(.cl-map-dispatch-pill strong) {
  color: #93c5fd;
  font-weight: 700;
}

:global(.cl-map-dispatch-pill.is-acked) {
  background: rgba(6, 78, 59, 0.94);
  border-color: rgba(110, 231, 183, 0.65);
}

:global(.cl-map-dispatch-pill.is-acked strong) {
  color: #6ee7b7;
}

/* CL-OPS-STD v2.0 跨模块运营联动地图标注胶囊 */
:global(.cl-ops-map-tag) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.35;
  white-space: nowrap;
  border: 1.5px solid rgba(255, 255, 255, 0.9);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.24);
  cursor: pointer;
}

:global(.cl-ops-map-tag .cl-ops-tag-dot) {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex: none;
}

:global(.cl-ops-map-tag.is-outage) {
  background: rgba(185, 28, 28, 0.94);
  color: #fef2f2;
}

:global(.cl-ops-map-tag.is-degraded) {
  background: rgba(180, 83, 9, 0.94);
  color: #fffbeb;
}

:global(.cl-ops-map-tag.is-chronic) {
  background: rgba(134, 25, 143, 0.94);
  color: #fdf4ff;
}

:global(.cl-ops-map-tag.is-sites) {
  background: rgba(194, 65, 12, 0.94);
  color: #fff7ed;
}

.demand-cat-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: inherit;
  white-space: nowrap;
}

.demand-cat-chip i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}

.service-grid-metric-pills {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.16);
}

.sgm-pill-btn,
.sgm-road-toggle {
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.sgm-pill-btn.is-active {
  background: #2563eb;
  color: #ffffff;
}

.sgm-road-toggle {
  border-color: rgba(148, 163, 184, 0.35);
}

.sgm-road-toggle.is-active {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(16, 185, 129, 0.55);
  color: #047857;
}

.sgm-tip-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.top-pill-tip {
  position: absolute;
  top: calc(100% + 9px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  width: max-content;
  max-width: 248px;
  padding: 7px 10px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.12));
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.985);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
  font-size: 11px;
  font-weight: 400;
  line-height: 1.45;
  color: var(--text-primary, #1f2937);
  text-align: left;
  white-space: normal;
  pointer-events: none;
}

:global(:root[data-theme="dark"]) .top-pill-tip {
  background: rgba(24, 24, 28, 0.985);
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
}

.top-pill-tip.is-align-end {
  left: auto;
  right: 0;
  transform: none;
}

.sgm-inline-legend {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.sgm-mini-divider {
  height: 12px;
  margin-inline: 2px;
}

.sgm-legend-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  line-height: 1.2;
  color: var(--text-secondary, #334155);
  white-space: nowrap;
}

.sgm-legend-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2.5px;
  border: 1px solid transparent;
  box-sizing: border-box;
  flex-shrink: 0;
}

.sgm-legend-swatch.is-dashed {
  border-style: dashed;
  background-color: rgba(148, 163, 184, 0.25) !important;
}
</style>
