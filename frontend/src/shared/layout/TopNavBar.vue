<script setup>
import { computed } from 'vue'

// 顶部导航栏展示组件（纯展示层）：
// 只负责接收父组件传入的 props 并渲染界面，用户点击或切换选项时通过 emit 通知父组件，
// 自己不直接修改外部数据，遵守 Vue 单向数据流约定。

// defineProps 声明父组件必须或可选传递进来的所有数据属性及类型校验
const props = defineProps({
  // 当前激活模块的 key（如 'demand'）
  activeTab: {
    type: String,
    required: true,
  },
  // 显示在品牌名下方的路由路径文本（如 '#/planning/overview'）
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
  // 日型下拉选项数组
  dayTypeOptions: {
    type: Array,
    required: true,
  },
  // 时段下拉选项数组
  timePeriodOptions: {
    type: Array,
    required: true,
  },
})

// defineEmits 声明本组件向外抛出的所有自定义事件名称
const emit = defineEmits([
  // 点击某个导航页签或品牌区时触发，携带目标 tab 的 key
  'select-tab',
  // 修改日型下拉框时触发，携带选中的 value
  'change-day-type',
  // 修改时段下拉框时触发，携带选中的 value
  'change-time-period',
  // 点击「分析设置」按钮时触发
  'toggle-settings',
  // 点击「导出分析」按钮时触发
  'export-analysis',
  // 点击「重置」按钮时触发
  'reset-filters',
])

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
        <!-- 主品牌名称 -->
        <span class="brand-name">ChargeLink</span>
        
        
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

        <!-- 一天时间横向滑动条：4 个时间节点均配有对应 SVG 符号，支持滑块拖动与节点直点 -->
        <div class="time-slider-control" role="group" aria-label="一天时段滑动条">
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

              <span class="time-node-label">{{ option.label }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 右侧操作按钮组 -->
    <div class="nav-actions">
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
/* 顶部导航栏整体容器样式 */
.top-navbar {
  /* 启用弹性布局，让内部左右区块水平排列 */
  display: flex;
  /* 垂直方向居中对齐 */
  align-items: center;
  /* 左右两大块分居两端（左侧导航区靠左，右侧操作区靠右） */
  justify-content: space-between;
  /* 左右两大块之间至少保留 20px 间距 */
  gap: 20px;
  /* 导航栏最小高度 58px */
  min-height: 58px;
  /* 左右内边距 24px，上下 0 */
  padding: 0 24px;
  /* 纯白背景，与页面底色区分 */
  background: #ffffff;
  /* 相对定位以保证顶部导航阴影压在下方工作区之上 */
  position: relative;
  z-index: 20;
  /* 底部 1px 柔和分割线 */
  border-bottom: 1px solid #dfe6ef;
  /* 轻柔底部投影，自然区隔顶栏与下方工作区 */
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.05);
}

/* 左侧容器：品牌 + 分割线 + 页签 + 筛选框 */
.nav-left {
  /* 内部元素横向排列 */
  display: flex;
  /* 垂直居中 */
  align-items: center;
  /* 相邻子项间距 18px */
  gap: 18px;
  /* 允许 flex 子项在极限宽度下收缩而不撑出父容器 */
  min-width: 0;
}

/* 品牌文本块：主标题和下方路由垂直堆叠 */
.brand-block {
  /* 启用 flex 垂直排列 */
  display: flex;
  /* 主轴方向设为纵向，使 ChargeLink 在上、hash 在下 */
  flex-direction: column;
  /* 去掉 <a> 标签默认的下划线 */
  text-decoration: none;
  /* 禁止被弹性布局压缩宽度 */
  flex-shrink: 0;
}

/* ChargeLink 品牌标题文字 */
.brand-name {
  /* 18px 稍大字号突出品牌 */
  font-size: 18px;
  /* 700 粗体 */
  font-weight: 700;
  /* 紧凑行高，减少上下留白 */
  line-height: 1.15;
  /* 微收字距让英文品牌更紧凑 */
  letter-spacing: -0.02em;
  /* 深色高对比文字 */
  color: #0f172a;
}

/* 品牌下方的路由路径副标题 */
.brand-route {
  /* 与上方品牌名称保留 2px 间距 */
  margin-top: 2px;
  /* 11px 小字号 */
  font-size: 11px;
  /* 紧凑行高 */
  line-height: 1.1;
  /* 柔和的灰蓝色辅助文字 */
  color: #64748b;
  /* 使用 GitHub 等宽字体变量展示路径 */
  font-family: var(--font-mono);
}

