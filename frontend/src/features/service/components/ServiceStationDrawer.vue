<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  buildService24hAnalytics,
  buildServiceLiveStatusSnapshot,
} from '../models/serviceLiveStatus.js'

// Atlas × Felt 右侧按需滑出「单站详情抽屉」：
// 1. 仅在选中充电站时出现，集中呈现单站全部维度（排队 Hero、2×2 基础参数、交直流枪位与 24h 开闭条、泰森服务区、单站 24h 微图与入口导视），彻底零重复；
// 2. 停靠于右侧工具条内侧（right: 58px），不遮挡右上/右下高德控件与底部悬浮时间轴；
// 3. 支持拖拽左边缘自定义抽屉宽度（双击复位）。

const PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const props = defineProps({
  station: {
    type: Object,
    required: true,
  },
  stations: {
    type: Array,
    default: () => [],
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
  serviceMapMode: {
    type: String,
    default: 'partition',
  },
  voronoiAnalysis: {
    type: Object,
    default: null,
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['close', 'change-hour', 'open-full-24h'])

// 抽屉左边缘调宽
const customWidth = ref(null)
const isResizing = ref(false)
let activeResizeCleanup = null

const drawerStyle = computed(() => (
  customWidth.value != null ? { width: `${customWidth.value}px` } : undefined
))

function startWidthResize(event) {
  if (event.button !== 0) return
  event.preventDefault()
  activeResizeCleanup?.()
  isResizing.value = true
  const startX = event.clientX
  const startW = customWidth.value ?? 336

  function onMove(moveEvent) {
    const nextW = Math.round(Math.max(304, Math.min(448, startW - (moveEvent.clientX - startX))))
    customWidth.value = nextW
  }

  function onStop() {
    isResizing.value = false
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onStop)
    window.removeEventListener('pointercancel', onStop)
    activeResizeCleanup = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onStop)
  window.addEventListener('pointercancel', onStop)
  activeResizeCleanup = onStop
}

function resetWidth() {
  customWidth.value = null
}

// 入口位置导视占位弹窗状态
const entryPreviewOpen = ref(false)
// 切换至「道路耗时」模式时自动折叠「泰森服务区」，切回非道路耗时模式自动展开
const voronoiCollapsed = ref(props.serviceMapMode === 'travel_time')

watch(
  () => props.serviceMapMode,
  (mode) => {
    voronoiCollapsed.value = mode === 'travel_time'
  },
)

function handleGlobalKeydown(event) {
  if (event.key === 'Escape' && entryPreviewOpen.value) {
    entryPreviewOpen.value = false
  }
}

watch(entryPreviewOpen, isOpen => {
  if (typeof window === 'undefined') return
  if (isOpen) {
    window.addEventListener('keydown', handleGlobalKeydown)
  } else {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleGlobalKeydown)
  }
})

// 复用现有单站实况快照与排队估算模型
const snapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: props.station,
  stations: props.stations,
}))

const queueInfo = computed(() => snapshot.value.queue || {
  estimatedMinutes: null,
  level: 'unknown',
  label: '数据待补',
  displayValue: '未知',
  detail: '缺少枪数或负荷参数',
})

const accentColor = computed(() => {
  const level = queueInfo.value.level
  if (level === 'smooth') return '#2563eb'
  if (level === 'mild' || level === 'busy') return '#d97706'
  if (level === 'congested') return '#dc2626'
  return '#64748b'
})

const loadBarWidth = computed(() => {
  const pct = snapshot.value.currentLoadPct
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '0%'
  return `${Math.max(0, Math.min(100, pct))}%`
})

const parkingSummaryText = computed(() => {
  const fee = props.station.parkingFeePerHour
  const freeMin = props.station.freeParkingMinutes
  if (fee === 0) return '免费停车'
  const parts = []
  if (fee !== null && fee !== undefined) parts.push(`${fee}元/时`)
  if (freeMin !== null && freeMin !== undefined && freeMin > 0) parts.push(`免 ${Math.round(freeMin)} 分`)
  return parts.length > 0 ? parts.join(' · ') : (props.station.statusLabel || '情景站点')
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

// 泰森服务区指标
const displayedPlaces = computed(() => (
  Array.isArray(props.voronoiAnalysis?.samplePlaces)
    ? props.voronoiAnalysis.samplePlaces.slice(0, 4)
    : []
))

const voronoiBarWidth = computed(() => {
  const pct = props.voronoiAnalysis?.voronoiSharePct
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct * 8)).toFixed(1)}%`
})

const coverageBarWidth = computed(() => {
  const pct = props.voronoiAnalysis?.serviceCoveragePct
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct)).toFixed(1)}%`
})

const travelBarWidth = computed(() => {
  const mins = props.voronoiAnalysis?.avgTravelMin
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return '0%'
  return `${Math.min(100, Math.max(10, (mins / 10) * 100)).toFixed(1)}%`
})

