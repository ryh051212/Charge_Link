<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { buildServiceLiveStatusSnapshot } from '../models/serviceLiveStatus.js'
import { computePopoverWireLayout } from '../models/serviceMap.js'

// 服务监控地图点击充电站弹出的「站点详情与排队时长」浮窗：
// 1. 默认固定在地图左侧（紧邻搜索框下方，点击不同站点不乱跳），并随地图比例尺（zoom）平滑等比缩放大小；
// 2. 无顶部粗色条，全面采用符号化 SVG 图标聚焦展示预估排队时长/负荷与核心基础数据；
// 3. 支持按住顶部栏微调位置、拖拽右下角手柄自定义基准宽高（双击手柄一键复位），并用虚线连向选中充电站。

const PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const BASE_ZOOM = 14.8
const DEFAULT_BASE_WIDTH = 258
const DEFAULT_CARD_HEIGHT = 216
const INITIAL_POSITION = { x: 12, y: 52 }
const STAGE_MARGIN = 12

const props = defineProps({
  station: {
    type: Object,
    required: true,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  // 当前地图缩放层级（与比例尺同步），驱动弹窗尺寸等比缩放
  zoom: {
    type: Number,
    default: BASE_ZOOM,
  },
  // 选中充电站在 .map-stage 内的实时屏幕像素坐标 { x, y }
  targetPoint: {
    type: Object,
    default: null,
  },
  // .map-stage 容器尺寸 { width, height }
  stageSize: {
    type: Object,
    default: () => ({ width: 800, height: 540 }),
  },
})

const emit = defineEmits(['close'])

const cardEl = ref(null)
const userPosition = ref({ ...INITIAL_POSITION })
const baseWidth = ref(DEFAULT_BASE_WIDTH)
const baseHeight = ref(null)
const measuredSize = ref({ width: DEFAULT_BASE_WIDTH, height: DEFAULT_CARD_HEIGHT })
const isDragging = ref(false)
const isResizing = ref(false)

let resizeObserver = null
let activePointerCleanup = null

function clamp(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

const liveSnapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: props.station,
}))

const queueInfo = computed(() => liveSnapshot.value.queue || {
  estimatedMinutes: null,
  queueVehicles: null,
  level: 'unknown',
  label: '数据待补',
  displayValue: '未知',
  detail: '缺少枪数或负荷参数',
})

const loadBarWidth = computed(() => {
  const pct = liveSnapshot.value.currentLoadPct
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '0%'
  return `${clamp(pct, 0, 100)}%`
})

const accentColor = computed(() => {
  const level = queueInfo.value.level
  if (level === 'smooth') return '#0f766e'
  if (level === 'mild' || level === 'busy') return '#d97706'
  if (level === 'congested') return '#dc2626'
  return '#64748b'
})

function formatPowerKw(value) {
  if (value === null || value === undefined) return '未知'
  return `${Math.round(value)} kW`
}

function formatPrice(value) {
  if (value === null || value === undefined) return '未知'
  return `${value.toFixed(2)} 元/度`
}

function formatAvailability(rate) {
  if (rate === null || rate === undefined) return '未知'
  return `${(rate * 100).toFixed(1)}%`
}

const parkingSummaryText = computed(() => {
  const fee = props.station.parkingFeePerHour
  const freeMin = props.station.freeParkingMinutes
  if (fee === 0) return '免费停车'
  const parts = []
  if (fee !== null && fee !== undefined) {
    parts.push(`${fee}元/时`)
  }
  if (freeMin !== null && freeMin !== undefined && freeMin > 0) {
    parts.push(`免 ${Math.round(freeMin)} 分`)
  }
  if (parts.length > 0) return parts.join(' · ')
  return props.station.statusLabel || '情景站点'
})

// 跟随地图比例尺（zoom）的缩放系数：放大地图（比例尺变小）时弹窗等比放大，缩小地图（比例尺变大）时等比收紧
const zoomScale = computed(() => {
  const safeZoom = Number.isFinite(props.zoom) ? props.zoom : BASE_ZOOM
  return clamp(2 ** ((safeZoom - BASE_ZOOM) * 0.1), 0.82, 1.16)
})

// 叠加手动拖拽宽度的综合字体/间距比例因子
const popupScale = computed(() => {
  const widthRatio = baseWidth.value / DEFAULT_BASE_WIDTH
  return clamp(zoomScale.value * Math.sqrt(widthRatio), 0.78, 1.24)
})

const stageBounds = computed(() => ({
  width: Math.max(320, Number(props.stageSize?.width) || 800),
  height: Math.max(240, Number(props.stageSize?.height) || 540),
}))

