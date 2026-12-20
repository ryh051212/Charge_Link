<script setup>
import coordtransform from 'coordtransform'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadAMapSDK } from '../../map/config/amapLoader.js'
import { geocodeRegionQuery } from '../api/regionIntakeApi.js'

// 地图手绘 / 框选自定义研究区边界弹窗（闭环 B）：
// 适用于开发区、大学城、自定义片区等没有标准民政行政边界的场景，
// 在高德底图上点击绘制多边形或两点框选矩形，确认后自动从 GCJ-02 精确纠偏为 WGS84 GeoJSON。

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  regionId: {
    type: String,
    default: 'custom_region',
  },
  regionName: {
    type: String,
    default: '自定义研究区',
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['close', 'confirm'])

const mapElRef = ref(null)
const drawMode = ref('polygon') // 'polygon' | 'rect'
const searchQuery = ref('')
const loadingMap = ref(false)
const mapError = ref('')
const locating = ref(false)

// 存放当前绘制顶点（统一使用 WGS84 [lng, lat] 存储，渲染到高德时转 GCJ-02）
const verticesWgs84 = ref([])
// 兜底坐标框（无高德底图时也能手动输入边界框）
const boxMinLng = ref('')
const boxMinLat = ref('')
const boxMaxLng = ref('')
const boxMaxLat = ref('')

let amapSdk = null
let amapInstance = null
let polygonOverlay = null
let markerOverlays = []
let locateController = null

const estimatedAreaKm2 = computed(() => {
  const pts = verticesWgs84.value
  if (pts.length < 3) return 0
  const meanLat = pts.reduce((acc, p) => acc + p[1], 0) / pts.length
  const kmPerLat = 111.32
  const kmPerLng = 111.32 * Math.max(0.2, Math.cos((meanLat * Math.PI) / 180))
  let acc = 0
  for (let i = 0; i < pts.length; i += 1) {
    const cur = pts[i]
    const nxt = pts[(i + 1) % pts.length]
    acc += (cur[0] * kmPerLng) * (nxt[1] * kmPerLat) - (nxt[0] * kmPerLng) * (cur[1] * kmPerLat)
  }
  return Math.abs(acc) * 0.5
})

const canConfirm = computed(() => verticesWgs84.value.length >= 3)

function clearOverlays() {
  if (polygonOverlay && amapInstance) {
    amapInstance.remove(polygonOverlay)
    polygonOverlay = null
  }
  if (markerOverlays.length > 0 && amapInstance) {
    amapInstance.remove(markerOverlays)
    markerOverlays = []
  }
}

function redrawOverlays() {
  if (!amapInstance || !amapSdk) return
  clearOverlays()
  const gcjPoints = verticesWgs84.value.map(([wLng, wLat]) => coordtransform.wgs84togcj02(wLng, wLat))

  for (let i = 0; i < gcjPoints.length; i += 1) {
    const marker = new amapSdk.CircleMarker({
      center: gcjPoints[i],
      radius: 5,
      strokeColor: '#ffffff',
      strokeWeight: 2,
      fillColor: '#2563eb',
      fillOpacity: 1,
      zIndex: 120,
    })
    amapInstance.add(marker)
    markerOverlays.push(marker)
  }

  if (gcjPoints.length >= 3) {
    polygonOverlay = new amapSdk.Polygon({
      path: gcjPoints,
      strokeColor: '#2563eb',
      strokeWeight: 2.5,
      fillColor: '#3b82f6',
      fillOpacity: 0.22,
      zIndex: 110,
    })
    amapInstance.add(polygonOverlay)
  }
}

function syncBoxInputsFromVertices() {
  if (verticesWgs84.value.length < 2) return
  const lngs = verticesWgs84.value.map(p => p[0])
  const lats = verticesWgs84.value.map(p => p[1])
  boxMinLng.value = Math.min(...lngs).toFixed(5)
  boxMaxLng.value = Math.max(...lngs).toFixed(5)
  boxMinLat.value = Math.min(...lats).toFixed(5)
  boxMaxLat.value = Math.max(...lats).toFixed(5)
}

