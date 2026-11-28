<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { AMAP_BASEMAP_OPTIONS, DEFAULT_BASEMAP_STYLE } from '../config/basemaps.js'

// 仿照高德地图右下角图层切换器：
// - 放置于地图右下角放大（+ / -）按钮正上方；
// - 面板展开态 panelOpen 为组件内部状态；底图风格、底图显隐与路网注记开关统一由父组件持有。

const props = defineProps({
  activeStyle: {
    type: String,
    default: DEFAULT_BASEMAP_STYLE,
  },
  basemapVisible: {
    type: Boolean,
    default: true,
  },
  roadNetVisible: {
    type: Boolean,
    default: true,
  },
  is3dMode: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-style',
  'toggle-basemap',
  'toggle-road-net',
  'toggle-3d',
])

const rootEl = ref(null)
const panelOpen = ref(false)

const activeOption = computed(() => (
  AMAP_BASEMAP_OPTIONS.find(item => item.id === props.activeStyle) || AMAP_BASEMAP_OPTIONS[0]
))

const triggerShortLabel = computed(() => (
  props.basemapVisible ? activeOption.value.shortLabel : '无底图'
))

const roadNetDisabled = computed(() => (
  !props.basemapVisible || !activeOption.value.supportsRoadNet
))

const roadNetChecked = computed(() => (
  props.basemapVisible
    ? (activeOption.value.supportsRoadNet ? props.roadNetVisible : true)
    : false
))

function togglePanel() {
  panelOpen.value = !panelOpen.value
}

function closePanel() {
  panelOpen.value = false
}

function handleSelectStyle(styleId) {
  emit('select-style', styleId)
}

