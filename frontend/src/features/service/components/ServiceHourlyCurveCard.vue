<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  getTimePeriodHourRange,
  hourToTimePeriod,
} from '../models/serviceHourlyCurve.js'

// 24 小时服务监控曲线卡（已集成原右下角「未来 1 小时预测」）：
// 1. 复用模块一 S02 24 小时分时充电需求，按跨日型共享峰值基准映射为情景负荷率（%）；
// 2. 在 24 小时柱线图上直接叠绘「当前时刻 → +1h 推演」蓝色高亮窗口、虚线外推段与 +15/+30/+45/+60 分钟步进节点；
// 3. 底栏直接承载当前负荷、+1h 推演负荷、环比变化与警戒状态，彻底去掉独立的右下角预测卡，避免视野割裂。

const props = defineProps({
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
    default: null,
  },
})

const emit = defineEmits(['change-time-period', 'change-hour'])

// DOM 引用与绘图舞台像素尺寸（由 ResizeObserver 同步，保证 SVG 1:1 渲染不拉伸变形）
const cardRef = ref(null)
const stageRef = ref(null)
const svgRef = ref(null)
const stageWidth = ref(860)
const stageHeight = ref(126)

const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 960,
  baseHeight: 204,
  minHeight: 152,
  maxHeight: 360,
  invertY: true,
})

// 当前锁定小时（0~23）、悬停预览小时、拖动与轮播状态
const selectedHour = ref(
  props.activeHour != null
    ? Math.max(0, Math.min(23, Math.floor(props.activeHour)))
    : getTimePeriodHourRange(props.timePeriod).defaultHour,
)
const hoveredHour = ref(null)
const dragging = ref(false)
const playing = ref(false)

let playTimer = null
let resizeObserver = null

// 同步外部受控时刻（例如点击左上角「情景实况」24 小时开闭方格条）
watch(
  () => props.activeHour,
  nextHour => {
    if (nextHour == null || !Number.isFinite(nextHour)) return
    const clamped = Math.max(0, Math.min(23, Math.floor(nextHour)))
    if (clamped !== selectedHour.value) {
      selectedHour.value = clamped
    }
  },
)

// 顶栏时段变化时，若当前锁定小时已落在该时段外，自动对齐到目标时段的代表时刻
watch(
  () => props.timePeriod,
  nextPeriod => {
    if (hourToTimePeriod(selectedHour.value) !== nextPeriod) {
      selectedHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
    }
  },
)

const seriesData = computed(() => buildServiceHourlySeries(props.dayType))

const activeHour = computed(() => (
  hoveredHour.value != null ? hoveredHour.value : selectedHour.value
))

const forecast = computed(() => (
  buildNextHourForecast(seriesData.value.hours, activeHour.value)
))

// 图表内边距（像素）
const PAD_LEFT = 32
const PAD_RIGHT = 16
const PAD_TOP = 24
const PAD_BOTTOM = 20

const plotWidth = computed(() => Math.max(180, stageWidth.value - PAD_LEFT - PAD_RIGHT))
const plotHeight = computed(() => Math.max(54, stageHeight.value - PAD_TOP - PAD_BOTTOM))

// 24 根柱子均匀分布在绘图区，左右各留半格边距防止首尾柱子贴边截断
function xAtHour(hourPos) {
  const step = plotWidth.value / 24
  return PAD_LEFT + (hourPos + 0.5) * step
}

function yAtPct(pct) {
  const clamped = Math.max(0, Math.min(100, pct))
  return PAD_TOP + (1 - clamped / 100) * plotHeight.value
}

const barWidth = computed(() => {
  const step = plotWidth.value / 24
  return Math.max(8, Math.min(22, step * 0.56))
})

const yGridLines = computed(() => (
  seriesData.value.yTicks.map(tick => ({
    tick,
    y: yAtPct(tick),
  }))
))

const xTicks = computed(() => [0, 6, 12, 18, 23].map(hour => ({
  hour,
  label: `${String(hour).padStart(2, '0')}:00`,
  x: xAtHour(hour),
})))

