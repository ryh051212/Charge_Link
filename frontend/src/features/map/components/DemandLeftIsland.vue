<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import {
  buildPriorityDemandGrids,
  buildSearchSuggestions,
  DAY_TYPE_LABELS,
  DEMAND_MAP_METRIC_OPTIONS,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import {
  HEX_SIDE_LARGE_MAX_M,
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  HEX_SIDE_STEP_M,
} from '../models/hexGrid.js'
import { AMAP_BASEMAP_OPTIONS } from '../config/basemaps.js'

// Felt × Atlas 风格「需求分析」左侧悬浮岛（316px，随内容自适应高度，全通透雾化玻璃画布）：
// 1. Tab 1「需求概览」：检索、高需求网格排行、地区数据背景与 24h 走势；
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
  operationalImpact: {
    type: Object,
    default: null,
  },
  regionName: {
    type: String,
    default: '魏都区',
  },
  evTotalVehicles: {
    type: Number,
    default: null,
  },
  gapSummary: {
    type: Object,
    default: null,
  },
  mapMetric: {
    type: String,
    default: 'index',
  },
  activeGapTier: {
    type: String,
    default: '',
  },
  whatIfParams: {
    type: Object,
    default: null,
  },
  whatIfComparison: {
    type: Object,
    default: null,
  },
  autoCollapsed3d: {
    type: Boolean,
    default: false,
  },
  focusedStation3d: {
    type: Object,
    default: null,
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
  'focus-coords',
  'select-gap-tier',
  'change-map-metric',
  'update-what-if',
  'reset-what-if',
  'expand-3d-left',
])

// 统一的 Atlas × Felt 现代冷色编辑调色板（自动响应浅色/Atlas暗夜黑 CSS 变量切换）
const EDITORIAL_RING_PALETTE = {
  residential: 'var(--chart-c1, #2563eb)',
  work: 'var(--chart-c2, #6366f1)',
  commercial: 'var(--chart-c3, #0ea5e9)',
  public_service: 'var(--chart-c4, #14b8a6)',
  leisure: 'var(--chart-c5, #94a3b8)',
}

const panelTabs = [
  { value: 'overview', label: '需求概览' },
  { value: 'balance', label: '供需对照' },
  { value: 'layers', label: '图层参数' },
]
const activeTab = ref('overview')
const collapsed = ref(false)
const isCollapsed = computed(() => collapsed.value || Boolean(props.autoCollapsed3d))
const hoveredGapTierId = ref('')
const whatIfOpen = ref(false)
const hotGridOpen = ref(false)
const hotGridToggleRef = ref(null)
const hotGridDrawerRef = ref(null)
const searchQuery = ref('')
const dropdownOpen = ref(false)
const activeSuggestionIndex = ref(-1)
const searchRootRef = ref(null)
// 需求联动详情默认折叠收起，点击才展开固定需求口径
const opsPanelOpen = ref(false)

function focusGridById(gridId) {
  const features = ctx.value?.rawHexGridWgs84?.features
  if (!gridId || !Array.isArray(features)) return
  const hit = features.find(f => String(f?.properties?.gridId || '') === String(gridId))
  if (!hit?.properties) return
  const p = hit.properties
  emit('focus-grid', {
    gridId: String(p.gridId),
    sideLengthM: typeof p.sideLengthM === 'number' ? p.sideLengthM : null,
    areaKm2: typeof p.areaKm2 === 'number' ? p.areaKm2 : null,
    centerLng: typeof p.centerLng === 'number' ? p.centerLng : null,
    centerLat: typeof p.centerLat === 'number' ? p.centerLat : null,
  })
}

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

// 只响应左岛内的点击，地图操作不打断逐项对照。保留事件传播给搜索框的外部点击监听。
function handlePanelClick(event) {
  if (!hotGridOpen.value) return
  if (hotGridToggleRef.value?.contains(event.target) || hotGridDrawerRef.value?.contains(event.target)) return
  hotGridOpen.value = false
}

function handleHotGridEscape(event) {
  if (!hotGridOpen.value || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
  if (hotGridDrawerRef.value?.contains(document.activeElement)) hotGridToggleRef.value?.focus()
  hotGridOpen.value = false
  event.preventDefault()
}

watch(activeTab, (nextTab) => {
  if (nextTab === 'balance') {
    // 保留用户在「供需对照」已选中的「快慢充错配」视图，避免往返「图层参数」时被冲回缺口视图
    if (props.mapMetric !== 'gap' && props.mapMetric !== 'charge_mix') {
      emit('change-map-metric', 'gap')
    }
  } else if (nextTab === 'overview') {
    if (props.mapMetric !== 'index') {
      emit('change-map-metric', 'index')
    }
  }
})

watch([activeTab, collapsed], () => {
  hotGridOpen.value = false
  priorityGridOpen.value = false
})
watch(() => props.autoCollapsed3d, (autoHide) => {
  if (autoHide) {
    hotGridOpen.value = false
    priorityGridOpen.value = false
  }
})

function handleExpandIsland() {
  collapsed.value = false
  if (props.autoCollapsed3d) emit('expand-3d-left')
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('keydown', handleHotGridEscape)
})

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('keydown', handleHotGridEscape)
})

const ctx = computed(() => props.panelContext || {})
const gridDetail = computed(() => ctx.value.gridDetail || null)
const demandSnapshot = computed(() => ctx.value.demandSnapshot || null)
const hexGridStats = computed(() => ctx.value.hexGridStats || null)

