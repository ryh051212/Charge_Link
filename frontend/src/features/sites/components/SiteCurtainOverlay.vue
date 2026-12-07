<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'

// 主地图内置「建前 ← 卷帘 → 建后」地理投影对比叠加层：
// - 与高德 2D 底图共享同一坐标投影（map.lngLatToContainer），随平移/缩放实时同步贴合；
// - 叠加层默认 pointer-events: none，不阻断高德底图平移与滚轮缩放，仅滑竿手柄、顶控胶囊与老站标点响应交互；
// - 左侧展示 BEFORE（现状压力六边形 + 压缩服务圈 + 过载红警老站），右侧展示 AFTER（减压转绿六边形 + 扩张服务圈 + 分流飞线 + 复活/蚕食老站 + 10kV 变电站连线）。

const props = defineProps({
  active: { type: Boolean, default: false },
  projectPoint: { type: Function, required: true },
  viewportTick: { type: Number, default: 0 },
  stageWidth: { type: Number, default: 1200 },
  stageHeight: { type: Number, default: 720 },
  localImpact: { type: Object, default: null },
  decisionImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  darkTheme: { type: Boolean, default: false },
  leftOffsetPx: { type: Number, default: 64 },
  rightOffsetPx: { type: Number, default: 18 },
})

const emit = defineEmits(['exit', 'inspect-station'])

const rootRef = ref(null)
const curtainPct = ref(50)
const isDragging = ref(false)
const isSweeping = ref(false)
let sweepRafId = 0

function cancelSweep() {
  isSweeping.value = false
  if (sweepRafId) {
    cancelAnimationFrame(sweepRafId)
    sweepRafId = 0
  }
}

function clampPct(value) {
  return Math.max(4, Math.min(96, value))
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
  cancelSweep()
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
  window.removeEventListener('pointermove', handleWindowPointerMove)
  window.removeEventListener('pointerup', handleWindowPointerUp)
  window.removeEventListener('pointercancel', handleWindowPointerUp)
  window.removeEventListener('blur', handleWindowPointerUp)
}

function snapCurtain(pct) {
  cancelSweep()
  curtainPct.value = pct
}

function startSweepDemo() {
  cancelSweep()
  isSweeping.value = true
  const start = performance.now()
  const durationMs = 2200
  function step(now) {
    if (!isSweeping.value) return
    const p = (now - start) / durationMs
    if (p >= 1) {
      curtainPct.value = 50
      cancelSweep()
      return
    }
    curtainPct.value = clampPct(50 + Math.sin(p * Math.PI * 2) * 40)
    sweepRafId = requestAnimationFrame(step)
  }
  sweepRafId = requestAnimationFrame(step)
}

watch(() => props.active, (on) => {
  if (!on) {
    cancelSweep()
    handleWindowPointerUp()
  } else {
    curtainPct.value = 50
  }
})

