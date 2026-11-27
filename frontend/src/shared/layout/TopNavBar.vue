<script setup>
import { computed } from 'vue'
import { formatServiceTimeLabel } from '../../features/service/models/serviceNav.js'

// 顶部导航栏展示组件（纯展示层）：
// 只负责接收父组件传入的 props 并渲染界面，用户点击或切换选项时通过 emit 通知父组件，
// 自己不直接修改外部数据，遵守 Vue 单向数据流约定。

// defineProps 声明父组件必须或可选传递进来的所有数据属性及类型校验
const props = defineProps({
  // 当前激活模块的 key（如 'demand' / 'monitoring' / 'sites'）
  activeTab: {
    type: String,
    required: true,
  },
  // 显示在品牌名链接上的路由路径文本（如 '#/planning/overview'）
  routeHash: {
    type: String,
    required: true,
  },
  // 当前选中的日型值（如 'weekday'）
  dayType: {
    type: String,
    required: true,
  },
  // 当前选中的时段值（如 'morning'）
  timePeriod: {
    type: String,
    required: true,
  },
  // 「分析设置」按钮是否处于开启高亮状态，未传时默认为 false
  settingsOpen: {
    type: Boolean,
    default: false,
  },
  // 导航页签配置数组（由父组件传入，保持选项字典集中管理）
  navTabs: {
    type: Array,
    required: true,
  },
  // 日型选项数组
  dayTypeOptions: {
    type: Array,
    required: true,
  },
  // 时段选项数组
  timePeriodOptions: {
    type: Array,
    required: true,
  },
  // 服务监控专用：按日型与时段派生的路网情景标签（{ label, tone, note }）
  roadScenario: {
    type: Object,
    default: null,
  },
  // 服务监控专用：右上角数据口径徽标文案（默认标明为「情景数据」，避免误读为实时监测）
  dataScopeLabel: {
    type: String,
    default: '情景数据',
  },
  // 服务监控专用：数据口径悬停说明
  dataScopeNote: {
    type: String,
    default: '',
  },
  // 服务监控专用：「刷新」按钮的短暂视觉反馈状态
  refreshing: {
    type: Boolean,
    default: false,
  },
})

// defineEmits 声明本组件向外抛出的所有自定义事件名称
const emit = defineEmits([
  // 点击某个导航页签或品牌区时触发，携带目标 tab 的 key
  'select-tab',
  // 切换日型胶囊时触发，携带选中的 value
  'change-day-type',
  // 切换时段滑动条或节点时触发，携带选中的 value
  'change-time-period',
  // 点击「分析设置」按钮时触发
  'toggle-settings',
  // 点击「导出分析」按钮时触发
  'export-analysis',
  // 点击「重置」按钮时触发
  'reset-filters',
  // 服务监控专用：点击「刷新」按钮时触发
  'refresh-service',
])

// 当前是否处于「服务监控」模块，用于按模块切换顶栏情景控件而不影响需求分析原布局
const isMonitoringTab = computed(() => props.activeTab === 'monitoring')

// 当前选中时段在选项数组中的索引（0~3），用于同步横向时间滑动条位置与节点高亮
const activeTimeIndex = computed(() => {
  const idx = props.timePeriodOptions.findIndex(option => option.value === props.timePeriod)
  return idx >= 0 ? idx : 0
})

// 滑动条进度百分比（0% ~ 100%）
const sliderProgressPercent = computed(() => {
  const maxIndex = Math.max(1, props.timePeriodOptions.length - 1)
  return (activeTimeIndex.value / maxIndex) * 100
})

// 监听日型胶囊点击：通知父组件切换工作日/周末
function selectDayType(value) {
  if (value !== props.dayType) {
    emit('change-day-type', value)
  }
}

// 监听时间滑动条拖动或键盘左右切换：将索引映射回时段 value 并上报父组件
function handleTimeSliderInput(event) {
  const idx = Number(event.target.value)
  const matched = props.timePeriodOptions[idx]
  if (matched && matched.value !== props.timePeriod) {
    emit('change-time-period', matched.value)
  }
}

