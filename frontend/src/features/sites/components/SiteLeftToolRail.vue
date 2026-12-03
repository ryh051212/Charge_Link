<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MEASURE_TOOL_OPTIONS } from '../../map/models/mapMeasure.js'
import { POI_CATEGORIES } from '../../map/models/poiLayers.js'

// Felt 风格「新增选址」左侧固定极细图标栏（44px 宽，固定贴靠左上角工作区）：
// 与左侧候选面板（SiteLeftIsland）严格互斥：展开候选面板时收起工具浮层，打开工具浮层时自动收起候选面板。

const props = defineProps({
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
      stationsVisible: true,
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
})

const emit = defineEmits([
  'toggle-left-island',
  'close-left-island',
  'change-map-mode',
  'change-contour-view-mode',
  'toggle-demand-hex',
  'toggle-service-voronoi',
  'toggle-roads',
  'toggle-stations',
  'toggle-poi-visible',
  'toggle-poi-category',
  'reset-site-view',
  'select-measure-tool',
  'clear-measurements',
  'open-site-plans',
  'export-site-plan',
])

const openPanel = ref('') // '' | 'layers' | 'measure' | 'export'
const railRef = ref(null)

const hasLayerActive = computed(() => (
  props.siteMapMode === 'coverage_gain'
  || props.layerState?.showDemandHex
  || props.layerState?.showServiceVoronoi
  || props.layerState?.showRoads
  || props.layerState?.poiVisible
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

function handleToggleLeftIsland() {
  if (!props.leftIslandOpen) {
    openPanel.value = ''
  }
  emit('toggle-left-island')
}

function togglePanel(name) {
  const next = openPanel.value === name ? '' : name
  if (next && props.leftIslandOpen) {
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
    aria-label="选址左侧固定工具栏"
  >
    <!-- 1. 候选站点显示 -->
    <div class="rail-item-wrap">
      <button
        type="button"
        class="rail-btn"
        :class="{ 'is-active': props.leftIslandOpen }"
        :aria-pressed="props.leftIslandOpen"
        title="显示 / 收起候选站点面板"
        aria-label="候选站点显示"
        @click="handleToggleLeftIsland"
      >
        <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <rect x="2.6" y="3.2" width="12.8" height="11.6" rx="2.4" stroke="currentColor" stroke-width="1.45" />
          <path d="M6.8 3.2v11.6M9.6 7h3.2M9.6 10.6h3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
      </button>
    </div>

    <span class="rail-sep" aria-hidden="true"></span>

    <!-- 2. 图层显示 -->
    <div class="rail-item-wrap">
      <button
        type="button"
        class="rail-btn"
        :class="{ 'is-active': openPanel === 'layers' || hasLayerActive }"
        :aria-expanded="openPanel === 'layers'"
        title="图层与视图显示控制"
        aria-label="图层显示"
        @click="togglePanel('layers')"
      >
        <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.6 2.8 6 9 9.4 15.2 6 9 2.6Z" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round" />
          <path d="M2.8 9.2 9 12.6l6.2-3.4M2.8 12.4 9 15.8l6.2-3.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>

      <div v-if="openPanel === 'layers'" class="rail-popover is-layers-popover" role="dialog" aria-label="图层显示设置">
        <div class="rp-head">
          <span class="rp-title">图层显示</span>
          <button type="button" class="rp-link-btn" @click="emit('reset-site-view'), openPanel = ''">
            重置视图
          </button>
        </div>

        <div class="rp-section">
          <div class="rp-label">选址视图模式</div>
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
        </div>

        <div v-if="props.hasSavedRange" class="rp-section">
          <div class="rp-label">缓冲可建区形态</div>
          <div class="rp-seg">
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
              :class="{ 'is-active': props.contourViewMode === 'contour' }"
              @click="emit('change-contour-view-mode', 'contour')"
            >
              等值线
            </button>
          </div>
        </div>

        <div class="rp-divider"></div>

        <div class="rp-section">
          <div class="rp-label">参考分析叠加</div>
          <button
            type="button"
            class="rp-toggle-row"
            :class="{ 'is-active': props.layerState?.showDemandHex }"
            :aria-pressed="Boolean(props.layerState?.showDemandHex)"
            @click="emit('toggle-demand-hex')"
          >
            <span>需求分析 · 六边形热力</span>
            <span class="rp-switch" :class="{ 'is-on': props.layerState?.showDemandHex }" aria-hidden="true"></span>
          </button>
          <button
            type="button"
            class="rp-toggle-row"
            :class="{ 'is-active': props.layerState?.showServiceVoronoi }"
            :aria-pressed="Boolean(props.layerState?.showServiceVoronoi)"
            @click="emit('toggle-service-voronoi')"
          >
            <span>服务分析 · 10分钟泰森区</span>
            <span class="rp-switch" :class="{ 'is-on': props.layerState?.showServiceVoronoi }" aria-hidden="true"></span>
          </button>
          <button
            type="button"
            class="rp-toggle-row"
            :class="{ 'is-active': props.layerState?.showRoads }"
            :aria-pressed="Boolean(props.layerState?.showRoads)"
            @click="emit('toggle-roads')"
          >
            <span>分时道路拥堵（TTI）</span>
            <span class="rp-switch" :class="{ 'is-on': props.layerState?.showRoads }" aria-hidden="true"></span>
          </button>
        </div>

        <div class="rp-divider"></div>

        <div class="rp-section">
          <div class="rp-label">站点与 POI 要素</div>
          <button
            type="button"
            class="rp-toggle-row"
            :class="{ 'is-active': props.layerState?.stationsVisible }"
            :aria-pressed="Boolean(props.layerState?.stationsVisible)"
            @click="emit('toggle-stations')"
          >
            <span>既有充电站点（247座）</span>
            <span class="rp-switch" :class="{ 'is-on': props.layerState?.stationsVisible }" aria-hidden="true"></span>
          </button>
          <button
            type="button"
            class="rp-toggle-row"
            :class="{ 'is-active': props.layerState?.poiVisible }"
            :aria-pressed="Boolean(props.layerState?.poiVisible)"
            @click="emit('toggle-poi-visible')"
          >
            <span>POI 周边设施点位</span>
            <span class="rp-switch" :class="{ 'is-on': props.layerState?.poiVisible }" aria-hidden="true"></span>
          </button>
          <div class="rp-poi-chips">
            <button
              v-for="cat in POI_CATEGORIES"
              :key="cat.id"
              type="button"
              class="rp-poi-chip"
              :class="{ 'is-on': props.layerState?.poiVisible && props.layerState?.enabledPoiCategories?.includes(cat.id) }"
              @click="emit('toggle-poi-category', cat.id)"
            >
              <span class="rp-poi-dot" :style="{ background: cat.color }" aria-hidden="true"></span>
              <span>{{ cat.label }}</span>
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

    <span class="rail-sep" aria-hidden="true"></span>

    <!-- 4. 方案导出 -->
    <div class="rail-item-wrap">
      <button
        type="button"
        class="rail-btn"
        :class="{ 'is-active': openPanel === 'export' }"
        :aria-expanded="openPanel === 'export'"
        title="方案库与导出"
        aria-label="方案导出"
        @click="togglePanel('export')"
      >
        <svg class="rail-ico" viewBox="0 0 18 18" fill="none" aria-hidden="true">
          <path d="M9 2.8v8.4M5.8 8 9 11.2 12.2 8" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" />
          <path d="M3.2 12.2v1.6a1.4 1.4 0 0 0 1.4 1.4h8.8a1.4 1.4 0 0 0 1.4-1.4v-1.6" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" />
        </svg>
      </button>

      <div v-if="openPanel === 'export'" class="rail-popover" role="menu" aria-label="方案管理与导出">
        <div class="rp-head">
          <span class="rp-title">方案与导出</span>
        </div>
        <div class="rp-list">
          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn"
            @click="emit('open-site-plans'), openPanel = ''"
          >
            <span>方案库（保存与检索）</span>
          </button>
          <button
            type="button"
            role="menuitem"
            class="rp-menu-btn"
            :disabled="!props.sitePlanReady"
            @click="emit('export-site-plan'), openPanel = ''"
          >
            <span>{{ props.sitePlanReady ? '导出当前方案 JSON' : '选址落点后可导出' }}</span>
          </button>
        </div>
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
  padding: 5px;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface, rgba(252, 253, 255, 0.78));
  backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  -webkit-backdrop-filter: var(--felt-blur, blur(20px) saturate(170%));
  box-shadow: var(--felt-shadow, 0 8px 24px rgba(15, 23, 42, 0.08));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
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

.rail-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: var(--text-primary, #0f172a);
}

.rail-btn.is-active {
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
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
  width: 248px;
}

.rp-divider {
  height: 1px;
  background: rgba(15, 23, 42, 0.07);
}

.rp-poi-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 2px;
}

.rp-poi-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: transparent;
  font-size: 11px;
  color: var(--text-secondary, #64748b);
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}

.rp-poi-chip.is-on {
  background: rgba(37, 99, 235, 0.08);
  border-color: rgba(37, 99, 235, 0.3);
  color: #1d4ed8;
  font-weight: 500;
}

.rp-poi-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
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
