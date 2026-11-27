<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  buildSearchSuggestions,
  DAY_TYPE_LABELS,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import {
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  HEX_SIDE_STEP_M,
} from '../models/hexGrid.js'
import { AMAP_BASEMAP_OPTIONS } from '../config/basemaps.js'
import DistrictDemandRadarCard from './DistrictDemandRadarCard.vue'
import OwnerScalePieChart from './OwnerScalePieChart.vue'

// Atlas × Felt 风格「需求分析」左侧悬浮岛（316px，Atlas 蓝 #2563eb 主色）：
// 1. 顶部三分段切换「高需求榜 / 地区分析 / 图层参数」，一键收起为极简胶囊或拖拽右边缘自由调宽；
// 2. Tab 1 内置全区搜索联想（复用 buildSearchSuggestions）+ Top 20 高需求六边形网格卡（点击即聚焦并在右侧滑出详情抽屉）；
// 3. Tab 2 嵌入「时段功能区需求雷达图」与「地区数据背景环」，Tab 3 嵌入六边形边长滑块、图层显隐、五类 POI 与高德底图/3D 切换。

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
  panelContext: {
    type: Object,
    default: () => ({}),
  },
})

const emit = defineEmits([
  'change-time-period',
  'focus-grid',
  'select-search-suggestion',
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

const activeTab = ref('hot') // 'hot' | 'district' | 'layers'
const collapsed = ref(false)
const searchQuery = ref('')
const dropdownOpen = ref(false)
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
    const nextW = Math.round(Math.max(288, Math.min(440, startW + (moveEvent.clientX - startX))))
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
const topDemandGrids = computed(() => ctx.value.topDemandGrids || [])
const hexGridStats = computed(() => ctx.value.hexGridStats || null)

const dayTypeLabel = computed(() => DAY_TYPE_LABELS[props.dayType] || '工作日')
const timePeriodLabel = computed(() => TIME_PERIOD_LABELS[props.timePeriod] || '上午')

const districtOwnerTotal = computed(() => {
  const val = demandSnapshot.value?.districtOwnerScale?.totalVehicles
  return typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : null
})

// 内置全区搜索联想（复用既有 buildSearchSuggestions）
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

function chooseSuggestion(item) {
  if (!item) return
  searchQuery.value = item.title
  dropdownOpen.value = false
  emit('select-search-suggestion', item)
}

function clearSearch() {
  searchQuery.value = ''
  dropdownOpen.value = false
}

const filteredHotGrids = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return topDemandGrids.value
  return topDemandGrids.value.filter(item => (
    String(item.gridId || '').toLowerCase().includes(q)
    || String(item.dominantLabel || '').toLowerCase().includes(q)
  ))
})

function handleHexRangeInput(event) {
  const nextVal = Number(event.target.value)
  if (Number.isFinite(nextVal)) {
    emit('change-hex-side', nextVal)
  }
}
</script>

