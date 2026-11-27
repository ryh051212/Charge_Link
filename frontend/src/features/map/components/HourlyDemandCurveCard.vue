<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useResizableCard } from '../../service/composables/useResizableCard.js'
import {
  getDistrictHourlyDemandCurve,
  getGridHourlyDemandCurve,
  getTimePeriodHourRange,
  hourToTimePeriod,
} from '../models/gridDemand.js'

// Atlas × Felt 风格「需求分析」底部双形态 24 小时悬浮时间轴与曲线面板：
// 1. 默认收起为 52px 居中悬浮时间轴胶囊（播放 + 工作日/周末 + 24h 需求微柱 + 读数 + 展开按钮），释放全屏地图视野；
// 2. 点击「24h 需求」或右侧网格抽屉「展开完整分析 ↗」升起 238px 悬浮分析面板（自动避让左悬浮岛、右网格抽屉与右下角图例）；
// 3. 完整保留 S04 五类功能区平滑堆叠面积、总需求折线、格内/全区口径切换、游标拖拽、键盘步进与轮播，并在卸载时清理定时器与观察器。

const props = defineProps({
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  selectedGrid: {
    type: Object,
    default: null,
  },
  gridDetail: {
    type: Object,
    default: null,
  },
  hasRightDrawer: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['change-time-period', 'change-day-type'])

const cardRef = ref(null)
const stageRef = ref(null)
const svgRef = ref(null)
const stageWidth = ref(680)
const stageHeight = ref(116)

const expanded = ref(false)
const chartScope = ref(props.selectedGrid ? 'grid' : 'district')
const selectedHour = ref(getTimePeriodHourRange(props.timePeriod).defaultHour)
const hoveredHour = ref(null)
const hoveredCategoryId = ref('')
const dragging = ref(false)
const playing = ref(false)

let playTimer = null
let resizeObserver = null

const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 760,
  baseHeight: 238,
  minHeight: 196,
  maxHeight: 360,
  invertY: true,
})

watch(
  () => props.selectedGrid?.gridId || '',
  nextGridId => {
    chartScope.value = nextGridId ? 'grid' : 'district'
  },
)

const hasGridCurveData = computed(() => Boolean(props.selectedGrid && props.gridDetail?.poisLoaded))
const isGridMode = computed(() => chartScope.value === 'grid' && hasGridCurveData.value)

watch(
  () => props.timePeriod,
  nextPeriod => {
    if (hourToTimePeriod(selectedHour.value) !== nextPeriod) {
      selectedHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
    }
  },
)

const curveData = computed(() => (
  isGridMode.value
    ? getGridHourlyDemandCurve(props.gridDetail, props.dayType)
    : getDistrictHourlyDemandCurve(props.dayType)
))

const activeHour = computed(() => (
  hoveredHour.value != null ? hoveredHour.value : selectedHour.value
))

const activeHourData = computed(() => (
  curveData.value.hours[activeHour.value] || curveData.value.hours[0]
))

// 底部悬浮时间轴 24h 微柱归一化高度
const dockBars = computed(() => {
  const hours = curveData.value.hours || []
  const maxVal = Math.max(0.01, ...hours.map(h => h.totalHundreds || 0))
  const peakHour = curveData.value.peakHour?.hour
  return hours.map(h => ({
    ...h,
    heightPct: Math.max(14, Math.round(((h.totalHundreds || 0) / maxVal) * 100)),
    isPeak: h.hour === peakHour,
  }))
})

const PAD_LEFT = 32
const PAD_RIGHT = 12
const PAD_TOP = 18
const PAD_BOTTOM = 18

const plotWidth = computed(() => Math.max(160, stageWidth.value - PAD_LEFT - PAD_RIGHT))
const plotHeight = computed(() => Math.max(52, stageHeight.value - PAD_TOP - PAD_BOTTOM))

function xAtHour(hour) {
  return PAD_LEFT + (hour / 23) * plotWidth.value
}

function yAtHundreds(val) {
  const clamped = Math.max(0, Math.min(curveData.value.yMaxHundreds, val))
  return PAD_TOP + (1 - clamped / curveData.value.yMaxHundreds) * plotHeight.value
}