const displayWidth = computed(() => {
  const maxW = Math.max(200, stageBounds.value.width - STAGE_MARGIN * 2)
  return Math.round(clamp(baseWidth.value * zoomScale.value, 200, maxW))
})

const displayHeight = computed(() => {
  if (baseHeight.value == null) return null
  const maxH = Math.max(180, stageBounds.value.height - STAGE_MARGIN * 2)
  return Math.round(clamp(baseHeight.value * zoomScale.value, 180, maxH))
})

function measureCardSize() {
  if (!cardEl.value) return
  const rect = cardEl.value.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    measuredSize.value = {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }
}

watch(
  [() => props.station?.id, () => props.activeHour, () => props.dayType, displayWidth, displayHeight],
  () => {
    requestAnimationFrame(measureCardSize)
  },
)

const clampedPosition = computed(() => {
  const cardW = displayWidth.value || measuredSize.value.width
  const cardH = displayHeight.value ?? measuredSize.value.height
  return {
    x: Math.round(clamp(userPosition.value.x, STAGE_MARGIN, stageBounds.value.width - cardW - STAGE_MARGIN)),
    y: Math.round(clamp(userPosition.value.y, STAGE_MARGIN, stageBounds.value.height - cardH - STAGE_MARGIN)),
  }
})

const cardStyle = computed(() => {
  const style = {
    left: `${clampedPosition.value.x}px`,
    top: `${clampedPosition.value.y}px`,
    width: `${displayWidth.value}px`,
    '--popover-accent': accentColor.value,
    '--popup-scale': popupScale.value.toFixed(3),
  }
  if (displayHeight.value != null) {
    style.height = `${displayHeight.value}px`
  }
  return style
})

const wireLayout = computed(() => computePopoverWireLayout({
  cardRect: {
    x: clampedPosition.value.x,
    y: clampedPosition.value.y,
    width: measuredSize.value.width || displayWidth.value,
    height: displayHeight.value ?? measuredSize.value.height,
  },
  targetPoint: props.targetPoint,
  stageSize: stageBounds.value,
}))

function startDrag(event) {
  if (event.button !== 0) return
  if (event.target?.closest?.('button')) return
  event.preventDefault()

  activePointerCleanup?.()
  isDragging.value = true

  const startX = event.clientX
  const startY = event.clientY
  const originX = clampedPosition.value.x
  const originY = clampedPosition.value.y
  const cardW = measuredSize.value.width || displayWidth.value
  const cardH = displayHeight.value ?? measuredSize.value.height

  function handlePointerMove(moveEvent) {
    const nextX = clamp(
      originX + (moveEvent.clientX - startX),
      STAGE_MARGIN,
      stageBounds.value.width - cardW - STAGE_MARGIN,
    )
    const nextY = clamp(
      originY + (moveEvent.clientY - startY),
      STAGE_MARGIN,
      stageBounds.value.height - cardH - STAGE_MARGIN,
    )
    userPosition.value = { x: nextX, y: nextY }
  }

  function stopDrag() {
    isDragging.value = false
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', stopDrag)
    window.removeEventListener('pointercancel', stopDrag)
    activePointerCleanup = null
  }

  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', stopDrag)
  window.addEventListener('pointercancel', stopDrag)
  activePointerCleanup = stopDrag
}

// 拖拽右下角手柄自定义弹窗基准宽高（缩放比例尺时仍按新基准平滑联动）
function startResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()

  activePointerCleanup?.()
  isResizing.value = true

  const startX = event.clientX
  const startY = event.clientY
  const startDisplayW = measuredSize.value.width || displayWidth.value
  const startDisplayH = displayHeight.value ?? measuredSize.value.height
  const scale = zoomScale.value || 1
  const maxAllowedW = Math.max(220, stageBounds.value.width - clampedPosition.value.x - STAGE_MARGIN)
  const maxAllowedH = Math.max(200, stageBounds.value.height - clampedPosition.value.y - STAGE_MARGIN)

  function handlePointerMove(moveEvent) {
    const nextDisplayW = clamp(startDisplayW + (moveEvent.clientX - startX), 210, Math.min(440, maxAllowedW))
    const nextDisplayH = clamp(startDisplayH + (moveEvent.clientY - startY), 196, Math.min(460, maxAllowedH))
    baseWidth.value = Math.round(clamp(nextDisplayW / scale, 210, 400))
    baseHeight.value = Math.round(clamp(nextDisplayH / scale, 196, 420))
  }

  function stopResize() {
    isResizing.value = false
    window.removeEventListener('pointermove', handlePointerMove)
    window.removeEventListener('pointerup', stopResize)
    window.removeEventListener('pointercancel', stopResize)
    activePointerCleanup = null
  }

  window.addEventListener('pointermove', handlePointerMove)
  window.addEventListener('pointerup', stopResize)
  window.addEventListener('pointercancel', stopResize)
  activePointerCleanup = stopResize
}

