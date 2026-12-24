<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MEASURE_TOOL_OPTIONS } from '../../map/models/mapMeasure.js'
import { POI_CATEGORIES } from '../../map/models/poiLayers.js'

// 全局左侧固定极细图标栏（44px 宽，固定贴靠左上角工作区）：
// - 上半区：新增选址核心工具（候选站点 / 图层 / 测量 / 方案导出），与左侧候选面板互斥；
// - 中间留白区：作为「工具功能区」与「分析视图切换区」的明确视觉划分；
// - 下半区：移植自顶栏的「需求分析」与「服务分析」视图入口。

const props = defineProps({
  activeTab: {
    type: String,
    default: 'sites',
  },
  leftIslandOpen: {
    type: Boolean,
    default: true,
  },
  siteMapMode: {
    type: String,
    default: 'blank_spots',
  },
  hasActivePlan: {
    type: Boolean,
    default: false,
  },
  hasSavedRange: {
    type: Boolean,
    default: false,
  },
  contourViewMode: {
    type: String,
    default: 'vector',
  },
    layerState: {
    type: Object,
    default: () => ({
      showDemandHex: false,
      showServiceVoronoi: false,
      showRoads: false,
      showSubstations: true,
      stationsVisible: false,
      showSiteSuggestions: false,
      poiVisible: false,
      enabledPoiCategories: [],
    }),
  },
  activeMeasureTool: {
    type: String,
    default: '',
  },
  measureCount: {
    type: Number,
    default: 0,
  },
  sitePlanReady: {
    type: Boolean,
    default: false,
  },
  stagedCount: {
    type: Number,
    default: 0,
  },
  stagedLabels: {
    type: Array,
    default: () => [],
  },
  curtainOpen: {
    type: Boolean,
    default: false,
  },
  curtainEnabled: {
    type: Boolean,
    default: false,
  },
  stationCount: {
    type: Number,
    default: null,
  },
  substationCount: {
    type: Number,
    default: null,
  },
})

const emit = defineEmits([
  'select-tab',
  'toggle-left-island',
  'close-left-island',
  'toggle-curtain',
  'change-map-mode',
  'change-contour-view-mode',
  'toggle-demand-hex',
  'toggle-service-voronoi',
  'toggle-roads',
  'toggle-substations',
  'toggle-stations',
  'toggle-site-suggestions',
  'toggle-poi-visible',
  'toggle-poi-category',
  'reset-site-view',
  'select-measure-tool',
  'clear-measurements',
  'open-site-plans',
  'open-region-import',
  'export-site-plan',
])

const POI_SHORT_LABELS = {
  residential: '居住',
  work: '工作',
  commercial: '购物',
  leisure: '休闲',
  public_service: '公服',
}

const openPanel = ref('') // '' | 'layers' | 'measure' | 'export'
const railRef = ref(null)

const isSitesTab = computed(() => props.activeTab === 'sites')
const isDemandTab = computed(() => props.activeTab === 'demand')
const isCurtainTab = computed(() => isSitesTab.value || isDemandTab.value)
const curtainButtonTitle = computed(() => {
  if (isDemandTab.value) {
    if (!props.curtainEnabled) return '3D 模式暂不支持 2D 泰森卷帘，请先切回 2D'
    return props.curtainOpen ? '退出需求 / S07 泰森卷帘对照' : '开启需求热力 / S07 10 分钟泰森卷帘对照'
  }
  return props.curtainEnabled
    ? (props.curtainOpen ? '关闭主地图建前/建后卷帘' : '开启主地图建前/建后卷帘对比')
    : '选择站点后启用卷帘对比'
})
const curtainTooltipText = computed(() => {
  if (props.curtainOpen) return '退出卷帘'
  return isDemandTab.value ? '泰森卷帘' : '卷帘对比'
})

const hasLayerActive = computed(() => (
  isSitesTab.value && (
    props.siteMapMode === 'coverage_gain'
    || props.layerState?.showDemandHex
    || props.layerState?.showServiceVoronoi
    || props.layerState?.showRoads
    || props.layerState?.showSiteSuggestions
    || props.layerState?.poiVisible
  )
))

watch(
  () => props.leftIslandOpen,
  (isOpen) => {
    // 严格互斥：候选面板打开时立即收起右侧浮层
    if (isOpen && openPanel.value) {
      openPanel.value = ''
    }
  },
)

watch(
  () => props.activeTab,
  (nextTab) => {
    // 离开新增选址工作台时，收起仅限选址模式的工具浮层
    if (nextTab !== 'sites' && (openPanel.value === 'layers' || openPanel.value === 'export')) {
      openPanel.value = ''
    }
  },
)