function buildSmoothLinePath(points, minY, maxY) {
  if (!points.length) return ''
  if (points.length === 1) return `M ${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`
  const clampY = y => Math.max(minY, Math.min(maxY, y))
  const parts = [`M ${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`]
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6)
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6)
    parts.push(
      `C ${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`,
    )
  }
  return parts.join(' ')
}

function buildSmoothAreaPath(topPoints, bottomPoints, minY, maxY) {
  if (!topPoints.length || topPoints.length !== bottomPoints.length) return ''
  const topCmd = buildSmoothLinePath(topPoints, minY, maxY)
  const reversedBottom = [...bottomPoints].reverse()
  const bottomCmd = buildSmoothLinePath(reversedBottom, minY, maxY)
  const bottomStart = reversedBottom[0]
  const bottomPathAfterMove = bottomCmd.replace(/^M\s+[^ ]+\s*/, '')
  return `${topCmd} L ${bottomStart.x.toFixed(1)},${bottomStart.y.toFixed(1)} ${bottomPathAfterMove} Z`
}

const yGridLines = computed(() => (
  curveData.value.yTicks.map(tick => ({
    tick,
    y: yAtHundreds(tick),
  }))
))

const xTicks = computed(() => [
  { hour: 0, label: '00:00', anchor: 'start', x: xAtHour(0) },
  { hour: 6, label: '06:00', anchor: 'middle', x: xAtHour(6) },
  { hour: 12, label: '12:00', anchor: 'middle', x: xAtHour(12) },
  { hour: 18, label: '18:00', anchor: 'middle', x: xAtHour(18) },
  { hour: 23, label: '23:00', anchor: 'end', x: xAtHour(23) },
])

const periodDividers = computed(() => [6, 12, 18].map(hour => ({
  hour,
  x: xAtHour(hour),
})))

const activePeriodBand = computed(() => {
  const { startHour, endHour } = getTimePeriodHourRange(props.timePeriod)
  const xStart = startHour === 0 ? PAD_LEFT : xAtHour(startHour - 0.5)
  const xEnd = endHour === 23 ? PAD_LEFT + plotWidth.value : xAtHour(endHour + 0.5)
  return {
    x: xStart,
    width: Math.max(12, xEnd - xStart),
  }
})

const stackedAreaPaths = computed(() => {
  const hours = curveData.value.hours
  const minY = PAD_TOP
  const maxY = PAD_TOP + plotHeight.value
  return curveData.value.categories.map((cat, layerIdx) => {
    const topPoints = hours.map((h, i) => ({
      x: xAtHour(i),
      y: yAtHundreds(h.layers[layerIdx]?.y1 ?? 0),
    }))
    const bottomPoints = hours.map((h, i) => ({
      x: xAtHour(i),
      y: yAtHundreds(h.layers[layerIdx]?.y0 ?? 0),
    }))
    return {
      ...cat,
      d: buildSmoothAreaPath(topPoints, bottomPoints, minY, maxY),
    }
  })
})

const totalLinePath = computed(() => {
  const minY = PAD_TOP
  const maxY = PAD_TOP + plotHeight.value
  const pts = curveData.value.hours.map((h, i) => ({
    x: xAtHour(i),
    y: yAtHundreds(h.totalHundreds),
  }))
  return buildSmoothLinePath(pts, minY, maxY)
})

const cursorGeometry = computed(() => {
  const hour = activeHour.value
  const item = activeHourData.value
  const x = xAtHour(hour)
  const y = yAtHundreds(item?.totalHundreds ?? 0)
  const pillWidth = 42
  const pillX = Math.max(PAD_LEFT, Math.min(PAD_LEFT + plotWidth.value - pillWidth, x - pillWidth / 2))
  return { x, y, pillX, pillWidth }
})

