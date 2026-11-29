<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { Map as MapLibreMap, NavigationControl, ScaleControl, setWorkerUrl } from 'maplibre-gl'
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import { fetchLocalCity3DScene } from '../../map/api/mapData.js'

// MapLibre GL v6 将渲染 Worker 拆分为独立 ESM 文件，在 Vite 预构建与生产打包下显式指定其真实静态 URL
setWorkerUrl(maplibreWorkerUrl)
import {
  buildDirectionGuides3DGeoJSON,
  buildLocalRadiusCircleGeoJSON,
  buildProposedStation3DGeoJSON,
} from '../models/site3dPreview.js'
import { STATION_TIER_OPTIONS } from '../models/siteSelection.js'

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
})

const emit = defineEmits(['close', 'select-station-tier'])

const mapContainerRef = ref(null)
const loading = ref(false)
const errorMsg = ref('')
const sceneStats = ref(null)
const symbologyMode = ref('fzone') // 'fzone' | 'height' | 'clay'
const cameraPreset = ref('closeup') // 'closeup' | 'neighborhood' | 'topdown'
const stationHeadingDeg = ref(12)
const inspectedBuilding = ref(null)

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
  { key: 'closeup', label: '近景站棚' },
  { key: 'neighborhood', label: '街区环览' },
  { key: 'topdown', label: '总平俯视' },
]

const TIER_COMPACT_LABELS = {
  micro: '微型便民',
  standard: '标准中型',
  hub: '大型超充',
}

const centerCoords = computed(() => {
  const c = props.candidate?.coordinates || props.localImpact?.anchorCoords
  if (!Array.isArray(c) || c.length < 2) return null
  return [Number(c[0]), Number(c[1])]
})

const stationCode = computed(() => props.candidate?.code || props.localImpact?.anchorCode || 'P1')
const stationName = computed(() => props.candidate?.shortName || props.candidate?.name || '拟建充电站')

function buildBuildingColorExpression(mode) {
  if (mode === 'clay') {
    return [
      'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
      0, '#e2e8f0',
      25, '#f1f5f9',
      60, '#ffffff',
    ]
  }
  if (mode === 'height') {
    return [
      'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
      4, '#cbd5e1',
      14, '#93c5fd',
      28, '#3b82f6',
      50, '#1d4ed8',
      85, '#4f46e5',
    ]
  }
  return [
    'match', ['coalesce', ['get', 'fz'], 'other'],
    'residential', '#93c5fd',
    'commercial', '#fb923c',
    'work_ind', '#818cf8',
    'public_edu', '#2dd4bf',
    'leisure_park', '#4ade80',
    'xcu_preserved', '#38bdf8',
    '#cbd5e1',
  ]
}

