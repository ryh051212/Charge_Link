<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { buildSearchSuggestions } from '../models/gridDemand.js'

// 地图左上角「分析定位」搜索联想框组件（执行顺序 ①→④）：
// ① 接收父组件 DemandMapCard 传入的 hexGridWgs84、spatialIndex 与 demandSnapshot；
// ② 用户聚焦或输入关键字 → suggestions 计算属性调用 buildSearchSuggestions() 实时算出前 5 条联想；
// ③ 用户点击某条候选或按 Enter → chooseSuggestion() 回填标题并收起下拉；
// ④ 通过 emit('select-suggestion', item) 交给 DemandMapCard 完成选中网格 + 飞行定位。

const props = defineProps({
  // 当前生成的 WGS84 正六边形网格集合，供按网格编号匹配中心点与几何摘要
  hexGridWgs84: {
    type: Object,
    default: null,
  },
  // 点落网格时顺带构建的可检索点位索引（含充电站与五类 POI 及其归属 gridId）
  spatialIndex: {
    type: Object,
    default: null,
  },
  // 当前日型与时段下的相对需求快照，用于在联想副标题展示所属网格实时需求指数
  demandSnapshot: {
    type: Object,
    default: null,
  },
  // 底图尚未就绪时禁用搜索，避免触发无效飞行定位
  disabled: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  // 选中某条联想结果时向 DemandMapCard 上抛条目（包含目标坐标 lng/lat 与可选 gridSummary）
  'select-suggestion',
])

// rootEl：组件根 DOM 引用，用于判断点击是否落在组件外部以自动收起下拉
const rootEl = ref(null)
// inputEl：输入框 DOM 引用，用于在点「× 清空」后重新聚焦输入
const inputEl = ref(null)
// query：用户当前输入的搜索关键字（与 <input v-model="query"> 双向绑定）
const query = ref('')
// dropdownOpen：联想下拉列表是否处于展开状态（true 展开，false 收起）
const dropdownOpen = ref(false)
// activeIndex：当前键盘 ↑↓ 或鼠标悬停高亮的联想项下标（-1 表示尚未选中任何一条）
const activeIndex = ref(-1)

// 【① 实时计算联想列表】依赖 query / hexGridWgs84 / spatialIndex / demandSnapshot；数据未就绪时返回空数组，最多取前 5 条
const suggestions = computed(() => {
  if (!props.hexGridWgs84 && !props.spatialIndex) return []
  return buildSearchSuggestions(query.value, {
    hexGridWgs84: props.hexGridWgs84,
    spatialIndex: props.spatialIndex,
    demandSnapshot: props.demandSnapshot,
    limit: 5,
  })
})

// 【② 下标越界保护】每当 suggestions 列表变化时修正 activeIndex，防止列表变短后按 Enter 命中越界下标
watch(suggestions, list => {
  if (!list.length) {
    activeIndex.value = -1
  } else if (activeIndex.value >= list.length) {
    activeIndex.value = 0
  }
})

// 【交互 1：聚焦输入框】若底图未禁用则展开下拉列表（空关键字时直接展示高需求推荐网格）
function openDropdown() {
  if (props.disabled) return
  dropdownOpen.value = true
}

// 【交互 2：收起下拉】关闭列表并清空键盘高亮下标
function closeDropdown() {
  dropdownOpen.value = false
  activeIndex.value = -1
}

// 【交互 3：输入字符】保持下拉展开，并默认预高亮第 1 条（下标 0）以便用户直接按 Enter 定位
function handleInput() {
  dropdownOpen.value = true
  activeIndex.value = suggestions.value.length > 0 ? 0 : -1
}

// 【交互 4：清空搜索】重置关键字与高亮下标、保持下拉展开，并重新聚焦输入框
function clearQuery() {
  query.value = ''
  activeIndex.value = -1
  dropdownOpen.value = true
  inputEl.value?.focus()
}

// 【交互 5：确认选中条目】1. 空值保护 → 2. 把标题回填进输入框 → 3. 收起下拉 → 4. 上抛给 DemandMapCard 联动选格并飞行
function chooseSuggestion(item) {
  if (!item) return
  query.value = item.title
  closeDropdown()
  emit('select-suggestion', item)
}

