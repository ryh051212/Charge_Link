<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadAMapSDK } from '../config/amapLoader.js'
import {
  fromMapCoordinate,
  toMapCoordinate,
  toMapGeoJSON,
  WEIDU_CENTER_WGS84,
} from '../config/basemaps.js'
import { filterStationsInViewport } from '../models/map3dStyle.js'

const props = defineProps({
  camera: {
    type: Object,
    default: () => ({
      lng: WEIDU_CENTER_WGS84[0],
      lat: WEIDU_CENTER_WGS84[1],
      zoom: 15.2,
      bearing: -14,
      bounds: null,
    }),
  },
  boundaryWgs84: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  selectedStationId: {
    type: String,
    default: '',
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  // 可选焦点标记（如 3D 局部踏勘中的当前拟建候选站点位置）
  focusPoint: {
    type: Object,
    default: null,
  },
  // 是否显示「切回 2D 主图」按钮（在独立 3D 踏勘弹窗中可关闭）
  showSwitchTo2d: {
    type: Boolean,
    default: true,
  },
  // 是否默认折叠为紧凑胶囊（如 3D 踏勘进入时所有面板默认不打开）
  defaultCollapsed: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['jump-to', 'select-station', 'switch-to-2d'])

const mapEl = ref(null)
const isExpanded = ref(false)
const isCollapsed = ref(Boolean(props.defaultCollapsed))
const mapReady = ref(false)

let AMapRef = null
let miniMap = null
let cameraMarker = null
let rippleMarker = null
let viewportBoxPolygon = null
let stationCircleMarkers = []
let selectedStationMarker = null
let focusPointMarker = null
let boundaryPolygons = []
let isUnmounted = false
let userDraggingUntil = 0
let rippleTimer = null
let resizeTimer = null
let suppressMapClickUntil = 0

// 计算当前 3D 视野内的充电站清单与当前 3D 选中充电站
const viewportStationState = computed(() => (
  filterStationsInViewport(props.stations, props.camera?.bounds || null, props.selectedStationId)
))

const inViewCount = computed(() => viewportStationState.value.inViewStations.length)
const selectedStationInfo = computed(() => viewportStationState.value.selectedStation)

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function getShortStationName(station) {
  const raw = String(station?.name || station?.title || '选中充电站').trim()
  return raw.length > 14 ? `${raw.slice(0, 14)}…` : raw
}

// 构造 Google Maps 经典蓝色定位圆点 + 半透明视野扇形锥 SVG
function buildGoogleConeHtml(bearingDeg = 0) {
  const safeDeg = Number.isFinite(bearingDeg) ? Math.round(bearingDeg) : 0
  return `
    <div class="gmap-fov-wrap" style="transform: rotate(${safeDeg}deg);">
      <svg width="46" height="46" viewBox="0 0 46 46" fill="none" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <radialGradient id="gmapFovGrad" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#2563eb" stop-opacity="0.5"/>
            <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02"/>
          </radialGradient>
        </defs>
        <path d="M23 23 L8 6 A22 22 0 0 1 38 6 Z" fill="url(#gmapFovGrad)"/>
        <circle cx="23" cy="23" r="5.6" fill="#ffffff"/>
        <circle cx="23" cy="23" r="3.8" fill="#2563eb"/>
      </svg>
    </div>
  `
}

// 构造 2D 参考图上的选中充电站醒目脉冲大标 + 站名标签
function buildSelectedStationHtml(station) {
  const label = escapeHtml(getShortStationName(station))
  return `
    <div class="mini-selected-station">
      <div class="mini-selected-label">${label}</div>
      <div class="mini-selected-pin">
        <span class="mini-selected-pulse"></span>
        <span class="mini-selected-core"></span>
      </div>
    </div>
  `
}

function buildRippleHtml() {
  return '<div class="gmap-jump-ripple"><span></span></div>'
}

function syncBoundaryOverlay() {
  if (!miniMap || !AMapRef) return
  if (boundaryPolygons.length > 0) {
    miniMap.remove(boundaryPolygons)
    boundaryPolygons = []
  }
  if (!props.boundaryWgs84) return

  const gcj = toMapGeoJSON(props.boundaryWgs84, 'street')
  const features = gcj?.type === 'FeatureCollection' ? gcj.features : [gcj]
  const strokeColor = props.darkTheme ? '#38bdf8' : '#2563eb'
  const toAdd = []

  for (const feat of features) {
    const geom = feat?.geometry
    if (!geom) continue
    const polyList = geom.type === 'Polygon'
      ? [geom.coordinates]
      : (geom.type === 'MultiPolygon' ? geom.coordinates : [])
    for (const rings of polyList) {
      if (!Array.isArray(rings) || !rings.length) continue
      toAdd.push(new AMapRef.Polygon({
        path: rings,
        fillColor: strokeColor,
        fillOpacity: 0.03,
        strokeColor,
        strokeWeight: 1.3,
        strokeStyle: 'dashed',
        strokeOpacity: 0.65,
        bubble: true,
        zIndex: 8,
      }))
    }
  }

  if (toAdd.length > 0) {
    miniMap.add(toAdd)
    boundaryPolygons = toAdd
  }
}

// 绘制当前 3D 视口对应的 2D 虚线视野范围框
function syncViewportBox() {
  if (!miniMap || !AMapRef) return
  const bounds = props.camera?.bounds
  if (!Array.isArray(bounds) || bounds.length < 4 || !bounds.every(Number.isFinite)) {
    if (viewportBoxPolygon) {
      miniMap.remove(viewportBoxPolygon)
      viewportBoxPolygon = null
    }
    return
  }

  const [w, s, e, n] = bounds
  const path = [
    toMapCoordinate([w, s], 'street'),
    toMapCoordinate([e, s], 'street'),
    toMapCoordinate([e, n], 'street'),
    toMapCoordinate([w, n], 'street'),
  ]
  const strokeColor = props.darkTheme ? '#60a5fa' : '#2563eb'

  if (!viewportBoxPolygon) {
    viewportBoxPolygon = new AMapRef.Polygon({
      path,
      fillColor: strokeColor,
      fillOpacity: props.darkTheme ? 0.1 : 0.06,
      strokeColor,
      strokeWeight: 1.25,
      strokeStyle: 'dashed',
      strokeOpacity: 0.72,
      bubble: true,
      zIndex: 15,
    })
    miniMap.add(viewportBoxPolygon)
  } else {
    viewportBoxPolygon.setPath(path)
    viewportBoxPolygon.setOptions({
      fillColor: strokeColor,
      fillOpacity: props.darkTheme ? 0.1 : 0.06,
      strokeColor,
    })
  }
}

// 渲染当前 3D 视野范围内的充电站点位，并醒目高亮当前 3D 选中的充电站
function syncStationsOnMiniMap({ centerOnSelected = false } = {}) {
  if (!miniMap || !AMapRef) return

  if (stationCircleMarkers.length > 0) {
    miniMap.remove(stationCircleMarkers)
    stationCircleMarkers = []
  }
  if (selectedStationMarker) {
    miniMap.remove(selectedStationMarker)
    selectedStationMarker = null
  }

  const { inViewStations, selectedStation } = viewportStationState.value
  const circles = []

  for (const st of inViewStations) {
    // 选中站由专属脉冲大标渲染，避免重叠
    if (st.isSelected) continue
    const isUnavailable = st.statusKey === 'unavailable' || st.status === 'unavailable'
    const fillColor = isUnavailable
      ? '#94a3b8'
      : (props.darkTheme ? '#f43f5e' : '#0ea5e9')
    const gcjPos = toMapCoordinate([st.lng, st.lat], 'street')
    const circle = new AMapRef.CircleMarker({
      center: gcjPos,
      radius: isExpanded.value ? 5 : 4,
      fillColor,
      fillOpacity: 0.92,
      strokeColor: '#ffffff',
      strokeWeight: 1.4,
      strokeOpacity: 0.96,
      cursor: 'pointer',
      zIndex: 30,
      bubble: false,
    })
    circle.on('click', () => {
      suppressMapClickUntil = Date.now() + 180
      showJumpRipple(gcjPos)
      emit('select-station', st)
    })
    circles.push(circle)
  }

  if (circles.length > 0) {
    miniMap.add(circles)
    stationCircleMarkers = circles
  }

  if (selectedStation) {
    const gcjSel = toMapCoordinate([selectedStation.lng, selectedStation.lat], 'street')
    selectedStationMarker = new AMapRef.Marker({
      position: gcjSel,
      content: buildSelectedStationHtml(selectedStation),
      offset: new AMapRef.Pixel(0, 0),
      anchor: 'bottom-center',
      zIndex: 55,
      cursor: 'pointer',
      bubble: false,
    })
    selectedStationMarker.on('click', () => {
      suppressMapClickUntil = Date.now() + 180
      emit('select-station', selectedStation)
    })
    miniMap.add(selectedStationMarker)

    if (centerOnSelected) {
      userDraggingUntil = 0
      miniMap.panTo(gcjSel)
    }
  }
}

function syncCameraIndicator({ forceCenter = false } = {}) {
  if (!miniMap || !AMapRef) return
  const lng = Number(props.camera?.lng)
  const lat = Number(props.camera?.lat)
  const bearing = Number(props.camera?.bearing) || 0
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

  const gcjPos = toMapCoordinate([lng, lat], 'street')
  const html = buildGoogleConeHtml(bearing)

  if (!cameraMarker) {
    cameraMarker = new AMapRef.Marker({
      position: gcjPos,
      content: html,
      offset: new AMapRef.Pixel(-23, -23),
      zIndex: 40,
      bubble: true,
    })
    miniMap.add(cameraMarker)
  } else {
    cameraMarker.setPosition(gcjPos)
    cameraMarker.setContent(html)
  }

  syncViewportBox()

  const now = Date.now()
  if (forceCenter || now > userDraggingUntil) {
    const bounds = miniMap.getBounds?.()
    if (forceCenter || !bounds || !bounds.contains(gcjPos)) {
      miniMap.panTo(gcjPos)
    }
  }
}

function showJumpRipple(gcjPos) {
  if (!miniMap || !AMapRef) return
  if (rippleTimer !== null) {
    window.clearTimeout(rippleTimer)
    rippleTimer = null
  }
  if (rippleMarker) {
    miniMap.remove(rippleMarker)
    rippleMarker = null
  }
  rippleMarker = new AMapRef.Marker({
    position: gcjPos,
    content: buildRippleHtml(),
    offset: new AMapRef.Pixel(-14, -14),
    zIndex: 48,
    bubble: true,
  })
  miniMap.add(rippleMarker)
  rippleTimer = window.setTimeout(() => {
    if (miniMap && rippleMarker) {
      miniMap.remove(rippleMarker)
    }
    rippleMarker = null
    rippleTimer = null
  }, 750)
}

function handleMiniMapClick(event) {
  if (Date.now() < suppressMapClickUntil) return
  if (!event?.lnglat) return
  const lng = typeof event.lnglat.getLng === 'function' ? event.lnglat.getLng() : event.lnglat.lng
  const lat = typeof event.lnglat.getLat === 'function' ? event.lnglat.getLat() : event.lnglat.lat
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

  const gcjPos = [lng, lat]
  showJumpRipple(gcjPos)
  userDraggingUntil = 0
  miniMap?.panTo(gcjPos)

  const [wgsLng, wgsLat] = fromMapCoordinate(gcjPos, 'street')
  emit('jump-to', {
    lng: Number(wgsLng.toFixed(6)),
    lat: Number(wgsLat.toFixed(6)),
  })
}

function focusSelectedStationOn2D() {
  if (!selectedStationInfo.value || !miniMap) return
  const gcjSel = toMapCoordinate([selectedStationInfo.value.lng, selectedStationInfo.value.lat], 'street')
  userDraggingUntil = 0
  miniMap.setZoomAndCenter(Math.max(miniMap.getZoom(), 14), gcjSel)
}

function handleDragStart() {
  userDraggingUntil = Date.now() + 3500
}

function toggleExpand() {
  isExpanded.value = !isExpanded.value
  scheduleResize()
}

function toggleCollapse() {
  isCollapsed.value = !isCollapsed.value
  if (!isCollapsed.value) {
    if (!miniMap) {
      nextTick(() => {
        void initMiniMap()
      })
    } else {
      scheduleResize()
    }
  }
}

function scheduleResize() {
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer)
  }
  nextTick(() => {
    resizeTimer = window.setTimeout(() => {
      miniMap?.resize?.()
      syncCameraIndicator({ forceCenter: true })
      syncStationsOnMiniMap()
      resizeTimer = null
    }, 220)
  })
}

