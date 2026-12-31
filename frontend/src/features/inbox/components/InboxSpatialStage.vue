<script setup>
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CITY_3D_MAX_ZOOM } from '../../map/models/scene3dWorkspaceState.js'
import { loadAMapSDK } from '../../map/config/amapLoader.js'
import {
  computeGeoJsonBoundsWgs84,
  resolveAmapDisplayConfig,
  toMapCoordinate,
  toMapGeoJSON,
  WEIDU_CENTER_WGS84,
} from '../../map/config/basemaps.js'
import {
  extractStationCoord,
  findStationInList,
} from '../../service/models/mobileCollabHelpers.js'
import {
  findNearestIdleReliefStation,
  INBOX_BAY_LABEL,
  isAbnormalStation,
  shortStationName,
} from '../models/stationInboxModel.js'
import { escapeHtml } from '../../../shared/utils/html.js'
import { buildArcPathWgs84 } from '../../../shared/utils/geoArc.js'

// 站点回传协同台 v13 2D / 3D 真实空间舞台：
// - 2D 模式复用高德地图 JS API 2.0 + 魏都实测边界 + 全量去重真实充电站 + 脉冲报错/勘察地块/分流飞线/热力区，
//   并完整实现 v13 紧凑可隐藏左下站点浮卡与沉浸式全屏切换（含全屏左上站点快捷切换条）；
// - 3D 模式直接嵌入项目现有 Weidu3DCityCanvas.vue（37,071 栋魏都实测建筑 + 立体充电站车位与室内剖视）。