function handleToggleLeftIsland() {
  openPanel.value = ''
  if (!isSitesTab.value) {
    emit('select-tab', 'sites')
    if (!props.leftIslandOpen) {
      emit('toggle-left-island')
    }
    return
  }
  emit('toggle-left-island')
}

function handleSelectAnalysisTab(tabKey) {
  openPanel.value = ''
  emit('select-tab', tabKey)
}

function togglePanel(name) {
  if (!isSitesTab.value && name !== 'measure') return
  const next = openPanel.value === name ? '' : name
  if (next && isSitesTab.value && props.leftIslandOpen) {
    // 严格互斥：打开工具浮层时自动收起左侧候选面板，绝不重叠
    emit('close-left-island')
  }
  openPanel.value = next
}

function handleChooseMeasure(toolId) {
  const nextTool = props.activeMeasureTool === toolId ? '' : toolId
  emit('select-measure-tool', nextTool)
  openPanel.value = ''
}

function handleDocClick(event) {
  if (!openPanel.value || !railRef.value) return
  if (!railRef.value.contains(event.target)) {
    openPanel.value = ''
  }
}

function handleDocKeydown(event) {
  if (event.key === 'Escape' && openPanel.value) {
    openPanel.value = ''
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleDocKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleDocKeydown)
})
</script>