// 绘制当前拟建/焦点站点位置标记（便于在 3D 踏勘小地图中一眼定位拟建站与周边关系）
function syncFocusPointMarker() {
  if (!miniMap || !AMapRef) return
  if (focusPointMarker) {
    miniMap.remove(focusPointMarker)
    focusPointMarker = null
  }
  const fp = props.focusPoint
  if (!fp || typeof fp.lng !== 'number' || typeof fp.lat !== 'number') return
  const gcj = toMapCoordinate([fp.lng, fp.lat])
  if (!Array.isArray(gcj)) return
  const label = escapeHtml(fp.label || '拟建站')
  focusPointMarker = new AMapRef.Marker({
    position: gcj,
    content: `<div class="mini-2d-focus-pin" title="${label}"><span class="mini-2d-focus-ring"></span><span class="mini-2d-focus-core"></span></div>`,
    offset: new AMapRef.Pixel(-10, -10),
    zIndex: 48,
    cursor: 'pointer',
  })
  focusPointMarker.on('click', () => {
    suppressMapClickUntil = Date.now() + 260
    emit('jump-to', { lng: fp.lng, lat: fp.lat })
  })
  miniMap.add(focusPointMarker)
}

async function initMiniMap() {
  if (!mapEl.value) return
  try {
    const AMap = await loadAMapSDK()
    if (isUnmounted || !mapEl.value) return
    AMapRef = AMap

    const initLng = Number.isFinite(props.camera?.lng) ? props.camera.lng : WEIDU_CENTER_WGS84[0]
    const initLat = Number.isFinite(props.camera?.lat) ? props.camera.lat : WEIDU_CENTER_WGS84[1]

    miniMap = new AMap.Map(mapEl.value, {
      viewMode: '2D',
      zoom: 13.2,
      zooms: [10.5, 17.5],
      center: toMapCoordinate([initLng, initLat], 'street'),
      mapStyle: props.darkTheme ? 'amap://styles/dark' : 'amap://styles/normal',
      features: ['bg', 'road', 'point'],
      pitchEnable: false,
      rotateEnable: false,
      showLabel: true,
    })

    miniMap.on('click', handleMiniMapClick)
    miniMap.on('dragstart', handleDragStart)
    miniMap.on('zoomstart', handleDragStart)

    mapReady.value = true
    syncBoundaryOverlay()
    syncCameraIndicator({ forceCenter: true })
    syncStationsOnMiniMap()
    syncFocusPointMarker()
  } catch {
    mapReady.value = false
  }
}

