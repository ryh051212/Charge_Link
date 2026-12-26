<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  extractCurtainReachableStationLinks,
  resolveCurtainSupplyFill,
} from '../models/gridDemand.js'

// 方案 2A：2D 需求分析「需求强度 ← 双变量卷帘 → E2SFCA Sat_i / Gap_i」同六边形反差对照层：
// - 左侧透出高德 2D 需求六边形地图；右侧仅更新 CSS clip-path: inset(0 0 0 X%) 合成层裁切同六边形 E2SFCA 保障/缺口层；
// - 点选任意网格时，基于 E2SFCA reachableStations 绘制格心到 10 分钟实际可达站的 OD 期望连线（标注车程与负荷）；
// - 彻底移除固定紫框泰森与仅查格内站的误导逻辑；不再自动触发 /api/service-voronoi；可选参考泰森边线默认关闭；
// - 叠加层默认 pointer-events: none，不阻断底层地图缩放、平移与网格点选。

const props = defineProps({
  active: { type: Boolean, default: false },
  projectPoint: { type: Function, required: true },
  viewportTick: { type: Number, default: 0 },
  stageWidth: { type: Number, default: 1200 },
  stageHeight: { type: Number, default: 720 },
  hexGridGeojson: { type: Object, default: null },
  twoStepAccess: { type: Object, default: null },
  stationsList: { type: Array, default: () => [] },
  voronoiPayload: { type: Object, default: null },
  selectedGrid: { type: Object, default: null },
  gridDetail: { type: Object, default: null },
  gapSummary: { type: Object, default: null },
  activeGapTier: { type: String, default: '' },
  allPeriodMeta: { type: Object, default: null },
  darkTheme: { type: Boolean, default: false },
})

const emit = defineEmits(['exit'])

const rootRef = ref(null)
const curtainPct = ref(50)
const isDragging = ref(false)
const rightMetric = ref('sat') // 'sat'（保障率 Sat_i） | 'gap'（缺口量 Gap_i）
const showRefVoronoi = ref(false) // 可选参考泰森边线，默认关闭

function clampPct(value) {
  return Math.max(6, Math.min(94, value))
}

function updatePctFromClientX(clientX) {
  const el = rootRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return
  curtainPct.value = clampPct(((clientX - rect.left) / rect.width) * 100)
}

function handleKnobPointerDown(event) {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  handleWindowPointerUp()
  isDragging.value = true
  updatePctFromClientX(event.clientX)
  window.addEventListener('pointermove', handleWindowPointerMove)
  window.addEventListener('pointerup', handleWindowPointerUp)
  window.addEventListener('pointercancel', handleWindowPointerUp)
  window.addEventListener('blur', handleWindowPointerUp)
}

function handleWindowPointerMove(event) {
  if (!isDragging.value) return
  updatePctFromClientX(event.clientX)
}

function handleWindowPointerUp() {
  isDragging.value = false
  if (typeof window === 'undefined') return
  window.removeEventListener('pointermove', handleWindowPointerMove)
  window.removeEventListener('pointerup', handleWindowPointerUp)
  window.removeEventListener('pointercancel', handleWindowPointerUp)
  window.removeEventListener('blur', handleWindowPointerUp)
}

function handleSliderKeydown(event) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    curtainPct.value = clampPct(curtainPct.value - 4)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    curtainPct.value = clampPct(curtainPct.value + 4)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    emit('exit')
  }
}

watch(() => props.active, (on) => {
  if (!on) {
    handleWindowPointerUp()
  } else {
    curtainPct.value = 50
  }
})

onBeforeUnmount(() => {
  handleWindowPointerUp()
})

function safeProject(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return null
  return props.projectPoint(coords)
}

function ringToSvgPath(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return ''
  const pts = []
  for (const coord of ring) {
    const pt = safeProject(coord)
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return ''
    pts.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
  }
  return `M${pts.join(' L')} Z`
}

