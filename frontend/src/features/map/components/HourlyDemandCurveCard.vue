<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  getDistrictHourlyDemandCurve,
  getGridHourlyDemandCurve,
  getTimePeriodHourRange,
  hourToTimePeriod,
} from '../models/gridDemand.js'

// 地图下方「24 小时需求曲线」面板：
// 1. 复现 S04 2026 情景 24 小时五大功能区叠加分布 + 总需求折线（支持随选中六边形实时切换为格内曲线，也可一键切回全区对照）；
// 2. 自动高亮与联动顶部导航栏的「工作日 / 周末」与四时段区段（凌晨 00–06 / 上午 06–12 / 下午 12–18 / 夜间 18–24）；
// 3. 支持鼠标悬停细读任意整点分项、点击或拖动时刻游标同步切换全局时段，以及平滑播放四时段变化（卸载时清理定时器与观察器）。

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
})

const emit = defineEmits(['change-time-period'])

// chartScope：当前统计口径（'grid' 当前选中六边形 / 'district' 全区）；点击地图新六边形时自动切至格内实时联动
const chartScope = ref(props.selectedGrid ? 'grid' : 'district')

watch(
  () => props.selectedGrid?.gridId || '',
  nextGridId => {
    chartScope.value = nextGridId ? 'grid' : 'district'
  },
)

const hasGridCurveData = computed(() => Boolean(props.selectedGrid && props.gridDetail?.poisLoaded))
const isGridMode = computed(() => chartScope.value === 'grid' && hasGridCurveData.value)

// 【DOM 引用与局部状态】
// stageRef：图表外层舞台容器（ResizeObserver 监听它来保持 SVG 1:1 像素比例）
const stageRef = ref(null)
// svgRef：SVG 画布本身（用于把鼠标 clientX 换算成 0~23 小时）
const svgRef = ref(null)
// stageWidth / stageHeight：当前绘图区真实像素尺寸
const stageWidth = ref(720)
const stageHeight = ref(104)
// selectedHour：当前锁定的整点时刻（0~23），初始取顶栏时段的默认代表时刻
const selectedHour = ref(getTimePeriodHourRange(props.timePeriod).defaultHour)
// hoveredHour：鼠标悬停预览的小时（null 时读 selectedHour）
const hoveredHour = ref(null)
// hoveredCategoryId：鼠标移入图例某类时高亮对应堆叠面积，其余类淡化
const hoveredCategoryId = ref('')
// dragging / playing：是否正在拖动时间游标 / 是否正在自动轮播
const dragging = ref(false)
const playing = ref(false)

// playTimer：24 小时轮播定时器句柄；resizeObserver：舞台尺寸监听器（卸载时必须清理）
let playTimer = null
let resizeObserver = null

// 【① 接收顶栏时段变化】当顶栏点击四时段节点或点「重置」改变 timePeriod，且当前游标不在该时段区间内时，跳到该时段代表时刻
watch(
  () => props.timePeriod,
  nextPeriod => {
    if (hourToTimePeriod(selectedHour.value) !== nextPeriod) {
      selectedHour.value = getTimePeriodHourRange(nextPeriod).defaultHour
    }
  },
)

// 【② 获取 24 小时模型数据】选中六边形且处于格内口径时按该格 POI 占比实时拆分（单位：辆/时），否则展示全区（百辆/时）
const curveData = computed(() => (
  isGridMode.value
    ? getGridHourlyDemandCurve(props.gridDetail, props.dayType)
    : getDistrictHourlyDemandCurve(props.dayType)
))

// 【③ 当前读数时刻】优先展示悬停预览时刻，未悬停时展示锁定时刻
const activeHour = computed(() => (
  hoveredHour.value != null ? hoveredHour.value : selectedHour.value
))

// activeHourData：取出当前读数时刻对应的总需求与 5 类分项数据对象
const activeHourData = computed(() => (
  curveData.value.hours[activeHour.value] || curveData.value.hours[0]
))

// 按真实像素 1:1 绘制 viewBox，避免宽窄视口下圆形游标点与刻度文字发生横向拉伸变形
const PAD_LEFT = 30
const PAD_RIGHT = 12
const PAD_TOP = 16
const PAD_BOTTOM = 18

