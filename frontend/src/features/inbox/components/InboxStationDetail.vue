<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  FALLBACK_PHOTO_SVG,
  INBOX_BAY_LABEL,
  INBOX_BAY_STATE_ORDER,
  INBOX_ROLES,
  OWNER_REPORT_GATE,
} from '../models/stationInboxModel.js'
import { resolveStationCoverWithAssets } from '../models/stationCoverAssets.js'
import InboxSpatialStage from './InboxSpatialStage.vue'

// 站点详情页（v13）：
// 1. 曜石黑紧凑站点头带（按真实物理属性匹配的写实建筑实景 / 真坐标 Z17 卫星航拍双模封面 + 灯箱放大 + 站名状态 + 本站模拟下拉）；
// 2. 视图切换条（黑色雾化玻璃模式切换：车位实况 / 2D 站点地图 / 3D 实景模式 + 目标定位 + 报错枪直达）；
// 3. 主舞台（全枪矩阵 ⇄ 图六左移聚焦卡与右侧 3-Tab「处置 / 实拍 / 回执」方案处理 ⇄ 真实高德 2D（含全屏） ⇄ 真实魏都 3D 沙盘）；
// 4. 底部曜石黑磨砂双图表（带 Y 轴与虚线网格的近 5 小时来车柱状图 + 100% 精确合计空心环形图）。

