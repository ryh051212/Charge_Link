<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Map as MapLibreMap, Marker as MapLibreMarker, ScaleControl, setWorkerUrl } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { fetchLocalCity3DScene } from '../../map/api/mapData.js'
import Mini2DReferenceMap from '../../map/components/Mini2DReferenceMap.vue'
import { CITY_3D_MAX_ZOOM } from '../../map/models/scene3dWorkspaceState.js'
import { useCity3dCloseupLayer } from '../../map/composables/useCity3dCloseupLayer.js'
import {
  buildCityDetails,
  CITY_DETAIL_ZOOM,
} from '../../map/models/city3dDetails.js'
import {
  buildStationModelPlacements,
  indexCityGeometry,
  STATION_DETAIL_ZOOM,
} from '../../map/models/city3dPlacement.js'
import {
  applyCity3DEnvironmentPalette,
  applyCity3DSatelliteBlending,
  buildCity3DLightConfig,
  buildCityArchitectureLayers,
  buildCityClayBuildingColorExpression,
  buildCityRoadLayers,
  buildCityStationExtrusionLayers,
  buildCityWaterAndLanduseLayers,
  registerStationBayPillImages,
} from '../../map/models/city3dSharedLayers.js'
import {
  buildLiveChargingStations3D,
  deduplicateNearbyStationsFor3D,
  proposedStationGunCount,
} from '../../map/models/city3dStations.js'
import { createDefault3DConfig, merge3DConfig } from '../../map/models/map3dStyle.js'
import { buildXuduDistrict, THEATER_KEY } from '../../map/models/xuduDistrict.js'
import Site3dParamsPanel from './Site3dParamsPanel.vue'
import Site3dSurveyDispatchPopover from './Site3dSurveyDispatchPopover.vue'

// MapLibre GL v6 将渲染 Worker 拆分为独立 ESM 文件，在 Vite 预构建与生产打包下显式指定其真实静态 URL
setWorkerUrl(maplibreWorkerUrl)
import {
  buildDirectionGuides3DGeoJSON,
  buildLocalRadiusCircleGeoJSON,
} from '../models/site3dPreview.js'
import {
  formatTelemetryHud,
  getVisionFilterMeta,
  VISION_FILTER_OPTIONS,
} from '../models/site3dVision.js'
import {
  buildDrawFeaturesGeoJSON,
  createDefaultDrawStyle,
  DRAW_COLOR_PRESETS,
  DRAW_TOOL_OPTIONS,
  summarizeDrawItem,
} from '../models/site3dDraw.js'
import {
  CHECKLIST_DIMENSIONS,
  CHECKLIST_STATUS_META,
  evaluateCandidateVerification,
} from '../models/siteSelection.js'

// 路线 2：新增选址 1km 局部 3D 实景踏勘沙盘（MapLibre GL JS 离线 WGS84 引擎）：
// 1. 按当前选址坐标调用 /api/city3d/local-scene，毫秒级裁剪 08_魏都区3D城市建模中周边 1km 实测建筑、14 处分层精模、道路与水系；
// 2. 在真实建筑群中按 stationConfig 参数化渲染拟建充电站多层 3D 模型（地坪 / 桩群 / 立柱 / 光伏雨棚 / 箱变），支持实时换站型与调朝向；
// 3. 支持 3 套专题设色（功能分区 / 天际线高度 / 规划白模）、3 套踏勘视角与点击任意 3D 建筑查看实名与楼高，关闭时彻底释放 WebGL 上下文。

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  candidate: {
    type: Object,
    default: null,
  },
  stationConfig: {
    type: Object,
    default: () => ({ tier: 'standard', gunCount: 10, gunPowerKw: 120 }),
  },
  localImpact: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  radiusM: {
    type: Number,
    default: 1000,
  },
  postImpact: {
    type: Object,
    default: null,
  },
  checklistOverride: {
    type: Object,
    default: null,
  },
  nearbyCarriers: {
    type: Object,
    default: null,
  },
  bufferStationClearanceM: {
    type: Number,
    default: 500,
  },
  maxLandPricePerM2: {
    type: Number,
    default: null,
  },
  landMode: {
    type: String,
    default: 'coop',
  },
  maxBudgetWan: {
    type: Number,
    default: null,
  },
  maxTransformerKva: {
    type: Number,
    default: null,
  },
  maxQueueMinutes: {
    type: Number,
    default: null,
  },
  rejectedCandidates: {
    type: Array,
    default: () => [],
  },
  solverComparison: {
    type: Object,
    default: null,
  },
  decisionImpact: {
    type: Object,
    default: null,
  },
  boundaryGeojson: {
    type: Object,
    default: null,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  regionId: {
    type: String,
    default: 'weidu',
  },
  map3dConfig: {
    type: Object,
    default: () => createDefault3DConfig(),
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  openFaultReports: {
    type: Array,
    default: () => [],
  },
})

const emit = defineEmits([
  'close',
  'select-station-tier',
  'change-station-config',
  'change-land-mode',
  'change-buffer-radius',
  'change-station-clearance',
  'change-max-land-price',
  'reset-spatial-filters',
  'change-max-budget-wan',
  'change-max-transformer-kva',
  'change-max-queue-minutes',
  'reset-solver-constraints',
  'update-checklist',
  'survey-dispatched',
])

const EMPTY_FC = { type: 'FeatureCollection', features: [] }

const mapContainerRef = ref(null)
const mapReady = ref(false)
const loading = ref(false)
const errorMsg = ref('')
const leftParamsOpen = ref(true)
const advancedParamsOpen = ref(false)
const symbologyMode = ref('fzone') // 'fzone' | 'height' | 'clay'
const cameraPreset = ref('closeup') // 'closeup' | 'neighborhood' | 'topdown'
const satelliteEnabled = ref(true)
const visionMode = ref('normal') // 'normal' | 'noir' | 'flir' | 'nvg'
const visionMenuOpen = ref(false)
const drawMenuOpen = ref(false)
const dispatchModalOpen = ref(false)
const dispatchToast = ref('')
let dispatchToastTimer = null
const activeDrawTool = ref('') // '' | 'pin' | 'line' | 'polygon' | 'circle'
const drawStyle = ref(createDefaultDrawStyle())
const drawItems = ref([])
const drawDraftPoints = ref([])
const drawHoverCoord = ref(null)
let drawLabelMarkers = []
let drawSeq = 0
const stationHeadingDeg = ref(12)
let stationDragState = null
let stationDragCleanup = null
const localGeometry = shallowRef(null)
const closeupZoom = ref(false)

const ESRI_SATELLITE_TILES = [
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
]
const inspectedBuilding = ref(null)
const hoveredCheckKey = ref('')
const hoveredLoadHour = ref(null)
const miniCameraState = ref(null)
const miniSelectedStationId = ref('')
const inspectSidebarOpen = ref(false)
const activeInspectSection = ref('checks')
const inspectBodyRef = ref(null)

const INSPECT_SECTION_TITLES = {
  checks: '空间核验',
  field: '踏勘核验',
  carriers: '周边可用载体',
  grid: '24h 电网负荷曲线',
}

const activeInspectTitle = computed(() => INSPECT_SECTION_TITLES[activeInspectSection.value] || '勘验核查')

const compassRotationDeg = computed(() => {
  const b = Number(miniCameraState.value?.bearing ?? 0)
  return Number.isFinite(b) ? -b : 0
})

function openInspectSection(sectionKey) {
  visionMenuOpen.value = false
  drawMenuOpen.value = false
  dispatchModalOpen.value = false
  if (inspectSidebarOpen.value && activeInspectSection.value === sectionKey) {
    inspectSidebarOpen.value = false
    return
  }
  activeInspectSection.value = sectionKey
  inspectSidebarOpen.value = true
}

function toggleVisionMenu() {
  const next = !visionMenuOpen.value
  if (next) {
    inspectSidebarOpen.value = false
    drawMenuOpen.value = false
    dispatchModalOpen.value = false
  }
  visionMenuOpen.value = next
}

function toggleDrawMenu() {
  const next = !drawMenuOpen.value
  if (next) {
    inspectSidebarOpen.value = false
    visionMenuOpen.value = false
    dispatchModalOpen.value = false
  }
  drawMenuOpen.value = next
}

function toggleDispatchModal() {
  const next = !dispatchModalOpen.value
  if (next) {
    inspectSidebarOpen.value = false
    visionMenuOpen.value = false
    drawMenuOpen.value = false
  }
  dispatchModalOpen.value = next
}

function openDispatchModal() {
  inspectSidebarOpen.value = false
  visionMenuOpen.value = false
  drawMenuOpen.value = false
  dispatchModalOpen.value = true
}

function handleSurveyDispatched(eventPayload) {
  emit('survey-dispatched', eventPayload)
  const staffName = eventPayload?.receipt?.staffName || '外业人员'
  const surveyId = eventPayload?.receipt?.surveyId || ''
  if (dispatchToastTimer !== null) {
    window.clearTimeout(dispatchToastTimer)
  }
  dispatchToast.value = `已派发 ${staffName} 前往当前区域实地核验${surveyId ? `（${surveyId}）` : ''}`
  dispatchToastTimer = window.setTimeout(() => {
    dispatchToast.value = ''
    dispatchToastTimer = null
  }, 3600)
}

const drawSummaryTexts = computed(() => (
  drawItems.value
    .map(item => summarizeDrawItem(item, centerCoords.value)?.label || '')
    .filter(Boolean)
))

const activeDrawMeta = computed(() => (
  DRAW_TOOL_OPTIONS.find(t => t.key === activeDrawTool.value) || null
))

const currentDrawDraft = computed(() => {
  if (!activeDrawTool.value || drawDraftPoints.value.length === 0) return null
  const pts = drawHoverCoord.value
    ? [...drawDraftPoints.value, drawHoverCoord.value]
    : [...drawDraftPoints.value]
  return {
    id: 'draft',
    tool: activeDrawTool.value,
    points: pts,
    style: { ...drawStyle.value },
  }
})

const latestDrawSummary = computed(() => {
  const target = currentDrawDraft.value || drawItems.value[drawItems.value.length - 1]
  if (!target) return null
  return summarizeDrawItem(target, centerCoords.value)
})

function clearDrawLabelMarkers() {
  for (const m of drawLabelMarkers) {
    m.remove()
  }
  drawLabelMarkers = []
}

function syncDrawOverlays() {
  if (!map) return
  const source = map.getSource('drawShapes')
  if (source) {
    source.setData(buildDrawFeaturesGeoJSON(drawItems.value, currentDrawDraft.value))
  }
  clearDrawLabelMarkers()

  const list = currentDrawDraft.value
    ? [...drawItems.value, currentDrawDraft.value]
    : drawItems.value

  for (const item of list) {
    const info = summarizeDrawItem(item, centerCoords.value)
    if (!info || !Array.isArray(info.anchor)) continue
    const el = document.createElement('div')
    el.className = `draw-measure-tag${item.id === 'draft' ? ' is-draft' : ''}`
    el.style.setProperty('--tag-accent', item.style?.color || '#2563eb')
    el.textContent = info.label
    const marker = new MapLibreMarker({
      element: el,
      anchor: 'bottom',
      offset: [0, -8],
    })
      .setLngLat(info.anchor)
      .addTo(map)
    drawLabelMarkers.push(marker)
  }
}

function setDrawTool(toolKey) {
  const next = activeDrawTool.value === toolKey ? '' : toolKey
  activeDrawTool.value = next
  drawDraftPoints.value = []
  drawHoverCoord.value = null
  if (next) {
    map?.doubleClickZoom?.disable?.()
    if (map) map.getCanvas().style.cursor = 'crosshair'
  } else {
    map?.doubleClickZoom?.enable?.()
    if (map) map.getCanvas().style.cursor = ''
  }
  syncDrawOverlays()
}

function finishCurrentDraw() {
  const tool = activeDrawTool.value
  const pts = drawDraftPoints.value
  const minPts = tool === 'polygon' ? 3 : 2
  if (!tool || pts.length < minPts) {
    drawDraftPoints.value = []
    drawHoverCoord.value = null
    syncDrawOverlays()
    return
  }
  drawItems.value = [
    ...drawItems.value,
    {
      id: `draw_${++drawSeq}`,
      tool,
      points: [...pts],
      style: { ...drawStyle.value },
    },
  ]
  drawDraftPoints.value = []
  drawHoverCoord.value = null
  syncDrawOverlays()
}

function undoLastDraw() {
  if (drawDraftPoints.value.length > 0) {
    drawDraftPoints.value = drawDraftPoints.value.slice(0, -1)
  } else if (drawItems.value.length > 0) {
    drawItems.value = drawItems.value.slice(0, -1)
  }
  syncDrawOverlays()
}