const topDemandGrids = computed(() => (ctx.value.topDemandGrids || []).slice(0, 10))
const topDemandSummary = computed(() => topDemandGrids.value.slice(0, 3))
const priorityDemandGrids = computed(() => buildPriorityDemandGrids(
  ctx.value.rawHexGridWgs84 || null,
  demandSnapshot.value,
  props.gapSummary,
  { limit: 10 },
))
const priorityGridOpen = ref(false)
const prioritySummary = computed(() => priorityDemandGrids.value.slice(0, 3))
const maxPriorityGap = computed(() => {
  let max = 0
  for (const item of priorityDemandGrids.value) {
    if (Number.isFinite(item?.gapVehicles) && item.gapVehicles > max) {
      max = item.gapVehicles
    }
  }
  return max
})

function getPriorityGridBarStyle(item, index) {
  const max = maxPriorityGap.value
  const value = item?.gapVehicles
  const ratio = max > 0 && Number.isFinite(value) ? Math.max(0, Math.min(1, value / max)) : 0
  const alpha = Math.max(0.06, 0.16 - index * 0.009)
  const fill = item?.tone === 'red'
    ? `rgba(220, 38, 38, ${alpha.toFixed(3)})`
    : `rgba(234, 88, 12, ${alpha.toFixed(3)})`
  return {
    '--bar-width': `${(ratio * 100).toFixed(1)}%`,
    '--bar-fill': fill,
  }
}

const maxDemandIndex = computed(() => {
  let max = 0
  for (const item of topDemandGrids.value) {
    if (Number.isFinite(item?.demandIndex) && item.demandIndex > max) {
      max = item.demandIndex
    }
  }
  return max
})

// 以水平比例条长度区分前十名差距，辅以极浅雾蓝/灰阶，避免色块厚重与竖条抢眼
function getHotGridBarStyle(item, index) {
  const max = maxDemandIndex.value
  const value = item?.demandIndex
  const ratio = max > 0 && Number.isFinite(value) ? Math.max(0, Math.min(1, value / max)) : 0
  const alpha = Math.max(0.055, 0.16 - index * 0.009)
  const fill = index < 3
    ? `rgba(104, 148, 196, ${alpha.toFixed(3)})`
    : `rgba(140, 160, 184, ${(alpha * 0.85).toFixed(3)})`
  return {
    '--bar-width': `${(ratio * 100).toFixed(1)}%`,
    '--bar-fill': fill,
  }
}

function formatDemandIndex(value) {
  return Number.isFinite(value) ? value.toFixed(1) : '—'
}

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
  if (isGridRingMode.value) {
    const base = gridDetail.value?.estimatedOwnerScale ?? null
    if (base == null) return null
    return base
  }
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