function handleDocumentClick(event) {
  if (!panelOpen.value || !rootEl.value) return
  if (!rootEl.value.contains(event.target)) {
    closePanel()
  }
}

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
  <div ref="rootEl" class="basemap-switcher">
    <!-- 向左侧展开的高德风格底图抽屉面板 -->
    <section
      v-if="panelOpen"
      id="amap-basemap-drawer"
      class="switcher-drawer"
      aria-label="地图底图图层切换"
    >
      <header class="drawer-head">
        <div class="drawer-head-left">
          
          
        </div>
        <button
          type="button"
          class="drawer-close-btn"
          aria-label="关闭地图图层切换"
          @click="closePanel"
        >
          ×
        </button>
      </header>

      <div class="style-card-grid" role="radiogroup" aria-label="选择高德底图类型">
        <button
          v-for="option in AMAP_BASEMAP_OPTIONS"
          :key="option.id"
          type="button"
          role="radio"
          class="style-card"
          :class="{
            'is-active': props.basemapVisible && props.activeStyle === option.id,
          }"
          :aria-checked="props.basemapVisible && props.activeStyle === option.id"
          :title="option.description"
          @click="handleSelectStyle(option.id)"
        >
          <span class="thumb-canvas" :class="`thumb-${option.id}`" aria-hidden="true">
            <!-- 素雅规划底图微缩预览 -->
            <svg v-if="option.id === 'light'" viewBox="0 0 76 54" fill="none">
              <rect width="76" height="54" fill="#eef2f6" />
              <path d="M0 15h76M0 36h76M22 0v54M52 0v54" stroke="#ffffff" stroke-width="3.2" />
              <path d="M-4 45 78 10" stroke="#cbd5e1" stroke-width="2.2" />
              <rect x="6" y="4" width="12" height="8" rx="1.5" fill="#e2e8f0" />
              <rect x="56" y="20" width="14" height="12" rx="1.5" fill="#dbeafe" />
              <polygon points="37,16 44,20 44,28 37,32 30,28 30,20" fill="#93c5fd" fill-opacity="0.55" stroke="#2563eb" stroke-width="0.9" />
            </svg>

            <!-- 高德原色标准地图微缩预览 -->
            <svg v-else-if="option.id === 'standard'" viewBox="0 0 76 54" fill="none">
              <rect width="76" height="54" fill="#f7f5ee" />
              <path d="M52 0c-3 14 4 22 1 36-1 6-6 12-9 18h14c3-8 6-14 6-22 0-12-4-20-2-32H52Z" fill="#bae6fd" />
              <rect x="5" y="5" width="18" height="13" rx="2.5" fill="#bbf7d0" />
              <rect x="29" y="34" width="15" height="12" rx="2" fill="#dcfce7" />
              <path d="M0 24h76M25 0v54" stroke="#ffffff" stroke-width="3.6" />
              <path d="M0 24h76" stroke="#f59e0b" stroke-width="1.9" />
              <path d="M25 0v54" stroke="#fbbf24" stroke-width="1.5" />
              <path d="M0 44 76 9" stroke="#ffffff" stroke-width="2.2" />
            </svg>

            <!-- 高德高清卫星影像微缩预览 -->
            <svg v-else-if="option.id === 'satellite'" viewBox="0 0 76 54" fill="none">
              <rect width="76" height="54" fill="#23372c" />
              <path d="M0 0h34l-6 26H0V0Z" fill="#2e4a38" />
              <path d="M36 0h40v22l-26 6-14-28Z" fill="#35523f" />
              <path d="M0 28h28l10 26H0V28Z" fill="#3f4d3b" />
              <path d="M40 28h36v26H48L40 28Z" fill="#263c33" />
              <path d="M54 0c-4 18 2 31-5 54h8c6-20 2-35 5-54h-8Z" fill="#1b3a4b" />
              <path d="M0 27h76M31 0v54" stroke="#e2e8f0" stroke-opacity="0.6" stroke-width="1.4" />
              <path d="M0 27h76" stroke="#fde68a" stroke-opacity="0.55" stroke-width="0.9" />
            </svg>

            <!-- 高德纯净路网（无商业文字）微缩预览 -->
            <svg v-else viewBox="0 0 76 54" fill="none">
              <rect width="76" height="54" fill="#f3f7fb" />
              <rect x="6" y="6" width="16" height="12" rx="2" fill="#e0f2fe" />
              <rect x="52" y="33" width="18" height="13" rx="2" fill="#e2f1ea" />
              <path d="M0 19h76M0 39h76M24 0v54M50 0v54" stroke="#ffffff" stroke-width="3.6" />
              <path d="M0 19h76M24 0v54" stroke="#93c5fd" stroke-width="1.2" />
              <path d="M0 46 76 12" stroke="#cbd5e1" stroke-width="1.5" />
            </svg>

            <span
              v-if="props.basemapVisible && props.activeStyle === option.id"
              class="active-check"
            >
              ✓
            </span>
          </span>

          <span class="style-card-label">{{ option.label }}</span>
        </button>
      </div>

      <footer class="drawer-footer">
        <label
          class="drawer-checkbox"
          :class="{ 'is-disabled': roadNetDisabled }"
          :title="activeOption.supportsRoadNet ? '在卫星影像或纯净路网上叠加高德道路与地名标注' : '当前底图已内置路网与标注'"
        >
          <input
            type="checkbox"
            :checked="roadNetChecked"
            :disabled="roadNetDisabled"
            @change="emit('toggle-road-net')"
          />
          <span>路网标注</span>
          <span v-if="props.basemapVisible && !activeOption.supportsRoadNet" class="checkbox-hint">
            已内置
          </span>
        </label>

        <label class="drawer-checkbox" title="切换仿高德 3D 倾斜视角并展示 3D 建筑物白模图层">
          <input
            type="checkbox"
            :checked="props.is3dMode"
            @change="emit('toggle-3d')"
          />
          <span>3D 建筑</span>
        </label>

        <label class="drawer-checkbox" title="切换地图底图显示或隐藏">
          <input
            type="checkbox"
            :checked="props.basemapVisible"
            @change="emit('toggle-basemap')"
          />
          <span>显示底图</span>
        </label>
      </footer>
    </section>

    <!-- 右下角触发按钮（仿高德双层缩略图卡样式，位于放大按钮正上方） -->
    <button
      type="button"
      class="switcher-trigger"
      :class="{
        'is-open': panelOpen,
        'is-dark-thumb': props.basemapVisible && activeOption.isDark,
        'is-hidden-basemap': !props.basemapVisible,
      }"
      :title="`切换地图图层（当前：${props.basemapVisible ? activeOption.label : '无底图'}）`"
      aria-label="切换地图图层"
      :aria-expanded="panelOpen"
      aria-controls="amap-basemap-drawer"
      @click="togglePanel"
    >
      <span class="trigger-preview" :class="props.basemapVisible ? `thumb-${activeOption.id}` : 'thumb-none'" aria-hidden="true">
        <svg v-if="!props.basemapVisible" viewBox="0 0 38 38" fill="none">
          <rect width="38" height="38" fill="#f1f5f9" />
          <path d="M9 19h20M19 9v20" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="3 2" />
        </svg>
        <svg v-else-if="activeOption.id === 'satellite'" viewBox="0 0 38 38" fill="none">
          <rect width="38" height="38" fill="#23372c" />
          <path d="M0 0h19l-4 18H0V0Z" fill="#32503e" />
          <path d="M21 0h17v18l-13 3L21 0Z" fill="#3a5945" />
          <path d="M0 19h38M18 0v38" stroke="#e2e8f0" stroke-opacity="0.65" stroke-width="1.3" />
        </svg>
        <svg v-else-if="activeOption.id === 'standard'" viewBox="0 0 38 38" fill="none">
          <rect width="38" height="38" fill="#f7f5ee" />
          <rect x="4" y="4" width="11" height="9" rx="2" fill="#bbf7d0" />
          <rect x="24" y="4" width="10" height="22" rx="2" fill="#bae6fd" />
          <path d="M0 18h38M17 0v38" stroke="#ffffff" stroke-width="3" />
          <path d="M0 18h38" stroke="#f59e0b" stroke-width="1.5" />
        </svg>
        <svg v-else-if="activeOption.id === 'clean'" viewBox="0 0 38 38" fill="none">
          <rect width="38" height="38" fill="#f3f7fb" />
          <rect x="4" y="4" width="10" height="9" rx="1.5" fill="#e0f2fe" />
          <path d="M0 16h38M16 0v38" stroke="#ffffff" stroke-width="3" />
          <path d="M0 16h38M16 0v38" stroke="#93c5fd" stroke-width="1.1" />
        </svg>
        <svg v-else viewBox="0 0 38 38" fill="none">
          <rect width="38" height="38" fill="#eef2f6" />
          <path d="M0 14h38M14 0v38" stroke="#ffffff" stroke-width="2.8" />
          <path d="M-2 30 40 8" stroke="#cbd5e1" stroke-width="1.8" />
          <polygon points="22,12 27,15 27,21 22,24 17,21 17,15" fill="#93c5fd" fill-opacity="0.6" stroke="#2563eb" stroke-width="0.9" />
        </svg>
      </span>
      <span class="trigger-badge">{{ triggerShortLabel }}</span>
    </button>
  </div>