const props = defineProps({
  mode: {
    type: String,
    default: 'map', // 'map' | '3d'
  },
  isOverview: {
    type: Boolean,
    default: false,
  },
  scene3dScope: {
    type: String,
    default: 'station', // 'station' | 'city'
  },
  focusSnapshot: {
    type: Object,
    default: null,
  },
  currentBay: {
    type: Object,
    default: null,
  },
  allSnapshots: {
    type: Array,
    default: () => [],
  },
  stations: {
    type: Array,
    default: () => [],
  },
  boundaryGeojson: {
    type: Object,
    default: null,
  },
  fieldSurveys: {
    type: Array,
    default: () => [],
  },
  plots: {
    type: Array,
    default: () => [],
  },
  activeDispatch: {
    type: Object,
    default: null,
  },
  openFaultReports: {
    type: Array,
    default: () => [],
  },
  bayOverridesFor3D: {
    type: Object,
    default: () => ({}),
  },
  mapLayers: {
    type: Object,
    default: () => ({ errors: true, plots: true, arcs: true, heat: true }),
  },
  mapFullscreen: {
    type: Boolean,
    default: false,
  },
  mapCalloutHidden: {
    type: Boolean,
    default: false,
  },
  pendingFlyTo: {
    type: Object,
    default: null,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  operationalImpact: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'select-station',
  'enter-station',
  'fix-bay',
  'fix-cover',
  'open-survey',
  'switch-to-bays',
  'switch-to-3d',
  'toggle-layer',
  'toggle-fullscreen',
  'toggle-full-seal',
  'open-state-control',
  'update:mapCalloutHidden',
  'select-3d-bay',
  'update:scene3dScope',
  'notify',
])

const map2dEl = ref(null)
const map2dReady = ref(false)
const map2dError = ref('')
const map2dZoom = ref(13.3)
// 站点列表和 2D 地图不加载三维引擎，进入 3D 后等画布挂载再定位。
const Weidu3DCityCanvas = defineAsyncComponent(() => import('../../map/components/Weidu3DCityCanvas.vue'))
const city3dRef = ref(null)
const overviewBayNo = ref('')
const cameraToolsOpen = ref(false)
const chargeCardOpen = ref(true)
const fullscreenLabel = computed(() => props.mapFullscreen ? '退出全屏 (Esc)' : '全屏查看')
const scopeLabel = computed(() => props.scene3dScope === 'city' ? '返回单站' : '查看全区站网')

// 3D 实时相机状态（与底部 Pitch / Yaw / Zoom 控制条双向同步）
const cam3d = ref({
  pitch: 54,
  bearing: -16,
  zoom: 19.2,
})

let AMapRef = null
let amap = null
let boundaryOverlays = []
let heatOverlays = []
let impactOverlays = []
let stationOverlays = []
let plotOverlays = []
let arcOverlays = []
let isUnmounted = false
let initSeq = 0
let mapResizeObserver = null
let hasFittedBoundary = false
let hasFittedFallback = false

const focusStation = computed(() => props.focusSnapshot?.station || null)

const focusStationImpact = computed(() => {
  const sid = focusStation.value?.id
  if (!sid || !props.operationalImpact?.stationImpactsById) return null
  return props.operationalImpact.stationImpactsById[sid] || null
})

function pickPriorityErrorSnapshot() {
  if (!props.isOverview && props.focusSnapshot) {
    return props.focusSnapshot
  }
  const ranked = (props.allSnapshots || [])
    .filter(s => s && isAbnormalStation(s))
    .slice()
    .sort((a, b) => (
      (b.fault * 4 + b.uploadIssues * 2 + b.blocked) - (a.fault * 4 + a.uploadIssues * 2 + a.blocked)
      || b.unverifiedFaults - a.unverifiedFaults
      || b.reps.length - a.reps.length
    ))
  return ranked[0] || props.focusSnapshot || props.allSnapshots?.[0] || null
}

function stationTone(snap) {
  if (!snap) return 'ok'
  if (snap.fault > 0 || snap.uploadIssues > 0) return 'danger'
  return isAbnormalStation(snap) ? 'warn' : 'ok'
}

function stationBadgeText(snap) {
  if (snap.fault > 0) return `${snap.fault}故障`
  if (snap.uploadIssues > 0) return `${snap.uploadIssues}待纠错`
  if (snap.unverifiedFaults > 0) return `${snap.unverifiedFaults}待核实`
  if (snap.blocked > 0) return `${snap.blocked}占位`
  if (snap.queue > 0) return `${snap.queue}排队`
  return `闲${snap.idle}`
}

const focusDotTone = computed(() => stationTone(props.focusSnapshot))

const CALLOUT_RING_RADIUS = 19
const CALLOUT_RING_CIRC = 2 * Math.PI * CALLOUT_RING_RADIUS

// 浮卡方案 B：严格区分 null 与 0，总枪数优先取当前站位快照真实长度
const calloutTotalGuns = computed(() => {
  const bayLen = props.focusSnapshot?.bays?.length
  if (Number.isFinite(bayLen) && bayLen > 0) return bayLen
  const rawTotal = focusStation.value?.totalGuns
  if (rawTotal === null || rawTotal === undefined) return null
  const num = Number(rawTotal)
  return Number.isFinite(num) && num > 0 ? num : null
})

const calloutIdleCount = computed(() => {
  const raw = props.focusSnapshot?.idle
  if (raw === null || raw === undefined) return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
})

const calloutAvailPct = computed(() => {
  if (calloutIdleCount.value === null || calloutTotalGuns.value === null) return null
  return Math.max(0, Math.min(100, Math.round((calloutIdleCount.value / calloutTotalGuns.value) * 100)))
})

const calloutRingDash = computed(() => {
  if (calloutAvailPct.value === null) return `0 ${CALLOUT_RING_CIRC.toFixed(1)}`
  const arc = (calloutAvailPct.value / 100) * CALLOUT_RING_CIRC
  return `${arc.toFixed(1)} ${CALLOUT_RING_CIRC.toFixed(1)}`
})

const calloutRingColor = computed(() => {
  const pct = calloutAvailPct.value
  if (pct === null) return 'var(--ib-border-strong)'
  if (pct >= 65) return 'var(--ib-status-ok)'
  if (pct >= 35) return 'var(--ib-status-warn)'
  return 'var(--ib-status-danger)'
})

const calloutSubtitle = computed(() => {
  const st = focusStation.value
  if (!st) return ''
  const scaleText = st.installedKw
    ? `${st.installedKw}kW`
    : (st.totalGuns !== null && st.totalGuns !== undefined ? `${st.totalGuns}枪` : '规模待核')
  return `${st.kindLabel || '充电站'} · ${scaleText}`
})

function calloutErrorText(eb) {
  if (eb.conflict) return `${eb.no} 枪 · 误报冲突`
  if (eb.st === 'fault') return `${eb.no} 枪故障 · ${eb.err || '待修'}`
  return `${eb.no} 枪 · 油车占位`
}

// 全屏态左上快捷切站列表：包含当前焦点站 + 异常优先的前 10 座真实站点
const fullscreenQuickStations = computed(() => {
  const ranked = (props.allSnapshots || [])
    .slice()
    .sort((a, b) => (
      (b.fault * 3 + b.uploadIssues * 2 + b.blocked) - (a.fault * 3 + a.uploadIssues * 2 + a.blocked)
      || b.unverifiedFaults - a.unverifiedFaults
      || b.reps.length - a.reps.length
      || b.station.totalGuns - a.station.totalGuns
    ))
  const list = ranked.slice(0, 10)
  if (props.focusSnapshot && !list.some(item => item.station.id === props.focusSnapshot.station.id)) {
    list.unshift(props.focusSnapshot)
  }
  return list
})

const zoomDisplayPct = computed(() => {
  const pct = Math.round(((map2dZoom.value - 11) / 8) * 140 + 80)
  return Math.max(80, Math.min(240, pct))
})

const selectedBayObj = computed(() => {
  if (props.currentBay) return props.currentBay
  const bays = props.focusSnapshot?.bays || []
  return bays.find(b => b.no === overviewBayNo.value)
    || props.focusSnapshot?.errorBays?.[0]
    || bays[0]
    || null
})

const initial3DCamera = computed(() => {
  const errSnap = pickPriorityErrorSnapshot()
  const st = props.scene3dScope === 'station' ? (errSnap?.station || focusStation.value) : null
  if (props.scene3dScope === 'station' && st && Number.isFinite(st.lng) && Number.isFinite(st.lat)) {
    return {
      lng: st.lng,
      lat: st.lat,
      zoom: 19.2,
      pitch: 54,
      bearing: -16,
    }
  }
  return {
    lng: WEIDU_CENTER_WGS84[0],
    lat: WEIDU_CENTER_WGS84[1],
    zoom: 13.4,
    pitch: 50,
    bearing: -16,
  }
})

function removeOverlayGroup(list) {
  if (!list.length) return
  for (const ov of list) {
    try {
      ov?.setMap?.(null)
    } catch {
      // 忽略已销毁覆盖物
    }
  }
  if (amap) {
    try {
      amap.remove(list)
    } catch {
      // 地图销毁期间静默忽略
    }
  }
  list.length = 0
}

function destroy2DMap() {
  mapResizeObserver?.disconnect()
  mapResizeObserver = null
  removeOverlayGroup(boundaryOverlays)
  removeOverlayGroup(heatOverlays)
  removeOverlayGroup(impactOverlays)
  removeOverlayGroup(stationOverlays)
  removeOverlayGroup(plotOverlays)
  removeOverlayGroup(arcOverlays)
  if (amap) {
    try {
      amap.destroy()
    } catch {
      // 忽略销毁异常
    }
    amap = null
  }
  map2dReady.value = false
  hasFittedBoundary = false
  hasFittedFallback = false
}

function resolveOverviewCenterWgs84() {
  const b = computeGeoJsonBoundsWgs84(props.boundaryGeojson)
  if (b?.center) return b.center
  const valid = (props.allSnapshots || [])
    .map(s => [Number(s?.station?.lng), Number(s?.station?.lat)])
    .filter(([lng, lat]) => Number.isFinite(lng) && Number.isFinite(lat))
  if (valid.length > 0) {
    const avgLng = valid.reduce((sum, p) => sum + p[0], 0) / valid.length
    const avgLat = valid.reduce((sum, p) => sum + p[1], 0) / valid.length
    return [avgLng, avgLat]
  }
  return WEIDU_CENTER_WGS84
}

function runLayerSafely(fn) {
  try {
    fn()
  } catch (err) {
    console.warn('[InboxSpatialStage] 2D 图层渲染异常（已隔离避免阻断站点数据）', err)
  }
}

function syncAll2DOverlays({ allowFitView = true } = {}) {
  if (!amap || !AMapRef) return
  runLayerSafely(render2DBoundary)
  runLayerSafely(render2DHeat)
  runLayerSafely(render2DImpactRings)
  runLayerSafely(render2DStations)
  runLayerSafely(render2DPlots)
  runLayerSafely(render2DArcs)
  if (!allowFitView || !props.isOverview) return
  // 边界未到达前允许先按站点暂定视野；边界到达后补做一次精确边界自适应，避免被提前锁死
  if (boundaryOverlays.length > 0 && !hasFittedBoundary) {
    hasFittedBoundary = true
    hasFittedFallback = true
    try {
      amap.setFitView(boundaryOverlays, true, [28, 28, 28, 28], 15.5)
    } catch {
      // 个别 AMap 内部覆盖物不支持 fitView 时保留预设中心
    }
  } else if (stationOverlays.length > 0 && !hasFittedBoundary && !hasFittedFallback) {
    hasFittedFallback = true
    try {
      amap.setFitView(stationOverlays.slice(0, 60), true, [28, 28, 28, 28], 15.5)
    } catch {
      // 个别 AMap 内部覆盖物不支持 fitView 时保留预设中心
    }
  }
}

async function init2DMap() {
  if (props.mode !== 'map' || !map2dEl.value) return
  const seq = ++initSeq
  map2dError.value = ''

  try {
    const AMap = await loadAMapSDK()
    if (isUnmounted || seq !== initSeq || props.mode !== 'map' || !map2dEl.value) return
    AMapRef = AMap
    destroy2DMap()

    const displayCfg = resolveAmapDisplayConfig('light', { darkTheme: props.darkTheme })
    const st = focusStation.value
    const pending = props.pendingFlyTo
    const centerWgs = pending && Number.isFinite(Number(pending.lng)) && Number.isFinite(Number(pending.lat))
      ? [Number(pending.lng), Number(pending.lat)]
      : ((!props.isOverview && st && Number.isFinite(Number(st.lng)) && Number.isFinite(Number(st.lat)))
          ? [Number(st.lng), Number(st.lat)]
          : resolveOverviewCenterWgs84())
    const zoom = pending?.zoom || (props.isOverview ? 13.3 : 15.8)

    amap = new AMap.Map(map2dEl.value, {
      viewMode: '2D',
      center: toMapCoordinate(centerWgs, 'street'),
      zoom,
      minZoom: 10,
      maxZoom: 19,
      mapStyle: displayCfg.mapStyle,
      // 隐藏默认喧闹的购物/公园 POI 图标，保留干净底图与路网突出真实充电站
      features: ['bg', 'road', 'building'],
      resizeEnable: true,
    })

    map2dZoom.value = zoom
    amap.on('zoomend', () => {
      if (!amap) return
      const nextZ = Number(amap.getZoom()) || 13.3
      const crossed = (map2dZoom.value < 15) !== (nextZ < 15)
      map2dZoom.value = nextZ
      if (crossed && map2dReady.value) {
        runLayerSafely(render2DStations)
        runLayerSafely(render2DArcs)
      }
    })
    amap.on('complete', () => {
      if (isUnmounted || !amap) return
      amap.resize?.()
      syncAll2DOverlays()
    })

    if (typeof ResizeObserver !== 'undefined' && map2dEl.value) {
      mapResizeObserver = new ResizeObserver(() => {
        if (amap && !isUnmounted) amap.resize?.()
      })
      mapResizeObserver.observe(map2dEl.value)
    }

    map2dReady.value = true
    syncAll2DOverlays()
  } catch (err) {
    if (isUnmounted || seq !== initSeq) return
    map2dError.value = err?.message || '高德 2D 地图暂不可用，请先切至离线 3D 魏都城市沙盘'
  }
}

function apply2DTheme() {
  if (!amap) return
  const displayCfg = resolveAmapDisplayConfig('light', { darkTheme: props.darkTheme })
  amap.setMapStyle(displayCfg.mapStyle)
  syncAll2DOverlays({ allowFitView: false })
}

function render2DBoundary() {
  removeOverlayGroup(boundaryOverlays)
  if (!amap || !AMapRef || !props.boundaryGeojson) return
  const gcj = toMapGeoJSON(props.boundaryGeojson, 'street')
  const features = gcj?.type === 'FeatureCollection' ? gcj.features : [gcj]
  const strokeColor = props.darkTheme ? '#475569' : '#64748b'
  const added = []

  for (const feat of features) {
    const geom = feat?.geometry
    if (!geom) continue
    const polyList = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    for (const rings of polyList) {
      if (!Array.isArray(rings) || !rings.length) continue
      added.push(new AMapRef.Polygon({
        path: rings,
        fillColor: strokeColor,
        fillOpacity: props.darkTheme ? 0.04 : 0.025,
        strokeColor,
        strokeWeight: 1.4,
        strokeStyle: 'dashed',
        strokeOpacity: 0.72,
        bubble: true,
        zIndex: 8,
      }))
    }
  }
  if (added.length) {
    amap.add(added)
    boundaryOverlays.push(...added)
  }
}

function render2DHeat() {
  removeOverlayGroup(heatOverlays)
  if (!amap || !AMapRef || !props.mapLayers?.heat) return
  const snaps = props.allSnapshots || []
  const hotStations = snaps
    .filter(s => s.queue > 0 || s.loadPct >= 74 || s.fault > 0)
    .slice(0, 14)
  const added = []

  for (const snap of hotStations) {
    const st = snap.station
    if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
    const radiusM = snap.queue > 0 ? 480 : 340
    added.push(new AMapRef.Circle({
      center: toMapCoordinate([st.lng, st.lat], 'street'),
      radius: radiusM,
      fillColor: props.darkTheme ? '#f43f5e' : '#dc2626',
      fillOpacity: props.darkTheme ? 0.13 : 0.09,
      strokeColor: props.darkTheme ? '#fb7185' : '#dc2626',
      strokeOpacity: 0.36,
      strokeWeight: 1.2,
      strokeStyle: 'dashed',
      bubble: true,
      zIndex: 14,
    }))
  }

  if (added.length) {
    amap.add(added)
    heatOverlays.push(...added)
  }
}

function render2DImpactRings() {
  removeOverlayGroup(impactOverlays)
  if (!amap || !AMapRef || !props.mapLayers?.errors) return
  const impact = props.operationalImpact
  if (!impact) return
  const added = []

  // 服务重度收缩/全站封锁圈（红虚线，提示 10 分钟覆盖受影响）
  for (const st of (impact.outageStations || []).slice(0, 8)) {
    if (!Number.isFinite(st.lng) || !Number.isFinite(st.lat)) continue
    added.push(new AMapRef.Circle({
      center: toMapCoordinate([st.lng, st.lat], 'street'),
      radius: st.fullStationSealed ? 950 : 680,
      fillColor: '#ef4444',
      fillOpacity: props.darkTheme ? 0.11 : 0.08,
      strokeColor: '#dc2626',
      strokeOpacity: 0.72,
      strokeWeight: 1.6,
      strokeStyle: 'dashed',
      zIndex: 14,
      bubble: true,
    }))
  }

  if (added.length) {
    amap.add(added)
    impactOverlays.push(...added)
  }
}

function render2DStations() {
  removeOverlayGroup(stationOverlays)
  if (!amap || !AMapRef) return
  const snaps = props.allSnapshots || []
  const curId = focusStation.value?.id || ''
  const showErrors = props.mapLayers?.errors !== false
  const added = []

  // 先用轻量化 CircleMarker 渲染全量去重物理站；总览缩放级弱化健康绿点，突出故障/待核实站
  const isZoomedIn = map2dZoom.value >= 15
  for (const snap of snaps) {
    const st = snap.station
    const lng = Number(st?.lng)
    const lat = Number(st?.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const isCur = st.id === curId
    const tone = stationTone(snap)
    const hasDanger = tone === 'danger'
    const hasWarn = tone === 'warn'
    const fillColor = hasDanger
      ? '#cc3a4b'
      : (hasWarn ? '#d97706' : (isCur ? '#1d4ed8' : (props.darkTheme ? '#4ea38a' : '#2f7f67')))
    const radius = isCur ? 8.5 : (hasDanger || hasWarn ? 6.5 : (isZoomedIn ? 5 : 3.4))
    const fillOpacity = isCur ? 1 : (hasDanger || hasWarn ? 0.94 : (isZoomedIn ? 0.72 : 0.42))
    const strokeWeight = isCur ? 2.6 : (hasDanger || hasWarn ? 1.6 : 0.8)

    const circle = new AMapRef.CircleMarker({
      center: toMapCoordinate([lng, lat], 'street'),
      radius,
      fillColor,
      fillOpacity,
      strokeColor: props.darkTheme ? '#0f172a' : '#ffffff',
      strokeWeight,
      strokeOpacity: isCur || hasDanger || hasWarn ? 0.96 : 0.75,
      cursor: 'pointer',
      zIndex: isCur ? 120 : (hasDanger ? 90 : (hasWarn ? 70 : 30)),
    })
    circle.on('click', (ev) => {
      ev?.originEvent?.stopPropagation?.()
      emit('select-station', st.id)
    })
    added.push(circle)
  }

  // 对当前聚焦站 + 最多 18 座异常告警站叠加脉冲标签，确保一眼定位异常目标点
  const pinTargets = []
  const seen = new Set()
  if (props.focusSnapshot) {
    pinTargets.push(props.focusSnapshot)
    seen.add(props.focusSnapshot.station.id)
  }
  if (showErrors) {
    const issueList = snaps
      .filter(s => !seen.has(s.station.id) && isAbnormalStation(s))
      .slice(0, 18)
    for (const item of issueList) {
      pinTargets.push(item)
      seen.add(item.station.id)
    }
  }

  for (const snap of pinTargets) {
    const st = snap.station
    if (!Number.isFinite(Number(st.lng)) || !Number.isFinite(Number(st.lat))) continue
    const isCur = st.id === curId
    const tone = stationTone(snap)
    const toneCls = `is-${tone}`
    const badgeText = stationBadgeText(snap)
    const shortName = st.name.length > 9 ? `${st.name.slice(0, 9)}…` : st.name
    // 浮卡已展开时不再在地图标牌重复长站名，减少视觉重复噪声
    const showName = isCur && (props.mapCalloutHidden || map2dZoom.value >= 15)

    const marker = new AMapRef.Marker({
      position: toMapCoordinate([Number(st.lng), Number(st.lat)], 'street'),
      anchor: 'bottom-center',
      offset: new AMapRef.Pixel(0, -10),
      zIndex: isCur ? 170 : 145,
      cursor: 'pointer',
      bubble: false,
      content: `
        <div class="ib-amap-pin ${toneCls} ${isCur ? 'is-cur' : ''}" title="${escapeHtml(st.name)} · ${escapeHtml(badgeText)}">
          ${(isCur || (showErrors && tone !== 'ok')) ? `<span class="ib-amap-pulse ${toneCls}"></span>` : ''}
          <span class="ib-amap-badge ${toneCls}">${escapeHtml(badgeText)}</span>
          ${showName ? `<span class="ib-amap-name">${escapeHtml(shortName)}</span>` : ''}
        </div>
      `,
    })
    marker.on('click', (ev) => {
      ev?.originEvent?.stopPropagation?.()
      emit('select-station', st.id)
    })
    added.push(marker)
  }

  if (added.length) {
    amap.add(added)
    stationOverlays.push(...added)
  }
}

function render2DPlots() {
  removeOverlayGroup(plotOverlays)
  if (!amap || !AMapRef || !props.mapLayers?.plots) return
  const list = Array.isArray(props.plots) && props.plots.length > 0
    ? props.plots
    : (Array.isArray(props.fieldSurveys) ? props.fieldSurveys : [])
  const added = []

  for (const item of list) {
    if (!item) continue
    const lng = Number(item.lng ?? item.spatial_snapshot?.lng)
    const lat = Number(item.lat ?? item.spatial_snapshot?.lat)
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const isErr = item.fenceStatus === 'drift_out' || String(item.status || '').toUpperCase() === 'REJECTED'
    const label = item.id || item.survey_id || 'P-01'

    const marker = new AMapRef.Marker({
      position: toMapCoordinate([lng, lat], 'street'),
      anchor: 'center',
      zIndex: 135,
      cursor: 'pointer',
      bubble: false,
      content: `
        <div class="ib-amap-plot ${isErr ? 'is-err' : ''}" title="候选地块 ${escapeHtml(label)}">
          <span class="ib-plot-sq"></span>
          <span>${escapeHtml(label)}${isErr ? ' · 围栏外' : ''}</span>
        </div>
      `,
    })
    marker.on('click', (ev) => {
      ev?.originEvent?.stopPropagation?.()
      emit('open-survey', label)
    })
    added.push(marker)
  }

  if (added.length) {
    amap.add(added)
    plotOverlays.push(...added)
  }
}

function render2DArcs() {
  removeOverlayGroup(arcOverlays)
  if (!amap || !AMapRef || !props.mapLayers?.arcs) return
  const added = []

  let drawnRealDispatch = false
  const disp = props.activeDispatch
  if (disp?.active && disp.dispatch_kind === 'ARRIVAL_DECISION' && disp.decision_payload?.transfer && disp.from_station && disp.to_station) {
    const fromSt = findStationInList(props.stations, { station_name: disp.from_station })
    const toSt = findStationInList(props.stations, { station_name: disp.to_station })
    const fromCoord = extractStationCoord(fromSt)
    const toCoord = extractStationCoord(toSt)
    if (fromCoord && toCoord) {
      const path = buildArcPathWgs84(fromCoord, toCoord).map(pt => toMapCoordinate(pt, 'street'))
      added.push(new AMapRef.Polyline({
        path,
        strokeColor: '#387562',
        strokeOpacity: 0.92,
        strokeWeight: 3.4,
        strokeStyle: 'dashed',
        strokeDasharray: [8, 6],
        showDir: true,
        zIndex: 130,
      }))
      drawnRealDispatch = true
    }
  }

  if (!drawnRealDispatch && props.focusSnapshot && (props.focusSnapshot.queue > 0 || props.focusSnapshot.fault > 0)) {
    const relief = findNearestIdleReliefStation(props.focusSnapshot.station, props.allSnapshots)
    if (relief) {
      const fromCoord = [props.focusSnapshot.station.lng, props.focusSnapshot.station.lat]
      const toCoord = [relief.station.lng, relief.station.lat]
      const path = buildArcPathWgs84(fromCoord, toCoord).map(pt => toMapCoordinate(pt, 'street'))
      const mid = path[Math.floor(path.length / 2)]
      const showArcLabel = relief.distanceM >= 250 || map2dZoom.value >= 15
      const overlays = [
        new AMapRef.Polyline({
          path,
          strokeColor: '#0d8a64',
          strokeOpacity: 0.85,
          strokeWeight: 2.6,
          strokeStyle: 'dashed',
          strokeDasharray: [7, 5],
          showDir: true,
          zIndex: 128,
        }),
      ]
      if (showArcLabel) {
        overlays.push(new AMapRef.Marker({
          position: mid,
          anchor: 'bottom-center',
          offset: new AMapRef.Pixel(0, -8),
          zIndex: 132,
          content: `<div class="ib-amap-arc-tip">→ ${escapeHtml(shortStationName(relief.station.name).slice(0, 6))} · 闲${relief.idle} · ${(relief.distanceM / 1000).toFixed(1)}km</div>`,
        }))
      }
      added.push(...overlays)
    }
  }

  if (added.length) {
    amap.add(added)
    arcOverlays.push(...added)
  }
}

// ==================== 2D 视图动作 ====================
// 系统开启减少动态效果时，地图与 3D 视角直接切换而不做位移动画
function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
}

function pan2DTo(zoom, coords, durationMs = 380) {
  if (!amap) return
  const reduced = prefersReducedMotion()
  amap.setZoomAndCenter(zoom, coords, reduced, reduced ? 0 : durationMs)
}

function focusTargetStation() {
  const st = focusStation.value
  if (props.mode === 'map') {
    if (!amap || !st) return
    pan2DTo(16.2, toMapCoordinate([st.lng, st.lat], 'street'), 380)
    emit('notify', `已定位到 ${st.name}`)
    return
  }
  if (props.mode === '3d') {
    if (!st) return
    emit('update:scene3dScope', 'station')
    nextTick(() => {
      city3dRef.value?.focusStationFrom2D?.(st)
      const bayNum = Number.parseInt(selectedBayObj.value?.no, 10)
      if (Number.isFinite(bayNum) && bayNum > 0) {
        city3dRef.value?.selectBayByNumber?.(st.id, bayNum)
      }
      emit('notify', `已拉近 3D 视角聚焦 ${st.name}${selectedBayObj.value ? ` · ${selectedBayObj.value.no} 枪` : ''}`)
    })
  }
}

function focusFirstErrorStation() {
  const errSnap = props.allSnapshots.find(isAbnormalStation) || props.allSnapshots[0]
  if (!errSnap) return
  emit('select-station', errSnap.station.id)
  if (props.mode === 'map' && amap) {
    pan2DTo(16.0, toMapCoordinate([errSnap.station.lng, errSnap.station.lat], 'street'), 400)
    emit('notify', `已定位异常目标站点 · ${errSnap.station.name}`)
  } else if (props.mode === '3d') {
    emit('update:scene3dScope', 'station')
    nextTick(() => {
      sync3DScopeView()
      emit('notify', `已拉近 3D 异常目标站点 · ${errSnap.station.name}`)
    })
  }
}

function zoomAll2D() {
  if (!amap) return
  pan2DTo(13.2, toMapCoordinate(WEIDU_CENTER_WGS84, 'street'), 380)
}

function zoomIn2D() {
  amap?.zoomIn?.()
}

function zoomOut2D() {
  amap?.zoomOut?.()
}

function stepFullscreenStation(delta) {
  const list = fullscreenQuickStations.value
  if (!list.length) return
  const curId = focusStation.value?.id
  const idx = list.findIndex(item => item.station.id === curId)
  const next = list[(idx + delta + list.length) % list.length]
  if (next) {
    emit('select-station', next.station.id)
  }
}

// ==================== 3D 真实建模交互与相机联动 ====================
function sync3DScopeView({ autoFlyError = false } = {}) {
  if (props.mode !== '3d' || !city3dRef.value) return
  if (props.scene3dScope === 'city') {
    city3dRef.value.closeStationDetail?.()
    city3dRef.value.applyCameraPreset?.('overview')
    return
  }
  const targetSnap = autoFlyError && props.isOverview ? pickPriorityErrorSnapshot() : props.focusSnapshot
  const st = targetSnap?.station || focusStation.value
  if (!st) return
  if (props.isOverview && targetSnap?.station?.id && targetSnap.station.id !== focusStation.value?.id) {
    emit('select-station', targetSnap.station.id)
  }
  city3dRef.value.focusStationFrom2D?.(st)
  const errBay = props.isOverview && autoFlyError
    ? targetSnap?.errorBays?.[0] || targetSnap?.bays?.[0]
    : selectedBayObj.value
  const bayNum = Number.parseInt(errBay?.no, 10)
  if (Number.isFinite(bayNum) && bayNum > 0) {
    city3dRef.value.selectBayByNumber?.(st.id, bayNum)
  }
  if (autoFlyError && props.isOverview && targetSnap?.errorBays?.length) {
    emit('notify', `3D 已直飞异常站点 · ${st.name}${errBay ? ` ${errBay.no} 枪` : ''}`)
  }
}

function handle3DCameraChange(cam) {
  if (!cam) return
  if (Number.isFinite(cam.pitch)) cam3d.value.pitch = Math.round(cam.pitch)
  if (Number.isFinite(cam.bearing)) cam3d.value.bearing = Math.round(cam.bearing)
  if (Number.isFinite(cam.zoom)) cam3d.value.zoom = Number(cam.zoom.toFixed(2))
}

function handle3DSliderInput(field, rawValue) {
  const num = Number(rawValue)
  if (!Number.isFinite(num)) return
  cam3d.value[field] = field === 'zoom' ? Number(num.toFixed(2)) : Math.round(num)
  city3dRef.value?.setCameraView?.({
    pitch: cam3d.value.pitch,
    bearing: cam3d.value.bearing,
    zoom: cam3d.value.zoom,
  })
}

function set3DPresetIso() {
  const st = focusStation.value
  if (props.scene3dScope === 'station' && st) {
    city3dRef.value?.flyToLocation?.({
      lng: st.lng,
      lat: st.lat,
      zoom: 19.2,
      pitch: 54,
      bearing: -16,
      duration: prefersReducedMotion() ? 0 : undefined,
    })
  } else {
    city3dRef.value?.applyCameraPreset?.('overview')
  }
}

function set3DPresetTop() {
  if (props.scene3dScope === 'station') {
    city3dRef.value?.setStationTopView?.()
  } else {
    city3dRef.value?.flyToLocation?.({
      lng: WEIDU_CENTER_WGS84[0],
      lat: WEIDU_CENTER_WGS84[1],
      zoom: 13.6,
      pitch: 20,
      bearing: 0,
      duration: prefersReducedMotion() ? 0 : undefined,
    })
  }
}

function focus3DErrorTarget() {
  overviewBayNo.value = ''
  chargeCardOpen.value = true
  const snap = props.focusSnapshot
  const errBay = snap?.errorBays?.[0]
  if (props.isOverview || !snap) {
    focusFirstErrorStation()
    return
  }
  emit('update:scene3dScope', 'station')
  nextTick(() => {
    city3dRef.value?.focusStationFrom2D?.(snap.station)
    if (errBay) {
      const num = Number.parseInt(errBay.no, 10)
      if (Number.isFinite(num)) {
        city3dRef.value?.selectBayByNumber?.(snap.station.id, num)
      }
      emit('select-3d-bay', { stationId: snap.station.id, bayNo: errBay.no, openPlan: false })
      emit('notify', `3D 视角已特写报错点 · ${snap.station.name} ${errBay.no} 枪`)
    } else {
      emit('notify', `3D 视角已聚焦 ${snap.station.name}`)
    }
  })
}

function handle3DSelectStation(stationId) {
  if (!stationId) return
  chargeCardOpen.value = true
  emit('update:scene3dScope', 'station')
  if (props.isOverview) {
    emit('enter-station', { stationId, mode: '3d' })
    return
  }
  emit('select-station', stationId)
}

function handle3DSelectBay(payload) {
  if (!payload?.bayNumber) return
  const { stationId } = payload
  const bayNo = String(payload.bayNumber).padStart(2, '0')
  const sameStation = stationId === focusStation.value?.id
  const snapshot = sameStation ? props.focusSnapshot : props.allSnapshots.find(s => s.station.id === stationId)
  if (!snapshot?.bays.some(bay => bay.no === bayNo)) return

  chargeCardOpen.value = true
  if (props.scene3dScope !== 'station') emit('update:scene3dScope', 'station')
  if (!props.isOverview) {
    emit('select-3d-bay', { stationId, bayNo })
  } else if (sameStation) {
    overviewBayNo.value = bayNo
  } else {
    emit('enter-station', { stationId, mode: '3d', bayNo })
  }
}

function toggle3DScope() {
  emit('update:scene3dScope', props.scene3dScope === 'city' ? 'station' : 'city')
}

// ==================== 生命周期与响应监听 ====================
watch(
  () => props.mode,
  async (nextMode) => {
    if (nextMode === 'map') {
      await nextTick()
      if (!isUnmounted && props.mode === 'map') void init2DMap()
    } else {
      destroy2DMap()
    }
  },
)

watch(
  [() => props.mapFullscreen, cameraToolsOpen],
  () => {
    if (props.mode === '3d') city3dRef.value?.resize()
    else amap?.resize?.()
  },
  { flush: 'post' },
)

watch(
  () => props.darkTheme,
  () => {
    if (props.mode === 'map') apply2DTheme()
  },
)

watch(
  [
    () => props.allSnapshots,
    () => props.stations,
    () => props.focusSnapshot,
    () => props.mapLayers,
    () => props.fieldSurveys,
    () => props.plots,
    () => props.activeDispatch,
    () => props.operationalImpact,
    () => props.boundaryGeojson,
  ],
  () => {
    if (props.mode !== 'map' || !map2dReady.value) return
    syncAll2DOverlays()
  },
  { deep: false },
)

watch(
  () => [
    props.mapLayers?.errors,
    props.mapLayers?.plots,
    props.mapLayers?.arcs,
    props.mapLayers?.heat,
  ],
  () => {
    if (props.mode !== 'map' || !map2dReady.value) return
    syncAll2DOverlays()
  },
)

watch(
  () => props.pendingFlyTo?.seq,
  () => {
    const target = props.pendingFlyTo
    if (props.mode === 'map' && amap && target && Number.isFinite(target.lng) && Number.isFinite(target.lat)) {
      pan2DTo(target.zoom || 16.2, toMapCoordinate([target.lng, target.lat], 'street'), 420)
    }
  },
)

watch(
  [() => props.focusSnapshot?.station?.id, () => props.scene3dScope],
  ([nextId], [previousId]) => {
    if (nextId !== previousId) overviewBayNo.value = ''
    chargeCardOpen.value = true
    if (props.mode === 'map' && amap && nextId && focusStation.value) {
      if (!props.isOverview || props.mapFullscreen) {
        pan2DTo(
          Math.max(amap.getZoom(), 15.4),
          toMapCoordinate([focusStation.value.lng, focusStation.value.lat], 'street'),
          360,
        )
      }
    } else if (props.mode === '3d') {
      nextTick(() => sync3DScopeView())
    }
  },
)

watch(
  () => selectedBayObj.value?.no,
  (nextNo) => {
    if (props.mode === '3d' && props.scene3dScope === 'station' && focusStation.value && nextNo) {
      const bayNum = Number.parseInt(nextNo, 10)
      if (Number.isFinite(bayNum) && bayNum > 0) {
        city3dRef.value?.selectBayByNumber?.(focusStation.value.id, bayNum)
      }
    }
  },
)

watch(city3dRef, canvas => {
  if (canvas) sync3DScopeView({ autoFlyError: true })
}, { flush: 'post' })

onMounted(() => {
  if (props.mode === 'map') void init2DMap()
})

onBeforeUnmount(() => {
  isUnmounted = true
  destroy2DMap()
})

defineExpose({
  focusTargetStation,
  focusFirstErrorStation,
})
</script>

<template>
  <!-- 模式 1：真实高德 2D 魏都站点地图（支持 v13 紧凑隐藏浮卡 + 沉浸式全屏切换） -->
  <div v-if="props.mode === 'map'" class="ib-spatial-stage">
    <div ref="map2dEl" class="ib-amap-canvas"></div>

    <!-- 若未配置高德 Key 或离线，清晰引导切至本地离线 3D 沙盘 -->
    <div v-if="map2dError" class="ib-map-fallback">
      <p>{{ map2dError }}</p>
      <button type="button" class="ib-pill sm primary" @click="emit('switch-to-3d')">
        切至离线 3D 魏都城市沙盘
      </button>
    </div>

    <!-- 顶部单行固定 HUD（2 列栅格不折行不漂移：左为返回/目标/全屏切站条，右为图层与缩放工具条） -->
    <div class="ib-map-hud-top" :class="{ 'is-fs': props.mapFullscreen }">
      <div class="ib-map-hud-left">
        <div
          v-if="props.mapFullscreen"
          class="ib-map-fs-switcher"
          role="tablist"
          aria-label="全屏导航与站点切换"
        >
          <button
            type="button"
            class="ib-map-fs-back-btn"
            title="退出全屏返回工作台 (Esc)"
            @click="emit('toggle-fullscreen')"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8.8 3.2 5 7l3.8 3.8" />
            </svg>
            <span>返回</span>
          </button>
          <span class="ib-map-sep" aria-hidden="true"></span>
          <button
            type="button"
            class="ib-map-fs-nav-btn"
            title="上一站点"
            aria-label="上一站点"
            @click="stepFullscreenStation(-1)"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8.8 3.2 5 7l3.8 3.8" />
            </svg>
          </button>
          <div class="ib-map-fs-strip">
            <button
              v-for="item in fullscreenQuickStations"
              :key="item.station.id"
              type="button"
              class="ib-map-fs-st-btn"
              :class="{ on: item.station.id === focusStation?.id }"
              role="tab"
              :aria-selected="item.station.id === focusStation?.id"
              :title="item.station.name"
              @click="emit('select-station', item.station.id)"
            >
              <span
                class="ib-dot"
                :class="stationTone(item)"
              ></span>
              <span>{{ shortStationName(item.station.name) }}</span>
            </button>
          </div>
          <button
            type="button"
            class="ib-map-fs-nav-btn"
            title="下一站点"
            aria-label="下一站点"
            @click="stepFullscreenStation(1)"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5.2 3.2 9 7l-3.8 3.8" />
            </svg>
          </button>
        </div>

        <!-- 浮卡展开时左上角不再重复展示同一站点名称 -->
        <span v-else-if="props.mapCalloutHidden" class="ib-hud-pill" :title="focusStation?.name || '魏都区全网'">
          <span class="ib-dot" :class="focusDotTone"></span>
          <span class="ib-hud-pill-tx">{{ focusStation?.name || '魏都区全网' }}</span>
        </span>
      </div>
    </div>

    <!-- 右侧竖排纯图标工具条：移除「报错 / 地块」开关，hover 左侧浮出说明 -->
    <div class="ib-map-tools-vertical" role="toolbar" aria-label="2D 地图工具" aria-orientation="vertical">
      <button
        type="button"
        class="ib-map-rail-btn"
        :class="{ on: props.mapLayers.arcs }"
        :aria-label="props.mapLayers.arcs ? '隐藏分流飞线' : '显示分流飞线'"
        :aria-pressed="props.mapLayers.arcs"
        :data-ib-tip="props.mapLayers.arcs ? '隐藏分流飞线' : '显示分流飞线'"
        @click="emit('toggle-layer', 'arcs')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 18C6 9 13 6 20 6" />
          <path d="m16 3 4 3-3.5 3.5" />
          <circle cx="4" cy="18" r="2" />
        </svg>
      </button>
      <button
        v-if="props.mapFullscreen"
        type="button"
        class="ib-map-rail-btn"
        :class="{ on: props.mapLayers.heat }"
        :aria-label="props.mapLayers.heat ? '隐藏高负荷热力区' : '显示高负荷热力区'"
        :aria-pressed="props.mapLayers.heat"
        :data-ib-tip="props.mapLayers.heat ? '隐藏高负荷热力区' : '显示高负荷热力区'"
        @click="emit('toggle-layer', 'heat')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3c2.5 3.2 5 5.6 5 9.2a5 5 0 1 1-10 0c0-1.9.9-3.6 2-5 .3 1.4 1.1 2.2 2 2.4C11 6.7 11.4 4.8 12 3z" />
        </svg>
      </button>

      <span class="ib-map-sep-h" aria-hidden="true"></span>

      <button
        type="button"
        class="ib-map-rail-btn"
        aria-label="定位当前站点"
        data-ib-tip="定位当前站点"
        @click="focusTargetStation"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <circle cx="12" cy="12" r="8" stroke-dasharray="3 2" />
          <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
        </svg>
      </button>
      <button
        type="button"
        class="ib-map-rail-btn"
        aria-label="重置全区视图"
        data-ib-tip="重置全区视图"
        @click="zoomAll2D"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
          <rect x="9" y="9" width="6" height="6" rx="1" />
        </svg>
      </button>

      <span class="ib-map-sep-h" aria-hidden="true"></span>

      <button
        type="button"
        class="ib-map-rail-btn"
        aria-label="放大地图"
        data-ib-tip="放大地图"
        @click="zoomIn2D"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <button
        type="button"
        class="ib-map-rail-btn ib-map-zoom-tag-v"
        :aria-label="`当前缩放 ${zoomDisplayPct}%，点击复位全览`"
        :data-ib-tip="`缩放 ${zoomDisplayPct}% · 点击复位`"
        @click="zoomAll2D"
      >
        {{ zoomDisplayPct }}%
      </button>
      <button
        type="button"
        class="ib-map-rail-btn"
        aria-label="缩小地图"
        data-ib-tip="缩小地图"
        @click="zoomOut2D"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12h14" />
        </svg>
      </button>

      <template v-if="!props.isOverview || props.mapFullscreen">
        <span class="ib-map-sep-h" aria-hidden="true"></span>
        <button
          type="button"
          class="ib-map-rail-btn ib-btn-map-fs-v"
          :aria-label="fullscreenLabel"
          :data-ib-tip="props.mapFullscreen ? '退出全屏 (Esc)' : '全屏地图'"
          @click="emit('toggle-fullscreen')"
        >
          <svg v-if="props.mapFullscreen" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6" />
          </svg>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6" />
          </svg>
        </button>
      </template>
    </div>

    <!-- 左下角紧凑可隐藏站点浮卡（v13 释放底部中右视域） -->
    <template v-if="props.focusSnapshot && focusStation">
      <button
        v-if="props.mapCalloutHidden"
        type="button"
        class="ib-map-callout-pill is-plan-b"
        title="展开当前站点信息卡"
        @click="emit('update:mapCalloutHidden', false)"
      >
        <span class="ib-b-dot-lg" :class="`is-${focusDotTone}`"></span>
        <span class="ib-b-pill-name">{{ focusStation.name }}</span>
        <span class="ib-pill-sub">
          闲 {{ calloutIdleCount ?? '—' }}{{ props.focusSnapshot.fault ? ` · 障 ${props.focusSnapshot.fault}` : props.focusSnapshot.blocked ? ` · 占 ${props.focusSnapshot.blocked}` : '' }}
        </span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m18 15-6-6-6 6" />
        </svg>
      </button>

      <!-- 方案 B 精简站点浮卡：身份 → 可用大数字+环 → 纯报错圆角条 → 全宽查看枪位主按钮 -->
      <div v-else class="ib-map-callout is-plan-b">
        <div class="ib-b-hd">
          <div class="ib-b-hd-main">
            <div class="ib-b-title-row">
              <span class="ib-b-dot-lg" :class="`is-${focusDotTone}`"></span>
              <h3 class="ib-b-name" :title="focusStation.name">{{ focusStation.name }}</h3>
            </div>
            <div class="ib-b-sub">{{ calloutSubtitle }}</div>
          </div>
          <div class="ib-b-hd-acts">
            <button
              type="button"
              class="ib-b-icon-btn"
              title="定位并居中当前站点"
              aria-label="居中"
              @click="focusTargetStation"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="7" />
                <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
                <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
              </svg>
            </button>
            <button
              type="button"
              class="ib-b-icon-btn"
              title="收起信息卡释放地图视野"
              aria-label="隐藏"
              @click="emit('update:mapCalloutHidden', true)"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </div>
        </div>

        <div class="ib-b-telemetry">
          <div class="ib-b-tel-left">
            <div class="ib-b-big-row">
              <span class="ib-b-big-num">{{ calloutIdleCount ?? '—' }}</span>
              <span class="ib-b-big-unit">/ {{ calloutTotalGuns ?? '—' }} 枪可用</span>
            </div>
            <div class="ib-b-meta-row">
              <span class="ib-b-meta-item">
                <span class="ib-b-dot is-charge"></span>
                <span>充 <strong>{{ props.focusSnapshot.charging ?? '—' }}</strong></span>
              </span>
              <span class="ib-b-meta-item" :class="props.focusSnapshot.fault ? 'is-danger' : 'is-muted'">
                <span class="ib-b-dot" :class="props.focusSnapshot.fault ? 'is-danger' : 'is-idle'"></span>
                <span>障 <strong>{{ props.focusSnapshot.fault ?? '—' }}</strong></span>
              </span>
              <span class="ib-b-meta-item" :class="props.focusSnapshot.unverifiedFaults ? 'is-warn' : 'is-muted'">
                <span class="ib-b-dot" :class="props.focusSnapshot.unverifiedFaults ? 'is-warn' : 'is-idle'"></span>
                <span>待 <strong>{{ props.focusSnapshot.unverifiedFaults ?? '—' }}</strong></span>
              </span>
              <span v-if="props.focusSnapshot.blocked" class="ib-b-meta-item is-warn">
                <span class="ib-b-dot is-warn"></span>
                <span>占 <strong>{{ props.focusSnapshot.blocked }}</strong></span>
              </span>
            </div>
          </div>

          <div
            class="ib-b-ring"
            :title="calloutAvailPct !== null ? `空闲可用率 ${calloutAvailPct}%` : '可用率数据缺失'"
          >
            <svg viewBox="0 0 46 46" aria-hidden="true">
              <circle cx="23" cy="23" :r="CALLOUT_RING_RADIUS" fill="none" stroke="var(--ib-surface-subtle)" stroke-width="3.8" />
              <circle
                cx="23"
                cy="23"
                :r="CALLOUT_RING_RADIUS"
                fill="none"
                :stroke="calloutRingColor"
                stroke-width="3.8"
                stroke-linecap="round"
                :stroke-dasharray="calloutRingDash"
              />
            </svg>
            <span class="ib-b-ring-val">{{ calloutAvailPct !== null ? `${calloutAvailPct}%` : '—' }}</span>
          </div>
        </div>

        <div v-if="props.focusSnapshot.errorBays.length" class="ib-b-errs">
          <button
            v-for="eb in props.focusSnapshot.errorBays.slice(0, 2)"
            :key="eb.no"
            type="button"
            class="ib-b-err-row"
            :class="{ 'is-warn': eb.st === 'blocked' && !eb.conflict }"
            @click="emit('fix-bay', { stationId: focusStation.id, bayNo: eb.no })"
          >
            <span class="ib-b-err-main">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                <path d="M12 9v4m0 4h.01" />
              </svg>
              <span class="ib-b-err-tx">{{ calloutErrorText(eb) }}</span>
            </span>
            <span class="ib-b-err-cta">处理</span>
          </button>
        </div>
        <div v-else class="ib-b-ok-row">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="m8.5 12.2 2.4 2.4 4.6-4.8" />
          </svg>
          <span>全站运行正常</span>
        </div>

        <button
          v-if="props.isOverview"
          type="button"
          class="ib-b-primary-cta"
          @click="emit('enter-station', { stationId: focusStation.id, mode: 'bays' })"
        >
          查看枪位
        </button>
        <button
          v-else
          type="button"
          class="ib-b-primary-cta"
          @click="emit('switch-to-bays')"
        >
          车位实况
        </button>
      </div>
    </template>
  </div>

  <!-- 模式 2：真实 MapLibre 3D 魏都城市实景沙盘（37,071 栋建筑 + 立体充电站建模） -->
  <div v-else class="ib-stage3d-wrap">
    <div class="ib-stage3d-real">
      <Weidu3DCityCanvas
        ref="city3dRef"
        :active="props.mode === '3d'"
        :embedded="true"
        active-tab="inbox"
        :day-type="props.dayType"
        :active-hour="props.activeHour"
        :stations="props.stations"
        :selected-station-id="focusStation?.id || ''"
        :initial-camera="initial3DCamera"
        :dark-mode="props.darkTheme"
        :open-fault-reports="props.openFaultReports"
        :bay-overrides-by-station="props.bayOverridesFor3D"
        @camera-change="handle3DCameraChange"
        @select-station="handle3DSelectStation"
        @select-bay="handle3DSelectBay"
      />

      <div class="ib-map-hud-top" :class="{ 'is-fs': props.mapFullscreen }">
        <div class="ib-map-hud-left">
          <div
            v-if="props.mapFullscreen"
            class="ib-map-fs-switcher"
            role="tablist"
            aria-label="3D 全屏站点切换"
          >
            <button
              type="button"
              class="ib-map-fs-back-btn"
              title="退出全屏返回工作台 (Esc)"
              @click="emit('toggle-fullscreen')"
            >
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M8.8 3.2 5 7l3.8 3.8" />
              </svg>
              <span>返回</span>
            </button>
            <span class="ib-map-sep" aria-hidden="true"></span>
            <div class="ib-map-fs-strip">
              <button
                v-for="item in fullscreenQuickStations"
                :key="item.station.id"
                type="button"
                class="ib-map-fs-st-btn"
                :class="{ on: item.station.id === focusStation?.id }"
                role="tab"
                :aria-selected="item.station.id === focusStation?.id"
                :title="item.station.name"
                @click="emit('select-station', item.station.id)"
              >
                <span class="ib-dot" :class="stationTone(item)"></span>
                <span>{{ shortStationName(item.station.name) }}</span>
              </button>
            </div>
          </div>

          <span v-else class="ib-hud-pill">
            <span class="ib-hud-pill-tx" :title="focusStation?.name">
              {{ props.scene3dScope === 'city' ? '魏都站网' : focusStation?.name || '充电站' }}
            </span>
            <span v-if="props.scene3dScope === 'station' && props.focusSnapshot" class="ib-station-count">
              在充 {{ props.focusSnapshot.charging }} · 空闲 {{ props.focusSnapshot.idle }}
            </span>
          </span>
        </div>
        <div class="ib-map-tools ib-camera-tools" role="group" aria-label="三维视角控制">
          <button type="button" :aria-label="scopeLabel" :data-ib-tip="scopeLabel" @click="toggle3DScope">
            <svg viewBox="0 0 24 24"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15"/></svg>
          </button>
          <button type="button" aria-label="斜视复位" data-ib-tip="斜视复位" @click="set3DPresetIso">
            <svg viewBox="0 0 24 24"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/></svg>
          </button>
          <button type="button" aria-label="鸟瞰" data-ib-tip="鸟瞰" @click="set3DPresetTop">
            <svg viewBox="0 0 24 24"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>
          </button>
          <button type="button" aria-label="定位异常" data-ib-tip="定位异常" @click="focus3DErrorTarget">
            <svg viewBox="0 0 24 24"><path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v5m0 3v.2"/></svg>
          </button>
          <button type="button" aria-label="相机参数" data-ib-tip="相机参数" :aria-expanded="cameraToolsOpen" :class="{ on: cameraToolsOpen }" @click="cameraToolsOpen = !cameraToolsOpen">
            <svg viewBox="0 0 24 24"><path d="M3 7h3m5 0h10M3 17h10m5 0h3"/><circle cx="8.5" cy="7" r="2.5"/><circle cx="15.5" cy="17" r="2.5"/></svg>
          </button>
          <button type="button" :aria-label="fullscreenLabel" :data-ib-tip="fullscreenLabel" :aria-pressed="props.mapFullscreen" @click="emit('toggle-fullscreen')">
            <svg viewBox="0 0 24 24">
              <path v-if="props.mapFullscreen" d="M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6"/>
              <path v-else d="M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6"/>
            </svg>
          </button>
        </div>
      </div>

      <section
        v-if="props.focusSnapshot && focusStation && (chargeCardOpen || props.mapFullscreen)"
        class="ib-map-callout ib-charge-card"
        aria-label="选中站点与枪位实时调控"
      >
        <div class="ib-callout-hd" role="status">
          <span class="ib-callout-title" :title="focusStation.name">
            <span class="ib-dot" :class="focusDotTone"></span>
            <span class="ib-callout-name">{{ focusStation.name }}</span>
          </span>
          <button
            v-if="!props.mapFullscreen"
            type="button"
            aria-label="收起浮层"
            title="收起浮层"
            @click="chargeCardOpen = false"
          >
            ×
          </button>
        </div>
        <div class="ib-callout-metrics">
          <span class="ib-tag ok">闲 {{ props.focusSnapshot.idle }}</span>
          <span class="ib-tag">充 {{ props.focusSnapshot.charging }}</span>
          <span v-if="props.focusSnapshot.fault" class="ib-tag danger">故障 {{ props.focusSnapshot.fault }}</span>
          <span v-if="props.focusSnapshot.blocked" class="ib-tag warn">占位 {{ props.focusSnapshot.blocked }}</span>
        </div>
        <template v-if="selectedBayObj">
          <div class="ib-charge-values">
            <span><strong>{{ selectedBayObj.no }} 枪</strong> · {{ INBOX_BAY_LABEL[selectedBayObj.st]?.label || selectedBayObj.st }}</span>
            <span>电量 <b>{{ selectedBayObj.soc == null ? '—' : `${selectedBayObj.soc}%` }}</b></span>
            <span>功率 <b>{{ selectedBayObj.kw == null ? '—' : `${selectedBayObj.kw}kW` }}</b></span>
          </div>
          <progress v-if="selectedBayObj.soc != null" :value="selectedBayObj.soc" max="100" aria-label="情景电量"></progress>
        </template>
        <div class="ib-callout-acts">
          <button
            type="button"
            class="ib-pill xs primary"
            @click="emit('enter-station', { stationId: focusStation.id, mode: 'bays' })"
          >
            查看枪位
          </button>
          <button
            type="button"
            class="ib-pill xs"
            :class="props.focusSnapshot.fullStationSealed ? 'ib-seal-ok-btn' : 'ib-seal-danger-btn'"
            @click="emit('toggle-full-seal', { stationId: focusStation.id, seal: !props.focusSnapshot.fullStationSealed })"
          >
            {{ props.focusSnapshot.fullStationSealed ? '解封开放' : '全站封停' }}
          </button>
          <button
            v-if="selectedBayObj"
            type="button"
            class="ib-pill xs card-bg"
            @click="emit('open-state-control', {
              station: focusStation,
              bay: selectedBayObj,
              targetState: selectedBayObj.st === 'fault' ? 'idle' : 'fault',
              actionLabel: selectedBayObj.st === 'fault' ? '解封该枪' : '封停该枪',
            })"
          >
            {{ selectedBayObj.st === 'fault' ? '解封该枪' : '封停该枪' }}
          </button>
        </div>
      </section>
    </div>

    <!-- 3D 真实相机滑块联动条 -->
    <div v-if="cameraToolsOpen" class="ib-ctrl3d-bar">
      <div>
        <label>
          <span>俯仰 Pitch</span>
          <span class="ib-num">{{ cam3d.pitch }}°</span>
        </label>
        <input
          type="range"
          min="0"
          max="75"
          aria-label="俯仰"
          :value="cam3d.pitch"
          @input="handle3DSliderInput('pitch', $event.target.value)"
        >
      </div>
      <div>
        <label>
          <span>方位 Yaw</span>
          <span class="ib-num">{{ cam3d.bearing }}°</span>
        </label>
        <input
          type="range"
          min="-180"
          max="180"
          aria-label="方位"
          :value="cam3d.bearing"
          @input="handle3DSliderInput('bearing', $event.target.value)"
        >
      </div>
      <div>
        <label>
          <span>缩放 Zoom</span>
          <span class="ib-num">{{ cam3d.zoom.toFixed(1) }}</span>
        </label>
        <input
          type="range"
          min="11.6"
          :max="CITY_3D_MAX_ZOOM"
          step="0.2"
          aria-label="缩放"
          :value="cam3d.zoom"
          @input="handle3DSliderInput('zoom', $event.target.value)"
        >
      </div>
      <div>
        <button type="button" class="ib-pill xs" @click="set3DPresetIso">复位</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ib-spatial-stage,
