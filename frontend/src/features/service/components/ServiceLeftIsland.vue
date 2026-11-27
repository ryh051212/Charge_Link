<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  buildMonitoringAlerts,
  buildStationOverviewSummary,
} from '../models/serviceMonitoringSummary.js'
import {
  buildServiceLiveStatusSnapshot,
  estimateStationLoadPct,
  formatStationShortTitle,
  parseOpeningHoursMask,
} from '../models/serviceLiveStatus.js'
import {
  buildDistrictRoadCapabilitySummary,
  ROAD_CONGESTION_STATUS,
  SERVICE_VORONOI_MODES,
} from '../models/serviceRoadNetwork.js'
import { SERVICE_MAP_MODES, SERVICE_STATION_STATUS } from '../models/serviceMap.js'
import { DEFAULT_TRAVEL_TIME_MIN } from '../models/serviceNav.js'
import { AMAP_BASEMAP_OPTIONS } from '../../map/config/basemaps.js'

// Atlas × Felt 风格服务监控左侧悬浮岛：
// 1. 以 316px 圆角毛玻璃悬浮卡收敛原 4 张挤压卡片与零散控件，顶部三分段切换「站点清单 / 全区总览 / 图层视图」；
// 2. 支持左侧整栏一键收起为精简胶囊，或拖拽右边缘自由调节宽度（双击复位）；
// 3. 全部复用 S02 / S04 / S06 / S07 真实模型，确保左栏负责全区检索/总览/图层控制，不与右侧单站抽屉重复。

const props = defineProps({
  stations: {
    type: Array,
    default: () => [],
  },
  selectedStationId: {
    type: String,
    default: '',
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
  loading: {
    type: Boolean,
    default: false,
  },
  error: {
    type: String,
    default: '',
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
  serviceMapMode: {
    type: String,
    default: 'partition',
  },
  voronoiMode: {
    type: String,
    default: 'single',
  },
  voronoiMeta: {
    type: Object,
    default: null,
  },
  visibleStatusKeys: {
    type: Array,
    default: () => ['available', 'unavailable', 'review'],
  },
  basemapStyle: {
    type: String,
    default: 'whitesmoke',
  },
  is3DMode: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-station',
  'focus-road',
  'retry',
  'change-map-mode',
  'change-voronoi-mode',
  'toggle-status-visibility',
  'select-basemap',
  'toggle-3d',
])

const activeTab = ref('sites')
const collapsed = ref(false)
const searchQuery = ref('')
const siteFilter = ref('all') // 'all' | 'high_load' | 'closed' | 'congested'
const hoveredDonutKey = ref(null)

// 左侧悬浮岛边缘调宽状态
const customWidth = ref(null)
const isResizing = ref(false)
let activeResizeCleanup = null

const islandStyle = computed(() => (
  customWidth.value != null ? { width: `${customWidth.value}px` } : undefined
))

function startWidthResize(event) {
  if (event.button !== 0 || collapsed.value) return
  event.preventDefault()
  activeResizeCleanup?.()
  isResizing.value = true
  const startX = event.clientX
  const startW = customWidth.value ?? 316

  function onMove(moveEvent) {
    const nextW = Math.round(Math.max(284, Math.min(436, startW + (moveEvent.clientX - startX))))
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

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
})

// 全区汇总指标（复用现有模型，口径严格一致）
const districtSnapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: null,
  stations: props.stations,
}))

const overview = computed(() => buildStationOverviewSummary(props.stations, props.activeHour))

const alertSummary = computed(() => buildMonitoringAlerts({
  stations: props.stations,
  dayType: props.dayType,
  activeHour: props.activeHour,
  travelTimeMinutes: DEFAULT_TRAVEL_TIME_MIN,
  stationRoadAnnotations: props.stationRoadAnnotations,
}))

const roadSummary = computed(() => buildDistrictRoadCapabilitySummary(
  props.stationRoadAnnotations,
  props.dayType,
  props.timePeriod,
))

// 路网拥堵等级分布条（Felt 内嵌直方图风格）
const roadCongestionBars = computed(() => {
  const counts = roadSummary.value.statusCounts || {}
  const total = (counts.smooth || 0) + (counts.slow || 0) + (counts.congested || 0) + (counts.severe || 0)
  if (!total) return []
  return ['smooth', 'slow', 'congested', 'severe']
    .map(key => {
      const meta = ROAD_CONGESTION_STATUS[key]
      const count = counts[key] || 0
      return {
        key,
        label: meta.label,
        color: meta.color,
        count,
        pct: Number(((count / total) * 100).toFixed(1)),
      }
    })
    .filter(item => item.count > 0)
})