function geometryToSvgPath(geometry) {
  if (!geometry) return ''
  const parts = []
  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) {
    for (const ring of geometry.coordinates) {
      const seg = ringToSvgPath(ring)
      if (seg) parts.push(seg)
    }
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    for (const polygon of geometry.coordinates) {
      if (!Array.isArray(polygon)) continue
      for (const ring of polygon) {
        const seg = ringToSvgPath(ring)
        if (seg) parts.push(seg)
      }
    }
  }
  return parts.join(' ')
}

const selectedGridId = computed(() => String(props.selectedGrid?.gridId || props.gridDetail?.gridId || ''))

const selectedGridBalance = computed(() => {
  if (!selectedGridId.value) return null
  return props.gapSummary?.byGridId?.get(selectedGridId.value) || null
})

const selectedReachableBundle = computed(() => extractCurtainReachableStationLinks({
  gridId: selectedGridId.value,
  twoStepAccess: props.twoStepAccess,
  stationsList: props.stationsList,
}))

const hasMatrixReady = computed(() => Boolean(
  props.twoStepAccess?.gridById instanceof Map && props.twoStepAccess.gridById.size > 0,
))

// 右半屏：按实时地图视口投影同六边形网格（H3 风格），彻底消除 MAUP
const projectedHexes = computed(() => {
  void props.viewportTick
  if (!props.active) return []
  const features = Array.isArray(props.hexGridGeojson?.features) ? props.hexGridGeojson.features : []
  if (!features.length) return []

  const accessMap = props.twoStepAccess?.gridById instanceof Map ? props.twoStepAccess.gridById : null
  const balanceMap = props.gapSummary?.byGridId instanceof Map ? props.gapSummary.byGridId : null
  const selId = selectedGridId.value
  const list = []

  for (let idx = 0; idx < features.length; idx += 1) {
    const feat = features[idx]
    const gid = String(feat?.properties?.gridId || '')
    const path = geometryToSvgPath(feat?.geometry)
    if (!gid || !path) continue
    const isSelected = Boolean(selId && selId === gid)
    const style = resolveCurtainSupplyFill({
      twoStepEntry: accessMap ? accessMap.get(gid) || null : null,
      balance: balanceMap ? balanceMap.get(gid) || null : null,
      metric: rightMetric.value,
      activeGapTier: props.activeGapTier,
      darkTheme: props.darkTheme,
      isSelected,
    })
    list.push({
      gridId: gid,
      path,
      isSelected,
      ...style,
    })
  }
  return list
})

// 选中格 OD 期望连线：格心 → 10 分钟实际可达站
const projectedOdOverlay = computed(() => {
  void props.viewportTick
  if (!props.active || !selectedGridId.value) return null
  const bundle = selectedReachableBundle.value
  if (!bundle.hasMatrix || bundle.isMissing || !bundle.links.length) return null

  const feat = props.hexGridGeojson?.features?.find(f => String(f?.properties?.gridId || '') === selectedGridId.value)
  const centerLng = Number(props.selectedGrid?.centerLng ?? feat?.properties?.centerLng)
  const centerLat = Number(props.selectedGrid?.centerLat ?? feat?.properties?.centerLat)
  if (!Number.isFinite(centerLng) || !Number.isFinite(centerLat)) return null
  const origin = safeProject([centerLng, centerLat])
  if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null

  const lines = []
  for (const link of bundle.links.slice(0, 12)) {
    const dest = safeProject([link.lng, link.lat])
    if (!dest || !Number.isFinite(dest.x) || !Number.isFinite(dest.y)) continue
    const minText = link.travelMinutes != null ? `${link.travelMinutes.toFixed(1)}分` : '—'
    const loadText = link.loadPct != null ? ` · ${Math.round(link.loadPct)}%` : ''
    lines.push({
      id: link.stationId,
      name: link.name,
      x1: origin.x,
      y1: origin.y,
      x2: dest.x,
      y2: dest.y,
      midX: (origin.x + dest.x) / 2,
      midY: (origin.y + dest.y) / 2,
      label: `${minText}${loadText}`,
    })
  }
  return { origin, lines }
})