<template>
  <aside
    ref="railRef"
    class="site-tool-rail"
    aria-label="左侧全局工具与视图侧边栏"
  >
    <!-- 上半区：工作台与地图工具功能区 -->
    <div class="rail-group" aria-label="选址与地图工具">
      <!-- 1. 候选站点显示 / 返回新增选址 -->
      <div class="rail-item-wrap">
        <button
          type="button"
          class="rail-btn"
          :class="{ 'is-active': isSitesTab && props.leftIslandOpen }"
          :aria-pressed="isSitesTab && props.leftIslandOpen"
          :title="isSitesTab ? '显示 / 收起候选站点面板' : '切换到新增选址工作台'"
          :aria-label="isSitesTab ? '候选站点显示' : '新增选址工作台'"
          @click="handleToggleLeftIsland"
        >
          <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <rect x="2.6" y="3.2" width="12.8" height="11.6" rx="2.4" stroke="currentColor" stroke-width="1.45" />
            <path d="M6.8 3.2v11.6M9.6 7h3.2M9.6 10.6h3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
        </button>
        <span class="rail-tooltip" role="tooltip">
          {{ isSitesTab ? '候选站点' : '新增选址' }}
        </span>
      </div>

      <span class="rail-sep" aria-hidden="true"></span>

      <!-- 1b. 主地图卷帘独立开关（新增选址：建前/建后；需求分析：需求热力 / S07 泰森对照） -->
      <div v-if="isCurtainTab" class="rail-item-wrap">
        <button
          type="button"
          class="rail-btn"
          :class="{ 'is-active': isCurtainTab && props.curtainOpen }"
          :disabled="!props.curtainEnabled"
          :aria-pressed="isCurtainTab && props.curtainOpen"
          :title="curtainButtonTitle"
          :aria-label="isDemandTab ? '需求与泰森卷帘对照' : '建前建后卷帘对比'"
          @click="emit('toggle-curtain')"
        >
          <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M9 2.4v13.2M5.6 6.2 2.8 9l2.8 2.8M12.4 6.2 15.2 9l-2.8 2.8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span class="rail-tooltip" role="tooltip">
          {{ curtainTooltipText }}
        </span>
      </div>

      <!-- 2. 图层显示（仅新增选址工作台可用） -->
      <div v-if="isSitesTab" class="rail-item-wrap">
        <button
          type="button"
          class="rail-btn"
          :class="{ 'is-active': openPanel === 'layers' || hasLayerActive }"
          :disabled="!isSitesTab"
          :aria-expanded="openPanel === 'layers'"
          :title="isSitesTab ? '图层与视图显示控制' : '图层符号控制仅在新增选址工作台可用'"
          aria-label="图层显示"
          @click="togglePanel('layers')"
        >
          <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M9 2.6 2.8 6 9 9.4 15.2 6 9 2.6Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
            <path d="M2.8 9.2 9 12.6l6.2-3.4M2.8 12.4 9 15.8l6.2-3.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span v-if="openPanel !== 'layers'" class="rail-tooltip" role="tooltip">图层显示</span>

      <div v-if="openPanel === 'layers'" class="rail-popover is-layers-popover" role="dialog" aria-label="图层显示设置">
        <div class="rp-head">
          <span class="rp-title">图层符号</span>
          <button type="button" class="rp-link-btn" @click="emit('reset-site-view'), openPanel = ''">
            重置视图
          </button>
        </div>

        <div class="rp-section">
          <div class="rp-seg">
            <button
              type="button"
              class="rp-seg-btn"
              :class="{ 'is-active': props.siteMapMode !== 'coverage_gain' }"
              @click="emit('change-map-mode', 'demand_gap')"
            >
              供需缺口
            </button>
            <button
              type="button"
              class="rp-seg-btn"
              :class="{ 'is-active': props.siteMapMode === 'coverage_gain' }"
              :disabled="!props.hasActivePlan"
              @click="emit('change-map-mode', 'coverage_gain')"
            >
              新增覆盖
            </button>
          </div>
          <div v-if="props.hasSavedRange" class="rp-seg is-sub-seg">
            <button
              type="button"
              class="rp-seg-btn"
              :class="{ 'is-active': props.contourViewMode === 'vector' }"
              @click="emit('change-contour-view-mode', 'vector')"
            >
              矢量区
            </button>
            <button
              type="button"
              class="rp-seg-btn"
              :class="{ 'is-active': props.contourViewMode === 'satellite' }"
              @click="emit('change-contour-view-mode', 'satellite')"
            >
              卫星图
            </button>
            <button
              type="button"
              class="rp-seg-btn"
              :class="{ 'is-active': props.contourViewMode === 'terrain3d' }"
              @click="emit('change-contour-view-mode', 'terrain3d')"
            >
              3D倾斜
            </button>
          </div>
        </div>

        <div class="rp-divider"></div>

        <!-- 符号化图层列表（参考 Felt / Atlas：无边框行 + 左侧真实符号预览 + 右侧眼睛显隐） -->
        <div class="rp-layer-list">
          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.showDemandHex }"
            :aria-pressed="Boolean(props.layerState?.showDemandHex)"
            @click="emit('toggle-demand-hex')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <path d="M9 2.2 14.8 5.5v7L9 15.8 3.2 12.5v-7L9 2.2Z" fill="url(#sym-hex-grad)" fill-opacity="0.72" stroke="#f97316" stroke-width="1.3" stroke-linejoin="round" />
                <defs>
                  <linearGradient id="sym-hex-grad" x1="3" y1="3" x2="15" y2="15">
                    <stop offset="0%" stop-color="#14b8a6" />
                    <stop offset="100%" stop-color="#f97316" />
                  </linearGradient>
                </defs>
              </svg>
            </span>
            <span class="rp-layer-name">需求六边形</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.showDemandHex }" aria-hidden="true">
              <svg v-if="props.layerState?.showDemandHex" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.showServiceVoronoi }"
            :aria-pressed="Boolean(props.layerState?.showServiceVoronoi)"
            @click="emit('toggle-service-voronoi')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <path d="M3 4.2 9.4 2.6l5.6 3.8-2.2 8.2-7.8.8L3 4.2Z" fill="#bfdbfe" fill-opacity="0.7" stroke="#475569" stroke-width="1.15" stroke-linejoin="round" />
                <path d="M9.4 2.6 8.6 9.4 3 10.6M8.6 9.4l4.2 5.2" stroke="#475569" stroke-width="1.1" stroke-linecap="round" />
              </svg>
            </span>
            <span class="rp-layer-name">10分钟泰森区</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.showServiceVoronoi }" aria-hidden="true">
              <svg v-if="props.layerState?.showServiceVoronoi" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.showRoads }"
            :aria-pressed="Boolean(props.layerState?.showRoads)"
            @click="emit('toggle-roads')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <path d="M3 13.5 7.5 9" stroke="#10b981" stroke-width="2.1" stroke-linecap="round" />
                <path d="M7.5 9 11.2 5.4" stroke="#f59e0b" stroke-width="2.1" stroke-linecap="round" />
                <path d="M11.2 5.4 15 3.6" stroke="#ef4444" stroke-width="2.1" stroke-linecap="round" />
              </svg>
            </span>
            <span class="rp-layer-name">道路情况（实时）</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.showRoads }" aria-hidden="true">
              <svg v-if="props.layerState?.showRoads" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.showSubstations }"
            :aria-pressed="Boolean(props.layerState?.showSubstations)"
            @click="emit('toggle-substations')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <path d="M9 2.2 14.5 9 9 15.8 3.5 9 9 2.2Z" fill="rgba(147, 51, 234, 0.16)" stroke="#9333ea" stroke-width="1.35" stroke-linejoin="round" />
                <path d="M9.6 5.4 7.2 9.2h2l-.7 3.4 2.4-3.8h-2l.7-3.4Z" fill="#9333ea" />
              </svg>
            </span>
            <span class="rp-layer-name">电网变电站</span>
            <span v-if="props.substationCount != null" class="rp-layer-count">{{ props.substationCount }}</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.showSubstations }" aria-hidden="true">
              <svg v-if="props.layerState?.showSubstations" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.stationsVisible }"
            :aria-pressed="Boolean(props.layerState?.stationsVisible)"
            @click="emit('toggle-stations')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <circle cx="9" cy="9" r="5" fill="#2563eb" stroke="#ffffff" stroke-width="1.6" />
                <circle cx="9" cy="9" r="6.4" stroke="rgba(37,99,235,0.28)" stroke-width="1" />
              </svg>
            </span>
            <span class="rp-layer-name">既有充电站</span>
            <span v-if="props.stationCount != null" class="rp-layer-count">{{ props.stationCount }}</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.stationsVisible }" aria-hidden="true">
              <svg v-if="props.layerState?.stationsVisible" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <!-- 市民建站建议：原始 GCJ-02 经后端转换 WGS84 后叠加，仅作民意参考，不参与选址模型评分 -->
          <button
            type="button"
            class="rp-layer-row"
            :class="{ 'is-on': props.layerState?.showSiteSuggestions }"
            :aria-pressed="Boolean(props.layerState?.showSiteSuggestions)"
            title="民意参考层：市民建站建议（GCJ-02 原始坐标，后端转换 WGS84 显示）"
            @click="emit('toggle-site-suggestions')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <path d="M2.8 3.4h12.4v8.2H8.6l-2.9 2.5v-2.5H2.8V3.4Z" fill="rgba(225, 29, 72, 0.14)" stroke="#e11d48" stroke-width="1.3" stroke-linejoin="round" />
                <path d="M5.6 6.4h6.8M5.6 9.2h4.2" stroke="#e11d48" stroke-width="1.25" stroke-linecap="round" />
              </svg>
            </span>
            <span class="rp-layer-name">市民建站建议（民意参考）</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.showSiteSuggestions }" aria-hidden="true">
              <svg v-if="props.layerState?.showSiteSuggestions" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>
        </div>

        <div class="rp-divider"></div>

        <!-- POI 设施点位：总眼控 + 5 类图标符号等宽网格 -->
        <div class="rp-section">
          <button
            type="button"
            class="rp-layer-row is-poi-header"
            :class="{ 'is-on': props.layerState?.poiVisible }"
            :aria-pressed="Boolean(props.layerState?.poiVisible)"
            @click="emit('toggle-poi-visible')"
          >
            <span class="rp-sym-box" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="16" height="16" fill="none">
                <circle cx="5.5" cy="6" r="2.1" fill="#6366f1" />
                <circle cx="12.5" cy="6.2" r="2.1" fill="#f59e0b" />
                <circle cx="9" cy="12.2" r="2.1" fill="#10b981" />
              </svg>
            </span>
            <span class="rp-layer-name">POI 设施点位</span>
            <span class="rp-eye" :class="{ 'is-on': props.layerState?.poiVisible }" aria-hidden="true">
              <svg v-if="props.layerState?.poiVisible" viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                <circle cx="8" cy="8" r="1.7" fill="currentColor" />
              </svg>
              <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none">
                <path d="M2.2 8s2.2-3.4 5.8-3.4c1 0 2 .3 2.8.7M13.8 8s-2.2 3.4-5.8 3.4c-1 0-2-.3-2.8-.7M2.6 13.4 13.4 2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
              </svg>
            </span>
          </button>

          <div class="rp-poi-grid">
            <button
              v-for="cat in POI_CATEGORIES"
              :key="cat.id"
              type="button"
              class="rp-poi-tile"
              :class="{ 'is-on': props.layerState?.poiVisible && props.layerState?.enabledPoiCategories?.includes(cat.id) }"
              :title="cat.label"
              @click="emit('toggle-poi-category', cat.id)"
            >
              <span class="rp-poi-icon-wrap" :style="{ color: cat.color }" aria-hidden="true">
                <svg v-if="cat.id === 'residential'" viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path d="M2.5 7.4 8 3l5.5 4.4v5.6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V7.4Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                </svg>
                <svg v-else-if="cat.id === 'work'" viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <rect x="2.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.4" />
                  <path d="M6 5V3.6A1.1 1.1 0 0 1 7.1 2.5h1.8A1.1 1.1 0 0 1 10 3.6V5" stroke="currentColor" stroke-width="1.35" />
                </svg>
                <svg v-else-if="cat.id === 'commercial'" viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path d="M3.5 5.8h9l-.7 7.2H4.2l-.7-7.2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
                  <path d="M6 5.8V4.4a2 2 0 1 1 4 0v1.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
                </svg>
                <svg v-else-if="cat.id === 'leisure'" viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <circle cx="8" cy="6.2" r="3.4" stroke="currentColor" stroke-width="1.4" />
                  <path d="M8 9.6v3.9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
                </svg>
                <svg v-else viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <path d="M2.5 6.2 8 3l5.5 3.2M4 6.5v6M8 6.5v6M12 6.5v6M2.5 13h11" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="rp-poi-name">{{ POI_SHORT_LABELS[cat.id] || cat.label }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 3. 测量工具（仿 Felt 圆润真实图标：Pin / Line / Polygon / Circle） -->
    <div class="rail-item-wrap">
      <button
        type="button"
        class="rail-btn"
        :class="{ 'is-active': openPanel === 'measure' || Boolean(props.activeMeasureTool) }"
        :aria-expanded="openPanel === 'measure'"
        title="空间测量工具"
        aria-label="测量工具"
        @click="togglePanel('measure')"
      >
        <svg v-if="props.activeMeasureTool === 'pin'" class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.2a4.6 4.6 0 0 0-4.6 4.6c0 3.3 4.6 8.2 4.6 8.2s4.6-4.9 4.6-8.2A4.6 4.6 0 0 0 9 2.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
          <circle cx="9" cy="6.8" r="1.5" stroke="currentColor" stroke-width="1.4" />
        </svg>
        <svg v-else-if="props.activeMeasureTool === 'line'" class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M4.2 13.8 13.8 4.2" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" />
          <circle cx="4.2" cy="13.8" r="1.6" fill="currentColor" />
          <circle cx="13.8" cy="4.2" r="1.6" fill="currentColor" />
        </svg>
        <svg v-else-if="props.activeMeasureTool === 'polygon'" class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.6 14.8 6.8 12.6 14.2H5.4L3.2 6.8 9 2.6Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
        </svg>
        <svg v-else-if="props.activeMeasureTool === 'circle'" class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <circle cx="9" cy="9" r="5.8" stroke="currentColor" stroke-width="1.5" />
          <circle cx="9" cy="9" r="1.3" fill="currentColor" />
        </svg>
        <svg v-else class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M12.7 2.8a1.9 1.9 0 0 1 2.7 2.7L6.7 14.2 3 15.2l1-3.7 8.7-8.7Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span v-if="props.measureCount > 0" class="rail-dot" aria-hidden="true"></span>
      </button>
      <span v-if="openPanel !== 'measure'" class="rail-tooltip" role="tooltip">测量工具</span>

      <div v-if="openPanel === 'measure'" class="rail-popover" role="menu" aria-label="空间测量工具">
        <div class="rp-head">
          <span class="rp-title">测量工具</span>
          <button
            v-if="props.measureCount > 0 || props.activeMeasureTool"
            type="button"
            class="rp-link-btn is-danger"
            @click="emit('clear-measurements'), openPanel = ''"
          >
            清除 ({{ props.measureCount }})
          </button>
        </div>

        <div class="rp-list">
          <button
            v-for="tool in MEASURE_TOOL_OPTIONS"
            :key="tool.id"
            type="button"
            role="menuitemradio"
            class="rp-menu-btn"
            :class="{ 'is-selected': props.activeMeasureTool === tool.id }"
            :aria-checked="props.activeMeasureTool === tool.id"
            @click="handleChooseMeasure(tool.id)"
          >
            <span class="rp-menu-left">
              <svg v-if="tool.id === 'pin'" class="rp-menu-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M9 2.2a4.6 4.6 0 0 0-4.6 4.6c0 3.3 4.6 8.2 4.6 8.2s4.6-4.9 4.6-8.2A4.6 4.6 0 0 0 9 2.2Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
                <circle cx="9" cy="6.8" r="1.45" stroke="currentColor" stroke-width="1.35" />
              </svg>
              <svg v-else-if="tool.id === 'line'" class="rp-menu-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M4.2 13.8 13.8 4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                <circle cx="4.2" cy="13.8" r="1.5" fill="currentColor" />
                <circle cx="13.8" cy="4.2" r="1.5" fill="currentColor" />
              </svg>
              <svg v-else-if="tool.id === 'polygon'" class="rp-menu-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M9 2.6 14.8 6.8 12.6 14.2H5.4L3.2 6.8 9 2.6Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
              </svg>
              <svg v-else class="rp-menu-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="5.6" stroke="currentColor" stroke-width="1.45" />
              </svg>
              <span>{{ tool.label }}</span>
            </span>
            <kbd class="rp-kbd">{{ tool.shortcut }}</kbd>
          </button>
        </div>
      </div>
    </div>

    <span v-if="isSitesTab" class="rail-sep" aria-hidden="true"></span>

    <!-- 4. 方案导出（仅新增选址工作台可用） -->
    <div v-if="isSitesTab" class="rail-item-wrap">
      <button
        type="button"
        class="rail-btn"
        :class="{ 'is-active': openPanel === 'export', 'has-staged': props.stagedCount > 0 }"
        :disabled="!isSitesTab"
        :aria-expanded="openPanel === 'export'"
        :title="isSitesTab ? (props.stagedCount > 0 ? `方案库与导出（当前方案已选 ${props.stagedCount} 站）` : '方案库与导出') : '方案库与导出仅在新增选址工作台可用'"
        aria-label="方案导出"
        @click="togglePanel('export')"
      >
        <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.8v8.4M5.8 8 9 11.2 12.2 8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M3.2 12.2v1.6a1.4 1.4 0 0 0 1.4 1.4h8.8a1.4 1.4 0 0 0 1.4-1.4v-1.6" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
        </svg>
        <span v-if="props.stagedCount > 0" class="rail-count-badge" aria-hidden="true">{{ props.stagedCount }}</span>
      </button>
      <span v-if="openPanel !== 'export'" class="rail-tooltip" role="tooltip">
        {{ props.stagedCount > 0 ? `方案与导入 · 已选 ${props.stagedCount} 站` : '方案与导入' }}
      </span>

      <div v-if="openPanel === 'export'" class="rail-popover is-export-popover" role="menu" aria-label="方案管理与导入导出">
        <div class="rp-head">
          <span class="rp-title">方案与导入</span>
          <span v-if="props.stagedCount > 0" class="rp-staged-pill">已选 {{ props.stagedCount }} 站</span>
        </div>

        <div v-if="props.stagedCount > 0" class="rp-staged-summary">
          当前方案：{{ props.stagedLabels.join(' · ') }}
        </div>

        <div class="rp-list">
          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn is-export-item"
            @click="emit('open-site-plans'), openPanel = ''"
          >
            <span class="rp-menu-left">
              <span class="rp-sym-box is-library" aria-hidden="true">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                  <path d="M2.6 5.2A1.7 1.7 0 0 1 4.3 3.5h3.1l1.4 1.6h4.9a1.7 1.7 0 0 1 1.7 1.7v6.1a1.7 1.7 0 0 1-1.7 1.7H4.3a1.7 1.7 0 0 1-1.7-1.7V5.2Z" fill="rgba(37, 99, 235, 0.14)" stroke="#2563eb" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M6.4 9.7 8.1 11.4 11.7 7.8" stroke="#2563eb" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="rp-export-text">
                <strong>方案库</strong>
                <small>保存当前方案与历史检索</small>
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn is-export-item"
            @click="emit('open-region-import'), openPanel = ''"
          >
            <span class="rp-menu-left">
              <span class="rp-sym-box is-json" aria-hidden="true">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                  <circle cx="9" cy="9" r="6" fill="rgba(124, 58, 237, 0.12)" stroke="#7c3aed" stroke-width="1.35" />
                  <path d="M9 6.2v5.6M6.2 9h5.6" stroke="#7c3aed" stroke-width="1.45" stroke-linecap="round" />
                </svg>
              </span>
              <span class="rp-export-text">
                <strong>导入新地区资料</strong>
                <small>渠道采集、手动上传与缺口模拟</small>
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn is-export-item"
            :disabled="!props.sitePlanReady"
            @click="emit('export-site-plan', 'json'), openPanel = ''"
          >
            <span class="rp-menu-left">
              <span class="rp-sym-box is-json" aria-hidden="true">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                  <path d="M4.5 2.6h5.7l3.3 3.3v8a1.5 1.5 0 0 1-1.5 1.5h-7.5A1.5 1.5 0 0 1 3 13.9V4.1a1.5 1.5 0 0 1 1.5-1.5Z" fill="rgba(13, 148, 136, 0.13)" stroke="#0d9488" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M10.1 2.7V6h3.3" stroke="#0d9488" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                  <path d="M8.8 8.3v4.4M6.9 10.9l1.9 1.9 1.9-1.9" stroke="#0d9488" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="rp-export-text">
                <strong>{{ props.sitePlanReady ? '导出方案数据' : '选址落点后可导出' }}</strong>
                <small>{{ props.sitePlanReady ? '下载完整配置与站点清单' : '请先选择候选站点' }}</small>
              </span>
            </span>
            <kbd v-if="props.sitePlanReady" class="rp-kbd">JSON</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn is-export-item"
            :disabled="!props.sitePlanReady"
            @click="emit('export-site-plan', 'md'), openPanel = ''"
          >
            <span class="rp-menu-left">
              <span class="rp-sym-box is-report-md" aria-hidden="true">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                  <path d="M4.5 2.6h5.7l3.3 3.3v8a1.5 1.5 0 0 1-1.5 1.5h-7.5A1.5 1.5 0 0 1 3 13.9V4.1a1.5 1.5 0 0 1 1.5-1.5Z" fill="rgba(37, 99, 235, 0.12)" stroke="#2563eb" stroke-width="1.35" stroke-linejoin="round" />
                  <path d="M5.7 9.4h6.6M5.7 12h4.4" stroke="#2563eb" stroke-width="1.35" stroke-linecap="round" />
                </svg>
              </span>
              <span class="rp-export-text">
                <strong>导出评估报告</strong>
                <small>{{ props.sitePlanReady ? '含现状、覆盖、回本与减碳' : '请先选择候选站点' }}</small>
              </span>
            </span>
            <kbd v-if="props.sitePlanReady" class="rp-kbd">MD</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn is-export-item"
            :disabled="!props.sitePlanReady"
            @click="emit('export-site-plan', 'pdf'), openPanel = ''"
          >
            <span class="rp-menu-left">
              <span class="rp-sym-box is-report-pdf" aria-hidden="true">
                <svg viewBox="0 0 18 18" width="15" height="15" fill="none">
                  <rect x="3.5" y="6.8" width="11" height="6.2" rx="1.4" fill="rgba(79, 70, 229, 0.12)" stroke="#4f46e5" stroke-width="1.35" />
                  <path d="M5.6 6.8V3.6h6.8v3.2M5.6 11.2h6.8v3.4H5.6v-3.4Z" stroke="#4f46e5" stroke-width="1.25" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="rp-export-text">
                <strong>打印 / 另存 PDF</strong>
                <small>{{ props.sitePlanReady ? '打开 A4 答辩汇报版面' : '请先选择候选站点' }}</small>
              </span>
            </span>
            <kbd v-if="props.sitePlanReady" class="rp-kbd">PDF</kbd>
          </button>
        </div>
      </div>
    </div>
    </div>

    <!-- 中间大段留白间隙：划分「工作台工具区」与「分析视图区」 -->
    <div class="rail-spacer" aria-hidden="true">
      <span class="rail-zone-divider"></span>
    </div>

    <!-- 下半区：移植过来的辅助分析视图入口（需求分析 / 服务分析） -->
    <div class="rail-group is-views-group" aria-label="分析视图切换">
      <div class="rail-item-wrap">
        <button
          type="button"
          class="rail-btn"
          :class="{ 'is-active': props.activeTab === 'demand' }"
          :aria-pressed="props.activeTab === 'demand'"
          title="需求分析：全区车辆规模与 24h 负荷走势"
          aria-label="需求分析"
          @click="handleSelectAnalysisTab('demand')"
        >
          <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M3.2 14.5h11.6" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
            <rect x="4.2" y="9.2" width="2.3" height="5.3" rx="0.8" stroke="currentColor" stroke-width="1.35" />
            <rect x="7.85" y="6.2" width="2.3" height="8.3" rx="0.8" stroke="currentColor" stroke-width="1.35" />
            <rect x="11.5" y="3.5" width="2.3" height="11" rx="0.8" stroke="currentColor" stroke-width="1.35" />
          </svg>
        </button>
        <span class="rail-tooltip" role="tooltip">需求分析</span>
      </div>

      <div class="rail-item-wrap">
        <button
          type="button"
          class="rail-btn"
          :class="{ 'is-active': props.activeTab === 'monitoring' }"
          :aria-pressed="props.activeTab === 'monitoring'"
          title="服务分析：既有充电站负载、车程服务区与路况"
          aria-label="服务分析"
          @click="handleSelectAnalysisTab('monitoring')"
        >
          <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
            <path d="M2.6 9.4h2.8l1.9-4.5 2.7 8.2 2-3.7h3.4" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span class="rail-tooltip" role="tooltip">服务分析</span>
      </div>

    </div>
  </aside>
</template>

<style scoped>
.site-tool-rail {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 14px;
  z-index: 24;
  width: 44px;
  padding: 6px 5px;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface, rgba(252, 253, 255, 0.78));
  backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  -webkit-backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  box-shadow: var(--felt-shadow, 0 8px 24px rgba(15, 23, 42, 0.08));
  display: flex;
  flex-direction: column;
  align-items: center;
}

