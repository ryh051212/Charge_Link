<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
// 导入受控边界、POI 点位、充电站点、路网速度与 10 分钟泰森分区数据请求函数
import {
  fetchNearbyStations,
  fetchServiceVoronoi,
  fetchStationRoadAnnotations,
  fetchWeiduBoundary,
  fetchWeiduDedupStations,
  fetchWeiduPois,
  fetchWeiduRoadSpeeds,
  fetchWeiduStations,
  fetchWeiduSubstations,
} from '../api/mapData.js'
// 导入高德 JS API 2.0 单例加载器
import { loadAMapSDK } from '../config/amapLoader.js'
// 导入高德多套官方底图预设、六边形热力配色、坐标纠偏与外包框计算工具
import {
  AMAP_BASEMAP_OPTIONS,
  computeGeoJSONBounds,
  DEFAULT_3D_MIN_ZOOM,
  DEFAULT_3D_PITCH,
  DEFAULT_3D_ROTATION,
  DEFAULT_BASEMAP_STYLE,
  DEFAULT_MAP_ZOOM,
  fromMapCoordinate,
  getDemandHeatLegendGradient,
  getHexDemandFillStyle,
  resolveAmapDisplayConfig,
  toMapCoordinate,
  toMapGeoJSON,
  WEIDU_CENTER_WGS84,
} from '../config/basemaps.js'
// 导入六边形网格生成、安全边长约束与点击摘要提取工具
import {
  clampHexSideLength,
  extractGridFeatureSummary,
  findHexGridSummaryAtLngLat,
  HEX_SIDE_DEFAULT_M,
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  HEX_SIDE_STEP_M,
  isPointInsideBoundaryGeoJSON,
} from '../models/hexGrid.js'
// 导入 POI 5 类字典与统计工具
import {
  countPoiCategories,
  POI_CATEGORIES,
} from '../models/poiLayers.js'
// 导入网格需求指数与格内要素统计模型
import {
  buildTopDemandGrids,
  DAY_TYPE_LABELS,
  getGridDemandDetail,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import { useDemandGrids } from '../composables/useDemandGrids.js'
// 导入浏览器定位与标记管理组合式函数
import { useMapLocation } from '../composables/useMapLocation.js'
// 导入仿高德右下角底图图层切换器子组件
import MapBasemapSwitcher from './MapBasemapSwitcher.vue'
// 导入全画布浅灰 3D 城市空间沙盘组件（点击 3D 时无缝切换，含实时充电站车辆与选址缓冲区/待建设区）
import Weidu3DCityCanvas from './Weidu3DCityCanvas.vue'
// 导入 3D 模式下的谷歌地图风格 2D 参考小地图（带视野扇形锥与点击飞跃跳转）
import Mini2DReferenceMap from './Mini2DReferenceMap.vue'
// 导入 3D 建筑融合着色与地面功能区扇形拼盘计算模型
import {
  buildHexZoneSectorsGeoJSON,
  createDefault3DConfig,
  enrichHexGridFor3D,
  filterStationsInViewport,
} from '../models/map3dStyle.js'
// 导入服务监控纯数据模型（单站详情已升级为右侧 Atlas 悬浮抽屉，与需求分析共享同一个高德地图实例）
import { formatStationShortTitle } from '../../service/models/serviceLiveStatus.js'
import {
  classifyServiceStation,
  extractGeoJSONPolygonPaths,
  SERVICE_MAP_MODES,
  SERVICE_STATION_STATUS,
  summarizeServiceStations,
} from '../../service/models/serviceMap.js'
import {
  buildRoadScenarioKey,
  buildStationVoronoiAnalysis,
  extractRoadFeatureScenarioView,
  extractStationVoronoiMetrics,
  isServiceStationMarkerVisible,
  pickDefaultSingleVoronoiStationId,
  pointInGeoJSONGeometry,
  ROAD_CONGESTION_STATUS,
  SERVICE_VORONOI_MODES,
} from '../../service/models/serviceRoadNetwork.js'
import { formatServiceAreaCoverage } from '../../service/models/serviceNav.js'
// 导入仿 Felt 风格空间测量纯计算模型（标点 / 直线测距 / 多边形测面积 / 半径测圈）
import {
  computeCircleMetrics,
  computePolygonMetrics,
  computePolylineMetrics,
  findNearestStationFromCoord,
  formatCoordPair,
  formatMeasureDistance,
  MEASURE_TOOL_OPTIONS,
} from '../models/mapMeasure.js'
// 导入新增选址纯模型常量（与需求分析、服务监控共享同一高德 JS API 2.0 单实例）
import {
  evaluateCandidateVerification,
  SITE_CONTOUR_VIEW_MODES,
  SITE_HEX_COLORS,
  SITE_MAP_MODES,
} from '../../sites/models/siteSelection.js'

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
})

const emit = defineEmits([
  // 通知父组件更新当前选中六边形（传入摘要对象或 null）
  'select-grid',
  'return-to-demand-grid',
  'clear-demand-grid-origin',
  'scan-around-demand-grid',
  // 将网格需求快照、格内站点、加载状态等同步给左侧网格信息面板
  'panel-context-change',
  // 服务监控模式：将站点供给分类计数与当前选中站点同步给父组件
  'service-map-context',
  // 新增选址模式：点选候选、点击蓝区自由落点、点击可建轮廓、切换底图形态、地图点击扫缓冲
  'select-site-candidate',
  'place-site-in-buffer',
  'select-contour-region',
  'change-site-contour-view-mode',
  'change-site-map-mode',
  'select-site-zone',
  'pick-site-point',
  'scan-blank-spot',
  'toggle-site-pick-mode',
  // 通知父组件同步空间测量模式与已标注条目数量
  'measure-state-change',
  // 用户点击研究范围以外的地图区域时通知父组件收起右侧详情抽屉
  'click-outside-study-area',
  // 同步 3D 沙盘实时俯仰角给右侧 3D 设计侧边栏
  '3d-pitch-change',
])

const MAP_MODES = [
  { key: 'demand', label: '需求强度' },
  { key: 'supply_demand', label: '供需分析' },
]

const isMonitoringTab = computed(() => props.activeTab === 'monitoring')
const isSitesTab = computed(() => props.activeTab === 'sites')
const isDemandTab = computed(() => props.activeTab === 'demand')
const activeGridOrigin = computed(() => (
  isMonitoringTab.value || isSitesTab.value ? props.demandGridOrigin : null
))
const serviceActiveMode = ref('partition')
const siteActiveMode = ref('demand_gap')
const siteShowRoads = ref(false)
const siteShowDemandHex = ref(false)
const siteShowServiceVoronoi = ref(false)
const siteShowSubstations = ref(true)
const siteDisplayedMode = computed(() => {
  if (siteActiveMode.value === 'coverage_gain' && !props.siteSelectionContext?.activePlan) return 'demand_gap'
  return siteActiveMode.value
})
const selectedServiceStationId = ref('')

// 魏都区核心商圈默认 3D 观察点（未选中网格且当前视野过远时推进到这里展示高德全城 3D 建筑）
const DEFAULT_3D_FOCUS_WGS84 = [113.852, 34.035]

// 【状态区 1：DOM 引用与弹窗投影坐标】
const mapStageEl = ref(null)
const mapContainerEl = ref(null)
const weidu3dRef = ref(null)
const mapStageSize = ref({ width: 800, height: 540 })
const selectedGridPixelPoint = ref(null)
const selectedServiceStationPixelPoint = ref(null)
const activeMode = ref('demand')
const mapMounted = ref(false)
const mapLoaded = ref(false)
const mapError = ref('')
const currentZoom = ref(DEFAULT_MAP_ZOOM)
const currentResolutionM = ref(null)
const currentBearing = ref(0)
const calloutOpen = ref(false)
const helpMenuOpen = ref(false)
const helpMenuRef = ref(null)

// 【状态区 2：高德官方多套底图与全城 3D 建筑楼块状态】
const basemapVisible = ref(true)
const basemapStyle = ref(DEFAULT_BASEMAP_STYLE)
const roadNetVisible = ref(true)
const is3DMode = ref(false)
const selected3DStationId = ref('')
const viewportBounds2D = ref(null)
const viewportStationsOpen = ref(false)
let selected2DStationHighlightMarker = null
const camera3DState = ref({
  lng: WEIDU_CENTER_WGS84[0],
  lat: WEIDU_CENTER_WGS84[1],
  zoom: 15.2,
  bearing: -14,
  bounds: null,
})
const activeBasemapLabel = computed(() => (
  AMAP_BASEMAP_OPTIONS.find(item => item.id === basemapStyle.value)?.label || '素雅规划'
))

// 【状态区 3：魏都区行政边界 GeoJSON 状态】
const boundaryLoading = ref(false)
const boundaryLoaded = ref(false)
const boundaryError = ref('')
const boundaryVisible = ref(true)

// 【状态区 4：六边形网格可调边长（500~800 m）与生成统计】
const hexSideLengthM = ref(HEX_SIDE_DEFAULT_M)
const hexGridVisible = ref(true)
const hexGridStats = ref(null)

// 【状态区 5：五类 POI 点位图层状态】（默认关闭渲染以保持画布整洁，按需懒创建覆盖物）
const poiLoading = ref(false)
const poiLoaded = ref(false)
const poiError = ref('')
const poiVisible = ref(false)
const poiCounts = ref({})
const poiTotalCount = ref(0)
const enabledPoiCategories = ref([])

// 【状态区 6：充电站点图层状态】
const stationsLoading = ref(false)
const stationsLoaded = ref(false)
const stationsError = ref('')
const stationsVisible = ref(false)
const stationTotalCount = ref(0)

// 【状态区 7：原始 WGS84 空间要素缓存】
const rawPoisWgs84 = shallowRef(null)
const rawStationsWgs84 = shallowRef(null)
const rawDedupStationsWgs84 = shallowRef(null)
const rawRoadSpeedsWgs84 = shallowRef(null)
const stationRoadAnnotations = shallowRef(null)
const serviceVoronoiPayload = shallowRef(null)
const voronoiMode = ref('single')
const activeSingleVoronoiId = ref('')
const visibleServiceStatusKeys = ref(['available', 'unavailable', 'review'])
const selectedRoadOsmId = ref('')
const serviceLegendCollapsed = ref(true)

// 【状态区 8：非响应式高德地图实例、图层引用与并发控制】
let AMapRef = null
let map = null
let gridOriginMarker = null
let satelliteLayer = null
let roadNetLayer = null
let buildings3DLayer = null
let boundaryPolygons = []
let hexPolygonsById = new Map()
let hexSummariesById = new Map()
let stationOverlayGroup = null
let substationOverlayGroup = null
let substationsAbortController = null
let substationsLoaded = false
const substationMarkers = []
let substationPointsWgs84 = []
let stationMarkerItems = []
let selectedServiceHaloMarker = null
let roadOverlayGroup = null
let roadPolylineItems = []
let voronoiOverlayGroup = null
let singleVoronoiOverlayGroup = null
const voronoiCacheByScenario = new Map()
let savedDemandHexVisible = true
let poiOverlayGroupsByCategory = new Map()
let poiGcj02FeaturesByCategory = new Map()
let resizeObserver = null
let projectionRafId = null
let isUnmounted = false

let boundaryAbortController = null
let poiAbortController = null
let stationAbortController = null
let roadAbortController = null
let voronoiAbortController = null
const locationAbortController = new AbortController()

let rawBoundaryWgs84 = null
const rawBoundaryGeojson = shallowRef(null)
let boundaryBoundsGcj02 = null
let hoverGridId = ''
let isDarkBasemapActive = false
let autoSelectionMode = ''
let userHasManuallyChangedGrid = false
let pendingManualLocate = false

// 兼容 useMapLocation 契约的轻量高德 Marker 适配器（避免修改已验证的定位组合式函数）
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

// 兼容 useMapLocation 的轻量地图飞行适配器
function getLocationMapAdapter() {
  if (!map) return null
  const isManualLocation = pendingManualLocate
  return {
    rawMap: map,
    flyTo({ center, zoom }) {
      if (!map || !Array.isArray(center)) return
      if (!isManualLocation && (activeGridOrigin.value || userHasManuallyChangedGrid)) return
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

const ERROR_TOAST_DURATION_MS = 5000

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
      || (autoSelectionMode === 'fallback' && !userHasManuallyChangedGrid)
      || (!props.selectedGrid && !userHasManuallyChangedGrid)
    ) {
      autoSelectionMode = 'location'
      emit('select-grid', locatedGrid)
    }
  },
  onInitialFailed: () => {
    pendingManualLocate = false
    if (!isSitesTab.value && !activeGridOrigin.value && !userHasManuallyChangedGrid) {
      fitDistrictBounds({ immediate: true })
    }
  },
})

watch(locationError, (message, _previous, onCleanup) => {
  if (!message) return
  pendingManualLocate = false
  const timer = window.setTimeout(dismissLocationError, ERROR_TOAST_DURATION_MS)
  onCleanup(() => window.clearTimeout(timer))
}, { flush: 'sync' })

function handleLocateClick() {
  pendingManualLocate = true
  locateUser()
}

const compassStyle = computed(() => ({
  transform: `rotate(${currentBearing.value}deg)`,
}))

const poiCategoryItems = computed(() => (
  POI_CATEGORIES.map(category => ({
    ...category,
    count: poiLoaded.value ? (poiCounts.value[category.id] ?? 0) : null,
    visible: enabledPoiCategories.value.includes(category.id),
  }))
))

const activePoiLegendCategories = computed(() => {
  if (!poiVisible.value) return []
  return POI_CATEGORIES.filter(category => enabledPoiCategories.value.includes(category.id))
})

const legendSelectedSummary = computed(() => (
  hexGridVisible.value && props.selectedGrid ? props.selectedGrid : null
))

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

// 需求图可调整展示边长，选址始终使用和 L01 路网耗时对应的分析网格。
const {
  displayGrid: rawHexGridWgs84,
  displayIndex: spatialGridIndex,
  displayDemand: demandSnapshot,
  siteGrid,
  siteAnalysis,
} = useDemandGrids({
  boundary: rawBoundaryGeojson,
  displaySideM: hexSideLengthM,
  pois: rawPoisWgs84,
  stations: rawStationsWgs84,
  dayType: () => props.dayType,
  timePeriod: () => props.timePeriod,
})

// 【计算流水线 ③：当前选中格详情】
const selectedGridDetail = computed(() => (
  getGridDemandDetail(demandSnapshot.value, props.selectedGrid?.gridId)
))

// 2D 网格的需求色阶与 3D 的建筑、扇形着色含义不同。
const showDemandScale = computed(() => isDemandTab.value && hexGridVisible.value && !is3DMode.value)
const demandScaleGradient = computed(() => getDemandHeatLegendGradient({ darkTheme: props.darkTheme }))
const demandScaleScenario = computed(() => `${DAY_TYPE_LABELS[props.dayType]} · ${TIME_PERIOD_LABELS[props.timePeriod]}`)

// 为 3D 实景城市底面合成带实时需求指数与建筑需求融合着色的六边形 GeoJSON
const enrichedHexGridFor3D = computed(() => (
  enrichHexGridFor3D(
    rawHexGridWgs84.value,
    demandSnapshot.value,
    props.map3dConfig,
    { darkMode: Boolean(props.darkTheme) },
  )
))

// 为每个六边形地面生成柔和的功能区扇形拼盘与选中饼盘发光外环
const hexZoneSectorsFor3D = computed(() => (
  buildHexZoneSectorsGeoJSON(
    rawHexGridWgs84.value,
    demandSnapshot.value,
    props.selectedGrid?.gridId || '',
    {
      scale: props.map3dConfig?.groundSectorsScale ?? 1.0,
      highlightedZoneId: props.map3dConfig?.highlightedZoneId || '',
    },
  )
))

// 为 3D 实景城市底面输出当前生效的服务监控 10 分钟泰森 GeoJSON
const activeVoronoiFor3D = computed(() => {
  const payload = serviceVoronoiPayload.value
  if (!payload || serviceActiveMode.value !== 'partition') return null
  if (voronoiMode.value === 'single') {
    const sid = activeSingleVoronoiId.value
    const feat = payload.voronoi?.features?.find(f => String(f?.properties?.stationId) === String(sid))
    if (!feat) return null
    return {
      type: 'FeatureCollection',
      features: [{
        ...feat,
        properties: { ...feat.properties, fillColor: '#ddd6fe', strokeColor: '#7c3aed' },
      }],
    }
  }
  const feats = payload.voronoi?.features || []
  if (feats.length === 0) return null
  return {
    type: 'FeatureCollection',
    features: feats.map((feat, idx) => ({
      ...feat,
      properties: {
        ...feat.properties,
        fillColor: ['#e0e7ff', '#d1fae5', '#fef3c7', '#fce7f3', '#e0f2fe', '#ede9fe'][idx % 6],
        strokeColor: '#64748b',
      },
    })),
  }
})

// 【计算流水线 ④：高需求 Top 20 榜单】
const topDemandGrids = computed(() => (
  buildTopDemandGrids(rawHexGridWgs84.value, demandSnapshot.value, { limit: 20 })
))