onBeforeUnmount(() => {
  cancelSweep()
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
    if (!pt) return ''
    pts.push(`${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
  }
  return `M${pts.join(' L')} Z`
}

function radiusMetersToPx(anchorCoords, meters) {
  const center = safeProject(anchorCoords)
  if (!center) return 0
  const dLat = meters / 111200
  const edge = safeProject([anchorCoords[0], anchorCoords[1] + dLat])
  if (!edge) return 0
  return Math.hypot(edge.x - center.x, edge.y - center.y)
}

// 按实时地图视口投影全部卷帘地理要素
const projectedScene = computed(() => {
  // 显式依赖 viewportTick，高德地图平移缩放时实时重投影
  void props.viewportTick
  if (!props.active || !props.localImpact) return null

  const hexCells = []
  for (const g of props.localImpact.localGrids || []) {
    const path = ringToSvgPath(g.ring)
    if (!path) continue
    let beforeFill = '#64748b'
    let beforeOp = 0.14
    if (!g.baselineCovered) {
      beforeFill = '#ef4444'
      beforeOp = 0.28
    } else if (g.beforePressureScore >= 55) {
      beforeFill = '#f97316'
      beforeOp = 0.24
    } else if (g.beforePressureScore >= 32) {
      beforeFill = '#f59e0b'
      beforeOp = 0.16
    }

    let afterFill = '#10b981'
    let afterOp = 0.12
    if (g.newlyCovered || g.reliefPct >= 22) {
      afterFill = '#059669'
      afterOp = 0.28
    } else if (g.reliefPct >= 10) {
      afterFill = '#10b981'
      afterOp = 0.2
    } else if (g.reliefPct >= 3) {
      afterFill = '#38bdf8'
      afterOp = 0.14
    } else if (!g.coveredAfter) {
      afterFill = '#f59e0b'
      afterOp = 0.18
    }

    hexCells.push({
      gridId: g.gridId,
      path,
      isAnchor: Boolean(g.isAnchor),
      beforeFill,
      beforeOp,
      afterFill,
      afterOp,
    })
  }

  const newSites = (props.localImpact.siteSpecs || [])
    .map(spec => {
      const pt = safeProject(spec.coordinates)
      if (!pt) return null
      const ringBeforePx = radiusMetersToPx(spec.coordinates, 650)
      const ringAfterPx = radiusMetersToPx(spec.coordinates, 1150)
      return {
        ...spec,
        x: pt.x,
        y: pt.y,
        ringBeforePx: Math.max(36, Math.min(240, ringBeforePx)),
        ringAfterPx: Math.max(64, Math.min(340, ringAfterPx)),
      }
    })
    .filter(Boolean)

  const primarySite = newSites[0] || null
  const neighborList = props.decisionImpact?.neighbors?.list || []
  const neighbors = neighborList
    .slice(0, 8)
    .map(st => {
      const pt = safeProject(st.coordinates)
      if (!pt) return null
      const dest = st.destinations?.[0]
      const originSite = (dest && newSites.find(s => s.id === dest.id)) || primarySite
      const isCannibal = st.outcome?.key === 'cannibal'
      const isRevived = st.outcome?.key === 'revived'
      const beforeLoadVal = Number.isFinite(st.beforeLoadPct) ? Math.round(st.beforeLoadPct) : null
      const afterLoadVal = Number.isFinite(st.afterLoadPct) ? Math.round(st.afterLoadPct) : null
      const beforeOverload = (beforeLoadVal ?? 0) >= 80
      const beforeColor = beforeOverload ? '#ef4444' : '#3b82f6'
      const afterColor = isCannibal ? '#ef4444' : (isRevived ? '#059669' : '#0284c7')
      const beforeLabel = beforeLoadVal == null
        ? '建前负荷待估'
        : (beforeOverload
          ? `建前 ${beforeLoadVal}% · 排${st.beforeQueueMin ?? 0}分`
          : `建前 ${beforeLoadVal}%`)
      const afterLabel = afterLoadVal == null
        ? '建后负荷待估'
        : (isRevived
          ? `✓ 复活 ${afterLoadVal}% (${st.beforeQueueMin ?? 0}→${st.afterQueueMin ?? 0}分)`
          : (isCannibal
            ? `⚠ 蚕食 ${beforeLoadVal ?? '—'}→${afterLoadVal}%`
            : `建后 ${afterLoadVal}% (-${Math.round(st.loadDropPct ?? 0)}%)`))

      let arcPath = ''
      if (originSite) {
        const mx = (originSite.x + pt.x) / 2
        const my = (originSite.y + pt.y) / 2 - 28
        arcPath = `M ${originSite.x.toFixed(1)} ${originSite.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
      }

      return {
        station: st,
        id: st.id,
        name: st.name,
        x: pt.x,
        y: pt.y,
        beforeOverload,
        beforeColor,
        afterColor,
        beforeLabel,
        afterLabel,
        isCannibal,
        arcPath,
      }
    })
    .filter(Boolean)

  let substationLink = null
  const sub = props.decisionImpact?.nearestSubstation
  if (sub?.coordinates && primarySite) {
    const subPt = safeProject(sub.coordinates)
    if (subPt) {
      substationLink = {
        name: sub.name,
        distKm: sub.distKm,
        x1: primarySite.x,
        y1: primarySite.y,
        x2: subPt.x,
        y2: subPt.y,
      }
    }
  }

  if (hexCells.length === 0 && newSites.length === 0 && neighbors.length === 0) {
    return null
  }
  return { hexCells, newSites, neighbors, substationLink }
})

