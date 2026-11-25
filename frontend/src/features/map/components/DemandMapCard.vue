<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
// 导入受控边界、POI 点位、充电站点、路网速度与 10 分钟泰森分区数据请求函数
import {
  fetchServiceVoronoi,
  fetchStationRoadAnnotations,
  fetchWeiduBoundary,
  fetchWeiduPois,
  fetchWeiduRoadSpeeds,
  fetchWeiduStations,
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
  generateWeiduHexGrid,
  HEX_SIDE_DEFAULT_M,
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  HEX_SIDE_STEP_M,
} from '../models/hexGrid.js'
// 导入 POI 5 类字典与统计工具
import {
  countPoiCategories,
  POI_CATEGORIES,
} from '../models/poiLayers.js'
// 导入网格需求指数与格内要素统计模型
import {
  buildGridDemandSnapshot,
  buildTopDemandGrids,
  getGridDemandDetail,
  spatialIndexPointsToHexGrid,
} from '../models/gridDemand.js'
// 导入浏览器定位与标记管理组合式函数
import { useMapLocation } from '../composables/useMapLocation.js'
// 导入图层组织下拉面板子组件
import MapLayerControl from './MapLayerControl.vue'
// 导入六边形空间诊断浮窗与电线标注子组件
import HexGridCalloutPopup from './HexGridCalloutPopup.vue'
// 导入地图左上角搜索联想框子组件
import MapSearchBox from './MapSearchBox.vue'
// 导入地图左下角动态图例卡片子组件
import MapLegendControl from './MapLegendControl.vue'
// 导入仿高德右下角底图图层切换器子组件
import MapBasemapSwitcher from './MapBasemapSwitcher.vue'
// 导入服务监控站点条件详情浮窗与纯数据模型（与需求分析共享同一个高德地图实例）
import ServiceStationPopover from '../../service/components/ServiceStationPopover.vue'
import {
  classifyServiceStation,
  extractGeoJSONPolygonPaths,
  SERVICE_MAP_MODES,
  SERVICE_STATION_STATUS,
  summarizeServiceStations,
} from '../../service/models/serviceMap.js'
import {
  buildRoadScenarioKey,
  extractRoadFeatureScenarioView,
  extractStationVoronoiMetrics,
  indexPoisByVoronoiStation,
  isServiceStationMarkerVisible,
  OVERLAP_DEPTH_LEGEND,
  pickDefaultSingleVoronoiStationId,
  pickPinnedOverlapColor,
  ROAD_CONGESTION_STATUS,
  SERVICE_VORONOI_MODES,
} from '../../service/models/serviceRoadNetwork.js'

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
  // 服务监控专用：顶栏研究车程阈值（分钟）与刷新序号
  travelTimeMinutes: {
    type: Number,
    default: 10,
  },
  refreshTrigger: {
    type: Number,
    default: 0,
  },
})

const emit = defineEmits([
  // 通知父组件更新当前选中六边形（传入摘要对象或 null）
  'select-grid',
  // 将网格需求快照、格内站点、加载状态等同步给左侧网格信息面板
  'panel-context-change',
  // 服务监控模式：将站点供给分类计数与当前选中站点同步给父组件
  'service-map-context',
])

const MAP_MODES = [
  { key: 'demand', label: '需求强度' },
  { key: 'supply_demand', label: '供需分析' },
]

const isMonitoringTab = computed(() => props.activeTab === 'monitoring')
const serviceActiveMode = ref('partition')
const selectedServiceStationId = ref('')

// 魏都区核心商圈默认 3D 观察点（未选中网格且当前视野过远时推进到这里展示高德全城 3D 建筑）
const DEFAULT_3D_FOCUS_WGS84 = [113.852, 34.035]
const POI_COLOR_BY_CATEGORY = Object.fromEntries(POI_CATEGORIES.map(item => [item.id, item.color]))

// 【状态区 1：DOM 引用与弹窗投影坐标】
const mapStageEl = ref(null)
const mapContainerEl = ref(null)
const mapStageSize = ref({ width: 800, height: 540 })
const selectedGridPixelPoint = ref(null)
const selectedServiceStationPixelPoint = ref(null)
const activeMode = ref('demand')
const mapMounted = ref(false)
const mapLoaded = ref(false)
const mapError = ref('')
const currentZoom = ref(DEFAULT_MAP_ZOOM)
const currentBearing = ref(0)
const calloutOpen = ref(false)

// 【状态区 2：高德官方多套底图与全城 3D 建筑楼块状态】
const basemapVisible = ref(true)
const basemapStyle = ref(DEFAULT_BASEMAP_STYLE)
const roadNetVisible = ref(true)
const is3DMode = ref(false)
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
const stationsVisible = ref(true)
const stationTotalCount = ref(0)

// 【状态区 7：原始 WGS84 空间要素缓存】
const rawHexGridWgs84 = shallowRef(null)
const rawPoisWgs84 = shallowRef(null)
const rawStationsWgs84 = shallowRef(null)
const rawRoadSpeedsWgs84 = shallowRef(null)
const stationRoadAnnotations = shallowRef(null)
const serviceVoronoiPayload = shallowRef(null)
const voronoiMode = ref('single')
const activeSingleVoronoiId = ref('')
const pinnedSingleVoronoiIds = ref([])
const pinnedOverlapStationIds = ref([])
const visibleStationPoiIds = ref([])
const visibleServiceStatusKeys = ref(['available', 'unavailable', 'review'])
const hiddenServiceStationIds = ref([])
const stationControlPanelOpen = ref(false)
const stationControlQuery = ref('')
const selectedRoadOsmId = ref('')

// 【状态区 8：非响应式高德地图实例、图层引用与并发控制】
let AMapRef = null
let map = null
let satelliteLayer = null
let roadNetLayer = null
let buildings3DLayer = null
let scaleControl = null
let boundaryPolygons = []
let hexPolygonsById = new Map()
let hexSummariesById = new Map()
let stationOverlayGroup = null
let stationMarkerItems = []
let selectedServiceHaloMarker = null
let roadOverlayGroup = null
let roadPolylineItems = []
let voronoiOverlayGroup = null
let singleVoronoiOverlayGroup = null
let overlapBandOverlayGroup = null
let allOverlapAreaOverlayGroup = null
let highlightOverlapOverlayGroup = null
let stationPoiOverlayGroup = null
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
  return {
    rawMap: map,
    flyTo({ center, zoom }) {
      if (!map || !Array.isArray(center)) return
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
    fitDistrictBounds({ immediate: true })
  },
})

watch(locationError, value => {
  if (value) {
    pendingManualLocate = false
  }
})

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
  boundaryError.value || mapError.value || poiError.value || stationsError.value || locationError.value
))

const canDismissError = computed(() => (
  !boundaryError.value && !mapError.value && !poiError.value && !stationsError.value && !!locationError.value
))

// 【计算流水线 ①：点落网格空间索引】
const spatialGridIndex = computed(() => {
  if (!rawHexGridWgs84.value) return null
  return spatialIndexPointsToHexGrid(
    rawHexGridWgs84.value,
    rawPoisWgs84.value,
    rawStationsWgs84.value,
  )
})

// 【计算流水线 ②：全区需求与车主规模快照】
const demandSnapshot = computed(() => {
  if (!spatialGridIndex.value) return null
  return buildGridDemandSnapshot(spatialGridIndex.value, props.dayType, props.timePeriod)
})

// 【计算流水线 ③：当前选中格详情】
const selectedGridDetail = computed(() => (
  getGridDemandDetail(demandSnapshot.value, props.selectedGrid?.gridId)
))

// 【计算流水线 ④：高需求 Top 5 榜单】
const topDemandGrids = computed(() => (
  buildTopDemandGrids(rawHexGridWgs84.value, demandSnapshot.value, { limit: 5 })
))

