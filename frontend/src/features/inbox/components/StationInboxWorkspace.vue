<script setup>
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import '../styles/inboxDesignTokens.css'
import {
  INBOX_BRIDGE_MODULE,
  INBOX_FIELD_CHANNELS,
  INBOX_RAIL_MODULES,
  INBOX_ROLES,
  INBOX_STAGE_FILTERS,
  isAbnormalStation,
  resolveBayNoInBays,
  shortStationName,
} from '../models/stationInboxModel.js'
import { useDesignSystemTokens } from '../composables/useDesignSystemTokens.js'
import DsTokenDrawer from './DsTokenDrawer.vue'
import InboxKpiStrip from './InboxKpiStrip.vue'
import InboxStationMatrix from './InboxStationMatrix.vue'
import InboxRightSummaryCard from './InboxRightSummaryCard.vue'
import InboxMobileFeedTable from './InboxMobileFeedTable.vue'
import InboxOverviewGallery from './InboxOverviewGallery.vue'
import InboxStationDetail from './InboxStationDetail.vue'
import InboxTriageView from './InboxTriageView.vue'
import InboxTasksView from './InboxTasksView.vue'
import InboxOpsViews from './InboxOpsViews.vue'
import StationInboxModals from './StationInboxModals.vue'

const StationQrExportModal = defineAsyncComponent(() => import('./StationQrExportModal.vue'))

// ChargeLink 站点运维协同台主工作台（Design System 三段式主舞台 + 左侧双层导航）：
// - 左侧 60px 一级模块图标轨 + 232px 常驻可折叠二级菜单栏（快捷键 `[`）
// - 中央 52px 顶栏 + 六模块主舞台；站点总览态为「顶部 KPI → 中左 7:5 矩阵与汇总 → 底部全宽移动端回传表」
// - 内置 DsTokenDrawer 实时调优面板（挂在 .inbox-v13-shell 内不 Teleport，快捷键 `]`，Esc 优先退出）
// - 2D/3D 空间舞台完全复用真实高德地图与魏都 3D 城市建筑建模，并支持沉浸式全屏

let hasInitializedOverviewDefaults = false