.ib-stage3d-real {
  position: relative;
  height: 100%;
  min-height: 0;
  border-radius: var(--ib-radius-inner);
  overflow: hidden;
  background: var(--ib-map-bg);
  border: 0;
}

.ib-stage3d-wrap {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-stage3d-real {
  flex: 1;
  min-height: 0;
}

.ib-amap-canvas {
  width: 100%;
  height: 100%;
}

.ib-map-fallback {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 20px;
  background: var(--ib-surface-panel);
  color: var(--ib-text-secondary);
  font-size: 12.5px;
  text-align: center;
}

.ib-map-hud-top {
  position: absolute;
  left: 10px;
  right: 10px;
  top: 10px;
  z-index: 20;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  pointer-events: none;
}

.ib-map-hud-top > * {
  pointer-events: auto;
}

.ib-map-hud-left {
  min-width: 0;
  display: flex;
  align-items: center;
}

.ib-hud-pill {
  height: 30px;
  padding: 0 11px;
  border-radius: var(--ib-radius-control);
  background: color-mix(in srgb, var(--ib-surface-card) 94%, transparent);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 640;
  color: var(--ib-text-primary);
  max-width: 100%;
  min-width: 0;
}

.ib-hud-pill-tx {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 全屏态左上固定导航与站点快捷切换浮条（绝不换行漂移） */
.ib-map-fs-switcher {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 6px;
  border-radius: var(--ib-radius-pill);
  background: color-mix(in srgb, var(--ib-surface-card) 94%, transparent);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-popover);
  backdrop-filter: blur(18px) saturate(155%);
  -webkit-backdrop-filter: blur(18px) saturate(155%);
  max-width: 100%;
  min-width: 0;
}

.ib-map-fs-back-btn {
  height: 26px;
  padding: 0 9px 0 6px;
  flex: none;
  border: 0;
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  border-radius: var(--ib-radius-pill);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  font-weight: 660;
  white-space: nowrap;
  cursor: pointer;
}

.ib-map-fs-back-btn:hover {
  background: var(--ib-ink-pill-hover);
}

.ib-map-fs-strip {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.ib-map-fs-strip::-webkit-scrollbar {
  display: none;
}

.ib-map-fs-nav-btn {
  width: 26px;
  height: 26px;
  flex: none;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  display: grid;
  place-items: center;
  color: var(--ib-text-secondary);
  cursor: pointer;
}

.ib-map-fs-nav-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-map-fs-st-btn {
  height: 26px;
  padding: 0 10px;
  flex: none;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 620;
  color: var(--ib-text-secondary);
  white-space: nowrap;
  cursor: pointer;
}

.ib-map-fs-st-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-map-fs-st-btn.on {
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  box-shadow: 0 3px 10px -2px rgba(17, 24, 39, 0.28);
}

.ib-map-tools-vertical {
  position: absolute;
  right: 12px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 21;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--ib-surface-card) 90%, transparent);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
  backdrop-filter: blur(14px) saturate(160%);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
}