const plotWidth = computed(() => Math.max(120, stageWidth.value - PAD_LEFT - PAD_RIGHT))
const plotHeight = computed(() => Math.max(44, stageHeight.value - PAD_TOP - PAD_BOTTOM))

function xAtHour(hour) {
  return PAD_LEFT + (hour / 23) * plotWidth.value
}

function yAtHundreds(val) {
  const clamped = Math.max(0, Math.min(curveData.value.yMaxHundreds, val))
  return PAD_TOP + (1 - clamped / curveData.value.yMaxHundreds) * plotHeight.value
}

// Catmull-Rom 转平滑三次贝塞尔路径，并将控制点纵向夹在绘图基线范围内防过冲穿底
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

// 四时段分界虚线（06:00 / 12:00 / 18:00）
const periodDividers = computed(() => [6, 12, 18].map(hour => ({
  hour,
  x: xAtHour(hour),
})))

// 当前激活时段的浅青绿高亮区带
const activePeriodBand = computed(() => {
  const { startHour, endHour } = getTimePeriodHourRange(props.timePeriod)
  const xStart = startHour === 0 ? PAD_LEFT : xAtHour(startHour - 0.5)
  const xEnd = endHour === 23 ? PAD_LEFT + plotWidth.value : xAtHour(endHour + 0.5)
  return {
    x: xStart,
    width: Math.max(12, xEnd - xStart),
  }
})

// 五类功能区平滑堆叠面积路径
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
  // 防止时间气泡越出左右边界
  const pillWidth = 42
  const pillX = Math.max(PAD_LEFT, Math.min(PAD_LEFT + plotWidth.value - pillWidth, x - pillWidth / 2))
  return { x, y, pillX, pillWidth }
})

// 全天峰值标注几何位置（按真实像素边界避让当前时间游标气泡，防止窄宽桌面下两枚顶部胶囊重叠）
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

const ULTRA_SHORT_LEGEND_LABELS = {
  residential: '居',
  work: '工',
  commercial: '购',
  leisure: '休',
  public_service: '公',
}

const activeBreakdownInline = computed(() => {
  const item = activeHourData.value
  if (!item) return ''
  return item.layers
    .map(layer => `${SHORT_LEGEND_LABELS[layer.categoryId] || layer.categoryLabel} ${layer.valueHundreds.toFixed(2)}`)
    .join(' · ')
})

const activeBreakdownCompact = computed(() => {
  const item = activeHourData.value
  if (!item) return ''
  return item.layers
    .map(layer => `${ULTRA_SHORT_LEGEND_LABELS[layer.categoryId] || layer.categoryLabel.slice(0, 1)} ${layer.valueHundreds.toFixed(2)}`)
    .join(' · ')
})

// 【交互 1：坐标换算】把鼠标指针横向像素位置反算成最接近的整点小时（0~23）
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

// 【交互 2：提交时刻并反向联动顶栏】更新 selectedHour；若跨入了新的四时段区间，通知 App.vue 切换全局 timePeriod
function commitHourSelection(nextHour) {
  const safeHour = Math.max(0, Math.min(23, Math.round(nextHour)))
  selectedHour.value = safeHour
  const nextPeriod = hourToTimePeriod(safeHour)
  if (nextPeriod !== props.timePeriod) {
    emit('change-time-period', nextPeriod)
  }
}

// 【交互 3：停止轮播】重置 playing 状态并清除 setInterval 定时器
function stopPlayback() {
  playing.value = false
  if (playTimer != null) {
    window.clearInterval(playTimer)
    playTimer = null
  }
}

// 【交互 4：鼠标/指针拖动曲线游标】按下停播并锁定指针 → 移动实时预览并拖动更新 → 松开释放指针捕获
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

// 【交互 5：键盘左右方向键微调时刻】支持无障碍按小时步进并联动全局时段
function handleKeyDown(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  stopPlayback()
  const delta = event.key === 'ArrowRight' ? 1 : -1
  const next = (selectedHour.value + delta + 24) % 24
  commitHourSelection(next)
}

