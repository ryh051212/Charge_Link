<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'

// 2D 需求分析「需求热力 ← 卷帘 → S07 10 分钟路网泰森」地理投影对照层：
// - 左侧透出高德 2D 需求六边形地图；右侧仅更新 CSS clip-path: inset(0 0 0 X%) 合成层裁剪 S07 泰森多边形；
// - 双层绘制 S07 泰森：① 当前选格内站点独占块（实线高亮）；② 周边邻站泰森边界（极淡虚线参考）；
// - 未选格时展示全区站点 S07 泰森淡轮廓；格内 0 站诚实标注「格内 0 站 · 无格内泰森范围」；
// - 叠加层默认 pointer-events: none，不阻断底层地图缩放、平移与网格点选。

const props = defineProps({
  active: { type: Boolean, default: false },
  projectPoint: { type: Function, required: true },
  viewportTick: { type: Number, default: 0 },
  stageWidth: { type: Number, default: 1200 },
  stageHeight: { type: Number, default: 720 },
  voronoiPayload: { type: Object, default: null },
  selectedGrid: { type: Object, default: null },
  gridDetail: { type: Object, default: null },
  gapSummary: { type: Object, default: null },
  activeGapTier: { type: String, default: '' },
  darkTheme: { type: Boolean, default: false },
})

const emit = defineEmits(['exit'])

const rootRef = ref(null)
const curtainPct = ref(50)
const isDragging = ref(false)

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

const inGridStations = computed(() => (
  Array.isArray(props.gridDetail?.stations) ? props.gridDetail.stations : []
))

const inGridStationIdSet = computed(() => (
  new Set(inGridStations.value.map(st => String(st?.id ?? st?.stationId ?? '')).filter(Boolean))
))

// 按实时地图视口投影 S07 10 分钟路网泰森多边形，拆分为「当前格内独占块」与「周边邻站边界」
const projectedVoronoi = computed(() => {
  void props.viewportTick
  if (!props.active) return null

  const features = Array.isArray(props.voronoiPayload?.voronoi?.features)
    ? props.voronoiPayload.voronoi.features
    : []
  const hasSelectedGrid = Boolean(selectedGridId.value)
  const idSet = inGridStationIdSet.value

  const exclusivePolys = []
  const neighborPolys = []
  let exclusiveAreaSum = 0
  let hasExclusiveArea = false

  for (let idx = 0; idx < features.length; idx += 1) {
    const feat = features[idx]
    const path = geometryToSvgPath(feat?.geometry)
    if (!path) continue
    const p = feat?.properties || {}
    const sid = String(p.stationId ?? p.id ?? idx)
    const areaVal = Number(p.areaKm2 ?? p.area_km2)
    const isExclusive = hasSelectedGrid && idSet.has(sid)
    const entry = {
      key: `${sid}-${idx}`,
      stationId: sid,
      stationName: p.stationName || p.name || '',
      path,
      areaKm2: Number.isFinite(areaVal) && areaVal >= 0 ? areaVal : null,
    }
    if (isExclusive) {
      exclusivePolys.push(entry)
      if (entry.areaKm2 != null) {
        exclusiveAreaSum += entry.areaKm2
        hasExclusiveArea = true
      }
    } else {
      neighborPolys.push(entry)
    }
  }

  const stationMarkers = []
  if (hasSelectedGrid) {
    for (const st of inGridStations.value) {
      const lng = Number(st?.lng ?? st?.coordinates?.[0])
      const lat = Number(st?.lat ?? st?.coordinates?.[1])
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
      const pt = safeProject([lng, lat])
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue
      stationMarkers.push({
        id: String(st.id || st.name || stationMarkers.length),
        name: st.name || '格内充电站',
        x: pt.x,
        y: pt.y,
      })
    }
  }

  return {
    loaded: features.length > 0,
    hasSelectedGrid,
    exclusivePolys,
    neighborPolys,
    stationMarkers,
    exclusiveAreaKm2: hasExclusiveArea ? Number(exclusiveAreaSum.toFixed(2)) : null,
  }
})

// 仅更新 CSS clip-path（走 GPU 合成层，拖拽零重排）
const rightClipStyle = computed(() => ({
  clipPath: `inset(0 0 0 ${curtainPct.value.toFixed(2)}%)`,
}))

const leftBadgeSummary = computed(() => {
  if (selectedGridId.value) {
    const bal = selectedGridBalance.value
    const demandText = bal?.demandVehicles != null ? `${bal.demandVehicles.toFixed(1)} 辆/6h` : '需求待算'
    const tagText = bal?.tagLabel ? ` · ${bal.tagLabel}` : ''
    return `${selectedGridId.value} · ${demandText}${tagText}`
  }
  if (props.activeGapTier && props.gapSummary?.ready) {
    const tier = props.gapSummary.tiers.find(t => t.id === props.activeGapTier)
    if (tier) return `${tier.label} ${tier.count} 格`
  }
  return '全区需求六边形分布'
})