.ib-map-rail-btn {
  width: 34px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--ib-text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.ib-map-rail-btn svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ib-map-rail-btn:hover {
  background: var(--ib-surface-subtle);
}

.ib-map-rail-btn.on {
  background: var(--ib-accent-soft);
  color: var(--ib-accent);
  border-color: color-mix(in srgb, var(--ib-accent) 26%, transparent);
}

.ib-map-sep-h {
  width: 18px;
  height: 1px;
  background: var(--ib-border-hairline);
  margin: 3px 0;
}

.ib-map-rail-btn.ib-map-zoom-tag-v {
  height: 20px;
  font-family: var(--ib-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 9.5px;
  font-weight: 600;
  color: var(--ib-text-muted);
  letter-spacing: -0.02em;
}

.ib-map-rail-btn.ib-btn-map-fs-v {
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  box-shadow: 0 2px 8px -2px rgba(17, 24, 39, 0.26);
}

.ib-map-rail-btn.ib-btn-map-fs-v:hover {
  background: var(--ib-ink-pill-hover);
}

/* 右侧竖排图标工具条 hover 提示统一向左弹出，避免溢出视口右侧 */
.ib-map-tools-vertical button.ib-map-rail-btn[data-ib-tip]:is(:hover, :focus-visible)::after {
  left: auto;
  right: calc(100% + 9px);
  top: 50%;
  transform: translateY(-50%);
  padding: 5px 9px;
  font-size: 12px;
  font-weight: 600;
}

.ib-map-tools {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--ib-radius-control);
  background: color-mix(in srgb, var(--ib-surface-card) 92%, transparent);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.ib-map-tools button {
  height: 24px;
  min-width: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 12px;
  font-weight: 620;
  color: var(--ib-text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
  white-space: nowrap;
}

.ib-map-tools button:hover {
  background: var(--ib-surface-subtle);
}

.ib-map-tools button.on {
  background: var(--ib-accent-soft);
  color: var(--ib-accent);
}

.ib-map-sep {
  width: 1px;
  height: 14px;
  background: var(--ib-border-hairline);
  margin: 0 2px;
}

.ib-map-tools button.ib-map-zoom-tag {
  font-family: var(--ib-font-mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: var(--ib-text-muted);
  padding: 0 2px;
  width: 42px;
  min-width: 42px;
  text-align: center;
}

.ib-callout-impact-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.ib-impact-chip {
  font-size: 12px;
  font-weight: 640;
  padding: 2px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
  border: 1px solid var(--ib-border-hairline);
}

.ib-impact-chip.is-danger {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
  border-color: var(--ib-status-danger-border);
}

.ib-impact-chip.is-warn {
  background: var(--ib-status-warn-fill);
  color: var(--ib-on-warn);
  border-color: var(--ib-status-warn-border);
}

.ib-impact-chip.is-muted {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-muted);
}

.ib-map-tools button.ib-btn-map-fs {
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  padding: 0 9px;
  border-radius: 7px;
  box-shadow: 0 2px 8px -2px rgba(17, 24, 39, 0.26);
}

.ib-map-tools button.ib-btn-map-fs:hover {
  background: var(--ib-ink-pill-hover);
}

/* 左下角紧凑可隐藏站点浮卡：方案 B 精简四层布局（抬高至高德水印上方） */
.ib-map-callout.is-plan-b {
  width: 316px;
  max-width: calc(100% - 20px);
  padding: 16px;
  gap: 12px;
  border-radius: 16px;
  background: var(--ib-modal-surface, #ffffff);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-popover);
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-b-hd {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.ib-b-hd-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ib-b-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ib-b-name {
  margin: 0;
  min-width: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-b-sub {
  padding-left: 16px;
  font-size: 12px;
  line-height: 16px;
  color: var(--ib-text-muted);
}

.ib-b-hd-acts {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  margin: -2px -4px 0 0;
}

.ib-b-icon-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 0;
  background: transparent;
  color: var(--ib-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform 100ms ease;
}

.ib-b-icon-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-b-icon-btn:active {
  transform: scale(0.96);
}

.ib-b-icon-btn:focus-visible,
.ib-b-err-row:focus-visible,
.ib-b-primary-cta:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--ib-accent) 45%, transparent);
  outline-offset: 2px;
}

.ib-b-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex: none;
  display: inline-block;
}

.ib-b-dot-lg {
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  flex: none;
  display: inline-block;
}

.ib-b-dot.is-ok,
.ib-b-dot-lg.is-ok { background: var(--ib-status-ok); }
.ib-b-dot.is-warn,
.ib-b-dot-lg.is-warn { background: var(--ib-status-warn); }
.ib-b-dot.is-danger,
.ib-b-dot-lg.is-danger { background: var(--ib-status-danger); }
.ib-b-dot.is-charge { background: color-mix(in srgb, var(--ib-accent) 82%, var(--ib-text-primary)); }
.ib-b-dot.is-idle { background: var(--ib-border-strong); }

.ib-b-telemetry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 0;
}

.ib-b-tel-left {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-b-big-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.ib-b-big-num {
  font-size: 28px;
  line-height: 1;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--ib-text-primary);
}

.ib-b-big-unit {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ib-text-muted);
  white-space: nowrap;
}

.ib-b-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-b-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.ib-b-meta-item strong {
  font-weight: 600;
  color: var(--ib-text-primary);
}

.ib-b-meta-item.is-danger,
.ib-b-meta-item.is-danger strong {
  color: var(--ib-status-danger);
}

.ib-b-meta-item.is-warn,
.ib-b-meta-item.is-warn strong {
  color: var(--ib-status-warn);
}

.ib-b-meta-item.is-muted,
.ib-b-meta-item.is-muted strong {
  color: var(--ib-text-muted);
}

.ib-b-ring {
  position: relative;
  width: 48px;
  height: 48px;
  flex: none;
}

.ib-b-ring svg {
  width: 48px;
  height: 48px;
  transform: rotate(-90deg);
}

.ib-b-ring-val {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ib-text-primary);
}