// 【计算流水线 ⑤：打包推送左侧 Atlas 悬浮岛上下文】
const panelContext = computed(() => ({
  gridDetail: selectedGridDetail.value,
  demandSnapshot: demandSnapshot.value,
  siteAnalysis: siteAnalysis.value,
  topDemandGrids: topDemandGrids.value,
  hexGridStats: hexGridStats.value,
  activeMode: activeMode.value,
  hexSideLengthM: hexSideLengthM.value,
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

// 【服务监控模式计算流水线】共享同一份 rawStationsWgs84，并融合路网速度与服务能力标注
const serviceStationSummary = computed(() => (
  summarizeServiceStations(rawStationsWgs84.value, props.timePeriod, {
    dayType: props.dayType,
    stationRoadAnnotations: stationRoadAnnotations.value,
  })
))

// 供全城 3D 沙盘使用的 S08 物理去重与楼内/地库识别站点列表（无去重文件时优雅回退原 247 集并走前端防穿模聚合）
const dedupStationsFor3D = computed(() => {
  if (!rawDedupStationsWgs84.value) return serviceStationSummary.value.stations
  return summarizeServiceStations(rawDedupStationsWgs84.value, props.timePeriod, {
    dayType: props.dayType,
    stationRoadAnnotations: stationRoadAnnotations.value,
  }).stations
})

const selectedServiceStation = computed(() => (
  serviceStationSummary.value.stations.find(item => item.id === selectedServiceStationId.value) || null
))

const activeSingleVoronoiStationId = computed(() => (
  selectedServiceStationId.value || activeSingleVoronoiId.value || ''
))

// 单站泰森多边形详细分析（覆盖面积、平均车程、包含的五类功能区域与代表性地标）
const activeStationVoronoiAnalysis = computed(() => {
  const sid = activeSingleVoronoiStationId.value
  if (!sid) return null
  const targetStation = serviceStationSummary.value.stations.find(item => item.id === sid) || null
  if (!targetStation) return null
  return buildStationVoronoiAnalysis({
    voronoiPayload: serviceVoronoiPayload.value,
    poisGeoJSON: rawPoisWgs84.value,
    station: targetStation,
  })
})

const activeSingleVoronoiSummary = computed(() => {
  const sid = activeSingleVoronoiStationId.value
  if (!sid) return null
  const metrics = extractStationVoronoiMetrics(serviceVoronoiPayload.value, sid)
  const st = serviceStationSummary.value.stations.find(item => item.id === sid)
  const vorFeat = serviceVoronoiPayload.value?.voronoi?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  )
  const name = st?.name || vorFeat?.properties?.stationName || '选中站点'
  return {
    name,
    areaLabel: metrics?.hasVoronoiRegion ? '分区面积' : '可达面积',
    areaKm2: metrics?.hasVoronoiRegion ? metrics.voronoiAreaKm2 : (metrics?.serviceAreaKm2 ?? null),
  }
})

const voronoiMeta = computed(() => serviceVoronoiPayload.value?.metadata || null)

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

const selectedRoadDetail = computed(() => {
  if (!isMonitoringTab.value || !selectedRoadOsmId.value || !rawRoadSpeedsWgs84.value) return null
  const feat = rawRoadSpeedsWgs84.value.features?.find(
    f => String(f?.properties?.osmId) === selectedRoadOsmId.value,
  )
  return feat ? extractRoadFeatureScenarioView(feat, props.dayType, props.timePeriod) : null
})

watch(
  [
    serviceStationSummary,
    selectedServiceStation,
    activeStationVoronoiAnalysis,
    rawBoundaryGeojson,
    rawRoadSpeedsWgs84,
    stationRoadAnnotations,
    serviceActiveMode,
    voronoiMode,
    voronoiMeta,
    visibleServiceStatusKeys,
    basemapStyle,
    is3DMode,
    mapLoaded,
    boundaryLoading,
    stationsLoading,
    stationsError,
  ],
  () => {
    emit('service-map-context', {
      mapLoaded: mapLoaded.value,
      loading: stationsLoading.value,
      error: stationsError.value,
      counts: serviceStationSummary.value.counts,
      stations: serviceStationSummary.value.stations,
      selectedStation: selectedServiceStation.value,
      stationVoronoiAnalysis: activeStationVoronoiAnalysis.value,
      boundaryGeojson: rawBoundaryGeojson.value,
      rawRoadSpeeds: rawRoadSpeedsWgs84.value,
      stationRoadAnnotations: stationRoadAnnotations.value,
      serviceMapMode: serviceActiveMode.value,
      voronoiMode: voronoiMode.value,
      voronoiMeta: voronoiMeta.value,
      visibleServiceStatusKeys: visibleServiceStatusKeys.value,
      basemapStyle: basemapStyle.value,
      is3DMode: is3DMode.value,
    })
  },
  { immediate: true },
)

// 计算单个六边形在当前需求快照 + 悬停态 + 选中态 + 底图明暗下的样式
function computeHexPolygonOptions(gridId) {
  const snapshot = demandSnapshot.value
  const poisReady = Boolean(snapshot?.poisLoaded && snapshot?.detailsByGridId instanceof Map)
  const detail = poisReady && gridId ? snapshot.detailsByGridId.get(gridId) : null
  const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
    ? detail.demandIndex
    : null

  const baseFill = getHexDemandFillStyle(demandIndex, { darkTheme: props.darkTheme })
  const isSelected = props.selectedGrid?.gridId === gridId
  const isHovered = hoverGridId === gridId

  if (isSelected) {
    return {
      fillColor: baseFill.fillColor,
      fillOpacity: is3DMode.value ? 0.26 : Math.max(baseFill.fillOpacity, 0.46),
      strokeColor: props.darkTheme ? '#10e8a0' : '#4f46e5',
      strokeWeight: 2.8,
      strokeOpacity: 0.98,
      zIndex: 35,
    }
  }

  if (isHovered) {
    return {
      fillColor: baseFill.fillColor,
      fillOpacity: Math.max(baseFill.fillOpacity, 0.36),
      strokeColor: props.darkTheme ? '#34f5b5' : (isDarkBasemapActive ? '#a5b4fc' : '#4f46e5'),
      strokeWeight: 1.8,
      strokeOpacity: 0.92,
      zIndex: 30,
    }
  }

  return {
    fillColor: baseFill.fillColor,
    fillOpacity: baseFill.fillOpacity,
    strokeColor: props.darkTheme ? 'rgba(255, 255, 255, 0.16)' : (isDarkBasemapActive ? '#cbd5e1' : '#64748b'),
    strokeWeight: 1,
    strokeOpacity: props.darkTheme ? 0.52 : (isDarkBasemapActive ? 0.45 : 0.28),
    zIndex: 20,
  }
}

function updateSingleHexVisual(gridId) {
  if (!gridId) return
  const polygon = hexPolygonsById.get(gridId)
  if (!polygon) return
  polygon.setOptions(computeHexPolygonOptions(gridId))
}

function syncHexDemandColors() {
  if (hexPolygonsById.size === 0) return
  for (const [gridId, polygon] of hexPolygonsById.entries()) {
    polygon.setOptions(computeHexPolygonOptions(gridId))
  }
}

watch(demandSnapshot, () => {
  syncHexDemandColors()
})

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

// 仿 Felt 风格动态比例尺：统一支持 2D 高德地图与 3D MapLibre 实景模型，输出缩放级 + 半程/全程刻度与像素宽度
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
  if (event.key === 'Escape') {
    if (helpMenuOpen.value) {
      helpMenuOpen.value = false
      return
    }
    if (draftMeasurePoints.value.length > 0) {
      draftMeasurePoints.value = []
      measureCursorWgs84.value = null
      rebuildMeasureOverlays()
      return
    }
    if (props.activeMeasureTool) {
      exitMeasureMode()
    }
    return
  }
  const tag = event.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  if (event.key === 'Enter' && props.activeMeasureTool) {
    finishCurrentMeasure()
  } else if (event.key === 'Delete' && (completedMeasurements.value.length > 0 || draftMeasurePoints.value.length > 0)) {
    clearMeasurements()
  } else if (event.key === 'Backspace' && draftMeasurePoints.value.length > 0) {
    undoMeasurePoint()
  }
}

// ==================== 仿 Felt 风格空间测量引擎（Pin / Line / Polygon / Circle） ====================
const completedMeasurements = ref([])
const draftMeasurePoints = ref([])
const measureCursorWgs84 = ref(null)
let measureOverlays = []
let measureIdSeed = 0

const activeMeasureOption = computed(() => (
  MEASURE_TOOL_OPTIONS.find(item => item.id === props.activeMeasureTool) || null
))

const measureStationsList = computed(() => serviceStationSummary.value.stations || [])

const liveMeasureSummary = computed(() => {
  const tool = props.activeMeasureTool
  const draft = draftMeasurePoints.value
  const cursor = measureCursorWgs84.value

  if (tool === 'pin') {
    const lastPin = [...completedMeasurements.value].reverse().find(m => m.tool === 'pin')
    return lastPin ? lastPin.summaryText : '点击地图任意位置标记坐标并测距最近充电站'
  }
  if (tool === 'line') {
    const preview = cursor && draft.length > 0 ? [...draft, cursor] : draft
    if (preview.length < 2) {
      return draft.length === 1 ? '移动并点击下一点继续测距，双击或按 Enter 完成' : '点击地图起点开始直线测距'
    }
    const m = computePolylineMetrics(preview)
    return `总长 ${m.formattedTotal}（${draft.length} 点 · 双击或按 Enter 完成）`
  }
  if (tool === 'polygon') {
    const preview = cursor && draft.length > 0 ? [...draft, cursor] : draft
    if (preview.length < 3) {
      return draft.length === 0 ? '依次点击地图至少 3 个顶点圈出区域' : `已点 ${draft.length} 顶，继续点击形成闭合多边形`
    }
    const m = computePolygonMetrics(preview, measureStationsList.value)
    return `面积 ${m.formattedArea} · 周长 ${m.formattedPerimeter} · 圈内 ${m.stationsInsideCount} 站`
  }
  if (tool === 'circle') {
    if (draft.length === 0) return '第 1 步：点击地图定圆心'
    if (cursor) {
      const m = computeCircleMetrics(draft[0], cursor, measureStationsList.value)
      return `半径 ${m.formattedRadius} · 面积 ${m.formattedArea} · 圈内 ${m.stationsInsideCount} 站（点击定圈）`
    }
    return '第 2 步：移动鼠标并点击确定半径'
  }
  if (completedMeasurements.value.length > 0) {
    const latest = completedMeasurements.value[completedMeasurements.value.length - 1]
    return `已保留 ${completedMeasurements.value.length} 项测量 · 最近：${latest.summaryText}`
  }
  return ''
})

const canFinishMeasureDraft = computed(() => (
  (props.activeMeasureTool === 'line' && draftMeasurePoints.value.length >= 2)
  || (props.activeMeasureTool === 'polygon' && draftMeasurePoints.value.length >= 3)
))

function emitMeasureCount() {
  emit('measure-state-change', {
    count: completedMeasurements.value.length,
  })
}

function exitMeasureMode() {
  draftMeasurePoints.value = []
  measureCursorWgs84.value = null
  rebuildMeasureOverlays()
  emit('measure-state-change', {
    activeTool: '',
    count: completedMeasurements.value.length,
  })
}

function clearMeasureOverlaysOnly() {
  if (map && measureOverlays.length > 0) {
    map.remove(measureOverlays)
  }
  measureOverlays = []
}

let postgisNearbyController = null
const postgisNearbyState = ref({
  open: false,
  loading: false,
  error: '',
  radiusM: 1500,
  items: [],
})

function resetPostgisNearbyState() {
  postgisNearbyController?.abort()
  postgisNearbyController = null
  postgisNearbyState.value = {
    open: false,
    loading: false,
    error: '',
    radiusM: 1500,
    items: [],
  }
}

async function queryPostgisNearbyStations(wgsCoord, radiusM = 1500) {
  if (!Array.isArray(wgsCoord) || wgsCoord.length < 2) return
  postgisNearbyController?.abort()
  const controller = new AbortController()
  postgisNearbyController = controller

  const safeRadius = Math.max(50, Math.min(20000, Math.round(Number(radiusM) || 1500)))
  postgisNearbyState.value = {
    open: true,
    loading: true,
    error: '',
    radiusM: safeRadius,
    items: [],
  }

  try {
    const res = await fetchNearbyStations({
      lng: wgsCoord[0],
      lat: wgsCoord[1],
      radiusM: safeRadius,
      limit: 5,
      signal: controller.signal,
    })
    if (controller.signal.aborted || isUnmounted) return
    postgisNearbyState.value = {
      open: true,
      loading: false,
      error: '',
      radiusM: res.radius_m || safeRadius,
      items: res.items || [],
    }
  } catch (error) {
    if (error?.name === 'AbortError' || isUnmounted) return
    postgisNearbyState.value = {
      open: true,
      loading: false,
      error: error?.message || 'PostGIS 空间检索失败',
      radiusM: safeRadius,
      items: [],
    }
  }
}

function focusPostgisStation(item) {
  if (!map || !item || !Number.isFinite(item.lng) || !Number.isFinite(item.lat)) return
  const gcj = toMapCoordinate([item.lng, item.lat], 'street')
  map.setZoomAndCenter(16.2, gcj, false, 360)
}

function clearMeasurements() {
  completedMeasurements.value = []
  draftMeasurePoints.value = []
  measureCursorWgs84.value = null
  resetPostgisNearbyState()
  clearMeasureOverlaysOnly()
  emitMeasureCount()
}

function undoMeasurePoint() {
  if (draftMeasurePoints.value.length === 0) return
  draftMeasurePoints.value = draftMeasurePoints.value.slice(0, -1)
  rebuildMeasureOverlays()
}

function escapeMeasureHtml(text) {
  return String(text || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function createMeasurePillMarker(wgsCoord, labelText, variant = 'pill') {
  if (!AMapRef || !Array.isArray(wgsCoord)) return null
  const gcj = toMapCoordinate(wgsCoord, 'street')
  const html = variant === 'pin'
    ? `<div class="felt-measure-pin-wrap"><span class="felt-measure-pin-dot"></span><span class="felt-measure-pill is-pin">${escapeMeasureHtml(labelText)}</span></div>`
    : `<div class="felt-measure-pill${variant === 'draft' ? ' is-draft' : ''}">${escapeMeasureHtml(labelText)}</div>`
  return new AMapRef.Marker({
    position: gcj,
    content: html,
    anchor: variant === 'pin' ? 'bottom-center' : 'center',
    offset: variant === 'pin' ? new AMapRef.Pixel(0, -6) : new AMapRef.Pixel(0, -16),
    zIndex: 145,
    bubble: true,
  })
}

function createMeasureVertexDot(wgsCoord, isDraft = false) {
  if (!AMapRef || !Array.isArray(wgsCoord)) return null
  const gcj = toMapCoordinate(wgsCoord, 'street')
  return new AMapRef.CircleMarker({
    center: gcj,
    radius: isDraft ? 4.5 : 4,
    fillColor: '#ffffff',
    fillOpacity: 1,
    strokeColor: '#e11d48',
    strokeWeight: 2.2,
    zIndex: 140,
    bubble: true,
  })
}

function renderSingleMeasurement(item, isDraft = false) {
  if (!AMapRef || !item) return []
  const overlays = []
  const strokeColor = '#e11d48'
  const fillColor = '#fb7185'
  const pts = item.pointsWgs84 || []

  if (item.tool === 'pin' && pts.length >= 1) {
    const marker = createMeasurePillMarker(pts[0], item.summaryText, 'pin')
    if (marker) overlays.push(marker)
    return overlays
  }

  if (item.tool === 'line' && pts.length >= 1) {
    for (const p of pts) {
      const dot = createMeasureVertexDot(p, isDraft)
      if (dot) overlays.push(dot)
    }
    if (pts.length >= 2) {
      const gcjPath = pts.map(p => toMapCoordinate(p, 'street'))
      overlays.push(new AMapRef.Polyline({
        path: gcjPath,
        strokeColor,
        strokeWeight: isDraft ? 2.6 : 3,
        strokeOpacity: isDraft ? 0.86 : 0.96,
        strokeStyle: isDraft ? 'dashed' : 'solid',
        lineJoin: 'round',
        lineCap: 'round',
        zIndex: 135,
        bubble: true,
      }))
      const m = computePolylineMetrics(pts)
      // 每段中点标分段长（≥2段时更清晰），终点标总长
      if (pts.length >= 3) {
        for (let i = 1; i < pts.length; i += 1) {
          const mid = [(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2]
          const segLabel = createMeasurePillMarker(mid, formatMeasureDistance(m.segmentLengthsM[i - 1]), 'draft')
          if (segLabel) overlays.push(segLabel)
        }
      }
      const endPill = createMeasurePillMarker(pts[pts.length - 1], m.formattedTotal, isDraft ? 'draft' : 'pill')
      if (endPill) overlays.push(endPill)
    }
    return overlays
  }

  if (item.tool === 'polygon' && pts.length >= 1) {
    for (const p of pts) {
      const dot = createMeasureVertexDot(p, isDraft)
      if (dot) overlays.push(dot)
    }
    if (pts.length === 2) {
      overlays.push(new AMapRef.Polyline({
        path: pts.map(p => toMapCoordinate(p, 'street')),
        strokeColor,
        strokeWeight: 2.4,
        strokeStyle: 'dashed',
        zIndex: 135,
        bubble: true,
      }))
    } else if (pts.length >= 3) {
      const gcjPath = pts.map(p => toMapCoordinate(p, 'street'))
      overlays.push(new AMapRef.Polygon({
        path: gcjPath,
        fillColor,
        fillOpacity: isDraft ? 0.14 : 0.2,
        strokeColor,
        strokeWeight: 2.4,
        strokeStyle: isDraft ? 'dashed' : 'solid',
        zIndex: 134,
        bubble: true,
      }))
      const m = computePolygonMetrics(pts, measureStationsList.value)
      const cx = pts.reduce((acc, p) => acc + p[0], 0) / pts.length
      const cy = pts.reduce((acc, p) => acc + p[1], 0) / pts.length
      const pill = createMeasurePillMarker(
        [cx, cy],
        `${m.formattedArea} · ${m.stationsInsideCount}站`,
        isDraft ? 'draft' : 'pill',
      )
      if (pill) overlays.push(pill)
    }
    return overlays
  }

  if (item.tool === 'circle' && pts.length >= 2) {
    const center = pts[0]
    const edge = pts[1]
    const m = computeCircleMetrics(center, edge, measureStationsList.value)
    const gcjCenter = toMapCoordinate(center, 'street')
    const gcjEdge = toMapCoordinate(edge, 'street')
    overlays.push(new AMapRef.Circle({
      center: gcjCenter,
      radius: Math.max(5, m.radiusM),
      fillColor,
      fillOpacity: isDraft ? 0.13 : 0.18,
      strokeColor,
      strokeWeight: 2.4,
      strokeStyle: isDraft ? 'dashed' : 'solid',
      zIndex: 134,
      bubble: true,
    }))
    overlays.push(new AMapRef.Polyline({
      path: [gcjCenter, gcjEdge],
      strokeColor,
      strokeWeight: 1.8,
      strokeStyle: 'dashed',
      zIndex: 136,
      bubble: true,
    }))
    const cDot = createMeasureVertexDot(center, isDraft)
    if (cDot) overlays.push(cDot)
    const labelCoord = [(center[0] + edge[0]) / 2, (center[1] + edge[1]) / 2]
    const pill = createMeasurePillMarker(
      labelCoord,
      `R=${m.formattedRadius} · ${m.formattedArea} · ${m.stationsInsideCount}站`,
      isDraft ? 'draft' : 'pill',
    )
    if (pill) overlays.push(pill)
  }

  return overlays
}

function rebuildMeasureOverlays() {
  clearMeasureOverlaysOnly()
  if (!map || !AMapRef) return
  const next = []
  for (const item of completedMeasurements.value) {
    next.push(...renderSingleMeasurement(item, false))
  }
  if (props.activeMeasureTool && draftMeasurePoints.value.length > 0) {
    const previewPts = measureCursorWgs84.value
      ? [...draftMeasurePoints.value, measureCursorWgs84.value]
      : [...draftMeasurePoints.value]
    next.push(...renderSingleMeasurement({
      tool: props.activeMeasureTool,
      pointsWgs84: previewPts,
      summaryText: '',
    }, true))
  }
  if (next.length > 0) {
    map.add(next)
    measureOverlays = next
  }
}

function finishCurrentMeasure() {
  const tool = props.activeMeasureTool
  const pts = draftMeasurePoints.value
  if (tool === 'line' && pts.length >= 2) {
    const m = computePolylineMetrics(pts)
    completedMeasurements.value = [
      ...completedMeasurements.value,
      {
        id: `m-${++measureIdSeed}`,
        tool: 'line',
        pointsWgs84: [...pts],
        summaryText: `直线总长 ${m.formattedTotal}`,
      },
    ]
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    rebuildMeasureOverlays()
    emitMeasureCount()
    return
  }
  if (tool === 'polygon' && pts.length >= 3) {
    const m = computePolygonMetrics(pts, measureStationsList.value)
    completedMeasurements.value = [
      ...completedMeasurements.value,
      {
        id: `m-${++measureIdSeed}`,
        tool: 'polygon',
        pointsWgs84: [...pts],
        summaryText: `面积 ${m.formattedArea} · 周长 ${m.formattedPerimeter} · 圈内 ${m.stationsInsideCount} 站`,
      },
    ]
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    rebuildMeasureOverlays()
    emitMeasureCount()
  }
}

function handleMeasureClick(wgsCoord) {
  const tool = props.activeMeasureTool
  if (!tool || !Array.isArray(wgsCoord)) return

  if (tool === 'pin') {
    const nearest = findNearestStationFromCoord(wgsCoord, measureStationsList.value)
    const coordStr = formatCoordPair(wgsCoord)
    const summaryText = nearest
      ? `${coordStr} · 最近 ${nearest.formattedDistance}`
      : coordStr
    completedMeasurements.value = [
      ...completedMeasurements.value,
      {
        id: `m-${++measureIdSeed}`,
        tool: 'pin',
        pointsWgs84: [wgsCoord],
        summaryText,
      },
    ]
    rebuildMeasureOverlays()
    emitMeasureCount()
    queryPostgisNearbyStations(wgsCoord, 1500)
    return
  }

  if (tool === 'circle') {
    if (draftMeasurePoints.value.length === 0) {
      draftMeasurePoints.value = [wgsCoord]
      measureCursorWgs84.value = wgsCoord
      rebuildMeasureOverlays()
      return
    }
    const center = draftMeasurePoints.value[0]
    const m = computeCircleMetrics(center, wgsCoord, measureStationsList.value)
    completedMeasurements.value = [
      ...completedMeasurements.value,
      {
        id: `m-${++measureIdSeed}`,
        tool: 'circle',
        pointsWgs84: [center, wgsCoord],
        summaryText: `半径 ${m.formattedRadius} · 面积 ${m.formattedArea} · 圈内 ${m.stationsInsideCount} 站`,
      },
    ]
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    rebuildMeasureOverlays()
    emitMeasureCount()
    queryPostgisNearbyStations(center, m.radiusM)
    return
  }

  if (tool === 'line' || tool === 'polygon') {
    draftMeasurePoints.value = [...draftMeasurePoints.value, wgsCoord]
    measureCursorWgs84.value = wgsCoord
    rebuildMeasureOverlays()
  }
}

function handleMeasureMouseMove(event) {
  if (!props.activeMeasureTool || draftMeasurePoints.value.length === 0 || !event?.lnglat) return
  const lng = typeof event.lnglat.getLng === 'function' ? event.lnglat.getLng() : event.lnglat.lng
  const lat = typeof event.lnglat.getLat === 'function' ? event.lnglat.getLat() : event.lnglat.lat
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  measureCursorWgs84.value = fromMapCoordinate([lng, lat], 'street')
  rebuildMeasureOverlays()
}

function handleMeasureDblClick() {
  if (!props.activeMeasureTool) return
  if (props.activeMeasureTool === 'line' || props.activeMeasureTool === 'polygon') {
    // 双击往往会在前两次 click 末尾多追加一个重复点，去重后再收口
    if (draftMeasurePoints.value.length >= 2) {
      const len = draftMeasurePoints.value.length
      const a = draftMeasurePoints.value[len - 2]
      const b = draftMeasurePoints.value[len - 1]
      if (Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6) {
        draftMeasurePoints.value = draftMeasurePoints.value.slice(0, -1)
      }
    }
    finishCurrentMeasure()
  }
}

watch(
  () => props.activeMeasureTool,
  (nextTool) => {
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    if (nextTool && is3DMode.value) {
      // 测量需要精确平面交互，若当前在 3D 模式则平滑切回 2D 平面进行标绘
      toggle3DMode()
    }
    rebuildMeasureOverlays()
  },
)

watch(
  () => props.darkTheme,
  () => {
    syncAmapDisplayLayers()
    syncStationMarkerStyles()
  },
)

function runHelpAction(action) {
  closeHelpMenu()
  if (action === 'reset-district') resetDistrictView()
  else if (action === 'reset-north') resetNorthBearing()
  else if (action === 'toggle-3d') toggle3DMode()
  else if (action === 'toggle-legend') {
    serviceLegendCollapsed.value = !serviceLegendCollapsed.value
  }
}

function selectMapMode(modeKey) {
  activeMode.value = modeKey
}

// 同步高德 JS API 2.0 底图样式、矢量要素、卫星影像、路网注记与官方 3D 建筑物楼块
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

  // 魏都区外边界使用中性石墨灰（深底图提亮为浅石板灰），避免与蓝色站点、暖色热力六边形或彩色泰森分区抢色
  const boundaryStrokeColor = cfg.isDarkBasemap ? '#cbd5e1' : '#334155'
  for (const polygon of boundaryPolygons) {
    polygon.setOptions({ strokeColor: boundaryStrokeColor })
  }
  syncHexDemandColors()
}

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
  basemapVisible.value = !basemapVisible.value
  syncAmapDisplayLayers()
}

function toggleBoundaryVisibility() {
  boundaryVisible.value = !boundaryVisible.value
  for (const polygon of boundaryPolygons) {
    if (boundaryVisible.value) polygon.show()
    else polygon.hide()
  }
}

// 切换 2D 高德地图 ⇄ 全画布浅灰 3D 魏都城市实景沙盘：
// - 开启 3D 时：继承当前 2D 精确中心与缩放（远景自动聚焦当前选中站点/选址缓冲区或核心商圈），丝滑仰起为 3D 城市透视；
// - 切回 2D 时：将 3D 当前精确中心与缩放同步回高德 2D 地图并平滑回平切回，保持零闪烁与零状态丢失。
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

function toggle3DMode() {
  const next3D = !is3DMode.value
  is3DMode.value = next3D
  syncAmapDisplayLayers()

  if (next3D) {
    const cam = resolveCurrent2DCameraWgs84()
    let targetLng = cam.lng
    let targetLat = cam.lat
    let targetZoom = cam.zoom

    // 若当前视野较远或处于选址激活缓冲区，优先对焦当前业务焦点（选址缓冲/拟建站 → 服务选中站 → 选中网格 → 魏都核心）
    const siteCtx = props.siteSelectionContext
    const activeBufferCenter = isSitesTab.value
      ? (siteCtx?.bufferZone?.clickCoordinates || siteCtx?.bufferZone?.coordinates || null)
      : null
    if (Array.isArray(activeBufferCenter) && activeBufferCenter.length >= 2) {
      targetLng = Number(activeBufferCenter[0])
      targetLat = Number(activeBufferCenter[1])
      targetZoom = Math.max(14.5, Math.min(targetZoom, 15.2))
    } else if (targetZoom < 14.8) {
      const siteFocus = isSitesTab.value
        ? (siteCtx?.candidates?.find(c => c?.isCustom)?.coordinates
          || siteCtx?.candidates?.find(c => c?.id === siteCtx?.selectedCandidateId)?.coordinates)
        : null
      if (Array.isArray(siteFocus) && siteFocus.length >= 2) {
        targetLng = Number(siteFocus[0])
        targetLat = Number(siteFocus[1])
        targetZoom = 15.6
      } else if (isMonitoringTab.value && selectedServiceStation.value) {
        targetLng = selectedServiceStation.value.lng
        targetLat = selectedServiceStation.value.lat
        targetZoom = 16.4
      } else if (props.selectedGrid?.centerLng != null && props.selectedGrid?.centerLat != null) {
        targetLng = props.selectedGrid.centerLng
        targetLat = props.selectedGrid.centerLat
        targetZoom = 15.4
      } else {
        targetLng = DEFAULT_3D_FOCUS_WGS84[0]
        targetLat = DEFAULT_3D_FOCUS_WGS84[1]
        targetZoom = 15.2
      }
    }

    camera3DState.value = {
      lng: targetLng,
      lat: targetLat,
      zoom: targetZoom,
      bearing: -14,
    }
    weidu3dRef.value?.enterFrom2DCamera?.({
      lng: targetLng,
      lat: targetLat,
      zoom: targetZoom,
      pitch: 56,
      bearing: -14,
    })
    currentResolutionM.value = null
    currentZoom.value = targetZoom
    return
  }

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

// 3D 与 2D 参考小地图共享当前高亮充电站 ID（全页签通用，服务监控页优先联动 selectedServiceStationId）
const effective3DStationId = computed(() => (
  isMonitoringTab.value
    ? (selectedServiceStationId.value || selected3DStationId.value || '')
    : (selected3DStationId.value || selectedServiceStationId.value || '')
))

// 从去重站表或 247 全站表里按 ID 查找站点（保证 3D/2D 点选与回切都能命中）
function findStationByAnyId(stationId) {
  const sid = String(stationId || '')
  if (!sid) return null
  return dedupStationsFor3D.value.find(s => String(s.id ?? s.stationId ?? '') === sid)
    || serviceStationSummary.value.stations.find(s => String(s.id) === sid)
    || null
}

// 2D 主地图全页签通用选中站高亮标记（脉冲环 + 站名标签，切回 2D 立刻看清位置）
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

// 计算当前 2D 主地图视野范围内的充电站，按距视野中心从近到远排序（已选站置顶）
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

// 3D 沙盘交互回调：同步联动 ChargeLink 既有的站点详情抽屉、2D 主图与参考小地图高亮、六边形选中、选址扫缓冲与落点建站
function handle3DSelectStation(stationId) {
  const targetId = String(stationId || '')
  if (!targetId) return
  selected3DStationId.value = targetId
  const matchedAny = findStationByAnyId(targetId)
  if (matchedAny) {
    sync2DSelectedStationHighlight(matchedAny)
  }
  const matchedService = serviceStationSummary.value.stations.find(s => String(s.id) === targetId)
  if (matchedService && isMonitoringTab.value) {
    selectedServiceStationId.value = matchedService.id
    syncSelectedServiceHalo(matchedService)
  }
}

function handle3DSelectGridAt({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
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
      userHasManuallyChangedGrid = true
      calloutOpen.value = false
      emit('select-grid', null)
    }
    return
  }
  userHasManuallyChangedGrid = true
  calloutOpen.value = true
  emit('select-grid', located)
}

// 统一处理 2D 与 3D 新增选址点击：点击研究区外时直接收起右侧详情抽屉，不触发区外扫描
function handleSitePointPick({ lng, lat }) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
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

function toggleHexGridVisibility() {
  hexGridVisible.value = !hexGridVisible.value
  for (const polygon of hexPolygonsById.values()) {
    if (hexGridVisible.value) polygon.show()
    else polygon.hide()
  }
}

watch(
  () => props.selectedGrid?.gridId || '',
  (nextId, prevId) => {
    if (!nextId) {
      calloutOpen.value = false
    }
    if (prevId) updateSingleHexVisual(prevId)
    if (nextId) updateSingleHexVisual(nextId)
    updateSelectedGridProjection()
  },
)

function clearHexGridOverlays() {
  if (map && hexPolygonsById.size > 0) {
    map.remove(Array.from(hexPolygonsById.values()))
  }
  hexPolygonsById.clear()
  hexSummariesById.clear()
  hoverGridId = ''
}

let lastHexClickTimestamp = 0
let lastStationClickTimestamp = 0

function handleHexPolygonClick(gridId) {
  if (props.activeMeasureTool) return
  if (isMonitoringTab.value || isSitesTab.value) return
  const summary = hexSummariesById.get(gridId)
  if (!summary) return
  lastHexClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
  userHasManuallyChangedGrid = true
  if (props.selectedGrid?.gridId === summary.gridId) {
    calloutOpen.value = false
    emit('select-grid', null)
    return
  }
  calloutOpen.value = true
  emit('select-grid', summary)
}

// 地图底板点击：优先处理测量工具；各模块点击研究范围外时自动清空当前选中对象并隐藏右侧抽屉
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
  if (isMonitoringTab.value) {
    if (now - lastStationClickTimestamp < 80) return
    if (rawBoundaryWgs84 && !isPointInsideBoundaryGeoJSON(rawBoundaryWgs84, wgs84Point) && selectedServiceStationId.value) {
      clearSelectedServiceStation()
    }
    return
  }

  if (now - lastHexClickTimestamp < 80) return
  const hit = (hexGridVisible.value && rawHexGridWgs84.value)
    ? findHexGridSummaryAtLngLat(rawHexGridWgs84.value, wgs84Point)
    : null
  if (hit?.gridId) {
    handleHexPolygonClick(hit.gridId)
    return
  }
  // 点击非研究范围或无六边形覆盖的空白地图时，自动收起右侧网格详情抽屉（含左侧调宽手柄）
  if (props.selectedGrid) {
    userHasManuallyChangedGrid = true
    calloutOpen.value = false
    emit('select-grid', null)
  }
}

// 根据研究区边界与安全边长生成 WGS84 六边形网格，转为 GCJ-02 并用高德 Polygon 渲染
function rebuildHexGrid() {
  const hexGridWgs84 = rawHexGridWgs84.value
  if (!map || !AMapRef || !hexGridWgs84) return

  clearHexGridOverlays()

  const hexGridGcj02 = toMapGeoJSON(hexGridWgs84, 'street')
  const polygonsToAdd = []

  for (const feature of hexGridGcj02.features) {
    const summary = extractGridFeatureSummary(feature)
    if (!summary || feature?.geometry?.type !== 'Polygon') continue
    const ring = feature.geometry.coordinates?.[0]
    if (!Array.isArray(ring) || ring.length < 4) continue

    hexSummariesById.set(summary.gridId, summary)
    const polygon = new AMapRef.Polygon({
      path: ring,
      cursor: 'pointer',
      bubble: true,
      visible: isSitesTab.value ? siteShowDemandHex.value : (hexGridVisible.value && !isMonitoringTab.value),
      ...computeHexPolygonOptions(summary.gridId),
    })

    polygon.on('mouseover', () => {
      if (hoverGridId === summary.gridId) return
      const prevHover = hoverGridId
      hoverGridId = summary.gridId
      if (prevHover) updateSingleHexVisual(prevHover)
      updateSingleHexVisual(summary.gridId)
    })

    polygon.on('mouseout', () => {
      if (hoverGridId !== summary.gridId) return
      hoverGridId = ''
      updateSingleHexVisual(summary.gridId)
    })

    polygon.on('click', () => {
      handleHexPolygonClick(summary.gridId)
    })

    hexPolygonsById.set(summary.gridId, polygon)
    polygonsToAdd.push(polygon)
  }

  if (polygonsToAdd.length > 0) {
    map.add(polygonsToAdd)
    const shouldShowHex = isSitesTab.value ? siteShowDemandHex.value : (hexGridVisible.value && !isMonitoringTab.value)
    if (!shouldShowHex) {
      for (const polygon of polygonsToAdd) {
        polygon.hide()
      }
    }
  }

  hexGridStats.value = {
    sideLengthM: hexGridWgs84.metadata.sideLengthM,
    cellCount: hexGridWgs84.metadata.cellCount,
    areaKm2PerCell: hexGridWgs84.metadata.areaKm2PerCell,
  }

  if (props.selectedGrid && props.selectedGrid.sideLengthM !== hexGridStats.value.sideLengthM) {
    emit('select-grid', null)
  }

  if (!autoSelectionMode && !userHasManuallyChangedGrid && !props.selectedGrid && userLocationWgs84.value) {
    const locatedGrid = findHexGridSummaryAtLngLat(hexGridWgs84, userLocationWgs84.value)
    if (locatedGrid) {
      autoSelectionMode = 'location'
      emit('select-grid', locatedGrid)
    }
  }
}

function setHexSideLength(nextSide) {
  const clamped = clampHexSideLength(nextSide)
  hexSideLengthM.value = clamped
  rebuildHexGrid()
}

function handleHexSideInput(event) {
  const clamped = clampHexSideLength(event.target.value)
  hexSideLengthM.value = clamped
  if (String(event.target.value) !== String(clamped)) {
    event.target.value = String(clamped)
  }
  rebuildHexGrid()
}

// 从 GeoJSON Polygon / MultiPolygon 提取可供 AMap.Polygon 使用的路径列表
function extractPolygonPaths(geojson) {
  const paths = []
  const features = geojson?.type === 'FeatureCollection' ? geojson.features : [geojson]
  for (const feature of features) {
    const geom = feature?.geometry || feature
    if (!geom) continue
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      paths.push(geom.coordinates)
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const polyCoords of geom.coordinates) {
        paths.push(polyCoords)
      }
    }
  }
  return paths
}