// 可选：已有缓存时的淡虚线参考泰森边线（默认关闭，不主动发请求）
const projectedRefVoronoi = computed(() => {
  void props.viewportTick
  if (!props.active || !showRefVoronoi.value) return []
  const features = Array.isArray(props.voronoiPayload?.voronoi?.features)
    ? props.voronoiPayload.voronoi.features
    : []
  const out = []
  for (let i = 0; i < features.length; i += 1) {
    const path = geometryToSvgPath(features[i]?.geometry)
    if (path) out.push({ key: `rv-${i}`, path })
  }
  return out
})

const rightClipStyle = computed(() => ({
  clipPath: `inset(0 0 0 ${curtainPct.value.toFixed(2)}%)`,
}))

const leftBadgeSummary = computed(() => {
  const lockPrefix = props.allPeriodMeta?.statusLabel ? `[${props.allPeriodMeta.statusLabel}] ` : ''
  if (selectedGridId.value) {
    const bal = selectedGridBalance.value
    const demandVal = selectedReachableBundle.value?.entry?.demandVehicles ?? bal?.demandVehicles
    const demandText = typeof demandVal === 'number' ? `${demandVal.toFixed(1)} 辆/时段` : '需求待核'
    return `${lockPrefix}${selectedGridId.value} · ${demandText}`
  }
  if (props.activeGapTier && props.gapSummary?.ready) {
    const tier = props.gapSummary.tiers.find(t => t.id === props.activeGapTier)
    if (tier) return `${lockPrefix}${tier.label} ${tier.count} 格`
  }
  return `${lockPrefix}全区需求强度六边形`
})

const rightBadgeSummary = computed(() => {
  if (!hasMatrixReady.value) {
    return '待加载 10 分钟路网矩阵 · 暂不伪造盲区'
  }
  if (!selectedGridId.value) {
    const metricLabel = rightMetric.value === 'gap' ? '缺口量 Gap_i' : '保障率 Sat_i'
    return `同网格 E2SFCA ${metricLabel} · 点选网格叠加 OD 连线`
  }
  const bundle = selectedReachableBundle.value
  if (bundle.isMissing) {
    return `${selectedGridId.value} · G0 数据待核（null ≠ 0）`
  }
  const satPct = bundle.entry?.satisfaction != null ? `${(bundle.entry.satisfaction * 100).toFixed(1)}%` : '—'
  const gapText = bundle.entry?.gapVehicles != null ? `${bundle.entry.gapVehicles.toFixed(1)} 辆` : '—'
  if (bundle.isBlind) {
    return `${bundle.entry.gClass} · 10 分钟内无可达在服站（真盲区 · 缺口 ${gapText}）`
  }
  return `${bundle.entry.gClass} · 保障率 ${satPct} · 缺口 ${gapText} · ${bundle.links.length} 座可达站`
})
</script>