const props = defineProps({
  inboxState: {
    type: Object,
    required: true,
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
  activeDispatch: {
    type: Object,
    default: null,
  },
  openFaultReports: {
    type: Array,
    default: () => [],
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
  sseConnected: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'toggle-theme',
  'select-app-tab',
  'jump-to-siting',
])

const searchInputRef = ref(null)
const kpiStripRef = ref(null)
const mainScrollRef = ref(null)
const subBodyRef = ref(null)
const feedSectionRef = ref(null)
const midSectionRef = ref(null)

// Design System 动态 Token 引擎与工作台三段式交互态
const dsTokens = useDesignSystemTokens()
const dsDrawerOpen = ref(false)
const dsModules = computed(() => dsTokens.settings.value.modules)
const hiddenKpiCards = ref([])
const kpiScope = ref('network') // 'network' | 'station'
const drilledStationId = ref('')
const drilledBayNo = ref('')
const bayMatrixMetricMode = ref('kw') // 'kw' | 'soc'
const matrixSelectedStationId = ref('')
const feedProgressMode = ref('stage') // 'stage' | 'impact' | 'urgency'
const collabStaff = inject('collabStaff', null)

// 滚动容器底部 24px 渐隐遮罩状态（内容滚到底或未溢出时自动消失）
const fadeMainStage = ref(false)
const fadeSubBody = ref(false)
let scrollFadeObserver = null
let scrollFadeMutationObserver = null
let fadeSyncRaf = null

function updateScrollFade(el, targetRef) {
  if (!el) {
    targetRef.value = false
    return
  }
  targetRef.value = (el.scrollHeight - el.scrollTop - el.clientHeight) > 6
}

function syncAllScrollFades() {
  updateScrollFade(mainScrollRef.value, fadeMainStage)
  updateScrollFade(subBodyRef.value, fadeSubBody)
}

function handleMainStageScroll() {
  updateScrollFade(mainScrollRef.value, fadeMainStage)
}

function handleSubBodyScroll() {
  updateScrollFade(subBodyRef.value, fadeSubBody)
}

function scheduleSyncScrollFades() {
  if (fadeSyncRaf !== null) return
  fadeSyncRaf = window.requestAnimationFrame(() => {
    fadeSyncRaf = null
    syncAllScrollFades()
  })
}

const activeNavModuleMeta = computed(() => {
  const modId = st.value.navModule.value
  if (modId === 'bridge') return INBOX_BRIDGE_MODULE
  if (modId === 'triage') return { ...INBOX_RAIL_MODULES[1], title: '回传处理单' }
  return INBOX_RAIL_MODULES.find(m => m.id === modId) || INBOX_RAIL_MODULES[0]
})

const REVIEW_RANGE_OPTIONS = [
  { id: 'shift', label: '当前班次' },
  { id: '24h', label: '近 24 小时' },
  { id: 'week', label: '本周累计' },
]

// 重点站点按异常类型分组抽屉展开态（全部默认折叠，点击按需展开）
const watchGroupOpen = ref({
  fault: false,
  issue: false,
  blocked: false,
})

const pendingTriageRecords = ref(new Set())

function openMoveReminder(record) {
  const snap = st.value.snapshotsById.value[record.stationId]
  const bay = snap?.bays.find(item => item.no === record.bayNo)
  if (!bay) return st.value.showToast('请先核对占位枪号')
  st.value.openNotifyConfirmModal(snap.station, bay, {
    key: 'pushMoveOwner', actionLabel: '提醒挪车', linkedRec: record,
  })
}

async function updateTriageStatus(payload) {
  const id = payload.record.id
  if (pendingTriageRecords.value.has(id)) return
  pendingTriageRecords.value.add(id)
  try {
    await st.value.handleTriageStatusUpdate(payload)
  } finally {
    pendingTriageRecords.value.delete(id)
  }
}

function toggleWatchGroup(groupKey) {
  watchGroupOpen.value = {
    ...watchGroupOpen.value,
    [groupKey]: !watchGroupOpen.value[groupKey],
  }
}

const st = computed(() => props.inboxState)

// 有效在线状态：未模拟断连时优先按真实 SSE 与同步态呈现（离线模拟时明确显示断连快照）
const effectiveSseOnline = computed(() => !st.value.sseSimOffline.value)

const curModule = computed(() => {
  if (st.value.navModule.value === 'bridge') return INBOX_BRIDGE_MODULE
  return INBOX_RAIL_MODULES.find(m => m.id === st.value.navModule.value) || INBOX_RAIL_MODULES[0]
})

const currentFieldMeta = computed(() => (
  INBOX_FIELD_CHANNELS.find(n => n.id === st.value.activeChannel.value) || INBOX_FIELD_CHANNELS[0]
))

const currentStageMeta = computed(() => (
  INBOX_STAGE_FILTERS.find(s => s.id === st.value.stageFilter.value) || null
))

const isMapFs = computed(() => st.value.mapFullscreen.value && st.value.isInMapView.value)

const topIssueBrief = computed(() => {
  const top = st.value.overviewSummary.value.topIssue
  if (!top) return ''
  if (top.stationId) {
    const shortName = shortStationName(top.stationName)
    const compact = shortName.length > 8 ? `${shortName.slice(0, 8)}…` : shortName
    return `${compact}${top.bayNo ? ` ${top.bayNo}枪` : ''}`
  }
  return `地块 ${top.plot || ''}`
})

const TRIAGE_KIND_LIST = [
  { id: 'all', label: '全部处理单', dot: 'accent' },
  { id: 'repair', label: '情况修复', dot: 'violet' },
  { id: 'survey', label: '勘察回传', dot: 'sky' },
  { id: 'aftersales', label: '其他售后', dot: 'warn' },
  { id: 'resolved', label: '已解决', dot: 'ok' },
]

const PLOT_FILTER_LIST = [
  { id: 'all', label: '全部地块', dot: 'accent' },
  { id: 'drift_out', label: '围栏外', dot: 'danger' },
  { id: 'in_fence', label: '待采纳', dot: 'warn' },
  { id: 'adopted', label: '已入库', dot: 'ok' },
]

function railBadgeCount(modId) {
  const sum = st.value.overviewSummary.value
  if (modId === 'stations') return sum.alertStations
  if (modId === 'triage') return st.value.triageKindCounts.value.open ?? sum.activeIssueCount
  if (modId === 'tasks') return sum.openTasksCount
  if (modId === 'plots') return sum.driftPlots
  return 0
}

function quickStationBadge(snap) {
  if (snap.fullStationSealed) return { text: '全站封停', cls: 'sealed', dot: 'danger', group: 'fault' }
  if (snap.fault > 0) return { text: `${snap.fault}故障`, cls: 'hot', dot: 'danger', group: 'fault' }
  if (snap.unverifiedFaults > 0) return { text: `${snap.unverifiedFaults}待核实`, cls: 'warn', dot: 'warn', group: 'fault' }
  if (snap.uploadIssues > 0) return { text: `${snap.uploadIssues}纠错`, cls: 'issue', dot: 'violet', group: 'issue' }
  if (snap.blocked > 0) return { text: `${snap.blocked}占位`, cls: 'warn', dot: 'warn', group: 'blocked' }
  if (snap.queue > 0) return { text: `排${snap.queue}车`, cls: 'warn', dot: 'warn', group: 'blocked' }
  if (snap.stationClosed) return { text: '暂停', cls: 'muted', dot: '', group: 'ok' }
  return { text: `闲${snap.idle}`, cls: 'ok', dot: 'ok', group: 'ok' }
}

// 将左侧「重点站点」按异常类型拆分为 3 个视觉区隔明确的抽屉分组
const watchStationGroups = computed(() => {
  const list = st.value.watchStationSnapshots.value || []
  const buckets = { fault: [], issue: [], blocked: [] }
  for (const snap of list) {
    const grp = quickStationBadge(snap).group
    if (grp === 'fault') buckets.fault.push(snap)
    else if (grp === 'issue') buckets.issue.push(snap)
    else if (grp === 'blocked') buckets.blocked.push(snap)
  }
  return [
    { key: 'fault', label: '封停与故障', tone: 'is-fault', items: buckets.fault },
    { key: 'issue', label: '回传待纠错', tone: 'is-issue', items: buckets.issue },
    { key: 'blocked', label: '占位与排队', tone: 'is-blocked', items: buckets.blocked },
  ].filter(g => g.items.length > 0)
})

// 站网总览态：聚合真实充/满/占枪数与平均负载供顶部 KPI 卡与中右汇总卡共享（严守 null !== 0）
const isOverviewStage = computed(() => (
  !isMapFs.value && st.value.activeView.value === 'main' && !st.value.currentSnapshot.value
))

const isOverviewSpatialMode = computed(() => (
  !drilledStationId.value && (st.value.gridMode.value === 'map' || st.value.gridMode.value === '3d')
))

const isMidSingleCol = computed(() => (
  !dsModules.value.matrix || !dsModules.value.summary
))

// 合并单行顶栏：仅总览态（非全屏地图、非单站详情）隐藏多余的 52px .ib-topbar
const isMergedHeader = computed(() => (
  !isMapFs.value && st.value.activeView.value === 'main' && !st.value.currentStation.value
))

const mergedCrumbLabel = computed(() => {
  const drilled = drilledStationSnapshot.value
  if (drilled) {
    const name = drilled.station?.name || '充电站枪位矩阵'
    return `${name}${drilledBayNo.value ? ` · ${drilledBayNo.value} 枪` : ''}`
  }
  return currentFieldMeta.value.name === '异常站点' ? '问题站总览' : currentFieldMeta.value.name
})

// 切换卡片 / 列表 / 2D / 3D 时保持同一套固定分栏与高度边界，避免画面跳动和重排
const isFixedStageLayout = computed(() => (
  !isMapFs.value && !isMidSingleCol.value
))

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

const kpiOverviewSummary = computed(() => {
  const base = st.value.overviewSummary.value || {}
  const snaps = st.value.allSnapshots.value || []
  if (snaps.length === 0) {
    return {
      ...base,
      totalCharging: null,
      totalFull: null,
      totalBlocked: null,
      loadPct: null,
    }
  }
  let totalCharging = 0
  let chargingSamples = 0
  let totalFull = 0
  let fullSamples = 0
  let totalBlocked = 0
  let blockedSamples = 0
  let loadSum = 0
  let loadCount = 0
  for (const snap of snaps) {
    const charging = toFiniteNumberOrNull(snap?.charging)
    if (charging !== null) {
      totalCharging += charging
      chargingSamples += 1
    }
    const full = toFiniteNumberOrNull(snap?.full)
    if (full !== null) {
      totalFull += full
      fullSamples += 1
    }
    const blocked = toFiniteNumberOrNull(snap?.blocked)
    if (blocked !== null) {
      totalBlocked += blocked
      blockedSamples += 1
    }
    const load = toFiniteNumberOrNull(snap?.loadPct)
    if (load !== null) {
      loadSum += load
      loadCount += 1
    }
  }
  return {
    ...base,
    totalCharging: chargingSamples > 0 ? totalCharging : null,
    totalFull: fullSamples > 0 ? totalFull : null,
    totalBlocked: blockedSamples > 0 ? totalBlocked : null,
    loadPct: loadCount > 0 ? Math.round(loadSum / loadCount) : null,
  }
})

const kpiMobileCounts = computed(() => {
  const openList = (st.value.allRecords.value || []).filter(r => r && r.status !== 'closed')
  let unread = 0
  let alertCount = 0
  for (const rec of openList) {
    if (rec.unread) unread += 1
    if (rec.uploadIssue || rec.prio === 'high') alertCount += 1
  }
  return {
    open: openList.length,
    unread,
    issue: alertCount,
  }
})

const kpiSyncLabel = computed(() => {
  if (!effectiveSseOnline.value) return `离线快照 ${st.value.lastSyncAt.value}`
  return props.sseConnected
    ? `SSE 同步 ${st.value.lastSyncAt.value}`
    : `轮询同步 ${st.value.lastSyncAt.value}`
})

const activeRoleLabel = computed(() => {
  const roleKey = st.value.mobileRailRole.value
  if (!roleKey || roleKey === 'all') return '全部角色'
  return INBOX_ROLES[roleKey]?.name || roleKey
})

const drilledStationSnapshot = computed(() => (
  drilledStationId.value ? (st.value.snapshotsById.value[drilledStationId.value] || null) : null
))

const qrExportOpen = ref(false)
const qrSnapshot = computed(() => {
  if (isMapFs.value || st.value.activeView.value !== 'main') return null
  return st.value.currentSnapshot.value ?? drilledStationSnapshot.value
})
watch(() => qrSnapshot.value?.station.id, () => {
  qrExportOpen.value = false
})

const drilledBayObject = computed(() => {
  const snap = drilledStationSnapshot.value
  if (!snap || !Array.isArray(snap.bays) || snap.bays.length === 0) return null
  if (!drilledBayNo.value) return null
  return snap.bays.find(b => b.no === drilledBayNo.value) || null
})

// 顶部 KPI「当前选中站」解析：优先已进站 / 已点选站 / 地图焦点站，未选时自动展示首座问题站
const kpiTargetStationMeta = computed(() => {
  const byId = st.value.snapshotsById.value || {}
  const explicitId = drilledStationId.value || matrixSelectedStationId.value || st.value.mapOverviewStationId.value || ''
  if (explicitId && byId[explicitId]) {
    return { snapshot: byId[explicitId], explicit: true }
  }
  const all = st.value.allSnapshots.value || []
  const firstProblem = all.find(isAbnormalStation) || all[0] || null
  return { snapshot: firstProblem, explicit: false }
})

const kpiSelectedStationStats = computed(() => {
  const snap = kpiTargetStationMeta.value.snapshot
  if (!snap?.station?.id) return {}
  const sid = snap.station.id
  const openRecs = (st.value.allRecords.value || []).filter(r => r && r.status !== 'closed' && r.stationId === sid)
  let unreadRecords = 0
  let alertRecords = 0
  for (const r of openRecs) {
    if (r.unread) unreadRecords += 1
    if (r.uploadIssue || r.prio === 'high') alertRecords += 1
  }
  const stTasks = (st.value.allTasks.value || []).filter(t => t && t.stationId === sid && t.status !== '已完成')
  const waitAssignTasks = stTasks.filter(t => t.status === '待接单').length
  const processingTasks = Math.max(0, stTasks.length - waitAssignTasks)
  const impact = st.value.operationalImpact.value?.stationImpactsById?.[sid] || null
  return {
    openRecords: openRecs.length,
    unreadRecords,
    alertRecords,
    waitAssignTasks,
    processingTasks,
    coverageLossPct: impact?.coverageLossPct ?? null,
  }
})

// 中右「移动端事件处置面板」当前选中的事件（与底部回传表强联动，默认自动选中第一条未闭环事件）
const activeTriageRecord = computed(() => {
  const openList = st.value.mobileRailRecords.value || []
  if (st.value.selectedRecId.value) {
    const matched = openList.find(r => r.id === st.value.selectedRecId.value)
      || (st.value.allRecords.value || []).find(r => r.id === st.value.selectedRecId.value)
    if (matched) return matched
  }
  return openList[0] || null
})

const activeTriageStationSnapshot = computed(() => {
  if (drilledStationSnapshot.value) return drilledStationSnapshot.value
  const sid = activeTriageRecord.value?.stationId
  return sid ? (st.value.snapshotsById.value[sid] || null) : null
})

const feedStationMap = computed(() => {
  const map = Object.create(null)
  const snaps = st.value.snapshotsById.value || {}
  const impacts = st.value.operationalImpact.value?.stationImpactsById || {}
  for (const [id, snap] of Object.entries(snaps)) {
    const impact = impacts[id] || null
    map[id] = impact
      ? { ...snap, sealedRatio: impact.sealedRatio, coverageLossPct: impact.coverageLossPct }
      : snap
  }
  const focusedId = drilledStationId.value || matrixSelectedStationId.value || st.value.selectedStationId.value || ''
  if (focusedId) map.selectedStationId = focusedId
  return map
})

const feedStaffMap = computed(() => {
  const map = Object.create(null)
  const list = Array.isArray(collabStaff?.staffList) ? collabStaff.staffList : []
  for (const person of list) {
    if (!person?.staff_id) continue
    map[String(person.staff_id)] = person
  }
  return map
})

const feedArrivingIds = computed(() => Array.from(st.value.recordArrivals.value.keys()))

function openCustomizerFromKpi() {
  dsDrawerOpen.value = true
}

function restoreAllKpiCards() {
  if (hiddenKpiCards.value.length === 0) return
  hiddenKpiCards.value = []
  st.value.showToast('已恢复全部 KPI 卡片')
}

function handleRunSimFromOverview(actKey) {
  st.value.runSimulation(actKey || 'pack', { stayInOverview: true })
}

function handleDemoStep(stepNum) {
  if (stepNum === 1) {
    drilledStationId.value = ''
    drilledBayNo.value = ''
    st.value.runDemoStep1FaultSeal({ stayInOverview: true })
    return
  }
  if (stepNum === 2) {
    st.value.runDemoStep2InspectService()
    emit('select-app-tab', 'monitoring')
    return
  }
  if (stepNum === 3) {
    st.value.runDemoStep3ReceiptRestore()
  }
}

function handleClearSim() {
  st.value.clearDemoSimulation()
  // 一键清零复原：退出演练驱动的进站矩阵与点选站，回到真实站网的问题站总览。
  drilledStationId.value = ''
  drilledBayNo.value = ''
  matrixSelectedStationId.value = ''
}

function toggleKpiCard(cardKey) {
  if (!cardKey) return
  if (hiddenKpiCards.value.includes(cardKey)) {
    hiddenKpiCards.value = hiddenKpiCards.value.filter(k => k !== cardKey)
  } else {
    hiddenKpiCards.value = [...hiddenKpiCards.value, cardKey]
  }
}

function handleKpiClick(cardKey) {
  if (cardKey === 'stations') {
    drilledStationId.value = ''
    drilledBayNo.value = ''
    const nextChannel = st.value.activeChannel.value === 'abnormal' ? 'all' : 'abnormal'
    st.value.activeChannel.value = nextChannel
    st.value.stageFilter.value = 'all'
    st.value.showToast(nextChannel === 'abnormal' ? '已筛选问题站点' : '已显示全部站点')
    return
  }
  if (cardKey === 'charging') {
    const targetSnap = kpiTargetStationMeta.value.snapshot
    if (targetSnap?.station?.id) {
      enterStationBayMatrix({ stationId: targetSnap.station.id })
    }
    return
  }
  if (cardKey === 'mobile') {
    if (!dsModules.value.feed) dsTokens.setModule('feed', true)
    nextTick(() => {
      feedSectionRef.value?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    })
    return
  }
  if (cardKey === 'dispatch') {
    st.value.selectNavModule('tasks', false)
  }
}

// 点击任意站点进入中左「站内 7 列枪位矩阵层」（保留顶部 KPI、中右事件处置面板与底部回传表）
function enterStationBayMatrix({ stationId, bayNo = null, mode = 'bays' } = {}) {
  if (!stationId) return
  const snap = st.value.snapshotsById.value[stationId]
  if (!snap) {
    st.value.showToast('该站点暂不可用')
    return
  }
  if (mode === 'map' || mode === '3d') {
    openStationSpatial(stationId, mode)
    return
  }
  st.value.mapFullscreen.value = false
  st.value.activeView.value = 'main'
  st.value.navModule.value = 'stations'
  st.value.selectedStationId.value = ''
  drilledStationId.value = stationId
  matrixSelectedStationId.value = stationId
  st.value.mapOverviewStationId.value = stationId

  const resolvedBay = bayNo
    || snap.errorBays?.[0]?.no
    || snap.bays?.find(b => b.rec)?.no
    || snap.bays?.[0]?.no
    || ''
  drilledBayNo.value = resolvedBay

  // 若该枪或该站有未闭环回传事件，同步联动至中右事件处置面板
  const bayRec = resolvedBay
    ? (st.value.mobileRailRecords.value || []).find(r => r.stationId === stationId && r.bayNo === resolvedBay)
    : null
  const stRec = bayRec || (st.value.mobileRailRecords.value || []).find(r => r.stationId === stationId)
  if (stRec?.id) {
    st.value.selectedRecId.value = stRec.id
  }
  if (mainScrollRef.value) mainScrollRef.value.scrollTop = 0
}

function exitStationBayMatrix() {
  drilledStationId.value = ''
  drilledBayNo.value = ''
}

function openStationSpatial(stationId, mode = 'map') {
  drilledStationId.value = ''
  drilledBayNo.value = ''
  st.value.activeView.value = 'main'
  st.value.selectedStationId.value = ''
  if (stationId) {
    matrixSelectedStationId.value = stationId
    st.value.mapOverviewStationId.value = stationId
  }
  st.value.gridMode.value = mode === '3d' ? '3d' : 'map'
}

function handleSelectBayInMatrix(bayNo) {
  drilledBayNo.value = bayNo
  const sid = drilledStationId.value
  if (!sid || !bayNo) return
  const openList = st.value.mobileRailRecords.value || []
  const matched = openList.find(r => r.stationId === sid && r.bayNo === bayNo)
    || openList.find(r => r.stationId === sid)
  if (matched?.id) {
    st.value.selectedRecId.value = matched.id
  }
}

// 来信同步总览：确保所属站点已分页可见，并把其卡片滚入中左可视区
function ensureStationPaged(stationId) {
  const isPaged = () => (st.value.pagedSnapshots.value || []).some(s => s.station?.id === stationId)
  if (isPaged()) return true
  const total = st.value.visibleSnapshots.value.length
  for (let guard = 0; guard < 20; guard += 1) {
    const before = st.value.pagedSnapshots.value.length
    if (before >= total) break
    st.value.loadMoreList()
    if (st.value.pagedSnapshots.value.length === before) break
    if (isPaged()) return true
  }
  return isPaged()
}

function scrollStationCardIntoView(stationId) {
  nextTick(() => {
    const root = mainScrollRef.value
    if (!root || isMapFs.value) return
    const cards = root.querySelectorAll('.ib-scard[data-station-id], .ib-list-row[data-station-id], .ds-split-row[data-station-id]')
    for (const el of cards) {
      if (el.getAttribute('data-station-id') === stationId) {
        el.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
        break
      }
    }
  })
}

function syncStationFromFeedRecord(rec, { allowSwitch = true } = {}) {
  if (!rec?.stationId) return
  const stationId = rec.stationId
  matrixSelectedStationId.value = stationId
  st.value.mapOverviewStationId.value = stationId

  // 已钻取到另一站的枪位矩阵：平滑切到该回传所属站并同步选中其枪位
  if (allowSwitch && drilledStationId.value && drilledStationId.value !== stationId) {
    if (st.value.snapshotsById.value[stationId]) {
      enterStationBayMatrix({ stationId, bayNo: rec.bayNo || null })
      st.value.selectedRecId.value = rec.id
      return
    }
  }
  if (drilledStationId.value === stationId && rec.bayNo) {
    drilledBayNo.value = rec.bayNo
  }

  if (!isOverviewStage.value) return
  if (!dsModules.value.matrix) dsTokens.setModule('matrix', true)
  if (drilledStationId.value || isOverviewSpatialMode.value) return
  if (ensureStationPaged(stationId)) scrollStationCardIntoView(stationId)
}

function handleSelectFeedRecord(recId) {
  if (!recId) return
  st.value.selectedRecId.value = recId
  const rec = (st.value.allRecords.value || []).find(r => r.id === recId)
  if (!rec) return
  syncStationFromFeedRecord(rec)
  if (!dsModules.value.summary) dsTokens.setModule('summary', true)
}

function handleLocateEventOnMap(record) {
  if (!record) return
  drilledStationId.value = ''
  drilledBayNo.value = ''
  st.value.activeView.value = 'main'
  st.value.selectedStationId.value = ''
  st.value.gridMode.value = 'map'
  if (record.stationId) {
    matrixSelectedStationId.value = record.stationId
    st.value.mapOverviewStationId.value = record.stationId
  }
  const snap = record.stationId ? st.value.snapshotsById.value[record.stationId] : null
  const lng = Number(record.raw?.backend?.lng ?? record.lng ?? snap?.station?.lng)
  const lat = Number(record.raw?.backend?.lat ?? record.lat ?? snap?.station?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) {
    st.value.mapPendingFlyTo.value = { lng, lat, zoom: 16.4, seq: Date.now() }
  }
  st.value.showToast(`已定位现场：${record.stationName || record.id}`)
}

function handleDispatchFromFeed(record, note = '') {
  if (!record) return
  if (record.role === 'survey') {
    st.value.openRecordContext(record.id)
    st.value.showToast('勘察类回传请在候选地块核验或 3D 选址处置')
    return
  }
  const snap = record.stationId ? st.value.snapshotsById.value[record.stationId] : null
  const bay = snap?.bays?.find(b => b.no === record.bayNo)
    || snap?.bays?.[0]
    || { no: record.bayNo || '01', bayCode: record.bayRaw || 'DC-01' }
  const station = snap?.station || { id: record.stationId || '', name: record.stationName || '充电站' }
  st.value.openDispatchConfirmModal(station, bay, {
    role: 'ops',
    actionLabel: record.raw?.backend?.category === 'occupied' || record.flags?.includes('油车占位') ? '派清场单' : '派单维修',
    taskTitle: record.title || '现场检修',
    sourceId: record.id,
    defaultNote: String(note || '').trim(),
    linkedRec: record,
  })
}

function escapeCsvCell(value) {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ')
  const safe = /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function handleExportFeed(format = 'json') {
  const list = st.value.mobileRailRecords.value || []
  if (list.length === 0) {
    st.value.showToast('当前没有可导出的移动端回传记录')
    return
  }
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')
  let blob
  let filename
  if (format === 'csv') {
    const header = ['单号', '角色', '上报人', '站点', '枪位', '报错情况', '状态', '时间']
    const lines = [header.join(',')]
    for (const r of list) {
      lines.push([
        r.id,
        INBOX_ROLES[r.role]?.name || r.role || '',
        r.origin?.who || '',
        r.stationName || r.plot || '',
        r.bayNo || r.bayRaw || '',
        r.title || '',
        r.raw?.backend?.dispatch_stage || r.status || '',
        r.raw?.backend?.created_at || r.recvAt || '',
      ].map(escapeCsvCell).join(','))
    }
    blob = new Blob([`\ufeff${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' })
    filename = `chargelink-mobile-feed-${stamp}.csv`
  } else {
    blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json;charset=utf-8' })
    filename = `chargelink-mobile-feed-${stamp}.json`
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  st.value.showToast(`已导出 ${list.length} 条移动端回传（${String(format).toUpperCase()}）`)
}

function openStationAndScrollTop({ stationId, mode = 'bays', focusBay = false, bayNo = null }) {
  if (mode !== '3d') st.value.mapFullscreen.value = false
  st.value.openStation(stationId, { mode, focusBay, bayNo })
  if (mainScrollRef.value) mainScrollRef.value.scrollTop = 0
}

function openTaskStation({ stationId, bay }) {
  const snap = st.value.snapshotsById.value[stationId]
  if (!snap) return st.value.showToast('该站点暂不可用')
  const bayNo = resolveBayNoInBays(snap.bays, bay, { exactOnly: true })
  openStationAndScrollTop({ stationId, bayNo, focusBay: Boolean(bayNo) })
  if (bay && bay !== '全站' && bay !== '现场' && !bayNo) {
    st.value.showToast(`未匹配到枪位 ${bay}，已打开站点`)
  }
}

function handleSelectStationInMap(stationId, isOverview) {
  if (st.value.mapFullscreen.value) {
    st.value.switchStationInFullscreenMap(stationId, isOverview)
    return
  }
  if (isOverview) {
    st.value.mapOverviewStationId.value = stationId
    return
  }
  st.value.openStation(stationId, { mode: st.value.detailMode.value, focusBay: false })
}

function handleOpenSurvey(surveyId) {
  const matched = st.value.allRecords.value.find(r => r.id === surveyId || r.plot === surveyId)
  if (matched) {
    st.value.quickFixRecId.value = matched.id
  } else {
    st.value.showToast(`候选地块 ${surveyId} · 暂无异常上报`)
  }
}

function handleRailHome() {
  drilledStationId.value = ''
  drilledBayNo.value = ''
  st.value.goOverview({ channel: 'all', stage: 'all', mode: 'split' })
}

function pickSubpanelModuleAction(modId, callback) {
  st.value.selectNavModule(modId, false)
  callback?.()
}

function selectReviewRangeFromNav(rangeId) {
  st.value.selectNavModule('review', false)
  st.value.reviewRange.value = rangeId
  const label = REVIEW_RANGE_OPTIONS.find(opt => opt.id === rangeId)?.label || rangeId
  st.value.showToast(`复盘统计范围已切至：${label}`)
}

function handleHookAction(actKey) {
  drilledStationId.value = ''
  drilledBayNo.value = ''
  const nextMode = isOverviewSpatialMode.value ? 'split' : st.value.gridMode.value
  if (actKey === 'fault') {
    st.value.goOverview({ channel: 'fault', stage: 'all', mode: nextMode })
  } else if (actKey === 'unverified') {
    st.value.goOverview({ channel: 'abnormal', stage: 'all', mode: nextMode })
  } else if (actKey === 'top-issue') {
    const top = st.value.overviewSummary.value.topIssue
    if (top) handleSelectFeedRecord(top.id)
    else st.value.selectNavModule('triage', false)
  } else if (actKey === 'tasks') {
    st.value.selectNavModule('tasks', false)
  }
}

function handleKeydown(event) {
  if (qrExportOpen.value) {
    if (event.key === 'Escape') qrExportOpen.value = false
    return
  }
  if (event.key === 'Escape') {
    if (dsDrawerOpen.value) {
      dsDrawerOpen.value = false
      return
    }
    if (st.value.isAnyModalOpen.value) {
      st.value.closeAllModals()
      return
    }
    if (st.value.mapFullscreen.value) {
      st.value.toggleMapFullscreen(false)
      return
    }
    if (event.target?.tagName === 'INPUT') {
      event.target.blur()
      return
    }
    if (drilledStationId.value) {
      exitStationBayMatrix()
      return
    }
    if (st.value.selectedStationId.value && st.value.bayFocused.value) {
      st.value.exitBayFocus()
      return
    }
    if (st.value.selectedStationId.value || st.value.activeView.value !== 'main') {
      st.value.goOverview()
    }
    return
  }

  const tag = event.target?.tagName
  if (
    dsDrawerOpen.value
    || st.value.isAnyModalOpen.value
    || tag === 'INPUT'
    || tag === 'SELECT'
    || tag === 'TEXTAREA'
    || event.metaKey
    || event.ctrlKey
    || event.altKey
  ) {
    return
  }
  if (event.key === '/') {
    event.preventDefault()
    if (isMergedHeader.value) kpiStripRef.value?.focusSearch?.()
    else searchInputRef.value?.focus()
  } else if (event.key === '[') {
    event.preventDefault()
    st.value.toggleNavPanel()
  } else if (event.key === ']') {
    event.preventDefault()
    dsDrawerOpen.value = !dsDrawerOpen.value
  }
}

function handleWorkspaceResize() {
  syncAllScrollFades()
}

// ==================== 三段式面板尺寸拖拽（中左右占比 / 中段高度 / 底表高度） ====================
const DS_DEFAULT_LAYOUT = { midHeight: 500, splitPct: 58, feedHeight: 300 }
const layoutDragKind = ref('')
let layoutDrag = null

function beginLayoutDrag(event, kind) {
  if (event.button !== undefined && event.button !== 0) return
  if (layoutDrag) endLayoutDrag()
  event.preventDefault()
  layoutDrag = {
    kind,
    startX: event.clientX,
    startY: event.clientY,
    layout: { ...dsTokens.settings.value.layout },
    midWidth: midSectionRef.value?.getBoundingClientRect?.().width || 0,
  }
  layoutDragKind.value = kind
  // 拖拽期间禁止选中文本，避免指针划过卡片/表格时误选
  document.body.style.userSelect = 'none'
  document.body.style.cursor = kind === 'split' ? 'col-resize' : 'row-resize'
  window.addEventListener('pointermove', handleLayoutDrag)
  window.addEventListener('pointerup', endLayoutDrag)
  window.addEventListener('pointercancel', endLayoutDrag)
}

function handleLayoutDrag(event) {
  if (!layoutDrag) return
  const { kind, startX, startY, layout, midWidth } = layoutDrag
  if (kind === 'split') {
    if (midWidth <= 0) return
    const pct = layout.splitPct + ((event.clientX - startX) / midWidth) * 100
    dsTokens.setLayout({ splitPct: Math.round(pct) })
  } else if (kind === 'midHeight') {
    dsTokens.setLayout({ midHeight: Math.round(layout.midHeight + event.clientY - startY) })
  } else {
    dsTokens.setLayout({ feedHeight: Math.round(layout.feedHeight + event.clientY - startY) })
  }
  scheduleSyncScrollFades()
}

function endLayoutDrag() {
  if (!layoutDrag) return
  layoutDrag = null
  layoutDragKind.value = ''
  document.body.style.userSelect = ''
  document.body.style.cursor = ''
  window.removeEventListener('pointermove', handleLayoutDrag)
  window.removeEventListener('pointerup', endLayoutDrag)
  window.removeEventListener('pointercancel', endLayoutDrag)
  scheduleSyncScrollFades()
}

function resetLayoutHandle(kind) {
  const key = kind === 'split' ? 'splitPct' : (kind === 'midHeight' ? 'midHeight' : 'feedHeight')
  dsTokens.setLayout({ [key]: DS_DEFAULT_LAYOUT[key] })
  scheduleSyncScrollFades()
}

watch(
  () => st.value.searchQuery.value,
  (val) => {
    if (String(val || '').trim()) {
      drilledStationId.value = ''
      drilledBayNo.value = ''
    }
  },
)

// 移动端新回传到达（SSE 到达动效）时同步高亮所属站点，不打断当前钻取层
let lastArrivalKeys = new Set()
watch(
  () => [...st.value.recordArrivals.value.keys()],
  (keys) => {
    const added = keys.filter(key => !lastArrivalKeys.has(key))
    lastArrivalKeys = new Set(keys)
    if (added.length === 0) return
    const latestId = added[added.length - 1]
    const rec = (st.value.allRecords.value || []).find(r => r.id === latestId)
    if (rec) syncStationFromFeedRecord(rec, { allowSwitch: false })
  },
  { flush: 'post' },
)

watch(
  () => dsModules.value.kpi,
  (visible) => {
    if (visible && hiddenKpiCards.value.length >= 4) {
      hiddenKpiCards.value = []
    }
  },
)

watch(
  [
    watchGroupOpen,
    () => st.value.showHealthyInRail.value,
    () => st.value.navModule.value,
    () => st.value.navCollapsed.value,
  ],
  scheduleSyncScrollFades,
  { deep: true },
)

watch(
  [
    () => st.value.activeView.value,
    () => st.value.selectedStationId.value,
    () => st.value.detailMode.value,
    () => st.value.gridMode.value,
    () => st.value.pagedSnapshots.value.length,
    () => st.value.triageRecords.value.length,
    () => st.value.visibleTasks.value.length,
    () => st.value.mobileRailRecords.value.length,
    () => dsModules.value.kpi,
    () => dsModules.value.matrix,
    () => dsModules.value.summary,
    () => dsModules.value.feed,
  ],
  scheduleSyncScrollFades,
)

onMounted(() => {
  if (!hasInitializedOverviewDefaults) {
    hasInitializedOverviewDefaults = true
    if (st.value.gridMode.value === 'matrix' || st.value.gridMode.value === 'cards') {
      st.value.gridMode.value = 'split'
    }
    st.value.activeChannel.value = 'all'
    st.value.sortBy.value = 'fault'
    st.value.navCollapsed.value = true
  }
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('resize', handleWorkspaceResize)
  if (typeof ResizeObserver !== 'undefined') {
    // 首次布局完成后读取尺寸，避免挂载时强制浏览器同步排版。
    scrollFadeObserver = new ResizeObserver(syncAllScrollFades)
    if (mainScrollRef.value) scrollFadeObserver.observe(mainScrollRef.value)
    if (subBodyRef.value) scrollFadeObserver.observe(subBodyRef.value)
  } else {
    scheduleSyncScrollFades()
  }
  // 监听主区内部展开/折叠导致的高度变化，及时刷新底部 24px 渐隐遮罩
  if (typeof MutationObserver !== 'undefined' && mainScrollRef.value) {
    scrollFadeMutationObserver = new MutationObserver(scheduleSyncScrollFades)
    scrollFadeMutationObserver.observe(mainScrollRef.value, { childList: true, subtree: true })
  }
})

onBeforeUnmount(() => {
  endLayoutDrag()
  if (fadeSyncRaf !== null) {
    window.cancelAnimationFrame(fadeSyncRaf)
    fadeSyncRaf = null
  }
  scrollFadeObserver?.disconnect()
  scrollFadeObserver = null
  scrollFadeMutationObserver?.disconnect()
  scrollFadeMutationObserver = null
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('resize', handleWorkspaceResize)
})
</script>

<template>
  <div
    class="inbox-v13-shell"
    v-bind="dsTokens.shellAttrs.value"
    :class="{
      'is-dark': props.darkTheme,
      'is-map-fullscreen': isMapFs,
    }"
  >
    <!-- 1. 左侧浮动双层 2 级侧边栏：60px 一级图标轨 + 232px 常驻可折叠二级菜单栏 -->
    <div
      v-if="!isMapFs"
      class="ib-nav-sidebar"
      :class="{ 'is-collapsed': st.navCollapsed.value }"
    >
      <aside class="ib-nav-rail" aria-label="一级模块导航">
        <button
          type="button"
          class="ib-rail-brand"
          title="回到主地图"
          aria-label="回到主地图"
          @click="emit('select-app-tab', 'monitoring')"
        >
          <svg class="ib-rail-brand-bolt" viewBox="0 0 14 18" fill="none" aria-hidden="true">
            <path d="M8.6 1.2 2.4 9.8h4.2L5.4 16.8l6.2-8.6H7.4L8.6 1.2Z" fill="currentColor" />
          </svg>
        </button>

        <nav class="ib-rail-modules" aria-label="核心模块">
          <button
            v-for="mod in INBOX_RAIL_MODULES"
            :key="mod.id"
            type="button"
            class="ib-rail-btn"
            :class="{ on: st.navModule.value === mod.id }"
            :aria-pressed="st.navModule.value === mod.id"
            :aria-label="mod.title"
            :title="mod.title"
            @click="st.selectNavModule(mod.id, true)"
          >
            <svg v-if="mod.icon === 'grid'" width="20" height="20" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="1.8" y="1.8" width="4.2" height="4.2" rx="1.2" />
              <rect x="8" y="1.8" width="4.2" height="4.2" rx="1.2" />
              <rect x="1.8" y="8" width="4.2" height="4.2" rx="1.2" />
              <rect x="8" y="8" width="4.2" height="4.2" rx="1.2" />
            </svg>
            <svg v-else-if="mod.icon === 'shield'" width="20" height="20" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 2.2 14.8 4.6v4.1c0 3.6-2.4 6.1-5.8 7.3-3.4-1.2-5.8-3.7-5.8-7.3V4.6L9 2.2z" />
              <path d="M9 6.2v3.3M9 12.1h.01" />
            </svg>
            <svg v-else-if="mod.icon === 'activity'" width="20" height="20" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 9.2h3.1l2-5 3.1 9.6 2-4.6H16" />
            </svg>
            <svg v-else-if="mod.icon === 'pin'" width="20" height="20" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 15.8s5-4.4 5-8.5a5 5 0 1 0-10 0c0 4.1 5 8.5 5 8.5z" />
              <circle cx="9" cy="7.3" r="1.8" />
            </svg>
            <svg v-else width="20" height="20" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 14.5h12" />
              <rect x="4.2" y="8.6" width="2.4" height="5.9" rx="0.8" />
              <rect x="7.8" y="5.2" width="2.4" height="9.3" rx="0.8" />
              <rect x="11.4" y="3.4" width="2.4" height="11.1" rx="0.8" />
            </svg>

            <span v-if="railBadgeCount(mod.id) > 0" class="ib-rail-badge">
              {{ railBadgeCount(mod.id) > 99 ? '99+' : railBadgeCount(mod.id) }}
            </span>
          </button>
        </nav>

        <div class="ib-rail-foot">
          <button
            type="button"
            class="ib-rail-util"
            :class="{ on: st.navModule.value === 'bridge' }"
            title="通道与规则（SSE 心跳 / 扫码配对 / 守卫规则）"
            aria-label="通道与规则"
            @click="st.selectNavModule('bridge', true)"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="9" cy="9" r="1.7" />
              <path d="M5.8 12.2a4.6 4.6 0 0 1 0-6.4M12.2 5.8a4.6 4.6 0 0 1 0 6.4M3.5 14.5a7.8 7.8 0 0 1 0-11M14.5 3.5a7.8 7.8 0 0 1 0 11" />
            </svg>
            <span class="ib-rail-live" :class="{ 'is-off': !effectiveSseOnline }" aria-hidden="true"></span>
          </button>

          <button
            type="button"
            class="ib-rail-util"
            :title="props.darkTheme ? '切换为浅色主题' : '切换为暗夜主题'"
            aria-label="切换深浅主题"
            @click="emit('toggle-theme')"
          >
            <svg v-if="props.darkTheme" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
              <circle cx="8" cy="8" r="3" />
              <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
            </svg>
            <svg v-else width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13.2 9.8A5.4 5.4 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z" />
            </svg>
          </button>

          <button
            type="button"
            class="ib-rail-util"
            :title="st.navCollapsed.value ? '展开二级菜单栏 ([)' : '收起二级菜单栏 ([)'"
            aria-label="切换二级菜单栏"
            :aria-expanded="!st.navCollapsed.value"
            @click="st.toggleNavPanel()"
          >
            <svg v-if="st.navCollapsed.value" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="2" />
              <path d="M6 2.5v11M9 6l2 2-2 2" />
            </svg>
            <svg v-else width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="2" />
              <path d="M6 2.5v11M11 6l-2 2 2 2" />
            </svg>
          </button>
        </div>
      </aside>

      <!-- 第二层导航：常驻 232px 上下文二级菜单栏（可一键收起，继承外框雾化玻璃） -->
      <aside
        class="ib-nav-panel"
        :class="{ 'is-collapsed': st.navCollapsed.value }"
        :aria-hidden="st.navCollapsed.value"
        :inert="st.navCollapsed.value || undefined"
        aria-label="模块二级菜单"
      >
        <div class="ib-nav-panel-inner">
          <div class="ib-panel-hd">
            <h2 class="ib-panel-hd-title">{{ activeNavModuleMeta.title }}</h2>
            <span v-if="st.navModule.value === 'stations'" class="ib-panel-hd-meta ib-num">
              {{ st.overviewSummary.value.alertStations }}/{{ st.overviewSummary.value.totalStations }} 站
            </span>
            <span
              v-else-if="st.navModule.value === 'triage'"
              class="ib-panel-hd-meta"
              :class="(st.triageKindCounts.value.open ?? 0) > 0 ? 'danger' : 'ok'"
            >
              {{ st.triageKindCounts.value.open ?? 0 }} 待办 · {{ st.triageKindCounts.value.resolved ?? 0 }} 已解
            </span>
            <span
              v-else-if="st.navModule.value === 'tasks'"
              class="ib-panel-hd-meta"
              :class="st.openTasksCount.value ? 'danger' : 'ok'"
            >
              {{ st.openTasksCount.value }} 待办
            </span>
            <span
              v-else-if="st.navModule.value === 'plots'"
              class="ib-panel-hd-meta"
              :class="st.plotStats.value.drift_out ? 'danger' : 'ok'"
            >
              {{ st.plotStats.value.total }} 处
            </span>
            <span v-else-if="st.navModule.value === 'review'" class="ib-panel-hd-meta ok">
              {{ st.reviewMetrics.value.closeRate }}%
            </span>
            <span v-else class="ib-panel-hd-meta" :class="effectiveSseOnline ? 'ok' : 'danger'">
              {{ effectiveSseOnline ? '在线' : '断开' }}
            </span>

            <button
              type="button"
              class="ib-panel-fold-btn"
              title="收起二级菜单栏 ([)"
              aria-label="收起二级菜单栏"
              @click="st.toggleNavPanel(true)"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M10 3.5 5.5 8 10 12.5" />
              </svg>
            </button>
          </div>

          <div
            ref="subBodyRef"
            class="ib-sub-body ib-scroll-fade"
            :class="{ 'has-bottom-fade': fadeSubBody }"
            @scroll.passive="handleSubBodyScroll"
          >
            <!-- 二级栏 A：站点实况（角色筛选统一以右侧移动端信息为准，不重复） -->
            <template v-if="st.navModule.value === 'stations'">
              <div class="ib-panel-kpi-strip">
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('stations', () => { exitStationBayMatrix(); st.goOverview({ channel: 'abnormal', stage: 'all' }) })"
                >
                  <span class="v ib-num">{{ st.overviewSummary.value.alertStations }}<small>/{{ st.overviewSummary.value.totalStations }}</small></span>
                  <span class="l"><i v-if="st.overviewSummary.value.alertStations > 0" class="ib-dot danger"></i>异常站</span>
                </button>
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('triage')"
                >
                  <span class="v ib-num">{{ st.overviewSummary.value.activeIssueCount }}</span>
                  <span class="l"><i v-if="st.overviewSummary.value.activeIssueCount > 0" class="ib-dot warn"></i>待纠错</span>
                </button>
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('stations', () => { exitStationBayMatrix(); st.goOverview({ channel: 'all', stage: 'all' }) })"
                >
                  <span class="v ib-num">{{ st.overviewSummary.value.totalIdle }}<small>/{{ st.overviewSummary.value.totalBays }}</small></span>
                  <span class="l">空闲枪</span>
                </button>
              </div>

              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd">
                  <span>{{ st.showHealthyInRail.value ? '全部站点' : '重点站点' }}</span>
                  <button type="button" @click="st.showHealthyInRail.value = !st.showHealthyInRail.value">
                    {{ st.showHealthyInRail.value ? '仅异常' : '全部' }}
                  </button>
                </div>

                <button
                  v-if="isMergedHeader && qrSnapshot"
                  type="button"
                  class="ib-menu-btn"
                  aria-haspopup="dialog"
                  :title="qrSnapshot.station.name"
                  @click="qrExportOpen = true"
                >
                  <span class="ib-m-text"><span class="ib-m-main">一桩一码贴纸 · {{ qrSnapshot.station.name }}</span></span>
                </button>
                <template v-if="!st.showHealthyInRail.value">
                  <div
                    v-for="grp in watchStationGroups"
                    :key="grp.key"
                    class="ib-watch-drawer"
                    :class="[grp.tone, { 'is-open': watchGroupOpen[grp.key] }]"
                  >
                    <button
                      type="button"
                      class="ib-watch-drawer-hd"
                      :aria-expanded="Boolean(watchGroupOpen[grp.key])"
                      @click="toggleWatchGroup(grp.key)"
                    >
                      <span class="ib-wd-ico" aria-hidden="true">
                        <svg v-if="grp.key === 'fault'" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M7 1.6 11.8 3.6v3.3c0 2.9-2 4.9-4.8 5.6-2.8-.7-4.8-2.7-4.8-5.6V3.6L7 1.6Z" />
                          <path d="M7 4.7v2.7M7 9.4v.1" />
                        </svg>
                        <svg v-else-if="grp.key === 'issue'" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                          <path d="M3 4.8h8M8.8 2.6 11 4.8 8.8 7" />
                          <path d="M11 9.2H3M5.2 7 3 9.2l2.2 2.2" />
                        </svg>
                        <svg v-else width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                          <circle cx="7" cy="7" r="5" />
                          <path d="M3.8 10.2 10.2 3.8" />
                        </svg>
                      </span>
                      <span class="ib-wd-lbl">{{ grp.label }}</span>
                      <span class="ib-wd-cnt ib-num">{{ grp.items.length }}</span>
                      <svg class="ib-wd-chev" :class="{ 'is-open': watchGroupOpen[grp.key] }" width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    </button>

                    <div v-if="watchGroupOpen[grp.key]" class="ib-watch-drawer-body">
                      <button
                        v-for="snap in grp.items"
                        :key="snap.station.id"
                        type="button"
                        class="ib-menu-btn"
                        :class="{ on: st.activeView.value === 'main' && (drilledStationId === snap.station.id || st.selectedStationId.value === snap.station.id) }"
                        @click="enterStationBayMatrix({ stationId: snap.station.id })"
                      >
                        <span class="ib-dot" :class="quickStationBadge(snap).dot"></span>
                        <span class="ib-m-text"><span class="ib-m-main">{{ snap.station.name }}</span></span>
                        <span class="ib-menu-cnt" :class="quickStationBadge(snap).cls">
                          {{ quickStationBadge(snap).text }}
                        </span>
                      </button>
                    </div>
                  </div>
                  <div v-if="watchStationGroups.length === 0" class="ib-mini-empty">
                    当前角色下暂无异常站
                  </div>
                </template>

                <template v-else>
                  <button
                    v-for="snap in st.watchStationSnapshots.value"
                    :key="snap.station.id"
                    type="button"
                    class="ib-menu-btn"
                    :class="{ on: st.activeView.value === 'main' && (drilledStationId === snap.station.id || st.selectedStationId.value === snap.station.id) }"
                    @click="enterStationBayMatrix({ stationId: snap.station.id })"
                  >
                    <span class="ib-dot" :class="quickStationBadge(snap).dot"></span>
                    <span class="ib-m-text"><span class="ib-m-main">{{ snap.station.name }}</span></span>
                    <span class="ib-menu-cnt" :class="quickStationBadge(snap).cls">
                      {{ quickStationBadge(snap).text }}
                    </span>
                  </button>
                </template>
              </div>
            </template>

            <!-- 二级栏 B：回传处理单 -->
            <template v-else-if="st.navModule.value === 'triage'">
              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>处理单类型</span></div>
                <button
                  v-for="item in TRIAGE_KIND_LIST"
                  :key="item.id"
                  type="button"
                  class="ib-menu-btn"
                  :class="{ on: st.navModule.value === 'triage' && st.triageKind.value === item.id }"
                  @click="pickSubpanelModuleAction('triage', () => { st.triageKind.value = item.id })"
                >
                  <span class="ib-dot" :class="item.dot"></span>
                  <span class="ib-m-text"><span class="ib-m-main">{{ item.label }}</span></span>
                  <span
                    class="ib-menu-cnt"
                    :class="{
                      hot: item.id === 'repair' && (st.triageKindCounts.value[item.id] ?? 0) > 0,
                      warn: item.id === 'aftersales' && (st.triageKindCounts.value[item.id] ?? 0) > 0,
                      ok: item.id === 'resolved' && (st.triageKindCounts.value[item.id] ?? 0) > 0,
                      'is-zero': (st.triageKindCounts.value[item.id] ?? 0) === 0,
                    }"
                  >
                    {{ st.triageKindCounts.value[item.id] ?? 0 }}
                  </span>
                </button>
              </div>
            </template>

            <!-- 二级栏 C：协同工单 -->
            <template v-else-if="st.navModule.value === 'tasks'">
              <div class="ib-panel-kpi-strip">
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('tasks', () => { st.taskStatusScope.value = '待接单' })"
                >
                  <span class="v ib-num">{{ st.taskStats.value.waitAssign }}</span>
                  <span class="l">待接单</span>
                </button>
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('tasks', () => { st.taskStatusScope.value = '待验收' })"
                >
                  <span class="v ib-num">{{ st.taskStats.value.waitAccept }}</span>
                  <span class="l">待验收</span>
                </button>
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('tasks', () => { st.taskStatusScope.value = '已完成' })"
                >
                  <span class="v ib-num">{{ st.taskStats.value.done }}</span>
                  <span class="l">已闭环</span>
                </button>
              </div>

              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>按进度筛选</span></div>
                <button
                  v-for="opt in [
                    { id: 'all', label: '全部工单', cnt: st.taskStats.value.total, dot: 'accent' },
                    { id: 'open', label: '未闭环', cnt: st.taskStats.value.open, dot: 'warn' },
                    { id: '待接单', label: '待接单', cnt: st.taskStats.value.waitAssign, dot: 'danger' },
                    { id: '待验收', label: '待验收', cnt: st.taskStats.value.waitAccept, dot: 'violet' },
                    { id: '已完成', label: '已闭环', cnt: st.taskStats.value.done, dot: 'ok' },
                  ]"
                  :key="opt.id"
                  type="button"
                  class="ib-menu-btn"
                  :class="{ on: st.navModule.value === 'tasks' && st.taskStatusScope.value === opt.id }"
                  @click="pickSubpanelModuleAction('tasks', () => { st.taskStatusScope.value = opt.id })"
                >
                  <span class="ib-dot" :class="opt.dot"></span>
                  <span class="ib-m-text"><span class="ib-m-main">{{ opt.label }}</span></span>
                  <span class="ib-menu-cnt" :class="{ 'is-zero': opt.cnt === 0 }">{{ opt.cnt }}</span>
                </button>
              </div>
            </template>

            <!-- 二级栏 D：候选地块核验 -->
            <template v-else-if="st.navModule.value === 'plots'">
              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>围栏状态</span></div>
                <button
                  v-for="pf in PLOT_FILTER_LIST"
                  :key="pf.id"
                  type="button"
                  class="ib-menu-btn"
                  :class="{ on: st.navModule.value === 'plots' && st.plotFilter.value === pf.id }"
                  @click="pickSubpanelModuleAction('plots', () => { st.plotFilter.value = pf.id })"
                >
                  <span class="ib-dot" :class="pf.dot"></span>
                  <span class="ib-m-text"><span class="ib-m-main">{{ pf.label }}</span></span>
                  <span
                    class="ib-menu-cnt"
                    :class="{
                      hot: pf.id === 'drift_out' && st.plotStats.value.drift_out > 0,
                      'is-zero': (pf.id === 'all' ? st.plotStats.value.total : st.plotStats.value[pf.id]) === 0,
                    }"
                  >
                    {{ pf.id === 'all' ? st.plotStats.value.total : st.plotStats.value[pf.id] }}
                  </span>
                </button>
              </div>
            </template>

            <!-- 二级栏 E：值班复盘 -->
            <template v-else-if="st.navModule.value === 'review'">
              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>统计范围</span></div>
                <button
                  v-for="opt in REVIEW_RANGE_OPTIONS"
                  :key="opt.id"
                  type="button"
                  class="ib-menu-btn"
                  :class="{ on: st.reviewRange.value === opt.id }"
                  @click="selectReviewRangeFromNav(opt.id)"
                >
                  <span class="ib-dot" :class="st.reviewRange.value === opt.id ? 'accent' : ''"></span>
                  <span class="ib-m-text"><span class="ib-m-main">{{ opt.label }}</span></span>
                </button>
              </div>

              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>交接与导出</span></div>
                <button type="button" class="ib-menu-btn" @click="st.copyShiftSummary()">
                  <span class="ib-m-text"><span class="ib-m-main">复制交接摘要</span></span>
                </button>
                <button type="button" class="ib-menu-btn" @click="st.exportSnapshotJson()">
                  <span class="ib-m-text"><span class="ib-m-main">导出快照 JSON</span></span>
                </button>
              </div>
            </template>

            <!-- 二级栏 F：通道与规则 -->
            <template v-else>
              <div class="ib-bridge-card">
                <div class="ib-bridge-card-hd">
                  <span>CL-PROTO/1.0 · SSE</span>
                  <span class="ib-dot" :class="effectiveSseOnline ? 'ok' : 'warn'"></span>
                </div>
                <div class="ib-bridge-card-sub">
                  最近同步 {{ st.lastSyncAt.value }} · {{ props.sseConnected && effectiveSseOnline ? '实时推送在线' : (effectiveSseOnline ? '轮询同步中' : '离线演练快照') }}
                </div>
                <button
                  type="button"
                  class="ib-menu-btn"
                  style="margin-top:4px"
                  @click="pickSubpanelModuleAction('bridge')"
                >
                  <span class="ib-m-text"><span class="ib-m-main">查看配对二维码与规则</span></span>
                </button>
              </div>
            </template>
          </div>

          <div class="ib-panel-foot">
            <button
              type="button"
              class="ib-bridge-foot-btn"
              title="打开通道与规则（SSE 实时通道 / 扫码配对）"
              @click="st.selectNavModule('bridge', false)"
            >
              <span class="ib-dot" :class="effectiveSseOnline ? 'ok' : 'warn'"></span>
              <span class="ib-foot-idle ib-num">空闲 {{ st.overviewSummary.value.totalIdle }}/{{ st.overviewSummary.value.totalBays }}</span>
              <span class="ib-sp"></span>
              <span class="ib-foot-tag ib-num" :class="{ 'is-off': !effectiveSseOnline }">
                {{ effectiveSseOnline ? `SSE ${st.lastSyncAt.value}` : '离线' }}
              </span>
            </button>
          </div>
        </div>
      </aside>
    </div>

    <!-- 2. 中央主工作区（52px 浮动雾化顶栏 + 独立滚动主舞台） -->
    <div class="ib-workspace">
      <header v-if="!isMapFs && !isMergedHeader" class="ib-topbar">
        <div class="ib-brand-crumb">
          <button
            type="button"
            class="ib-brand-word"
            title="回到站点实况"
            @click="handleRailHome"
          >
            <span class="ib-brand-charge">Charge</span><svg
              class="ib-brand-bolt"
              viewBox="0 0 14 18"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M8.6 1.2 2.4 9.8h4.2L5.4 16.8l6.2-8.6H7.4L8.6 1.2Z"
                fill="currentColor"
              />
            </svg><span class="ib-brand-link">Link</span>
          </button>

          <template v-if="st.activeView.value !== 'main'">
            <span class="ib-crumb-sep">/</span>
            <button type="button" class="ib-crumb-btn" @click="st.goOverview()">站点实况</button>
            <span class="ib-crumb-sep">/</span>
            <span class="ib-crumb-cur">{{ curModule.title }}</span>
          </template>
          <template v-else-if="st.currentStation.value">
            <span class="ib-crumb-sep">/</span>
            <button type="button" class="ib-crumb-btn" @click="st.goOverview()">站点实况</button>
            <span class="ib-crumb-sep">/</span>
            <span class="ib-crumb-cur">
              {{ st.currentStation.value.name }}{{ st.bayFocused.value && st.currentBay.value ? ` · ${st.currentBay.value.no} 枪处置` : '' }}
            </span>
          </template>
          <template v-else-if="drilledStationSnapshot">
            <span class="ib-crumb-sep">/</span>
            <button type="button" class="ib-crumb-btn" @click="exitStationBayMatrix">问题站总览</button>
            <span class="ib-crumb-sep">/</span>
            <span class="ib-crumb-cur">
              {{ drilledStationSnapshot.station.name }}{{ drilledBayNo ? ` · ${drilledBayNo} 枪` : '' }}
            </span>
          </template>
          <template v-else>
            <span class="ib-crumb-sep">/</span>
            <span class="ib-crumb-cur">
              站点实况 · {{ currentFieldMeta.name }}{{ currentStageMeta ? ` · ${currentStageMeta.name}` : '' }}
            </span>
          </template>
        </div>

        <label class="ib-search" for="ibGlobalSearch">
          <span class="ib-sr-only">搜站点、枪位、车牌或报错码</span>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <circle cx="6.2" cy="6.2" r="4.2" />
            <path d="M9.4 9.4 12.3 12.3" />
          </svg>
          <input
            id="ibGlobalSearch"
            ref="searchInputRef"
            v-model="st.searchQuery.value"
            class="ib-search-input"
            type="text"
            aria-label="搜索站点或枪号"
            placeholder="搜索站点或枪号"
          >
          <button
            v-if="st.searchQuery.value"
            type="button"
            class="ib-search-clear"
            aria-label="清空搜索"
            @click="st.searchQuery.value = ''; searchInputRef?.focus()"
          >
            ✕
          </button>
          <span class="ib-kbd">/</span>
        </label>

        <div class="ib-acts">
          <button
            v-if="qrSnapshot"
            type="button"
            class="ib-pill"
            aria-haspopup="dialog"
            @click="qrExportOpen = true"
          >
            一桩一码贴纸
          </button>
          <button
            type="button"
            class="ib-pill ghost"
            title="返回主地图（需求 / 服务 / 选址）"
            aria-label="返回主地图"
            @click="emit('select-app-tab', 'monitoring')"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 3.8 5.8 2.2l4.4 1.6L14 2.2v9.9l-3.8 1.6-4.4-1.6L2 13.7z" />
              <path d="M5.8 2.2v9.9M10.2 3.8v9.9" />
            </svg>
            <span>返回主地图</span>
          </button>
        </div>
      </header>

      <div class="ib-workspace-body">
        <main
          ref="mainScrollRef"
          class="ib-main-stage ib-scroll-fade"
          :class="{ 'has-bottom-fade': fadeMainStage && !isMapFs }"
          tabindex="-1"
          @scroll.passive="handleMainStageScroll"
        >
          <!-- 顶部值班状态条（非总览页保留；总览页仅在离线/冷启动态保留重连与配对入口，正常态由 InboxKpiStrip 承接） -->
          <section
            v-if="!isMapFs && !(st.activeView.value === 'main' && st.currentSnapshot.value) && (!isOverviewStage || !effectiveSseOnline || st.coldStartDemo.value)"
            class="ib-hook-banner"
            :class="{ 'is-offline': !effectiveSseOnline }"
            aria-label="值班状态概览"
          >
            <template v-if="!effectiveSseOnline">
              <div class="ib-hook-clauses">
                <span class="ib-hook-clause is-warn">
                  <span class="ib-dot warn"></span>
                  离线快照 · {{ st.lastSyncAt.value }}
                </span>
              </div>
              <button type="button" class="ib-pill xs primary" @click="st.syncNow()">
                重连通道
              </button>
            </template>

            <template v-else-if="st.coldStartDemo.value">
              <div class="ib-hook-clauses">
                <span class="ib-hook-clause">
                  <span class="ib-dot accent"></span>
                  暂无实况回传，请先扫码配对或触发演练
                </span>
              </div>
              <button type="button" class="ib-pill xs primary" @click="st.selectNavModule('bridge', false)">
                去配对
              </button>
            </template>

            <template v-else>
              <div class="ib-hook-clauses">
                <button
                  v-if="st.overviewSummary.value.faultStations > 0"
                  type="button"
                  class="ib-hook-clause is-danger"
                  @click="handleHookAction('fault')"
                >
                  <i class="ib-dot danger"></i>
                  <span>{{ st.overviewSummary.value.faultStations }} 站故障</span>
                </button>
                <button
                  v-if="st.overviewSummary.value.unverifiedStations > 0"
                  type="button"
                  class="ib-hook-clause is-warn"
                  @click="handleHookAction('unverified')"
                >
                  <i class="ib-dot warn"></i>
                  <span>{{ st.overviewSummary.value.unverifiedStations }} 站故障待核实</span>
                </button>
                <span v-else-if="!st.overviewSummary.value.faultStations" class="ib-hook-clause is-ok">
                  <i class="ib-dot ok"></i>
                  <span>0 站故障</span>
                </span>

                <span class="ib-hook-sep" aria-hidden="true"></span>

                <button
                  v-if="st.overviewSummary.value.activeIssueCount > 0"
                  type="button"
                  class="ib-hook-clause is-warn"
                  @click="handleHookAction('top-issue')"
                >
                  <i class="ib-dot warn"></i>
                  <span>{{ st.overviewSummary.value.activeIssueCount }} 待纠错{{ topIssueBrief ? ` · ${topIssueBrief}` : '' }}</span>
                </button>
                <span v-else class="ib-hook-clause">0 待纠错</span>

                <span class="ib-hook-sep" aria-hidden="true"></span>

                <button
                  type="button"
                  class="ib-hook-clause"
                  @click="handleHookAction('tasks')"
                >
                  <span>{{ st.overviewSummary.value.unassignedTasks > 0 ? `${st.overviewSummary.value.unassignedTasks} 待派单` : '工单已接' }}</span>
                </button>

                <template v-if="st.operationalImpact.value.hasAnyImpact">
                  <span class="ib-hook-sep" aria-hidden="true"></span>
                  <button
                    type="button"
                    class="ib-hook-clause is-muted-link"
                    title="点击前往服务分析查看 10 分钟覆盖收缩与需求/选址联动（CL-OPS-STD v2.0）"
                    @click="emit('select-app-tab', 'monitoring')"
                  >
                    <span>联动 {{ st.operationalImpact.value.serviceAffectedStations.length }} 站{{ st.operationalImpact.value.longTermStations.length ? ` · ${st.operationalImpact.value.longTermStations.length} 站长期低可靠` : '' }}</span>
                  </button>
                </template>
              </div>

              <!-- 二级菜单栏收起时在状态条右端兜底展示全网空闲枪与 SSE 状态，展开时由左二栏底脚承接避免重复 -->
              <div v-if="st.navCollapsed.value" class="ib-hook-right">
                <span class="ib-hook-idle ib-num" title="全网实时空闲充电枪 / 总枪数">
                  空闲 {{ st.overviewSummary.value.totalIdle }}/{{ st.overviewSummary.value.totalBays }}
                </span>
                <span class="ib-hook-sep" aria-hidden="true"></span>
                <button
                  type="button"
                  class="ib-hook-sse-btn ib-num"
                  :class="{ 'is-off': !effectiveSseOnline }"
                  title="打开通道与规则（SSE 实时通道 / 扫码配对）"
                  @click="st.selectNavModule('bridge', false)"
                >
                  <i class="ib-dot" :class="effectiveSseOnline ? 'ok' : 'warn'"></i>
                  <span>SSE {{ st.lastSyncAt.value }}</span>
                </button>
              </div>
            </template>
          </section>

          <!-- 视图路由：六大模块 -->
          <InboxTriageView
            v-if="st.activeView.value === 'triage'"
            :records="st.triageRecords.value"
            :selected-record-id="st.selectedRecId.value"
            :triage-kind="st.triageKind.value"
            :triage-role="st.triageRole.value"
            :kind-counts="st.triageKindCounts.value"
            :flash-confirm-id="st.flashConfirmId.value"
            :dark-theme="props.darkTheme"
            @select-record="recId => { st.selectedRecId.value = recId }"
            @update:triage-kind="val => { st.triageKind.value = val }"
            @update:triage-role="val => { st.triageRole.value = val }"
            @quick-reassign="({ recordId, newBayNo }) => st.quickReassignBay(recordId, newBayNo)"
            @quick-false-alarm="recId => st.quickMarkFalseAlarm(recId)"
            @revert-cover="sid => st.revertStationCover(sid)"
            @adopt-record="recObj => st.handleRecordAction(recObj, 'adopt')"
            @update-status="updateTriageStatus"
            @move-reminder="openMoveReminder"
            @delete-record="recObj => st.handleTriageDelete(recObj)"
            @open-lightbox="payload => { st.lightboxData.value = payload }"
            @open-quickfix="recId => { st.quickFixRecId.value = recId }"
            @open-context="recId => st.openRecordContext(recId)"
            @go-stations="st.goOverview()"
            @reset="st.triageKind.value = 'all'; st.triageRole.value = 'all'"
          />

          <InboxTasksView
            v-else-if="st.activeView.value === 'tasks'"
            :tasks="st.visibleTasks.value"
            :records="st.allRecords.value"
            :task-role-filter="st.taskRoleFilter.value"
            :task-status-scope="st.taskStatusScope.value"
            :task-stats="st.taskStats.value"
            :flash-confirm-id="st.flashConfirmId.value"
            @update:task-role-filter="val => { st.taskRoleFilter.value = val }"
            @update:task-status-scope="val => { st.taskStatusScope.value = val }"
            @task-action="({ task, action }) => st.handleTaskAction(task, action)"
            @jump-station="openTaskStation"
            @open-record="recId => { st.quickFixRecId.value = recId }"
            @go-triage="st.selectNavModule('triage', false)"
            @reset="st.taskRoleFilter.value = 'all'; st.taskStatusScope.value = 'all'"
          />

          <InboxOpsViews
            v-else-if="st.activeView.value === 'plots' || st.activeView.value === 'review' || st.activeView.value === 'bridge'"
            :view="st.activeView.value"
            :plots="st.visiblePlots.value"
            :plot-filter="st.plotFilter.value"
            :plot-stats="st.plotStats.value"
            :fence-max-offset="st.fenceMaxOffset.value"
            :review-range="st.reviewRange.value"
            :review-metrics="st.reviewMetrics.value"
            :all-snapshots="st.allSnapshots.value"
            :day-type="props.dayType"
            :clock-hour="st.clockHour.value"
            :hour-offset="st.hourOffset.value"
            :sse-online="effectiveSseOnline"
            :cold-start-demo="st.coldStartDemo.value"
            :last-sync-at="st.lastSyncAt.value"
            :pair-info="st.pairInfo.value"
            :owner-gate="st.ownerGate.value"
            :flash-confirm-id="st.flashConfirmId.value"
            @update:plot-filter="val => { st.plotFilter.value = val }"
            @adopt-plot="pid => st.adoptPlot(pid)"
            @reject-plot="pid => st.rejectPlot(pid)"
            @locate-plot="plotObj => st.locatePlotOnMap(plotObj)"
            @update:review-range="val => { st.reviewRange.value = val; st.showToast(`复盘统计范围已切至：${val === 'shift' ? '当前班次' : val === '24h' ? '近 24 小时' : '本周累计'}`) }"
            @copy-shift-summary="st.copyShiftSummary()"
            @export-json="st.exportSnapshotJson()"
            @open-station="sid => openStationAndScrollTop({ stationId: sid, mode: 'bays' })"
            @focus-station-state="({ stationId, stateKey }) => { openStationAndScrollTop({ stationId, mode: 'bays' }); st.focusBayByState(stateKey) }"
            @advance-hour="st.advanceChartHour()"
            @reset-hour="st.resetChartHour()"
            @open-record="recId => st.openRecordContext(recId)"
            @toggle-sse="val => st.toggleSseOfflineSim(val)"
            @toggle-cold="val => st.toggleColdStartDemo(val)"
            @update:owner-gate="val => st.setOwnerGate(val)"
            @update:fence-max-offset="val => st.setFenceMaxOffset(val)"
            @run-sim="key => st.runSimulation(key)"
          />

          <InboxStationDetail
            v-else-if="st.currentSnapshot.value"
            :snapshot="st.currentSnapshot.value"
            :current-bay="st.currentBay.value"
            :bay-focused="st.bayFocused.value"
            :bay-plan-tab="st.bayPlanTab.value"
            :bay-logs="st.currentBayLogs.value"
            :fresh-receipt-id="st.freshReceiptId.value"
            :donut-filter-state="st.donutFilterState.value"
            :detail-mode="st.detailMode.value"
            :scene3d-scope="st.scene3dScope.value"
            :conflict-record="st.currentConflictRecord.value"
            :bay-actions="st.currentBayActions.value"
            :active-record="st.currentBayActiveRecord.value"
            :site-record="st.currentSiteRecord.value"
            :site-record-busy="pendingTriageRecords.has(st.currentSiteRecord.value?.id) || pendingTriageRecords.has(st.currentBayActiveRecord.value?.id)"
            :owner-fb-count="st.currentBayOwnerFbCount.value"
            :owner-gate="st.ownerGate.value"
            :all-snapshots="st.allSnapshots.value"
            :stations="props.stations"
            :boundary-geojson="props.boundaryGeojson"
            :field-surveys="props.fieldSurveys"
            :plots="st.allPlots.value"
            :active-dispatch="props.activeDispatch"
            :open-fault-reports="props.openFaultReports"
            :bay-overrides-for3-d="st.bayOverridesFor3D.value"
            :map-layers="st.mapLayers.value"
            :map-fullscreen="st.mapFullscreen.value"
            :map-callout-hidden="st.mapCalloutHidden.value"
            :day-type="props.dayType"
            :active-hour="props.activeHour"
            :dark-theme="props.darkTheme"
            :operational-impact="st.operationalImpact.value"
            @back="st.goOverview()"
            @update:detail-mode="val => { st.detailMode.value = val }"
            @update:scene3d-scope="val => { st.scene3dScope.value = val }"
            @update:bay-plan-tab="val => { st.bayPlanTab.value = val }"
            @select-bay="bayNo => st.selectBay(bayNo, { focus: true })"
            @exit-bay-focus="st.exitBayFocus()"
            @focus-first-error="st.focusFirstErrorBay()"
            @request-quick-state="({ stationId, bayNo, state }) => st.requestQuickBayState(stationId, bayNo, state)"
            @open-state-control="({ station, bay, targetState, actionLabel }) => st.openStateControlModal(station, bay, { targetState, actionLabel })"
            @toggle-full-seal="({ stationId, seal }) => st.toggleStationFullSeal(stationId, { seal })"
            @jump-app-tab="tabKey => emit('select-app-tab', tabKey)"
            @jump-to-siting="payload => emit('jump-to-siting', payload)"
            @bay-action="key => st.handleBayAction(key)"
            @dispatch-gate-repair="st.handleDispatchGateRepair()"
            @record-action="({ record, actionKey }) => st.handleRecordAction(record, actionKey)"
            @update-record-status="updateTriageStatus"
            @move-reminder="openMoveReminder"
            @delete-record="recObj => st.handleTriageDelete(recObj)"
            @adopt-record="recObj => st.handleRecordAction(recObj, 'adopt')"
            @jump-task="taskId => st.jumpToTaskFromReceipt(taskId)"
            @quick-reassign="({ recordId, newBayNo }) => st.quickReassignBay(recordId, newBayNo)"
            @quick-false-alarm="recId => st.quickMarkFalseAlarm(recId)"
            @open-quickfix="recId => { st.quickFixRecId.value = recId }"
            @open-lightbox="payload => { st.lightboxData.value = payload }"
            @revert-cover="sid => st.revertStationCover(sid)"
            @restore-history-cover="sid => st.restoreStationHistoryCover(sid)"
            @approve-cover="sid => st.approveStationCover(sid)"
            @run-sim="({ actKey, stationId, bayNo }) => st.runSimulation(actKey, { stationId, bayNo })"
            @select-station="sid => handleSelectStationInMap(sid, false)"
            @open-survey="handleOpenSurvey"
            @toggle-layer="key => st.toggleMapLayer(key)"
            @toggle-fullscreen="st.toggleMapFullscreen()"
            @update:map-callout-hidden="val => { st.mapCalloutHidden.value = val }"
            @select-3d-bay="payload => st.handle3DBaySelected(payload)"
            @notify="msg => st.showToast(msg)"
          />

          <div v-else class="ds-stage-overview" :class="{ 'is-map-fs': isMapFs }">
            <!-- 顶段：主标题操作栏（全局唯一 面板调优/导出/演练）+ 全区/选中站滑块 + 4 格实心亮色图标 KPI 卡 -->
            <InboxKpiStrip
              v-if="!isMapFs"
              ref="kpiStripRef"
              :merged-header="isMergedHeader"
              :search-query="st.searchQuery.value"
              :crumb-label="mergedCrumbLabel"
              :show-cards="dsModules.kpi"
              :overview-summary="kpiOverviewSummary"
              :task-stats="st.taskStats.value"
              :mobile-counts="kpiMobileCounts"
              :impact-count="st.operationalImpact.value.serviceAffectedStations.length"
              :sync-label="kpiSyncLabel"
              :active-role-label="activeRoleLabel"
              :hidden-cards="hiddenKpiCards"
              :kpi-scope="kpiScope"
              :selected-station-snapshot="kpiTargetStationMeta.snapshot"
              :selected-station-explicit="kpiTargetStationMeta.explicit"
              :selected-station-stats="kpiSelectedStationStats"
              :demo-active="st.demoSimulationActive.value"
              :demo-step="st.demoStep.value"
              :demo-target="st.demoTarget.value"
              :mobile-records="st.mobileRailRecords.value"
              :station-snapshots="st.allSnapshots.value"
              @update:kpi-scope="val => { kpiScope = val }"
              @update:search-query="val => { st.searchQuery.value = val }"
              @go-home="handleRailHome"
              @go-triage="st.selectNavModule('triage', false)"
              @open-record="handleSelectFeedRecord"
              @open-station="sid => enterStationBayMatrix({ stationId: sid })"
              @select-app-tab="tabKey => emit('select-app-tab', tabKey)"
              @open-customizer="openCustomizerFromKpi"
              @export-snapshot="st.exportSnapshotJson()"
              @run-sim="handleRunSimFromOverview"
              @demo-step="handleDemoStep"
              @clear-sim="handleClearSim"
              @kpi-click="handleKpiClick"
              @toggle-card="toggleKpiCard"
              @restore-cards="restoreAllKpiCards"
            />

            <!-- 中段：左 7（问题站总览 / 2D·3D 全图 / 点击进站后的 7 列枪位矩阵）: 右 5（移动端事件处置面板） -->
            <div
              v-if="isMapFs || dsModules.matrix || dsModules.summary"
              ref="midSectionRef"
              class="ds-stage-mid"
              :class="{
                'is-single': isMapFs || isMidSingleCol,
                'is-map-fs': isMapFs,
                'is-fixed': isFixedStageLayout,
              }"
            >
              <div v-if="isMapFs || dsModules.matrix" class="ds-stage-mid-left" :class="{ 'is-map-fs': isMapFs }">
                <InboxStationMatrix
                  v-if="!isMapFs && drilledStationSnapshot"
                  :snapshot="drilledStationSnapshot"
                  :selected-bay-no="drilledBayNo"
                  :metric-mode="bayMatrixMetricMode"
                  @back="exitStationBayMatrix"
                  @select-bay="handleSelectBayInMatrix"
                  @update:metric-mode="val => { bayMatrixMetricMode = val }"
                  @toggle-full-seal="({ stationId, seal }) => st.toggleStationFullSeal(stationId, { seal })"
                  @open-spatial="mode => openStationSpatial(drilledStationId, mode)"
                  @jump-to-siting="payload => emit('jump-to-siting', payload)"
                  @notify="msg => st.showToast(msg)"
                />

                <InboxOverviewGallery
                  v-else
                  :active-channel="st.activeChannel.value"
                  :active-role="st.mobileRailRole.value"
                  :search-query="st.searchQuery.value"
                  :scope-options="st.fieldScopeOptions.value"
                  :grid-mode="st.gridMode.value === 'matrix' ? 'split' : st.gridMode.value"
                  :sort-by="st.sortBy.value"
                  :paged-snapshots="st.pagedSnapshots.value"
                  :total-visible-count="st.visibleSnapshots.value.length"
                  :all-snapshots="st.allSnapshots.value"
                  :abnormal-count="st.overviewSummary.value.alertStations"
                  :selected-station-id="matrixSelectedStationId"
                  :focus-snapshot="st.spatialFocusSnapshot.value"
                  :stations="props.stations"
                  :boundary-geojson="props.boundaryGeojson"
                  :field-surveys="props.fieldSurveys"
                  :plots="st.allPlots.value"
                  :active-dispatch="props.activeDispatch"
                  :open-fault-reports="props.openFaultReports"
                  :bay-overrides-for3-d="st.bayOverridesFor3D.value"
                  :map-layers="st.mapLayers.value"
                  :map-fullscreen="st.mapFullscreen.value"
                  :map-callout-hidden="st.mapCalloutHidden.value"
                  :pending-fly-to="st.mapPendingFlyTo.value"
                  :day-type="props.dayType"
                  :active-hour="props.activeHour"
                  :dark-theme="props.darkTheme"
                  :operational-impact="st.operationalImpact.value"
                  @update:active-channel="val => { st.activeChannel.value = val; st.stageFilter.value = 'all' }"
                  @clear-role="st.mobileRailRole.value = 'all'"
                  @clear-search="st.searchQuery.value = ''"
                  @update:grid-mode="val => { st.gridMode.value = val }"
                  @update:sort-by="val => { st.sortBy.value = val }"
                  @select-overview-station="sid => { matrixSelectedStationId = sid; handleSelectStationInMap(sid, true) }"
                  @open-station="enterStationBayMatrix"
                  @load-more="st.loadMoreList()"
                  @reset-filters="st.resetFilters()"
                  @fix-bay="({ stationId, bayNo }) => enterStationBayMatrix({ stationId, bayNo })"
                  @fix-cover="sid => st.revertStationCover(sid)"
                  @open-survey="handleOpenSurvey"
                  @toggle-layer="key => st.toggleMapLayer(key)"
                  @toggle-fullscreen="st.toggleMapFullscreen()"
                  @toggle-full-seal="({ stationId, seal }) => st.toggleStationFullSeal(stationId, { seal })"
                  @open-state-control="({ station, bay, targetState, actionLabel }) => st.openStateControlModal(station, bay, { targetState, actionLabel })"
                  @run-sim="handleRunSimFromOverview"
                  @update:map-callout-hidden="val => { st.mapCalloutHidden.value = val }"
                  @notify="msg => st.showToast(msg)"
                />
              </div>

              <!-- 中左 ↔ 中右 垂直拖拽分隔条：双击恢复默认占比 -->
              <div
                v-if="isFixedStageLayout"
                class="ds-resize-v"
                :class="{ 'is-active': layoutDragKind === 'split' }"
                role="separator"
                aria-orientation="vertical"
                aria-label="拖动调节中左与中右宽度占比，双击恢复默认"
                title="拖动调节左右占比 · 双击恢复默认"
                @pointerdown="beginLayoutDrag($event, 'split')"
                @dblclick="resetLayoutHandle('split')"
              ></div>

              <div v-if="!isMapFs && dsModules.summary" class="ds-stage-mid-right">
                <InboxRightSummaryCard
                  :record="activeTriageRecord"
                  :records="st.mobileRailRecords.value"
                  :station-snapshot="activeTriageStationSnapshot"
                  :selected-bay="drilledBayObject"
                  :busy="pendingTriageRecords.has(activeTriageRecord?.id)"
                  @select-record="handleSelectFeedRecord"
                  @locate-record="handleLocateEventOnMap"
                  @update-status="updateTriageStatus"
                  @dispatch-record="({ record, note }) => handleDispatchFromFeed(record, note)"
                  @open-lightbox="payload => { st.lightboxData.value = payload }"
                  @open-quickfix="recId => { st.quickFixRecId.value = recId }"
                  @open-state-control="({ station, bay, targetState, actionLabel }) => st.openStateControlModal(station, bay, { targetState, actionLabel })"
                  @run-sim="handleRunSimFromOverview"
                />
              </div>
            </div>

            <!-- 中段 ↔ 底表 水平拖拽分隔条：双击恢复默认中段高度 -->
            <div
              v-if="!isMapFs && dsModules.feed && (dsModules.matrix || dsModules.summary)"
              class="ds-resize-h"
              :class="{ 'is-active': layoutDragKind === 'midHeight' }"
              role="separator"
              aria-orientation="horizontal"
              aria-label="拖动调节中段高度，双击恢复默认"
              title="拖动调节中段高度 · 双击恢复默认"
              @pointerdown="beginLayoutDrag($event, 'midHeight')"
              @dblclick="resetLayoutHandle('midHeight')"
            ></div>

            <!-- 底段：全宽 7 列移动端回传处置表（点击任意行在中右直接处置） -->
            <div v-if="!isMapFs && dsModules.feed" ref="feedSectionRef" class="ds-stage-feed">
              <InboxMobileFeedTable
                :records="st.mobileRailRecords.value"
                :role-filter="st.mobileRailRole.value"
                :role-counts="st.roleOpenCounts.value"
                :station-map="feedStationMap"
                :staff-map="feedStaffMap"
                :progress-mode="feedProgressMode"
                :selected-record-id="activeTriageRecord?.id || ''"
                :arriving-ids="feedArrivingIds"
                @update:role-filter="val => { st.mobileRailRole.value = val }"
                @open-record="handleSelectFeedRecord"
                @dispatch-record="rec => handleDispatchFromFeed(rec)"
                @export-feed="handleExportFeed"
              />
            </div>

            <!-- 底表下沿水平拖拽分隔条：双击恢复默认底表高度 -->
            <div
              v-if="!isMapFs && dsModules.feed"
              class="ds-resize-h"
              :class="{ 'is-active': layoutDragKind === 'feedHeight' }"
              role="separator"
              aria-orientation="horizontal"
              aria-label="拖动调节底表高度，双击恢复默认"
              title="拖动调节底表高度 · 双击恢复默认"
              @pointerdown="beginLayoutDrag($event, 'feedHeight')"
              @dblclick="resetLayoutHandle('feedHeight')"
            ></div>

            <div
              v-if="!isMapFs && !dsModules.kpi && !dsModules.matrix && !dsModules.summary && !dsModules.feed"
              class="ib-empty-plain"
            >
              <strong>当前所有总览模块均已隐藏</strong>
              <button type="button" @click="dsDrawerOpen = true">打开面板调优恢复展示</button>
            </div>
          </div>
        </main>
      </div>
    </div>

    <StationQrExportModal
      v-if="qrExportOpen && qrSnapshot"
      :station="qrSnapshot.station"
      :bays="qrSnapshot.bays"
      @close="qrExportOpen = false"
    />

    <!-- 4. 全套 7 类弹窗 + 灵动岛 Toast -->
    <StationInboxModals
      :quick-fix-record="st.quickFixRecord.value"
      :lightbox="st.lightboxData.value"
      :confirm-modal="st.confirmModal.value"
      :stations="st.inboxStations.value"
      :snapshots-by-id="st.snapshotsById.value"
      :toast="st.toastState.value"
      @close="st.closeAllModals()"
      @close-lightbox="st.lightboxData.value = null"
      @apply-quickfix="payload => st.applyQuickFixModal(payload)"
      @mark-false-alarm="recId => st.quickMarkFalseAlarm(recId)"
      @return-needmore="payload => st.returnNeedmore(payload)"
      @open-lightbox="payload => { st.lightboxData.value = payload }"
      @submit-dispatch-confirm="payload => st.submitDispatchConfirm(payload)"
      @submit-notify-confirm="payload => st.submitNotifyConfirm(payload)"
      @submit-state-control="payload => st.submitStateControl(payload)"
      @submit-needmore-confirm="payload => st.submitNeedmoreConfirm(payload)"
      @undo="st.performUndo()"
      @pause-toast="st.pauseToast()"
      @resume-toast="st.resumeToast()"
      @notify="msg => st.showToast(msg)"
    />

    <!-- 5. 面板调优实时 Token 抽屉（挂载在 .inbox-v13-shell 内，禁止 Teleport to body） -->
    <DsTokenDrawer
      v-model:open="dsDrawerOpen"
      :tokens="dsTokens"
      :feed-progress-mode="feedProgressMode"
      @update:feed-progress-mode="val => { feedProgressMode = val }"
      @reset="restoreAllKpiCards"
    />
  </div>
</template>

<style scoped>
/* ==================== 收件箱设计 Token 体系（由 :root[data-theme] 驱动，核心 token 映射全站 style.css） ==================== */
/* 已映射全站 token：
 * - 表面：--ib-surface-page/card/subtle/raised、--ib-subpanel-bg/hd-bg → --surface-page/card/subtle/raised
 * - 文字：--ib-text-primary/secondary/muted → --text-primary/secondary/muted
 * - 边框：--ib-border-hairline/strong、--ib-subpanel-ring → --border-hairline/strong
 * - 状态：--ib-status-ok/warn/danger（及派生 -fill/-dot/-soft/-border/--ib-on-*）→ --status-ok/warn/danger
 * - 圆角：--ib-radius-card/control → --radius-card/control（侧栏 20px 与克制强调色按确认决策保留）
 */
.inbox-v13-shell {
  --ib-font-sans: 'Segoe UI Variable Text', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', sans-serif;
  --ib-font-display: 'Segoe UI Variable Display', 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', sans-serif;
  --ib-font-mono: ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace;

  --ib-rail-w: 64px;
  --ib-panel-w: 232px;
  --ib-dock-h: 42px;
  --ib-sidebar-gap: 6px;
  --ib-topbar-h: 52px;

  --ib-radius-sidebar: 20px;
  /* 卡片与控件圆角对齐全站 style.css（侧栏 20px 按任务书约定保留） */
  --ib-radius-card: var(--radius-card);
  --ib-radius-inner: 10px;
  --ib-radius-control: var(--radius-control);
  --ib-radius-pill: 999px;

  --ib-ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ib-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);

  /* Happy Hues Palette #3 晴空蓝画布（#d8eefe），衬托纯白功能岛（#fffffe）与深海蓝标题（#094067） */
  --ib-surface-page: #d8eefe;
  --ib-surface-page-bg:
    radial-gradient(ellipse 56% 52% at 4% 4%, rgba(61, 169, 252, 0.2) 0%, transparent 72%),
    radial-gradient(ellipse 54% 50% at 96% 96%, rgba(144, 180, 206, 0.22) 0%, transparent 72%),
    radial-gradient(rgba(9, 64, 103, 0.06) 1px, transparent 1px) 0 0 / 22px 22px,
    #d8eefe;
  --ib-surface-panel: rgba(255, 255, 254, 0.86);
  --ib-surface-card: #fffffe;
  --ib-popover-bg: rgba(255, 255, 254, 0.98);
  --ib-surface-subtle: #edf6fe;
  --ib-surface-raised: #fffffe;

  /* 左侧 64px 雾化导航轨：晴空浅蓝半透明底 + 清晰白高光边 */
  --ib-sidebar-glass-bg: rgba(216, 238, 254, 0.82);
  --ib-sidebar-glass-border: rgba(255, 255, 254, 0.9);
  --ib-sidebar-chrome-bg: rgba(216, 238, 254, 0.68);
  --ib-sidebar-card-bg: rgba(255, 255, 254, 0.9);

  --ib-rail-bg: rgba(216, 238, 254, 0.78);
  --ib-rail-hover: rgba(61, 169, 252, 0.14);
  --ib-rail-active-bg: #3da9fc;
  --ib-rail-active-ring: rgba(61, 169, 252, 0.34);
  --ib-rail-border: rgba(9, 64, 103, 0.1);
  --ib-rail-ink: #5f6c7b;
  --ib-rail-ink-hover: #094067;
  --ib-rail-ink-active: #fffffe;
  --ib-rail-badge-bg: var(--ib-status-danger-fill);
  --ib-rail-badge-text: var(--ib-on-danger);

  /* 品牌字标对齐 Palette #3（Charge 深海蓝 + 实心晴空蓝闪电 + Link 石板灰） */
  --ib-brand-charge: #094067;
  --ib-brand-bolt: #3da9fc;
  --ib-brand-link: #5f6c7b;

  --ib-border-hairline: rgba(9, 64, 103, 0.13);
  --ib-border-strong: rgba(9, 64, 103, 0.24);
  --ib-shadow-sidebar: 0 12px 30px -8px rgba(9, 64, 103, 0.14), 0 3px 10px -3px rgba(9, 64, 103, 0.08);
  --ib-shadow-card: 0 8px 22px -6px rgba(9, 64, 103, 0.11), 0 2px 6px -1px rgba(9, 64, 103, 0.06);
  --ib-shadow-wing-item: 0 2px 6px -2px rgba(9, 64, 103, 0.08), 0 1px 2px rgba(9, 64, 103, 0.05);
  --ib-shadow-item: 0 2px 8px -2px rgba(9, 64, 103, 0.10), 0 1px 2px rgba(9, 64, 103, 0.05);
  --ib-shadow-btn: 0 2px 6px -1px rgba(9, 64, 103, 0.10), 0 1px 2px rgba(9, 64, 103, 0.05), inset 0 1px 0 rgba(255, 255, 255, 0.78);
  --ib-shadow-float: 0 12px 28px -4px rgba(9, 64, 103, 0.16), 0 3px 8px rgba(9, 64, 103, 0.07);
  --ib-shadow-popover: 0 18px 42px rgba(9, 64, 103, 0.18), 0 2px 8px rgba(9, 64, 103, 0.08);
  --ib-shadow-cta: 0 6px 16px -4px rgba(61, 169, 252, 0.42), 0 2px 4px rgba(9, 64, 103, 0.12);
  --ib-shadow-badge: 0 2px 8px rgba(9, 64, 103, 0.14);
  /* 弹窗半透明深海蓝遮罩与不透明纯白底 */
  --ib-modal-backdrop: rgba(9, 64, 103, 0.42);
  --ib-modal-surface: #fffffe;

  --ib-btn-sec-bg: linear-gradient(180deg, #fffffe 0%, #edf6fe 100%);
  --ib-btn-ghost-bg: linear-gradient(180deg, #edf6fe 0%, #d8eefe 100%);
  --ib-btn-border: rgba(9, 64, 103, 0.18);

  /* 压舱横幅/站头/双图表改用深海蓝描边 + 轻白雾底 */
  --ib-ink-frame: #094067;
  --ib-ink-frame-bg: rgba(255, 255, 254, 0.92);
  --ib-hook-bar-bg: rgba(255, 255, 254, 0.92);
  --ib-hook-bar-border: #094067;
  --ib-hook-bar-shadow: 0 6px 18px -6px rgba(9, 64, 103, 0.12), 0 2px 5px -1px rgba(9, 64, 103, 0.06);
  --ib-hook-chip-bg: rgba(216, 238, 254, 0.65);
  --ib-hook-chip-bg-hover: rgba(144, 180, 206, 0.35);
  --ib-hook-chip-border: rgba(9, 64, 103, 0.15);
  --ib-hook-chip-ink: #094067;
  --ib-hook-chip-danger-bg: var(--ib-status-danger-fill);
  --ib-hook-chip-danger-ink: var(--ib-on-danger);
  --ib-hook-chip-warn-bg: var(--ib-status-warn-fill);
  --ib-hook-chip-warn-ink: var(--ib-on-warn);
  --ib-hook-chip-ok-bg: var(--ib-status-ok-soft);
  --ib-hook-chip-ok-ink: var(--ib-on-ok);
  --ib-hook-sim-bg: rgba(216, 238, 254, 0.6);
  --ib-hook-sim-ink: #5f6c7b;

  /* 雾化玻璃分段控件（通透浅蓝轨 + 晴空蓝滑块） */
  --ib-glass-seg-bg: linear-gradient(155deg, rgba(255, 255, 254, 0.72) 0%, rgba(216, 238, 254, 0.42) 55%, rgba(255, 255, 254, 0.64) 100%);
  --ib-glass-seg-border: rgba(255, 255, 254, 0.92);
  --ib-glass-seg-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), inset 0 -1px 0 rgba(9, 64, 103, 0.06), 0 8px 22px -8px rgba(9, 64, 103, 0.12), 0 1px 2px rgba(9, 64, 103, 0.05), 0 0 0 1px rgba(9, 64, 103, 0.08);
  --ib-glass-seg-hover: rgba(216, 238, 254, 0.62);
  --ib-glass-thumb-bg: linear-gradient(180deg, #52b5ff 0%, #3da9fc 100%);
  --ib-glass-thumb-ink: #fffffe;
  --ib-glass-thumb-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.34), inset 0 -1px 0 rgba(9, 64, 103, 0.2), 0 5px 14px -3px rgba(61, 169, 252, 0.42);

  /* 单色微缩枪位条（深海蓝空闲、纯白非空闲、珊瑚粉斜纹报错） */
  --ib-mono-idle-fill: #094067;
  --ib-mono-busy-fill: #fffffe;
  --ib-mono-busy-border: rgba(9, 64, 103, 0.26);
  --ib-mono-err-fill: rgba(239, 69, 101, 0.14);
  --ib-mono-err-stripe: rgba(239, 69, 101, 0.55);
  --ib-mono-err-border: #ef4565;

  --ib-text-primary: #094067;
  --ib-text-secondary: #5f6c7b;
  --ib-text-muted: #66788a;

  --ib-accent: #3da9fc;
  --ib-accent-hover: #094067;
  --ib-accent-soft: rgba(61, 169, 252, 0.14);
  --ib-accent-border: rgba(61, 169, 252, 0.38);
  --ib-on-accent: #fffffe;
  --ib-ink-pill: #3da9fc;
  --ib-ink-pill-hover: #094067;
  --ib-ink-pill-text: #fffffe;
  --ib-bay-sel-border: #3da9fc;
  --ib-bay-sel-ring: rgba(61, 169, 252, 0.2);

  /* 状态色统一映射全站 --status-ok / --status-warn / --status-danger，浅底、描边与圆点均由主色派生（浅/暗自动联动） */
  --ib-status-ok: var(--status-ok);
  --ib-status-ok-fill: color-mix(in srgb, var(--status-ok) 84%, var(--surface-card));
  --ib-status-ok-soft: color-mix(in srgb, var(--status-ok) 11%, transparent);
  --ib-status-ok-border: color-mix(in srgb, var(--status-ok) 26%, transparent);
  --ib-on-ok: color-mix(in srgb, var(--status-ok) 78%, var(--text-primary));

  --ib-status-warn: var(--status-warn);
  --ib-status-warn-fill: color-mix(in srgb, var(--status-warn) 14%, var(--surface-card));
  --ib-status-warn-dot: color-mix(in srgb, var(--status-warn) 78%, var(--surface-card));
  --ib-status-warn-soft: color-mix(in srgb, var(--status-warn) 11%, transparent);
  --ib-status-warn-border: color-mix(in srgb, var(--status-warn) 26%, transparent);
  --ib-on-warn: color-mix(in srgb, var(--status-warn) 76%, var(--text-primary));

  --ib-status-danger: var(--status-danger);
  --ib-status-danger-fill: color-mix(in srgb, var(--status-danger) 12%, var(--surface-card));
  --ib-status-danger-dot: color-mix(in srgb, var(--status-danger) 84%, var(--surface-card));
  --ib-status-danger-soft: color-mix(in srgb, var(--status-danger) 10%, transparent);
  --ib-status-danger-border: color-mix(in srgb, var(--status-danger) 24%, transparent);
  --ib-on-danger: color-mix(in srgb, var(--status-danger) 80%, var(--text-primary));

  --ib-status-sky: #3c6580;
  --ib-status-sky-soft: rgba(60, 101, 128, 0.08);
  --ib-status-violet: #625387;
  --ib-status-violet-soft: rgba(98, 83, 135, 0.08);

  /* 原版 v13 极轻浅色角色晕染 + 透底半透明白板 */



  --ib-scard-hover-bg: #ffffff;
  --ib-bar-track: #e8ecf2;
  --ib-cover-pill-bg: rgba(255, 255, 255, 0.92);
  --ib-cover-pill-text: #141923;
  --ib-cover-pill-border: rgba(15, 23, 42, 0.10);
  --ib-cover-time-text: #4a5568;
  --ib-map-bg: #eef1f5;

  position: absolute;
  inset: 0;
  z-index: 42;
  display: flex;
  overflow: hidden;
  background: var(--ib-surface-page-bg);
  color: var(--ib-text-primary);
  font: 13px/1.5 var(--ib-font-sans);
}

/* 暗夜主题由全站根属性 :root[data-theme="dark"] 统一驱动，整条选择器包在 :global() 内避免 Vue scoped 截断后半段 */
/* 表面、文字、边框主 token 已在根规则映射至全站 var(--*)，暗夜下自动跟随 style.css :root[data-theme="dark"] */
:global(:root[data-theme="dark"] .inbox-v13-shell) {
  --ib-surface-page-bg:
    radial-gradient(ellipse 62% 58% at 4% 4%, rgba(61, 169, 252, 0.22) 0%, transparent 68%),
    radial-gradient(ellipse 62% 58% at 96% 96%, rgba(239, 69, 101, 0.14) 0%, transparent 68%),
    #071e30;
  --ib-surface-panel: rgba(11, 42, 66, 0.82);
  --ib-popover-bg: #0b2a42;

  --ib-sidebar-glass-bg: rgba(11, 42, 66, 0.78);
  --ib-sidebar-glass-border: rgba(144, 180, 206, 0.22);
  --ib-sidebar-chrome-bg: rgba(16, 53, 82, 0.62);
  --ib-sidebar-card-bg: rgba(11, 42, 66, 0.88);

  --ib-rail-bg: rgba(11, 42, 66, 0.76);
  --ib-rail-hover: rgba(61, 169, 252, 0.2);
  --ib-rail-active-bg: #3da9fc;
  --ib-rail-active-ring: rgba(61, 169, 252, 0.42);
  --ib-rail-border: rgba(144, 180, 206, 0.18);
  --ib-rail-ink: #90b4ce;
  --ib-rail-ink-hover: #fffffe;
  --ib-rail-ink-active: #094067;
  --ib-brand-charge: #fffffe;
  --ib-brand-bolt: #3da9fc;
  --ib-brand-link: #90b4ce;

  --ib-shadow-sidebar: 0 14px 32px -8px rgba(4, 19, 31, 0.6), inset 0 1px 0 rgba(216, 238, 254, 0.08);
  --ib-shadow-card: 0 6px 18px -3px rgba(4, 19, 31, 0.56), 0 2px 5px rgba(4, 19, 31, 0.36);
  --ib-shadow-wing-item: 0 2px 7px -2px rgba(4, 19, 31, 0.38), 0 1px 2px rgba(4, 19, 31, 0.24);
  --ib-shadow-item: 0 3px 10px -2px rgba(4, 19, 31, 0.46), 0 1px 2px rgba(4, 19, 31, 0.3);
  --ib-shadow-btn: 0 3px 8px -1px rgba(4, 19, 31, 0.48), inset 0 1px 0 rgba(216, 238, 254, 0.1);
  --ib-shadow-float: 0 14px 32px rgba(4, 19, 31, 0.58), 0 3px 8px rgba(4, 19, 31, 0.38);
  --ib-shadow-popover: 0 18px 44px rgba(4, 19, 31, 0.72), 0 2px 8px rgba(4, 19, 31, 0.46);
  --ib-shadow-cta: 0 6px 18px -4px rgba(61, 169, 252, 0.38);
  --ib-shadow-badge: 0 2px 10px rgba(4, 19, 31, 0.46);
  --ib-modal-backdrop: rgba(4, 19, 31, 0.66);
  --ib-modal-surface: #0b2a42;

  --ib-btn-sec-bg: linear-gradient(180deg, #103552 0%, #0b2a42 100%);
  --ib-btn-ghost-bg: linear-gradient(180deg, #103552 0%, #092236 100%);
  --ib-btn-border: rgba(144, 180, 206, 0.32);

  --ib-ink-frame: rgba(216, 238, 254, 0.34);
  --ib-ink-frame-bg: rgba(11, 42, 66, 0.9);
  --ib-hook-bar-bg: rgba(11, 42, 66, 0.9);
  --ib-hook-bar-border: rgba(216, 238, 254, 0.34);
  --ib-hook-bar-shadow: 0 10px 26px -6px rgba(4, 19, 31, 0.56), 0 2px 6px rgba(4, 19, 31, 0.36);
  --ib-hook-chip-bg: rgba(216, 238, 254, 0.1);
  --ib-hook-chip-bg-hover: rgba(216, 238, 254, 0.18);
  --ib-hook-chip-border: rgba(144, 180, 206, 0.24);
  --ib-hook-chip-ink: #fffffe;
  --ib-hook-sim-bg: rgba(216, 238, 254, 0.08);
  --ib-hook-sim-ink: #90b4ce;

  --ib-glass-seg-bg: linear-gradient(155deg, rgba(24, 68, 102, 0.62) 0%, rgba(11, 42, 66, 0.46) 55%, rgba(16, 53, 82, 0.54) 100%);
  --ib-glass-seg-border: rgba(144, 180, 206, 0.26);
  --ib-glass-seg-shadow: inset 0 1px 0 rgba(216, 238, 254, 0.14), inset 0 -1px 0 rgba(0, 0, 0, 0.34), 0 8px 22px -6px rgba(4, 19, 31, 0.56), 0 0 0 1px rgba(144, 180, 206, 0.16);
  --ib-glass-seg-hover: rgba(216, 238, 254, 0.12);
  --ib-glass-thumb-bg: linear-gradient(180deg, #56b7ff 0%, #3da9fc 100%);
  --ib-glass-thumb-ink: #094067;
  --ib-glass-thumb-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.32), 0 0 0 1px rgba(61, 169, 252, 0.42), 0 5px 16px -3px rgba(61, 169, 252, 0.42);

  --ib-mono-idle-fill: #d8eefe;
  --ib-mono-busy-fill: #071e30;
  --ib-mono-busy-border: rgba(144, 180, 206, 0.32);
  --ib-mono-err-fill: rgba(239, 69, 101, 0.22);
  --ib-mono-err-stripe: rgba(239, 69, 101, 0.65);
  --ib-mono-err-border: #ef4565;

  --ib-accent: #3da9fc;
  --ib-accent-hover: #5cb9ff;
  --ib-accent-soft: rgba(61, 169, 252, 0.18);
  --ib-accent-border: rgba(61, 169, 252, 0.42);
  --ib-on-accent: #094067;
  --ib-ink-pill: #3da9fc;
  --ib-ink-pill-hover: #5cb9ff;
  --ib-ink-pill-text: #094067;
  --ib-bay-sel-border: #3da9fc;
  --ib-bay-sel-ring: rgba(61, 169, 252, 0.26);

  --ib-status-sky: #90b4ce;
  --ib-status-sky-soft: rgba(144, 180, 206, 0.16);
  --ib-status-violet: #d8eefe;
  --ib-status-violet-soft: rgba(216, 238, 254, 0.12);




  --ib-scard-hover-bg: var(--surface-subtle);
  --ib-bar-track: var(--surface-subtle);
  --ib-cover-pill-bg: rgba(22, 22, 25, 0.90);
  --ib-cover-pill-text: var(--text-primary);
  --ib-cover-pill-border: rgba(255, 255, 255, 0.14);
  --ib-cover-time-text: var(--text-secondary);
  --ib-map-bg: var(--surface-page);
}

/* 键盘焦点环：覆盖收件箱内所有可聚焦控件（搜索框由外层容器统一描环），避免装饰性元素获焦 */
.inbox-v13-shell :deep(:is(button, a, input:not(.ib-search-input), select, textarea, [role="tab"], [role="button"], [tabindex]:not([tabindex="-1"])):focus-visible) {
  outline: 2px solid var(--ib-accent);
  outline-offset: 2px;
}

.ib-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
}

.ib-sp {
  flex: 1;
}

/* ==================== 供子组件共用的高频视觉原子 ==================== */
.inbox-v13-shell :deep(.ib-num) {
  font-family: var(--ib-font-mono);
  font-variant-numeric: tabular-nums;
}

.inbox-v13-shell :deep(.ib-ico) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.inbox-v13-shell :deep(.ib-dot) {
  width: 7px;
  height: 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-text-muted);
  display: inline-block;
  flex: none;
}

.inbox-v13-shell :deep(.ib-dot.ok) { background: var(--ib-status-ok-fill); }
.inbox-v13-shell :deep(.ib-dot.warn) { background: var(--ib-status-warn-dot); }
.inbox-v13-shell :deep(.ib-dot.danger) { background: var(--ib-status-danger-dot); }
.inbox-v13-shell :deep(.ib-dot.sky) { background: var(--ib-status-sky); }
.inbox-v13-shell :deep(.ib-dot.violet) { background: var(--ib-status-violet); }
.inbox-v13-shell :deep(.ib-dot.accent) { background: var(--ib-accent); }

.inbox-v13-shell :deep(.ib-av) {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  flex: none;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 500;
  background: transparent;
  color: var(--ib-text-muted);
}

.inbox-v13-shell :deep(.ib-av.owner),
.inbox-v13-shell :deep(.ib-av.ops),
.inbox-v13-shell :deep(.ib-av.survey) {
  background: transparent;
  color: var(--ib-text-muted);
}

.inbox-v13-shell :deep(.ib-pill) {
  height: 32px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid var(--ib-btn-border);
  background: var(--ib-btn-sec-bg);
  color: var(--ib-text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: var(--ib-shadow-btn);
  transition: border-color 140ms var(--ib-ease-out), transform 110ms var(--ib-ease-out), box-shadow 140ms var(--ib-ease-out);
}

.inbox-v13-shell :deep(.ib-pill:hover) {
  border-color: var(--ib-border-strong);
  transform: translateY(-0.5px);
  box-shadow: var(--ib-shadow-card);
}

/* 图标工具的提示同时响应鼠标和键盘，整块按钮都可以点。 */
.inbox-v13-shell :deep([data-ib-tip]) {
  position: relative;
}

.inbox-v13-shell :deep([data-ib-tip]:is(:hover, :focus-visible)::after) {
  content: attr(data-ib-tip);
  position: absolute;
  left: 50%;
  top: calc(100% + 7px);
  transform: translateX(-50%);
  z-index: 30;
  padding: 6px 9px;
  border-radius: 6px;
  color: var(--ib-ink-pill-text);
  background: var(--ib-ink-pill);
  font: 550 13px/1.4 var(--ib-font-sans);
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--ib-shadow-float);
}

.inbox-v13-shell :deep(.ib-pill.ghost) { background: var(--ib-btn-ghost-bg); }
.inbox-v13-shell :deep(.ib-pill.icon-only) { width: 32px; height: 32px; padding: 0; }
.inbox-v13-shell :deep(.ib-pill.ink) { background: var(--ib-ink-pill); color: var(--ib-ink-pill-text); border-color: var(--ib-ink-pill); font-weight: 640; }
.inbox-v13-shell :deep(.ib-pill.primary) { background: var(--ib-accent); color: var(--ib-on-accent); border-color: transparent; font-weight: 660; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24), var(--ib-shadow-cta); }
.inbox-v13-shell :deep(.ib-pill.primary:hover) { background: var(--ib-accent-hover); }
.inbox-v13-shell :deep(.ib-pill.soft-danger) { background: var(--ib-status-danger-fill); color: var(--ib-on-danger); }
.inbox-v13-shell :deep(.ib-pill.soft-ok) { color: var(--ib-status-ok); }
.inbox-v13-shell :deep(.ib-pill.sm) { height: 30px; padding: 0 11px; font-size: 12px; border-radius: 8px; }
.inbox-v13-shell :deep(.ib-pill.xs) { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 8px; }

.inbox-v13-shell :deep(.ib-seg) {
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

.inbox-v13-shell :deep(.ib-seg button) {
  height: 29px;
  padding: 0 11px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out);
}

.inbox-v13-shell :deep(.ib-seg button:hover:not(.on)) {
  color: var(--ib-text-primary);
  background: var(--ib-glass-seg-hover);
}

.inbox-v13-shell :deep(.ib-seg button.on) {
  background: var(--ib-glass-thumb-bg);
  color: var(--ib-glass-thumb-ink);
  font-weight: 660;
  box-shadow: var(--ib-glass-thumb-shadow);
}

.inbox-v13-shell :deep(.ib-panel-box) {
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-card);
  box-shadow: var(--ib-shadow-card);
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.inbox-v13-shell :deep(.ib-panel-hd) {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--ib-border-hairline);
  flex-wrap: wrap;
}

.inbox-v13-shell :deep(.ib-panel-hd h2) {
  margin: 0;
  font-size: 14px;
  font-weight: 720;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.inbox-v13-shell :deep(.ib-sub) {
  color: var(--ib-text-muted);
  font-size: 12px;
}

.inbox-v13-shell :deep(.ib-panel-bd) {
  padding: 12px 14px 14px;
}

.inbox-v13-shell :deep(.ib-tag) {
  border: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-control);
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-secondary);
  background: var(--ib-surface-subtle);
  box-shadow: var(--ib-shadow-item);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.inbox-v13-shell :deep(.ib-tag.danger) { color: var(--ib-status-danger); background: var(--ib-status-danger-soft); border-color: var(--ib-status-danger-border); }
.inbox-v13-shell :deep(.ib-tag.warn) { color: var(--ib-status-warn); background: var(--ib-status-warn-soft); border-color: var(--ib-status-warn-border); }
.inbox-v13-shell :deep(.ib-tag.ok) { color: var(--ib-status-ok); background: var(--ib-status-ok-soft); border-color: var(--ib-status-ok-border); }
.inbox-v13-shell :deep(.ib-tag.accent) { color: var(--ib-accent); background: var(--ib-accent-soft); border-color: var(--ib-accent-border); }

.inbox-v13-shell :deep(.ib-empty) {
  color: var(--ib-text-muted);
  padding: 32px 18px;
  text-align: center;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}

.inbox-v13-shell :deep(.ib-empty-ico) {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  display: grid;
  place-items: center;
  margin-bottom: 2px;
}

.inbox-v13-shell :deep(.ib-empty-title) {
  font-size: 13.5px;
  font-weight: 680;
  color: var(--ib-text-primary);
}

.inbox-v13-shell :deep(.ib-empty-desc) {
  font-size: 12px;
  color: var(--ib-text-muted);
  max-width: 360px;
  line-height: 1.5;
}

.inbox-v13-shell :deep(.ib-empty-acts) {
  margin-top: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* 滚动容器底部 24px 渐隐遮罩：滚到底部或未溢出时移除 has-bottom-fade，确保末条内容完整清晰 */
.inbox-v13-shell :deep(.ib-scroll-fade.has-bottom-fade),
.ib-scroll-fade.has-bottom-fade {
  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0, #000 calc(100% - 24px), transparent 100%);
}

.inbox-v13-shell :deep(.ib-pop-menu) {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  min-width: 212px;
  padding: 5px;
  border-radius: 14px;
  background: var(--ib-popover-bg);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-popover);
  z-index: 65;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.inbox-v13-shell :deep(.ib-pop-menu.is-left) {
  left: 0;
  right: auto;
  min-width: 174px;
}

.inbox-v13-shell :deep(.ib-mi) {
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-control);
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ib-text-primary);
  cursor: pointer;
}

.inbox-v13-shell :deep(.ib-mi:hover),
.inbox-v13-shell :deep(.ib-mi.is-cur) {
  background: var(--ib-surface-subtle);
}

.inbox-v13-shell :deep(.ib-mi.is-cur) {
  font-weight: 660;
}

.inbox-v13-shell :deep(.ib-mi small) {
  margin-left: auto;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.inbox-v13-shell :deep(.ib-msep) {
  height: 1px;
  background: var(--ib-border-hairline);
  margin: 4px 6px;
}

.inbox-v13-shell :deep(.ib-mcap) {
  font-size: 12px;
  color: var(--ib-text-muted);
  padding: 4px 10px 2px;
  font-weight: 640;
}

.inbox-v13-shell :deep(.is-flash-confirm) {
  animation: ibRowFlash 680ms var(--ib-ease-out) both;
}

@keyframes ibRowFlash {
  0% { box-shadow: 0 0 0 2px var(--ib-ink-pill), var(--ib-shadow-float); }
  100% { box-shadow: var(--ib-shadow-card); }
}

/* ==================== 1. 左侧浮动双层 2 级侧边栏（60px 图标轨 + 232px 常驻二级菜单） ==================== */
.ib-nav-sidebar {
  position: relative;
  flex: none;
  margin: var(--ib-sidebar-gap);
  height: calc(100% - var(--ib-sidebar-gap) * 2);
  border-radius: var(--ib-radius-sidebar);
  background: var(--ib-sidebar-glass-bg);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  box-shadow: var(--ib-shadow-sidebar), inset 0 1px 0 var(--ib-sidebar-glass-border), 0 0 0 1px var(--ib-sidebar-glass-border);
  display: flex;
  overflow: hidden;
  z-index: 45;
}

.ib-nav-rail {
  width: var(--ib-rail-w);
  flex: none;
  height: 100%;
  background: var(--ib-rail-bg);
  border-right: 1px solid var(--ib-rail-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 12px 0 14px;
  user-select: none;
  transition: border-color 180ms var(--ib-ease-out);
}

.ib-nav-sidebar.is-collapsed {
  overflow: visible;
}

.ib-nav-sidebar.is-collapsed .ib-nav-rail {
  border-right-color: transparent;
  border-radius: var(--ib-radius-sidebar);
}

.ib-nav-sidebar.is-collapsed :is(.ib-rail-btn, .ib-rail-util, .ib-rail-brand)::after {
  content: attr(title);
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  transform: translateY(-50%) translateX(-4px);
  padding: 5px 10px;
  border-radius: 8px;
  background: var(--ib-text-primary);
  color: var(--ib-surface-card);
  font: 600 12px/1.2 var(--ib-font-sans);
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  box-shadow: var(--ib-shadow-float);
  z-index: 80;
  transition: opacity 140ms var(--ib-ease-out), transform 140ms var(--ib-ease-out);
}

.ib-nav-sidebar.is-collapsed :is(.ib-rail-btn, .ib-rail-util, .ib-rail-brand):is(:hover, :focus-visible)::after {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}

.ib-rail-brand {
  position: relative;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-rail-border);
  color: var(--ib-brand-bolt);
  display: grid;
  place-items: center;
  margin-bottom: 14px;
  box-shadow: var(--ib-shadow-card);
  cursor: pointer;
  transition: background-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out), transform 110ms var(--ib-ease-out);
}

.ib-rail-brand-bolt {
  width: 14px;
  height: 18px;
  display: block;
}

.ib-rail-brand:hover {
  background: var(--ib-rail-active-bg);
  color: var(--ib-rail-ink-active);
  border-color: transparent;
}

.ib-rail-brand:active {
  transform: scale(0.95);
}

.ib-rail-modules {
  width: 100%;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
}

.ib-rail-btn {
  position: relative;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 13px;
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--ib-rail-ink);
  cursor: pointer;
}

.ib-rail-btn:hover {
  background: var(--ib-rail-hover);
  color: var(--ib-rail-ink-hover);
}

.ib-rail-btn.on {
  background: var(--ib-rail-active-bg);
  color: var(--ib-rail-ink-active);
  box-shadow: 0 6px 16px -4px var(--ib-rail-active-ring), 0 0 0 1px rgba(255, 255, 255, 0.14);
}

.ib-rail-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-rail-badge-bg);
  color: var(--ib-rail-badge-text);
  font-family: var(--ib-font-mono);
  font-size: 11px;
  font-weight: 720;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 2px solid var(--ib-rail-bg);
}

.ib-rail-btn.on .ib-rail-badge {
  border-color: var(--ib-rail-active-bg);
}

.ib-rail-live {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 8px;
  height: 8px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-status-ok-fill);
  border: 2px solid var(--ib-rail-bg);
}

.ib-rail-live.is-off {
  background: var(--ib-status-warn-dot);
}

.ib-rail-foot {
  width: 100%;
  padding: 10px 6px 0;
  border-top: 1px solid var(--ib-rail-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

.ib-rail-util {
  position: relative;
  width: 42px;
  height: 40px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--ib-rail-ink);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.ib-rail-util:hover {
  background: var(--ib-rail-hover);
  color: var(--ib-rail-ink-hover);
}

.ib-rail-util.on {
  background: var(--ib-rail-active-bg);
  color: var(--ib-rail-ink-active);
  box-shadow: 0 6px 16px -4px var(--ib-rail-active-ring), 0 0 0 1px rgba(255, 255, 255, 0.14);
}

/* 第二层导航：常驻 232px 二级菜单栏（透明继承外框雾化玻璃，支持平滑折叠） */
.ib-nav-panel {
  width: var(--ib-panel-w);
  flex: none;
  height: 100%;
  background: transparent;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: width 220ms var(--ib-ease-drawer);
}

.ib-nav-panel.is-collapsed {
  width: 0;
}

.ib-nav-panel-inner {
  width: var(--ib-panel-w);
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.ib-nav-panel .ib-panel-hd {
  height: var(--ib-topbar-h);
  flex: none;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--ib-border-hairline);
  background: var(--ib-sidebar-chrome-bg);
  display: flex;
  align-items: center;
  gap: 6px;
}

.ib-panel-hd-title {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 14px;
  font-weight: 720;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-panel-hd-meta {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  white-space: nowrap;
}

.ib-panel-hd-meta.ok { background: var(--ib-status-ok-soft); border-color: transparent; color: var(--ib-status-ok); }
.ib-panel-hd-meta.danger { background: var(--ib-status-danger-soft); border-color: transparent; color: var(--ib-status-danger); }

.ib-panel-fold-btn {
  margin-left: auto;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--ib-radius-control);
  background: transparent;
  color: var(--ib-text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
  flex: none;
}

.ib-panel-fold-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-sub-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.ib-panel-foot {
  height: var(--ib-dock-h);
  flex: none;
  padding: 0 10px;
  border-top: 1px solid var(--ib-border-hairline);
  background: var(--ib-sidebar-chrome-bg);
  display: flex;
  align-items: center;
}

.ib-bridge-foot-btn {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--ib-radius-control);
  background: transparent;
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-secondary);
  cursor: pointer;
}

.ib-bridge-foot-btn:hover {
  background: var(--ib-sidebar-card-bg);
  color: var(--ib-text-primary);
}

.ib-foot-idle {
  white-space: nowrap;
}

.ib-foot-tag {
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-status-ok);
  white-space: nowrap;
}

.ib-foot-tag.is-off {
  color: var(--ib-status-warn);
}

.ib-panel-kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  overflow: hidden;
}

.ib-pk-cell {
  padding: 8px 4px;
  border: 0;
  border-right: 1px solid var(--ib-border-hairline);
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  text-align: center;
  cursor: pointer;
  transition: background-color 140ms var(--ib-ease-out);
}

.ib-pk-cell:last-child {
  border-right: 0;
}

.ib-pk-cell:hover {
  background: var(--ib-surface-subtle);
}

.ib-pk-cell .v {
  font-size: 13.5px;
  font-weight: 620;
  line-height: 1.15;
  color: var(--ib-text-primary);
}

.ib-pk-cell .v small {
  font-size: 11px;
  font-weight: 450;
  color: var(--ib-text-muted);
}

.ib-pk-cell .l {
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ib-pk-cell .l .ib-dot {
  width: 5px;
  height: 5px;
}

.ib-menu-sec {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ib-menu-sec-hd {
  padding: 4px 6px 2px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-muted);
}

.ib-menu-sec-hd button {
  border: 0;
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  color: var(--ib-text-secondary);
  padding: 2px 6px;
  border-radius: var(--ib-radius-control);
  cursor: pointer;
}

.ib-menu-sec-hd button:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-menu-btn {
  width: 100%;
  min-height: 30px;
  padding: 4px 8px;
  border-radius: var(--ib-radius-control);
  border: 1px solid transparent;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--ib-text-secondary);
  text-align: left;
  font-size: 12px;
  font-weight: 480;
  cursor: pointer;
  transition: background-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out);
}

.ib-menu-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-menu-btn.on {
  background: var(--ib-surface-card);
  border-color: var(--ib-border-hairline);
  color: var(--ib-text-primary);
  font-weight: 600;
  box-shadow: var(--ib-shadow-card);
}

.ib-m-text {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
}

.ib-m-main {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-menu-cnt {
  margin-left: auto;
  padding: 0 2px;
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  font-family: var(--ib-font-mono);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--ib-text-muted);
  white-space: nowrap;
  flex: none;
}

.ib-menu-cnt.is-zero { color: var(--ib-text-muted); opacity: 0.6; }
.ib-menu-cnt.sealed { padding: 1px 6px; border-radius: 5px; background: var(--ib-status-danger-soft); color: var(--ib-status-danger); font-weight: 600; }
.ib-menu-cnt.hot { color: var(--ib-status-danger); font-weight: 560; }
.ib-menu-cnt.issue { color: var(--ib-status-violet); font-weight: 560; }
.ib-menu-cnt.warn { color: var(--ib-status-warn); font-weight: 540; }
.ib-menu-cnt.muted { color: var(--ib-text-muted); }
.ib-menu-cnt.ok { color: var(--ib-text-muted); }

/* 重点站点按异常类型中性抽屉分组（去彩色底纹洗屏，保持极简线条层级） */
.ib-watch-drawer {
  border-radius: var(--ib-radius-inner);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  margin-bottom: 6px;
  overflow: hidden;
}

.ib-watch-drawer-hd {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 8px;
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 580;
  text-align: left;
  transition: background-color 140ms var(--ib-ease-out);
}

.ib-watch-drawer-hd:hover {
  background: var(--ib-surface-subtle);
}

.ib-wd-ico {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--ib-text-muted);
}

.ib-watch-drawer.is-fault .ib-wd-ico { color: var(--ib-status-danger); }
.ib-watch-drawer.is-issue .ib-wd-ico { color: var(--ib-status-violet); }
.ib-watch-drawer.is-blocked .ib-wd-ico { color: var(--ib-status-warn); }

.ib-wd-lbl {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-wd-cnt {
  font-size: 11.5px;
  font-weight: 520;
  color: var(--ib-text-muted);
}

.ib-wd-chev {
  color: var(--ib-text-muted);
  flex: none;
  transition: transform 160ms var(--ib-ease-out);
}

.ib-wd-chev.is-open {
  transform: rotate(180deg);
}

.ib-watch-drawer-body {
  padding: 3px 4px 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border-top: 1px solid var(--ib-border-hairline);
}

.ib-menu-btn.on .ib-menu-cnt {
  color: var(--ib-text-primary);
}

.ib-mini-empty {
  padding: 10px 6px;
  text-align: center;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-bridge-card {
  padding: 9px 10px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-item);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ib-bridge-card-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-text-primary);
}

.ib-bridge-card-sub {
  font-size: 12px;
  color: var(--ib-text-secondary);
  line-height: 1.45;
}

/* ==================== 2. 中央工作区（48px 浮动顶栏 + 独立滚动主区） ==================== */
.ib-workspace {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container-type: inline-size;
  container-name: ibwork;
}

.ib-topbar {
  height: var(--ib-topbar-h);
  flex: none;
  margin: var(--ib-sidebar-gap) 6px 0 6px;
  padding: 0 14px;
  border-radius: var(--ib-radius-sidebar);
  background: var(--ib-sidebar-glass-bg);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  box-shadow: var(--ib-shadow-sidebar), inset 0 1px 0 var(--ib-sidebar-glass-border), 0 0 0 1px var(--ib-sidebar-glass-border);
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 35;
}

.ib-brand-crumb {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 112px;
  white-space: nowrap;
  flex: 1 1 160px;
  overflow: hidden;
}

.ib-brand-word {
  flex: none;
  border: 0;
  background: transparent;
  padding: 0;
  display: inline-flex;
  align-items: center;
  font-family: var(--ib-font-display);
  font-size: 15.5px;
  line-height: 1;
  letter-spacing: -0.028em;
  user-select: none;
  cursor: pointer;
}

.ib-brand-charge {
  font-weight: 800;
  color: var(--ib-brand-charge);
}

.ib-brand-bolt {
  width: 10.5px;
  height: 14px;
  margin: 0 1.5px;
  color: var(--ib-brand-bolt);
  flex-shrink: 0;
  transform: translateY(0.5px);
}

.ib-brand-link {
  color: var(--ib-brand-link);
  font-weight: 500;
}

.ib-crumb-sep {
  flex: none;
  color: var(--ib-border-strong);
  font-size: 13px;
}

.ib-crumb-btn {
  flex: none;
  height: 26px;
  padding: 0 6px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-control);
  font-size: 12.5px;
  font-weight: 580;
  color: var(--ib-text-secondary);
  cursor: pointer;
}

.ib-crumb-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-crumb-cur {
  min-width: 0;
  font-size: 12.5px;
  font-weight: 680;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-search {
  flex: 0 1 200px;
  max-width: 260px;
  min-width: 96px;
  height: 33px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 7px 0 9px;
  background: var(--ib-sidebar-card-bg);
  border: 1px solid var(--ib-btn-border);
  border-radius: var(--ib-radius-control);
  box-shadow: var(--ib-shadow-item);
}

@container ibwork (max-width: 720px) {
  .ib-kbd {
    display: none;
  }
  .ib-search {
    flex: 0 1 136px;
    min-width: 88px;
  }
  .ib-topbar .ib-pill {
    padding: 0 8px;
    font-size: 12px;
  }
}

.ib-search:focus-within {
  background: var(--ib-surface-card);
  border-color: var(--ib-accent);
  box-shadow: 0 0 0 3px var(--ib-accent-soft);
}

.ib-search:has(input:focus-visible) {
  outline: 2px solid var(--ib-accent);
  outline-offset: 2px;
}

.ib-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  font-size: 12.5px;
  color: var(--ib-text-primary);
}

.ib-search input:focus {
  outline: none;
}

.ib-search-clear {
  width: 22px;
  height: 22px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-pill);
  color: var(--ib-text-muted);
  cursor: pointer;
}

.ib-kbd {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  border-radius: 6px;
  padding: 0 6px;
}

.ib-acts {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.ib-menu-wrap {
  position: relative;
}

.ib-workspace-body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.inbox-v13-shell.is-map-fullscreen .ib-workspace-body {
  padding: 0;
}

.inbox-v13-shell.is-map-fullscreen :deep(.ib-panel-bd.is-fs-bd) {
  padding: 0;
}

.ib-main-stage {
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-y: auto;
  padding: 10px 6px 24px 6px;
  display: flex;
  flex-direction: column;
  gap: 13px;
  container-type: inline-size;
  container-name: ibstage;
}

.inbox-v13-shell.is-map-fullscreen .ib-main-stage {
  padding: 0;
  overflow: hidden;
  gap: 0;
}

/* 原版 v13 顶部值班结论条：以黑色边框替代黑底，保留原版胶囊结构与雾化通透感 */
.ib-hook-banner {
  flex: none;
  padding: 7px 12px;
  border-radius: 15px;
  background: var(--ib-hook-bar-bg);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  border: 1.5px solid var(--ib-hook-bar-border);
  box-shadow: var(--ib-hook-bar-shadow);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  overflow: hidden;
}

.ib-hook-clauses {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.ib-hook-sep {
  display: none;
}

.ib-hook-right .ib-hook-sep {
  display: inline-block;
  width: 1px;
  height: 12px;
  background: var(--ib-border-hairline);
  margin: 0 3px;
  flex: none;
}

.ib-hook-clause {
  height: 27px;
  padding: 0 10px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-hook-chip-bg);
  border: 1px solid var(--ib-hook-chip-border);
  color: var(--ib-hook-chip-ink);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-hook-clause .ib-dot {
  width: 6px;
  height: 6px;
}

button.ib-hook-clause {
  cursor: pointer;
}

button.ib-hook-clause:hover {
  background: var(--ib-hook-chip-bg-hover);
  border-color: var(--ib-border-strong);
  transform: translateY(-0.5px);
}

.ib-hook-clause.is-danger { background: var(--ib-hook-chip-danger-bg); color: var(--ib-hook-chip-danger-ink); }
.ib-hook-clause.is-warn { background: var(--ib-hook-chip-warn-bg); color: var(--ib-hook-chip-warn-ink); }
.ib-hook-clause.is-ok { background: var(--ib-hook-chip-ok-bg); color: var(--ib-hook-chip-ok-ink); }
.ib-hook-clause.is-muted-link { background: var(--ib-hook-sim-bg); color: var(--ib-hook-sim-ink); }

.ib-hook-right {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.ib-hook-idle {
  font-size: 12px;
  font-weight: 540;
  color: var(--ib-text-muted);
  padding: 0 4px;
  white-space: nowrap;
}

.ib-hook-sse-btn {
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 560;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  cursor: pointer;
}

.ib-hook-sse-btn .ib-dot {
  width: 6px;
  height: 6px;
}

.ib-hook-sse-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-hook-sse-btn.is-off {
  color: var(--ib-status-warn);
}

/* ==================== 3. Design System 三段式总览主舞台 ==================== */
.ds-stage-overview {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: calc(14px * var(--ds-density, 1));
  min-width: 0;
}

.ds-stage-overview.is-map-fs,
.ds-stage-mid.is-map-fs,
.ds-stage-mid-left.is-map-fs {
  flex: 1;
  min-height: 0;
  height: 100%;
  gap: 0;
}

.ds-stage-mid.is-map-fs {
  display: flex;
  flex-direction: column;
}

.ds-stage-mid {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  gap: calc(14px * var(--ds-density, 1));
  align-items: start;
  min-width: 0;
}

.ds-stage-mid.is-single {
  grid-template-columns: minmax(0, 1fr);
}

/* 固定中段高度：底表位置不随上方面板内容增减而跳动；中左中右严格等高齐底 */
.ds-stage-mid.is-fixed {
  height: var(--ds-mid-height, 500px);
  min-height: 0;
  grid-template-columns: calc(var(--ds-split-pct, 58%) - 5px) 10px minmax(0, 1fr);
  gap: 0;
  align-items: stretch;
}

.ds-stage-mid.is-fixed > .ds-stage-mid-left,
.ds-stage-mid.is-fixed > .ds-stage-mid-right {
  height: 100%;
  min-height: 0;
}

.ds-stage-overview:not(.is-map-fs) > .ds-stage-feed {
  flex: none;
  height: var(--ds-feed-height, 300px);
  min-height: 0;
}

.ds-stage-mid-left,
.ds-stage-mid-right,
.ds-stage-feed {
  min-width: 0;
  min-height: 0;
}

.ds-stage-mid-left {
  display: flex;
  flex-direction: column;
  gap: calc(8px * var(--ds-density, 1));
  overflow: hidden;
}

/* ==================== 三段式面板拖拽手柄 ==================== */
.ds-resize-v,
.ds-resize-h {
  position: relative;
  touch-action: none;
  z-index: 2;
}

.ds-resize-v {
  min-width: 0;
  height: 100%;
  cursor: col-resize;
}

.ds-resize-v::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 3px;
  height: 44px;
  border-radius: 999px;
  background: var(--ds-border-strong, var(--ib-border-strong, rgba(24, 24, 27, 0.18)));
  transform: translate(-50%, -50%);
  transition: background-color 140ms ease-out, height 140ms ease-out;
}

.ds-resize-v:hover::after,
.ds-resize-v.is-active::after {
  height: 76px;
  background: var(--ds-accent, var(--ib-accent, #2563eb));
}

.ds-resize-h {
  flex: none;
  height: 10px;
  margin-block: calc(-8px * var(--ds-density, 1));
  cursor: row-resize;
}

.ds-resize-h::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  width: 56px;
  height: 3px;
  border-radius: 999px;
  background: var(--ds-border-strong, var(--ib-border-strong, rgba(24, 24, 27, 0.18)));
  transform: translate(-50%, -50%);
  transition: background-color 140ms ease-out, width 140ms ease-out;
}

.ds-resize-h:hover::after,
.ds-resize-h.is-active::after {
  width: 96px;
  background: var(--ds-accent, var(--ib-accent, #2563eb));
}

.ds-matrix-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(7px * var(--ds-density, 1)) calc(12px * var(--ds-density, 1));
  border: 1px solid var(--ds-border, var(--ib-border-hairline));
  border-radius: var(--ds-radius-control, 8px);
  background: var(--ds-surface, var(--ib-surface-card));
  color: var(--ds-text-2, var(--ib-text-secondary));
  font-size: calc(12px * var(--ds-font-scale, 1));
}

.ds-mf-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-mf-reset {
  flex: none;
  padding: 3px 8px;
  border: 1px solid var(--ds-border-strong, var(--ib-border-strong));
  border-radius: var(--ds-radius-pill, 999px);
  background: transparent;
  color: var(--ds-accent, var(--ib-accent));
  font: inherit;
  font-size: calc(11px * var(--ds-font-scale, 1));
  font-weight: 550;
  cursor: pointer;
}

.ds-mf-reset:hover {
  background: var(--ds-accent-soft, var(--ib-accent-soft));
}

/* 窄屏安全降级：纵排且左右各自固定高度独立滚动，不溢出 */
@container ibstage (max-width: 1100px) {
  .ds-stage-mid,
  .ds-stage-mid.is-fixed {
    height: auto;
    min-height: 0;
    grid-template-columns: minmax(0, 1fr);
    gap: calc(10px * var(--ds-density, 1));
  }

  .ds-stage-mid .ds-resize-v { display: none; }

  .ds-stage-mid.is-fixed > .ds-stage-mid-left,
  .ds-stage-mid.is-fixed > .ds-stage-mid-right {
    height: var(--ds-mid-height, 500px);
    min-height: 0;
  }
}

.ib-main-stage > :deep(:has(> .ib-empty-plain)) {
  flex: 1 0 auto;
}

.inbox-v13-shell :deep(.ib-empty-plain) {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 18px 10px;
  color: var(--ib-text-secondary);
  text-align: center;
  overflow-wrap: anywhere;
  font-size: 15px;
  line-height: 1.5;
}

.inbox-v13-shell :deep(.ib-empty-plain strong) {
  font-weight: 500;
}

.inbox-v13-shell :deep(.ib-empty-plain .ib-empty-acts) {
  margin: 0;
}

.inbox-v13-shell :deep(.ib-empty-plain button) {
  padding: 3px 5px;
  border: 0;
  background: none;
  color: inherit;
  font-size: 13px;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.inbox-v13-shell :deep(.ib-empty-plain button:hover) {
  color: var(--ib-text-primary);
}

/* 动效降级：系统开启减少动态效果时取消位移/缩放动画，保留状态切换的即时视觉反馈 */
@media (prefers-reduced-motion: reduce) {
  .inbox-v13-shell,
  .inbox-v13-shell :deep(*),
  .inbox-v13-shell :deep(*::before),
  .inbox-v13-shell :deep(*::after) {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }

  .inbox-v13-shell :deep(.ib-scard:hover),
  .inbox-v13-shell :deep(.ib-pill:hover),
  .inbox-v13-shell :deep(.ib-bay-tile:hover),
  .inbox-v13-shell :deep(.ib-hook-clause:hover),
  .inbox-v13-shell :deep(.ib-rail-brand:active),
  .inbox-v13-shell :deep(.ib-qst-btn:active) {
    transform: none !important;
  }
}
</style>