async function loadWeiduBoundary() {
  if (!map || !AMapRef) return

  boundaryAbortController?.abort()
  const controller = new AbortController()
  boundaryAbortController = controller

  boundaryLoading.value = true
  boundaryError.value = ''

  try {
    const rawWgs84GeoJSON = await fetchWeiduBoundary({ signal: controller.signal })
    if (controller.signal.aborted || !map || !AMapRef) return

    rawBoundaryWgs84 = rawWgs84GeoJSON
    rawBoundaryGeojson.value = rawWgs84GeoJSON
    const displayGcj02GeoJSON = toMapGeoJSON(rawWgs84GeoJSON, 'street')

    if (boundaryPolygons.length > 0) {
      map.remove(boundaryPolygons)
      boundaryPolygons = []
    }

    const polygonPaths = extractPolygonPaths(displayGcj02GeoJSON)
    const boundaryStrokeColor = isDarkBasemapActive ? '#cbd5e1' : '#334155'
    // 将行政边界拆分为「底层浅填充 Polygon（zIndex=10，低于六边形避免拦截点击/悬停）」
    // +「顶层纯描边 Polyline（zIndex=40，无内部填充不遮挡六边形交互）」，兼顾边界清晰度与六边形可点击性
    boundaryPolygons = []
    for (const polyRings of polygonPaths) {
      boundaryPolygons.push(new AMapRef.Polygon({
        path: polyRings,
        fillColor: '#64748b',
        fillOpacity: 0.025,
        strokeColor: boundaryStrokeColor,
        strokeWeight: 0,
        strokeOpacity: 0,
        zIndex: 10,
        bubble: true,
        visible: boundaryVisible.value,
      }))
      for (const ring of polyRings) {
        if (!Array.isArray(ring) || ring.length < 2) continue
        boundaryPolygons.push(new AMapRef.Polyline({
          path: ring,
          strokeColor: boundaryStrokeColor,
          strokeWeight: 2.5,
          strokeOpacity: 0.95,
          lineJoin: 'round',
          zIndex: 40,
          bubble: true,
          visible: boundaryVisible.value,
        }))
      }
    }

    if (boundaryPolygons.length > 0) {
      map.add(boundaryPolygons)
    }

    boundaryBoundsGcj02 = computeGeoJSONBounds(displayGcj02GeoJSON)
    if (boundaryBoundsGcj02 && !activeGridOrigin.value && !locating.value && !userLocationWgs84.value) {
      fitDistrictBounds({ immediate: false })
    }

    boundaryLoaded.value = true
    rebuildHexGrid()
    if (props.selectedGrid?.gridId) {
      updateSingleHexVisual(props.selectedGrid.gridId)
    }
  } catch (error) {
    if (error?.name === 'AbortError') return
    boundaryError.value = error?.message || '读取魏都区边界 GeoJSON 失败'
  } finally {
    if (!controller.signal.aborted) {
      boundaryLoading.value = false
    }
  }
}

