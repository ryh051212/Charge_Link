<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildSearchSuggestions,
  DAY_TYPE_LABELS,
  getDistrictHourlyDemandCurve,
  getGridHourlyDemandCurve,
  getTimePeriodHourRange,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import {
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  HEX_SIDE_STEP_M,
} from '../models/hexGrid.js'
import { AMAP_BASEMAP_OPTIONS } from '../config/basemaps.js'

// Felt × Atlas 风格「需求分析」左侧悬浮岛（316px，随内容自适应高度，全通透雾化玻璃画布）：
// 1. Tab 1「需求概览」：去冗余 KPI 与长排行，直接呈现「精简检索 + 196px 圆头分段大圆环（Atlas 冷色调色板）+ Felt/Stripe 风 24h 柱线融合走势」；
// 2. Tab 2「图层参数」：六边形边长滑块、基础空间图层开关、五类 POI 与高德底图/3D 控制。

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
  panelContext: {
    type: Object,
    default: () => ({}),
  },
})

const emit = defineEmits([
  'change-hour',
  'focus-grid',
  'select-search-suggestion',
  'open-full-24h',
  'change-hex-side',
  'toggle-boundary',
  'toggle-hex-grid',
  'toggle-stations',
  'toggle-poi-all',
  'toggle-poi-category',
  'select-basemap',
  'toggle-3d',
  'retry-pois',
  'retry-stations',
])

// 统一的 Atlas × Felt 现代冷色编辑调色板（自动响应浅色/Atlas暗夜黑 CSS 变量切换）
const EDITORIAL_RING_PALETTE = {
  residential: 'var(--chart-c1, #2563eb)',
  work: 'var(--chart-c2, #6366f1)',
  commercial: 'var(--chart-c3, #0ea5e9)',
  public_service: 'var(--chart-c4, #14b8a6)',
  leisure: 'var(--chart-c5, #94a3b8)',
}

const activeTab = ref('overview') // 'overview' | 'layers'
const collapsed = ref(false)
const searchQuery = ref('')
const dropdownOpen = ref(false)
const activeSuggestionIndex = ref(-1)
const searchRootRef = ref(null)

// 左侧悬浮岛右边缘调宽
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
    const nextW = Math.round(Math.max(296, Math.min(440, startW + (moveEvent.clientX - startX))))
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

function handleDocumentClick(event) {
  if (!dropdownOpen.value || !searchRootRef.value) return
  if (!searchRootRef.value.contains(event.target)) {
    dropdownOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
})

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
  document.removeEventListener('click', handleDocumentClick)
})

const ctx = computed(() => props.panelContext || {})
const gridDetail = computed(() => ctx.value.gridDetail || null)
const demandSnapshot = computed(() => ctx.value.demandSnapshot || null)
const hexGridStats = computed(() => ctx.value.hexGridStats || null)
const topDemandGrids = computed(() => (ctx.value.topDemandGrids || []).slice(0, 3))

const dayTypeLabel = computed(() => DAY_TYPE_LABELS[props.dayType] || '工作日')
const timePeriodLabel = computed(() => TIME_PERIOD_LABELS[props.timePeriod] || '上午')

// 全区联想搜索
const searchSuggestions = computed(() => {
  const q = searchQuery.value.trim()
  if (!q) return []
  return buildSearchSuggestions(q, {
    hexGridWgs84: ctx.value.rawHexGridWgs84 || null,
    spatialIndex: ctx.value.spatialGridIndex || null,
    demandSnapshot: demandSnapshot.value,
    limit: 6,
  })
})

watch(searchSuggestions, () => {
  activeSuggestionIndex.value = -1
})

function chooseSuggestion(item) {
  if (!item) return
  searchQuery.value = item.title
  dropdownOpen.value = false
  activeSuggestionIndex.value = -1
  emit('select-search-suggestion', item)
}

function clearSearch() {
  searchQuery.value = ''
  dropdownOpen.value = false
  activeSuggestionIndex.value = -1
}

function handleSearchKeydown(event) {
  if (event.isComposing || event.keyCode === 229) return
  const list = searchSuggestions.value
  if (event.key === 'Escape') {
    if (dropdownOpen.value) {
      event.preventDefault()
      event.stopPropagation()
      dropdownOpen.value = false
      activeSuggestionIndex.value = -1
    }
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!dropdownOpen.value) {
      dropdownOpen.value = true
      activeSuggestionIndex.value = list.length > 0 ? 0 : -1
      return
    }
    if (list.length > 0) {
      activeSuggestionIndex.value = (activeSuggestionIndex.value + 1) % list.length
    }
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (list.length > 0) {
      dropdownOpen.value = true
      activeSuggestionIndex.value = activeSuggestionIndex.value <= 0
        ? list.length - 1
        : activeSuggestionIndex.value - 1
    }
    return
  }
  if (event.key === 'Enter' && dropdownOpen.value && list.length > 0) {
    event.preventDefault()
    const target = list[activeSuggestionIndex.value >= 0 ? activeSuggestionIndex.value : 0]
    chooseSuggestion(target)
  }
}

// ==================== 核心视觉模块 A：196px 圆头分段大圆环（地区数据背景） ====================
const hasSelectedGrid = computed(() => Boolean(props.selectedGrid))
const ringScope = ref(props.selectedGrid ? 'grid' : 'district')
const hoveredCatId = ref('')

watch(
  () => props.selectedGrid?.gridId || '',
  nextGridId => {
    ringScope.value = nextGridId ? 'grid' : 'district'
    hoveredCatId.value = ''
  },
)

