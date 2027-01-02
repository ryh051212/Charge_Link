<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { canSendDecision } from '../models/arrivalDecision.js'
import {
  FALLBACK_PHOTO_SVG,
  INBOX_BAY_LABEL,
  INBOX_BAY_STATE_ORDER,
  INBOX_RECORD_STATUS,
  INBOX_ROLES,
  isUnverifiedFault,
  OWNER_REPORT_GATE,
} from '../models/stationInboxModel.js'
import { resolveStationCoverWithAssets } from '../models/stationCoverAssets.js'
import {
  buildOpsToSitingJumpPayload,
  shouldRecommendRetrofitReview,
} from '../models/inboxWorkflowModel.js'
import { useRetrofitReviewList } from '../composables/useRetrofitReviewList.js'
import InboxRoleIcon from './InboxRoleIcon.vue'
import InboxSpatialStage from './InboxSpatialStage.vue'

// 站点详情页（v13）：
// 1. 曜石黑紧凑站点头带（按真实物理属性匹配的写实建筑实景 / 真坐标 Z17 卫星航拍双模封面 + 灯箱放大 + 站名状态 + 本站模拟下拉）；
// 2. 视图切换条（黑色雾化玻璃模式切换：车位实况 / 2D 站点地图 / 3D 实景模式 + 目标定位 + 报错枪直达）；
// 3. 主舞台（枪位总览、单枪处置与回执，或可全屏的 2D / 3D 地图）；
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
    default: 'actions', // 'actions' | 'logs'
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
  bayActions: {
    type: Array,
    default: () => [],
  },
  activeRecord: {
    type: Object,
    default: null,
  },
  siteRecord: {
    type: Object,
    default: null,
  },
  siteRecordBusy: {
    type: Boolean,
    default: false,
  },
  ownerFbCount: {
    type: Number,
    default: 0,
  },
  ownerGate: {
    type: Number,
    default: OWNER_REPORT_GATE,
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
  'focus-first-error',
  'request-quick-state',
  'open-state-control',
  'toggle-full-seal',
  'jump-app-tab',
  'jump-to-siting',
  'bay-action',
  'dispatch-gate-repair',
  'record-action',
  'update-record-status',
  'move-reminder',
  'delete-record',
  'adopt-record',
  'jump-task',
  'quick-reassign',
  'quick-false-alarm',
  'open-quickfix',
  'open-lightbox',
  'revert-cover',
  'restore-history-cover',
  'approve-cover',
  'run-sim',
  'select-station',
  'open-survey',
  'toggle-layer',
  'toggle-fullscreen',
  'update:mapCalloutHidden',
  'select-3d-bay',
  'notify',
])

const openArrival = inject('openArrivalDecision', null)
const retrofitReview = useRetrofitReviewList()

const retrofitAdvice = computed(() => {
  const snap = props.snapshot
  const impact = props.operationalImpact?.stationImpactsById?.[snap?.station?.id] || null
  const openReportCount = Array.isArray(snap?.reps)
    ? snap.reps.filter(r => r && r.status !== 'closed').length
    : 0
  return shouldRecommendRetrofitReview({
    faultCount: snap?.fault || 0,
    sealedGuns: impact?.sealedGuns || 0,
    openReportCount,
    totalReportCount: Array.isArray(snap?.reps) ? snap.reps.length : 0,
    reliabilityEquipment: impact?.reliability?.equipment ?? null,
    reliabilityLongFactor: impact?.reliability?.longFactor ?? null,
  })
})

const inRetrofitReview = computed(() => retrofitReview.isInReview(props.snapshot?.station?.id))

function handleToggleRetrofitReview() {
  const snap = props.snapshot
  if (!snap?.station?.id) return
  const impact = props.operationalImpact?.stationImpactsById?.[snap.station.id] || null
  const added = retrofitReview.toggleReview({
    stationId: snap.station.id,
    stationName: snap.station.name,
    coordinates: [snap.station.lng, snap.station.lat],
    reason: retrofitAdvice.value.summary,
    reliabilityEquipment: impact?.reliability?.equipment ?? null,
    faultCount: snap.fault ?? 0,
    reportCount: Array.isArray(snap.reps) ? snap.reps.length : 0,
  })
  emit('notify', added
    ? `已将「${snap.station.name}」加入改造 / 扩容复核名单`
    : `已将「${snap.station.name}」移出改造 / 扩容复核名单`)
}

function handleJumpStationToSiting() {
  const snap = props.snapshot
  if (!snap?.station) {
    emit('jump-app-tab', 'sites')
    return
  }
  const payload = buildOpsToSitingJumpPayload(snap.station, {
    reason: retrofitAdvice.value.summary,
  })
  if (payload) emit('jump-to-siting', payload)
  else emit('jump-app-tab', 'sites')
}

const bayTicketRecord = computed(() => {
  if (props.activeRecord) return props.activeRecord
  if (props.siteRecord?.bayNo && props.siteRecord.bayNo === props.currentBay?.no) {
    return props.siteRecord
  }
  return null
})

// 当右侧工单处置面板已展示同一工单时，隐藏工具坞里重复的「现场运维」条
const showCmdOpsStrip = computed(() => {
  if (!siteStatusActions.value.length && !siteBayActions.value.length) return false
  if (props.bayFocused && bayTicketRecord.value && props.siteRecord?.id === bayTicketRecord.value.id) {
    return false
  }
  return true
})

const ticketRemarkDraft = ref('')
watch(() => bayTicketRecord.value?.id, () => {
  ticketRemarkDraft.value = ''
})

function ticketStatusMeta(r) {
  if (!r) return { label: '待处理', tone: 'warn' }
  if (r.status === 'closed') return { label: '已解决', tone: 'ok' }
  if (r.uploadIssue) return { label: '待纠错', tone: 'danger' }
  if (r.status === 'unread') return { label: '待处理', tone: 'danger' }
  if (r.status === 'awaiting') return { label: '已派单', tone: 'sky' }
  if (r.status === 'needmore') return { label: '待补件', tone: 'warn' }
  return { label: INBOX_RECORD_STATUS[r.status]?.label || '待处置', tone: 'warn' }
}

function ticketPrimaryTag(r) {
  if (!r) return ''
  if (r.uploadIssue?.code === 'wrong_bay') return '枪号冲突'
  if (r.uploadIssue?.code === 'gps_drift') return '围栏漂移'
  if (Array.isArray(r.flags) && r.flags.length) return r.flags[0]
  return r.raw?.backend?.dispatch_stage || r.raw?.faultType || '现场异常'
}

function ticketSeverityLabel(r) {
  if (r?.prio === 'high') return '紧急'
  if (r?.prio === 'mid') return '普通'
  return '一般'
}

function submitTicketStatus(stage) {
  if (!bayTicketRecord.value) return
  emit('update-record-status', {
    record: bayTicketRecord.value,
    stage,
    note: ticketRemarkDraft.value,
  })
  ticketRemarkDraft.value = ''
}

const siteBayActions = computed(() => {
  const record = props.siteRecord
  if (!record?.bayNo || record.bayNo !== props.currentBay?.no) return []
  return (record.actions || []).filter(action => {
    if (action.key === 'toOps' && props.currentBay.st === 'blocked') return false
    return action.key !== 'unseal' && !(action.key === 'seal' && props.currentBay.st === 'fault')
  })
})

const siteStatusActions = computed(() => {
  const record = props.siteRecord
  if (record?.sourceKind !== 'backend_fault' || record.raw?.backend?.bay_sealed) return []
  if (record.bayNo === props.currentBay?.no && props.currentBay?.st === 'fault') return []
  if (record.raw?.event === 'owner.feedback' && record.bayNo === props.currentBay?.no) return []

  const stage = record.raw?.backend?.dispatch_stage || 'OPEN'
  const actions = []
  if (record.raw?.event !== 'owner.feedback') {
    if (stage === 'OPEN') actions.push({ stage: 'ACKED', label: '确认收到' })
    if (stage !== 'DISPATCHED' && record.status !== 'awaiting') {
      actions.push({ stage: 'DISPATCHED', label: '派单维修' })
    }
  }
  actions.push({ stage: 'RESOLVED', label: '标记已解决' })
  return actions
})

const stageCardRef = ref(null)
const spatialRef = ref(null)
const simMenuOpen = ref(false)
const simMenuRef = ref(null)
const detailCoverMode = ref('scene') // 'scene' | 'satellite'
// 详情页跨模块封锁联动条默认折叠收起，点击才展开三维度明细
const opsDetailOpen = ref(false)
watch(() => props.snapshot.station.id, () => {
  opsDetailOpen.value = false
})

const BAY_LIMIT = 16
const baysExpanded = ref(false)
const hiddenBayCount = computed(() => Math.max(0, props.snapshot.bays.length - BAY_LIMIT))
const visibleBays = computed(() => {
  const bays = props.snapshot.bays
  if (baysExpanded.value || !hiddenBayCount.value) return bays
  // 从地图或工单进入后，收起时仍让选中的枪号留在当前一组。
  const index = bays.findIndex(bay => bay.no === props.currentBay?.no)
  const groupStart = Math.floor(Math.max(0, index) / BAY_LIMIT) * BAY_LIMIT
  const start = Math.min(groupStart, hiddenBayCount.value)
  return bays.slice(start, start + BAY_LIMIT)
})

