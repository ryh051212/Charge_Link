<script setup>
import { computed, defineAsyncComponent, onBeforeUnmount, ref, useId, watch } from 'vue'
import {
  DAY_TYPE_LABELS,
  evaluateGridDemandServiceBalance,
  evaluateGridDistrictRelativeMetrics,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import {
  buildSubstationActionRecommendation,
  findNearestSubstationInfo,
} from '../../sites/models/siteSelection.js'
import { POI_CATEGORIES } from '../models/poiLayers.js'
import {
  BUILDING_COLOR_MODES,
  BUILDING_PRESET_COLORS,
  CITY3D_MODEL_LAYER_ITEMS,
  createDefault3DConfig,
  merge3DConfig,
} from '../models/map3dStyle.js'

const Station3DDetailPanel = defineAsyncComponent(() => import('./Station3DDetailPanel.vue'))

// Atlas × Felt 风格「需求分析」右侧按需滑出网格详情抽屉（336px，自适应内容高度）：
// 1. 仅在选中六边形网格时于右侧滑出（不遮挡地图与右下角图例），集中呈现需求指数 Hero、核心 KPI、格内充电站清单与五类功能占比条；
// 2. 与左侧 DemandLeftIsland 保持统一的 Atlas × Felt 冷色调色板与雾化玻璃层级，并支持左边缘调宽。

const props = defineProps({
  selectedGrid: {
    type: Object,
    default: null,
  },
  gridDetail: {
    type: Object,
    default: null,
  },
  demandSnapshot: {
    type: Object,
    default: null,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  is3dMode: {
    type: Boolean,
    default: false,
  },
  activeTab: {
    type: String,
    default: 'demand',
  },
  map3dConfig: {
    type: Object,
    default: () => createDefault3DConfig(),
  },
  pitch3d: {
    type: Number,
    default: 56,
  },
  demandCurtainOpen: {
    type: Boolean,
    default: false,
  },
  demandGapSummary: {
    type: Object,
    default: null,
  },
  substationsGeojson: {
    type: [Object, Array],
    default: null,
  },
  scene3dContext: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'close',
  'focus-station',
  'hover-station',
  'select-grid-poi-category',
  'open-grid-analysis',
  'toggle-curtain',
  'update-3d-config',
  'update-3d-pitch',
  'apply-3d-preset',
  'reset-3d-config',
  'select-3d-bay',
  'set-3d-top-view',
  'close-3d-station',
  'return-3d-district',
])

const focused3DStation = computed(() => (
  props.is3dMode ? (props.scene3dContext?.focusedStation || null) : null
))

// 进入 3D 时：有聚焦站优先进「站内信息」，无聚焦站默认「3D 设计」；2D 默认「格内信息」
const activeSubTab = ref(
  props.is3dMode
    ? (props.scene3dContext?.focusedStation ? 'station3d' : (props.selectedGrid ? 'grid' : 'design3d'))
    : 'grid',
)

function openGridDetails() {
  activeSubTab.value = 'grid'
}

defineExpose({ openGridDetails })

watch(
  () => props.is3dMode,
  (in3D) => {
    if (!in3D) {
      activeSubTab.value = 'grid'
    } else if (focused3DStation.value) {
      activeSubTab.value = 'station3d'
    } else {
      activeSubTab.value = !props.selectedGrid ? 'design3d' : 'grid'
    }
  },
)

watch(
  () => focused3DStation.value?.stationId || '',
  (nextStationId) => {
    if (!props.is3dMode) return
    if (nextStationId) {
      activeSubTab.value = 'station3d'
    } else if (activeSubTab.value === 'station3d') {
      activeSubTab.value = props.activeTab === 'demand' && props.selectedGrid ? 'grid' : 'design3d'
    }
  },
)

watch(
  () => props.selectedGrid?.gridId || '',
  (nextGridId) => {
    if (nextGridId && props.activeTab === 'demand' && !focused3DStation.value) {
      activeSubTab.value = 'grid'
    }
  },
)

const showSubTabBar = computed(() => (
  props.is3dMode && (Boolean(focused3DStation.value) || props.activeTab === 'demand')
))
const isShowing3DStationTab = computed(() => (
  props.is3dMode && Boolean(focused3DStation.value) && activeSubTab.value === 'station3d'
))
const isShowing3DTab = computed(() => (
  props.is3dMode && !isShowing3DStationTab.value && (activeSubTab.value === 'design3d' || props.activeTab !== 'demand')
))
const resolved3DConfig = computed(() => merge3DConfig(props.map3dConfig))
const activeBuildingModeDesc = computed(() => (
  BUILDING_COLOR_MODES.find(item => item.id === resolved3DConfig.value.buildingColorMode)?.description || ''
))

function patch3DConfig(patch) {
  emit('update-3d-config', patch)
}

function toggleModelLayer(layerKey) {
  const current = Boolean(resolved3DConfig.value.modelLayers?.[layerKey])
  patch3DConfig({
    modelLayers: {
      [layerKey]: !current,
    },
  })
}

function toggleHighlightZone(catId) {
  const next = resolved3DConfig.value.highlightedZoneId === catId ? '' : catId
  patch3DConfig({ highlightedZoneId: next })
}

// 左边缘调宽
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

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
})