const beforeBadgeText = computed(() => {
  const cov = props.spatialImpact?.beforeCoveragePct
  const totalMin = props.decisionImpact?.journey?.beforeTotalMin
  if (typeof cov === 'number') return `覆盖 ${cov}% · 全程 ${totalMin ?? '—'}分`
  return totalMin ? `全程 ${totalMin} 分` : '现状基线'
})

const afterBadgeText = computed(() => {
  const cov = props.spatialImpact?.afterCoveragePct
  const totalMin = props.decisionImpact?.journey?.afterTotalMin
  const saved = props.decisionImpact?.journey?.savedTotalMin
  if (typeof cov === 'number') {
    return `覆盖 ${cov}% · ${saved > 0 ? `省 -${saved}分` : `全程 ${totalMin ?? '—'}分`}`
  }
  return saved > 0 ? `单次省 -${saved} 分` : '建后评估'
})

const clipRightStyle = computed(() => ({
  clipPath: `inset(0 ${(100 - curtainPct.value).toFixed(2)}% 0 0)`,
}))

function handleClickStation(station) {
  const beforeState = (station.beforeLoadPct ?? 0) >= 80 ? '高负荷/排队' : '常规运行'
  const afterState = (station.afterLoadPct ?? 0) >= 80 ? '高负荷' : '负荷平稳'
  emit('inspect-station', {
    type: 'station',
    id: station.id,
    title: station.name,
    subtitle: `${station.outcome?.label || '受分流既有站'} · 估算分流 ${Number(station.shiftedOwners || 0).toFixed(1)} 人`,
    coordinates: station.coordinates,
    beforeLoadPct: station.beforeLoadPct ?? 0,
    afterLoadPct: station.afterLoadPct ?? 0,
    loadDropPct: station.loadDropPct ?? 0,
    beforeLoadState: beforeState,
    afterLoadState: afterState,
    beforeQueueMin: station.beforeQueueMin,
    afterQueueMin: station.afterQueueMin,
    queueDropMin: station.queueDropMin,
    overloadRelieved: Boolean(station.overloadRelieved || (station.beforeLoadPct >= 80 && station.afterLoadPct < 80)),
    outcome: station.outcome,
  })
}
</script>

