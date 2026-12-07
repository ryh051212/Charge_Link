<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useResizableCard } from '../../service/composables/useResizableCard.js'
import {
  DAY_TYPE_LABELS,
  getDistrictHourlyDemandCurve,
  getGridHourlyDemandCurve,
  getTimePeriodHourRange,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'

// Atlas × Felt 风格「需求分析」底部双形态 24 小时悬浮时间轴与曲线面板：
// 1. 形态 A（默认）：48px Felt 雾化悬浮时间轴胶囊（播放 + 工作日/周末 + 24h 节律微柱 + 实时读数 + 展开曲线）；
// 2. 形态 B（展开）：256px 雾化悬浮分析面板（自动避让左侧悬浮岛、右侧网格抽屉与右下角图例），支持「堆叠构成」与「工作日/周末对比」双视图；
// 3. 与左岛/右抽屉共享同一套 Atlas × Felt 冷色编辑调色板（#2563eb / #6366f1 / #0ea5e9 / #14b8a6 / #94a3b8），支持游标拖拽、键盘步进、分类悬停/点击锁定与定时轮播。

const EDITORIAL_CATEGORY_COLORS = {
  residential: 'var(--chart-c1, #2563eb)',
  work: 'var(--chart-c2, #6366f1)',
  commercial: 'var(--chart-c3, #0ea5e9)',
  public_service: 'var(--chart-c4, #14b8a6)',
  leisure: 'var(--chart-c5, #94a3b8)',
}

const SHORT_LEGEND_LABELS = {
  residential: '居住',
  work: '工作',
  commercial: '购物',
  leisure: '休闲',
  public_service: '公服',
}

const props = defineProps({
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  activeHour: { type: Number, required: true },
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

const emit = defineEmits(['change-hour', 'change-day-type'])

const cardRef = ref(null)
const stageRef = ref(null)
const svgRef = ref(null)
const stageWidth = ref(680)
const stageHeight = ref(120)

const expanded = ref(false)
const chartScope = ref(props.selectedGrid ? 'grid' : 'district')
const viewMode = ref('stacked') // 'stacked' | 'compare'
const selectedHour = computed(() => props.activeHour)
const hoveredHour = ref(null)
const hoveredCategoryId = ref('')
const pinnedCategoryId = ref('')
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
  baseWidth: 680,
  baseHeight: 218,
  minHeight: 192,
  maxHeight: 344,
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

const curveData = computed(() => (
  isGridMode.value
    ? getGridHourlyDemandCurve(props.gridDetail, props.dayType)
    : getDistrictHourlyDemandCurve(props.dayType)
))

const compareDayType = computed(() => (props.dayType === 'weekday' ? 'weekend' : 'weekday'))

const compareCurveData = computed(() => (
  isGridMode.value
    ? getGridHourlyDemandCurve(props.gridDetail, compareDayType.value)
    : getDistrictHourlyDemandCurve(compareDayType.value)
))

const styledCategories = computed(() => (
  (curveData.value.categories || []).map(cat => ({
    ...cat,
    editorialColor: EDITORIAL_CATEGORY_COLORS[cat.id] || cat.color || '#2563eb',
    shortLabel: SHORT_LEGEND_LABELS[cat.id] || cat.label,
  }))
))

const activeCategoryId = computed(() => hoveredCategoryId.value || pinnedCategoryId.value)

const activeHour = computed(() => (
  hoveredHour.value != null ? hoveredHour.value : selectedHour.value
))

const activeHourData = computed(() => (
  curveData.value.hours[activeHour.value] || curveData.value.hours[0]
))

const compareHourData = computed(() => (
  compareCurveData.value.hours[activeHour.value] || compareCurveData.value.hours[0]
))

const activePeriodRange = computed(() => getTimePeriodHourRange(props.timePeriod))

const dayTypeLabel = computed(() => DAY_TYPE_LABELS[props.dayType] || '工作日')
const compareDayTypeLabel = computed(() => DAY_TYPE_LABELS[compareDayType.value] || '周末')
const timePeriodLabel = computed(() => TIME_PERIOD_LABELS[props.timePeriod] || '上午')

// 展开态对比模式下，Y 轴上限同时兼顾工作日与周末曲线，防止对照曲线越顶
const effectiveYMax = computed(() => {
  const baseMax = Math.max(0.01, curveData.value.yMaxHundreds || 1)
  if (viewMode.value !== 'compare') return baseMax
  return Math.max(baseMax, compareCurveData.value.yMaxHundreds || 1)
})

const effectiveYTicks = computed(() => {
  if (viewMode.value !== 'compare' || effectiveYMax.value <= (curveData.value.yMaxHundreds || 1)) {
    return curveData.value.yTicks || [0]
  }
  const top = effectiveYMax.value
  const step = top / 4
  return [0, step, step * 2, step * 3, top].map(v => Number(v.toFixed(1)))
})

// 底部悬浮时间轴 24h 节律微柱归一化高度
const dockBars = computed(() => {
  const hours = curveData.value.hours || []
  const maxVal = Math.max(0.01, ...hours.map(h => h.totalHundreds || 0))
  const peakHour = curveData.value.peakHour?.hour
  const range = activePeriodRange.value
  return hours.map(h => ({
    ...h,
    heightPct: Math.max(15, Math.round(((h.totalHundreds || 0) / maxVal) * 100)),
    isPeak: h.hour === peakHour,
    inPeriod: h.hour >= range.startHour && h.hour <= range.endHour,
  }))
})

const PAD_LEFT = 34
const PAD_RIGHT = 14
const PAD_TOP = 18
const PAD_BOTTOM = 19

const plotWidth = computed(() => Math.max(160, stageWidth.value - PAD_LEFT - PAD_RIGHT))
const plotHeight = computed(() => Math.max(54, stageHeight.value - PAD_TOP - PAD_BOTTOM))

function xAtHour(hour) {
  return PAD_LEFT + (hour / 23) * plotWidth.value
}

function yAtHundreds(val) {
  const maxY = effectiveYMax.value
  const clamped = Math.max(0, Math.min(maxY, val || 0))
  return PAD_TOP + (1 - clamped / maxY) * plotHeight.value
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
  effectiveYTicks.value.map(tick => ({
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
  const { startHour, endHour } = activePeriodRange.value
  const xStart = startHour === 0 ? PAD_LEFT : xAtHour(startHour - 0.5)
  const xEnd = endHour === 23 ? PAD_LEFT + plotWidth.value : xAtHour(endHour + 0.5)
  return {
    x: xStart,
    width: Math.max(12, xEnd - xStart),
  }
})

// 视图 1：五类功能区冷色编辑风平滑堆叠面积 + 顶部轮廓细线
const stackedAreaPaths = computed(() => {
  const hours = curveData.value.hours
  const minY = PAD_TOP
  const maxY = PAD_TOP + plotHeight.value
  return styledCategories.value.map((cat, layerIdx) => {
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
      topLineD: buildSmoothLinePath(topPoints, minY, maxY),
    }
  })
})

const totalLinePoints = computed(() => (
  curveData.value.hours.map((h, i) => ({
    hour: h.hour,
    x: xAtHour(i),
    y: yAtHundreds(h.totalHundreds),
    inPeriod: h.hour >= activePeriodRange.value.startHour && h.hour <= activePeriodRange.value.endHour,
  }))
))

const totalLinePath = computed(() => (
  buildSmoothLinePath(totalLinePoints.value, PAD_TOP, PAD_TOP + plotHeight.value)
))

const totalAreaPath = computed(() => {
  const pts = totalLinePoints.value
  if (pts.length < 2) return ''
  const baseY = (PAD_TOP + plotHeight.value).toFixed(1)
  return `${totalLinePath.value} L ${pts[pts.length - 1].x.toFixed(1)},${baseY} L ${pts[0].x.toFixed(1)},${baseY} Z`
})

// 视图 2：工作日 vs 周末对照虚线 + 24h 节律微柱
const compareLinePath = computed(() => {
  const pts = (compareCurveData.value.hours || []).map((h, i) => ({
    x: xAtHour(i),
    y: yAtHundreds(h.totalHundreds),
  }))
  return buildSmoothLinePath(pts, PAD_TOP, PAD_TOP + plotHeight.value)
})

const compareRhythmBars = computed(() => {
  const baseY = PAD_TOP + plotHeight.value
  const barW = Math.max(4, Math.min(12, plotWidth.value / 34))
  return totalLinePoints.value.map(pt => ({
    hour: pt.hour,
    x: pt.x - barW / 2,
    y: pt.y,
    width: barW,
    height: Math.max(2, baseY - pt.y),
    inPeriod: pt.inPeriod,
  }))
})

const cursorGeometry = computed(() => {
  const hour = activeHour.value
  const item = activeHourData.value
  const compareItem = compareHourData.value
  const x = xAtHour(hour)
  const y = yAtHundreds(item?.totalHundreds ?? 0)
  const compareY = yAtHundreds(compareItem?.totalHundreds ?? 0)
  const pillWidth = 44
  const pillX = Math.max(PAD_LEFT, Math.min(PAD_LEFT + plotWidth.value - pillWidth, x - pillWidth / 2))
  return { x, y, compareY, pillX, pillWidth }
})

const peakGeometry = computed(() => {
  const peak = curveData.value.peakHour
  if (!peak) return null
  const x = xAtHour(peak.hour)
  const y = yAtHundreds(peak.totalHundreds)
  const pillWidth = 98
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

// 底部统一五类交互芯片（合并原顶栏图例与底栏读数，附带占比与点击锁定）
const footerCategoryChips = computed(() => {
  const layers = activeHourData.value?.layers || []
  const total = Math.max(0.0001, activeHourData.value?.totalHundreds || 0)
  return layers.map(layer => {
    const val = layer.valueHundreds ?? 0
    return {
      id: layer.categoryId,
      label: SHORT_LEGEND_LABELS[layer.categoryId] || layer.categoryLabel,
      fullLabel: layer.categoryLabel,
      color: EDITORIAL_CATEGORY_COLORS[layer.categoryId] || layer.color || '#2563eb',
      value: val,
      sharePct: total > 0.001 ? Math.round((val / total) * 100) : 0,
    }
  })
})

const focusedChip = computed(() => (
  activeCategoryId.value
    ? footerCategoryChips.value.find(c => c.id === activeCategoryId.value) || null
    : null
))

const compareDelta = computed(() => {
  const cur = activeHourData.value?.totalHundreds ?? 0
  const other = compareHourData.value?.totalHundreds ?? 0
  const diff = cur - other
  const pct = other > 0.01 ? (diff / other) * 100 : null
  return {
    diff,
    pct,
    diffText: `${diff >= 0 ? '+' : ''}${diff.toFixed(2)}`,
    pctText: pct != null ? `${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%` : null,
  }
})

function toggleCategoryPin(catId) {
  pinnedCategoryId.value = pinnedCategoryId.value === catId ? '' : catId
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
  emit('change-hour', nextHour)
}

function stopPlayback() {
  playing.value = false
  if (playTimer != null) {
    window.clearInterval(playTimer)
    playTimer = null
  }
}

function handlePointerDown(event) {
  event.preventDefault()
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
    hoveredHour.value = null
    if (event.currentTarget?.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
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
  hoveredHour.value = null
  const delta = event.key === 'ArrowRight' ? 1 : -1
  commitHourSelection((selectedHour.value + delta + 24) % 24)
}

function togglePlay() {
  if (playing.value) {
    stopPlayback()
    return
  }
  hoveredHour.value = null
  playing.value = true
  playTimer = window.setInterval(() => {
    hoveredHour.value = null
    commitHourSelection((selectedHour.value + 1) % 24)
  }, 650)
}

let expandRafId = null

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
  if (expandRafId != null) {
    cancelAnimationFrame(expandRafId)
    expandRafId = null
  }
  if (isExp) {
    expandRafId = requestAnimationFrame(() => {
      expandRafId = null
      syncStageSize()
      if (stageRef.value && resizeObserver) {
        resizeObserver.disconnect()
        resizeObserver.observe(stageRef.value)
      }
    })
  } else {
    resizeObserver?.disconnect()
  }
})

watch(() => props.timePeriod, () => {
  hoveredHour.value = null
})

// 暴露给左侧悬浮岛「详图 ↗」一键展开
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
  if (expandRafId != null) {
    cancelAnimationFrame(expandRafId)
    expandRafId = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <!-- 形态 A（默认）：Felt 雾化居中悬浮时间轴胶囊（高 48px，释放全屏地图视野） -->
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

    <div class="pill-switch" role="group" aria-label="日型切换">
      <button
        type="button"
        class="pill-switch-btn"
        :class="{ 'is-active': props.dayType === 'weekday' }"
        @click="emit('change-day-type', 'weekday')"
      >
        工作日
      </button>
      <button
        type="button"
        class="pill-switch-btn"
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
        :class="{
          'is-active': item.hour === activeHour,
          'is-peak': item.isPeak,
          'is-in-period': item.inPeriod,
        }"
        :title="`${item.label} · ${Number.isFinite(item.totalHundreds) ? item.totalHundreds.toFixed(2) : '—'} ${curveData.unitLabel}`"
        @click="stopPlayback(); hoveredHour = null; commitHourSelection(item.hour)"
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
      <span>展开曲线</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </section>

  <!-- 形态 B（展开）：Atlas × Felt 24 小时需求分析悬浮面板（支持堆叠构成 / 日型对比双视图） -->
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

    <!-- 顶栏：极致清爽单行控制条（零重复图例，688px 窄态同样从容） -->
    <header class="curve-head">
      <div class="curve-head-left">
        <h3 class="curve-title">24h 需求曲线</h3>
        <span class="scope-badge" :class="{ 'is-grid': isGridMode }">
          {{ isGridMode ? props.selectedGrid.gridId : '全区' }}
        </span>

        <div
          v-if="hasGridCurveData"
          class="mini-seg"
          role="tablist"
          aria-label="24 小时曲线空间口径"
        >
          <button
            type="button"
            role="tab"
            class="mini-seg-btn"
            :class="{ 'is-active': chartScope === 'grid' }"
            :aria-selected="chartScope === 'grid'"
            @click="chartScope = 'grid'"
          >
            格内
          </button>
          <button
            type="button"
            role="tab"
            class="mini-seg-btn"
            :class="{ 'is-active': chartScope === 'district' }"
            :aria-selected="chartScope === 'district'"
            @click="chartScope = 'district'"
          >
            全区
          </button>
        </div>

        <div class="mini-seg" role="tablist" aria-label="24 小时曲线视图模式">
          <button
            type="button"
            role="tab"
            class="mini-seg-btn"
            :class="{ 'is-active': viewMode === 'stacked' }"
            :aria-selected="viewMode === 'stacked'"
            @click="viewMode = 'stacked'"
          >
            堆叠构成
          </button>
          <button
            type="button"
            role="tab"
            class="mini-seg-btn"
            :class="{ 'is-active': viewMode === 'compare' }"
            :aria-selected="viewMode === 'compare'"
            @click="viewMode = 'compare'"
          >
            日型对比
          </button>
        </div>
      </div>

      <div class="curve-head-right">
        <div class="mini-seg" role="group" aria-label="切换工作日或周末">
          <button
            type="button"
            class="mini-seg-btn"
            :class="{ 'is-active': props.dayType === 'weekday' }"
            @click="emit('change-day-type', 'weekday')"
          >
            工作日
          </button>
          <button
            type="button"
            class="mini-seg-btn"
            :class="{ 'is-active': props.dayType === 'weekend' }"
            @click="emit('change-day-type', 'weekend')"
          >
            周末
          </button>
        </div>

        <button
          type="button"
          class="head-ctrl-btn"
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
          class="head-ctrl-btn"
          title="收起为底部悬浮时间轴"
          aria-label="收起 24 小时需求曲线"
          @click="expanded = false"
        >
          <span>收起</span>
          <svg class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <!-- 实时读数行：Stripe × Felt 编排（大号等宽读数 + 右侧动态焦点/峰值） -->
    <div class="curve-metrics-bar">
      <div class="metric-now-group">
        <strong class="metric-now-val">{{ activeHourData.totalHundreds.toFixed(2) }}</strong>
        <span class="metric-now-unit">{{ curveData.unitLabel }}</span>
        <span class="metric-now-clock">@ {{ activeHourData.label }}</span>
        <span class="metric-now-tag">{{ dayTypeLabel }} · {{ timePeriodLabel }}</span>
      </div>

      <div class="metric-side-meta">
        <template v-if="viewMode === 'stacked' && focusedChip">
          <span class="focus-readout">
            <i class="focus-dot" :style="{ backgroundColor: focusedChip.color }"></i>
            <span>{{ focusedChip.fullLabel }} {{ focusedChip.value.toFixed(2) }}（{{ focusedChip.sharePct }}%）</span>
          </span>
        </template>
        <template v-else-if="viewMode === 'compare'">
          <span class="compare-delta-badge" :class="compareDelta.diff >= 0 ? 'is-up' : 'is-down'">
            较{{ compareDayTypeLabel }} {{ compareDelta.diffText }}
            <template v-if="compareDelta.pctText">（{{ compareDelta.pctText }}）</template>
          </span>
        </template>
        <span class="peak-meta-text">
          峰值 {{ curveData.peakHour.label }} · {{ curveData.peakHour.totalHundreds.toFixed(2) }}
        </span>
      </div>
    </div>

    <!-- 核心可视化画布 -->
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
        <defs>
          <linearGradient
            v-for="cat in styledCategories"
            :id="`felt-stack-grad-${cat.id}`"
            :key="`grad-${cat.id}`"
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" :stop-color="cat.editorialColor" stop-opacity="0.52" />
            <stop offset="100%" :stop-color="cat.editorialColor" stop-opacity="0.14" />
          </linearGradient>

          <linearGradient id="felt-compare-area-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.24" />
            <stop offset="100%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.02" />
          </linearGradient>
        </defs>

        <!-- 当前激活时段浅雾底带与顶部 2px 指示条 -->
        <rect
          :x="activePeriodBand.x"
          :y="PAD_TOP"
          :width="activePeriodBand.width"
          :height="plotHeight"
          class="period-band-bg"
        />
        <rect
          :x="activePeriodBand.x"
          :y="PAD_TOP - 1"
          :width="activePeriodBand.width"
          height="2.2"
          rx="1.1"
          class="period-band-cap"
        />

        <!-- 极简水平刻度细线 -->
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
            :x="PAD_LEFT - 7"
            :y="grid.y + 3"
            text-anchor="end"
            class="axis-tick-text"
          >
            {{ grid.tick }}
          </text>
        </g>

        <!-- 06 / 12 / 18 时段虚分割线 -->
        <line
          v-for="div in periodDividers"
          :key="`div-${div.hour}`"
          :x1="div.x"
          :y1="PAD_TOP"
          :x2="div.x"
          :y2="PAD_TOP + plotHeight"
          class="period-divider-line"
        />

        <!-- 模式 1：冷色编辑风五类平滑堆叠面积 -->
        <template v-if="viewMode === 'stacked'">
          <g class="stacked-areas">
            <path
              v-for="area in stackedAreaPaths"
              :key="`area-${area.id}`"
              :d="area.d"
              :fill="`url(#felt-stack-grad-${area.id})`"
              class="area-layer"
              :class="{
                'is-dimmed': activeCategoryId && activeCategoryId !== area.id,
                'is-highlighted': activeCategoryId === area.id,
              }"
            />
            <path
              v-for="area in stackedAreaPaths"
              v-show="activeCategoryId === area.id"
              :key="`stroke-${area.id}`"
              :d="area.topLineD"
              fill="none"
              :stroke="area.editorialColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </g>
          <path :d="totalLinePath" class="total-demand-line" />
        </template>

        <!-- 模式 2：工作日 vs 周末对照曲线 + 24h 节律微柱 -->
        <template v-else>
          <g class="rhythm-bars-layer">
            <rect
              v-for="bar in compareRhythmBars"
              :key="`rbar-${bar.hour}`"
              :x="bar.x"
              :y="bar.y"
              :width="bar.width"
              :height="bar.height"
              rx="2"
              :fill="bar.hour === activeHour ? 'rgba(37, 99, 235, 0.24)' : (bar.inPeriod ? 'rgba(37, 99, 235, 0.11)' : 'rgba(148, 163, 184, 0.14)')"
            />
          </g>
          <path v-if="totalAreaPath" :d="totalAreaPath" fill="url(#felt-compare-area-grad)" />
          <path v-if="compareLinePath" :d="compareLinePath" class="compare-dashed-line" />
          <path :d="totalLinePath" class="total-demand-line" />
        </template>

        <!-- 峰值清冷青蓝标点 -->
        <g v-if="peakGeometry" class="peak-marker-layer">
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="5.5" class="peak-halo-dot" />
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="3" class="peak-core-dot" />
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

        <!-- 游标垂直指示线、时间胶囊与发光圆点 -->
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
            height="15"
            rx="7.5"
            class="scrubber-time-pill"
          />
          <text
            :x="cursorGeometry.pillX + cursorGeometry.pillWidth / 2"
            y="11.2"
            text-anchor="middle"
            class="scrubber-time-text"
          >
            {{ activeHourData.label }}
          </text>
          <circle
            v-if="viewMode === 'compare'"
            :cx="cursorGeometry.x"
            :cy="cursorGeometry.compareY"
            r="3"
            class="scrubber-compare-dot"
          />
          <circle :cx="cursorGeometry.x" :cy="cursorGeometry.y" r="7" class="scrubber-curve-halo" />
          <circle :cx="cursorGeometry.x" :cy="cursorGeometry.y" r="3.5" class="scrubber-curve-dot" />
        </g>

        <!-- X 轴关键整点 -->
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

    <!-- 底栏：交互式五类分类胶囊（悬停高亮 / 点击锁定）或日型对比图例 -->
    <footer class="curve-foot">
      <div v-if="viewMode === 'stacked'" class="chip-strip" role="group" aria-label="五类功能区交互图例">
        <button
          v-for="chip in footerCategoryChips"
          :key="`chip-${chip.id}`"
          type="button"
          class="cat-chip-btn"
          :class="{
            'is-active': activeCategoryId === chip.id,
            'is-pinned': pinnedCategoryId === chip.id,
            'is-dimmed': activeCategoryId && activeCategoryId !== chip.id,
          }"
          :title="`点击${pinnedCategoryId === chip.id ? '取消锁定' : '聚焦'}${chip.fullLabel}`"
          @mouseenter="hoveredCategoryId = chip.id"
          @mouseleave="hoveredCategoryId = ''"
          @click="toggleCategoryPin(chip.id)"
        >
          <span class="chip-swatch" :style="{ backgroundColor: chip.color }" aria-hidden="true"></span>
          <span class="chip-name">{{ chip.label }}</span>
          <strong class="chip-val">{{ chip.value.toFixed(2) }}</strong>
          <span class="chip-pct">{{ chip.sharePct }}%</span>
        </button>
      </div>

      <div v-else class="compare-legend-strip" aria-label="工作日与周末曲线图例">
        <span class="cmp-item">
          <i class="cmp-line is-solid" aria-hidden="true"></i>
          <span>当前 {{ dayTypeLabel }}</span>
          <strong>{{ activeHourData.totalHundreds.toFixed(2) }} {{ curveData.unitLabel }}</strong>
        </span>
        <span class="cmp-item">
          <i class="cmp-line is-dashed" aria-hidden="true"></i>
          <span>对照 {{ compareDayTypeLabel }}</span>
          <strong>{{ compareHourData.totalHundreds.toFixed(2) }} {{ curveData.unitLabel }}</strong>
        </span>
      </div>

      <span v-if="pinnedCategoryId && viewMode === 'stacked'" class="foot-hint">
        已锁定单类 · 再次点击恢复
      </span>
      <span v-else class="foot-hint">
        拖拽游标或 ← → 切时段
      </span>
    </footer>
  </section>
</template>

<style scoped>
/* ===== 形态 A：Felt 雾化底部悬浮时间轴胶囊 ===== */
.floating-time-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  height: 48px;
  max-width: min(700px, calc(100% - 420px));
  min-width: 472px;
  padding: 5px 9px;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  display: flex;
  align-items: center;
  gap: 9px;
}

.dock-play-btn {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: none;
  border-radius: 9px;
  background: #2563eb;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.24);
  transition: background-color 0.14s ease, box-shadow 0.14s ease;
}

.dock-play-btn:hover {
  background: #1d4ed8;
}

.dock-play-btn.is-playing {
  background: #0ea5e9;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.2);
}

.dock-play-btn svg {
  width: 11px;
  height: 11px;
}

.pill-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.055);
  flex-shrink: 0;
}

