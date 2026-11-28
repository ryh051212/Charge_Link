<script setup>
import { computed, ref, watch } from 'vue'

// 选中地区数据背景卡片（原功能区时段车主模块）：
// - 默认以当前选中六边形为焦点展示五类功能区数据分布（选中网格展示格内数据，未选展示全区背景）；
// - 保留全局参数（S04 2026 全区时段规模、全区共同峰值，并支持切到「全局参数」明细）与充电站数量展示。

const props = defineProps({
  hasSelectedGrid: {
    type: Boolean,
    default: false,
  },
  selectedGridId: {
    type: String,
    default: '',
  },
  dayTypeLabel: {
    type: String,
    default: '工作日',
  },
  timePeriodLabel: {
    type: String,
    default: '上午',
  },
  poisLoaded: {
    type: Boolean,
    default: false,
  },
  poisLoading: {
    type: Boolean,
    default: false,
  },
  poisError: {
    type: String,
    default: '',
  },
  stationsLoaded: {
    type: Boolean,
    default: false,
  },
  stationsLoading: {
    type: Boolean,
    default: false,
  },
  stationsError: {
    type: String,
    default: '',
  },
  gridOwnerBreakdown: {
    type: Array,
    default: () => [],
  },
  gridEstimatedTotal: {
    type: Number,
    default: null,
  },
  gridStationCount: {
    type: Number,
    default: null,
  },
  totalStationCount: {
    type: Number,
    default: null,
  },
  globalPeak: {
    type: Number,
    default: null,
  },
  districtScale: {
    type: Object,
    default: null,
  },
  // 开启 Atlas / Felt 大圆环居中展示态（用于左侧悬浮岛主视觉卡）
  heroRing: {
    type: Boolean,
    default: false,
  },
})

// chartScope：当前饼图统计口径（'grid' 格内数据 / 'district' 全区参数）；选中网格后默认看格内
const chartScope = ref(props.hasSelectedGrid ? 'grid' : 'district')
// hoveredId：鼠标悬停的扇区或图例行对应的功能区 ID（null 表示未悬停，中心显示总计）
const hoveredId = ref(null)

// 【① 口径自动切换】选中状态变化时自动切换默认视角：选中网格切到「格内数据」，取消选中回到「全区参数」
watch(
  () => props.hasSelectedGrid,
  hasGrid => {
    chartScope.value = hasGrid ? 'grid' : 'district'
    hoveredId.value = null
  },
)

// 【② 换格清空悬停】切换不同网格时清空上一次鼠标悬停的扇区高亮
watch(
  () => props.selectedGridId,
  () => {
    hoveredId.value = null
  },
)

// 【③ 当前是否处于格内口径】仅当用户选了「格内数据」且确实存在选中网格时为 true
const isGridMode = computed(() => chartScope.value === 'grid' && props.hasSelectedGrid)

// 【④ 数据就绪判断】全区模式只要有 S04 参数即可渲染；格内模式需等待 POI 加载完成且无报错
const dataReady = computed(() => {
  if (!isGridMode.value) return Boolean(props.districtScale?.items?.length)
  return props.poisLoaded && !props.poisLoading && !props.poisError
})

// 【⑤ 数据结构归一化】把「格内分布」与「全区参数」两种输入统一映射成饼图渲染所需的 5 类条目结构
const chartItems = computed(() => {
  if (isGridMode.value) {
    return props.gridOwnerBreakdown.map(item => ({
      id: item.id,
      label: item.label,
      color: item.color,
      value: item.gridScaleVehicles,
      sharePercent: item.sharePercent,
      paramVehicles: item.districtScaleVehicles,
      poiCount: item.poiCount,
    }))
  }
  const items = props.districtScale?.items ?? []
  return items.map(item => ({
    id: item.id,
    label: item.label,
    color: item.color,
    value: item.scaleVehicles,
    sharePercent: item.sharePercent,
    paramVehicles: item.scaleVehicles,
    poiCount: null,
  }))
})

// 【⑥ 中心总量读数】未就绪时返回 null（界面显示加载中/待计算，不填 0）
const totalVehicles = computed(() => {
  if (!dataReady.value) return null
  if (isGridMode.value) return props.gridEstimatedTotal
  return props.districtScale?.totalVehicles ?? null
})

