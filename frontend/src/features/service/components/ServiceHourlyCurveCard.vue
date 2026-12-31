<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { applyServiceRestrictions } from '../models/serviceCapacity.js'
import {
  buildNextHourForecast,
  getTimePeriodHourRange,
} from '../models/serviceHourlyCurve.js'
import {
  buildService24hAnalytics,
  formatStationShortTitle,
} from '../models/serviceLiveStatus.js'
import { POLICY_THRESHOLDS } from '../models/serviceQueueModel.js'

const PLAN_MANAGE_THRESHOLD_PCT = POLICY_THRESHOLDS.manageEnterPlanPct

// 24 小时服务监控双形态模块（Kepler 底部悬浮时间轴 ⇄ 展开决策分析面板）：
// 1. 默认收起为 52px 居中悬浮时间轴胶囊，含 24h 负荷微柱滑轨、3px 路网 TTI 拥堵色带、播放与日型切换，绝不挤压地图视野；
// 2. 点击「展开分析」平滑升起完整 24h 决策面板：支持真正可用的「单站 / 全区」对照（含闭站灰带与全区均值虚线）、
//    「负荷率 / 排队时长 / 分时电价」三态切换、「工作日 vs 周末」虚线对比，以及「推荐错峰 / 高峰预警」一键跳转标签；
// 3. 保留键盘操作、鼠标拖动游标、顶部调高与定时器/ResizeObserver 卸载清理。