// 【交互 6：24 小时轮播开关】每 550ms 前进 1 小时并同步联动地图/雷达图/左侧栏
function togglePlay() {
  if (playing.value) {
    stopPlayback()
    return
  }
  playing.value = true
  playTimer = window.setInterval(() => {
    const nextHour = (selectedHour.value + 1) % 24
    commitHourSelection(nextHour)
  }, 550)
}

// syncStageSize：把 DOM 容器实际宽高同步给 SVG viewBox，避免图标或字体变形
function syncStageSize() {
  const el = stageRef.value
  if (!el) return
  if (el.clientWidth > 0) stageWidth.value = el.clientWidth
  if (el.clientHeight > 0) stageHeight.value = el.clientHeight
}

// 【生命周期 1：挂载】初始量测宽高并挂 ResizeObserver
onMounted(() => {
  syncStageSize()
  if (typeof ResizeObserver !== 'undefined' && stageRef.value) {
    resizeObserver = new ResizeObserver(syncStageSize)
    resizeObserver.observe(stageRef.value)
  }
})

// 【生命周期 2：卸载清理】停掉轮播定时器并断开 ResizeObserver
onBeforeUnmount(() => {
  stopPlayback()
  if (resizeObserver) {
    resizeObserver.disconnect()
    resizeObserver = null
  }
})
</script>

<template>
  <section class="hourly-curve-card" aria-label="24小时需求变化曲线">
    <header class="curve-head">
      <div class="curve-head-left">
        <h3 class="curve-title">24 小时需求曲线</h3>
        <span class="scope-badge" :class="{ 'is-grid': isGridMode }">
          {{ isGridMode ? props.selectedGrid.gridId : '全区' }}
        </span>
        <span class="soft-pill">{{ curveData.dayTypeLabel }}</span>
        <span class="cursor-pill" :title="`${activeHourData.periodLabel} · ${activeBreakdownInline}`">
          {{ activeHourData.label }} · {{ activeHourData.totalHundreds.toFixed(2) }}<span class="cursor-pill-unit"> {{ curveData.unitLabel }}</span>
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
            <span class="legend-text-full">{{ cat.label }}</span>
            <span class="legend-text-short">{{ ULTRA_SHORT_LEGEND_LABELS[cat.id] || cat.label }}</span>
          </span>
          <span class="legend-item legend-total">
            <i class="legend-line" aria-hidden="true"></i>
            <span class="legend-text-full">总需求</span>
            <span class="legend-text-short">总计</span>
          </span>
        </div>

        <button
          type="button"
          class="play-btn"
          :class="{ 'is-playing': playing }"
          :title="playing ? '暂停 24 小时轮播' : '按小时播放需求变化'"
          :aria-label="playing ? '暂停轮播' : '播放 24 小时需求曲线'"
          @click="togglePlay"
        >
          <span class="play-glyph" aria-hidden="true">{{ playing ? '⏸' : '▶' }}</span>
          <span>{{ playing ? '暂停' : '轮播' }}</span>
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
        aria-label="拖动或点击选择一天中的小时并联动全页时段"
        :aria-valuemin="0"
        :aria-valuemax="23"
        :aria-valuenow="selectedHour"
        :aria-valuetext="`${activeHourData.label}，${activeHourData.totalHundreds.toFixed(2)} ${curveData.unitLabel}`"
        @pointerdown="handlePointerDown"
        @pointermove="handlePointerMove"
        @pointerup="handlePointerUp"
        @pointercancel="handlePointerUp"
        @pointerleave="handlePointerLeave"
        @keydown="handleKeyDown"
      >
        <!-- 当前选中时段背景高亮区带 -->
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

        <!-- 水平网格线与左侧 Y 轴刻度 -->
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

        <!-- 四时段分隔细虚线（06:00 / 12:00 / 18:00） -->
        <line
          v-for="div in periodDividers"
          :key="`div-${div.hour}`"
          :x1="div.x"
          :y1="PAD_TOP"
          :x2="div.x"
          :y2="PAD_TOP + plotHeight"
          class="period-divider-line"
        />

        <!-- 五类功能区纵向柔和渐变定义 -->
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
            <stop offset="0%" :stop-color="cat.color" stop-opacity="0.88" />
            <stop offset="100%" :stop-color="cat.color" stop-opacity="0.34" />
          </linearGradient>
        </defs>

        <!-- 五类功能区堆叠面积（渐变填充） -->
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

        <!-- 顶层总需求曲线 -->
        <path :d="totalLinePath" class="total-demand-line" />

        <!-- 全天峰值醒目圆点与浮动气泡（当游标逼近时自动隐藏文字气泡防碰撞） -->
        <g v-if="peakGeometry" class="peak-marker-layer">
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="6" class="peak-halo-dot" />
          <circle :cx="peakGeometry.x" :cy="peakGeometry.y" r="3.4" class="peak-core-dot" />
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

        <!-- 可拖动/悬停时间游标线、顶时刻胶囊与总需求高亮点 -->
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
          <circle
            :cx="cursorGeometry.x"
            :cy="cursorGeometry.y"
            r="3.5"
            class="scrubber-curve-dot"
          />
          <circle
            :cx="cursorGeometry.x"
            :cy="PAD_TOP + plotHeight"
            r="3.5"
            class="scrubber-handle-dot"
          />
        </g>

        <!-- X 轴关键时间刻度 -->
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
      <div class="curve-breakdown-text">
        <div class="breakdown-full micro-pill-row">
          <span
            v-for="layer in activeHourData.layers"
            :key="`mp-${layer.categoryId}`"
            class="micro-pill"
          >
            <i class="micro-dot" :style="{ backgroundColor: layer.color }" aria-hidden="true"></i>
            <span>{{ SHORT_LEGEND_LABELS[layer.categoryId] || layer.categoryLabel }} {{ layer.valueHundreds.toFixed(2) }}</span>
          </span>
        </div>
        <span class="breakdown-compact">{{ activeHourData.periodLabel }} · {{ activeBreakdownCompact }}（{{ curveData.unitLabel }}）</span>
      </div>
      <span class="curve-peak-note">
        <span class="peak-prefix">全天</span>峰值 {{ curveData.peakHour.label }} · {{ curveData.peakHour.totalHundreds.toFixed(2) }} {{ curveData.unitLabel }}
      </span>
    </footer>
  </section>
