<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { DAY_TYPE_LABELS, TIME_PERIOD_LABELS } from '../models/gridDemand.js'
import OwnerScalePieChart from './OwnerScalePieChart.vue'

// 左侧网格信息栏（独立悬浮四卡架构，无外层冗余包框与滚动条）：
// 1. 网格概览与核心参数卡（未选展示全区概览，选中展示 KPI 与浮层权重明细）；
// 2. 地区数据背景饼图卡（OwnerScalePieChart：在「格内数据」与「全区参数」间自动联动切换）；
// 3. 格内充电站信息卡（固定 3 槽静止态 + 第 3 张下方叠放折叠其余电站，鼠标移入向下展开全部卡片）；
// 4. 左下角高需求网格定位卡（固定展示前 5 名高需求网格，点击通过 App.vue 联动地图选中并按需弹出浮窗）。

const props = defineProps({
  // 当前日型（'weekday' | 'weekend'）
  dayType: {
    type: String,
    required: true,
  },
  // 当前时段（'early_morning' | 'morning' | 'afternoon' | 'night'）
  timePeriod: {
    type: String,
    required: true,
  },
  // 当前选中的六边形网格摘要（未选中时为 null），来自 App.vue
  selectedGrid: {
    type: Object,
    default: null,
  },
  // 由 DemandMapCard 计算并通过 App.vue 传来的实时上下文（gridDetail、demandSnapshot、topDemandGrids 等）
  panelContext: {
    type: Object,
    default: () => ({}),
  },
})

const emit = defineEmits([
  // 点击卡片 1 右上角 × 取消选中当前网格
  'clear-grid',
  // 点击卡片 4 Top 5 某行，通知 App.vue 联动地图选中并飞往该网格
  'focus-grid',
  // 点击卡片 3 某电站「定位」按钮，通知 App.vue 飞往该站点
  'focus-station',
  // POI / 充电站加载失败时点击「重试」，通知 App.vue 触发地图重新请求
  'retry-pois',
  'retry-stations',
])

// 【DOM 引用与局部 UI 状态】
// sidebarEl：左侧整栏容器，用来测量底部可用像素底边
const sidebarEl = ref(null)
// deckSlotEl：卡片 3 叠放槽位容器，用来计算向下展开的最大可用高度
const deckSlotEl = ref(null)
// paramsExpanded：卡片 1「权重明细」浮层是否展开
const paramsExpanded = ref(false)
// deckExpanded：卡片 3 电站卡片栈是否处于鼠标移入/聚焦展开态
const deckExpanded = ref(false)
// activeStationIndex：展开列表中当前鼠标悬停/聚焦的高亮电站下标（只展开该卡全量属性）
const activeStationIndex = ref(0)
// expandedMaxHeight：向下展开卡片栈的最大高度（px），防止超出左侧栏底部
const expandedMaxHeight = ref(280)

// ResizeObserver 实例，监听侧栏与卡槽高度变化（卸载时 disconnect）
let layoutObserver = null

// 【步骤 1：动态测量向下展开安全高度】用左侧栏底边减去电站卡槽顶边，防止展开列表撑出视口
function updateDynamicPanelBounds() {
  if (sidebarEl.value && deckSlotEl.value) {
    const bodyRect = sidebarEl.value.getBoundingClientRect()
    const slotRect = deckSlotEl.value.getBoundingClientRect()
    const downwardAvailable = Math.floor(bodyRect.bottom - slotRect.top)
    if (downwardAvailable >= 140) {
      expandedMaxHeight.value = downwardAvailable
    }
  }
}

// 【生命周期 1：挂载】首次测算展开高度，并挂载 ResizeObserver 应对窗口缩放
onMounted(() => {
  updateDynamicPanelBounds()
  if (typeof ResizeObserver !== 'undefined') {
    layoutObserver = new ResizeObserver(updateDynamicPanelBounds)
    if (sidebarEl.value) layoutObserver.observe(sidebarEl.value)
    if (deckSlotEl.value) layoutObserver.observe(deckSlotEl.value)
  }
})

// 【生命周期 2：卸载】断开 ResizeObserver 观察器，避免内存泄漏
onBeforeUnmount(() => {
  layoutObserver?.disconnect()
  layoutObserver = null
})

// 【步骤 2：切换选中网格时的状态复位】
// 1. 先收起上一个网格的浮层与展开态，把活动电站复位到第 1 座；
// 2. await nextTick() 等新网格卡片完成 DOM 渲染排布后，再重测可用高度
watch(
  () => props.selectedGrid?.gridId,
  async () => {
    paramsExpanded.value = false
    deckExpanded.value = false
    activeStationIndex.value = 0
    await nextTick()
    updateDynamicPanelBounds()
  },
)

// 【步骤 3：从 panelContext 解包展示字段】（缺失时保持 null/空数组，不把未知状态填成 0）
const dayTypeLabel = computed(() => DAY_TYPE_LABELS[props.dayType] || '工作日')
const timePeriodLabel = computed(() => TIME_PERIOD_LABELS[props.timePeriod] || props.timePeriod)

// gridDetail：当前选中格子的需求指数、五类贡献拆解与格内电站；demandSnapshot：全区快照
const gridDetail = computed(() => props.panelContext?.gridDetail || null)
const demandSnapshot = computed(() => props.panelContext?.demandSnapshot || null)
// topDemandGrids：强制收敛为最多前 5 名高需求网格
const topDemandGrids = computed(() => (props.panelContext?.topDemandGrids ?? []).slice(0, 5))
// hexGridStats：当前网格边长、总格数与单格面积
const hexGridStats = computed(() => props.panelContext?.hexGridStats || null)

// POI 与充电站加载三态（已加载 / 加载中 / 错误消息）
const poiLoaded = computed(() => Boolean(props.panelContext?.poiLoaded))
const poisLoading = computed(() => Boolean(props.panelContext?.poisLoading))
const poiError = computed(() => props.panelContext?.poiError || '')