<template>
  <!-- 收起态：左上角极简悬浮胶囊，释放 100% 地图画布 -->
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

  <!-- 展开态：Atlas × Felt 左侧悬浮白卡 -->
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
          <span class="region-badge">魏都区 · {{ hexGridStats?.sideLengthM ?? ctx.hexSideLengthM ?? 500 }}m</span>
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
          :class="{ 'is-active': activeTab === 'hot' }"
          :aria-selected="activeTab === 'hot'"
          @click="activeTab = 'hot'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2.2 10.6V6.8M5.4 10.6V3.4M8.6 10.6V5.2M11.8 10.6V2.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
          <span>高需求榜</span>
        </button>
        <button
          type="button"
          role="tab"
          class="seg-btn"
          :class="{ 'is-active': activeTab === 'district' }"
          :aria-selected="activeTab === 'district'"
          @click="activeTab = 'district'"
        >
          <svg class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 1.8 11.8 5.3 10 11.2H4L2.2 5.3 7 1.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
          </svg>
          <span>地区分析</span>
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

    <!-- Tab 1: 高需求榜（3-KPI + 内置联想检索 + 高需求网格卡） -->
    <div v-if="activeTab === 'hot'" class="tab-panel">
      <div class="kpi-strip">
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym is-primary" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6 11.8 4.4v5.2L7 12.4 2.2 9.6V4.4L7 1.6Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>分析网格</span>
          </span>
          <strong class="kpi-val is-primary">{{ hexGridStats?.cellCount ?? '—' }}</strong>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7.8 1.8 3.6 7.4h3.1l-.5 4.8 4.2-5.6H7.3l.5-4.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            </svg>
            <span>现有站点</span>
          </span>
          <strong class="kpi-val">{{ ctx.stationTotalCount ?? '—' }}</strong>
        </div>
        <div class="kpi-cell">
          <span class="kpi-label">
            <svg class="kpi-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <circle cx="7" cy="4.8" r="2.2" stroke="currentColor" stroke-width="1.2" />
              <path d="M2.6 11.6a4.4 4.4 0 0 1 8.8 0" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
            </svg>
            <span>全区车主</span>
          </span>
          <strong class="kpi-val">{{ districtOwnerTotal != null ? districtOwnerTotal.toLocaleString('zh-CN') : '—' }}</strong>
        </div>
      </div>

      <div ref="searchRootRef" class="search-wrap">
        <svg class="search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" stroke-width="1.35" />
          <path d="m10.7 10.7 2.8 2.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          class="search-input"
          placeholder="搜索网格编号、充电站或地标..."
          aria-label="搜索网格编号、充电站或地标"
          @focus="dropdownOpen = true"
          @input="dropdownOpen = true"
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

        <!-- 实时搜索联想浮层 -->
        <div
          v-if="dropdownOpen && searchSuggestions.length > 0"
          class="suggestion-popover"
          role="listbox"
          aria-label="搜索联想结果"
        >
          <button
            v-for="item in searchSuggestions"
            :key="item.key"
            type="button"
            role="option"
            class="suggestion-row"
            @click="chooseSuggestion(item)"
          >
            <span class="suggestion-dot" :style="{ backgroundColor: item.badgeColor || '#2563eb' }"></span>
            <span class="suggestion-text">
              <strong class="suggestion-title">{{ item.title }}</strong>
              <small class="suggestion-sub">{{ item.subtitle }}</small>
            </span>
          </button>
        </div>
      </div>

      <div class="list-meta-bar">
        <span class="list-meta-title">{{ dayTypeLabel }} · {{ timePeriodLabel }}需求排位</span>
        <span v-if="demandSnapshot?.districtMeanIndex != null" class="list-meta-sub">
          全区均值 {{ demandSnapshot.districtMeanIndex.toFixed(1) }}
        </span>
      </div>

      <div v-if="ctx.poiError && topDemandGrids.length === 0" class="state-box is-error">
        <p>{{ ctx.poiError }}</p>
        <button type="button" class="retry-btn" @click="emit('retry-pois')">重试</button>
      </div>
      <div v-else-if="ctx.poisLoading && topDemandGrids.length === 0" class="state-box">
        <p>正在计算魏都区六边形网格需求…</p>
      </div>

      <div v-else class="grid-card-list" role="list">
        <button
          v-for="(item, idx) in filteredHotGrids"
          :key="item.gridId"
          type="button"
          role="listitem"
          class="grid-card"
          :class="{ 'is-selected': props.selectedGrid?.gridId === item.gridId }"
          @click="emit('focus-grid', item.gridSummary || item)"
        >
          <div class="grid-card-top">
            <span class="grid-title-wrap">
              <span class="rank-chip" :class="{ 'is-top3': idx < 3 }">#{{ idx + 1 }}</span>
              <strong class="grid-id">{{ item.gridId }}</strong>
              <span class="grid-dom">{{ item.dominantLabel || '综合功能' }}</span>
            </span>
            <strong class="grid-score">{{ item.demandIndex != null ? item.demandIndex.toFixed(1) : '—' }}</strong>
          </div>

          <div class="grid-bar-track" aria-hidden="true">
            <span
              class="grid-bar-fill"
              :style="{ width: `${Math.min(100, Math.max(4, item.demandIndex || 0))}%` }"
            ></span>
          </div>

          <div class="grid-card-foot">
            <span class="grid-specs">
              <span class="spec-chip">
                <svg class="row-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M7.8 1.6 3.6 7.5h3.1l-.5 4.9 4.2-5.9H7.3l.5-4.9Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                </svg>
                {{ item.stationCount ?? 0 }} 站
              </span>
              <span class="spec-chip">
                <svg class="row-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="4.8" r="2.2" stroke="currentColor" stroke-width="1.2" />
                  <path d="M2.6 11.6a4.4 4.4 0 0 1 8.8 0" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
                {{ item.estimatedOwnerScale != null ? `${item.estimatedOwnerScale.toFixed(1)} 辆` : '—' }}
              </span>
            </span>
            <span v-if="item.stationCount === 0" class="gap-tag">0站空白</span>
            <span v-else class="normal-tag">已有供给</span>
          </div>
        </button>

        <p v-if="filteredHotGrids.length === 0" class="list-empty">
          没有匹配当前搜索词的高需求网格。
        </p>
      </div>
    </div>

    <!-- Tab 2: 地区分析（时段功能区需求雷达图 + 地区数据背景环） -->
    <div v-else-if="activeTab === 'district'" class="tab-panel is-scroll">
      <DistrictDemandRadarCard
        :day-type="props.dayType"
        :time-period="props.timePeriod"
        :selected-grid="props.selectedGrid"
        :grid-detail="gridDetail"
        @change-time-period="emit('change-time-period', $event)"
      />

      <OwnerScalePieChart
        :has-selected-grid="Boolean(props.selectedGrid)"
        :selected-grid-id="props.selectedGrid?.gridId || ''"
        :day-type-label="dayTypeLabel"
        :time-period-label="timePeriodLabel"
        :pois-loaded="Boolean(ctx.poiLoaded)"
        :pois-loading="Boolean(ctx.poisLoading)"
        :pois-error="ctx.poiError || ''"
        :stations-loaded="Boolean(ctx.stationsLoaded)"
        :stations-loading="Boolean(ctx.stationsLoading)"
        :stations-error="ctx.stationsError || ''"
        :grid-owner-breakdown="gridDetail?.ownerScaleBreakdown || []"
        :grid-estimated-total="gridDetail?.estimatedOwnerScale ?? null"
        :grid-station-count="Array.isArray(gridDetail?.stations) ? gridDetail.stations.length : null"
        :total-station-count="ctx.stationTotalCount ?? null"
        :global-peak="demandSnapshot?.globalPeak ?? null"
        :district-scale="demandSnapshot?.districtOwnerScale || null"
      />
    </div>

    <!-- Tab 3: 图层参数（Felt 内嵌式功能堆叠：六边形边长 + 图层开关 + 五类 POI + 高德底图/3D） -->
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
            <span>现有充电站点（{{ ctx.stationTotalCount ?? 0 }}）</span>
          </span>
          <input
            type="checkbox"
            :checked="ctx.stationsVisible !== false"
            @change="emit('toggle-stations')"
          />
        </label>

        <label class="layer-toggle-row">
          <span class="layer-label">
            <span class="layer-swatch is-poi"></span>
            <span>五类功能 POI（{{ ctx.poiTotalCount ?? 0 }}）</span>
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

    <!-- 右边缘调宽拖拽条 -->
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
  height: 38px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(12px);
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.1);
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
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), 0 12px 32px rgba(15, 23, 42, 0.1);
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
  padding: 12px 13px 10px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 9px;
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
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16);
  flex-shrink: 0;
}