function handleMapClick(evt) {
  const lnglat = evt?.lnglat
  if (!lnglat) return
  const [wLng, wLat] = coordtransform.gcj02towgs84(lnglat.getLng(), lnglat.getLat())
  const pt = [Number(wLng.toFixed(6)), Number(wLat.toFixed(6))]

  if (drawMode.value === 'rect') {
    if (verticesWgs84.value.length === 0 || verticesWgs84.value.length >= 4) {
      verticesWgs84.value = [pt]
    } else {
      const first = verticesWgs84.value[0]
      const minLng = Math.min(first[0], pt[0])
      const maxLng = Math.max(first[0], pt[0])
      const minLat = Math.min(first[1], pt[1])
      const maxLat = Math.max(first[1], pt[1])
      verticesWgs84.value = [
        [minLng, minLat],
        [maxLng, minLat],
        [maxLng, maxLat],
        [minLng, maxLat],
      ]
    }
  } else {
    verticesWgs84.value = [...verticesWgs84.value, pt]
  }
  syncBoxInputsFromVertices()
  redrawOverlays()
}

function handleApplyManualBox() {
  const minLng = Number(boxMinLng.value)
  const minLat = Number(boxMinLat.value)
  const maxLng = Number(boxMaxLng.value)
  const maxLat = Number(boxMaxLat.value)
  if (
    !Number.isFinite(minLng) || !Number.isFinite(minLat)
    || !Number.isFinite(maxLng) || !Number.isFinite(maxLat)
    || maxLng <= minLng || maxLat <= minLat
  ) {
    mapError.value = '请输入有效的 WGS84 经纬度范围（东经 > 西经、北纬 > 南纬）'
    return
  }
  mapError.value = ''
  verticesWgs84.value = [
    [Number(minLng.toFixed(6)), Number(minLat.toFixed(6))],
    [Number(maxLng.toFixed(6)), Number(minLat.toFixed(6))],
    [Number(maxLng.toFixed(6)), Number(maxLat.toFixed(6))],
    [Number(minLng.toFixed(6)), Number(maxLat.toFixed(6))],
  ]
  redrawOverlays()
  if (polygonOverlay && amapInstance) {
    amapInstance.setFitView([polygonOverlay], false, [40, 40, 40, 40])
  }
}

function handleUndoVertex() {
  if (verticesWgs84.value.length === 0) return
  verticesWgs84.value = verticesWgs84.value.slice(0, -1)
  redrawOverlays()
}

function handleClearVertices() {
  verticesWgs84.value = []
  redrawOverlays()
}

async function flyToKeyword(keyword) {
  const text = String(keyword || '').trim()
  if (!text) return
  locateController?.abort()
  const controller = new AbortController()
  locateController = controller
  locating.value = true
  try {
    const res = await geocodeRegionQuery(text, { signal: controller.signal })
    if (controller.signal.aborted) return
    if (Array.isArray(res?.center_wgs84) && res.center_wgs84.length >= 2 && amapInstance) {
      const gcj = coordtransform.wgs84togcj02(res.center_wgs84[0], res.center_wgs84[1])
      amapInstance.setZoomAndCenter(res.zoom || 12, gcj, true)
    }
  } catch {
    // 定位失败静默忽略，用户仍可手动拖动地图
  } finally {
    if (locateController === controller) {
      locating.value = false
    }
  }
}

function destroyMap() {
  locateController?.abort()
  locateController = null
  clearOverlays()
  if (amapInstance) {
    amapInstance.off('click', handleMapClick)
    amapInstance.destroy()
    amapInstance = null
  }
}

async function initDrawMap() {
  destroyMap()
  loadingMap.value = true
  mapError.value = ''
  searchQuery.value = props.regionName || ''
  verticesWgs84.value = []

  await nextTick()
  if (!mapElRef.value) {
    loadingMap.value = false
    return
  }

  try {
    amapSdk = await loadAMapSDK()
    amapInstance = new amapSdk.Map(mapElRef.value, {
      zoom: 11,
      center: coordtransform.wgs84togcj02(113.6654, 34.7579),
      viewMode: '2D',
      mapStyle: props.darkTheme ? 'amap://styles/dark' : 'amap://styles/normal',
    })
    amapInstance.on('click', handleMapClick)
    if (props.regionName) {
      void flyToKeyword(props.regionName)
    }
  } catch (err) {
    mapError.value = err?.message || '高德底图加载失败，可使用下方 WGS84 坐标框直接生成边界'
  } finally {
    loadingMap.value = false
  }
}