function resetSize() {
  baseWidth.value = DEFAULT_BASE_WIDTH
  baseHeight.value = null
  userPosition.value = { ...INITIAL_POSITION }
  requestAnimationFrame(measureCardSize)
}

onMounted(() => {
  measureCardSize()
  if (typeof ResizeObserver !== 'undefined' && cardEl.value) {
    resizeObserver = new ResizeObserver(measureCardSize)
    resizeObserver.observe(cardEl.value)
  }
})

onBeforeUnmount(() => {
  activePointerCleanup?.()
  activePointerCleanup = null
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div class="station-popover-overlay" aria-live="polite">
    <!-- 轻量虚线连线：从卡片最近边缘连向地图上的选中充电站 -->
    <svg
      v-if="wireLayout.visible"
      class="station-wire-svg"
      aria-hidden="true"
    >
      <path :d="wireLayout.wirePath" class="wire-halo" />
      <path
        :d="wireLayout.wirePath"
        class="wire-line"
        :style="{ stroke: accentColor }"
      />
      <circle
        :cx="wireLayout.anchorX"
        :cy="wireLayout.anchorY"
        r="3"
        class="wire-card-node"
        :style="{ stroke: accentColor }"
      />
      <circle
        :cx="wireLayout.tx"
        :cy="wireLayout.ty"
        r="4"
        class="wire-station-node"
        :style="{ fill: accentColor }"
      />
    </svg>

    <aside
      ref="cardEl"
      class="station-detail-card"
      :class="{ 'is-dragging': isDragging, 'is-resizing': isResizing }"
      :style="cardStyle"
      aria-label="充电站数据与排队时长"
    >
      <!-- 顶部精简地址与关闭栏（不重复展示左上角已有站名，按住可拖动） -->
      <header
        class="detail-head"
        title="按住可拖动卡片位置"
        @pointerdown="startDrag"
      >
        <p class="detail-address" :title="props.station.address || '当前选中站点'">
          <svg class="addr-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path
              d="M7 1.4a4.1 4.1 0 0 0-4.1 4.1c0 2.9 4.1 7.1 4.1 7.1s4.1-4.2 4.1-7.1A4.1 4.1 0 0 0 7 1.4Z"
              stroke="currentColor"
              stroke-width="1.25"
            />
            <circle cx="7" cy="5.5" r="1.4" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <span>{{ props.station.address || '排队与站点参数' }}</span>
        </p>
        <button
          type="button"
          class="detail-close-btn"
          aria-label="关闭站点详情"
          @click="emit('close')"
        >
          ×
        </button>
      </header>

      <!-- 核心焦点：符号化排队时长与负荷进度 -->
      <section class="queue-hero" :class="`is-${queueInfo.level}`">
        <div class="queue-top-row">
          <span class="queue-caption">
            <svg class="mini-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path
                d="M4 1.8h6M4 12.2h6M4.7 1.8v2.1c0 1.2 2.3 2.3 2.3 3.1s-2.3 1.9-2.3 3.1v2.1M9.3 1.8v2.1c0 1.2-2.3 2.3-2.3 3.1s2.3 1.9 2.3 3.1v2.1"
                stroke="currentColor"
                stroke-width="1.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            <span>排队 · {{ liveSnapshot.currentLabel }}</span>
          </span>
          <span class="queue-pill" :class="`is-${queueInfo.level}`">
            {{ queueInfo.label }}
          </span>
        </div>

        <div class="queue-main-row">
          <strong class="queue-duration">{{ queueInfo.displayValue }}</strong>
          <span v-if="liveSnapshot.currentLoadPct !== null" class="queue-load-text">
            <svg class="mini-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 9.8a5.2 5.2 0 1 1 9.6 0" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              <path d="M7 9.4 9.6 6.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <span>{{ liveSnapshot.currentLoadPct.toFixed(1) }}%</span>
          </span>
        </div>

        <div v-if="liveSnapshot.currentLoadPct !== null" class="load-track" aria-hidden="true">
          <div class="load-fill" :style="{ width: loadBarWidth }"></div>
          <span class="load-warn-mark" title="85% 高负荷警戒线"></span>
        </div>

        <p class="queue-subline">{{ queueInfo.detail }}</p>
      </section>

      <!-- 站点基础数据：2×2 符号化图标网格 -->
      <dl class="station-metrics">
        <div class="metric-item" :title="`${PERIOD_LABELS[props.timePeriod] || '当前'}电价`">
          <span class="metric-sym" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none">
              <path d="M5 3.5 8 7.5 11 3.5M4.8 8.2h6.4M4.8 10.6h6.4M8 7.5v5.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <div class="metric-content">
            <dt>{{ PERIOD_LABELS[props.timePeriod] || '当前' }}电价</dt>
            <dd>{{ formatPrice(props.station.currentPeriodPrice) }}</dd>
          </div>
        </div>

        <div class="metric-item" title="装机功率">
          <span class="metric-sym" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none">
              <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
            </svg>
          </span>
          <div class="metric-content">
            <dt>装机功率</dt>
            <dd>{{ formatPowerKw(props.station.installedPowerKw) }}</dd>
          </div>
        </div>

        <div class="metric-item" title="营业时间">
          <span class="metric-sym" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.3" />
              <path d="M8 4.8V8l2.2 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <div class="metric-content">
            <dt>营业时间</dt>
            <dd>{{ props.station.openingHours || '未知' }}</dd>
          </div>
        </div>

        <div class="metric-item" title="设备可用率">
          <span class="metric-sym" aria-hidden="true">
            <svg viewBox="0 0 16 16" fill="none">
              <path d="M8 2.2 12.8 4v3.7c0 2.9-2 5.2-4.8 6.1-2.8-.9-4.8-3.2-4.8-6.1V4L8 2.2Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              <path d="m5.8 8 1.5 1.5 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <div class="metric-content">
            <dt>可用率</dt>
            <dd>{{ formatAvailability(props.station.availabilityRate) }}</dd>
          </div>
        </div>
      </dl>

      <!-- 底部精简条：P 符号停车信息 + 情景估算 -->
      <footer class="detail-footer">
        <span class="footer-parking">
          <span class="parking-badge" aria-hidden="true">P</span>
          <span>{{ parkingSummaryText }}</span>
        </span>
        <span
          class="footer-scope"
          title="排队时长与在充枪位由 S02 分时负荷与 S04 站点参数估算，非实时桩端遥测"
        >
          情景估算
        </span>
      </footer>

      <!-- 右下角大小调节手柄（随比例尺缩放的同时支持手动调大小，双击复位） -->
      <div
        class="card-resize-handle"
        role="separator"
        aria-label="拖拉调整站点详情弹窗大小，双击恢复默认位置与尺寸"
        title="拖拉调整弹窗大小（双击复位至左侧默认尺寸）"
        @pointerdown="startResize"
        @dblclick="resetSize"
      >
        <svg class="resize-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M4.5 10.5 10.5 4.5M8 10.5 10.5 8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.station-popover-overlay {
  position: absolute;
  inset: 0;
  z-index: 13;
  pointer-events: none;
}

.station-wire-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}