const rightBadgeSummary = computed(() => {
  const pv = projectedVoronoi.value
  if (!pv || !pv.loaded) return '正在加载 S07 10 分钟路网泰森…'
  if (!pv.hasSelectedGrid) {
    return `全区 S07 泰森淡轮廓（${pv.neighborPolys.length} 站）· 点选网格查看独占块`
  }
  if (inGridStations.value.length === 0) {
    return '格内 0 站 · 无格内泰森范围'
  }
  const bal = selectedGridBalance.value
  const gunNote = bal && bal.guns === null ? ' · 枪数缺失' : ''
  if (pv.exclusivePolys.length === 0) {
    return `格内 ${inGridStations.value.length} 站 · 当前时段无有效泰森独占块${gunNote}`
  }
  const areaText = pv.exclusiveAreaKm2 != null ? `${pv.exclusiveAreaKm2.toFixed(2)} km²` : '面积待核'
  return `S07 10 分钟路网泰森独占范围 ${areaText}${gunNote}`
})
</script>

<template>
  <div
    v-if="props.active"
    ref="rootRef"
    class="demand-curtain-root"
    :class="{ 'is-dark': props.darkTheme, 'is-dragging': isDragging }"
    aria-label="需求六边形与 S07 10 分钟路网泰森卷帘对照层"
  >
    <!-- 右半屏：S07 10 分钟路网泰森层（仅通过 clip-path 合成层裁切） -->
    <div class="demand-curtain-right-clip" :style="rightClipStyle">
      <div class="demand-curtain-right-tint" aria-hidden="true"></div>
      <svg
        v-if="projectedVoronoi?.loaded"
        class="demand-curtain-svg"
        :viewBox="`0 0 ${props.stageWidth} ${props.stageHeight}`"
        preserveAspectRatio="none"
      >
        <!-- 层 ②：周边邻站（或未选格时的全区）S07 泰森极淡虚线参考边界 -->
        <g class="voronoi-neighbor-layer">
          <path
            v-for="poly in projectedVoronoi.neighborPolys"
            :key="`nb-${poly.key}`"
            :d="poly.path"
            fill-rule="evenodd"
            :class="[
              'voronoi-poly-neighbor',
              { 'is-district-outline': !projectedVoronoi.hasSelectedGrid },
            ]"
          />
        </g>

        <!-- 层 ①：当前选中格内站点的 S07 泰森独占块（实线高亮） -->
        <g v-if="projectedVoronoi.exclusivePolys.length > 0" class="voronoi-exclusive-layer">
          <path
            v-for="poly in projectedVoronoi.exclusivePolys"
            :key="`ex-${poly.key}`"
            :d="poly.path"
            fill-rule="evenodd"
            class="voronoi-poly-exclusive"
          />
        </g>

        <!-- 格内站点定位点（帮助锚定独占块归属站） -->
        <g v-if="projectedVoronoi.stationMarkers.length > 0" class="voronoi-station-markers">
          <g v-for="st in projectedVoronoi.stationMarkers" :key="`st-${st.id}`">
            <circle :cx="st.x" :cy="st.y" r="9" class="voronoi-st-halo" />
            <circle :cx="st.x" :cy="st.y" r="4.5" class="voronoi-st-core" />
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
      aria-label="左右拖动对照需求六边形与 S07 10 分钟路网泰森"
      :aria-valuenow="Math.round(curtainPct)"
      aria-valuemin="6"
      aria-valuemax="94"
      @pointerdown="handleKnobPointerDown"
      @keydown="handleSliderKeydown"
    >
      <div class="demand-curtain-knob" title="左右拖动对照左侧需求热力与右侧 S07 泰森独占范围">⇄</div>
    </div>

    <!-- 顶部居中轻量控制胶囊 -->
    <div class="demand-curtain-toolbar" role="toolbar" aria-label="供需泰森卷帘快捷控制">
      <span class="dct-side-tag is-left">
        <i class="dct-dot is-demand" aria-hidden="true"></i>
        <span>{{ leftBadgeSummary }}</span>
      </span>
      <span class="dct-sep" aria-hidden="true"></span>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct >= 86 }" @click="curtainPct = 90">需求</button>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct > 42 && curtainPct < 58 }" @click="curtainPct = 50">50%</button>
      <button type="button" class="dct-btn" :class="{ 'is-active': curtainPct <= 14 }" @click="curtainPct = 10">泰森</button>
      <span class="dct-sep" aria-hidden="true"></span>
      <span class="dct-side-tag is-right" :title="rightBadgeSummary">
        <i class="dct-dot is-voronoi" aria-hidden="true"></i>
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
  background: rgba(248, 250, 252, 0.74);
  backdrop-filter: saturate(28%) blur(1.4px);
  -webkit-backdrop-filter: saturate(28%) blur(1.4px);
  pointer-events: none;
}