function buildAnchorHexGeoJSON() {
  const anchor = props.localImpact?.localGrids?.find(g => g.isAnchor)
  if (!anchor?.ring?.length) return { type: 'FeatureCollection', features: [] }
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

function buildNearbyExistingStationsGeoJSON(center, radiusM) {
  if (!center) return { type: 'FeatureCollection', features: [] }
  const features = []
  for (const st of props.stations || []) {
    if (!st || st.insideBoundary === false) continue
    const coords = Array.isArray(st.coordinates)
      ? st.coordinates
      : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
    if (!coords) continue
    const dist = Math.hypot((coords[0] - center[0]) * 92200, (coords[1] - center[1]) * 111200)
    if (dist > radiusM + 100) continue
    features.push({
      type: 'Feature',
      properties: {
        id: st.id,
        name: st.name || '既有充电站',
        unavailable: st.statusKey === 'unavailable' || st.publicAccess === false,
      },
      geometry: { type: 'Point', coordinates: coords },
    })
  }
  return { type: 'FeatureCollection', features }
}

function buildMapStyle(scene, center) {
  const proposed3d = buildProposedStation3DGeoJSON({
    coordinates: center,
    stationConfig: props.stationConfig,
    headingDeg: stationHeadingDeg.value,
    stationLabel: stationCode.value,
  })
  const radiusCircle = buildLocalRadiusCircleGeoJSON(center, scene.radiusM || props.radiusM)
  const anchorHex = buildAnchorHexGeoJSON()
  const guides = buildDirectionGuides3DGeoJSON(props.localImpact)
  const existingStations = buildNearbyExistingStationsGeoJSON(center, scene.radiusM || props.radiusM)

  return {
    version: 8,
    light: {
      anchor: 'viewport',
      color: '#ffffff',
      intensity: 0.42,
      position: [1.3, 210, 38],
    },
    sources: {
      landuse: { type: 'geojson', data: scene.landuse },
      water: { type: 'geojson', data: scene.water },
      roads: { type: 'geojson', data: scene.roads },
      buildings: { type: 'geojson', data: scene.buildings },
      landmarks: { type: 'geojson', data: scene.landmarks },
      radiusCircle: { type: 'geojson', data: radiusCircle },
      anchorHex: { type: 'geojson', data: anchorHex },
      directionLines: { type: 'geojson', data: guides.lines },
      existingStations: { type: 'geojson', data: existingStations },
      proposedStation: { type: 'geojson', data: proposed3d },
    },
    layers: [
      {
        id: 'bg-canvas',
        type: 'background',
        paint: { 'background-color': '#eef2f7' },
      },
      {
        id: 'landuse-fill',
        type: 'fill',
        source: 'landuse',
        paint: {
          'fill-color': [
            'match', ['get', 'kind'],
            'green', '#dcfce7',
            'water', '#bae6fd',
            '#f8fafc',
          ],
          'fill-opacity': 0.85,
        },
      },
      {
        id: 'water-line',
        type: 'line',
        source: 'water',
        paint: {
          'line-color': '#7dd3fc',
          'line-width': ['interpolate', ['linear'], ['zoom'], 13, 3, 17, 14],
          'line-opacity': 0.85,
        },
      },
      {
        id: 'roads-casing',
        type: 'line',
        source: 'roads',
        paint: {
          'line-color': '#cbd5e1',
          'line-width': [
            'match', ['get', 'cls'],
            'primary', 6,
            'secondary', 4.5,
            'tertiary', 3.4,
            2.2,
          ],
        },
      },
      {
        id: 'roads-inner',
        type: 'line',
        source: 'roads',
        paint: {
          'line-color': '#ffffff',
          'line-width': [
            'match', ['get', 'cls'],
            'primary', 4.2,
            'secondary', 3.0,
            'tertiary', 2.2,
            1.3,
          ],
        },
      },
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
      {
        id: 'buildings-3d',
        type: 'fill-extrusion',
        source: 'buildings',
        paint: {
          'fill-extrusion-color': buildBuildingColorExpression(symbologyMode.value),
          'fill-extrusion-height': ['coalesce', ['get', 'h'], 10],
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.9,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      {
        id: 'landmarks-3d',
        type: 'fill-extrusion',
        source: 'landmarks',
        paint: {
          'fill-extrusion-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 20],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
          'fill-extrusion-opacity': 0.96,
          'fill-extrusion-vertical-gradient': true,
        },
      },
      {
        id: 'existing-stations-dots',
        type: 'circle',
        source: 'existingStations',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 4, 17, 6.5],
          'circle-color': ['case', ['get', 'unavailable'], '#ef4444', '#0ea5e9'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.8,
        },
      },
      {
        id: 'proposed-station-3d',
        type: 'fill-extrusion',
        source: 'proposedStation',
        paint: {
          'fill-extrusion-color': ['coalesce', ['get', 'color'], '#2563eb'],
          'fill-extrusion-height': ['coalesce', ['get', 'height'], 4.5],
          'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
          'fill-extrusion-opacity': 0.98,
          'fill-extrusion-vertical-gradient': true,
        },
      },
    ],
  }
}

function applyCameraPreset(presetKey, immediate = false) {
  cameraPreset.value = presetKey
  if (!map || !centerCoords.value) return
  const target = {
    closeup: { zoom: 17.2, pitch: 58, bearing: -24 },
    neighborhood: { zoom: 15.6, pitch: 52, bearing: -16 },
    topdown: { zoom: 16.0, pitch: 0, bearing: 0 },
  }[presetKey] || { zoom: 17.2, pitch: 58, bearing: -24 }

  if (immediate) {
    map.jumpTo({ center: centerCoords.value, ...target })
  } else {
    map.easeTo({ center: centerCoords.value, ...target, duration: 520 })
  }
}

function updateProposedStationSource() {
  if (!map || !centerCoords.value) return
  const source = map.getSource('proposedStation')
  if (!source) return
  source.setData(buildProposedStation3DGeoJSON({
    coordinates: centerCoords.value,
    stationConfig: props.stationConfig,
    headingDeg: stationHeadingDeg.value,
    stationLabel: stationCode.value,
  }))
}

function updateSymbology(mode) {
  symbologyMode.value = mode
  if (!map || !map.getLayer('buildings-3d')) return
  map.setPaintProperty('buildings-3d', 'fill-extrusion-color', buildBuildingColorExpression(mode))
}

function disposeMap() {
  fetchController?.abort()
  fetchController = null
  if (map) {
    map.remove()
    map = null
  }
}

async function initLocal3DScene() {
  if (!props.open || !centerCoords.value) return
  disposeMap()
  inspectedBuilding.value = null
  errorMsg.value = ''
  loading.value = true

  const seq = ++fetchSeq
  const controller = new AbortController()
  fetchController = controller
  const center = centerCoords.value

  try {
    const scene = await fetchLocalCity3DScene({
      lng: center[0],
      lat: center[1],
      radiusM: props.radiusM,
      signal: controller.signal,
    })
    if (seq !== fetchSeq || !props.open) return
    sceneStats.value = scene.stats

    await nextTick()
    if (seq !== fetchSeq || !props.open || !mapContainerRef.value) return

    map = new MapLibreMap({
      container: mapContainerRef.value,
      style: buildMapStyle(scene, center),
      center,
      zoom: 17.2,
      pitch: 58,
      bearing: -24,
      maxPitch: 76,
      minZoom: 13.8,
      maxZoom: 19.2,
      antialias: true,
      attributionControl: false,
    })

    map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right')
    map.addControl(new ScaleControl({ maxWidth: 100, unit: 'metric' }), 'bottom-left')

    map.on('click', 'buildings-3d', event => {
      const feat = event.features?.[0]
      if (!feat) return
      const p = feat.properties || {}
      const distM = Math.round(
        Math.hypot((event.lngLat.lng - center[0]) * 92200, (event.lngLat.lat - center[1]) * 111200),
      )
      inspectedBuilding.value = {
        name: p.n || p.cl || '实测建筑',
        heightM: typeof p.h === 'number' ? Number(p.h).toFixed(1) : '—',
        floors: p.f || '—',
        areaM2: typeof p.a === 'number' ? Math.round(p.a) : null,
        fzoneLabel: FZONE_LABEL_MAP[p.fz] || '综合建筑',
        distM,
      }
    })

    map.on('click', 'landmarks-3d', event => {
      const feat = event.features?.[0]
      if (!feat) return
      const p = feat.properties || {}
      const distM = Math.round(
        Math.hypot((event.lngLat.lng - center[0]) * 92200, (event.lngLat.lat - center[1]) * 111200),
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
        if (map) map.getCanvas().style.cursor = 'pointer'
      })
      map.on('mouseleave', layerId, () => {
        if (map) map.getCanvas().style.cursor = ''
      })
    }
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
    emit('close')
  }
}

watch(
  () => [props.open, centerCoords.value?.[0], centerCoords.value?.[1], props.radiusM],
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

watch(
  () => [props.stationConfig?.tier, props.stationConfig?.gunCount, props.stationConfig?.gunPowerKw, stationHeadingDeg.value],
  () => {
    updateProposedStationSource()
  },
)

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  disposeMap()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="local-3d-backdrop"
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

            <div class="seg-group" role="tablist" aria-label="3D 踏勘视角预设">
              <button
                v-for="cam in CAMERA_OPTIONS"
                :key="cam.key"
                type="button"
                role="tab"
                class="seg-btn"
                :class="{ 'is-active': cameraPreset === cam.key }"
                :aria-selected="cameraPreset === cam.key"
                @click="applyCameraPreset(cam.key)"
              >
                {{ cam.label }}
              </button>
            </div>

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

        <!-- 3D 实景主画布 + 悬浮工具卡 -->
        <div class="stage-wrap">
          <div ref="mapContainerRef" class="stage-canvas"></div>

          <!-- 左上悬浮：拟建站规格与朝向实时调节 -->
          <div class="floating-config-card">
            <div class="fc-head">
              <span class="fc-title">拟建充电站 3D 模型</span>
              <span class="fc-spec">{{ props.stationConfig?.gunCount ?? 10 }} 枪 × {{ props.stationConfig?.gunPowerKw ?? 120 }} kW</span>
            </div>

            <div class="tier-pills" role="group" aria-label="切换拟建站型规模">
              <button
                v-for="tier in STATION_TIER_OPTIONS"
                :key="tier.key"
                type="button"
                class="tier-btn"
                :class="{ 'is-active': props.stationConfig?.tier === tier.key }"
                @click="emit('select-station-tier', tier.key)"
              >
                {{ TIER_COMPACT_LABELS[tier.key] || tier.shortLabel || tier.label }}
              </button>
            </div>

            <label class="heading-row">
              <span>站棚朝向</span>
              <input
                v-model.number="stationHeadingDeg"
                type="range"
                min="-90"
                max="90"
                step="5"
                aria-label="旋转拟建充电站雨棚朝向"
              />
              <strong>{{ stationHeadingDeg }}°</strong>
            </label>

            <p v-if="props.localImpact?.summary" class="fc-hint">
              主减压方向：<strong>{{ props.localImpact.summary.primaryDirectionText }}</strong>
              · 所在格减压 <strong>-{{ props.localImpact.summary.anchorReliefPct.toFixed(0) }}%</strong>
            </p>
          </div>

          <!-- 左下悬浮：点击任意 3D 建筑后的实名信息卡 -->
          <div v-if="inspectedBuilding" class="building-inspect-card">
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

          <!-- 右下悬浮：1km 实测建筑环境统计卡 -->
          <div v-if="sceneStats" class="stats-float-card">
            <div class="st-grid">
              <div class="st-cell">
                <span class="st-k">实测建筑</span>
                <strong class="st-v">{{ sceneStats.buildingCount }} 栋</strong>
              </div>
              <div class="st-cell">
                <span class="st-k">均高 / 最高</span>
                <strong class="st-v">{{ sceneStats.avgHeightM }} / {{ sceneStats.maxHeightM }}m</strong>
              </div>
              <div class="st-cell">
                <span class="st-k">建筑密度</span>
                <strong class="st-v">{{ sceneStats.buildingDensityPct }}%</strong>
              </div>
            </div>
            <p class="st-sub">
              实名建筑 {{ sceneStats.namedBuildingCount }} 栋
              <template v-if="sceneStats.tallestName"> · 最高：{{ sceneStats.tallestName }}</template>
              <template v-if="sceneStats.landmarkCount > 0"> · 含 {{ sceneStats.landmarkCount }} 处分层地标</template>
            </p>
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

        <footer class="modal-foot">
          <span>数据源：08_魏都区3D城市建模（37,071 栋 WGS84 实测建筑 + 14 处分层精模）· 右键拖动可自由旋转/倾斜视角，点击建筑查楼名与楼高</span>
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

.stage-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  background: #eef2f7;
}

.stage-canvas {
  width: 100%;
  height: 100%;
}

.floating-config-card {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 6;
  width: 268px;
  padding: 11px 12px;
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(252, 253, 255, 0.82);
  backdrop-filter: blur(18px) saturate(165%);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.fc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.fc-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
}

.fc-spec {
  font-size: 10.5px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.tier-pills {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.tier-btn {
  height: 25px;
  padding: 0 4px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: rgba(255, 255, 255, 0.72);
  font-size: 10.5px;
  font-weight: 500;
  color: #475569;
  white-space: nowrap;
  cursor: pointer;
}

.tier-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.heading-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  color: #475569;
}

.heading-row input {
  flex: 1;
  margin: 0;
  accent-color: #2563eb;
  cursor: pointer;
}

.heading-row strong {
  min-width: 30px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: #0f172a;
}

.fc-hint {
  margin: 0;
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  font-size: 10px;
  color: #475569;
}

.fc-hint strong {
  color: #047857;
}

.building-inspect-card {
  position: absolute;
  left: 14px;
  bottom: 46px;
  z-index: 6;
  max-width: 320px;
  padding: 9px 11px;
  border-radius: 11px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(14px);
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 4px;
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

.stats-float-card {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 6;
  width: 288px;
  padding: 10px 12px;
  border-radius: 13px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(252, 253, 255, 0.84);
  backdrop-filter: blur(18px) saturate(165%);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.1);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.st-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.st-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.st-k {
  font-size: 9.5px;
  color: #64748b;
}

.st-v {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.st-sub {
  margin: 0;
  padding-top: 5px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  font-size: 9.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
</style>