.wire-halo {
  fill: none;
  stroke: rgba(255, 255, 255, 0.88);
  stroke-width: 3.2;
  stroke-dasharray: 4 3.5;
  stroke-linecap: round;
}

.wire-line {
  fill: none;
  stroke: #0f766e;
  stroke-width: 1.5;
  stroke-dasharray: 4 3.5;
  stroke-linecap: round;
}

.wire-card-node {
  fill: #ffffff;
  stroke: #0f766e;
  stroke-width: 1.6;
}

.wire-station-node {
  fill: #0f766e;
  stroke: #ffffff;
  stroke-width: 1.6;
}

.station-detail-card {
  --popover-accent: #0f766e;
  --popup-scale: 1;
  position: absolute;
  padding: calc(9px * var(--popup-scale)) calc(11px * var(--popup-scale)) calc(8px * var(--popup-scale));
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.97);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12), 0 2px 8px rgba(15, 23, 42, 0.04);
  backdrop-filter: blur(8px);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: calc(6px * var(--popup-scale));
  overflow: hidden;
  transition: width 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.station-detail-card.is-dragging,
.station-detail-card.is-resizing {
  transition: none;
  user-select: none;
  border-color: rgba(15, 118, 110, 0.4);
  box-shadow: 0 16px 38px rgba(15, 23, 42, 0.16), 0 4px 12px rgba(15, 23, 42, 0.06);
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: calc(8px * var(--popup-scale));
  cursor: grab;
}

.station-detail-card.is-dragging .detail-head {
  cursor: grabbing;
}