<template>
  <div
    v-if="props.active && projectedScene"
    ref="rootRef"
    class="curtain-overlay-root"
    :class="{ 'is-dark': props.darkTheme, 'is-dragging': isDragging }"
    aria-label="主地图建前与建后卷帘对比层"
  >
    <!-- 底层：建后实景 AFTER（完整铺满，透出右半侧） -->
    <svg
      class="curtain-svg is-after"
      :viewBox="`0 0 ${props.stageWidth} ${props.stageHeight}`"
      preserveAspectRatio="none"
    >
      <path
        v-for="cell in projectedScene.hexCells"
        :key="`ac-${cell.gridId}`"
        :d="cell.path"
        :fill="cell.afterFill"
        :fill-opacity="cell.afterOp"
        :stroke="cell.isAnchor ? '#2563eb' : 'rgba(15, 23, 42, 0.16)'"
        :stroke-width="cell.isAnchor ? 2 : 0.9"
      />

      <!-- 建后扩张服务辐射圈 -->
      <circle
        v-for="site in projectedScene.newSites"
        :key="`ar-${site.id}`"
        :cx="site.x"
        :cy="site.y"
        :r="site.ringAfterPx"
        fill="rgba(16, 185, 129, 0.08)"
        stroke="#059669"
        stroke-width="2"
      />

      <!-- 最近 10kV 变电站接入虚线 -->
      <g v-if="projectedScene.substationLink" class="curtain-substation">
        <line
          :x1="projectedScene.substationLink.x1"
          :y1="projectedScene.substationLink.y1"
          :x2="projectedScene.substationLink.x2"
          :y2="projectedScene.substationLink.y2"
          stroke="#d97706"
          stroke-width="1.8"
          stroke-dasharray="5 4"
        />
        <rect
          :x="projectedScene.substationLink.x2 - 8"
          :y="projectedScene.substationLink.y2 - 8"
          width="16"
          height="16"
          rx="4"
          fill="#d97706"
          stroke="#ffffff"
          stroke-width="1.8"
        />
        <text
          :x="projectedScene.substationLink.x2"
          :y="projectedScene.substationLink.y2 - 14"
          text-anchor="middle"
          class="curtain-sub-label"
        >
          ⚡ {{ projectedScene.substationLink.distKm }} km
        </text>
      </g>

      <!-- 新站到老站动态分流弧线 -->
      <path
        v-for="nb in projectedScene.neighbors"
        :key="`af-${nb.id}`"
        v-show="nb.arcPath"
        :d="nb.arcPath"
        fill="none"
        :stroke="nb.afterColor"
        :stroke-width="nb.isCannibal ? 2.4 : 2.6"
        class="curtain-flow-arc"
      />

      <!-- 建后老站标点与复活/蚕食徽章（可点击看右侧抽屉详情） -->
      <g
        v-for="nb in projectedScene.neighbors"
        :key="`an-${nb.id}`"
        class="curtain-station-node"
        @click.stop="handleClickStation(nb.station)"
      >
        <circle :cx="nb.x" :cy="nb.y" r="13" :fill="nb.afterColor" fill-opacity="0.2" />
        <circle :cx="nb.x" :cy="nb.y" r="6.5" :fill="nb.afterColor" stroke="#ffffff" stroke-width="2" />
        <rect :x="nb.x - 74" :y="nb.y - 36" width="148" height="22" rx="7" class="curtain-pill-bg" :stroke="nb.afterColor" />
        <text :x="nb.x" :y="nb.y - 21" text-anchor="middle" class="curtain-pill-text">{{ nb.afterLabel }}</text>
        <text :x="nb.x" :y="nb.y + 22" text-anchor="middle" class="curtain-name-text">{{ nb.name }}</text>
      </g>

      <!-- 拟建新站脉冲中心标 -->
      <g v-for="site in projectedScene.newSites" :key="`as-${site.id}`">
        <circle :cx="site.x" :cy="site.y" r="22" fill="rgba(37, 99, 235, 0.22)" class="curtain-pulse" />
        <circle :cx="site.x" :cy="site.y" r="9.5" fill="#2563eb" stroke="#ffffff" stroke-width="2.4" />
        <rect :x="site.x - 58" :y="site.y + 15" width="116" height="22" rx="11" fill="#2563eb" />
        <text :x="site.x" :y="site.y + 30" text-anchor="middle" fill="#ffffff" font-size="11" font-weight="700">
          拟建 {{ site.code }} · {{ site.gunCount }}枪
        </text>
      </g>
    </svg>

    <!-- 顶层：现状基线 BEFORE（按 clip-path 裁切左半侧） -->
    <div class="curtain-before-clip" :style="clipRightStyle">
      <svg
        class="curtain-svg is-before"
        :viewBox="`0 0 ${props.stageWidth} ${props.stageHeight}`"
        preserveAspectRatio="none"
      >
        <path
          v-for="cell in projectedScene.hexCells"
          :key="`bc-${cell.gridId}`"
          :d="cell.path"
          :fill="cell.beforeFill"
          :fill-opacity="cell.beforeOp"
          :stroke="cell.isAnchor ? '#dc2626' : 'rgba(15, 23, 42, 0.16)'"
          :stroke-width="cell.isAnchor ? 2 : 0.9"
        />

        <!-- 建前压缩服务圈（虚线） -->
        <circle
          v-for="site in projectedScene.newSites"
          :key="`br-${site.id}`"
          :cx="site.x"
          :cy="site.y"
          :r="site.ringBeforePx"
          fill="none"
          stroke="#ef4444"
          stroke-width="2"
          stroke-dasharray="6 5"
          stroke-opacity="0.76"
        />

        <!-- 建前待选空地虚线圈 -->
        <g v-for="site in projectedScene.newSites" :key="`bs-${site.id}`">
          <circle :cx="site.x" :cy="site.y" r="14" fill="rgba(255, 255, 255, 0.45)" stroke="#64748b" stroke-width="1.8" stroke-dasharray="4 3" />
          <text :x="site.x" :y="site.y + 28" text-anchor="middle" class="curtain-name-text">建前待选位 ({{ site.code }})</text>
        </g>

        <!-- 建前既有老站状态 -->
        <g
          v-for="nb in projectedScene.neighbors"
          :key="`bn-${nb.id}`"
          class="curtain-station-node"
          @click.stop="handleClickStation(nb.station)"
        >
          <circle
            :cx="nb.x"
            :cy="nb.y"
            :r="nb.beforeOverload ? 18 : 12"
            :fill="nb.beforeColor"
            fill-opacity="0.22"
            :class="{ 'curtain-pulse': nb.beforeOverload }"
          />
          <circle :cx="nb.x" :cy="nb.y" r="6.5" :fill="nb.beforeColor" stroke="#ffffff" stroke-width="2" />
          <rect :x="nb.x - 68" :y="nb.y - 36" width="136" height="22" rx="7" class="curtain-pill-bg" :stroke="nb.beforeColor" />
          <text :x="nb.x" :y="nb.y - 21" text-anchor="middle" class="curtain-pill-text">{{ nb.beforeLabel }}</text>
          <text :x="nb.x" :y="nb.y + 22" text-anchor="middle" class="curtain-name-text">{{ nb.name }}</text>
        </g>
      </svg>
    </div>

    <!-- 可左右拖拽的垂直卷帘滑竿 -->
    <div
      class="curtain-divider-line"
      :style="{ left: `${curtainPct}%` }"
      role="slider"
      aria-label="拖动对比建前与建后空间变化"
      :aria-valuenow="Math.round(curtainPct)"
      aria-valuemin="4"
      aria-valuemax="96"
      @pointerdown="handleKnobPointerDown"
    >
      <div class="curtain-knob" title="左右拖动对比建前现状与建后实景">⇄</div>
    </div>

    <!-- 左上 BEFORE 状态胶囊 -->
    <div class="curtain-side-badge is-before" :style="{ left: `${props.leftOffsetPx}px` }">
      <i class="badge-dot is-red" aria-hidden="true"></i>
      <strong>BEFORE · 现状基线</strong>
      <span class="badge-stat is-red">{{ beforeBadgeText }}</span>
    </div>

    <!-- 右上 AFTER 状态胶囊 -->
    <div class="curtain-side-badge is-after" :style="{ right: `${props.rightOffsetPx}px` }">
      <i class="badge-dot is-green" aria-hidden="true"></i>
      <strong>AFTER · 建后实景</strong>
      <span class="badge-stat is-green">{{ afterBadgeText }}</span>
    </div>

    <!-- 顶部居中轻量控制胶囊 -->
    <div class="curtain-control-pill" role="toolbar" aria-label="卷帘对比快捷控制">
      <button type="button" class="cc-btn" :class="{ 'is-active': curtainPct >= 90 }" @click="snapCurtain(95)">建前</button>
      <button type="button" class="cc-btn" :class="{ 'is-active': curtainPct > 42 && curtainPct < 58 }" @click="snapCurtain(50)">50% 对半</button>
      <button type="button" class="cc-btn" :class="{ 'is-active': curtainPct <= 10 }" @click="snapCurtain(5)">建后</button>
      <span class="cc-sep" aria-hidden="true"></span>
      <button type="button" class="cc-btn is-primary" @click="startSweepDemo">▶ 演示扫描</button>
      <button type="button" class="cc-btn is-exit" @click="emit('exit')">退出卷帘 ✕</button>
    </div>
  </div>