// 单站 24h 微图（单站实线 vs 全区虚线 + 闭站灰带）
const miniAnalytics = computed(() => buildService24hAnalytics({
  dayType: props.dayType,
  scope: 'station',
  selectedStation: props.station,
  stations: props.stations,
  stationRoadAnnotations: props.stationRoadAnnotations,
}))

const SPARK_W = 296
const SPARK_H = 54
const SPARK_PAD_X = 6
const SPARK_PAD_Y = 7

function sparkX(hour) {
  return SPARK_PAD_X + ((hour + 0.5) / 24) * (SPARK_W - SPARK_PAD_X * 2)
}

function sparkY(pct) {
  const clamped = Math.max(0, Math.min(100, pct))
  return SPARK_PAD_Y + (1 - clamped / 100) * (SPARK_H - SPARK_PAD_Y * 2)
}

const districtSparkPath = computed(() => (
  miniAnalytics.value.hours
    .map((h, idx) => `${idx === 0 ? 'M' : 'L'} ${sparkX(h.hour).toFixed(1)} ${sparkY(h.districtLoadPct).toFixed(1)}`)
    .join(' ')
))

const stationSparkSegments = computed(() => {
  const paths = []
  let current = []
  for (const h of miniAnalytics.value.hours) {
    if (h.isOpen && h.loadPct != null) {
      current.push(`${current.length === 0 ? 'M' : 'L'} ${sparkX(h.hour).toFixed(1)} ${sparkY(h.loadPct).toFixed(1)}`)
    } else if (current.length > 0) {
      paths.push(current.join(' '))
      current = []
    }
  }
  if (current.length > 0) paths.push(current.join(' '))
  return paths
})

const closedSparkBands = computed(() => {
  const colW = (SPARK_W - SPARK_PAD_X * 2) / 24
  return miniAnalytics.value.hours
    .filter(h => !h.isOpen)
    .map(h => ({
      hour: h.hour,
      x: SPARK_PAD_X + h.hour * colW,
      width: colW,
    }))
})

const activeSparkDot = computed(() => {
  const h = miniAnalytics.value.hours[props.activeHour] || miniAnalytics.value.hours[0]
  if (!h) return null
  const val = h.loadPct ?? h.districtLoadPct
  return {
    x: sparkX(h.hour),
    y: sparkY(val),
    isOpen: h.isOpen,
  }
})

function handleSparkClick(event) {
  const svg = event.currentTarget
  if (!svg) return
  const rect = svg.getBoundingClientRect()
  if (rect.width <= 0) return
  const ratio = Math.max(0, Math.min(0.999, (event.clientX - rect.left) / rect.width))
  emit('change-hour', Math.floor(ratio * 24))
}

function getHourSlotTitle(hour, openState) {
  const clock = `${String(hour).padStart(2, '0')}:00`
  if (openState === true) return `${clock} · 营业时段（点击切换时刻）`
  if (openState === false) return `${clock} · 非营业/闭站（点击切换时刻）`
  return `${clock} · 营业状态未知`
}

// 将交/直流枪位行数据规整为清晰的双列卡视图模型（避免固定 6/4 槽位图标误导真实枪数）
function buildBayCardModel(row, kind) {
  const total = typeof row?.gunCount === 'number' && Number.isFinite(row.gunCount) ? row.gunCount : 0
  const charging = typeof row?.chargingGuns === 'number' && Number.isFinite(row.chargingGuns) ? row.chargingGuns : 0
  const idle = typeof row?.idleGuns === 'number' && Number.isFinite(row.idleGuns) ? row.idleGuns : 0
  const specParts = String(row?.specLabel || '').split('·')
  const powerLabel = specParts.length > 1 && !specParts[1].includes('无配置') ? specParts[1] : ''
  const isClosed = snapshot.value.currentOpen === false || props.station.statusKey === 'unavailable'

  if (total <= 0) {
    return {
      kind,
      configured: false,
      isClosed,
      total: 0,
      charging: 0,
      idle: 0,
      occupancyPct: 0,
      powerLabel: '未配置',
      statusText: row?.specLabel === '未知枪数' ? '枪数待补' : '无配置',
    }
  }

  const occupancyPct = isClosed ? 0 : Math.min(100, Math.max(0, Math.round((charging / total) * 100)))
  return {
    kind,
    configured: true,
    isClosed,
    total,
    charging,
    idle,
    occupancyPct,
    powerLabel: powerLabel || (kind === 'dc' ? '直流快充' : '交流慢充'),
    statusText: isClosed ? '当前闭站' : `在充 ${charging} 枪`,
  }
}

const dcBay = computed(() => buildBayCardModel(snapshot.value.dcRow, 'dc'))
const acBay = computed(() => buildBayCardModel(snapshot.value.acRow, 'ac'))

const currentOpenStatusText = computed(() => {
  const state = snapshot.value.openingMask?.hours?.[props.activeHour]
  if (props.station.statusKey === 'unavailable' || state === false) return '闭站'
  if (state === true) return '营业中'
  return '状态未知'
})