// ==================== 供需对照 Tab：与图二「地区数据背景」同款 196px 圆头大圆环 ====================
const gapTiers = computed(() => props.gapSummary?.tiers || [])
const positiveGapTiers = computed(() => gapTiers.value.filter(tier => tier.count > 0))
const singleFullGapTier = computed(() => (
  props.gapSummary?.ready && positiveGapTiers.value.length === 1 ? positiveGapTiers.value[0] : null
))
const gapRingArcs = computed(() => {
  if (!props.gapSummary?.ready || !props.gapSummary.totalGridCount) return []
  const items = positiveGapTiers.value
  if (items.length <= 1) return []
  const total = props.gapSummary.totalGridCount
  const gapDeg = items.length >= 4 ? 8.4 : 7.0
  let cursor = -90
  return items.map(item => {
    const rawSweep = (item.count / total) * 360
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
const highlightedGapTier = computed(() => {
  const id = hoveredGapTierId.value || props.activeGapTier
  return id ? gapTiers.value.find(tier => tier.id === id) || null : null
})
const defaultGapRingSummary = computed(() => {
  if (!props.gapSummary?.ready) return null
  const blind = props.gapSummary.counts?.blind ?? 0
  const under = props.gapSummary.counts?.underserved ?? 0
  const total = props.gapSummary.totalGridCount ?? 0
  if (blind > 0 && under > 0) {
    return { kicker: '待补强网格', num: blind + under, sub: `盲区 ${blind} · 低供 ${under} / 共 ${total} 格` }
  }
  if (blind > 0) {
    return { kicker: '高需盲区', num: blind, sub: `格 · 共 ${total} 格` }
  }
  if (under > 0) {
    return { kicker: '高需低供', num: under, sub: `格 · 共 ${total} 格` }
  }
  return { kicker: '全区分析网格', num: total, sub: '点击分片聚焦首格' }
})

function formatVehicles(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  if (val >= 1000) return val.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  return val.toFixed(1)
}

const hexSideMaxM = computed(() => (
  ctx.value.allowLargeScale ? HEX_SIDE_LARGE_MAX_M : HEX_SIDE_MAX_M
))

function handleHexRangeInput(event) {
  const nextVal = Number(event.target.value)
  if (Number.isFinite(nextVal)) {
    emit('change-hex-side', nextVal)
  }
}
</script>

<template>
  <!-- 收起态：左上角 Felt 雾化悬浮胶囊（3D 单站自动收起态展示当前站摘要，点击手动展开一次锁定） -->
  <button
    v-if="isCollapsed"
    type="button"
    class="island-collapsed-pill"
    :class="{ 'is-3d-station-pill': props.autoCollapsed3d && props.focusedStation3d }"
    :aria-label="props.autoCollapsed3d && props.focusedStation3d ? '展开需求分析左栏（单站锁定）' : '展开需求分析面板'"
    @click="handleExpandIsland"
  >
    <span
      class="brand-dot"
      :style="props.autoCollapsed3d && props.focusedStation3d ? { backgroundColor: props.focusedStation3d.color || '#10b981' } : undefined"
      aria-hidden="true"
    ></span>
    <template v-if="props.autoCollapsed3d && props.focusedStation3d">
      <span class="pill-title pill-station-name" :title="props.focusedStation3d.name">{{ props.focusedStation3d.name }}</span>
      <span class="pill-meta">在充 {{ props.focusedStation3d.occupiedGuns }} / 空闲 {{ props.focusedStation3d.freeGuns }}</span>
    </template>
    <template v-else>
      <span class="pill-title">需求分析</span>
      <span class="pill-meta">{{ hexGridStats?.cellCount ?? '—' }} 格 · {{ ctx.stationTotalCount ?? 0 }} 站</span>
    </template>
    <span class="pill-chevron" aria-hidden="true">›</span>
  </button>

  <!-- 展开态：Felt 雾化玻璃主面板（单容器流式排版，告别多层套娃卡片） -->
  <aside
    v-else
    class="left-island"
    :class="{ 'is-resizing': isResizing }"
    :style="islandStyle"
    aria-label="需求分析左侧悬浮面板"
    @click.capture="handlePanelClick"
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

      <RubberSegment
        v-model="activeTab" :items="panelTabs" equal-slots
        class="segmented-control" role="tablist" aria-label="需求分析面板页签"
      >
        <template #item="{ item }">
          <svg v-if="item.value === 'overview'" class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.35" />
            <circle cx="7" cy="7" r="1.8" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <svg v-else-if="item.value === 'balance'" class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 2v10M2.2 5.2h9.6M3.4 9.5l1.6-4.3 1.6 4.3M7.4 9.5 9 5.2l1.6 4.3" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ item.label }}</span>
        </template>
      </RubberSegment>
    </header>

    <!-- Tab 1: 需求概览（无框 Felt 流体结构：检索 + 196px 圆头大圆环 + 24h 柱线融合走势） -->
    <div v-if="activeTab === 'overview'" class="overview-flow">
      <div v-if="ctx.is3DMode" class="mode3d-station-banner" role="status">
        <span>3D 全区站点口径 · 在册 {{ ctx.stationTotalCount ?? '—' }} 站</span>
        <small>放大至单站自动收起左栏</small>
      </div>
      <section
        v-if="props.operationalImpact?.hasAnyImpact"
        class="demand-ops-fold"
        :class="{
          'is-open': opsPanelOpen,
          'is-active': props.operationalImpact.longTermStations.length > 0,
        }"
        aria-label="潜在需求与可靠供给"
      >
        <button
          type="button"
          class="dob-toggle"
          :aria-expanded="opsPanelOpen"
          :title="opsPanelOpen ? '收起需求联动明细' : '点击查看潜在需求与可靠供给的区别'"
          @click="opsPanelOpen = !opsPanelOpen"
        >
          <span class="dob-toggle-left">
            <span
              class="dob-dot"
              :class="props.operationalImpact.longTermStations.length ? 'is-chronic' : 'is-safe'"
              aria-hidden="true"
            ></span>
            <span class="dob-title">需求联动</span>
          </span>
          <span class="dob-toggle-right">
            <span class="dob-summary">
              潜在需求保持不变
            </span>
            <svg class="dob-chevron" :class="{ 'is-open': opsPanelOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <div v-if="opsPanelOpen" class="dob-body">
          <p class="dob-desc">
            站点故障只影响供给。网格热力、排名和车主估算保持原值，选址按可达站中最高的长期可靠系数计算缺口。
          </p>
        </div>
      </section>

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
        <div class="block-head">
          <h3 id="hot-grid-heading" class="block-title">高需求网格</h3>
          <button
            ref="hotGridToggleRef"
            type="button"
            class="hot-grid-toggle"
            aria-controls="hot-grid-drawer"
            :aria-expanded="hotGridOpen"
            :aria-label="hotGridOpen ? '收起高需求网格排行' : '展开高需求网格前十名'"
            @click="hotGridOpen = !hotGridOpen"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>
        </div>
        <ol v-if="topDemandSummary.length && !hotGridOpen" class="hot-grid-summary">
          <li v-for="(item, index) in topDemandSummary" :key="item.gridId">
            <button
              type="button"
              class="hot-grid-summary-btn"
              :aria-current="item.gridId === props.selectedGrid?.gridId ? 'true' : undefined"
              :aria-label="`第 ${index + 1} 名，定位 ${item.gridId}，相对需求指数 ${formatDemandIndex(item.demandIndex)}`"
              @click="emit('focus-grid', item.gridSummary)"
            >
              <span class="hot-grid-summary-id" :title="item.gridId">{{ item.gridId }}</span>
              <strong>{{ formatDemandIndex(item.demandIndex) }}</strong>
            </button>
          </li>
        </ol>
        <div
          v-if="topDemandGrids.length"
          id="hot-grid-drawer"
          ref="hotGridDrawerRef"
          class="hot-grid-drawer"
          :class="{ 'is-open': hotGridOpen }"
          :inert="!hotGridOpen"
          :aria-hidden="!hotGridOpen"
        >
          <div class="hot-grid-content">
            <div class="hot-grid-columns hot-grid-labels" aria-hidden="true">
              <span>排名</span><span>网格</span><span>主导功能</span><span>指数</span>
            </div>
            <ol class="hot-grid-list">
              <li v-for="(item, index) in topDemandGrids" :key="item.gridId">
                <button
                  type="button"
                  class="hot-grid-columns hot-grid-btn"
                  :class="{ 'is-top3': index < 3 }"
                  :style="getHotGridBarStyle(item, index)"
                  :aria-current="item.gridId === props.selectedGrid?.gridId ? 'true' : undefined"
                  :aria-label="`第 ${index + 1} 名，定位 ${item.gridId}，相对需求指数 ${formatDemandIndex(item.demandIndex)}，主导功能${item.dominantLabel || '未知'}`"
                  @click="emit('focus-grid', item.gridSummary)"
                >
                  <span class="hot-grid-bar" aria-hidden="true"></span>
                  <span class="hot-grid-rank">{{ index + 1 }}</span>
                  <span class="hot-grid-id" :title="item.gridId">{{ item.gridId }}</span>
                  <span class="hot-grid-zone" :title="item.dominantLabel">{{ item.dominantLabel || '—' }}</span>
                  <strong class="hot-grid-val">{{ formatDemandIndex(item.demandIndex) }}</strong>
                </button>
              </li>
            </ol>
          </div>
        </div>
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
            :aria-label="isGridRingMode ? `${props.selectedGrid?.gridId} 五类功能区车主分布圆环` : `${props.regionName}全区五类功能区车主分布圆环`"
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
    </div>

    <!-- Tab 2: 供需对照（对齐图二「需求概览」同款设计语言：顶部视角栏 + 横向 3 列急需补强榜与 + 抽屉 + 196px 圆头大圆环与 5 行图例 + 底部双工具钮） -->
    <div v-else-if="activeTab === 'balance'" class="overview-flow balance-flow">
      <!-- 顶部视角切换 + 安静口径小字 -->
      <section class="demand-metric-bar" aria-label="供需地图着色视角与口径">
        <div class="metric-seg" role="tablist" aria-label="地图着色视角">
          <button
            v-for="opt in DEMAND_MAP_METRIC_OPTIONS"
            :key="opt.key"
            type="button"
            role="tab"
            class="metric-seg-btn"
            :class="{ 'is-active': props.mapMetric === opt.key }"
            :aria-selected="props.mapMetric === opt.key"
            @click="emit('change-map-metric', opt.key)"
          >
            {{ opt.label }}
          </button>
        </div>
        <p
          class="metric-scope-caption"
          :class="{ 'is-fallback': props.gapSummary?.scope !== 'e2sfca_10min' }"
          :title="props.gapSummary?.fallbackReason || props.gapSummary?.scopeLabel || '10 分钟双通道 E2SFCA'"
        >
          口径：{{ props.gapSummary?.scope === 'e2sfca_10min' ? '10 分钟供需匹配' : '单格本地能力快照' }}
        </p>
      </section>

      <!-- 板块 1：急需补强榜（对齐图二「高需求网格」：默认横向三列摘要卡 + 右上角 + 号展开 Top10） -->
      <section class="hot-grid-section priority-grid-section" aria-labelledby="priority-grid-heading">
        <div class="block-head">
          <h3 id="priority-grid-heading" class="block-title">急需补强榜</h3>
          <button
            v-if="priorityDemandGrids.length > 0"
            type="button"
            class="hot-grid-toggle"
            aria-controls="priority-grid-drawer"
            :aria-expanded="priorityGridOpen"
            :aria-label="priorityGridOpen ? '收起急需补强榜' : `展开急需补强榜全部 ${priorityDemandGrids.length} 格`"
            @click="priorityGridOpen = !priorityGridOpen"
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8h10M8 3v10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </button>
        </div>

        <ol v-if="prioritySummary.length && !priorityGridOpen" class="hot-grid-summary priority-grid-summary">
          <li v-for="(item, index) in prioritySummary" :key="item.gridId">
            <button
              type="button"
              class="hot-grid-summary-btn"
              :aria-current="item.gridId === props.selectedGrid?.gridId ? 'true' : undefined"
              :title="`${item.gridId}（${item.shortfallTag || item.tagLabel}）· 缺口 ${item.gapVehicles.toFixed(1)} 辆`"
              :aria-label="`第 ${index + 1} 名，定位 ${item.gridId}，缺口 ${item.gapVehicles.toFixed(1)} 辆`"
              @click="emit('focus-grid', item.gridSummary)"
            >
              <span class="hot-grid-summary-id" :title="item.gridId">{{ item.gridId }}</span>
              <strong class="priority-summary-gap" :class="`is-${item.tone}`">{{ item.gapVehicles.toFixed(1) }}</strong>
            </button>
          </li>
        </ol>

        <div
          v-if="priorityDemandGrids.length"
          id="priority-grid-drawer"
          class="hot-grid-drawer"
          :class="{ 'is-open': priorityGridOpen }"
          :inert="!priorityGridOpen"
          :aria-hidden="!priorityGridOpen"
        >
          <div class="hot-grid-content">
            <div class="hot-grid-columns hot-grid-labels" aria-hidden="true">
              <span>排名</span><span>网格</span><span>短板</span><span>缺口</span>
            </div>
            <ol class="hot-grid-list">
              <li v-for="(item, index) in priorityDemandGrids" :key="item.gridId">
                <button
                  type="button"
                  class="hot-grid-columns hot-grid-btn"
                  :class="{ 'is-top3': index < 3 }"
                  :style="getPriorityGridBarStyle(item, index)"
                  :aria-current="item.gridId === props.selectedGrid?.gridId ? 'true' : undefined"
                  :title="`${item.gridId}（${item.gClass || item.tagLabel}）· 格内 ${item.stationCount ?? '—'} 站${item.reachableStationCount != null ? ` · 10分可达 ${item.reachableStationCount} 站` : ''}`"
                  @click="emit('focus-grid', item.gridSummary)"
                >
                  <span class="hot-grid-bar" aria-hidden="true"></span>
                  <span class="hot-grid-rank">{{ index + 1 }}</span>
                  <span class="hot-grid-id" :title="item.gridId">{{ item.gridId }}</span>
                  <span class="hot-grid-zone" :title="item.shortfallTag || item.tagLabel">{{ item.shortfallTag || item.tagLabel }}</span>
                  <strong class="hot-grid-val priority-row-gap" :class="`is-${item.tone}`">{{ item.gapVehicles.toFixed(1) }}</strong>
                </button>
              </li>
            </ol>
          </div>
        </div>
        <p v-else class="hot-grid-status" role="status">
          {{ props.gapSummary?.ready ? '当前情景暂无 G1/G2 急需补强网格（G0 缺失格已排除）' : '正在计算供需缺口…' }}
        </p>
      </section>

      <!-- 板块 2：供需平衡分类（对齐图二「地区数据背景」：196px 圆头大圆环 + 下方极简 5 行图例） -->
      <section class="editorial-block" aria-label="全区供需分类占比">
        <div class="block-head">
          <div class="block-title-group">
            <h3 class="block-title">供需平衡分类</h3>
            <span v-if="props.activeGapTier" class="context-pill is-grid">已筛选</span>
          </div>
          <button
            v-if="props.activeGapTier"
            type="button"
            class="priority-toggle-btn"
            @click="emit('select-gap-tier', props.activeGapTier)"
          >
            清除筛选
          </button>
          <span v-else class="block-subtle-meta">{{ dayTypeLabel }} · {{ timePeriodLabel }}</span>
        </div>

        <div class="hero-ring-stage">
          <svg
            class="hero-ring-svg"
            viewBox="0 0 216 216"
            role="img"
            aria-label="全区网格供需对照分类占比圆环"
          >
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              r="98"
              fill="none"
              stroke="rgba(15, 23, 42, 0.055)"
              stroke-width="1"
              stroke-dasharray="2 4"
            />
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              :r="RING_R"
              fill="none"
              stroke="rgba(15, 23, 42, 0.055)"
              stroke-width="13.5"
            />
            <circle
              :cx="RING_CX"
              :cy="RING_CY"
              r="65"
              fill="rgba(255, 255, 255, 0.34)"
              stroke="rgba(255, 255, 255, 0.72)"
              stroke-width="1"
            />

            <circle
              v-if="singleFullGapTier"
              :cx="RING_CX"
              :cy="RING_CY"
              :r="RING_R"
              fill="none"
              :stroke="singleFullGapTier.color"
              stroke-width="13.5"
              class="ring-arc is-clickable"
              :class="{ 'is-hovered': highlightedGapTier?.id === singleFullGapTier.id }"
              @mouseenter="hoveredGapTierId = singleFullGapTier.id"
              @mouseleave="hoveredGapTierId = ''"
              @click="emit('select-gap-tier', singleFullGapTier.id)"
            />

            <path
              v-for="arc in gapRingArcs"
              :key="`gap-${arc.id}`"
              :d="arc.path"
              fill="none"
              :stroke="arc.color"
              stroke-linecap="round"
              class="ring-arc is-clickable"
              :class="{
                'is-hovered': highlightedGapTier?.id === arc.id,
                'is-dimmed': highlightedGapTier && highlightedGapTier.id !== arc.id,
              }"
              @mouseenter="hoveredGapTierId = arc.id"
              @mouseleave="hoveredGapTierId = ''"
              @click="emit('select-gap-tier', arc.id)"
            >
              <title>{{ arc.label }}：{{ arc.count }} 格（{{ arc.sharePct.toFixed(1) }}%）</title>
            </path>
          </svg>

          <div class="hero-ring-center">
            <template v-if="!props.gapSummary?.ready">
              <strong class="ring-num is-muted">待就绪</strong>
              <span class="ring-sub">等待需求与站表</span>
            </template>
            <template v-else-if="highlightedGapTier">
              <span class="ring-kicker">
                <i class="kicker-dot" :style="{ backgroundColor: highlightedGapTier.color }"></i>
                <span>{{ highlightedGapTier.label }}</span>
              </span>
              <strong class="ring-num">{{ highlightedGapTier.count }}<small>格</small></strong>
              <span class="ring-sub">占 {{ highlightedGapTier.sharePct.toFixed(1) }}%</span>
            </template>
            <template v-else-if="defaultGapRingSummary">
              <span class="ring-kicker">{{ defaultGapRingSummary.kicker }}</span>
              <strong class="ring-num">{{ defaultGapRingSummary.num }}</strong>
              <span class="ring-sub">{{ defaultGapRingSummary.sub }}</span>
            </template>
          </div>
        </div>

        <ul class="clean-legend" aria-label="供需对照五类网格计数">
          <li
            v-for="tier in gapTiers"
            :key="tier.id"
            class="clean-legend-row is-clickable"
            :class="{
              'is-hovered': highlightedGapTier?.id === tier.id,
              'is-dimmed': highlightedGapTier && highlightedGapTier.id !== tier.id,
              'is-selected-tier': props.activeGapTier === tier.id,
            }"
            @mouseenter="hoveredGapTierId = tier.id"
            @mouseleave="hoveredGapTierId = ''"
            @click="emit('select-gap-tier', tier.id)"
          >
            <span class="cl-left">
              <span class="cl-swatch" :style="{ backgroundColor: tier.color }"></span>
              <span class="cl-name">{{ tier.label }}</span>
            </span>
            <span class="cl-right">
              <span class="cl-val">{{ props.gapSummary?.ready ? `${tier.count} 格` : '—' }}</span>
              <strong class="cl-pct">{{ props.gapSummary?.ready ? `${tier.sharePct.toFixed(1)}%` : '' }}</strong>
            </span>
          </li>
        </ul>
      </section>

      <!-- 底部辅助工具区：单行折叠 What-If 推演入口 -->
      <section class="balance-block balance-tools-section" aria-label="情景推演工具">
        <button
          type="button"
          class="whatif-fold-btn"
          :class="{ 'is-active': whatIfOpen || Boolean(props.whatIfComparison) }"
          :aria-expanded="whatIfOpen"
          aria-label="What-If 情景推演"
          @click="whatIfOpen = !whatIfOpen"
        >
          <span class="whatif-fold-left">
            <i v-if="props.whatIfComparison" class="tool-active-dot is-warn" aria-hidden="true"></i>
            <span>What-If 情景推演</span>
          </span>
          <span class="whatif-fold-right">
            <span v-if="props.whatIfComparison && !whatIfOpen" class="whatif-status-text">推演中</span>
            <span class="whatif-fold-action">{{ whatIfOpen ? '收起' : '展开' }}</span>
          </span>
        </button>

        <div v-if="whatIfOpen" class="balance-tool-drawer" aria-label="What-If 情景推演沙盘">
          <div class="whatif-drawer-head">
            <strong>情景参数</strong>
            <span v-if="props.whatIfComparison" class="whatif-status-text">推演中</span>
          </div>
          <p class="whatif-scope-note" title="使用固定基线 P75 门槛作为高需判定阈值">
            隔离沙盘 · 固定基线高需门槛，不影响服务监控与新增选址基线。
          </p>

          <label class="whatif-slider-row">
            <span class="ws-top">
              <span>EV 保有量倍率</span>
              <strong>{{ Number(props.whatIfParams?.evMultiplier ?? 1).toFixed(2) }}×</strong>
            </span>
            <input
              type="range"
              min="0.8"
              max="2.5"
              step="0.05"
              :value="props.whatIfParams?.evMultiplier ?? 1"
              @input="emit('update-what-if', { evMultiplier: Number($event.target.value) })"
            />
          </label>

          <label class="whatif-slider-row">
            <span class="ws-top">
              <span>公共桩依赖系数</span>
              <strong>{{ Number(props.whatIfParams?.publicChargeFactor ?? 1).toFixed(2) }}×</strong>
            </span>
            <input
              type="range"
              min="0.7"
              max="1.3"
              step="0.05"
              :value="props.whatIfParams?.publicChargeFactor ?? 1"
              @input="emit('update-what-if', { publicChargeFactor: Number($event.target.value) })"
            />
          </label>

          <label class="whatif-slider-row">
            <span class="ws-top">
              <span title="对应模型快充需求占比偏移参数 Δα_DC">快充占比偏移（慢充兜底 ≥15%）</span>
              <strong>{{ (props.whatIfParams?.dcShareDeltaPct ?? 0) > 0 ? `+${props.whatIfParams.dcShareDeltaPct}%` : `${props.whatIfParams?.dcShareDeltaPct ?? 0}%` }}</strong>
            </span>
            <input
              type="range"
              min="-20"
              max="20"
              step="5"
              :value="props.whatIfParams?.dcShareDeltaPct ?? 0"
              @input="emit('update-what-if', { dcShareDeltaPct: Number($event.target.value) })"
            />
          </label>

          <div v-if="props.whatIfComparison" class="whatif-diff-box">
            <div class="whatif-diff-row">
              <span>新增总缺口</span>
              <strong :class="(props.whatIfComparison.addedGapVehicles ?? 0) > 0 ? 'is-danger' : ''">
                {{ props.whatIfComparison.addedGapVehicles != null
                  ? `${props.whatIfComparison.addedGapVehicles > 0 ? '+' : ''}${props.whatIfComparison.addedGapVehicles.toFixed(1)} 辆`
                  : '—' }}
              </strong>
            </div>
            <div class="whatif-diff-row">
              <span title="G4/G5（基本满足/富余）转为 G1/G2（盲区/高需缺口）">由达标转为紧张</span>
              <strong :class="props.whatIfComparison.degradedGrids.length > 0 ? 'is-danger' : ''">
                {{ props.whatIfComparison.degradedGrids.length }} 格
              </strong>
            </div>
            <div v-if="props.whatIfComparison.degradedGrids.length > 0" class="whatif-degraded-chips">
              <button
                v-for="g in props.whatIfComparison.degradedGrids.slice(0, 6)"
                :key="g.gridId"
                type="button"
                class="whatif-degraded-chip"
                :title="`点击定位网格 ${g.gridId}（${g.baselineGClass} → ${g.whatIfGClass}）`"
                @click="focusGridById(g.gridId)"
              >
                {{ g.gridId }} · {{ g.whatIfGClass }}
              </button>
            </div>
            <button type="button" class="whatif-reset-btn" @click="emit('reset-what-if')">
              一键重置回基线
            </button>
          </div>
        </div>
      </section>
    </div>

    <!-- Tab 3: 图层参数 -->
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
            :max="hexSideMaxM"
            :step="HEX_SIDE_STEP_M"
            :value="ctx.hexSideLengthM ?? 500"
            @input="handleHexRangeInput"
          />
          <div class="slider-scale">
            <span>{{ HEX_SIDE_MIN_M }}m</span>
            <span>{{ Math.round((HEX_SIDE_MIN_M + hexSideMaxM) / 2) }}m</span>
            <span>{{ hexSideMaxM }}m</span>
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
            <span>{{ props.regionName }}行政边界</span>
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

.mode3d-station-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.08);
  border: 1px solid rgba(37, 99, 235, 0.18);
  font-size: 11px;
  font-weight: 600;
  color: #1d4ed8;
}