const stationsLoaded = computed(() => Boolean(props.panelContext?.stationsLoaded))
const stationsLoading = computed(() => Boolean(props.panelContext?.stationsLoading))
const stationsError = computed(() => props.panelContext?.stationsError || '')

// stationList：当前网格内充电站数组；categoryBreakdown：5 类活动对需求指数的贡献拆解；hasStations：是否可展开电站卡栈
const stationList = computed(() => gridDetail.value?.stations ?? [])
const categoryBreakdown = computed(() => gridDetail.value?.categoryBreakdown ?? [])
const hasStations = computed(() => Boolean(props.selectedGrid) && stationsLoaded.value && stationList.value.length > 0)

// 【步骤 4：构造卡片 3 静止态 3 槽结构】固定展示 3 个站位卡槽：前 3 处正常显示，从第 3 张下方起叠放折叠余下站点；不足 3 处以空置卡槽补齐等高
const RESTING_SLOT_COUNT = 3
const restingSlots = computed(() =>
  Array.from({ length: RESTING_SLOT_COUNT }, (_, slotIndex) => {
    const station = stationList.value[slotIndex] || null
    return {
      slotIndex,
      rank: slotIndex + 1,
      station,
      isEmptySlot: !station,
    }
  }),
)
// foldedRemainingCount：第 3 张之后被折叠隐藏的电站数；foldedBackLayerIndexes：最多渲染 2 层叠放底边
const foldedRemainingCount = computed(() => Math.max(0, stationList.value.length - RESTING_SLOT_COUNT))
const foldedBackLayerIndexes = computed(() => {
  const layerCount = Math.min(2, foldedRemainingCount.value)
  return Array.from({ length: layerCount }, (_, i) => i + 1)
})

// 【步骤 5：格式化核心 KPI 与位置文本】区分「加载中 / 待计算 / 真实数值」
const demandNumeric = computed(() => {
  if (poisLoading.value || poiError.value || !gridDetail.value?.poisLoaded) return null
  const val = gridDetail.value.demandIndex
  return typeof val === 'number' && Number.isFinite(val) ? val : null
})

const demandText = computed(() => {
  if (poisLoading.value) return '加载中'
  if (poiError.value || !gridDetail.value?.poisLoaded) return '待计算'
  return demandNumeric.value != null ? demandNumeric.value.toFixed(1) : '—'
})

// 需求等级徽标（基于 0~100 相对指数分档，保持浅色面板统一语义色）
const demandLevelInfo = computed(() => {
  const val = demandNumeric.value
  if (val == null) return null
  if (val >= 65) return { label: '高需求', tone: 'is-high' }
  if (val >= 35) return { label: '中高需求', tone: 'is-mid' }
  if (val > 0) return { label: '平稳', tone: 'is-calm' }
  return { label: '零需求', tone: 'is-zero' }
})

// 全区排位与均值对照摘要（在浅色卡 1 内突出结论，不依赖展开浮窗）
const rankCompareSummary = computed(() => {
  const detail = gridDetail.value
  if (!detail?.poisLoaded || detail.demandRank == null || !detail.totalGridCount) return null
  const mean = detail.districtMeanIndex
  const val = detail.demandIndex
  const delta = typeof mean === 'number' && typeof val === 'number'
    ? Number((val - mean).toFixed(1))
    : null
  return {
    rank: detail.demandRank,
    total: detail.totalGridCount,
    delta,
  }
})

// 电站左竖条状态色（快充青绿 / 普充天蓝 / 待核验柔蓝灰）
function getStationAccentClass(station) {
  if (station?.chargeType === 'fast') return 'is-accent-fast'
  if (station?.chargeType === 'regular') return 'is-accent-regular'
  return 'is-accent-unknown'
}

const gridOwnerTotalText = computed(() => {
  if (poisLoading.value) return '加载中'
  if (poiError.value || !gridDetail.value?.poisLoaded) return '待计算'
  const val = gridDetail.value.estimatedOwnerScale
  return typeof val === 'number' && Number.isFinite(val) ? `${val.toFixed(1)}` : '—'
})

const gridCoordText = computed(() => {
  const lng = props.selectedGrid?.centerLng
  const lat = props.selectedGrid?.centerLat
  if (typeof lng !== 'number' || typeof lat !== 'number') return '坐标待读取'
  return `${lng.toFixed(3)}°E, ${lat.toFixed(3)}°N`
})

const gridIndexText = computed(() => {
  const col = gridDetail.value?.col
  const row = gridDetail.value?.row
  if (typeof col !== 'number' || typeof row !== 'number') return '索引待读取'
  return `${col}, ${row}`
})

// 【步骤 6：电站卡片栈展开/收起交互】移入或聚焦时先更新安全高度再展开，焦点完全移出卡槽时收起
function openDeck() {
  if (!hasStations.value) return
  updateDynamicPanelBounds()
  deckExpanded.value = true
}

function closeDeck() {
  deckExpanded.value = false
}

function handleDeckFocusOut(event) {
  if (!event.currentTarget?.contains(event.relatedTarget)) {
    deckExpanded.value = false
  }
}

// 站点属性字段格式化辅助函数（保留未知态提示，不把缺失值猜成「快充」或「0 枪」）
function formatChargeType(chargeType) {
  if (chargeType === 'fast') return '快充'
  if (chargeType === 'regular') return '普通充电'
  return '类型待核验'
}

function formatGunOrUnit(station) {
  if (station.gunCount != null) return `${station.gunCount} 枪`
  if (station.chargerUnitCount != null) return `${station.chargerUnitCount} 桩`
  return '数量待核验'
}

function formatOpenStatus(station) {
  if (station.publicAccess === true) return '对外开放'
  if (station.publicAccess === false) return '非对外开放'
  if (station.accessPolicy) return station.accessPolicy
  return '开放状态待核验'
}

function formatStationCompactLine(station) {
  const power = station.maxGunPowerKw != null ? `${station.maxGunPowerKw} kW` : '功率待核验'
  return `${formatChargeType(station.chargeType)} · ${formatGunOrUnit(station)} · ${power} · ${formatOpenStatus(station)}`
}
</script>