// 按需懒创建单个 POI 分类的 OverlayGroup（首屏 POI 隐藏时零覆盖物开销）
function ensurePoiCategoryGroup(categoryId) {
  if (!map || !AMapRef) return null
  if (poiOverlayGroupsByCategory.has(categoryId)) {
    return poiOverlayGroupsByCategory.get(categoryId)
  }
  const features = poiGcj02FeaturesByCategory.get(categoryId) || []
  const color = POI_COLOR_BY_CATEGORY[categoryId] || '#64748b'
  const markers = []
  for (const feature of features) {
    const coords = feature?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    markers.push(new AMapRef.CircleMarker({
      center: [coords[0], coords[1]],
      radius: 4,
      fillColor: color,
      fillOpacity: 0.9,
      strokeColor: '#ffffff',
      strokeWeight: 1,
      zIndex: 50,
      bubble: true,
    }))
  }
  const group = new AMapRef.OverlayGroup(markers)
  map.add(group)
  group.hide()
  poiOverlayGroupsByCategory.set(categoryId, group)
  return group
}

function syncPoiLayerVisibility() {
  for (const cat of POI_CATEGORIES) {
    const shouldShow = poiVisible.value && enabledPoiCategories.value.includes(cat.id)
    if (shouldShow) {
      const group = ensurePoiCategoryGroup(cat.id)
      group?.show()
    } else if (poiOverlayGroupsByCategory.has(cat.id)) {
      poiOverlayGroupsByCategory.get(cat.id)?.hide()
    }
  }
}

function togglePoiVisibility() {
  const nextVisible = !poiVisible.value
  poiVisible.value = nextVisible
  if (nextVisible && enabledPoiCategories.value.length === 0) {
    enabledPoiCategories.value = POI_CATEGORIES.map(cat => cat.id)
  }
  syncPoiLayerVisibility()
}

function togglePoiCategory(categoryId) {
  const exists = enabledPoiCategories.value.includes(categoryId)
  enabledPoiCategories.value = exists
    ? enabledPoiCategories.value.filter(id => id !== categoryId)
    : [...enabledPoiCategories.value, categoryId]

  if (enabledPoiCategories.value.length > 0 && !poiVisible.value) {
    poiVisible.value = true
  } else if (enabledPoiCategories.value.length === 0 && poiVisible.value) {
    poiVisible.value = false
  }
  syncPoiLayerVisibility()
}

function clearPoiOverlays() {
  if (map) {
    for (const group of poiOverlayGroupsByCategory.values()) {
      map.remove(group)
    }
  }
  poiOverlayGroupsByCategory.clear()
  poiGcj02FeaturesByCategory.clear()
}

async function loadWeiduPois() {
  if (!map || !AMapRef) return

  poiAbortController?.abort()
  const controller = new AbortController()
  poiAbortController = controller

  poiLoading.value = true
  poiError.value = ''

  try {
    const rawWgs84Pois = await fetchWeiduPois({ signal: controller.signal })
    if (controller.signal.aborted || !map || !AMapRef) return

    rawPoisWgs84.value = rawWgs84Pois
    const stats = countPoiCategories(rawWgs84Pois)
    poiCounts.value = stats.counts
    poiTotalCount.value = stats.total

    clearPoiOverlays()
    const displayGcj02Pois = toMapGeoJSON(rawWgs84Pois, 'street')
    for (const feature of displayGcj02Pois.features) {
      const cat = feature?.properties?.category
      if (!cat) continue
      if (!poiGcj02FeaturesByCategory.has(cat)) {
        poiGcj02FeaturesByCategory.set(cat, [])
      }
      poiGcj02FeaturesByCategory.get(cat).push(feature)
    }

    poiLoaded.value = true
    syncPoiLayerVisibility()
  } catch (error) {
    if (error?.name === 'AbortError') return
    poiError.value = error?.message || '读取 POI 点位 GeoJSON 失败'
  } finally {
    if (!controller.signal.aborted) {
      poiLoading.value = false
    }
  }
}

function syncSelectedServiceHalo(station) {
  if (!map || !AMapRef) return
  if (selectedServiceHaloMarker) {
    map.remove(selectedServiceHaloMarker)
    selectedServiceHaloMarker = null
  }
  if (!isMonitoringTab.value || !station) return
  const gcj02 = toMapCoordinate([station.lng, station.lat], 'street')
  selectedServiceHaloMarker = new AMapRef.CircleMarker({
    center: gcj02,
    radius: 12,
    fillColor: station.statusColor,
    fillOpacity: 0.22,
    strokeColor: station.statusColor,
    strokeWeight: 2,
    strokeOpacity: 0.95,
    zIndex: 65,
    visible: stationsVisible.value,
    bubble: true,
  })
  map.add(selectedServiceHaloMarker)
}

function syncStationMarkerStyles() {
  const monitoring = isMonitoringTab.value
  const sites = isSitesTab.value
  const sitesHasBuffer = Boolean(props.siteSelectionContext?.hasSavedRange)
  const visibleStatusKeys = visibleServiceStatusKeys.value
  // 暗夜黑模式仿照 Atlas 新西兰暗黑图谱，将充电站点切换为高辨识度红偏紫色（#d91b6b）
  const dark = Boolean(props.darkTheme)
  const primaryStationFill = dark ? '#d91b6b' : '#2563eb'
  const primaryStationStroke = dark ? '#fce7f3' : '#ffffff'

  for (const item of stationMarkerItems) {
    if (sites) {
      const status = classifyServiceStation(item.feature)
      if (!sitesHasBuffer && status.key === 'available') {
        item.marker.setOptions({
          radius: dark ? 4.2 : 3.4,
          fillColor: primaryStationFill,
          fillOpacity: dark ? 0.92 : 0.68,
          strokeColor: primaryStationStroke,
          strokeWeight: 1.1,
          zIndex: 44,
          cursor: 'crosshair',
          bubble: true,
        })
        item.marker.show()
      } else {
        item.marker.hide()
      }
      continue
    }
    if (monitoring) {
      const status = classifyServiceStation(item.feature)
      const isHighlightedSingle = serviceActiveMode.value === 'partition'
        && voronoiMode.value === 'single'
        && activeSingleVoronoiStationId.value === item.stationId
      const markerFill = dark && status.key === 'available' ? primaryStationFill : status.color
      item.marker.setOptions({
        radius: isHighlightedSingle ? 7.5 : (status.key === 'available' ? 6 : 5.5),
        fillColor: markerFill,
        fillOpacity: 0.95,
        strokeColor: isHighlightedSingle ? (dark ? '#10e8a0' : '#0f172a') : primaryStationStroke,
        strokeWeight: isHighlightedSingle ? 2.2 : 1.7,
        zIndex: isHighlightedSingle ? 64 : (status.key === 'unavailable' ? 62 : 60),
        cursor: 'pointer',
        bubble: Boolean(props.activeMeasureTool),
      })
      const shouldShow = stationsVisible.value && isServiceStationMarkerVisible(item.stationId, status.key, {
        visibleStatusKeys,
        hiddenStationIds: [],
      })
      if (shouldShow) item.marker.show()
      else item.marker.hide()
    } else {
      item.marker.setOptions({
        radius: dark ? 6 : 5.5,
        fillColor: primaryStationFill,
        fillOpacity: 0.96,
        strokeColor: primaryStationStroke,
        strokeWeight: 1.6,
        zIndex: 60,
        cursor: 'default',
        bubble: true,
      })
      if (stationsVisible.value) item.marker.show()
      else item.marker.hide()
    }
  }
  if (!monitoring) {
    syncSelectedServiceHalo(null)
  } else if (selectedServiceStation.value) {
    syncSelectedServiceHalo(selectedServiceStation.value)
  }
}

function handleStationMarkerClick(stationId) {
  if (props.activeMeasureTool) return
  if (!isMonitoringTab.value || !stationId) return
  lastStationClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
  selectedServiceStationId.value = stationId
  const metrics = extractStationVoronoiMetrics(serviceVoronoiPayload.value, stationId)
  if (metrics?.hasVoronoiRegion || metrics?.hasServiceArea) {
    activeSingleVoronoiId.value = stationId
  }
  const matched = serviceStationSummary.value.stations.find(item => item.id === stationId) || null
  syncSelectedServiceHalo(matched)
}

function clearSelectedServiceStation() {
  selectedServiceStationId.value = ''
  syncSelectedServiceHalo(null)
}

function focusServiceStation(station) {
  if (!station) return
  selectedServiceStationId.value = station.id
  syncSelectedServiceHalo(station)
  focusStation(station)
}

function clearRoadOverlays() {
  if (map && roadOverlayGroup) {
    map.remove(roadOverlayGroup)
  }
  roadOverlayGroup = null
  roadPolylineItems = []
}

function syncRoadNetworkStyles() {
  if (!roadOverlayGroup) return
  const showInMonitoring = isMonitoringTab.value && serviceActiveMode.value !== 'partition'
  const showInSites = isSitesTab.value && siteShowRoads.value
  if (!showInMonitoring && !showInSites) {
    roadOverlayGroup.hide()
    return
  }
  roadOverlayGroup.show()
  const isTravelMode = showInSites || serviceActiveMode.value === 'travel_time'
  const selectedId = selectedRoadOsmId.value

  for (const item of roadPolylineItems) {
    const view = extractRoadFeatureScenarioView(item.feature, props.dayType, props.timePeriod)
    if (!view) continue
    const isSelected = selectedId && view.osmId === selectedId
    item.polyline.setOptions({
      strokeColor: isSelected ? '#0f172a' : view.statusColor,
      strokeWeight: isSelected ? view.strokeWeight + 2.4 : (isTravelMode ? view.strokeWeight + 0.8 : view.strokeWeight),
      strokeOpacity: isSelected ? 0.98 : (isTravelMode ? Math.min(0.96, view.strokeOpacity + 0.1) : view.strokeOpacity * 0.84),
      zIndex: isSelected ? 48 : (view.statusKey === 'congested' || view.statusKey === 'severe' ? 38 : 30),
    })
  }
}

function clearSingleVoronoiOverlays() {
  if (map && singleVoronoiOverlayGroup) {
    map.remove(singleVoronoiOverlayGroup)
  }
  singleVoronoiOverlayGroup = null
}

function clearVoronoiOverlays() {
  if (map && voronoiOverlayGroup) {
    map.remove(voronoiOverlayGroup)
  }
  voronoiOverlayGroup = null
  clearSingleVoronoiOverlays()
}

function buildAmapPolygonsFromFeature(feature, options, onClick) {
  const gcjFeature = toMapGeoJSON(feature, 'street')
  const paths = extractGeoJSONPolygonPaths(gcjFeature)
  const list = []
  for (const ringPath of paths) {
    const poly = new AMapRef.Polygon({
      path: ringPath,
      ...options,
    })
    if (typeof onClick === 'function') {
      poly.on('click', onClick)
    }
    list.push(poly)
  }
  return list
}

// 全区泰森多边形制图级柔和多色板（彻底避开充电站主蓝 #2563eb，保证相邻服务区与蓝色点位清晰分层）
const VORONOI_PASTEL_PALETTE = [
  '#ddd6fe', // 柔紫罗兰
  '#a7f3d0', // 柔薄荷绿
  '#fde68a', // 柔暖杏黄
  '#fbcfe8', // 柔樱花粉
  '#bbf7d0', // 柔鼠尾草
  '#fed7aa', // 柔蜜桃橙
  '#e9d5ff', // 柔丁香紫
  '#d9f99d', // 柔青柠绿
]

function pickVoronoiPastelFill(stationId, index) {
  let hash = index * 7 + 3
  const text = String(stationId || '')
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0
  }
  return VORONOI_PASTEL_PALETTE[hash % VORONOI_PASTEL_PALETTE.length]
}

// 单独绘制当前选中充电站的 10 分钟泰森多边形（采用柔和紫罗兰服务面 + 靛紫描边，与中心蓝色站点形成高分离度）
function syncSingleVoronoiPolygons() {
  clearSingleVoronoiOverlays()
  if (!map || !AMapRef || !isMonitoringTab.value || serviceActiveMode.value !== 'partition') return
  if (voronoiMode.value !== 'single') return
  const payload = serviceVoronoiPayload.value
  const sid = activeSingleVoronoiStationId.value
  if (!payload || !sid) return

  const vorFeat = payload.voronoi?.features?.find(f => String(f?.properties?.stationId) === sid) || null
  const areaFeat = payload.stationServiceAreas?.features?.find(f => String(f?.properties?.stationId) === sid) || null
  const targetFeat = vorFeat || areaFeat
  if (!targetFeat) return

  const overlays = buildAmapPolygonsFromFeature(
    targetFeat,
    {
      fillColor: '#ddd6fe',
      fillOpacity: 0.46,
      strokeColor: '#7c3aed',
      strokeWeight: 2.2,
      strokeOpacity: 0.94,
      strokeStyle: vorFeat ? 'solid' : 'dashed',
      lineJoin: 'round',
      zIndex: 24,
      cursor: 'pointer',
      bubble: false,
    },
    () => {
      if (!isMonitoringTab.value || !sid) return
      handleStationMarkerClick(sid)
    },
  )

  if (overlays.length > 0) {
    singleVoronoiOverlayGroup = new AMapRef.OverlayGroup(overlays)
    map.add(singleVoronoiOverlayGroup)
  }
}

function syncVoronoiVisibility() {
  const showMonitoringPartition = isMonitoringTab.value && serviceActiveMode.value === 'partition'
  const showSiteVoronoi = isSitesTab.value && siteShowServiceVoronoi.value
  if (voronoiOverlayGroup) {
    if ((showMonitoringPartition && voronoiMode.value === 'voronoi') || showSiteVoronoi) {
      voronoiOverlayGroup.show()
    } else {
      voronoiOverlayGroup.hide()
    }
  }
  syncSingleVoronoiPolygons()
  syncStationMarkerStyles()
}

function rebuildVoronoiPolygonsIfReady() {
  if (!map || !AMapRef || !serviceVoronoiPayload.value) return
  clearVoronoiOverlays()
  const payload = serviceVoronoiPayload.value

  // 10 分钟平滑路网泰森分区（8 色制图粉彩多色半透明面 + 干脆石板灰细边界，与蓝色充电站点位清晰分层）
  const voronoiPolys = []
  const voronoiFeatures = payload.voronoi?.features || []
  for (let idx = 0; idx < voronoiFeatures.length; idx += 1) {
    const feat = voronoiFeatures[idx]
    const sid = String(feat?.properties?.stationId || '')
    const fillColor = pickVoronoiPastelFill(sid, idx)
    const polys = buildAmapPolygonsFromFeature(
      feat,
      {
        fillColor,
        fillOpacity: 0.48,
        strokeColor: '#475569',
        strokeWeight: 1.25,
        strokeOpacity: 0.78,
        lineJoin: 'round',
        zIndex: 18,
        cursor: 'pointer',
        bubble: false,
      },
      () => {
        if (!isMonitoringTab.value || !sid) return
        handleStationMarkerClick(sid)
      },
    )
    for (const poly of polys) {
      poly.on('mouseover', () => {
        poly.setOptions({ fillOpacity: 0.68, strokeWeight: 1.9, strokeColor: '#0f172a' })
      })
      poly.on('mouseout', () => {
        poly.setOptions({ fillOpacity: 0.48, strokeWeight: 1.25, strokeColor: '#475569' })
      })
    }
    voronoiPolys.push(...polys)
  }
  voronoiOverlayGroup = new AMapRef.OverlayGroup(voronoiPolys)
  map.add(voronoiOverlayGroup)

  if (!activeSingleVoronoiId.value) {
    activeSingleVoronoiId.value = pickDefaultSingleVoronoiStationId(payload)
  }

  syncVoronoiVisibility()
}

async function loadServiceVoronoiData({ force = false } = {}) {
  const scenarioKey = buildRoadScenarioKey(props.dayType, props.timePeriod)
  // 切到已缓存的情景时也要取消旧请求，避免迟到的面积与图层覆盖当前选择。
  voronoiAbortController?.abort()
  voronoiAbortController = null
  if (force) {
    voronoiCacheByScenario.delete(scenarioKey)
  }

  const cached = voronoiCacheByScenario.get(scenarioKey)
  if (cached) {
    serviceVoronoiPayload.value = cached
    rebuildVoronoiPolygonsIfReady()
    return
  }

  serviceVoronoiPayload.value = null
  clearVoronoiOverlays()
  const controller = new AbortController()
  voronoiAbortController = controller

  try {
    const payload = await fetchServiceVoronoi(scenarioKey, { signal: controller.signal })
    if (controller.signal.aborted || isUnmounted) return
    voronoiCacheByScenario.set(scenarioKey, payload)
    serviceVoronoiPayload.value = payload
    rebuildVoronoiPolygonsIfReady()
  } catch (error) {
    if (controller.signal.aborted || error?.name === 'AbortError') return
    console.warn('[ChargeLink] 加载 10 分钟路网泰森分区失败：', error?.message)
  } finally {
    if (voronoiAbortController === controller) voronoiAbortController = null
  }
}

function toggleServiceStatusVisibility(statusKey) {
  if (!statusKey) return
  if (visibleServiceStatusKeys.value.includes(statusKey)) {
    visibleServiceStatusKeys.value = visibleServiceStatusKeys.value.filter(k => k !== statusKey)
  } else {
    visibleServiceStatusKeys.value = [...visibleServiceStatusKeys.value, statusKey]
  }
  syncStationMarkerStyles()
}

function rebuildRoadPolylinesIfReady() {
  if (!map || !AMapRef || !rawRoadSpeedsWgs84.value) return
  clearRoadOverlays()
  const roadGeo = rawRoadSpeedsWgs84.value
  const displayGcj02Roads = toMapGeoJSON(roadGeo, 'street')
  const polylines = []
  for (let i = 0; i < displayGcj02Roads.features.length; i += 1) {
    const displayFeat = displayGcj02Roads.features[i]
    const rawFeat = roadGeo.features[i] || displayFeat
    const coords = displayFeat?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue

    const osmId = String(rawFeat?.properties?.osmId || '')
    const view = extractRoadFeatureScenarioView(rawFeat, props.dayType, props.timePeriod)
    const polyline = new AMapRef.Polyline({
      path: coords,
      strokeColor: view?.statusColor || '#10b981',
      strokeWeight: view?.strokeWeight || 2,
      strokeOpacity: view?.strokeOpacity || 0.72,
      lineJoin: 'round',
      lineCap: 'round',
      zIndex: 30,
      cursor: 'pointer',
      bubble: false,
    })

    polyline.on('click', () => {
      if (!isMonitoringTab.value || !osmId) return
      selectedRoadOsmId.value = selectedRoadOsmId.value === osmId ? '' : osmId
      syncRoadNetworkStyles()
    })

    roadPolylineItems.push({ polyline, osmId, feature: rawFeat })
    polylines.push(polyline)
  }

  roadOverlayGroup = new AMapRef.OverlayGroup(polylines)
  map.add(roadOverlayGroup)
  syncRoadNetworkStyles()
}