const isGridRingMode = computed(() => ringScope.value === 'grid' && hasSelectedGrid.value)

const ringDataReady = computed(() => {
  if (!isGridRingMode.value) return Boolean(demandSnapshot.value?.districtOwnerScale?.items?.length)
  return Boolean(ctx.value.poiLoaded && !ctx.value.poisLoading && !ctx.value.poiError)
})

const ringItems = computed(() => {
  if (isGridRingMode.value) {
    const raw = gridDetail.value?.ownerScaleBreakdown || []
    return raw.map(item => ({
      id: item.id,
      label: item.label,
      color: EDITORIAL_RING_PALETTE[item.id] || item.color || '#2563eb',
      value: item.gridScaleVehicles ?? 0,
      sharePercent: item.sharePercent ?? 0,
      poiCount: item.poiCount ?? 0,
    }))
  }
  const raw = demandSnapshot.value?.districtOwnerScale?.items || []
  return raw.map(item => ({
    id: item.id,
    label: item.label,
    color: EDITORIAL_RING_PALETTE[item.id] || item.color || '#2563eb',
    value: item.scaleVehicles ?? 0,
    sharePercent: item.sharePercent ?? 0,
    poiCount: null,
  }))
})

const ringTotalVehicles = computed(() => {
  if (!ringDataReady.value) return null
  if (isGridRingMode.value) return gridDetail.value?.estimatedOwnerScale ?? null
  return demandSnapshot.value?.districtOwnerScale?.totalVehicles ?? null
})

// 圆头分段 SVG 弧线计算（viewBox 0 0 216 216，r=82，stroke-width=13.5，段间留白 7°）
const RING_CX = 108
const RING_CY = 108
const RING_R = 82

function polarToCartesian(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  }
}

function buildRoundedArcPath(cx, cy, r, startDeg, endDeg) {
  const start = polarToCartesian(cx, cy, r, startDeg)
  const end = polarToCartesian(cx, cy, r, endDeg)
  const sweep = endDeg - startDeg
  const largeArc = sweep > 180 ? 1 : 0
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}

const positiveRingItems = computed(() => ringItems.value.filter(item => item.value > 0))

const singleFullRingItem = computed(() => (
  ringDataReady.value && positiveRingItems.value.length === 1 ? positiveRingItems.value[0] : null
))

const ringArcs = computed(() => {
  if (!ringDataReady.value || !ringTotalVehicles.value || ringTotalVehicles.value <= 0) return []
  const items = positiveRingItems.value
  if (items.length <= 1) return []

  const total = ringTotalVehicles.value
  // 每段两端各留 4.2° 呼吸间隙，确保 round linecap 清爽不粘连
  const gapDeg = items.length >= 4 ? 8.4 : 7.0
  let cursor = -90
  return items.map(item => {
    const rawSweep = (item.value / total) * 360
    const pad = Math.min(gapDeg / 2, rawSweep * 0.28)
    const startDeg = cursor + pad
    const endDeg = Math.max(startDeg + 1.2, cursor + rawSweep - pad)
    cursor += rawSweep
    return {
      ...item,
      path: buildRoundedArcPath(RING_CX, RING_CY, RING_R, startDeg, endDeg),
    }
  })
})

const hoveredRingItem = computed(() => (
  hoveredCatId.value ? ringItems.value.find(i => i.id === hoveredCatId.value) || null : null
))

const ringStationSubtext = computed(() => {
  const totalSt = ctx.value.stationTotalCount
  if (isGridRingMode.value && Array.isArray(gridDetail.value?.stations)) {
    return `${gridDetail.value.stations.length} / ${totalSt ?? '—'} 座站`
  }
  return totalSt != null ? `${totalSt} 座在册站` : ''
})

function formatVehicles(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  if (val >= 1000) return val.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  return val.toFixed(1)
}

// ==================== 核心视觉模块 B：Felt × Stripe 24h 柱线融合走势 ====================
const CURVE_W = 280
const CURVE_H = 114
const C_PAD_L = 6
const C_PAD_R = 6
const C_PAD_T = 14
const C_PAD_B = 18
const C_PLOT_W = CURVE_W - C_PAD_L - C_PAD_R
const C_PLOT_H = CURVE_H - C_PAD_T - C_PAD_B

const curveScope = ref(props.selectedGrid ? 'grid' : 'district')
const hoveredHour = ref(null)

watch(
  () => props.selectedGrid?.gridId || '',
  nextGridId => {
    curveScope.value = nextGridId ? 'grid' : 'district'
  },
)

const hasGridCurveData = computed(() => Boolean(props.selectedGrid && gridDetail.value?.poisLoaded))
const isGridCurveMode = computed(() => curveScope.value === 'grid' && hasGridCurveData.value)

const curveData = computed(() => (
  isGridCurveMode.value
    ? getGridHourlyDemandCurve(gridDetail.value, props.dayType)
    : getDistrictHourlyDemandCurve(props.dayType)
))

const activeHour = computed(() => (
  hoveredHour.value != null
    ? hoveredHour.value
    : props.activeHour
))

const activeHourData = computed(() => (
  curveData.value.hours?.[activeHour.value] || curveData.value.hours?.[0] || null
))

const activePeriodRange = computed(() => getTimePeriodHourRange(props.timePeriod))

function curveX(hour) {
  return C_PAD_L + (hour / 23) * C_PLOT_W
}

function curveY(val) {
  const maxY = Math.max(0.01, curveData.value.yMaxHundreds || 1)
  const clamped = Math.max(0, Math.min(maxY, val || 0))
  return C_PAD_T + (1 - clamped / maxY) * C_PLOT_H
}