watch(
  () => props.camera,
  () => {
    syncCameraIndicator()
    syncStationsOnMiniMap()
  },
  { deep: true },
)

watch(
  () => props.selectedStationId,
  (nextId) => {
    syncStationsOnMiniMap({ centerOnSelected: Boolean(nextId) })
  },
)

watch(
  () => props.stations,
  () => {
    syncStationsOnMiniMap()
  },
)

watch(
  () => props.boundaryWgs84,
  () => {
    syncBoundaryOverlay()
  },
)

watch(
  () => props.focusPoint,
  () => {
    syncFocusPointMarker()
  },
  { deep: true },
)

watch(
  () => props.darkTheme,
  (isDark) => {
    if (!miniMap) return
    miniMap.setMapStyle(isDark ? 'amap://styles/dark' : 'amap://styles/normal')
    syncBoundaryOverlay()
    syncViewportBox()
    syncStationsOnMiniMap()
    syncFocusPointMarker()
  },
)

onMounted(() => {
  if (!isCollapsed.value) {
    void initMiniMap()
  }
})

onBeforeUnmount(() => {
  isUnmounted = true
  if (rippleTimer !== null) {
    window.clearTimeout(rippleTimer)
    rippleTimer = null
  }
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer)
    resizeTimer = null
  }
  if (miniMap) {
    miniMap.off('click', handleMiniMapClick)
    miniMap.off('dragstart', handleDragStart)
    miniMap.off('zoomstart', handleDragStart)
    miniMap.destroy()
    miniMap = null
  }
  cameraMarker = null
  rippleMarker = null
  viewportBoxPolygon = null
  stationCircleMarkers = []
  selectedStationMarker = null
  focusPointMarker = null
  boundaryPolygons = []
})
</script>