async function loadServiceRoadData({ force = false } = {}) {
  if (!force && rawRoadSpeedsWgs84.value && stationRoadAnnotations.value) {
    if (!roadOverlayGroup && map && AMapRef) {
      rebuildRoadPolylinesIfReady()
    } else {
      syncRoadNetworkStyles()
    }
    return
  }

  roadAbortController?.abort()
  const controller = new AbortController()
  roadAbortController = controller

  try {
    const [roadGeo, annotations] = await Promise.all([
      fetchWeiduRoadSpeeds({ signal: controller.signal }),
      fetchStationRoadAnnotations({ signal: controller.signal }),
    ])
    if (controller.signal.aborted || isUnmounted) return

    rawRoadSpeedsWgs84.value = roadGeo
    stationRoadAnnotations.value = annotations
    rebuildRoadPolylinesIfReady()
  } catch (error) {
    if (error?.name === 'AbortError') return
    console.warn('[ChargeLink] 加载路网速度与服务能力标注失败：', error?.message)
  }
}

function closeSelectedRoad() {
  selectedRoadOsmId.value = ''
  syncRoadNetworkStyles()
}

function focusRoad(roadSummary) {
  const coords = roadSummary?.centerWgs84
  if (roadSummary?.name && rawRoadSpeedsWgs84.value) {
    const matched = rawRoadSpeedsWgs84.value.features?.find(
      f => f?.properties?.name === roadSummary.name,
    )
    if (matched?.properties?.osmId) {
      selectedRoadOsmId.value = String(matched.properties.osmId)
      syncRoadNetworkStyles()
    }
  }
  if (!Array.isArray(coords) || coords.length < 2) return
  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({ lng: coords[0], lat: coords[1], zoom: 16.0, pitch: 58 })
  }
  if (!map) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15),
    toMapCoordinate(coords, 'street'),
    false,
    550,
  )
}

watch(
  [() => props.dayType, () => props.timePeriod],
  () => {
    syncRoadNetworkStyles()
    if (isMonitoringTab.value) {
      void loadServiceVoronoiData()
    }
  },
)

watch(serviceActiveMode, () => {
  syncRoadNetworkStyles()
  syncVoronoiVisibility()
})

watch(
  [voronoiMode, selectedServiceStationId, activeSingleVoronoiId],
  () => {
    syncVoronoiVisibility()
  },
)

watch(visibleServiceStatusKeys, () => {
  syncStationMarkerStyles()
})

// ==================== 新增选址（activeTab === 'sites'）高德地图图层管理 ====================
let siteInactivePolygons = []
let siteInactiveZoneLabels = []
let siteZonePolygons = []
let siteGridLabels = []
let siteCandidateMarkers = []
let siteRefStationMarkers = []
let siteBuildableOverlays = []
let siteReliefOverlays = []
let siteReliefHoverMarker = null
let lastFittedSiteZoneId = ''
let lastFittedCustomId = ''
let savedSiteBasemapState = null

function toggleSiteRoads() {
  siteShowRoads.value = !siteShowRoads.value
  if (siteShowRoads.value && !rawRoadSpeedsWgs84.value) {
    void loadServiceRoadData()
  }
  syncRoadNetworkStyles()
}

function toggleSiteDemandHex() {
  siteShowDemandHex.value = !siteShowDemandHex.value
  for (const polygon of hexPolygonsById.values()) {
    if (siteShowDemandHex.value) polygon.show()
    else polygon.hide()
  }
}

function toggleSiteServiceVoronoi() {
  siteShowServiceVoronoi.value = !siteShowServiceVoronoi.value
  if (siteShowServiceVoronoi.value && !serviceVoronoiPayload.value) {
    void loadServiceVoronoiData()
  }
  syncVoronoiVisibility()
}

function syncSubstationsVisibility() {
  if (!substationOverlayGroup) return
  const shouldShow = isSitesTab.value && siteShowSubstations.value
  if (shouldShow) substationOverlayGroup.show()
  else substationOverlayGroup.hide()
}

async function loadWeiduSubstations() {
  if (substationsLoaded || !map || !AMapRef) return
  substationsAbortController?.abort()
  const controller = new AbortController()
  substationsAbortController = controller

  try {
    const [pointsGeo, polygonsGeo] = await Promise.all([
      fetchWeiduSubstations({ shape: 'points', signal: controller.signal }),
      fetchWeiduSubstations({ shape: 'polygons', signal: controller.signal }),
    ])
    if (isUnmounted || !map || !AMapRef) return

    if (substationOverlayGroup) {
      map.remove(substationOverlayGroup)
      substationOverlayGroup = null
    }
    substationMarkers.length = 0
    substationPointsWgs84 = (pointsGeo?.features || [])
      .map(f => f?.geometry?.coordinates)
      .filter(c => Array.isArray(c) && c.length >= 2)

    const gcjPolys = toMapGeoJSON(polygonsGeo)
    const gcjPoints = toMapGeoJSON(pointsGeo)
    const overlays = []

    // 1. 变电站站区轮廓面
    for (const feat of gcjPolys.features || []) {
      const ring = feat?.geometry?.coordinates?.[0]
      if (!Array.isArray(ring) || ring.length < 3) continue
      const kv = feat?.properties?.voltage_kv_max
      const strokeColor = kv >= 220 ? '#9333ea' : (kv >= 110 ? '#d97706' : '#0284c7')
      const poly = new AMapRef.Polygon({
        path: ring,
        fillColor: strokeColor,
        fillOpacity: 0.16,
        strokeColor,
        strokeWeight: 1.4,
        strokeOpacity: 0.78,
        zIndex: 28,
        bubble: true,
      })
      overlays.push(poly)
    }

    // 2. 变电站电力节点标志（电压分级徽标 + 悬停信息提示）
    for (const feat of gcjPoints.features || []) {
      const coords = feat?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      const p = feat.properties || {}
      const kv = p.voltage_kv_max
      const kvLabel = kv ? `${kv}kV` : '变电站'
      const badgeColor = kv >= 220 ? '#9333ea' : (kv >= 110 ? '#d97706' : '#0284c7')
      const title = p.name || (p.nearest_roads_hint ? `${kvLabel}（${p.nearest_roads_hint.split('、')[0]}）` : kvLabel)
      const areaText = p.area_m2 ? ` · 约 ${Math.round(p.area_m2)}㎡` : ''
      const scopeText = p.inside_weidu ? '魏都区内' : `距边界 ${p.dist_to_weidu_m ?? '—'}m`

      const el = document.createElement('div')
      el.className = 'amap-substation-pin'
      el.title = `${title} · ${kvLabel} · ${scopeText}${areaText}`
      el.innerHTML = `<span class="sub-pin-diamond" style="background:${badgeColor};" aria-hidden="true">⚡</span>`

      const marker = new AMapRef.Marker({
        position: coords,
        content: el,
        offset: new AMapRef.Pixel(-9, -9),
        zIndex: 48,
        bubble: true,
      })
      substationMarkers.push(marker)
      overlays.push(marker)
    }

    if (overlays.length > 0) {
      substationOverlayGroup = new AMapRef.OverlayGroup(overlays)
      map.add(substationOverlayGroup)
      syncSubstationsVisibility()
    }
    substationsLoaded = true
  } catch (error) {
    if (error?.name !== 'AbortError') {
      // 变电站为参考图层，静默降级不阻断主选址
      console.warn('加载魏都区变电站数据失败：', error)
    }
  }
}

function toggleSiteSubstations() {
  siteShowSubstations.value = !siteShowSubstations.value
  if (siteShowSubstations.value && !substationsLoaded) {
    void loadWeiduSubstations()
  }
  syncSubstationsVisibility()
}

// 飞至距离指定坐标最近的真实变电站（如变电站图层未开则自动开启）
async function focusNearestSubstation(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return
  if (!siteShowSubstations.value) {
    siteShowSubstations.value = true
  }
  if (!substationsLoaded) {
    await loadWeiduSubstations()
  }
  syncSubstationsVisibility()
  if (substationPointsWgs84.length === 0) {
    focusSiteLocation(coordinates, { zoom: 16.0 })
    return
  }
  const [lng0, lat0] = coordinates
  let best = substationPointsWgs84[0]
  let bestDist = Infinity
  for (const pt of substationPointsWgs84) {
    const d = (pt[0] - lng0) ** 2 + (pt[1] - lat0) ** 2
    if (d < bestDist) {
      bestDist = d
      best = pt
    }
  }
  focusSiteLocation(best, { zoom: 16.0 })
}

function getSiteLayerState() {
  return {
    showDemandHex: siteShowDemandHex.value,
    showServiceVoronoi: siteShowServiceVoronoi.value,
    showRoads: siteShowRoads.value,
    showSubstations: siteShowSubstations.value,
    stationsVisible: stationsVisible.value,
    poiVisible: poiVisible.value,
    enabledPoiCategories: [...enabledPoiCategories.value],
  }
}

function clearSiteSelectionOverlays() {
  if (map) {
    if (siteInactivePolygons.length) map.remove(siteInactivePolygons)
    if (siteInactiveZoneLabels.length) map.remove(siteInactiveZoneLabels)
    if (siteZonePolygons.length) map.remove(siteZonePolygons)
    if (siteGridLabels.length) map.remove(siteGridLabels)
    if (siteCandidateMarkers.length) map.remove(siteCandidateMarkers)
    if (siteRefStationMarkers.length) map.remove(siteRefStationMarkers)
    if (siteBuildableOverlays.length) map.remove(siteBuildableOverlays)
    if (siteReliefOverlays.length) map.remove(siteReliefOverlays)
    if (siteReliefHoverMarker) map.remove(siteReliefHoverMarker)
  }
  siteInactivePolygons = []
  siteInactiveZoneLabels = []
  siteZonePolygons = []
  siteGridLabels = []
  siteCandidateMarkers = []
  siteRefStationMarkers = []
  siteBuildableOverlays = []
  siteReliefOverlays = []
  siteReliefHoverMarker = null
}

const siteHexFeaturesById = computed(() => {
  const byId = new Map()
  for (const feat of siteGrid.value?.features || []) {
    const gid = feat?.properties?.gridId
    if (gid) byId.set(String(gid), feat)
  }
  return byId
})

function buildSiteHexLabelHtml(gridId, state, mode, compactMode = false) {
  if (!state) return ''
  let subText = ''
  let toneClass = 'is-existing'
  if (mode === 'remaining_gap') {
    if (state.status === 'uncovered') {
      subText = state.baselineMinutes !== null ? `${state.baselineMinutes.toFixed(1)}分` : '缺口'
      toneClass = 'is-uncovered'
    } else {
      return ''
    }
  } else if (state.status === 'newly_covered') {
    subText = '新增覆盖'
    toneClass = 'is-newly'
  } else if (state.status === 'uncovered') {
    subText = state.baselineMinutes !== null ? `${state.baselineMinutes.toFixed(1)}分` : '未覆盖'
    toneClass = 'is-uncovered'
  } else {
    if (compactMode) return ''
    subText = state.effectiveMinutes !== null ? `${state.effectiveMinutes.toFixed(1)}分` : '已覆盖'
    toneClass = 'is-existing'
  }
  return `<div class="site-hex-label ${toneClass}"><strong>${gridId}</strong><span>${subText}</span></div>`
}

const SITE_GAP_PALETTE = {
  critical_blank: { fill: '#fb923c', fillOpacity: 0.44, stroke: '#ea580c', strokeWidth: 1.2 },
  underserved: { fill: '#fbbf24', fillOpacity: 0.3, stroke: '#d97706', strokeWidth: 1.0 },
  low_demand_blank: { fill: '#cbd5e1', fillOpacity: 0.24, stroke: '#94a3b8', strokeWidth: 0.8 },
  served: { fill: '#e2e8f0', fillOpacity: 0.08, stroke: '#cbd5e1', strokeWidth: 0.55 },
  dimmed: { fill: '#f1f5f9', fillOpacity: 0.04, stroke: '#cbd5e1', strokeWidth: 0.45 },
}