// 【交互 6：键盘导航】1. 未展开时按 ↓/↑ 先展开 → 2. Esc 收起 → 3. ↓/↑ 循环移动高亮 → 4. Enter 确认当前高亮项（默认第 1 条）
function handleKeydown(event) {
  if (!dropdownOpen.value && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    openDropdown()
    return
  }
  if (!dropdownOpen.value) return

  if (event.key === 'Escape') {
    event.preventDefault()
    closeDropdown()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (!suggestions.value.length) return
    activeIndex.value = (activeIndex.value + 1) % suggestions.value.length
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (!suggestions.value.length) return
    activeIndex.value = (activeIndex.value - 1 + suggestions.value.length) % suggestions.value.length
    return
  }
  if (event.key === 'Enter' && suggestions.value.length > 0) {
    event.preventDefault()
    const target = suggestions.value[activeIndex.value >= 0 ? activeIndex.value : 0]
    chooseSuggestion(target)
  }
}

// 【交互 7：点外部关闭】监听全局 click；若点击目标不在本组件 rootEl 内，则收起下拉列表
function handleDocumentClick(event) {
  if (!dropdownOpen.value || !rootEl.value) return
  if (!rootEl.value.contains(event.target)) {
    closeDropdown()
  }
}

// 【生命周期 1：挂载】向 document 注册外部点击监听，用来在点击地图空白处时收起下拉框
onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
})

// 【生命周期 2：卸载】移除 document 全局点击监听，防止组件销毁后内存泄漏或报错
onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick)
})
</script>

<template>
  <div ref="rootEl" class="map-search-control">
    <div class="search-input-wrap" :class="{ 'is-open': dropdownOpen }">
      <svg class="search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="4.6" stroke="currentColor" stroke-width="1.35" />
        <path d="m10.5 10.5 3.2 3.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      </svg>

      <input
        ref="inputEl"
        v-model="query"
        type="text"
        class="search-input"
        role="combobox"
        autocomplete="off"
        aria-label="搜索网格或地点名称"
        placeholder="搜索网格 / 地点名称…"
        aria-autocomplete="list"
        :aria-expanded="dropdownOpen"
        aria-controls="map-search-suggestion-list"
        :disabled="props.disabled"
        @focus="openDropdown"
        @input="handleInput"
        @keydown="handleKeydown"
      />

      <button
        v-if="query"
        type="button"
        class="search-clear-btn"
        title="清空搜索"
        aria-label="清空搜索"
        @click="clearQuery"
      >
        ×
      </button>
    </div>

    <div
      v-if="dropdownOpen"
      id="map-search-suggestion-list"
      class="search-suggestions"
      role="listbox"
      aria-label="搜索联想结果"
    >
      <p v-if="suggestions.length === 0" class="suggestions-empty">
        未找到匹配网格或地点
      </p>

      <button
        v-for="(item, index) in suggestions"
        :key="item.key"
        type="button"
        role="option"
        class="suggestion-item"
        :class="{ 'is-active': index === activeIndex }"
        :aria-selected="index === activeIndex"
        @mouseenter="activeIndex = index"
        @click="chooseSuggestion(item)"
      >
        <!-- 功能类型符号插槽：纯 SVG 图标区分网格、充电站与五类 POI，不堆叠文字角标 -->
        <span
          class="suggestion-symbol"
          :style="{ '--symbol-color': item.badgeColor }"
          :title="item.badgeLabel"
          :aria-label="item.badgeLabel"
        >
          <!-- 网格：正六边形 -->
          <svg v-if="item.iconKey === 'grid'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <polygon
              points="13.5,8 10.75,3.2 5.25,3.2 2.5,8 5.25,12.8 10.75,12.8"
              stroke="currentColor"
              stroke-width="1.4"
              fill="currentColor"
              fill-opacity="0.14"
            />
          </svg>

          <!-- 充电站：闪电符号 -->
          <svg v-else-if="item.iconKey === 'station'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M9.1 1.8 4.2 8.8h3.4l-.8 5.4 5-7.1H8.4l.7-5.3Z"
              stroke="currentColor"
              stroke-width="1.25"
              stroke-linejoin="round"
              fill="currentColor"
              fill-opacity="0.16"
            />
          </svg>

          <!-- 居住：房屋 -->
          <svg v-else-if="item.iconKey === 'residential'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 7.6 8 3l5.5 4.6v5.2a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8V7.6Z"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linejoin="round"
            />
            <path d="M6.4 13.6V9.8h3.2v3.8" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
          </svg>

          <!-- 工作：公文包 -->
          <svg v-else-if="item.iconKey === 'work'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2.2" y="5" width="11.6" height="8.2" rx="1.4" stroke="currentColor" stroke-width="1.3" />
            <path
              d="M5.8 5V3.6a1 1 0 0 1 1-1h2.4a1 1 0 0 1 1 1V5M2.2 8.4h11.6"
              stroke="currentColor"
              stroke-width="1.25"
            />
          </svg>

          <!-- 购物：购物袋 -->
          <svg v-else-if="item.iconKey === 'commercial'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.2 5.6h9.6l-.7 7.6a1 1 0 0 1-1 .9H4.9a1 1 0 0 1-1-.9l-.7-7.6Z"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linejoin="round"
            />
            <path d="M5.6 5.6V4.4a2.4 2.4 0 0 1 4.8 0v1.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          </svg>

          <!-- 休闲：叶片/公园 -->
          <svg v-else-if="item.iconKey === 'leisure'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M12.8 3.2C7.4 3.2 3.8 6.3 3.8 11.4c2.8.4 6.2-.5 8-3 .9-1.3 1.2-3.1 1-5.2Z"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linejoin="round"
            />
            <path d="M3.2 13c1.8-2.1 4-4 6.7-5.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
          </svg>

          <!-- 公共服务：服务十字徽章 -->
          <svg v-else-if="item.iconKey === 'public_service'" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="5.6" stroke="currentColor" stroke-width="1.3" />
            <path d="M8 5.2v5.6M5.2 8h5.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          </svg>

          <!-- 其他未知 POI 兜底符号 -->
          <svg v-else viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="3.5" fill="currentColor" />
          </svg>
        </span>

        <span class="suggestion-text">
          <strong class="suggestion-title">{{ item.title }}</strong>
          <small class="suggestion-sub">{{ item.subtitle }}</small>
        </span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.map-search-control {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 6;
  width: 256px;
}

