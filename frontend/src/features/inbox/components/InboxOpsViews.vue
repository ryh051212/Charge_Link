<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import { buildErrorReportPairQrUrl } from '../../auth/api/errorReportsApi.js'
import {
  buildDonutSegments,
  computeFiveHourArrivals,
  FALLBACK_PHOTO_SVG,
  INBOX_ROLES,
} from '../models/stationInboxModel.js'
import InboxPageScopeSelect from './InboxPageScopeSelect.vue'

// v13 运营三大模块视图：
// - plots（候选地块核验）：GPS 围栏偏移仪表、实拍核验、校准采纳/退回重拍与 2D 地图直达定位；
// - review（值班复盘）：4 项闭环 KPI、高频异常站点排行、遗留待办、一键复制交接摘要与导出 JSON；
// - bridge（通道与规则）：SSE 状态与后端配对码、守卫规则实时阈值配置、全套移动端回传演练触发箱。

const props = defineProps({
  view: {
    type: String,
    required: true, // 'plots' | 'review' | 'bridge'
  },
  // plots
  plots: {
    type: Array,
    default: () => [],
  },
  plotFilter: {
    type: String,
    default: 'all',
  },
  plotStats: {
    type: Object,
    default: () => ({ total: 0, drift_out: 0, in_fence: 0, adopted: 0 }),
  },
  fenceMaxOffset: {
    type: Number,
    default: 25,
  },
  // review
  reviewRange: {
    type: String,
    default: 'shift',
  },
  reviewMetrics: {
    type: Object,
    default: () => ({
      totalRecs: 0,
      closedRecs: 0,
      closeRate: 0,
      issueTotal: 0,
      openTasks: 0,
      waitAssign: 0,
      ownerCount: 0,
      opsCount: 0,
      surveyCount: 0,
      rankedStations: [],
      leftovers: [],
    }),
  },
  allSnapshots: {
    type: Array,
    default: () => [],
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  clockHour: {
    type: Number,
    default: () => new Date().getHours(),
  },
  hourOffset: {
    type: Number,
    default: 0,
  },
  // bridge
  sseOnline: {
    type: Boolean,
    default: true,
  },
  coldStartDemo: {
    type: Boolean,
    default: false,
  },
  lastSyncAt: {
    type: String,
    default: '',
  },
  pairInfo: {
    type: Object,
    default: null,
  },
  ownerGate: {
    type: Number,
    default: 3,
  },
  flashConfirmId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits([
  'update:plotFilter',
  'adopt-plot',
  'reject-plot',
  'locate-plot',
  'update:reviewRange',
  'copy-shift-summary',
  'export-json',
  'open-station',
  'focus-station-state',
  'advance-hour',
  'reset-hour',
  'open-record',
  'toggle-sse',
  'toggle-cold',
  'update:ownerGate',
  'update:fenceMaxOffset',
  'run-sim',
])

const PLOT_SEGMENTS = [
  { id: 'all', label: '全部' },
  { id: 'drift_out', label: '围栏外' },
  { id: 'in_fence', label: '待采纳' },
  { id: 'adopted', label: '已入库' },
]

const PLOT_STATUS_META = {
  drift_out: { label: '围栏外漂移', tone: 'danger' },
  in_fence: { label: '围栏内待采纳', tone: 'warn' },
  adopted: { label: '已核验入库', tone: 'ok' },
}

const plotScopeOptions = computed(() => [
  { value: 'all', label: `全部地块 (${props.plotStats.total ?? 0})` },
  { value: 'drift_out', label: '围栏外' },
  { value: 'in_fence', label: '待采纳' },
  { value: 'adopted', label: '已入库' },
])

// 区分「无外业地块数据」与「围栏状态筛选为空」
const plotEmptyMeta = computed(() => {
  const total = props.plotStats?.total ?? 0
  const filterKey = props.plotFilter
  if (total === 0) {
    return {
      isFiltered: false,
      title: '暂无外业候选地块回传',
    }
  }
  const filterLabel = PLOT_SEGMENTS.find(seg => seg.id === filterKey)?.label || filterKey
  return {
    isFiltered: true,
    title: `「${filterLabel}」下暂无候选地块`,
  }
})

const reviewScopeOptions = [
  { value: 'shift', label: '当前班次' },
  { value: '24h', label: '近 24 小时' },
  { value: 'week', label: '本周累计' },
]

// 站点运营图表（由站点详情迁移至值班复盘统计页，支持按站点切换）
const chartStationId = ref('')
const hoveredDonutKey = ref('')

const chartSnapshot = computed(() => {
  const list = props.allSnapshots || []
  if (!list.length) return null
  if (chartStationId.value) {
    const matched = list.find(s => String(s.station.id) === String(chartStationId.value))
    if (matched) return matched
  }
  const topId = props.reviewMetrics?.rankedStations?.[0]?.station?.id
  if (topId != null) {
    const ranked = list.find(s => String(s.station.id) === String(topId))
    if (ranked) return ranked
  }
  return list[0]
})

const fiveHourArrivals = computed(() => (
  chartSnapshot.value
    ? computeFiveHourArrivals(chartSnapshot.value, {
        dayType: props.dayType,
        baseHour: props.clockHour,
        hourOffset: props.hourOffset,
      })
    : null
))

const donutData = computed(() => (
  buildDonutSegments(chartSnapshot.value?.bays || [])
))

const donutCenterDisplay = computed(() => {
  const segs = donutData.value?.segments || []
  const matched = hoveredDonutKey.value ? segs.find(s => s.key === hoveredDonutKey.value) : null
  if (matched) return { num: matched.count, label: matched.label }
  return { num: donutData.value?.total || 0, label: '总充电枪' }
})

const bridgeScopeVal = computed(() => (
  !props.sseOnline ? 'offline' : (props.coldStartDemo ? 'cold' : 'online')
))

const bridgeScopeOptions = [
  { value: 'online', label: '后端 SSE · 在线' },
  { value: 'offline', label: '断连快照演练' },
  { value: 'cold', label: '空数据冷启动预览' },
]

const BRIDGE_SIM_ITEMS = [
  { key: 'wrong-bay', dot: 'danger', label: '填错枪号' },
  { key: 'fault', dot: 'danger', label: '故障封枪' },
  { key: 'owner-block', dot: 'warn', label: '油车占位' },
  { key: 'repair', dot: 'ok', label: '修后回传' },
  { key: 'lock', dot: 'accent', label: '预约锁桩' },
  { key: 'plot-drift', dot: 'warn', label: '地块围栏漂移' },
]

const pairTokenDisplay = computed(() => (
  props.pairInfo?.pair_token || props.pairInfo?.token || 'CL-8000-LIVE'
))

const pairBaseUrlDisplay = computed(() => (
  props.pairInfo?.effective_base_url || props.pairInfo?.pc_base_url || ''
))

const pairMobilePwaUrl = computed(() => {
  const lanIp = props.pairInfo?.lan_ip
  const tok = props.pairInfo?.pair_token
  if (!lanIp || !tok) return ''
  return `http://${lanIp}:8090/?t=${tok}`
})

const pairQrSrc = computed(() => (
  props.pairInfo?.pair_token
    ? buildErrorReportPairQrUrl('', props.pairInfo.pair_token)
    : ''
))

const qrLoadFailed = ref(false)
const copiedTip = ref('')
let copyTipTimer = null

watch(pairQrSrc, () => {
  qrLoadFailed.value = false
})

onUnmounted(() => {
  if (copyTipTimer) {
    window.clearTimeout(copyTipTimer)
    copyTipTimer = null
  }
})

async function handleCopyMobileLink() {
  const target = pairMobilePwaUrl.value || props.pairInfo?.pair_url || ''
  if (!target) return
  if (copyTipTimer) window.clearTimeout(copyTipTimer)
  try {
    await navigator.clipboard?.writeText(target)
    copiedTip.value = '已复制直连地址'
    copyTipTimer = window.setTimeout(() => { copiedTip.value = '' }, 2000)
  } catch {
    copiedTip.value = target
    copyTipTimer = window.setTimeout(() => { copiedTip.value = '' }, 2500)
  }
}

function handleBridgeScopeChange(val) {
  emit('toggle-sse', val === 'offline')
  emit('toggle-cold', val === 'cold')
}

function handlePhotoError(event) {
  event.target.onerror = null
  event.target.src = FALLBACK_PHOTO_SVG
}

function handleCardPointerMove(event) {
  const card = event.currentTarget
  if (!card) return
  const rect = card.getBoundingClientRect()
  card.style.setProperty('--mx', `${(event.clientX - rect.left).toFixed(1)}px`)
  card.style.setProperty('--my', `${(event.clientY - rect.top).toFixed(1)}px`)
}
</script>

<template>
  <!-- 模块四：候选地块核验 -->
  <div v-if="props.view === 'plots'" class="ib-ops-stack">
    <div class="ib-head-bar">
      <div class="ib-head-title">
        <h1>候选地块核验</h1>
        <InboxPageScopeSelect
          :model-value="props.plotFilter"
          :options="plotScopeOptions"
          aria-label="选择地块围栏范围"
          @update:model-value="val => emit('update:plotFilter', val)"
        />
      </div>
      <span class="ib-sp"></span>

      <div class="ib-seg" role="tablist" aria-label="按围栏状态筛选">
        <button
          v-for="seg in PLOT_SEGMENTS"
          :key="seg.id"
          type="button"
          role="tab"
          :aria-selected="props.plotFilter === seg.id"
          :class="{ on: props.plotFilter === seg.id }"
          @click="emit('update:plotFilter', seg.id)"
        >
          {{ seg.label }}
        </button>
      </div>
    </div>

    <div v-if="props.plots.length" class="ib-plots-grid">
      <article
        v-for="p in props.plots"
        :key="p.id"
        class="ib-plot-card"
        :class="{
          'is-issue': p.fenceStatus === 'drift_out' || p.offsetM > props.fenceMaxOffset,
          'is-flash-confirm': props.flashConfirmId === p.id,
        }"
        @pointermove="handleCardPointerMove"
      >
        <div class="ib-plot-hd">
          <h3 class="ib-plot-title">{{ p.id }} · {{ p.name }}</h3>
          <span class="ib-tag" :class="PLOT_STATUS_META[p.fenceStatus]?.tone || ''">
            <i class="ib-dot" :class="PLOT_STATUS_META[p.fenceStatus]?.tone || ''"></i>
            {{ PLOT_STATUS_META[p.fenceStatus]?.label || '待核验' }}
          </span>
        </div>

        <div class="ib-plot-cover">
          <img
            :src="p.shot || FALLBACK_PHOTO_SVG"
            :alt="p.name"
            @error="handlePhotoError"
          >
          <span
            class="ib-src-pill"
            :class="{ issue: p.fenceStatus === 'drift_out' || p.offsetM > props.fenceMaxOffset }"
          >
            <span class="ib-src-txt">勘察端 · {{ p.surveyor }} {{ p.at }}</span>
          </span>
        </div>

        <div class="ib-fence-meter">
          <div class="ib-fence-meter-row">
            <span>GPS 偏移（≤ {{ props.fenceMaxOffset }}m）</span>
            <strong
              class="ib-num"
              :class="(p.fenceStatus === 'drift_out' || p.offsetM > props.fenceMaxOffset) ? 'is-danger-tx' : 'is-ok-tx'"
            >
              ±{{ p.offsetM }}m
            </strong>
          </div>
          <div class="ib-fence-track">
            <div
              class="ib-fence-fill"
              :class="{ 'is-drift': p.fenceStatus === 'drift_out' || p.offsetM > props.fenceMaxOffset }"
              :style="{ width: `${Math.min(100, Math.round((p.offsetM / 50) * 100))}%` }"
            ></div>
          </div>
        </div>

        <div class="ib-plot-meta">
          <span>{{ p.estBays }} 枪</span>
          <span>·</span>
          <span>箱变 {{ p.cab }}</span>
          <span>·</span>
          <span class="ib-num">{{ Number(p.lng).toFixed(4) }}, {{ Number(p.lat).toFixed(4) }}</span>
        </div>

        <div class="ib-plot-acts">
          <button
            v-if="p.fenceStatus !== 'adopted'"
            type="button"
            class="ib-pill xs primary"
            @click="emit('adopt-plot', p.id)"
          >
            校准采纳
          </button>
          <button
            v-if="p.fenceStatus !== 'adopted'"
            type="button"
            class="ib-pill xs soft-danger"
            @click="emit('reject-plot', p.id)"
          >
            退回重拍
          </button>
          <button
            type="button"
            class="ib-pill xs card-bg"
            @click="emit('locate-plot', p)"
          >
            2D 定位
          </button>
        </div>
      </article>
    </div>

    <div v-else class="ib-empty-plain">
      <strong>{{ plotEmptyMeta.title }}</strong>
      <div class="ib-empty-acts">
        <button v-if="plotEmptyMeta.isFiltered" type="button" @click="emit('update:plotFilter', 'all')">
          清除围栏筛选
        </button>
        <button type="button" @click="emit('run-sim', 'plot-drift')">模拟勘察地块围栏漂移</button>
      </div>
    </div>
  </div>

  <!-- 模块五：值班复盘 -->
  <div v-else-if="props.view === 'review'" class="ib-ops-stack">
    <div class="ib-head-bar">
      <div class="ib-head-title">
        <h1>值班复盘</h1>
        <InboxPageScopeSelect
          :model-value="props.reviewRange"
          :options="reviewScopeOptions"
          aria-label="选择复盘时间范围"
          @update:model-value="val => emit('update:reviewRange', val)"
        />
      </div>
      <span class="ib-sp"></span>

      <button type="button" class="ib-pill sm card-bg" @click="emit('copy-shift-summary')">
        复制摘要
      </button>
      <button type="button" class="ib-pill sm primary" @click="emit('export-json')">
        导出 JSON
      </button>
    </div>

    <section class="ib-review-kpis">
      <article class="ib-rk-card">
        <span class="ib-rk-lbl">回传闭环率</span>
        <span class="ib-rk-val">{{ props.reviewMetrics.closeRate }}%</span>
        <span class="ib-rk-sub">{{ props.reviewMetrics.closedRecs }} / {{ props.reviewMetrics.totalRecs }} 条</span>
      </article>
      <article class="ib-rk-card">
        <span class="ib-rk-lbl">待纠错拦截</span>
        <span class="ib-rk-val is-danger-tx">{{ props.reviewMetrics.issueTotal }}</span>
        <span class="ib-rk-sub">冲突 / 封面 / 围栏</span>
      </article>
      <article class="ib-rk-card">
        <span class="ib-rk-lbl">未闭环工单</span>
        <span class="ib-rk-val is-warn-tx">{{ props.reviewMetrics.openTasks }}</span>
        <span class="ib-rk-sub">待接单 {{ props.reviewMetrics.waitAssign }}</span>
      </article>
      <article class="ib-rk-card">
        <span class="ib-rk-lbl">三端回传</span>
        <span class="ib-rk-val">{{ props.reviewMetrics.totalRecs }}</span>
        <span class="ib-rk-sub">
          车 {{ props.reviewMetrics.ownerCount }} · 运 {{ props.reviewMetrics.opsCount }} · 勘 {{ props.reviewMetrics.surveyCount }}
        </span>
      </article>
    </section>

    <section class="ib-review-bottom">
      <article class="ib-panel-box">
        <div class="ib-panel-hd">
          <h2>高频异常站点</h2>
        </div>
        <div class="ib-panel-bd">
          <div v-if="props.reviewMetrics.rankedStations.length" class="ib-rank-list">
            <div
              v-for="item in props.reviewMetrics.rankedStations"
              :key="item.station.id"
              class="ib-rank-row"
            >
              <button
                type="button"
                class="ib-rank-st-link"
                :title="item.station.name"
                @click="emit('open-station', item.station.id)"
              >
                {{ item.station.name }}
              </button>
              <div class="ib-rank-bar-bg">
                <div
                  class="ib-rank-bar-fill"
                  :class="{ 'is-danger': item.isHot }"
                  :style="{ width: `${item.pct}%` }"
                ></div>
              </div>
              <span class="ib-num ib-rank-val">{{ item.score }} 项</span>
            </div>
          </div>
          <div v-else class="ib-empty">
            <span class="ib-empty-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3.5 14.5h11M5.5 12V8.5M9 12V5.5M12.5 12V9.5" />
              </svg>
            </span>
            <strong class="ib-empty-title">本时段暂无异常站点排行</strong>
            <span class="ib-empty-desc">所选复盘范围内各站点均未累计异常记录。</span>
          </div>
        </div>
      </article>

      <article class="ib-panel-box">
        <div class="ib-panel-hd">
          <h2>遗留待办</h2>
        </div>
        <div class="ib-panel-bd">
          <div v-if="props.reviewMetrics.leftovers.length" class="ib-mini-list">
            <button
              v-for="r in props.reviewMetrics.leftovers"
              :key="r.id"
              type="button"
              class="ib-mini-item"
              @click="emit('open-record', r.id)"
            >
              <div class="ib-mini-top">
                <span class="ib-dot" :class="r.uploadIssue ? 'danger' : 'warn'"></span>
                <span>{{ r.title }}</span>
              </div>
              <div class="ib-mini-meta">
                <span>{{ INBOX_ROLES[r.role]?.side || '移动端' }}</span>
                <span>{{ r.origin?.who || '' }}</span>
                <span class="ib-num ib-mini-time">{{ r.recvAt }}</span>
              </div>
            </button>
          </div>
          <div v-else class="ib-empty">
            <span class="ib-empty-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="9" cy="9" r="6" />
                <path d="m6.4 9.2 1.8 1.8 3.6-3.8" />
              </svg>
            </span>
            <strong class="ib-empty-title">当前已全部闭环</strong>
            <span class="ib-empty-desc">本时段没有遗留的未处理回传单，可直接复制交接摘要。</span>
          </div>
        </div>
      </article>
    </section>

    <section v-if="chartSnapshot" class="ib-review-charts" aria-label="站点运营图表">
      <div class="ib-rc-head">
        <h2>运营图表</h2>
        <select
          class="ib-rc-select"
          :value="String(chartSnapshot.station.id)"
          aria-label="选择查看运营图表的站点"
          @change="chartStationId = $event.target.value"
        >
          <option v-for="snap in props.allSnapshots" :key="snap.station.id" :value="String(snap.station.id)">
            {{ snap.station.name }}
          </option>
        </select>
        <span class="ib-rc-meta ib-num">
          <template v-if="fiveHourArrivals">近 5h {{ fiveHourArrivals.totalCars }} 辆 · </template>空闲 {{ chartSnapshot.idle }}/{{ chartSnapshot.bays.length }} 枪
        </span>
        <span class="ib-sp"></span>
        <button type="button" class="ib-chart-btn" @click="emit('open-station', chartSnapshot.station.id)">
          查看站点 →
        </button>
      </div>

      <div class="ib-charts-row">
        <article v-if="fiveHourArrivals" class="ib-panel-box ib-chart-card">
          <div class="ib-chart-hd">
            <h3>近 5 小时来车</h3>
            <span class="ib-chart-sub">辆</span>
            <span class="ib-sp"></span>
            <button
              v-if="props.hourOffset !== 0"
              type="button"
              class="ib-chart-btn"
              @click="emit('reset-hour')"
            >
              当前
            </button>
            <button type="button" class="ib-chart-btn" @click="emit('advance-hour')">
              +1h
            </button>
          </div>

          <div class="ib-chart-bd">
            <div class="ib-bar-chart-stage">
              <div class="ib-bar-y-axis" aria-hidden="true">
                <span>{{ fiveHourArrivals.domainMax }}</span>
                <span>{{ fiveHourArrivals.midVal }}</span>
                <span>0</span>
              </div>
              <div class="ib-bar-plot-area">
                <div class="ib-bar-grid-lines" aria-hidden="true">
                  <i></i><i></i><i></i>
                </div>
                <div class="ib-bar-chart-wrap">
                  <div
                    v-for="slot in fiveHourArrivals.slots"
                    :key="slot.label"
                    class="ib-bar-col"
                    :class="{ 'is-now': slot.isNow }"
                    :title="`${slot.label} 来车充电 ${slot.val} 辆`"
                  >
                    <span class="ib-bar-val">{{ slot.val }}</span>
                    <div class="ib-bar-track">
                      <div class="ib-bar-fill" :style="{ height: `${slot.pct}%` }"></div>
                    </div>
                    <span class="ib-bar-lab">{{ slot.isNow ? `${slot.label} 今` : slot.label }}</span>
                  </div>
                </div>
              </div>
            </div>

            <div class="ib-bar-meta-row">
              <span>
                5 小时累计
                <strong class="ib-num ib-bar-meta-strong">{{ fiveHourArrivals.totalCars }} 辆</strong>
              </span>
              <span>
                当前 {{ fiveHourArrivals.currentSlot?.label }} 时段
                <strong class="ib-num ib-bar-meta-strong">{{ fiveHourArrivals.currentSlot?.val }} 辆</strong>
              </span>
            </div>
          </div>
        </article>

        <article class="ib-panel-box ib-chart-card">
          <div class="ib-chart-hd">
            <h3>枪位状态分布</h3>
            <span class="ib-sp"></span>
            <span class="ib-chart-tag">{{ chartSnapshot.station.name }}</span>
          </div>

          <div class="ib-chart-bd">
            <div v-if="donutData.total > 0" class="ib-donut-layout">
              <div class="ib-donut-box" :class="{ 'has-hover': Boolean(hoveredDonutKey) }">
                <svg class="ib-donut-svg" viewBox="0 0 152 152" aria-label="所选充电站枪位状态环形图">
                  <circle class="ib-donut-track" cx="76" cy="76" r="56" />
                  <circle
                    v-for="seg in donutData.segments"
                    :key="seg.key"
                    class="ib-donut-seg"
                    :class="{ 'is-hover': hoveredDonutKey === seg.key }"
                    cx="76"
                    cy="76"
                    r="56"
                    :stroke="seg.stroke"
                    :stroke-dasharray="`${seg.arcLen} ${seg.circumference}`"
                    stroke-linecap="butt"
                    :transform="`rotate(${seg.rotate} 76 76)`"
                    role="button"
                    tabindex="0"
                    :aria-label="`查看 ${seg.label}（${seg.count} 枪）并跳转处理`"
                    @mouseenter="hoveredDonutKey = seg.key"
                    @mouseleave="hoveredDonutKey = ''"
                    @click="emit('focus-station-state', { stationId: chartSnapshot.station.id, stateKey: seg.key })"
                    @keydown.enter.prevent="emit('focus-station-state', { stationId: chartSnapshot.station.id, stateKey: seg.key })"
                    @keydown.space.prevent="emit('focus-station-state', { stationId: chartSnapshot.station.id, stateKey: seg.key })"
                  />
                </svg>
                <div class="ib-donut-center">
                  <span class="ib-dc-num">{{ donutCenterDisplay.num }}</span>
                  <span class="ib-dc-lbl">{{ donutCenterDisplay.label }}</span>
                </div>
              </div>

              <div class="ib-donut-legend">
                <button
                  v-for="seg in donutData.segments"
                  :key="seg.key"
                  type="button"
                  class="ib-donut-leg-btn"
                  @mouseenter="hoveredDonutKey = seg.key"
                  @mouseleave="hoveredDonutKey = ''"
                  @click="emit('focus-station-state', { stationId: chartSnapshot.station.id, stateKey: seg.key })"
                >
                  <i class="ib-dot" :class="seg.dot"></i>
                  <span>{{ seg.label }}</span>
                  <span class="ib-dl-cnt">{{ seg.count }} 枪</span>
                  <span class="ib-dl-pct">{{ seg.pct }}%</span>
                </button>
              </div>
            </div>

            <div v-else class="ib-chart-empty">
              <span>该站暂无逐枪状态统计</span>
            </div>
          </div>
        </article>
      </div>
    </section>
  </div>

  <!-- 模块六：通道与规则 -->
  <div v-else class="ib-ops-stack">
    <div class="ib-head-bar">
      <div class="ib-head-title">
        <h1>通道与规则</h1>
        <InboxPageScopeSelect
          :model-value="bridgeScopeVal"
          :options="bridgeScopeOptions"
          aria-label="选择通道运行模式"
          @update:model-value="handleBridgeScopeChange"
        />
      </div>
    </div>

    <section class="ib-bridge-grid">
      <article class="ib-panel-box">
        <div class="ib-panel-hd">
          <h2>SSE 通道与配对</h2>
          <span class="ib-sp"></span>
          <span class="ib-tag" :class="props.sseOnline ? 'ok' : 'warn'">
            {{ props.sseOnline ? '在线' : '断开' }}
          </span>
        </div>
        <div class="ib-panel-bd ib-bridge-bd">
          <div class="ib-qr-box">
            <img
              v-if="pairQrSrc && !qrLoadFailed"
              :src="pairQrSrc"
              alt="ChargeLink 手机端配对二维码"
              class="ib-qr-svg is-live-qr"
              @error="qrLoadFailed = true"
            >
            <svg v-else class="ib-qr-svg" viewBox="0 0 84 84" aria-label="手机端配对二维码示意图">
              <rect width="84" height="84" fill="var(--ib-surface-card)" />
              <rect x="6" y="6" width="22" height="22" rx="3" fill="none" stroke="var(--ib-text-primary)" stroke-width="4" />
              <rect x="13" y="13" width="8" height="8" rx="1" fill="var(--ib-text-primary)" />
              <rect x="56" y="6" width="22" height="22" rx="3" fill="none" stroke="var(--ib-text-primary)" stroke-width="4" />
              <rect x="63" y="13" width="8" height="8" rx="1" fill="var(--ib-text-primary)" />
              <rect x="6" y="56" width="22" height="22" rx="3" fill="none" stroke="var(--ib-text-primary)" stroke-width="4" />
              <rect x="13" y="63" width="8" height="8" rx="1" fill="var(--ib-text-primary)" />
              <rect x="36" y="10" width="6" height="6" fill="var(--ib-accent)" />
              <rect x="36" y="22" width="6" height="12" fill="var(--ib-text-primary)" />
              <rect x="44" y="36" width="8" height="8" fill="var(--ib-accent)" />
              <rect x="34" y="48" width="10" height="6" fill="var(--ib-text-primary)" />
              <rect x="52" y="48" width="12" height="6" fill="var(--ib-text-primary)" />
              <rect x="36" y="60" width="8" height="14" fill="var(--ib-text-primary)" />
              <rect x="50" y="62" width="10" height="12" fill="var(--ib-accent)" />
              <rect x="66" y="56" width="10" height="10" fill="var(--ib-text-primary)" />
              <rect x="64" y="70" width="12" height="6" fill="var(--ib-text-primary)" />
            </svg>
            <div class="ib-qr-info">
              <strong>CL-PROTO/1.0 实时通道</strong>
              <span class="ib-qr-sub">
                配对码 <strong class="ib-num">{{ pairTokenDisplay }}</strong> · {{ props.lastSyncAt }}
              </span>
              <span v-if="pairBaseUrlDisplay" class="ib-qr-endpoint ib-num" :title="pairBaseUrlDisplay">
                PC {{ pairBaseUrlDisplay }}<template v-if="pairMobilePwaUrl"> · 手机 PWA {{ pairMobilePwaUrl }}</template>
              </span>
              <div class="ib-plan-acts">
                <button
                  v-if="pairMobilePwaUrl || props.pairInfo?.pair_url"
                  type="button"
                  class="ib-pill xs primary"
                  @click="handleCopyMobileLink"
                >
                  {{ copiedTip || '复制手机直连地址' }}
                </button>
                <a
                  v-if="props.pairInfo?.apk_ready"
                  class="ib-pill xs card-bg ib-qr-link-btn"
                  href="/api/v1/download/app.apk"
                  download="ChargeLink-Weidu-debug.apk"
                >
                  下载 APK
                </a>
                <button
                  type="button"
                  class="ib-pill xs"
                  :class="props.sseOnline ? 'soft-danger' : 'primary'"
                  @click="emit('toggle-sse', props.sseOnline)"
                >
                  {{ props.sseOnline ? '模拟断连' : '重连通道' }}
                </button>
                <button
                  type="button"
                  class="ib-pill xs card-bg"
                  @click="emit('toggle-cold', !props.coldStartDemo)"
                >
                  {{ props.coldStartDemo ? '恢复实况' : '预览空态' }}
                </button>
              </div>
            </div>
          </div>

          <div class="ib-bridge-note-card">
            <div class="ib-bridge-note-hd">
              <span>遥测数据源</span>
              <span class="ib-tag">S04 仿真遥测</span>
            </div>
            <div class="ib-bridge-note-sub">
              功率与 SOC 当前由 S04 轻量数字孪生驱动，移动端报错、锁桩与外业勘察直连后端 PostgreSQL 与 SSE 通道。
            </div>
          </div>
        </div>
      </article>

      <article class="ib-panel-box">
        <div class="ib-panel-hd">
          <h2>守卫规则</h2>
        </div>
        <div class="ib-panel-bd">
          <div class="ib-rule-row">
            <div>
              <strong class="ib-rule-ttl">封面仅移动端直传</strong>
              <div class="ib-rule-sub">PC 仅支持退回默认或历史实拍</div>
            </div>
            <span class="ib-tag ok">强制</span>
          </div>

          <div class="ib-rule-row">
            <div>
              <strong class="ib-rule-ttl">同枪派单门槛</strong>
              <div class="ib-rule-sub">达标自动高亮派单（1–10 条）</div>
            </div>
            <input
              type="number"
              min="1"
              max="10"
              :value="props.ownerGate"
              aria-label="同枪车主派单门槛"
              @change="emit('update:ownerGate', $event.target.value)"
            >
          </div>

          <div class="ib-rule-row">
            <div>
              <strong class="ib-rule-ttl">围栏偏移上限（m）</strong>
              <div class="ib-rule-sub">超出自动进入围栏外纠错（5–100m）</div>
            </div>
            <input
              type="number"
              min="5"
              max="100"
              :value="props.fenceMaxOffset"
              aria-label="围栏最大允许偏移米数"
              @change="emit('update:fenceMaxOffset', $event.target.value)"
            >
          </div>
        </div>
      </article>
    </section>

    <section class="ib-panel-box">
      <div class="ib-panel-hd">
        <h2>演练触发</h2>
      </div>
      <div class="ib-panel-bd">
        <div class="ib-plan-acts">
          <button
            v-for="item in BRIDGE_SIM_ITEMS"
            :key="item.key"
            type="button"
            class="ib-pill sm card-bg"
            @click="emit('run-sim', item.key)"
          >
            <span class="ib-dot" :class="item.dot"></span>
            <span>{{ item.label }}</span>
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ib-ops-stack {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.ib-head-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 2px 2px 0;
}

.ib-head-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ib-head-title h1 {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-sp {
  flex: 1;
}

/* 地块核验 */
.ib-plots-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@container ibstage (max-width: 680px) {
  .ib-plots-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-plot-card {
  position: relative;
  overflow: hidden;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-plot-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ib-plot-title {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 14.5px;
  font-weight: 720;
  color: var(--ib-text-primary);
}

.ib-plot-cover {
  position: relative;
  height: 124px;
  width: 100%;
  border-radius: var(--ib-radius-inner);
  overflow: hidden;
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-plot-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ib-src-pill {
  position: absolute;
  left: 6px;
  bottom: 6px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-cover-pill-bg);
  color: var(--ib-cover-pill-text);
  border: 1px solid var(--ib-cover-pill-border);
  font-size: 12px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  backdrop-filter: blur(8px);
  max-width: calc(100% - 12px);
  overflow: hidden;
}

.ib-src-pill.issue {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
  border-color: transparent;
}

.ib-src-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-fence-meter {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-fence-meter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-fence-track {
  height: 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-raised);
  overflow: hidden;
}

.ib-fence-fill {
  height: 100%;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-status-ok-fill);
}

.ib-fence-fill.is-drift {
  background: var(--ib-status-danger-dot);
}

.ib-plot-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-plot-acts,
.ib-plan-acts {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

/* 值班复盘 */
.ib-review-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 11px;
}

@container ibstage (max-width: 680px) {
  .ib-review-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.ib-rk-card {
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ib-rk-lbl {
  font-size: 12px;
  color: var(--ib-text-muted);
  font-weight: 600;
}

.ib-rk-val {
  font-family: var(--ib-font-display);
  font-size: 24px;
  font-weight: 780;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
  color: var(--ib-text-primary);
}

.ib-rk-sub {
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-review-bottom {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@container ibstage (max-width: 660px) {
  .ib-review-bottom {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-rank-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-rank-row {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr) 56px;
  gap: 10px;
  align-items: center;
  font-size: 12.5px;
}

.ib-rank-st-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--ib-accent);
  font-weight: 620;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.ib-rank-st-link:hover {
  text-decoration: underline;
}

.ib-rank-bar-bg {
  height: 10px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-bar-track);
  overflow: hidden;
}

.ib-rank-bar-fill {
  height: 100%;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-accent);
}

.ib-rank-bar-fill.is-danger {
  background: var(--ib-status-danger-dot);
}

.ib-rank-val {
  text-align: right;
  color: var(--ib-text-secondary);
  font-size: 12px;
}

.ib-mini-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-mini-item {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-wing-item);
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: pointer;
}

.ib-mini-item:hover {
  border-color: var(--ib-border-strong);
  background: var(--ib-surface-card);
}

.ib-mini-top {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 640;
  color: var(--ib-text-primary);
}

.ib-mini-top span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-mini-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-mini-time {
  margin-left: auto;
}

/* 通道与规则 */
.ib-bridge-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@container ibstage (max-width: 720px) {
  .ib-bridge-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-bridge-bd {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ib-qr-box {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: 14px;
  align-items: center;
  padding: 12px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
}

.ib-qr-svg {
  width: 112px;
  height: 112px;
  border-radius: 10px;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-strong);
  padding: 6px;
}

.ib-qr-svg.is-live-qr {
  background: #ffffff;
  object-fit: contain;
}

.ib-qr-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-qr-info strong {
  font-size: 14px;
  color: var(--ib-text-primary);
}

.ib-qr-sub {
  font-size: 12.5px;
  color: var(--ib-text-secondary);
}

.ib-qr-endpoint {
  font-size: 11.5px;
  color: var(--ib-text-muted);
  word-break: break-all;
  line-height: 1.45;
}

.ib-qr-link-btn {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}

.ib-bridge-note-card {
  padding: 9px 10px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ib-bridge-note-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-text-primary);
}

.ib-bridge-note-sub {
  font-size: 12px;
  color: var(--ib-text-secondary);
  line-height: 1.48;
}

.ib-rule-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--ib-border-hairline);
}

.ib-rule-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.ib-rule-ttl {
  font-size: 13px;
  color: var(--ib-text-primary);
}

.ib-rule-sub {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-rule-row input[type="number"] {
  width: 74px;
  height: 30px;
  padding: 0 8px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-card);
  color: var(--ib-text-primary);
  font-family: var(--ib-font-mono);
  font-size: 12.5px;
  text-align: right;
}

.is-danger-tx {
  color: var(--ib-status-danger);
}

.is-warn-tx {
  color: var(--ib-status-warn);
}

.is-ok-tx {
  color: var(--ib-status-ok);
}

/* 值班复盘 · 站点运营图表 */
.ib-review-charts {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-rc-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.ib-rc-head h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 660;
  color: var(--ib-text-primary);
}

.ib-rc-select {
  height: 30px;
  max-width: 280px;
  padding: 0 9px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-card);
  color: var(--ib-text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
}

.ib-rc-select option {
  color: CanvasText;
  background: Canvas;
}

.ib-rc-meta {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-charts-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@container ibstage (max-width: 680px) {
  .ib-charts-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-chart-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ib-chart-hd {
  padding: 10px 14px;
  border-bottom: 1px solid var(--ib-border-hairline);
  display: flex;
  align-items: center;
  gap: 8px;
}

.ib-chart-hd h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ib-text-primary);
}

.ib-chart-sub {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-chart-btn,
.ib-chart-tag {
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 520;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-chart-btn {
  cursor: pointer;
}

.ib-chart-btn:hover {
  background: var(--ib-surface-raised);
  color: var(--ib-text-primary);
  border-color: var(--ib-border-strong);
}

.ib-chart-bd {
  padding: 14px 16px;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.ib-bar-chart-stage {
  position: relative;
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 8px;
  height: 164px;
  align-items: stretch;
}

.ib-bar-y-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 22px 0 24px;
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ib-bar-plot-area {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.ib-bar-grid-lines {
  position: absolute;
  left: 0;
  right: 0;
  top: 24px;
  bottom: 24px;
  pointer-events: none;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.ib-bar-grid-lines i {
  display: block;
  width: 100%;
  height: 1px;
  border-top: 1px dashed var(--ib-border-hairline);
}

.ib-bar-chart-wrap {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  height: 100%;
  align-items: end;
  padding: 4px 4px 0;
}

.ib-bar-col {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  min-width: 0;
}

.ib-bar-val {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 540;
  color: var(--ib-text-secondary);
}

.ib-bar-col.is-now .ib-bar-val {
  color: var(--ib-text-primary);
  font-weight: 650;
}

.ib-bar-track {
  width: 100%;
  max-width: 42px;
  flex: 1;
  border-radius: 9px 9px 6px 6px;
  background: var(--ib-bar-track);
  display: flex;
  align-items: flex-end;
  overflow: hidden;
}

.ib-bar-fill {
  width: 100%;
  border-radius: 8px 8px 5px 5px;
  background: #9aa4b2;
  transition: background-color 160ms var(--ib-ease-out), height 240ms var(--ib-ease-out);
}

.ib-bar-col:hover .ib-bar-fill {
  background: #6d7787;
}

.ib-bar-col.is-now .ib-bar-fill {
  background: var(--ib-accent);
}

.ib-bar-lab {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
}

.ib-bar-col.is-now .ib-bar-lab {
  color: var(--ib-text-primary);
  font-weight: 600;
}

.ib-bar-meta-row {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--ib-border-hairline);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-bar-meta-strong {
  color: var(--ib-text-primary);
  font-weight: 600;
}

.ib-donut-layout {
  display: grid;
  grid-template-columns: 148px minmax(0, 1fr);
  gap: 16px;
  align-items: center;
  min-height: 172px;
}

.ib-donut-box {
  position: relative;
  width: 148px;
  height: 148px;
  display: grid;
  place-items: center;
  margin: 0 auto;
}

.ib-donut-svg {
  width: 148px;
  height: 148px;
  overflow: visible;
}

.ib-donut-track {
  fill: none;
  stroke: var(--ib-surface-subtle);
  stroke-width: 16;
}

.ib-donut-seg {
  fill: none;
  stroke-width: 16;
  cursor: pointer;
  transition: stroke-width 160ms var(--ib-ease-out), opacity 160ms var(--ib-ease-out);
}

.ib-donut-box.has-hover .ib-donut-seg:not(.is-hover) {
  opacity: 0.35;
}

.ib-donut-seg:hover,
.ib-donut-seg.is-hover {
  stroke-width: 19;
}

.ib-donut-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  text-align: center;
}

.ib-dc-num {
  font-family: var(--ib-font-display);
  font-size: 22px;
  font-weight: 650;
  line-height: 1.05;
  color: var(--ib-text-primary);
}

.ib-dc-lbl {
  font-size: 12px;
  color: var(--ib-text-muted);
  margin-top: 2px;
}

.ib-donut-legend {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ib-donut-leg-btn {
  width: 100%;
  padding: 5px 8px;
  border-radius: var(--ib-radius-control);
  border: 1px solid transparent;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--ib-text-secondary);
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
}

.ib-donut-leg-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-dl-cnt {
  margin-left: auto;
  font-family: var(--ib-font-mono);
  font-weight: 560;
  color: var(--ib-text-primary);
}

.ib-dl-pct {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
  min-width: 36px;
  text-align: right;
}

.ib-chart-empty {
  min-height: 150px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ib-text-muted);
  font-size: 12.5px;
}
</style>