const props = defineProps({
  snapshot: {
    type: Object,
    required: true,
  },
  currentBay: {
    type: Object,
    default: null,
  },
  bayFocused: {
    type: Boolean,
    default: false,
  },
  bayPlanTab: {
    type: String,
    default: 'actions', // 'actions' | 'shots' | 'logs'
  },
  bayLogs: {
    type: Array,
    default: () => [],
  },
  freshReceiptId: {
    type: String,
    default: '',
  },
  donutFilterState: {
    type: String,
    default: '',
  },
  detailMode: {
    type: String,
    default: 'bays', // 'bays' | 'map' | '3d'
  },
  scene3dScope: {
    type: String,
    default: 'station', // 'station' | 'city'
  },
  conflictRecord: {
    type: Object,
    default: null,
  },
  bayCondition: {
    type: Object,
    default: null,
  },
  bayActions: {
    type: Array,
    default: () => [],
  },
  activeRecord: {
    type: Object,
    default: null,
  },
  ownerFbCount: {
    type: Number,
    default: 0,
  },
  ownerGate: {
    type: Number,
    default: OWNER_REPORT_GATE,
  },
  pushBanner: {
    type: String,
    default: '',
  },
  fiveHourArrivals: {
    type: Object,
    default: null,
  },
  donutData: {
    type: Object,
    default: () => ({ total: 0, circumference: 351.86, segments: [] }),
  },
  hourOffset: {
    type: Number,
    default: 0,
  },
  allSnapshots: {
    type: Array,
    default: () => [],
  },
  stations: {
    type: Array,
    default: () => [],
  },
  boundaryGeojson: {
    type: Object,
    default: null,
  },
  fieldSurveys: {
    type: Array,
    default: () => [],
  },
  plots: {
    type: Array,
    default: () => [],
  },
  activeDispatch: {
    type: Object,
    default: null,
  },
  openFaultReports: {
    type: Array,
    default: () => [],
  },
  bayOverridesFor3D: {
    type: Object,
    default: () => ({}),
  },
  mapLayers: {
    type: Object,
    default: () => ({ errors: true, plots: true, arcs: true, heat: true }),
  },
  mapFullscreen: {
    type: Boolean,
    default: false,
  },
  mapCalloutHidden: {
    type: Boolean,
    default: false,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
  operationalImpact: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'back',
  'update:detailMode',
  'update:scene3dScope',
  'update:bayPlanTab',
  'select-bay',
  'exit-bay-focus',
  'focus-state',
  'focus-first-error',
  'request-quick-state',
  'open-state-control',
  'quick-set-state',
  'toggle-full-seal',
  'jump-app-tab',
  'bay-action',
  'dispatch-gate-repair',
  'record-action',
  'jump-task',
  'quick-reassign',
  'quick-false-alarm',
  'open-quickfix',
  'open-lightbox',
  'revert-cover',
  'restore-history-cover',
  'approve-cover',
  'run-sim',
  'advance-hour',
  'reset-hour',
  'select-station',
  'open-survey',
  'toggle-layer',
  'toggle-fullscreen',
  'update:mapCalloutHidden',
  'select-3d-bay',
  'notify',
])

const stageCardRef = ref(null)
const spatialRef = ref(null)
const simMenuOpen = ref(false)
const simMenuRef = ref(null)
const hoveredDonutKey = ref('')
const detailCoverMode = ref('scene') // 'scene' | 'satellite'
const chartsExpanded = ref(false) // 底部双图表默认折叠为紧凑小按钮，给上方枪位处置区留出空间
// 详情页跨模块封锁联动条默认折叠收起，点击才展开三维度明细
const opsDetailOpen = ref(false)
watch(() => props.snapshot?.station?.id || '', () => {
  opsDetailOpen.value = false
})

const QUICK_STATE_KEYS = ['idle', 'charging', 'blocked', 'fault', 'locked', 'offline']

const station = computed(() => props.snapshot.station)
const gateOn = computed(() => props.ownerFbCount >= (props.ownerGate || OWNER_REPORT_GATE))
const isMapFs = computed(() => props.mapFullscreen && props.detailMode === 'map')
const stationImpact = computed(() => (
  props.operationalImpact?.stationImpactsById?.[station.value?.id] || null
))
const isStationFullSealed = computed(() => Boolean(stationImpact.value?.fullStationSealed))
const activeVisualCover = computed(() => resolveStationCoverWithAssets(station.value, {
  activeHour: props.activeHour,
  uploadedCover: props.snapshot.cover,
  coverMode: detailCoverMode.value,
}))

const targetHasErr = computed(() => {
  const b = props.currentBay
  return Boolean(b && (b.conflict || b.st === 'fault' || b.st === 'blocked'))
})

const targetPillText = computed(() => {
  const b = props.currentBay
  if (!b) return '暂无枪位明细'
  if (b.conflict) return `${b.no} 枪 · 上传与实时心跳冲突`
  if (b.st === 'fault') return `${b.no} 枪故障 · ${b.err || '待修'}`
  if (b.st === 'blocked') return `${b.no} 枪 · 油车占位`
  return `${b.no} 枪 · ${INBOX_BAY_LABEL[b.st]?.label || b.st}`
})

const notifyActions = computed(() => (props.bayActions || []).filter(a => !a.control))
// 过滤掉与右侧「封锁此枪」及左侧 6 态矩阵重复的 markFault，保证左右职责清晰不冲突
const controlActions = computed(() => (props.bayActions || []).filter(a => a.control && a.key !== 'markFault'))
const hasBlockingIssue = computed(() => Boolean(props.conflictRecord?.uploadIssue))
// 仅在存在阻塞/风险条件（如待达标门槛或故障解封验收）时显示条件条，避免空闲态重复复述「空闲可锁」
const showConditionNote = computed(() => Boolean(
  props.bayCondition && (props.bayCondition.tone === 'warn' || props.bayCondition.tone === 'danger' || gateOn.value),
))
const activeShotsCount = computed(() => props.activeRecord?.shots?.length || 0)
const latestReceipt = computed(() => props.bayLogs[0] || null)

const spotlightTone = computed(() => {
  const b = props.currentBay
  if (!b) return ''
  if (b.st === 'fault' || b.conflict) return 'is-danger'
  if (b.st === 'blocked' || b.st === 'locked') return 'is-warn'
  return ''
})

const powerOrNote = computed(() => {
  const b = props.currentBay
  if (!b) return '未知'
  if (b.st === 'charging' || b.st === 'full') return `${b.soc ?? 0}% · ${b.kw ?? 0} kW`
  if (b.st === 'offline') return b.note || '站点离线 / 停服'
  if (b.st === 'fault') return b.err || '故障已封枪'
  if (b.st === 'blocked') return b.note || '油车占位待清'
  if (b.st === 'locked') return b.note || '预约锁止中'
  return b.note || '空闲可锁'
})

const bayHeartbeatText = computed(() => {
  const b = props.currentBay
  if (!b) return '暂无'
  if (b.at) return b.at
  return b.st === 'offline' ? '已离线' : '实时在线'
})

// 超过 12 个枪位自动缩小单卡尺寸并加密列数：<=12 枪用 4 列舒展卡，13~36 枪用 6 列紧凑卡，>36 枪用 8 列微缩卡
const bayGridDensity = computed(() => {
  const count = props.snapshot?.bays?.length || 0
  if (count > 36) return 'micro'
  if (count > 12) return 'compact'
  return 'regular'
})

const donutCenterDisplay = computed(() => {
  const segs = props.donutData?.segments || []
  const targetKey = hoveredDonutKey.value || props.donutFilterState
  const matched = targetKey ? segs.find(s => s.key === targetKey) : null
  if (matched) {
    return { num: matched.count, label: matched.label }
  }
  return { num: props.donutData?.total || 0, label: '总充电枪' }
})

function handleCoverError(event) {
  const img = event?.target
  const cover = activeVisualCover.value
  if (!img) return
  const step = Number(img.dataset.fallbackStep || '0')
  if (step === 0 && cover?.fallbackSrc && img.src !== cover.fallbackSrc) {
    img.dataset.fallbackStep = '1'
    img.src = cover.fallbackSrc
    return
  }
  if (step <= 1 && cover?.localFallbackSrc && img.src !== cover.localFallbackSrc) {
    img.dataset.fallbackStep = '2'
    img.src = cover.localFallbackSrc
    return
  }
  img.onerror = null
  img.src = FALLBACK_PHOTO_SVG
}

function handlePickStSim(kind) {
  simMenuOpen.value = false
  emit('run-sim', {
    actKey: kind,
    stationId: station.value.id,
    bayNo: props.currentBay?.no || '',
  })
}

function handleLocateTarget() {
  if (props.detailMode === 'bays') {
    emit('update:detailMode', 'map')
    emit('notify', `已切至 2D 地图并定位到 ${station.value.name}${props.currentBay ? ` · ${props.currentBay.no} 枪` : ''}`)
    return
  }
  spatialRef.value?.focusTargetStation?.()
}

function handleClickDonutState(stateKey) {
  emit('focus-state', stateKey)
  const reduced = typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
  stageCardRef.value?.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' })
}

// 回执滚动容器底部 24px 渐隐遮罩：滚动到底或未溢出时自然消失
const receiptListRef = ref(null)
const fadeReceiptList = ref(false)
let receiptFadeObserver = null

function updateReceiptFade() {
  const el = receiptListRef.value
  if (!el) {
    fadeReceiptList.value = false
    return
  }
  fadeReceiptList.value = (el.scrollHeight - el.scrollTop - el.clientHeight) > 6
}

watch(
  [() => props.bayLogs.length, () => props.bayPlanTab, () => props.currentBay?.no],
  () => {
    nextTick(() => {
      receiptFadeObserver?.disconnect()
      if (receiptListRef.value && receiptFadeObserver) {
        receiptFadeObserver.observe(receiptListRef.value)
      }
      updateReceiptFade()
    })
  },
)

function handleDocClick(event) {
  if (!simMenuOpen.value || !simMenuRef.value) return
  if (!simMenuRef.value.contains(event.target)) {
    simMenuOpen.value = false
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  if (typeof ResizeObserver !== 'undefined') {
    receiptFadeObserver = new ResizeObserver(() => {
      updateReceiptFade()
    })
    if (receiptListRef.value) receiptFadeObserver.observe(receiptListRef.value)
  }
  nextTick(updateReceiptFade)
})

onBeforeUnmount(() => {
  receiptFadeObserver?.disconnect()
  receiptFadeObserver = null
  document.removeEventListener('click', handleDocClick)
})
</script>

<template>
  <div class="ib-detail-wrap" :class="{ 'is-map-fs': isMapFs }">
    <!-- 1. L2 站点详情顶栏：原黑色背景改用黑色边框 + 雾化浅底替代 -->
    <section v-if="!isMapFs" class="ib-shead">
      <div
        class="ib-cover-compact is-clickable"
        :class="`is-light-${activeVisualCover.lightingMode}`"
        title="点击放大查看高清实景 / 卫星影像"
        @click="emit('open-lightbox', { src: activeVisualCover.src, caption: activeVisualCover.caption })"
      >
        <img
          :key="`${station.id}-${detailCoverMode}-${activeVisualCover.src}`"
          class="ib-detail-cover-photo"
          :src="activeVisualCover.src"
          :alt="activeVisualCover.caption"
          :style="{ objectPosition: activeVisualCover.objectPosition }"
          @error="handleCoverError"
        >
        <span
          v-if="activeVisualCover.isSatellite"
          class="ib-sat-pin-sm"
          :style="{
            left: `${activeVisualCover.pinXPercent}%`,
            top: `${activeVisualCover.pinYPercent}%`,
          }"
          aria-hidden="true"
        ></span>

        <span class="ib-src-pill">
          <span class="ib-src-txt">
            {{ activeVisualCover.dataChip }}
          </span>
        </span>
        <span v-if="props.snapshot.latest?.recvAt" class="ib-cover-time ib-num">
          {{ props.snapshot.latest.recvAt }}
        </span>
      </div>

      <div class="ib-sinfo">
        <!-- 顶行工具条：左侧返回 + 影像标签切换，右侧封锁/模拟操作，避免长站名在双侧栏全开时被挤成竖条 -->
        <div class="ib-sinfo-bar">
          <button type="button" class="ib-back-btn" @click="emit('back')">
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8.8 3.2 5 7l3.8 3.8" />
            </svg>
            <span>列表</span>
          </button>

          <span class="ib-cover-policy-pill">
            {{ activeVisualCover.sceneLabel }}
          </span>

          <button
            type="button"
            class="ib-cover-mode-btn"
            :title="detailCoverMode === 'scene' ? '切换为本站真实坐标卫星航拍图' : '切换回真实属性匹配建筑实景'"
            @click="detailCoverMode = detailCoverMode === 'scene' ? 'satellite' : 'scene'"
          >
            {{ detailCoverMode === 'scene' ? '切卫星真图' : '切建筑实景' }}
          </button>

          <span class="ib-sp"></span>

          <div class="ib-sinfo-actions">
            <button
              type="button"
              class="ib-shead-sim-btn"
              :class="isStationFullSealed ? 'is-restore' : 'is-seal'"
              :title="isStationFullSealed ? '一键恢复全站全部充电枪空闲并解除联动覆盖收缩' : '一键封锁全站并实时联动服务 10 分钟覆盖、需求与选址'"
              @click="emit('toggle-full-seal', { stationId: station.id, seal: !isStationFullSealed })"
            >
              <span>{{ isStationFullSealed ? '恢复全站' : '封锁本站' }}</span>
            </button>

            <div ref="simMenuRef" class="ib-menu-wrap">
              <button
                type="button"
                class="ib-shead-sim-btn"
                :aria-expanded="simMenuOpen"
                @click.stop="simMenuOpen = !simMenuOpen"
              >
                <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12.2 1.8 1.8 6.4l4 1.6 1.6 4z" />
                  <path d="M5.8 8 12.2 1.8" />
                </svg>
                <span>本站模拟</span>
                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 4.5 6 7.5l3-3" />
                </svg>
              </button>
              <div v-if="simMenuOpen" class="ib-pop-menu" role="menu">
                <button type="button" class="ib-mi" @click="handlePickStSim('owner-block')"><span class="ib-dot warn"></span>模拟车主占位上报</button>
                <button type="button" class="ib-mi" @click="handlePickStSim('wrong-bay')"><span class="ib-dot danger"></span>模拟填错枪号 / 误报</button>
                <button type="button" class="ib-mi" @click="handlePickStSim('here')"><span class="ib-dot sky"></span>模拟随机设备回传</button>
              </div>
            </div>
          </div>
        </div>

        <!-- 宽幅站名与基础工况副标 -->
        <div class="ib-sinfo-title-wrap">
          <h1 :title="station.name">{{ station.name }}</h1>
          <div class="ib-shead-sub">
            <span>{{ station.address }}</span>
            <span>·</span>
            <span>{{ station.kindLabel }}{{ station.installedKw ? ` ${station.installedKw} kW` : '' }} · 空闲 {{ props.snapshot.idle }}/{{ props.snapshot.bays.length }} 枪</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 1.5 CL-OPS-STD v1.0 跨模块封锁联动条（默认折叠为单行磨砂条，点击才展开三模块具体明细） -->
    <section
      v-if="!isMapFs && stationImpact && (stationImpact.serviceAffected || stationImpact.demandAffected)"
      class="ib-ops-impact-bar"
      :class="{ 'is-open': opsDetailOpen }"
      aria-label="跨模块运营联动标注"
    >
      <div class="ib-ops-impact-hd">
        <button
          type="button"
          class="ib-ops-fold-btn"
          :aria-expanded="opsDetailOpen"
          @click="opsDetailOpen = !opsDetailOpen"
        >
          <span class="ib-ops-dot" aria-hidden="true"></span>
          <span class="ib-ops-fold-label">跨模块联动</span>
          <span class="ib-ops-seal-cnt ib-num">
            封锁 {{ stationImpact.sealCount }} 次 · {{ stationImpact.fullStationSealed ? '覆盖归零' : `覆盖 -${stationImpact.coverageLossPct}%` }}{{ stationImpact.demandAffected ? ` · 需求 -${stationImpact.demandSuppressionPct}%` : '' }}
          </span>
          <svg class="ib-ops-chevron" :class="{ 'is-open': opsDetailOpen }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span class="ib-sp"></span>
        <button type="button" class="ib-ops-jump-btn" @click="emit('jump-app-tab', 'monitoring')">
          服务覆盖 →
        </button>
        <button type="button" class="ib-ops-jump-btn" @click="emit('jump-app-tab', 'demand')">
          需求分析 →
        </button>
        <button type="button" class="ib-ops-jump-btn" @click="emit('jump-app-tab', 'sites')">
          新增选址 →
        </button>
      </div>
      <div v-if="opsDetailOpen" class="ib-ops-impact-cells">
        <div class="ib-ops-cell is-service">
          <strong>服务 10 分钟覆盖</strong>
          <span>
            {{ stationImpact.fullStationSealed ? '全站封锁 · 有效覆盖归零' : `覆盖保留 ${Math.round(stationImpact.coverageRetention * 100)}%（损失约 ${stationImpact.lostAreaKm2} km²）` }}
          </span>
        </div>
        <div class="ib-ops-cell" :class="stationImpact.demandAffected ? 'is-demand' : 'is-safe'">
          <strong>片区需求（≥3次触发）</strong>
          <span>{{ stationImpact.demandReason }}</span>
        </div>
        <div class="ib-ops-cell is-sites">
          <strong>新增选址联动</strong>
          <span>
            {{ stationImpact.siteTriggerType === 'dual'
              ? '已触发双因子（服务补盲 + 常障替代）最高 +22 分加权'
              : '已触发服务覆盖收缩补盲加权（1200m 替代圈）' }}
          </span>
        </div>
      </div>
    </section>

    <!-- 2. 视图切换与目标定位条 -->
    <section v-if="!isMapFs" class="ib-stage-bar" aria-label="视图切换与目标定位">
      <div class="ib-mode-pills" role="tablist">
        <button
          type="button"
          role="tab"
          :aria-selected="props.detailMode === 'bays'"
          :class="{ on: props.detailMode === 'bays' }"
          @click="emit('update:detailMode', 'bays')"
        >
          车位实况
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="props.detailMode === 'map'"
          :class="{ on: props.detailMode === 'map' }"
          @click="emit('update:detailMode', 'map')"
        >
          2D 站点地图
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="props.detailMode === '3d'"
          :class="{ on: props.detailMode === '3d' }"
          @click="emit('update:detailMode', '3d'); emit('update:scene3dScope', 'station')"
        >
          3D 实景模式
        </button>
      </div>

      <span class="ib-target-pill" :class="{ 'has-err': targetHasErr }">
        目标：{{ targetPillText }}
      </span>
      <span class="ib-sp"></span>

      <button type="button" class="ib-pill sm card-bg" @click="handleLocateTarget">
        定位目标
      </button>
      <button
        v-if="props.snapshot.errorBays.length"
        type="button"
        class="ib-pill sm soft-danger"
        @click="emit('focus-first-error')"
      >
        报错枪 ({{ props.snapshot.errorBays.length }})
      </button>
    </section>

    <!-- 3. 主舞台卡片 -->
    <section ref="stageCardRef" class="ib-panel-box" :class="{ 'is-fs-box': isMapFs }">
      <!-- 3A. 车位实况（默认逐枪矩阵 ⇄ 图六左移聚焦+右侧 3-Tab 处置面板） -->
      <template v-if="props.detailMode === 'bays'">
        <div v-if="props.bayFocused && props.currentBay" class="ib-panel-hd">
          <h2>车位实况 · {{ props.currentBay.no }} 枪</h2>
        </div>
        <div v-else class="ib-panel-hd">
          <h2>车位实况</h2>
          <span v-if="props.snapshot.bays.length > 0" class="ib-bays-count-tag ib-num">
            {{ props.snapshot.bays.length }} 枪
          </span>
          <span class="ib-sp"></span>
          <span class="ib-legend">
            <span v-for="key in INBOX_BAY_STATE_ORDER" :key="key">
              <i class="ib-dot" :class="INBOX_BAY_LABEL[key].dot"></i>{{ INBOX_BAY_LABEL[key].label }}
            </span>
          </span>
        </div>

        <div class="ib-panel-bd">
          <!-- 无枪位档案空态 -->
          <div v-if="props.snapshot.bays.length === 0" class="ib-empty">
            <span class="ib-empty-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3.5" width="12" height="11" rx="2" />
                <path d="M7.5 3.5v11M3 9h12" />
              </svg>
            </span>
            <strong class="ib-empty-title">该站暂未收录逐枪明细</strong>
            <span class="ib-empty-desc">当前仅包含站点级位置档案，可切换 2D 站点地图核查位置或发起勘察补录。</span>
            <div class="ib-empty-acts">
              <button type="button" class="ib-pill sm primary" @click="emit('update:detailMode', 'map')">
                查看 2D 站点地图
              </button>
            </div>
          </div>

          <!-- 图六聚焦方案处理双栏（左选定枪位 + 快捷状态修正 | 右 3-Tab 处置 / 实拍 / 回执） -->
          <template v-else-if="props.bayFocused && props.currentBay">
            <div class="ib-bay-strip-bar">
              <button
                v-for="item in props.snapshot.bays"
                :key="item.no"
                type="button"
                class="ib-bay-num-chip"
                :class="{
                  on: item.no === props.currentBay.no,
                  'is-match': props.donutFilterState && item.st === props.donutFilterState && item.no !== props.currentBay.no,
                }"
                :title="`${item.no} 枪 · ${INBOX_BAY_LABEL[item.st]?.label || item.st}`"
                @click="emit('select-bay', item.no)"
              >
                <i class="ib-dot" :class="INBOX_BAY_LABEL[item.st]?.dot || ''"></i>
                <span>{{ item.no }}</span>
              </button>
              <span class="ib-sp"></span>
              <span v-if="props.donutFilterState" class="ib-tag accent">
                环形图联动：{{ INBOX_BAY_LABEL[props.donutFilterState]?.label }}
              </span>
              <button type="button" class="ib-pill xs card-bg" @click="emit('exit-bay-focus')">
                全部枪位
              </button>
            </div>

            <div class="ib-bay-focus-split">
              <!-- 左半边：聚焦枪位大卡 + 快捷 6 态修改 -->
              <div class="ib-bay-focus-left">
                <div class="ib-bay-spotlight" :class="spotlightTone">
                  <div class="ib-bay-sp-hd">
                    <span class="ib-bay-sp-no">{{ props.currentBay.no }} 枪</span>
                    <span class="ib-tag">
                      <i class="ib-dot" :class="INBOX_BAY_LABEL[props.currentBay.st]?.dot || ''"></i>
                      {{ INBOX_BAY_LABEL[props.currentBay.st]?.label || props.currentBay.st }}
                    </span>
                  </div>

                  <span v-if="props.currentBay.conflict" class="ib-conflict-pill">
                    心跳冲突
                  </span>
                  <div v-if="props.currentBay.st === 'fault'" class="ib-bay-err">
                    {{ props.currentBay.err || '故障待修' }}
                  </div>
                  <div v-if="props.currentBay.st === 'blocked'" class="ib-bay-err warn-err">
                    {{ props.currentBay.note || '油车占位' }}
                  </div>

                  <div
                    v-if="props.currentBay.st === 'charging' || props.currentBay.st === 'full'"
                    class="ib-bay-soc"
                  >
                    <span class="ib-soc-bar"><i :style="{ width: `${props.currentBay.soc ?? 0}%` }"></i></span>
                    <span class="ib-num">{{ props.currentBay.soc ?? 0 }}% · {{ props.currentBay.kw ?? 0 }} kW</span>
                  </div>

                  <!-- 3 项核心工况改为语义 SVG 符号微格展示，一目了然 -->
                  <div class="ib-bay-metrics">
                    <div class="ib-bm-cell" :class="{ 'is-active': Boolean(props.currentBay.plate) }">
                      <div class="ib-bm-hd">
                        <span class="ib-bm-ico is-car" aria-hidden="true">
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M2.6 9.2 4 5.2a1.4 1.4 0 0 1 1.3-.9h5.4a1.4 1.4 0 0 1 1.3.9l1.4 4v2.6a.8.8 0 0 1-.8.8h-.9a.8.8 0 0 1-.8-.8v-.6H5.1v.6a.8.8 0 0 1-.8.8h-.9a.8.8 0 0 1-.8-.8V9.2Z" />
                            <path d="M4.6 9.3h.1M11.3 9.3h.1" stroke-width="2" />
                          </svg>
                        </span>
                        <span class="k">车辆</span>
                      </div>
                      <div class="v ib-num">{{ props.currentBay.plate || '空位无车' }}</div>
                    </div>

                    <div class="ib-bm-cell" :class="`is-st-${props.currentBay.st}`">
                      <div class="ib-bm-hd">
                        <span class="ib-bm-ico" :class="`is-st-${props.currentBay.st}`" aria-hidden="true">
                          <!-- 充电中 / 充满：闪电 -->
                          <svg v-if="props.currentBay.st === 'charging' || props.currentBay.st === 'full'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M9.2 1.8 3.6 9h4.2l-.9 5.2 5.5-7.2H8.2l1-5.2Z" />
                          </svg>
                          <!-- 故障封枪：盾牌告警 -->
                          <svg v-else-if="props.currentBay.st === 'fault'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M8 2 13 4.1v3.6c0 3.2-2.1 5.3-5 6.1-2.9-.8-5-2.9-5-6.1V4.1L8 2Z" />
                            <path d="M8 5.4v2.8M8 10.2v.1" />
                          </svg>
                          <!-- 油车占位：禁停斜杠 -->
                          <svg v-else-if="props.currentBay.st === 'blocked'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                            <circle cx="8" cy="8" r="5.4" />
                            <path d="M4.3 11.7 11.7 4.3" />
                          </svg>
                          <!-- 预约锁桩：挂锁 -->
                          <svg v-else-if="props.currentBay.st === 'locked'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3.5" y="7.2" width="9" height="6.2" rx="1.6" />
                            <path d="M5.5 7.2V5.3a2.5 2.5 0 0 1 5 0v1.9" />
                          </svg>
                          <!-- 离线停服：断连 -->
                          <svg v-else-if="props.currentBay.st === 'offline'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                            <path d="M2.6 2.6 13.4 13.4" />
                            <path d="M4.8 8.2a4.6 4.6 0 0 1 5.4-3.3M3 5.9a7.3 7.3 0 0 1 8.8-1.5M6.8 10.6a2 2 0 0 1 2.4 0" />
                          </svg>
                          <!-- 空闲可锁：圆环对勾 -->
                          <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="8" cy="8" r="5.5" />
                            <path d="m5.5 8.1 1.7 1.7 3.3-3.4" />
                          </svg>
                        </span>
                        <span class="k">实况</span>
                      </div>
                      <div class="v" :title="powerOrNote">{{ powerOrNote }}</div>
                    </div>

                    <div class="ib-bm-cell">
                      <div class="ib-bm-hd">
                        <span class="ib-bm-ico is-clock" aria-hidden="true">
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="8" cy="8" r="5.5" />
                            <path d="M8 4.8V8l2.2 1.4" />
                          </svg>
                        </span>
                        <span class="k">心跳</span>
                      </div>
                      <div class="v ib-num">{{ bayHeartbeatText }}</div>
                    </div>
                  </div>
                </div>

                <!-- 左侧人工状态直调：6 种车位状态全部配备语义 SVG 符号，点击即切（高危态弹二次确认） -->
                <div class="ib-quick-state-box">
                  <div class="ib-quick-state-cap">
                    <span>人工切换枪位状态</span>
                    <span class="ib-qst-hint">直调实时同步 2D / 3D</span>
                  </div>
                  <div class="ib-quick-state-grid">
                    <button
                      v-for="stKey in QUICK_STATE_KEYS"
                      :key="stKey"
                      type="button"
                      class="ib-qst-btn"
                      :class="[`is-${stKey}`, { on: props.currentBay.st === stKey }]"
                      @click="emit('request-quick-state', { stationId: station.id, bayNo: props.currentBay.no, state: stKey })"
                    >
                      <span class="ib-qst-svg" aria-hidden="true">
                        <svg v-if="stKey === 'idle'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                          <circle cx="8" cy="8" r="5.5" />
                          <path d="m5.5 8.1 1.7 1.7 3.3-3.4" />
                        </svg>
                        <svg v-else-if="stKey === 'charging'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M9.2 1.8 3.6 9h4.2l-.9 5.2 5.5-7.2H8.2l1-5.2Z" />
                        </svg>
                        <svg v-else-if="stKey === 'blocked'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round">
                          <circle cx="8" cy="8" r="5.4" />
                          <path d="M4.3 11.7 11.7 4.3" />
                        </svg>
                        <svg v-else-if="stKey === 'fault'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M8 2 13 4.1v3.6c0 3.2-2.1 5.3-5 6.1-2.9-.8-5-2.9-5-6.1V4.1L8 2Z" />
                          <path d="M8 5.4v2.8M8 10.2v.1" />
                        </svg>
                        <svg v-else-if="stKey === 'locked'" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                          <rect x="3.5" y="7.2" width="9" height="6.2" rx="1.6" />
                          <path d="M5.5 7.2V5.3a2.5 2.5 0 0 1 5 0v1.9" />
                        </svg>
                        <svg v-else width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                          <path d="M2.6 2.6 13.4 13.4" />
                          <path d="M4.8 8.2a4.6 4.6 0 0 1 5.4-3.3M3 5.9a7.3 7.3 0 0 1 8.8-1.5" />
                        </svg>
                      </span>
                      <span>{{ INBOX_BAY_LABEL[stKey].label }}</span>
                    </button>
                  </div>
                </div>
              </div>

              <!-- 右半边：v13 3-Tab 枪位方案处理区（处置 / 实拍 / 回执） -->
              <div class="ib-bay-plan-right">
                <div class="ib-plan-hd">
                  <h3>{{ props.currentBay.no }} 枪处置</h3>
                  <div class="ib-seg ib-plan-tabs" role="tablist" aria-label="枪位处置切换">
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="props.bayPlanTab === 'actions'"
                      :class="{ on: props.bayPlanTab === 'actions' }"
                      @click="emit('update:bayPlanTab', 'actions')"
                    >
                      处置
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="props.bayPlanTab === 'shots'"
                      :class="{ on: props.bayPlanTab === 'shots' }"
                      @click="emit('update:bayPlanTab', 'shots')"
                    >
                      <span>实拍</span>
                      <span v-if="activeShotsCount" class="ib-plan-tab-cnt">{{ activeShotsCount }}</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      :aria-selected="props.bayPlanTab === 'logs'"
                      :class="{ on: props.bayPlanTab === 'logs' }"
                      @click="emit('update:bayPlanTab', 'logs')"
                    >
                      <span>回执</span>
                      <span v-if="props.bayLogs.length" class="ib-plan-tab-cnt">{{ props.bayLogs.length }}</span>
                    </button>
                  </div>
                </div>

                <!-- Tab 1：处置 -->
                <div v-if="props.bayPlanTab === 'actions'" class="ib-plan-tab-body">
                  <!-- 心跳冲突纠偏条 -->
                  <div v-if="props.conflictRecord?.uploadIssue" class="ib-issue-alert">
                    <strong>上传纠偏</strong>
                    <span>{{ props.conflictRecord.uploadIssue.label }}</span>
                    <div class="ib-plan-acts">
                      <button
                        v-if="props.conflictRecord.uploadIssue.suggestBay"
                        type="button"
                        class="ib-pill xs primary"
                        @click="emit('quick-reassign', { recordId: props.conflictRecord.id, newBayNo: props.conflictRecord.uploadIssue.suggestBay })"
                      >
                        改绑 {{ props.conflictRecord.uploadIssue.suggestBay }} 枪
                      </button>
                      <button
                        type="button"
                        class="ib-pill xs card-bg"
                        @click="emit('quick-false-alarm', props.conflictRecord.id)"
                      >
                        标为误报
                      </button>
                      <button
                        type="button"
                        class="ib-pill xs ghost"
                        @click="emit('open-quickfix', props.conflictRecord.id)"
                      >
                        修改器
                      </button>
                    </div>
                  </div>

                  <!-- 仅在存在真实前置风险/门槛条件时展示紧凑提示（空闲态不重复复述状态） -->
                  <div v-if="showConditionNote" class="ib-cond-box" :class="props.bayCondition.tone">
                    <div class="ib-cond-head">
                      <span>{{ props.bayCondition.title.replace(/^.*?·\s*/, '') }}</span>
                      <span class="ib-cond-badge">{{ props.bayCondition.badge }}</span>
                    </div>
                  </div>

                  <!-- 跨端派单与车主通知（发丝线分区，避免嵌套白盒） -->
                  <div class="ib-plan-sec">
                    <div class="ib-plan-sec-title">
                      <span>协同派单与通知</span>
                      <span class="ib-plan-sec-sub">联动移动端 / 运维派单</span>
                    </div>
                    <div class="ib-plan-acts">
                      <button
                        v-if="gateOn && (props.currentBay.st === 'blocked' || props.currentBay.st === 'fault')"
                        type="button"
                        class="ib-pill xs primary"
                        @click="emit('dispatch-gate-repair')"
                      >
                        派发修复单 ({{ props.ownerFbCount }}/{{ props.ownerGate }})
                      </button>
                      <button
                        v-for="(actItem, idx) in notifyActions"
                        :key="actItem.key"
                        type="button"
                        class="ib-pill xs"
                        :class="(idx === 0 && !gateOn && !hasBlockingIssue) ? 'primary' : 'card-bg'"
                        @click="emit('bay-action', actItem.key)"
                      >
                        {{ actItem.label }}
                      </button>
                    </div>
                  </div>

                  <!-- 联动封控与快捷复归（消除与左侧「修改状态」重复的「标记故障」，聚焦跨模块封控闭环） -->
                  <div class="ib-plan-sec">
                    <div class="ib-plan-sec-title">
                      <span>联动封控与复归</span>
                      <span class="ib-plan-sec-sub">同步服务 10 分覆盖</span>
                    </div>
                    <div class="ib-plan-acts">
                      <button
                        v-for="actItem in controlActions"
                        :key="actItem.key"
                        type="button"
                        class="ib-pill xs card-bg"
                        @click="emit('bay-action', actItem.key)"
                      >
                        {{ actItem.label }}
                      </button>
                      <button
                        v-if="props.currentBay.st !== 'fault'"
                        type="button"
                        class="ib-pill xs soft-danger"
                        @click="emit('open-state-control', { station, bay: props.currentBay, targetState: 'fault', actionLabel: '封锁此枪' })"
                      >
                        封锁此枪
                      </button>
                      <button
                        v-if="props.currentBay.st !== 'idle'"
                        type="button"
                        class="ib-pill xs card-bg"
                        @click="emit('open-state-control', { station, bay: props.currentBay, targetState: 'idle', actionLabel: '恢复空闲' })"
                      >
                        恢复空闲
                      </button>
                    </div>
                  </div>

                  <!-- 底部极简最新回执条 -->
                  <div
                    v-if="latestReceipt"
                    class="ib-latest-receipt-strip"
                    :class="{ 'is-fresh': props.freshReceiptId === latestReceipt.id }"
                  >
                    <span class="ib-dot" :class="latestReceipt.tone || 'ok'"></span>
                    <span
                      class="ib-latest-receipt-tx"
                      :title="`${latestReceipt.title} · ${latestReceipt.detail}`"
                    >
                      {{ latestReceipt.title }}
                    </span>
                    <button
                      type="button"
                      class="ib-latest-receipt-btn"
                      @click="emit('update:bayPlanTab', 'logs')"
                    >
                      回执 {{ props.bayLogs.length }} →
                    </button>
                  </div>
                  <div v-else-if="props.pushBanner" class="ib-push-bar">
                    <span>{{ props.pushBanner }}</span>
                  </div>
                </div>

                <!-- Tab 2：实拍 -->
                <div v-else-if="props.bayPlanTab === 'shots'" class="ib-plan-tab-body">
                  <div v-if="props.activeRecord?.shots?.length" class="ib-plan-sec">
                    <div class="ib-plan-sec-title">
                      <span>现场实拍 · {{ props.activeRecord.origin?.who || '' }}</span>
                      <span class="ib-num">{{ props.activeRecord.recvAt }}</span>
                    </div>
                    <div class="ib-shots-row">
                      <button
                        v-for="(sh, idx) in props.activeRecord.shots"
                        :key="`${sh.src}-${idx}`"
                        type="button"
                        class="ib-shot-thumb"
                        @click="emit('open-lightbox', { src: sh.src, caption: `${props.activeRecord.title} · ${sh.label}` })"
                      >
                        <img :src="sh.src" :alt="sh.label" @error="handleCoverError">
                        <span>{{ sh.label }}</span>
                      </button>
                    </div>
                    <div class="ib-plan-acts">
                      <button
                        v-for="(ra, idx) in props.activeRecord.actions"
                        :key="ra.key"
                        type="button"
                        class="ib-pill xs"
                        :class="idx === 0 ? 'ink' : 'card-bg'"
                        @click="emit('record-action', { record: props.activeRecord, actionKey: ra.key })"
                      >
                        {{ ra.label }}
                      </button>
                      <button
                        v-if="!props.conflictRecord"
                        type="button"
                        class="ib-pill xs ghost"
                        @click="emit('open-quickfix', props.activeRecord.id)"
                      >
                        修改器
                      </button>
                    </div>
                  </div>
                  <div v-else class="ib-plan-empty">
                    <span class="ib-empty-ico" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2.8 6.5A1.5 1.5 0 0 1 4.3 5h1.5l1-1.5h4.4l1 1.5h1.5a1.5 1.5 0 0 1 1.5 1.5v6.5a1.5 1.5 0 0 1-1.5 1.5H4.3a1.5 1.5 0 0 1-1.5-1.5V6.5Z" />
                        <circle cx="9" cy="9.6" r="2.2" />
                      </svg>
                    </span>
                    <strong class="ib-empty-title">当前枪位暂无现场实拍</strong>
                    <span class="ib-empty-desc">运维或车主暂未上传该枪位照片，可先在处置页派单或切换枪位状态。</span>
                    <button type="button" class="ib-pill xs card-bg" @click="emit('update:bayPlanTab', 'actions')">
                      返回处置操作
                    </button>
                  </div>
                </div>

                <!-- Tab 3：回执 -->
                <div v-else class="ib-plan-tab-body">
                  <div
                    v-if="props.bayLogs.length"
                    ref="receiptListRef"
                    class="ib-receipt-list ib-scroll-fade"
                    :class="{ 'has-bottom-fade': fadeReceiptList }"
                    @scroll.passive="updateReceiptFade"
                  >
                    <div
                      v-for="lg in props.bayLogs"
                      :key="lg.id"
                      class="ib-receipt-item"
                      :class="{ 'is-fresh': props.freshReceiptId === lg.id }"
                    >
                      <span class="ib-dot" :class="lg.tone || 'ok'" style="margin-top:5px"></span>
                      <div class="ib-receipt-body">
                        <div class="ib-receipt-top">
                          <span class="ib-receipt-title">{{ lg.title }}</span>
                          <span class="ib-receipt-time">{{ lg.at }}</span>
                        </div>
                        <div class="ib-receipt-sub">{{ lg.detail }}</div>
                        <div v-if="lg.taskId" class="ib-receipt-foot">
                          <button
                            type="button"
                            class="ib-receipt-link"
                            @click="emit('jump-task', lg.taskId)"
                          >
                            {{ lg.taskId }} · 查看工单 →
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div v-else class="ib-plan-empty">
                    <span class="ib-empty-ico" aria-hidden="true">
                      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3.5" y="3" width="11" height="12.5" rx="2" />
                        <path d="M6.5 6.8h5M6.5 9.8h5M6.5 12.8h3" />
                      </svg>
                    </span>
                    <strong class="ib-empty-title">本枪位暂未产生处置回执</strong>
                    <span class="ib-empty-desc">执行派单、推送通知或人工控制枪位状态后，回执记录会自动沉淀在此。</span>
                    <button type="button" class="ib-pill xs card-bg" @click="emit('update:bayPlanTab', 'actions')">
                      前往派单或控制
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </template>

          <!-- 默认全枪矩阵（<=12 枪 4 列，13~36 枪 6 列紧凑，>36 枪 8 列微缩） -->
          <div v-else class="ib-bays-tray" :class="`is-${bayGridDensity}`">
            <div class="ib-bays-grid" :class="`is-${bayGridDensity}`">
              <button
                v-for="item in props.snapshot.bays"
                :key="item.no"
                type="button"
                class="ib-bay-tile"
                :class="[`st-${item.st}`, `is-${bayGridDensity}`, { 'has-conflict': Boolean(item.conflict), sel: item.no === props.currentBay?.no && props.bayFocused }]"
                :title="`${item.no} 枪 · ${INBOX_BAY_LABEL[item.st]?.label || item.st}${item.plate ? ` · ${item.plate}` : ''}${item.err ? ` · ${item.err}` : ''}`"
                @click="emit('select-bay', item.no)"
              >
                <div class="ib-bh">
                  <span class="ib-bno">{{ item.no }}</span>
                  <span class="ib-bst">
                    <i class="ib-dot" :class="INBOX_BAY_LABEL[item.st]?.dot || ''"></i>
                    <span class="ib-bst-tx">{{ INBOX_BAY_LABEL[item.st]?.label || item.st }}</span>
                  </span>
                </div>
                <span v-if="item.conflict" class="ib-conflict-pill">
                  {{ bayGridDensity === 'regular' ? '疑似误报冲突' : '心跳冲突' }}
                </span>

                <template v-if="item.st === 'charging' || item.st === 'full'">
                  <div class="ib-bplate">{{ item.plate }}</div>
                  <div class="ib-bay-soc">
                    <span class="ib-soc-bar"><i :style="{ width: `${item.soc ?? 0}%` }"></i></span>
                    <span class="ib-num">{{ item.soc ?? 0 }}%</span>
                  </div>
                </template>
                <template v-else-if="item.st === 'locked'">
                  <div class="ib-bplate">{{ item.plate || '已锁桩' }}</div>
                  <div v-if="bayGridDensity !== 'micro'" class="ib-bmuted">{{ item.note || '锁止中' }}</div>
                </template>
                <div v-else-if="item.st === 'fault'" class="ib-bay-err">
                  {{ item.err || '故障待处置' }}
                </div>
                <div v-else-if="item.st === 'blocked'" class="ib-bay-err warn-err">
                  {{ item.note || '油车占位' }}
                </div>
                <div v-else-if="bayGridDensity !== 'micro'" class="ib-bmuted">
                  {{ item.note || (item.st === 'offline' ? '离线' : '可预约锁桩') }}
                </div>

                <div v-if="bayGridDensity !== 'micro' || item.kw || item.at" class="ib-bfoot">
                  <span>{{ item.kw ? `${item.kw} kW` : '' }}</span>
                  <span class="ib-num">{{ item.at || (bayGridDensity === 'regular' ? '-' : '') }}</span>
                </div>
              </button>
            </div>
          </div>
        </div>
      </template>

      <!-- 3B. 真实 2D 高德站点地图（支持全屏与紧凑隐藏浮卡） -->
      <template v-else-if="props.detailMode === 'map'">
        <div v-if="!isMapFs" class="ib-panel-hd">
          <h2>2D 地图 · {{ station.name }}</h2>
          <span class="ib-sp"></span>
          <button
            type="button"
            class="ib-pill xs card-bg"
            @click="emit('update:detailMode', '3d'); emit('update:scene3dScope', 'station')"
          >
            3D 实景
          </button>
        </div>
        <div class="ib-panel-bd" :class="{ 'is-fs-bd': isMapFs }">
          <div class="ib-spatial-detail" :class="{ 'is-fs-tall': isMapFs }">
            <InboxSpatialStage
              ref="spatialRef"
              mode="map"
              :is-overview="false"
              :focus-snapshot="props.snapshot"
              :current-bay="props.currentBay"
              :all-snapshots="props.allSnapshots"
              :stations="props.stations"
              :boundary-geojson="props.boundaryGeojson"
              :field-surveys="props.fieldSurveys"
              :plots="props.plots"
              :active-dispatch="props.activeDispatch"
              :open-fault-reports="props.openFaultReports"
              :bay-overrides-for3-d="props.bayOverridesFor3D"
              :map-layers="props.mapLayers"
              :map-fullscreen="props.mapFullscreen"
              :map-callout-hidden="props.mapCalloutHidden"
              :day-type="props.dayType"
              :active-hour="props.activeHour"
              :dark-theme="props.darkTheme"
              :operational-impact="props.operationalImpact"
              @select-station="sid => emit('select-station', sid)"
              @fix-bay="({ bayNo }) => { emit('update:detailMode', 'bays'); emit('select-bay', bayNo) }"
              @fix-cover="sid => emit('revert-cover', sid)"
              @open-survey="id => emit('open-survey', id)"
              @switch-to-bays="emit('update:detailMode', 'bays')"
              @switch-to-3d="emit('update:detailMode', '3d'); emit('update:scene3dScope', 'station')"
              @toggle-layer="key => emit('toggle-layer', key)"
              @toggle-fullscreen="emit('toggle-fullscreen')"
              @update:map-callout-hidden="val => emit('update:mapCalloutHidden', val)"
              @notify="msg => emit('notify', msg)"
            />
          </div>
        </div>
      </template>

      <!-- 3C. 真实 3D 魏都城市实景沙盘 -->
      <template v-else>
        <div class="ib-panel-hd">
          <h2>3D 实景 · {{ station.name }}</h2>
          <span class="ib-sp"></span>
          <div class="ib-seg" role="tablist" aria-label="3D 尺度切换">
            <button
              type="button"
              role="tab"
              :aria-selected="props.scene3dScope === 'station'"
              :class="{ on: props.scene3dScope === 'station' }"
              @click="emit('update:scene3dScope', 'station')"
            >
              单站 {{ props.snapshot.bays.length }} 枪
            </button>
            <button
              type="button"
              role="tab"
              :aria-selected="props.scene3dScope === 'city'"
              :class="{ on: props.scene3dScope === 'city' }"
              @click="emit('update:scene3dScope', 'city')"
            >
              魏都站网
            </button>
          </div>
        </div>
        <div class="ib-panel-bd">
          <div class="ib-spatial-detail">
            <InboxSpatialStage
              ref="spatialRef"
              mode="3d"
              :is-overview="false"
              :scene3d-scope="props.scene3dScope"
              :focus-snapshot="props.snapshot"
              :current-bay="props.currentBay"
              :all-snapshots="props.allSnapshots"
              :stations="props.stations"
              :boundary-geojson="props.boundaryGeojson"
              :field-surveys="props.fieldSurveys"
              :plots="props.plots"
              :active-dispatch="props.activeDispatch"
              :open-fault-reports="props.openFaultReports"
              :bay-overrides-for3-d="props.bayOverridesFor3D"
              :map-layers="props.mapLayers"
              :day-type="props.dayType"
              :active-hour="props.activeHour"
              :dark-theme="props.darkTheme"
              :operational-impact="props.operationalImpact"
              @update:scene3d-scope="val => emit('update:scene3dScope', val)"
              @select-station="sid => emit('select-station', sid)"
              @select-3d-bay="payload => emit('select-3d-bay', payload)"
              @fix-bay="({ bayNo }) => { emit('update:detailMode', 'bays'); emit('select-bay', bayNo) }"
              @set-bay-idle="({ stationId, bayNo }) => emit('quick-set-state', { stationId, bayNo, state: 'idle', reason: '3D 视角一键恢复空闲' })"
              @notify="msg => emit('notify', msg)"
            />
          </div>
        </div>
      </template>
    </section>

    <!-- 4. L2 底部运营图表折叠条（默认收起为轻量按钮，给上方车位与处置区留白，点击按需展开） -->
    <section v-if="!isMapFs" class="ib-charts-fold-wrap" aria-label="站点运营图表">
      <button
        type="button"
        class="ib-charts-toggle-btn"
        :aria-expanded="chartsExpanded"
        @click="chartsExpanded = !chartsExpanded"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2.5 13h11" />
          <rect x="3.5" y="7.8" width="2.2" height="5.2" rx="0.6" />
          <rect x="6.9" y="4.8" width="2.2" height="8.2" rx="0.6" />
          <rect x="10.3" y="3" width="2.2" height="10" rx="0.6" />
        </svg>
        <span class="ib-charts-toggle-title">运营图表</span>
        <span class="ib-charts-toggle-meta ib-num">
          <template v-if="props.fiveHourArrivals">近 5h {{ props.fiveHourArrivals.totalCars }} 辆 · </template>空闲 {{ props.snapshot.idle }}/{{ props.snapshot.bays.length }} 枪
        </span>
        <span class="ib-sp"></span>
        <span class="ib-charts-toggle-act">{{ chartsExpanded ? '收起' : '展开图表' }}</span>
        <svg class="ib-charts-toggle-chev" :class="{ 'is-open': chartsExpanded }" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>

      <div v-if="chartsExpanded" class="ib-charts-row">
      <article v-if="props.fiveHourArrivals" class="ib-chart-card">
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
              <span>{{ props.fiveHourArrivals.domainMax }}</span>
              <span>{{ props.fiveHourArrivals.midVal }}</span>
              <span>0</span>
            </div>
            <div class="ib-bar-plot-area">
              <div class="ib-bar-grid-lines" aria-hidden="true">
                <i></i><i></i><i></i>
              </div>
              <div class="ib-bar-chart-wrap">
                <div
                  v-for="slot in props.fiveHourArrivals.slots"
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
              <strong class="ib-num ib-bar-meta-strong">{{ props.fiveHourArrivals.totalCars }} 辆</strong>
            </span>
            <span>
              当前 {{ props.fiveHourArrivals.currentSlot?.label }} 时段
              <strong class="ib-num ib-bar-meta-strong">{{ props.fiveHourArrivals.currentSlot?.val }} 辆</strong>
            </span>
          </div>
        </div>
      </article>

      <article class="ib-chart-card">
        <div class="ib-chart-hd">
          <h3>枪位状态分布</h3>
          <span class="ib-sp"></span>
          <span class="ib-chart-tag">{{ station.name }}</span>
        </div>

        <div class="ib-chart-bd">
          <div v-if="props.donutData.total > 0" class="ib-donut-layout">
            <div class="ib-donut-box" :class="{ 'has-hover': Boolean(hoveredDonutKey) }">
              <svg class="ib-donut-svg" viewBox="0 0 152 152" aria-label="当前充电站枪位状态环形图">
                <circle class="ib-donut-track" cx="76" cy="76" r="56" />
                <circle
                  v-for="seg in props.donutData.segments"
                  :key="seg.key"
                  class="ib-donut-seg"
                  :class="{ 'is-active': props.donutFilterState === seg.key, 'is-hover': hoveredDonutKey === seg.key }"
                  cx="76"
                  cy="76"
                  r="56"
                  :stroke="seg.stroke"
                  :stroke-dasharray="`${seg.arcLen} ${seg.circumference}`"
                  stroke-linecap="butt"
                  :transform="`rotate(${seg.rotate} 76 76)`"
                  role="button"
                  tabindex="0"
                  :aria-label="`查看 ${seg.label}（${seg.count} 枪）并打开方案处理`"
                  @mouseenter="hoveredDonutKey = seg.key"
                  @mouseleave="hoveredDonutKey = ''"
                  @click="handleClickDonutState(seg.key)"
                  @keydown.enter.prevent="handleClickDonutState(seg.key)"
                  @keydown.space.prevent="handleClickDonutState(seg.key)"
                />
              </svg>
              <div class="ib-donut-center">
                <span class="ib-dc-num">{{ donutCenterDisplay.num }}</span>
                <span class="ib-dc-lbl">{{ donutCenterDisplay.label }}</span>
              </div>
            </div>

            <div class="ib-donut-legend">
              <button
                v-for="seg in props.donutData.segments"
                :key="seg.key"
                type="button"
                class="ib-donut-leg-btn"
                :class="{ on: props.donutFilterState === seg.key }"
                @mouseenter="hoveredDonutKey = seg.key"
                @mouseleave="hoveredDonutKey = ''"
                @click="handleClickDonutState(seg.key)"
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
</template>