// 【⑦ 几何绘制辅助】构造环形扇区 SVG Path（以正上方 -90° 为起点，按角度顺时针生成外弧 + 内弧闭合路径）
function buildDonutArcPath(cx, cy, rOuter, rInner, startDeg, endDeg) {
  const toRad = deg => (deg * Math.PI) / 180
  const largeArc = endDeg - startDeg > 180 ? 1 : 0
  const sx1 = cx + rOuter * Math.cos(toRad(startDeg))
  const sy1 = cy + rOuter * Math.sin(toRad(startDeg))
  const ex1 = cx + rOuter * Math.cos(toRad(endDeg))
  const ey1 = cy + rOuter * Math.sin(toRad(endDeg))

  const sx2 = cx + rInner * Math.cos(toRad(endDeg))
  const sy2 = cy + rInner * Math.sin(toRad(endDeg))
  const ex2 = cx + rInner * Math.cos(toRad(startDeg))
  const ey2 = cy + rInner * Math.sin(toRad(startDeg))

  return [
    `M ${sx1.toFixed(2)} ${sy1.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${ex1.toFixed(2)} ${ey1.toFixed(2)}`,
    `L ${sx2.toFixed(2)} ${sy2.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${ex2.toFixed(2)} ${ey2.toFixed(2)}`,
    'Z',
  ].join(' ')
}

// positiveItems：数值大于 0 的有效功能区；singleFullSlice：若只有 1 类占 100%，改用整圆环 <circle> 防止 SVG 弧线起点终点重合退化
const positiveItems = computed(() => chartItems.value.filter(item => item.value > 0))

const singleFullSlice = computed(() => (
  dataReady.value && positiveItems.value.length === 1 ? positiveItems.value[0] : null
))

// 【⑧ 扇区角度分配】逐类累加角度（从 -90° 起按 value / total × 360° 切分），生成多扇区 SVG 路径列表
const pieSlices = computed(() => {
  if (!dataReady.value || !totalVehicles.value || totalVehicles.value <= 0) return []
  if (positiveItems.value.length <= 1) return []

  const rOuter = props.heroRing ? 82 : 74
  const rInner = props.heroRing ? 57 : 50
  const gapDeg = props.heroRing ? 1.5 : 0
  let currentDeg = -90
  const total = totalVehicles.value
  return chartItems.value
    .filter(item => item.value > 0)
    .map(item => {
      const sweep = (item.value / total) * 360
      const startDeg = currentDeg + (sweep > gapDeg * 2 ? gapDeg / 2 : 0)
      const endDeg = currentDeg + sweep - (sweep > gapDeg * 2 ? gapDeg / 2 : 0)
      currentDeg += sweep
      return {
        ...item,
        path: buildDonutArcPath(90, 90, rOuter, rInner, startDeg, endDeg),
      }
    })
})

// hoveredItem：根据 hoveredId 查找当前悬停的功能区对象，用来在圆环中心和底部提示栏展示细节
const hoveredItem = computed(() => {
  if (!hoveredId.value) return null
  return chartItems.value.find(item => item.id === hoveredId.value) || null
})

// 最大单项占比，用于把右侧五类底色进度条归一化拉开对比度
const maxSharePercent = computed(() => (
  Math.max(1, ...chartItems.value.map(item => (Number.isFinite(item.sharePercent) ? item.sharePercent : 0)))
))

// formatVehicles：车辆数格式化（≥1000 取整数加千分位，其余保留 1 位小数，无效值显示 '—'）
function formatVehicles(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value >= 1000) {
    return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  }
  if (value >= 100) {
    return value.toFixed(1)
  }
  return value.toFixed(1)
}

// stationCountSummary：左下角角标文案（区分加载中/失败/格内站数对比全区总数）
const stationCountSummary = computed(() => {
  if (props.stationsLoading) return '充电站 读取中'
  if (props.stationsError) return '充电站 失败'
  if (!props.stationsLoaded) return '充电站 待读取'
  const totalText = typeof props.totalStationCount === 'number' ? `${props.totalStationCount} 处` : '—'
  if (props.hasSelectedGrid && typeof props.gridStationCount === 'number') {
    return `充电站 ${props.gridStationCount} / ${totalText}`
  }
  return `全区充电站 ${totalText}`
})