.mode3d-station-banner small {
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #64748b);
}

.ring-arc.is-clickable,
.clean-legend-row.is-clickable {
  cursor: pointer;
}

.clean-legend-row.is-selected-tier {
  background: rgba(37, 99, 235, 0.1);
  border-radius: 6px;
}

.pill-station-name {
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  width: 100%;
  --rs-h: 32px;
  --rs-inset: 2.5px;
  --rs-radius: 9px;
  --rs-thumb-radius: 7px;
  --rs-pad: 4px;
  --rs-font: 11.5px;
  --rs-track: rgba(15, 23, 42, 0.05);
  --rs-thumb: rgba(255, 255, 255, 0.88);
  --rs-thumb-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
  --rs-ink: #64748b;
  --rs-ink-active: #2563eb;
}

.tab-sym {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.82;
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

.hot-grid-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.hot-grid-summary-btn {
  display: flex;
  width: 100%;
  min-height: 34px;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 4px 7px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 8px;
  background: var(--felt-card, rgba(255, 255, 255, 0.65));
  color: var(--text-primary, #0f172a);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.hot-grid-summary-id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hot-grid-summary-btn strong {
  flex-shrink: 0;
  color: #3d638c;
}

.hot-grid-summary-btn:hover,
.hot-grid-summary-btn[aria-current="true"] {
  border-color: rgba(72, 111, 153, 0.48);
  background: rgba(104, 148, 196, 0.10);
}

.hot-grid-summary-btn[aria-current="true"] {
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(72, 111, 153, 0.48);
}

.hot-grid-summary-btn:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: -2px;
}

.hot-grid-section .block-title {
  color: var(--text-primary, #0f172a);
}

.hot-grid-toggle {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary, #475569);
  cursor: pointer;
}

.hot-grid-toggle svg {
  width: 16px;
  height: 16px;
  transition: transform 180ms ease;
}

.hot-grid-toggle[aria-expanded="true"] svg {
  transform: rotate(45deg);
}

.hot-grid-drawer {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 200ms ease;
}

.hot-grid-drawer.is-open {
  grid-template-rows: 1fr;
}

.hot-grid-content {
  min-height: 0;
  overflow: hidden;
}

.hot-grid-list {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 4px 0 0;
  list-style: none;
}

.hot-grid-columns {
  display: grid;
  grid-template-columns: 22px minmax(44px, auto) minmax(0, 1fr) 46px;
  gap: 6px;
  align-items: center;
  padding: 0 8px;
  text-align: left;
}

.hot-grid-columns > .hot-grid-rank,
.hot-grid-labels > :first-child { text-align: center; }
.hot-grid-columns > .hot-grid-val,
.hot-grid-labels > :last-child { text-align: right; }

.hot-grid-labels {
  height: 24px;
  font-size: 11px;
  color: var(--text-muted, #64748b);
  border-bottom: 1px solid var(--felt-border, rgba(15, 23, 42, 0.08));
}

.hot-grid-btn {
  position: relative;
  overflow: hidden;
  width: 100%;
  min-height: 28px;
  border: 0;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.025);
  color: var(--text-primary, #0f172a);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.hot-grid-bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--bar-width, 0%);
  border-radius: 7px;
  background: var(--bar-fill, rgba(140, 160, 184, 0.08));
  pointer-events: none;
}

.hot-grid-btn > :not(.hot-grid-bar) {
  position: relative;
  z-index: 1;
}

.hot-grid-rank {
  color: var(--text-muted, #64748b);
  font-size: 10.5px;
  font-weight: 600;
}

.hot-grid-btn.is-top3 .hot-grid-rank {
  color: #365d8a;
  font-weight: 700;
}

.hot-grid-id {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 550;
}

.hot-grid-zone {
  min-width: 0;
  color: var(--text-secondary, #64748b);
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hot-grid-val {
  font-weight: 650;
  color: var(--text-primary, #0f172a);
}

.hot-grid-toggle:hover,
.hot-grid-toggle[aria-expanded="true"] {
  color: var(--accent, #2563eb);
  background: var(--accent-soft, rgba(37, 99, 235, 0.10));
}

.hot-grid-btn:hover {
  filter: brightness(0.975);
}

.hot-grid-btn[aria-current="true"] {
  font-weight: 600;
  box-shadow: inset 0 0 0 1px rgba(72, 111, 153, 0.48);
}

.hot-grid-toggle:focus-visible,
.hot-grid-btn:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: -2px;
}

@media (prefers-reduced-motion: reduce) {
  .hot-grid-drawer,
  .hot-grid-toggle svg { transition: none; }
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

/* Tab 3 图层参数面板 */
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

.demand-ops-fold {
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(15, 23, 42, 0.025);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.demand-ops-fold.is-open.is-active {
  border-color: rgba(162, 28, 175, 0.24);
  background: rgba(162, 28, 175, 0.04);
}

.dob-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.dob-toggle-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.dob-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
}

.dob-dot.is-chronic { background: #a21caf; }
.dob-dot.is-safe { background: #10b981; }

.dob-title {
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
}

.dob-toggle-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.dob-summary {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
  white-space: nowrap;
}

.demand-ops-fold.is-active .dob-summary {
  color: #86198f;
}

.dob-chevron {
  width: 12px;
  height: 12px;
  color: var(--text-muted, #64748b);
  flex: none;
  transition: transform 160ms ease;
}

.dob-chevron.is-open {
  transform: rotate(180deg);
}

.dob-body {
  padding: 6px 9px 8px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.dob-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary, #334155);
}

:global(:root[data-theme='dark']) .demand-ops-fold {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .demand-ops-fold.is-active .dob-summary {
  color: #f0abfc;
}

:global(:root[data-theme='dark']) .mode3d-station-banner {
  background: rgba(59, 130, 246, 0.16);
  border-color: rgba(96, 165, 250, 0.28);
  color: #93c5fd;
}

/* 供需对照 Tab（对齐图二「需求概览」同款设计语言） */
.balance-flow {
  gap: 12px;
}

.demand-metric-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.metric-seg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 3px;
  padding: 2.5px;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.045);
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.metric-seg-btn {
  padding: 4.5px 6px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.metric-seg-btn:hover {
  color: #0f172a;
}

.metric-seg-btn.is-active {
  background: #2563eb;
  color: #ffffff;
}

.metric-scope-caption {
  margin: 0;
  font-size: 10.5px;
  color: #64748b;
  line-height: 1.35;
}

.metric-scope-caption.is-fallback {
  color: #b45309;
}

.priority-summary-gap,
.priority-row-gap {
  color: #c2410c;
}

.priority-summary-gap.is-red,
.priority-row-gap.is-red {
  color: #dc2626;
}

.priority-toggle-btn {
  border: none;
  background: transparent;
  color: var(--accent, #2563eb);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  padding: 1px 2px;
}

.priority-toggle-btn:hover {
  text-decoration: underline;
}

.balance-block {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 10px;
  border-top: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.07));
}

.whatif-fold-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.52);
  color: var(--text-primary, #334155);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}

.whatif-fold-btn:hover {
  background: rgba(255, 255, 255, 0.85);
  border-color: rgba(15, 23, 42, 0.18);
}

.whatif-fold-btn.is-active {
  border-color: rgba(37, 99, 235, 0.35);
  background: rgba(37, 99, 235, 0.06);
  color: #1d4ed8;
}

.whatif-fold-left,
.whatif-fold-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.whatif-fold-action {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
}

.tool-active-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #2563eb;
  flex-shrink: 0;
}

.tool-active-dot.is-warn {
  background: #dc2626;
}

.balance-tool-drawer {
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(248, 250, 252, 0.72);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.whatif-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-primary, #0f172a);
}

.whatif-status-text {
  font-size: 10.5px;
  font-weight: 600;
  color: #dc2626;
}

.whatif-scope-note {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.4;
  color: var(--text-secondary, #475569);
}

.whatif-slider-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--text-secondary, #334155);
}

.whatif-slider-row .ws-top {
  display: flex;
  justify-content: space-between;
  gap: 6px;
}

.whatif-slider-row input[type='range'] {
  width: 100%;
  accent-color: #2563eb;
}

.whatif-diff-box {
  border-top: 1px dashed rgba(148, 163, 184, 0.32);
  padding-top: 7px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.whatif-diff-row {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-secondary, #475569);
}

.whatif-diff-row strong.is-danger {
  color: #dc2626;
}

.whatif-degraded-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.whatif-degraded-chip {
  border: 1px dashed rgba(220, 38, 38, 0.55);
  background: rgba(254, 226, 226, 0.72);
  color: #b91c1c;
  border-radius: 6px;
  padding: 2px 6px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.whatif-reset-btn {
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: #ffffff;
  color: #334155;
  border-radius: 7px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

:global(:root[data-theme='dark']) .clean-legend-row.is-selected-tier {
  background: rgba(59, 130, 246, 0.2);
}

:global(:root[data-theme='dark']) .metric-seg {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .metric-seg-btn {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .metric-seg-btn:hover {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .metric-scope-caption {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .metric-scope-caption.is-fallback {
  color: #fbbf24;
}

:global(:root[data-theme='dark']) .priority-summary-gap,
:global(:root[data-theme='dark']) .priority-row-gap {
  color: #fb923c;
}

:global(:root[data-theme='dark']) .priority-summary-gap.is-red,
:global(:root[data-theme='dark']) .priority-row-gap.is-red {
  color: #f87171;
}

:global(:root[data-theme='dark']) .whatif-fold-btn {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.1);
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .whatif-fold-btn.is-active {
  background: rgba(59, 130, 246, 0.16);
  border-color: rgba(96, 165, 250, 0.4);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .balance-tool-drawer {
  background: rgba(30, 41, 59, 0.65);
  border-color: rgba(148, 163, 184, 0.18);
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .whatif-drawer-head,
:global(:root[data-theme='dark']) .whatif-slider-row {
  color: #e2e8f0;
}

:global(:root[data-theme='dark']) .whatif-reset-btn {
  background: rgba(30, 41, 59, 0.9);
  color: #e2e8f0;
}
</style>