// 点击四个时间节点中的任意一个直接跳到对应时段
function selectTimePeriod(value) {
  if (value !== props.timePeriod) {
    emit('change-time-period', value)
  }
}

// 生成时间节点展示文本：需求分析保持简洁时段名，服务监控在激活节点前加代表时刻（如「09:00 · 上午」）
function getTimeNodeLabel(option) {
  if (!isMonitoringTab.value) return option.label
  return formatServiceTimeLabel(option.value, option.label, props.timePeriod === option.value)
}
</script>

<template>
  <!-- 唯一的顶层 div 容器：整条顶部导航栏都包含在这个 div 内部 -->
  <div class="top-navbar">
    <!-- 左侧区域：包裹品牌标题、分隔线、模块页签和两个下拉筛选框 -->
    <div class="nav-left">
      <!-- 品牌入口链接：保留 href 便于鼠标悬停查看地址；@click.prevent 阻止默认跳转，交由父级 selectTab 统一处理 -->
      <a
        class="brand-block"
        :href="props.routeHash"
        @click.prevent="emit('select-tab', 'demand')"
      >
        <span class="brand-name"><i class="brand-dot" aria-hidden="true"></i>ChargeLink</span>
      </a>

      <!-- 视觉分隔竖线：纯粹用于装饰分隔品牌区与导航页签，aria-hidden="true" 让读屏软件跳过 -->
      <span class="brand-divider" aria-hidden="true"></span>

      <!-- 语义化导航标签：aria-label 给辅助工具说明这是一组模块切换导航 -->
      <nav class="nav-tabs" aria-label="分析模块导航">
        <!-- 循环渲染每个模块按钮；:key 帮助 Vue 精准复用 DOM；:class 与 :aria-current 同步标记当前激活页签 -->
        <button
          v-for="tab in props.navTabs"
          :key="tab.key"
          type="button"
          class="nav-tab"
          :class="{ 'is-active': props.activeTab === tab.key }"
          :aria-current="props.activeTab === tab.key ? 'page' : undefined"
          @click="emit('select-tab', tab.key)"
        >
          {{ tab.label }}
        </button>
      </nav>

      <!-- 研究时段筛选控件组 -->
      <div class="nav-filters" aria-label="研究时段筛选">
        <!-- 工作日/周末横向胶囊：左右各占一半，选中一侧凸起高亮，另一侧暗淡下沉 -->
        <div class="day-capsule" role="radiogroup" aria-label="日型选择">
          <button
            v-for="option in props.dayTypeOptions"
            :key="option.value"
            type="button"
            role="radio"
            class="day-capsule-half"
            :class="props.dayType === option.value ? 'is-raised' : 'is-sunken'"
            :aria-checked="props.dayType === option.value"
            @click="selectDayType(option.value)"
          >
            {{ option.label }}
          </button>
        </div>

        <!-- 一天时间横向滑动条：需求分析配 4 枚 SVG 图标；服务监控在激活节点加代表钟点前缀（如 09:00 · 上午） -->
        <div
          class="time-slider-control"
          :class="{ 'is-monitoring': isMonitoringTab }"
          role="group"
          aria-label="一天时段滑动条"
        >
          <div class="time-track-box">
            <div class="time-track-rail" aria-hidden="true">
              <div
                class="time-track-fill"
                :style="{ width: `${sliderProgressPercent}%` }"
              ></div>
              <span
                v-for="(option, index) in props.timePeriodOptions"
                :key="option.value"
                class="time-track-tick"
                :class="{
                  'is-active': index === activeTimeIndex,
                  'is-passed': index < activeTimeIndex,
                }"
                :style="{
                  left: `${props.timePeriodOptions.length > 1 ? (index / (props.timePeriodOptions.length - 1)) * 100 : 0}%`,
                }"
              ></span>
            </div>

            <input
              type="range"
              class="time-range-input"
              aria-label="时段选择"
              :min="0"
              :max="Math.max(0, props.timePeriodOptions.length - 1)"
              :step="1"
              :value="activeTimeIndex"
              @input="handleTimeSliderInput"
            />
          </div>

          <div class="time-nodes">
            <button
              v-for="option in props.timePeriodOptions"
              :key="option.value"
              type="button"
              class="time-node-btn"
              :class="[
                `is-${option.value}`,
                { 'is-active': props.timePeriod === option.value },
              ]"
              :aria-pressed="props.timePeriod === option.value"
              :title="`切换到${option.label}`"
              @click="selectTimePeriod(option.value)"
            >
              <!-- 需求分析模式保留 4 枚时段图标；服务监控模式参考目标稿省略图标，为「09:00 · 上午」留出清晰宽度 -->
              <template v-if="!isMonitoringTab">
                <!-- 凌晨：弯月与微星 -->
                <svg
                  v-if="option.value === 'early_morning'"
                  class="time-node-icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M10.4 2.6a5.4 5.4 0 1 0 3.2 9.4A4.5 4.5 0 0 1 10.4 2.6Z"
                    stroke="currentColor"
                    stroke-width="1.35"
                    stroke-linejoin="round"
                  />
                  <circle cx="12.6" cy="4.2" r="0.9" fill="currentColor" />
                </svg>

                <!-- 上午：地平线日出 -->
                <svg
                  v-else-if="option.value === 'morning'"
                  class="time-node-icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M2.2 11.8h11.6M4.4 11.8a3.6 3.6 0 0 1 7.2 0"
                    stroke="currentColor"
                    stroke-width="1.35"
                    stroke-linecap="round"
                  />
                  <path
                    d="M8 3.2v2M4.3 5.2l1.3 1.3M11.7 5.2l-1.3 1.3"
                    stroke="currentColor"
                    stroke-width="1.3"
                    stroke-linecap="round"
                  />
                </svg>

                <!-- 下午：烈日全阳 -->
                <svg
                  v-else-if="option.value === 'afternoon'"
                  class="time-node-icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle cx="8" cy="8" r="2.9" stroke="currentColor" stroke-width="1.35" />
                  <path
                    d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1"
                    stroke="currentColor"
                    stroke-width="1.25"
                    stroke-linecap="round"
                  />
                </svg>

                <!-- 夜间：夜月双星 -->
                <svg
                  v-else
                  class="time-node-icon"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M9.6 2.5a5.1 5.1 0 1 0 3.9 8.4 4.2 4.2 0 0 1-3.9-8.4Z"
                    stroke="currentColor"
                    stroke-width="1.35"
                    stroke-linejoin="round"
                  />
                  <path
                    d="M12.4 3.2v2.2M11.3 4.3h2.2"
                    stroke="currentColor"
                    stroke-width="1.2"
                    stroke-linecap="round"
                  />
                </svg>
              </template>

              <span class="time-node-label">{{ getTimeNodeLabel(option) }}</span>
            </button>
          </div>
        </div>

        <!-- 服务监控专用：分时路网情景状态胶囊（如「● 路网早高峰」），随日型与时段实时联动 -->
        <span
          v-if="isMonitoringTab && props.roadScenario"
          class="road-scenario-pill"
          :class="`is-${props.roadScenario.tone}`"
          :title="props.roadScenario.note"
        >
          <span class="road-scenario-dot" aria-hidden="true"></span>
          <span>{{ props.roadScenario.label }}</span>
        </span>
      </div>
    </div>

    <!-- 右侧操作按钮组：按模块切换服务监控专属控件，保持需求分析原有按钮不变 -->
    <div v-if="isMonitoringTab" class="nav-actions is-monitoring">
      <!-- 刷新按钮：用于触发服务监控数据与情景视图重载 -->
      <button
        type="button"
        class="nav-action-btn is-refresh-btn"
        :disabled="props.refreshing"
        @click="emit('refresh-service')"
      >
        <svg
          class="btn-icon refresh-icon"
          :class="{ 'is-spinning': props.refreshing }"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
          />
          <path
            d="M13.4 2.8v2.6h-2.6"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        <span>刷新</span>
      </button>

      <!-- 数据口径标识胶囊：显式注明情景参数性质，避免与实时运营监测混淆 -->
      <span
        class="data-scope-pill"
        :title="props.dataScopeNote || props.dataScopeLabel"
      >
        {{ props.dataScopeLabel }}
      </span>
    </div>

    <div v-else class="nav-actions">
      <!-- 分析设置按钮：点击触发 toggle-settings，通过 is-active 类与 aria-pressed 表示开关状态 -->
      <button
        type="button"
        class="nav-action-btn"
        :class="{ 'is-active': props.settingsOpen }"
        :aria-pressed="props.settingsOpen"
        @click="emit('toggle-settings')"
      >
        <!-- 内联 SVG 齿轮图标：线条颜色继承当前按钮文字颜色（currentColor） -->
        <svg class="btn-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <!-- 齿轮中心圆环 -->
          <circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.3" />
          <!-- 齿轮四周 8 个方向齿纹 -->
          <path
            d="M8 1.8v1.4M8 12.8v1.4M3.6 3.6l1 1M11.4 11.4l1 1M1.8 8h1.4M12.8 8h1.4M3.6 12.4l1-1M11.4 4.6l1-1"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
          />
        </svg>
        <!-- 按钮文字 -->
        <span>分析设置</span>
      </button>

      <!-- 导出分析按钮：点击触发 export-analysis 事件通知父组件 -->
      <button
        type="button"
        class="nav-action-btn"
        @click="emit('export-analysis')"
      >
        导出分析
      </button>

      <!-- 重置按钮：点击触发 reset-filters 事件将所有导航与筛选复位 -->
      <button
        type="button"
        class="nav-action-btn"
        @click="emit('reset-filters')"
      >
        重置
      </button>
    </div>
  </div>