function syncSiteSelectionOverlays({ fitView = false } = {}) {
  clearSiteSelectionOverlays()
  if (!map || !AMapRef || !isSitesTab.value) return

  const ctx = props.siteSelectionContext
  const zone = ctx?.zone
  const activePlan = ctx?.activePlan
  const gapAnalysis = ctx?.gapAnalysis || null
  if (!zone) return

  const hexById = siteHexFeaturesById.value
  if (hexById.size === 0) return

  const gridStates = activePlan?.evaluation?.gridStates || {}
  const gridGapById = gapAnalysis?.gridGapById || {}
  const mode = siteDisplayedMode.value
  const gapTierFilter = ctx.activeGapTierFilter || 'all'
  const contourViewMode = ctx.contourViewMode || 'vector'
  const isRealView = contourViewMode === 'satellite' || contourViewMode === 'terrain3d'
  const hasBuffer = Boolean(ctx.hasSavedRange)
  const hasDistrictBuildable = mode === 'blank_spots' && Boolean(ctx.districtBuildable?.buildableGeometry)
  const bufferKey = ctx.bufferFitKey || ''

  // 1. 全魏都区 182 格连续空间：不按片区切分；激活 Atlas 缓冲区或全区可建空间时柔化退居背景，突出可建蓝区
  const allGridIds = zone.gridIds || []
  const hideHex = hasBuffer && isRealView
  for (const gid of hideHex ? [] : allGridIds) {
    const feat = hexById.get(gid)
    if (!feat) continue
    const gcjRing = toMapGeoJSON(feat, 'street')?.geometry?.coordinates?.[0]
    if (!Array.isArray(gcjRing) || gcjRing.length < 3) continue

    const state = gridStates[gid]
    const gapRec = gridGapById[gid]
    const gapTier = gapRec?.gapTier || 'served'
    let palette = SITE_GAP_PALETTE.served

    if (mode === 'coverage_gain') {
      if (state?.status === 'newly_covered') {
        palette = SITE_HEX_COLORS.newly_covered
      } else if (state?.status === 'uncovered') {
        palette = SITE_HEX_COLORS.uncovered
      } else {
        palette = SITE_HEX_COLORS.existing_covered
      }
    } else if (mode === 'blank_spots') {
      if (hasDistrictBuildable) {
        palette = { fill: '#e2e8f0', fillOpacity: 0.05, stroke: '#94a3b8', strokeWidth: 0.7 }
      } else if (gapTier === 'critical_blank') {
        palette = { fill: '#f97316', fillOpacity: 0.52, stroke: '#c2410c', strokeWidth: 1.35 }
      } else if (gapTier === 'underserved') {
        palette = { fill: '#fbbf24', fillOpacity: 0.36, stroke: '#b45309', strokeWidth: 1.1 }
      } else if (gapTier === 'low_demand_blank') {
        palette = { fill: '#cbd5e1', fillOpacity: 0.22, stroke: '#94a3b8', strokeWidth: 0.75 }
      } else {
        palette = SITE_GAP_PALETTE.dimmed
      }
    } else {
      palette = SITE_GAP_PALETTE[gapTier] || SITE_GAP_PALETTE.served
    }

    if (mode !== 'coverage_gain' && gapTierFilter !== 'all' && gapTier !== gapTierFilter) {
      palette = SITE_GAP_PALETTE.dimmed
    }

    const isFocusedSpot = !hasBuffer && ctx.activeBlankSpotGridId && ctx.activeBlankSpotGridId === gid
    const effectiveFillOpacity = hasBuffer
      ? Math.min(palette.fillOpacity, mode === 'coverage_gain' ? 0.22 : 0.05)
      : palette.fillOpacity
    const effectiveStrokeOpacity = hasBuffer || hasDistrictBuildable ? 0.24 : 0.88

    const polygon = new AMapRef.Polygon({
      path: gcjRing,
      fillColor: palette.fill,
      fillOpacity: isFocusedSpot ? Math.min(0.62, palette.fillOpacity + 0.16) : effectiveFillOpacity,
      strokeColor: isFocusedSpot ? '#2563eb' : palette.stroke,
      strokeWeight: isFocusedSpot ? 2.4 : palette.strokeWidth,
      strokeOpacity: isFocusedSpot ? 0.96 : effectiveStrokeOpacity,
      zIndex: isFocusedSpot ? 40 : (gapTier === 'critical_blank' ? 37 : 35),
      cursor: 'crosshair',
      bubble: true,
    })
    siteZonePolygons.push(polygon)
  }

  // 2. 全区自动发现的空白地址热点标牌（G1, G2...）：未扫缓冲或处于缺口视图时清晰标出，点击即刻发起缓冲区扫描
  const blankSpots = Array.isArray(gapAnalysis?.blankSpots) ? gapAnalysis.blankSpots : []
  const showBlankPins = !hasBuffer && mode !== 'coverage_gain'
  if (showBlankPins) {
    const visibleSpots = blankSpots
      .filter(s => gapTierFilter === 'all' || s.gapTier === gapTierFilter)
      .slice(0, mode === 'blank_spots' ? 10 : 6)
    for (const spot of visibleSpots) {
      if (!Array.isArray(spot.centerWgs84) || spot.centerWgs84.length < 2) continue
      const pos = toMapCoordinate(spot.centerWgs84, 'street')
      const isFocused = ctx.activeBlankSpotGridId === spot.gridId
      const classes = [
        'site-blank-pin',
        `is-${spot.gapTier}`,
        isFocused ? 'is-focused' : '',
      ].filter(Boolean).join(' ')
      const pin = new AMapRef.Marker({
        position: pos,
        content: `<div class="${classes}" title="${spot.title}：${spot.reason}（点击立即扫缓冲区）"><strong>${spot.code}</strong><span>${spot.gridId}</span></div>`,
        offset: new AMapRef.Pixel(-24, -12),
        zIndex: isFocused ? 68 : 60,
        cursor: 'pointer',
        bubble: false,
      })
      pin.on('click', () => {
        emit('scan-blank-spot', spot)
      })
      siteGridLabels.push(pin)
    }
  }

  // 3. 候选点标记（所有选址视图均展示，点击直接 flyTo 聚焦并打开右侧详情）
  const selectedIdsSet = new Set(activePlan?.selectedIds || [])
  for (const cand of ctx.candidates || []) {
    if (!Array.isArray(cand.coordinates) || cand.coordinates.length < 2) continue
    const isCustom = cand.sourceType === 'custom_map_pick'
    const isInPlan = selectedIdsSet.has(cand.id)
    const isFocused = cand.id === ctx.selectedCandidateId

    const ver = evaluateCandidateVerification(cand, ctx.checklistByCandidateId?.[cand.id])
    const isInfeasible = cand.feasible === false
    const isExcluded = !ver.eligible
    const isBest = Boolean(ctx.bestCandidateId && cand.id === ctx.bestCandidateId && !isExcluded)
    const pos = toMapCoordinate(cand.coordinates, 'street')

    if (isCustom && !isInfeasible) {
      // 仿 Atlas 风电选址：缓冲区中心仅留克制定位原点，不堆叠厚重文字标牌遮挡蓝区
      const centerDot = new AMapRef.CircleMarker({
        center: pos,
        radius: 4.5,
        fillColor: '#ffffff',
        fillOpacity: 1,
        strokeColor: '#4338ca',
        strokeWeight: 2,
        zIndex: 65,
        cursor: 'pointer',
        bubble: false,
      })
      centerDot.on('click', () => {
        focusSiteCandidate(cand)
        emit('select-site-candidate', cand.id)
      })
      siteCandidateMarkers.push(centerDot)
      continue
    }

    const classes = [
      'site-cand-pin-wrap',
      isFocused ? 'is-focused' : '',
      isInPlan ? 'is-in-plan' : '',
      isCustom ? 'is-custom' : '',
      isBest ? 'is-best' : '',
      isExcluded ? 'is-excluded' : '',
      isInfeasible ? 'is-infeasible' : '',
    ].filter(Boolean).join(' ')

    const cleanCode = String(cand.code || '').replace(/^S/i, '') || cand.code
    const circleText = isInfeasible ? '✕' : cleanCode

    const marker = new AMapRef.Marker({
      position: pos,
      content: `
        <div class="${classes}" title="${cand.name}（${cand.sourceLabel}）">
          <span class="site-cand-circle">${circleText}</span>
        </div>
      `,
      offset: new AMapRef.Pixel(-14, -14),
      zIndex: isFocused ? 76 : (isBest ? 72 : 66),
      cursor: 'pointer',
      bubble: false,
    })
    marker.on('click', () => {
      focusSiteCandidate(cand)
      emit('select-site-candidate', cand.id)
    })
    siteCandidateMarkers.push(marker)
  }

  // 3.5. 「可建空间」模式：在整个魏都区地图上直接绘出所有满足当前约束的可建区域（点击蓝区即发起局部 1km 精细踏勘）
  if (hasDistrictBuildable) {
    const gcjDistrictGeom = toMapGeoJSON(
      { type: 'Feature', properties: {}, geometry: ctx.districtBuildable.buildableGeometry },
      'street',
    )?.geometry
    const districtPolyGroups = gcjDistrictGeom?.type === 'MultiPolygon'
      ? gcjDistrictGeom.coordinates
      : (gcjDistrictGeom?.type === 'Polygon' ? [gcjDistrictGeom.coordinates] : [])

    const fillAlpha = hasBuffer ? 0.14 : 0.36
    const strokeAlpha = hasBuffer ? 0.35 : 0.88
    for (const rings of districtPolyGroups) {
      if (!Array.isArray(rings) || rings.length === 0) continue
      const districtPoly = new AMapRef.Polygon({
        path: rings,
        fillColor: '#60a5fa',
        fillOpacity: fillAlpha,
        strokeColor: '#2563eb',
        strokeWeight: hasBuffer ? 1.0 : 1.5,
        strokeOpacity: strokeAlpha,
        zIndex: hasBuffer ? 42 : 46,
        cursor: 'crosshair',
        bubble: true,
      })
      districtPoly.on('mouseover', () => {
        districtPoly.setOptions({
          fillColor: '#3b82f6',
          fillOpacity: Math.min(0.62, fillAlpha + 0.14),
          strokeColor: '#1d4ed8',
        })
      })
      districtPoly.on('mouseout', () => {
        districtPoly.setOptions({
          fillColor: '#60a5fa',
          fillOpacity: fillAlpha,
          strokeColor: '#2563eb',
        })
      })
      districtPoly.on('click', (event) => {
        const lng = event?.lnglat?.getLng?.() ?? event?.lnglat?.lng
        const lat = event?.lnglat?.getLat?.() ?? event?.lnglat?.lat
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          const [wgsLng, wgsLat] = fromMapCoordinate([lng, lat], 'street')
          emit('pick-site-point', { lng: wgsLng, lat: wgsLat })
        }
      })
      siteBuildableOverlays.push(districtPoly)
    }
  }

  // 4. 仿 Atlas 风电站选址缓冲区：暖橙实线圆环 + 淡杏橙半透明缓冲底面 + 矢车菊蓝光滑有机可建空地（点击蓝区自由落点，不自动固定站点）
  const activeBuffers = []
  if (ctx.bufferZone && Array.isArray(ctx.bufferZone.clickCoordinates)) {
    activeBuffers.push(ctx.bufferZone)
  } else {
    for (const c of ctx.candidates || []) {
      if (c.sourceType === 'custom_map_pick' && Array.isArray(c.clickCoordinates)) {
        activeBuffers.push(c)
      }
    }
  }
  let primarySearchCircle = null
  let primaryCustomFitKey = ''
  for (const buf of activeBuffers) {
    const clickGcj = toMapCoordinate(buf.clickCoordinates, 'street')
    const radiusM = buf.searchRadiusM || 1000

    const searchCircle = new AMapRef.Circle({
      center: clickGcj,
      radius: radiusM,
      fillColor: buf.feasible ? '#fb923c' : '#ef4444',
      fillOpacity: isRealView ? 0.08 : (buf.feasible ? 0.16 : 0.12),
      strokeColor: buf.feasible ? '#ea580c' : '#dc2626',
      strokeWeight: 1.9,
      strokeOpacity: 0.94,
      strokeStyle: 'solid',
      zIndex: 46,
      cursor: 'crosshair',
      bubble: true,
    })
    siteBuildableOverlays.push(searchCircle)
    if (!primarySearchCircle) {
      primarySearchCircle = searchCircle
      primaryCustomFitKey = bufferKey || `${buf.id || 'buf'}_${radiusM}`
    }

    let regionItems = Array.isArray(buf.contourRegions) ? buf.contourRegions : []
    if (regionItems.length === 0 && buf.buildableGeometry) {
      const polyGroups = buf.buildableGeometry.type === 'MultiPolygon'
        ? buf.buildableGeometry.coordinates
        : (buf.buildableGeometry.type === 'Polygon' ? [buf.buildableGeometry.coordinates] : [])
      regionItems = polyGroups.map((rings, idx) => ({
        regionId: `R${idx + 1}`,
        regionIndex: idx + 1,
        label: `可建空地 #${idx + 1}`,
        centerWgs84: buf.coordinates || buf.clickCoordinates,
        areaM2: null,
        areaWanM2: null,
        zoneCode: buf.zoneCode,
        gridId: buf.gridId,
        snappedRoadName: buf.snappedRoadName || null,
        roadDistM: buf.snapDistM ?? null,
        landUseContext: buf.landUseContext || null,
        estimatedLandPricePerM2: buf.estimatedLandPricePerM2 ?? null,
        stationConfig: buf.stationConfig || null,
        fitsStationArea: true,
        ringsWgs84: rings,
      }))
    }

    const activeRegionId = ctx.selectedContourRegion?.regionId || ''
    for (const region of regionItems) {
      const gcjRings = (region.ringsWgs84 || [])
        .map(ring => ring.map(pt => toMapCoordinate(pt, 'street')))
        .filter(r => r.length >= 3)
      if (gcjRings.length === 0) continue

      const isRegionSelected = Boolean(activeRegionId && activeRegionId === region.regionId)
      const baseFillOpacity = isRegionSelected ? 0.8 : (isRealView ? 0.44 : 0.64)
      const baseStrokeColor = isRegionSelected ? '#1d4ed8' : '#4338ca'
      const baseStrokeWeight = isRegionSelected ? 2.2 : 1.25

      const contourPoly = new AMapRef.Polygon({
        path: gcjRings,
        fillColor: isRegionSelected ? '#6366f1' : '#818cf8',
        fillOpacity: baseFillOpacity,
        strokeColor: baseStrokeColor,
        strokeWeight: baseStrokeWeight,
        strokeOpacity: 0.94,
        zIndex: isRegionSelected ? 56 : 52,
        cursor: 'crosshair',
        bubble: false,
      })

      contourPoly.on('mouseover', () => {
        contourPoly.setOptions({
          fillColor: '#6366f1',
          fillOpacity: Math.min(0.84, baseFillOpacity + 0.14),
          strokeColor: '#1d4ed8',
          strokeWeight: baseStrokeWeight + 0.6,
        })
      })
      contourPoly.on('mouseout', () => {
        contourPoly.setOptions({
          fillColor: isRegionSelected ? '#6366f1' : '#818cf8',
          fillOpacity: baseFillOpacity,
          strokeColor: baseStrokeColor,
          strokeWeight: baseStrokeWeight,
        })
      })
      contourPoly.on('click', (event) => {
        const lng = event?.lnglat?.getLng?.() ?? event?.lnglat?.lng
        const lat = event?.lnglat?.getLat?.() ?? event?.lnglat?.lat
        if (Number.isFinite(lng) && Number.isFinite(lat)) {
          const [wgsLng, wgsLat] = fromMapCoordinate([lng, lat], 'street')
          emit('place-site-in-buffer', { lng: wgsLng, lat: wgsLat, region })
        } else if (Array.isArray(region.centerWgs84) && region.centerWgs84.length >= 2) {
          emit('place-site-in-buffer', { lng: region.centerWgs84[0], lat: region.centerWgs84[1], region })
        }
      })
      siteBuildableOverlays.push(contourPoly)
    }
  }

  // 标注「获得减压的周边既有老站」：平时仅显示克制翠绿分流虚线与脉冲绿环（零文字杂乱），鼠标悬停老站时按需浮现名称与减压详情
  const relievedList = Array.isArray(ctx.relievedStations) ? ctx.relievedStations : []
  const reliefOrigin = Array.isArray(ctx.relievedSourceCoords) && ctx.relievedSourceCoords.length >= 2
    ? toMapCoordinate(ctx.relievedSourceCoords, 'street')
    : null
  const showReliefOnMap = Boolean((ctx.drawerOpen || mode === 'coverage_gain') && relievedList.length > 0 && reliefOrigin)

  function escapeTooltipText(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function showReliefTooltip(rel, targetGcj) {
    if (!map || !AMapRef) return
    if (siteReliefHoverMarker) {
      map.remove(siteReliefHoverMarker)
      siteReliefHoverMarker = null
    }
    const accent = rel.impactColor || '#059669'
    const tierLabel = rel.impactLabel || '分流减压'
    const queueLine = rel.queueDropMin > 0
      ? `排队 ${rel.beforeQueueMin} → ${rel.afterQueueMin} 分（省 ${rel.queueDropMin} 分）`
      : `排队 ${escapeTooltipText(rel.afterQueueLabel || '无需排队')}`
    const tooltipHtml = `<div style="transform:translate(-50%,calc(-100% - 14px));min-width:200px;max-width:260px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.95);backdrop-filter:blur(16px);border:1px solid ${accent}55;box-shadow:0 8px 22px rgba(15,23,42,0.14);font-family:var(--font-sans);pointer-events:none;font-variant-numeric:tabular-nums;"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;"><strong style="font-size:11.4px;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeTooltipText(rel.name)}</strong><span style="padding:1px 6px;border-radius:999px;background:${accent}1a;color:${accent};font-size:9.5px;font-weight:700;flex-shrink:0;">${escapeTooltipText(tierLabel)}</span></div><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.4px;color:#334155;margin-bottom:2px;"><span>负荷 ${rel.beforeLoadPct.toFixed(0)}% → <b style="color:#0f172a;">${rel.afterLoadPct.toFixed(0)}%</b> <b style="color:${accent};">(-${rel.loadDropPct.toFixed(0)}%)</b></span><span style="font-size:9.8px;color:#64748b;">${escapeTooltipText(rel.distanceText)}</span></div><div style="font-size:10px;color:${accent};font-weight:600;">${queueLine} · 共 ${rel.totalGuns} 枪</div></div>`

    siteReliefHoverMarker = new AMapRef.Marker({
      position: targetGcj,
      content: tooltipHtml,
      offset: new AMapRef.Pixel(0, 0),
      zIndex: 92,
      bubble: true,
    })
    map.add(siteReliefHoverMarker)
  }

  function hideReliefTooltip() {
    if (map && siteReliefHoverMarker) {
      map.remove(siteReliefHoverMarker)
      siteReliefHoverMarker = null
    }
  }

  if (showReliefOnMap) {
    for (const rel of relievedList) {
      if (!Array.isArray(rel?.coordinates) || rel.coordinates.length < 2) continue
      const targetGcj = toMapCoordinate(rel.coordinates, 'street')
      const style = rel.impactStyle || {
        strokeColor: '#059669',
        fillColor: '#10b981',
        strokeWeight: 2.2,
        strokeOpacity: 0.8,
        dashArray: [6, 5],
        ringRadius: 10,
        ringStrokeWeight: 2,
        ringFillOpacity: 0.22,
      }

      const offloadLine = new AMapRef.Polyline({
        path: [reliefOrigin, targetGcj],
        strokeColor: style.strokeColor,
        strokeWeight: style.strokeWeight,
        strokeOpacity: style.strokeOpacity,
        strokeStyle: 'dashed',
        strokeDasharray: style.dashArray,
        lineCap: 'round',
        zIndex: rel.impactTier === 'strong' ? 60 : (rel.impactTier === 'medium' ? 58 : 56),
        cursor: 'pointer',
        bubble: true,
      })
      siteReliefOverlays.push(offloadLine)

      const haloRing = new AMapRef.CircleMarker({
        center: targetGcj,
        radius: style.ringRadius,
        strokeColor: style.strokeColor,
        strokeWeight: style.ringStrokeWeight,
        strokeOpacity: 0.94,
        fillColor: style.fillColor,
        fillOpacity: style.ringFillOpacity,
        zIndex: rel.impactTier === 'strong' ? 68 : 66,
        cursor: 'pointer',
        bubble: false,
      })
      const handleEnter = () => {
        haloRing.setOptions({
          radius: style.ringRadius + 2.5,
          fillOpacity: Math.min(0.42, style.ringFillOpacity + 0.14),
          strokeWeight: style.ringStrokeWeight + 0.6,
        })
        offloadLine.setOptions({
          strokeWeight: style.strokeWeight + 1.0,
          strokeOpacity: 1,
        })
        showReliefTooltip(rel, targetGcj)
      }
      const handleLeave = () => {
        haloRing.setOptions({
          radius: style.ringRadius,
          fillOpacity: style.ringFillOpacity,
          strokeWeight: style.ringStrokeWeight,
        })
        offloadLine.setOptions({
          strokeWeight: style.strokeWeight,
          strokeOpacity: style.strokeOpacity,
        })
        hideReliefTooltip()
      }
      haloRing.on('mouseover', handleEnter)
      haloRing.on('mouseout', handleLeave)
      offloadLine.on('mouseover', handleEnter)
      offloadLine.on('mouseout', handleLeave)
      siteReliefOverlays.push(haloRing)
    }
  }

  if (siteZonePolygons.length) map.add(siteZonePolygons)
  if (siteBuildableOverlays.length) map.add(siteBuildableOverlays)
  if (siteReliefOverlays.length) map.add(siteReliefOverlays)
  if (siteGridLabels.length) map.add(siteGridLabels)
  if (siteCandidateMarkers.length) map.add(siteCandidateMarkers)

  if (!primaryCustomFitKey) {
    lastFittedCustomId = ''
  } else if (primaryCustomFitKey !== lastFittedCustomId) {
    lastFittedCustomId = primaryCustomFitKey
    // AMap 2.0 setFitView 避让顺序为 [上, 下, 左, 右]，让橙色缓冲圆与蓝区居中呈现于开阔视野
    map.setFitView([primarySearchCircle], false, [76, 96, 356, 408], 15.2)
    return
  }

  const shouldFit = fitView || lastFittedSiteZoneId !== 'weidu_all'
  if (shouldFit && siteZonePolygons.length) {
    lastFittedSiteZoneId = 'weidu_all'
    if (!activeGridOrigin.value) map.setFitView(siteZonePolygons, false, [60, 76, 344, 96], 13.0)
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

let siteCompareFocusMarker = null
let siteCompareFocusTimer = null

function clearSiteCompareFocusMarker() {
  if (siteCompareFocusTimer !== null) {
    window.clearTimeout(siteCompareFocusTimer)
    siteCompareFocusTimer = null
  }
  if (siteCompareFocusMarker && map) {
    map.remove(siteCompareFocusMarker)
  }
  siteCompareFocusMarker = null
}

function focusSiteCandidate(candidate) {
  if (!candidate?.coordinates) return
  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({
      lng: Number(candidate.coordinates[0]),
      lat: Number(candidate.coordinates[1]),
      zoom: 16.8,
      pitch: 60,
    })
  }
  if (!map) return
  const gcj = toMapCoordinate(candidate.coordinates, 'street')
  map.setZoomAndCenter(15.6, gcj, false, 420)
}

// 响应底部对比地图点击任意网格/空白位置：平滑飞往该坐标并放大比例尺至近景（默认 16.2 级）
function focusSiteLocation(coordinates, { zoom = 16.2 } = {}) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return
  const lng = Number(coordinates[0])
  const lat = Number(coordinates[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({ lng, lat, zoom: Math.max(16.2, zoom), pitch: 58 })
  }
  if (!map) return

  const gcj = toMapCoordinate([lng, lat], 'street')
  const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 12
  const targetZoom = Math.max(currentZoom, zoom)
  map.setZoomAndCenter(targetZoom, gcj, false, 480)

  if (AMapRef) {
    clearSiteCompareFocusMarker()
    siteCompareFocusMarker = new AMapRef.CircleMarker({
      center: gcj,
      radius: 13,
      strokeColor: '#2563eb',
      strokeWeight: 2.5,
      strokeOpacity: 0.92,
      fillColor: '#3b82f6',
      fillOpacity: 0.22,
      zIndex: 135,
      bubble: true,
    })
    map.add(siteCompareFocusMarker)
    siteCompareFocusTimer = window.setTimeout(() => {
      clearSiteCompareFocusMarker()
    }, 2400)
  }
}

function applySiteContourViewMode(mode) {
  if (!map || !AMapRef) return
  const isReal = mode === 'satellite' || mode === 'terrain3d'
  if (isReal) {
    if (!savedSiteBasemapState) {
      savedSiteBasemapState = {
        basemapStyle: basemapStyle.value,
        roadNetVisible: roadNetVisible.value,
        is3DMode: is3DMode.value,
        pitch: typeof map.getPitch === 'function' ? map.getPitch() : 0,
      }
    }
    basemapStyle.value = 'satellite'
    roadNetVisible.value = true
    is3DMode.value = mode === 'terrain3d'
    syncAmapDisplayLayers()
    map.setPitch(mode === 'terrain3d' ? 45 : 0, false, 380)
    return
  }
  if (!savedSiteBasemapState) return
  const saved = savedSiteBasemapState
  savedSiteBasemapState = null
  basemapStyle.value = saved.basemapStyle
  roadNetVisible.value = saved.roadNetVisible
  is3DMode.value = saved.is3DMode
  syncAmapDisplayLayers()
  map.setPitch(saved.pitch, false, 320)
}

watch(
  [() => props.siteSelectionContext?.contourViewMode || 'vector', isSitesTab, mapLoaded],
  ([mode, sitesTab, loaded]) => {
    if (!loaded) return
    applySiteContourViewMode(sitesTab ? mode : 'vector')
  },
)

watch(
  [() => props.siteSelectionContext, siteActiveMode, isSitesTab, siteGrid, mapLoaded],
  ([ctx, , sitesTab]) => {
    if (!sitesTab) {
      clearSiteSelectionOverlays()
      lastFittedSiteZoneId = ''
      return
    }
    syncStationMarkerStyles()
    const zoneChanged = lastFittedSiteZoneId !== 'weidu_all'
    syncSiteSelectionOverlays({ fitView: Boolean(zoneChanged) })
  },
  { deep: true },
)

watch(isSitesTab, nextSites => {
  if (nextSites) {
    for (const polygon of hexPolygonsById.values()) {
      if (siteShowDemandHex.value) polygon.show()
      else polygon.hide()
    }
    calloutOpen.value = false
    void loadServiceRoadData()
    void loadWeiduSubstations()
    if (siteShowServiceVoronoi.value && !serviceVoronoiPayload.value) {
      void loadServiceVoronoiData()
    }
    syncStationMarkerStyles()
    syncRoadNetworkStyles()
    syncVoronoiVisibility()
    syncSubstationsVisibility()
    syncSiteSelectionOverlays({ fitView: true })
  } else {
    clearSiteSelectionOverlays()
    syncSubstationsVisibility()
    lastFittedSiteZoneId = ''
    if (!isMonitoringTab.value && hexGridVisible.value) {
      for (const polygon of hexPolygonsById.values()) {
        polygon.show()
      }
    }
    syncStationMarkerStyles()
  }
})

watch(isMonitoringTab, nextMonitoring => {
  if (nextMonitoring) {
    savedDemandHexVisible = hexGridVisible.value
    hexGridVisible.value = false
    for (const polygon of hexPolygonsById.values()) {
      polygon.hide()
    }
    calloutOpen.value = false
    if (!stationsVisible.value) {
      stationsVisible.value = true
      stationOverlayGroup?.show()
    }
    void loadServiceRoadData()
    void loadServiceVoronoiData()
  } else {
    voronoiAbortController?.abort()
    voronoiAbortController = null
    hexGridVisible.value = savedDemandHexVisible
    if (!isSitesTab.value) {
      for (const polygon of hexPolygonsById.values()) {
        if (savedDemandHexVisible) polygon.show()
        else polygon.hide()
      }
    }
    selectedServiceStationId.value = ''
    selectedRoadOsmId.value = ''
  }
  syncStationMarkerStyles()
  syncRoadNetworkStyles()
  syncVoronoiVisibility()
})

watch(
  () => props.refreshTrigger,
  nextVal => {
    if (isMonitoringTab.value && nextVal > 0) {
      if (mapLoaded.value) {
        void loadWeiduBoundary()
      }
      void loadWeiduStations()
      void loadServiceRoadData({ force: true })
      voronoiCacheByScenario.clear()
      void loadServiceVoronoiData({ force: true })
    }
  },
)

function toggleStationsVisibility() {
  stationsVisible.value = !stationsVisible.value
  if (!stationOverlayGroup) return
  if (stationsVisible.value) {
    stationOverlayGroup.show()
    selectedServiceHaloMarker?.show()
  } else {
    stationOverlayGroup.hide()
    selectedServiceHaloMarker?.hide()
  }
}

async function loadWeiduStations() {
  stationAbortController?.abort()
  const controller = new AbortController()
  stationAbortController = controller

  stationsLoading.value = true
  stationsError.value = ''

  try {
    const [rawStationsResult, dedupStationsResult] = await Promise.allSettled([
      fetchWeiduStations({ signal: controller.signal }),
      fetchWeiduDedupStations({ signal: controller.signal }),
    ])
    if (controller.signal.aborted || isUnmounted) return
    if (rawStationsResult.status !== 'fulfilled') {
      throw rawStationsResult.reason
    }
    const rawWgs84Stations = rawStationsResult.value
    if (dedupStationsResult.status === 'fulfilled') {
      rawDedupStationsWgs84.value = dedupStationsResult.value
    }

    rawStationsWgs84.value = rawWgs84Stations
    stationTotalCount.value = rawWgs84Stations.features.length

    if (map && AMapRef) {
      if (stationOverlayGroup) {
        map.remove(stationOverlayGroup)
        stationOverlayGroup = null
      }
      stationMarkerItems = []

      const displayGcj02Stations = toMapGeoJSON(rawWgs84Stations, 'street')
      const markers = []
      for (let i = 0; i < displayGcj02Stations.features.length; i += 1) {
        const displayFeature = displayGcj02Stations.features[i]
        const rawFeature = rawWgs84Stations.features[i] || displayFeature
        const coords = displayFeature?.geometry?.coordinates
        if (!Array.isArray(coords) || coords.length < 2) continue

        const stationId = String(
          rawFeature?.properties?.id || rawFeature?.properties?.source_id || `station-${i}`,
        )
        const marker = new AMapRef.CircleMarker({
          center: [coords[0], coords[1]],
          radius: 5.5,
          fillColor: '#2563eb',
          fillOpacity: 0.95,
          strokeColor: '#ffffff',
          strokeWeight: 1.8,
          zIndex: 60,
          bubble: true,
        })

        marker.on('click', () => {
          handleStationMarkerClick(stationId)
        })

        stationMarkerItems.push({ marker, stationId, feature: rawFeature })
        markers.push(marker)
      }

      stationOverlayGroup = new AMapRef.OverlayGroup(markers)
      map.add(stationOverlayGroup)
      syncStationMarkerStyles()
      if (!stationsVisible.value) {
        stationOverlayGroup.hide()
      }
    }

    stationsLoaded.value = true
  } catch (error) {
    if (error?.name === 'AbortError') return
    stationsError.value = error?.message || '读取充电站点 GeoJSON 失败'
  } finally {
    if (!controller.signal.aborted) {
      stationsLoading.value = false
    }
  }
}

// 同步当前选中六边形中心在 .map-stage 画布中的屏幕像素坐标，驱动空间对比浮窗电线跟随
function updateSelectedGridProjection() {
  if (!map || !AMapRef) return
  currentZoom.value = map.getZoom()
  const grid = props.selectedGrid
  if (!grid || grid.centerLng == null || grid.centerLat == null) {
    selectedGridPixelPoint.value = null
    return
  }
  const gcj02Center = toMapCoordinate([grid.centerLng, grid.centerLat], 'street')
  const pixel = map.lngLatToContainer(new AMapRef.LngLat(gcj02Center[0], gcj02Center[1]))
  if (!pixel || !Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) {
    selectedGridPixelPoint.value = null
    return
  }
  selectedGridPixelPoint.value = {
    x: pixel.x,
    y: pixel.y,
  }
}

// 同步当前选中充电站在 .map-stage 画布中的屏幕像素坐标，驱动「站点条件」浮窗虚线电话线实时跟随
function updateSelectedServiceStationProjection() {
  if (!map || !AMapRef) return
  const station = selectedServiceStation.value
  if (!station || typeof station.lng !== 'number' || typeof station.lat !== 'number') {
    selectedServiceStationPixelPoint.value = null
    return
  }
  const gcj02 = toMapCoordinate([station.lng, station.lat], 'street')
  const pixel = map.lngLatToContainer(new AMapRef.LngLat(gcj02[0], gcj02[1]))
  if (!pixel || !Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) {
    selectedServiceStationPixelPoint.value = null
    return
  }
  selectedServiceStationPixelPoint.value = {
    x: pixel.x,
    y: pixel.y,
  }
}

watch(
  () => selectedServiceStation.value?.id || '',
  () => {
    updateSelectedServiceStationProjection()
  },
)

function scheduleSelectedGridProjection() {
  if (projectionRafId !== null) return
  projectionRafId = requestAnimationFrame(() => {
    projectionRafId = null
    syncViewState()
    if (props.selectedGrid) {
      updateSelectedGridProjection()
    }
    if (selectedServiceStation.value) {
      updateSelectedServiceStationProjection()
    }
  })
}

// 统一贴合魏都区研究边界外包框，供初次兜底与「复位魏都区」地球图标复用
function fitDistrictBounds({ immediate = false } = {}) {
  if (!map || boundaryPolygons.length === 0) return false
  map.setFitView(boundaryPolygons, immediate, [36, 36, 36, 36], 13.5)
  map.setPitch(is3DMode.value ? DEFAULT_3D_PITCH : 0, immediate, immediate ? 0 : 450)
  map.setRotation(is3DMode.value ? DEFAULT_3D_ROTATION : 0, immediate, immediate ? 0 : 450)
  return true
}

function resetDistrictView() {
  if (is3DMode.value) {
    weidu3dRef.value?.resetDistrict?.()
    return
  }
  if (!map) return
  if (fitDistrictBounds({ immediate: false })) return
  map.setZoomAndCenter(DEFAULT_MAP_ZOOM, toMapCoordinate(WEIDU_CENTER_WGS84, 'street'), false, 500)
  map.setPitch(0, false, 450)
  map.setRotation(0, false, 450)
}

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

function closeCalloutPopup() {
  calloutOpen.value = false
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
  userHasManuallyChangedGrid = true
  if (item.gridSummary) {
    calloutOpen.value = true
    emit('select-grid', item.gridSummary)
  }
  const targetZoom = item.kind === 'grid'
    ? Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 13.5)
    : Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15)
  map.setZoomAndCenter(targetZoom, toMapCoordinate([item.lng, item.lat], 'street'), false, 600)
}