const peakGeometry = computed(() => {
  const peak = curveData.value.peakHour
  if (!peak) return null
  const x = xAtHour(peak.hour)
  const y = yAtHundreds(peak.totalHundreds)
  const pillWidth = 96
  const minX = PAD_LEFT
  const maxX = Math.max(PAD_LEFT, PAD_LEFT + plotWidth.value - pillWidth)
  let pillX = Math.max(minX, Math.min(maxX, x - pillWidth / 2))

  const cur = cursorGeometry.value
  const safeGap = 6
  const overlapsCursor = candidateX =>
    !(candidateX + pillWidth + safeGap <= cur.pillX || candidateX >= cur.pillX + cur.pillWidth + safeGap)

  let showPill = true
  if (Math.abs(activeHour.value - peak.hour) <= 1) {
    showPill = false
  } else if (overlapsCursor(pillX)) {
    const rightCandidate = cur.pillX + cur.pillWidth + safeGap
    const leftCandidate = cur.pillX - pillWidth - safeGap
    if (peak.hour > activeHour.value && rightCandidate <= maxX && !overlapsCursor(rightCandidate)) {
      pillX = rightCandidate
    } else if (peak.hour < activeHour.value && leftCandidate >= minX && !overlapsCursor(leftCandidate)) {
      pillX = leftCandidate
    } else {
      showPill = false
    }
  }

  return {
    x,
    y,
    pillX,
    pillWidth,
    showPill,
    label: `峰值 ${peak.label} · ${peak.totalHundreds.toFixed(2)}`,
  }
})

const SHORT_LEGEND_LABELS = {
  residential: '居住',
  work: '工作',
  commercial: '购物',
  leisure: '休闲',
  public_service: '公服',
}

function resolveHourFromPointerEvent(event) {
  const svgEl = svgRef.value
  if (!svgEl) return null
  const rect = svgEl.getBoundingClientRect()
  if (!rect.width) return null
  const relX = event.clientX - rect.left
  const ratio = (relX - PAD_LEFT) / plotWidth.value
  const clamped = Math.max(0, Math.min(1, ratio))
  return Math.round(clamped * 23)
}

function commitHourSelection(nextHour) {
  const safeHour = Math.max(0, Math.min(23, Math.round(nextHour)))
  selectedHour.value = safeHour
  const nextPeriod = hourToTimePeriod(safeHour)
  if (nextPeriod !== props.timePeriod) {
    emit('change-time-period', nextPeriod)
  }
}

function stopPlayback() {
  playing.value = false
  if (playTimer != null) {
    window.clearInterval(playTimer)
    playTimer = null
  }
}

function handlePointerDown(event) {
  stopPlayback()
  dragging.value = true
  const hour = resolveHourFromPointerEvent(event)
  if (hour != null) {
    hoveredHour.value = hour
    commitHourSelection(hour)
  }
  event.currentTarget?.setPointerCapture?.(event.pointerId)
}

function handlePointerMove(event) {
  const hour = resolveHourFromPointerEvent(event)
  if (hour == null) return
  hoveredHour.value = hour
  if (dragging.value) {
    commitHourSelection(hour)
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

function handleKeyDown(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  stopPlayback()
  const delta = event.key === 'ArrowRight' ? 1 : -1
  commitHourSelection((selectedHour.value + delta + 24) % 24)
}

function togglePlay() {
  if (playing.value) {
    stopPlayback()
    return
  }
  playing.value = true
  playTimer = window.setInterval(() => {
    commitHourSelection((selectedHour.value + 1) % 24)
  }, 650)
}

function syncStageSize() {
  const el = stageRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  if (rect.width > 120 && rect.height > 48) {
    stageWidth.value = Math.round(rect.width)
    stageHeight.value = Math.round(rect.height)
  }
}

watch(expanded, isExp => {
  if (isExp) {
    requestAnimationFrame(() => {
      syncStageSize()
      if (stageRef.value && resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver.observe(stageRef.value)
      }
    })
  }
})

// 暴露给右侧网格抽屉「展开完整分析 ↗」
function openExpandedGridView() {
  if (props.selectedGrid) {
    chartScope.value = 'grid'
  }
  expanded.value = true
}

defineExpose({
  openExpandedGridView,
})

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(syncStageSize)
    if (stageRef.value) resizeObserver.observe(stageRef.value)
  }
})

