<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

// 图层组织下拉面板组件：
// - 面板开关 panelOpen 仅影响自身下拉展开态，作为组件内部私有状态；
// - 各类地图图层显隐、POI 分类筛选属于画布真实状态，统一通过 props 读取并 emit 给父组件修改。

const props = defineProps({
  basemapVisible: {
    type: Boolean,
    required: true,
  },
  basemapLabel: {
    type: String,
    default: '素雅规划',
  },
  boundaryVisible: {
    type: Boolean,
    required: true,
  },
  hexGridVisible: {
    type: Boolean,
    required: true,
  },
  poiVisible: {
    type: Boolean,
    required: true,
  },
  stationsVisible: {
    type: Boolean,
    default: true,
  },
  stationsLoading: {
    type: Boolean,
    default: false,
  },
  stationsError: {
    type: String,
    default: '',
  },
  totalStationCount: {
    type: Number,
    default: 0,
  },
  poiLoading: {
    type: Boolean,
    default: false,
  },
  poiError: {
    type: String,
    default: '',
  },
  poiCategories: {
    type: Array,
    required: true,
  },
  totalPoiCount: {
    type: Number,
    default: 0,
  },
})

const emit = defineEmits([
  'toggle-basemap',
  'toggle-boundary',
  'toggle-hex-grid',
  'toggle-stations',
  'retry-stations',
  'toggle-poi-all',
  'toggle-poi-category',
  'retry-pois',
])

const rootEl = ref(null)
const panelOpen = ref(false)

// 统计当前已启用了多少类 POI，用于按钮旁或分组旁简明展示（总开关关闭时显示 0 类）
const activePoiCategoryCount = computed(() => (
  props.poiVisible ? props.poiCategories.filter(item => item.visible).length : 0
))

function togglePanel() {
  panelOpen.value = !panelOpen.value
}

function closePanel() {
  panelOpen.value = false
}

// 点击组件外部区域时自动收起图层面板
function handleDocumentClick(event) {
  if (!panelOpen.value || !rootEl.value) return
  if (!rootEl.value.contains(event.target)) {
    closePanel()
  }
}

// 按下 Esc 键时关闭图层面板
function handleDocumentKeydown(event) {
  if (event.key === 'Escape' && panelOpen.value) {
    closePanel()
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('keydown', handleDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('keydown', handleDocumentKeydown)
})
</script>

<template>
  <div ref="rootEl" class="layer-control">
    <button
      type="button"
      class="layer-trigger"
      :class="{ 'is-open': panelOpen }"
      aria-label="图层组织"
      :aria-expanded="panelOpen"
      aria-controls="demand-map-layer-panel"
      @click="togglePanel"
    >
      <svg class="layer-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2 14 5.2 8 8.4 2 5.2 8 2Z"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linejoin="round"
        />
        <path
          d="M2.4 8.2 8 11.2 13.6 8.2M2.4 10.9 8 13.9 13.6 10.9"
          stroke="currentColor"
          stroke-width="1.3"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      
      <span class="caret" aria-hidden="true">▾</span>
    </button>

    <section
      v-if="panelOpen"
      id="demand-map-layer-panel"
      class="layer-panel"
      aria-label="图层组织面板"
    >
      <header class="panel-header">
        <strong class="panel-title">图层组织</strong>
        <button
          type="button"
          class="panel-close-btn"
          aria-label="关闭图层组织"
          @click="closePanel"
        >
          ×
        </button>
      </header>

      <div class="panel-section">
        <div class="section-heading">空间底图与参考单元</div>
        <div class="layer-grid">
          <label class="layer-item" :class="{ 'is-checked': props.boundaryVisible }">
            <input
              type="checkbox"
              :checked="props.boundaryVisible"
              @change="emit('toggle-boundary')"
            />
            <span>魏都区边界</span>
          </label>

          <label class="layer-item" :class="{ 'is-checked': props.hexGridVisible }">
            <input
              type="checkbox"
              :checked="props.hexGridVisible"
              @change="emit('toggle-hex-grid')"
            />
            <span>六边形网格</span>
          </label>

          <label class="layer-item" :class="{ 'is-checked': props.basemapVisible }">
            <input
              type="checkbox"
              :checked="props.basemapVisible"
              @change="emit('toggle-basemap')"
            />
            <span>底图 · {{ props.basemapLabel }}</span>
          </label>

          <label class="layer-item" :class="{ 'is-checked': props.stationsVisible }">
            <input
              type="checkbox"
              :checked="props.stationsVisible"
              :disabled="props.stationsLoading"
              @change="emit('toggle-stations')"
            />
            <span>充电站点 ({{ props.totalStationCount || '—' }})</span>
          </label>
        </div>

        <div v-if="props.stationsError" class="poi-error-box station-error-box" role="alert">
          <span>{{ props.stationsError }}</span>
          <button type="button" class="retry-btn" @click="emit('retry-stations')">
            重试
          </button>
        </div>
      </div>

      <div class="panel-section">
        <div class="section-heading-row">
          <label class="poi-master-toggle">
            <input
              type="checkbox"
              :checked="props.poiVisible"
              :disabled="props.poiLoading"
              @change="emit('toggle-poi-all')"
            />
            <span>POI 点位图层</span>
          </label>
          <span class="section-meta">
            <template v-if="props.poiLoading">加载中…</template>
            <template v-else-if="props.totalPoiCount > 0">
              {{ activePoiCategoryCount }}/{{ props.poiCategories.length }} 类 · {{ props.totalPoiCount }} 点
            </template>
            <template v-else>待加载</template>
          </span>
        </div>

        <div v-if="props.poiError" class="poi-error-box" role="alert">
          <span>{{ props.poiError }}</span>
          <button type="button" class="retry-btn" @click="emit('retry-pois')">
            重试
          </button>
        </div>

        <div class="poi-category-list" role="group" aria-label="POI 分类显示开关">
          <label
            v-for="cat in props.poiCategories"
            :key="cat.id"
            class="poi-category-item"
            :class="{
              'is-checked': props.poiVisible && cat.visible,
              'is-disabled': props.poiLoading,
            }"
          >
            <input
              type="checkbox"
              :checked="props.poiVisible && cat.visible"
              :disabled="props.poiLoading"
              @change="emit('toggle-poi-category', cat.id)"
            />
            <span
              class="category-dot"
              :style="{ backgroundColor: cat.color }"
              aria-hidden="true"
            ></span>
            <span class="category-label">{{ cat.label }}</span>
            <span class="category-count">{{ cat.count ?? '—' }}</span>
          </label>
        </div>

        <p class="panel-note">
          注：记录为区内已采集高德 POI 位置（WGS84 → GCJ-02），不代表人流量或充电次数。
        </p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.layer-control {
  position: relative;
  flex-shrink: 0;
}