.island-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
}

.region-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: #f1f5f9;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.collapse-btn {
  width: 24px;
  height: 24px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 7px;
  background: #f8fafc;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.collapse-btn:hover {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.25);
  color: #2563eb;
}

.collapse-btn svg {
  width: 13px;
  height: 13px;
}

.segmented-control {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2.5px;
  border-radius: 9px;
  background: #f1f5f9;
}

.seg-btn {
  height: 26px;
  padding: 0 4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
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
  opacity: 0.8;
}

.seg-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.tab-panel {
  flex: 1;
  min-height: 0;
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow: hidden;
}

.tab-panel.is-scroll {
  overflow-y: auto;
  scrollbar-width: thin;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  flex-shrink: 0;
}

.kpi-cell {
  padding: 7px 8px;
  border-radius: 9px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.kpi-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.kpi-sym {
  width: 11px;
  height: 11px;
  color: #64748b;
  flex-shrink: 0;
}

.kpi-sym.is-primary {
  color: #2563eb;
}

.kpi-val {
  font-size: 14px;
  font-weight: 700;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}

.kpi-val.is-primary {
  color: #2563eb;
}

.search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.search-icon {
  position: absolute;
  left: 9px;
  width: 13px;
  height: 13px;
  color: #94a3b8;
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 31px;
  padding: 0 26px 0 28px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  border-radius: 8px;
  background: #f8fafc;
  font-size: 11.5px;
  color: var(--text-primary, #111827);
  outline: none;
}

.search-input:focus {
  background: #ffffff;
  border-color: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14);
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
  cursor: pointer;
}

.suggestion-popover {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 15;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: #ffffff;
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
  overflow: hidden;
}

.suggestion-row {
  width: 100%;
  padding: 7px 9px;
  border: none;
  border-bottom: 1px solid #f1f5f9;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  cursor: pointer;
}

.suggestion-row:last-child {
  border-bottom: none;
}

.suggestion-row:hover {
  background: #eff6ff;
}

.suggestion-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.suggestion-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.suggestion-title {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.suggestion-sub {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.list-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-shrink: 0;
}

.list-meta-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
}

.list-meta-sub {
  font-size: 10.5px;
  color: #2563eb;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.grid-card-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}

.grid-card {
  width: 100%;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease, box-shadow 0.14s ease;
}

.grid-card:hover {
  border-color: rgba(37, 99, 235, 0.3);
  background: #f8fbff;
}

.grid-card.is-selected {
  border-color: #2563eb;
  background: #eff6ff;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.14);
}

.grid-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.grid-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rank-chip {
  padding: 0 5px;
  height: 17px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #475569;
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  font-variant-numeric: tabular-nums;
}

.rank-chip.is-top3 {
  background: #dbeafe;
  color: #1d4ed8;
}

.grid-id {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
}

.grid-dom {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.grid-score {
  font-size: 13px;
  font-weight: 700;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.grid-bar-track {
  height: 4px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.grid-bar-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6ee7b7 0%, #fde047 52%, #fb923c 82%, #f97316 100%);
}

.grid-card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10px;
}

.grid-specs {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.spec-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.row-sym {
  width: 11px;
  height: 11px;
  color: #64748b;
  flex-shrink: 0;
}

.gap-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: #fffbeb;
  border: 1px solid rgba(217, 119, 6, 0.25);
  color: #b45309;
  font-size: 9.5px;
  font-weight: 600;
}

.normal-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: #f1f5f9;
  color: #475569;
  font-size: 9.5px;
  font-weight: 500;
}

.state-box {
  padding: 14px 10px;
  border-radius: 10px;
  background: #f8fafc;
  font-size: 11.5px;
  color: #64748b;
  text-align: center;
}

.state-box.is-error {
  background: #fef2f2;
  color: #b91c1c;
}

.retry-btn {
  margin-top: 6px;
  padding: 3px 10px;
  border-radius: 6px;
  border: 1px solid #fca5a5;
  background: #ffffff;
  color: #b91c1c;
  font-size: 11px;
  cursor: pointer;
}

.list-empty {
  margin: 12px 0;
  font-size: 11.5px;
  color: #94a3b8;
  text-align: center;
}

/* Tab 3: 图层参数区块 */
.island-section {
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: #ffffff;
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
  color: var(--text-primary, #111827);
}

.section-meta {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.layer-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary, #4b5565);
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
  background: #f8fafc;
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

.inline-label {
  color: var(--text-muted, #6b7487);
}

.inline-val {
  color: #2563eb;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.hex-slider {
  width: 100%;
  margin: 0;
  accent-color: #2563eb;
  cursor: pointer;
}

.slider-scale {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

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
  background: #f8fafc;
  font-size: 10.5px;
  color: var(--text-secondary, #4b5565);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}

.poi-pill.is-active {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.35);
  color: #1d4ed8;
  font-weight: 600;
}

.poi-pill small {
  font-size: 9.5px;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}

.poi-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.basemap-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}

.basemap-pill {
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: #f8fafc;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
}

.basemap-pill.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}
</style>