.pill-switch-btn {
  height: 23px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.pill-switch-btn.is-active {
  background: rgba(255, 255, 255, 0.9);
  color: #0f172a;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.dock-mini-bars {
  flex: 1;
  min-width: 152px;
  height: 28px;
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
  background: rgba(148, 163, 184, 0.34);
  transition: background-color 0.12s ease, height 0.2s ease;
}

.dock-bar-btn.is-in-period .dock-bar-fill {
  background: rgba(37, 99, 235, 0.28);
}

.dock-bar-btn.is-peak .dock-bar-fill {
  background: rgba(14, 165, 233, 0.56);
}

.dock-bar-btn:hover .dock-bar-fill {
  background: #60a5fa;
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
  color: #0f172a;
}

.dock-val {
  font-weight: 700;
  color: #2563eb;
}

.dock-val small {
  margin-left: 2px;
  font-size: 9.5px;
  font-weight: 500;
  color: #64748b;
}

.dock-expand-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.2);
  background: rgba(37, 99, 235, 0.08);
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.dock-expand-btn:hover {
  background: rgba(37, 99, 235, 0.15);
  border-color: rgba(37, 99, 235, 0.34);
}

.dock-expand-btn svg {
  width: 11px;
  height: 11px;
}

/* ===== 形态 B：无白框原地舒展 24h 需求曲线轻雾层（与底部胶囊同轴，不突兀） ===== */
.demand-curve-card {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  width: min(680px, calc(100% - 420px));
  min-width: 460px;
  height: 218px;
  z-index: 23;
  border-radius: 16px;
  border: none;
  background: linear-gradient(
    180deg,
    rgba(242, 244, 247, 0.56) 0%,
    rgba(238, 240, 244, 0.84) 38%,
    rgba(235, 237, 241, 0.9) 100%
  );
  backdrop-filter: blur(18px) saturate(130%);
  -webkit-backdrop-filter: blur(18px) saturate(130%);
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.08);
  padding: 4px 14px 9px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: hidden;
  transition: left 0.18s ease, width 0.18s ease;
  animation: demand-dock-unfold 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes demand-dock-unfold {
  from {
    opacity: 0;
    transform: translate(-50%, 10px);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .demand-curve-card {
    animation: none;
  }
}

.demand-curve-card.has-right-drawer {
  left: calc(50% - 10px);
  width: min(620px, calc(100% - 716px));
  min-width: 440px;
}

.demand-curve-card.is-resizing {
  user-select: none;
  box-shadow: 0 12px 32px rgba(37, 99, 235, 0.14);
}

.top-resize-strip {
  height: 7px;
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
  background: rgba(100, 116, 139, 0.32);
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
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #0f172a;
  white-space: nowrap;
}

.scope-badge {
  padding: 1.5px 7px;
  border-radius: 6px;
  font-size: 10px;
  font-weight: 700;
  background: rgba(15, 23, 42, 0.055);
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.scope-badge.is-grid {
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
}

.mini-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.055);
  flex-shrink: 0;
}