watch([() => props.snapshot.station.id, () => props.bayFocused, () => props.detailMode], () => {
  baysExpanded.value = false
})

const correctionStates = computed(() => {
  const state = props.currentBay?.st
  if (!state || state === 'fault') return []
  // 停充、释放、唤醒、锁桩和核销走各自的处置流程，避免下拉框绕过确认。
  const canRedeem = props.activeRecord?.actions?.some(action => action.key === 'redeem')
  return ['idle', 'charging', 'blocked', 'locked', 'offline'].filter(key => {
    if (key === state) return false
    if (key === 'idle' && ['charging', 'locked', 'offline'].includes(state)) return false
    if (key === 'locked' && state === 'idle') return false
    return !(key === 'charging' && state === 'locked' && canRedeem)
  })
})

function correctBayState(event) {
  const state = event.target.value
  event.target.value = ''
  if (!correctionStates.value.includes(state)) return
  emit('request-quick-state', { stationId: station.value.id, bayNo: props.currentBay.no, state })
}

const station = computed(() => props.snapshot.station)
const gateOn = computed(() => props.ownerFbCount >= (props.ownerGate || OWNER_REPORT_GATE))
const isMapFs = computed(() => props.mapFullscreen && props.detailMode !== 'bays')
const stationImpact = computed(() => (
  props.operationalImpact?.stationImpactsById?.[station.value?.id] || null
))
const stationOnHold = computed(() => props.snapshot.bays.some(b => b.stationHold))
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

const failedShots = ref(new Set())
const activeShotIndex = ref(0)

const bayShots = computed(() => (
  Array.isArray(props.activeRecord?.shots) ? props.activeRecord.shots : []
))

const activeShot = computed(() => (
  bayShots.value[activeShotIndex.value] || bayShots.value[0] || null
))

watch(
  [() => props.snapshot.station.id, () => props.currentBay?.no, () => props.activeRecord?.id],
  () => {
    activeShotIndex.value = 0
  },
)

const bayOperations = computed(() => {
  if (props.currentBay?.st === 'fault' && canAcceptRepair.value) return []
  return props.bayActions.filter(action => {
    if (action.key === 'markFault') return false
    if (action.key === 'dispatchClear' && gateOn.value) return false
    if (action.key === 'releaseLock' && props.activeRecord?.actions?.some(a => a.key === 'release')) return false
    return true
  })
})

const photoActions = computed(() => {
  const record = props.activeRecord
  if (!record || record.status === 'closed') return []
  if (props.currentBay?.st === 'fault') return (record.actions || []).filter(a => a.key === 'unseal')
  if (record.id === props.siteRecord?.id && !siteStatusActions.value.length && siteBayActions.value.length) return []
  return (record.actions || []).filter(a => a.key !== 'unseal' && !(a.key === 'toOps' && props.currentBay?.st === 'blocked'))
})
const canAcceptRepair = computed(() => photoActions.value.some(a => a.key === 'unseal'))

const bayHeartbeatText = computed(() => {
  const b = props.currentBay
  if (!b) return '暂无'
  if (b.at) return b.at
  return b.st === 'offline' ? '已离线' : '实时在线'
})

// 单枪详情圆环进度几何参数（半径 40，仅在充电中/已充满且存在真实电量时绘制确定型进度弧）
const BAY_RING_RADIUS = 40
const BAY_RING_CIRCUMFERENCE = 2 * Math.PI * BAY_RING_RADIUS

const bayHasSocRing = computed(() => {
  const b = props.currentBay
  if (!b || !['charging', 'full'].includes(b.st)) return false
  return b.soc !== null && b.soc !== undefined && b.soc !== '' && Number.isFinite(Number(b.soc))
})

const baySocPct = computed(() => {
  if (!bayHasSocRing.value) return null
  return Math.max(0, Math.min(100, Math.round(Number(props.currentBay.soc))))
})

const bayRingOffset = computed(() => {
  const pct = baySocPct.value ?? 0
  return BAY_RING_CIRCUMFERENCE * (1 - pct / 100)
})

const bayRingStroke = computed(() => (
  INBOX_BAY_LABEL[props.currentBay?.st]?.stroke || 'var(--ib-status-sky)'
))

const bayPowerLoadPct = computed(() => {
  const b = props.currentBay
  if (!b || b.kw == null || b.ratedKw == null) return null
  const kw = Number(b.kw)
  const rated = Number(b.ratedKw)
  if (!Number.isFinite(kw) || !Number.isFinite(rated) || rated <= 0 || kw < 0) return null
  return Math.min(100, Math.round((kw / rated) * 100))
})

const bayRemainingText = computed(() => {
  const b = props.currentBay
  if (!b || b.st !== 'charging' || b.remainingMinutes == null) return ''
  const raw = Number(b.remainingMinutes)
  if (!Number.isFinite(raw)) return ''
  const total = Math.max(0, Math.round(raw))
  if (total >= 60) {
    const hours = Math.floor(total / 60)
    const mins = total % 60
    return mins ? `预计 ${hours} 小时 ${mins} 分` : `预计 ${hours} 小时`
  }
  return `预计 ${total} 分钟`
})

const bayTargetSocText = computed(() => {
  const b = props.currentBay
  if (!b || b.st !== 'charging' || b.targetSocPct == null) return ''
  const target = Number(b.targetSocPct)
  if (!Number.isFinite(target)) return ''
  return `目标 ${Math.round(target)}%`
})

const bayVehiclePrimary = computed(() => (
  props.currentBay?.plate || props.currentBay?.vehicleLabel || '—'
))

const bayVehicleSub = computed(() => {
  const b = props.currentBay
  if (!b?.plate || !b?.vehicleLabel || b.vehicleLabel === b.plate) return ''
  return b.vehicleLabel
})

const bayRemarkInfo = computed(() => {
  const rec = props.activeRecord
  const backend = rec?.raw?.backend || null
  const rawRemark = String(backend?.description ?? '').trim()
  const descText = String(rec?.desc ?? '').trim()
  const repairNote = String(backend?.repair_note ?? '').trim()
  const bayNote = String(props.currentBay?.note ?? '').trim()
  const mainText = rawRemark || descText || bayNote
  if (!mainText && !repairNote) return null

  let tone = 'neutral'
  if (props.currentBay?.st === 'fault') tone = 'danger'
  else if (isUnverifiedFault(rec) || props.currentBay?.st === 'blocked') tone = 'warn'
  else if (props.currentBay?.st === 'charging') tone = 'sky'

  return {
    label: rawRemark ? '现场备注' : (rec ? '上报说明' : '枪位备注'),
    text: mainText || '未填写文字说明',
    repairNote,
    who: rec?.origin?.who || '',
    device: rec?.origin?.device || '',
    time: rec?.recvAt || '',
    ticketCode: rec?.id || '',
    tone,
  }
})

const baySublineVisible = computed(() => Boolean(
  bayRemainingText.value
  || bayTargetSocText.value
  || (props.currentBay?.st === 'charging' && bayPowerLoadPct.value != null)
  || (props.currentBay?.note && bayRemarkInfo.value?.text !== props.currentBay.note)
  || (props.currentBay?.err && correctionStates.value.length),
))

const BAY_ACTION_ICON_MAP = {
  pushProgress: 'send',
  reply: 'send',
  stopCharge: 'stop',
  pushPickup: 'bell',
  pushCoupon: 'bell',
  pushMoveOwner: 'bell',
  dispatchRepair: 'wrench',
  dispatchClear: 'wrench',
  dispatchMove: 'wrench',
  toOps: 'wrench',
  dispatchInspect: 'wrench',
  holdForOwner: 'lock',
  seal: 'lock',
  releaseLock: 'unlock',
  unseal: 'unlock',
  extendLock: 'clock',
  guarantee: 'refresh',
  wake: 'bolt',
  needmore: 'edit',
}

function bayActionIcon(actionKey) {
  return BAY_ACTION_ICON_MAP[actionKey] || ''
}