<template>
  <aside ref="sidebarEl" class="grid-info-sidebar" aria-label="左侧网格信息栏">
    <!-- 卡片 1：网格概览与核心参数（未选展示全区概览，选中展示无框 KPI 排布与浮层权重明细） -->
    <section v-if="!props.selectedGrid" class="floating-card hero-card" aria-label="网格选择引导与研究区概览">
      <div class="card-head">
        <div class="card-head-left">
          <h2 class="card-heading">网格概览</h2>
          <span class="soft-pill">{{ dayTypeLabel }} · {{ timePeriodLabel }}</span>
        </div>
      </div>

      <p class="guide-text">
        点击右侧地图六边形，或点击左下角高需求网格，即可联动查看需求指标、车主分布与格内电站。
      </p>

      <div class="hero-overview-row">
        <div class="hero-stat-item">
          <span class="hero-stat-label">研究区网格</span>
          <strong class="hero-stat-val">{{ hexGridStats ? `${hexGridStats.cellCount} 格` : '生成中' }}</strong>
          <span class="hero-stat-sub">{{ hexGridStats ? `边长 ${hexGridStats.sideLengthM} m` : '等待边界' }}</span>
        </div>
        <span class="hero-divider" aria-hidden="true"></span>
        <div class="hero-stat-item">
          <span class="hero-stat-label">充电地点</span>
          <strong class="hero-stat-val">
            <template v-if="stationsLoading">加载中</template>
            <template v-else-if="stationsError">失败</template>
            <template v-else-if="stationsLoaded">{{ props.panelContext.stationTotalCount }} 处</template>
            <template v-else>待加载</template>
          </strong>
          <span class="hero-stat-sub">
            {{
              demandSnapshot?.totalStationsInGrids != null
                ? `格内 ${demandSnapshot.totalStationsInGrids} 处`
                : '高德底表'
            }}
          </span>
        </div>
        <span class="hero-divider" aria-hidden="true"></span>
        <div class="hero-stat-item">
          <span class="hero-stat-label">活动 POI</span>
          <strong class="hero-stat-val">
            <template v-if="poisLoading">加载中</template>
            <template v-else-if="poiError">失败</template>
            <template v-else-if="poiLoaded">{{ props.panelContext.poiTotalCount }}</template>
            <template v-else>待加载</template>
          </strong>
          <span class="hero-stat-sub">五类功能</span>
        </div>
      </div>
    </section>

    <section v-else class="floating-card hero-card is-selected" aria-label="已选网格核心属性与参数">
      <div class="card-head">
        <div class="card-head-left">
          <h2 class="card-heading">网格 {{ props.selectedGrid.gridId }}</h2>
          <span
            v-if="gridDetail?.dominantZone"
            class="zone-pill"
            :style="{
              color: gridDetail.dominantZone.color,
              backgroundColor: `${gridDetail.dominantZone.color}14`,
            }"
            :title="gridDetail.dominantZone.description"
          >
            {{ gridDetail.dominantZone.label }}
          </span>
        </div>

        <div class="card-head-right">
          <button
            type="button"
            class="subtle-action-btn"
            :class="{ 'is-active': paramsExpanded }"
            :aria-expanded="paramsExpanded"
            @click="paramsExpanded = !paramsExpanded"
          >
            {{ paramsExpanded ? '收起明细' : '权重明细' }}
          </button>
          <button
            type="button"
            class="icon-close-btn"
            title="取消选中当前网格"
            aria-label="取消选中当前网格"
            @click="emit('clear-grid')"
          >
            ×
          </button>
        </div>
      </div>

      <!-- 双列核心数字（统一浅色卡片体系，补充等级徽标、热力进度条与全区排位条增强辨识度） -->
      <div class="kpi-split-row">
        <div class="kpi-col">
          <div class="kpi-label-row">
            <span class="kpi-label">相对需求指数</span>
            <span
              v-if="demandLevelInfo"
              class="demand-level-pill"
              :class="demandLevelInfo.tone"
            >
              {{ demandLevelInfo.label }}
            </span>
          </div>
          <div class="kpi-num-line">
            <strong class="kpi-num is-primary">{{ demandText }}</strong>
            <span class="kpi-unit">/ 100</span>
          </div>
          <div class="kpi-gauge-track" aria-hidden="true">
            <span
              class="kpi-gauge-fill"
              :style="{ width: `${demandNumeric != null ? Math.min(100, Math.max(0, demandNumeric)) : 0}%` }"
            ></span>
          </div>
        </div>
        <span class="kpi-vertical-line" aria-hidden="true"></span>
        <div class="kpi-col">
          <span class="kpi-label">格内估算充电车主</span>
          <div class="kpi-num-line">
            <strong class="kpi-num">{{ gridOwnerTotalText }}</strong>
            <span class="kpi-unit">辆</span>
          </div>
          <span class="kpi-sub-hint">
            <template v-if="stationsLoaded">{{ stationList.length }} 站</template>
            <template v-else-if="stationsLoading">加载中</template>
            <template v-else>—</template>
            ·
            <template v-if="poiLoaded && gridDetail?.poiCount != null">{{ gridDetail.poiCount }} POI</template>
            <template v-else-if="poisLoading">加载中</template>
            <template v-else>—</template>
          </span>
        </div>
      </div>

      <!-- 浅色柔底排位对照与基础信息条 -->
      <div v-if="rankCompareSummary" class="rank-inline-strip">
        <span>
          全区排位 <strong class="rank-inline-val">第 {{ rankCompareSummary.rank }} / {{ rankCompareSummary.total }}</strong> 格
        </span>
        <span
          v-if="rankCompareSummary.delta != null"
          class="rank-inline-delta"
          :class="rankCompareSummary.delta >= 0 ? 'is-above' : 'is-below'"
        >
          {{ rankCompareSummary.delta >= 0 ? `高于均值 +${rankCompareSummary.delta.toFixed(1)}` : `低于均值 ${rankCompareSummary.delta.toFixed(1)}` }}
        </span>
      </div>

      <div class="meta-inline-bar">
        <span>
          {{ props.selectedGrid.sideLengthM != null ? `${props.selectedGrid.sideLengthM} m` : '—' }}
          ·
          {{ props.selectedGrid.areaKm2 != null ? `${props.selectedGrid.areaKm2.toFixed(2)} km²` : '—' }}
        </span>
        <span class="is-mono" :title="`中心坐标 ${gridCoordText} · 行列 (${gridIndexText})`">
          {{ gridCoordText }}
        </span>
      </div>

      <!-- 浮层展开其余模型参数明细 -->
      <Transition name="deck-fade">
        <div
          v-if="paramsExpanded"
          class="params-floating-card"
          role="dialog"
          aria-label="其余模型参数与五类权重明细"
        >
          <div class="floating-card-head">
            <span>五类功能区模型参数（网格 {{ props.selectedGrid.gridId }} · 行列 {{ gridIndexText }}）</span>
            <button
              type="button"
              class="floating-close-btn"
              aria-label="关闭模型参数明细"
              @click="paramsExpanded = false"
            >
              ×
            </button>
          </div>

          <div v-if="poiError" class="inline-error">
            <span>{{ poiError }}</span>
            <button type="button" class="inline-retry-btn" @click="emit('retry-pois')">重试</button>
          </div>
          <p v-else-if="poisLoading" class="inline-empty">正在读取五类 POI 与需求参数…</p>
          <p v-else-if="!gridDetail?.poisLoaded" class="inline-empty">POI 数据尚未就绪</p>
          <template v-else>
            <table class="params-table">
              <thead>
                <tr>
                  <th>功能区</th>
                  <th>POI</th>
                  <th>P95基准</th>
                  <th>系数Q</th>
                  <th>时段%</th>
                  <th>+指数</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="item in categoryBreakdown" :key="item.id">
                  <td>
                    <span class="table-cat">
                      <i class="cat-dot" :style="{ backgroundColor: item.color }" aria-hidden="true"></i>
                      {{ item.label }}
                    </span>
                  </td>
                  <td>{{ item.count }}</td>
                  <td>{{ item.benchmarkP95 != null ? item.benchmarkP95.toFixed(1) : '—' }}</td>
                  <td>{{ item.qFactor != null ? item.qFactor.toFixed(1) : '—' }}</td>
                  <td>{{ item.startPercent != null ? item.startPercent.toFixed(2) : '—' }}</td>
                  <td class="is-strong">+{{ item.indexContribution.toFixed(1) }}</td>
                </tr>
              </tbody>
            </table>

            <div class="global-params-note">
              <span>
                全区共同峰值：{{
                  typeof demandSnapshot?.globalPeak === 'number'
                    ? demandSnapshot.globalPeak.toFixed(4)
                    : '—'
                }}（=100）
              </span>
              <span>等权活动权重：0.20 · 非实测订单</span>
            </div>
          </template>
        </div>
      </Transition>
    </section>

    <!-- 卡片 2：选中地区数据背景（默认展示当前选中六边形数据，保留全局参数与充电站数量） -->
    <OwnerScalePieChart
      :has-selected-grid="Boolean(props.selectedGrid)"
      :selected-grid-id="props.selectedGrid?.gridId || ''"
      :day-type-label="dayTypeLabel"
      :time-period-label="timePeriodLabel"
      :pois-loaded="poiLoaded"
      :pois-loading="poisLoading"
      :pois-error="poiError"
      :stations-loaded="stationsLoaded"
      :stations-loading="stationsLoading"
      :stations-error="stationsError"
      :grid-owner-breakdown="gridDetail?.ownerScaleBreakdown || []"
      :grid-estimated-total="gridDetail?.estimatedOwnerScale ?? null"
      :grid-station-count="stationsLoaded && props.selectedGrid ? stationList.length : null"
      :total-station-count="stationsLoaded ? (props.panelContext?.stationTotalCount ?? null) : null"
      :global-peak="demandSnapshot?.globalPeak ?? null"
      :district-scale="demandSnapshot?.districtOwnerScale || null"
    />

    <!-- 卡片 3：格内充电站信息（前 3 张正常平铺展示，第 3 张起叠放折叠；不足 3 处以空置卡槽补齐锁定高度） -->
    <div
      ref="deckSlotEl"
      class="station-deck-slot"
      :class="{ 'has-stations': hasStations, 'has-folded': foldedRemainingCount > 0 }"
      @mouseenter="openDeck"
      @mouseleave="closeDeck"
      @focusin="openDeck"
      @focusout="handleDeckFocusOut"
    >
      <section class="floating-card station-deck-shell" aria-label="当前网格内的充电站信息">
        <div class="card-head">
          <div class="card-head-left">
            <h3 class="section-heading">格内充电站信息</h3>
            <span v-if="foldedRemainingCount > 0" class="soft-pill is-teal">
              第3张起折叠 +{{ foldedRemainingCount }}
            </span>
            <span v-else-if="hasStations" class="soft-pill is-teal">移入看详情</span>
          </div>
          <span class="count-pill">
            <template v-if="!props.selectedGrid">待选网格</template>
            <template v-else-if="stationsLoading">加载中…</template>
            <template v-else-if="stationsError">读取失败</template>
            <template v-else-if="stationsLoaded">共 {{ stationList.length }} 处</template>
            <template v-else>资料缺失</template>
          </span>
        </div>

        <div v-if="!props.selectedGrid" class="deck-state-stage">
          <p class="inline-empty">
            选中任意六边形网格后，在此展示前 3 处充电站并从第 3 张起叠放折叠余下站点。
          </p>
        </div>
        <div v-else-if="stationsError" class="deck-state-stage">
          <div class="inline-error">
            <span>{{ stationsError }}</span>
            <button type="button" class="inline-retry-btn" @click="emit('retry-stations')">重试</button>
          </div>
        </div>
        <div v-else-if="stationsLoading" class="deck-state-stage">
          <p class="inline-empty">正在读取当前网格内的充电站资料…</p>
        </div>
        <div v-else-if="!stationsLoaded" class="deck-state-stage">
          <p class="inline-empty">充电站点数据尚未就绪</p>
        </div>
        <div v-else-if="stationList.length === 0" class="deck-state-stage">
          <p class="inline-empty">
            当前网格内部暂无已记录充电站点（仅统计坐标落入该六边形的站点）。
          </p>
        </div>

        <!-- 静止三卡槽：前 3 处正常展示，从第 3 张起在其下方露出折叠卡边；不足 3 处用等高空置槽补齐 -->
        <div v-else class="deck-three-slots">
          <template v-for="slot in restingSlots" :key="`slot-${slot.rank}`">
            <div
              v-if="slot.station"
              class="deck-slot-wrap"
              :class="{ 'is-folded-anchor': slot.slotIndex === 2 && foldedRemainingCount > 0 }"
            >
              <template v-if="slot.slotIndex === 2 && foldedRemainingCount > 0">
                <div
                  v-for="layer in foldedBackLayerIndexes"
                  :key="`fold-${layer}`"
                  class="deck-back-card"
                  :style="{
                    transform: `translateY(${layer * 4}px) scale(${1 - layer * 0.022})`,
                    zIndex: 8 - layer,
                    opacity: 1 - layer * 0.16,
                  }"
                  aria-hidden="true"
                ></div>
              </template>

              <article class="deck-slot-card" :class="getStationAccentClass(slot.station)">
                <div class="station-card-top">
                  <div class="station-title-row">
                    <span class="station-seq">{{ slot.rank }}</span>
                    <div class="station-name">{{ slot.station.name }}</div>
                  </div>
                  <div class="slot-actions">
                    <span
                      v-if="slot.slotIndex === 2 && foldedRemainingCount > 0"
                      class="fold-more-tag"
                      title="移入可展开查看全部站点"
                    >
                      +{{ foldedRemainingCount }}
                    </span>
                    <button
                      v-if="slot.station.lng != null && slot.station.lat != null"
                      type="button"
                      class="station-locate-btn"
                      title="在地图上定位该充电站"
                      aria-label="在地图上定位该充电站"
                      @click="emit('focus-station', slot.station)"
                    >
                      <svg class="station-locate-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <circle cx="8" cy="8" r="4.5" stroke="currentColor" stroke-width="1.35" />
                        <circle cx="8" cy="8" r="1.5" fill="currentColor" />
                        <path
                          d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8"
                          stroke="currentColor"
                          stroke-width="1.35"
                          stroke-linecap="round"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
                <div class="station-compact-meta">
                  {{ slot.station.address || '地址待补充' }} · {{ formatStationCompactLine(slot.station) }}
                </div>
              </article>
            </div>

            <!-- 不足 3 处时的等高空置卡槽，保证各网格间卡片高度与地图严格齐平 -->
            <div v-else class="station-ghost-slot" aria-label="暂无更多站点空置卡槽">
              <div class="station-card-top">
                <div class="station-title-row">
                  <span class="station-seq is-ghost">{{ slot.rank }}</span>
                  <span class="ghost-slot-title">暂无第 {{ slot.rank }} 处既设充电站</span>
                </div>
                <span class="ghost-slot-tag">空置位</span>
              </div>
              <div class="ghost-slot-meta">
                当前网格共录入 {{ stationList.length }} 处站点（仅统计落入格内的地点）
              </div>
            </div>
          </template>
        </div>
      </section>

      <!-- 移入渐入向下展开卡片栈（顶部严格对齐本卡片自身顶边，不遮挡上方内容） -->
      <Transition name="deck-fade">
        <section
          v-if="deckExpanded && hasStations"
          class="station-deck-expanded"
          :style="{ maxHeight: `${expandedMaxHeight}px` }"
          aria-label="展开的格内充电站卡片列表"
        >
          <div class="card-head">
            <div class="card-head-left">
              <h3 class="section-heading">格内充电站信息</h3>
              <span class="soft-pill is-teal">移出收起</span>
            </div>
            <span class="count-pill">共 {{ stationList.length }} 处</span>
          </div>

          <ul class="deck-expanded-list">
            <li
              v-for="(station, idx) in stationList"
              :key="station.id"
              class="stacked-station-card"
              :class="{ 'is-active': activeStationIndex === idx }"
              :style="{ zIndex: activeStationIndex === idx ? 40 : 20 + idx }"
              @mouseenter="activeStationIndex = idx"
              @focusin="activeStationIndex = idx"
            >
              <div class="station-card-top">
                <div class="station-title-row">
                  <span class="station-seq">{{ idx + 1 }}</span>
                  <div class="station-name">{{ station.name }}</div>
                </div>
                <button
                  v-if="station.lng != null && station.lat != null"
                  type="button"
                  class="station-locate-btn"
                  title="在地图上定位该充电站"
                  aria-label="在地图上定位该充电站"
                  @click="emit('focus-station', station)"
                >
                  <svg class="station-locate-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <circle cx="8" cy="8" r="4.5" stroke="currentColor" stroke-width="1.35" />
                    <circle cx="8" cy="8" r="1.5" fill="currentColor" />
                    <path
                      d="M8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8"
                      stroke="currentColor"
                      stroke-width="1.35"
                      stroke-linecap="round"
                    />
                  </svg>
                </button>
              </div>

              <div v-if="activeStationIndex === idx" class="station-expand-detail">
                <div class="station-address">{{ station.address || '地址信息待补充' }}</div>
                <dl class="station-attrs">
                  <div>
                    <dt>运营商</dt>
                    <dd>{{ station.operator || '待核验' }}</dd>
                  </div>
                  <div>
                    <dt>类型</dt>
                    <dd>{{ formatChargeType(station.chargeType) }}</dd>
                  </div>
                  <div>
                    <dt>枪/桩数</dt>
                    <dd>{{ formatGunOrUnit(station) }}</dd>
                  </div>
                  <div>
                    <dt>最大功率</dt>
                    <dd>{{ station.maxGunPowerKw != null ? `${station.maxGunPowerKw} kW` : '功率待核验' }}</dd>
                  </div>
                  <div>
                    <dt>开放时间</dt>
                    <dd>{{ station.openingHours || '时段待核验' }}</dd>
                  </div>
                  <div>
                    <dt>开放状态</dt>
                    <dd>{{ formatOpenStatus(station) }}</dd>
                  </div>
                </dl>
              </div>
            </li>
          </ul>
        </section>
      </Transition>
    </div>

    <!-- 卡片 4：左下角高需求网格定位模块（仅展示前 5 名高需求网格，一键飞往定位） -->
    <section class="floating-card high-demand-section" aria-label="高需求网格定位">
      <div class="card-head">
        <div class="card-head-left">
          <h3 class="section-heading">高需求网格定位</h3>
          <span class="soft-pill">{{ dayTypeLabel }} · {{ timePeriodLabel }}</span>
        </div>

        <span v-if="topDemandGrids.length > 0" class="count-pill">
          Top {{ topDemandGrids.length }}
        </span>
      </div>

      <div class="high-demand-body">
        <div v-if="poiError" class="inline-error">
          <span>{{ poiError }}</span>
          <button type="button" class="inline-retry-btn" @click="emit('retry-pois')">重试</button>
        </div>
        <p v-else-if="poisLoading" class="inline-empty">正在计算全区网格需求排行…</p>
        <p v-else-if="topDemandGrids.length === 0" class="inline-empty">网格需求数据尚未就绪</p>
        <ul v-else class="high-demand-list">
          <li v-for="(item, idx) in topDemandGrids" :key="item.gridId">
            <button
              type="button"
              class="high-demand-row"
              :class="[
                idx < 3 ? `is-top-${idx + 1}` : '',
                { 'is-selected': props.selectedGrid?.gridId === item.gridId },
              ]"
              @click="emit('focus-grid', item.gridSummary)"
            >
              <span
                class="hd-row-fill"
                :style="{ width: `${Math.max(10, Math.min(100, item.demandIndex))}%` }"
                aria-hidden="true"
              ></span>
              <span class="rank-badge" :class="idx < 3 ? `is-rank-${idx + 1}` : ''">{{ idx + 1 }}</span>
              <span class="hd-grid-id">{{ item.gridId }}</span>
              <span class="hd-meta">
                {{ item.dominantLabel }}
                <template v-if="item.stationCount != null"> · {{ item.stationCount }}站</template>
              </span>
              <span class="hd-score">{{ item.demandIndex.toFixed(1) }}</span>
            </button>
          </li>
        </ul>
      </div>
    </section>
  </aside>