.mini-seg-btn {
  height: 20px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.mini-seg-btn.is-active {
  background: rgba(24, 24, 27, 0.09);
  color: var(--text-primary, #18181b);
  font-weight: 600;
}

.head-ctrl-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: none;
  background: rgba(24, 24, 27, 0.055);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.head-ctrl-btn:hover {
  background: rgba(24, 24, 27, 0.1);
  color: var(--text-primary, #18181b);
}

.head-ctrl-btn.is-playing {
  background: rgba(14, 165, 233, 0.12);
  border-color: rgba(14, 165, 233, 0.35);
  color: #0284c7;
}

.ctrl-sym {
  width: 11px;
  height: 11px;
}

/* 实时读数行 */
.curve-metrics-bar {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 2px;
  flex-shrink: 0;
}

.metric-now-group {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.metric-now-val {
  font-size: 19px;
  font-weight: 700;
  letter-spacing: -0.025em;
  color: #2563eb;
  line-height: 1.05;
}

.metric-now-unit {
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
}

.metric-now-clock {
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  margin-left: 2px;
}

.metric-now-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.048);
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
}

.metric-side-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.focus-readout {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1.5px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.78);
  border: 1px solid rgba(15, 23, 42, 0.08);
  font-weight: 600;
  color: #0f172a;
}

.focus-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 2px;
}