<style scoped>
.ib-detail-wrap {
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.ib-detail-wrap.is-map-fs {
  flex: 1;
  min-height: 0;
  height: 100%;
  gap: 0;
}

.ib-sp {
  flex: 1;
}

/* L2 站点头带：保留原版 v13 构图，以黑色边框替代原黑底 */
.ib-shead {
  display: grid;
  grid-template-columns: 156px minmax(0, 1fr);
  gap: 14px;
  padding: 10px 14px;
  background: var(--ib-ink-frame-bg, var(--ib-surface-card));
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  border: 1.5px solid var(--ib-ink-frame, var(--ib-border-strong));
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  color: var(--ib-text-primary);
  align-items: center;
}

.ib-cover-compact {
  position: relative;
  height: 78px;
  width: 100%;
  border-radius: var(--ib-radius-inner);
  overflow: hidden;
  background: var(--ib-surface-subtle);
  border: 1px solid rgba(255, 255, 255, 0.16);
}

.ib-cover-compact.is-clickable {
  cursor: zoom-in;
}

.ib-cover-compact img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ib-cover-compact.is-light-dusk .ib-detail-cover-photo {
  filter: brightness(0.92) contrast(1.06) saturate(1.12) sepia(0.10);
}

.ib-cover-compact.is-light-night .ib-detail-cover-photo {
  filter: brightness(0.76) contrast(1.12) saturate(1.06) hue-rotate(-10deg);
}

.ib-cover-compact.is-issue .ib-detail-cover-photo {
  filter: saturate(0.42) contrast(1.04) brightness(0.84);
}

.ib-sat-pin-sm {
  position: absolute;
  width: 10px;
  height: 10px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: #ef4444;
  border: 1.8px solid #ffffff;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.34);
  pointer-events: none;
  z-index: 2;
}

.ib-cover-mode-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 540;
  cursor: pointer;
  white-space: nowrap;
}