.ib-b-errs {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-b-err-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 7px 7px 12px;
  border-radius: 10px;
  background: var(--ib-status-danger-soft);
  border: 1px solid var(--ib-status-danger-border);
  color: var(--ib-status-danger);
  text-align: left;
  cursor: pointer;
  transition: opacity 140ms ease, transform 100ms ease;
}

.ib-b-err-row:hover { opacity: 0.92; }
.ib-b-err-row:active { transform: scale(0.99); }

.ib-b-err-row.is-warn {
  background: var(--ib-status-warn-soft);
  border-color: var(--ib-status-warn-border);
  color: var(--ib-status-warn);
}

.ib-b-err-main {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ib-b-err-main svg {
  flex: none;
}

.ib-b-err-tx {
  font-size: 12.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-b-err-cta {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-status-danger-border);
  color: var(--ib-status-danger);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  flex: none;
}

.ib-b-err-row.is-warn .ib-b-err-cta {
  border-color: var(--ib-status-warn-border);
  color: var(--ib-status-warn);
}

.ib-b-ok-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  background: var(--ib-status-ok-soft);
  border: 1px solid var(--ib-status-ok-border);
  color: var(--ib-status-ok);
  font-size: 12.5px;
  font-weight: 500;
}

.ib-b-primary-cta {
  width: 100%;
  height: 36px;
  border-radius: 10px;
  border: 0;
  background: var(--ib-accent);
  color: var(--ib-on-accent);
  font-size: 13px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 140ms ease, transform 100ms ease;
}