// 为站点清单预计算当前时刻的实时状态、负荷与筛选标签
const enrichedStations = computed(() => {
  const baseLoad = districtSnapshot.value.currentLoadPct ?? 0
  const hour = Math.max(0, Math.min(23, Math.floor(Number(props.activeHour) || 0)))
  const list = Array.isArray(props.stations) ? props.stations : []

  return list.map(st => {
    const mask = parseOpeningHoursMask({
      openingHours: st.openingHours,
      dailyOpenHours: st.dailyOpenHours,
      publicAccess: st.publicAccess,
    })
    const isUnavailable = st.statusKey === 'unavailable'
    const isOpen = !isUnavailable && mask.hours[hour] !== false
    const loadPct = isOpen ? estimateStationLoadPct(baseLoad, st.availabilityRate) : null
    const isHighLoad = loadPct != null && loadPct >= 75
    const isCongestedRoad = st.roadAnnotation?.nearbyStatusKey === 'congested'
      || st.roadAnnotation?.nearbyStatusKey === 'severe'

    let loadTone = 'normal'
    if (!isOpen) loadTone = 'closed'
    else if (loadPct != null && loadPct >= 85) loadTone = 'danger'
    else if (loadPct != null && loadPct >= 75) loadTone = 'warn'

    let tagLabel = '平稳'
    let tagTone = 'normal'
    if (isUnavailable) {
      tagLabel = st.accessPolicy || '暂停'
      tagTone = 'closed'
    } else if (!isOpen) {
      tagLabel = '当前闭站'
      tagTone = 'closed'
    } else if (loadPct != null && loadPct >= 85) {
      tagLabel = '高负荷'
      tagTone = 'danger'
    } else if (isHighLoad) {
      tagLabel = '负荷偏高'
      tagTone = 'warn'
    } else if (st.statusKey === 'review') {
      tagLabel = st.insideBoundary === false ? '区外缓冲' : '待核'
      tagTone = 'muted'
    }

    const totalGuns = (st.dcGuns ?? 0) + (st.acGuns ?? 0)
    const priority = (st.id === props.selectedStationId ? 1000 : 0)
      + (st.insideBoundary ? 50 : 0)
      + (isOpen && loadPct != null && loadPct >= 85 ? 40 : 0)
      + (isOpen ? 15 : 0)
      + ((st.installedPowerKw || 0) / 1000)

    return {
      station: st,
      id: st.id,
      shortName: formatStationShortTitle(st.name),
      fullName: st.name,
      address: st.address || '道路信息待补充',
      isOpen,
      isHighLoad,
      isCongestedRoad,
      loadPct,
      loadTone,
      tagLabel,
      tagTone,
      totalGuns,
      powerText: st.installedPowerKw != null ? `${Math.round(st.installedPowerKw)} kW` : '功率未知',
      gunText: totalGuns > 0 ? `${totalGuns} 枪` : '枪数待补',
      priority,
    }
  })
})

const filterCounts = computed(() => {
  let highLoad = 0
  let closed = 0
  let congested = 0
  for (const item of enrichedStations.value) {
    if (item.isHighLoad) highLoad += 1
    if (!item.isOpen) closed += 1
    if (item.isCongestedRoad) congested += 1
  }
  return {
    all: enrichedStations.value.length,
    highLoad,
    closed,
    congested,
  }
})

const filteredStations = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const matched = enrichedStations.value.filter(item => {
    if (siteFilter.value === 'high_load' && !item.isHighLoad) return false
    if (siteFilter.value === 'closed' && item.isOpen) return false
    if (siteFilter.value === 'congested' && !item.isCongestedRoad) return false
    if (!q) return true
    return item.fullName.toLowerCase().includes(q) || item.address.toLowerCase().includes(q)
  })
  matched.sort((a, b) => b.priority - a.priority || a.fullName.localeCompare(b.fullName, 'zh-CN'))
  return matched
})

const displayedStations = computed(() => filteredStations.value.slice(0, 48))

// 全区总览环形图几何
const RADIUS = 38
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

const donutArcs = computed(() => {
  const total = overview.value.total
  if (!total) return []
  const activeSegments = overview.value.segments.filter(seg => seg.count > 0)
  const gapPx = activeSegments.length > 1 ? 2.2 : 0
  let offset = 0
  return activeSegments.map(seg => {
    const rawLen = (seg.count / total) * CIRCUMFERENCE
    const visibleLen = Math.max(2, rawLen - gapPx)
    const arc = {
      ...seg,
      dashArray: `${visibleLen.toFixed(2)} ${(CIRCUMFERENCE - visibleLen).toFixed(2)}`,
      dashOffset: `${(-offset).toFixed(2)}`,
    }
    offset += rawLen
    return arc
  })
})