// 超过 12 个枪位自动缩小单卡尺寸并加密列数：<=12 枪用 4 列舒展卡，13~36 枪用 6 列紧凑卡，>36 枪用 8 列微缩卡
const bayGridDensity = computed(() => {
  const count = props.snapshot?.bays?.length || 0
  if (count > 36) return 'micro'
  if (count > 12) return 'compact'
  return 'regular'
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
              :class="stationOnHold ? 'is-restore' : 'is-seal'"
              :disabled="!stationOnHold && props.snapshot.fullStationSealed"
              @click="emit('toggle-full-seal', { stationId: station.id, seal: !stationOnHold })"
            >
              <span>{{ stationOnHold ? '解除停站' : '封锁本站' }}</span>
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

    <!-- 2. 统一工具与联动操作坞（合并视图切换、目标定位、站点可靠度联动与现场运维，减少多行割裂） -->
    <section
      v-if="!isMapFs"
      class="ib-cmd-dock"
      :class="{ 'is-open': opsDetailOpen }"
      aria-label="视图切换与站点联动工具栏"
    >
      <div class="ib-cmd-row">
        <div class="ib-cmd-left">
          <div class="ib-mode-pills" role="tablist" aria-label="站点视图">
            <button
              type="button"
              role="tab"
              aria-label="车位实况"
              data-ib-tip="车位实况"
              :aria-selected="props.detailMode === 'bays'"
              :class="{ on: props.detailMode === 'bays' }"
              @click="emit('update:detailMode', 'bays')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg>
            </button>
            <button
              type="button"
              role="tab"
              aria-label="2D 站点地图"
              data-ib-tip="2D 站点地图"
              :aria-selected="props.detailMode === 'map'"
              :class="{ on: props.detailMode === 'map' }"
              @click="emit('update:detailMode', 'map')"
            >
              2D
            </button>
            <button
              type="button"
              role="tab"
              aria-label="3D 实景模式"
              data-ib-tip="3D 实景模式"
              :aria-selected="props.detailMode === '3d'"
              :class="{ on: props.detailMode === '3d' }"
              @click="emit('update:detailMode', '3d'); emit('update:scene3dScope', 'station')"
            >
              3D
            </button>
          </div>

          <span class="ib-target-pill" :class="{ 'has-err': targetHasErr }">
            目标：{{ targetPillText }}
          </span>

          <button type="button" class="ib-pill sm card-bg ib-cmd-locate" @click="handleLocateTarget">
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
        </div>

        <div v-if="stationImpact" class="ib-cmd-right" aria-label="跨模块运营联动标注">
          <button
            type="button"
            class="ib-ops-fold-btn"
            :aria-expanded="opsDetailOpen"
            :title="`设备 ${stationImpact.reliability.equipment.toFixed(1)} · 秩序 ${stationImpact.reliability.order.toFixed(1)}`"
            @click="opsDetailOpen = !opsDetailOpen"
          >
            <span class="ib-ops-dot" aria-hidden="true"></span>
            <span class="ib-ops-fold-label">可靠度</span>
            <span class="ib-ops-seal-cnt ib-num">
              {{ stationImpact.reliability.equipment.toFixed(1) }} / {{ stationImpact.reliability.order.toFixed(1) }}
              {{ stationImpact.reliability.insufficient ? '· 样本不足' : '' }}
            </span>
            <svg class="ib-ops-chevron" :class="{ 'is-open': opsDetailOpen }" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>

          <div class="ib-ops-jump-group" role="group" aria-label="跳转关联模块">
            <button
              type="button"
              class="ib-ops-jump-btn ib-retrofit-btn"
              :class="{ 'is-active': inRetrofitReview, 'is-recommended': !inRetrofitReview && retrofitAdvice.recommended }"
              :aria-pressed="inRetrofitReview"
              :title="retrofitAdvice.summary"
              @click="handleToggleRetrofitReview"
            >
              {{ inRetrofitReview ? '已列入改造复核 ✓' : '加入改造 / 扩容复核' }}
            </button>
            <button type="button" class="ib-ops-jump-btn" @click="emit('jump-app-tab', 'monitoring')">
              服务覆盖 →
            </button>
            <button type="button" class="ib-ops-jump-btn" @click="handleJumpStationToSiting">
              新增选址 →
            </button>
          </div>
        </div>

        <div v-else class="ib-cmd-right" aria-label="运维至选址联动">
          <div class="ib-ops-jump-group" role="group" aria-label="改造扩容复核与选址联动">
            <button
              type="button"
              class="ib-ops-jump-btn ib-retrofit-btn"
              :class="{ 'is-active': inRetrofitReview, 'is-recommended': !inRetrofitReview && retrofitAdvice.recommended }"
              :aria-pressed="inRetrofitReview"
              :title="retrofitAdvice.summary"
              @click="handleToggleRetrofitReview"
            >
              {{ inRetrofitReview ? '已列入改造复核 ✓' : '加入改造 / 扩容复核' }}
            </button>
            <button type="button" class="ib-ops-jump-btn" @click="handleJumpStationToSiting">
              新增选址 →
            </button>
          </div>
        </div>
      </div>

      <div v-if="stationImpact && opsDetailOpen" class="ib-ops-impact-cells">
        <div class="ib-ops-cell is-service">
          <strong>服务 10 分钟覆盖</strong>
          <span>
            {{ stationImpact.fullStationSealed ? '全站封锁 · 有效覆盖归零' : `覆盖保留 ${Math.round(stationImpact.coverageRetention * 100)}%（损失约 ${stationImpact.lostAreaKm2} km²）` }}
          </span>
        </div>
        <div class="ib-ops-cell is-safe">
          <strong>有效服务能力 {{ stationImpact.capacityLabel }}</strong>
          <span>停用 {{ stationImpact.sealedGuns }}/{{ stationImpact.totalGuns }} 枪 · 设备系数 {{ stationImpact.reliability.factor.toFixed(3) }} · 潜在需求不变</span>
          <span v-if="stationImpact.reliability.order < 75">占位风险偏高，请联系物业核查。</span>
          <span v-if="operationalImpact.historyStatus !== 'ready'">历史暂不可用，按先验估算</span>
        </div>
        <div class="ib-ops-cell is-sites">
          <strong>新增选址 · 长期系数 {{ stationImpact.reliability.longFactor.toFixed(3) }}</strong>
          <span>{{ stationImpact.reliability.longFactor < 1 ? '核查备用站，比较整改与新建成本' : '未触发长期折减' }}</span>
        </div>
      </div>

      <div
        v-if="showCmdOpsStrip"
        class="ib-cmd-ops-strip"
        aria-label="现场运维"
      >
        <strong class="ib-cmd-ops-title">现场运维</strong>
        <span class="ib-site-ops-context" :title="props.siteRecord.title">
          {{ props.siteRecord.id }} · {{ props.siteRecord.bayNo ? `${props.siteRecord.bayNo} 枪` : '站点工单' }}
        </span>
        <div class="ib-cmd-ops-acts">
          <template v-if="siteStatusActions.length">
            <button
              v-for="action in siteStatusActions"
              :key="action.stage"
              type="button"
              class="ib-pill sm"
              :class="action.stage === 'DISPATCHED' ? 'primary' : 'card-bg'"
              :disabled="props.siteRecordBusy"
              @click="emit('update-record-status', { record: props.siteRecord, stage: action.stage })"
            >
              {{ action.label }}
            </button>
          </template>
          <template v-else>
            <button
              v-for="action in siteBayActions"
              :key="action.key"
              type="button"
              class="ib-pill sm card-bg"
              @click="emit('record-action', { record: props.siteRecord, actionKey: action.key })"
            >
              {{ action.label }}
            </button>
          </template>
        </div>
      </div>
    </section>

    <!-- 3. 主舞台卡片 -->
    <section
      ref="stageCardRef"
      class="ib-panel-box"
      :class="{
        'is-fs-box': isMapFs,
        'is-bay-focused': !isMapFs && props.detailMode === 'bays' && props.bayFocused && props.currentBay,
      }"
    >
      <!-- 3A. 车位实况（默认逐枪矩阵 ⇄ 枪位详情与现场处置） -->
      <template v-if="props.detailMode === 'bays'">
        <div class="ib-panel-hd">
          <template v-if="props.bayFocused && props.currentBay">
            <h2>枪位实况</h2>
            <div
              class="ib-bay-strip-bar"
              role="group"
              aria-label="选择枪位"
              :style="{ '--bay-limit': BAY_LIMIT }"
            >
              <button
                v-for="item in visibleBays"
                :key="item.no"
                type="button"
                class="ib-bay-num-chip"
                :aria-pressed="item.no === props.currentBay.no"
                :class="{
                  on: item.no === props.currentBay.no,
                  'is-match': props.donutFilterState && item.st === props.donutFilterState && item.no !== props.currentBay.no,
                }"
                :aria-label="`${item.no} 枪 · ${INBOX_BAY_LABEL[item.st]?.label || item.st}`"
                :title="`${item.no} 枪 · ${INBOX_BAY_LABEL[item.st]?.label || item.st}`"
                @click="emit('select-bay', item.no)"
              >
                <i class="ib-dot" :class="INBOX_BAY_LABEL[item.st]?.dot || ''"></i>
                <span>{{ item.no }}</span>
              </button>
            </div>
            <span v-if="props.donutFilterState" class="ib-tag accent">
              {{ INBOX_BAY_LABEL[props.donutFilterState]?.label }}
            </span>
          </template>
          <template v-else>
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
          </template>
          <button
            v-if="hiddenBayCount"
            type="button"
            class="ib-bay-expand"
            :aria-expanded="baysExpanded"
            @click="baysExpanded = !baysExpanded"
          >
            {{ baysExpanded ? '收起' : `展开 ${hiddenBayCount}` }}
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m4 6 4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <button
            v-if="props.bayFocused && props.currentBay"
            type="button"
            class="ib-pill sm card-bg"
            @click="emit('exit-bay-focus')"
          >
            枪位总览
          </button>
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
            <span class="ib-empty-desc">当前仅包含站点级位置档案，可切换 2D 站点地图核查位置，勘探请从 3D 新增选址发起。</span>
            <div class="ib-empty-acts">
              <button type="button" class="ib-pill sm primary" @click="emit('update:detailMode', 'map')">
                查看 2D 站点地图
              </button>
            </div>
          </div>

          <template v-else-if="props.bayFocused && props.currentBay">
            <div class="ib-bay-split" :class="{ 'has-ticket': Boolean(bayTicketRecord) }">
              <!-- 左侧：单枪实况 + 大尺寸现场实拍 + 现场备注 + 4 项遥测 + 枪位操作 -->
              <div class="ib-bay-detail ib-bay-pane-live">
                <div v-if="bayTicketRecord" class="ib-pane-kicker">
                  <span class="ib-pane-kicker-lbl">
                    <i class="ib-dot" :class="INBOX_BAY_LABEL[props.currentBay.st]?.dot || 'accent'"></i>
                    <span>单枪实况与现场实拍</span>
                  </span>
                  <button
                    v-if="props.bayLogs.length"
                    type="button"
                    class="ib-log-toggle"
                    :aria-expanded="props.bayPlanTab === 'logs'"
                    @click="emit('update:bayPlanTab', props.bayPlanTab === 'logs' ? 'actions' : 'logs')"
                  >
                    <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M3 3.5h8M3 7h8M3 10.5h5" />
                    </svg>
                    <span>回执 {{ props.bayLogs.length }}</span>
                  </button>
                </div>

                <div class="ib-bay-body" :class="{ 'has-media': bayShots.length > 0 }">
                  <!-- 大尺寸现场实拍预览区（点击放大灯箱，多图支持下方缩略图切换） -->
                  <div v-if="bayShots.length > 0 && activeShot" class="ib-shot-gallery">
                    <button
                      type="button"
                      class="ib-shot-stage"
                      :disabled="failedShots.has(activeShot.src)"
                      :title="`${activeShot.label}（点击查看大图）`"
                      @click="emit('open-lightbox', { src: activeShot.src, caption: props.activeRecord.title + ' · ' + activeShot.label })"
                    >
                      <img
                        v-if="!failedShots.has(activeShot.src)"
                        :src="activeShot.src"
                        :alt="activeShot.label"
                        @error="failedShots.add(activeShot.src)"
                      >
                      <div v-else class="ib-shot-broken">图片加载失败</div>
                      <div class="ib-shot-overlay">
                        <span class="ib-shot-cap">
                          {{ failedShots.has(activeShot.src) ? '图片加载失败' : activeShot.label }}
                          <template v-if="bayShots.length > 1"> · {{ activeShotIndex + 1 }}/{{ bayShots.length }}</template>
                        </span>
                        <span v-if="!failedShots.has(activeShot.src)" class="ib-shot-zoom" aria-hidden="true">
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="7" cy="7" r="4.5" />
                            <path d="m10.5 10.5 3 3M7 5v4M5 7h4" />
                          </svg>
                          放大
                        </span>
                      </div>
                    </button>

                    <div v-if="bayShots.length > 1" class="ib-shot-thumbs" role="group" aria-label="切换现场实拍">
                      <button
                        v-for="(shot, idx) in bayShots"
                        :key="shot.src + idx"
                        type="button"
                        class="ib-shot-mini"
                        :class="{ on: idx === activeShotIndex }"
                        :aria-pressed="idx === activeShotIndex"
                        :title="shot.label"
                        @click="activeShotIndex = idx"
                      >
                        <img v-if="!failedShots.has(shot.src)" :src="shot.src" :alt="shot.label" @error="failedShots.add(shot.src)">
                        <span v-else>{{ idx + 1 }}</span>
                      </button>
                    </div>
                  </div>

                  <div class="ib-bay-main">
                    <div class="ib-bay-hero">
                      <!-- 状态视觉标识：充电/充满且有真实电量时用圆环进度，其余状态用对应语义符号徽章 -->
                      <div class="ib-bay-visual">
                        <div
                          v-if="bayHasSocRing"
                          class="ib-bay-ring-box"
                          :class="`is-${props.currentBay.st}`"
                          role="img"
                          :aria-label="`${INBOX_BAY_LABEL[props.currentBay.st]?.label || props.currentBay.st}，当前电量 ${baySocPct}%`"
                        >
                          <svg class="ib-bay-ring-svg" width="90" height="90" viewBox="0 0 96 96" aria-hidden="true">
                            <circle class="ib-bay-ring-track" cx="48" cy="48" :r="BAY_RING_RADIUS" />
                            <circle
                              class="ib-bay-ring-arc"
                              cx="48"
                              cy="48"
                              :r="BAY_RING_RADIUS"
                              :stroke="bayRingStroke"
                              :stroke-dasharray="BAY_RING_CIRCUMFERENCE"
                              :stroke-dashoffset="bayRingOffset"
                            />
                          </svg>
                          <div class="ib-bay-ring-center">
                            <span class="ib-bay-ring-val">{{ baySocPct }}<em>%</em></span>
                            <span class="ib-bay-ring-cap">
                              <svg v-if="props.currentBay.st === 'charging'" width="10" height="10" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                                <path d="M6.8 1 2.4 6.6h3l-.4 4.4 4.6-5.8h-3L6.8 1Z" />
                              </svg>
                              <svg v-else width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <path d="m2.5 6.2 2.3 2.3 4.7-4.8" />
                              </svg>
                              <span>{{ props.currentBay.st === 'full' ? '充满' : '电量' }}</span>
                            </span>
                          </div>
                        </div>
                        <div
                          v-else
                          class="ib-bay-emblem"
                          :class="`is-${props.currentBay.st}`"
                          role="img"
                          :aria-label="INBOX_BAY_LABEL[props.currentBay.st]?.label || props.currentBay.st"
                        >
                          <svg v-if="props.currentBay.st === 'charging'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M13 2 4.5 13.5h6.2L9.8 22l9.7-12h-6.2L13 2Z" />
                          </svg>
                          <svg v-else-if="props.currentBay.st === 'full'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="8.5" />
                            <path d="m8.6 12.2 2.3 2.3 4.6-4.7" />
                          </svg>
                          <svg v-else-if="props.currentBay.st === 'idle'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M12 22v-5" />
                            <path d="M9 8V3M15 8V3" />
                            <path d="M18 8H6v3a6 6 0 0 0 12 0V8Z" />
                          </svg>
                          <svg v-else-if="props.currentBay.st === 'locked'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <rect x="5" y="11" width="14" height="9.5" rx="2.2" />
                            <path d="M8.2 11V7.8a3.8 3.8 0 0 1 7.6 0V11" />
                            <circle cx="12" cy="15.8" r="1.2" fill="currentColor" stroke="none" />
                          </svg>
                          <svg v-else-if="props.currentBay.st === 'blocked'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="8.5" />
                            <path d="m6.2 6.2 11.6 11.6" />
                          </svg>
                          <svg v-else-if="props.currentBay.st === 'fault'" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M10.3 4.2 2.8 17.3a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" />
                            <path d="M12 9.5v4.2" />
                            <circle cx="12" cy="16.8" r="0.9" fill="currentColor" stroke="none" />
                          </svg>
                          <svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M4 4l16 16" />
                            <path d="M8.5 16.5a5 5 0 0 1 5.8-.9" />
                            <path d="M5.2 13.2a9.5 9.5 0 0 1 4.1-2.3" />
                            <path d="M14.7 10.9a9.5 9.5 0 0 1 4.1 2.3" />
                            <circle cx="12" cy="19.5" r="0.9" fill="currentColor" stroke="none" />
                          </svg>
                          <span class="ib-bay-emblem-lbl">{{ INBOX_BAY_LABEL[props.currentBay.st]?.label || props.currentBay.st }}</span>
                        </div>
                      </div>

                      <!-- 核心信息头：枪号、交直流、状态标签 -->
                      <div class="ib-bay-info">
                        <div class="ib-bay-heading">
                          <strong>{{ props.currentBay.no }} 枪</strong>
                          <span v-if="props.currentBay.kindLabel" class="ib-bay-kind-tag" :class="`is-${props.currentBay.kind || 'dc'}`">
                            {{ props.currentBay.kindLabel }}
                          </span>
                          <label v-if="correctionStates.length" class="ib-bay-state" :class="`is-${props.currentBay.st}`">
                            <i class="ib-dot" :class="INBOX_BAY_LABEL[props.currentBay.st]?.dot"></i>
                            <select aria-label="修正枪位状态" @change="correctBayState">
                              <option value="" disabled selected>{{ INBOX_BAY_LABEL[props.currentBay.st]?.label }}</option>
                              <option v-for="key in correctionStates" :key="key" :value="key">{{ INBOX_BAY_LABEL[key].label }}</option>
                            </select>
                          </label>
                          <span v-else class="ib-bay-err">{{ props.currentBay.err || '故障封枪' }}</span>
                          <span v-if="isUnverifiedFault(props.activeRecord)" class="ib-report-count">故障待核实</span>
                          <span v-if="props.ownerFbCount" class="ib-report-count" :class="{ ready: gateOn }">
                            上报 {{ props.ownerFbCount }}/{{ props.ownerGate }}
                          </span>

                          <button
                            v-if="!bayTicketRecord && props.bayLogs.length"
                            type="button"
                            class="ib-log-toggle"
                            :aria-expanded="props.bayPlanTab === 'logs'"
                            @click="emit('update:bayPlanTab', props.bayPlanTab === 'logs' ? 'actions' : 'logs')"
                          >
                            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <path d="M3 3.5h8M3 7h8M3 10.5h5" />
                            </svg>
                            <span>回执 {{ props.bayLogs.length }}</span>
                          </button>
                        </div>

                        <div v-if="baySublineVisible" class="ib-bay-subline">
                          <span v-if="bayRemainingText" class="ib-bs-item">
                            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <circle cx="7" cy="7" r="4.9" />
                              <path d="M7 4.4V7l1.8 1.2" />
                            </svg>
                            {{ bayRemainingText }}
                          </span>
                          <span v-if="bayTargetSocText" class="ib-bs-item">
                            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                              <circle cx="7" cy="7" r="4.6" />
                              <circle cx="7" cy="7" r="1.5" />
                            </svg>
                            {{ bayTargetSocText }}
                          </span>
                          <span v-if="props.currentBay.st === 'charging' && bayPowerLoadPct != null" class="ib-bs-item is-load">
                            <span>功率负载 {{ bayPowerLoadPct }}%</span>
                            <span class="ib-bs-meter" aria-hidden="true">
                              <i :style="{ width: `${bayPowerLoadPct}%` }"></i>
                            </span>
                          </span>
                          <span v-if="props.currentBay.note && bayRemarkInfo?.text !== props.currentBay.note" class="ib-bs-item is-note">
                            {{ props.currentBay.note }}
                          </span>
                          <span v-if="props.currentBay.err && correctionStates.length" class="ib-bs-item is-warn">
                            {{ props.currentBay.err }}
                          </span>
                        </div>
                      </div>
                    </div>

                    <!-- 移动端传来的现场备注 / 维修说明直接标注区 -->
                    <div v-if="bayRemarkInfo" class="ib-bay-remark-box" :class="`is-${bayRemarkInfo.tone}`">
                      <div class="ib-remark-head">
                        <span class="ib-remark-tag">
                          <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M2.5 3.2A1.2 1.2 0 0 1 3.7 2h6.6a1.2 1.2 0 0 1 1.2 1.2v5.4a1.2 1.2 0 0 1-1.2 1.2H5.6L2.5 12V3.2Z" />
                          </svg>
                          <span>{{ bayRemarkInfo.label }}</span>
                        </span>
                        <span v-if="bayRemarkInfo.who || bayRemarkInfo.time" class="ib-remark-meta">
                          {{ [bayRemarkInfo.who, bayRemarkInfo.time].filter(Boolean).join(' · ') }}
                        </span>
                      </div>
                      <p class="ib-remark-text">{{ bayRemarkInfo.text }}</p>
                      <div v-if="bayRemarkInfo.repairNote" class="ib-remark-repair">
                        <span class="ib-remark-repair-lbl">修后说明</span>
                        <span>{{ bayRemarkInfo.repairNote }}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <dl class="ib-bay-metrics">
                  <div class="ib-bay-metric">
                    <span class="ib-bm-ico" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M2.4 7.3 3.4 4.3A1.3 1.3 0 0 1 4.6 3.4h4.8a1.3 1.3 0 0 1 1.2.9l1 3" />
                        <rect x="1.8" y="7" width="10.4" height="3.5" rx="1.2" />
                        <path d="M3.4 10.5v1.2M10.6 10.5v1.2" />
                      </svg>
                    </span>
                    <div class="ib-bm-body">
                      <dt>车辆</dt>
                      <dd :title="bayVehicleSub || undefined">
                        {{ bayVehiclePrimary }}
                        <span v-if="bayVehicleSub" class="ib-bm-sub">{{ bayVehicleSub }}</span>
                      </dd>
                    </div>
                  </div>
                  <div class="ib-bay-metric" :class="{ 'is-active': props.currentBay.st === 'charging' && props.currentBay.kw > 0 }">
                    <span class="ib-bm-ico" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M7.6 1.8 3.4 7.6h3.4L6.2 12.2l4.4-5.9H7.2l.4-4.5Z" />
                      </svg>
                    </span>
                    <div class="ib-bm-body">
                      <dt>当前功率</dt>
                      <dd>{{ props.currentBay.kw == null ? '—' : props.currentBay.kw + ' kW' }}</dd>
                    </div>
                  </div>
                  <div class="ib-bay-metric">
                    <span class="ib-bm-ico" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 10.2a4.8 4.8 0 1 1 8 0" />
                        <path d="M7 7.6 9.3 5.2" />
                        <circle cx="7" cy="7.6" r="0.9" fill="currentColor" stroke="none" />
                      </svg>
                    </span>
                    <div class="ib-bm-body">
                      <dt>额定功率</dt>
                      <dd>{{ props.currentBay.ratedKw == null ? '—' : props.currentBay.ratedKw + ' kW' }}</dd>
                    </div>
                  </div>
                  <div class="ib-bay-metric">
                    <span class="ib-bm-ico" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M1.8 7h2.3l1.4-3.4 2.6 6.8L9.6 7h2.6" />
                      </svg>
                    </span>
                    <div class="ib-bm-body">
                      <dt>心跳</dt>
                      <dd>{{ bayHeartbeatText }}</dd>
                    </div>
                  </div>
                </dl>

                <!-- 底部操作栏：常规/主要操作在左，上报与封枪处理在右 -->
                <div v-if="!props.currentBay.stationHold" class="ib-bay-action-groups">
                <div v-if="bayOperations.length || (gateOn && props.currentBay.st === 'blocked')" class="ib-plan-acts is-primary-row" role="group" aria-label="枪位操作">
                  <button
                    v-for="(action, index) in bayOperations"
                    :key="action.key"
                    type="button"
                    class="ib-pill sm ib-bay-btn"
                    :class="index === 0 && !gateOn && !canAcceptRepair ? 'primary' : 'card-bg'"
                    @click="emit('bay-action', action.key)"
                  >
                    <svg v-if="bayActionIcon(action.key) === 'send'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12.2 2 6.3 7.9M12.2 2 8.4 12.2 6.3 7.9 2 5.8 12.2 2Z" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'stop'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.9" />
                      <rect x="5.1" y="5.1" width="3.8" height="3.8" rx="0.6" fill="currentColor" stroke="none" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'bell'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M10.4 5.5a3.4 3.4 0 1 0-6.8 0c0 3.2-1.2 4.1-1.2 4.1h9.2s-1.2-.9-1.2-4.1Z" />
                      <path d="M5.9 11.4a1.3 1.3 0 0 0 2.2 0" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'wrench'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.7 2.1a2.7 2.7 0 0 0-3.2 3.3L2.5 9.4a1.35 1.35 0 0 0 1.9 1.9l4-4a2.7 2.7 0 0 0 3.3-3.2l-1.5 1.5-1.4-.4-.4-1.4 1.3-1.7Z" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'lock'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3.2" y="6.4" width="7.6" height="5.4" rx="1.4" />
                      <path d="M5 6.4V4.7a2 2 0 0 1 4 0v1.7" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'unlock'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3.2" y="6.4" width="7.6" height="5.4" rx="1.4" />
                      <path d="M5 6.4V4.7a2 2 0 0 1 3.7-1" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'clock'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.9" />
                      <path d="M7 4.4V7l1.8 1.2" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'refresh'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M11.4 7a4.4 4.4 0 0 1-7.6 3M2.6 7a4.4 4.4 0 0 1 7.6-3" />
                      <path d="M10.2 2.2v1.8H8.4M3.8 11.8V10h1.8" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'bolt'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M7.6 1.8 3.4 7.6h3.4L6.2 12.2l4.4-5.9H7.2l.4-4.5Z" />
                    </svg>
                    <span>{{ action.label }}</span>
                  </button>
                  <button
                    v-if="gateOn && props.currentBay.st === 'blocked'"
                    type="button"
                    class="ib-pill sm primary ib-bay-btn"
                    @click="emit('dispatch-gate-repair')"
                  >
                    <svg class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.7 2.1a2.7 2.7 0 0 0-3.2 3.3L2.5 9.4a1.35 1.35 0 0 0 1.9 1.9l4-4a2.7 2.7 0 0 0 3.3-3.2l-1.5 1.5-1.4-.4-.4-1.4 1.3-1.7Z" />
                    </svg>
                    <span>派清场单</span>
                  </button>
                </div>
                <div v-if="props.currentBay.st !== 'fault' || photoActions.length" class="ib-plan-acts is-secondary-row" role="group" aria-label="上报与封枪处理">
                  <button
                    v-for="action in photoActions"
                    :key="action.key"
                    type="button"
                    class="ib-pill sm ib-bay-btn"
                    :class="action.key === 'unseal' ? 'primary' : 'card-bg'"
                    @click="emit('record-action', { record: props.activeRecord, actionKey: action.key })"
                  >
                    <svg v-if="bayActionIcon(action.key) === 'unlock'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3.2" y="6.4" width="7.6" height="5.4" rx="1.4" />
                      <path d="M5 6.4V4.7a2 2 0 0 1 3.7-1" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'lock'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3.2" y="6.4" width="7.6" height="5.4" rx="1.4" />
                      <path d="M5 6.4V4.7a2 2 0 0 1 4 0v1.7" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'send'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12.2 2 6.3 7.9M12.2 2 8.4 12.2 6.3 7.9 2 5.8 12.2 2Z" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'wrench'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.7 2.1a2.7 2.7 0 0 0-3.2 3.3L2.5 9.4a1.35 1.35 0 0 0 1.9 1.9l4-4a2.7 2.7 0 0 0 3.3-3.2l-1.5 1.5-1.4-.4-.4-1.4 1.3-1.7Z" />
                    </svg>
                    <svg v-else-if="bayActionIcon(action.key) === 'edit'" class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.6 2.4 11.6 4.4 5 11H3V9l6.6-6.6Z" />
                    </svg>
                    <span>{{ action.label }}</span>
                  </button>
                  <button
                    v-if="props.activeRecord && !props.conflictRecord && props.activeRecord.status !== 'closed' && props.currentBay.st !== 'fault'"
                    type="button"
                    class="ib-pill sm ghost ib-bay-btn"
                    @click="emit('open-quickfix', props.activeRecord.id)"
                  >
                    <svg class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.6 2.4 11.6 4.4 5 11H3V9l6.6-6.6Z" />
                    </svg>
                    <span>修正上报</span>
                  </button>
                  <button
                    v-if="props.currentBay.st !== 'fault' && !photoActions.some(a => a.key === 'seal')"
                    type="button"
                    class="ib-pill sm soft-danger ib-bay-btn is-danger-btn"
                    @click="emit('open-state-control', { station, bay: props.currentBay, targetState: 'fault', actionLabel: '封锁此枪' })"
                  >
                    <svg class="ib-btn-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <rect x="3.2" y="6.4" width="7.6" height="5.4" rx="1.4" />
                      <path d="M5 6.4V4.7a2 2 0 0 1 4 0v1.7" />
                    </svg>
                    <span>封锁此枪</span>
                  </button>
                </div>
              </div>
              </div>

              <!-- 右侧：工单处置与反馈回传面板（与左侧单枪实况左右分明，避免重复照片/描述） -->
              <aside v-if="bayTicketRecord" class="ib-bay-pane-ticket" aria-label="工单处置面板">
                <div class="ib-tk-head">
                  <div class="ib-tk-head-top">
                    <span class="ib-tk-kicker">工单处置</span>
                    <span class="ib-tk-code ib-num">{{ bayTicketRecord.id }}</span>
                    <span v-if="bayTicketRecord.bayNo" class="ib-tk-chip is-bay ib-num">枪位 {{ bayTicketRecord.bayNo }}</span>
                    <span class="ib-tk-chip" :class="`is-${ticketStatusMeta(bayTicketRecord).tone}`">
                      {{ ticketPrimaryTag(bayTicketRecord) }}
                    </span>
                  </div>
                  <div class="ib-tk-station" :title="bayTicketRecord.stationName || station.name">
                    {{ bayTicketRecord.stationName || station.name }}
                  </div>
                </div>

                <dl class="ib-tk-kv">
                  <div class="ib-tk-kv-row">
                    <dt>流转进度 / 严重度</dt>
                    <dd>{{ ticketStatusMeta(bayTicketRecord).label }} · {{ ticketSeverityLabel(bayTicketRecord) }}</dd>
                  </div>
                  <div class="ib-tk-kv-row">
                    <dt>上报设备 / 来源</dt>
                    <dd>
                      <InboxRoleIcon :role="bayTicketRecord.role" :size="12" />
                      <span>{{ bayTicketRecord.origin?.device || INBOX_ROLES[bayTicketRecord.role]?.side || '移动端' }} · {{ bayTicketRecord.origin?.who || '-' }}</span>
                    </dd>
                  </div>
                  <div class="ib-tk-kv-row">
                    <dt>上报时间 / 定位</dt>
                    <dd class="ib-num">{{ bayTicketRecord.recvAt || '-' }} · {{ bayTicketRecord.origin?.gps || '站内围栏已验' }}</dd>
                  </div>
                </dl>

                <div class="ib-tk-section">
                  <label class="ib-tk-label" for="ibBayTicketRemark">处理备注（将同步回手机端「近期上报进度」）</label>
                  <textarea
                    id="ibBayTicketRemark"
                    v-model="ticketRemarkDraft"
                    class="ib-tk-textarea"
                    rows="3"
                    placeholder="填写派单人员、排查结论或恢复时间…"
                  ></textarea>
                </div>

                <div v-if="bayTicketRecord.uploadIssue && bayTicketRecord.status !== 'closed'" class="ib-tk-act-row">
                  <button
                    v-if="bayTicketRecord.uploadIssue.code === 'wrong_bay' && bayTicketRecord.uploadIssue.suggestBay"
                    type="button"
                    class="ib-pill sm primary"
                    @click="emit('quick-reassign', { recordId: bayTicketRecord.id, newBayNo: bayTicketRecord.uploadIssue.suggestBay })"
                  >
                    改绑 {{ bayTicketRecord.uploadIssue.suggestBay }} 枪
                  </button>
                  <button
                    v-else-if="bayTicketRecord.uploadIssue.code === 'gps_drift'"
                    type="button"
                    class="ib-pill sm primary"
                    @click="emit('adopt-record', bayTicketRecord)"
                  >
                    校准采纳
                  </button>
                  <button
                    type="button"
                    class="ib-pill sm card-bg"
                    @click="emit('quick-false-alarm', bayTicketRecord.id)"
                  >
                    标为误报
                  </button>
                </div>

                <div class="ib-tk-acts">
                  <div class="ib-tk-act-row">
                    <button
                      type="button"
                      class="ib-pill sm card-bg"
                      @click="handleLocateTarget"
                    >
                      定位现场
                    </button>
                    <button
                      v-if="openArrival && canSendDecision(bayTicketRecord.raw?.backend)"
                      type="button"
                      class="ib-pill sm card-bg"
                      @click="openArrival(bayTicketRecord.raw.backend)"
                    >
                      预览到站双方案
                    </button>
                    <button
                      v-if="bayTicketRecord.raw?.backend?.category === 'occupied' && bayTicketRecord.status !== 'closed'"
                      type="button"
                      class="ib-pill sm card-bg"
                      @click="emit('move-reminder', bayTicketRecord)"
                    >
                      提醒挪车
                    </button>
                    <button
                      v-if="!bayTicketRecord.raw?.backend?.bay_sealed"
                      type="button"
                      class="ib-pill sm soft-danger"
                      @click="emit('delete-record', bayTicketRecord)"
                    >
                      删除
                    </button>
                  </div>

                  <div class="ib-tk-act-row">
                    <button
                      type="button"
                      class="ib-pill sm primary"
                      :disabled="props.siteRecordBusy || bayTicketRecord.status === 'closed'"
                      @click="submitTicketStatus('ACKED')"
                    >
                      确认收到
                    </button>
                    <button
                      v-if="!bayTicketRecord.raw?.backend || ['device_fault','offline','occupied'].includes(bayTicketRecord.raw.backend.category)"
                      type="button"
                      class="ib-pill sm card-bg"
                      :disabled="props.siteRecordBusy || bayTicketRecord.status === 'closed'"
                      @click="submitTicketStatus('DISPATCHED')"
                    >
                      {{ bayTicketRecord.raw?.backend?.category === 'occupied' ? '派清场单' : '派单维修' }}
                    </button>
                    <button
                      type="button"
                      class="ib-pill sm card-bg"
                      :disabled="props.siteRecordBusy || bayTicketRecord.status === 'closed' || (bayTicketRecord.raw?.backend?.bay_sealed && !bayTicketRecord.actions?.some(a => a.key === 'unseal'))"
                      @click="submitTicketStatus('RESOLVED')"
                    >
                      {{ bayTicketRecord.raw?.backend?.bay_sealed ? '验收解锁' : '标记已解决' }}
                      <span v-if="bayTicketRecord.raw?.backend?.bay_sealed && !bayTicketRecord.actions?.some(a => a.key === 'unseal')"> · 等待修复报告单</span>
                    </button>
                  </div>
                </div>
              </aside>
            </div>
            <div v-if="props.conflictRecord?.uploadIssue && props.currentBay.st !== 'fault'" class="ib-issue-alert">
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
                  修正上报
                </button>
              </div>
            </div>
            <div
              v-if="props.bayPlanTab === 'logs' && props.bayLogs.length"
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
          </template>

          <!-- 总览与单枪详情使用同一组可见枪位，卡片密度仍按全站数量计算。 -->
          <div v-else class="ib-bays-tray" :class="`is-${bayGridDensity}`">
            <div class="ib-bays-grid" :class="`is-${bayGridDensity}`">
              <button
                v-for="item in visibleBays"
                :key="item.no"
                type="button"
                class="ib-bay-tile"
                :class="[`st-${item.st}`, `is-${bayGridDensity}`, { 'has-conflict': Boolean(item.conflict) }]"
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
                  <div v-if="item.soc != null" class="ib-bay-soc">
                    <span class="ib-soc-bar"><i :style="{ width: `${item.soc}%` }"></i></span>
                    <span class="ib-num">{{ item.soc }}%</span>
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
                  <span>{{ item.kw == null ? '—' : `${item.kw} kW` }}</span>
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
        <div class="ib-panel-bd" :class="{ 'is-fs-bd': isMapFs }">
          <div class="ib-spatial-detail" :class="{ 'is-fs-tall': isMapFs }">
            <InboxSpatialStage
              ref="spatialRef"
              mode="3d"
              :map-fullscreen="props.mapFullscreen"
              @toggle-fullscreen="emit('toggle-fullscreen')"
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
              @notify="msg => emit('notify', msg)"
            />
          </div>
        </div>
      </template>
    </section>

  </div>