function clearAllDraws() {
  drawItems.value = []
  drawDraftPoints.value = []
  drawHoverCoord.value = null
  syncDrawOverlays()
}

function handleMapClickForDraw(event) {
  const tool = activeDrawTool.value
  if (!tool || !event?.lngLat) return false
  const coord = [event.lngLat.lng, event.lngLat.lat]

  if (tool === 'pin') {
    drawItems.value = [
      ...drawItems.value,
      {
        id: `draw_${++drawSeq}`,
        tool: 'pin',
        points: [coord],
        style: { ...drawStyle.value },
      },
    ]
    syncDrawOverlays()
    return true
  }

  if (tool === 'circle') {
    if (drawDraftPoints.value.length === 0) {
      drawDraftPoints.value = [coord]
    } else {
      drawItems.value = [
        ...drawItems.value,
        {
          id: `draw_${++drawSeq}`,
          tool: 'circle',
          points: [drawDraftPoints.value[0], coord],
          style: { ...drawStyle.value },
        },
      ]
      drawDraftPoints.value = []
      drawHoverCoord.value = null
    }
    syncDrawOverlays()
    return true
  }

  // 折线 / 多边形：逐点追加
  drawDraftPoints.value = [...drawDraftPoints.value, coord]
  syncDrawOverlays()
  return true
}

function handleMapDblClickForDraw(event) {
  if (!activeDrawTool.value) return
  if (activeDrawTool.value === 'line' || activeDrawTool.value === 'polygon') {
    event.preventDefault?.()
    finishCurrentDraw()
  }
}

function handleMapMouseMoveForDraw(event) {
  if (!activeDrawTool.value || drawDraftPoints.value.length === 0 || !event?.lngLat) return
  drawHoverCoord.value = [event.lngLat.lng, event.lngLat.lat]
  syncDrawOverlays()
}

function selectVisionMode(key) {
  visionMode.value = key
  visionMenuOpen.value = false
}

function zoomIn3D() {
  if (!map) return
  map.zoomIn({ duration: 240 })
}

function zoomOut3D() {
  if (!map) return
  map.zoomOut({ duration: 240 })
}

function resetNorth3D() {
  if (!map) return
  map.easeTo({ bearing: 0, duration: 420 })
}

const CHECK_SHORT_LABELS = {
  boundary: '边界',
  buildings_water: '建筑水体',
  residential: '居住区',
  blank_contour: '空白轮廓',
  station_clearance: '既有站距',
}

const SHORT_DIM_LABELS = {
  parking: '停车',
  land: '用地',
  roadAccess: '道路',
  power: '配电',
}

const consolidatedChecks = computed(() => {
  const cand = props.candidate
  if (!cand) return []
  const raw = cand.feasibilityChecks || []
  if (raw.length > 0) {
    return raw.map(ck => ({
      key: ck.key,
      shortLabel: CHECK_SHORT_LABELS[ck.key] || ck.label,
      label: ck.label,
      passed: ck.passed,
      isSoft: Boolean(ck.isSoft),
      detail: ck.detail,
    }))
  }
  return [
    {
      key: 'boundary',
      shortLabel: '边界',
      label: '行政区划核验',
      passed: true,
      isSoft: false,
      detail: `位于许昌市魏都区研究边界内（${cand.gridId || '研究网格'}）`,
    },
    {
      key: 'buildings_water',
      shortLabel: '建筑水体',
      label: '建筑与水体避让',
      passed: cand.feasible !== false,
      isSoft: false,
      detail: cand.feasible !== false ? '已避让既有建筑基底与水体红线' : '紧邻建筑或水域红线，需微调点位',
    },
    {
      key: 'residential',
      shortLabel: '居住区',
      label: '居住区环境兼容',
      passed: true,
      isSoft: false,
      detail: '与周边敏感居住区保持安全间距',
    },
    {
      key: 'blank_contour',
      shortLabel: '空白轮廓',
      label: '土地成本参考',
      passed: props.maxLandPricePerM2 == null || cand.estimatedLandPricePerM2 == null || cand.estimatedLandPricePerM2 <= props.maxLandPricePerM2,
      isSoft: true,
      detail: `参考地价 ¥${cand.estimatedLandPricePerM2 ?? '—'}/㎡（${props.maxLandPricePerM2 != null ? `≤¥${props.maxLandPricePerM2}/㎡` : '地价不限'}）`,
    },
    {
      key: 'station_clearance',
      shortLabel: '既有站距',
      label: `既有站间距 ≥ ${props.bufferStationClearanceM}m`,
      passed: (cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM) == null
        || (cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM) >= props.bufferStationClearanceM,
      isSoft: false,
      detail: (cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM) != null
        ? `距最近既有站约 ${Math.round(cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM)}m`
        : '满足既有充电站避让间距要求',
    },
  ]
})

const checkPassStats = computed(() => {
  const list = consolidatedChecks.value
  const passed = list.filter(c => c.passed).length
  const hasHardFail = list.some(c => !c.passed && !c.isSoft)
  return {
    passed,
    total: list.length,
    hasHardFail,
    summaryText: passed === list.length ? `${list.length}/${list.length} 全部通过` : `${passed}/${list.length} 项通过`,
  }
})

const hoveredCheckItem = computed(() => (
  consolidatedChecks.value.find(c => c.key === hoveredCheckKey.value) || null
))

const verification = computed(() => {
  if (!props.candidate) return null
  return evaluateCandidateVerification(props.candidate, props.checklistOverride)
})

function cycleChecklistDimension(dimKey) {
  if (!props.candidate?.id || !verification.value) return
  const order = ['pending', 'passed', 'blocked']
  const current = verification.value.checklist?.[dimKey] || 'pending'
  const nextStatus = order[(order.indexOf(current) + 1) % order.length]
  emit('update-checklist', {
    candidateId: props.candidate.id,
    dimensionKey: dimKey,
    nextStatus,
  })
}

const loadEcon = computed(() => props.postImpact?.loadEcon || null)
const LOAD_W = 286
const LOAD_H = 88
const LOAD_PAD_L = 8
const LOAD_PAD_R = 8
const LOAD_PAD_T = 10
const LOAD_PAD_B = 18

const gridCurve = computed(() => {
  const curve = loadEcon.value?.hourlyCurve || []
  if (curve.length === 0) return { linePath: '', areaPath: '', points: [], peakPoint: null }
  const maxKw = Math.max(10, ...curve.map(h => h.powerKw || 0)) * 1.15
  const plotW = LOAD_W - LOAD_PAD_L - LOAD_PAD_R
  const plotH = LOAD_H - LOAD_PAD_T - LOAD_PAD_B
  const baseY = LOAD_PAD_T + plotH

  const points = curve.map((h, idx) => {
    const x = LOAD_PAD_L + (idx / Math.max(1, curve.length - 1)) * plotW
    const y = LOAD_PAD_T + (1 - Math.min(1, (h.powerKw || 0) / maxKw)) * plotH
    return {
      ...h,
      x,
      y,
      hourLabel: `${String(h.hour).padStart(2, '0')}:00`,
    }
  })

  const linePath = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ')
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${points[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
  let peakPoint = points[0]
  for (const pt of points) {
    if ((pt.powerKw || 0) > (peakPoint.powerKw || 0)) peakPoint = pt
  }
  return { linePath, areaPath, points, peakPoint }
})

const activeGridLoadPoint = computed(() => {
  const pts = gridCurve.value.points
  if (pts.length === 0) return null
  if (hoveredLoadHour.value != null) {
    return pts.find(p => p.hour === hoveredLoadHour.value) || gridCurve.value.peakPoint
  }
  return gridCurve.value.peakPoint
})

const activeGridLoadPct = computed(() => {
  const pt = activeGridLoadPoint.value
  const kva = loadEcon.value?.transformerKva || 800
  if (!pt) return loadEcon.value?.peakTransformerLoadPct || 0
  return Math.min(130, Math.round((pt.powerKw / Math.max(1, kva * 0.9)) * 1000) / 10)
})

let map = null
let fetchController = null
let fetchSeq = 0

const FZONE_LABEL_MAP = {
  residential: '居住社区',
  commercial: '商业消费',
  work_ind: '产业办公',
  public_edu: '科教公服',
  leisure_park: '文体休闲',
  transit_buf: '交通枢纽',
  xcu_preserved: '校园精模',
}

const SYMBOLOGY_OPTIONS = [
  { key: 'fzone', label: '功能分区' },
  { key: 'height', label: '建筑高度' },
  { key: 'clay', label: '规划白模' },
]

const CAMERA_OPTIONS = [
  { key: 'closeup', label: '近景站点' },
  { key: 'neighborhood', label: '街区环览' },
  { key: 'topdown', label: '总平俯视' },
]

function metersPerDegLng(lat) {
  const safeLat = Number.isFinite(Number(lat)) ? Number(lat) : 34.035
  return 111200 * Math.max(0.2, Math.cos((safeLat * Math.PI) / 180))
}

const centerCoords = computed(() => {
  const c = props.candidate?.coordinates || props.localImpact?.anchorCoords
  if (!Array.isArray(c) || c.length < 2) return null
  return [Number(c[0]), Number(c[1])]
})

const stationCode = computed(() => props.candidate?.code || props.localImpact?.anchorCode || 'P1')
const stationName = computed(() => props.candidate?.shortName || props.candidate?.name || '拟建充电站')

const merged3DConfig = computed(() => merge3DConfig(props.map3dConfig))
const heightScale = computed(() => Math.max(0.4, Math.min(2.6, Number(merged3DConfig.value.buildingHeightFactor) || 1)))
const sunAzimuth = computed(() => {
  const value = Number(merged3DConfig.value.sunAzimuth ?? 195)
  return Number.isFinite(value) ? Math.max(0, Math.min(360, value)) : 195
})

const proposedStationId = computed(() => String(props.candidate?.id || 'proposed_p1'))
const proposedGunCount = computed(() => proposedStationGunCount(props.stationConfig))
const isBayDisplayCapped = computed(() => proposedGunCount.value > 16)
const footDataSourceText = computed(() => (
  props.regionId === 'weidu'
    ? '数据源：08_魏都区3D城市建模（37,071 栋 WGS84 实测建筑 + 14 处分层精模）'
    : '数据源：当前研究区 3D 城市建模（WGS84 实测建筑与路网）'
))

const nearbyPhysicalStations = computed(() => {
  const center = centerCoords.value
  if (!center) return []
  const maxDist = (Number(props.radiusM) || 1000) + 120
  const mPerLng = metersPerDegLng(center[1])
  const nearby = []
  for (const st of props.stations || []) {
    if (!st || st.insideBoundary === false) continue
    const coords = Array.isArray(st.coordinates)
      ? st.coordinates
      : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
    if (!coords) continue
    const dist = Math.hypot((coords[0] - center[0]) * mPerLng, (coords[1] - center[1]) * 111200)
    if (dist <= maxDist) nearby.push(st)
  }
  return deduplicateNearbyStationsFor3D(nearby)
})

const existingPlacements = computed(() => {
  const geometry = localGeometry.value
  if (!geometry) return null
  const layers = [geometry.buildings, geometry.landmarks, geometry.roads, geometry.water, geometry.landuse]
  if (!layers.every(layer => Array.isArray(layer?.features))) return null
  return buildStationModelPlacements({ stations: nearbyPhysicalStations.value, ...geometry })
})

const localStationPlacements = computed(() => {
  const center = centerCoords.value
  const base = existingPlacements.value
  if (!base || !center) return new Map()
  return buildStationModelPlacements({
    ...localGeometry.value,
    base,
    stations: [{
      id: proposedStationId.value,
      coordinates: center,
      gunCount: proposedGunCount.value,
      isProposed: true,
      headingRad: stationHeadingDeg.value * Math.PI / 180,
    }],
  }).placements
})
const proposedPlacement = computed(() => localStationPlacements.value.get(proposedStationId.value))

const localLiveStations3D = computed(() => {
  const center = centerCoords.value
  if (!center) {
    return {
      stationPoints: EMPTY_FC,
      stationStructures: EMPTY_FC,
      liveVehicles: EMPTY_FC,
      bayLabels: EMPTY_FC,
      closeupBays: [],
    }
  }
  const proposedTarget = {
    ...(props.candidate || {}),
    id: proposedStationId.value,
    code: stationCode.value,
    name: stationName.value,
    shortName: stationName.value,
    coordinates: center,
  }
  return buildLiveChargingStations3D({
    stations: nearbyPhysicalStations.value,
    physicalStations: nearbyPhysicalStations.value,
    dayType: props.dayType,
    activeHour: props.activeHour,
    selectedStationId: proposedStationId.value,
    proposedStation: proposedTarget,
    stationConfig: props.stationConfig,
    placements: localStationPlacements.value,
    detailedStations: props.regionId === 'weidu',
    detailBounds: null,
    focusedDetail: { stationId: proposedStationId.value, page: 0 },
    openFaultReports: props.openFaultReports,
  })
})

const localDistrict = computed(() => localGeometry.value?.district || null)

const theaterModel = computed(() => {
  if (!props.open || !mapReady.value || !localDistrict.value) return null
  if (merged3DConfig.value.modelLayers?.landmarks === false) return null
  if (merged3DConfig.value.landmarkOriginalColor === false) return null
  return localDistrict.value
})

const proposedDetailModel = computed(() => {
  if (!props.open || !mapReady.value || !closeupZoom.value) return null
  if (merged3DConfig.value.modelLayers?.stations3D === false) return null
  const placement = proposedPlacement.value
  const bays = localLiveStations3D.value.closeupBays || []
  if (!placement || bays.length === 0) return null
  return { placement, bays, stationId: proposedStationId.value }
})

function buildBuildingColorExpression(mode, dark = Boolean(props.darkTheme)) {
  if (mode === 'clay') {
    return buildCityClayBuildingColorExpression(dark)
  }
  if (mode === 'height') {
    return dark
      ? [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], ['get', 'height'], 10],
          4, '#273043',
          14, '#1d4ed8',
          28, '#2563eb',
          50, '#38bdf8',
          85, '#10e8a0',
        ]
      : [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], ['get', 'height'], 10],
          4, '#cbd5e1',
          14, '#93c5fd',
          28, '#3b82f6',
          50, '#1d4ed8',
          85, '#4f46e5',
        ]
  }
  // 同步主界面 map3dStyle.js 的 BUILDING_FZ_COLORS 分区设色口径
  return [
    'match', ['coalesce', ['get', 'fz'], 'other'],
    'residential', '#8b7ce0',
    'commercial', '#ea9540',
    'work_ind', '#4a8cd4',
    'public_edu', '#d86f94',
    'leisure_park', '#28ab90',
    'parking_hub', '#38bdf8',
    'xcu_preserved', '#38bdf8',
    dark ? '#2a2c36' : '#dce3ed',
  ]
}