</template>

<!-- scoped 让下方样式只对当前组件生效，编译时会自动加上类似 data-v-xxx 的属性选择器 -->
<style scoped>
/* 顶部导航栏整体容器样式：56px 紧凑仪器顶栏，1px 细线分隔，不与地图争抢视觉权重 */
.top-navbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 56px;
  padding: 0 24px;
  background: var(--surface-card, #ffffff);
  position: relative;
  z-index: 20;
  border-bottom: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
}

/* 左侧容器：品牌 + 分割线 + 页签 + 筛选框 */
.nav-left {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

/* 品牌文本块 */
.brand-block {
  display: flex;
  flex-direction: column;
  text-decoration: none;
  flex-shrink: 0;
}

/* ChargeLink 品牌标题文字：克制 600 字重，靠紧字距体现精度 */
.brand-name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 15.5px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: var(--text-primary, #111827);
}

.brand-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent, #2563eb);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
  flex-shrink: 0;
}

/* 品牌与模块导航之间的竖直分割线 */
.brand-divider {
  width: 1px;
  height: 20px;
  background: var(--border-hairline, rgba(15, 23, 42, 0.08));
  flex-shrink: 0;
}

/* 模块页签容器 */
.nav-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
}

/* 单个模块页签按钮：字号统一 13.5px，避免切换时字号跳变引起布局抖动 */
.nav-tab {
  position: relative;
  height: 36px;
  padding: 0 10px;
  border: none;
  border-radius: var(--radius-tag, 6px);
  background: transparent;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.16s var(--ease-out, ease), background-color 0.16s var(--ease-out, ease);
}