function focusStation(station) {
  if (typeof station?.lng !== 'number' || typeof station?.lat !== 'number') return
  if (is3DMode.value) {
    weidu3dRef.value?.flyToLocation?.({ lng: station.lng, lat: station.lat, zoom: 18.2, pitch: 62 })
  }
  if (!map) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15.5),
    toMapCoordinate([station.lng, station.lat], 'street'),
    false,
    500,
  )
}

function focusGrid(gridSummary, { showGrid = false } = {}) {
  if (!gridSummary) return
  userHasManuallyChangedGrid = true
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

function setServiceMapMode(modeKey) {
  if (!SERVICE_MAP_MODES.some(mode => mode.key === modeKey)) return
  serviceActiveMode.value = modeKey
}

function setVoronoiMode(modeKey) {
  if (!SERVICE_VORONOI_MODES.some(mode => mode.key === modeKey)) return
  serviceActiveMode.value = 'partition'
  voronoiMode.value = modeKey
}

function set3DPitch(pitchVal) {
  weidu3dRef.value?.setPitch?.(pitchVal)
}

function apply3DCameraPreset(preset) {
  weidu3dRef.value?.applyCameraPreset?.(preset)
}

defineExpose({
  focusGrid,
  focusStation,
  focusServiceStation,
  focusRoad,
  focusSiteCandidate,
  focusSiteLocation,
  focusNearestSubstation,
  selectMapMode,
  setHexSideLength,
  toggleBoundaryVisibility,
  toggleHexGridVisibility,
  toggleStationsVisibility,
  togglePoiVisibility,
  togglePoiCategory,
  handleSelectSearchSuggestion,
  setServiceMapMode,
  setVoronoiMode,
  toggleServiceStatusVisibility,
  selectBasemapStyle,
  toggle3DMode,
  set3DPitch,
  apply3DCameraPreset,
  resetDistrictView,
  clearMeasurements,
  toggleSiteRoads,
  toggleSiteDemandHex,
  toggleSiteServiceVoronoi,
  toggleSiteSubstations,
  getSiteShowRoads: () => siteShowRoads.value,
  getSiteLayerState,
  clearServiceStation: clearSelectedServiceStation,
  retryPois: loadWeiduPois,
  retryStations: loadWeiduStations,
})

// 【生命周期 1：组件挂载并异步加载高德 JS API 2.0】
onMounted(async () => {
  document.addEventListener('click', handleHelpMenuOutsideClick)
  document.addEventListener('keydown', handleHelpMenuKeydown)
  if (!mapContainerEl.value) return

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
        updateSelectedGridProjection()
        updateSelectedServiceStationProjection()
      })
      resizeObserver.observe(mapStageEl.value)
    }
  }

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

    // 卫星、路网与高德官方全城 3D 建筑物楼块图层（zIndex=45 置于六边形热力之上，不被半透明多边形糊住）
    satelliteLayer = new AMap.TileLayer.Satellite({ zIndex: 2, visible: false })
    roadNetLayer = new AMap.TileLayer.RoadNet({ zIndex: 3, visible: false })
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
        buildings3DLayer,
      ],
    })

    mapMounted.value = true
    mapLoaded.value = true
    mapError.value = ''
    syncAmapDisplayLayers()
    syncViewState()

    map.on('mapmove', scheduleSelectedGridProjection)
    map.on('zoomchange', scheduleSelectedGridProjection)
    map.on('rotatechange', scheduleSelectedGridProjection)
    map.on('pitchchange', scheduleSelectedGridProjection)
    map.on('moveend', syncViewState)
    syncViewState()
    map.on('click', handleMapClick)
    map.on('mousemove', handleMeasureMouseMove)
    map.on('dblclick', handleMeasureDblClick)

    // 打开页面并发启动：边界与网格 + POI + 充电站（非新增选址模式自动定位当前位置，避免抢走片区选址视野）
    if (!isSitesTab.value) {
      locateUser({ isInitial: true })
    }
    void loadWeiduBoundary()
    void loadWeiduPois()
    void loadWeiduStations()
    if (isMonitoringTab.value) {
      void loadServiceRoadData()
      void loadServiceVoronoiData()
    } else if (isSitesTab.value) {
      void loadServiceRoadData()
      void loadWeiduSubstations()
    }
    rebuildRoadPolylinesIfReady()
    rebuildVoronoiPolygonsIfReady()
  } catch (error) {
    if (!isUnmounted) {
      mapError.value = error?.message || '高德地图 JS API 2.0 初始化失败，请检查密钥与网络连接'
      // 即使底图 SDK 未就绪，仍加载受控 /api/stations 与路网服务标注，保证左侧监控四卡可正常统计
      void loadWeiduStations()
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
  clearErrorToastTimer()
  document.removeEventListener('click', handleHelpMenuOutsideClick)
  document.removeEventListener('keydown', handleHelpMenuKeydown)
  if (projectionRafId !== null) {
    cancelAnimationFrame(projectionRafId)
    projectionRafId = null
  }
  locationAbortController.abort()
  postgisNearbyController?.abort()
  if (map && selected2DStationHighlightMarker) {
    map.remove(selected2DStationHighlightMarker)
    selected2DStationHighlightMarker = null
  }
  disposeLocation()
  boundaryAbortController?.abort()
  boundaryAbortController = null
  poiAbortController?.abort()
  poiAbortController = null
  stationAbortController?.abort()
  stationAbortController = null
  roadAbortController?.abort()
  roadAbortController = null
  voronoiAbortController?.abort()
  voronoiAbortController = null
  voronoiCacheByScenario.clear()
  rawBoundaryWgs84 = null
  rawBoundaryGeojson.value = null
  rawPoisWgs84.value = null
  rawStationsWgs84.value = null
  rawRoadSpeedsWgs84.value = null
  stationRoadAnnotations.value = null
  serviceVoronoiPayload.value = null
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
    clearMeasureOverlaysOnly()
    clearHexGridOverlays()
    clearSiteSelectionOverlays()
    clearSiteCompareFocusMarker()
    clearGridOriginMarker()
    clearPoiOverlays()
    clearRoadOverlays()
    clearVoronoiOverlays()
    if (selectedServiceHaloMarker) {
      map.remove(selectedServiceHaloMarker)
      selectedServiceHaloMarker = null
    }
    stationMarkerItems = []
    if (stationOverlayGroup) {
      map.remove(stationOverlayGroup)
      stationOverlayGroup = null
    }
    substationsAbortController?.abort()
    substationsAbortController = null
    if (substationOverlayGroup) {
      map.remove(substationOverlayGroup)
      substationOverlayGroup = null
    }
    if (boundaryPolygons.length > 0) {
      map.remove(boundaryPolygons)
      boundaryPolygons = []
    }
    map.destroy()
    map = null
  }
  satelliteLayer = null
  roadNetLayer = null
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

      <!-- 全画布浅灰/暗黑 3D 城市空间沙盘（点击 3D 按钮时平滑仰起切入，点击 2D 无缝回切高德平面地图） -->
      <Weidu3DCityCanvas
        ref="weidu3dRef"
        :active="is3DMode"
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
        @bearing-change="handle3DBearingChange"
        @pitch-change="pitch => emit('3d-pitch-change', pitch)"
        @zoom-change="handle3DZoomChange"
        @camera-change="handle3DCameraChange"
        @select-station="handle3DSelectStation"
        @select-grid-at="handle3DSelectGridAt"
        @pick-site-point="handleSitePointPick"
        @place-site-in-buffer="coords => emit('place-site-in-buffer', coords)"
        @select-site-candidate="id => emit('select-site-candidate', id)"
      />

      <!-- 3D 模式专属 2D 参考小地图（停靠右下角工具栏正上方，展示视野内充电站、3D 选站双向高亮与点击抛物线飞跃跳转） -->
      <Mini2DReferenceMap
        v-if="is3DMode"
        :camera="camera3DState"
        :boundary-wgs84="rawBoundaryGeojson"
        :stations="dedupStationsFor3D"
        :selected-station-id="effective3DStationId"
        :dark-theme="props.darkTheme"
        @jump-to="handleMini2DJumpTo"
        @select-station="handleMini2DSelectStation"
        @switch-to-2d="toggle3DMode"
      />

      <!-- 全应用 Atlas 顶部居中悬浮视图切换胶囊 -->
      <div
        v-if="isMonitoringTab"
        class="atlas-top-pill"
        role="region"
        aria-label="服务监控图层视图快捷切换"
      >
        <div class="voronoi-seg-group" role="tablist" aria-label="视图模式">
          <button
            v-for="mode in SERVICE_VORONOI_MODES"
            :key="mode.key"
            type="button"
            role="tab"
            class="voronoi-seg-btn"
            :class="{ 'is-active': serviceActiveMode === 'partition' && voronoiMode === mode.key }"
            :aria-selected="serviceActiveMode === 'partition' && voronoiMode === mode.key"
            :title="mode.note"
            @click="setVoronoiMode(mode.key)"
          >
            <svg v-if="mode.key === 'single'" class="pill-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.8 11.8 4.6v4.8L7 12.2 2.2 9.4V4.6L7 1.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <circle cx="7" cy="7" r="1.4" fill="currentColor" />
            </svg>
            <svg v-else class="pill-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 2.8h10v8.4H2V2.8ZM7 2.8l-1.2 4.2 3.4 4.2M2 7.8l3.8-.8 6.2-.6" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round" />
            </svg>
            <span>{{ mode.label }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="voronoi-seg-btn"
            :class="{ 'is-active': serviceActiveMode === 'travel_time' }"
            :aria-selected="serviceActiveMode === 'travel_time'"
            @click="setServiceMapMode('travel_time')"
          >
            <svg class="pill-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M4.5 2 2.8 12M9.5 2l1.7 10M7 3v2M7 6.8v2M7 10.6V12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
            </svg>
            <span>道路耗时</span>
          </button>
        </div>

        <template v-if="serviceActiveMode === 'partition'">
          <span v-if="!voronoiMeta" class="voronoi-meta-stat" role="status">当前情景服务区暂未就绪</span>
          <span
            v-else-if="voronoiMode === 'voronoi'"
            class="voronoi-meta-stat"
            title="以研究区面积为分母。统计在车程阈值内可到达任一可用站的区域。"
          >
            {{ formatServiceAreaCoverage(voronoiMeta.coveredAreaPct, props.travelTimeMinutes) }}
          </span>
          <span v-else-if="activeSingleVoronoiSummary" class="voronoi-meta-stat" :title="activeSingleVoronoiSummary.name">
            {{ formatStationShortTitle(activeSingleVoronoiSummary.name) }} ·
            {{ activeSingleVoronoiSummary.areaKm2 != null ? `${activeSingleVoronoiSummary.areaLabel} ${activeSingleVoronoiSummary.areaKm2} km²` : '本站暂无服务区' }}
          </span>
          <span v-else class="voronoi-meta-stat">点击站点查看服务区</span>
        </template>
        <span v-else-if="serviceActiveMode === 'travel_time'" class="voronoi-meta-stat">
          点击路段查看情景速度
        </span>
      </div>

      <div
        v-else-if="isSitesTab"
        class="atlas-top-pill"
        role="region"
        aria-label="新增选址地图视图快捷切换"
      >
        <div class="voronoi-seg-group" role="tablist" aria-label="选址视图模式">
          <button
            v-for="mode in SITE_MAP_MODES"
            :key="mode.key"
            type="button"
            role="tab"
            class="voronoi-seg-btn"
            :class="{ 'is-active': siteDisplayedMode === mode.key }"
            :aria-selected="siteDisplayedMode === mode.key"
            :disabled="mode.key === 'coverage_gain' && !props.siteSelectionContext?.activePlan"
            @click="() => { siteActiveMode = mode.key; emit('change-site-map-mode', mode.key) }"
          >
            <span>{{ mode.label }}</span>
          </button>
        </div>

        <template v-if="props.siteSelectionContext?.hasSavedRange">
          <span class="pill-divider" aria-hidden="true"></span>
          <div class="voronoi-seg-group" role="tablist" aria-label="1公里可建区展示形态">
            <button
              v-for="m in SITE_CONTOUR_VIEW_MODES"
              :key="m.key"
              type="button"
              role="tab"
              class="voronoi-seg-btn"
              :class="{ 'is-active': (props.siteSelectionContext?.contourViewMode || 'vector') === m.key }"
              @click="emit('change-site-contour-view-mode', m.key)"
            >
              {{ m.label }}
            </button>
          </div>
        </template>
        <span v-else-if="props.siteSelectionContext?.pickingLoading" class="voronoi-meta-stat is-picking">
          正在扫描 {{ props.siteSelectionContext?.searchRadiusM || 1000 }}m 缓冲可建区…
        </span>
        <span
          v-else-if="siteDisplayedMode === 'blank_spots' && props.siteSelectionContext?.districtBuildableLoading"
          class="voronoi-meta-stat is-picking"
        >
          正在绘制全区可建空间…
        </span>
        <span
          v-else-if="siteDisplayedMode === 'blank_spots' && props.siteSelectionContext?.districtBuildable"
          class="voronoi-meta-stat is-buildable-ok"
        >
          全区可建 {{ props.siteSelectionContext.districtBuildable.buildableRegionCount }} 片 · {{ props.siteSelectionContext.districtBuildable.buildableAreaKm2 }} km²（{{ props.siteSelectionContext.districtBuildable.buildableSharePct }}%）· 点击蓝区踏勘
        </span>
        <span
          v-else-if="siteDisplayedMode === 'blank_spots' && props.siteSelectionContext?.districtBuildableError"
          class="voronoi-meta-stat"
        >
          {{ props.siteSelectionContext.districtBuildableError }}
        </span>
        <span v-else class="voronoi-meta-stat">
          魏都全区 · 点击任意空白处生成缓冲区
        </span>

        <span class="pill-divider" aria-hidden="true"></span>
        <button
          type="button"
          class="voronoi-seg-btn"
          :class="{ 'is-active': siteShowRoads }"
          :aria-pressed="siteShowRoads"
          title="在新增选址地图上叠加分时道路拥堵情况"
          @click="toggleSiteRoads"
        >
          <span>道路情况</span>
        </button>
      </div>

      <div v-else-if="showDemandScale" class="atlas-top-pill demand-scale-guide" role="group" aria-label="需求指数读图指南">
        <strong>相对需求指数</strong>
        <template v-if="demandSnapshot?.poisLoaded">
          <span>低</span>
          <span class="demand-heat-bar" :style="{ background: demandScaleGradient }" aria-hidden="true"></span>
          <span>高</span>
        </template>
        <span v-else role="status">{{ poiError ? '暂不可用' : '计算中…' }}</span>
        <span class="demand-scale-scenario">{{ demandScaleScenario }}</span>
      </div>

      <div v-if="activeGridOrigin" class="atlas-top-pill grid-origin-pill" role="group" aria-label="跨模块需求网格定位">
        <strong class="grid-origin-label">需求格 {{ activeGridOrigin.gridId }}<template v-if="activeGridOrigin.sideLengthM"> · {{ activeGridOrigin.sideLengthM }} m</template></strong>
        <span v-if="gridOriginServiceText" class="grid-origin-summary" role="status" :title="gridOriginServiceText">{{ gridOriginServiceText }}</span>
        <button type="button" class="voronoi-seg-btn" @click="focusGridOrigin">定位</button>
        <button
          v-if="isSitesTab"
          type="button"
          class="voronoi-seg-btn is-active"
          :disabled="gridOriginInStudyArea !== true || props.siteSelectionContext?.pickingLoading"
          @click="emit('scan-around-demand-grid')"
        >按格中心圈选</button>
        <button type="button" class="voronoi-seg-btn" @click="emit('return-to-demand-grid')">回需求详情</button>
        <button type="button" class="voronoi-seg-btn grid-origin-close" aria-label="清除网格定位" @click="emit('clear-demand-grid-origin')">×</button>
      </div>

      <!-- 仿 Felt 顶部悬浮空间测量状态条（仅在 2D 激活测量或存在测量标注时出现，位于顶部居中） -->
      <div
        v-if="!is3DMode && (props.activeMeasureTool || completedMeasurements.length > 0)"
        class="felt-measure-hud"
        :class="{
          'is-top-slot': isDemandTab && !showDemandScale,
          'is-after-grid-origin': activeGridOrigin,
          'is-after-demand-scale': showDemandScale,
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

      <!-- 统一 Atlas / Felt 风格可折叠图例：新增选址下固定在比例尺正上方并采用 44px 侧边图标栏形态 -->
      <div
        class="service-legend-bar is-atlas-legend"
        :class="{
          'is-collapsed': serviceLegendCollapsed,
          'is-sites-sidebar': isSitesTab,
        }"
        :aria-label="isMonitoringTab ? '服务监控图层图例' : (isSitesTab ? '新增选址图层图例' : '需求分析图层图例')"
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

          <span class="service-legend-divider" aria-hidden="true"></span>

          <div v-if="serviceActiveMode === 'partition' && voronoiMode === 'single'" class="service-legend-section">
            <span class="service-legend-title">{{ props.travelTimeMinutes }} 分钟 · 仅计车程</span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-voronoi-single"></span>
              <span>单站服务区</span>
            </span>
          </div>

          <div v-else-if="serviceActiveMode === 'partition' && voronoiMode === 'voronoi'" class="service-legend-section">
            <span class="service-legend-title">{{ props.travelTimeMinutes }} 分钟 · 仅计车程</span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-voronoi"></span>
              <span>全区服务分区</span>
            </span>
          </div>

          <div v-else class="service-legend-section">
            <span class="service-legend-title">情景路况（TTI）</span>
            <span class="service-legend-entry">
              <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.smooth.color }"></span>
              <span>畅通</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.slow.color }"></span>
              <span>缓行</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.congested.color }"></span>
              <span>拥堵</span>
            </span>
          </div>
        </template>

        <template v-else-if="!serviceLegendCollapsed && isSitesTab">
          <div v-if="siteDisplayedMode === 'coverage_gain'" class="service-legend-section">
            <span class="service-legend-title">10分覆盖状态</span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-site-existing"></span>
              <span>既有覆盖</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-site-newly"></span>
              <span>新增覆盖</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-site-uncovered"></span>
              <span>仍未覆盖</span>
            </span>
          </div>
          <div v-else class="service-legend-section">
            <span class="service-legend-title">供需缺口</span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-gap-critical"></span>
              <span>优先空白</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-gap-underserved"></span>
              <span>高需弱覆盖</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-gap-fringe"></span>
              <span>远郊盲区</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-gap-served"></span>
              <span>服务已覆盖</span>
            </span>
          </div>

          <span class="service-legend-divider" aria-hidden="true"></span>

          <div class="service-legend-section">
            <span class="service-legend-title">Atlas 缓冲区</span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-atlas-buffer"></span>
              <span>适宜性缓冲圆</span>
            </span>
            <span class="service-legend-entry">
              <span class="service-legend-swatch is-atlas-buildable"></span>
              <span>可建设区域</span>
            </span>
          </div>

          <span class="service-legend-divider" aria-hidden="true"></span>

          <div class="service-legend-section">
            <span class="service-legend-title">老站分流影响</span>
            <div class="relief-legend-inline">
              <span class="rl-item"><i class="rl-line is-strong"></i>强</span>
              <span class="rl-item"><i class="rl-line is-medium"></i>中</span>
              <span class="rl-item"><i class="rl-line is-mild"></i>轻</span>
            </div>
          </div>

          <template v-if="siteShowRoads">
            <span class="service-legend-divider" aria-hidden="true"></span>
            <div class="service-legend-section">
              <span class="service-legend-title">情景路况（TTI）</span>
              <span class="service-legend-entry">
                <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.smooth.color }"></span>
                <span>畅通</span>
              </span>
              <span class="service-legend-entry">
                <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.slow.color }"></span>
                <span>缓行</span>
              </span>
              <span class="service-legend-entry">
                <span class="service-legend-line" :style="{ backgroundColor: ROAD_CONGESTION_STATUS.congested.color }"></span>
                <span>拥堵</span>
              </span>
            </div>
          </template>
        </template>

        <template v-else-if="!serviceLegendCollapsed">
          <div class="service-legend-section">
            <span v-if="boundaryVisible" class="service-legend-entry">
              <span class="service-legend-swatch is-boundary-swatch"></span>
              <span>魏都区界</span>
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
        <div class="felt-scale-credit">ChargeLink · 许昌魏都区</div>
      </div>

      <!-- 2D 主地图视野范围内充电站胶囊与列表（支持点击定位与 3D 选站高亮联动） -->
      <div
        v-if="!is3DMode && dedupStationsFor3D.length > 0"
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

        <button
          type="button"
          class="viewport-stations-pill"
          :class="{ 'has-selected': Boolean(viewport2DStationsState.selectedStation) }"
          @click="viewportStationsOpen = !viewportStationsOpen"
        >
          <span class="vsp-pill-dot" :class="{ 'is-selected': Boolean(viewport2DStationsState.selectedStation) }"></span>
          <span>视野内 {{ viewport2DStationsState.inViewStations.length }} 站</span>
          <span v-if="viewport2DStationsState.selectedStation" class="vsp-pill-sel">
            · {{ viewport2DStationsState.selectedStation.name }}
          </span>
        </button>
      </div>

      <!-- 仿 Felt 风格右下角横向地图控制条：微缩底图 + 3D 切换 + (旋转时正北复位) + 蓝纸飞机定位 + 横向 − / + + 悬浮纯白圆 ? 菜单 -->
      <div class="felt-bottom-right-bar" role="toolbar" aria-label="地图底图、视角与缩放控制">
        <MapBasemapSwitcher
          :active-style="basemapStyle"
          :basemap-visible="basemapVisible"
          :road-net-visible="roadNetVisible"
          :is3d-mode="is3DMode"
          @select-style="selectBasemapStyle"
          @toggle-basemap="toggleBasemapVisibility"
          @toggle-road-net="toggleRoadNetVisibility"
          @toggle-3d="toggle3DMode"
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
                <span>复位魏都区全景</span>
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