.search-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  height: 34px;
  border: 1px solid #cbd5e1;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
  backdrop-filter: blur(4px);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.search-input-wrap.is-open,
.search-input-wrap:focus-within {
  border-color: #0284c7;
  box-shadow: 0 4px 12px rgba(2, 132, 199, 0.16);
}

.search-icon {
  position: absolute;
  left: 10px;
  width: 14px;
  height: 14px;
  color: #64748b;
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 100%;
  padding: 0 28px 0 31px;
  border: none;
  border-radius: 9px;
  background: transparent;
  font-size: 12.5px;
  color: #0f172a;
  outline: none;
}

.search-input::placeholder {
  color: #94a3b8;
}

.search-clear-btn {
  position: absolute;
  right: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: #e2e8f0;
  color: #475569;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.search-clear-btn:hover {
  background: #cbd5e1;
  color: #0f172a;
}

.search-suggestions {
  margin-top: 5px;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.98);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
  overflow: hidden;
}

.suggestions-empty {
  margin: 0;
  padding: 10px 12px;
  font-size: 12px;
  color: #64748b;
  text-align: center;
}

.suggestion-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 7px 10px;
  border: none;
  border-bottom: 1px solid #f1f5f9;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease;
}

.suggestion-item:last-child {
  border-bottom: none;
}

.suggestion-item:hover,
.suggestion-item.is-active {
  background: #f0f9ff;
}

.suggestion-symbol {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--symbol-color, #0f766e) 12%, #ffffff);
  color: var(--symbol-color, #0f766e);
}

.suggestion-symbol svg {
  width: 14px;
  height: 14px;
}

.suggestion-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.suggestion-title {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggestion-sub {
  font-size: 10.5px;
  color: #64748b;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