.ib-b-primary-cta:hover {
  background: var(--ib-accent-hover);
}

.ib-b-primary-cta:active {
  transform: scale(0.985);
}

.ib-map-callout-pill.is-plan-b {
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  gap: 8px;
  font-weight: 500;
}

.ib-b-pill-name {
  max-width: 168px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 左下角紧凑可隐藏站点浮卡：抬高至版权水印上方，避免压住高德水印 */
.ib-map-callout {
  position: absolute;
  left: 10px;
  bottom: 28px;
  z-index: 16;
  width: 316px;
  max-width: calc(100% - 20px);
  background: var(--ib-modal-surface, #fbfcfe);
  border: 1px solid var(--ib-border-strong);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-popover);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-station-count {
  flex: none;
  white-space: nowrap;
  color: var(--ib-text-secondary);
  border-left: 1px solid var(--ib-border-strong);
  padding-left: 9px;
}

.ib-camera-tools button {
  width: 34px;
  height: 34px;
  padding: 0;
}

.ib-camera-tools svg {
  width: 19px;
  height: 19px;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  fill: none;
}

.ib-camera-tools button:last-child[data-ib-tip]:is(:hover, :focus-visible)::after {
  left: auto;
  right: 0;
  transform: none;
}

.ib-charge-card {
  width: 306px;
  padding: 12px 14px;
  gap: 10px;
  max-height: calc(100% - 76px);
  overflow: auto;
  font-size: 13px;
  color: var(--ib-text-primary);
}

.ib-charge-card strong {
  font-size: 17px;
}

.ib-charge-time {
  margin-left: auto;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-charge-time + button {
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: var(--ib-surface-subtle);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.ib-charge-values {
  display: flex;
  justify-content: space-between;
  color: var(--ib-text-secondary);
}

.ib-charge-values b {
  display: block;
  margin-top: 3px;
  font-size: 15px;
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-charge-card progress {
  width: 100%;
  height: 7px;
  accent-color: var(--ib-accent);
}

.ib-callout-hd {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ib-callout-title {
  flex: 1;
  font-weight: 740;
  font-size: 12.5px;
  color: var(--ib-text-primary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.ib-callout-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-callout-subrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.ib-callout-title.is-danger {
  color: var(--ib-status-danger);
}

.ib-callout-kind {
  font-size: 12px;
  color: var(--ib-text-muted);
  font-weight: 600;
  flex: none;
  padding: 1px 6px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-callout-hide-btn {
  margin-left: auto;
  height: 22px;
  padding: 0 7px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 620;
  color: var(--ib-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  cursor: pointer;
}

.ib-callout-hide-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-callout-metrics {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ib-callout-metrics .ib-tag {
  height: 22px;
  padding: 0 7px;
  font-size: 12px;
}

.ib-callout-coord {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--ib-text-muted);
  white-space: nowrap;
}

.ib-callout-errs {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ib-err-chip {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: var(--ib-radius-control);
  font-size: 12px;
  font-weight: 620;
  background: var(--ib-status-danger-soft);
  color: var(--ib-status-danger);
  border: 1px solid var(--ib-status-danger-border);
  text-align: left;
  width: 100%;
  cursor: pointer;
}

.ib-err-chip-tx {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.ib-err-chip-go {
  flex: none;
  opacity: 0.82;
  font-size: 12px;
}

.ib-err-chip.warn {
  background: var(--ib-status-warn-soft);
  color: var(--ib-status-warn);
  border-color: var(--ib-status-warn-border);
}

.ib-callout-ok {
  font-size: 12px;
  color: var(--ib-status-ok);
  font-weight: 620;
  display: flex;
  align-items: center;
  gap: 5px;
}

.ib-callout-acts {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 2px;
}

.ib-callout-center-btn {
  margin-left: auto;
}

.ib-callout-right-acts {
  margin-left: auto;
  display: inline-flex;
  gap: 6px;
}

/* 隐藏后的极简唤醒胶囊：抬高至版权水印上方 */
.ib-map-callout-pill {
  position: absolute;
  left: 10px;
  bottom: 28px;
  z-index: 16;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-modal-surface, #fbfcfe);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-text-primary);
  cursor: pointer;
}

.ib-map-callout-pill:hover {
  background: var(--ib-surface-card);
  box-shadow: var(--ib-shadow-popover);
}

.ib-pill-sub {
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-muted);
}

.ib-ctrl3d-bar {
  flex: none;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
  gap: 10px;
  align-items: center;
  padding: 7px 12px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-ctrl3d-bar label {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ib-text-secondary);
  margin-bottom: 3px;
}

.ib-ctrl3d-bar input[type="range"] {
  width: 100%;
  accent-color: var(--ib-accent);
  margin: 0;
}

/* 高德自定义 HTML 标记样式（非 scoped，因 AMap 将标记挂在内部 DOM） */
:global(.ib-amap-pin) {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  user-select: none;
}

:global(.ib-amap-badge) {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 720;
  color: #1d4a3c;
  background: #d8efe3;
  border: 1px solid rgba(20, 32, 56, 0.14);
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.18);
}

:global(.ib-amap-badge.is-danger) {
  background: #f5e6e8;
  color: #763e47;
}

:global(.ib-amap-badge.is-warn) {
  background: #f6ecda;
  color: #6b4e27;
}

:global(.ib-amap-name) {
  padding: 2px 7px;
  border-radius: 7px;
  background: #fdfeff;
  border: 1px solid rgba(15, 23, 42, 0.16);
  color: #141a26;
  font-size: 12px;
  font-weight: 700;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
}

:global(.ib-amap-pulse) {
  position: absolute;
  left: 50%;
  bottom: -14px;
  width: 18px;
  height: 18px;
  margin-left: -9px;
  border-radius: 999px;
  border: 2px solid #181d27;
  pointer-events: none;
  animation: ibMapPulse 1.8s ease-out infinite;
}

:global(.ib-amap-pulse.is-danger) {
  border-color: #d799a3;
}

:global(.ib-amap-pulse.is-warn) {
  border-color: #dab982;
}

@keyframes ibMapPulse {
  0% { transform: scale(0.75); opacity: 0.9; }
  100% { transform: scale(2.1); opacity: 0; }
}

:global(.ib-amap-plot) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 7px;
  background: #ffffff;
  border: 1.5px solid #387562;
  color: #1d4a3c;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
}

:global(.ib-amap-plot.is-err) {
  border-color: #d799a3;
  color: #763e47;
  background: #f5e6e8;
}

:global(.ib-plot-sq) {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  background: currentColor;
}

:global(.ib-amap-arc-tip) {
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(13, 138, 100, 0.36);
  color: #065f46;
  font-size: 11px;
  font-weight: 660;
  white-space: nowrap;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(8px);
}

.ib-seal-danger-btn {
  border-color: color-mix(in srgb, var(--ds-danger, #dc2626) 36%, transparent);
  background: var(--ds-danger-soft, rgba(220, 38, 38, 0.1));
  color: var(--ds-danger, #dc2626);
}

.ib-seal-danger-btn:hover {
  background: var(--ds-danger, #dc2626);
  color: #ffffff;
}

.ib-seal-ok-btn {
  border-color: color-mix(in srgb, var(--ds-ok, #16a34a) 36%, transparent);
  background: var(--ds-ok-soft, rgba(22, 163, 74, 0.1));
  color: var(--ds-ok, #16a34a);
}

.ib-seal-ok-btn:hover {
  background: var(--ds-ok, #16a34a);
  color: #ffffff;
}

@media (prefers-reduced-motion: reduce) {
  :global(.ib-amap-pulse) {
    animation: none !important;
  }
}
</style>