const demandIndex = computed(() => {
  const val = props.gridDetail?.demandIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const districtMean = computed(() => {
  const val = props.demandSnapshot?.districtMeanIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const diffFromMeanTone = computed(() => {
  if (demandIndex.value == null || districtMean.value == null) return 'neutral'
  const delta = demandIndex.value - districtMean.value
  if (Math.abs(delta) < 0.2) return 'neutral'
  return delta > 0 ? 'above' : 'below'
})

const diffFromMeanText = computed(() => {
  if (demandIndex.value == null || districtMean.value == null) return '正在计算全区均值对照'
  const delta = demandIndex.value - districtMean.value
  if (Math.abs(delta) < 0.2) return `与全区均值（${districtMean.value.toFixed(1)}）持平`
  return delta > 0
    ? `高于全区均值 +${delta.toFixed(1)}`
    : `低于全区均值 ${delta.toFixed(1)}`
})

const rankText = computed(() => {
  const rank = props.gridDetail?.demandRank
  const total = props.gridDetail?.totalGridCount ?? props.demandSnapshot?.totalGridCount
  if (rank != null && total) return `第 ${rank} / ${total} 格`
  return '排位计算中'
})

const relativeMetrics = computed(() => evaluateGridDistrictRelativeMetrics(props.gridDetail, props.demandSnapshot))
const demandServiceBalance = computed(() => {
  const gid = props.gridDetail?.gridId
  const cached = gid && props.demandGapSummary?.byGridId instanceof Map
    ? props.demandGapSummary.byGridId.get(gid)
    : null
  return cached || evaluateGridDemandServiceBalance(props.gridDetail, props.demandSnapshot)
})
const whyHighOpen = ref(false)
const demandDecompositionRows = computed(() => {
  const rows = Array.isArray(props.gridDetail?.demandDecomposition) ? props.gridDetail.demandDecomposition : []
  return rows
    .filter(item => Number.isFinite(item?.vehicles) && item.vehicles > 0)
    .sort((a, b) => b.vehicles - a.vehicles)
})
const nearestSubstationInfo = computed(() => {
  const lng = props.selectedGrid?.centerLng
  const lat = props.selectedGrid?.centerLat
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !props.substationsGeojson) return null
  return findNearestSubstationInfo([lng, lat], props.substationsGeojson)
})
const planningRecommendation = computed(() => {
  const bal = demandServiceBalance.value
  if (!bal?.gClass) return null
  return buildSubstationActionRecommendation({
    gClass: bal.gClass,
    shortfallTag: bal.shortfallTag || '',
    recommendedStationType: bal.recommendedStationType || 'none',
    reachableStations: bal.reachableStations || [],
    nearestSubstation: nearestSubstationInfo.value,
  })
})
const stationCount = computed(() => relativeMetrics.value.pressure.stationCount)
const stationsReady = computed(() => stationCount.value != null)
const stationList = computed(() => stationsReady.value ? props.gridDetail.stations : [])

function formatGunCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const rounded = Number(value.toFixed(1))
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1)
}

function clearStationHover() {
  emit('hover-station', null)
}

watch([() => props.selectedGrid?.gridId, () => props.is3dMode, () => props.activeTab, activeSubTab], clearStationHover)
onBeforeUnmount(clearStationHover)

const metricNames = { owners: '估算车主', pressure: '站均服务压力' }
const scaleRanges = ['<0.7×', '0.7–1.2×', '1.2–1.8×', '≥1.8×']
const tipId = useId()
const tipRef = ref(null)
const activeTip = ref('')
const pinned = ref(false)
const tipMetric = computed(() => relativeMetrics.value[activeTip.value])
let tipAnchor = null
let leaveTimer = null

function formatMetric(value, unit, digits = 1) {
  return Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—'
}

function keepTipOpen() {
  clearTimeout(leaveTimer)
}

function closeTip() {
  keepTipOpen()
  activeTip.value = ''
  pinned.value = false
  tipAnchor = null
}

function showTip(event) {
  if (pinned.value && event.type === 'mouseenter') return
  if (event.currentTarget !== tipAnchor) pinned.value = false
  keepTipOpen()
  tipAnchor = event.currentTarget
  activeTip.value = tipAnchor.dataset.tip
}

function toggleTip(event) {
  if (pinned.value && tipAnchor === event.currentTarget) return closeTip()
  showTip(event)
  pinned.value = true
}

function scheduleTipClose() {
  if (pinned.value) return
  // 给指针留出跨越触发器与浮层间隙的时间；键盘焦点仍在时保持展开。
  keepTipOpen()
  leaveTimer = setTimeout(() => {
    if (!tipAnchor?.matches(':focus, :hover') && !tipRef.value?.matches(':hover')) closeTip()
  }, 140)
}

function closeOutsideTip(event) {
  if (!tipAnchor?.contains(event.target) && !tipRef.value?.contains(event.target)) closeTip()
}

function onTipKeydown(event) {
  if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
  event.preventDefault()
  event.stopPropagation()
  closeTip()
}

function positionTip() {
  const tip = tipRef.value
  if (!tip || !tipAnchor) return
  const anchor = tipAnchor.getBoundingClientRect()
  const scroll = tipAnchor.closest('.drawer-scroll')?.getBoundingClientRect()
  if (!scroll || anchor.bottom <= scroll.top || anchor.top >= scroll.bottom) return closeTip()

  const { width, height } = tip.getBoundingClientRect()
  const gap = 8
  const rightLimit = document.documentElement.clientWidth - width - gap
  const bottomLimit = document.documentElement.clientHeight - height - gap
  // 优先放在抽屉左边，避免遮住同组其它指标；空间不足再向下或向上翻转。
  let left = scroll.left - width - gap
  let top = (anchor.top + anchor.bottom - height) / 2
  if (left < gap) {
    left = anchor.left
    top = anchor.bottom + gap <= bottomLimit ? anchor.bottom + gap : anchor.top - height - gap
  }
  tip.style.left = `${Math.max(gap, Math.min(left, rightLimit))}px`
  tip.style.top = `${Math.max(gap, Math.min(top, bottomLimit))}px`
}

watch([() => props.selectedGrid?.gridId, () => props.activeTab, isShowing3DTab], closeTip)
watch(activeTip, (key, _, onCleanup) => {
  if (!key || !tipRef.value) return
  positionTip()
  if (!tipAnchor) return
  const observer = new ResizeObserver(positionTip)
  observer.observe(tipRef.value)
  observer.observe(tipAnchor)
  window.addEventListener('resize', positionTip)
  window.addEventListener('scroll', positionTip, true)
  document.addEventListener('click', closeOutsideTip, true)
  document.addEventListener('pointerdown', closeOutsideTip, true)
  document.addEventListener('focusin', closeOutsideTip, true)
  document.addEventListener('keydown', onTipKeydown, true)
  onCleanup(() => {
    observer.disconnect()
    window.removeEventListener('resize', positionTip)
    window.removeEventListener('scroll', positionTip, true)
    document.removeEventListener('click', closeOutsideTip, true)
    document.removeEventListener('pointerdown', closeOutsideTip, true)
    document.removeEventListener('focusin', closeOutsideTip, true)
    document.removeEventListener('keydown', onTipKeydown, true)
  })
}, { flush: 'post' })
onBeforeUnmount(closeTip)

const hoveredCatId = ref('')
const activePoiCategoryId = ref('')
const canSelectGridPoi = computed(() => (
  props.activeTab === 'demand' && !props.is3dMode && activeSubTab.value === 'grid'
  && Boolean(props.selectedGrid?.gridId) && props.selectedGrid.gridId === props.gridDetail?.gridId
))

function toggleGridPoiCategory(cat) {
  if (!canSelectGridPoi.value || !(cat.poiCount > 0)) return
  activePoiCategoryId.value = activePoiCategoryId.value === cat.id ? '' : cat.id
  emit('select-grid-poi-category', activePoiCategoryId.value)
}

function resetGridPoiCategory() {
  hoveredCatId.value = ''
  activePoiCategoryId.value = ''
  emit('select-grid-poi-category', '')
}

watch([
  () => props.selectedGrid?.gridId, () => props.gridDetail?.pois,
  () => props.activeTab, () => props.is3dMode, activeSubTab,
], resetGridPoiCategory)
watch(() => props.demandCurtainOpen, (open) => {
  if (open) resetGridPoiCategory()
})
onBeforeUnmount(resetGridPoiCategory)

const totalPoiInBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  if (rows.some(row => !Number.isFinite(row.count))) return null
  return rows.reduce((sum, row) => sum + row.count, 0)
})

const categoryBreakdown = computed(() => {
  const rows = props.gridDetail?.categoryBreakdown || []
  const total = totalPoiInBreakdown.value
  return rows.map(row => {
    const poiCount = Number.isFinite(row.count) ? row.count : null
    const poiSharePct = total > 0 && poiCount != null ? (poiCount / total) * 100 : null
    return { ...row, poiCount, poiSharePct }
  })
})

const activeCategorySegments = computed(() => (
  categoryBreakdown.value.filter(cat => cat.poiCount > 0)
))

const previewCategory = computed(() => (
  categoryBreakdown.value.find(cat => cat.id === (hoveredCatId.value || activePoiCategoryId.value))
))

const periodLabel = computed(() => (
  `${DAY_TYPE_LABELS[props.dayType] || '工作日'} · ${TIME_PERIOD_LABELS[props.timePeriod] || '上午'}`
))
</script>