const hoveredSegment = computed(() => (
  hoveredDonutKey.value
    ? overview.value.segments.find(seg => seg.key === hoveredDonutKey.value) || null
    : null
))

const statusToggleItems = computed(() => ([
  {
    key: 'available',
    label: '公开可用',
    color: SERVICE_STATION_STATUS.available.color,
    count: props.stations.filter(s => s.statusKey === 'available').length,
  },
  {
    key: 'unavailable',
    label: '停运 / 非公开',
    color: SERVICE_STATION_STATUS.unavailable.color,
    count: props.stations.filter(s => s.statusKey === 'unavailable').length,
  },
  {
    key: 'review',
    label: '区外 / 待核',
    color: SERVICE_STATION_STATUS.review.color,
    count: props.stations.filter(s => s.statusKey === 'review').length,
  },
]))

function handleAlertClick(item) {
  if (!item) return
  if (item.actionType === 'focus_station' && item.station) {
    emit('select-station', item.station)
    return
  }
  if (item.actionType === 'focus_road' && item.roadSummary) {
    emit('focus-road', item.roadSummary)
    return
  }
  if (item.actionType === 'open_travel_mode') {
    emit('change-map-mode', 'travel_time')
  }
}
</script>

<template>
  <!-- 收起态：左上角极简悬浮胶囊，释放 100% 地图视野 -->
  <button
    v-if="collapsed"
    type="button"
    class="island-collapsed-pill"
    aria-label="展开服务监控面板"
    @click="collapsed = false"
  >
    <span class="brand-dot" aria-hidden="true"></span>
    <span class="pill-title">服务监控</span>
    <span class="pill-meta">在服 {{ overview.inServiceCount }}/{{ overview.total }}</span>
    <span class="pill-chevron" aria-hidden="true">›</span>
  </button>

  <!-- 展开态：Atlas × Felt 左侧悬浮白卡 -->
  <aside
    v-else
    class="left-island"
    :class="{ 'is-resizing': isResizing }"
    :style="islandStyle"
    aria-label="服务监控左侧悬浮面板"
  >
    <!-- 顶部品牌行 + Atlas 三分段控制条 -->
    <header class="island-header">
      <div class="brand-row">
        <div class="brand-title-group">
          <span class="brand-dot" aria-hidden="true"></span>
          <h2 class="island-title">服务监控</h2>
          <span class="region-badge">魏都区 · {{ overview.total }} 站</span>
        </div>
        <button
          type="button"
          class="collapse-btn"
          title="收起左侧栏，释放全屏地图"
          aria-label="收起左侧栏"
          @click="collapsed = true"
        >
          <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M9 3 5 7l4 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>

      <div class="segmented-control" role="tablist" aria-label="服务监控面板页签">
        <button
          type="button"
          role="tab"
          class="seg-btn"
          :class="{ 'is-active': activeTab === 'sites' }"
          :aria-selected="activeTab === 'sites'"
          @click="activeTab = 'sites'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M5 3.5h7M5 7h7M5 10.5h7M2.2 3.5h.6M2.2 7h.6M2.2 10.5h.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
          <span>站点清单</span>
        </button>
        <button
          type="button"
          role="tab"
          class="seg-btn"
          :class="{ 'is-active': activeTab === 'overview' }"
          :aria-selected="activeTab === 'overview'"
          @click="activeTab = 'overview'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.3" />
            <path d="M7 2.2V7l3.4 3.4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
          </svg>
          <span>全区总览</span>
          <span v-if="alertSummary.activeAlertCount > 0" class="tab-dot" aria-hidden="true"></span>
        </button>
        <button
          type="button"
          role="tab"
          class="seg-btn"
          :class="{ 'is-active': activeTab === 'layers' }"
          :aria-selected="activeTab === 'layers'"
          @click="activeTab = 'layers'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>图层视图</span>
        </button>
      </div>
    </header>

    <!-- Tab 1: 站点清单（Atlas 卡片列表 + Felt 内置检索/筛选） -->
    <div v-if="activeTab === 'sites'" class="tab-panel">
      <div class="kpi-strip">
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym is-teal" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7.8 1.8 3.6 7.4h3.1l-.5 4.8 4.2-5.6H7.3l.5-4.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>当前在服</span>
          </span>
          <strong class="kpi-val is-teal">{{ overview.inServiceCount }}</strong>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym" :class="alertSummary.activeAlertCount > 0 ? 'is-amber' : ''" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2.1 12.2 11.4H1.8L7 2.1Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <path d="M7 5.6v2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              <circle cx="7" cy="9.9" r="0.6" fill="currentColor" />
            </svg>
            <span>活跃告警</span>
          </span>
          <strong class="kpi-val" :class="alertSummary.activeAlertCount > 0 ? 'is-amber' : ''">
            {{ alertSummary.activeAlertCount }}
          </strong>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 9.8a5.2 5.2 0 1 1 9.6 0" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              <path d="M7 9.4 9.6 6.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>全区负荷</span>
          </span>
          <strong class="kpi-val">
            {{ districtSnapshot.currentLoadPct != null ? `${districtSnapshot.currentLoadPct.toFixed(1)}%` : '—' }}
          </strong>
        </div>
      </div>

      <div class="search-wrap">
        <svg class="search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" stroke-width="1.35" />
          <path d="m10.7 10.7 2.8 2.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          class="search-input"
          placeholder="搜索充电站名或道路..."
          aria-label="搜索充电站名或道路"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="search-clear"
          aria-label="清空搜索"
          @click="searchQuery = ''"
        >
          ×
        </button>
      </div>

      <div class="filter-pills" role="group" aria-label="站点状态筛选">
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': siteFilter === 'all' }"
          @click="siteFilter = 'all'"
        >
          全部 {{ filterCounts.all }}
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': siteFilter === 'high_load' }"
          @click="siteFilter = 'high_load'"
        >
          偏忙 {{ filterCounts.highLoad }}
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': siteFilter === 'congested' }"
          @click="siteFilter = 'congested'"
        >
          拥堵 {{ filterCounts.congested }}
        </button>
        <button
          type="button"
          class="filter-pill"
          :class="{ 'is-active': siteFilter === 'closed' }"
          @click="siteFilter = 'closed'"
        >
          闭站 {{ filterCounts.closed }}
        </button>
      </div>

      <div v-if="props.error && props.stations.length === 0" class="state-box is-error">
        <p>{{ props.error }}</p>
        <button type="button" class="retry-btn" @click="emit('retry')">重试</button>
      </div>

      <div v-else-if="props.loading && props.stations.length === 0" class="state-box">
        <p>正在加载魏都区充电站点数据…</p>
      </div>

      <div v-else class="site-card-list" role="list">
        <button
          v-for="item in displayedStations"
          :key="item.id"
          type="button"
          role="listitem"
          class="site-card"
          :class="{ 'is-selected': item.id === props.selectedStationId }"
          @click="emit('select-station', item.station)"
        >
          <div class="site-card-top">
            <span class="site-title-wrap">
              <span class="site-status-dot" :class="`is-${item.loadTone}`" aria-hidden="true"></span>
              <strong class="site-name" :title="item.fullName">{{ item.shortName }}</strong>
            </span>
            <span class="site-metric" :class="`is-${item.loadTone}`">
              {{ item.loadPct != null ? `${item.loadPct.toFixed(0)}%` : '闭站' }}
            </span>
          </div>
          <p class="site-address" :title="item.address">
            <svg class="row-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6a3.8 3.8 0 0 0-3.8 3.8c0 2.6 3.8 6.6 3.8 6.6s3.8-4 3.8-6.6A3.8 3.8 0 0 0 7 1.6Z" stroke="currentColor" stroke-width="1.2" />
              <circle cx="7" cy="5.4" r="1.2" stroke="currentColor" stroke-width="1.15" />
            </svg>
            <span>{{ item.address }}</span>
          </p>
          <div class="site-card-foot">
            <span class="site-specs">
              <span class="spec-chip">
                <svg class="row-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M7.8 1.6 3.6 7.5h3.1l-.5 4.9 4.2-5.9H7.3l.5-4.9Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                </svg>
                {{ item.powerText }}
              </span>
              <span class="spec-chip">
                <svg class="row-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <rect x="3" y="2.2" width="6.5" height="9.6" rx="1.4" stroke="currentColor" stroke-width="1.2" />
                  <path d="M9.5 4.8h1.2a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H9.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
                {{ item.gunText }}
              </span>
            </span>
            <span class="site-tags-group">
              <span
                v-if="item.isCongestedRoad"
                class="road-warn-dot"
                title="周边道路当前时段拥堵（TTI > 1.9）"
                aria-label="周边道路拥堵"
              >
                <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M4.5 2 2.8 12M9.5 2l1.7 10M7 3v2M7 6.8v2M7 10.6V12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
              </span>
              <span class="site-tag" :class="`is-${item.tagTone}`">{{ item.tagLabel }}</span>
            </span>
          </div>
        </button>

        <p v-if="filteredStations.length === 0" class="list-empty">
          没有匹配当前筛选条件的充电站。
        </p>
        <p v-else-if="filteredStations.length > displayedStations.length" class="list-more-note">
          已展示前 {{ displayedStations.length }} / {{ filteredStations.length }} 座，可输入站名精准检索
        </p>
      </div>
    </div>

    <!-- Tab 2: 全区总览（247 站四分类环 + 监控告警/拥堵瓶颈路段） -->
    <div v-else-if="activeTab === 'overview'" class="tab-panel is-scroll">
      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">站点供给总览</h3>
          <span class="section-meta">全区 · {{ overview.clockLabel }}</span>
        </div>

        <div class="overview-body">
          <div class="donut-wrap" @mouseleave="hoveredDonutKey = null">
            <svg class="donut-svg" viewBox="0 0 104 104" role="img" :aria-label="`全区 ${overview.total} 站`">
              <circle cx="52" cy="52" :r="RADIUS" fill="none" stroke="#edf2f7" stroke-width="11" />
              <g transform="rotate(-90 52 52)">
                <circle
                  v-for="arc in donutArcs"
                  :key="arc.key"
                  cx="52"
                  cy="52"
                  :r="RADIUS"
                  fill="none"
                  :stroke="arc.color"
                  stroke-width="11"
                  :stroke-dasharray="arc.dashArray"
                  :stroke-dashoffset="arc.dashOffset"
                  class="donut-arc"
                  :class="{ 'is-dimmed': hoveredDonutKey && hoveredDonutKey !== arc.key }"
                  @mouseenter="hoveredDonutKey = arc.key"
                />
              </g>
            </svg>
            <div class="donut-center">
              <strong class="donut-total">
                {{ hoveredSegment ? hoveredSegment.count : overview.total }}
              </strong>
              <span class="donut-sub">
                {{ hoveredSegment ? hoveredSegment.label : '全区站点' }}
              </span>
            </div>
          </div>

          <ul class="legend-list" @mouseleave="hoveredDonutKey = null">
            <li
              v-for="seg in overview.segments"
              :key="seg.key"
              class="legend-row"
              :class="{ 'is-highlighted': hoveredDonutKey === seg.key }"
              @mouseenter="hoveredDonutKey = seg.key"
            >
              <span class="legend-left">
                <span class="legend-dot" :style="{ backgroundColor: seg.color }"></span>
                <span>{{ seg.label }}</span>
              </span>
              <span class="legend-right">
                <strong>{{ seg.count }}</strong>
                <span class="legend-share">{{ seg.sharePct }}%</span>
              </span>
            </li>
          </ul>
        </div>

        <div class="overview-ratio-row">
          <span>在服站点占全区</span>
          <strong>{{ overview.inServiceSharePct != null ? `${overview.inServiceSharePct.toFixed(1)}%` : '—' }}</strong>
        </div>
      </section>

      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">监控告警与瓶颈</h3>
          <span class="count-badge" :class="{ 'is-calm': alertSummary.activeAlertCount === 0 }">
            {{ alertSummary.activeAlertCount }} 项
          </span>
        </div>

        <div class="alert-list" role="list">
          <button
            v-for="item in alertSummary.items"
            :key="item.id"
            type="button"
            role="listitem"
            class="alert-row"
            :class="`is-${item.tone}`"
            :disabled="item.actionType === 'none'"
            :title="item.detail"
            @click="handleAlertClick(item)"
          >
            <div class="alert-main">
              <span class="alert-title">{{ item.title }}</span>
              <span class="alert-status">{{ item.statusText }}</span>
            </div>
            <span v-if="item.actionType !== 'none'" class="alert-chevron" aria-hidden="true">›</span>
          </button>
        </div>
      </section>

      <section v-if="roadSummary.loaded" class="island-section">
        <div class="section-head">
          <h3 class="section-title">当前路网态势</h3>
          <span class="section-meta">
            {{ roadSummary.avgSpeedKmh != null ? `${roadSummary.avgSpeedKmh} km/h` : '' }}
            · TTI {{ roadSummary.avgTti ?? '—' }}
          </span>
        </div>

        <div class="congestion-bar" aria-label="全区道路拥堵比例">
          <span
            v-for="seg in roadCongestionBars"
            :key="seg.key"
            class="congestion-seg"
            :style="{ width: `${seg.pct}%`, backgroundColor: seg.color }"
            :title="`${seg.label}：${seg.count} 条（${seg.pct}%）`"
          ></span>
        </div>

        <div class="congestion-legend">
          <span v-for="seg in roadCongestionBars" :key="seg.key" class="congestion-item">
            <i class="congestion-dot" :style="{ backgroundColor: seg.color }"></i>
            {{ seg.label }} {{ seg.pct }}%
          </span>
        </div>
      </section>
    </div>

    <!-- Tab 3: 图层视图（Felt 内嵌式功能堆叠：把地图上散落控件统一收敛进图层行） -->
    <div v-else class="tab-panel is-scroll">
      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">主分析图层</h3>
          <span class="section-meta">10 分钟车程基线</span>
        </div>

        <div class="mode-grid" role="tablist" aria-label="服务地图主视图">
          <button
            v-for="mode in SERVICE_MAP_MODES"
            :key="mode.key"
            type="button"
            role="tab"
            class="mode-btn"
            :class="{ 'is-active': props.serviceMapMode === mode.key }"
            :aria-selected="props.serviceMapMode === mode.key"
            @click="emit('change-map-mode', mode.key)"
          >
            {{ mode.label }}
          </button>
        </div>

        <!-- 内嵌服务分区子模式（Felt 风格挂在对应图层下方） -->
        <div v-if="props.serviceMapMode === 'partition'" class="layer-inline-box">
          <div class="inline-row">
            <span class="inline-label">泰森分区模式</span>
            <div class="mini-seg">
              <button
                v-for="item in SERVICE_VORONOI_MODES"
                :key="item.key"
                type="button"
                class="mini-seg-btn"
                :class="{ 'is-active': props.voronoiMode === item.key }"
                @click="emit('change-voronoi-mode', item.key)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>
          <p v-if="props.voronoiMeta" class="inline-note">
            覆盖 {{ props.voronoiMeta.availableStationCount }} 座可用站 · 纯车程覆盖 {{ props.voronoiMeta.coveredAreaPct }}%
          </p>
        </div>

        <div v-else-if="roadSummary.loaded" class="layer-inline-box">
          <div class="inline-row">
            <span class="inline-label">拥堵分布（TTI {{ roadSummary.avgTti }}）</span>
            <span class="inline-note">{{ roadSummary.avgSpeedKmh }} km/h</span>
          </div>
          <div class="congestion-bar">
            <span
              v-for="seg in roadCongestionBars"
              :key="seg.key"
              class="congestion-seg"
              :style="{ width: `${seg.pct}%`, backgroundColor: seg.color }"
            ></span>
          </div>
          <div v-if="roadSummary.topBottlenecks.length > 0" class="bottleneck-chips">
            <button
              v-for="road in roadSummary.topBottlenecks.slice(0, 3)"
              :key="road.osmId || road.name"
              type="button"
              class="bottleneck-chip"
              @click="emit('focus-road', road)"
            >
              <span>{{ road.name }}</span>
              <strong>TTI {{ Number(road.tti).toFixed(2) }}</strong>
            </button>
          </div>
        </div>
      </section>

      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">充电站点显隐</h3>
          <span class="section-meta">点击开关</span>
        </div>

        <div class="layer-check-list">
          <button
            v-for="item in statusToggleItems"
            :key="item.key"
            type="button"
            class="layer-check-row"
            :class="{ 'is-off': !props.visibleStatusKeys.includes(item.key) }"
            @click="emit('toggle-status-visibility', item.key)"
          >
            <span class="layer-check-left">
              <span class="layer-dot" :style="{ backgroundColor: item.color }"></span>
              <span>{{ item.label }}</span>
            </span>
            <span class="layer-check-right">
              <span class="layer-count">{{ item.count }}</span>
              <span class="layer-switch" :class="{ 'is-on': props.visibleStatusKeys.includes(item.key) }"></span>
            </span>
          </button>
        </div>
      </section>

      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">底图与建筑视角</h3>
          <button
            type="button"
            class="mini-3d-btn"
            :class="{ 'is-active': props.is3DMode }"
            @click="emit('toggle-3d')"
          >
            {{ props.is3DMode ? '3D 建筑开' : '2D 平面' }}
          </button>
        </div>

        <div class="basemap-grid">
          <button
            v-for="bm in AMAP_BASEMAP_OPTIONS"
            :key="bm.id"
            type="button"
            class="basemap-pill"
            :class="{ 'is-active': props.basemapStyle === bm.id }"
            @click="emit('select-basemap', bm.id)"
          >
            {{ bm.label }}
          </button>
        </div>
      </section>
    </div>

    <!-- 右边缘隐形拖拽条：支持平滑调宽，双击复位 -->
    <div
      class="island-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左侧面板宽度，双击恢复默认"
      title="拖动调整面板宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>
  </aside>