</template>

<style scoped>
.basemap-switcher {
  position: relative;
  display: flex;
  align-items: flex-end;
}

/* 高德经典右下角微缩卡按钮：宽 38px，与下方缩放条右对齐并配底层叠影 */
.switcher-trigger {
  position: relative;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1.5px solid rgba(255, 255, 255, 0.96);
  border-radius: 8px;
  background: #ffffff;
  box-shadow:
    0 3px 10px rgba(15, 23, 42, 0.18),
    0 0 0 1px rgba(148, 163, 184, 0.45);
  cursor: pointer;
  overflow: hidden;
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
}

.switcher-trigger:hover {
  transform: translateY(-1px);
  border-color: #2563eb;
  box-shadow:
    0 6px 14px rgba(15, 23, 42, 0.2),
    0 0 0 1px rgba(37, 99, 235, 0.35);
}

.switcher-trigger.is-open {
  border-color: #2563eb;
  box-shadow:
    0 0 0 2px rgba(37, 99, 235, 0.22),
    0 6px 16px rgba(15, 23, 42, 0.2);
}

.trigger-preview {
  display: block;
  width: 100%;
  height: 100%;
}

.trigger-preview svg {
  display: block;
  width: 100%;
  height: 100%;
}

.trigger-badge {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 1px 0 2px;
  background: rgba(15, 23, 42, 0.62);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.15;
  text-align: center;
  letter-spacing: 0.02em;
}

.switcher-trigger.is-open .trigger-badge {
  background: rgba(37, 99, 235, 0.9);
}

/* 向左展开的 Felt 雾化玻璃底图抽屉面板 */
.switcher-drawer {
  position: absolute;
  right: calc(100% + 10px);
  bottom: 0;
  z-index: 25;
  width: 344px;
  padding: 10px 12px 9px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  border-radius: 13px;
  background: var(--felt-surface-strong, rgba(255, 255, 255, 0.78));
  box-shadow: var(--felt-shadow);
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
}

.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.drawer-head-left {
  display: flex;
  align-items: center;
  gap: 7px;
}

.drawer-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
}

.drawer-active-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  font-size: 10.5px;
  font-weight: 600;
  color: #2563eb;
}

.drawer-close-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: #64748b;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.drawer-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

/* 4 列高德风格缩略图选择卡 */
.style-card-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
}

.style-card {
  display: flex;
  flex-direction: column;
  padding: 0;
  border: 1.5px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.15s ease, transform 0.15s ease, box-shadow 0.15s ease;
}

.style-card:hover {
  border-color: #94a3b8;
  transform: translateY(-1px);
}

.style-card.is-active {
  border-color: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.16);
}

.thumb-canvas {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 76 / 52;
  overflow: hidden;
}

.thumb-canvas svg {
  display: block;
  width: 100%;
  height: 100%;
}

.active-check {
  position: absolute;
  top: 3px;
  right: 3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #2563eb;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.28);
}

.style-card-label {
  display: block;
  padding: 4px 2px;
  background: #f8fafc;
  font-size: 11px;
  font-weight: 600;
  color: #334155;
  text-align: center;
  white-space: nowrap;
}

.style-card.is-active .style-card-label {
  background: #2563eb;
  color: #ffffff;
}

/* 底部附加勾选栏（路网标注 + 底图开关） */
.drawer-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid #f1f5f9;
}

.drawer-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: #334155;
  cursor: pointer;
  user-select: none;
}

.drawer-checkbox input {
  margin: 0;
  accent-color: #2563eb;
  cursor: pointer;
}

.drawer-checkbox.is-disabled {
  color: #94a3b8;
  cursor: default;
}

.drawer-checkbox.is-disabled input {
  cursor: default;
}

.checkbox-hint {
  padding: 0 4px;
  border-radius: 4px;
  background: #f1f5f9;
  font-size: 10px;
  color: #64748b;
}
</style>