.card-toolbar {
  position: relative;
  z-index: 10;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 8px 16px;
  background: var(--surface-card, #ffffff);
  border-bottom: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
}

.toolbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.card-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
}

.mode-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  background: var(--surface-raised, #f1f5f9);
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-control, 8px);
  flex-shrink: 0;
}

.mode-btn {
  padding: 4px 10px;
  border: none;
  border-radius: var(--radius-tag, 6px);
  background: transparent;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease);
}

.mode-btn.is-active {
  background: var(--surface-card, #ffffff);
  font-weight: 600;
  color: var(--text-primary, #111827);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.toolbar-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

/* 六边形边长调节控件组 */
.hex-size-control {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #f8fafc;
  font-size: 12px;
  color: #334155;
}

.control-label {
  font-weight: 500;
  white-space: nowrap;
}

.hex-range {
  width: 78px;
  accent-color: #0f766e;
  cursor: pointer;
}

.hex-number {
  width: 54px;
  height: 22px;
  padding: 0 4px;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  background: #ffffff;
  font-size: 12px;
  font-family: var(--font-mono);
  color: #0f172a;
  text-align: right;
}

.control-unit {
  color: #64748b;
}

.toolbar-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  font-size: 12px;
  font-weight: 500;
  color: #334155;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.toolbar-btn:hover {
  background: #f8fafc;
  border-color: #94a3b8;
}

.toolbar-btn.is-active {
  background: #f0fdfa;
  border-color: #0f766e;
  color: #0f766e;
}

.toolbar-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  padding: 0;
}

.toolbar-icon-btn:hover {
  color: #0f766e;
  border-color: #0f766e;
  background: #f0fdfa;
}

.globe-icon {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}

@media (max-width: 1440px) {
  .card-toolbar {
    padding: 8px 12px;
    gap: 6px 8px;
  }

  .toolbar-left {
    gap: 8px;
  }

  .card-title {
    font-size: 14px;
  }

  .mode-btn {
    padding: 4px 8px;
    font-size: 12px;
  }

  .toolbar-right {
    gap: 5px;
    flex-wrap: nowrap;
  }

  .hex-size-control {
    gap: 4px;
    padding: 0 6px;
    font-size: 11.5px;
  }

  .hex-range {
    width: 44px;
  }

  .hex-number {
    width: 44px;
    font-size: 11.5px;
  }

  .toolbar-btn {
    padding: 0 8px;
    font-size: 11.5px;
  }

  .toolbar-icon-btn {
    width: 30px;
    padding: 0;
  }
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
  color: #4b5563;
  text-shadow:
    0 0 3px rgba(255, 255, 255, 0.95),
    0 1px 2px rgba(255, 255, 255, 0.9);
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

.threshold-badge {
  display: inline-flex;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-subtle, #f8fafc);
  font-size: 12px;
  font-weight: 500;
  font-family: var(--font-mono);
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.mode-notice-pill {
  position: absolute;
  top: 12px;
  left: 296px;
  right: 348px;
  max-width: 390px;
  z-index: 9;
  padding: 6px 12px;
  border: 1px solid rgba(15, 118, 110, 0.22);
  border-radius: var(--radius-control, 8px);
  background: rgba(255, 255, 255, 0.96);
  font-size: 11.5px;
  color: var(--text-secondary, #4b5565);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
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

.service-legend-bar.is-atlas-legend {
  left: 168px;
  right: auto;
  bottom: 14px;
  z-index: 26;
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
  left: 14px;
  bottom: 56px;
  z-index: 24;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  border-radius: 14px;
  background: var(--felt-surface, rgba(252, 253, 255, 0.82));
  backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  -webkit-backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  box-shadow: var(--felt-shadow, 0 8px 24px rgba(15, 23, 42, 0.08));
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

.atlas-top-pill {
  position: absolute;
  top: var(--nav-float-offset, 72px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 14;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 5px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 13px;
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  box-shadow: var(--felt-shadow);
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
}

.grid-origin-pill {
  top: calc(var(--nav-float-offset, 72px) + 42px);
  gap: 4px;
  padding: 4px 5px 4px 9px;
  font-size: 11px;
  color: var(--text-primary, #111827);
}

.grid-origin-label { white-space: nowrap; color: var(--accent, #2563eb); }

.grid-origin-summary {
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.grid-origin-pill .voronoi-seg-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.grid-origin-close { font-size: 14px; padding-inline: 7px; }
.felt-measure-hud.is-after-grid-origin { top: calc(var(--nav-float-offset, 72px) + 84px); }
.felt-measure-hud.is-after-demand-scale { top: calc(var(--nav-float-offset, 72px) + 38px); }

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
  left: 344px;
  z-index: 16;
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
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 11px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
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

.voronoi-meta-stat.is-picking {
  color: #2563eb;
  font-weight: 600;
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

:global(body.theme-dark) .postgis-nearby-card {
  background: rgba(24, 26, 32, 0.92);
  border-color: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

:global(body.theme-dark) .pnc-title,
:global(body.theme-dark) .pnc-dist {
  color: #10e8a0;
}

:global(body.theme-dark) .pnc-name {
  color: #f8fafc;
}

:global(body.theme-dark) .pnc-meta,
:global(body.theme-dark) .pnc-hint {
  color: #94a3b8;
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

.viewport-stations-wrap {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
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
  cursor: pointer;
  max-width: 320px;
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

:global(body.theme-dark) .viewport-stations-pill,
:global(body.theme-dark) .viewport-stations-popover {
  background: rgba(24, 26, 32, 0.92);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

:global(body.theme-dark) .vsp-title,
:global(body.theme-dark) .vsp-item {
  color: #f8fafc;
}

:global(body.theme-dark) .vsp-pill-sel {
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

.service-legend-swatch.is-site-existing {
  background: #a7d7c5;
  border: 1px solid #46826d;
}

.service-legend-swatch.is-site-newly {
  background: #7ea8f8;
  border: 1px solid #2563eb;
}

.service-legend-swatch.is-site-uncovered {
  background: #edd59f;
  border: 1px solid #b07d2b;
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
}

:deep(.site-cand-pin-wrap.is-focused .site-cand-circle) {
  box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.28), 0 3px 10px rgba(37, 99, 235, 0.45);
  transform: scale(1.08);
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
  background: rgba(255, 255, 255, 0.96);
  color: #1e293b;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 2px 7px;
  font-size: 10.5px;
  font-weight: 600;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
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

.service-legend-swatch.is-gap-critical {
  background: rgba(251, 146, 60, 0.55);
  border-color: #ea580c;
}

.service-legend-swatch.is-gap-underserved {
  background: rgba(251, 191, 36, 0.42);
  border-color: #d97706;
}

.service-legend-swatch.is-gap-fringe {
  background: rgba(203, 213, 225, 0.5);
  border-color: #94a3b8;
}

.service-legend-swatch.is-gap-served {
  background: rgba(226, 232, 240, 0.4);
  border-color: #cbd5e1;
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
</style>