function buildAnchorHexGeoJSON() {
  const anchor = props.localImpact?.localGrids?.find(g => g.isAnchor)
  if (!anchor?.ring?.length) return EMPTY_FC
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { gridId: anchor.gridId },
        geometry: { type: 'Polygon', coordinates: [anchor.ring] },
      },
    ],
  }
}

const LOCAL_STATION_LAYER_IDS = [
  'stations-structures-3d',
  'stations-vehicles-3d',
  'station-vehicle-hit', 'station-hardware-hit',
  'station-bay-numbers',
  'stations-point-halo',
  'stations-point-dot',
]

function buildMapStyle(scene, center, districtData) {
  const dark = Boolean(props.darkTheme)
  const cfg = merged3DConfig.value
  const radiusCircle = buildLocalRadiusCircleGeoJSON(center, scene.radiusM || props.radiusM)
  const anchorHex = buildAnchorHexGeoJSON()
  const guides = buildDirectionGuides3DGeoJSON(props.localImpact)
  const live = localLiveStations3D.value

  return {
    version: 8,
    light: buildCity3DLightConfig({ dark, sunAzimuth: sunAzimuth.value }),
    sources: {
      esriSatellite: {
        type: 'raster',
        tiles: ESRI_SATELLITE_TILES,
        tileSize: 256,
        maxzoom: 19,
      },
      landuse: { type: 'geojson', data: scene.landuse || EMPTY_FC },
      water: { type: 'geojson', data: scene.water || EMPTY_FC },
      roads: { type: 'geojson', data: scene.roads || EMPTY_FC },
      buildings: { type: 'geojson', data: scene.buildings || EMPTY_FC, tolerance: 0.45 },
      landmarks: { type: 'geojson', data: scene.landmarks || EMPTY_FC },
      theater: { type: 'geojson', data: districtData?.theater || EMPTY_FC, tolerance: 0, maxzoom: 20 },
      facades: { type: 'geojson', data: EMPTY_FC, tolerance: 0, maxzoom: 20 },
      road_marks: { type: 'geojson', data: EMPTY_FC, tolerance: 0, maxzoom: 21 },
      street_trees: { type: 'geojson', data: EMPTY_FC, tolerance: 0, maxzoom: 20 },
      radiusCircle: { type: 'geojson', data: radiusCircle },
      anchorHex: { type: 'geojson', data: anchorHex },
      directionLines: { type: 'geojson', data: guides.lines },
      stations_points: { type: 'geojson', data: live.stationPoints },
      stations_structures: { type: 'geojson', maxzoom: 20, tolerance: 0, data: live.stationStructures },
      stations_vehicles: { type: 'geojson', maxzoom: 20, tolerance: 0, data: live.liveVehicles },
      // 车位编号胶囊图标在 map load 后注册完 canvas 图片再写入，避免首帧缺失 sprite 报错
      station_bay_labels: { type: 'geojson', data: EMPTY_FC },
      drawShapes: { type: 'geojson', data: buildDrawFeaturesGeoJSON(drawItems.value, currentDrawDraft.value) },
    },
    layers: [
      {
        id: 'bg-canvas',
        type: 'background',
        paint: { 'background-color': dark ? '#0c0c0e' : '#f1f4f8' },
      },
      {
        id: 'satellite-imagery',
        type: 'raster',
        source: 'esriSatellite',
        layout: {
          visibility: satelliteEnabled.value ? 'visible' : 'none',
        },
        paint: {
          'raster-opacity': 0.92,
          'raster-fade-duration': 180,
        },
      },
      ...buildCityWaterAndLanduseLayers({ dark, satellite: satelliteEnabled.value }),
      ...buildCityRoadLayers({ dark, satellite: satelliteEnabled.value }),
      {
        id: 'radius-circle-fill',
        type: 'fill',
        source: 'radiusCircle',
        paint: {
          'fill-color': '#2563eb',
          'fill-opacity': 0.035,
        },
      },
      {
        id: 'radius-circle-line',
        type: 'line',
        source: 'radiusCircle',
        paint: {
          'line-color': '#2563eb',
          'line-width': 1.6,
          'line-dasharray': [4, 3],
          'line-opacity': 0.52,
        },
      },
      {
        id: 'anchor-hex-fill',
        type: 'fill',
        source: 'anchorHex',
        paint: {
          'fill-color': '#2563eb',
          'fill-opacity': 0.08,
        },
      },
      {
        id: 'anchor-hex-line',
        type: 'line',
        source: 'anchorHex',
        paint: {
          'line-color': '#1d4ed8',
          'line-width': 2.2,
          'line-dasharray': [3, 2],
          'line-opacity': 0.78,
        },
      },
      {
        id: 'direction-lines',
        type: 'line',
        source: 'directionLines',
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['case', ['get', 'isTop'], 4.2, 2.8],
          'line-dasharray': [2.5, 1.5],
          'line-opacity': 0.88,
        },
      },
      ...buildCityArchitectureLayers({
        dark,
        heightFactor: heightScale.value,
        buildingOpacity: cfg.buildingOpacity,
        landmarkOriginalColor: Boolean(cfg.landmarkOriginalColor),
        buildingsLayerId: 'buildings-3d',
        landmarksLayerId: 'landmarks-3d',
        buildingsSourceId: 'buildings',
        landmarksSourceId: 'landmarks',
        buildingsColorExpr: buildBuildingColorExpression(symbologyMode.value, dark),
        landmarkFallbackHeight: 20,
      }),
      ...buildCityStationExtrusionLayers(),
      {
        id: 'stations-point-halo',
        type: 'circle',
        source: 'stations_points',
        paint: {
          'circle-radius': [
            'interpolate', ['linear'], ['zoom'],
            13.8, ['case', ['get', 'isProposed'], 14, 8],
            16.5, ['case', ['get', 'isProposed'], 12, 4],
          ],
          'circle-color': ['case', ['get', 'isProposed'], '#2563eb', ['get', 'color']],
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.32, 16.8, ['case', ['get', 'isProposed'], 0.25, 0.04]],
        },
      },
      {
        id: 'stations-point-dot',
        type: 'circle',
        source: 'stations_points',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, ['case', ['get', 'isProposed'], 7, 4.5], 17, ['case', ['get', 'isProposed'], 5, 2.2]],
          'circle-color': ['case', ['get', 'isProposed'], '#2563eb', ['get', 'color']],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.8,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.95, 16.8, ['case', ['get', 'isProposed'], 0.9, 0.18]],
          'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.95, 16.8, ['case', ['get', 'isProposed'], 0.9, 0.18]],
        },
      },
      // 3D 踏勘空间测量与标注绘图数据驱动图层（每条图形独立保留颜色、粗细、大小与透明度）
      {
        id: 'draw-fills',
        type: 'fill',
        source: 'drawShapes',
        filter: ['==', ['get', 'kind'], 'fill'],
        paint: {
          'fill-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.22],
        },
      },
      {
        id: 'draw-lines',
        type: 'line',
        source: 'drawShapes',
        filter: ['==', ['get', 'kind'], 'line'],
        layout: {
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'line-width': ['coalesce', ['get', 'strokeWidth'], 3],
          'line-opacity': 0.95,
        },
      },
      {
        id: 'draw-points',
        type: 'circle',
        source: 'drawShapes',
        filter: ['in', ['get', 'kind'], ['literal', ['point', 'vertex']]],
        paint: {
          'circle-radius': ['coalesce', ['get', 'pointSize'], 7],
          'circle-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2,
        },
      },
    ],
  }
}

function syncLocalStations3D() {
  if (!map || !mapReady.value) return
  const live = localLiveStations3D.value
  registerStationBayPillImages(map, live.bayLabels)
  map.getSource('stations_points')?.setData(live.stationPoints)
  map.getSource('stations_structures')?.setData(live.stationStructures)
  map.getSource('stations_vehicles')?.setData(live.liveVehicles)
  map.getSource('station_bay_labels')?.setData(live.bayLabels)
}

function syncLocalCityDetails() {
  if (!map || !mapReady.value) return
  const geometry = localGeometry.value
  const zoom = map.getZoom()
  const ml = merged3DConfig.value.modelLayers
  if (props.regionId !== 'weidu' || !geometry || zoom < CITY_DETAIL_ZOOM) {
    map.getSource('facades')?.setData(EMPTY_FC)
    syncStreet(null)
    return
  }
  const c = map.getCenter()
  const b = map.getBounds()
  const bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
  const facades = ml?.buildings === false
    ? EMPTY_FC
    : buildCityDetails(geometry.index.buildingIndex, [c.lng, c.lat], bounds, zoom)
  map.getSource('facades')?.setData(facades)
  syncStreet(geometry, localStationPlacements.value, [c.lng, c.lat], bounds, zoom, ml)
}

function syncTheaterFilters() {
  if (!map || !mapReady.value) return
  if (map.getLayer('landmarks-3d')) {
    map.setFilter('landmarks-3d', localDistrict.value
      ? ['any', ['<', ['zoom'], STATION_DETAIL_ZOOM], ['!=', ['get', 'key'], THEATER_KEY]]
      : null)
  }
  if (map.getLayer('xudu-theater')) {
    map.setFilter('xudu-theater', theaterRendered.value ? ['!=', ['get', 'key'], THEATER_KEY] : null)
  }
}

const { theaterRendered, syncStreet, removeDistrictLayer } = useCity3dCloseupLayer({
  getMap: () => map,
  isReady: mapReady,
  theaterModel,
  stationModel: proposedDetailModel,
  heightScale,
  sunAzimuth,
  darkMode: () => props.darkTheme,
  onTheaterRenderedChange: () => syncTheaterFilters(),
  warningPrefix: '3D 踏勘近景',
})

function syncLocalVisualConfig() {
  if (!map || !mapReady.value) return
  const cfg = merged3DConfig.value
  const dark = Boolean(props.darkTheme)
  applyCity3DEnvironmentPalette(map, {
    dark,
    heightFactor: heightScale.value,
    buildingOpacity: cfg.buildingOpacity,
    landmarkOriginalColor: Boolean(cfg.landmarkOriginalColor),
    sunAzimuth: sunAzimuth.value,
    modelLayers: cfg.modelLayers,
    bgLayerId: 'bg-canvas',
    buildingsLayerId: 'buildings-3d',
    landmarksLayerId: 'landmarks-3d',
    buildingsColorExpr: buildBuildingColorExpression(symbologyMode.value, dark),
    landmarkFallbackHeight: 20,
    stationLayerIds: LOCAL_STATION_LAYER_IDS,
  })
  syncSatelliteBasemap()
  syncTheaterFilters()
}