.ib-cover-mode-btn:hover {
  background: var(--ib-surface-raised);
  color: var(--ib-text-primary);
}

.ib-src-pill {
  position: absolute;
  left: 6px;
  bottom: 6px;
  height: 21px;
  padding: 0 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-cover-pill-bg);
  color: var(--ib-cover-pill-text);
  border: 1px solid var(--ib-cover-pill-border);
  font-size: 12px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  backdrop-filter: blur(8px);
  max-width: calc(100% - 56px);
  overflow: hidden;
}

.ib-src-txt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-src-pill.issue {
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
  border-color: transparent;
}

.ib-cover-time {
  position: absolute;
  right: 6px;
  bottom: 6px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-cover-pill-bg);
  color: var(--ib-cover-time-text);
  border: 1px solid var(--ib-cover-pill-border);
  font-size: 11px;
  display: inline-flex;
  align-items: center;
}

.ib-sinfo {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 7px;
  min-width: 0;
}

.ib-sinfo-bar {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ib-back-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 540;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  cursor: pointer;
}

.ib-back-btn:hover {
  background: var(--ib-surface-raised);
  border-color: var(--ib-border-strong);
}

.ib-sinfo-title-wrap {
  min-width: 0;
  flex: 1;
}

.ib-sinfo h1 {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 17px;
  font-weight: 650;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-shead-sub {
  margin-top: 4px;
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-cover-policy-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 6px;
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  font-family: var(--ib-font-sans);
  font-size: 12px;
  font-weight: 520;
  white-space: nowrap;
}

.ib-cover-policy-pill.issue {
  background: var(--ib-status-danger-soft);
  border-color: var(--ib-status-danger-border);
  color: var(--ib-status-danger);
}

.ib-sinfo-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ib-shead-sim-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 540;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.ib-shead-sim-btn:hover {
  background: var(--ib-surface-raised);
  border-color: var(--ib-border-strong);
}

.ib-shead-sim-btn.is-seal {
  background: var(--ib-status-danger-soft);
  border-color: var(--ib-status-danger-border);
  color: var(--ib-status-danger);
}

.ib-shead-sim-btn.is-seal:hover {
  background: var(--ib-status-danger-fill);
}

.ib-shead-sim-btn.is-restore {
  background: var(--ib-status-ok-soft);
  border-color: var(--ib-status-ok-border);
  color: var(--ib-status-ok);
}

.ib-ops-impact-bar {
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-inner);
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-shadow: var(--ib-shadow-item);
}