function buildSmoothCurvePath(points) {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  const minY = C_PAD_T
  const maxY = C_PAD_T + C_PLOT_H
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[Math.min(points.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = Math.max(minY, Math.min(maxY, p1.y + (p2.y - p0.y) / 6))
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = Math.max(minY, Math.min(maxY, p2.y - (p3.y - p1.y) / 6))
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
}

const curvePoints = computed(() => {
  const range = activePeriodRange.value
  const baseY = C_PAD_T + C_PLOT_H
  return (curveData.value.hours || []).map(h => {
    const x = curveX(h.hour)
    const y = curveY(h.totalHundreds || 0)
    const inPeriod = h.hour >= range.startHour && h.hour <= range.endHour
    return {
      hour: h.hour,
      label: h.label,
      val: h.totalHundreds || 0,
      x,
      y,
      barH: Math.max(2, baseY - y),
      inPeriod,
    }
  })
})

const curveLinePath = computed(() => buildSmoothCurvePath(curvePoints.value))

const curveAreaPath = computed(() => {
  const pts = curvePoints.value
  if (pts.length < 2) return ''
  const baseY = (C_PAD_T + C_PLOT_H).toFixed(1)
  return `${curveLinePath.value} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`
})

const activePeriodCap = computed(() => {
  const r = activePeriodRange.value
  const x1 = curveX(r.startHour)
  const x2 = curveX(Math.min(23, r.endHour))
  return { x: x1, width: Math.max(12, x2 - x1) }
})

const peakPoint = computed(() => {
  const pk = curveData.value.peakHour
  if (!pk) return null
  return {
    hour: pk.hour,
    label: pk.label,
    val: pk.totalHundreds || 0,
    x: curveX(pk.hour),
    y: curveY(pk.totalHundreds || 0),
  }
})

const activePoint = computed(() => curvePoints.value[activeHour.value] || null)

function resolveHourFromPointer(event) {
  const svg = event.currentTarget
  if (!svg) return null
  const rect = svg.getBoundingClientRect()
  if (!rect.width) return null
  const relX = ((event.clientX - rect.left) / rect.width) * CURVE_W
  const ratio = Math.max(0, Math.min(1, (relX - C_PAD_L) / C_PLOT_W))
  return Math.round(ratio * 23)
}

function handleCurveMove(event) {
  const h = resolveHourFromPointer(event)
  if (h != null) hoveredHour.value = h
}

function handleCurveLeave() {
  hoveredHour.value = null
}

function handleCurveClick(event) {
  const h = resolveHourFromPointer(event)
  if (h != null) emit('change-hour', h)
}

function handleHexRangeInput(event) {
  const nextVal = Number(event.target.value)
  if (Number.isFinite(nextVal)) {
    emit('change-hex-side', nextVal)
  }
}
</script>

<template>
  <!-- 收起态：左上角 Felt 雾化悬浮胶囊 -->
  <button
    v-if="collapsed"
    type="button"
    class="island-collapsed-pill"
    aria-label="展开需求分析面板"
    @click="collapsed = false"
  >
    <span class="brand-dot" aria-hidden="true"></span>
    <span class="pill-title">需求分析</span>
    <span class="pill-meta">{{ hexGridStats?.cellCount ?? '—' }} 格 · {{ ctx.stationTotalCount ?? 0 }} 站</span>
    <span class="pill-chevron" aria-hidden="true">›</span>
  </button>

  <!-- 展开态：Felt 雾化玻璃主面板（单容器流式排版，告别多层套娃卡片） -->
  <aside
    v-else
    class="left-island"
    :class="{ 'is-resizing': isResizing }"
    :style="islandStyle"
    aria-label="需求分析左侧悬浮面板"
  >
    <header class="island-header">
      <div class="brand-row">
        <div class="brand-title-group">
          <span class="brand-dot" aria-hidden="true"></span>
          <h2 class="island-title">需求分析</h2>
          <span class="region-meta">{{ hexGridStats?.cellCount ?? '—' }}格 · {{ ctx.stationTotalCount ?? '—' }}站</span>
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

      <div class="segmented-control" role="tablist" aria-label="需求分析面板页签">
        <button
          type="button"
          role="tab"
          class="seg-btn"
          :class="{ 'is-active': activeTab === 'overview' }"
          :aria-selected="activeTab === 'overview'"
          @click="activeTab = 'overview'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.35" />
            <circle cx="7" cy="7" r="1.8" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <span>需求概览</span>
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
          <span>图层参数</span>
        </button>
      </div>
    </header>

    <!-- Tab 1: 需求概览（无框 Felt 流体结构：检索 + 196px 圆头大圆环 + 24h 柱线融合走势） -->
    <div v-if="activeTab === 'overview'" class="overview-flow">
      <div ref="searchRootRef" class="search-wrap">
        <svg class="search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" stroke-width="1.35" />
          <path d="m10.7 10.7 2.8 2.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          class="search-input"
          placeholder="搜索网格、充电站或地标..."
          aria-label="搜索网格编号、充电站或地标"
          @focus="dropdownOpen = true"
          @input="dropdownOpen = true"
          @keydown="handleSearchKeydown"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="search-clear"
          aria-label="清空搜索"
          @click="clearSearch"
        >
          ×
        </button>

        <div
          v-if="dropdownOpen && (searchSuggestions.length > 0 || searchQuery.trim())"
          class="suggestion-popover"
          role="listbox"
          aria-label="搜索联想结果"
        >
          <button
            v-for="(item, idx) in searchSuggestions"
            :key="item.key"
            type="button"
            role="option"
            class="suggestion-row"
            :class="{ 'is-active': idx === activeSuggestionIndex }"
            @mouseenter="activeSuggestionIndex = idx"
            @click="chooseSuggestion(item)"
          >
            <span class="suggestion-dot" :style="{ backgroundColor: item.badgeColor || '#2563eb' }"></span>
            <span class="suggestion-text">
              <strong class="suggestion-title">{{ item.title }}</strong>
              <small class="suggestion-sub">{{ item.subtitle }}</small>
            </span>
          </button>
          <div v-if="searchSuggestions.length === 0" class="suggestion-empty">
            未找到匹配「{{ searchQuery.trim() }}」的网格、充电站或地标
          </div>
        </div>
      </div>

      <section class="hot-grid-section" aria-labelledby="hot-grid-heading">
        <h3 id="hot-grid-heading" class="block-title">高需求网格</h3>
        <ol v-if="topDemandGrids.length" class="hot-grid-list">
          <li v-for="item in topDemandGrids" :key="item.gridId">
            <button
              type="button"
              class="hot-grid-btn"
              :aria-current="item.gridId === props.selectedGrid?.gridId ? 'true' : undefined"
              :aria-label="`定位 ${item.gridId}，相对需求指数 ${item.demandIndex.toFixed(1)}`"
              @click="emit('focus-grid', item.gridSummary)"
            >
              <span>{{ item.gridId }}</span>
              <strong>{{ item.demandIndex.toFixed(1) }}</strong>
            </button>
          </li>
        </ol>
        <div v-else-if="ctx.poiError" class="hot-grid-status">
          需求数据暂不可用
          <button type="button" class="hot-grid-retry" @click="emit('retry-pois')">重试</button>
        </div>
        <p v-else class="hot-grid-status" role="status">
          {{ demandSnapshot?.poisLoaded ? '当前情景暂无可排序网格' : '正在计算需求指数…' }}
        </p>
      </section>

      <!-- 板块 1：地区数据背景（Atlas × Felt 196px 圆头大圆环） -->
      <section class="editorial-block" aria-label="地区数据背景">
        <div class="block-head">
          <div class="block-title-group">
            <h3 class="block-title">地区数据背景</h3>
            <span class="context-pill" :class="{ 'is-grid': isGridRingMode }">
              {{ isGridRingMode ? props.selectedGrid?.gridId : '全区' }}
            </span>
          </div>

          <div v-if="hasSelectedGrid" class="mini-seg" role="tablist" aria-label="圆环数据口径">
            <button
              type="button"
              role="tab"
              class="mini-seg-btn"
              :class="{ 'is-active': ringScope === 'grid' }"
              :aria-selected="ringScope === 'grid'"
              @click="ringScope = 'grid'"
            >
              格内
            </button>
            <button
              type="button"
              role="tab"
              class="mini-seg-btn"
              :class="{ 'is-active': ringScope === 'district' }"
              :aria-selected="ringScope === 'district'"
              @click="ringScope = 'district'"
            >
              全区
            </button>
          </div>
          <span v-else class="block-subtle-meta">{{ dayTypeLabel }} · {{ timePeriodLabel }}</span>
        </div>

        <div class="hero-ring-stage">
          <svg
            class="hero-ring-svg"
            viewBox="0 0 216 216"
            role="img"
            :aria-label="isGridRingMode ? `${props.selectedGrid?.gridId} 五类功能区车主分布圆环` : '魏都全区五类功能区车主分布圆环'"
          >
            <!-- 外圈精密刻度细环 -->
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              r="98"
              fill="none"
              stroke="rgba(15, 23, 42, 0.055)"
              stroke-width="1"
              stroke-dasharray="2 4"
            />
            <!-- 柔雾轨道底环 -->
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              :r="RING_R"
              fill="none"
              stroke="rgba(15, 23, 42, 0.055)"
              stroke-width="13.5"
            />
            <!-- 内圈微亮玻璃边 -->
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              r="65"
              fill="rgba(255, 255, 255, 0.34)"
              stroke="rgba(255, 255, 255, 0.72)"
              stroke-width="1"
            />

            <!-- 单一功能占 100% 时的完整圆环 -->
            <circle
              v-if="singleFullRingItem"
              :cx="RING_CX"
              :cy="RING_CY"
              :r="RING_R"
              fill="none"
              :stroke="singleFullRingItem.color"
              stroke-width="13.5"
              class="ring-arc"
              :class="{ 'is-hovered': hoveredCatId === singleFullRingItem.id }"
              @mouseenter="hoveredCatId = singleFullRingItem.id"
              @mouseleave="hoveredCatId = ''"
            />

            <!-- 现代圆头分段弧线（Atlas / Apple / Felt 标志性视觉） -->
            <path
              v-for="arc in ringArcs"
              :key="arc.id"
              :d="arc.path"
              fill="none"
              :stroke="arc.color"
              stroke-linecap="round"
              class="ring-arc"
              :class="{
                'is-hovered': hoveredCatId === arc.id,
                'is-dimmed': hoveredCatId && hoveredCatId !== arc.id,
              }"
              @mouseenter="hoveredCatId = arc.id"
              @mouseleave="hoveredCatId = ''"
            >
              <title>{{ arc.label }}：{{ formatVehicles(arc.value) }} 辆（{{ arc.sharePercent.toFixed(1) }}%）</title>
            </path>
          </svg>

          <div class="hero-ring-center">
            <template v-if="isGridRingMode && ctx.poisLoading">
              <strong class="ring-num is-muted">计算中</strong>
            </template>
            <template v-else-if="hoveredRingItem">
              <span class="ring-kicker">
                <i class="kicker-dot" :style="{ backgroundColor: hoveredRingItem.color }"></i>
                <span>{{ hoveredRingItem.label }}</span>
              </span>
              <strong class="ring-num">{{ hoveredRingItem.sharePercent.toFixed(1) }}<small>%</small></strong>
              <span class="ring-sub">{{ formatVehicles(hoveredRingItem.value) }} 辆</span>
            </template>
            <template v-else>
              <span class="ring-kicker">
                {{ isGridRingMode ? `${props.selectedGrid?.gridId} 估算车主` : '全区估算车主' }}
              </span>
              <strong class="ring-num">{{ formatVehicles(ringTotalVehicles) }}</strong>
              <span class="ring-sub">
                辆<template v-if="ringStationSubtext"> · {{ ringStationSubtext }}</template>
              </span>
            </template>
          </div>
        </div>

        <!-- 极简无底框五类分布明细（悬停双向高亮大圆环） -->
        <ul class="clean-legend" aria-label="功能区车主构成明细">
          <li
            v-for="item in ringItems"
            :key="item.id"
            class="clean-legend-row"
            :class="{
              'is-hovered': hoveredCatId === item.id,
              'is-dimmed': hoveredCatId && hoveredCatId !== item.id,
            }"
            @mouseenter="hoveredCatId = item.id"
            @mouseleave="hoveredCatId = ''"
          >
            <span class="cl-left">
              <span class="cl-swatch" :style="{ backgroundColor: item.color }"></span>
              <span class="cl-name">{{ item.label }}</span>
            </span>
            <span class="cl-right">
              <span class="cl-val">{{ ringDataReady ? `${formatVehicles(item.value)} 辆` : '—' }}</span>
              <strong class="cl-pct">{{ ringDataReady ? `${item.sharePercent.toFixed(1)}%` : '' }}</strong>
            </span>
          </li>
        </ul>
      </section>

      <div class="editorial-divider" aria-hidden="true"></div>

      <!-- 板块 2：24h 需求走势（Felt × Stripe 柱线融合曲线，零截断双行表头） -->
      <section class="editorial-block" aria-label="24 小时需求走势">
        <div class="block-head">
          <h3 class="block-title">24h 需求走势</h3>
          <div class="curve-head-controls">
            <div v-if="hasGridCurveData" class="mini-seg" role="tablist" aria-label="曲线口径">
              <button
                type="button"
                role="tab"
                class="mini-seg-btn"
                :class="{ 'is-active': curveScope === 'grid' }"
                :aria-selected="curveScope === 'grid'"
                @click="curveScope = 'grid'"
              >
                格内
              </button>
              <button
                type="button"
                role="tab"
                class="mini-seg-btn"
                :class="{ 'is-active': curveScope === 'district' }"
                :aria-selected="curveScope === 'district'"
                @click="curveScope = 'district'"
              >
                全区
              </button>
            </div>
            <button
              type="button"
              class="expand-text-btn"
              title="在底部展开五类功能区完整 24h 堆叠分析"
              @click="emit('open-full-24h')"
            >
              详图 ↗
            </button>
          </div>
        </div>

        <!-- 清晰独立的实时读数行：彻底杜绝省略号截断 -->
        <div class="curve-stat-line">
          <div v-if="activeHourData" class="curve-now-group">
            <strong class="curve-now-val">{{ activeHourData.totalHundreds.toFixed(2) }}</strong>
            <span class="curve-now-unit">{{ curveData.unitLabel }}</span>
            <span class="curve-now-clock">@ {{ activeHourData.label }}</span>
          </div>
          <span v-if="peakPoint" class="curve-peak-badge">
            峰值 {{ peakPoint.label }} · {{ peakPoint.val.toFixed(2) }}
          </span>
        </div>

        <svg
          class="editorial-curve-svg"
          :viewBox="`0 0 ${CURVE_W} ${CURVE_H}`"
          role="img"
          aria-label="24 小时充电需求走势曲线，悬停查看读数，点击选定小时和对应时段"
          @pointermove="handleCurveMove"
          @pointerleave="handleCurveLeave"
          @click="handleCurveClick"
        >
          <defs>
            <linearGradient id="felt-demand-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.24" />
              <stop offset="100%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.01" />
            </linearGradient>
          </defs>

          <!-- 激活时段顶部 2px 精细指示条 -->
          <rect
            :x="activePeriodCap.x"
            :y="C_PAD_T - 5"
            :width="activePeriodCap.width"
            height="2.2"
            rx="1.1"
            fill="var(--accent, #2563eb)"
            opacity="0.78"
          />

          <!-- 24 小时柔和微柱底律（Stripe / Felt 节律感） -->
          <rect
            v-for="pt in curvePoints"
            :key="`bar-${pt.hour}`"
            :x="pt.x - 3.2"
            :y="pt.y"
            width="6.4"
            :height="pt.barH"
            rx="2"
            :fill="pt.hour === activeHour ? 'var(--accent, #2563eb)' : (pt.inPeriod ? 'var(--accent, #2563eb)' : '#94a3b8')"
            :fill-opacity="pt.hour === activeHour ? 0.34 : (pt.inPeriod ? 0.14 : 0.14)"
          />

          <!-- 底轴细线 -->
          <line
            :x1="C_PAD_L"
            :y1="C_PAD_T + C_PLOT_H"
            :x2="C_PAD_L + C_PLOT_W"
            :y2="C_PAD_T + C_PLOT_H"
            stroke="var(--border-hairline, rgba(15, 23, 42, 0.09))"
          />

          <!-- 平滑面积与主曲线（浅色电光蓝 ⇄ 暗夜 Atlas 霓虹薄荷青） -->
          <path v-if="curveAreaPath" :d="curveAreaPath" fill="url(#felt-demand-area-grad)" />
          <path
            v-if="curveLinePath"
            :d="curveLinePath"
            fill="none"
            stroke="var(--accent, #2563eb)"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />

          <!-- 峰值微标点 -->
          <circle
            v-if="peakPoint && peakPoint.hour !== activeHour"
            :cx="peakPoint.x"
            :cy="peakPoint.y"
            r="2.8"
            fill="var(--station-color, #0ea5e9)"
            stroke="#ffffff"
            stroke-width="1.3"
          />

          <!-- 当前/悬停时刻垂直微线 + 光晕圆点 -->
          <line
            v-if="activePoint"
            :x1="activePoint.x"
            :y1="C_PAD_T"
            :x2="activePoint.x"
            :y2="C_PAD_T + C_PLOT_H"
            stroke="var(--accent, #2563eb)"
            stroke-width="1"
            stroke-dasharray="2 2"
            opacity="0.55"
          />
          <circle
            v-if="activePoint"
            :cx="activePoint.x"
            :cy="activePoint.y"
            r="7.5"
            fill="var(--accent, #2563eb)"
            fill-opacity="0.18"
          />
          <circle
            v-if="activePoint"
            :cx="activePoint.x"
            :cy="activePoint.y"
            r="3.4"
            fill="var(--accent, #2563eb)"
            stroke="#ffffff"
            stroke-width="1.7"
          />

          <!-- X 轴关键整点 -->
          <text :x="curveX(0)" :y="CURVE_H - 3" text-anchor="start" class="curve-axis-tick">00:00</text>
          <text :x="curveX(6)" :y="CURVE_H - 3" text-anchor="middle" class="curve-axis-tick">06:00</text>
          <text :x="curveX(12)" :y="CURVE_H - 3" text-anchor="middle" class="curve-axis-tick">12:00</text>
          <text :x="curveX(18)" :y="CURVE_H - 3" text-anchor="middle" class="curve-axis-tick">18:00</text>
          <text :x="curveX(23)" :y="CURVE_H - 3" text-anchor="end" class="curve-axis-tick">23:00</text>
        </svg>
      </section>
    </div>

    <!-- Tab 2: 图层参数 -->
    <div v-else class="tab-panel is-scroll">
      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">六边形分析网格</h3>
          <span class="section-meta">{{ ctx.hexSideLengthM ?? 500 }} m</span>
        </div>

        <label class="layer-toggle-row">
          <span class="layer-label">
            <span class="layer-swatch is-hex"></span>
            <span>需求强度六边形层</span>
          </span>
          <input
            type="checkbox"
            :checked="ctx.hexGridVisible !== false"
            @change="emit('toggle-hex-grid')"
          />
        </label>

        <div class="layer-inline-box">
          <div class="inline-row">
            <span class="inline-label">六边形边长</span>
            <strong class="inline-val">{{ ctx.hexSideLengthM ?? 500 }} m · {{ hexGridStats?.cellCount ?? '—' }} 格</strong>
          </div>
          <input
            type="range"
            class="hex-slider"
            aria-label="调整六边形网格边长"
            :min="HEX_SIDE_MIN_M"
            :max="HEX_SIDE_MAX_M"
            :step="HEX_SIDE_STEP_M"
            :value="ctx.hexSideLengthM ?? 500"
            @input="handleHexRangeInput"
          />
          <div class="slider-scale">
            <span>{{ HEX_SIDE_MIN_M }}m</span>
            <span>{{ Math.round((HEX_SIDE_MIN_M + HEX_SIDE_MAX_M) / 2) }}m</span>
            <span>{{ HEX_SIDE_MAX_M }}m</span>
          </div>
        </div>
      </section>

      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">基础空间图层</h3>
          <span class="section-meta">显隐控制</span>
        </div>

        <label class="layer-toggle-row">
          <span class="layer-label">
            <span class="layer-swatch is-boundary"></span>
            <span>魏都区行政边界</span>
          </span>
          <input
            type="checkbox"
            :checked="ctx.boundaryVisible !== false"
            @change="emit('toggle-boundary')"
          />
        </label>

        <label class="layer-toggle-row">
          <span class="layer-label">
            <span class="layer-swatch is-station"></span>
            <span>现有充电站点（{{ ctx.stationsLoaded ? (ctx.stationTotalCount ?? 0) : '—' }}）</span>
          </span>
          <input
            type="checkbox"
            :checked="Boolean(ctx.stationsVisible)"
            @change="emit('toggle-stations')"
          />
        </label>

        <label class="layer-toggle-row">
          <span class="layer-label">
            <span class="layer-swatch is-poi"></span>
            <span>五类功能 POI（{{ ctx.poiLoaded ? (ctx.poiTotalCount ?? 0) : '—' }}）</span>
          </span>
          <input
            type="checkbox"
            :checked="Boolean(ctx.poiVisible)"
            @change="emit('toggle-poi-all')"
          />
        </label>

        <div v-if="(ctx.poiCategories || []).length > 0" class="poi-pill-grid">
          <button
            v-for="cat in ctx.poiCategories"
            :key="cat.id"
            type="button"
            class="poi-pill"
            :class="{ 'is-active': ctx.poiVisible && cat.visible }"
            @click="emit('toggle-poi-category', cat.id)"
          >
            <i class="poi-dot" :style="{ backgroundColor: cat.color }"></i>
            <span>{{ cat.label }}</span>
            <small v-if="cat.count != null">{{ cat.count }}</small>
          </button>
        </div>
      </section>

      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">地图底图与视角</h3>
          <span class="section-meta">高德 JS API 2.0</span>
        </div>

        <div class="basemap-grid">
          <button
            v-for="opt in AMAP_BASEMAP_OPTIONS"
            :key="opt.id"
            type="button"
            class="basemap-pill"
            :class="{ 'is-active': ctx.basemapStyle === opt.id }"
            @click="emit('select-basemap', opt.id)"
          >
            {{ opt.shortLabel }}
          </button>
        </div>

        <label class="layer-toggle-row">
          <span class="layer-label">3D 建筑楼块与倾斜视角</span>
          <input
            type="checkbox"
            :checked="Boolean(ctx.is3DMode)"
            @change="emit('toggle-3d')"
          />
        </label>
      </section>
    </div>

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
  top: var(--nav-float-offset, 72px);
  left: 68px;
  z-index: 20;
  height: 38px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow-sm);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  cursor: pointer;
}