function applyCameraPreset(presetKey, immediate = false) {
  cameraPreset.value = presetKey
  if (!map || !centerCoords.value) return
  const target = {
    closeup: { zoom: 17.6, pitch: 58, bearing: -24 },
    neighborhood: { zoom: 15.6, pitch: 52, bearing: -16 },
    topdown: { zoom: 16.0, pitch: 0, bearing: 0 },
  }[presetKey] || { zoom: 17.6, pitch: 58, bearing: -24 }

  const center = proposedPlacement.value?.center || centerCoords.value
  if (immediate) {
    map.jumpTo({ center, ...target })
  } else {
    map.easeTo({ center, ...target, duration: 520 })
  }
}

function syncSatelliteBasemap() {
  applyCity3DSatelliteBlending(map, satelliteEnabled.value)
}

function toggleSatelliteBasemap() {
  satelliteEnabled.value = !satelliteEnabled.value
  syncSatelliteBasemap()
}

function updateSymbology(mode) {
  symbologyMode.value = mode
  if (!map || !map.getLayer('buildings-3d')) return
  map.setPaintProperty('buildings-3d', 'fill-extrusion-color', buildBuildingColorExpression(mode, Boolean(props.darkTheme)))
}

const miniFocusPoint = computed(() => {
  const c = centerCoords.value
  if (!Array.isArray(c) || c.length < 2) return null
  return {
    lng: c[0],
    lat: c[1],
    label: props.candidate?.name || `拟建站 ${stationCode.value}`,
  }
})

function syncMiniCameraFromMap() {
  if (!map) return
  const c = map.getCenter()
  const zoom = map.getZoom()
  const b = map.getBounds?.()
  const bounds = b
    ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
    : null
  closeupZoom.value = zoom >= 18.2
  miniCameraState.value = {
    lng: c.lng,
    lat: c.lat,
    zoom,
    pitch: map.getPitch(),
    bearing: map.getBearing(),
    bounds,
  }
}

const visionMeta = computed(() => getVisionFilterMeta(visionMode.value))
const hudTelemetry = computed(() => formatTelemetryHud(miniCameraState.value))

function handleMiniMapJump({ lng, lat } = {}) {
  if (!map || typeof lng !== 'number' || typeof lat !== 'number') return
  map.easeTo({
    center: [lng, lat],
    duration: 520,
  })
}

function handleMiniMapSelectStation(station) {
  if (!station) return
  miniSelectedStationId.value = String(station.id || '')
  const lng = Number(station.lng ?? station.coordinates?.[0])
  const lat = Number(station.lat ?? station.coordinates?.[1])
  if (Number.isFinite(lng) && Number.isFinite(lat)) {
    handleMiniMapJump({ lng, lat })
  }
}

function computePointerAngleDeg(lngLat, center) {
  if (!lngLat || !center) return null
  const dxM = (lngLat.lng - center[0]) * metersPerDegLng(center[1])
  const dyM = (lngLat.lat - center[1]) * 111200
  if (Math.hypot(dxM, dyM) < 1.2) return null
  return (Math.atan2(dyM, dxM) * 180) / Math.PI
}

function normalizeSignedDeg(deg) {
  const wrapped = (((deg + 180) % 360) + 360) % 360 - 180
  return Math.round(wrapped)
}

function cleanupStationDrag() {
  stationDragCleanup?.()
  stationDragCleanup = null
  stationDragState = null
  map?.dragPan?.enable?.()
}

function resetAllOverlayPanels() {
  leftParamsOpen.value = true
  advancedParamsOpen.value = false
  inspectSidebarOpen.value = false
  visionMenuOpen.value = false
  drawMenuOpen.value = false
  dispatchModalOpen.value = false
  inspectedBuilding.value = null
}

function disposeMap() {
  cleanupStationDrag()
  clearDrawLabelMarkers()
  syncStreet(null)
  removeDistrictLayer()
  mapReady.value = false
  closeupZoom.value = false
  localGeometry.value = null
  advancedParamsOpen.value = false
  activeDrawTool.value = ''
  drawItems.value = []
  drawDraftPoints.value = []
  drawHoverCoord.value = null
  fetchController?.abort()
  fetchController = null
  if (map) {
    map.remove()
    map = null
  }
  miniCameraState.value = null
  miniSelectedStationId.value = ''
}

function isProposedStationEvent(event) {
  return Boolean(event?.features?.some(feat => feat?.properties?.isProposed))
}

async function initLocal3DScene() {
  if (!props.open || !centerCoords.value) {
    disposeMap()
    return
  }
  disposeMap()
  inspectedBuilding.value = null
  errorMsg.value = ''
  loading.value = true

  // 同步主界面默认建筑着色模式（素雅白模 / 分区设色）
  symbologyMode.value = merged3DConfig.value.buildingColorMode === 'default' ? 'clay' : 'fzone'

  const seq = ++fetchSeq
  const controller = new AbortController()
  fetchController = controller
  const center = centerCoords.value

  try {
    const scene = await fetchLocalCity3DScene({
      lng: center[0],
      lat: center[1],
      radiusM: props.radiusM,
      region: props.regionId,
      signal: controller.signal,
    })
    if (seq !== fetchSeq || !props.open) return

    const geometry = {
      buildings: scene.buildings,
      landmarks: scene.landmarks,
      roads: scene.roads,
      water: scene.water,
      landuse: scene.landuse,
    }
    geometry.index = indexCityGeometry(geometry)
    if (props.regionId === 'weidu') {
      geometry.district = buildXuduDistrict(geometry)
    }
    localGeometry.value = geometry

    await nextTick()
    if (seq !== fetchSeq || !props.open || !mapContainerRef.value) return

    map = new MapLibreMap({
      container: mapContainerRef.value,
      style: buildMapStyle(scene, center, geometry.district),
      center,
      zoom: 17.6,
      pitch: 58,
      bearing: -24,
      maxPitch: 76,
      minZoom: 13.8,
      maxZoom: CITY_3D_MAX_ZOOM,
      antialias: true,
      attributionControl: false,
    })

    map.addControl(new ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left')

    map.on('click', 'buildings-3d', event => {
      if (activeDrawTool.value) return
      const feat = event.features?.[0]
      if (!feat) return
      const p = feat.properties || {}
      const distM = Math.round(
        Math.hypot((event.lngLat.lng - center[0]) * metersPerDegLng(center[1]), (event.lngLat.lat - center[1]) * 111200),
      )
      const hVal = typeof p.h === 'number' ? p.h : (typeof p.height === 'number' ? p.height : null)
      inspectedBuilding.value = {
        name: p.n || p.name || p.cl || '实测建筑',
        heightM: hVal !== null ? Number(hVal).toFixed(1) : '—',
        floors: p.f || '—',
        areaM2: typeof p.a === 'number' ? Math.round(p.a) : null,
        fzoneLabel: FZONE_LABEL_MAP[p.fz] || '综合建筑',
        distM,
      }
    })

    map.on('click', 'landmarks-3d', event => {
      if (activeDrawTool.value) return
      const feat = event.features?.[0]
      if (!feat) return
      const p = feat.properties || {}
      const distM = Math.round(
        Math.hypot((event.lngLat.lng - center[0]) * metersPerDegLng(center[1]), (event.lngLat.lat - center[1]) * 111200),
      )
      inspectedBuilding.value = {
        name: p.name || '魏都地标',
        heightM: typeof p.totalH === 'number' ? Number(p.totalH).toFixed(1) : (p.height ?? '—'),
        floors: p.floors || '—',
        areaM2: typeof p.area === 'number' ? Math.round(p.area) : null,
        fzoneLabel: p.badge || '分层精模地标',
        distM,
      }
    })

    for (const layerId of ['buildings-3d', 'landmarks-3d']) {
      map.on('mouseenter', layerId, () => {
        if (map && !activeDrawTool.value && !stationDragState) map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', layerId, () => {
        if (map && !stationDragState) map.getCanvas().style.cursor = activeDrawTool.value ? 'crosshair' : ''
      })
    }

    // 支持在 3D 场景中直接左键拖动拟建充电站旋转朝向
    for (const stationLayerId of ['stations-structures-3d', 'stations-vehicles-3d', 'station-vehicle-hit', 'station-hardware-hit']) {
      map.on('mouseenter', stationLayerId, event => {
        if (map && !activeDrawTool.value && !stationDragState && isProposedStationEvent(event)) {
          map.getCanvas().style.cursor = 'grab'
        }
      })
      map.on('mouseleave', stationLayerId, () => {
        if (map && !stationDragState) {
          map.getCanvas().style.cursor = activeDrawTool.value ? 'crosshair' : ''
        }
      })
      map.on('mousedown', stationLayerId, event => {
        if (activeDrawTool.value || event.originalEvent?.button !== 0 || !isProposedStationEvent(event)) return
        if (!proposedPlacement.value) return
        event.preventDefault?.()
        event.originalEvent?.stopPropagation?.()
        cleanupStationDrag()

        // 旋转以按下时的展示中心为轴，避免退让重算改变拖动角度。
        const pivot = proposedPlacement.value.center
        const startAngle = computePointerAngleDeg(event.lngLat, pivot)
        stationDragState = {
          startPointerDeg: startAngle ?? 0,
          startHeadingDeg: stationHeadingDeg.value,
        }
        map?.dragPan?.disable?.()
        if (map) map.getCanvas().style.cursor = 'grabbing'

        const onMove = moveEvent => {
          if (!stationDragState || !moveEvent?.lngLat) return
          const curAngle = computePointerAngleDeg(moveEvent.lngLat, pivot)
          if (curAngle == null) return
          stationHeadingDeg.value = normalizeSignedDeg(
            stationDragState.startHeadingDeg + (curAngle - stationDragState.startPointerDeg),
          )
        }
        const onEnd = () => {
          cleanupStationDrag()
          syncLocalCityDetails()
          if (map) map.getCanvas().style.cursor = activeDrawTool.value ? 'crosshair' : ''
        }

        map.on('mousemove', onMove)
        window.addEventListener('mouseup', onEnd)
        window.addEventListener('blur', onEnd)
        stationDragCleanup = () => {
          map?.off?.('mousemove', onMove)
          window.removeEventListener('mouseup', onEnd)
          window.removeEventListener('blur', onEnd)
        }
      })
    }

    // 同步 3D 踏勘镜头位置、朝向与视野范围给 2D 参考小地图与精细模型图层
    syncMiniCameraFromMap()
    map.on('load', () => {
      if (seq !== fetchSeq || !map) return
      mapReady.value = true
      syncMiniCameraFromMap()
      syncLocalVisualConfig()
      syncLocalStations3D()
      syncLocalCityDetails()
      syncDrawOverlays()
    })
    map.on('move', syncMiniCameraFromMap)
    map.on('moveend', () => {
      syncMiniCameraFromMap()
      syncLocalCityDetails()
    })

    // 绑定 3D 踏勘空间测量与绘图交互事件
    map.on('click', handleMapClickForDraw)
    map.on('dblclick', handleMapDblClickForDraw)
    map.on('mousemove', handleMapMouseMoveForDraw)
  } catch (error) {
    if (error?.name === 'AbortError' || seq !== fetchSeq) return
    errorMsg.value = error?.message || '局部 3D 实景加载失败'
  } finally {
    if (seq === fetchSeq) {
      loading.value = false
    }
  }
}

function handleKeydown(event) {
  if (event.key === 'Escape' && props.open) {
    if (drawDraftPoints.value.length > 0) {
      drawDraftPoints.value = []
      drawHoverCoord.value = null
      syncDrawOverlays()
      return
    }
    if (activeDrawTool.value) {
      setDrawTool('')
      return
    }
    if (dispatchModalOpen.value) {
      dispatchModalOpen.value = false
      return
    }
    if (visionMenuOpen.value) {
      visionMenuOpen.value = false
      return
    }
    if (drawMenuOpen.value) {
      drawMenuOpen.value = false
      return
    }
    if (inspectSidebarOpen.value) {
      inspectSidebarOpen.value = false
      return
    }
    if (advancedParamsOpen.value) {
      advancedParamsOpen.value = false
      return
    }
    emit('close')
  }
}

watch(
  drawStyle,
  () => {
    if (drawDraftPoints.value.length > 0) {
      syncDrawOverlays()
    }
  },
  { deep: true },
)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      resetAllOverlayPanels()
    }
  },
  { immediate: true },
)

watch(
  () => [props.open, centerCoords.value?.[0], centerCoords.value?.[1], props.radiusM, props.regionId],
  ([isOpen]) => {
    if (isOpen) {
      window.addEventListener('keydown', handleKeydown)
      void initLocal3DScene()
    } else {
      window.removeEventListener('keydown', handleKeydown)
      disposeMap()
    }
  },
  { immediate: true },
)