.nav-tab:hover {
  color: var(--text-primary, #111827);
  background: var(--surface-subtle, #f8fafc);
}

/* 当前激活页签：深墨色 600 字重 + 底部 2px 深青指示条 */
.nav-tab.is-active {
  font-weight: 600;
  color: var(--text-primary, #111827);
}

.nav-tab.is-active::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--accent, #0f766e);
}

/* 日型分段控件与时间滑动条包裹容器 */
.nav-filters {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 4px;
}

/* 工作日 / 周末横向分段控件：去掉拟物凹槽与缩放变形，改为平整 8px 分段器 */
.day-capsule {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
  width: 112px;
  height: 36px;
  padding: 2px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-control, 8px);
  background: var(--surface-raised, #f1f5f9);
  flex-shrink: 0;
}

.day-capsule-half {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: var(--radius-tag, 6px);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s var(--ease-out, ease),
    color 0.16s var(--ease-out, ease),
    box-shadow 0.16s var(--ease-out, ease);
}

.day-capsule-half.is-raised {
  background: var(--surface-card, #ffffff);
  font-weight: 600;
  color: var(--text-primary, #111827);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.day-capsule-half.is-sunken {
  background: transparent;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  box-shadow: none;
}

.day-capsule-half.is-sunken:hover {
  color: var(--text-secondary, #4b5565);
}

/* 一天四时段横向滑动条容器：与日型分段器等高 36px，共用 8px 圆角 */
.time-slider-control {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  width: clamp(204px, 20vw, 240px);
  height: 36px;
  padding: 2px 4px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-control, 8px);
  background: var(--surface-subtle, #f8fafc);
  flex-shrink: 0;
}

/* 轨道内缩左右各 12.5%，使 4 个刻度点精确对齐下方 4 列节点正中心 */
.time-track-box {
  position: relative;
  height: 10px;
  margin: 0 12.5%;
  display: flex;
  align-items: center;
}

.time-track-rail {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 2px;
  border-radius: 1px;
  background: rgba(15, 23, 42, 0.14);
  transform: translateY(-50%);
  pointer-events: none;
}

/* 去掉彩虹三色渐变，统一使用单主色深青色表示时间轴推进 */
.time-track-fill {
  position: absolute;
  left: 0;
  top: 0;
  height: 100%;
  border-radius: 1px;
  background: var(--accent, #0f766e);
  transition: width 0.18s var(--ease-out, ease);
}

.time-track-tick {
  position: absolute;
  top: 50%;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ffffff;
  border: 1.5px solid #94a3b8;
  transform: translate(-50%, -50%);
  transition: transform 0.15s var(--ease-out, ease), border-color 0.15s var(--ease-out, ease);
}

.time-track-tick.is-passed {
  border-color: var(--accent, #0f766e);
}

.time-track-tick.is-active {
  width: 8px;
  height: 8px;
  border-color: var(--accent, #2563eb);
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.18);
}

.time-range-input {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 10px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
}

.time-range-input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent, #0f766e);
  border: 1.5px solid #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.24);
  cursor: grab;
}

.time-range-input::-moz-range-thumb {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--accent, #0f766e);
  border: 1.5px solid #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.24);
  cursor: grab;
}

.time-nodes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  align-items: center;
}

.time-node-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 18px;
  padding: 0 2px;
  border: none;
  border-radius: 4px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s var(--ease-out, ease), color 0.15s var(--ease-out, ease);
}

.time-node-btn:hover {
  background: rgba(15, 23, 42, 0.05);
  color: var(--text-primary, #111827);
}

.time-node-btn.is-active {
  background: var(--surface-card, #ffffff);
  font-weight: 600;
  color: var(--accent, #0f766e);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.time-node-icon {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

.time-node-label {
  line-height: 1;
}

/* 服务监控模式的时间滑动条：微扩宽度容纳「09:00 · 上午」激活标签 */
.time-slider-control.is-monitoring {
  width: clamp(232px, 20.5vw, 272px);
}

.time-slider-control.is-monitoring .time-node-btn.is-active {
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}

/* 服务监控：分时路网情景状态读数（去掉花哨彩色胶囊底，改用中性底 + 6px 语义圆点） */
.road-scenario-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-tag, 6px);
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  flex-shrink: 0;
  cursor: help;
}

.road-scenario-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--status-warn, #d97706);
  flex-shrink: 0;
}

.road-scenario-pill.is-steady .road-scenario-dot {
  background: var(--accent, #0f766e);
}

.road-scenario-pill.is-clear .road-scenario-dot {
  background: #10b981;
}

/* 键盘 Tab 聚焦轮廓 */
.day-capsule-half:focus-visible,
.time-node-btn:focus-visible,
.time-range-input:focus-visible,
.nav-tab:focus-visible,
.nav-action-btn:focus-visible {
  outline: 2px solid var(--accent, #0f766e);
  outline-offset: 2px;
}

/* 右侧操作按钮组容器 */
.nav-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 右侧按钮通用样式（分析设置 / 导出分析 / 重置 / 刷新） */
.nav-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border-strong, rgba(15, 23, 42, 0.14));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-card, #ffffff);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  cursor: pointer;
  white-space: nowrap;
  transition:
    background-color 0.15s var(--ease-out, ease),
    border-color 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease);
}

.nav-action-btn:hover {
  background: var(--surface-subtle, #f8fafc);
  border-color: rgba(15, 23, 42, 0.24);
  color: var(--text-primary, #111827);
}

.nav-action-btn:disabled {
  cursor: wait;
  opacity: 0.72;
}

.nav-action-btn.is-active {
  background: var(--accent-soft, rgba(15, 118, 110, 0.08));
  border-color: var(--accent, #0f766e);
  color: var(--accent, #0f766e);
}

/* 服务监控最右侧数据口径标签：改为安静的 6px 细框元信息读数 */
.data-scope-pill {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-tag, 6px);
  background: var(--surface-subtle, #f8fafc);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  cursor: help;
}

.btn-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.refresh-icon.is-spinning {
  animation: spin-refresh 0.45s linear infinite;
}

@keyframes spin-refresh {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .refresh-icon.is-spinning {
    animation: none;
  }
}

/* 较宽桌面断点（1121~1480px，覆盖 1280×800 与 1440×900） */
@media (max-width: 1480px) {
  .top-navbar {
    gap: 12px;
  }

  .nav-left {
    gap: 12px;
  }

  .nav-tabs {
    gap: 2px;
  }

  .nav-filters {
    gap: 8px;
  }

  .day-capsule {
    width: 104px;
  }

  .day-capsule-half {
    padding: 0 6px;
  }

  .time-slider-control.is-monitoring {
    width: 236px;
  }

  .road-scenario-pill {
    padding: 0 8px;
    font-size: 11.5px;
  }
}

/* 桌面窗口缩窄（920~1120px）时紧凑收敛间距 */
@media (max-width: 1120px) {
  .top-navbar {
    gap: 8px;
    padding: 0 16px;
  }

  .nav-left {
    gap: 8px;
  }

  .brand-name {
    font-size: 15px;
  }

  .nav-tab {
    padding: 0 8px;
    font-size: 12.5px;
  }

  .nav-filters {
    gap: 6px;
  }

  .day-capsule {
    width: 96px;
  }

  .day-capsule-half {
    padding: 0 4px;
    font-size: 11px;
  }

  .time-slider-control {
    width: 184px;
  }

  .time-slider-control.is-monitoring {
    width: 212px;
  }

  .time-node-btn {
    font-size: 10.5px;
    gap: 2px;
  }

  .road-scenario-pill {
    padding: 0 6px;
    font-size: 11px;
  }

  .nav-actions {
    gap: 6px;
  }

  .nav-action-btn {
    padding: 0 8px;
    font-size: 12px;
  }

  .data-scope-pill {
    padding: 0 6px;
    font-size: 11px;
  }
}
</style>