onBeforeUnmount(() => {
  stopPlayback()
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <!-- 形态 A（默认）：Atlas 居中悬浮时间轴胶囊（高 52px，不压迫地图画布） -->
  <section
    v-if="!expanded"
    class="floating-time-dock"
    aria-label="24 小时充电需求悬浮时间轴"
  >
    <button
      type="button"
      class="dock-play-btn"
      :class="{ 'is-playing': playing }"
      :title="playing ? '暂停 24 小时需求轮播' : '播放 24 小时需求演进'"
      :aria-label="playing ? '暂停轮播' : '开始播放'"
      @click="togglePlay"
    >
      <svg v-if="playing" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      <svg v-else viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3.5 2.2 9.8 6l-6.3 3.8V2.2Z" fill="currentColor" />
      </svg>
    </button>

    <div class="dock-day-switch" role="group" aria-label="日型切换">
      <button
        type="button"
        class="dock-day-btn"
        :class="{ 'is-active': props.dayType === 'weekday' }"
        @click="emit('change-day-type', 'weekday')"
      >
        工作日
      </button>
      <button
        type="button"
        class="dock-day-btn"
        :class="{ 'is-active': props.dayType === 'weekend' }"
        @click="emit('change-day-type', 'weekend')"
      >
        周末
      </button>
    </div>

    <div class="dock-mini-bars" role="group" aria-label="24 小时需求快速滑轨">
      <button
        v-for="item in dockBars"
        :key="`dock-${item.hour}`"
        type="button"
        class="dock-bar-btn"
        :class="{ 'is-active': item.hour === activeHour, 'is-peak': item.isPeak }"
        :title="`${item.label} · ${item.totalHundreds.toFixed(2)} ${curveData.unitLabel}`"
        @click="commitHourSelection(item.hour)"
      >
        <span class="dock-bar-fill" :style="{ height: `${item.heightPct}%` }"></span>
      </button>
    </div>

    <div class="dock-readout">
      <strong class="dock-clock">{{ activeHourData?.label || '09:00' }}</strong>
      <span class="dock-val">
        {{ activeHourData?.totalHundreds?.toFixed(2) ?? '—' }}
        <small>{{ curveData.unitLabel }}</small>
      </span>
    </div>

    <button
      type="button"
      class="dock-expand-btn"
      @click="expanded = true"
    >
      <span>24h 需求</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </section>

  <!-- 形态 B（展开）：Atlas 悬浮 24 小时五类功能区堆叠需求分析面板 -->
  <section
    v-else
    ref="cardRef"
    class="demand-curve-card"
    :class="{ 'is-resizing': isResizing, 'has-right-drawer': props.hasRightDrawer }"
    :style="resizableStyle"
    aria-label="24 小时需求变化曲线面板"
  >
    <div
      class="top-resize-strip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整 24 小时需求曲线高度，双击恢复默认"
      title="拖动调整面板高度（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <span class="top-resize-pill"></span>
    </div>

    <header class="curve-head">
      <div class="curve-head-left">
        <h3 class="curve-title">24 小时需求曲线</h3>
        <span class="scope-badge" :class="{ 'is-grid': isGridMode }">
          {{ isGridMode ? props.selectedGrid.gridId : '全区' }}
        </span>
        <div
          v-if="hasGridCurveData"
          class="scope-switch"
          role="tablist"
          aria-label="24 小时曲线口径切换"
        >
          <button
            type="button"
            role="tab"
            class="scope-btn"
            :class="{ 'is-active': chartScope === 'grid' }"
            :aria-selected="chartScope === 'grid'"
            @click="chartScope = 'grid'"
          >
            格内
          </button>
          <button
            type="button"
            role="tab"
            class="scope-btn"
            :class="{ 'is-active': chartScope === 'district' }"
            :aria-selected="chartScope === 'district'"
            @click="chartScope = 'district'"
          >
            全区
          </button>
        </div>
        <span class="cursor-pill">
          {{ activeHourData.label }} · {{ activeHourData.totalHundreds.toFixed(2) }} {{ curveData.unitLabel }}
        </span>
      </div>

      <div class="curve-head-right">
        <div class="curve-legend" aria-label="功能区堆叠图例">
          <span
            v-for="cat in curveData.categories"
            :key="cat.id"
            class="legend-item"
            :class="{ 'is-dimmed': hoveredCategoryId && hoveredCategoryId !== cat.id }"
            @mouseenter="hoveredCategoryId = cat.id"
            @mouseleave="hoveredCategoryId = ''"
          >
            <i class="legend-dot" :style="{ backgroundColor: cat.color }" aria-hidden="true"></i>
            <span>{{ SHORT_LEGEND_LABELS[cat.id] || cat.label }}</span>
          </span>
        </div>

        <button
          type="button"
          class="play-btn"
          :class="{ 'is-playing': playing }"
          @click="togglePlay"
        >
          <svg v-if="playing" class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
          <svg v-else class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M3.4 2.2 9.5 6l-6.1 3.8V2.2Z" fill="currentColor" />
          </svg>
          <span>{{ playing ? '暂停' : '播放' }}</span>
        </button>

        <button
          type="button"
          class="collapse-dock-btn"
          title="收起为底部悬浮时间轴"
          aria-label="收起 24 小时需求曲线"
          @click="expanded = false"
        >
          <span>收起</span>
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <div ref="stageRef" class="curve-stage">
      <svg
        ref="svgRef"
        class="curve-svg"
        :viewBox="`0 0 ${stageWidth} ${stageHeight}`"
        role="slider"
        tabindex="0"
        aria-label="拖动或点击选择小时并联动全页时段"
        :aria-valuemin="0"
        :aria-valuemax="23"
        :aria-valuenow="selectedHour"
        @pointerdown="handlePointerDown"
        @pointermove="handlePointerMove"
        @pointerup="handlePointerUp"
        @pointercancel="handlePointerUp"
        @pointerleave="handlePointerLeave"
        @keydown="handleKeyDown"
      >
        <rect
          :x="activePeriodBand.x"
          :y="PAD_TOP"
          :width="activePeriodBand.width"
          :height="plotHeight"
          class="period-band-bg"
        />
        <line
          :x1="activePeriodBand.x"
          :y1="PAD_TOP"
          :x2="activePeriodBand.x + activePeriodBand.width"
          :y2="PAD_TOP"
          class="period-band-cap"
        />

        <g v-for="grid in yGridLines" :key="`yg-${grid.tick}`">
          <line
            :x1="PAD_LEFT"
            :y1="grid.y"
            :x2="PAD_LEFT + plotWidth"
            :y2="grid.y"
            class="y-grid-line"
            :class="{ 'is-baseline': grid.tick === 0 }"
          />
          <text
            :x="PAD_LEFT - 6"
            :y="grid.y + 3"
            text-anchor="end"
            class="axis-tick-text"
          >
            {{ grid.tick }}
          </text>
        </g>

        <line
          v-for="div in periodDividers"
          :key="`div-${div.hour}`"
          :x1="div.x"
          :y1="PAD_TOP"
          :x2="div.x"
          :y2="PAD_TOP + plotHeight"
          class="period-divider-line"
        />

        <defs>
          <linearGradient
            v-for="cat in curveData.categories"
            :id="`curve-grad-${cat.id}`"
            :key="`grad-${cat.id}`"
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" :stop-color="cat.color" stop-opacity="0.82" />
            <stop offset="100%" :stop-color="cat.color" stop-opacity="0.28" />
          </linearGradient>
        </defs>

        <g class="stacked-areas">
          <path
            v-for="area in stackedAreaPaths"
            :key="`area-${area.id}`"
            :d="area.d"
            :fill="`url(#curve-grad-${area.id})`"
            class="area-layer"
            :class="{
              'is-dimmed': hoveredCategoryId && hoveredCategoryId !== area.id,
              'is-highlighted': hoveredCategoryId === area.id,
            }"
          />
        </g>

        <path :d="totalLinePath" class="total-demand-line" />

        <g v-if="peakGeometry" class="peak-marker-layer">
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="5.5" class="peak-halo-dot" />
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="3.2" class="peak-core-dot" />
          <template v-if="peakGeometry.showPill">
            <rect
              :x="peakGeometry.pillX"
              y="1"
              :width="peakGeometry.pillWidth"
              height="15"
              rx="7.5"
              class="peak-badge-bg"
            />
            <text
              :x="peakGeometry.pillX + peakGeometry.pillWidth / 2"
              y="11"
              text-anchor="middle"
              class="peak-badge-text"
            >
              {{ peakGeometry.label }}
            </text>
          </template>
        </g>

        <g class="scrubber-layer">
          <line
            :x1="cursorGeometry.x"
            :y1="PAD_TOP + 1"
            :x2="cursorGeometry.x"
            :y2="PAD_TOP + plotHeight"
            class="scrubber-line"
          />
          <rect
            :x="cursorGeometry.pillX"
            y="1"
            :width="cursorGeometry.pillWidth"
            height="14"
            rx="4"
            class="scrubber-time-pill"
          />
          <text
            :x="cursorGeometry.pillX + cursorGeometry.pillWidth / 2"
            y="11"
            text-anchor="middle"
            class="scrubber-time-text"
          >
            {{ activeHourData.label }}
          </text>
          <circle :cx="cursorGeometry.x" :cy="cursorGeometry.y" r="3.5" class="scrubber-curve-dot" />
          <circle :cx="cursorGeometry.x" :cy="PAD_TOP + plotHeight" r="3.5" class="scrubber-handle-dot" />
        </g>

        <text
          v-for="tick in xTicks"
          :key="`xt-${tick.hour}`"
          :x="tick.x"
          :y="stageHeight - 4"
          :text-anchor="tick.anchor"
          class="axis-tick-text"
        >
          {{ tick.label }}
        </text>
      </svg>
    </div>

    <footer class="curve-foot">
      <div class="micro-pill-row">
        <span
          v-for="layer in activeHourData.layers"
          :key="`mp-${layer.categoryId}`"
          class="micro-pill"
        >
          <i class="micro-dot" :style="{ backgroundColor: layer.color }" aria-hidden="true"></i>
          <span>{{ SHORT_LEGEND_LABELS[layer.categoryId] || layer.categoryLabel }} {{ layer.valueHundreds.toFixed(2) }}</span>
        </span>
      </div>
      <span class="curve-peak-note">
        峰值 {{ curveData.peakHour.label }} · {{ curveData.peakHour.totalHundreds.toFixed(2) }} {{ curveData.unitLabel }}
      </span>
    </footer>
  </section>
</template>

<style scoped>
/* ===== 形态 A：底部悬浮时间轴胶囊 ===== */
.floating-time-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  height: 52px;
  max-width: min(720px, calc(100% - 420px));
  min-width: 480px;
  padding: 6px 10px;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 10px 28px rgba(15, 23, 42, 0.11);
  display: flex;
  align-items: center;
  gap: 10px;
}