// 旋转拖动结束后再同步树位，避免每帧重建周边建筑。
watch(proposedPlacement, (current, previous) => {
  if (stationDragState) return
  if (current?.center[0] === previous?.center[0] && current?.center[1] === previous?.center[1]) return
  syncLocalCityDetails()
})

watch(
  localLiveStations3D,
  () => {
    syncLocalStations3D()
  },
)

watch(
  [() => props.darkTheme, merged3DConfig],
  () => {
    syncLocalVisualConfig()
    syncLocalCityDetails()
  },
  { deep: true },
)

onBeforeUnmount(() => {
  if (dispatchToastTimer !== null) {
    window.clearTimeout(dispatchToastTimer)
    dispatchToastTimer = null
  }
  window.removeEventListener('keydown', handleKeydown)
  disposeMap()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="local-3d-backdrop"
      :class="{ 'is-dark': props.darkTheme }"
      role="dialog"
      aria-modal="true"
      aria-label="新增选址 1km 局部 3D 实景踏勘"
      @click.self="emit('close')"
    >
      <section class="local-3d-shell">
        <!-- 顶部悬浮控制头 -->
        <header class="modal-head">
          <div class="head-brand">
            <span class="badge-3d">3D 踏勘</span>
            <strong class="site-title">{{ stationCode }} · {{ stationName }}</strong>
            <span v-if="localGeometry && !proposedPlacement" class="grid-tag">未确认可用站坪，仅显示原始点位</span>
            <span v-else-if="proposedPlacement?.offsetM" class="grid-tag">模型退让 {{ proposedPlacement.offsetM }} m，选址坐标不变</span>
            <span v-if="props.localImpact?.anchorGridId" class="grid-tag">
              {{ props.localImpact.anchorGridId }} · {{ props.radiusM }}m 实景圈
            </span>
          </div>

          <div class="head-controls">
            <div class="seg-group" role="tablist" aria-label="3D 建筑设色模式">
              <button
                v-for="opt in SYMBOLOGY_OPTIONS"
                :key="opt.key"
                type="button"
                role="tab"
                class="seg-btn"
                :class="{ 'is-active': symbologyMode === opt.key }"
                :aria-selected="symbologyMode === opt.key"
                @click="updateSymbology(opt.key)"
              >
                {{ opt.label }}
              </button>
            </div>

            <button
              type="button"
              class="head-pill-btn"
              :class="{ 'is-active': satelliteEnabled }"
              :aria-pressed="satelliteEnabled"
              title="叠加 Esri 真实航拍卫星影像底图（免 Key）"
              @click="toggleSatelliteBasemap"
            >
              <svg class="seg-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.35" />
                <path d="M2.6 8h10.8M8 2.4c1.6 1.6 2.4 3.5 2.4 5.6S9.6 12 8 13.6C6.4 12 5.6 10.1 5.6 8S6.4 4 8 2.4Z" stroke="currentColor" stroke-width="1.2" />
              </svg>
              <span>卫星实景</span>
            </button>

            <!-- 建模软件风格 3D 视角切换符号（等轴近景 / 广角轴测 / 正交顶视） -->
            <div class="seg-group is-icon-views" role="tablist" aria-label="3D 踏勘视角预设">
              <button
                v-for="cam in CAMERA_OPTIONS"
                :key="cam.key"
                type="button"
                role="tab"
                class="seg-btn is-view-icon"
                :class="{ 'is-active': cameraPreset === cam.key }"
                :aria-selected="cameraPreset === cam.key"
                :title="cam.label"
                :aria-label="cam.label"
                @click="applyCameraPreset(cam.key)"
              >
                <!-- 近景站棚：等轴 3D 立方体聚焦视角符号 -->
                <svg v-if="cam.key === 'closeup'" class="view-sym-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path d="M9 2.6 14.4 5.7v6.6L9 15.4 3.6 12.3V5.7L9 2.6Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                  <path d="M9 2.6v6.4m0 0 5.4-3.3M9 9l-5.4-3.3M9 9v6.4" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                  <circle cx="9" cy="9" r="1.5" fill="currentColor" />
                </svg>
                <!-- 街区环览：广角三维透视网格视角符号 -->
                <svg v-else-if="cam.key === 'neighborhood'" class="view-sym-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path d="M2.6 12.6 9 15.6l6.4-3-6.4-3-6.4 3Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M6.6 10.6V6.2l2.4-1.3 2.4 1.3v4.4" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M9 4.9v6.2" stroke="currentColor" stroke-width="1.15" />
                </svg>
                <!-- 总平俯视：建模软件顶面高亮正交顶视图符号 -->
                <svg v-else class="view-sym-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path d="M9 2.6 14.4 5.7 9 8.8 3.6 5.7 9 2.6Z" fill="currentColor" fill-opacity="0.24" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                  <path d="M3.6 5.7v6.4L9 15.2l5.4-3.1V5.7" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 1.6" stroke-linejoin="round" />
                </svg>
              </button>
            </div>

            <!-- 主行动按钮：派发踏勘任务 -->
            <button
              type="button"
              class="phone-dispatch-btn"
              :class="{ 'is-active': dispatchModalOpen }"
              :aria-expanded="dispatchModalOpen"
              title="派人前往当前区域实地核验 / 复制勘探信息"
              aria-label="派发踏勘任务"
              @click="toggleDispatchModal"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path
                  d="M5.2 3.2h2.3l1.1 2.8-1.4 1.1a8.2 8.2 0 0 0 3.7 3.7l1.1-1.4 2.8 1.1v2.3a1.3 1.3 0 0 1-1.4 1.3C7.9 13.8 4.2 10.1 3.9 4.6a1.3 1.3 0 0 1 1.3-1.4Z"
                  stroke="currentColor"
                  stroke-width="1.45"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
              <span>派发踏勘任务</span>
            </button>

            <button
              type="button"
              class="close-btn"
              aria-label="关闭 3D 踏勘窗口"
              @click="emit('close')"
            >
              ×
            </button>
          </div>
        </header>

        <!-- 3D 实景主画布 + 右侧可收起悬浮侧边栏抽屉 + 右侧极细图标侧边栏 -->
        <div class="modal-body-grid" :class="{ 'is-sidebar-open': inspectSidebarOpen }">
          <div class="stage-wrap">
            <div
              ref="mapContainerRef"
              class="stage-canvas"
              :class="`is-vision-${visionMode}`"
            ></div>

            <!-- 传感器光学滤镜微质感氛围层（仅在暗夜/热成像/夜视态显示，不拦截鼠标交互） -->
            <div
              v-if="visionMode !== 'normal'"
              class="vision-hud-vignette"
              :class="`is-vision-${visionMode}`"
              aria-hidden="true"
            ></div>

            <!-- 顶部居中极简战术 HUD 遥测条（实时显示经纬度、方位角、俯仰角与变倍） -->
            <div
              v-if="hudTelemetry"
              class="hud-telemetry-bar"
              :class="[
                `is-vision-${visionMode}`,
                {
                  'is-shifted-adv': leftParamsOpen && advancedParamsOpen && !inspectSidebarOpen && !dispatchModalOpen,
                  'is-shifted-left': dispatchModalOpen && !leftParamsOpen,
                  'is-hidden-crowded': (leftParamsOpen && advancedParamsOpen && inspectSidebarOpen) || (leftParamsOpen && dispatchModalOpen),
                },
              ]"
              aria-label="3D 镜头实时遥测数据"
            >
              <span class="hud-mode-tag">{{ visionMeta.hudTag }}</span>
              <span class="hud-sep" aria-hidden="true">|</span>
              <span class="hud-coords">{{ hudTelemetry.coordsText }}</span>
              <span class="hud-sep" aria-hidden="true">·</span>
              <span class="hud-metric">HDG <strong>{{ hudTelemetry.hdgText }}</strong></span>
              <span class="hud-metric">PITCH <strong>{{ hudTelemetry.pitchText }}</strong></span>
              <span class="hud-metric"><strong>{{ hudTelemetry.zoomText }}</strong></span>
            </div>

          <!-- 左上悬浮：极简 5 核心参数面板 + 右侧滑出高级参数抽屉 -->
          <Site3dParamsPanel
            v-model:open="leftParamsOpen"
            v-model:advanced-open="advancedParamsOpen"
            :candidate="props.candidate"
            :station-config="props.stationConfig"
            :station-heading-deg="stationHeadingDeg"
            :land-mode="props.landMode"
            :buffer-radius-m="props.radiusM"
            :buffer-station-clearance-m="props.bufferStationClearanceM"
            :max-land-price-per-m2="props.maxLandPricePerM2"
            :max-budget-wan="props.maxBudgetWan"
            :max-transformer-kva="props.maxTransformerKva"
            :max-queue-minutes="props.maxQueueMinutes"
            :rejected-candidates="props.rejectedCandidates"
            :solver-comparison="props.solverComparison"
            :decision-impact="props.decisionImpact"
            :post-impact="props.postImpact"
            :local-impact="props.localImpact"
            :dark-theme="props.darkTheme"
            @select-station-tier="emit('select-station-tier', $event)"
            @change-station-config="emit('change-station-config', $event)"
            @update:station-heading-deg="stationHeadingDeg = $event"
            @change-land-mode="emit('change-land-mode', $event)"
            @change-buffer-radius="emit('change-buffer-radius', $event)"
            @change-station-clearance="emit('change-station-clearance', $event)"
            @change-max-land-price="emit('change-max-land-price', $event)"
            @reset-spatial-filters="emit('reset-spatial-filters')"
            @change-max-budget-wan="emit('change-max-budget-wan', $event)"
            @change-max-transformer-kva="emit('change-max-transformer-kva', $event)"
            @change-max-queue-minutes="emit('change-max-queue-minutes', $event)"
            @reset-solver-constraints="emit('reset-solver-constraints')"
            @open-dispatch="openDispatchModal"
          />

          <!-- 建筑点击实名信息卡（随左侧面板与高级抽屉开合自动避让） -->
          <div
            v-if="inspectedBuilding"
            class="building-inspect-card"
            :class="{
              'is-shifted': leftParamsOpen && !advancedParamsOpen,
              'is-shifted-adv': leftParamsOpen && advancedParamsOpen,
            }"
          >
            <div class="bi-head">
              <strong>{{ inspectedBuilding.name }}</strong>
              <button type="button" class="bi-close" aria-label="关闭建筑信息" @click="inspectedBuilding = null">×</button>
            </div>
            <div class="bi-meta">
              <span>{{ inspectedBuilding.fzoneLabel }}</span>
              <span>高 {{ inspectedBuilding.heightM }}m · {{ inspectedBuilding.floors }}层</span>
              <span>距拟建站 {{ inspectedBuilding.distM }}m</span>
            </div>
          </div>

          <!-- 右下悬浮：2D 参考小地图（默认收起为胶囊，点击展开并可与 3D 镜头联动飞跃） -->
          <Mini2DReferenceMap
            v-if="props.open && miniCameraState"
            class="local3d-minimap"
            :camera="miniCameraState"
            :boundary-wgs84="props.boundaryGeojson"
            :stations="props.stations"
            :selected-station-id="miniSelectedStationId"
            :focus-point="miniFocusPoint"
            :dark-theme="props.darkTheme"
            :show-switch-to-2d="false"
            :default-collapsed="true"
            @jump-to="handleMiniMapJump"
            @select-station="handleMiniMapSelectStation"
          />

          <div v-if="dispatchToast && !dispatchModalOpen" class="dispatch-toast" role="status">
            {{ dispatchToast }}
          </div>

          <!-- 加载态与错误态 -->
          <div v-if="loading" class="stage-overlay">
            <span class="spinner" aria-hidden="true"></span>
            <span>正在裁剪周边 {{ props.radiusM }}m 实测 3D 建筑群…</span>
          </div>
            <div v-else-if="errorMsg" class="stage-overlay is-error">
              <span>{{ errorMsg }}</span>
              <button type="button" class="retry-btn" @click="initLocal3DScene">重试</button>
            </div>
          </div>

          <!-- 复制勘探信息与选择派人核验浮层（默认关闭，点击顶栏「复制勘探」展开） -->
          <Site3dSurveyDispatchPopover
            :open="dispatchModalOpen"
            :candidate="props.candidate"
            :local-impact="props.localImpact"
            :station-config="props.stationConfig"
            :camera-state="miniCameraState"
            :radius-m="props.radiusM"
            :heading-deg="stationHeadingDeg"
            :symbology-mode="symbologyMode"
            :land-mode="props.landMode"
            :max-budget-wan="props.maxBudgetWan"
            :max-transformer-kva="props.maxTransformerKva"
            :max-queue-minutes="props.maxQueueMinutes"
            :draw-summaries="drawSummaryTexts"
            :region-id="props.regionId"
            :dark-theme="props.darkTheme"
            @close="dispatchModalOpen = false"
            @dispatched="handleSurveyDispatched"
          />

          <!-- 右侧单功能悬浮勘验卡（点击侧边栏哪一项，仅展示对应那一个功能） -->
          <aside
            v-if="inspectSidebarOpen"
            class="inspect-side-panel"
            aria-label="3D 实地勘验与电网核查单功能面板"
          >
            <div class="isp-drawer-bar">
              <strong class="isp-drawer-title">{{ activeInspectTitle }}</strong>
              <button
                type="button"
                class="isp-collapse-btn"
                title="收起面板"
                aria-label="收起面板"
                @click="inspectSidebarOpen = false"
              >
                <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M5.2 3.2 9 7l-3.8 3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
            </div>

            <div ref="inspectBodyRef" class="isp-scroll-body">
            <!-- 1. 空间核验（自动前置参考） -->
            <section v-if="activeInspectSection === 'checks' && consolidatedChecks.length > 0" data-isp-sec="checks" class="isp-card" @mouseleave="hoveredCheckKey = ''">
              <div class="isp-head">
                <span class="isp-title">空间核验</span>
                <span class="isp-pill" :class="checkPassStats.hasHardFail ? 'is-fail' : 'is-pass'">
                  {{ checkPassStats.hasHardFail ? '✕' : '✓' }} {{ checkPassStats.summaryText }}
                </span>
              </div>
              <div class="isp-check-pills">
                <button
                  v-for="ck in consolidatedChecks"
                  :key="ck.key"
                  type="button"
                  class="isp-check-pill"
                  :class="ck.passed ? 'is-pass' : (ck.isSoft ? 'is-warn' : 'is-fail')"
                  @mouseenter="hoveredCheckKey = ck.key"
                  @click="hoveredCheckKey = hoveredCheckKey === ck.key ? '' : ck.key"
                >
                  <i>{{ ck.passed ? '✓' : (ck.isSoft ? '!' : '✕') }}</i>
                  <span>{{ ck.shortLabel }}</span>
                </button>
              </div>
              <p class="isp-check-detail">
                {{ hoveredCheckItem ? `${hoveredCheckItem.label}：${hoveredCheckItem.detail}` : '悬停上方胶囊查看建筑、水体、居住区与站距核验明细' }}
              </p>
            </section>

            <!-- 2. 踏勘核验（3D 现场人工前置判别） -->
            <section v-else-if="activeInspectSection === 'field' && verification" data-isp-sec="field" class="isp-card">
              <div class="isp-head">
                <span class="isp-title">踏勘核验</span>
                <span class="isp-pill" :class="`is-${verification.badgeTone}`">{{ verification.badgeLabel }}</span>
              </div>
              <p class="isp-hint">结合左侧 3D 实景建筑与道路，点击切换核验结论（待 → ✓ → ✕）：</p>
              <div class="isp-dim-grid">
                <button
                  v-for="dim in CHECKLIST_DIMENSIONS"
                  :key="dim.key"
                  type="button"
                  class="isp-dim-btn"
                  :class="`is-${CHECKLIST_STATUS_META[verification.checklist[dim.key]]?.tone || 'amber'}`"
                  @click="cycleChecklistDimension(dim.key)"
                >
                  <span class="isp-dim-name">{{ SHORT_DIM_LABELS[dim.key] || dim.label }}</span>
                  <strong class="isp-dim-state">
                    {{ CHECKLIST_STATUS_META[verification.checklist[dim.key]]?.label === '已满足' ? '✓ 存在' : (CHECKLIST_STATUS_META[verification.checklist[dim.key]]?.label === '受限' ? '✕ 受阻' : '待核验') }}
                  </strong>
                </button>
              </div>
            </section>

            <!-- 3. 周边可用载体（450m 查勘完整名称展示） -->
            <section v-else-if="activeInspectSection === 'carriers' && props.nearbyCarriers" data-isp-sec="carriers" class="isp-card">
              <div class="isp-head">
                <span class="isp-title">周边可用载体</span>
                <span class="isp-meta">{{ props.nearbyCarriers.searchRadiusM || 450 }}m 查勘</span>
              </div>
              <div class="isp-carrier-group">
                <div class="isp-carrier-subhead">
                  <span>地上公共停车</span>
                  <strong>{{ props.nearbyCarriers.surfaceCount }} 处</strong>
                </div>
                <ul v-if="props.nearbyCarriers.surfaceParkings?.length" class="isp-carrier-list">
                  <li
                    v-for="p in props.nearbyCarriers.surfaceParkings.slice(0, 3)"
                    :key="p.id"
                    class="is-clickable"
                    :title="p.coordinates ? `点击 3D 镜头飞至：${p.name}` : p.name"
                    @click="p.coordinates && handleMiniMapJump({ lng: p.coordinates[0], lat: p.coordinates[1] })"
                  >
                    <span class="isp-c-name">{{ p.name }}</span>
                    <em class="isp-c-dist">{{ p.distM }}m</em>
                  </li>
                </ul>
                <p v-else class="isp-empty">周边无现成地上停车场</p>
              </div>

              <div class="isp-carrier-group">
                <div class="isp-carrier-subhead">
                  <span>地下车库 / 地下室</span>
                  <strong>{{ props.nearbyCarriers.undergroundCount }} 处</strong>
                </div>
                <ul v-if="props.nearbyCarriers.undergroundParkings?.length" class="isp-carrier-list">
                  <li
                    v-for="p in props.nearbyCarriers.undergroundParkings.slice(0, 3)"
                    :key="p.id"
                    class="is-clickable"
                    :title="p.coordinates ? `点击 3D 镜头飞至：${p.name}` : p.name"
                    @click="p.coordinates && handleMiniMapJump({ lng: p.coordinates[0], lat: p.coordinates[1] })"
                  >
                    <span class="isp-c-name">{{ p.name }}</span>
                    <em class="isp-c-dist">{{ p.distM }}m</em>
                  </li>
                </ul>
                <p v-else class="isp-empty">周边无登记地下车库</p>
              </div>
            </section>

            <!-- 4. 24h 电网负荷曲线（配合配电核验评估） -->
            <section v-else-if="activeInspectSection === 'grid' && loadEcon" data-isp-sec="grid" class="isp-card">
              <div class="isp-head">
                <span class="isp-title">24h 电网负荷曲线</span>
                <span class="isp-meta">{{ loadEcon.transformerKva }} kVA</span>
              </div>
              <div v-if="activeGridLoadPoint" class="isp-load-readout">
                <span>{{ activeGridLoadPoint.hourLabel }} 预测负荷 <strong>{{ Math.round(activeGridLoadPoint.powerKw) }} kW</strong></span>
                <span>配变负载 <strong>{{ activeGridLoadPct }}%</strong></span>
              </div>
              <svg
                v-if="gridCurve.points.length > 0"
                class="isp-load-svg"
                :viewBox="`0 0 ${LOAD_W} ${LOAD_H}`"
                role="img"
                aria-label="24 小时电网负荷曲线"
                @mouseleave="hoveredLoadHour = null"
              >
                <defs>
                  <linearGradient id="isp-load-grad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#2563eb" stop-opacity="0.28" />
                    <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02" />
                  </linearGradient>
                </defs>
                <path :d="gridCurve.areaPath" fill="url(#isp-load-grad)" />
                <path :d="gridCurve.linePath" fill="none" stroke="#2563eb" stroke-width="1.8" stroke-linecap="round" />
                <circle
                  v-if="activeGridLoadPoint"
                  :cx="activeGridLoadPoint.x"
                  :cy="activeGridLoadPoint.y"
                  r="3.2"
                  fill="#2563eb"
                  stroke="#ffffff"
                  stroke-width="1.4"
                />
                <rect
                  v-for="pt in gridCurve.points"
                  :key="pt.hour"
                  :x="pt.x - 5"
                  y="4"
                  width="10"
                  :height="LOAD_H - 18"
                  fill="transparent"
                  @mouseenter="hoveredLoadHour = pt.hour"
                />
                <text x="6" :y="LOAD_H - 4" class="isp-axis">00:00</text>
                <text :x="LOAD_W * 0.5" :y="LOAD_H - 4" text-anchor="middle" class="isp-axis">12:00</text>
                <text :x="LOAD_W - 6" :y="LOAD_H - 4" text-anchor="end" class="isp-axis">23:00</text>
              </svg>
            </section>
            </div>
          </aside>

          <!-- 右侧极细图标侧边栏（默认收起抽屉还给 3D 全景，点任意图标即展开对应勘验区块） -->
          <nav class="inspect-rail" aria-label="3D 勘验核查侧边栏开关">
            <button
              type="button"
              class="inspect-rail-btn"
              :class="{ 'is-active': inspectSidebarOpen && activeInspectSection === 'checks' }"
              title="空间核验"
              aria-label="空间核验"
              @click="openInspectSection('checks')"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M9 2.5 14.5 5v4.4c0 3.2-2.3 5.4-5.5 6.3-3.2-.9-5.5-3.1-5.5-6.3V5L9 2.5Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
                <path d="m6.5 9.2 1.7 1.7 3.4-3.5" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span class="ir-tip" role="tooltip">空间核验</span>
            </button>

            <button
              type="button"
              class="inspect-rail-btn"
              :class="{ 'is-active': inspectSidebarOpen && activeInspectSection === 'field' }"
              title="踏勘核验"
              aria-label="踏勘核验"
              @click="openInspectSection('field')"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <rect x="3.2" y="2.8" width="11.6" height="12.4" rx="2.2" stroke="currentColor" stroke-width="1.45" />
                <path d="M6.2 6.8h5.6M6.2 9.6h5.6M6.2 12.4h3.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
              </svg>
              <span class="ir-tip" role="tooltip">踏勘核验</span>
            </button>

            <button
              type="button"
              class="inspect-rail-btn"
              :class="{ 'is-active': inspectSidebarOpen && activeInspectSection === 'carriers' }"
              title="周边可用载体"
              aria-label="周边可用载体"
              @click="openInspectSection('carriers')"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="12" height="12" rx="2.6" stroke="currentColor" stroke-width="1.45" />
                <path d="M7.2 12.6V5.6h2.6a2.1 2.1 0 1 1 0 4.2H7.2" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span class="ir-tip" role="tooltip">周边载体</span>
            </button>

            <button
              type="button"
              class="inspect-rail-btn"
              :class="{ 'is-active': inspectSidebarOpen && activeInspectSection === 'grid' }"
              title="24h 电网负荷曲线"
              aria-label="24h 电网负荷曲线"
              @click="openInspectSection('grid')"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M2.6 13.8h12.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
                <path d="m3.5 11.2 3.1-3 2.6 1.8 3.1-4.2 2.2 1.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span class="ir-tip" role="tooltip">电网负荷</span>
            </button>

            <!-- 中间留白间隙：划分「勘验功能区」与「滤镜与绘图工具区」 -->
            <div class="ir-spacer" aria-hidden="true">
              <span class="ir-divider"></span>
            </div>

            <div class="ir-vision-wrap">
              <button
                type="button"
                class="inspect-rail-btn"
                :class="{ 'is-active': visionMenuOpen || visionMode !== 'normal' }"
                :aria-expanded="visionMenuOpen"
                title="光学与传感器滤镜"
                aria-label="光学与传感器滤镜"
                @click="toggleVisionMenu"
              >
                <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="5.5" stroke="currentColor" stroke-width="1.4" />
                  <path d="M9 3.5a5.5 5.5 0 0 1 0 11V3.5Z" fill="currentColor" fill-opacity="0.22" />
                  <circle cx="9" cy="9" r="1.7" stroke="currentColor" stroke-width="1.3" />
                </svg>
                <span v-if="visionMode !== 'normal'" class="ir-active-dot" aria-hidden="true"></span>
                <span v-if="!visionMenuOpen" class="ir-tip" role="tooltip">光学滤镜 · {{ visionMeta.label }}</span>
              </button>

              <div v-if="visionMenuOpen" class="ir-vision-popover" role="menu" aria-label="选择光学滤镜">
                <div class="ir-vp-title">光学滤镜</div>
                <button
                  v-for="v in VISION_FILTER_OPTIONS"
                  :key="v.key"
                  type="button"
                  role="menuitemradio"
                  class="ir-vp-item"
                  :class="{ 'is-selected': visionMode === v.key }"
                  :aria-checked="visionMode === v.key"
                  @click="selectVisionMode(v.key)"
                >
                  <span>{{ v.label }}</span>
                  <span class="ir-vp-tag">{{ v.hudTag }}</span>
                </button>
              </div>
            </div>

            <!-- 测量与绘图工具（标点 / 测距 / 测面 / 画圆 + 颜色 / 粗细 / 大小 / 透明度调节） -->
            <div class="ir-vision-wrap">
              <button
                type="button"
                class="inspect-rail-btn"
                :class="{ 'is-active': drawMenuOpen || Boolean(activeDrawTool) || drawItems.length > 0 }"
                :aria-expanded="drawMenuOpen"
                title="空间测量与标注绘图"
                aria-label="空间测量与标注绘图"
                @click="toggleDrawMenu"
              >
                <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                  <path d="M12.6 2.8a1.9 1.9 0 0 1 2.6 2.6L6.8 13.8 3.2 14.8l1-3.6 8.4-8.4Z" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
                  <path d="M10.8 4.6 13.4 7.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
                </svg>
                <span v-if="activeDrawTool || drawItems.length > 0" class="ir-active-dot" aria-hidden="true"></span>
                <span v-if="!drawMenuOpen" class="ir-tip" role="tooltip">
                  {{ activeDrawMeta ? `绘制中 · ${activeDrawMeta.label}` : '测量与绘图' }}
                </span>
              </button>

              <div v-if="drawMenuOpen" class="ir-draw-popover" role="dialog" aria-label="3D 测量与绘图工具">
                <div class="ir-dp-head">
                  <span class="ir-vp-title">测量与绘图</span>
                  <span v-if="latestDrawSummary" class="ir-dp-metric">{{ latestDrawSummary.metricText }}</span>
                </div>

                <!-- 4 种工具切换 -->
                <div class="ir-draw-tools" role="group" aria-label="选择测量或绘图工具">
                  <button
                    v-for="t in DRAW_TOOL_OPTIONS"
                    :key="t.key"
                    type="button"
                    class="ir-dt-btn"
                    :class="{ 'is-active': activeDrawTool === t.key }"
                    :title="t.hint"
                    @click="setDrawTool(t.key)"
                  >
                    {{ t.label }}
                  </button>
                </div>

                <p class="ir-dp-hint">
                  {{ activeDrawMeta ? `${activeDrawMeta.label}：${activeDrawMeta.hint}（Esc 退出）` : '选择上方工具后，在 3D 场景内左键点击绘制' }}
                </p>

                <!-- 颜色选择（6 色预设 + 自定义取色器） -->
                <div class="ir-style-row">
                  <span class="ir-style-label">颜色</span>
                  <div class="ir-color-row">
                    <button
                      v-for="c in DRAW_COLOR_PRESETS"
                      :key="c.key"
                      type="button"
                      class="ir-color-dot"
                      :class="{ 'is-selected': drawStyle.color.toLowerCase() === c.value.toLowerCase() }"
                      :style="{ background: c.value }"
                      :title="c.label"
                      :aria-label="c.label"
                      @click="drawStyle.color = c.value"
                    ></button>
                    <label class="ir-color-picker" title="自定义颜色">
                      <input v-model="drawStyle.color" type="color" aria-label="自定义绘图颜色" />
                      <span :style="{ background: drawStyle.color }"></span>
                    </label>
                  </div>
                </div>

                <!-- 线宽粗细 -->
                <label class="ir-slider-row">
                  <span class="ir-style-label">粗细</span>
                  <input v-model.number="drawStyle.strokeWidth" type="range" min="1" max="10" step="0.5" aria-label="线条粗细" />
                  <strong>{{ drawStyle.strokeWidth }}px</strong>
                </label>

                <!-- 标记大小 -->
                <label class="ir-slider-row">
                  <span class="ir-style-label">大小</span>
                  <input v-model.number="drawStyle.pointSize" type="range" min="4" max="14" step="1" aria-label="标记大小" />
                  <strong>{{ drawStyle.pointSize }}px</strong>
                </label>

                <!-- 填充透明度 -->
                <label class="ir-slider-row">
                  <span class="ir-style-label">填充</span>
                  <input v-model.number="drawStyle.fillOpacity" type="range" min="0.05" max="0.6" step="0.05" aria-label="填充透明度" />
                  <strong>{{ Math.round(drawStyle.fillOpacity * 100) }}%</strong>
                </label>

                <!-- 操作栏 -->
                <div class="ir-dp-actions">
                  <button
                    v-if="drawDraftPoints.length >= (activeDrawTool === 'polygon' ? 3 : 2)"
                    type="button"
                    class="ir-dp-btn is-primary"
                    @click="finishCurrentDraw"
                  >
                    完成
                  </button>
                  <button
                    type="button"
                    class="ir-dp-btn"
                    :disabled="drawDraftPoints.length === 0 && drawItems.length === 0"
                    @click="undoLastDraw"
                  >
                    撤销
                  </button>
                  <button
                    type="button"
                    class="ir-dp-btn is-danger"
                    :disabled="drawDraftPoints.length === 0 && drawItems.length === 0"
                    @click="clearAllDraws"
                  >
                    清空 ({{ drawItems.length }})
                  </button>
                </div>
              </div>
            </div>
          </nav>

          <!-- 右下角独立缩放与指北针控制坞（放大 / 缩小 / 重置正北） -->
          <div class="viewport-nav-dock" role="group" aria-label="3D 视口缩放与指北针">
            <button
              type="button"
              class="inspect-rail-btn"
              title="放大视图"
              aria-label="放大视图"
              @click="zoomIn3D"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M9 4v10M4 9h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
              <span class="ir-tip" role="tooltip">放大</span>
            </button>

            <button
              type="button"
              class="inspect-rail-btn"
              title="缩小视图"
              aria-label="缩小视图"
              @click="zoomOut3D"
            >
              <svg viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M4 9h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              </svg>
              <span class="ir-tip" role="tooltip">缩小</span>
            </button>

            <button
              type="button"
              class="inspect-rail-btn"
              title="重置正北方向"
              aria-label="重置正北方向"
              @click="resetNorth3D"
            >
              <svg
                class="compass-ico"
                :style="{ transform: `rotate(${compassRotationDeg}deg)` }"
                viewBox="0 0 18 18"
                fill="none"
                aria-hidden="true"
              >
                <path d="M9 2.6 11.4 9H6.6L9 2.6Z" fill="#ef4444" />
                <path d="M9 15.4 6.6 9h4.8L9 15.4Z" fill="#94a3b8" />
                <circle cx="9" cy="9" r="1.2" fill="#ffffff" />
              </svg>
              <span class="ir-tip" role="tooltip">重置正北</span>
            </button>
          </div>
        </div>

        <footer class="modal-foot">
          <span>
            {{ footDataSourceText }} · 右键拖动旋转/倾斜视角，左键拖动站点调整朝向，点击建筑查楼名与楼高
            <em v-if="isBayDisplayCapped" class="foot-bay-cap-tip">（3D 单页展示前 16 个车位，当前共 {{ proposedGunCount }} 枪）</em>
          </span>
          <span>按 Esc 退出</span>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.local-3d-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.local-3d-shell {
  width: min(1180px, 94vw);
  height: min(740px, 88vh);
  border-radius: 18px;
  border: 1px solid rgba(255, 255, 255, 0.68);
  background: rgba(252, 253, 255, 0.92);
  backdrop-filter: blur(22px) saturate(175%);
  box-shadow: 0 24px 64px rgba(15, 23, 42, 0.24);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal-head {
  padding: 11px 16px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.head-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.badge-3d {
  padding: 2px 7px;
  border-radius: 6px;
  background: #2563eb;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}

.site-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.grid-tag {
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.head-controls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.seg-group {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.055);
  gap: 2px;
}

.seg-btn {
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
  white-space: nowrap;
}

.seg-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.close-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.8);
  color: #475569;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}

.close-btn:hover {
  background: #ffffff;
  color: #0f172a;
}

.modal-body-grid {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: stretch;
  overflow: hidden;
}

.stage-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: #eef2f7;
}

.inspect-side-panel {
  position: absolute;
  top: 12px;
  right: 64px;
  max-height: calc(100% - 24px);
  z-index: 12;
  width: 320px;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(248, 250, 252, 0.94);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.isp-drawer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 9px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  flex-shrink: 0;
}

.isp-drawer-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
}