.island-collapsed-pill:hover {
  border-color: rgba(37, 99, 235, 0.35);
}

.pill-meta {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent, #2563eb);
  font-variant-numeric: tabular-nums;
}

.pill-chevron {
  font-size: 15px;
  color: #64748b;
}

.left-island {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 68px;
  height: auto;
  max-height: calc(100% - 128px);
  width: 316px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.left-island.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.island-width-handle {
  position: absolute;
  top: 24px;
  right: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
}

.island-width-handle:hover {
  background: rgba(37, 99, 235, 0.22);
}

.island-header {
  padding: 13px 15px 10px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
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
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
  flex-shrink: 0;
}

.island-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #0f172a;
  white-space: nowrap;
}

.region-meta {
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.collapse-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.collapse-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #0f172a;
}

.collapse-btn svg {
  width: 13px;
  height: 13px;
}

.segmented-control {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
  padding: 2.5px;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.05);
}

.seg-btn {
  height: 27px;
  padding: 0 4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.tab-sym {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.82;
}

.seg-btn.is-active {
  background: rgba(255, 255, 255, 0.88);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

/* Tab 1: Felt 无套娃流体主内容区 */
.overview-flow {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 12px 15px 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.hot-grid-section {
  display: grid;
  gap: 6px;
  flex-shrink: 0;
}

.hot-grid-list {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.hot-grid-btn {
  display: flex;
  width: 100%;
  min-height: 34px;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 6px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.10));
  border-radius: 8px;
  background: var(--felt-card, rgba(255, 255, 255, 0.6));
  color: var(--text-primary, #0f172a);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.hot-grid-btn strong { color: var(--accent, #2563eb); }
.hot-grid-btn:hover,
.hot-grid-btn[aria-current="true"] {
  border-color: var(--accent, #2563eb);
  background: var(--accent-soft, rgba(37, 99, 235, 0.10));
}

.hot-grid-status {
  margin: 0;
  color: var(--text-muted, #64748b);
  font-size: 11px;
}

.hot-grid-retry {
  margin-left: 5px;
  padding: 0 2px;
  color: var(--accent, #2563eb);
  border: 0;
  background: transparent;
  text-decoration: underline;
  cursor: pointer;
}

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
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.56);
  font-size: 11.5px;
  color: #0f172a;
  outline: none;
  transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}

.search-input:focus {
  background: rgba(255, 255, 255, 0.92);
  border-color: rgba(37, 99, 235, 0.45);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
}

.search-clear {
  position: absolute;
  right: 7px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: rgba(15, 23, 42, 0.08);
  color: #475569;
  font-size: 12px;
  cursor: pointer;
}

.suggestion-popover {
  position: absolute;
  top: calc(100% + 5px);
  left: 0;
  right: 0;
  z-index: 25;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(18px);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
  overflow: hidden;
}

.suggestion-row {
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-bottom: 1px solid rgba(15, 23, 42, 0.05);
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  cursor: pointer;
}

.suggestion-row.is-active {
  background: rgba(37, 99, 235, 0.08);
}

.suggestion-empty {
  padding: 10px 12px;
  font-size: 11.5px;
  color: #64748b;
  text-align: center;
}

:global(:root[data-theme="dark"]) .suggestion-popover {
  background: rgba(26, 26, 32, 0.96);
  border-color: rgba(255, 255, 255, 0.12);
}

:global(:root[data-theme="dark"]) .suggestion-row.is-active,
:global(:root[data-theme="dark"]) .suggestion-row:hover {
  background: rgba(16, 232, 160, 0.12);
}

:global(:root[data-theme="dark"]) .suggestion-empty {
  color: #a1a1aa;
}

.suggestion-row:last-child { border-bottom: none; }
.suggestion-row:hover { background: rgba(37, 99, 235, 0.07); }

.suggestion-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.suggestion-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.suggestion-title {
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.suggestion-sub {
  font-size: 10px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 无框编辑区块 */
.editorial-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex-shrink: 0;
}

.editorial-divider {
  height: 1px;
  background: rgba(15, 23, 42, 0.07);
  flex-shrink: 0;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.block-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.block-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #0f172a;
  white-space: nowrap;
}

.context-pill {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.055);
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.context-pill.is-grid {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

.block-subtle-meta {
  font-size: 10.5px;
  color: #64748b;
  white-space: nowrap;
}

.mini-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.055);
}

.mini-seg-btn {
  padding: 2px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
}

.mini-seg-btn.is-active {
  background: rgba(255, 255, 255, 0.9);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

/* ===== 196px 圆头大圆环舞台 ===== */
.hero-ring-stage {
  position: relative;
  width: 196px;
  height: 196px;
  margin: 2px auto 0;
  flex-shrink: 0;
}

.hero-ring-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}

.ring-arc {
  stroke-width: 13.5;
  cursor: pointer;
  transition: stroke-width 0.18s ease, opacity 0.18s ease, filter 0.18s ease;
}

.ring-arc.is-hovered {
  stroke-width: 16.5;
  filter: drop-shadow(0 4px 10px rgba(37, 99, 235, 0.28));
}

.ring-arc.is-dimmed {
  opacity: 0.26;
}

.hero-ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  pointer-events: none;
  padding: 0 28px;
}

.ring-kicker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  margin-bottom: 2px;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.ring-num {
  font-size: 27px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.08;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.ring-num small {
  font-size: 14px;
  font-weight: 600;
  margin-left: 1px;
  color: #475569;
}

.ring-num.is-muted {
  font-size: 14px;
  color: #64748b;
}

.ring-sub {
  margin-top: 3px;
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

/* 极简无底框五类图例 */
.clean-legend {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.clean-legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5.5px 6px;
  border-radius: 7px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.045);
  cursor: pointer;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.clean-legend-row:last-child {
  border-bottom: none;
}

.clean-legend-row.is-hovered,
.clean-legend-row:hover {
  background: rgba(255, 255, 255, 0.58);
}

.clean-legend-row.is-dimmed {
  opacity: 0.45;
}

.cl-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.cl-swatch {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  flex-shrink: 0;
}

.cl-name {
  font-size: 11.5px;
  font-weight: 500;
  color: #334155;
}

.cl-right {
  display: inline-flex;
  align-items: baseline;
  gap: 10px;
  font-variant-numeric: tabular-nums;
}

.cl-val {
  font-size: 11px;
  color: #64748b;
}

.cl-pct {
  min-width: 38px;
  text-align: right;
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
}

/* ===== 24h 需求走势（柱线融合） ===== */
.curve-head-controls {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.expand-text-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: #2563eb;
  cursor: pointer;
  white-space: nowrap;
}

.expand-text-btn:hover {
  text-decoration: underline;
}

.curve-stat-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: -4px;
}

.curve-now-group {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.curve-now-val {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #2563eb;
  line-height: 1.1;
}

.curve-now-unit {
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
}

.curve-now-clock {
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
  margin-left: 2px;
}

.curve-peak-badge {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.editorial-curve-svg {
  width: 100%;
  height: auto;
  display: block;
  cursor: crosshair;
  overflow: visible;
}

.curve-axis-tick {
  font-size: 9px;
  fill: #64748b;
  font-variant-numeric: tabular-nums;
}

/* Tab 2 图层参数面板 */
.tab-panel {
  flex: 0 1 auto;
  min-height: 0;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.tab-panel.is-scroll {
  overflow-y: auto;
  scrollbar-width: thin;
}

.island-section {
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.section-meta {
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.layer-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: #475569;
  cursor: pointer;
  user-select: none;
}

.layer-toggle-row input {
  accent-color: #2563eb;
  cursor: pointer;
}

.layer-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.layer-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2.5px;
  flex-shrink: 0;
}

.layer-swatch.is-hex {
  background: linear-gradient(135deg, #6ee7b7 0%, #fde047 50%, #f97316 100%);
  border: 1px solid #64748b;
}

.layer-swatch.is-boundary {
  background: transparent;
  border: 1.8px solid #334155;
}

.layer-swatch.is-station {
  border-radius: 50%;
  background: #2563eb;
}

.layer-swatch.is-poi {
  border-radius: 50%;
  background: #f59e0b;
}

.layer-inline-box {
  padding: 8px 9px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.48);
  border: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.inline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
}

.inline-label { color: #64748b; }
.inline-val { color: #2563eb; font-weight: 600; font-variant-numeric: tabular-nums; }
.hex-slider { width: 100%; margin: 0; accent-color: #2563eb; cursor: pointer; }
.slider-scale { display: flex; justify-content: space-between; font-size: 9.5px; color: #94a3b8; font-variant-numeric: tabular-nums; }

.poi-pill-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 2px;
}

.poi-pill {
  height: 23px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.56);
  font-size: 10.5px;
  color: #475569;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.poi-pill.is-active {
  background: rgba(239, 246, 255, 0.85);
  border-color: rgba(37, 99, 235, 0.35);
  color: #1d4ed8;
  font-weight: 600;
}

.poi-pill small { font-size: 9.5px; opacity: 0.72; font-variant-numeric: tabular-nums; }
.poi-dot { width: 6px; height: 6px; border-radius: 50%; }

.basemap-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 5px; }
.basemap-pill {
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.56);
  font-size: 11px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
}
.basemap-pill.is-active { background: #2563eb; border-color: #2563eb; color: #ffffff; font-weight: 600; }

@media (max-height: 840px) {
  .overview-flow { gap: 10px; padding: 10px 14px; }
  .hero-ring-stage { width: 168px; height: 168px; }
  .ring-num { font-size: 23px; }
  .clean-legend-row { padding: 4px 6px; }
}
</style>