<template>
  <div
    class="mini-2d-shell"
    :class="{
      'is-expanded': isExpanded && !isCollapsed,
      'is-collapsed': isCollapsed,
      'is-dark': props.darkTheme,
    }"
    aria-label="2D 参考小地图"
  >
    <button
      v-if="isCollapsed"
      type="button"
      class="mini-2d-restore-pill"
      title="展开 2D 参考小地图"
      @click="toggleCollapse"
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M2.2 3.8 6 2.4 10 4 13.8 2.6v9.6L10 13.6 6 12l-3.8 1.4V3.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
        <path d="M6 2.4V12M10 4v9.6" stroke="currentColor" stroke-width="1.2" />
      </svg>
      <span>2D 参考图 · {{ inViewCount }}站</span>
    </button>

    <div v-show="!isCollapsed" class="mini-2d-card">
      <div ref="mapEl" class="mini-2d-canvas" />

      <div class="mini-2d-top-badge" aria-hidden="true">
        <span class="mini-2d-dot" />
        <span>视野内 {{ inViewCount }} 站</span>
      </div>

      <button
        v-if="selectedStationInfo"
        type="button"
        class="mini-2d-selected-chip"
        :title="`点击居中查看：${selectedStationInfo.name || selectedStationInfo.title}`"
        @click.stop="focusSelectedStationOn2D"
      >
        <span class="mini-2d-sel-dot" />
        <span class="mini-2d-sel-name">{{ getShortStationName(selectedStationInfo) }}</span>
      </button>

      <div class="mini-2d-actions">
        <button
          type="button"
          class="mini-2d-icon-btn"
          :title="isExpanded ? '缩小参考地图' : '放大参考地图（谷歌风格展开）'"
          :aria-label="isExpanded ? '缩小参考地图' : '放大参考地图'"
          @click.stop="toggleExpand"
        >
          <svg v-if="!isExpanded" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M5.5 2.5H2.5v3M8.5 11.5h3v-3M2.5 2.5l3.6 3.6M11.5 11.5 7.9 7.9" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M5.8 2.8v3h-3M8.2 11.2v-3h3M5.8 5.8 2.5 2.5M8.2 8.2l3.3 3.3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <button
          v-if="props.showSwitchTo2d"
          type="button"
          class="mini-2d-icon-btn"
          title="切回全屏 2D 平面主地图"
          aria-label="切回全屏 2D 主地图"
          @click.stop="emit('switch-to-2d')"
        >
          <span class="mini-2d-txt">2D</span>
        </button>

        <button
          type="button"
          class="mini-2d-icon-btn"
          title="收起 2D 参考小地图"
          aria-label="收起 2D 参考小地图"
          @click.stop="toggleCollapse"
        >
          <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M3 7h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mini-2d-shell {
  position: absolute;
  right: 16px;
  bottom: 58px;
  z-index: 28;
  width: 224px;
  height: 142px;
  transform-origin: bottom right;
  transition: width 0.22s cubic-bezier(0.22, 1, 0.36, 1), height 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.mini-2d-shell.is-expanded {
  width: 380px;
  height: 252px;
  z-index: 32;
}

.mini-2d-shell.is-collapsed {
  width: auto;
  height: auto;
}

.mini-2d-card {
  position: relative;
  width: 100%;
  height: 100%;
  border-radius: 12px;
  border: 2px solid rgba(255, 255, 255, 0.94);
  background: #f1f5f9;
  box-shadow: 0 8px 26px rgba(15, 23, 42, 0.22), 0 1px 4px rgba(15, 23, 42, 0.12);
  overflow: hidden;
}

.mini-2d-shell.is-dark .mini-2d-card {
  border-color: rgba(51, 65, 85, 0.92);
  background: #0f172a;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
}

.mini-2d-canvas {
  width: 100%;
  height: 100%;
  cursor: crosshair;
}

.mini-2d-canvas :deep(.amap-logo),
.mini-2d-canvas :deep(.amap-copyright) {
  display: none !important;
}

.mini-2d-top-badge {
  position: absolute;
  top: 7px;
  left: 7px;
  z-index: 5;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2.5px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(15, 23, 42, 0.08);
  font-size: 10px;
  font-weight: 600;
  color: #1e293b;
  pointer-events: none;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.1);
}