/* 品牌与模块导航之间的竖直分割线 */
.brand-divider {
  /* 线宽 1px */
  width: 1px;
  /* 线高 26px */
  height: 26px;
  /* 浅灰分割线颜色 */
  background: #e2e8f0;
  /* 禁止宽度被挤压到小于 1px */
  flex-shrink: 0;
}

/* 模块页签容器 */
.nav-tabs {
  /* 横向排列各个模块按钮 */
  display: flex;
  /* 按文字基线对齐，使放大后的激活页签与旁边小字号页签底部对齐更协调 */
  align-items: baseline;
  /* 按钮之间保留 16px 间距 */
  gap: 16px;
}

/* 单个模块页签按钮默认样式 */
.nav-tab {
  /* 上下 6px、左右 2px 内边距，扩大可点击热区 */
  padding: 6px 2px;
  /* 去掉按钮默认边框 */
  border: none;
  /* 去掉按钮默认灰底，呈纯文本按钮感 */
  background: transparent;
  /* 未激活页签使用 13px 较轻字号 */
  font-size: 13px;
  /* 中等字重 */
  font-weight: 500;
  /* 未激活页签使用中性灰 */
  color: #64748b;
  /* 鼠标悬停显示小手指针 */
  cursor: pointer;
  /* 禁止标签文字折行 */
  white-space: nowrap;
  /* 文字颜色变化时增加 0.15 秒平滑过渡 */
  transition: color 0.15s ease;
}

/* 鼠标悬停在未激活页签上时加深文字颜色 */
.nav-tab:hover {
  color: #0f172a;
}

/* 当前激活页签的高亮样式 */
.nav-tab.is-active {
  /* 放大字号到 17px，形成参考图里的主标题视觉层级 */
  font-size: 17px;
  /* 加粗字重到 600 */
  font-weight: 600;
  /* 深色高对比文本 */
  color: #0f172a;
}

/* 日型胶囊与时间滑动条包裹容器 */
.nav-filters {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: 2px;
}

/* 工作日 / 周末横向胶囊容器：凹陷轨道底槽，左右各占一半，与时间滑动条等高 38px */
.day-capsule {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
  width: 118px;
  height: 38px;
  padding: 3px;
  border: 1px solid #cbd5e1;
  border-radius: 999px;
  background: #e2e8f0;
  box-shadow: inset 0 1px 3px rgba(15, 23, 42, 0.14);
  flex-shrink: 0;
}

.day-capsule-half {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 8px;
  border: none;
  border-radius: 999px;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    color 0.18s ease,
    opacity 0.18s ease,
    transform 0.18s ease,
    box-shadow 0.18s ease;
}

/* 选中一侧：明亮白底凸起，立体阴影 */
.day-capsule-half.is-raised {
  background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%);
  font-weight: 600;
  color: #0f3548;
  opacity: 1;
  transform: translateY(-0.5px);
  box-shadow:
    0 2px 5px rgba(15, 23, 42, 0.16),
    0 0 0 1px rgba(2, 132, 199, 0.22);
}

/* 未选中另一侧：暗淡微缩下沉 */
.day-capsule-half.is-sunken {
  background: transparent;
  font-weight: 500;
  color: #64748b;
  opacity: 0.72;
  transform: scale(0.95);
  box-shadow: none;
}

.day-capsule-half.is-sunken:hover {
  opacity: 0.95;
  color: #334155;
}

/* 一天四时段横向滑动条容器：上方滑轨 + 下方 4 个居中对齐的 SVG 节点，与日型胶囊等高 38px */
.time-slider-control {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  width: clamp(206px, 20vw, 244px);
  height: 38px;
  padding: 2px 4px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  flex-shrink: 0;
}

/* 轨道内缩左右各 12.5%（即 1/8 宽），使 4 个刻度点精确对齐下方 4 列节点正中心 */
.time-track-box {
  position: relative;
  height: 12px;
  margin: 0 12.5%;
  display: flex;
  align-items: center;
}

.time-track-rail {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 4px;
  border-radius: 999px;
  background: #cbd5e1;
  transform: translateY(-50%);
  pointer-events: none;
}

.time-track-fill {
  position: absolute;
  left: 0;
  top: 0;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6366f1 0%, #0ea5e9 55%, #f59e0b 100%);
  transition: width 0.18s ease;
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
  transition: transform 0.15s ease, border-color 0.15s ease;
}