</template>

<style scoped>
.ib-detail-wrap {
  flex: 1 0 auto;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 12px;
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

/* 统一工具与联动操作坞 */
.ib-cmd-dock {
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.ib-cmd-dock.is-open {
  border-color: var(--ib-border-strong);
}

.ib-cmd-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.ib-cmd-left {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.ib-cmd-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.ib-cmd-locate {
  box-shadow: none;
}

.ib-ops-fold-btn {
  height: 30px;
  padding: 0 10px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  color: var(--ib-text-primary);
  transition: border-color 140ms var(--ib-ease-out), background-color 140ms var(--ib-ease-out);
}

.ib-ops-fold-btn:hover {
  border-color: var(--ib-border-strong);
  background: var(--ib-surface-raised);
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
  font-weight: 680;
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

.ib-ops-jump-group {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  gap: 2px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
}

.ib-ops-jump-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out);
}

.ib-ops-jump-btn:hover {
  background: var(--ib-surface-card);
  color: var(--ib-accent);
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
  padding: 8px 10px;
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

.ib-ops-cell.is-safe {
  background: var(--ib-status-ok-soft);
  border-color: var(--ib-status-ok-border);
}

.ib-cmd-ops-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 7px 10px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--ib-surface-subtle) 86%, var(--ib-surface-card));
}