.isp-collapse-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.05);
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.isp-collapse-btn:hover {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.isp-collapse-btn svg {
  width: 13px;
  height: 13px;
}

.isp-scroll-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 10px 11px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.18) transparent;
}

.isp-scroll-body::-webkit-scrollbar {
  width: 5px;
}

.isp-scroll-body::-webkit-scrollbar-thumb {
  background: rgba(15, 23, 42, 0.16);
  border-radius: 99px;
}

.isp-scroll-body::-webkit-scrollbar-track {
  background: transparent;
}

.inspect-rail,
.viewport-nav-dock {
  position: absolute;
  right: 12px;
  z-index: 14;
  width: 42px;
  padding: 5px;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(252, 253, 255, 0.86);
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.1);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.inspect-rail {
  top: 12px;
}

.viewport-nav-dock {
  bottom: 14px;
}

.inspect-rail-btn {
  position: relative;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.inspect-rail-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #0f172a;
}

.inspect-rail-btn.is-active {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.inspect-rail-btn svg {
  width: 17px;
  height: 17px;
}

.ir-tip {
  position: absolute;
  right: calc(100% + 9px);
  top: 50%;
  transform: translateY(-50%) translateX(4px);
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.1);
  font-size: 11px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.inspect-rail-btn:hover .ir-tip {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}

.ir-spacer {
  height: 22px;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ir-divider {
  width: 18px;
  height: 1px;
  border-radius: 99px;
  background: rgba(15, 23, 42, 0.12);
}

.compass-ico {
  transition: transform 0.14s ease-out;
}

.ir-vision-wrap {
  position: relative;
  display: flex;
  justify-content: center;
}

.ir-active-dot {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #2563eb;
}

.ir-vision-popover {
  position: absolute;
  right: calc(100% + 10px);
  bottom: 0;
  width: 148px;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 20;
}

.ir-vp-title {
  padding: 2px 7px 4px;
  font-size: 10px;
  font-weight: 700;
  color: #64748b;
}

.ir-vp-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: #1e293b;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.ir-vp-item:hover {
  background: rgba(15, 23, 42, 0.055);
}

.ir-vp-item.is-selected {
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
  font-weight: 600;
}

.ir-vp-tag {
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 9px;
  opacity: 0.72;
}

/* 测量与绘图弹出面板 */
.ir-draw-popover {
  position: absolute;
  right: calc(100% + 10px);
  bottom: 0;
  width: 236px;
  padding: 9px 10px;
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(18px) saturate(165%);
  -webkit-backdrop-filter: blur(18px) saturate(165%);
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.16);
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 22;
}