.mini-2d-shell.is-dark .mini-2d-top-badge {
  background: rgba(15, 23, 42, 0.86);
  border-color: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

.mini-2d-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #0ea5e9;
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.24);
}

.mini-2d-selected-chip {
  position: absolute;
  left: 7px;
  bottom: 7px;
  z-index: 6;
  max-width: calc(100% - 14px);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid rgba(245, 158, 11, 0.45);
  background: rgba(255, 251, 235, 0.96);
  color: #92400e;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.16);
}

.mini-2d-shell.is-dark .mini-2d-selected-chip {
  background: rgba(30, 27, 22, 0.92);
  border-color: rgba(245, 158, 11, 0.6);
  color: #fcd34d;
}

.mini-2d-sel-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #f59e0b;
  flex-shrink: 0;
}

.mini-2d-sel-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mini-2d-actions {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mini-2d-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.94);
  color: #334155;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.mini-2d-icon-btn:hover {
  background: #ffffff;
  border-color: #2563eb;
  color: #2563eb;
}

.mini-2d-shell.is-dark .mini-2d-icon-btn {
  background: rgba(15, 23, 42, 0.88);
  border-color: rgba(148, 163, 184, 0.22);
  color: #e2e8f0;
}

.mini-2d-icon-btn svg {
  width: 13px;
  height: 13px;
}