const props = defineProps({
  evTotalVehicles: Number,
  stationLoads: Object,
  operationalImpact: Object,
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
  selectedStation: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  stationRoadAnnotations: {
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
const stageWidth = ref(720)
const stageHeight = ref(118)

const expanded = ref(false)
const scopeMode = ref('district') // 'district' | 'station'
const metricMode = ref('load') // 'load' | 'queue' | 'price'
const showCompareDay = ref(false)

const selectedHour = computed(() => (
  props.activeHour != null
    ? Math.max(0, Math.min(23, Math.floor(props.activeHour)))
    : getTimePeriodHourRange(props.timePeriod).defaultHour
))
const hoveredHour = ref(null)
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

// 选中充电站变化时：有站自动切入单站视角，清空选站回退全区
watch(
  () => props.selectedStation?.id || '',
  nextId => {
    if (nextId) {
      scopeMode.value = 'station'
    } else {
      scopeMode.value = 'district'
    }
  },
  { immediate: true },
)

const analytics = computed(() => buildService24hAnalytics({
  dayType: props.dayType,
  scope: scopeMode.value,
  selectedStation: props.selectedStation,
  stations: applyServiceRestrictions(props.stations, props.operationalImpact),
  evTotalVehicles: props.evTotalVehicles,
  stationLoads: props.stationLoads,
  timePeriod: props.timePeriod,
  showCompareDay: showCompareDay.value,
  stationRoadAnnotations: props.stationRoadAnnotations,
}))

const activeHour = computed(() => (
  hoveredHour.value != null ? hoveredHour.value : selectedHour.value
))

const activeItem = computed(() => (
  analytics.value.hours[activeHour.value] || analytics.value.hours[0]
))

// 供负荷视图使用的 +1h 推演：单站模式下若当前或下一小时闭站，不把全区负荷伪装成单站预测
const forecastInputHours = computed(() => (
  analytics.value.hours.map(item => ({
    ...item,
    loadPct: scopeMode.value === 'station' ? item.loadPct : (item.loadPct ?? item.districtLoadPct),
  }))
))

const nextHourItem = computed(() => {
  const nextH = (activeHour.value + 1) % 24
  return analytics.value.hours[nextH] || null
})

const forecast = computed(() => {
  if (scopeMode.value === 'station') {
    if (!activeItem.value?.isOpen || !nextHourItem.value?.isOpen || nextHourItem.value?.loadPct == null) {
      return null
    }
  }
  return buildNextHourForecast(forecastInputHours.value, activeHour.value)
})

const dockNextLabel = computed(() => {
  if (scopeMode.value === 'station' && (!activeItem.value?.isOpen || !nextHourItem.value?.isOpen)) {
    return nextHourItem.value?.isOpen === false ? '→ +1h 闭站' : ''
  }
  if (forecast.value && Number.isFinite(forecast.value.nextLoadPct)) {
    return `→ +1h ${forecast.value.nextLoadPct.toFixed(1)}%`
  }
  return ''
})

// 切换到无电价站点时自动回退负荷视图，避免卡在禁用的空白电价图
watch(
  () => analytics.value.hasPriceData,
  (hasPrice) => {
    if (!hasPrice && metricMode.value === 'price') {
      metricMode.value = 'load'
    }
  },
)

const shortStationLabel = computed(() => (
  props.selectedStation?.name ? formatStationShortTitle(props.selectedStation.name) : ''
))

// 绘图区几何
const PAD_LEFT = 44
const PAD_RIGHT = 14
const PAD_TOP = 20
const PAD_BOTTOM = 22

const plotWidth = computed(() => Math.max(200, stageWidth.value - PAD_LEFT - PAD_RIGHT))
const plotHeight = computed(() => Math.max(52, stageHeight.value - PAD_TOP - PAD_BOTTOM))

function xAtHour(hourPos) {
  const step = plotWidth.value / 24
  return PAD_LEFT + (hourPos + 0.5) * step
}

function yAtValue(value) {
  if (metricMode.value === 'queue') {
    const maxV = analytics.value.maxQueueMinutes || 15
    const clamped = Math.max(0, Math.min(maxV, value))
    return PAD_TOP + (1 - clamped / maxV) * plotHeight.value
  }
  if (metricMode.value === 'price') {
    const maxV = analytics.value.maxPriceYuan || 2
    const clamped = Math.max(0, Math.min(maxV, value))
    return PAD_TOP + (1 - clamped / maxV) * plotHeight.value
  }
  return PAD_TOP + (1 - value / analytics.value.yMax) * plotHeight.value
}

const yAxisUnit = computed(() => {
  if (metricMode.value === 'queue') return analytics.value.isBlockingMetric ? '%' : '分'
  if (metricMode.value === 'price') return '元'
  return '%'
})

const isFourPeriodMode = computed(() => (
  analytics.value.isAllPeriodLocked && Array.isArray(analytics.value.periodSummaryBars) && analytics.value.periodSummaryBars.length === 4
))

const fourPeriodBars = computed(() => {
  if (!isFourPeriodMode.value) return []
  const step = plotWidth.value / 4
  const bw = Math.min(82, Math.max(38, step * 0.48))
  const baselineY = PAD_TOP + plotHeight.value
  return analytics.value.periodSummaryBars.map((item, idx) => {
    const cx = PAD_LEFT + (idx + 0.5) * step
    let rawVal = null
    if (metricMode.value === 'load') rawVal = item.loadPct
    else if (metricMode.value === 'queue') rawVal = item.isBlockingMetric ? item.blockingPct : item.queueMinutes
    else rawVal = item.priceYuan
    const hasVal = typeof rawVal === 'number' && Number.isFinite(rawVal)
    const y = hasVal ? yAtValue(rawVal) : baselineY
    const height = hasVal ? Math.max(3, baselineY - y) : 0
    let tone = 'normal'
    if (!item.isOpen) tone = 'closed'
    else if (metricMode.value === 'queue') {
      if (item.queueLevel === 'congested') tone = 'danger'
      else if (item.queueLevel === 'busy' || item.queueLevel === 'mild') tone = 'warn'
      else tone = 'teal'
    } else if (metricMode.value === 'price') {
      tone = 'sky'
    } else {
      tone = item.loadPct >= 100 ? 'danger' : (item.loadPct >= PLAN_MANAGE_THRESHOLD_PCT ? 'warn' : 'current')
    }
    const valueLabel = !hasVal
      ? '待补'
      : (metricMode.value === 'load'
        ? `${rawVal.toFixed(1)}%`
        : (metricMode.value === 'price'
          ? `¥${rawVal.toFixed(2)}`
          : (item.isBlockingMetric ? `${Math.round(rawVal)}%` : `${Math.round(rawVal)}分`)))
    return {
      ...item,
      cx,
      x: cx - bw / 2,
      y,
      width: bw,
      height,
      hasVal,
      tone,
      valueLabel,
    }
  })
})

const peakWindowLabel = computed(() => {
  const win = analytics.value.peakWarningWindow
  if (!win) return ''
  if (win.label === '00:00–24:00') return '全天 00时–24时'
  return `${win.isExceed ? '高峰' : '峰值'} ${win.label.replace(/:00/g, '时')}`
})

const yGridLines = computed(() => {
  let ticks = analytics.value.yTicks
  if (metricMode.value === 'queue') {
    const maxV = analytics.value.maxQueueMinutes || 15
    ticks = [0, Math.round(maxV / 3), Math.round((maxV * 2) / 3), maxV]
  } else if (metricMode.value === 'price') {
    const maxV = analytics.value.maxPriceYuan || 2
    ticks = [0, Number((maxV / 2).toFixed(1)), maxV]
  }
  return ticks.map(tick => ({ tick, y: yAtValue(tick) }))
})

const xTicks = computed(() => [0, 6, 12, 18, 23].map(hour => ({
  hour,
  label: `${String(hour).padStart(2, '0')}:00`,
  x: xAtHour(hour),
})))

const barWidth = computed(() => {
  const step = plotWidth.value / 24
  return Math.max(7, Math.min(20, step * 0.54))
})

const closedBands = computed(() => {
  const step = plotWidth.value / 24
  return analytics.value.hours
    .filter(item => !item.isOpen)
    .map(item => ({
      hour: item.hour,
      x: PAD_LEFT + item.hour * step,
      width: step,
    }))
})

const chartBars = computed(() => {
  const baselineY = PAD_TOP + plotHeight.value
  const current = activeHour.value
  const halfBar = barWidth.value / 2

  return analytics.value.hours.map(item => {
    const cx = xAtHour(item.hour)
    let rawVal = null
    if (metricMode.value === 'load') rawVal = item.loadPct
    else if (metricMode.value === 'queue') rawVal = item.queueMinutes
    else rawVal = item.priceYuan

    const hasVal = typeof rawVal === 'number' && Number.isFinite(rawVal)
    const y = hasVal ? yAtValue(rawVal) : baselineY
    const height = hasVal ? Math.max(2, baselineY - y) : 0

    let tone = 'normal'
    if (!item.isOpen) {
      tone = 'closed'
    } else if (metricMode.value === 'queue') {
      if (item.queueLevel === 'congested') tone = 'danger'
      else if (item.queueLevel === 'busy' || item.queueLevel === 'mild') tone = 'warn'
      else tone = 'teal'
    } else if (metricMode.value === 'price') {
      const minP = analytics.value.recommendedWindow?.minPriceYuan
      tone = (minP != null && item.priceYuan != null && item.priceYuan <= minP + 0.05) ? 'teal' : 'sky'
    } else {
      tone = item.hour < current ? 'past' : (item.hour === current ? 'current' : 'future')
    }

    return {
      ...item,
      cx,
      x: cx - halfBar,
      y,
      width: barWidth.value,
      height,
      hasVal,
      tone,
      isCurrent: item.hour === current,
    }
  })
})

// 负荷视图：当前值轨迹实线（按开闭分段）
const observedLoadPaths = computed(() => {
  if (metricMode.value !== 'load') return []
  const paths = []
  let seg = []
  for (const item of analytics.value.hours) {
    if (item.hour > activeHour.value) break
    if (item.isOpen && item.loadPct != null) {
      seg.push(`${seg.length === 0 ? 'M' : 'L'} ${xAtHour(item.hour).toFixed(1)},${yAtValue(item.loadPct).toFixed(1)}`)
    } else if (seg.length > 0) {
      paths.push(seg.join(' '))
      seg = []
    }
  }
  if (seg.length > 0) paths.push(seg.join(' '))
  return paths
})

// 缺少供给时断开虚线，不能画成 0% 或跨过缺口插值。
function referencePath(field) {
  const hours = analytics.value.hours
  return hours.map((h, idx) => {
    if (!Number.isFinite(h[field])) return ''
    const command = Number.isFinite(hours[idx - 1]?.[field]) ? 'L' : 'M'
    return `${command} ${xAtHour(h.hour).toFixed(1)},${yAtValue(h[field]).toFixed(1)}`
  }).join(' ').trim()
}

const districtRefPath = computed(() => metricMode.value === 'load' && analytics.value.effectiveScope === 'station'
  ? referencePath('districtLoadPct') : '')
const compareDayPath = computed(() => metricMode.value === 'load' && showCompareDay.value
  ? referencePath('compareLoadPct') : '')

// 路网 TTI 3px 细色带（沿横轴排布）
const roadRibbonCells = computed(() => {
  const step = plotWidth.value / 24
  return analytics.value.hours.map(item => ({
    hour: item.hour,
    x: PAD_LEFT + item.hour * step,
    width: Math.max(1, step - 1),
    color: item.roadColor,
    title: item.tti != null
      ? `${item.label} 路网${item.roadStatusLabel}（TTI ${item.tti} · ${item.roadSpeedKmh ?? '—'} km/h）`
      : `${item.label} 路网数据加载中`,
  }))
})

function formatScenarioLoad(item) {
  if (item?.isOpen === false) return '闭站'
  if (item?.loadPct == null) return item?.loadStatusLabel || '供给能力待补'
  return `估算负荷 ${item.loadPct.toFixed(1)}%`
}

const activeReadoutText = computed(() => {
  const item = activeItem.value
  if (!item) return ''
  if (!item.isOpen) return `${item.label} · 非营业闭站`
  const loadText = item.loadPct != null ? `规划负荷 ${item.loadPct.toFixed(1)}%` : item.loadStatusLabel
  const physText = item.physLoadPct != null ? `运行占用 ${item.physLoadPct.toFixed(1)}%` : ''
  const queueText = item.isBlockingMetric
    ? (item.blockingPct != null ? `满位风险 ${item.blockingPct.toFixed(1)}%` : '')
    : (item.queueMinutes === 0
      ? '免排队'
      : (item.queueMinutes != null
        ? (item.queueIsCapped ? `排队 ≥ ${item.queueMinutes}分` : `排队 ${item.queueMinutes}分`)
        : ''))
  const priceText = item.priceYuan != null ? `¥${item.priceYuan.toFixed(2)}` : ''
  return [item.label, loadText, physText, item.loadSourceLabel, queueText, priceText].filter(Boolean).join(' · ')
})

function commitHour(nextHour) {
  emit('change-hour', nextHour)
}

function resolveHourFromClientX(clientX) {
  const el = svgRef.value
  if (!el) return selectedHour.value
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0) return selectedHour.value
  const svgX = ((clientX - rect.left) / rect.width) * stageWidth.value
  const ratio = (svgX - PAD_LEFT) / Math.max(1, plotWidth.value)
  return Math.max(0, Math.min(23, Math.floor(ratio * 24)))
}

function handlePointerDown(event) {
  if (event.button !== 0) return
  event.preventDefault()
  dragging.value = true
  const hour = resolveHourFromClientX(event.clientX)
  hoveredHour.value = hour
  commitHour(hour)
  event.currentTarget?.setPointerCapture?.(event.pointerId)
}

function handlePointerMove(event) {
  const hour = resolveHourFromClientX(event.clientX)
  hoveredHour.value = hour
  if (dragging.value) commitHour(hour)
}

function handlePointerUp(event) {
  if (!dragging.value) return
  dragging.value = false
  hoveredHour.value = null
  if (event.currentTarget?.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture(event.pointerId)
  }
}

function handlePointerLeave() {
  if (!dragging.value) hoveredHour.value = null
}

function handleKeydown(event) {
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    hoveredHour.value = null
    commitHour((selectedHour.value + 1) % 24)
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault()
    hoveredHour.value = null
    event.preventDefault()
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
  }, 1100)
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

// 暴露给父组件/右侧单站抽屉：一键展开完整单站 24h 分析
function openExpandedStationView() {
  if (props.selectedStation) {
    scopeMode.value = 'station'
  }
  expanded.value = true
}

defineExpose({
  openExpandedStationView,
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
  <!-- 形态 A（默认）：Kepler × Felt 居中悬浮时间轴播放条（高 52px，不压迫地图视野） -->
  <section
    v-if="!expanded"
    class="floating-time-dock"
    aria-label="24 小时服务监控悬浮时间轴"
  >
    <button
      type="button"
      class="dock-play-btn"
      :class="{ 'is-playing': playing }"
      :title="playing ? '暂停 24 小时轮播' : '播放 24 小时演进'"
      :aria-label="playing ? '暂停播放' : '开始播放'"
      @click="togglePlayback"
    >
      <svg v-if="playing" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
      <svg v-else viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3.5 2.2 9.8 6l-6.3 3.8V2.2Z" fill="currentColor" />
      </svg>
    </button>

    <!-- 24 小时迷你负荷柱 + 底部 3px 路网拥堵色带 -->
    <div class="dock-scrub-wrap" role="group" aria-label="24 小时快速时刻滑轨">
      <div class="dock-mini-bars">
        <button
          v-for="item in analytics.hours"
          :key="`dock-${item.hour}`"
          type="button"
          class="dock-bar-btn"
          :class="{
            'is-active': item.hour === activeHour,
            'is-closed': !item.isOpen,
            'is-exceed': item.isOpen && item.loadPct != null && item.loadPct >= PLAN_MANAGE_THRESHOLD_PCT,
          }"
          :title="[item.label, formatScenarioLoad(item), item.loadSourceLabel].filter(Boolean).join(' · ')"
          @click="commitHour(item.hour)"
        >
          <span
            class="dock-bar-fill"
            :style="{ height: `${item.loadPct != null ? Math.min(100, Math.max(0, item.loadPct / analytics.yMax * 100)) : 0}%` }"
          ></span>
        </button>
      </div>
      <div class="dock-tti-ribbon" aria-hidden="true">
        <span
          v-for="item in analytics.hours"
          :key="`tti-${item.hour}`"
          class="dock-tti-cell"
          :style="{ backgroundColor: item.roadColor }"
        ></span>
      </div>
    </div>

    <div class="dock-readout">
      <strong class="dock-clock">{{ activeItem?.label || '09:00' }}</strong>
      <span class="dock-load" :title="activeItem?.loadSourceLabel">{{ formatScenarioLoad(activeItem) }}</span>
      <span v-if="dockNextLabel" class="dock-next">{{ dockNextLabel }}</span>
    </div>

    <button
      type="button"
      class="dock-expand-btn"
      @click="expanded = true"
    >
      <span>24h 分析</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </section>

  <!-- 形态 B（展开）：24 小时服务监控多维决策面板（单站/全区 + 负荷/排队/电价 + 错峰窗口） -->
  <section
    v-else
    ref="cardRef"
    class="service-curve-card"
    :class="{ 'is-resizing': isResizing, 'has-right-drawer': props.hasRightDrawer }"
    :style="resizableStyle"
    aria-label="24 小时服务监控决策分析面板"
  >
    <!-- 顶部拖拽调高条 -->
    <div
      class="top-resize-strip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整 24 小时分析面板高度，双击恢复默认"
      title="拖动调整面板高度（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <span class="top-resize-pill"></span>
    </div>

    <header class="curve-header">
      <div class="header-left">
        <h2 class="curve-title">{{ isFourPeriodMode ? '全时段 · 4 代表时段' : '24h 情景' }}</h2>

        <!-- 紧凑「单站 / 全区」范围切换（右侧抽屉已展示完整站名，顶栏去重留呼吸感） -->
        <div class="seg-group" role="group" aria-label="统计范围">
          <button
            type="button"
            class="seg-btn"
            :class="{ 'is-active': analytics.effectiveScope === 'station' }"
            :disabled="!props.selectedStation"
            :title="props.selectedStation ? `查看 ${props.selectedStation.name} 单站 24h 曲线` : '在地图或左侧栏选中站点后启用单站视角'"
            @click="scopeMode = 'station'"
          >
            单站
          </button>
          <button
            type="button"
            class="seg-btn"
            :class="{ 'is-active': analytics.effectiveScope === 'district' }"
            @click="scopeMode = 'district'"
          >
            全区
          </button>
        </div>
      </div>

      <div class="header-right">
        <!-- 三态指标切换：负荷 / 排队 / 电价 -->
        <div class="seg-group" role="tablist" aria-label="24 小时分析指标">
          <button
            type="button"
            role="tab"
            class="seg-btn"
            :class="{ 'is-active': metricMode === 'load' }"
            :aria-selected="metricMode === 'load'"
            title="24 小时估算负荷走势"
            @click="metricMode = 'load'"
          >
            <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 10.6V6.8M5.4 10.6V4.2M8.6 10.6V5.6M11.8 10.6V2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
            <span>负荷</span>
          </button>
          <button
            type="button"
            role="tab"
            class="seg-btn"
            :class="{ 'is-active': metricMode === 'queue' }"
            :aria-selected="metricMode === 'queue'"
            title="24 小时预估排队时长"
            @click="metricMode = 'queue'"
          >
            <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M4.2 2h5.6M4.2 12h5.6M4.8 2v2c0 1.2 2.2 2.2 2.2 3s-2.2 1.8-2.2 3v2M9.2 2v2c0 1.2-2.2 2.2-2.2 3s2.2 1.8 2.2 3v2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
            </svg>
            <span>{{ analytics.isBlockingMetric ? '满位风险' : '排队' }}</span>
          </button>
          <button
            type="button"
            role="tab"
            class="seg-btn"
            :class="{ 'is-active': metricMode === 'price' }"
            :aria-selected="metricMode === 'price'"
            :disabled="!analytics.hasPriceData"
            title="24 小时分时电价"
            @click="metricMode = 'price'"
          >
            <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M4.2 2.5 7 6.3 9.8 2.5M4.2 7.2h5.6M4.2 9.4h5.6M7 6.3v5.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>电价</span>
          </button>
        </div>

        <button
          v-if="metricMode === 'load'"
          type="button"
          class="compare-toggle"
          :class="{ 'is-active': showCompareDay }"
          :title="`叠加${analytics.compareDayTypeLabel}全区负荷虚线对比`"
          @click="showCompareDay = !showCompareDay"
        >
          <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2 9.5 5.2 6l2.8 2.4L12 3.8" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M2 11.4 5.5 9.2 9 10.6 12 8.2" stroke="currentColor" stroke-width="1.15" stroke-dasharray="2 2" stroke-linecap="round" />
          </svg>
          <span>{{ analytics.compareDayTypeLabel }}对比</span>
        </button>

        <span class="header-divider" aria-hidden="true"></span>

        <button
          type="button"
          class="icon-ctrl-btn play-btn"
          :class="{ 'is-playing': playing }"
          :title="playing ? '暂停 24 小时轮播' : '播放 24 小时演进'"
          :aria-label="playing ? '暂停轮播' : '播放演进'"
          @click="togglePlayback"
        >
          <svg v-if="playing" class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M4 2.5v7M8 2.5v7" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" />
          </svg>
          <svg v-else class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M3.4 2.2 9.5 6l-6.1 3.8V2.2Z" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          class="icon-ctrl-btn collapse-dock-btn"
          title="收起为底部悬浮时间轴"
          aria-label="收起 24 小时分析面板"
          @click="expanded = false"
        >
          <svg class="ctrl-sym" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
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
        <!-- 水平网格线 -->
        <g>
          <line
            v-for="row in yGridLines"
            :key="`g-${row.tick}`"
            :x1="PAD_LEFT"
            :x2="PAD_LEFT + plotWidth"
            :y1="row.y"
            :y2="row.y"
            class="grid-line"
          />
          <text
            v-for="row in yGridLines"
            :key="`t-${row.tick}`"
            :x="PAD_LEFT - 6"
            :y="row.y + 3"
            text-anchor="end"
            class="axis-tick"
          >
            {{ row.tick }}
          </text>
          <text :x="PAD_LEFT - 6" :y="PAD_TOP - 6" text-anchor="end" class="axis-unit">
            {{ yAxisUnit }}
          </text>
        </g>

        <!-- 单站非营业闭站灰带 -->
        <g v-if="!isFourPeriodMode">
          <rect
            v-for="band in closedBands"
            :key="`cb-${band.hour}`"
            :x="band.x"
            :y="PAD_TOP"
            :width="band.width"
            :height="plotHeight"
            class="closed-band"
          />
        </g>

        <!-- 4 代表时段聚合柱（全时段综合锁定态，绝不将单一均值摊平为 24 根同高柱） -->
        <g v-if="isFourPeriodMode">
          <line
            v-if="metricMode === 'load'"
            :x1="PAD_LEFT"
            :x2="PAD_LEFT + plotWidth"
            :y1="yAtValue(PLAN_MANAGE_THRESHOLD_PCT)"
            :y2="yAtValue(PLAN_MANAGE_THRESHOLD_PCT)"
            class="threshold-line"
          />
          <text
            v-if="metricMode === 'load'"
            :x="PAD_LEFT + plotWidth - 2"
            :y="yAtValue(PLAN_MANAGE_THRESHOLD_PCT) - 4"
            text-anchor="end"
            class="threshold-label"
          >
            调控线 {{ PLAN_MANAGE_THRESHOLD_PCT }}%
          </text>
          <g v-for="bar in fourPeriodBars" :key="`p4-${bar.key}`">
            <rect
              :x="bar.x"
              :y="bar.y"
              :width="bar.width"
              :height="bar.height"
              rx="4"
              class="hour-bar"
              :class="[`is-${bar.tone}`]"
            >
              <title>{{ bar.label }}（{{ bar.rangeLabel }}）· {{ bar.valueLabel }}</title>
            </rect>
            <text
              :x="bar.cx"
              :y="Math.max(PAD_TOP + 10, bar.y - 5)"
              text-anchor="middle"
              class="axis-tick"
            >
              {{ bar.valueLabel }}
            </text>
            <text
              :x="bar.cx"
              :y="stageHeight - 4"
              text-anchor="middle"
              class="axis-tick"
            >
              {{ bar.label }} {{ bar.rangeLabel }}
            </text>
          </g>
        </g>

        <!-- 调控线（与单站抽屉、全时段视图统一复用 POLICY_THRESHOLDS.manageEnterPlanPct） -->
        <g v-else-if="metricMode === 'load'">
          <line
            :x1="PAD_LEFT"
            :x2="PAD_LEFT + plotWidth"
            :y1="yAtValue(PLAN_MANAGE_THRESHOLD_PCT)"
            :y2="yAtValue(PLAN_MANAGE_THRESHOLD_PCT)"
            class="threshold-line"
          />
          <text :x="PAD_LEFT + plotWidth - 2" :y="yAtValue(PLAN_MANAGE_THRESHOLD_PCT) - 4" text-anchor="end" class="threshold-label">
            调控线 {{ PLAN_MANAGE_THRESHOLD_PCT }}%
          </text>
        </g>

        <!-- 24 小时柱体 -->
        <g v-if="!isFourPeriodMode">
          <rect
            v-for="bar in chartBars"
            :key="`bar-${bar.hour}`"
            :x="bar.x"
            :y="bar.y"
            :width="bar.width"
            :height="bar.height"
            rx="2.5"
            class="hour-bar"
            :class="[`is-${bar.tone}`, { 'is-active': bar.isCurrent }]"
          />
        </g>

        <!-- 对照虚线（全区均值 / 工作日周末对比） -->
        <path v-if="!isFourPeriodMode && districtRefPath" :d="districtRefPath" fill="none" class="ref-dashed-line is-district" />
        <path v-if="!isFourPeriodMode && compareDayPath" :d="compareDayPath" fill="none" class="ref-dashed-line is-compare" />

        <!-- 负荷实线轨迹 -->
        <g v-if="!isFourPeriodMode">
          <path
            v-for="(seg, idx) in observedLoadPaths"
            :key="`obs-${idx}`"
            :d="seg"
            fill="none"
            class="observed-line"
          />
        </g>

        <!-- 当前时刻竖向引导线 -->
        <line
          v-if="!isFourPeriodMode"
          :x1="xAtHour(activeHour)"
          :x2="xAtHour(activeHour)"
          :y1="PAD_TOP"
          :y2="PAD_TOP + plotHeight"
          class="cursor-guide"
        />

        <!-- 底部 3px 路网 TTI 拥堵色带 -->
        <g v-if="!isFourPeriodMode && analytics.hasRoadTti">
          <rect
            v-for="cell in roadRibbonCells"
            :key="`rb-${cell.hour}`"
            :x="cell.x"
            :y="PAD_TOP + plotHeight + 2"
            :width="cell.width"
            height="3"
            rx="1"
            :fill="cell.color"
          >
            <title>{{ cell.title }}</title>
          </rect>
        </g>

        <!-- X 轴整点刻度 -->
        <g v-if="!isFourPeriodMode">
          <text
            v-for="tick in xTicks"
            :key="`x-${tick.hour}`"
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

    <!-- 决策底栏：当前读数 + 可点击的「推荐错峰窗口 / 高峰预警时段」 -->
    <footer class="curve-footer">
      <div class="footer-left">
        <span class="active-readout">
          <span class="readout-dot" aria-hidden="true"></span>
          <span>{{ activeReadoutText }}</span>
        </span>
        <span v-if="analytics.effectiveScope === 'station' && metricMode === 'load'" class="legend-mini">
          <i class="dash-sample is-district"></i>全区均值
        </span>
        <span v-if="showCompareDay && metricMode === 'load'" class="legend-mini">
          <i class="dash-sample is-compare"></i>{{ analytics.compareDayTypeLabel }}
        </span>
      </div>

      <div class="decision-chips">
        <button
          v-if="analytics.recommendedWindow"
          type="button"
          class="decision-chip is-offpeak"
          title="点击跳转到推荐错峰低谷时段"
          @click="commitHour(analytics.recommendedWindow.jumpHour)"
        >
          <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.25" />
            <path d="M7 4.4V7l1.8 1.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
          </svg>
          <span>错峰 {{ analytics.recommendedWindow.label.replace(/:00/g, '时') }}</span>
          <strong v-if="analytics.recommendedWindow.minPriceYuan != null">
            ¥{{ analytics.recommendedWindow.minPriceYuan.toFixed(2) }}
          </strong>
        </button>

        <button
          v-if="analytics.peakWarningWindow"
          type="button"
          class="decision-chip"
          :class="analytics.peakWarningWindow.isExceed ? 'is-peak' : 'is-caution'"
          title="点击跳转到全天最高负荷时段"
          @click="commitHour(analytics.peakWarningWindow.jumpHour)"
        >
          <svg class="ctrl-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 2.2 12 11.2H2L7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            <path d="M7 5.6v2.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            <circle cx="7" cy="9.8" r="0.6" fill="currentColor" />
          </svg>
          <span>{{ peakWindowLabel }}</span>
          <strong>{{ analytics.peakWarningWindow.maxLoadPct.toFixed(1) }}%</strong>
        </button>
      </div>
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
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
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

.dock-scrub-wrap {
  flex: 1;
  min-width: 150px;
  height: 36px;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 3px;
}

.dock-mini-bars {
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
  background: #cbd5e1;
  transition: background-color 0.12s ease, height 0.2s ease;
}

.dock-bar-btn:hover .dock-bar-fill {
  background: #3b82f6;
}

.dock-bar-btn.is-exceed .dock-bar-fill {
  background: #f59e0b;
}

.dock-bar-btn.is-closed .dock-bar-fill {
  background: #e2e8f0;
}

.dock-bar-btn.is-active .dock-bar-fill {
  background: #2563eb;
}

.dock-tti-ribbon {
  height: 3px;
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 1px;
  border-radius: 999px;
  overflow: hidden;
}

.dock-tti-cell {
  height: 100%;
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

.dock-load {
  font-weight: 600;
  color: #2563eb;
}

.dock-next {
  font-size: 10px;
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

/* ===== 形态 B：无白框原地舒展 24 小时决策分析轻雾层（与底部胶囊同轴，自然融入底图） ===== */
.service-curve-card {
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
  padding: 5px 14px 9px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: hidden;
  transition: left 0.18s ease, width 0.18s ease;
  animation: service-dock-unfold 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes service-dock-unfold {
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
  .service-curve-card {
    animation: none;
  }
}

.service-curve-card.has-right-drawer {
  left: calc(50% - 10px);
  width: min(620px, calc(100% - 716px));
  min-width: 440px;
}

.service-curve-card.is-resizing {
  user-select: none;
  box-shadow: 0 12px 32px rgba(37, 99, 235, 0.14);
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

.curve-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.header-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}

.curve-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--text-primary, #18181b);
  white-space: nowrap;
  flex-shrink: 0;
}

.station-name-chip {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 118px;
  padding: 1.5px 7px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.055);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #52525b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.seg-group {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: rgba(24, 24, 27, 0.055);
  gap: 1.5px;
  flex-shrink: 0;
}

.seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 3.5px;
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.ctrl-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.85;
}

.seg-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.seg-btn.is-active {
  background: rgba(24, 24, 27, 0.095);
  color: var(--text-primary, #18181b);
  font-weight: 600;
}

.compare-toggle {
  height: 25px;
  padding: 0 8px;
  border-radius: 7px;
  border: none;
  background: rgba(24, 24, 27, 0.055);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.compare-toggle:hover {
  background: rgba(24, 24, 27, 0.1);
  color: var(--text-primary, #18181b);
}

.compare-toggle.is-active {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  font-weight: 600;
}

.header-divider {
  width: 1px;
  height: 14px;
  background: rgba(24, 24, 27, 0.1);
  flex-shrink: 0;
}

.icon-ctrl-btn {
  width: 25px;
  height: 25px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: rgba(24, 24, 27, 0.055);
  color: var(--text-secondary, #52525b);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.icon-ctrl-btn:hover {
  background: rgba(24, 24, 27, 0.11);
  color: var(--text-primary, #18181b);
}

.play-btn.is-playing {
  background: rgba(217, 119, 6, 0.16);
  color: #b45309;
}

.chart-stage {
  flex: 1;
  min-height: 92px;
  position: relative;
  outline: none;
}

.chart-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: pointer;
}

.grid-line {
  stroke: #e2e8f0;
  stroke-width: 1;
}

.axis-tick,
.axis-unit {
  font-size: 10px;
  fill: #64748b;
  font-variant-numeric: tabular-nums;
}

.closed-band {
  fill: rgba(148, 163, 184, 0.16);
}

.threshold-line {
  stroke: #dc2626;
  stroke-width: 1.2;
  stroke-dasharray: 4 3;
  opacity: 0.78;
}

.threshold-label {
  font-size: 9.5px;
  font-weight: 600;
  fill: #dc2626;
}

/* 统一 Atlas 冷灰 + 深青主色板（仅真实预警/过载才使用琥珀与红） */
.hour-bar.is-past { fill: #93c5fd; }
.hour-bar.is-current { fill: #2563eb; }
.hour-bar.is-future { fill: #e2e8f0; }
.hour-bar.is-teal { fill: #60a5fa; }
.hour-bar.is-sky { fill: #bae6fd; }
.hour-bar.is-warn { fill: #fbbf24; }
.hour-bar.is-danger { fill: #f87171; }
.hour-bar.is-closed { fill: transparent; }
.hour-bar.is-active {
  stroke: #2563eb;
  stroke-width: 1.4;
}

.observed-line {
  stroke: #2563eb;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.ref-dashed-line {
  stroke-width: 1.4;
  stroke-dasharray: 4 3;
}

.ref-dashed-line.is-district {
  stroke: #64748b;
}

.ref-dashed-line.is-compare {
  stroke: #7c3aed;
}

.cursor-guide {
  stroke: rgba(37, 99, 235, 0.35);
  stroke-width: 1.2;
  stroke-dasharray: 2 2;
}

.curve-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  flex-shrink: 0;
}

.footer-left {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  overflow: hidden;
}

.active-readout {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.readout-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.legend-mini {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.dash-sample {
  width: 12px;
  height: 0;
  border-top: 1.5px dashed #64748b;
}

.dash-sample.is-compare {
  border-color: #7c3aed;
}

.decision-chips {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.decision-chip {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 10px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
}

.decision-chip.is-offpeak {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.24);
  color: #2563eb;
}

.decision-chip.is-offpeak:hover {
  background: #dbeafe;
}

.decision-chip.is-peak {
  background: #fef2f2;
  border-color: rgba(220, 38, 38, 0.24);
  color: #b91c1c;
}

.decision-chip.is-caution {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.24);
  color: #b45309;
}
</style>