.dock-play-btn {
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  border: none;
  border-radius: 9px;
  background: #2563eb;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.dock-play-btn:hover {
  background: #1d4ed8;
}

.dock-play-btn.is-playing {
  background: #d97706;
}

.dock-play-btn svg {
  width: 12px;
  height: 12px;
}

.dock-day-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: #f1f5f9;
  flex-shrink: 0;
}

.dock-day-btn {
  height: 24px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
}

.dock-day-btn.is-active {
  background: #ffffff;
  color: var(--text-primary, #111827);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.dock-mini-bars {
  flex: 1;
  min-width: 150px;
  height: 30px;
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 2px;
  align-items: end;
}

.dock-bar-btn {
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  display: flex;
  align-items: flex-end;
  cursor: pointer;
}

.dock-bar-fill {
  width: 100%;
  border-radius: 2px 2px 1px 1px;
  background: #cbd5e1;
  transition: background-color 0.12s ease, height 0.2s ease;
}

.dock-bar-btn:hover .dock-bar-fill {
  background: #60a5fa;
}

.dock-bar-btn.is-peak .dock-bar-fill {
  background: #93c5fd;
}

.dock-bar-btn.is-active .dock-bar-fill {
  background: #2563eb;
}

.dock-readout {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.dock-clock {
  font-weight: 700;
  color: var(--text-primary, #111827);
}

.dock-val {
  font-weight: 600;
  color: #2563eb;
}

.dock-val small {
  margin-left: 2px;
  font-size: 9.5px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
}

.dock-expand-btn {
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: #eff6ff;
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.dock-expand-btn:hover {
  background: #dbeafe;
}

.dock-expand-btn svg {
  width: 11px;
  height: 11px;
}

/* ===== 形态 B：展开的 24 小时需求曲线悬浮面板（严格避让左右面板与右下角图例） ===== */
.demand-curve-card {
  position: absolute;
  left: 344px;
  right: 204px;
  bottom: 14px;
  height: 238px;
  z-index: 23;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(14px);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06), 0 14px 36px rgba(15, 23, 42, 0.13);
  padding: 6px 14px 9px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: hidden;
  transition: right 0.16s ease;
}

.demand-curve-card.has-right-drawer {
  right: 408px;
}

.demand-curve-card.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.4);
}

.top-resize-strip {
  height: 8px;
  margin-top: -2px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  flex-shrink: 0;
}

.top-resize-pill {
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: #cbd5e1;
  transition: background-color 0.14s ease;
}

.top-resize-strip:hover .top-resize-pill {
  background: #2563eb;
}

.curve-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-shrink: 0;
}