// 【计算流水线 ⑤：打包推送左侧栏上下文】
const panelContext = computed(() => ({
  gridDetail: selectedGridDetail.value,
  demandSnapshot: demandSnapshot.value,
  topDemandGrids: topDemandGrids.value,
  hexGridStats: hexGridStats.value,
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

const selectedServiceStation = computed(() => (
  serviceStationSummary.value.stations.find(item => item.id === selectedServiceStationId.value) || null
))

const selectedStationVoronoiMetrics = computed(() => (
  extractStationVoronoiMetrics(serviceVoronoiPayload.value, selectedServiceStationId.value)
))

const isSelectedStationOverlapPinned = computed(() => (
  Boolean(selectedServiceStationId.value) && pinnedOverlapStationIds.value.includes(selectedServiceStationId.value)
))

// 按充电站建立「本站泰森区/10分钟范围 → 内部 5 类 POI」空间索引
const stationPoiIndex = computed(() => (
  indexPoisByVoronoiStation(serviceVoronoiPayload.value, rawPoisWgs84.value)
))

const displayedSingleVoronoiIds = computed(() => {
  const ids = [...pinnedSingleVoronoiIds.value]
  if (ids.length === 0 && activeSingleVoronoiId.value) {
    ids.push(activeSingleVoronoiId.value)
  } else if (selectedServiceStationId.value && !ids.includes(selectedServiceStationId.value)) {
    ids.push(selectedServiceStationId.value)
  }
  return ids
})

const isSelectedStationSingleVoronoi = computed(() => (
  Boolean(selectedServiceStationId.value)
  && voronoiMode.value === 'single'
  && displayedSingleVoronoiIds.value.includes(selectedServiceStationId.value)
))

const isSelectedStationPoiVisible = computed(() => (
  Boolean(selectedServiceStationId.value) && visibleStationPoiIds.value.includes(selectedServiceStationId.value)
))

const selectedStationPoiCount = computed(() => (
  stationPoiIndex.value.get(selectedServiceStationId.value)?.count ?? 0
))

const activeSingleVoronoiSummary = computed(() => {
  const ids = displayedSingleVoronoiIds.value
  if (ids.length === 0) return null
  if (ids.length > 1) {
    return { multi: true, count: ids.length }
  }
  const sid = ids[0]
  const metrics = extractStationVoronoiMetrics(serviceVoronoiPayload.value, sid)
  const st = serviceStationSummary.value.stations.find(item => item.id === sid)
  const vorFeat = serviceVoronoiPayload.value?.voronoi?.features?.find(
    f => String(f?.properties?.stationId) === sid,
  )
  const name = st?.name || vorFeat?.properties?.stationName || '选中站点'
  return {
    multi: false,
    stationId: sid,
    name,
    hasVoronoiRegion: Boolean(metrics?.hasVoronoiRegion),
    areaKm2: metrics?.hasVoronoiRegion ? metrics.voronoiAreaKm2 : (metrics?.serviceAreaKm2 ?? null),
    poiCount: stationPoiIndex.value.get(sid)?.count ?? 0,
  }
})

const activeStationPoiTotalCount = computed(() => {
  let total = 0
  for (const sid of visibleStationPoiIds.value) {
    total += stationPoiIndex.value.get(sid)?.count ?? 0
  }
  return total
})

// 供「站点与POI控制」抽屉按站名搜索并逐站独立控制站标 / 单站泰森 / 本站 POI
const stationControlItems = computed(() => {
  const query = stationControlQuery.value.trim().toLowerCase()
  const voronoiMap = new Map()
  for (const feat of serviceVoronoiPayload.value?.voronoi?.features || []) {
    const sid = String(feat?.properties?.stationId || '')
    if (sid) voronoiMap.set(sid, feat.properties)
  }
  const areaMap = new Map()
  for (const feat of serviceVoronoiPayload.value?.stationServiceAreas?.features || []) {
    const sid = String(feat?.properties?.stationId || '')
    if (sid) areaMap.set(sid, feat.properties)
  }

  const list = []
  for (const st of serviceStationSummary.value.stations) {
    if (query && !st.name.toLowerCase().includes(query) && !String(st.address || '').toLowerCase().includes(query)) {
      continue
    }
    const vorProps = voronoiMap.get(st.id) || null
    const areaProps = areaMap.get(st.id) || null
    const poiEntry = stationPoiIndex.value.get(st.id)
    const hasVoronoiOrArea = Boolean(vorProps || areaProps)
    const markerVisible = isServiceStationMarkerVisible(st.id, st.statusKey, {
      visibleStatusKeys: visibleServiceStatusKeys.value,
      hiddenStationIds: hiddenServiceStationIds.value,
    })
    const singleVoronoiOn = voronoiMode.value === 'single' && displayedSingleVoronoiIds.value.includes(st.id)
    const poiOn = visibleStationPoiIds.value.includes(st.id)
    list.push({
      id: st.id,
      name: st.name,
      statusKey: st.statusKey,
      statusColor: st.statusColor,
      hasVoronoiRegion: Boolean(vorProps),
      hasVoronoiOrArea,
      areaKm2: vorProps?.areaKm2 ?? areaProps?.areaKm2 ?? null,
      poiCount: poiEntry?.count ?? 0,
      markerVisible,
      singleVoronoiOn,
      poiOn,
      isSelected: st.id === selectedServiceStationId.value,
    })
  }

  list.sort((a, b) => {
    const scoreA = (a.isSelected ? 8 : 0) + (a.singleVoronoiOn ? 4 : 0) + (a.poiOn ? 2 : 0) + (a.statusKey === 'available' ? 1 : 0)
    const scoreB = (b.isSelected ? 8 : 0) + (b.singleVoronoiOn ? 4 : 0) + (b.poiOn ? 2 : 0) + (b.statusKey === 'available' ? 1 : 0)
    if (scoreA !== scoreB) return scoreB - scoreA
    return (b.poiCount || 0) - (a.poiCount || 0)
  })
  return list
})

const voronoiMeta = computed(() => serviceVoronoiPayload.value?.metadata || null)

const selectedRoadDetail = computed(() => {
  if (!isMonitoringTab.value || !selectedRoadOsmId.value || !rawRoadSpeedsWgs84.value) return null
  const feat = rawRoadSpeedsWgs84.value.features?.find(
    f => String(f?.properties?.osmId) === selectedRoadOsmId.value,
  )
  return feat ? extractRoadFeatureScenarioView(feat, props.dayType, props.timePeriod) : null
})

const serviceModeNote = computed(() => {
  if (!isMonitoringTab.value) return ''
  if (serviceActiveMode.value === 'travel_time') {
    return `道路耗时（${props.travelTimeMinutes} 分钟基线）：按高德 TTI 着色，点击路段查速度与致堵依据。`
  }
  if (serviceActiveMode.value === 'trend') {
    return '运行趋势视图：点击站点查分时电价、可用率与 10 分钟路网能力标注。'
  }
  return ''
})

watch(
  [serviceStationSummary, selectedServiceStation, stationRoadAnnotations, mapLoaded, boundaryLoading, stationsLoading, stationsError],
  () => {
    emit('service-map-context', {
      mapLoaded: mapLoaded.value,
      loading: stationsLoading.value,
      error: stationsError.value,
      counts: serviceStationSummary.value.counts,
      stations: serviceStationSummary.value.stations,
      selectedStation: selectedServiceStation.value,
      stationRoadAnnotations: stationRoadAnnotations.value,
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

  const baseFill = getHexDemandFillStyle(demandIndex)
  const isSelected = props.selectedGrid?.gridId === gridId
  const isHovered = hoverGridId === gridId

  if (isSelected) {
    return {
      fillColor: '#f59e0b',
      fillOpacity: is3DMode.value ? 0.22 : Math.max(baseFill.fillOpacity, 0.34),
      strokeColor: '#d97706',
      strokeWeight: 2.8,
      strokeOpacity: 0.96,
      zIndex: 35,
    }
  }

  if (isHovered) {
    return {
      fillColor: '#0f766e',
      fillOpacity: Math.max(baseFill.fillOpacity, 0.28),
      strokeColor: isDarkBasemapActive ? '#5eead4' : '#0f766e',
      strokeWeight: 1.6,
      strokeOpacity: 0.9,
      zIndex: 30,
    }
  }

  return {
    fillColor: baseFill.fillColor,
    fillOpacity: baseFill.fillOpacity,
    strokeColor: isDarkBasemapActive ? '#5eead4' : '#0f766e',
    strokeWeight: 1,
    strokeOpacity: isDarkBasemapActive ? 0.62 : 0.45,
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
  if (!map) return
  currentZoom.value = map.getZoom()
  currentBearing.value = map.getRotation()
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

  // 卫星深底图下自动提亮魏都区外边界与六边形轮廓线
  const boundaryStrokeColor = cfg.isDarkBasemap ? '#2dd4bf' : '#0f766e'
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

// 切换高德官方全城 3D 建筑物模式：开启时倾斜视角并在远景时推进至 16 级近景让满城 3D 建筑立即可见
function toggle3DMode() {
  const next3D = !is3DMode.value
  is3DMode.value = next3D
  syncAmapDisplayLayers()
  if (!map) return

  if (next3D) {
    const currentZ = map.getZoom()
    if (currentZ < 15.2) {
      const targetWgs84 = props.selectedGrid?.centerLng != null && props.selectedGrid?.centerLat != null
        ? [props.selectedGrid.centerLng, props.selectedGrid.centerLat]
        : DEFAULT_3D_FOCUS_WGS84
      map.setZoomAndCenter(DEFAULT_3D_MIN_ZOOM, toMapCoordinate(targetWgs84, 'street'), false, 600)
    }
    map.setPitch(DEFAULT_3D_PITCH, false, 600)
    map.setRotation(DEFAULT_3D_ROTATION, false, 600)
    return
  }

  map.setPitch(0, false, 500)
  map.setRotation(0, false, 500)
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

function handleHexPolygonClick(gridId) {
  if (isMonitoringTab.value) return
  const summary = hexSummariesById.get(gridId)
  if (!summary) return
  lastHexClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
  userHasManuallyChangedGrid = true
  if (props.selectedGrid?.gridId === summary.gridId) {
    if (!calloutOpen.value) {
      calloutOpen.value = true
      scheduleSelectedGridProjection()
      return
    }
    calloutOpen.value = false
    emit('select-grid', null)
    return
  }
  calloutOpen.value = true
  emit('select-grid', summary)
}

// 地图底板点击兜底：当用户点在充电站圆点、POI 圆点或边界轮廓线上时，事件冒泡到 map 后仍能按坐标精准切换对应六边形
function handleMapClick(event) {
  if (!hexGridVisible.value || !rawHexGridWgs84.value || !event?.lnglat) return
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  if (now - lastHexClickTimestamp < 80) return
  const lng = typeof event.lnglat.getLng === 'function' ? event.lnglat.getLng() : event.lnglat.lng
  const lat = typeof event.lnglat.getLat === 'function' ? event.lnglat.getLat() : event.lnglat.lat
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
  const wgs84Point = fromMapCoordinate([lng, lat], 'street')
  const hit = findHexGridSummaryAtLngLat(rawHexGridWgs84.value, wgs84Point)
  if (hit?.gridId) {
    handleHexPolygonClick(hit.gridId)
  }
}

// 根据研究区边界与安全边长生成 WGS84 六边形网格，转为 GCJ-02 并用高德 Polygon 渲染
function rebuildHexGrid() {
  if (!map || !AMapRef || !rawBoundaryWgs84) return

  const clampedSide = clampHexSideLength(hexSideLengthM.value)
  hexSideLengthM.value = clampedSide

  const hexGridWgs84 = generateWeiduHexGrid(rawBoundaryWgs84, clampedSide)
  rawHexGridWgs84.value = hexGridWgs84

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
      bubble: false,
      visible: hexGridVisible.value,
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
    if (!hexGridVisible.value) {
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

  if (props.selectedGrid && props.selectedGrid.sideLengthM !== clampedSide) {
    emit('select-grid', null)
  }

  if (!autoSelectionMode && !userHasManuallyChangedGrid && !props.selectedGrid) {
    const locatedGrid = userLocationWgs84.value
      ? findHexGridSummaryAtLngLat(hexGridWgs84, userLocationWgs84.value)
      : null
    if (locatedGrid) {
      autoSelectionMode = 'location'
      emit('select-grid', locatedGrid)
    } else {
      const fallbackGrid = findHexGridSummaryAtLngLat(hexGridWgs84, WEIDU_CENTER_WGS84)
      if (fallbackGrid) {
        autoSelectionMode = 'fallback'
        emit('select-grid', fallbackGrid)
      }
    }
  }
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
    const displayGcj02GeoJSON = toMapGeoJSON(rawWgs84GeoJSON, 'street')

    if (boundaryPolygons.length > 0) {
      map.remove(boundaryPolygons)
      boundaryPolygons = []
    }

    const polygonPaths = extractPolygonPaths(displayGcj02GeoJSON)
    const boundaryStrokeColor = isDarkBasemapActive ? '#2dd4bf' : '#0f766e'
    // 将行政边界拆分为「底层浅填充 Polygon（zIndex=10，低于六边形避免拦截点击/悬停）」
    // +「顶层纯描边 Polyline（zIndex=40，无内部填充不遮挡六边形交互）」，兼顾边界清晰度与六边形可点击性
    boundaryPolygons = []
    for (const polyRings of polygonPaths) {
      boundaryPolygons.push(new AMapRef.Polygon({
        path: polyRings,
        fillColor: '#0f766e',
        fillOpacity: 0.04,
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
    if (boundaryBoundsGcj02 && !locating.value && !userLocationWgs84.value) {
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
  const visibleStatusKeys = visibleServiceStatusKeys.value
  const hiddenIds = hiddenServiceStationIds.value
  for (const item of stationMarkerItems) {
    if (monitoring) {
      const status = classifyServiceStation(item.feature)
      const isHighlightedSingle = serviceActiveMode.value === 'partition'
        && voronoiMode.value === 'single'
        && displayedSingleVoronoiIds.value.includes(item.stationId)
      item.marker.setOptions({
        radius: isHighlightedSingle ? 7.5 : (status.key === 'available' ? 6 : 5.5),
        fillColor: status.color,
        fillOpacity: 0.94,
        strokeColor: isHighlightedSingle ? '#0f172a' : '#ffffff',
        strokeWeight: isHighlightedSingle ? 2.2 : 1.8,
        zIndex: isHighlightedSingle ? 64 : (status.key === 'unavailable' ? 62 : 60),
        cursor: 'pointer',
        bubble: false,
      })
      const shouldShow = stationsVisible.value && isServiceStationMarkerVisible(item.stationId, status.key, {
        visibleStatusKeys,
        hiddenStationIds: hiddenIds,
      })
      if (shouldShow) item.marker.show()
      else item.marker.hide()
    } else {
      item.marker.setOptions({
        radius: 5.5,
        fillColor: '#0284c7',
        fillOpacity: 0.95,
        strokeColor: '#ffffff',
        strokeWeight: 1.8,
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
  if (!isMonitoringTab.value || !stationId) return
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
  if (!isMonitoringTab.value || serviceActiveMode.value === 'partition') {
    roadOverlayGroup.hide()
    return
  }
  roadOverlayGroup.show()
  const isTravelMode = serviceActiveMode.value === 'travel_time'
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

function clearStationPoiOverlays() {
  if (map && stationPoiOverlayGroup) {
    map.remove(stationPoiOverlayGroup)
  }
  stationPoiOverlayGroup = null
}

function clearHighlightOverlapOverlays() {
  if (map && highlightOverlapOverlayGroup) {
    map.remove(highlightOverlapOverlayGroup)
  }
  highlightOverlapOverlayGroup = null
}

function clearVoronoiOverlays() {
  if (map) {
    if (voronoiOverlayGroup) map.remove(voronoiOverlayGroup)
    if (overlapBandOverlayGroup) map.remove(overlapBandOverlayGroup)
    if (allOverlapAreaOverlayGroup) map.remove(allOverlapAreaOverlayGroup)
  }
  voronoiOverlayGroup = null
  overlapBandOverlayGroup = null
  allOverlapAreaOverlayGroup = null
  clearSingleVoronoiOverlays()
  clearHighlightOverlapOverlays()
  clearStationPoiOverlays()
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

// 单独绘制选中或指定充电站的 10 分钟泰森多边形（若紧邻主路站共享泰森格则自动回退绘出其 10 分钟独立服务面）
function syncSingleVoronoiPolygons() {
  clearSingleVoronoiOverlays()
  if (!map || !AMapRef || !isMonitoringTab.value || serviceActiveMode.value !== 'partition') return
  if (voronoiMode.value !== 'single') return
  const payload = serviceVoronoiPayload.value
  if (!payload) return

  const targetIds = displayedSingleVoronoiIds.value
  if (targetIds.length === 0) return

  const overlays = []
  targetIds.forEach((sid, idx) => {
    const vorFeat = payload.voronoi?.features?.find(f => String(f?.properties?.stationId) === sid) || null
    const areaFeat = payload.stationServiceAreas?.features?.find(f => String(f?.properties?.stationId) === sid) || null
    const targetFeat = vorFeat || areaFeat
    if (!targetFeat) return

    const isFocused = sid === selectedServiceStationId.value || targetIds.length === 1
    const accentColor = targetIds.length === 1 ? '#0f766e' : pickPinnedOverlapColor(idx)
    const fillColor = targetIds.length === 1 ? '#dbeafe' : accentColor
    const polys = buildAmapPolygonsFromFeature(
      targetFeat,
      {
        fillColor,
        fillOpacity: targetIds.length === 1 ? 0.48 : 0.24,
        strokeColor: isFocused ? '#1e293b' : accentColor,
        strokeWeight: isFocused ? 2.1 : 1.7,
        strokeOpacity: 0.92,
        strokeStyle: vorFeat ? 'solid' : 'dashed',
        lineJoin: 'round',
        zIndex: isFocused ? 24 : 21,
        cursor: 'pointer',
        bubble: false,
      },
      () => {
        if (!isMonitoringTab.value || !sid) return
        handleStationMarkerClick(sid)
      },
    )
    overlays.push(...polys)
  })

  if (overlays.length > 0) {
    singleVoronoiOverlayGroup = new AMapRef.OverlayGroup(overlays)
    map.add(singleVoronoiOverlayGroup)
  }
}

// 按用户逐站开关独立渲染各充电站泰森多边形内的 5 类需求 POI 点位
function syncStationPoiOverlays() {
  clearStationPoiOverlays()
  if (!map || !AMapRef || !isMonitoringTab.value) return
  const activeIds = visibleStationPoiIds.value
  if (activeIds.length === 0) return

  const index = stationPoiIndex.value
  const markers = []
  const seenPoiKeys = new Set()

  for (const sid of activeIds) {
    const entry = index.get(sid)
    if (!entry || !entry.poiFeatures.length) continue
    for (const poiFeat of entry.poiFeatures) {
      const coords = poiFeat?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      const key = String(poiFeat?.properties?.id || `${coords[0]},${coords[1]}`)
      if (seenPoiKeys.has(key)) continue
      seenPoiKeys.add(key)

      const category = poiFeat?.properties?.category || 'public'
      const color = POI_COLOR_BY_CATEGORY[category] || '#0284c7'
      const gcj = toMapCoordinate(coords, 'street')
      markers.push(new AMapRef.CircleMarker({
        center: gcj,
        radius: 4.4,
        fillColor: color,
        fillOpacity: 0.92,
        strokeColor: '#ffffff',
        strokeWeight: 1.2,
        zIndex: 55,
        bubble: true,
      }))
    }
  }

  if (markers.length > 0) {
    stationPoiOverlayGroup = new AMapRef.OverlayGroup(markers)
    map.add(stationPoiOverlayGroup)
  }
}

function syncHighlightOverlapPolygons() {
  clearHighlightOverlapOverlays()
  if (!map || !AMapRef || !isMonitoringTab.value || serviceActiveMode.value !== 'partition') return
  const payload = serviceVoronoiPayload.value
  const areas = payload?.stationServiceAreas?.features
  if (!Array.isArray(areas) || areas.length === 0) return

  const pinnedIds = pinnedOverlapStationIds.value
  const selectedId = selectedServiceStationId.value
  const targetIds = []
  for (const pid of pinnedIds) {
    if (!targetIds.includes(pid)) targetIds.push(pid)
  }
  // 在「全区泰森 / 可重叠范围」下点击站点自动叠加其完整 10 分钟虚线范围；
  // 在「单站泰森」下仅在用户显式固定「叠图对比」时叠加外圈，避免遮挡单站泰森多边形本身
  if (selectedId && voronoiMode.value !== 'single' && !targetIds.includes(selectedId)) {
    targetIds.push(selectedId)
  }
  if (targetIds.length === 0) return

  const overlays = []
  targetIds.forEach((sid, idx) => {
    const feat = areas.find(f => String(f?.properties?.stationId) === sid)
    if (!feat) return
    const isCurrentSelected = sid === selectedId
    const color = isCurrentSelected && !pinnedIds.includes(sid)
      ? '#0f766e'
      : pickPinnedOverlapColor(idx)
    const polys = buildAmapPolygonsFromFeature(feat, {
      fillColor: color,
      fillOpacity: isCurrentSelected ? 0.22 : 0.16,
      strokeColor: color,
      strokeWeight: isCurrentSelected ? 2.3 : 1.9,
      strokeOpacity: 0.96,
      strokeStyle: isCurrentSelected ? 'dashed' : 'solid',
      lineJoin: 'round',
      zIndex: isCurrentSelected ? 42 : 40,
      bubble: true,
    })
    overlays.push(...polys)
  })

  if (overlays.length > 0) {
    highlightOverlapOverlayGroup = new AMapRef.OverlayGroup(overlays)
    map.add(highlightOverlapOverlayGroup)
  }
}

function syncVoronoiVisibility() {
  const showPartition = isMonitoringTab.value && serviceActiveMode.value === 'partition'
  if (voronoiOverlayGroup) {
    if (showPartition && voronoiMode.value === 'voronoi') voronoiOverlayGroup.show()
    else voronoiOverlayGroup.hide()
  }
  if (overlapBandOverlayGroup) {
    if (showPartition && voronoiMode.value === 'overlap') overlapBandOverlayGroup.show()
    else overlapBandOverlayGroup.hide()
  }
  if (allOverlapAreaOverlayGroup) {
    if (showPartition && voronoiMode.value === 'overlap') allOverlapAreaOverlayGroup.show()
    else allOverlapAreaOverlayGroup.hide()
  }
  syncSingleVoronoiPolygons()
  syncHighlightOverlapPolygons()
  syncStationPoiOverlays()
  syncStationMarkerStyles()
}

function rebuildVoronoiPolygonsIfReady() {
  if (!map || !AMapRef || !serviceVoronoiPayload.value) return
  clearVoronoiOverlays()
  const payload = serviceVoronoiPayload.value

  // 1. 10 分钟平滑路网泰森分区（浅蓝/淡青半透明素雅面 + 干脆深色细边界，零像素锯齿）
  const voronoiPolys = []
  for (const feat of payload.voronoi?.features || []) {
    const sid = String(feat?.properties?.stationId || '')
    const fillColor = feat?.properties?.fillColor || '#dbeafe'
    const polys = buildAmapPolygonsFromFeature(
      feat,
      {
        fillColor,
        fillOpacity: 0.44,
        strokeColor: '#1e293b',
        strokeWeight: 1.35,
        strokeOpacity: 0.82,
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
        poly.setOptions({ fillOpacity: 0.62, strokeWeight: 1.85, strokeColor: '#0f172a' })
      })
      poly.on('mouseout', () => {
        poly.setOptions({ fillOpacity: 0.44, strokeWeight: 1.35, strokeColor: '#1e293b' })
      })
    }
    voronoiPolys.push(...polys)
  }
  voronoiOverlayGroup = new AMapRef.OverlayGroup(voronoiPolys)
  map.add(voronoiOverlayGroup)

  // 2. 光滑 5 档重叠覆盖深度面（1–5 站至 71+ 站，无栅格方块锯齿）
  const bandPolys = []
  for (const feat of payload.overlapBands?.features || []) {
    const color = feat?.properties?.color || '#38bdf8'
    const polys = buildAmapPolygonsFromFeature(feat, {
      fillColor: color,
      fillOpacity: 0.42,
      strokeColor: '#ffffff',
      strokeWeight: 1.0,
      strokeOpacity: 0.7,
      lineJoin: 'round',
      zIndex: 16,
      bubble: true,
    })
    bandPolys.push(...polys)
  }
  overlapBandOverlayGroup = new AMapRef.OverlayGroup(bandPolys)
  map.add(overlapBandOverlayGroup)

  // 3. 全部可用站光滑 10 分钟等时圈极淡背景包络（保持画面通透，避免 168 站线条堆叠成一团；点选与叠图对比时清晰高亮）
  const allAreaPolys = []
  for (const feat of payload.stationServiceAreas?.features || []) {
    const polys = buildAmapPolygonsFromFeature(feat, {
      fillColor: '#0284c7',
      fillOpacity: 0,
      strokeColor: '#0f766e',
      strokeWeight: 0.65,
      strokeOpacity: 0.08,
      lineJoin: 'round',
      zIndex: 19,
      bubble: true,
    })
    allAreaPolys.push(...polys)
  }
  allOverlapAreaOverlayGroup = new AMapRef.OverlayGroup(allAreaPolys)
  map.add(allOverlapAreaOverlayGroup)

  if (!activeSingleVoronoiId.value) {
    activeSingleVoronoiId.value = pickDefaultSingleVoronoiStationId(payload)
  }

  syncVoronoiVisibility()
}

async function loadServiceVoronoiData({ force = false } = {}) {
  const scenarioKey = buildRoadScenarioKey(props.dayType, props.timePeriod)
  if (force) {
    voronoiCacheByScenario.delete(scenarioKey)
  }

  const cached = voronoiCacheByScenario.get(scenarioKey)
  if (cached) {
    serviceVoronoiPayload.value = cached
    rebuildVoronoiPolygonsIfReady()
    return
  }

  voronoiAbortController?.abort()
  const controller = new AbortController()
  voronoiAbortController = controller

  try {
    const payload = await fetchServiceVoronoi(scenarioKey, { signal: controller.signal })
    if (controller.signal.aborted || isUnmounted) return
    voronoiCacheByScenario.set(scenarioKey, payload)
    serviceVoronoiPayload.value = payload
    rebuildVoronoiPolygonsIfReady()
  } catch (error) {
    if (error?.name === 'AbortError') return
    console.warn('[ChargeLink] 加载 10 分钟路网泰森分区失败：', error?.message)
  }
}

function toggleSingleVoronoiStation(stationId) {
  const sid = String(stationId || '')
  if (!sid) return
  if (voronoiMode.value !== 'single') {
    voronoiMode.value = 'single'
    activeSingleVoronoiId.value = sid
    if (!pinnedSingleVoronoiIds.value.includes(sid)) {
      pinnedSingleVoronoiIds.value = [sid]
    }
    syncVoronoiVisibility()
    return
  }
  if (pinnedSingleVoronoiIds.value.includes(sid)) {
    pinnedSingleVoronoiIds.value = pinnedSingleVoronoiIds.value.filter(id => id !== sid)
    if (activeSingleVoronoiId.value === sid) {
      activeSingleVoronoiId.value = pinnedSingleVoronoiIds.value[0] || ''
    }
  } else {
    pinnedSingleVoronoiIds.value = [...pinnedSingleVoronoiIds.value, sid]
    activeSingleVoronoiId.value = sid
  }
  syncVoronoiVisibility()
}

function clearPinnedSingleVoronoi() {
  pinnedSingleVoronoiIds.value = []
  activeSingleVoronoiId.value = selectedServiceStationId.value
    || pickDefaultSingleVoronoiStationId(serviceVoronoiPayload.value)
  syncVoronoiVisibility()
}

function toggleStationPoiVisibility(stationId) {
  const sid = String(stationId || '')
  if (!sid) return
  if (visibleStationPoiIds.value.includes(sid)) {
    visibleStationPoiIds.value = visibleStationPoiIds.value.filter(id => id !== sid)
  } else {
    visibleStationPoiIds.value = [...visibleStationPoiIds.value, sid]
  }
  syncStationPoiOverlays()
}

function clearVisibleStationPois() {
  visibleStationPoiIds.value = []
  syncStationPoiOverlays()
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

function toggleSingleStationMarkerVisibility(stationId) {
  const sid = String(stationId || '')
  if (!sid) return
  if (hiddenServiceStationIds.value.includes(sid)) {
    hiddenServiceStationIds.value = hiddenServiceStationIds.value.filter(id => id !== sid)
  } else {
    hiddenServiceStationIds.value = [...hiddenServiceStationIds.value, sid]
  }
  syncStationMarkerStyles()
}

function showAllServiceStationMarkers() {
  visibleServiceStatusKeys.value = ['available', 'unavailable', 'review']
  hiddenServiceStationIds.value = []
  syncStationMarkerStyles()
}

function togglePinOverlapStation(stationId) {
  const sid = String(stationId || '')
  if (!sid) return
  if (pinnedOverlapStationIds.value.includes(sid)) {
    pinnedOverlapStationIds.value = pinnedOverlapStationIds.value.filter(id => id !== sid)
  } else {
    pinnedOverlapStationIds.value = [...pinnedOverlapStationIds.value, sid]
  }
  syncHighlightOverlapPolygons()
}

function clearPinnedOverlapStations() {
  pinnedOverlapStationIds.value = []
  syncHighlightOverlapPolygons()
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
  if (!map || !Array.isArray(coords) || coords.length < 2) return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15),
    toMapCoordinate(coords, 'street'),
    false,
    550,
  )
}

watch(
  [() => props.dayType, () => props.timePeriod, serviceActiveMode, isMonitoringTab],
  () => {
    syncRoadNetworkStyles()
    syncVoronoiVisibility()
    if (isMonitoringTab.value) {
      void loadServiceVoronoiData()
    }
  },
)

watch(
  [voronoiMode, selectedServiceStationId, activeSingleVoronoiId, pinnedSingleVoronoiIds],
  () => {
    syncVoronoiVisibility()
  },
)

watch([stationPoiIndex, visibleStationPoiIds], () => {
  syncStationPoiOverlays()
})

watch([visibleServiceStatusKeys, hiddenServiceStationIds], () => {
  syncStationMarkerStyles()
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
    hexGridVisible.value = savedDemandHexVisible
    for (const polygon of hexPolygonsById.values()) {
      if (savedDemandHexVisible) polygon.show()
      else polygon.hide()
    }
    selectedServiceStationId.value = ''
    selectedRoadOsmId.value = ''
    pinnedOverlapStationIds.value = []
    pinnedSingleVoronoiIds.value = []
    visibleStationPoiIds.value = []
    stationControlPanelOpen.value = false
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
    const rawWgs84Stations = await fetchWeiduStations({ signal: controller.signal })
    if (controller.signal.aborted || isUnmounted) return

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
          fillColor: '#0284c7',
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
  if (!map) return
  if (fitDistrictBounds({ immediate: false })) return
  map.setZoomAndCenter(DEFAULT_MAP_ZOOM, toMapCoordinate(WEIDU_CENTER_WGS84, 'street'), false, 500)
  map.setPitch(is3DMode.value ? DEFAULT_3D_PITCH : 0, false, 450)
  map.setRotation(is3DMode.value ? DEFAULT_3D_ROTATION : 0, false, 450)
}

function resetNorthBearing() {
  if (!map) return
  map.setRotation(0, false, 300)
  if (!is3DMode.value) {
    map.setPitch(0, false, 300)
  }
}

function zoomInMap() {
  if (!map) return
  map.zoomIn()
}

function zoomOutMap() {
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
  if (!map || typeof station?.lng !== 'number' || typeof station?.lat !== 'number') return
  map.setZoomAndCenter(
    Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15.5),
    toMapCoordinate([station.lng, station.lat], 'street'),
    false,
    500,
  )
}

function focusGrid(gridSummary) {
  if (!gridSummary) return
  userHasManuallyChangedGrid = true
  calloutOpen.value = true
  emit('select-grid', gridSummary)
  if (!map || typeof gridSummary.centerLng !== 'number' || typeof gridSummary.centerLat !== 'number') return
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

defineExpose({
  focusGrid,
  focusStation,
  focusServiceStation,
  focusRoad,
  setServiceMapMode,
  clearServiceStation: clearSelectedServiceStation,
  retryPois: loadWeiduPois,
  retryStations: loadWeiduStations,
})

// 【生命周期 1：组件挂载并异步加载高德 JS API 2.0】
onMounted(async () => {
  if (!mapContainerEl.value) return

  if (mapStageEl.value) {
    mapStageSize.value = {
      width: mapStageEl.value.clientWidth || 800,
      height: mapStageEl.value.clientHeight || 540,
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

    // 左下角挂载高德原生公制比例尺（放在高德 logo 上方，与图例卡片错开不重叠）
    if (AMap.Scale) {
      scaleControl = new AMap.Scale({
        position: { bottom: '32px', left: '12px' },
      })
      map.addControl(scaleControl)
    }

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
    map.on('click', handleMapClick)

    // 打开页面并发启动：定位当前位置 + 边界与网格 + POI + 充电站（服务监控页签同步载入路网与 10 分钟泰森分区）
    locateUser({ isInitial: true })
    void loadWeiduBoundary()
    void loadWeiduPois()
    void loadWeiduStations()
    if (isMonitoringTab.value) {
      void loadServiceRoadData()
      void loadServiceVoronoiData()
    }
    rebuildRoadPolylinesIfReady()
    rebuildVoronoiPolygonsIfReady()

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (mapStageEl.value) {
          mapStageSize.value = {
            width: mapStageEl.value.clientWidth || 800,
            height: mapStageEl.value.clientHeight || 540,
          }
        }
        map?.resize?.()
        updateSelectedGridProjection()
        updateSelectedServiceStationProjection()
      })
      resizeObserver.observe(mapContainerEl.value)
    }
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
  if (projectionRafId !== null) {
    cancelAnimationFrame(projectionRafId)
    projectionRafId = null
  }
  locationAbortController.abort()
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
  rawHexGridWgs84.value = null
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
    clearHexGridOverlays()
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
  scaleControl = null
})
</script>

<template>
  <section class="demand-map-card" :aria-label="isMonitoringTab ? '服务与监控地图' : '需求地图'">
    <header class="card-toolbar">
      <div class="toolbar-left">
        <h2 class="card-title">{{ isMonitoringTab ? '服务与监控地图' : '需求地图' }}</h2>
        <div
          v-if="isMonitoringTab"
          class="mode-switch"
          role="tablist"
          aria-label="服务地图视角"
        >
          <button
            v-for="mode in SERVICE_MAP_MODES"
            :key="mode.key"
            type="button"
            role="tab"
            class="mode-btn"
            :class="{ 'is-active': serviceActiveMode === mode.key }"
            :aria-selected="serviceActiveMode === mode.key"
            @click="serviceActiveMode = mode.key"
          >
            {{ mode.label }}
          </button>
        </div>
        <div
          v-else
          class="mode-switch"
          role="tablist"
          aria-label="地图展示模式"
        >
          <button
            v-for="mode in MAP_MODES"
            :key="mode.key"
            type="button"
            role="tab"
            class="mode-btn"
            :class="{ 'is-active': activeMode === mode.key }"
            :aria-selected="activeMode === mode.key"
            @click="selectMapMode(mode.key)"
          >
            {{ mode.label }}
          </button>
        </div>
      </div>

      <div class="toolbar-right">
        <!-- 服务监控模式显示固定研究车程阈值徽标；需求分析模式显示六边形边长调节控件组 -->
        <span
          v-if="isMonitoringTab"
          class="threshold-badge"
          title="固定研究车程阈值"
        >
          {{ props.travelTimeMinutes }} 分钟车程
        </span>
        <label v-else class="hex-size-control" title="调整正六边形网格边长">
          <span class="control-label">网格边长</span>
          <input
            type="range"
            class="hex-range"
            aria-label="网格边长滑块"
            :min="HEX_SIDE_MIN_M"
            :max="HEX_SIDE_MAX_M"
            :step="HEX_SIDE_STEP_M"
            :value="hexSideLengthM"
            @input="handleHexSideInput"
          />
          <input
            type="number"
            class="hex-number"
            aria-label="网格边长数值"
            :min="HEX_SIDE_MIN_M"
            :max="HEX_SIDE_MAX_M"
            :step="HEX_SIDE_STEP_M"
            :value="hexSideLengthM"
            @change="handleHexSideInput"
          />
          <span class="control-unit">m</span>
        </label>

        <MapLayerControl
          :basemap-visible="basemapVisible"
          :basemap-label="activeBasemapLabel"
          :boundary-visible="boundaryVisible"
          :hex-grid-visible="hexGridVisible"
          :stations-visible="stationsVisible"
          :stations-loading="stationsLoading"
          :stations-error="stationsError"
          :total-station-count="stationTotalCount"
          :poi-visible="poiVisible"
          :poi-loading="poiLoading"
          :poi-error="poiError"
          :poi-categories="poiCategoryItems"
          :total-poi-count="poiTotalCount"
          @toggle-basemap="toggleBasemapVisibility"
          @toggle-boundary="toggleBoundaryVisibility"
          @toggle-hex-grid="toggleHexGridVisibility"
          @toggle-stations="toggleStationsVisibility"
          @retry-stations="loadWeiduStations"
          @toggle-poi-all="togglePoiVisibility"
          @toggle-poi-category="togglePoiCategory"
          @retry-pois="loadWeiduPois"
        />

        <button
          type="button"
          class="toolbar-btn toolbar-icon-btn"
          title="复位魏都区"
          aria-label="复位魏都区"
          @click="resetDistrictView"
        >
          <svg class="globe-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.35" />
            <ellipse cx="8" cy="8" rx="2.9" ry="6" stroke="currentColor" stroke-width="1.2" />
            <path
              d="M2.4 6h11.2M2.4 10h11.2"
              stroke="currentColor"
              stroke-width="1.15"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>
    </header>

    <div ref="mapStageEl" class="map-stage">
      <div ref="mapContainerEl" class="map-canvas"></div>

      <HexGridCalloutPopup
        v-if="!isMonitoringTab && props.selectedGrid && calloutOpen"
        :selected-grid="props.selectedGrid"
        :grid-detail="selectedGridDetail"
        :district-owner-total="demandSnapshot?.districtOwnerScale?.totalVehicles ?? null"
        :global-peak="demandSnapshot?.globalPeak ?? null"
        :pois-loading="poiLoading"
        :pois-error="poiError"
        :stations-loading="stationsLoading"
        :stations-error="stationsError"
        :zoom="currentZoom"
        :target-point="selectedGridPixelPoint"
        :stage-size="mapStageSize"
        @close="closeCalloutPopup"
        @retry-pois="loadWeiduPois"
        @retry-stations="loadWeiduStations"
      />

      <!-- 服务监控模式：右侧按需弹出选中站点的真实条件详情卡（支持自由拖拽、电话线连接、单站泰森、本站POI与叠图对比） -->
      <ServiceStationPopover
        v-if="isMonitoringTab && selectedServiceStation"
        :station="selectedServiceStation"
        :time-period="props.timePeriod"
        :target-point="selectedServiceStationPixelPoint"
        :stage-size="mapStageSize"
        :voronoi-metrics="selectedStationVoronoiMetrics"
        :is-overlap-pinned="isSelectedStationOverlapPinned"
        :is-single-voronoi-active="isSelectedStationSingleVoronoi"
        :is-station-poi-visible="isSelectedStationPoiVisible"
        :station-poi-count="selectedStationPoiCount"
        @close="clearSelectedServiceStation"
        @focus-station="focusServiceStation"
        @toggle-pin-overlap="togglePinOverlapStation"
        @toggle-single-voronoi="toggleSingleVoronoiStation"
        @toggle-station-poi="toggleStationPoiVisibility"
      />

      <!-- 服务分区模式：10 分钟纯道路耗时（不计排队）单站泰森 / 全区泰森 / 可重叠范围 + 分站POI控制 -->
      <div
        v-if="isMonitoringTab && serviceActiveMode === 'partition'"
        class="voronoi-control-bar"
        role="region"
        aria-label="10 分钟服务分区与分站POI控制"
      >
        <div class="voronoi-seg-group" role="tablist" aria-label="覆盖范围视图">
          <button
            v-for="item in SERVICE_VORONOI_MODES"
            :key="item.key"
            type="button"
            role="tab"
            class="voronoi-seg-btn"
            :class="{ 'is-active': voronoiMode === item.key }"
            :aria-selected="voronoiMode === item.key"
            @click="voronoiMode = item.key"
          >
            {{ item.label }}
          </button>
        </div>

        <button
          type="button"
          class="voronoi-panel-trigger"
          :class="{ 'is-open': stationControlPanelOpen || visibleStationPoiIds.length > 0 || hiddenServiceStationIds.length > 0 }"
          aria-label="按充电站单独控制泰森多边形与POI点位"
          @click="stationControlPanelOpen = !stationControlPanelOpen"
        >
          <span>站点与POI</span>
          <span v-if="visibleStationPoiIds.length > 0" class="voronoi-trigger-badge">
            {{ visibleStationPoiIds.length }}
          </span>
          <span aria-hidden="true">{{ stationControlPanelOpen ? '▴' : '▾' }}</span>
        </button>

        <span v-if="voronoiMode === 'single' && activeSingleVoronoiSummary" class="voronoi-meta-stat">
          <template v-if="activeSingleVoronoiSummary.multi">
            已绘 {{ activeSingleVoronoiSummary.count }} 座单站泰森（无排队）
          </template>
          <template v-else>
            {{ activeSingleVoronoiSummary.name.slice(0, 12) }} ·
            {{ activeSingleVoronoiSummary.areaKm2 != null ? `${activeSingleVoronoiSummary.areaKm2} km²` : '10分可达' }}
            · {{ activeSingleVoronoiSummary.poiCount }} POI
          </template>
        </span>
        <span v-else-if="voronoiMeta" class="voronoi-meta-stat">
          {{ voronoiMeta.availableStationCount }}站 · 覆盖{{ voronoiMeta.coveredAreaPct }}%（无排队）
        </span>

        <button
          v-if="pinnedSingleVoronoiIds.length > 1"
          type="button"
          class="voronoi-clear-pin-btn"
          title="恢复仅绘制当前单个站点的泰森多边形"
          @click="clearPinnedSingleVoronoi"
        >
          单站 {{ pinnedSingleVoronoiIds.length }} ×
        </button>
        <button
          v-if="visibleStationPoiIds.length > 0"
          type="button"
          class="voronoi-clear-pin-btn is-poi"
          title="清空所有已单独开启的充电站POI点位"
          @click="clearVisibleStationPois"
        >
          已显POI {{ visibleStationPoiIds.length }} 站 ×
        </button>
        <button
          v-if="pinnedOverlapStationIds.length > 0"
          type="button"
          class="voronoi-clear-pin-btn"
          title="清除所有已固定叠图对比的站点范围"
          @click="clearPinnedOverlapStations"
        >
          已叠图 {{ pinnedOverlapStationIds.length }} 站 ×
        </button>

        <!-- 折叠抽屉：逐站独立控制不同充电站的站标点位、单站泰森多边形与本站5类POI点位显示 -->
        <aside
          v-if="stationControlPanelOpen"
          class="station-control-popover"
          aria-label="分站泰森与POI点位独立控制面板"
        >
          <div class="scp-head">
            <strong class="scp-title">分站泰森与 POI 独立控制</strong>
            <button
              type="button"
              class="scp-close"
              aria-label="关闭分站控制面板"
              @click="stationControlPanelOpen = false"
            >
              ×
            </button>
          </div>
          <div class="scp-search-row">
            <input
              v-model="stationControlQuery"
              type="search"
              class="scp-search-input"
              placeholder="搜索充电站名称或地址…"
              aria-label="按名称筛选充电站"
            />
          </div>
          <div class="scp-quick-row">
            <button
              type="button"
              class="scp-quick-btn"
              @click="showAllServiceStationMarkers"
            >
              全显站标
            </button>
            <button
              type="button"
              class="scp-quick-btn"
              @click="clearPinnedSingleVoronoi"
            >
              重置单站
            </button>
            <button
              type="button"
              class="scp-quick-btn"
              :disabled="visibleStationPoiIds.length === 0"
              @click="clearVisibleStationPois"
            >
              清空POI
            </button>
          </div>
          <div class="scp-list" role="list">
            <div
              v-for="item in stationControlItems"
              :key="item.id"
              class="scp-item"
              :class="{ 'is-selected': item.isSelected }"
              role="listitem"
            >
              <button
                type="button"
                class="scp-station-btn"
                :title="item.name"
                @click="handleStationMarkerClick(item.id)"
              >
                <span class="scp-dot" :style="{ backgroundColor: item.statusColor }"></span>
                <span class="scp-name">{{ item.name }}</span>
                <span class="scp-sub">
                  {{ item.areaKm2 != null ? `${item.areaKm2}km²` : '非可用' }} · {{ item.poiCount }}POI
                </span>
              </button>
              <div class="scp-toggles">
                <button
                  type="button"
                  class="scp-chip"
                  :class="{ 'is-on': item.markerVisible }"
                  title="单独控制该充电站自身点位显示/隐藏"
                  @click="toggleSingleStationMarkerVisibility(item.id)"
                >
                  站标
                </button>
                <button
                  type="button"
                  class="scp-chip is-voronoi"
                  :class="{ 'is-on': item.singleVoronoiOn }"
                  :disabled="!item.hasVoronoiOrArea"
                  title="单独绘制/取消该站的 10 分钟泰森多边形"
                  @click="toggleSingleVoronoiStation(item.id)"
                >
                  泰森
                </button>
                <button
                  type="button"
                  class="scp-chip is-poi"
                  :class="{ 'is-on': item.poiOn }"
                  :disabled="item.poiCount === 0"
                  title="单独显示/隐藏该站泰森范围内的 5 类需求 POI 点位"
                  @click="toggleStationPoiVisibility(item.id)"
                >
                  POI
                </button>
              </div>
            </div>
            <div v-if="stationControlItems.length === 0" class="scp-empty">
              未找到匹配的充电站
            </div>
          </div>
        </aside>
      </div>

      <!-- 服务监控模式：道路耗时/运行趋势口径提示 -->
      <div v-if="serviceModeNote" class="mode-notice-pill" role="status">
        {{ serviceModeNote }}
      </div>

      <!-- 服务监控模式：点击任意路段弹出速度规划与致堵依据 -->
      <aside v-if="isMonitoringTab && selectedRoadDetail" class="road-inspect-pill" aria-label="选中路段运行详情">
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
          <span>自由流 {{ selectedRoadDetail.freeFlowKmh }} → 当前 {{ selectedRoadDetail.speedKmh }} km/h</span>
          <span>TTI {{ selectedRoadDetail.tti.toFixed(2) }}</span>
        </div>
        <div v-if="selectedRoadDetail.reasons.length" class="road-inspect-reasons">
          {{ selectedRoadDetail.reasons.join(' · ') }}
        </div>
      </aside>

      <!-- 左上角地图搜索联想框 -->
      <MapSearchBox
        :hex-grid-wgs84="rawHexGridWgs84"
        :spatial-index="spatialGridIndex"
        :demand-snapshot="demandSnapshot"
        :disabled="!mapLoaded"
        @select-suggestion="handleSelectSearchSuggestion"
      />

      <!-- 左下角纵向图例：服务监控纵向排列站点（可点选显隐）、泰森/重叠/路况与分站POI图例 -->
      <div
        v-if="isMonitoringTab"
        class="service-legend-bar"
        aria-label="服务监控地图纵向图例"
      >
        <div class="service-legend-section">
          <span class="service-legend-title">充电站点</span>
          <button
            type="button"
            class="service-legend-entry is-toggle"
            :class="{ 'is-muted': !visibleServiceStatusKeys.includes('available') }"
            title="点击切换可用充电站点位显示/隐藏"
            @click="toggleServiceStatusVisibility('available')"
          >
            <span class="service-legend-dot" :style="{ backgroundColor: SERVICE_STATION_STATUS.available.color }"></span>
            <span>可用 ({{ serviceStationSummary.counts.available }})</span>
          </button>
          <button
            type="button"
            class="service-legend-entry is-toggle"
            :class="{ 'is-muted': !visibleServiceStatusKeys.includes('unavailable') }"
            title="点击切换停运/非公开站点位显示/隐藏"
            @click="toggleServiceStatusVisibility('unavailable')"
          >
            <span class="service-legend-dot" :style="{ backgroundColor: SERVICE_STATION_STATUS.unavailable.color }"></span>
            <span>停运 ({{ serviceStationSummary.counts.unavailable }})</span>
          </button>
          <button
            type="button"
            class="service-legend-entry is-toggle"
            :class="{ 'is-muted': !visibleServiceStatusKeys.includes('review') }"
            title="点击切换区外/待核站点位显示/隐藏"
            @click="toggleServiceStatusVisibility('review')"
          >
            <span class="service-legend-dot" :style="{ backgroundColor: SERVICE_STATION_STATUS.review.color }"></span>
            <span>区外 ({{ serviceStationSummary.counts.review }})</span>
          </button>
        </div>

        <span class="service-legend-divider" aria-hidden="true"></span>

        <div v-if="serviceActiveMode === 'partition' && voronoiMode === 'single'" class="service-legend-section">
          <span class="service-legend-title">10分纯车程</span>
          <span class="service-legend-entry">
            <span class="service-legend-swatch is-voronoi-single"></span>
            <span>单站泰森多边形</span>
          </span>
          <span class="service-legend-entry">
            <span class="service-legend-swatch is-overlap-outline"></span>
            <span>10分可重叠范围</span>
          </span>
        </div>

        <div v-else-if="serviceActiveMode === 'partition' && voronoiMode === 'voronoi'" class="service-legend-section">
          <span class="service-legend-title">10分纯车程</span>
          <span class="service-legend-entry">
            <span class="service-legend-swatch is-voronoi"></span>
            <span>全区泰森分区</span>
          </span>
          <span class="service-legend-entry">
            <span class="service-legend-swatch is-overlap-outline"></span>
            <span>选中/叠图范围</span>
          </span>
        </div>

        <div v-else-if="serviceActiveMode === 'partition' && voronoiMode === 'overlap'" class="service-legend-section">
          <span class="service-legend-title">10分重叠站数</span>
          <span
            v-for="band in OVERLAP_DEPTH_LEGEND"
            :key="band.key"
            class="service-legend-entry"
          >
            <span class="service-legend-swatch" :style="{ backgroundColor: band.color }"></span>
            <span>{{ band.label }}</span>
          </span>
        </div>

        <div v-else class="service-legend-section">
          <span class="service-legend-title">路况（TTI）</span>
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

        <template v-if="visibleStationPoiIds.length > 0">
          <span class="service-legend-divider" aria-hidden="true"></span>
          <div class="service-legend-section">
            <span class="service-legend-title">本站 POI ({{ activeStationPoiTotalCount }})</span>
            <span
              v-for="cat in POI_CATEGORIES"
              :key="cat.id"
              class="service-legend-entry"
            >
              <span class="service-legend-dot is-poi-dot" :style="{ backgroundColor: cat.color }"></span>
              <span>{{ cat.label }}</span>
            </span>
          </div>
        </template>
      </div>
      <MapLegendControl
        v-else
        :mounted-ready="mapMounted"
        :boundary-visible="boundaryVisible"
        :hex-grid-visible="hexGridVisible"
        :hex-side-length-m="hexSideLengthM"
        :selected-grid-summary="legendSelectedSummary"
        :stations-visible="stationsVisible"
        :station-total-count="stationTotalCount"
        :has-user-location="!!userLocationWgs84 && !locationError"
        :active-poi-categories="activePoiLegendCategories"
      />

      <!-- 右上角控件竖排组：正北方向按钮 + 下方统一样式的定位按钮 -->
      <div class="map-top-right-controls">
        <button
          type="button"
          class="map-tool-btn"
          title="点击重置正北方向"
          aria-label="重置正北方向"
          @click="resetNorthBearing"
        >
          <span class="compass-text">N</span>
          <span class="compass-arrow" :style="compassStyle" aria-hidden="true">↑</span>
        </button>

        <button
          type="button"
          class="map-tool-btn locate-map-btn"
          :class="{ 'is-active': !!userLocationWgs84 && !locationError, 'is-locating': locating }"
          :disabled="locating"
          :title="locating ? '正在获取当前位置…' : '定位到我当前所在位置'"
          aria-label="定位当前位置"
          @click="handleLocateClick"
        >
          <svg class="locate-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="4.5" stroke="currentColor" stroke-width="1.3" />
            <circle cx="8" cy="8" r="1.5" fill="currentColor" />
            <path
              d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </div>

      <!-- 右下角控件竖排组：仿高德底图图层切换器 + 2D/3D 高德建筑切换按钮，紧贴放大/缩小控件正上方 -->
      <div class="map-bottom-right-controls">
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
          class="map-3d-btn"
          :class="{ 'is-active': is3DMode }"
          :title="is3DMode ? '当前已开启高德 3D 建筑模式，点击切回 2D 平面视角' : '切换至高德 3D 倾斜视角并展示全城 3D 建筑楼块'"
          :aria-label="is3DMode ? '切回 2D 平面视图' : '开启 3D 建筑图层'"
          :aria-pressed="is3DMode"
          @click="toggle3DMode"
        >
          {{ is3DMode ? '3D' : '2D' }}
        </button>

        <div class="zoom-controls" aria-label="地图缩放控制">
          <button
            type="button"
            class="zoom-btn"
            title="放大一级"
            aria-label="放大地图"
            @click="zoomInMap"
          >
            +
          </button>
          <button
            type="button"
            class="zoom-btn"
            title="缩小一级"
            aria-label="缩小地图"
            @click="zoomOutMap"
          >
            −
          </button>
        </div>
      </div>

      <div v-if="activeErrorMessage" class="map-error-banner" role="alert">
        <span>{{ activeErrorMessage }}</span>
        <button
          v-if="canDismissError"
          type="button"
          class="banner-close-btn"
          aria-label="关闭提示"
          @click="dismissLocationError"
        >
          ×
        </button>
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
  font-size: 13.5px;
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
  width: 100%;
  height: 100%;
  background: #eef2f6;
}

/* 右上角地图辅助按钮竖排容器 */
.map-top-right-controls {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 4;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.map-tool-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 36px;
  height: 32px;
  padding: 0;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.96);
  font-size: 12px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.map-tool-btn:hover {
  background: #ffffff;
  color: #0f172a;
}

.map-tool-btn:disabled {
  opacity: 0.65;
  cursor: wait;
}

.locate-map-btn.is-active {
  background: #eff6ff;
  border-color: #3b82f6;
  color: #2563eb;
}

.locate-map-btn.is-locating {
  color: #0284c7;
}

.locate-icon {
  width: 16px;
  height: 16px;
}

.compass-arrow {
  display: inline-block;
  transition: transform 0.15s ease;
}

/* 右下角竖排控件容器：仿高德底图图层切换器 + 2D/3D 按钮 + 缩放控件，右边缘严丝合缝对齐 */
.map-bottom-right-controls {
  position: absolute;
  right: 12px;
  bottom: 14px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 7px;
}

.map-3d-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 30px;
  padding: 0;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.96);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #334155;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.map-3d-btn:hover {
  background: #ffffff;
  border-color: #0f766e;
  color: #0f766e;
}

.map-3d-btn.is-active {
  background: #0f766e;
  border-color: #0f766e;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(15, 118, 110, 0.34);
}

.zoom-controls {
  display: flex;
  flex-direction: column;
  width: 38px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
  overflow: hidden;
}

.zoom-btn {
  width: 100%;
  height: 30px;
  border: none;
  background: transparent;
  font-size: 16px;
  line-height: 1;
  color: #334155;
  cursor: pointer;
}

.zoom-btn + .zoom-btn {
  border-top: 1px solid #e2e8f0;
}

.zoom-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.map-error-banner {
  position: absolute;
  left: 12px;
  right: 58px;
  bottom: 14px;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid #fecaca;
  border-radius: 8px;
  background: rgba(254, 242, 242, 0.96);
  color: #b91c1c;
  font-size: 12px;
}

.banner-close-btn {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: rgba(185, 28, 28, 0.12);
  color: #991b1b;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.banner-close-btn:hover {
  background: rgba(185, 28, 28, 0.22);
}

:global(.user-location-dot) {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #2563eb;
  border: 2.5px solid #ffffff;
  box-shadow: 0 0 0 5px rgba(37, 99, 235, 0.24), 0 2px 6px rgba(15, 23, 42, 0.28);
}

/* 协调高德原生版权 logo 与比例尺在左下角的位置，分层错开不重叠 */
:global(.amap-logo) {
  left: 12px !important;
  bottom: 8px !important;
  opacity: 0.78;
}

:global(.amap-copyright) {
  left: 88px !important;
  bottom: 8px !important;
  font-size: 10px !important;
  opacity: 0.78;
}

:global(.amap-scalecontrol) {
  left: 12px !important;
  bottom: 32px !important;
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
  max-height: calc(100% - 140px);
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-control, 8px);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  backdrop-filter: blur(6px);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #4b5565);
}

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
  top: 56px;
  left: 12px;
  z-index: 10;
  width: 272px;
  padding: 9px 11px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-control, 8px);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: var(--shadow-popover, 0 8px 24px rgba(15, 23, 42, 0.12));
  backdrop-filter: blur(6px);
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

.voronoi-control-bar {
  position: absolute;
  top: 12px;
  left: 296px;
  z-index: 9;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: calc(100% - 360px);
  padding: 4px 8px 4px 5px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-control, 8px);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  backdrop-filter: blur(6px);
}

.voronoi-seg-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 6px;
  background: #f1f5f9;
}

.voronoi-seg-btn {
  height: 24px;
  padding: 0 9px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.voronoi-seg-btn.is-active {
  background: #0f766e;
  color: #ffffff;
}

.voronoi-meta-stat {
  font-size: 11px;
  font-family: var(--font-mono);
  color: #475569;
  white-space: nowrap;
}

.voronoi-clear-pin-btn {
  height: 22px;
  padding: 0 7px;
  border: 1px solid rgba(15, 118, 110, 0.3);
  border-radius: 999px;
  background: #f0fdfa;
  color: #0f766e;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.voronoi-clear-pin-btn:hover {
  background: #ccfbf1;
}

.voronoi-clear-pin-btn.is-poi {
  border-color: rgba(37, 99, 235, 0.3);
  background: #eff6ff;
  color: #1d4ed8;
}

.voronoi-clear-pin-btn.is-poi:hover {
  background: #dbeafe;
}

.voronoi-panel-trigger {
  height: 24px;
  padding: 0 8px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  color: #334155;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  white-space: nowrap;
}

.voronoi-panel-trigger:hover,
.voronoi-panel-trigger.is-open {
  border-color: #0f766e;
  background: #f0fdfa;
  color: #0f766e;
}

.voronoi-trigger-badge {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: #2563eb;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 15px;
  text-align: center;
}

.station-control-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 16;
  width: 344px;
  max-height: 360px;
  padding: 8px 10px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.16));
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.98);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.scp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scp-title {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
}

.scp-close {
  border: none;
  background: transparent;
  font-size: 16px;
  line-height: 1;
  color: #64748b;
  cursor: pointer;
  padding: 0 2px;
}

.scp-search-row {
  display: flex;
}

.scp-search-input {
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #f8fafc;
  font-size: 11.5px;
  color: #0f172a;
  outline: none;
}

.scp-search-input:focus {
  border-color: #0f766e;
  background: #ffffff;
}

.scp-quick-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.scp-quick-btn {
  height: 22px;
  padding: 0 8px;
  border: 1px solid #cbd5e1;
  border-radius: 5px;
  background: #f8fafc;
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
}

.scp-quick-btn:hover:not(:disabled) {
  border-color: #0f766e;
  color: #0f766e;
  background: #f0fdfa;
}

.scp-quick-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.scp-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  max-height: 242px;
  padding-right: 2px;
}

.scp-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 6px;
  background: #ffffff;
}

.scp-item.is-selected {
  border-color: rgba(15, 118, 110, 0.36);
  background: #f0fdfa;
}

.scp-station-btn {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 0;
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr);
  grid-template-rows: auto auto;
  column-gap: 6px;
  row-gap: 1px;
  align-items: center;
  text-align: left;
  cursor: pointer;
}

.scp-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  grid-row: 1 / 3;
}

.scp-name {
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.scp-sub {
  font-size: 10px;
  font-family: var(--font-mono);
  color: #64748b;
}

.scp-toggles {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.scp-chip {
  height: 21px;
  padding: 0 5px;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  background: #f8fafc;
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
  white-space: nowrap;
}

.scp-chip:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.scp-chip.is-on {
  border-color: #334155;
  background: #334155;
  color: #ffffff;
}

.scp-chip.is-voronoi.is-on {
  border-color: #0f766e;
  background: #0f766e;
  color: #ffffff;
}

.scp-chip.is-poi.is-on {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.scp-empty {
  padding: 12px 0;
  text-align: center;
  font-size: 11.5px;
  color: #94a3b8;
}

.service-legend-swatch {
  width: 11px;
  height: 9px;
  border-radius: 2px;
  flex-shrink: 0;
}

.service-legend-swatch.is-voronoi {
  background: rgba(219, 234, 254, 0.78);
  border: 1.5px solid #1e293b;
}

.service-legend-swatch.is-voronoi-single {
  background: rgba(219, 234, 254, 0.88);
  border: 2px solid #0f766e;
}

.service-legend-swatch.is-overlap-outline {
  background: rgba(15, 118, 110, 0.18);
  border: 1.5px dashed #0f766e;
}
</style>