</template>

<style scoped>
.curtain-overlay-root {
  position: absolute;
  inset: 0;
  z-index: 16;
  pointer-events: none;
  overflow: hidden;
  user-select: none;
}

.curtain-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.curtain-before-clip {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.curtain-station-node {
  pointer-events: auto;
  cursor: pointer;
}

.curtain-pill-bg {
  fill: rgba(255, 255, 255, 0.94);
  stroke-width: 1.3;
}

.curtain-pill-text {
  font-size: 11px;
  font-weight: 700;
  fill: #0f172a;
}

.curtain-name-text {
  font-size: 11px;
  font-weight: 600;
  fill: #1e293b;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.88);
  stroke-width: 3px;
}

.curtain-sub-label {
  font-size: 11px;
  font-weight: 700;
  fill: #b45309;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 3px;
}

.curtain-overlay-root.is-dark .curtain-pill-bg {
  fill: rgba(15, 23, 42, 0.92);
}

.curtain-overlay-root.is-dark .curtain-pill-text {
  fill: #f8fafc;
}

.curtain-overlay-root.is-dark .curtain-name-text {
  fill: #e2e8f0;
  stroke: rgba(15, 23, 42, 0.88);
}

.curtain-overlay-root.is-dark .curtain-sub-label {
  fill: #fbbf24;
  stroke: rgba(15, 23, 42, 0.9);
}

.curtain-flow-arc {
  stroke-dasharray: 8 6;
  animation: curtainFlow 1.35s linear infinite;
}

@keyframes curtainFlow {
  to {
    stroke-dashoffset: -28;
  }
}

.curtain-pulse {
  animation: curtainPulse 2.1s ease-in-out infinite;
}

@keyframes curtainPulse {
  0%, 100% { opacity: 0.72; }
  50% { opacity: 0.2; }
}

.curtain-divider-line {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 3px;
  background: #2563eb;
  transform: translateX(-50%);
  pointer-events: auto;
  cursor: ew-resize;
  z-index: 20;
  box-shadow: 0 0 12px rgba(37, 99, 235, 0.45);
}

.curtain-knob {
  position: absolute;
  top: 48%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 38px;
  height: 38px;
  border-radius: 999px;
  background: #2563eb;
  color: #ffffff;
  border: 2.5px solid #ffffff;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.3);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  font-weight: 800;
}

.curtain-side-badge {
  position: absolute;
  top: 72px;
  z-index: 22;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid rgba(148, 163, 184, 0.35);
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.1);
  backdrop-filter: blur(10px);
  font-size: 12px;
  color: #0f172a;
  pointer-events: auto;
  transition: left 0.2s ease, right 0.2s ease;
}