.layer-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 5px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  font-size: 14px;
  font-weight: 500;
  color: #334155;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.layer-trigger:hover {
  background: #f8fafc;
  border-color: #94a3b8;
}

.layer-trigger.is-open {
  background: #f0fdfa;
  border-color: #0f766e;
  color: #0f766e;
}

.layer-icon {
  width: 20px;
  height: 14px;
  flex-shrink: 0;
}

.caret {
  font-size: 11px;
  color: #64748b;
}

.layer-panel {
  position: absolute;
  top: 38px;
  right: 0;
  z-index: 20;
  width: 300px;
  padding: 12px 14px;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 10px 25px rgba(15, 23, 42, 0.12);
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 8px;
  border-bottom: 1px solid #f1f5f9;
}

.panel-title {
  font-size: 13px;
  color: #0f172a;
}

.panel-close-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: #64748b;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.panel-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.panel-section {
  margin-top: 12px;
}

.section-heading {
  margin-bottom: 7px;
  font-size: 11px;
  font-weight: 600;
  color: #64748b;
}

.section-heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.poi-master-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  cursor: pointer;
}

.poi-master-toggle input,
.layer-item input,
.poi-category-item input {
  margin: 0;
  accent-color: #0f766e;
  cursor: pointer;
}

.section-meta {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.layer-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.layer-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  font-size: 12px;
  color: #475569;
  cursor: pointer;
}

.layer-item.is-checked {
  border-color: #99f6e4;
  background: #f0fdfa;
  color: #0f766e;
}

.poi-category-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.poi-category-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  font-size: 12px;
  color: #334155;
  cursor: pointer;
}

.poi-category-item.is-checked {
  background: #f8fafc;
  border-color: #cbd5e1;
}

.poi-category-item.is-disabled {
  opacity: 0.55;
  cursor: default;
}

.category-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex-shrink: 0;
}

.category-label {
  flex: 1;
}

.category-count {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.poi-error-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding: 6px 8px;
  border: 1px solid #fecaca;
  border-radius: 6px;
  background: #fef2f2;
  color: #b91c1c;
  font-size: 11px;
}

.station-error-box {
  margin-top: 8px;
  margin-bottom: 0;
}

.retry-btn {
  flex-shrink: 0;
  padding: 2px 8px;
  border: 1px solid #fca5a5;
  border-radius: 4px;
  background: #ffffff;
  color: #b91c1c;
  font-size: 11px;
  cursor: pointer;
}

.panel-note {
  margin: 9px 0 0;
  font-size: 11px;
  line-height: 1.45;
  color: #64748b;
}
</style>