.rail-group {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.rail-spacer {
  height: 30px;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.rail-zone-divider {
  width: 20px;
  height: 1px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.1);
}

.rail-item-wrap {
  position: relative;
  width: 100%;
  display: flex;
  justify-content: center;
}

.rail-btn {
  position: relative;
  width: 34px;
  height: 34px;
  border: none;
  border-radius: 11px;
  background: transparent;
  color: var(--text-secondary, #475569);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.rail-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.06);
  color: var(--text-primary, #0f172a);
}

.rail-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.rail-btn.is-active {
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
}

.rail-tooltip {
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  transform: translateY(-50%) translateX(-4px);
  padding: 4px 9px;
  border-radius: 8px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface-elevated, rgba(255, 255, 255, 0.96));
  box-shadow: var(--felt-shadow-sm, 0 4px 12px rgba(15, 23, 42, 0.1));
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.14s ease, transform 0.14s ease;
  z-index: 30;
}

.rail-item-wrap:hover > .rail-tooltip {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}

.rail-ico {
  width: 17px;
  height: 17px;
}

.rail-dot {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #2563eb;
}

.rail-btn.has-staged {
  color: #059669;
}

.rail-count-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: #059669;
  color: #ffffff;
  border: 1.5px solid #ffffff;
  font-size: 9px;
  font-weight: 800;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-variant-numeric: tabular-nums;
}

.rail-sep {
  width: 22px;
  height: 1px;
  margin: 2px 0;
  background: rgba(15, 23, 42, 0.08);
}

.rail-popover {
  position: absolute;
  top: 0;
  left: calc(100% + 10px);
  width: 224px;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--surface-card, rgba(255, 255, 255, 0.96));
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.14);
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rail-popover.is-layers-popover {
  width: 242px;
}