// globalParamSummary：右下角「全局参数」浮层触发按钮的简要数值摘要（全区总车数 + 跨时段峰值）
const globalParamSummary = computed(() => {
  const districtTotal = formatVehicles(props.districtScale?.totalVehicles)
  const peakText = typeof props.globalPeak === 'number' && Number.isFinite(props.globalPeak)
    ? ` · 峰值 ${props.globalPeak.toFixed(2)}`
    : ''
  return `全局参数 ${districtTotal} 辆${peakText}`
})
</script>

<template>
  <section class="pie-section" :class="{ 'is-hero': props.heroRing }" aria-label="选中地区数据背景展示">
    <div class="section-head">
      <div class="section-title-wrap">
        <h3 class="section-title">地区数据背景</h3>
        <span class="region-badge" :class="{ 'is-selected': props.hasSelectedGrid }">
          {{ props.hasSelectedGrid ? props.selectedGridId : '全区' }}
        </span>
        <span class="section-context">{{ props.dayTypeLabel }} · {{ props.timePeriodLabel }}</span>
      </div>

      <div
        v-if="props.hasSelectedGrid"
        class="scope-switch"
        role="tablist"
        aria-label="地区数据口径切换"
      >
        <button
          type="button"
          role="tab"
          class="scope-btn"
          :class="{ 'is-active': chartScope === 'grid' }"
          :aria-selected="chartScope === 'grid'"
          @click="chartScope = 'grid'"
        >
          格内数据
        </button>
        <button
          type="button"
          role="tab"
          class="scope-btn"
          :class="{ 'is-active': chartScope === 'district' }"
          :aria-selected="chartScope === 'district'"
          @click="chartScope = 'district'"
        >
          全局参数
        </button>
      </div>
    </div>

    <!-- 主体：左侧 SVG 环形饼图 + 右侧五类功能区图例与规模明细 -->
    <div class="pie-body">
      <div class="pie-svg-wrap">
        <svg
          class="pie-svg"
          viewBox="0 0 180 180"
          role="img"
          :aria-label="isGridMode ? `网格 ${props.selectedGridId} 功能区充电车主规模饼图` : '全区功能区时段充电车主规模饼图'"
        >
          <!-- 底环：加载中 / 零值时作清晰占位 -->
          <circle
            cx="90"
            cy="90"
            :r="props.heroRing ? 69.5 : 62"
            fill="none"
            stroke="rgba(148, 163, 184, 0.2)"
            :stroke-width="props.heroRing ? 25 : 24"
          />

          <!-- 大圆环内圈柔光装饰环（Atlas / Felt 精致仪表质感） -->
          <circle
            v-if="props.heroRing"
            cx="90"
            cy="90"
            r="51"
            fill="rgba(255, 255, 255, 0.52)"
            stroke="rgba(15, 23, 42, 0.06)"
            stroke-width="1"
          />

          <!-- 单一功能占 100% 时用整圆环表达，避免 SVG 圆弧退化 -->
          <circle
            v-if="singleFullSlice"
            cx="90"
            cy="90"
            :r="props.heroRing ? 69.5 : 62"
            fill="none"
            :stroke="singleFullSlice.color"
            :stroke-width="props.heroRing ? 25 : 24"
            class="pie-slice"
            :class="{ 'is-hovered': hoveredId === singleFullSlice.id }"
            @mouseenter="hoveredId = singleFullSlice.id"
            @mouseleave="hoveredId = null"
          />

          <!-- 多功能区扇区 -->
          <path
            v-for="slice in pieSlices"
            :key="slice.id"
            :d="slice.path"
            :fill="slice.color"
            stroke="rgba(255, 255, 255, 0.85)"
            :stroke-width="props.heroRing ? 1.2 : 1.5"
            class="pie-slice"
            :class="{
              'is-hovered': hoveredId === slice.id,
              'is-dimmed': hoveredId && hoveredId !== slice.id,
            }"
            @mouseenter="hoveredId = slice.id"
            @mouseleave="hoveredId = null"
          >
            <title>{{ slice.label }}：{{ formatVehicles(slice.value) }} 辆（{{ slice.sharePercent.toFixed(1) }}%）</title>
          </path>
        </svg>

        <div class="pie-center-readout">
          <template v-if="isGridMode && props.poisLoading">
            <strong class="center-value is-placeholder">加载中</strong>
          </template>
          <template v-else-if="isGridMode && (props.poisError || !props.poisLoaded)">
            <strong class="center-value is-placeholder">待计算</strong>
          </template>
          <template v-else-if="hoveredItem">
            <span class="center-kicker" :style="{ color: hoveredItem.color }">
              {{ hoveredItem.label }}{{ hoveredItem.poiCount != null ? `·${hoveredItem.poiCount}` : '' }}
            </span>
            <strong class="center-value">{{ formatVehicles(hoveredItem.value) }}</strong>
            <span class="center-unit">{{ hoveredItem.sharePercent.toFixed(1) }}% · 辆</span>
          </template>
          <template v-else>
            <span v-if="props.heroRing" class="center-kicker">
              {{ isGridMode ? `${props.selectedGridId} 格内` : '全区车主' }}
            </span>
            <strong class="center-value">{{ formatVehicles(totalVehicles) }}</strong>
            <span class="center-unit">辆</span>
          </template>
        </div>
      </div>

      <ul class="pie-legend-list" aria-label="功能区规模明细">
        <li
          v-for="item in chartItems"
          :key="item.id"
          class="pie-legend-item"
          :class="{ 'is-hovered': hoveredId === item.id }"
          :title="isGridMode && dataReady ? `${item.label}：格内 ${item.poiCount} POI · 全区参数 ${formatVehicles(item.paramVehicles)} 辆` : `${item.label}：全区参数 ${formatVehicles(item.paramVehicles)} 辆`"
          @mouseenter="hoveredId = item.id"
          @mouseleave="hoveredId = null"
        >
          <span
            v-if="dataReady && item.sharePercent > 0"
            class="legend-bar-fill"
            :style="{
              width: `${Math.min(100, (item.sharePercent / maxSharePercent) * 94)}%`,
              backgroundColor: item.color,
            }"
            aria-hidden="true"
          ></span>
          <div class="legend-row-main">
            <span class="legend-left">
              <i class="legend-dot" :style="{ backgroundColor: item.color }" aria-hidden="true"></i>
              <span class="legend-name">{{ item.label }}</span>
            </span>
            <span class="legend-right">
              <strong class="legend-val">
                {{ dataReady ? `${formatVehicles(item.value)} 辆` : '—' }}
              </strong>
              <span class="legend-pct">
                {{ dataReady ? `${item.sharePercent.toFixed(1)}%` : '' }}
              </span>
            </span>
          </div>
        </li>
      </ul>
    </div>

    <p v-if="dataReady && totalVehicles === 0" class="pie-zero-hint">
      该网格内暂无五类功能 POI，按当前功能区规模参数分配得 0.0 辆。
    </p>
    <div v-else class="bg-meta-bar" aria-label="充电站数量与全局参数摘要">
      <span class="bg-meta-item is-stations">{{ stationCountSummary }}</span>
      <span class="bg-meta-sep" aria-hidden="true"></span>
      <span class="bg-meta-item">{{ globalParamSummary }}</span>
    </div>
  </section>