.time-track-tick.is-passed {
  border-color: #0284c7;
}

.time-track-tick.is-active {
  width: 8px;
  height: 8px;
  border-color: #0284c7;
  box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.2);
}

.time-range-input {
  position: relative;
  z-index: 2;
  width: 100%;
  height: 12px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
}

.time-range-input::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #0284c7;
  border: 2px solid #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.3);
  cursor: grab;
}

.time-range-input::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #0284c7;
  border: 2px solid #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.3);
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
  height: 19px;
  padding: 0 2px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.15s ease;
}

.time-node-btn:hover {
  background: rgba(226, 232, 240, 0.7);
  color: #0f172a;
}

.time-node-btn.is-active {
  background: #ffffff;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.1);
}

.time-node-btn.is-early_morning.is-active {
  color: #4f46e5;
}

.time-node-btn.is-morning.is-active {
  color: #d97706;
}

.time-node-btn.is-afternoon.is-active {
  color: #ea580c;
}

.time-node-btn.is-night.is-active {
  color: #0369a1;
}

.time-node-icon {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

.time-node-label {
  line-height: 1;
}

/* 键盘 Tab 聚焦时显示清晰的蓝色外轮廓，便于无障碍操作与聚焦调试 */
.day-capsule-half:focus-visible,
.time-node-btn:focus-visible,
.time-range-input:focus-visible,
.nav-tab:focus-visible,
.nav-action-btn:focus-visible {
  outline: 2px solid #0284c7;
  outline-offset: 2px;
}

/* 右侧操作按钮组容器 */
.nav-actions {
  /* 按钮横向排列 */
  display: flex;
  /* 垂直居中 */
  align-items: center;
  /* 按钮间隔 8px */
  gap: 8px;
  /* 禁止右侧按钮组在窗口变窄时被压缩 */
  flex-shrink: 0;
}

/* 右侧按钮通用样式（分析设置 / 导出分析 / 重置） */
.nav-action-btn {
  /* 行内弹性布局，便于图标与文字水平居中对齐 */
  display: inline-flex;
  /* 图标与文字垂直居中 */
  align-items: center;
  /* 图标与文字间距 6px */
  gap: 6px;
  /* 固定按钮高度 32px */
  height: 32px;
  /* 左右内边距 12px */
  padding: 0 12px;
  /* 1px 浅灰边框 */
  border: 1px solid #cbd5e1;
  /* 6px 圆角 */
  border-radius: 6px;
  /* 白色背景 */
  background: #ffffff;
  /* 13px 字号 */
  font-size: 13px;
  /* 500 字重 */
  font-weight: 500;
  /* 深灰文字 */
  color: #334155;
  /* 鼠标手型 */
  cursor: pointer;
  /* 按钮文字不折行 */
  white-space: nowrap;
  /* 背景、边框与文字颜色增加 0.15 秒平滑过渡 */
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

/* 鼠标悬停操作按钮时轻微灰底加深 */
.nav-action-btn:hover {
  background: #f8fafc;
  border-color: #94a3b8;
  color: #0f172a;
}

/* 「分析设置」按钮处于打开状态时的浅蓝高亮样式 */
.nav-action-btn.is-active {
  background: #f0f9ff;
  border-color: #0284c7;
  color: #0369a1;
}

/* 按钮内的 SVG 图标固定宽高 14px */
.btn-icon {
  width: 14px;
  height: 14px;
  /* 防止图标被挤压变形 */
  flex-shrink: 0;
}

/* 桌面窗口缩窄（920~1120px）时紧凑收敛间距，避免顶栏按钮重叠或撑出横向滚动条 */
@media (max-width: 1120px) {
  .top-navbar {
    gap: 10px;
    padding: 0 14px;
  }

  .nav-left {
    gap: 10px;
  }

  .brand-name {
    font-size: 16px;
  }

  .nav-tabs {
    gap: 10px;
  }

  .nav-tab {
    font-size: 12px;
  }

  .nav-tab.is-active {
    font-size: 15px;
  }

  .nav-filters {
    gap: 8px;
  }

  .day-capsule {
    width: 104px;
  }

  .day-capsule-half {
    padding: 0 6px;
    font-size: 11.5px;
  }

  .time-slider-control {
    width: 192px;
  }

  .time-node-btn {
    font-size: 10.5px;
    gap: 2px;
  }

  .nav-actions {
    gap: 6px;
  }

  .nav-action-btn {
    padding: 0 9px;
    font-size: 12px;
  }
}
</style>