.ib-cmd-ops-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ib-text-primary);
}

.ib-cmd-ops-acts {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ib-cmd-ops-acts .ib-pill {
  box-shadow: none;
}

@container ibstage (max-width: 1020px) {
  .ib-cmd-right {
    margin-left: 0;
  }
}

.ib-menu-wrap {
  position: relative;
  color: var(--ib-text-primary);
}

.ib-site-ops-context {
  font-size: 12px;
  color: var(--ib-text-secondary);
  font-family: var(--ib-font-mono);
}

.ib-mode-pills {
  position: relative;
  z-index: 2;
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

.ib-mode-pills svg {
  width: 18px;
  height: 18px;
  stroke: currentColor;
  stroke-linejoin: round;
  stroke-width: 1.8;
  fill: none;
}

.ib-mode-pills button {
  width: 42px;
  height: 34px;
  justify-content: center;
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  font-size: 14px;
  font-weight: 650;
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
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

/* 保持整行或两行等分，避免最后一个枪号单独换行。 */
.ib-bay-strip-bar {
  flex: 1;
  display: grid;
  min-width: 0;
  grid-template-columns: repeat(var(--bay-limit), minmax(0, 1fr));
  gap: 4px;
}

@container ibstage (max-width: 860px) {
  .ib-bay-strip-bar {
    grid-template-columns: repeat(8, minmax(0, 1fr));
  }
}

.ib-bay-expand,
.ib-log-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  color: var(--ib-accent);
  background: transparent;
  font-size: 12px;
  font-weight: 650;
  cursor: pointer;
}

.ib-log-toggle {
  margin-left: auto;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--ib-accent-border);
  background: var(--ib-accent-soft);
}

.ib-bay-expand:hover,
.ib-log-toggle:hover,
.ib-log-toggle[aria-expanded="true"] {
  background: var(--ib-accent-soft);
}

.ib-log-toggle:hover,
.ib-log-toggle[aria-expanded="true"] {
  background: var(--ib-accent);
  border-color: transparent;
  color: var(--ib-on-accent);
}

.ib-bay-expand[aria-expanded="true"] svg {
  transform: rotate(180deg);
}

.ib-bay-num-chip {
  height: 28px;
  min-width: 0;
  padding: 0;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 660;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  cursor: pointer;
}

.ib-bay-num-chip:not(.on):hover,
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

.ib-panel-box.is-bay-focused {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
}

.ib-panel-box.is-bay-focused > .ib-panel-bd {
  flex: 1;
  display: flex;
  flex-direction: column;
  padding: 16px;
}

/* 左右分明双栏容器：左为单枪实况与实拍，右为工单处置面板 */
.ib-bay-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
  min-width: 0;
}