<template>
  <aside
    class="grid-drawer"
    :class="{ 'is-resizing': isResizing, 'is-3d-mode': props.is3dMode }"
    :style="drawerStyle"
    :aria-label="isShowing3DTab ? '3D 建筑外观设计抽屉' : '选中六边形网格需求详情抽屉'"
  >
    <div
      class="drawer-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整右侧抽屉宽度，双击恢复默认"
      title="拖动调整抽屉宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>

    <header class="drawer-head">
      <div class="drawer-identity">
        <template v-if="isShowing3DStationTab && focused3DStation">
          <div class="drawer-title-row">
            <span class="hex-chip is-3d">站内信息</span>
            <span class="dom-badge">{{ focused3DStation.totalGuns }} 枪</span>
          </div>
          <p class="drawer-sub">
            {{ props.scene3dContext?.summary?.hourLabel ? `情景 ${props.scene3dContext.summary.hourLabel}` : periodLabel }}
          </p>
        </template>
        <template v-else-if="isShowing3DTab">
          <div class="drawer-title-row">
            <span class="hex-chip is-3d">3D 设计</span>
            <span class="dom-badge">{{ props.activeTab === 'demand' ? '建筑融合' : '建筑外观' }}</span>
          </div>
          <p class="drawer-sub">
            {{ props.activeTab === 'demand' ? '建筑鲜明度表需求大小，地面扇形表功能占比' : '调节全城 3D 建筑物着色样式' }}
          </p>
        </template>
        <template v-else-if="props.selectedGrid">
          <div class="drawer-title-row">
            <span class="hex-chip">
              <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
              <span>{{ props.selectedGrid.gridId }}</span>
            </span>
            <span class="dom-badge">{{ props.gridDetail?.dominantZone?.label || '功能均衡区' }}</span>
          </div>
          <p class="drawer-sub">
            {{ periodLabel }} · {{ rankText }}
          </p>
        </template>
        <template v-else>
          <div class="drawer-title-row">
            <span class="hex-chip">格内信息</span>
          </div>
          <p class="drawer-sub">未选中六边形网格</p>
        </template>
      </div>
      <button
        type="button"
        class="drawer-close-btn"
        aria-label="关闭右侧侧边栏"
        title="关闭"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <!-- 进入 3D 界面时，在同一个侧边栏顶部提供极简 Tab 切换：3D 设计 | 站内信息（或格内信息） -->
    <div v-if="showSubTabBar" class="drawer-tab-bar" role="tablist" aria-label="右侧侧边栏切换">
      <button
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'design3d' }"
        :aria-selected="activeSubTab === 'design3d'"
        @click="activeSubTab = 'design3d'"
      >
        3D 设计
      </button>
      <button
        v-if="focused3DStation"
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'station3d' }"
        :aria-selected="activeSubTab === 'station3d'"
        @click="activeSubTab = 'station3d'"
      >
        站内信息
      </button>
      <button
        v-else
        type="button"
        role="tab"
        class="drawer-tab-btn"
        :class="{ 'is-active': activeSubTab === 'grid' }"
        :aria-selected="activeSubTab === 'grid'"
        @click="activeSubTab = 'grid'"
      >
        格内信息
        <span v-if="props.selectedGrid?.gridId" class="tab-grid-tag">{{ props.selectedGrid.gridId }}</span>
      </button>
    </div>

    <!-- Tab C：3D 单站近景「站内信息」（独立组件，避免继续撑大 DemandGridDrawer） -->
    <div v-if="isShowing3DStationTab && focused3DStation" class="drawer-scroll">
      <Station3DDetailPanel
        :station="focused3DStation"
        :bays="props.scene3dContext?.focusedAllBays || []"
        :selected-item="props.scene3dContext?.selectedItem || null"
        :cutaway-active="Boolean(props.scene3dContext?.cutawayActive)"
        :simulation-active="Boolean(props.scene3dContext?.simulationActive)"
        :has-placement="Boolean(props.scene3dContext?.hasPlacement)"
        :hour-label="props.scene3dContext?.summary?.hourLabel || ''"
        @select-bay="payload => emit('select-3d-bay', payload)"
        @set-top-view="emit('set-3d-top-view')"
        @restore-building="emit('close-3d-station')"
        @return-district="emit('return-3d-district')"
      />
    </div>

    <!-- Tab A：3D 设计面板（建筑外观 + 饼盘高亮 + 建模文件图层 + 视角光照） -->
    <div v-else-if="isShowing3DTab" class="drawer-scroll design3d-scroll">
      <!-- 1. 建筑物外观与配色 -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">建筑外观与配色</h3>
          <label class="design3d-toggle">
            <input
              type="checkbox"
              :checked="resolved3DConfig.modelLayers.buildings"
              @change="toggleModelLayer('buildings')"
            />
            <span>显示</span>
          </label>
        </div>

        <div class="design3d-seg is-2col" role="radiogroup" aria-label="建筑物配色模式">
          <button
            v-for="mode in BUILDING_COLOR_MODES"
            :key="mode.id"
            type="button"
            class="design3d-seg-btn"
            :class="{ 'is-active': resolved3DConfig.buildingColorMode === mode.id }"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            @click="patch3DConfig({ buildingColorMode: mode.id })"
          >
            {{ mode.label }}
          </button>
        </div>

        <p v-if="activeBuildingModeDesc" class="design3d-note">{{ activeBuildingModeDesc }}</p>

        <div
          v-if="resolved3DConfig.buildingColorMode === 'custom' && resolved3DConfig.modelLayers.buildings"
          class="design3d-color-row"
        >
          <div class="design3d-swatches">
            <button
              v-for="preset in BUILDING_PRESET_COLORS"
              :key="preset.id"
              type="button"
              class="design3d-swatch"
              :class="{ 'is-active': resolved3DConfig.buildingCustomColor.toLowerCase() === preset.color.toLowerCase() }"
              :style="{ backgroundColor: preset.color }"
              :title="preset.label"
              :aria-label="`建筑颜色：${preset.label}`"
              @click="patch3DConfig({ buildingCustomColor: preset.color })"
            />
          </div>
          <label class="design3d-picker" title="自定义建筑颜色">
            <input
              type="color"
              :value="resolved3DConfig.buildingCustomColor"
              @input="patch3DConfig({ buildingCustomColor: $event.target.value })"
            />
            <span>{{ resolved3DConfig.buildingCustomColor }}</span>
          </label>
        </div>

        <label class="design3d-slider">
          <span>楼高倍率</span>
          <input
            type="range"
            min="0.5"
            max="2.4"
            step="0.1"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            :value="resolved3DConfig.buildingHeightFactor"
            @input="patch3DConfig({ buildingHeightFactor: Number($event.target.value) })"
          />
          <strong>{{ Number(resolved3DConfig.buildingHeightFactor).toFixed(1) }}×</strong>
        </label>

        <label class="design3d-slider">
          <span>建筑透明</span>
          <input
            type="range"
            min="0.3"
            max="1"
            step="0.02"
            :disabled="!resolved3DConfig.modelLayers.buildings"
            :value="resolved3DConfig.buildingOpacity"
            @input="patch3DConfig({ buildingOpacity: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.buildingOpacity * 100) }}%</strong>
        </label>

        <label class="design3d-check-row">
          <input
            type="checkbox"
            :checked="resolved3DConfig.landmarkOriginalColor"
            :disabled="!resolved3DConfig.modelLayers.landmarks"
            @change="patch3DConfig({ landmarkOriginalColor: $event.target.checked })"
          />
          <span>14 座魏都区特色地标保留建模原色</span>
        </label>
      </section>

      <!-- 2. 地面功能饼盘与交互高亮 -->
      <section v-if="props.activeTab === 'demand'" class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">地面功能饼盘</h3>
          <label class="design3d-toggle">
            <input
              type="checkbox"
              :checked="resolved3DConfig.groundSectorsVisible"
              @change="patch3DConfig({ groundSectorsVisible: $event.target.checked })"
            />
            <span>显示</span>
          </label>
        </div>

        <p class="design3d-note">
          点击地图任一饼盘可高亮该格；点下方功能区色标可高亮全城对应扇形与建筑
        </p>

        <div class="design3d-zone-pills" role="group" aria-label="点击高亮对应功能区">
          <button
            v-for="cat in POI_CATEGORIES"
            :key="cat.id"
            type="button"
            class="design3d-zone-pill"
            :class="{
              'is-active': resolved3DConfig.highlightedZoneId === cat.id,
              'is-dimmed': resolved3DConfig.highlightedZoneId && resolved3DConfig.highlightedZoneId !== cat.id,
            }"
            :title="resolved3DConfig.highlightedZoneId === cat.id ? `取消高亮${cat.label}` : `在地图高亮${cat.label}功能区`"
            @click="toggleHighlightZone(cat.id)"
          >
            <span class="design3d-dot" :style="{ backgroundColor: cat.color }" />
            <span>{{ cat.label }}</span>
          </button>
          <button
            v-if="resolved3DConfig.highlightedZoneId"
            type="button"
            class="design3d-clear-pill"
            @click="patch3DConfig({ highlightedZoneId: '' })"
          >
            全部
          </button>
        </div>

        <label class="design3d-slider">
          <span>柔和度</span>
          <input
            type="range"
            min="0.14"
            max="0.58"
            step="0.02"
            :disabled="!resolved3DConfig.groundSectorsVisible"
            :value="resolved3DConfig.groundSectorsOpacity"
            @input="patch3DConfig({ groundSectorsOpacity: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.groundSectorsOpacity * 100) }}%</strong>
        </label>

        <label class="design3d-slider">
          <span>饼盘尺寸</span>
          <input
            type="range"
            min="0.6"
            max="1.4"
            step="0.05"
            :disabled="!resolved3DConfig.groundSectorsVisible"
            :value="resolved3DConfig.groundSectorsScale"
            @input="patch3DConfig({ groundSectorsScale: Number($event.target.value) })"
          />
          <strong>{{ Number(resolved3DConfig.groundSectorsScale).toFixed(2) }}×</strong>
        </label>
      </section>

      <!-- 3. 建模文件图层管理（08_魏都区3D城市建模） -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">建模文件图层</h3>
          <span class="design3d-meta-tag">08_魏都3D建模</span>
        </div>

        <div class="design3d-layer-grid">
          <button
            v-for="item in CITY3D_MODEL_LAYER_ITEMS"
            :key="item.key"
            type="button"
            class="design3d-layer-tile"
            :class="{ 'is-on': resolved3DConfig.modelLayers[item.key] }"
            :aria-pressed="resolved3DConfig.modelLayers[item.key]"
            @click="toggleModelLayer(item.key)"
          >
            <span class="layer-tile-dot" aria-hidden="true" />
            <span class="layer-tile-text">
              <strong>{{ item.label }}</strong>
              <small>{{ item.meta }}</small>
            </span>
          </button>
        </div>
      </section>

      <!-- 4. 三维视角与日照光照 -->
      <section class="design3d-card">
        <div class="design3d-head">
          <h3 class="section-title">视角与日照</h3>
          <div class="design3d-preset-row">
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'overview')">俯瞰</button>
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'street')">近景</button>
            <button type="button" class="design3d-mini-btn" @click="emit('apply-3d-preset', 'north')">正北</button>
          </div>
        </div>

        <label class="design3d-slider">
          <span>俯仰角</span>
          <input
            type="range"
            min="20"
            max="72"
            step="1"
            :value="Math.round(props.pitch3d)"
            @input="emit('update-3d-pitch', Number($event.target.value))"
          />
          <strong>{{ Math.round(props.pitch3d) }}°</strong>
        </label>

        <label class="design3d-slider">
          <span>日照角度</span>
          <input
            type="range"
            min="0"
            max="360"
            step="5"
            :value="Math.round(resolved3DConfig.sunAzimuth)"
            @input="patch3DConfig({ sunAzimuth: Number($event.target.value) })"
          />
          <strong>{{ Math.round(resolved3DConfig.sunAzimuth) }}°</strong>
        </label>
      </section>

      <div class="design3d-footer">
        <button type="button" class="design3d-reset-btn" @click="emit('reset-3d-config')">
          恢复默认 3D 设置
        </button>
      </div>
    </div>

    <!-- Tab B：原有格内信息详情 -->
    <div v-else-if="!props.selectedGrid" class="drawer-scroll drawer-empty-state">
      <p>点击地图上的六边形或需求柱，即可查看该网格的详细需求与功能构成。</p>
    </div>

    <div v-else class="drawer-scroll">
      <div
        v-if="Number.isFinite(props.selectedGrid.centerLng) && Number.isFinite(props.selectedGrid.centerLat)"
        class="grid-analysis-links"
        role="group"
        aria-label="沿用此需求网格的位置"
      >
        <button type="button" @click="emit('open-grid-analysis', 'monitoring')">查看本格服务</button>
        <button type="button" @click="emit('open-grid-analysis', 'sites')">以此格为中心选址</button>
      </div>

      <!-- 1. 时段充电需求主卡（主读数 = 6 小时时段真实充电车辆；小时均值与快慢充拆分 Hover 浮层按需展示） -->
      <section
        class="demand-hero is-hoverable"
        data-tip="hero"
        tabindex="0"
        :aria-describedby="activeTip === 'hero' ? tipId : undefined"
        @mouseenter="showTip"
        @mouseleave="scheduleTipClose"
        @focus="showTip"
        @blur="scheduleTipClose"
        @click="toggleTip"
      >
        <div class="hero-top">
          <span class="hero-caption">
            <svg class="mini-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 10.6V6.8M5.4 10.6V3.4M8.6 10.6V5.2M11.8 10.6V2.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>时段充电需求（6h）</span>
            <span class="tip-cue" aria-hidden="true">i</span>
          </span>
          <span class="rank-pill">{{ rankText }}</span>
        </div>

        <div class="hero-main">
          <strong class="hero-score">
            {{ demandServiceBalance.demandVehicles != null ? demandServiceBalance.demandVehicles.toFixed(1) : '—' }}
            <small>辆 / 6h</small>
          </strong>
          <span class="hero-diff" :class="`is-${diffFromMeanTone}`">
            热力分 {{ demandIndex != null ? demandIndex.toFixed(1) : '—' }}/100 · {{ diffFromMeanText }}
          </span>
        </div>

        <div class="hero-bar" aria-hidden="true">
          <span class="hero-bar-fill" :style="{ width: `${Math.min(100, Math.max(0, demandIndex || 0))}%` }"></span>
          <span
            v-if="districtMean != null"
            class="hero-mean-mark"
            :style="{ left: `${Math.min(100, Math.max(0, districtMean))}%` }"
            :title="`全区热力均值 ${districtMean.toFixed(1)}`"
          ></span>
        </div>
      </section>

      <!-- 1.5 规划诊断卡（优先 10 分钟双通道 E2SFCA，非基准边长或无矩阵时诚实降级格内供需快照） -->
      <section class="drawer-section balance-section" :class="{ 'is-curtain-focus': props.demandCurtainOpen }" aria-label="网格规划诊断卡">
        <div class="section-head">
          <h3 class="section-title" :title="demandServiceBalance.scopeLabel">
            {{ demandServiceBalance.scope === 'e2sfca_10min' ? '规划诊断 · 10分路网' : '供需对照 · 格内快照' }}
          </h3>
          <div class="balance-head-actions">
            <span class="balance-tag" :class="`is-${demandServiceBalance.tone}`">
              {{ demandServiceBalance.tagLabel }}
            </span>
            <span
              v-if="demandServiceBalance.shortfallTag || (demandServiceBalance.status === 'balanced' && demandServiceBalance.structuralGapLabel)"
              class="balance-sub-tag"
              :title="`结构短板：${demandServiceBalance.shortfallTag || demandServiceBalance.structuralGapLabel}`"
            >
              {{ demandServiceBalance.shortfallTag || demandServiceBalance.structuralGapLabel }}
            </span>
            <button
              v-if="props.activeTab === 'demand'"
              type="button"
              class="balance-curtain-btn"
              :class="{ 'is-active': props.demandCurtainOpen }"
              :disabled="props.is3dMode"
              :title="props.is3dMode ? '3D 模式暂不支持 2D 泰森卷帘，请先切回 2D' : (props.demandCurtainOpen ? '退出 S07 泰森卷帘对照' : '开启 S07 10 分钟泰森卷帘对照')"
              @click="emit('toggle-curtain')"
            >
              {{ props.demandCurtainOpen ? '退卷帘' : '卷帘' }}
            </button>
          </div>
        </div>

        <div class="diag-scope-strip">
          <span class="diag-scope-pill" :class="demandServiceBalance.scope === 'e2sfca_10min' ? 'is-network' : 'is-fallback'">
            {{ demandServiceBalance.scope === 'e2sfca_10min' ? '10 分钟双通道 E2SFCA' : (demandServiceBalance.scopeLabel || '格内供需快照') }}
          </span>
          <span v-if="demandServiceBalance.scope === 'e2sfca_10min' && demandServiceBalance.reachableStationCount != null" class="diag-reach-text">
            10分可达 {{ demandServiceBalance.reachableStationCount }} 站
            <template v-if="demandServiceBalance.satisfaction != null"> · 保障 {{ Math.round(demandServiceBalance.satisfaction * 100) }}%</template>
            <template v-if="demandServiceBalance.gapVehicles != null"> · 缺口 {{ demandServiceBalance.gapVehicles.toFixed(1) }} 辆</template>
          </span>
        </div>

        <div
          class="balance-box is-hoverable"
          data-tip="balance"
          tabindex="0"
          :aria-describedby="activeTip === 'balance' ? tipId : undefined"
          @mouseenter="showTip"
          @mouseleave="scheduleTipClose"
          @focus="showTip"
          @blur="scheduleTipClose"
          @click="toggleTip"
        >
          <div class="balance-labels">
            <span class="is-demand">需求（辆/6h）</span>
            <span class="is-supply">{{ demandServiceBalance.useCapacityBar ? '格内能力（辆/6h）' : '格内有效枪数' }}</span>
          </div>
          <div class="balance-track" aria-hidden="true">
            <div class="balance-half is-left">
              <span
                class="balance-fill is-demand"
                :style="{ width: `${demandServiceBalance.demandPct ?? 0}%` }"
              ></span>
            </div>
            <span class="balance-mid"></span>
            <div class="balance-half is-right">
              <template v-if="demandServiceBalance.dcSupplyPct != null && demandServiceBalance.acSupplyPct != null">
                <span
                  v-if="demandServiceBalance.dcSupplyPct > 0"
                  class="balance-fill is-supply-dc"
                  :style="{ width: `${demandServiceBalance.dcSupplyPct}%` }"
                ></span>
                <span
                  v-if="demandServiceBalance.acSupplyPct > 0"
                  class="balance-fill is-supply-ac"
                  :style="{ width: `${demandServiceBalance.acSupplyPct}%` }"
                ></span>
              </template>
              <span
                v-else
                class="balance-fill is-supply"
                :class="{ 'is-missing': demandServiceBalance.supplyPct == null }"
                :style="{ width: `${demandServiceBalance.supplyPct ?? 0}%` }"
              ></span>
            </div>
          </div>
          <div class="balance-nums">
            <span>
              <strong>{{ demandServiceBalance.demandVehicles != null ? `${demandServiceBalance.demandVehicles.toFixed(1)} 辆` : '—' }}</strong>
              <template v-if="demandServiceBalance.meanDemand != null"> · 全区均 {{ demandServiceBalance.meanDemand.toFixed(1) }}</template>
            </span>
            <span>
              <strong v-if="demandServiceBalance.capacityVehicles != null">
                {{ demandServiceBalance.capacityVehicles.toFixed(1) }} 辆/6h
              </strong>
              <strong v-else-if="demandServiceBalance.guns != null">{{ formatGunCount(demandServiceBalance.guns) }} 枪</strong>
              <strong v-else>枪数缺失</strong>
            </span>
          </div>
          <div class="balance-legend" aria-label="供需条图例">
            <span class="balance-legend-item">
              <i class="balance-sw is-demand" aria-hidden="true"></i>
              <span>需求</span>
            </span>
            <span
              class="balance-legend-item"
              :class="{ 'is-warn': demandServiceBalance.dc.status === 'shortage' || demandServiceBalance.dc.status === 'blind' }"
            >
              <i class="balance-sw is-dc" aria-hidden="true"></i>
              <span>快充 DC</span>
              <strong v-if="demandServiceBalance.dc.capacityVehicles != null">{{ demandServiceBalance.dc.capacityVehicles.toFixed(1) }}</strong>
              <strong v-else-if="demandServiceBalance.dc.guns != null">{{ formatGunCount(demandServiceBalance.dc.guns) }}枪</strong>
            </span>
            <span
              class="balance-legend-item"
              :class="{ 'is-warn': demandServiceBalance.ac.status === 'shortage' || demandServiceBalance.ac.status === 'blind' }"
            >
              <i class="balance-sw is-ac" aria-hidden="true"></i>
              <span>慢充 AC</span>
              <strong v-if="demandServiceBalance.ac.capacityVehicles != null">{{ demandServiceBalance.ac.capacityVehicles.toFixed(1) }}</strong>
              <strong v-else-if="demandServiceBalance.ac.guns != null">{{ formatGunCount(demandServiceBalance.ac.guns) }}枪</strong>
            </span>
          </div>
        </div>

        <div class="balance-verdict-row">
          <span class="balance-verdict-text">{{ demandServiceBalance.verdict }}</span>
          <button
            type="button"
            class="balance-siting-btn"
            :class="{ 'is-primary': demandServiceBalance.suggestSiting }"
            @click="emit('open-grid-analysis', {
              tab: 'sites',
              focusGridId: props.selectedGrid?.gridId || '',
              recommendedChannel: demandServiceBalance.recommendedStationType || '',
              dayType: props.dayType,
              timePeriod: props.timePeriod,
            })"
          >
            {{ demandServiceBalance.suggestSiting ? '去此格选址' : '查看选址' }}
          </button>
        </div>

        <div v-if="planningRecommendation || nearestSubstationInfo" class="diag-action-note">
          <strong v-if="planningRecommendation" class="diag-action-label">{{ planningRecommendation.label }}</strong>
          <span v-if="planningRecommendation">{{ planningRecommendation.detail }}</span>
          <span v-else-if="nearestSubstationInfo">最近变电站：{{ nearestSubstationInfo.name }}（直线约 {{ nearestSubstationInfo.distKm }} km）</span>
        </div>

        <div v-if="demandDecompositionRows.length" class="diag-why-box">
          <button
            type="button"
            class="diag-why-toggle"
            :aria-expanded="whyHighOpen"
            @click="whyHighOpen = !whyHighOpen"
          >
            <span>为什么高 · 五类功能贡献拆解</span>
            <span>{{ whyHighOpen ? '收起' : '展开' }}</span>
          </button>
          <ul v-if="whyHighOpen" class="diag-why-list">
            <li v-for="row in demandDecompositionRows" :key="row.id" class="diag-why-row">
              <span class="diag-why-name">
                <i :style="{ backgroundColor: row.color }"></i>
                <span>{{ row.label }}</span>
              </span>
              <strong>{{ row.vehicles.toFixed(1) }} 辆 ({{ row.sharePercent.toFixed(0) }}%)</strong>
            </li>
          </ul>
        </div>
      </section>

      <!-- 2. 2×2 符号化核心指标 -->
      <section class="drawer-section">
        <button
          type="button" class="scale-legend" data-tip="legend"
          :aria-describedby="activeTip === 'legend' ? tipId : undefined"
          :aria-pressed="pinned && activeTip === 'legend'"
          @mouseenter="showTip" @mouseleave="scheduleTipClose"
          @focus="showTip" @blur="scheduleTipClose" @click="toggleTip"
        >
          <strong>相对全区</strong>
          <span>低</span>
          <span class="energy-bars" aria-hidden="true">
            <i v-for="n in 4" :key="n" :class="`s${n} lv-${n}`"></i>
          </span>
          <span>高</span> · <i class="legend-dash" aria-hidden="true"></i> 无站
        </button>
        <div class="grid-metrics">
          <template v-for="(metric, key) in relativeMetrics" :key="key">
            <button
              type="button" class="metric-item" :data-tip="key"
              :aria-label="`${metricNames[key]}，${metric.label}，点击固定明细`"
              :aria-describedby="activeTip === key ? tipId : undefined"
              :aria-pressed="pinned && activeTip === key"
              @mouseenter="showTip" @mouseleave="scheduleTipClose"
              @focus="showTip" @blur="scheduleTipClose" @click="toggleTip"
            >
              <span class="metric-sym" aria-hidden="true">
                <svg v-if="key === 'owners'" viewBox="0 0 16 16" fill="none">
                  <circle cx="8" cy="5.5" r="2.6" stroke="currentColor" stroke-width="1.3" />
                  <path d="M3 13a5 5 0 0 1 10 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                </svg>
                <svg v-else viewBox="0 0 16 16" fill="none">
                  <path d="M2.6 11a5.8 5.8 0 1 1 10.8 0M8 10.6 10.8 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
                </svg>
              </span>
              <span class="metric-content">
                <span>{{ metricNames[key] }}</span>
                <span v-if="metric.level" class="metric-val-row">
                  <span class="energy-bars" :class="`lv-${metric.level}`" aria-hidden="true">
                    <i v-for="n in 4" :key="n" :class="[`s${n}`, { 'is-on': n <= metric.level }]"></i>
                    <i class="tier-dot"></i>
                  </span>
                  <strong class="metric-direct-num">
                    {{ key === 'owners' ? formatMetric(metric.value, '辆') : formatMetric(metric.value, '辆/站') }}
                  </strong>
                </span>
                <span v-else-if="metric.status === 'zero_station'" class="zero-station-symbol">无站空白</span>
                <strong v-else>—</strong>
              </span>
            </button>
            <div class="metric-item">
              <span class="metric-sym" aria-hidden="true">
                <svg v-if="key === 'owners'" viewBox="0 0 16 16" fill="none">
                  <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                </svg>
                <svg v-else viewBox="0 0 16 16" fill="none">
                  <path d="M8 2a4.3 4.3 0 0 0-4.3 4.3c0 3 4.3 7.5 4.3 7.5s4.3-4.5 4.3-7.5A4.3 4.3 0 0 0 8 2Z" stroke="currentColor" stroke-width="1.3" />
                  <circle cx="8" cy="6.3" r="1.4" stroke="currentColor" stroke-width="1.2" />
                </svg>
              </span>
              <div v-if="key === 'owners'" class="metric-content">
                <span>格内充电站</span>
                <strong>{{ stationCount != null ? `${stationCount} 处` : '—' }}</strong>
              </div>
              <div v-else class="metric-content">
                <span>活跃 POI</span>
                <strong>{{ props.gridDetail?.poiCount != null ? `${props.gridDetail.poiCount} 处` : '—' }}</strong>
              </div>
            </div>
          </template>
        </div>

        <Teleport to="body">
          <div
            v-if="activeTip" :id="tipId" ref="tipRef" class="metric-tip" role="tooltip"
            @mouseenter="keepTipOpen" @mouseleave="scheduleTipClose"
          >
            <template v-if="tipMetric">
              <div class="tip-head">
                <strong>{{ metricNames[activeTip] }} · 相对全区</strong>
                <b :class="`lv-${tipMetric.level ?? tipMetric.status}`">{{ tipMetric.label }}</b>
              </div>
              <template v-if="activeTip === 'owners'">
                <div>本格估算车主<strong>{{ formatMetric(tipMetric.value, ' 辆') }}</strong></div>
                <div>全区网格均值<strong>{{ formatMetric(tipMetric.districtMeanOwners, ' 辆') }}</strong></div>
                <div>占全区比重<strong>{{ formatMetric(tipMetric.sharePct, '%', 2) }}</strong></div>
                <div v-if="tipMetric.rank">车主规模排名<strong>第 {{ tipMetric.rank }} / {{ tipMetric.validGridCount }} 格</strong></div>
              </template>
              <template v-else>
                <div>本格站均压力<strong>{{ formatMetric(tipMetric.value, ' 辆/站') }}</strong></div>
                <div>全区有站格均值<strong>{{ formatMetric(tipMetric.districtMeanPressure, ' 辆/站') }}</strong></div>
                <p v-if="tipMetric.status === 'zero_station'">
                  本格估算车主 {{ formatMetric(relativeMetrics.owners.value, ' 辆') }}，无登记站点，不按零压力计算。
                </p>
                <p v-else-if="tipMetric.value != null">格内 {{ stationCount }} 座充电站共同承接，基准取全区 {{ tipMetric.stationedGridCount }} 个有站有效格。</p>
              </template>
              <div v-if="tipMetric.ratio != null">相对均值<strong>{{ formatMetric(tipMetric.ratio, '×', 2) }}</strong></div>
            </template>
            <template v-else-if="activeTip === 'hero'">
              <div class="tip-head">
                <strong>时段充电需求明细（6h）</strong>
                <b>{{ rankText }}</b>
              </div>
              <div>小时均值<strong>{{ formatMetric(demandServiceBalance.hourlyMeanVehicles, ' 辆/时') }}</strong></div>
              <div v-if="demandServiceBalance.dc.demandVehicles != null">
                直流快充 DC 需求<strong>~{{ demandServiceBalance.dc.demandVehicles.toFixed(1) }} 辆</strong>
              </div>
              <div v-if="demandServiceBalance.ac.demandVehicles != null">
                交流慢充 AC 需求<strong>~{{ demandServiceBalance.ac.demandVehicles.toFixed(1) }} 辆</strong>
              </div>
              <p>等于底栏 24h 曲线该时段 6 小时之和；热力分按全区八情景峰值归一化为 0–100。</p>
            </template>
            <template v-else-if="activeTip === 'balance'">
              <div class="tip-head">
                <strong>本地供需能力明细（6h）</strong>
                <b>
                  {{ demandServiceBalance.tagLabel }}<template v-if="demandServiceBalance.status === 'balanced' && demandServiceBalance.structuralGapLabel"> · {{ demandServiceBalance.structuralGapLabel }}</template>
                </b>
              </div>
              <div v-if="demandServiceBalance.capacityLoadPct != null">
                本地总负荷率（≥85% 判偏紧）
                <strong>{{ demandServiceBalance.capacityLoadPct }}%</strong>
              </div>
              <div>
                直流快充 DC
                <strong>
                  需 {{ demandServiceBalance.dc.demandVehicles != null ? demandServiceBalance.dc.demandVehicles.toFixed(1) : '—' }}
                  / 能 {{ demandServiceBalance.dc.capacityVehicles != null ? `${demandServiceBalance.dc.capacityVehicles.toFixed(1)} 辆` : (demandServiceBalance.dc.guns != null ? `${formatGunCount(demandServiceBalance.dc.guns)} 枪` : '—') }}
                </strong>
              </div>
              <div v-if="demandServiceBalance.dc.guns != null">
                快充配置（{{ demandServiceBalance.dc.label }}）
                <strong>{{ formatGunCount(demandServiceBalance.dc.guns) }} 枪<template v-if="demandServiceBalance.dc.powerKw"> · {{ demandServiceBalance.dc.powerKw }} kW</template></strong>
              </div>
              <div>
                交流慢充 AC
                <strong>
                  需 {{ demandServiceBalance.ac.demandVehicles != null ? demandServiceBalance.ac.demandVehicles.toFixed(1) : '—' }}
                  / 能 {{ demandServiceBalance.ac.capacityVehicles != null ? `${demandServiceBalance.ac.capacityVehicles.toFixed(1)} 辆` : (demandServiceBalance.ac.guns != null ? `${formatGunCount(demandServiceBalance.ac.guns)} 枪` : '—') }}
                </strong>
              </div>
              <div v-if="demandServiceBalance.ac.guns != null">
                慢充配置（{{ demandServiceBalance.ac.label }}）
                <strong>{{ formatGunCount(demandServiceBalance.ac.guns) }} 枪<template v-if="demandServiceBalance.ac.powerKw"> · {{ demandServiceBalance.ac.powerKw }} kW</template></strong>
              </div>
              <div v-if="demandServiceBalance.guns != null">
                格内有效枪数 / 装机
                <strong>{{ formatGunCount(demandServiceBalance.guns) }} 枪<template v-if="demandServiceBalance.installedPowerKw != null"> · {{ demandServiceBalance.installedPowerKw }} kW</template></strong>
              </div>
              <p>{{ demandServiceBalance.scopeLabel }}</p>
            </template>
            <template v-else>
              <strong>本格值 ÷ 全区均值</strong>
              <p>估算车主对比全区有效格，站均压力只对比有站有效格。虚线表示无站，横线表示暂无可比数据。</p>
            </template>
            <footer v-if="tipMetric || activeTip === 'legend'">
              <span v-for="(range, i) in scaleRanges" :key="range" :class="`lv-${i + 1}`">
                <b>{{ i + 1 }}格</b> {{ range }}
              </span>
            </footer>
          </div>
        </Teleport>
      </section>

      <!-- 3. 格内充电站清单（支持一键十字准星定位） -->
      <section class="drawer-section">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7.8 1.6 3.6 7.5h3.1l-.5 4.9 4.2-5.9H7.3l.5-4.9Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>格内充电站</span>
          </h3>
          <span class="section-meta">{{ stationsReady ? `共 ${stationList.length} 处` : '数据加载中' }}</span>
        </div>

        <div v-if="!stationsReady" class="empty-note">
          正在读取格内充电站登记信息…
        </div>
        <div v-else-if="stationList.length === 0" class="empty-note">
          当前六边形内暂无已登记充电站（需求供给空白格）。
        </div>
        <ul v-else class="station-list" role="list">
          <li
            v-for="st in stationList"
            :key="st.id || st.name"
            class="station-row"
            @mouseenter="emit('hover-station', st)"
            @mouseleave="clearStationHover"
            @focusin="emit('hover-station', st)"
            @focusout="clearStationHover"
          >
            <div class="st-info">
              <strong class="st-name" :title="st.name">{{ st.name }}</strong>
              <span class="st-sub">
                {{ st.installedPowerKw != null ? `${Math.round(st.installedPowerKw)} kW` : '功率待补' }}
                · {{ st.gunCount != null ? `${st.gunCount} 枪` : (((st.dcGuns ?? 0) + (st.acGuns ?? 0)) > 0 ? `${(st.dcGuns ?? 0) + (st.acGuns ?? 0)} 枪` : (st.chargeType || '充电站')) }}
              </span>
            </div>
            <button
              type="button"
              class="locate-btn"
              title="在地图中定位该充电站"
              :aria-label="`定位${st.name || '该充电站'}`"
              @click="emit('focus-station', st)"
            >
              <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="4.5" stroke="currentColor" stroke-width="1.3" />
                <circle cx="8" cy="8" r="1.4" fill="currentColor" />
                <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </button>
          </li>
        </ul>
      </section>

      <!-- 4. 五类功能构成：100% 胶囊分段占比条 + 交互式标签矩阵（开启 2D 泰森卷帘时隐藏并清空 POI 高亮） -->
      <section v-if="categoryBreakdown.length > 0 && !props.demandCurtainOpen" class="drawer-section" :class="{ 'has-grid-pois': activePoiCategoryId }">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
            </svg>
            <span>五类功能构成</span>
          </h3>
          <span class="section-meta">
            <template v-if="previewCategory">
              {{ previewCategory.label }} · {{ previewCategory.poiCount }} 处
              <template v-if="previewCategory.poiSharePct != null">（{{ previewCategory.poiSharePct.toFixed(0) }}%）</template>
            </template>
            <template v-else-if="totalPoiInBreakdown == null">POI 数据未就绪</template>
            <template v-else>
              {{ totalPoiInBreakdown > 0 ? `共 ${totalPoiInBreakdown} 处 POI` : '暂无 POI' }}
            </template>
          </span>
        </div>

        <div
          v-if="activeCategorySegments.length > 0"
          class="mix-stack-bar"
          role="group"
          aria-label="按功能占比切换格内 POI"
        >
          <button
            v-for="seg in activeCategorySegments"
            :key="seg.id"
            type="button"
            class="mix-stack-seg"
            :class="{ 'is-hovered': hoveredCatId === seg.id }"
            :style="{ flexGrow: seg.poiCount, backgroundColor: seg.color }"
            :disabled="!canSelectGridPoi"
            :aria-pressed="activePoiCategoryId === seg.id"
            :aria-label="`${seg.label}：${seg.poiCount} 处 POI`"
            :title="`${seg.label}：${seg.poiCount} 处（${formatMetric(seg.poiSharePct, '%')}）`"
            @click="toggleGridPoiCategory(seg)"
            @mouseenter="hoveredCatId = seg.id"
            @mouseleave="hoveredCatId = ''"
          ></button>
        </div>
        <div v-else class="mix-stack-empty" aria-hidden="true"></div>

        <div class="mix-chip-grid" role="group" aria-label="按功能类别切换格内 POI">
          <button
            v-for="cat in categoryBreakdown"
            :key="cat.id"
            type="button"
            class="mix-chip"
            :class="{ 'is-hovered': hoveredCatId === cat.id }"
            :style="{ '--poi-color': cat.color }"
            :disabled="cat.poiCount === 0 || cat.poiCount == null || !canSelectGridPoi"
            :aria-pressed="activePoiCategoryId === cat.id"
            @click="toggleGridPoiCategory(cat)"
            @mouseenter="hoveredCatId = cat.poiCount > 0 ? cat.id : ''"
            @mouseleave="hoveredCatId = ''"
          >
            <span class="mix-chip-swatch"></span>
            <span class="mix-chip-name">{{ cat.label }}</span>
            <strong class="mix-chip-val">{{ cat.poiCount ?? '—' }}</strong>
            <span v-if="cat.poiCount > 0 && cat.poiSharePct != null" class="mix-chip-pct">{{ Math.round(cat.poiSharePct) }}%</span>
          </button>
        </div>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.grid-analysis-links {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.grid-analysis-links button {
  min-height: 30px;
  padding: 4px 6px;
  color: var(--accent, #2563eb);
  border: 1px solid var(--felt-border, rgba(37, 99, 235, 0.2));
  border-radius: 7px;
  background: var(--felt-surface, #eff6ff);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.grid-analysis-links button:hover {
  background: rgba(37, 99, 235, 0.14);
}
.balance-section.is-curtain-focus {
  border-color: rgba(109, 40, 217, 0.34);
  box-shadow: 0 0 0 2px rgba(109, 40, 217, 0.1);
  transition: border-color 200ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.metric-val-row {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.metric-direct-num {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
}

.grid-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  height: auto;
  max-height: calc(100% - 226px);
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

.grid-drawer.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

/* 3D 模式下底部预留给右下角 2D 参考小地图（142px）与工具栏（58px），确保三层右对齐零重叠 */
.grid-drawer.is-3d-mode {
  max-height: calc(100% - 274px);
}

.drawer-width-handle {
  position: absolute;
  top: 24px;
  left: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
}

.drawer-width-handle:hover {
  background: rgba(37, 99, 235, 0.2);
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
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 7px;
}

.hex-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7.5px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.06);
  border: 1px solid rgba(24, 24, 27, 0.08);
  color: var(--text-primary, #18181b);
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.hex-chip svg {
  width: 12px;
  height: 12px;
}

.dom-badge {
  padding: 2px 7px;
  border-radius: 5px;
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  border: 1px solid rgba(15, 23, 42, 0.07);
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
}

.drawer-sub {
  margin: 0;
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font-size: 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.drawer-close-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #111827;
}

.drawer-scroll {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 13px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.demand-hero {
  padding: 5px 6px 6px;
  margin: -3px -6px 0;
  border-radius: 9px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transition: background-color 140ms ease;
}

.is-hoverable {
  cursor: help;
}

.demand-hero.is-hoverable:hover,
.demand-hero.is-hoverable:focus-visible {
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  outline: none;
}

.demand-hero.is-hoverable:focus-visible,
.balance-box.is-hoverable:focus-visible {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #2563eb) 45%, transparent);
}

.tip-cue {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--text-muted, #71717a) 45%, transparent);
  font-size: 9px;
  font-weight: 700;
  font-style: normal;
  line-height: 1;
  color: var(--text-muted, #71717a);
}

.hero-top,
.hero-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.hero-caption {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
}

.mini-sym {
  width: 11px;
  height: 11px;
  color: var(--text-muted, #71717a);
}

.rank-pill {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(24, 24, 27, 0.055);
  color: var(--text-secondary, #52525b);
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.hero-score {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.03em;
  color: var(--text-primary, #18181b);
  font-variant-numeric: tabular-nums;
  line-height: 1.05;
}

.hero-score small {
  margin-left: 2px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #71717a);
}

.hero-diff {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #52525b);
  font-variant-numeric: tabular-nums;
}

.hero-diff.is-above {
  color: var(--accent, #2563eb);
}

.hero-bar {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.085);
}

.hero-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent, #2563eb);
  transition: width 0.22s ease;
}

.hero-mean-mark {
  position: absolute;
  top: -2.5px;
  width: 1.5px;
  height: 9px;
  border-radius: 1px;
  background: rgba(24, 24, 27, 0.42);
}

.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--felt-border-subtle, rgba(24, 24, 27, 0.065));
}

.balance-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.balance-tag {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  background: rgba(100, 116, 139, 0.14);
  color: var(--text-secondary, #475569);
}
.balance-tag.is-red { background: color-mix(in srgb, var(--tier-red) 16%, transparent); color: var(--tier-red); }
.balance-tag.is-orange { background: color-mix(in srgb, #ea580c 16%, transparent); color: #c2410c; }
.balance-tag.is-amber { background: color-mix(in srgb, var(--tier-amber) 18%, transparent); color: #b45309; }
.balance-tag.is-green { background: color-mix(in srgb, var(--tier-green) 16%, transparent); color: var(--tier-green); }

.balance-sub-tag {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  background: color-mix(in srgb, var(--tier-amber, #d97706) 16%, transparent);
  color: #b45309;
}

.balance-curtain-btn {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(109, 40, 217, 0.28);
  background: rgba(109, 40, 217, 0.08);
  color: #6d28d9;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 160ms ease, color 160ms ease;
}
.balance-curtain-btn:hover:not(:disabled) { background: rgba(109, 40, 217, 0.16); }
.balance-curtain-btn.is-active {
  background: #6d28d9;
  border-color: #6d28d9;
  color: #ffffff;
}
.balance-curtain-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

[data-theme="dark"] .balance-tag.is-orange { color: #fb923c; }
[data-theme="dark"] .balance-tag.is-amber,
[data-theme="dark"] .balance-sub-tag { color: #fbbf24; }
[data-theme="dark"] .balance-curtain-btn {
  border-color: rgba(167, 139, 250, 0.36);
  background: rgba(167, 139, 250, 0.14);
  color: #ddd6fe;
}
[data-theme="dark"] .balance-curtain-btn.is-active {
  background: #7c3aed;
  border-color: #a78bfa;
  color: #ffffff;
}

.balance-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  transition: border-color 140ms ease;
}

.balance-box.is-hoverable:hover {
  border-color: color-mix(in srgb, var(--accent, #2563eb) 45%, transparent);
}

.balance-labels {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 600;
}
.balance-labels .is-demand { color: #c2410c; }
.balance-labels .is-supply { color: #0369a1; }
[data-theme="dark"] .balance-labels .is-demand { color: #fb923c; }
[data-theme="dark"] .balance-labels .is-supply { color: #38bdf8; }

.balance-track {
  display: grid;
  grid-template-columns: 1fr 2px 1fr;
  align-items: center;
  height: 14px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--tier-track);
}

.balance-half {
  display: flex;
  height: 100%;
}
.balance-half.is-left { justify-content: flex-end; }
.balance-half.is-right { justify-content: flex-start; }

.balance-fill {
  display: block;
  height: 100%;
  transition: width 180ms ease;
}
.balance-fill.is-demand {
  background: #ea580c;
  border-radius: 999px 0 0 999px;
}
.balance-fill.is-supply {
  background: #0284c7;
  border-radius: 0 999px 999px 0;
}
.balance-fill.is-supply-dc {
  background: #2563eb;
}
.balance-fill.is-supply-ac {
  background: #14b8a6;
}
.balance-fill.is-supply-ac:not(:first-child) {
  box-shadow: inset 1px 0 0 rgba(255, 255, 255, 0.72);
}
.balance-half.is-right > .balance-fill:last-child {
  border-radius: 0 999px 999px 0;
}
.balance-fill.is-supply.is-missing {
  background: var(--tier-amber);
}
.balance-mid {
  display: block;
  height: 100%;
  background: var(--text-primary, #0f172a);
  opacity: 0.7;
}

.balance-nums {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}
.balance-nums strong {
  font-size: 12px;
  color: var(--text-primary, #0f172a);
}

.balance-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 5px;
  border-top: 1px dashed var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
  font-size: 10px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.balance-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.balance-legend-item strong {
  font-weight: 700;
  color: var(--text-primary, #18181b);
}

.balance-legend-item.is-warn strong {
  color: var(--tier-red, #dc2626);
}

.balance-sw {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex-shrink: 0;
}

.balance-sw.is-demand { background: #ea580c; }
.balance-sw.is-dc { background: #2563eb; }
.balance-sw.is-ac { background: #14b8a6; }

[data-theme="dark"] .balance-fill.is-supply-dc,
[data-theme="dark"] .balance-sw.is-dc { background: #3b82f6; }
[data-theme="dark"] .balance-fill.is-supply-ac,
[data-theme="dark"] .balance-sw.is-ac { background: #2dd4bf; }

.balance-verdict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.08));
  background: color-mix(in srgb, var(--text-muted, #64748b) 8%, transparent);
}
.balance-verdict-text {
  font-size: 10.5px;
  line-height: 1.35;
  color: var(--text-secondary, #475569);
}

.balance-siting-btn {
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(239, 246, 255, 0.9);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.balance-siting-btn:hover { background: #dbeafe; }
.balance-siting-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
.balance-siting-btn.is-primary:hover { opacity: 0.92; }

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
  color: var(--text-primary, #18181b);
}

.sec-sym {
  width: 12.5px;
  height: 12.5px;
  color: var(--text-muted, #71717a);
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.grid-drawer,
.metric-tip {
  --tier-green: #059669;
  --tier-blue: #2563eb;
  --tier-amber: #d97706;
  --tier-red: #dc2626;
  --tier-track: color-mix(in srgb, var(--text-muted, #64748b) 25%, transparent);
}

[data-theme="dark"] .grid-drawer,
[data-theme="dark"] .metric-tip {
  --tier-green: #34d399;
  --tier-blue: #60a5fa;
  --tier-amber: #fbbf24;
  --tier-red: #f87171;
}

.lv-1 { --tier: var(--tier-green); }
.lv-2 { --tier: var(--tier-blue); }
.lv-3, .lv-zero_station { --tier: var(--tier-amber); }
.lv-4 { --tier: var(--tier-red); }

.scale-legend {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 22px;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font: inherit;
  color: var(--text-secondary, #52525b);
  font-size: 10.5px;
  white-space: nowrap;
  cursor: help;
}

.scale-legend strong { margin-right: auto; }
.scale-legend:hover, .scale-legend:focus-within, .scale-legend[aria-pressed="true"] {
  background: var(--felt-card, #f8fafc);
}

.legend-dash {
  width: 12px;
  height: 8px;
  border: 1px dashed var(--tier-amber);
  border-radius: 2px;
}

.grid-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px;
  font: inherit;
  text-align: left;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.08));
  border-radius: 10px;
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
}

button.metric-item { cursor: pointer; }
button.metric-item:hover,
button.metric-item[aria-pressed="true"] { border-color: var(--accent, #2563eb); }
button.metric-item:focus-visible,
.scale-legend:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 1px;
}

.metric-sym {
  width: 15px;
  height: 15px;
  margin-top: 2px;
  flex-shrink: 0;
  color: var(--text-muted, #71717a);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 14px;
  height: 14px;
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  font-size: 11px;
  line-height: 1.3;
  color: var(--text-secondary, #52525b);
}

.metric-content strong {
  font-size: 13px;
  color: var(--text-primary, #18181b);
  font-variant-numeric: tabular-nums;
}

.energy-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 3px;
  height: 15px;
}

.energy-bars i {
  width: 5px;
  border-radius: 2px;
  background: var(--tier-track);
}

.energy-bars .s1 { height: 40%; }
.energy-bars .s2 { height: 60%; }
.energy-bars .s3 { height: 80%; }
.energy-bars .s4 { height: 100%; }
.energy-bars .is-on { background: var(--tier); }
.energy-bars .tier-dot {
  align-self: center;
  width: 6px;
  height: 6px;
  margin-left: 3px;
  border-radius: 50%;
  background: var(--tier);
}

.scale-legend .energy-bars { height: 10px; gap: 2px; }
.scale-legend .energy-bars i { background: var(--tier); width: 3.5px; }

.zero-station-symbol {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px dashed var(--tier-amber);
  color: color-mix(in srgb, var(--tier-amber) 70%, var(--text-primary, #18181b));
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}

.metric-tip {
  position: fixed;
  z-index: 1000;
  box-sizing: border-box;
  width: min(304px, 100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--felt-border, #e2e8f0);
  background: var(--felt-surface, #fff);
  backdrop-filter: var(--felt-blur, blur(22px));
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
  font-size: 11.5px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary, #52525b);
}

.metric-tip > div {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  margin-top: 3px;
}

.metric-tip .tip-head { margin: 0 0 6px; font-size: 12px; }
.metric-tip strong { color: var(--text-primary, #18181b); }
.metric-tip b { color: color-mix(in srgb, var(--tier, currentColor) 70%, var(--text-primary, #18181b)); }
.metric-tip p { margin: 4px 0 0; }
.metric-tip footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 3px;
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--felt-border, #e2e8f0);
  font-size: 10px;
}
.metric-tip footer span { white-space: nowrap; }

.empty-note {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.station-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 226px;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.station-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
}

.station-row:hover,
.station-row:focus-within {
  border-color: var(--accent, #2563eb);
  background: var(--accent-soft, rgba(37, 99, 235, 0.10));
}

.st-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.st-name {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.st-sub {
  font-size: 9.8px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.locate-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(239, 246, 255, 0.85);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.locate-btn:hover {
  background: #dbeafe;
}

.locate-btn svg {
  width: 13px;
  height: 13px;
}

/* 五类功能构成：100% 胶囊分段占比条 + 交互式轻量标签矩阵 */
.mix-stack-bar {
  display: flex;
  align-items: stretch;
  gap: 3px;
  height: 16px;
  padding: 2px;
  border-radius: 999px;
  background: var(--felt-border-subtle, rgba(15, 23, 42, 0.055));
}

.mix-stack-seg {
  flex: 1 1 0;
  min-width: 7px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
  transition: transform 0.16s ease, opacity 0.16s ease, filter 0.16s ease;
}

.mix-stack-seg.is-hovered,
.mix-stack-seg[aria-pressed="true"] {
  transform: scaleY(1.22);
  filter: saturate(1.12);
}

.has-grid-pois .mix-stack-seg[aria-pressed="false"]:not(.is-hovered) { opacity: 0.45; }
.has-grid-pois .mix-chip[aria-pressed="false"]:not(.is-hovered) { opacity: 0.7; }

.mix-stack-seg:focus-visible,
.mix-chip:focus-visible {
  outline: 2px solid var(--accent, #2563eb);
  outline-offset: 2px;
}

.mix-stack-empty {
  height: 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
}

.mix-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.mix-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3.5px 8px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.075));
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font: inherit;
  font-size: 10.5px;
  line-height: 1.2;
  color: var(--text-secondary, #334155);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, opacity 0.14s ease, transform 0.14s ease;
}

.mix-chip.is-hovered,
.mix-chip[aria-pressed="true"] {
  background: color-mix(in srgb, var(--poi-color) 14%, var(--felt-card, #fff));
  border-color: var(--poi-color);
}

.mix-chip[aria-pressed="true"] { box-shadow: inset 0 0 0 1px var(--poi-color); }
.mix-chip:disabled, .mix-stack-seg:disabled { cursor: not-allowed; }
.mix-chip:disabled { opacity: 0.52; }

@media (prefers-reduced-motion: reduce) {
  .mix-chip, .mix-stack-seg { transition: none; }
}

.mix-chip-swatch {
  background: var(--poi-color);
  width: 7px;
  height: 7px;
  border-radius: 2.5px;
  flex-shrink: 0;
}

.mix-chip-name { font-weight: 500; }

.mix-chip-val {
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  font-variant-numeric: tabular-nums;
}

.mix-chip-pct {
  font-size: 9.8px;
  font-weight: 600;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

/* 3D 设计与格内信息共用侧边栏 Tab 与极简控件样式 */
.hex-chip.is-3d {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

.drawer-tab-bar {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  margin: 0 14px 10px;
  padding: 3px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.055);
}

.drawer-tab-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.drawer-tab-btn:hover {
  color: #0f172a;
}

.drawer-tab-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.09);
}

.tab-grid-tag {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.design3d-scroll {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.design3d-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.64));
}

.design3d-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.design3d-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.design3d-toggle input {
  accent-color: #2563eb;
}

.design3d-seg {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}

.design3d-seg.is-2col {
  grid-template-columns: repeat(2, 1fr);
}

.design3d-check-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #475569;
  cursor: pointer;
}

.design3d-check-row input {
  accent-color: #2563eb;
}

.design3d-zone-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.design3d-zone-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-zone-pill:hover {
  border-color: rgba(37, 99, 235, 0.45);
  color: #0f172a;
}

.design3d-zone-pill.is-active {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.2);
}

.design3d-zone-pill.is-dimmed {
  opacity: 0.46;
}

.design3d-clear-pill {
  height: 26px;
  padding: 0 8px;
  border: 1px dashed rgba(100, 116, 139, 0.45);
  border-radius: 999px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
}

.design3d-clear-pill:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.design3d-meta-tag {
  font-size: 10px;
  font-weight: 600;
  color: #64748b;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.05);
}

/* 3D 建模图层：去掉 8 块厚重蓝框卡片，改为清爽双列发丝线行 + 拨动开关指示 */
.design3d-layer-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}

.design3d-layer-tile {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-direction: row-reverse;
  gap: 8px;
  padding: 7px 6px;
  border: none;
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-layer-tile:hover {
  background: rgba(15, 23, 42, 0.04);
}

.design3d-layer-tile.is-on {
  background: transparent;
}

.layer-tile-dot {
  position: relative;
  width: 26px;
  height: 15px;
  border-radius: 999px;
  background: #cbd5e1;
  flex-shrink: 0;
  transition: background-color 160ms var(--ease-out);
}

.layer-tile-dot::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.22);
  transition: transform 160ms var(--ease-out);
}

.design3d-layer-tile.is-on .layer-tile-dot {
  background: var(--accent, #2563eb);
  box-shadow: none;
}

.design3d-layer-tile.is-on .layer-tile-dot::after {
  transform: translateX(11px);
}

/* 定制精致滑轨（替换粗糙原生浏览器 range 样式） */
.design3d-slider input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  height: 5px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.28);
  outline: none;
  cursor: pointer;
}

.design3d-slider input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--accent, #2563eb);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.22);
  cursor: pointer;
  transition: transform 140ms var(--ease-out);
}

.design3d-slider input[type="range"]::-webkit-slider-thumb:hover {
  transform: scale(1.1);
}

.layer-tile-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.layer-tile-text strong {
  font-size: 11px;
  font-weight: 600;
  color: #1e293b;
  line-height: 1.2;
}

.layer-tile-text small {
  font-size: 9.5px;
  color: #64748b;
  line-height: 1.2;
}

.design3d-layer-tile:not(.is-on) .layer-tile-text strong {
  color: #94a3b8;
}

.design3d-preset-row {
  display: inline-flex;
  gap: 4px;
}

.design3d-mini-btn {
  height: 22px;
  padding: 0 7px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.design3d-mini-btn:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.design3d-seg-btn {
  height: 30px;
  padding: 0 6px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.85);
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.design3d-seg-btn:hover:not(:disabled) {
  border-color: rgba(37, 99, 235, 0.4);
  color: #2563eb;
}

.design3d-seg-btn.is-active {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.design3d-seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.design3d-color-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.design3d-swatches {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.design3d-swatch {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1.5px solid rgba(15, 23, 42, 0.18);
  border-radius: 50%;
  cursor: pointer;
}

.design3d-swatch.is-active {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.design3d-picker {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #475569;
  cursor: pointer;
}

.design3d-picker input {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}

.design3d-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: #64748b;
}

.design3d-slider {
  display: grid;
  grid-template-columns: 56px 1fr 34px;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: #334155;
}

.design3d-slider input[type='range'] {
  width: 100%;
  accent-color: #2563eb;
  cursor: pointer;
}

.design3d-slider strong {
  text-align: right;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: #0f172a;
}

.design3d-dot {
  width: 8px;
  height: 8px;
  border-radius: 3px;
  flex-shrink: 0;
}

.design3d-footer {
  display: flex;
  justify-content: flex-end;
}

.design3d-reset-btn {
  padding: 4px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 600;
  color: #64748b;
  cursor: pointer;
}

.design3d-reset-btn:hover {
  background: rgba(15, 23, 42, 0.05);
  color: #2563eb;
}

.drawer-empty-state {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  text-align: center;
  font-size: 12px;
  line-height: 1.6;
  color: #64748b;
}

.diag-scope-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}

.diag-scope-pill {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.diag-scope-pill.is-network {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

.diag-scope-pill.is-fallback {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

.diag-reach-text {
  font-size: 11px;
  color: #475569;
  font-weight: 600;
}

.diag-action-note {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.035);
  font-size: 11px;
  line-height: 1.45;
  color: #475569;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.diag-action-label {
  color: #0f172a;
  font-size: 11.5px;
}

.diag-why-box {
  margin-top: 6px;
  border-top: 1px dashed rgba(15, 23, 42, 0.08);
  padding-top: 6px;
}

.diag-why-toggle {
  width: 100%;
  display: flex;
  justify-content: space-between;
  align-items: center;
  border: none;
  background: transparent;
  padding: 2px 0;
  font-size: 11px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.diag-why-list {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.diag-why-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 11px;
  color: #334155;
}

.diag-why-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.diag-why-name i {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}

:global(:root[data-theme='dark']) .diag-scope-pill.is-network {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .diag-scope-pill.is-fallback {
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
}

:global(:root[data-theme='dark']) .diag-reach-text,
:global(:root[data-theme='dark']) .diag-action-note,
:global(:root[data-theme='dark']) .diag-why-toggle,
:global(:root[data-theme='dark']) .diag-why-row {
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .diag-action-note {
  background: rgba(255, 255, 255, 0.05);
}

:global(:root[data-theme='dark']) .diag-action-label {
  color: #f1f5f9;
}

</style>