.compare-delta-badge {
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
}

.compare-delta-badge.is-up {
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
}

.compare-delta-badge.is-down {
  background: rgba(99, 102, 241, 0.11);
  color: #4f46e5;
}

.peak-meta-text {
  color: #64748b;
  font-weight: 500;
}

/* SVG 绘图舞台 */
.curve-stage {
  flex: 1;
  min-height: 96px;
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
  fill: rgba(37, 99, 235, 0.055);
}

.period-band-cap {
  fill: rgba(37, 99, 235, 0.65);
}

.y-grid-line {
  stroke: rgba(15, 23, 42, 0.065);
  stroke-width: 1;
}

.y-grid-line.is-baseline {
  stroke: rgba(15, 23, 42, 0.12);
}

.period-divider-line {
  stroke: rgba(100, 116, 139, 0.22);
  stroke-width: 1;
  stroke-dasharray: 2.5 3;
}

.axis-tick-text {
  font-size: 9.5px;
  fill: #64748b;
  font-variant-numeric: tabular-nums;
}

.area-layer {
  transition: opacity 0.16s ease;
}

.area-layer.is-dimmed {
  opacity: 0.16;
}

.total-demand-line {
  fill: none;
  stroke: #2563eb;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.compare-dashed-line {
  fill: none;
  stroke: #6366f1;
  stroke-width: 1.75;
  stroke-dasharray: 4.5 3.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}