</template>

<style scoped>
.grid-info-sidebar {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  min-height: 0;
}

.floating-card {
  position: relative;
  padding: 12px 14px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.07);
  border-radius: 14px;
  box-shadow: 0 4px 18px -4px rgba(15, 23, 42, 0.07), 0 1px 3px rgba(15, 23, 42, 0.04);
}

.hero-card {
  background: linear-gradient(155deg, #ffffff 0%, #f5f9fd 100%);
  flex-shrink: 0;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  flex-shrink: 0;
}

.card-head-left,
.card-head-right {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.card-heading {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.section-heading {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
}

.soft-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.soft-pill.is-teal {
  background: #ecfdf5;
  color: #0f766e;
}

.count-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.zone-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.subtle-action-btn {
  height: 24px;
  padding: 0 9px;
  border: 1px solid #e2e8f0;
  border-radius: 7px;
  background: #ffffff;
  font-size: 11px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.subtle-action-btn:hover {
  background: #f8fafc;
  border-color: #cbd5e1;
  color: #0f172a;
}

.subtle-action-btn.is-active {
  background: #f0fdfa;
  border-color: #0f766e;
  color: #0f766e;
}

.icon-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid #e2e8f0;
  border-radius: 7px;
  background: #ffffff;
  color: #64748b;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.icon-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.guide-text {
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.5;
  color: #64748b;
}

.hero-overview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid #e8eef5;
}

.hero-stat-item {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.hero-stat-label {
  font-size: 10.5px;
  color: #64748b;
}

.hero-stat-val {
  font-size: 14px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.hero-stat-sub {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hero-divider {
  width: 1px;
  height: 32px;
  background: #e2e8f0;
  flex-shrink: 0;
}

/* 已选网格无边框双列 KPI 区 */
.kpi-split-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 2px 0 8px;
}

.kpi-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.kpi-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.kpi-label {
  font-size: 11px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.demand-level-pill {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 16px;
  white-space: nowrap;
}

.demand-level-pill.is-high {
  background: #ffedd5;
  color: #c2410c;
}

.demand-level-pill.is-mid {
  background: #fef3c7;
  color: #b45309;
}

.demand-level-pill.is-calm {
  background: #ecfdf5;
  color: #0f766e;
}

.demand-level-pill.is-zero {
  background: #f1f5f9;
  color: #64748b;
}

.kpi-num-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
}

.kpi-num {
  font-size: 24px;
  font-weight: 800;
  line-height: 1.08;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.kpi-num.is-primary {
  color: #0f766e;
}

.kpi-unit {
  font-size: 11.5px;
  color: #64748b;
}

.kpi-gauge-track {
  margin-top: 4px;
  height: 4px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.kpi-gauge-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #14b8a6 0%, #f59e0b 75%, #f97316 100%);
  transition: width 0.28s ease;
}

.kpi-sub-hint {
  margin-top: 2px;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.kpi-vertical-line {
  width: 1px;
  height: 44px;
  background: #e2e8f0;
  flex-shrink: 0;
}

.rank-inline-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  margin-bottom: 6px;
  border-radius: 8px;
  background: #f4f8fb;
  border: 1px solid #e4edf5;
  font-size: 11px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.rank-inline-val {
  color: #0f172a;
  font-weight: 700;
}

.rank-inline-delta {
  font-weight: 700;
}

.rank-inline-delta.is-above {
  color: #0f766e;
}

.rank-inline-delta.is-below {
  color: #64748b;
}

.meta-inline-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid #e8eef5;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.is-mono {
  font-family: var(--font-mono);
}

.params-floating-card {
  position: absolute;
  top: 42px;
  left: 6px;
  right: 6px;
  z-index: 35;
  padding: 12px 13px;
  border: 1px solid #cbd5e1;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.99);
  box-shadow: 0 16px 36px rgba(15, 23, 42, 0.16);
}

.floating-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
}

.floating-close-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid #e2e8f0;
  border-radius: 5px;
  background: #f8fafc;
  color: #64748b;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.floating-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.params-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.params-table th {
  padding: 4px 3px;
  border-bottom: 1px solid #e2e8f0;
  font-weight: 600;
  color: #64748b;
  text-align: right;
}

.params-table th:first-child {
  text-align: left;
}

.params-table td {
  padding: 5px 3px;
  border-bottom: 1px solid #f1f5f9;
  color: #334155;
  text-align: right;
}

.params-table td:first-child {
  text-align: left;
}

.params-table td.is-strong {
  font-weight: 600;
  color: #0f766e;
}

.table-cat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.cat-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.global-params-note {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px 8px;
  margin-top: 6px;
  font-size: 10px;
  color: #64748b;
}

/* 卡片 3：格内充电站（固定三卡槽高度，前 3 张正常显示，第 3 张起向下折叠，不足 3 张用空置槽补齐） */
.station-deck-slot {
  position: relative;
  flex-shrink: 0;
  height: 232px;
  display: flex;
  flex-direction: column;
}

.station-deck-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  padding: 10px 14px;
  background: linear-gradient(180deg, #ffffff 0%, #f6fbf9 100%);
  overflow: hidden;
}

.station-deck-expanded {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  padding: 10px 14px 12px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.99);
  box-shadow: 0 18px 40px -6px rgba(15, 23, 42, 0.2), 0 4px 12px rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.deck-fade-enter-active {
  transition: opacity 0.22s cubic-bezier(0.22, 1, 0.36, 1), transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

.deck-fade-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.deck-fade-enter-from,
.deck-fade-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.985);
}

.deck-state-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.deck-state-stage .inline-empty,
.deck-state-stage .inline-error {
  width: 100%;
  text-align: center;
}

.deck-three-slots {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: repeat(3, minmax(0, 1fr));
  gap: 6px;
  padding-bottom: 2px;
}

.station-deck-slot.has-folded .deck-three-slots {
  padding-bottom: 9px;
}

.deck-slot-wrap {
  position: relative;
  width: 100%;
  min-width: 0;
  min-height: 0;
}

.deck-back-card {
  position: absolute;
  inset: 0;
  border: 1px solid #d5e0ec;
  border-radius: 10px;
  background: #edf2f7;
  box-shadow: 0 2px 5px rgba(15, 23, 42, 0.06);
  transform-origin: center bottom;
  pointer-events: none;
}

.deck-slot-card {
  position: relative;
  z-index: 10;
  width: 100%;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 4px 10px 4px 13px;
  border: 1px solid #d5e0ec;
  border-radius: 10px;
  background: #ffffff;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05);
  overflow: hidden;
  cursor: pointer;
}

.deck-slot-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 5px;
  bottom: 5px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: #94a3b8;
}

.deck-slot-card.is-accent-fast::before {
  background: #0f766e;
}

.deck-slot-card.is-accent-regular::before {
  background: #0284c7;
}

.deck-slot-card.is-accent-unknown::before {
  background: #64748b;
}

.slot-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.fold-more-tag {
  padding: 1px 6px;
  border: 1px solid #a7f3d0;
  border-radius: 999px;
  background: #ecfdf5;
  color: #0f766e;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.station-ghost-slot {
  width: 100%;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 4px 10px;
  border: 1px dashed #d7e2ed;
  border-radius: 10px;
  background: #f8fafc;
  overflow: hidden;
}

.station-seq.is-ghost {
  background: #e2e8f0;
  color: #94a3b8;
}

.ghost-slot-title {
  font-size: 11.5px;
  font-weight: 500;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ghost-slot-tag {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 5px;
  background: #f1f5f9;
  color: #94a3b8;
  font-size: 10px;
  font-weight: 500;
}

.ghost-slot-meta {
  margin-top: 1px;
  font-size: 10.5px;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.deck-expanded-list {
  list-style: none;
  margin: 0;
  padding: 4px 2px 2px;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  scrollbar-width: thin;
}

.stacked-station-card {
  position: relative;
  padding: 7px 10px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  box-shadow: 0 -2px 6px rgba(15, 23, 42, 0.04);
  transition: background-color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
  cursor: pointer;
}

.stacked-station-card + .stacked-station-card {
  margin-top: -5px;
}

.stacked-station-card.is-active {
  background: #ffffff;
  border-color: #0f766e;
  box-shadow: 0 6px 16px rgba(15, 118, 110, 0.12);
}

.station-expand-detail {
  animation: detailFadeIn 0.18s ease;
}

@keyframes detailFadeIn {
  from {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.station-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.station-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.station-seq {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border-radius: 50%;
  background: #e2e8f0;
  color: #334155;
  font-size: 10px;
  font-weight: 700;
  flex-shrink: 0;
}

.stacked-station-card.is-active .station-seq {
  background: #0f766e;
  color: #ffffff;
}

.station-name {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stacked-station-card.is-active .station-name {
  white-space: normal;
}

.station-locate-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 22px;
  padding: 0;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  color: #0f766e;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.station-locate-icon {
  width: 13px;
  height: 13px;
  display: block;
}

.station-locate-btn:hover {
  background: #f0fdfa;
  border-color: #0f766e;
}

.station-address {
  margin-top: 3px;
  font-size: 11px;
  color: #64748b;
  line-height: 1.35;
}

.station-compact-meta {
  margin-top: 1px;
  font-size: 10.5px;
  line-height: 1.3;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.station-attrs {
  margin: 6px 0 0;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px 10px;
  font-size: 11px;
}

.station-attrs div {
  display: flex;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.station-attrs dt {
  color: #94a3b8;
  white-space: nowrap;
}

.station-attrs dd {
  margin: 0;
  color: #334155;
  font-weight: 500;
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.inline-empty {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f8fafc;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.45;
}

.inline-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid #fecaca;
  border-radius: 8px;
  background: #fef2f2;
  color: #b91c1c;
  font-size: 11.5px;
}

.inline-retry-btn {
  flex-shrink: 0;
  padding: 3px 8px;
  border: 1px solid #fca5a5;
  border-radius: 5px;
  background: #ffffff;
  color: #991b1b;
  font-size: 11px;
  cursor: pointer;
}

/* 卡片 4：高需求网格定位（放大每行高度，按 5 行等高均分填满剩余高度，与右侧底边齐平） */
.high-demand-section {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 11px 14px 12px;
}

.high-demand-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.high-demand-list {
  flex: 1;
  min-height: 0;
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-rows: repeat(5, minmax(36px, 1fr));
  gap: 7px;
}

.high-demand-list li {
  min-height: 0;
}

.high-demand-row {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  display: grid;
  grid-template-columns: 24px auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border: 1px solid #e6edf5;
  border-radius: 10px;
  background: #f8fafc;
  font-size: 13px;
  color: #0f172a;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.high-demand-row.is-top-1 {
  border-color: rgba(245, 158, 11, 0.36);
  background: #fffdf7;
}

.hd-row-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  border-radius: 10px;
  background: linear-gradient(90deg, rgba(14, 165, 233, 0.07) 0%, rgba(15, 118, 110, 0.15) 100%);
  pointer-events: none;
  transition: width 0.28s ease;
}

.high-demand-row.is-top-1 .hd-row-fill {
  background: linear-gradient(90deg, rgba(251, 191, 36, 0.11) 0%, rgba(245, 158, 11, 0.22) 100%);
}

.high-demand-row.is-top-2 .hd-row-fill {
  background: linear-gradient(90deg, rgba(14, 165, 233, 0.09) 0%, rgba(2, 132, 199, 0.18) 100%);
}

.high-demand-row:hover {
  border-color: #94a3b8;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.06);
}

.high-demand-row.is-selected {
  background: #fffbeb;
  border-color: #f59e0b;
  box-shadow: 0 2px 8px rgba(245, 158, 11, 0.14);
}

.rank-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: #e9eff6;
  color: #64748b;
  font-size: 11.5px;
  font-weight: 700;
}

.rank-badge.is-rank-1 {
  background: linear-gradient(135deg, #fef3c7, #fde68a);
  color: #b45309;
}

.rank-badge.is-rank-2 {
  background: linear-gradient(135deg, #e0f2fe, #bae6fd);
  color: #0369a1;
}

.rank-badge.is-rank-3 {
  background: linear-gradient(135deg, #ccfbf1, #99f6e4);
  color: #0f766e;
}

.hd-grid-id {
  position: relative;
  font-size: 13px;
  font-weight: 800;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.hd-meta {
  position: relative;
  font-size: 11.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hd-score {
  position: relative;
  min-width: 34px;
  text-align: right;
  font-size: 14.5px;
  font-weight: 800;
  color: #0f766e;
  font-variant-numeric: tabular-nums;
}

.high-demand-row.is-top-1 .hd-score {
  color: #b45309;
}

/* 偏矮桌面屏（如 1280×800 / 1366×768）同步收紧纵向间距，确保四卡总高度严格与右侧地图+分析带齐平不溢屏 */
@media (max-height: 860px) {
  .grid-info-sidebar {
    gap: 6px;
  }

  .hero-card {
    padding: 7px 11px;
  }

  .card-head {
    margin-bottom: 4px;
  }

  .guide-text {
    margin-bottom: 5px;
    font-size: 11.5px;
    line-height: 1.38;
  }

  .kpi-split-row {
    padding: 0 0 3px;
  }

  .kpi-num {
    font-size: 20px;
  }

  .kpi-gauge-track {
    margin-top: 2px;
    height: 3px;
  }

  .rank-inline-strip {
    padding: 2px 7px;
    margin-bottom: 3px;
    font-size: 10px;
  }

  .meta-inline-bar {
    padding-top: 3px;
    font-size: 10px;
  }

  .station-deck-slot {
    height: 150px;
  }

  .station-deck-shell {
    padding: 7px 11px;
  }

  .deck-three-slots {
    gap: 3px;
    padding-bottom: 1px;
  }

  .station-deck-slot.has-folded .deck-three-slots {
    padding-bottom: 6px;
  }

  .deck-slot-card,
  .station-ghost-slot {
    padding: 2px 8px;
    border-radius: 8px;
  }

  .station-name,
  .ghost-slot-title {
    font-size: 11.5px;
    line-height: 1.25;
  }

  .station-compact-meta,
  .ghost-slot-meta {
    margin-top: 0;
    font-size: 10px;
    line-height: 1.25;
  }

  .station-locate-btn {
    width: 22px;
    height: 20px;
  }

  .station-locate-icon {
    width: 12px;
    height: 12px;
  }

  .high-demand-section {
    padding: 7px 11px 8px;
  }

  .high-demand-list {
    grid-template-rows: repeat(5, minmax(0, 1fr));
    gap: 3px;
  }

  .high-demand-row {
    grid-template-columns: 20px auto minmax(0, 1fr) auto;
    gap: 6px;
    padding: 0 8px;
    border-radius: 8px;
    font-size: 12px;
  }

  .rank-badge {
    width: 19px;
    height: 19px;
    font-size: 10.5px;
  }

  .hd-grid-id {
    font-size: 12px;
  }

  .hd-meta {
    font-size: 11px;
  }

  .hd-bar-track {
    width: 44px;
    height: 5px;
  }

  .hd-score {
    min-width: 28px;
    font-size: 12px;
  }
}
</style>