const entryPreviewRoadLabel = computed(() => (
  props.station.address ? String(props.station.address).trim() : '文峰中路 / 建安大道辅路南侧'
))
</script>

<template>
  <aside
    class="station-drawer"
    :class="{ 'is-resizing': isResizing }"
    :style="drawerStyle"
    aria-label="充电站综合监控详情抽屉"
  >
    <!-- 左边缘调宽手柄 -->
    <div
      class="drawer-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整右侧抽屉宽度，双击恢复默认"
      title="拖动调整抽屉宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>

    <!-- 顶部站名、地址与状态徽标 -->
    <header class="drawer-head">
      <div class="drawer-identity">
        <div class="drawer-title-row">
          <h2 class="drawer-title" :title="props.station.name">{{ props.station.name }}</h2>
          <span class="status-badge" :class="`is-${snapshot.badge.tone}`">
            {{ snapshot.badge.label }}
          </span>
        </div>
        <p class="drawer-address" :title="props.station.address || ''">
          <svg class="addr-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 1.4a4.1 4.1 0 0 0-4.1 4.1c0 2.9 4.1 7.1 4.1 7.1s4.1-4.2 4.1-7.1A4.1 4.1 0 0 0 7 1.4Z" stroke="currentColor" stroke-width="1.25" />
            <circle cx="7" cy="5.5" r="1.35" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <span>{{ props.station.address || '道路地址待补充' }}</span>
        </p>
      </div>
      <button
        type="button"
        class="drawer-close-btn"
        aria-label="关闭单站详情抽屉"
        title="关闭详情 (回到全区视图)"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div class="drawer-scroll">
      <!-- 1. 排队时长与实时负荷 Hero 区 -->
      <section class="queue-hero" :class="`is-${queueInfo.level}`" :style="{ '--hero-accent': accentColor }">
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
            <span>预估排队 · {{ snapshot.currentLabel }}</span>
          </span>
          <span class="queue-pill" :class="`is-${queueInfo.level}`">{{ queueInfo.label }}</span>
        </div>

        <div class="queue-main-row">
          <strong class="queue-duration">{{ queueInfo.displayValue }}</strong>
          <span v-if="snapshot.currentLoadPct !== null" class="queue-load-text">
            <svg class="mini-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 9.8a5.2 5.2 0 1 1 9.6 0" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              <path d="M7 9.4 9.6 6.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
            <span>负荷 {{ snapshot.currentLoadPct.toFixed(1) }}%</span>
          </span>
        </div>

        <div v-if="snapshot.currentLoadPct !== null" class="load-track" aria-hidden="true">
          <div class="load-fill" :style="{ width: loadBarWidth }"></div>
          <span class="load-warn-mark" title="85% 警戒阈值"></span>
        </div>

        <p class="queue-subline">{{ queueInfo.detail }}</p>
      </section>

      <!-- 2. 2×2 符号化基础参数 + 停车与入口导视 -->
      <section class="drawer-section">
        <dl class="station-metrics">
          <div class="metric-item">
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

          <div class="metric-item">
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

          <div class="metric-item">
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

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M8 2.2 12.8 4v3.7c0 2.9-2 5.2-4.8 6.1-2.8-.9-4.8-3.2-4.8-6.1V4L8 2.2Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                <path d="m5.8 8 1.5 1.5 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>设备可用率</dt>
              <dd>{{ formatAvailability(props.station.availabilityRate) }}</dd>
            </div>
          </div>
        </dl>

        <div class="parking-action-row">
          <span class="footer-parking">
            <span class="parking-badge" aria-hidden="true">P</span>
            <span>{{ parkingSummaryText }}</span>
          </span>
          <button
            type="button"
            class="entry-preview-btn"
            @click="entryPreviewOpen = true"
          >
            <svg class="btn-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6a3.8 3.8 0 0 0-3.8 3.8c0 2.7 3.8 6.8 3.8 6.8s3.8-4.1 3.8-6.8A3.8 3.8 0 0 0 7 1.6Z" stroke="currentColor" stroke-width="1.25" />
              <circle cx="7" cy="5.4" r="1.25" stroke="currentColor" stroke-width="1.2" />
            </svg>
            <span>入口导视</span>
          </button>
        </div>
      </section>

      <!-- 3. 快慢充枪位实况（双列可用率卡 + 连续 24h 营业时间轴） -->
      <section class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <rect x="2.8" y="2.2" width="6.6" height="9.6" rx="1.5" stroke="currentColor" stroke-width="1.25" />
              <path d="M9.4 4.8h1.3a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H9.4M5.4 5.2h1.6M6.2 4.4v3.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
            </svg>
            <span>枪位实况</span>
          </h3>
          <span class="section-accent">{{ snapshot.chargingSummary.headlineText }}</span>
        </div>

        <!-- 快充 DC / 慢充 AC 双列实况卡 -->
        <div class="bay-card-grid">
          <!-- 快充 DC -->
          <div class="bay-card is-dc" :class="{ 'is-empty': !dcBay.configured, 'is-closed': dcBay.isClosed }">
            <div class="bay-head">
              <span class="bay-label">
                <svg class="bay-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M8.1 1.5 3.4 7.7h3.2l-.6 4.8 4.6-6.2H7.4l.7-4.8Z" fill="currentColor" />
                </svg>
                <span>快充 DC</span>
              </span>
              <span class="bay-power">{{ dcBay.powerLabel }}</span>
            </div>

            <template v-if="dcBay.configured">
              <div class="bay-figure-row">
                <strong class="bay-idle-num">{{ dcBay.isClosed ? '0' : dcBay.idle }}</strong>
                <span class="bay-total-unit">/ {{ dcBay.total }} 枪空闲</span>
              </div>
              <div class="bay-meter-track" aria-hidden="true">
                <span
                  class="bay-meter-fill is-dc"
                  :class="`is-${queueInfo.level}`"
                  :style="{ width: `${dcBay.occupancyPct}%` }"
                ></span>
              </div>
              <div class="bay-foot">
                <span>{{ dcBay.statusText }}</span>
                <strong class="bay-pct">{{ dcBay.isClosed ? '—' : `${dcBay.occupancyPct}%` }}</strong>
              </div>
            </template>
            <div v-else class="bay-unconfigured">
              <strong class="bay-dash">—</strong>
              <span>{{ dcBay.statusText }}</span>
            </div>
          </div>

          <!-- 慢充 AC -->
          <div class="bay-card is-ac" :class="{ 'is-empty': !acBay.configured, 'is-closed': acBay.isClosed }">
            <div class="bay-head">
              <span class="bay-label">
                <svg class="bay-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.4" stroke="currentColor" stroke-width="1.35" />
                  <circle cx="7" cy="7" r="1.5" fill="currentColor" />
                </svg>
                <span>慢充 AC</span>
              </span>
              <span class="bay-power">{{ acBay.powerLabel }}</span>
            </div>

            <template v-if="acBay.configured">
              <div class="bay-figure-row">
                <strong class="bay-idle-num">{{ acBay.isClosed ? '0' : acBay.idle }}</strong>
                <span class="bay-total-unit">/ {{ acBay.total }} 枪空闲</span>
              </div>
              <div class="bay-meter-track" aria-hidden="true">
                <span
                  class="bay-meter-fill is-ac"
                  :style="{ width: `${acBay.occupancyPct}%` }"
                ></span>
              </div>
              <div class="bay-foot">
                <span>{{ acBay.statusText }}</span>
                <strong class="bay-pct">{{ acBay.isClosed ? '—' : `${acBay.occupancyPct}%` }}</strong>
              </div>
            </template>
            <div v-else class="bay-unconfigured">
              <strong class="bay-dash">—</strong>
              <span>{{ acBay.statusText }}</span>
            </div>
          </div>
        </div>

        <!-- 连续 24h 营业时间轴（点击任意小时切换时刻） -->
        <div class="hours-timeline-block">
          <div class="hours-timeline-head">
            <span class="hours-timeline-title">
              营业时段
              <small>{{ snapshot.openingHoursLabel }}</small>
            </span>
            <span class="hours-now-pill" :class="{ 'is-closed': currentOpenStatusText === '闭站' }">
              {{ snapshot.currentLabel }} · {{ currentOpenStatusText }}
            </span>
          </div>

          <div class="hours-ribbon" role="group" aria-label="24 小时营业时段，点击切换时刻">
            <button
              v-for="(openState, hour) in snapshot.openingMask.hours"
              :key="`hour-${hour}`"
              type="button"
              class="hour-seg"
              :class="{
                'is-open': openState === true,
                'is-closed': openState === false,
                'is-unknown': openState === null,
                'is-active': hour === props.activeHour,
              }"
              :title="getHourSlotTitle(hour, openState)"
              @click="emit('change-hour', hour)"
            ></button>
          </div>

          <div class="hours-axis" aria-hidden="true">
            <span>00:00</span>
            <span>06:00</span>
            <span>12:00</span>
            <span>18:00</span>
            <span>24:00</span>
          </div>
        </div>
      </section>

      <!-- 4. 泰森服务区（道路耗时模式自动折叠，非道路耗时自动展开，支持手动点击切换） -->
      <section class="drawer-section" :class="{ 'is-section-collapsed': voronoiCollapsed }">
        <button
          type="button"
          class="section-head section-head-toggle"
          :aria-expanded="!voronoiCollapsed"
          :title="voronoiCollapsed ? '点击展开泰森服务区详情' : '点击折叠泰森服务区'"
          @click="voronoiCollapsed = !voronoiCollapsed"
        >
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <circle cx="7" cy="7" r="1.4" fill="currentColor" />
            </svg>
            <span>泰森服务区</span>
          </h3>
          <span class="section-head-right">
            <span v-if="!voronoiCollapsed && props.voronoiAnalysis?.poiTotalCount != null" class="section-meta">
              涵盖 {{ props.voronoiAnalysis.poiTotalCount }} 处地标
            </span>
            <span v-else-if="voronoiCollapsed" class="section-meta is-collapsed-tag">
              已折叠
            </span>
            <svg
              class="section-chevron"
              :class="{ 'is-open': !voronoiCollapsed }"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-if="!voronoiCollapsed">
          <div v-if="!props.voronoiAnalysis" class="empty-note">
            正在加载该站 10 分钟泰森服务区…
          </div>
          <div v-else-if="props.voronoiAnalysis.scope === 'none'" class="empty-note">
            该站当前未划定 10 分钟泰森服务区（{{ props.voronoiAnalysis.statusReason || props.voronoiAnalysis.statusLabel }}）。
          </div>
          <template v-else>
          <div class="voronoi-tiles">
            <div class="v-tile is-primary">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M7 1.8 11.8 4.6v4.8L7 12.2 2.2 9.4V4.6L7 1.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
                </svg>
                <span>泰森面积</span>
              </span>
              <div class="v-val-line">
                <strong>{{ props.voronoiAnalysis.voronoiAreaKm2 ?? '—' }}</strong>
                <span v-if="props.voronoiAnalysis.voronoiAreaKm2 != null">km²</span>
              </div>
              <div class="v-bar"><span :style="{ width: voronoiBarWidth }"></span></div>
              <span class="v-sub">
                {{ props.voronoiAnalysis.voronoiSharePct != null ? `占全区 ${props.voronoiAnalysis.voronoiSharePct}%` : '紧邻更近站' }}
              </span>
            </div>

            <div class="v-tile is-neutral">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 1.6" />
                  <circle cx="7" cy="7" r="2" stroke="currentColor" stroke-width="1.2" />
                </svg>
                <span>10分覆盖</span>
              </span>
              <div class="v-val-line">
                <strong>{{ props.voronoiAnalysis.serviceAreaKm2 ?? '—' }}</strong>
                <span v-if="props.voronoiAnalysis.serviceAreaKm2 != null">km²</span>
              </div>
              <div class="v-bar"><span :style="{ width: coverageBarWidth }"></span></div>
              <span class="v-sub">
                {{ props.voronoiAnalysis.serviceCoveragePct != null ? `覆盖 ${props.voronoiAnalysis.serviceCoveragePct}%` : '10分可达' }}
              </span>
            </div>

            <div class="v-tile is-neutral">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.2" />
                  <path d="M7 4.4V7l1.9 1.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
                <span>平均车程</span>
              </span>
              <div class="v-val-line">
                <strong>{{ props.voronoiAnalysis.avgTravelMin ?? '—' }}</strong>
                <span v-if="props.voronoiAnalysis.avgTravelMin != null">分</span>
              </div>
              <div class="v-bar"><span :style="{ width: travelBarWidth }"></span></div>
              <span class="v-sub">纯道路耗时</span>
            </div>
          </div>

          <ul v-if="displayedPlaces.length > 0" class="place-grid" role="list">
            <li
              v-for="place in displayedPlaces"
              :key="place.name"
              class="place-chip"
              :title="`${place.fullName}（${place.categoryLabel}）`"
            >
              <span class="place-pin-badge" aria-hidden="true">
                <svg viewBox="0 0 14 14" fill="none">
                  <path d="M7 1.7a3.6 3.6 0 0 0-3.6 3.6c0 2.5 3.6 6.4 3.6 6.4s3.6-3.9 3.6-6.4A3.6 3.6 0 0 0 7 1.7Z" stroke="currentColor" stroke-width="1.3" />
                  <circle cx="7" cy="5.3" r="1.15" fill="currentColor" />
                </svg>
              </span>
              <span class="place-name">{{ place.name }}</span>
            </li>
          </ul>
        </template>
        </template>
      </section>

      <!-- 5. 单站 vs 全区 24h 负荷微图 -->
      <section class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M1.8 9.8 4.8 6.4 7.4 8.2 12.2 3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <span>单站 24h 负荷走势</span>
          </h3>
          <button
            type="button"
            class="expand-24h-link"
            @click="emit('open-full-24h')"
          >
            展开完整分析 ↗
          </button>
        </div>

        <div class="spark-card">
          <svg
            class="spark-svg"
            :viewBox="`0 0 ${SPARK_W} ${SPARK_H}`"
            role="img"
            aria-label="单站与全区 24 小时负荷对比微图，点击可切换时刻"
            @click="handleSparkClick"
          >
            <rect
              v-for="band in closedSparkBands"
              :key="`closed-${band.hour}`"
              :x="band.x"
              y="2"
              :width="band.width"
              :height="SPARK_H - 4"
              fill="rgba(148, 163, 184, 0.16)"
            />
            <line
              :x1="SPARK_PAD_X"
              :x2="SPARK_W - SPARK_PAD_X"
              :y1="sparkY(85)"
              :y2="sparkY(85)"
              stroke="rgba(220, 38, 38, 0.36)"
              stroke-width="1"
              stroke-dasharray="3 2"
            />
            <path
              :d="districtSparkPath"
              fill="none"
              stroke="#94a3b8"
              stroke-width="1.2"
              stroke-dasharray="3 2.5"
            />
            <path
              v-for="(seg, idx) in stationSparkSegments"
              :key="`seg-${idx}`"
              :d="seg"
              fill="none"
              stroke="#2563eb"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <circle
              v-if="activeSparkDot"
              :cx="activeSparkDot.x"
              :cy="activeSparkDot.y"
              r="3.2"
              :fill="activeSparkDot.isOpen ? '#d97706' : '#94a3b8'"
              stroke="#ffffff"
              stroke-width="1.4"
            />
          </svg>
          <div class="spark-legend">
            <span><i class="spark-line is-station"></i>本站</span>
            <span><i class="spark-line is-district"></i>全区均值</span>
            <span class="spark-hint">点击曲线切时刻</span>
          </div>
        </div>
      </section>
    </div>

    <!-- 站点入口位置导视占位图弹窗（Teleport 到 body） -->
    <Teleport to="body">
      <div
        v-if="entryPreviewOpen"
        class="entry-modal-backdrop"
        role="dialog"
        aria-modal="true"
        :aria-label="`${props.station.name} 入口位置导视图`"
        @click.self="entryPreviewOpen = false"
      >
        <div class="entry-modal-card">
          <header class="entry-modal-head">
            <div>
              <h3 class="entry-modal-title">{{ props.station.name }}</h3>
              <p class="entry-modal-subtitle">
                入口道路：{{ entryPreviewRoadLabel }} · 营业时间：{{ snapshot.openingHoursLabel }}
              </p>
            </div>
            <button
              type="button"
              class="entry-modal-close"
              aria-label="关闭入口位置弹窗"
              @click="entryPreviewOpen = false"
            >
              ×
            </button>
          </header>

          <div class="entry-image-stage">
            <svg class="entry-diagram-svg" viewBox="0 0 600 300" role="img" :aria-label="`${props.station.name} 入口动线示意图`">
              <rect x="0" y="0" width="600" height="300" fill="#f1f5f9" />
              <rect x="16" y="14" width="568" height="190" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2" />
              <rect x="32" y="28" width="320" height="78" rx="6" fill="#eff6ff" stroke="#93c5fd" stroke-width="1.2" />
              <text x="44" y="47" fill="#2563eb" font-size="11.5" font-weight="600">快充 DC 车位区（{{ snapshot.dcRow.specLabel }}）</text>
              <g transform="translate(44, 56)">
                <g v-for="idx in 6" :key="`b-dc-${idx}`" :transform="`translate(${(idx - 1) * 48}, 0)`">
                  <rect x="0" y="0" width="40" height="40" rx="4" fill="#ffffff" stroke="#3b82f6" stroke-width="1.2" />
                  <text x="20" y="25" text-anchor="middle" fill="#2563eb" font-size="10" font-weight="600">DC{{ idx }}</text>
                </g>
              </g>
              <rect x="368" y="28" width="198" height="78" rx="6" fill="#fffbeb" stroke="#fde68a" stroke-width="1.2" />
              <text x="380" y="47" fill="#b45309" font-size="11.5" font-weight="600">慢充 AC 车位区（{{ snapshot.acRow.specLabel }}）</text>
              <g transform="translate(380, 56)">
                <g v-for="idx in 4" :key="`b-ac-${idx}`" :transform="`translate(${(idx - 1) * 44}, 0)`">
                  <rect x="0" y="0" width="36" height="40" rx="4" fill="#ffffff" stroke="#d97706" stroke-width="1.2" />
                  <text x="18" y="25" text-anchor="middle" fill="#b45309" font-size="10" font-weight="600">AC{{ idx }}</text>
                </g>
              </g>
              <rect x="0" y="224" width="600" height="64" fill="#334155" />
              <line x1="16" y1="256" x2="584" y2="256" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="12 10" />
              <text x="24" y="245" fill="#e2e8f0" font-size="11.5" font-weight="600">{{ entryPreviewRoadLabel }}（辅路右转进站）</text>
              <path d="M 196 270 L 264 270 Q 294 270 294 236 L 294 142 L 188 142" fill="none" stroke="#3b82f6" stroke-width="3" stroke-dasharray="6 4" stroke-linecap="round" />
              <polygon points="182,142 192,136 192,148" fill="#3b82f6" />
              <rect x="200" y="186" width="188" height="36" rx="8" fill="#fff7ed" stroke="#ea580c" stroke-width="1.8" />
              <text x="294" y="208" text-anchor="middle" fill="#9a3412" font-size="11.5" font-weight="600">充电站主入口 · 24h 自动道闸</text>
            </svg>
            <span class="entry-placeholder-watermark">占位示意图 · 后续可替换为站点街景实拍图</span>
          </div>
        </div>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.station-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  max-height: calc(100% - 286px);
  width: 336px;
  z-index: 21;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.station-drawer.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.drawer-width-handle {
  position: absolute;
  top: 24px;
  left: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
  transition: background-color 0.14s ease;
}