.peak-halo-dot {
  fill: rgba(14, 165, 233, 0.22);
}

.peak-core-dot {
  fill: #0ea5e9;
  stroke: #ffffff;
  stroke-width: 1.4;
}

.peak-badge-bg {
  fill: rgba(240, 249, 255, 0.92);
  stroke: rgba(14, 165, 233, 0.34);
}

.peak-badge-text {
  font-size: 9.2px;
  font-weight: 600;
  fill: #0369a1;
  font-variant-numeric: tabular-nums;
}

.scrubber-line {
  stroke: rgba(37, 99, 235, 0.55);
  stroke-width: 1.2;
  stroke-dasharray: 2 2;
}

.scrubber-time-pill {
  fill: #0f172a;
}

.scrubber-time-text {
  font-size: 9.2px;
  font-weight: 600;
  fill: #ffffff;
  font-variant-numeric: tabular-nums;
}

.scrubber-curve-halo {
  fill: rgba(37, 99, 235, 0.16);
}

.scrubber-curve-dot {
  fill: #2563eb;
  stroke: #ffffff;
  stroke-width: 1.7;
}

.scrubber-compare-dot {
  fill: #6366f1;
  stroke: #ffffff;
  stroke-width: 1.4;
}

/* 底栏交互式芯片条 */
.curve-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  flex-shrink: 0;
}