.mini-2d-txt {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.mini-2d-restore-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.95);
  backdrop-filter: blur(10px);
  color: #1e293b;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.14);
}

.mini-2d-restore-pill:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.mini-2d-restore-pill svg {
  width: 14px;
  height: 14px;
}

.mini-2d-shell.is-dark .mini-2d-restore-pill {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.25);
  color: #f1f5f9;
}

:deep(.gmap-fov-wrap) {
  width: 46px;
  height: 46px;
  pointer-events: none;
  transition: transform 0.08s linear;
}

:deep(.mini-selected-station) {
  display: flex;
  flex-direction: column;
  align-items: center;
  transform: translateY(7px);
}

:deep(.mini-selected-label) {
  margin-bottom: 3px;
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.88);
  color: #fef3c7;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.28);
}

:deep(.mini-selected-pin) {
  position: relative;
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}

:deep(.mini-selected-pulse) {
  position: absolute;
  inset: -4px;
  border-radius: 50%;
  background: rgba(245, 158, 11, 0.42);
  animation: miniStationPulse 1.6s ease-out infinite;
}

:deep(.mini-selected-core) {
  position: relative;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #f59e0b;
  border: 2px solid #ffffff;
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.4);
}

@keyframes miniStationPulse {
  0% {
    transform: scale(0.75);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.95);
    opacity: 0;
  }
}

:deep(.gmap-jump-ripple) {
  position: relative;
  width: 28px;
  height: 28px;
  pointer-events: none;
}

:deep(.gmap-jump-ripple span) {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 2.5px solid #2563eb;
  background: rgba(37, 99, 235, 0.24);
  animation: gmapRippleOut 0.72s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

@keyframes gmapRippleOut {
  0% {
    transform: scale(0.25);
    opacity: 0.95;
  }
  100% {
    transform: scale(1.6);
    opacity: 0;
  }
}

:deep(.mini-2d-focus-pin) {
  position: relative;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}

:deep(.mini-2d-focus-ring) {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: rgba(249, 115, 22, 0.24);
  border: 1.5px solid rgba(234, 88, 12, 0.55);
}

:deep(.mini-2d-focus-core) {
  position: relative;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #f97316;
  border: 2px solid #ffffff;
  box-shadow: 0 2px 6px rgba(234, 88, 12, 0.45);
}
</style>