const warningLineY = computed(() => yAtPct(seriesData.value.warningThresholdPct))

// 24 根情景负荷柱：≤ 当前时刻为实色，> 当前时刻为浅色参考负荷
const hourBars = computed(() => {
  const baselineY = PAD_TOP + plotHeight.value
  const current = activeHour.value
  const halfBar = barWidth.value / 2
  return seriesData.value.hours.map(item => {
    const cx = xAtHour(item.hour)
    const y = yAtPct(item.loadPct)
    let state = 'future'
    if (item.hour < current) state = 'past'
    else if (item.hour === current) state = 'current'
    return {
      ...item,
      x: cx - halfBar,
      cx,
      y,
      width: barWidth.value,
      height: Math.max(2, baselineY - y),
      state,
    }
  })
})

// 00:00 至当前时刻 t 的情景负荷轨迹平滑曲线（Catmull-Rom 转三次贝塞尔并限制纵向不穿底）
const observedLinePath = computed(() => {
  const slice = seriesData.value.hours.slice(0, activeHour.value + 1)
  if (!slice.length) return ''
  const pts = slice.map(item => ({ x: xAtHour(item.hour), y: yAtPct(item.loadPct) }))
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
  const minY = PAD_TOP
  const maxY = PAD_TOP + plotHeight.value
  const clampY = y => Math.max(minY, Math.min(maxY, y))
  const parts = [`M ${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6)
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6)
    parts.push(
      `C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`,
    )
  }
  return parts.join(' ')
})

// 集成在时间曲线上的「+1h 推演」几何信息（高亮带、虚线外推段、+15/+30/+45/+60 分钟微节点、防重叠顶部气泡）
const forecastOverlay = computed(() => {
  const f = forecast.value
  if (!f) return null
  const startX = xAtHour(f.currentHour)
  const startY = yAtPct(f.currentLoadPct)
  const stepWidth = plotWidth.value / 24

  // 当前时刻顶部胶囊位置（限制不越出左右边界）
  const currentPillW = 46
  const maxRight = PAD_LEFT + plotWidth.value
  const currentPillX = Math.max(
    PAD_LEFT,
    Math.min(maxRight - currentPillW, startX - currentPillW / 2),
  )

  const forecastPillText = f.crossesMidnight
    ? `+1h 次日 ${f.nextShortLabel}`
    : `+1h 推演 · ${f.nextShortLabel}`
  const forecastPillW = f.crossesMidnight ? 92 : 96
  const gap = 6

  // 优先紧贴当前时刻胶囊右侧放置；靠近右端（21:00–23:00）时自动切到左侧避免裁切
  let forecastPillX = currentPillX + currentPillW + gap
  if (forecastPillX + forecastPillW > maxRight) {
    forecastPillX = Math.max(PAD_LEFT, currentPillX - forecastPillW - gap)
  }

  if (f.crossesMidnight) {
    return {
      crossesMidnight: true,
      startX,
      startY,
      endX: Math.min(maxRight, startX + stepWidth * 0.45),
      endY: yAtPct(f.nextLoadPct),
      bandX: startX - barWidth.value / 2,
      bandW: Math.min(maxRight - (startX - barWidth.value / 2), stepWidth * 0.85),
      microPoints: [],
      currentPillX,
      currentPillW,
      forecastPillX,
      forecastPillW,
      forecastPillText,
    }
  }

  const endX = xAtHour(f.nextHour)
  const endY = yAtPct(f.nextLoadPct)
  const microPoints = f.stepPoints.slice(0, 3).map(pt => ({
    ...pt,
    x: xAtHour(pt.hourPosition),
    y: yAtPct(pt.loadPct),
  }))

  return {
    crossesMidnight: false,
    startX,
    startY,
    endX,
    endY,
    bandX: startX,
    bandW: Math.max(10, endX - startX),
    microPoints,
    currentPillX,
    currentPillW,
    forecastPillX,
    forecastPillW,
    forecastPillText,
  }
})

const formattedDeltaPct = computed(() => {
  const delta = forecast.value?.deltaLoadPct ?? 0
  if (delta > 0) return `+${delta.toFixed(1)}%`
  if (delta < 0) return `${delta.toFixed(1)}%`
  return '0.0%'
})

// 15 分钟步进紧凑轨迹摘要（承接原右下角 1 小时预测折线的 4 节点读数）
const quarterStepSummary = computed(() => {
  const steps = forecast.value?.stepPoints || []
  return steps.map(pt => `${pt.label} ${pt.loadPct.toFixed(0)}%`).join(' → ')
})

function clientXToHour(clientX) {
  const svg = svgRef.value
  if (!svg) return selectedHour.value
  const rect = svg.getBoundingClientRect()
  if (!rect.width) return selectedHour.value
  const relX = ((clientX - rect.left) / rect.width) * stageWidth.value
  const ratio = (relX - PAD_LEFT) / plotWidth.value
  const idx = Math.floor(ratio * 24)
  return Math.max(0, Math.min(23, idx))
}

function commitHour(hour) {
  const safeHour = Math.max(0, Math.min(23, Math.floor(hour)))
  selectedHour.value = safeHour
  emit('change-hour', safeHour)
  const nextPeriod = hourToTimePeriod(safeHour)
  if (nextPeriod !== props.timePeriod) {
    emit('change-time-period', nextPeriod)
  }
}

function handlePointerDown(event) {
  stopPlayback()
  dragging.value = true
  const hour = clientXToHour(event.clientX)
  hoveredHour.value = hour
  commitHour(hour)
  event.currentTarget?.setPointerCapture?.(event.pointerId)
}

function handlePointerMove(event) {
  const hour = clientXToHour(event.clientX)
  hoveredHour.value = hour
  if (dragging.value) {
    commitHour(hour)
  }
}

function handlePointerUp(event) {
  if (dragging.value) {
    dragging.value = false
    event.currentTarget?.releasePointerCapture?.(event.pointerId)
  }
}

function handlePointerLeave() {
  if (!dragging.value) {
    hoveredHour.value = null
  }
}

function handleKeydown(event) {
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    stopPlayback()
    commitHour((selectedHour.value + 1) % 24)
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    stopPlayback()
    commitHour((selectedHour.value + 23) % 24)
  }
}

function stopPlayback() {
  playing.value = false
  if (playTimer !== null) {
    window.clearInterval(playTimer)
    playTimer = null
  }
}

function togglePlayback() {
  if (playing.value) {
    stopPlayback()
    return
  }
  playing.value = true
  playTimer = window.setInterval(() => {
    commitHour((selectedHour.value + 1) % 24)
  }, 900)
}

function syncStageSize() {
  const el = stageRef.value
  if (!el) return
  const width = Math.round(el.clientWidth)
  const height = Math.round(el.clientHeight)
  if (width >= 180) stageWidth.value = width
  if (height >= 80) stageHeight.value = height
}

onMounted(() => {
  syncStageSize()
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(syncStageSize)
    resizeObserver.observe(stageRef.value)
  }
})

onBeforeUnmount(() => {
  stopPlayback()
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
})
</script>

<template>
  <section
    ref="cardRef"
    class="service-curve-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="24 小时服务监控与未来 1 小时集成曲线"
  >
    <header class="curve-header">
      <div class="header-left">
        <h2 class="curve-title">24 小时服务监控</h2>
        <span class="day-badge">{{ seriesData.dayTypeLabel }}</span>
        <span
          v-if="forecast"
          class="inline-forecast-chip"
          :class="`is-${forecast.statusLevel}`"
          :title="`+1h 推演：${forecast.currentLabel} → ${forecast.nextLabel}（${forecast.trendLabel}）`"
        >
          +1h：{{ forecast.currentLabel }} → {{ forecast.nextLabel }} · {{ forecast.trendLabel }}
        </span>
      </div>

      <div class="header-right">
        <div class="curve-legend" aria-label="曲线图例">
          <span class="legend-item">
            <span class="legend-swatch is-bar" aria-hidden="true"></span>
            <span>负荷</span>
          </span>
          <span class="legend-item">
            <span class="legend-swatch is-line" aria-hidden="true"></span>
            <span>负荷轨迹</span>
          </span>
          <span class="legend-item">
            <span class="legend-swatch is-threshold" aria-hidden="true"></span>
            <span>警戒阈值</span>
          </span>
          <span class="legend-item">
            <span class="legend-swatch is-forecast" aria-hidden="true"></span>
            <span>+1h 推演</span>
          </span>
        </div>

        <div class="scope-switch" role="group" aria-label="统计范围">
          <button
            type="button"
            class="scope-btn"
            disabled
            title="单站负荷曲线将在 S1 接入站点明细后启用"
          >
            单站
          </button>
          <button type="button" class="scope-btn is-active" aria-pressed="true">
            全区
          </button>
        </div>

        <button
          type="button"
          class="play-btn"
          :class="{ 'is-playing': playing }"
          @click="togglePlayback"
        >
          <svg
            v-if="playing"
            class="play-icon"
            viewBox="0 0 12 12"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M4 2.5v7M8 2.5v7" />
          </svg>
          <svg
            v-else
            class="play-icon"
            viewBox="0 0 12 12"
            width="11"
            height="11"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M3.2 2.2 9.5 6l-6.3 3.8V2.2Z" />
          </svg>
          <span>{{ playing ? '暂停' : '播放' }}</span>
        </button>
      </div>
    </header>

    <div
      ref="stageRef"
      class="chart-stage"
      tabindex="0"
      role="slider"
      aria-label="24 小时服务监控时刻游标"
      :aria-valuemin="0"
      :aria-valuemax="23"
      :aria-valuenow="activeHour"
      :aria-valuetext="`${forecast?.currentLabel || '09:00'}，当前负荷 ${forecast?.currentLoadPct ?? 0}%，未来1小时 ${forecast?.nextLoadPct ?? 0}%`"
      @keydown="handleKeydown"
    >
      <svg
        ref="svgRef"
        class="chart-svg"
        :viewBox="`0 0 ${stageWidth} ${stageHeight}`"
        @pointerdown="handlePointerDown"
        @pointermove="handlePointerMove"
        @pointerup="handlePointerUp"
        @pointercancel="handlePointerUp"
        @pointerleave="handlePointerLeave"
      >
        <!-- 水平网格线与百分比刻度 -->
        <g class="grid-layer">
          <line
            v-for="row in yGridLines"
            :key="row.tick"
            :x1="PAD_LEFT"
            :x2="PAD_LEFT + plotWidth"
            :y1="row.y"
            :y2="row.y"
            class="grid-line"
          />
          <text
            v-for="row in yGridLines"
            :key="`label-${row.tick}`"
            :x="PAD_LEFT - 6"
            :y="row.y + 3"
            text-anchor="end"
            class="axis-tick"
          >
            {{ row.tick }}
          </text>
          <text :x="PAD_LEFT - 6" :y="PAD_TOP - 8" text-anchor="end" class="axis-unit">%</text>
        </g>

        <!-- 集成的 +1h 预测窗口高亮带（t → t+1） -->
        <rect
          v-if="forecastOverlay"
          :x="forecastOverlay.bandX"
          :y="PAD_TOP"
          :width="forecastOverlay.bandW"
          :height="plotHeight"
          rx="4"
          class="forecast-window-band"
        />

        <!-- 24 小时情景负荷柱 -->
        <g class="bars-layer">
          <rect
            v-for="bar in hourBars"
            :key="bar.hour"
            :x="bar.x"
            :y="bar.y"
            :width="bar.width"
            :height="bar.height"
            rx="2.5"
            class="hour-bar"
            :class="`is-${bar.state}`"
          />
        </g>

        <!-- 高负荷警戒阈值线（85%） -->
        <g class="threshold-layer">
          <line
            :x1="PAD_LEFT"
            :x2="PAD_LEFT + plotWidth"
            :y1="warningLineY"
            :y2="warningLineY"
            class="threshold-line"
          />
          <text
            :x="PAD_LEFT + plotWidth - 2"
            :y="warningLineY - 4"
            text-anchor="end"
            class="threshold-label"
          >
            阈值 {{ seriesData.warningThresholdPct }}%
          </text>
        </g>

        <!-- 00:00 至当前时刻的负荷轨迹曲线 -->
        <path
          v-if="observedLinePath"
          :d="observedLinePath"
          class="observed-line"
          fill="none"
        />

        <!-- 集成在时间曲线上的 +1h 虚线预测段与 15/30/45/60 分钟节点 -->
        <g v-if="forecastOverlay" class="forecast-layer">
          <line
            :x1="forecastOverlay.startX"
            :y1="forecastOverlay.startY"
            :x2="forecastOverlay.endX"
            :y2="forecastOverlay.endY"
            class="forecast-dashed-line"
          />

          <!-- +15 / +30 / +45 分钟内插微节点 -->
          <circle
            v-for="pt in forecastOverlay.microPoints"
            :key="pt.offsetMinutes"
            :cx="pt.x"
            :cy="pt.y"
            r="2.4"
            class="forecast-micro-dot"
          />

          <!-- 当前时刻圆点 -->
          <circle
            :cx="forecastOverlay.startX"
            :cy="forecastOverlay.startY"
            r="4.2"
            class="current-point-dot"
          />

          <!-- +1h 目标时刻圆点 -->
          <circle
            :cx="forecastOverlay.endX"
            :cy="forecastOverlay.endY"
            r="4.2"
            class="forecast-end-dot"
          />

          <!-- 顶部当前时刻气泡 -->
          <rect
            :x="forecastOverlay.currentPillX"
            :y="2"
            :width="forecastOverlay.currentPillW"
            :height="17"
            rx="5"
            class="pill-bg-current"
          />
          <text
            :x="forecastOverlay.currentPillX + forecastOverlay.currentPillW / 2"
            :y="13.5"
            text-anchor="middle"
            class="pill-text-current"
          >
            {{ forecast.currentLabel }}
          </text>

          <!-- 顶部 +1h 推演气泡 -->
          <rect
            :x="forecastOverlay.forecastPillX"
            :y="2"
            :width="forecastOverlay.forecastPillW"
            :height="17"
            rx="5"
            class="pill-bg-forecast"
          />
          <text
            :x="forecastOverlay.forecastPillX + forecastOverlay.forecastPillW / 2"
            :y="13.5"
            text-anchor="middle"
            class="pill-text-forecast"
          >
            {{ forecastOverlay.forecastPillText }}
          </text>
        </g>

        <!-- 底部 X 轴整点刻度 -->
        <g class="x-axis-layer">
          <text
            v-for="tick in xTicks"
            :key="tick.hour"
            :x="tick.x"
            :y="stageHeight - 4"
            text-anchor="middle"
            class="axis-tick"
          >
            {{ tick.label }}
          </text>
        </g>
      </svg>
    </div>

    <!-- 集成底栏：将原右下角 1 小时预测卡的核心指标与 15 分钟步进趋势收敛到曲线底部 -->
    <footer v-if="forecast" class="curve-footer">
      <div class="footer-metrics">
        <span class="metric-pill is-current">
          {{ forecast.currentLabel }} · 当前负荷 <strong>{{ forecast.currentLoadPct.toFixed(1) }}%</strong>
          <em class="metric-sub">（{{ forecast.currentHundreds.toFixed(2) }} 百辆/时）</em>
        </span>

        <span class="metric-pill is-forecast">
          {{ forecast.nextLabel }} · +1h 推演 <strong>{{ forecast.nextLoadPct.toFixed(1) }}%</strong>
          <em class="metric-delta" :class="`is-${forecast.trendDirection}`">{{ formattedDeltaPct }}</em>
        </span>

        <span class="step-summary" :title="`未来 1 小时 15 分钟步进推演：${quarterStepSummary}`">
          {{ quarterStepSummary }}
        </span>

        <span class="status-tag" :class="`is-${forecast.statusLevel}`">
          {{ forecast.statusLabel }}
        </span>
      </div>

      <span class="footer-footnote">
        浅色柱为情景参考 · 负荷率按 S02 基准估算，非实时遥测
      </span>
    </footer>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拽调节 24 小时服务监控曲线高度"
      title="上下拖拽调节曲线卡片高度（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <svg viewBox="0 0 12 12" class="resize-icon" aria-hidden="true">
        <path d="M10.5 2.5 2.5 10.5M10.5 6.5 6.5 10.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      </svg>
    </div>
  </section>
</template>

<style scoped>
.service-curve-card {
  --card-scale: 1;
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px 10px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: var(--surface-card, #ffffff);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  min-width: 0;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}

.service-curve-card.is-resizing {
  user-select: none;
  border-color: var(--accent, #0f766e);
  box-shadow: 0 8px 24px rgba(15, 118, 110, 0.12);
}

.curve-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: nowrap;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.curve-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  flex-shrink: 0;
}

.day-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  flex-shrink: 0;
}

/* 签名式推演状态读数：6px 微圆点 + 等宽时标，替代 999px 彩色胶囊 */
.inline-forecast-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 20px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.inline-forecast-chip::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent, #0f766e);
  flex-shrink: 0;
}

.inline-forecast-chip.is-exceed {
  color: #b91c1c;
}

.inline-forecast-chip.is-exceed::before {
  background: #dc2626;
}

.inline-forecast-chip.is-caution {
  color: #b45309;
}

.inline-forecast-chip.is-caution::before {
  background: #d97706;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.curve-legend {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 11px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.legend-swatch {
  display: inline-block;
  flex-shrink: 0;
}

.legend-swatch.is-bar {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: #d97706;
}

.legend-swatch.is-line {
  width: 12px;
  height: 2px;
  border-radius: 1px;
  background: var(--accent, #0f766e);
}

.legend-swatch.is-threshold {
  width: 12px;
  height: 0;
  border-top: 1.5px dashed #dc2626;
}

.legend-swatch.is-forecast {
  width: 12px;
  height: 0;
  border-top: 2px dashed var(--accent, #0f766e);
}

.scope-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-raised, #f1f5f9);
}

.scope-btn {
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  cursor: pointer;
}

.scope-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.scope-btn.is-active {
  background: var(--surface-card, #ffffff);
  font-weight: 600;
  color: var(--text-primary, #111827);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.play-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-card, #ffffff);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.15s var(--ease-out, ease),
    border-color 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease);
}

.play-btn:hover {
  background: var(--surface-subtle, #f8fafc);
  border-color: rgba(15, 23, 42, 0.24);
  color: var(--text-primary, #111827);
}

.play-btn.is-playing {
  background: var(--accent-soft, rgba(15, 118, 110, 0.08));
  border-color: var(--accent, #0f766e);
  color: var(--accent, #0f766e);
}

.play-icon {
  flex-shrink: 0;
}

.chart-stage {
  width: 100%;
  height: 132px;
  min-height: 88px;
  flex: 1 1 auto;
  position: relative;
  user-select: none;
  touch-action: none;
  outline: none;
}

.card-resize-handle {
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 15px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: ns-resize;
  border-radius: 4px;
  opacity: 0.65;
  transition: opacity 0.15s var(--ease-out, ease), color 0.15s var(--ease-out, ease);
}

.card-resize-handle:hover {
  opacity: 1;
  color: var(--accent, #0f766e);
}

.resize-icon {
  width: 11px;
  height: 11px;
}

.chart-stage:focus-visible {
  outline: 2px solid var(--accent, #0f766e);
  outline-offset: 2px;
  border-radius: 8px;
}

.chart-svg {
  display: block;
  width: 100%;
  height: 100%;
  cursor: pointer;
}

.grid-line {
  stroke: #e2e8f0;
  stroke-width: 1;
}

.axis-tick,
.axis-unit {
  font-size: 10.5px;
  fill: #64748b;
  font-family: var(--font-mono);
}

.forecast-window-band {
  fill: rgba(15, 118, 110, 0.08);
  stroke: rgba(15, 118, 110, 0.24);
  stroke-width: 1;
}

.hour-bar.is-past {
  fill: #e8a85c;
}

.hour-bar.is-current {
  fill: #d97706;
  stroke: #b45309;
  stroke-width: 1;
}

.hour-bar.is-future {
  fill: #f3e8d8;
}

.threshold-line {
  stroke: #dc2626;
  stroke-width: 1.25;
  stroke-dasharray: 4 3;
  opacity: 0.85;
}

.threshold-label {
  font-size: 10.5px;
  font-weight: 600;
  fill: #dc2626;
}

.observed-line {
  stroke: #0f766e;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.forecast-dashed-line {
  stroke: #0f766e;
  stroke-width: 1.85;
  stroke-dasharray: 4 3;
  stroke-linecap: round;
}

.forecast-micro-dot {
  fill: #ffffff;
  stroke: #0f766e;
  stroke-width: 1.5;
}

.current-point-dot {
  fill: #ffffff;
  stroke: #d97706;
  stroke-width: 2.2;
}

.forecast-end-dot {
  fill: #0f766e;
  stroke: #ffffff;
  stroke-width: 1.8;
}

.pill-bg-current {
  fill: #fffbeb;
  stroke: rgba(217, 119, 6, 0.36);
  stroke-width: 1;
}

.pill-text-current {
  font-size: 10.5px;
  font-weight: 600;
  fill: #b45309;
  font-family: var(--font-mono);
}

.pill-bg-forecast {
  fill: #f0fdfa;
  stroke: rgba(15, 118, 110, 0.32);
  stroke-width: 1;
}

.pill-text-forecast {
  font-size: 10.5px;
  font-weight: 600;
  fill: #0f766e;
  font-family: var(--font-mono);
}

.curve-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 6px;
  border-top: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
}

.footer-metrics {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}

/* 底栏指标读数：去掉两个彩色框对撞，改为带 6px 状态圆点的等宽仪表读数 */
.metric-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  font-size: 11.5px;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.metric-pill strong {
  font-weight: 600;
  color: var(--text-primary, #111827);
}

.metric-pill::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.metric-pill.is-current::before {
  background: #d97706;
}

.metric-pill.is-forecast::before {
  background: var(--accent, #0f766e);
}

.metric-sub {
  font-style: normal;
  font-size: 11px;
  color: var(--text-muted, #6b7487);
}

.metric-delta {
  font-style: normal;
  font-weight: 600;
  margin-left: 2px;
}

.metric-delta.is-up {
  color: #dc2626;
}

.metric-delta.is-down {
  color: #0f766e;
}

.metric-delta.is-flat {
  color: var(--text-secondary, #4b5565);
}

.step-summary {
  font-size: 11px;
  color: var(--text-muted, #6b7487);
  font-family: var(--font-mono);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-tag {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--radius-tag, 6px);
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.status-tag.is-normal {
  background: #f0fdfa;
  border-color: rgba(15, 118, 110, 0.22);
  color: #0f766e;
}

.status-tag.is-caution {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.24);
  color: #b45309;
}

.status-tag.is-exceed {
  background: #fef2f2;
  border-color: rgba(220, 38, 38, 0.24);
  color: #b91c1c;
}

.footer-footnote {
  font-size: 11px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  flex-shrink: 0;
}

@media (max-width: 1360px) {
  .metric-sub,
  .step-summary {
    display: none;
  }
}

@media (max-height: 860px) {
  .service-curve-card {
    padding: 8px 14px 8px;
    gap: 4px;
  }

  .chart-stage {
    height: 108px;
  }
}
</style>