.curve-head-left,
.curve-head-right {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.curve-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
}

.scope-badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #f1f5f9;
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.scope-badge.is-grid {
  background: #eff6ff;
  color: #2563eb;
}

.scope-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: #f1f5f9;
  flex-shrink: 0;
}

.scope-btn {
  height: 20px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
}

.scope-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.cursor-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #eff6ff;
  border: 1px solid rgba(37, 99, 235, 0.22);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.curve-legend {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
  white-space: nowrap;
}

.legend-item.is-dimmed {
  opacity: 0.38;
}

.legend-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.play-btn,
.collapse-dock-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
}

.play-btn.is-playing {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.35);
  color: #b45309;
}

.ctrl-sym,
.collapse-dock-btn svg {
  width: 11px;
  height: 11px;
}

.curve-stage {
  flex: 1;
  min-height: 92px;
  position: relative;
}

.curve-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: ew-resize;
  outline: none;
}

.period-band-bg {
  fill: rgba(37, 99, 235, 0.07);
}

.period-band-cap {
  stroke: rgba(37, 99, 235, 0.45);
  stroke-width: 2;
}

.y-grid-line {
  stroke: #e2e8f0;
  stroke-width: 1;
}

.y-grid-line.is-baseline {
  stroke: #cbd5e1;
}