.rail-popover.is-export-popover {
  width: 256px;
}

.rp-staged-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(5, 150, 105, 0.28);
  color: #047857;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.rp-staged-summary {
  padding: 5px 8px;
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.08);
  border: 1px solid rgba(5, 150, 105, 0.2);
  font-size: 11px;
  font-weight: 600;
  color: #065f46;
  line-height: 1.35;
  word-break: break-word;
}

.rp-sym-box.is-library {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.09);
  border: 1px solid rgba(37, 99, 235, 0.16);
}

.rp-sym-box.is-json {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: rgba(13, 148, 136, 0.09);
  border: 1px solid rgba(13, 148, 136, 0.18);
}

.rp-menu-btn.is-export-item {
  padding: 7px 8px;
  border-radius: 9px;
}

.rp-export-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.rp-export-text strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
  line-height: 1.25;
}

.rp-export-text small {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  line-height: 1.25;
}

.rp-seg.is-sub-seg {
  margin-top: 2px;
}

.rp-divider {
  height: 1px;
  background: rgba(15, 23, 42, 0.07);
}

/* 符号化图层列表（无框透明行 + 符号预览 + 右侧眼睛显隐） */
.rp-layer-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rp-layer-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 7px;
  border: none;
  border-radius: 8px;
  background: transparent;
  font-size: 12px;
  color: var(--text-secondary, #475569);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.rp-layer-row:hover {
  background: rgba(15, 23, 42, 0.045);
  color: var(--text-primary, #0f172a);
}

.rp-layer-row.is-on {
  color: var(--text-primary, #0f172a);
  font-weight: 500;
}

.rp-sym-box {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.04);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.rp-layer-name {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rp-layer-count {
  font-size: 10.5px;
  color: var(--text-muted, #94a3b8);
  font-variant-numeric: tabular-nums;
}

.rp-eye {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  flex-shrink: 0;
}

.rp-eye.is-on {
  color: #2563eb;
}

/* 5 类 POI 等宽紧凑网格（5 列单行，零掉行） */
.rp-poi-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 4px;
  padding-top: 2px;
}

.rp-poi-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 6px 2px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(248, 250, 252, 0.7);
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, transform 0.12s ease;
}

.rp-poi-tile:hover {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.18);
}

.rp-poi-tile.is-on {
  background: rgba(37, 99, 235, 0.08);
  border-color: rgba(37, 99, 235, 0.32);
}

.rp-poi-icon-wrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.rp-poi-name {
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #475569);
  line-height: 1;
}

.rp-poi-tile.is-on .rp-poi-name {
  color: #1d4ed8;
  font-weight: 600;
}

.rp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rp-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
}