.ir-dp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ir-dp-metric {
  font-size: 10.5px;
  font-weight: 700;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.ir-draw-tools {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}

.ir-dt-btn {
  height: 26px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 7px;
  background: rgba(248, 250, 252, 0.9);
  color: #334155;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.ir-dt-btn:hover {
  border-color: rgba(37, 99, 235, 0.35);
  color: #2563eb;
}

.ir-dt-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.ir-dp-hint {
  margin: 0;
  font-size: 10px;
  color: #64748b;
  line-height: 1.35;
}

.ir-style-row,
.ir-slider-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 10.5px;
  color: #475569;
}

.ir-style-label {
  width: 28px;
  flex-shrink: 0;
  font-weight: 600;
  color: #64748b;
}

.ir-color-row {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 5px;
}

.ir-color-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.12);
}

.ir-color-dot.is-selected {
  border-color: #0f172a;
  transform: scale(1.12);
}

.ir-color-picker {
  position: relative;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  border: 1px dashed rgba(15, 23, 42, 0.3);
  overflow: hidden;
  cursor: pointer;
  margin-left: auto;
}

.ir-color-picker input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.ir-color-picker span {
  display: block;
  width: 100%;
  height: 100%;
}

.ir-slider-row input[type='range'] {
  flex: 1;
  min-width: 0;
  accent-color: #2563eb;
}

.ir-slider-row strong {
  width: 34px;
  text-align: right;
  font-size: 10px;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.ir-dp-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 2px;
}

.ir-dp-btn {
  flex: 1;
  height: 26px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 7px;
  background: #ffffff;
  color: #334155;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.ir-dp-btn:hover:not(:disabled) {
  background: #f8fafc;
}

.ir-dp-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.ir-dp-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.ir-dp-btn.is-danger:not(:disabled) {
  color: #dc2626;
  border-color: rgba(220, 38, 38, 0.25);
}