.detail-address {
  margin: 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: calc(11px * var(--popup-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.addr-icon {
  width: calc(12px * var(--popup-scale));
  height: calc(12px * var(--popup-scale));
  flex-shrink: 0;
  color: #0f766e;
}

.detail-close-btn {
  width: calc(22px * var(--popup-scale));
  height: calc(22px * var(--popup-scale));
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: calc(15px * var(--popup-scale));
  line-height: 1;
  color: #94a3b8;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.detail-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

/* 排队时长焦点卡 */
.queue-hero {
  padding: calc(6.5px * var(--popup-scale)) calc(9px * var(--popup-scale));
  border-radius: 9px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: calc(4px * var(--popup-scale));
}

.queue-hero.is-smooth {
  background: #f0fdfa;
  border-color: #ccfbf1;
}

.queue-hero.is-mild,
.queue-hero.is-busy {
  background: #fffbeb;
  border-color: #fde68a;
}

.queue-hero.is-congested {
  background: #fef2f2;
  border-color: #fecaca;
}

.queue-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.queue-caption {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: calc(10px * var(--popup-scale));
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.mini-sym {
  width: calc(11px * var(--popup-scale));
  height: calc(11px * var(--popup-scale));
  flex-shrink: 0;
  color: currentColor;
  opacity: 0.8;
}

.queue-pill {
  padding: 1px calc(6px * var(--popup-scale));
  border-radius: var(--radius-tag, 6px);
  font-size: calc(9.5px * var(--popup-scale));
  font-weight: 600;
  white-space: nowrap;
}

.queue-pill.is-smooth {
  background: rgba(15, 118, 110, 0.12);
  color: #0f766e;
}

.queue-pill.is-mild,
.queue-pill.is-busy {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

.queue-pill.is-congested {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

.queue-pill.is-closed,
.queue-pill.is-unknown {
  background: rgba(100, 116, 139, 0.14);
  color: #475569;
}

.queue-main-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.queue-duration {
  font-size: calc(14.5px * var(--popup-scale));
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary, #111827);
}

.queue-hero.is-smooth .queue-duration {
  color: #0f766e;
}

.queue-hero.is-mild .queue-duration,
.queue-hero.is-busy .queue-duration {
  color: #b45309;
}

.queue-hero.is-congested .queue-duration {
  color: #be123c;
}

.queue-hero.is-closed .queue-duration,
.queue-hero.is-unknown .queue-duration {
  color: #475569;
}

.queue-load-text {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: calc(10.5px * var(--popup-scale));
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.load-track {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: visible;
}

.load-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--popover-accent);
  transition: width 0.2s ease;
}

.load-warn-mark {
  position: absolute;
  left: 85%;
  top: -2px;
  width: 1.5px;
  height: 8px;
  border-radius: 1px;
  background: rgba(15, 23, 42, 0.32);
}

.queue-subline {
  margin: 0;
  font-size: calc(10px * var(--popup-scale));
  color: var(--text-muted, #6b7487);
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

/* 基础数据 2×2 符号化网格 */
.station-metrics {
  margin: 0;
  padding: 1px 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: calc(5.5px * var(--popup-scale)) calc(8px * var(--popup-scale));
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: calc(6px * var(--popup-scale));
}

.metric-sym {
  width: calc(22px * var(--popup-scale));
  height: calc(22px * var(--popup-scale));
  flex-shrink: 0;
  border-radius: 6px;
  background: #f1f5f9;
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: calc(13px * var(--popup-scale));
  height: calc(13px * var(--popup-scale));
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.metric-content dt {
  font-size: calc(9.5px * var(--popup-scale));
  color: var(--text-muted, #6b7487);
  line-height: 1.2;
}

.metric-content dd {
  margin: 0;
  font-size: calc(11px * var(--popup-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 底部精简条 */
.detail-footer {
  padding-top: calc(5px * var(--popup-scale));
  padding-right: 12px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: calc(10px * var(--popup-scale));
  color: #64748b;
}

.footer-parking {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.parking-badge {
  width: calc(15px * var(--popup-scale));
  height: calc(15px * var(--popup-scale));
  border-radius: 4px;
  background: #e2e8f0;
  color: #334155;
  font-size: calc(9.5px * var(--popup-scale));
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.footer-scope {
  flex-shrink: 0;
  color: #94a3b8;
}

.card-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: nwse-resize;
  border-radius: 4px;
  opacity: 0.72;
  transition: opacity 0.14s ease, color 0.14s ease, background-color 0.14s ease;
}

.card-resize-handle:hover {
  opacity: 1;
  color: #0f766e;
  background: rgba(15, 118, 110, 0.08);
}

.resize-icon {
  width: 11px;
  height: 11px;
}
</style>