.rp-link-btn {
  border: none;
  background: transparent;
  padding: 0;
  font-size: 11px;
  font-weight: 500;
  color: #2563eb;
  cursor: pointer;
}

.rp-link-btn.is-danger {
  color: #dc2626;
}

.rp-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.rp-label {
  font-size: 11px;
  color: var(--text-muted, #64748b);
}

.rp-seg {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.05);
}

.rp-seg-btn {
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary, #475569);
  cursor: pointer;
}

.rp-seg-btn.is-active {
  background: #ffffff;
  color: #0f172a;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.rp-seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.rp-toggle-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 8px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 8px;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary, #0f172a);
  cursor: pointer;
}

.rp-switch {
  position: relative;
  width: 28px;
  height: 16px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.18);
  transition: background-color 0.15s ease;
}

.rp-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.15s ease;
}

.rp-switch.is-on {
  background: #2563eb;
}

.rp-switch.is-on::after {
  transform: translateX(12px);
}

.rp-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rp-menu-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  color: var(--text-primary, #0f172a);
  text-align: left;
  cursor: pointer;
}

.rp-menu-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.055);
}

.rp-menu-btn.is-selected {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
  font-weight: 600;
}

.rp-menu-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.rp-menu-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.rp-menu-ico {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: currentColor;
}

.rp-kbd {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}
</style>