.ib-bay-split.has-ticket {
  grid-template-columns: minmax(0, 1.32fr) minmax(308px, 0.94fr);
}

.ib-bay-detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.ib-bay-pane-live {
  container-type: inline-size;
  container-name: ibbaylive;
}

.ib-bay-split.has-ticket .ib-bay-pane-live {
  padding: 16px 18px;
  border-radius: 14px;
  background: var(--ib-surface-card);
  border: 1.5px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
}

.ib-pane-kicker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ib-border-hairline);
}

.ib-pane-kicker-lbl {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 680;
  color: var(--ib-text-secondary);
}

.ib-bay-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  align-items: start;
  min-width: 0;
}

.ib-bay-body.has-media {
  grid-template-columns: clamp(232px, 40%, 312px) minmax(0, 1fr);
}

/* 右侧工单处置面板：深边界 + 轻灰底，与左侧实况卡左右分明 */
.ib-bay-pane-ticket {
  min-width: 0;
  padding: 16px 18px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--ib-surface-subtle) 82%, var(--ib-surface-card));
  border: 1.5px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-card);
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.ib-tk-head {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--ib-border-hairline);
}

.ib-tk-head-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ib-tk-kicker {
  font-size: 12px;
  font-weight: 700;
  color: var(--ib-accent);
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--ib-accent-soft);
}