<template>
  <div
    v-if="props.active"
    ref="rootRef"
    class="demand-curtain-root"
    :class="{ 'is-dark': props.darkTheme, 'is-dragging': isDragging }"
    aria-label="需求强度与 E2SFCA 同网格双变量供需反差卷帘"
  >
    <!-- 右半屏：同六边形网格 E2SFCA Sat_i / Gap_i + 选中格 OD 期望连线 -->
    <div class="demand-curtain-right-clip" :style="rightClipStyle">
      <div class="demand-curtain-right-tint" aria-hidden="true"></div>
      <svg
        v-if="projectedHexes.length > 0"
        class="demand-curtain-svg"
        :viewBox="`0 0 ${props.stageWidth} ${props.stageHeight}`"
        preserveAspectRatio="none"
      >
        <g class="curtain-hex-layer">
          <path
            v-for="hex in projectedHexes"
            :key="hex.gridId"
            :d="hex.path"
            :fill="hex.fill"
            :fill-opacity="hex.opacity"
            :stroke="hex.stroke"
            :stroke-width="hex.isSelected ? 2.4 : 1"
            :stroke-dasharray="hex.strokeDasharray || undefined"
            class="curtain-hex-cell"
          />
        </g>

        <!-- 可选：淡虚线参考泰森边线（默认关闭，不主动发请求） -->
        <g v-if="projectedRefVoronoi.length > 0" class="curtain-ref-voronoi">
          <path
            v-for="rv in projectedRefVoronoi"
            :key="rv.key"
            :d="rv.path"
            fill="none"
            class="curtain-ref-voronoi-line"
          />
        </g>

        <!-- 选中格 10 分钟实际可达站 OD 期望连线 -->
        <g v-if="projectedOdOverlay" class="curtain-od-layer">
          <line
            v-for="ln in projectedOdOverlay.lines"
            :key="`od-line-${ln.id}`"
            :x1="ln.x1"
            :y1="ln.y1"
            :x2="ln.x2"
            :y2="ln.y2"
            class="curtain-od-line"
          />
          <circle
            :cx="projectedOdOverlay.origin.x"
            :cy="projectedOdOverlay.origin.y"
            r="6"
            class="curtain-od-origin"
          />
          <g v-for="ln in projectedOdOverlay.lines" :key="`od-st-${ln.id}`">
            <circle :cx="ln.x2" :cy="ln.y2" r="7.5" class="curtain-od-halo" />
            <circle :cx="ln.x2" :cy="ln.y2" r="4" class="curtain-od-station" />
            <text
              :x="ln.midX"
              :y="ln.midY - 4"
              text-anchor="middle"
              class="curtain-od-label"
            >
              {{ ln.label }}
            </text>
          </g>
        </g>
      </svg>
    </div>

    <!-- 可拖拽分割线与手柄 -->
    <div
      class="demand-curtain-divider"
      :style="{ left: `${curtainPct}%` }"
      role="slider"
      tabindex="0"
      aria-label="左右拖动对照左侧需求强度与右侧 E2SFCA 供需保障"
      :aria-valuenow="Math.round(curtainPct)"
      aria-valuemin="6"
      aria-valuemax="94"
      @pointerdown="handleKnobPointerDown"
      @keydown="handleSliderKeydown"
    >
      <div class="demand-curtain-knob" title="左右拖动对照左侧需求强度与右侧 E2SFCA 保障率/缺口">⇄</div>
    </div>

    <!-- 顶部居中轻量控制胶囊 -->
    <div class="demand-curtain-toolbar" role="toolbar" aria-label="双变量供需卷帘快捷控制">
      <span class="dct-side-tag is-left">
        <i class="dct-dot is-demand" aria-hidden="true"></i>
        <span>{{ leftBadgeSummary }}</span>
      </span>
      <span class="dct-sep" aria-hidden="true"></span>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct >= 86 }" @click="curtainPct = 90">需求</button>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct > 42 && curtainPct < 58 }" @click="curtainPct = 50">50%</button>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct <= 14 }" @click="curtainPct = 10">保障</button>
      <span class="dct-sep" aria-hidden="true"></span>
      <button type="button" class="dct-btn" :class="{ 'is-active': rightMetric === 'sat' }" @click="rightMetric = 'sat'">保障率</button>
      <button type="button" class="dct-btn" :class="{ 'is-active': rightMetric === 'gap' }" @click="rightMetric = 'gap'">缺口量</button>
      <label
        v-if="props.voronoiPayload?.voronoi?.features?.length"
        class="dct-check"
        title="叠加已缓存的淡虚线参考边界（不额外拉取接口）"
      >
        <input v-model="showRefVoronoi" type="checkbox" />
        <span>参考边线</span>
      </label>
      <span class="dct-sep" aria-hidden="true"></span>
      <span class="dct-side-tag is-right" :title="rightBadgeSummary">
        <i class="dct-dot is-supply" aria-hidden="true"></i>
        <span>{{ rightBadgeSummary }}</span>
      </span>
      <button type="button" class="dct-btn is-exit" @click="emit('exit')">退出卷帘 ✕</button>
    </div>
  </div>