.chip-strip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
}

.cat-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4.5px;
  padding: 2.5px 7.5px;
  border-radius: 999px;
  border: none;
  background: rgba(24, 24, 27, 0.05);
  font-size: 10px;
  color: var(--text-secondary, #52525b);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, opacity 0.14s ease, transform 0.14s ease;
}

.cat-chip-btn:hover,
.cat-chip-btn.is-active {
  background: rgba(24, 24, 27, 0.1);
  transform: translateY(-0.5px);
}

.cat-chip-btn.is-pinned {
  background: rgba(37, 99, 235, 0.13);
}

.cat-chip-btn.is-dimmed {
  opacity: 0.42;
}

.chip-swatch {
  width: 6.5px;
  height: 6.5px;
  border-radius: 2px;
  flex-shrink: 0;
}

.chip-name {
  font-weight: 500;
  color: #475569;
}

.chip-val {
  font-weight: 700;
  color: #0f172a;
}

.chip-pct {
  font-size: 9.5px;
  font-weight: 600;
  color: #64748b;
}

.compare-legend-strip {
  display: inline-flex;
  align-items: center;
  gap: 14px;
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.cmp-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.cmp-item strong {
  color: #0f172a;
  font-weight: 700;
}

.cmp-line {
  width: 14px;
  height: 0;
  border-top: 2px solid #2563eb;
  display: inline-block;
}

.cmp-line.is-dashed {
  border-top-style: dashed;
  border-top-color: #6366f1;
}

.foot-hint {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  flex-shrink: 0;
}
</style>