.ib-tk-code {
  font-size: 14px;
  font-weight: 760;
  color: var(--ib-text-primary);
}

.ib-tk-station {
  font-size: 13px;
  font-weight: 620;
  color: var(--ib-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-tk-chip {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 640;
  display: inline-flex;
  align-items: center;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  white-space: nowrap;
}

.ib-tk-chip.is-bay {
  margin-left: auto;
}

.ib-tk-chip.is-danger { background: var(--ib-status-danger-soft); border-color: var(--ib-status-danger-border); color: var(--ib-status-danger); }
.ib-tk-chip.is-warn { background: var(--ib-status-warn-soft); border-color: var(--ib-status-warn-border); color: var(--ib-status-warn); }
.ib-tk-chip.is-sky { background: var(--ib-status-sky-soft); border-color: color-mix(in srgb, var(--ib-status-sky) 24%, transparent); color: var(--ib-status-sky); }
.ib-tk-chip.is-ok { background: var(--ib-status-ok-soft); border-color: var(--ib-status-ok-border); color: var(--ib-status-ok); }

.ib-tk-kv {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ib-tk-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12.5px;
}

.ib-tk-kv-row dt {
  color: var(--ib-text-muted);
  flex: none;
}

.ib-tk-kv-row dd {
  margin: 0;
  color: var(--ib-text-primary);
  font-weight: 620;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  text-align: right;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-tk-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-tk-label {
  font-size: 12px;
  font-weight: 640;
  color: var(--ib-text-secondary);
}

.ib-tk-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-card);
  color: var(--ib-text-primary);
  font: 13px/1.5 var(--ib-font-sans);
  resize: vertical;
  min-height: 70px;
}

.ib-tk-textarea:focus {
  outline: none;
  border-color: var(--ib-accent);
  box-shadow: 0 0 0 3px var(--ib-accent-soft);
}

.ib-tk-acts {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-tk-act-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.ib-tk-act-row .ib-pill:disabled {
  opacity: 0.56;
  cursor: not-allowed;
  transform: none;
}

.ib-bay-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ib-bay-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
}

.ib-bay-visual {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ib-bay-ring-box {
  position: relative;
  width: 90px;
  height: 90px;
  display: grid;
  place-items: center;
}

.ib-bay-ring-svg {
  display: block;
  transform: rotate(-90deg);
}

.ib-bay-ring-track {
  fill: none;
  stroke: var(--ib-bar-track);
  stroke-width: 7.5;
}

.ib-bay-ring-arc {
  fill: none;
  stroke-width: 7.5;
  stroke-linecap: round;
  transition: stroke-dashoffset 280ms var(--ib-ease-out), stroke 200ms var(--ib-ease-out);
}

.ib-bay-ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  pointer-events: none;
}

.ib-bay-ring-val {
  font-family: var(--ib-font-display);
  font-size: 22px;
  font-weight: 760;
  line-height: 1;
  letter-spacing: -0.025em;
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-bay-ring-val em {
  font-style: normal;
  font-size: 11px;
  font-weight: 640;
  color: var(--ib-text-muted);
  margin-left: 1px;
}

.ib-bay-ring-cap {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  color: var(--ib-status-sky);
}

.ib-bay-ring-box.is-full .ib-bay-ring-cap {
  color: var(--ib-accent);
}

.ib-bay-emblem {
  width: 78px;
  height: 78px;
  border-radius: 18px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.ib-bay-emblem-lbl {
  font-size: 12px;
  font-weight: 620;
  line-height: 1;
  white-space: nowrap;
}

.ib-bay-emblem.is-charging {
  background: var(--ib-status-sky-soft);
  border-color: color-mix(in srgb, var(--ib-status-sky) 24%, transparent);
  color: var(--ib-status-sky);
}

.ib-bay-emblem.is-full {
  background: var(--ib-accent-soft);
  border-color: var(--ib-accent-border);
  color: var(--ib-accent);
}

.ib-bay-emblem.is-idle {
  background: var(--ib-status-ok-soft);
  border-color: var(--ib-status-ok-border);
  color: var(--ib-on-ok);
}

.ib-bay-emblem.is-locked,
.ib-bay-emblem.is-blocked {
  background: var(--ib-status-warn-soft);
  border-color: var(--ib-status-warn-border);
  color: var(--ib-on-warn);
}

.ib-bay-emblem.is-fault {
  background: var(--ib-status-danger-soft);
  border-color: var(--ib-status-danger-border);
  color: var(--ib-on-danger);
}

.ib-bay-emblem.is-offline {
  background: var(--ib-surface-subtle);
  border-color: var(--ib-border-hairline);
  color: var(--ib-text-muted);
}

.ib-bay-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-bay-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.ib-bay-heading strong {
  font-family: var(--ib-font-display);
  font-size: 24px;
  font-weight: 760;
  line-height: 1.1;
  letter-spacing: -0.025em;
  color: var(--ib-text-primary);
}

.ib-bay-kind-tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--ib-border-hairline) 55%, transparent);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 620;
  white-space: nowrap;
}