function handleConfirmBoundary() {
  if (!canConfirm.value) return
  const ring = [...verticesWgs84.value, verticesWgs84.value[0]]
  const geojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          region_id: props.regionId || 'custom_region',
          name: props.regionName || '自定义研究区',
          source: 'user_drawn_wgs84',
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      },
    ],
  }
  emit('confirm', {
    filename: `${props.regionId || 'custom'}_drawn_boundary.geojson`,
    content: JSON.stringify(geojson, null, 2),
  })
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      void initDrawMap()
    } else {
      destroyMap()
    }
  },
  { immediate: true },
)

watch(
  () => props.darkTheme,
  (isDark) => {
    if (amapInstance?.setMapStyle) {
      amapInstance.setMapStyle(isDark ? 'amap://styles/dark' : 'amap://styles/normal')
    }
  },
)

function handleEscClose(event) {
  if (!props.open || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', handleEscClose, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleEscClose, true)
  destroyMap()
})
</script>

<template>
  <Teleport to="body">
    <div v-if="props.open" class="rbd-backdrop" :class="{ 'is-dark': props.darkTheme }" role="presentation" @click.self="emit('close')">
      <section class="rbd-dialog" role="dialog" aria-modal="true" aria-label="地图手绘自定义研究区边界">
        <header class="rbd-head">
          <div>
            <h3>地图手绘 / 框选研究区边界 · {{ props.regionName }}</h3>
            <p class="rbd-sub">
              {{ drawMode === 'polygon' ? '左键依次点击地图添加多边形顶点（至少 3 个点）' : '左键点击矩形对角两个点自动生成标准矩形研究区' }}，确认时自动纠偏为 WGS84。
            </p>
          </div>
          <button type="button" class="rbd-close" aria-label="关闭手绘边界弹窗" @click="emit('close')">×</button>
        </header>

        <div class="rbd-toolbar">
          <div class="rbd-mode-switch">
            <button type="button" class="rbd-btn" :class="{ 'is-active': drawMode === 'polygon' }" @click="drawMode = 'polygon'; handleClearVertices()">多边形手绘</button>
            <button type="button" class="rbd-btn" :class="{ 'is-active': drawMode === 'rect' }" @click="drawMode = 'rect'; handleClearVertices()">两点矩形框选</button>
          </div>

          <form class="rbd-search-form" @submit.prevent="flyToKeyword(searchQuery)">
            <input v-model="searchQuery" type="text" class="rbd-input" placeholder="输入城市/片区快速定位…" />
            <button type="submit" class="rbd-btn" :disabled="locating">{{ locating ? '定位中…' : '定位' }}</button>
          </form>

          <div class="rbd-edit-actions">
            <button type="button" class="rbd-btn" :disabled="verticesWgs84.length === 0" @click="handleUndoVertex">撤销一点</button>
            <button type="button" class="rbd-btn" :disabled="verticesWgs84.length === 0" @click="handleClearVertices">清空</button>
          </div>
        </div>

        <div v-if="mapError" class="rbd-warn">{{ mapError }}</div>

        <div class="rbd-map-wrap">
          <div ref="mapElRef" class="rbd-map-canvas"></div>
          <div v-if="loadingMap" class="rbd-map-loading">正在加载底图…</div>
          <div class="rbd-hud">
            <span>顶点数：<strong>{{ verticesWgs84.length }}</strong></span>
            <span v-if="verticesWgs84.length >= 3">估算面积：<strong>{{ estimatedAreaKm2.toFixed(2) }} km²</strong></span>
          </div>
        </div>

        <div class="rbd-box-fallback">
          <span class="rbd-box-label">坐标框精确微调（WGS84）：</span>
          <input v-model="boxMinLng" type="text" class="rbd-input is-coord" placeholder="西经 minLng" />
          <input v-model="boxMinLat" type="text" class="rbd-input is-coord" placeholder="南纬 minLat" />
          <input v-model="boxMaxLng" type="text" class="rbd-input is-coord" placeholder="东经 maxLng" />
          <input v-model="boxMaxLat" type="text" class="rbd-input is-coord" placeholder="北纬 maxLat" />
          <button type="button" class="rbd-btn" @click="handleApplyManualBox">生成矩形</button>
        </div>

        <footer class="rbd-foot">
          <button type="button" class="rbd-btn" @click="emit('close')">取消</button>
          <button type="button" class="rbd-btn is-primary" :disabled="!canConfirm" @click="handleConfirmBoundary">
            确认并保存为 boundary.geojson
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.rbd-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2200;
  background: rgba(15, 23, 42, 0.5);
  backdrop-filter: blur(5px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.rbd-dialog {
  width: min(920px, calc(100vw - 40px));
  height: min(680px, calc(100vh - 48px));
  background: var(--surface-card, #ffffff);
  color: var(--text-primary, #0f172a);
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  box-shadow: 0 24px 54px rgba(15, 23, 42, 0.25);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.rbd-head {
  padding: 14px 18px 10px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
}
.rbd-head h3 {
  margin: 0;
  font-size: 15px;
}
.rbd-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #64748b);
}
.rbd-close {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: transparent;
  cursor: pointer;
  font-size: 17px;
  color: inherit;
}
.rbd-toolbar {
  padding: 10px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.rbd-mode-switch,
.rbd-search-form,
.rbd-edit-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.rbd-input {
  height: 30px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.16);
  font-size: 12px;
  background: var(--surface-card, #ffffff);
  color: inherit;
}
.rbd-input.is-coord {
  width: 112px;
}
.rbd-btn {
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: rgba(15, 23, 42, 0.04);
  color: inherit;
  font-size: 12px;
  font-weight: 560;
  cursor: pointer;
}
.rbd-btn.is-active {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.35);
  color: #1d4ed8;
}
.rbd-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
.rbd-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.rbd-warn {
  margin: 0 18px 8px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.12);
  color: #b45309;
  font-size: 12px;
}
.rbd-map-wrap {
  position: relative;
  flex: 1;
  min-height: 260px;
  margin: 0 18px;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid rgba(15, 23, 42, 0.12);
}
.rbd-map-canvas {
  width: 100%;
  height: 100%;
}
.rbd-map-loading {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.72);
  font-size: 13px;
}
.rbd-hud {
  position: absolute;
  left: 10px;
  bottom: 10px;
  padding: 5px 10px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.92);
  color: #0f172a;
  font-size: 12px;
  display: flex;
  gap: 12px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.15);
}
.rbd-box-fallback {
  padding: 10px 18px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.rbd-box-label {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
}
.rbd-foot {
  padding: 10px 18px 14px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.rbd-backdrop.is-dark {
  background: rgba(2, 6, 23, 0.72);
}

.rbd-backdrop.is-dark .rbd-dialog {
  background: #111b2e;
  color: #e2e8f0;
  border-color: rgba(148, 163, 184, 0.24);
  box-shadow: 0 28px 64px rgba(0, 0, 0, 0.65);
}

.rbd-backdrop.is-dark .rbd-head,
.rbd-backdrop.is-dark .rbd-foot {
  border-color: rgba(148, 163, 184, 0.16);
}

.rbd-backdrop.is-dark .rbd-sub,
.rbd-backdrop.is-dark .rbd-box-label {
  color: #94a3b8;
}

.rbd-backdrop.is-dark .rbd-input,
.rbd-backdrop.is-dark .rbd-btn,
.rbd-backdrop.is-dark .rbd-close {
  background: #0f172a;
  border-color: rgba(148, 163, 184, 0.26);
  color: #e2e8f0;
}

.rbd-backdrop.is-dark .rbd-btn.is-active {
  background: rgba(37, 99, 235, 0.24);
  border-color: rgba(96, 165, 250, 0.45);
  color: #93c5fd;
}

.rbd-backdrop.is-dark .rbd-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.rbd-backdrop.is-dark .rbd-hud,
.rbd-backdrop.is-dark .rbd-map-loading {
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
}
</style>