.curtain-overlay-root.is-dark .curtain-side-badge {
  background: rgba(15, 23, 42, 0.88);
  border-color: rgba(148, 163, 184, 0.25);
  color: #f8fafc;
}

.badge-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
}
.badge-dot.is-red { background: #ef4444; }
.badge-dot.is-green { background: #10b981; }

.badge-stat.is-red { color: #dc2626; font-weight: 700; }
.badge-stat.is-green { color: #059669; font-weight: 700; }
.curtain-overlay-root.is-dark .badge-stat.is-red { color: #f87171; }
.curtain-overlay-root.is-dark .badge-stat.is-green { color: #34d399; }

.curtain-control-pill {
  position: absolute;
  top: 112px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 22;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid rgba(148, 163, 184, 0.36);
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.12);
  backdrop-filter: blur(12px);
  pointer-events: auto;
}

.curtain-overlay-root.is-dark .curtain-control-pill {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.26);
}

.cc-btn {
  border: none;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.cc-btn:hover {
  background: rgba(148, 163, 184, 0.16);
  color: #0f172a;
}

.cc-btn.is-active {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.cc-btn.is-primary {
  background: #2563eb;
  color: #ffffff;
}

.cc-btn.is-exit {
  background: rgba(148, 163, 184, 0.15);
  color: #334155;
}

.curtain-overlay-root.is-dark .cc-btn {
  color: #cbd5e1;
}
.curtain-overlay-root.is-dark .cc-btn.is-active {
  background: rgba(59, 130, 246, 0.24);
  color: #93c5fd;
}
.curtain-overlay-root.is-dark .cc-btn.is-exit {
  background: rgba(148, 163, 184, 0.2);
  color: #f1f5f9;
}

.cc-sep {
  width: 1px;
  height: 14px;
  background: rgba(148, 163, 184, 0.35);
  margin: 0 2px;
}
</style>