</template>

<style scoped>
.hourly-curve-card {
  height: 100%;
  min-height: 0;
  padding: 10px 14px 8px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 14px;
  box-shadow: 0 4px 18px -4px rgba(15, 23, 42, 0.07), 0 1px 3px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.curve-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.curve-head-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.curve-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.soft-pill,
.cursor-pill {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.soft-pill {
  background: #f1f5f9;
  color: #475569;
}

.scope-badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  background: #f1f5f9;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.scope-badge.is-grid {
  background: #ecfdf5;
  color: #0f766e;
}

.scope-switch {
  display: inline-flex;
  flex-shrink: 0;
  padding: 2px;
  border-radius: 7px;
  background: #f1f5f9;
}

.scope-btn {
  padding: 1px 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.scope-btn.is-active {
  background: #ffffff;
  color: #0f766e;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.cursor-pill {
  background: #f0fdfa;
  color: #0f766e;
  border: 1px solid rgba(15, 118, 110, 0.22);
}

.curve-head-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.curve-legend {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #475569;
  white-space: nowrap;
  cursor: default;
  transition: opacity 0.14s ease;
}

.legend-item.is-dimmed {
  opacity: 0.4;
}

.legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-text-short {
  display: none;
}

.legend-line {
  width: 11px;
  height: 2px;
  border-radius: 999px;
  background: #0f172a;
  flex-shrink: 0;
}

.legend-total {
  font-weight: 600;
  color: #0f172a;
}

.play-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid #cbd5e1;
  border-radius: 7px;
  background: #ffffff;
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.play-btn:hover {
  background: #f8fafc;
  border-color: #94a3b8;
}

.play-btn.is-playing {
  background: #f0fdfa;
  border-color: #0f766e;
  color: #0f766e;
}

.play-glyph {
  font-size: 9.5px;
  line-height: 1;
}

.curve-stage {
  flex: 1;
  width: 100%;
  min-height: 82px;
  min-width: 0;
}

.curve-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: ew-resize;
  user-select: none;
  touch-action: none;
  outline: none;
}

.curve-svg:focus-visible {
  border-radius: 6px;
  box-shadow: 0 0 0 2px rgba(15, 118, 110, 0.25);
}

.period-band-bg {
  fill: rgba(15, 118, 110, 0.065);
}

.period-band-cap {
  stroke: #0f766e;
  stroke-width: 1.8;
  stroke-opacity: 0.7;
}

.y-grid-line {
  stroke: #eef2f6;
  stroke-width: 1;
}

.y-grid-line.is-baseline {
  stroke: #cbd5e1;
}

.period-divider-line {
  stroke: #cbd5e1;
  stroke-width: 1;
  stroke-dasharray: 2.5 3;
}

.axis-tick-text {
  font-size: 10px;
  fill: #64748b;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.area-layer {
  opacity: 0.92;
  transition: opacity 0.14s ease;
}

.area-layer.is-dimmed {
  opacity: 0.25;
}

.area-layer.is-highlighted {
  opacity: 1;
}

.total-demand-line {
  fill: none;
  stroke: #0f172a;
  stroke-width: 1.95;
  stroke-linecap: round;
  stroke-linejoin: round;
  pointer-events: none;
}

.peak-marker-layer {
  pointer-events: none;
}

.peak-halo-dot {
  fill: #f59e0b;
  fill-opacity: 0.26;
}

.peak-core-dot {
  fill: #d97706;
  stroke: #ffffff;
  stroke-width: 1.4;
}

.peak-badge-bg {
  fill: #d97706;
}

.peak-badge-text {
  font-size: 9px;
  font-weight: 700;
  fill: #ffffff;
  font-variant-numeric: tabular-nums;
}

.scrubber-line {
  stroke: #0f766e;
  stroke-width: 1.4;
  pointer-events: none;
}

.scrubber-time-pill {
  fill: #f0fdfa;
  stroke: #0f766e;
  stroke-width: 0.8;
  pointer-events: none;
}

.scrubber-time-text {
  font-size: 9.5px;
  font-weight: 700;
  fill: #0f766e;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.scrubber-curve-dot {
  fill: #ffffff;
  stroke: #0f172a;
  stroke-width: 1.8;
  pointer-events: none;
}

.scrubber-handle-dot {
  fill: #0f766e;
  stroke: #ffffff;
  stroke-width: 1.4;
  pointer-events: none;
}

.curve-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.curve-breakdown-text,
.curve-peak-note {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.micro-pill-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.micro-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #f8fafc;
  border: 1px solid #e6edf5;
  font-size: 10.5px;
  font-weight: 600;
  color: #334155;
}

.micro-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.curve-peak-note {
  flex-shrink: 0;
  padding: 1px 8px;
  border-radius: 999px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  color: #b45309;
  font-weight: 700;
}

.breakdown-compact {
  display: none;
}

@media (max-width: 1120px) {
  /* 窄屏桌面下隐藏标题栏冗余的日型与时刻胶囊，避免与「格内/全区」及图例重叠 */
  .soft-pill,
  .cursor-pill {
    display: none;
  }
}

@media (max-width: 1440px) {
  .hourly-curve-card {
    padding: 8px 11px 6px;
  }

  .curve-head {
    gap: 5px;
  }

  .curve-head-left,
  .curve-head-right {
    gap: 5px;
  }

  .curve-title {
    font-size: 12.5px;
  }

  .soft-pill,
  .cursor-pill {
    font-size: 10px;
    padding: 1px 6px;
  }

  .cursor-pill-unit,
  .peak-prefix,
  .breakdown-full {
    display: none;
  }

  .breakdown-compact {
    display: inline;
  }

  .curve-legend {
    gap: 4px;
  }

  .legend-item {
    font-size: 10px;
    gap: 2.5px;
  }

  .legend-text-full {
    display: none;
  }

  .legend-text-short {
    display: inline;
  }

  .play-btn {
    height: 21px;
    padding: 0 6px;
    font-size: 10px;
  }
}

@media (max-height: 860px) {
  .hourly-curve-card {
    padding: 8px 11px 6px;
    gap: 3px;
  }

  .curve-title {
    font-size: 12.5px;
  }

  .soft-pill,
  .cursor-pill {
    font-size: 10px;
    padding: 1px 6px;
  }

  .curve-stage {
    min-height: 78px;
  }

  .curve-foot {
    font-size: 10px;
  }
}
</style>