</template>

<style scoped>
.pie-section {
  position: relative;
  padding: 9px 12px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  border-radius: 12px;
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
  flex-shrink: 0;
}

.pie-section.is-hero {
  padding: 11px 12px 10px;
}

.pie-section.is-hero .section-head {
  margin-bottom: 8px;
}

.pie-section.is-hero .pie-body {
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}

.pie-section.is-hero .pie-svg-wrap {
  width: 168px;
  height: 168px;
}

.pie-section.is-hero .pie-svg {
  filter: drop-shadow(0 6px 16px rgba(15, 23, 42, 0.1));
}

.pie-section.is-hero .center-kicker {
  font-size: 10px;
  margin-bottom: 1px;
}

.pie-section.is-hero .center-value {
  font-size: 22px;
  letter-spacing: -0.02em;
}

.pie-section.is-hero .center-unit {
  font-size: 10.5px;
  margin-top: 1px;
}

.pie-section.is-hero .pie-legend-list {
  gap: 3px;
}

.pie-section.is-hero .pie-legend-item {
  padding: 2.5px 7px;
}

.pie-section.is-hero .bg-meta-bar {
  margin-top: 8px;
  background: rgba(255, 255, 255, 0.46);
  border-color: rgba(15, 23, 42, 0.06);
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 8px;
  margin-bottom: 5px;
}

.section-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}

.section-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
}