.drawer-width-handle:hover {
  background: rgba(37, 99, 235, 0.18);
}

.drawer-head {
  padding: 12px 13px 10px 15px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.drawer-identity {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.drawer-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.status-badge.is-normal {
  background: #eff6ff;
  color: #2563eb;
  border: 1px solid rgba(37, 99, 235, 0.22);
}

.status-badge.is-caution {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid rgba(217, 119, 6, 0.24);
}

.status-badge.is-exceed {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid rgba(220, 38, 38, 0.24);
}

.status-badge.is-closed {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.drawer-address {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.addr-icon {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  color: #2563eb;
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.drawer-close-btn:hover {
  background: #f1f5f9;
  color: #111827;
}

.drawer-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

/* 1. 排队 Hero */
.queue-hero {
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.queue-hero.is-smooth {
  background: #eff6ff;
  border-color: #dbeafe;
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

.queue-top-row,
.queue-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.queue-caption {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.mini-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.85;
}

.queue-pill {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
}

.queue-pill.is-smooth {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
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

.queue-duration {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--hero-accent, #2563eb);
  font-variant-numeric: tabular-nums;
}

.queue-load-text {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.load-track {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
}

.load-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--hero-accent, #2563eb);
  transition: width 0.2s ease;
}

.load-warn-mark {
  position: absolute;
  left: 85%;
  top: -2px;
  width: 1.5px;
  height: 8px;
  background: rgba(15, 23, 42, 0.34);
}

.queue-subline {
  margin: 0;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
}

/* 通用分节 */
.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 9px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.drawer-section.is-section-collapsed {
  gap: 0;
}

.section-head-toggle {
  width: 100%;
  padding: 2px 4px;
  margin: -2px -4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease;
}

.section-head-toggle:hover {
  background: rgba(15, 23, 42, 0.045);
}

.section-head-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.section-meta.is-collapsed-tag {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.055);
  color: #64748b;
  font-size: 9.8px;
}

.section-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  transition: transform 0.16s ease;
}

.section-chevron.is-open {
  transform: rotate(180deg);
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
}

.sec-sym {
  width: 13px;
  height: 13px;
  color: #2563eb;
  flex-shrink: 0;
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.section-accent {
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

/* 2. 2×2 基础参数 */
.station-metrics {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
}

.metric-sym {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  background: #f1f5f9;
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 13px;
  height: 13px;
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.metric-content dt {
  font-size: 9.5px;
  color: var(--text-muted, #6b7487);
}

.metric-content dd {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.parking-action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}

.footer-parking {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.parking-badge {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  background: #e2e8f0;
  color: #334155;
  font-size: 9.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.entry-preview-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.25);
  background: rgba(37, 99, 235, 0.06);
  color: #2563eb;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.btn-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
}

.entry-preview-btn:hover {
  background: rgba(37, 99, 235, 0.12);
}

/* 3. 枪位实况：双列精准可用率卡 + 连续 24h 营业时间轴 */
.bay-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.bay-card {
  padding: 8px 9px 7px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.bay-card.is-empty {
  background: rgba(248, 250, 252, 0.42);
  border-color: rgba(15, 23, 42, 0.055);
}

.bay-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.bay-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
}

.bay-card.is-dc .bay-sym {
  color: #2563eb;
}

.bay-card.is-ac .bay-sym {
  color: #0ea5e9;
}

.bay-card.is-empty .bay-label,
.bay-card.is-empty .bay-sym {
  color: #94a3b8;
}

.bay-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
}

.bay-power {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.05);
  font-size: 9.2px;
  font-weight: 600;
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.bay-card.is-empty .bay-power {
  background: transparent;
  padding: 0;
  color: #94a3b8;
  font-weight: 500;
}

.bay-figure-row {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.bay-idle-num {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #0f172a;
}

.bay-card.is-closed .bay-idle-num {
  color: #94a3b8;
}

.bay-total-unit {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
}

.bay-meter-track {
  height: 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.bay-meter-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.22s ease;
}

.bay-meter-fill.is-dc {
  background: linear-gradient(90deg, #2563eb 0%, #3b82f6 100%);
}

.bay-meter-fill.is-dc.is-mild,
.bay-meter-fill.is-dc.is-busy {
  background: linear-gradient(90deg, #d97706 0%, #f59e0b 100%);
}

.bay-meter-fill.is-dc.is-congested {
  background: linear-gradient(90deg, #dc2626 0%, #ef4444 100%);
}

.bay-meter-fill.is-ac {
  background: linear-gradient(90deg, #0ea5e9 0%, #38bdf8 100%);
}

.bay-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 9.8px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.bay-pct {
  font-weight: 600;
  color: #334155;
}

.bay-unconfigured {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 6px 0 4px;
  font-size: 10px;
  color: #94a3b8;
}

.bay-dash {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.1;
  color: #cbd5e1;
}

/* 连续 24h 营业时间轴 */
.hours-timeline-block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 2px;
}

.hours-timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hours-timeline-title {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-size: 10px;
  font-weight: 600;
  color: #475569;
}

.hours-timeline-title small {
  font-size: 9.5px;
  font-weight: 500;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.hours-now-pill {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
  font-size: 9.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.hours-now-pill.is-closed {
  background: rgba(15, 23, 42, 0.07);
  color: #64748b;
}

.hours-ribbon {
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 1px;
  padding: 2px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.055);
}

.hour-seg {
  position: relative;
  height: 7px;
  padding: 0;
  border: none;
  border-radius: 2px;
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
}

.hour-seg:first-child {
  border-top-left-radius: 999px;
  border-bottom-left-radius: 999px;
}

.hour-seg:last-child {
  border-top-right-radius: 999px;
  border-bottom-right-radius: 999px;
}

.hour-seg.is-open {
  background: rgba(37, 99, 235, 0.34);
}

.hour-seg.is-open:hover {
  background: rgba(37, 99, 235, 0.65);
}

.hour-seg.is-closed {
  background: rgba(148, 163, 184, 0.24);
}

.hour-seg.is-unknown {
  background: rgba(203, 213, 225, 0.38);
}

.hour-seg.is-active {
  background: #2563eb;
  border-radius: 999px;
  transform: scaleY(1.38);
  z-index: 2;
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.95), 0 1px 4px rgba(37, 99, 235, 0.45);
}

.hours-axis {
  display: flex;
  justify-content: space-between;
  font-size: 8.8px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
  padding: 0 1px;
}

/* 4. 泰森服务区 */
.empty-note {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.voronoi-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.v-tile {
  padding: 6px 7px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.v-tile.is-primary {
  background: #f5f3ff;
  border-color: rgba(124, 58, 237, 0.22);
  --v-accent: #7c3aed;
  --v-track: rgba(124, 58, 237, 0.14);
}

.v-tile.is-neutral {
  background: #f8fafc;
  border-color: rgba(15, 23, 42, 0.08);
  --v-accent: #475569;
  --v-track: rgba(71, 85, 105, 0.14);
}

.v-kicker {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.5px;
  font-weight: 600;
  color: var(--v-accent);
}

.v-sym {
  width: 10.5px;
  height: 10.5px;
  flex-shrink: 0;
}

.v-val-line {
  display: flex;
  align-items: baseline;
  gap: 2px;
}

.v-val-line strong {
  font-size: 13.5px;
  font-weight: 600;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.v-val-line span {
  font-size: 9.5px;
  color: #64748b;
}

.v-bar {
  height: 3px;
  border-radius: 999px;
  background: var(--v-track);
  overflow: hidden;
}

.v-bar span {
  display: block;
  height: 100%;
  background: var(--v-accent);
  border-radius: 999px;
}

.v-sub {
  font-size: 9.2px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.place-grid {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px 6px;
}

.place-chip {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #f8fafc;
  font-size: 10px;
  font-weight: 500;
  color: #1e293b;
}

.place-pin-badge {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.place-pin-badge svg {
  width: 9.5px;
  height: 9.5px;
}

.place-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 5. 单站 24h 微图 */
.expand-24h-link {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  cursor: pointer;
}

.expand-24h-link:hover {
  text-decoration: underline;
}

.spark-card {
  padding: 6px 8px 5px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.spark-svg {
  width: 100%;
  height: 54px;
  display: block;
  cursor: pointer;
}

.spark-legend {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 9.5px;
  color: var(--text-muted, #6b7487);
}

.spark-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.spark-line {
  width: 12px;
  height: 2px;
  display: inline-block;
}

.spark-line.is-station {
  background: #2563eb;
}

.spark-line.is-district {
  border-top: 1.5px dashed #94a3b8;
  height: 0;
}

.spark-hint {
  margin-left: auto;
  color: #94a3b8;
}

/* 入口导视占位图弹窗 */
.entry-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.entry-modal-card {
  width: min(620px, 92vw);
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #ffffff;
  box-shadow: 0 20px 48px rgba(15, 23, 42, 0.22);
  overflow: hidden;
}

.entry-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 16px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
}

.entry-modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #111827;
}

.entry-modal-subtitle {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: #4b5565;
}

.entry-modal-close {
  width: 26px;
  height: 26px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 6px;
  background: #f8fafc;
  color: #4b5565;
  font-size: 16px;
  cursor: pointer;
}

.entry-image-stage {
  position: relative;
  padding: 12px 16px 14px;
  background: #f8fafc;
}

.entry-diagram-svg {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
}

.entry-placeholder-watermark {
  position: absolute;
  right: 24px;
  bottom: 22px;
  padding: 3px 8px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #f8fafc;
  font-size: 10px;
}
</style>