.demand-curtain-root.is-dark .demand-curtain-right-tint {
  background: rgba(11, 17, 30, 0.78);
  backdrop-filter: saturate(32%) blur(1.4px);
  -webkit-backdrop-filter: saturate(32%) blur(1.4px);
}

.demand-curtain-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.voronoi-poly-neighbor {
  fill: rgba(124, 58, 237, 0.05);
  stroke: rgba(100, 116, 139, 0.42);
  stroke-width: 1.1;
  stroke-dasharray: 4 4;
}

.voronoi-poly-neighbor.is-district-outline {
  fill: rgba(124, 58, 237, 0.09);
  stroke: rgba(109, 40, 217, 0.48);
  stroke-width: 1.25;
  stroke-dasharray: 4 3;
}

.voronoi-poly-exclusive {
  fill: rgba(124, 58, 237, 0.24);
  stroke: #6d28d9;
  stroke-width: 2.2;
  stroke-linejoin: round;
}

.voronoi-st-halo {
  fill: rgba(109, 40, 217, 0.24);
}

.voronoi-st-core {
  fill: #6d28d9;
  stroke: #ffffff;
  stroke-width: 1.8;
}

.demand-curtain-root.is-dark .voronoi-poly-neighbor {
  fill: rgba(167, 139, 250, 0.06);
  stroke: rgba(148, 163, 184, 0.36);
}

.demand-curtain-root.is-dark .voronoi-poly-neighbor.is-district-outline {
  fill: rgba(167, 139, 250, 0.11);
  stroke: rgba(167, 139, 250, 0.56);
}

.demand-curtain-root.is-dark .voronoi-poly-exclusive {
  fill: rgba(167, 139, 250, 0.26);
  stroke: #a78bfa;
}

.demand-curtain-root.is-dark .voronoi-st-core {
  fill: #a78bfa;
  stroke: #0f172a;
}

.demand-curtain-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2.5px;
  background: #6d28d9;
  transform: translateX(-50%);
  pointer-events: auto;
  cursor: ew-resize;
  z-index: 20;
  box-shadow: 0 0 12px rgba(109, 40, 217, 0.42);
}

.demand-curtain-knob {
  position: absolute;
  top: 48%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: #6d28d9;
  color: #ffffff;
  border: 2px solid #ffffff;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.28);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 800;
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.demand-curtain-divider:hover .demand-curtain-knob,
.demand-curtain-root.is-dragging .demand-curtain-knob {
  transform: translate(-50%, -50%) scale(1.08);
}

.demand-curtain-toolbar {
  position: absolute;
  top: var(--nav-float-offset, 72px);
  left: 50%;
  transform: translateX(-50%);
  max-width: min(880px, calc(100vw - 140px));
  z-index: 22;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--surface-floating, rgba(255, 255, 255, 0.94));
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.35));
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);
  backdrop-filter: blur(14px);
  font-size: 11.5px;
  color: var(--text-primary, #0f172a);
  pointer-events: auto;
  white-space: nowrap;
  overflow: hidden;
  font-variant-numeric: tabular-nums;
}

.demand-curtain-root.is-dark .demand-curtain-toolbar {
  background: rgba(15, 23, 42, 0.92);
  border-color: rgba(148, 163, 184, 0.26);
  color: #f1f5f9;
}

.dct-side-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 0 1 auto;
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}

.dct-side-tag > span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.dct-side-tag.is-right {
  max-width: 250px;
  color: #6d28d9;
}

.demand-curtain-root.is-dark .dct-side-tag.is-right {
  color: #c4b5fd;
}

.dct-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dct-dot.is-demand {
  background: #f97316;
}

.dct-dot.is-voronoi {
  background: #7c3aed;
}

.dct-sep {
  width: 1px;
  height: 14px;
  background: rgba(148, 163, 184, 0.35);
  flex-shrink: 0;
}

.dct-btn {
  border: none;
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 200ms cubic-bezier(0.22, 1, 0.36, 1), color 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.dct-btn:hover {
  background: rgba(148, 163, 184, 0.16);
}

.dct-btn.is-active {
  background: rgba(109, 40, 217, 0.14);
  color: #6d28d9;
}

.demand-curtain-root.is-dark .dct-btn.is-active {
  background: rgba(167, 139, 250, 0.24);
  color: #ddd6fe;
}

.dct-btn.is-exit {
  background: rgba(148, 163, 184, 0.16);
}

@media (prefers-reduced-motion: reduce) {
  .demand-curtain-knob,
  .dct-btn {
    transition: none;
  }
}
</style>