</template>

<style scoped>
.demand-curtain-root {
  position: absolute;
  inset: 0;
  z-index: 15;
  pointer-events: none;
  overflow: hidden;
  user-select: none;
}

.demand-curtain-right-clip {
  position: absolute;
  inset: 0;
  pointer-events: none;
  will-change: clip-path;
}

.demand-curtain-right-tint {
  position: absolute;
  inset: 0;
  background: rgba(15, 23, 42, 0.05);
}

.demand-curtain-root.is-dark .demand-curtain-right-tint {
  background: rgba(2, 6, 23, 0.16);
}

.demand-curtain-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.curtain-ref-voronoi-line {
  stroke: rgba(100, 116, 139, 0.32);
  stroke-width: 1;
  stroke-dasharray: 4 4;
}

.curtain-od-line {
  stroke: #0284c7;
  stroke-width: 1.8;
  stroke-dasharray: 5 3;
  stroke-linecap: round;
  opacity: 0.92;
}

.demand-curtain-root.is-dark .curtain-od-line {
  stroke: #38bdf8;
}

.curtain-od-origin {
  fill: #0f172a;
  stroke: #ffffff;
  stroke-width: 2;
}

.curtain-od-halo {
  fill: rgba(2, 132, 199, 0.22);
  stroke: #0284c7;
  stroke-width: 1.2;
}

.curtain-od-station {
  fill: #0284c7;
  stroke: #ffffff;
  stroke-width: 1.5;
}

.curtain-od-label {
  font-size: 10.5px;
  font-weight: 700;
  fill: #0f172a;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 3px;
  stroke-linejoin: round;
}

.demand-curtain-root.is-dark .curtain-od-label {
  fill: #f8fafc;
  stroke: rgba(15, 23, 42, 0.9);
}

.demand-curtain-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  transform: translateX(-1px);
  background: rgba(15, 23, 42, 0.72);
  pointer-events: auto;
  cursor: ew-resize;
  z-index: 20;
}

.demand-curtain-root.is-dark .demand-curtain-divider {
  background: rgba(248, 250, 252, 0.75);
}

.demand-curtain-knob {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: #ffffff;
  color: #0f172a;
  border: 1.5px solid rgba(15, 23, 42, 0.25);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.22);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 700;
}

.demand-curtain-root.is-dark .demand-curtain-knob {
  background: #1e293b;
  color: #f8fafc;
  border-color: rgba(248, 250, 252, 0.28);
}

.demand-curtain-toolbar {
  position: absolute;
  top: 72px;
  left: 50%;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(14px);
  border: 1px solid rgba(15, 23, 42, 0.1);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.14);
  color: #0f172a;
  font-size: 11.5px;
  pointer-events: auto;
  z-index: 22;
  max-width: calc(100vw - 48px);
}

.demand-curtain-root.is-dark .demand-curtain-toolbar {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.24);
  color: #f1f5f9;
}

.dct-side-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dct-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
}

.dct-dot.is-demand {
  background: #ef4444;
}

.dct-dot.is-supply {
  background: #10b981;
}

.dct-sep {
  width: 1px;
  height: 14px;
  background: rgba(148, 163, 184, 0.35);
}

.dct-btn {
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
}

.dct-btn.is-active {
  background: #2563eb;
  color: #ffffff;
}

.dct-btn.is-exit {
  border-color: rgba(148, 163, 184, 0.38);
}

.dct-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .demand-curtain-right-clip {
    will-change: auto;
  }
}
</style>