/* 3D 地图上动态测量读数胶囊标签 */
.stage-wrap :deep(.draw-measure-tag) {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1.5px solid var(--tag-accent, #2563eb);
  background: rgba(255, 255, 255, 0.94);
  color: #0f172a;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.16);
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}

.stage-wrap :deep(.draw-measure-tag.is-draft) {
  background: rgba(15, 23, 42, 0.86);
  color: #ffffff;
}

.seg-btn.is-view-icon {
  width: 28px;
  height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.view-sym-ico {
  width: 15px;
  height: 15px;
}

.isp-card {
  padding: 10px 11px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.isp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.isp-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
}

.isp-meta {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.isp-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.isp-pill.is-pass,
.isp-pill.is-teal {
  background: rgba(16, 185, 129, 0.12);
  color: #059669;
}

.isp-pill.is-amber {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}

.isp-pill.is-fail,
.isp-pill.is-red {
  background: rgba(220, 38, 38, 0.12);
  color: #dc2626;
}

.isp-check-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.isp-check-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.isp-check-pill.is-pass {
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(16, 185, 129, 0.24);
  color: #047857;
}

.isp-check-pill.is-warn {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.26);
  color: #b45309;
}

.isp-check-pill.is-fail {
  background: rgba(220, 38, 38, 0.1);
  border-color: rgba(220, 38, 38, 0.24);
  color: #b91c1c;
}

.isp-check-detail,
.isp-hint {
  margin: 0;
  font-size: 11px;
  color: #64748b;
  line-height: 1.45;
}

.isp-dim-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.isp-dim-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: #f8fafc;
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.12s ease, background-color 0.12s ease;
}

.isp-dim-btn.is-teal {
  background: rgba(16, 185, 129, 0.08);
  border-color: rgba(16, 185, 129, 0.28);
  color: #047857;
}

.isp-dim-btn.is-amber {
  background: rgba(245, 158, 11, 0.09);
  border-color: rgba(245, 158, 11, 0.28);
  color: #b45309;
}

.isp-dim-btn.is-red {
  background: rgba(220, 38, 38, 0.08);
  border-color: rgba(220, 38, 38, 0.28);
  color: #b91c1c;
}

.isp-dim-name {
  font-weight: 500;
}

.isp-dim-state {
  font-size: 11px;
  font-weight: 600;
}

.isp-carrier-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.isp-carrier-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #475569;
}

.isp-carrier-subhead strong {
  color: #2563eb;
}

.isp-carrier-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.isp-carrier-list li {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 7px;
  border-radius: 7px;
  background: #f8fafc;
  font-size: 11px;
  color: #0f172a;
}

.isp-c-name {
  line-height: 1.35;
  word-break: break-all;
}

.isp-c-dist {
  font-style: normal;
  font-weight: 600;
  color: #64748b;
  white-space: nowrap;
}

.isp-empty {
  margin: 0;
  font-size: 11px;
  color: #94a3b8;
}

.isp-load-readout {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #475569;
}

.isp-load-readout strong {
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.isp-load-svg {
  width: 100%;
  height: auto;
  display: block;
}

.isp-axis {
  font-size: 9.5px;
  fill: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.stage-canvas {
  width: 100%;
  height: 100%;
}

.building-inspect-card {
  position: absolute;
  left: 14px;
  bottom: 46px;
  z-index: 6;
  max-width: 300px;
  padding: 9px 11px;
  border-radius: 11px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(14px);
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: left 180ms ease;
}

.building-inspect-card.is-shifted {
  left: 334px;
  bottom: 14px;
}

.building-inspect-card.is-shifted-adv {
  left: 642px;
  bottom: 14px;
}

.bi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: #0f172a;
}

.bi-close {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 15px;
  cursor: pointer;
  line-height: 1;
}

.bi-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.local3d-minimap {
  right: 64px;
  bottom: 14px;
  width: 288px;
  height: 162px;
  z-index: 8;
  transition: right 0.18s ease, width 0.22s cubic-bezier(0.22, 1, 0.36, 1), height 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.local3d-minimap.is-collapsed {
  width: auto;
  height: auto;
}

.modal-body-grid.is-sidebar-open .local3d-minimap {
  right: 404px;
}

.dispatch-toast {
  position: absolute;
  top: 48px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 24;
  padding: 6px 13px;
  border-radius: 999px;
  border: 1px solid rgba(16, 185, 129, 0.35);
  background: rgba(236, 253, 245, 0.96);
  color: #047857;
  font-size: 11.5px;
  font-weight: 600;
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14);
  white-space: nowrap;
}

.stage-overlay {
  position: absolute;
  inset: 0;
  z-index: 8;
  background: rgba(248, 250, 252, 0.78);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: #334155;
}

.stage-overlay.is-error {
  color: #b91c1c;
}

.spinner {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid rgba(37, 99, 235, 0.25);
  border-top-color: #2563eb;
  animation: spin3d 0.75s linear infinite;
}

@keyframes spin3d {
  to { transform: rotate(360deg); }
}

.retry-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid #fca5a5;
  background: #ffffff;
  color: #b91c1c;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.modal-foot {
  padding: 8px 16px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 10px;
  color: #64748b;
  flex-shrink: 0;
}

.foot-bay-cap-tip {
  font-style: normal;
  font-weight: 600;
  color: #b45309;
}

.local-3d-backdrop.is-dark .foot-bay-cap-tip {
  color: #fbbf24;
}
.isp-carrier-list li.is-clickable {
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.isp-carrier-list li.is-clickable:hover {
  background: rgba(37, 99, 235, 0.1);
}

.isp-carrier-list li.is-clickable:hover .isp-c-name {
  color: #2563eb;
}

.head-pill-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.78);
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.head-pill-btn:hover {
  background: #ffffff;
  color: #0f172a;
}

.head-pill-btn.is-active {
  background: #ffffff;
  border-color: rgba(37, 99, 235, 0.34);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(37, 99, 235, 0.12);
}

.phone-dispatch-btn {
  height: 28px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.phone-dispatch-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.phone-dispatch-btn:hover {
  background: #1d4ed8;
  border-color: #1d4ed8;
}

.phone-dispatch-btn.is-active {
  background: #1e40af;
  border-color: #1e40af;
  color: #ffffff;
}

.seg-ico {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

/* ===== 光学与传感器视觉滤镜（仅作用于 3D 画布，不影响周边 UI 文字清晰度） ===== */
.stage-canvas.is-vision-noir {
  filter: grayscale(0.75) contrast(1.22) brightness(0.68) hue-rotate(190deg) saturate(1.15);
}

.stage-canvas.is-vision-flir {
  filter: invert(0.92) hue-rotate(195deg) saturate(2.35) contrast(1.28) brightness(0.94);
}

.stage-canvas.is-vision-nvg {
  filter: grayscale(1) sepia(1) hue-rotate(72deg) saturate(3.1) contrast(1.22) brightness(0.76);
}

.vision-hud-vignette {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background-image:
    repeating-linear-gradient(
      0deg,
      rgba(0, 0, 0, 0.08) 0px,
      rgba(0, 0, 0, 0.08) 1px,
      transparent 1px,
      transparent 3px
    ),
    radial-gradient(circle at center, transparent 58%, rgba(2, 6, 23, 0.42) 100%);
}

.vision-hud-vignette.is-vision-nvg {
  background-image:
    repeating-linear-gradient(
      0deg,
      rgba(16, 185, 129, 0.09) 0px,
      rgba(16, 185, 129, 0.09) 1px,
      transparent 1px,
      transparent 3px
    ),
    radial-gradient(circle at center, transparent 52%, rgba(2, 44, 34, 0.52) 100%);
}

/* 顶部居中极简战术 HUD 遥测条 */
.hud-telemetry-bar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 4px 11px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(252, 253, 255, 0.84);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.08);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
  color: #334155;
  white-space: nowrap;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
  transition: left 180ms ease, opacity 160ms ease, transform 180ms ease;
}

.hud-telemetry-bar.is-shifted-adv {
  left: 644px;
  transform: none;
}

.hud-telemetry-bar.is-shifted-left {
  left: 224px;
  transform: none;
}

@media (max-width: 1200px) {
  .hud-telemetry-bar.is-shifted-left {
    left: 14px;
    top: 54px;
  }
}

.hud-telemetry-bar.is-hidden-crowded {
  opacity: 0;
}

.hud-telemetry-bar.is-vision-noir,
.hud-telemetry-bar.is-vision-flir,
.hud-telemetry-bar.is-vision-nvg {
  background: rgba(15, 23, 42, 0.84);
  border-color: rgba(148, 163, 184, 0.28);
  color: #e2e8f0;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
}

.hud-telemetry-bar.is-vision-nvg {
  border-color: rgba(52, 211, 153, 0.42);
  color: #a7f3d0;
}

.hud-mode-tag {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.hud-telemetry-bar.is-vision-noir .hud-mode-tag {
  background: rgba(148, 163, 184, 0.22);
  color: #f8fafc;
}

.hud-telemetry-bar.is-vision-flir .hud-mode-tag {
  background: rgba(249, 115, 22, 0.24);
  color: #fdba74;
}

.hud-telemetry-bar.is-vision-nvg .hud-mode-tag {
  background: rgba(16, 185, 129, 0.24);
  color: #6ee7b7;
}

.hud-sep {
  opacity: 0.36;
}

.hud-metric strong {
  color: inherit;
  font-weight: 700;
}

.local-3d-backdrop.is-dark .local-3d-shell {
  border-color: rgba(255, 255, 255, 0.11);
  background: rgba(22, 22, 25, 0.94);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.62);
}

.local-3d-backdrop.is-dark .modal-head,
.local-3d-backdrop.is-dark .modal-foot {
  border-color: rgba(255, 255, 255, 0.085);
}

.local-3d-backdrop.is-dark .site-title,
.local-3d-backdrop.is-dark .isp-drawer-title,
.local-3d-backdrop.is-dark .isp-title,
.local-3d-backdrop.is-dark .bi-head {
  color: #f4f4f5;
}

.local-3d-backdrop.is-dark .modal-foot,
.local-3d-backdrop.is-dark .bi-meta,
.local-3d-backdrop.is-dark .isp-meta,
.local-3d-backdrop.is-dark .isp-hint,
.local-3d-backdrop.is-dark .isp-check-detail {
  color: #a1a1aa;
}

.local-3d-backdrop.is-dark .seg-group {
  background: rgba(255, 255, 255, 0.07);
}

.local-3d-backdrop.is-dark .seg-btn {
  color: #a1a1aa;
}

.local-3d-backdrop.is-dark .seg-btn.is-active {
  background: #2a2a31;
  color: #10e8a0;
}

.local-3d-backdrop.is-dark .close-btn,
.local-3d-backdrop.is-dark .inspect-side-panel,
.local-3d-backdrop.is-dark .inspect-rail,
.local-3d-backdrop.is-dark .viewport-nav-dock,
.local-3d-backdrop.is-dark .building-inspect-card,
.local-3d-backdrop.is-dark .hud-telemetry-bar,
.local-3d-backdrop.is-dark .ir-vision-popover,
.local-3d-backdrop.is-dark .ir-draw-popover {
  background: rgba(22, 22, 25, 0.9);
  border-color: rgba(255, 255, 255, 0.11);
  color: #e4e4e7;
}

.local-3d-backdrop.is-dark .head-pill-btn {
  background: rgba(255, 255, 255, 0.07);
  border-color: rgba(255, 255, 255, 0.11);
  color: #a1a1aa;
}

.local-3d-backdrop.is-dark .head-pill-btn.is-active {
  background: #2a2a31;
  border-color: rgba(16, 232, 160, 0.45);
  color: #10e8a0;
}

.local-3d-backdrop.is-dark .phone-dispatch-btn {
  background: rgba(16, 232, 160, 0.12);
  border-color: rgba(16, 232, 160, 0.35);
  color: #10e8a0;
}

.local-3d-backdrop.is-dark .phone-dispatch-btn.is-active {
  background: #10e8a0;
  border-color: #10e8a0;
  color: #09090b;
}

.local-3d-backdrop.is-dark .dispatch-toast {
  background: rgba(6, 78, 59, 0.94);
  border-color: rgba(16, 232, 160, 0.45);
  color: #a7f3d0;
}

.local-3d-backdrop.is-dark .isp-card,
.local-3d-backdrop.is-dark .isp-carrier-list li,
.local-3d-backdrop.is-dark .ir-dt-btn,
.local-3d-backdrop.is-dark .ir-dp-btn {
  background: rgba(34, 34, 39, 0.9);
  border-color: rgba(255, 255, 255, 0.09);
  color: #e4e4e7;
}

.local-3d-backdrop.is-dark .inspect-rail-btn {
  color: #a1a1aa;
}

.local-3d-backdrop.is-dark .inspect-rail-btn.is-active {
  background: rgba(16, 232, 160, 0.16);
  color: #10e8a0;
}

</style>