.period-divider-line {
  stroke: #cbd5e1;
  stroke-width: 1;
  stroke-dasharray: 3 3;
}

.axis-tick-text {
  font-size: 10px;
  fill: #64748b;
  font-variant-numeric: tabular-nums;
}

.area-layer {
  transition: opacity 0.15s ease;
}

.area-layer.is-dimmed {
  opacity: 0.22;
}

.total-demand-line {
  fill: none;
  stroke: #2563eb;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.peak-halo-dot {
  fill: rgba(217, 119, 6, 0.22);
}

.peak-core-dot {
  fill: #d97706;
  stroke: #ffffff;
  stroke-width: 1.4;
}

.peak-badge-bg {
  fill: #fffbeb;
  stroke: rgba(217, 119, 6, 0.35);
}

.peak-badge-text {
  font-size: 9.5px;
  font-weight: 600;
  fill: #b45309;
  font-variant-numeric: tabular-nums;
}

.scrubber-line {
  stroke: rgba(37, 99, 235, 0.55);
  stroke-width: 1.3;
  stroke-dasharray: 2 2;
}

.scrubber-time-pill {
  fill: #2563eb;
}

.scrubber-time-text {
  font-size: 9.5px;
  font-weight: 600;
  fill: #ffffff;
  font-variant-numeric: tabular-nums;
}

.scrubber-curve-dot {
  fill: #2563eb;
  stroke: #ffffff;
  stroke-width: 1.5;
}

.scrubber-handle-dot {
  fill: #ffffff;
  stroke: #2563eb;
  stroke-width: 1.6;
}

.curve-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 5px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  flex-shrink: 0;
}

.micro-pill-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.micro-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 6px;
  border-radius: 5px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.06);
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.micro-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.curve-peak-note {
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