.section-context {
  font-size: 11px;
  color: #475569;
  background: #f1f5f9;
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.region-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.region-badge.is-selected {
  background: #eff6ff;
  color: #2563eb;
}

.scope-switch {
  display: inline-flex;
  flex-shrink: 0;
  padding: 2px;
  border-radius: 7px;
  background: #f1f5f9;
}

.scope-btn {
  padding: 2px 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
  white-space: nowrap;
}

.scope-btn.is-active {
  background: #ffffff;
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.pie-body {
  display: grid;
  grid-template-columns: 88px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}

.pie-svg-wrap {
  position: relative;
  width: 88px;
  height: 88px;
  margin: 0 auto;
}

@media (max-width: 1120px) {
  .pie-body {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .pie-svg-wrap {
    width: 114px;
    height: 114px;
  }
}

.pie-svg {
  width: 100%;
  height: 100%;
  display: block;
  filter: drop-shadow(0 2px 5px rgba(15, 23, 42, 0.08));
}

.pie-slice {
  cursor: pointer;
  transform-origin: 90px 90px;
  transition: transform 0.16s ease, opacity 0.16s ease;
}

.pie-slice.is-hovered {
  transform: scale(1.04);
}

.pie-slice.is-dimmed {
  opacity: 0.55;
}

.pie-center-readout {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  text-align: center;
  padding: 0 12px;
}

.center-kicker {
  font-size: 9.5px;
  font-weight: 600;
  color: #64748b;
  line-height: 1.15;
}

.center-value {
  font-size: 14.5px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.center-value.is-placeholder {
  font-size: 11.5px;
  color: #64748b;
}

.center-unit {
  font-size: 9.5px;
  color: #64748b;
  line-height: 1.15;
}

.pie-legend-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pie-legend-item {
  position: relative;
  overflow: hidden;
  padding: 1.5px 6px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.15s ease;
}

.legend-bar-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 6px;
  opacity: 0.13;
  pointer-events: none;
  transition: width 0.25s ease, opacity 0.15s ease;
}

.pie-legend-item.is-hovered .legend-bar-fill,
.pie-legend-item:hover .legend-bar-fill {
  opacity: 0.22;
}

.pie-legend-item.is-hovered,
.pie-legend-item:hover {
  background: rgba(241, 245, 249, 0.65);
}

.legend-row-main {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
}

.legend-left {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-name {
  color: #334155;
  font-weight: 500;
  white-space: nowrap;
}

.legend-right {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.legend-val {
  font-weight: 600;
  color: #0f172a;
}

.legend-pct {
  font-size: 10.5px;
  color: #64748b;
  min-width: 34px;
  text-align: right;
}

.legend-row-sub {
  display: flex;
  justify-content: space-between;
  padding-left: 13px;
  margin-top: 1px;
  font-size: 10px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

.pie-zero-hint {
  margin: 4px 0 0;
  font-size: 10.5px;
  line-height: 1.4;
  color: #92400e;
  background: #fffbeb;
  padding: 5px 8px;
  border-radius: 6px;
}

.bg-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  padding: 4px 8px;
  border-radius: 7px;
  background: #f8fafc;
  border: 1px solid #eef2f6;
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.bg-meta-item {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bg-meta-item.is-stations {
  font-weight: 600;
  color: #2563eb;
}

.bg-meta-sep {
  width: 1px;
  height: 11px;
  background: #cbd5e1;
  flex-shrink: 0;
}

/* 偏矮桌面屏（如 1280×800 / 1366×768）同步收紧纵向间距，保证左侧四卡与地图等高不溢出 */
@media (max-height: 860px) {
  .pie-section {
    padding: 9px 12px;
  }

  .section-head {
    gap: 4px 6px;
    margin-bottom: 5px;
  }

  .pie-body {
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 8px;
  }

  .pie-svg-wrap {
    width: 84px;
    height: 84px;
  }

  .pie-section.is-hero .pie-body {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .pie-section.is-hero .pie-svg-wrap {
    width: 146px;
    height: 146px;
  }

  .pie-section.is-hero .center-value {
    font-size: 19px;
  }

  .center-value {
    font-size: 13px;
  }

  .pie-legend-list {
    gap: 1px;
  }

  .pie-legend-item {
    padding: 1px 5px;
  }

  .legend-row-main {
    font-size: 11px;
  }

  .bg-meta-bar {
    margin-top: 3px;
    padding: 2px 6px;
    font-size: 10px;
  }
}
</style>