.ib-ops-impact-bar.is-open {
  border-color: var(--ib-border-strong);
  padding: 8px 11px;
}

.ib-ops-impact-hd {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ib-ops-fold-btn {
  border: 0;
  background: transparent;
  padding: 2px 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--ib-text-primary);
}

.ib-ops-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ib-status-danger);
  flex: none;
}

.ib-ops-fold-label {
  font-size: 12px;
  font-weight: 720;
  color: var(--ib-text-primary);
}

.ib-ops-chevron {
  color: var(--ib-text-muted);
  transition: transform 160ms var(--ib-ease-out);
}

.ib-ops-chevron.is-open {
  transform: rotate(180deg);
}

.ib-ops-seal-cnt {
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-secondary);
}

.ib-ops-jump-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 640;
  cursor: pointer;
}

.ib-ops-jump-btn:hover {
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  border-color: var(--ib-ink-pill);
}

.ib-ops-impact-cells {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

@container ibstage (max-width: 620px) {
  .ib-ops-impact-cells {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-ops-cell {
  padding: 7px 9px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--ib-text-secondary);
  line-height: 1.4;
}

.ib-ops-cell strong {
  font-size: 12px;
  font-weight: 700;
  color: var(--ib-text-primary);
}

.ib-ops-cell.is-demand {
  background: rgba(162, 28, 175, 0.09);
  border-color: rgba(162, 28, 175, 0.25);
}

.ib-ops-cell.is-safe {
  background: var(--ib-status-ok-soft);
  border-color: var(--ib-status-ok-border);
}

.ib-menu-wrap {
  position: relative;
  color: var(--ib-text-primary);
}

/* 视图切换与目标定位条 */
.ib-stage-bar {
  padding: 7px 10px;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.ib-mode-pills {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  background: var(--ib-glass-seg-bg);
  border: 1px solid var(--ib-glass-seg-border);
  border-radius: var(--ib-radius-pill);
  box-shadow: var(--ib-glass-seg-shadow);
  backdrop-filter: blur(20px) saturate(185%);
  -webkit-backdrop-filter: blur(20px) saturate(185%);
}

.ib-mode-pills button {
  height: 29px;
  padding: 0 12px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.ib-mode-pills button:hover:not(.on) {
  color: var(--ib-text-primary);
  background: var(--ib-glass-seg-hover);
}

.ib-mode-pills button.on {
  background: var(--ib-glass-thumb-bg);
  color: var(--ib-glass-thumb-ink);
  font-weight: 660;
  box-shadow: var(--ib-glass-thumb-shadow);
}

.ib-target-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  height: 28px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-target-pill.has-err {
  background: var(--ib-status-danger-soft);
  border-color: var(--ib-status-danger-border);
  color: var(--ib-status-danger);
  font-weight: 640;
}

.ib-legend {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ib-bays-count-tag {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-muted);
}

/* 自适应枪位矩阵：<=12 枪 4 列，13~36 枪 6 列紧凑，>36 枪 8 列微缩 */
.ib-bays-tray {
  background: var(--ib-surface-subtle);
  border-radius: var(--ib-radius-inner);
  padding: 8px;
}

.ib-bays-tray.is-compact {
  padding: 7px;
}

.ib-bays-tray.is-micro {
  padding: 6px;
}

.ib-bays-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.ib-bays-grid.is-compact {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
}

.ib-bays-grid.is-micro {
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 5px;
}

@container ibstage (max-width: 900px) {
  .ib-bays-grid.is-micro {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
}

@container ibstage (max-width: 780px) {
  .ib-bays-grid.is-compact {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .ib-bays-grid.is-micro {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}

.ib-bay-tile {
  text-align: left;
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  box-shadow: var(--ib-shadow-item);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-height: 94px;
  min-width: 0;
  cursor: pointer;
  transition: border-color 140ms var(--ib-ease-out), transform 140ms var(--ib-ease-out), box-shadow 140ms var(--ib-ease-out);
}

.ib-bay-tile.is-compact {
  padding: 6px 7px;
  gap: 3px;
  min-height: 68px;
  border-radius: 9px;
}

.ib-bay-tile.is-micro {
  padding: 5px 6px;
  gap: 2px;
  min-height: 52px;
  border-radius: 8px;
}

.ib-bay-tile:hover {
  border-color: var(--ib-accent-border);
  transform: translateY(-1px);
  box-shadow: var(--ib-shadow-card);
}

.ib-bay-tile.sel {
  border-color: var(--ib-bay-sel-border);
  box-shadow: 0 0 0 3px var(--ib-bay-sel-ring), var(--ib-shadow-float);
}

.ib-bay-tile.st-idle {
  background: color-mix(in srgb, var(--ib-surface-card) 82%, var(--ib-surface-subtle));
}

.ib-bay-tile.st-fault,
.ib-bay-tile.has-conflict {
  border-color: var(--ib-status-danger-border);
  background: color-mix(in srgb, var(--ib-status-danger) 4%, var(--ib-surface-card));
}

.ib-bay-tile.st-locked,
.ib-bay-tile.st-blocked {
  border-color: var(--ib-status-warn-border);
  background: color-mix(in srgb, var(--ib-status-warn) 4%, var(--ib-surface-card));
}

.ib-bay-tile.st-full {
  border-color: var(--ib-accent-border);
}

.ib-bay-tile.st-offline {
  opacity: 0.65;
  background: transparent;
}

.ib-bh {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ib-bno {
  font-family: var(--ib-font-display);
  font-size: 16px;
  font-weight: 780;
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-bay-tile.st-idle .ib-bno {
  color: var(--ib-text-secondary);
}

.ib-bst {
  font-size: 12px;
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ib-text-secondary);
  min-width: 0;
}

.ib-bst-tx {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-bay-tile.is-compact .ib-bno {
  font-size: 13.5px;
}

.ib-bay-tile.is-compact .ib-bst {
  font-size: 12px;
  gap: 3px;
}

.ib-bay-tile.is-compact .ib-bst .ib-dot,
.ib-bay-tile.is-micro .ib-bst .ib-dot {
  width: 5px;
  height: 5px;
}

.ib-bay-tile.is-compact .ib-bplate,
.ib-bay-tile.is-compact .ib-bay-soc,
.ib-bay-tile.is-compact .ib-bfoot {
  font-size: 11px;
}

.ib-bay-tile.is-compact .ib-bmuted {
  font-size: 12px;
}

.ib-bay-tile.is-compact .ib-soc-bar,
.ib-bay-tile.is-micro .ib-soc-bar {
  height: 4px;
}

.ib-bay-tile.is-compact .ib-bay-err {
  font-size: 12px;
  padding: 2px 5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-bay-tile.is-compact .ib-conflict-pill,
.ib-bay-tile.is-micro .ib-conflict-pill {
  font-size: 12px;
  padding: 1px 5px;
}

.ib-bay-tile.is-micro .ib-bno {
  font-size: 12.5px;
}

.ib-bay-tile.is-micro .ib-bst {
  font-size: 12px;
  gap: 3px;
}

.ib-bay-tile.is-micro .ib-bplate,
.ib-bay-tile.is-micro .ib-bay-soc,
.ib-bay-tile.is-micro .ib-bfoot {
  font-size: 11px;
}

.ib-bay-tile.is-micro .ib-bplate {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-bay-tile.is-micro .ib-bay-err {
  font-size: 12px;
  padding: 1px 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-bplate {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 640;
  color: var(--ib-text-primary);
}

.ib-bmuted {
  color: var(--ib-text-muted);
  font-size: 12px;
}

.ib-bay-soc {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-soc-bar {
  flex: 1;
  height: 5px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-raised);
  overflow: hidden;
}

.ib-soc-bar i {
  display: block;
  height: 100%;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-status-sky);
}

.ib-bay-tile.st-full .ib-soc-bar i {
  background: var(--ib-accent);
}

.ib-bfoot {
  margin-top: auto;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-bay-err {
  font-size: 12px;
  font-weight: 620;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--ib-status-danger-soft);
  color: var(--ib-status-danger);
  border: 1px solid var(--ib-status-danger-border);
}

.ib-bay-err.warn-err {
  background: var(--ib-status-warn-soft);
  color: var(--ib-status-warn);
  border-color: var(--ib-status-warn-border);
}

.ib-conflict-pill {
  font-size: 12px;
  font-weight: 680;
  padding: 2px 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-status-danger-fill);
  color: var(--ib-on-danger);
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
}

/* 图六聚焦双栏 */
.ib-bay-strip-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ib-border-hairline);
}

.ib-bay-num-chip {
  height: 28px;
  min-width: 40px;
  padding: 0 8px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-btn-border);
  background: var(--ib-btn-sec-bg);
  box-shadow: var(--ib-shadow-btn);
  color: var(--ib-text-primary);
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 660;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
}

.ib-bay-num-chip.is-match {
  border-color: var(--ib-accent-border);
  background: var(--ib-accent-soft);
  color: var(--ib-accent);
}

.ib-bay-num-chip.on {
  background: var(--ib-accent);
  border-color: transparent;
  color: var(--ib-on-accent);
}

.ib-bay-num-chip.on .ib-dot {
  background: var(--ib-on-accent);
}

.ib-bay-focus-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}

.ib-bay-focus-left {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-bay-spotlight {
  border: 1.5px solid var(--ib-bay-sel-border);
  border-radius: var(--ib-radius-card);
  background: var(--ib-surface-subtle);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  box-shadow: 0 0 0 3px var(--ib-bay-sel-ring);
}

.ib-bay-spotlight.is-danger,
.ib-bay-spotlight.is-warn {
  border-color: var(--ib-border-strong);
  box-shadow: var(--ib-shadow-card);
}

.ib-bay-sp-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ib-bay-sp-no {
  font-family: var(--ib-font-display);
  font-size: 26px;
  font-weight: 800;
  line-height: 1;
  color: var(--ib-text-primary);
}

.ib-bay-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.ib-bm-cell {
  padding: 7px 8px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ib-bm-hd {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.ib-bm-ico {
  width: 19px;
  height: 19px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
  flex: none;
}

.ib-bm-cell.is-active .ib-bm-ico.is-car { background: rgba(37, 99, 235, 0.12); color: #1d4ed8; }
.ib-bm-ico.is-st-idle { background: rgba(16, 185, 129, 0.13); color: #047857; }
.ib-bm-ico.is-st-charging,
.ib-bm-ico.is-st-full { background: rgba(14, 165, 233, 0.14); color: #0369a1; }
.ib-bm-ico.is-st-fault { background: rgba(225, 29, 72, 0.13); color: #be123c; }
.ib-bm-ico.is-st-blocked,
.ib-bm-ico.is-st-locked { background: rgba(217, 119, 6, 0.14); color: #b45309; }
.ib-bm-ico.is-st-offline { background: rgba(100, 116, 139, 0.15); color: #475569; }
.ib-bm-ico.is-clock { background: rgba(99, 102, 241, 0.11); color: #4338ca; }

.ib-bm-cell .k {
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-muted);
}

.ib-bm-cell .v {
  font-family: var(--ib-font-display);
  font-size: 13px;
  font-weight: 700;
  color: var(--ib-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-quick-state-box {
  padding: 10px 12px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-quick-state-cap {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 680;
  color: var(--ib-text-secondary);
}

.ib-qst-hint {
  font-size: 12px;
  font-weight: 500;
  color: var(--ib-text-muted);
}

.ib-quick-state-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

@container ibstage (max-width: 820px) {
  .ib-quick-state-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.ib-qst-btn {
  height: 31px;
  padding: 0 7px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-btn-border);
  background: var(--ib-btn-sec-bg);
  box-shadow: var(--ib-shadow-btn);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 580;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1), border-color 150ms ease, background-color 150ms ease;
}

.ib-qst-btn:hover {
  border-color: var(--ib-border-strong);
  box-shadow: var(--ib-shadow-card);
}

.ib-qst-btn:active {
  transform: scale(0.97);
}

.ib-qst-svg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.ib-qst-btn.is-idle .ib-qst-svg { color: var(--ib-status-ok); }
.ib-qst-btn.is-charging .ib-qst-svg { color: var(--ib-status-sky); }
.ib-qst-btn.is-blocked .ib-qst-svg { color: var(--ib-status-warn); }
.ib-qst-btn.is-fault .ib-qst-svg { color: var(--ib-status-danger); }
.ib-qst-btn.is-locked .ib-qst-svg { color: var(--ib-status-warn); }
.ib-qst-btn.is-offline .ib-qst-svg { color: var(--ib-text-muted); }

.ib-qst-btn.on {
  background: var(--ib-accent-soft);
  border-color: var(--ib-accent-border);
  color: var(--ib-accent);
  font-weight: 680;
}

/* 右半边：3-Tab 枪位处置面板 */
.ib-bay-plan-right {
  border-radius: var(--ib-radius-card);
  background: var(--ib-surface-panel);
  border: 1px solid var(--ib-border-hairline);
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-plan-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ib-plan-hd h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 740;
  color: var(--ib-text-primary);
}

.ib-plan-tabs.ib-seg {
  height: 30px;
  padding: 2px;
  gap: 2px;
  border-radius: var(--ib-radius-pill);
}

.ib-plan-tabs.ib-seg button {
  height: 24px;
  padding: 0 10px;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  gap: 4px;
}

.ib-plan-tab-cnt {
  font-family: var(--ib-font-mono);
  font-size: 10.5px;
  font-weight: 700;
  padding: 0 5px;
  height: 16px;
  line-height: 16px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-muted);
}

.ib-plan-tabs.ib-seg button.on .ib-plan-tab-cnt {
  background: rgba(255, 255, 255, 0.20);
  color: var(--ib-glass-thumb-ink);
}

.ib-plan-tab-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-height: 0;
}

.ib-issue-alert {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-status-danger-soft);
  border: 1px solid var(--ib-status-danger-border);
  color: var(--ib-status-danger);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-cond-box {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
}

.ib-cond-box.ready {
  background: var(--ib-accent-soft);
  border-color: var(--ib-accent-border);
}

.ib-cond-box.warn {
  background: var(--ib-status-warn-soft);
  border-color: var(--ib-status-warn-border);
}

.ib-cond-box.danger {
  background: var(--ib-status-danger-soft);
  border-color: var(--ib-status-danger-border);
}

.ib-cond-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 680;
  color: var(--ib-text-primary);
}

.ib-cond-box.ready .ib-cond-head { color: var(--ib-accent); }
.ib-cond-box.warn .ib-cond-head { color: var(--ib-status-warn); }
.ib-cond-box.danger .ib-cond-head { color: var(--ib-status-danger); }

.ib-cond-badge {
  margin-left: auto;
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 700;
  padding: 1px 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
}

.ib-cond-box.ready .ib-cond-badge { background: var(--ib-accent); color: var(--ib-on-accent); }
.ib-cond-box.danger .ib-cond-badge { background: var(--ib-status-danger-fill); color: var(--ib-on-danger); }
.ib-cond-box.warn .ib-cond-badge { background: var(--ib-status-warn-fill); color: var(--ib-on-warn); }

/* 原版 v13 处置区白底卡片分区 */
.ib-plan-sec {
  padding: 10px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ib-plan-sec-title {
  font-size: 12px;
  font-weight: 720;
  color: var(--ib-text-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ib-plan-sec-sub {
  font-size: 12px;
  font-weight: 500;
  color: var(--ib-text-muted);
}

.ib-plan-acts {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.ib-latest-receipt-strip {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-status-ok-soft);
  border: 1px solid var(--ib-status-ok-border);
  color: var(--ib-status-ok);
  font-size: 12px;
  font-weight: 620;
  min-width: 0;
}

.ib-latest-receipt-tx {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-latest-receipt-btn {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-strong);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 660;
  cursor: pointer;
}

.ib-latest-receipt-btn:hover {
  background: var(--ib-ink-pill);
  border-color: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
}

.ib-push-bar {
  margin-top: auto;
  padding: 8px 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-status-ok-soft);
  color: var(--ib-status-ok);
  border: 1px solid var(--ib-status-ok-border);
  font-size: 12px;
  font-weight: 620;
}

.ib-shots-row {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

.ib-shot-thumb {
  width: 88px;
  padding: 0;
  border-radius: var(--ib-radius-control);
  overflow: hidden;
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-subtle);
  text-align: left;
  cursor: zoom-in;
}

.ib-shot-thumb img {
  width: 100%;
  height: 50px;
  object-fit: cover;
  display: block;
}

.ib-shot-thumb span {
  display: block;
  padding: 3px 6px;
  font-size: 12px;
  color: var(--ib-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-plan-empty {
  flex: 1;
  min-height: 176px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1px dashed var(--ib-border-strong);
  color: var(--ib-text-muted);
  font-size: 12px;
  padding: 16px;
  text-align: center;
}

.ib-receipt-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 214px;
  overflow-y: auto;
  padding-right: 2px;
}

.ib-receipt-list.ib-scroll-fade.has-bottom-fade {
  -webkit-mask-image: linear-gradient(180deg, #000 0%, #000 calc(100% - 24px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0%, #000 calc(100% - 24px), transparent 100%);
}

.ib-receipt-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  font-size: 12px;
}

.ib-receipt-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ib-receipt-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ib-receipt-title {
  font-weight: 700;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  min-width: 0;
}

.ib-receipt-time {
  flex: none;
  font-family: var(--ib-font-mono);
  font-size: 11px;
  color: var(--ib-text-muted);
}

.ib-receipt-sub {
  font-size: 12px;
  color: var(--ib-text-secondary);
  line-height: 1.42;
}

.ib-receipt-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
}

.ib-receipt-link {
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-accent);
  padding: 2px 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-accent-soft);
  border: 1px solid var(--ib-accent-border);
  cursor: pointer;
}

.ib-receipt-link:hover {
  background: var(--ib-ink-pill);
  border-color: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
}

/* 2D / 3D 容器 */
.ib-spatial-detail {
  height: 430px;
}

.ib-panel-box.is-fs-box {
  flex: 1;
  min-height: 0;
  height: 100%;
  border: 0;
  background: transparent;
  box-shadow: none;
  border-radius: var(--ib-radius-sidebar);
}

.ib-panel-bd.is-fs-bd {
  flex: 1;
  min-height: 0;
  padding: 0;
  height: 100%;
}

.ib-spatial-detail.is-fs-tall {
  height: 100%;
  min-height: 100%;
}

/* L2 底部曜石黑磨砂玻璃双图表 */
.ib-charts-fold-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-charts-toggle-btn {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out);
}

.ib-charts-toggle-btn:hover {
  border-color: var(--ib-border-strong);
  color: var(--ib-text-primary);
}

.ib-charts-toggle-title {
  font-weight: 580;
  color: var(--ib-text-primary);
}

.ib-charts-toggle-meta {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-charts-toggle-act {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-charts-toggle-chev {
  color: var(--ib-text-muted);
  transition: transform 160ms var(--ib-ease-out);
}

.ib-charts-toggle-chev.is-open {
  transform: rotate(180deg);
}

.ib-charts-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@container ibstage (max-width: 580px) {
  .ib-charts-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* L2 底部双图表卡片：保留原版 v13 仪表结构，以黑色边框替代原黑底 */
.ib-chart-card {
  background: var(--ib-ink-frame-bg, var(--ib-surface-card));
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  border: 1.5px solid var(--ib-ink-frame, var(--ib-border-strong));
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  color: var(--ib-text-primary);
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
  height: 25px;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 520;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 190px;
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
  padding: 12px 16px;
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
  font-size: 11px;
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
  font-size: 11.5px;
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
  background: var(--ib-ink-pill);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 6px 14px -3px rgba(15, 19, 27, 0.30);
}

.ib-bar-lab {
  font-family: var(--ib-font-mono);
  font-size: 11px;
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

/* 空心环形图 */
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
.ib-donut-seg.is-hover,
.ib-donut-seg.is-active {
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

.ib-donut-leg-btn.on {
  border-color: var(--ib-border-strong);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
  font-weight: 580;
}

.ib-dl-cnt {
  margin-left: auto;
  font-family: var(--ib-font-mono);
  font-weight: 560;
  color: var(--ib-text-primary);
}

.ib-dl-pct {
  font-family: var(--ib-font-mono);
  font-size: 11.5px;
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