.ib-bay-state {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px 0 9px;
  border-radius: 7px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
}

.ib-bay-state.is-charging {
  background: var(--ib-status-sky-soft);
  border-color: color-mix(in srgb, var(--ib-status-sky) 24%, transparent);
}

.ib-bay-state.is-full {
  background: var(--ib-accent-soft);
  border-color: var(--ib-accent-border);
}

.ib-bay-state.is-idle {
  background: var(--ib-status-ok-soft);
  border-color: var(--ib-status-ok-border);
}

.ib-bay-state.is-locked,
.ib-bay-state.is-blocked {
  background: var(--ib-status-warn-soft);
  border-color: var(--ib-status-warn-border);
}

.ib-bay-state select {
  height: 24px;
  font: inherit;
  font-weight: 640;
  color: var(--ib-text-primary);
  border: none;
  background: transparent;
  cursor: pointer;
}

.ib-bay-state select:focus-visible {
  outline: 2px solid var(--ib-accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.ib-bay-state option {
  color: CanvasText;
  background: Canvas;
}

.ib-bay-origin-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
}

.ib-origin-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 560;
}

.ib-bay-origin {
  color: var(--ib-text-secondary);
  font-size: 12px;
}

.ib-origin-code {
  color: var(--ib-text-muted);
  font-size: 12px;
}

/* 移动端传来的现场备注 / 维修说明直接标注区 */
.ib-bay-remark-box {
  padding: 11px 14px;
  border-radius: 11px;
  border: 1px solid var(--ib-border-hairline);
  border-left: 3px solid var(--ib-accent);
  background: color-mix(in srgb, var(--ib-surface-subtle) 82%, var(--ib-surface-card));
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-bay-remark-box.is-danger {
  border-left-color: var(--ib-status-danger);
  background: color-mix(in srgb, var(--ib-status-danger-soft) 72%, var(--ib-surface-card));
}

.ib-bay-remark-box.is-warn {
  border-left-color: var(--ib-status-warn);
  background: color-mix(in srgb, var(--ib-status-warn-soft) 72%, var(--ib-surface-card));
}

.ib-bay-remark-box.is-sky {
  border-left-color: var(--ib-status-sky);
  background: color-mix(in srgb, var(--ib-status-sky-soft) 78%, var(--ib-surface-card));
}

.ib-remark-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ib-remark-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 680;
  color: var(--ib-text-primary);
}

.ib-bay-remark-box.is-danger .ib-remark-tag { color: var(--ib-status-danger); }
.ib-bay-remark-box.is-warn .ib-remark-tag { color: var(--ib-status-warn); }
.ib-bay-remark-box.is-sky .ib-remark-tag { color: var(--ib-status-sky); }

.ib-remark-meta {
  font-size: 12px;
  color: var(--ib-text-muted);
  font-variant-numeric: tabular-nums;
}

.ib-remark-text {
  margin: 0;
  font-size: 13.5px;
  font-weight: 520;
  line-height: 1.55;
  color: var(--ib-text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.ib-remark-repair {
  margin-top: 2px;
  padding-top: 7px;
  border-top: 1px dashed var(--ib-border-hairline);
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.48;
  color: var(--ib-text-secondary);
}

.ib-remark-repair-lbl {
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--ib-status-ok-soft);
  color: var(--ib-status-ok);
  font-size: 12px;
  font-weight: 620;
}

.ib-bay-subline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 14px;
  font-size: 12px;
  color: var(--ib-text-secondary);
  font-variant-numeric: tabular-nums;
}

.ib-bs-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.ib-bs-item svg {
  color: var(--ib-text-muted);
  flex: none;
}

.ib-bs-meter {
  display: inline-flex;
  width: 46px;
  height: 5px;
  border-radius: 999px;
  background: var(--ib-bar-track);
  overflow: hidden;
  margin-left: 2px;
}

.ib-bs-meter i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--ib-status-sky);
}

.ib-bs-item.is-note {
  color: var(--ib-text-secondary);
  font-weight: 540;
}

.ib-bs-item.is-warn {
  color: var(--ib-status-warn);
  font-weight: 580;
}

.ib-report-count {
  color: var(--ib-status-warn);
  font-weight: 650;
}

.ib-report-count.ready {
  color: var(--ib-status-ok);
}

.ib-bay-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: 100%;
  margin: 0;
  gap: 10px;
  font-variant-numeric: tabular-nums;
}

.ib-bay-metric {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 11px 12px;
  border-radius: 11px;
  border: 1px solid var(--ib-border-hairline);
  background: color-mix(in srgb, var(--ib-surface-subtle) 76%, var(--ib-surface-card));
}

.ib-bay-metric.is-active {
  background: var(--ib-status-sky-soft);
  border-color: color-mix(in srgb, var(--ib-status-sky) 24%, transparent);
}

.ib-bm-ico {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--ib-surface-card);
  color: var(--ib-text-muted);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.ib-bay-metric.is-active .ib-bm-ico {
  color: var(--ib-status-sky);
}

.ib-bm-body {
  min-width: 0;
}

.ib-bay-metrics dt {
  font-size: 12px;
  line-height: 1.25;
  color: var(--ib-text-muted);
}

.ib-bay-metrics dd {
  margin: 2px 0 0;
  font-size: 15.5px;
  font-weight: 680;
  line-height: 1.25;
  color: var(--ib-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-bm-sub {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  font-weight: 500;
  color: var(--ib-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-issue-alert {
  margin-top: 10px;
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

.ib-plan-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.ib-bay-action-groups {
  width: 100%;
  margin-top: auto;
  padding-top: 12px;
  border-top: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.ib-bay-action-groups .ib-plan-acts {
  justify-content: flex-start;
}

.ib-bay-action-groups:empty {
  display: none;
}

.ib-bay-action-groups .ib-bay-btn {
  height: 33px;
  padding: 0 13px;
  gap: 5px;
  border-radius: 8px;
}

.ib-bay-action-groups .ib-bay-btn:not(.primary) {
  box-shadow: none;
}

.ib-bay-action-groups .is-danger-btn {
  border-color: var(--ib-status-danger-border);
}

.ib-bay-action-groups .is-danger-btn:hover {
  border-color: var(--ib-status-danger);
  background: color-mix(in srgb, var(--ib-status-danger) 18%, var(--ib-surface-card));
}

.ib-btn-ico {
  flex: none;
}

@container ibstage (max-width: 720px) {
  .ib-bay-split.has-ticket {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container ibbaylive (max-width: 560px) {
  .ib-bay-body.has-media {
    grid-template-columns: minmax(0, 1fr);
  }

  .ib-shot-gallery {
    max-width: 100%;
  }

  .ib-shot-stage {
    aspect-ratio: 16 / 10;
    min-height: 184px;
  }

  .ib-bay-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .ib-bay-ring-arc,
  .ib-shot-stage img {
    transition: none;
  }
}

.ib-shot-gallery {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.ib-shot-stage {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  min-height: 204px;
  padding: 0;
  border: 1px solid var(--ib-border-hairline);
  border-radius: 14px;
  overflow: hidden;
  background: var(--ib-surface-subtle);
  box-shadow: var(--ib-shadow-card);
  cursor: zoom-in;
}

.ib-shot-stage:disabled {
  cursor: default;
}

.ib-shot-stage img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 220ms var(--ib-ease-out);
}

.ib-shot-stage:not(:disabled):hover img {
  transform: scale(1.025);
}

.ib-shot-broken {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-size: 13px;
  color: var(--ib-text-muted);
}

.ib-shot-overlay {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  padding: 20px 10px 8px;
  background: linear-gradient(transparent, rgba(15, 23, 42, 0.72));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  pointer-events: none;
}

.ib-shot-cap {
  font-size: 12px;
  font-weight: 560;
  color: #ffffff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-shot-zoom {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  background: rgba(15, 23, 42, 0.56);
  border: 1px solid rgba(255, 255, 255, 0.24);
  color: #ffffff;
  font-size: 12px;
  font-weight: 560;
  backdrop-filter: blur(6px);
}

.ib-shot-thumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
  scrollbar-width: thin;
}

.ib-shot-mini {
  flex: none;
  width: 56px;
  height: 42px;
  padding: 0;
  border-radius: 7px;
  border: 1.5px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-muted);
  font-size: 12px;
  overflow: hidden;
  cursor: pointer;
}

.ib-shot-mini.on {
  border-color: var(--ib-accent);
  box-shadow: 0 0 0 2px var(--ib-accent-soft);
}

.ib-shot-mini img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ib-receipt-list {
  margin-top: 12px;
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
  height: clamp(460px, 59vh, 760px);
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

.ib-retrofit-btn.is-recommended {
  border-color: rgba(217, 119, 6, 0.45);
  color: #b45309;
  background: rgba(245, 158, 11, 0.1);
}

.ib-retrofit-btn.is-active {
  border-color: rgba(22, 163, 74, 0.42);
  color: #15803d;
  background: rgba(22, 163, 74, 0.1);
}
</style>