</template>

<style scoped>
.island-collapsed-pill {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 8px 24px rgba(15, 23, 42, 0.1);
  color: var(--text-primary, #111827);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

.island-collapsed-pill:hover {
  transform: translateY(-1px);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08), 0 12px 28px rgba(15, 23, 42, 0.12);
}

.pill-meta {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.pill-chevron {
  font-size: 15px;
  color: var(--accent, #2563eb);
}

.left-island {
  position: absolute;
  top: 14px;
  left: 14px;
  bottom: 14px;
  width: 316px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 10px 28px rgba(15, 23, 42, 0.09);
  overflow: hidden;
}

.left-island.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.island-header {
  padding: 13px 14px 11px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex-shrink: 0;
}

.brand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.brand-title-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.brand-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent, #2563eb);
  flex-shrink: 0;
}

.island-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.region-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface-subtle, #f8fafc);
  border: 1px solid rgba(15, 23, 42, 0.07);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.collapse-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted, #6b7487);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.collapse-btn:hover {
  background: var(--surface-raised, #f1f5f9);
  color: var(--text-primary, #111827);
}

.collapse-btn svg {
  width: 13px;
  height: 13px;
}

/* Atlas 分段切换器 */
.segmented-control {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: #f1f5f9;
}

.seg-btn {
  position: relative;
  height: 28px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.seg-btn.is-active {
  background: #ffffff;
  color: var(--accent, #2563eb);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.tab-sym {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.85;
}

.tab-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #d97706;
}

.tab-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 11px 13px 12px;
  gap: 9px;
  overflow: hidden;
}

.tab-panel.is-scroll {
  overflow-y: auto;
  scrollbar-width: thin;
  gap: 12px;
}

/* KPI 摘要条 */
.kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
  flex-shrink: 0;
}

.kpi-cell {
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.06);
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
}

.kpi-sym {
  width: 11px;
  height: 11px;
  color: #64748b;
  flex-shrink: 0;
}

.kpi-sym.is-teal {
  color: #2563eb;
}

.kpi-sym.is-amber {
  color: #d97706;
}

.kpi-val {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.kpi-val.is-teal {
  color: #2563eb;
}

.kpi-val.is-amber {
  color: #b45309;
}

/* 搜索框 */
.search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.search-icon {
  position: absolute;
  left: 10px;
  width: 13px;
  height: 13px;
  color: #94a3b8;
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 32px;
  padding: 0 26px 0 30px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  font-size: 11.5px;
  color: var(--text-primary, #111827);
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.search-input:focus {
  border-color: var(--accent, #2563eb);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.1);
}

.search-input::placeholder {
  color: #94a3b8;
}

.search-clear {
  position: absolute;
  right: 6px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: #e2e8f0;
  color: #475569;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

/* Felt 风格筛选胶囊 */
.filter-pills {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  flex-shrink: 0;
}

.filter-pill {
  height: 24px;
  padding: 0 4px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.filter-pill:hover {
  background: #f8fafc;
}

.filter-pill.is-active {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.35);
  color: #2563eb;
  font-weight: 600;
}

/* Atlas 站点白卡滚动列表 */
.site-card-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-right: 2px;
}

.site-card {
  width: 100%;
  text-align: left;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease, box-shadow 0.14s ease;
}

.site-card:hover {
  border-color: rgba(37, 99, 235, 0.32);
  background: #fcfefe;
}

.site-card.is-selected {
  border-color: #2563eb;
  background: #eff6ff;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.18);
}

.site-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.site-title-wrap {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.site-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.site-status-dot.is-warn { background: #d97706; }
.site-status-dot.is-danger { background: #dc2626; }
.site-status-dot.is-closed { background: #94a3b8; }

.site-name {
  min-width: 0;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-metric {
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #2563eb;
  flex-shrink: 0;
}

.site-metric.is-warn {
  color: #b45309;
}

.site-metric.is-danger {
  color: #dc2626;
}

.site-metric.is-closed,
.site-metric.is-muted {
  color: #94a3b8;
  font-weight: 500;
}

.site-address {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-address span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  color: #94a3b8;
}

.site-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 2px;
}

.site-specs {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.spec-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.site-tags-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.road-warn-dot {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: #fff7ed;
  border: 1px solid rgba(217, 119, 6, 0.22);
  color: #c2410c;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.road-warn-dot svg {
  width: 11px;
  height: 11px;
}

.site-tag {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
  background: #eff6ff;
  color: #2563eb;
  white-space: nowrap;
}

.site-tag.is-warn {
  background: #fffbeb;
  color: #b45309;
}

.site-tag.is-danger {
  background: #fef2f2;
  color: #b91c1c;
}

.site-tag.is-closed,
.site-tag.is-muted {
  background: #f1f5f9;
  color: #64748b;
}

.list-empty,
.list-more-note {
  margin: 4px 0 2px;
  text-align: center;
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

/* Tab 2 & Tab 3 内部章节 */
.island-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: 12px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
}

.island-section:last-child {
  border-bottom: none;
  padding-bottom: 0;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #111827);
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.overview-body {
  display: grid;
  grid-template-columns: 98px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}

.donut-wrap {
  position: relative;
  width: 98px;
  height: 98px;
}

.donut-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.donut-arc {
  cursor: pointer;
  transition: opacity 0.14s ease;
}

.donut-arc.is-dimmed {
  opacity: 0.3;
}

.donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.donut-total {
  font-size: 17px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.donut-sub {
  margin-top: 2px;
  font-size: 9.5px;
  color: var(--text-muted, #6b7487);
}

.legend-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 7px;
  border-radius: 6px;
  background: #f8fafc;
  font-size: 10.5px;
  color: var(--text-secondary, #4b5565);
}

.legend-row.is-highlighted {
  background: #f1f5f9;
}

.legend-left,
.legend-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.legend-right strong {
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
}

.legend-share {
  min-width: 32px;
  text-align: right;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.overview-ratio-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.overview-ratio-row strong {
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.count-badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: #fffbeb;
  color: #b45309;
  border: 1px solid rgba(217, 119, 6, 0.22);
}

.count-badge.is-calm {
  background: #f8fafc;
  color: var(--text-muted, #6b7487);
  border-color: rgba(15, 23, 42, 0.08);
}

.alert-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.alert-row {
  width: 100%;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #f8fafc;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.alert-row.is-warning {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.24);
}

.alert-row.is-danger {
  background: #fef2f2;
  border-color: rgba(220, 38, 38, 0.24);
}

.alert-row.is-calm {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.2);
}

.alert-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.alert-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alert-status {
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.alert-chevron {
  font-size: 14px;
  color: var(--text-muted, #6b7487);
  flex-shrink: 0;
}

/* Felt 路网拥堵分布条 */
.congestion-bar {
  display: flex;
  width: 100%;
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  background: #e2e8f0;
  gap: 1px;
}

.congestion-seg {
  height: 100%;
  transition: width 0.22s ease;
}

.congestion-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.congestion-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.congestion-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

/* Tab 3 图层控制 */
.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.mode-btn {
  height: 28px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
}

.mode-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.layer-inline-box {
  padding: 9px 10px;
  border-radius: 9px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.inline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inline-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
}

.inline-note {
  margin: 0;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.mini-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: #e2e8f0;
  gap: 2px;
}

.mini-seg-btn {
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
}

.mini-seg-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.bottleneck-chips {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bottleneck-chip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid rgba(220, 38, 38, 0.18);
  background: #ffffff;
  font-size: 10.5px;
  color: var(--text-primary, #111827);
  cursor: pointer;
}

.bottleneck-chip:hover {
  background: #fef2f2;
}

.bottleneck-chip strong {
  font-size: 10px;
  color: #b91c1c;
  font-variant-numeric: tabular-nums;
}

.layer-check-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.layer-check-row {
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-primary, #111827);
  cursor: pointer;
}

.layer-check-row.is-off {
  opacity: 0.55;
  background: #f8fafc;
}

.layer-check-left,
.layer-check-right {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.layer-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.layer-count {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.layer-switch {
  width: 26px;
  height: 14px;
  border-radius: 999px;
  background: #cbd5e1;
  position: relative;
  transition: background-color 0.14s ease;
}

.layer-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.14s ease;
}

.layer-switch.is-on {
  background: #2563eb;
}

.layer-switch.is-on::after {
  transform: translateX(12px);
}

.mini-3d-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
}

.mini-3d-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.basemap-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.basemap-pill {
  height: 28px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
}

.basemap-pill.is-active {
  background: #eff6ff;
  border-color: #2563eb;
  color: #2563eb;
  font-weight: 600;
}

.state-box {
  padding: 12px;
  border-radius: 9px;
  background: #f8fafc;
  font-size: 11px;
  color: var(--text-muted, #6b7487);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.state-box.is-error {
  background: #fef2f2;
  color: #b91c1c;
}

.retry-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid #fca5a5;
  background: #ffffff;
  color: #b91c1c;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.island-width-handle {
  position: absolute;
  top: 24px;
  right: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  transition: background-color 0.14s ease;
}

.island-width-handle:hover {
  background: rgba(37, 99, 235, 0.18);
}
</style>
