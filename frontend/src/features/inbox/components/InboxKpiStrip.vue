<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import DsIcon from './DsIcon.vue'
import { DEMO_GUIDED_STEPS } from '../models/inboxWorkflowModel.js'

// 顶部区：标题操作栏（全局唯一 面板调优/导出/演练 入口）+ 全区/选中站滑动切换 + 4 格实心亮色图标 KPI 卡。
// 所有缺失值均显示 —，只有真实数值（含 0）才展示，严守 null !== 0。
const props = defineProps({
  overviewSummary: {
    type: Object,
    default: () => ({}),
  },
  taskStats: {
    type: Object,
    default: () => ({}),
  },
  mobileCounts: {
    type: Object,
    default: () => ({}),
  },
  impactCount: {
    type: Number,
    default: 0,
  },
  syncLabel: {
    type: String,
    default: '',
  },
  activeRoleLabel: {
    type: String,
    default: '',
  },
  hiddenCards: {
    type: Array,
    default: () => [],
  },
  showCards: {
    type: Boolean,
    default: true,
  },
  kpiScope: {
    type: String,
    default: 'network', // 'network' | 'station'
  },
  selectedStationSnapshot: {
    type: Object,
    default: null,
  },
  selectedStationExplicit: {
    type: Boolean,
    default: false,
  },
  selectedStationStats: {
    type: Object,
    default: () => ({}),
  },
  demoActive: {
    type: Boolean,
    default: false,
  },
  demoStep: {
    type: Number,
    default: 0,
  },
  demoTarget: {
    type: Object,
    default: null,
  },
  // 合并顶栏模式：把品牌/面包屑/状态徽标/范围滑块/搜索框/右侧操作整合为唯一单行。
  mergedHeader: {
    type: Boolean,
    default: false,
  },
  searchQuery: {
    type: String,
    default: '',
  },
  crumbLabel: {
    type: String,
    default: '',
  },
  mobileRecords: {
    type: Array,
    default: () => [],
  },
  stationSnapshots: {
    type: Array,
    default: () => [],
  },
})

const emit = defineEmits([
  'open-customizer',
  'export-snapshot',
  'run-sim',
  'demo-step',
  'clear-sim',
  'kpi-click',
  'toggle-card',
  'restore-cards',
  'update:kpiScope',
  'update:searchQuery',
  'go-home',
  'go-triage',
  'open-record',
  'open-station',
  'select-app-tab',
])

const SIM_EVENT_BTNS = [
  { key: 'step1', dot: 'danger', name: '① 模拟车主报错封枪', side: '步骤 1', step: 1 },
  { key: 'step2', dot: 'accent', name: '② 查看服务页联动变化', side: '步骤 2', step: 2 },
  { key: 'step3', dot: 'ok', name: '③ 模拟派单回执并恢复', side: '步骤 3', step: 3 },
  { key: 'pack', dot: 'warn', name: '批量演练包（多站场景）', side: '扩展' },
]

function triggerDemoStep(stepNum) {
  simMenuOpen.value = false
  emit('demo-step', stepNum)
}

// 4 张 KPI 卡片元信息：采用亮色实心圆角底 + 白色线性图标（蓝/绿/橙/紫）。
const CARD_META = [
  {
    key: 'stations',
    label: '站点运行态势',
    shortLabel: '在线站',
    icon: 'station',
    tone: 'accent',
    slots: [
      { id: 'online', label: '在线站 / 总站' },
      { id: 'abnormal', label: '异常站 / 总站' },
    ],
  },
  {
    key: 'charging',
    label: '实时充电与空闲枪',
    shortLabel: '空闲枪',
    icon: 'bolt',
    tone: 'ok',
    slots: [
      { id: 'guns', label: '空闲枪 / 总枪' },
      { id: 'load', label: '实时负载' },
    ],
  },
  {
    key: 'mobile',
    label: '移动端待处置回传',
    shortLabel: '待处置',
    icon: 'send',
    tone: 'warn',
    slots: [
      { id: 'open', label: '未闭环回传数' },
      { id: 'unread', label: '未读回传数' },
    ],
  },
  {
    key: 'dispatch',
    label: '协同派单与联动影响',
    shortLabel: '待派单',
    icon: 'wrench',
    tone: 'violet',
    slots: [
      { id: 'assign', label: '待委派数' },
      { id: 'impact', label: '影响覆盖' },
    ],
  },
]

const DEFAULT_SLOTS = {
  stations: 'online',
  charging: 'guns',
  mobile: 'open',
  dispatch: 'assign',
}

const slotByCard = ref({ ...DEFAULT_SLOTS })
const openMenuKey = ref('')
const simMenuOpen = ref(false)
const simMenuRef = ref(null)
const capsulesRef = ref(null)
const searchInputRef = ref(null)
// 胶囊悬浮详情浮层态：hover 预览，点击固定；卸载时清理定时器。
const hoveredKpiKey = ref('')
const pinnedKpiKey = ref('')
const mobilePopTab = ref('open') // 'open' | 'unread'
let hoverCloseTimer = null

const activePopKey = computed(() => pinnedKpiKey.value || hoveredKpiKey.value)

function clearHoverTimer() {
  if (hoverCloseTimer !== null) {
    window.clearTimeout(hoverCloseTimer)
    hoverCloseTimer = null
  }
}

function handleCapsuleEnter(key) {
  clearHoverTimer()
  if (pinnedKpiKey.value && pinnedKpiKey.value !== key) return
  hoveredKpiKey.value = key
}

function handleCapsuleLeave() {
  if (pinnedKpiKey.value) return
  clearHoverTimer()
  hoverCloseTimer = window.setTimeout(() => {
    hoveredKpiKey.value = ''
    hoverCloseTimer = null
  }, 160)
}

function handleCapsuleClick(key) {
  clearHoverTimer()
  openMenuKey.value = ''
  simMenuOpen.value = false
  if (pinnedKpiKey.value === key) {
    pinnedKpiKey.value = ''
    hoveredKpiKey.value = ''
    return
  }
  pinnedKpiKey.value = key
  hoveredKpiKey.value = key
}

function closeKpiPopover() {
  clearHoverTimer()
  pinnedKpiKey.value = ''
  hoveredKpiKey.value = ''
}

function recordStageBadge(rec) {
  const raw = String(rec?.raw?.backend?.dispatch_stage || '').toUpperCase()
  if (raw === 'RESOLVED' || rec?.status === 'closed') return { label: '已闭环', cls: 'is-muted' }
  if (raw === 'DISPATCHED') return { label: '已派修', cls: 'is-blue' }
  if (raw === 'ACKED' || rec?.status === 'pending') return { label: '已确认', cls: 'is-warn' }
  if (rec?.flags?.includes('待验收') || rec?.actions?.some(a => a.key === 'unseal')) return { label: '待验收', cls: 'is-ok' }
  return { label: '待确认', cls: 'is-danger' }
}

function recordTone(rec) {
  const badge = recordStageBadge(rec)
  if (badge.cls === 'is-ok') return 'ok'
  if (badge.cls === 'is-muted') return 'muted'
  if (badge.cls === 'is-warn' || rec?.flags?.includes('油车占位')) return 'warn'
  return 'danger'
}

const popMobileItems = computed(() => {
  const list = Array.isArray(props.mobileRecords) ? props.mobileRecords.filter(r => r && r.status !== 'closed') : []
  if (mobilePopTab.value === 'unread') {
    return list.filter(r => r.unread || r.status === 'unread')
  }
  return list
})

const unreadPopCount = computed(() => {
  const list = Array.isArray(props.mobileRecords) ? props.mobileRecords.filter(r => r && r.status !== 'closed') : []
  return list.filter(r => r.unread || r.status === 'unread').length
})

const abnormalStationItems = computed(() => {
  const list = Array.isArray(props.stationSnapshots) ? props.stationSnapshots : []
  return list
    .filter(s => s && ((s.fault || 0) > 0 || (s.unverifiedFaults || 0) > 0 || (s.uploadIssues || 0) > 0 || (s.blocked || 0) > 0))
    .slice(0, 5)
})

function handleOpenPopRecord(recId) {
  closeKpiPopover()
  if (recId) emit('open-record', recId)
}

function handleOpenPopStation(stationId) {
  closeKpiPopover()
  if (stationId) emit('open-station', stationId)
}

function handleGoTriageFromPop() {
  closeKpiPopover()
  emit('go-triage')
}

function focusSearch() {
  searchInputRef.value?.focus()
}

function handleSearchInput(event) {
  emit('update:searchQuery', event?.target?.value ?? '')
}

function clearSearch() {
  emit('update:searchQuery', '')
  focusSearch()
}

function closeAllPopovers() {
  openMenuKey.value = ''
  simMenuOpen.value = false
  closeKpiPopover()
}

function toggleMenu(key) {
  simMenuOpen.value = false
  openMenuKey.value = openMenuKey.value === key ? '' : key
}

function toggleSimMenu() {
  openMenuKey.value = ''
  simMenuOpen.value = !simMenuOpen.value
}

function triggerSim(actKey) {
  simMenuOpen.value = false
  emit('run-sim', actKey)
}

function triggerClearSim() {
  simMenuOpen.value = false
  emit('clear-sim')
}

function setSlot(key, slotId) {
  slotByCard.value = { ...slotByCard.value, [key]: slotId }
  openMenuKey.value = ''
}

function hideCard(key) {
  openMenuKey.value = ''
  emit('toggle-card', key)
}

function handleKpiClick(key) {
  closeAllPopovers()
  emit('kpi-click', key)
}

const scopeItems = [
  { value: 'network', label: '全区' },
  { value: 'station', label: '当前选中站' },
]

function handleScopeChange(nextScope) {
  if (nextScope === props.kpiScope) return
  emit('update:kpiScope', nextScope)
}

function handleDocClick(event) {
  if (simMenuOpen.value && simMenuRef.value && !simMenuRef.value.contains(event.target)) {
    simMenuOpen.value = false
  }
  if (activePopKey.value && capsulesRef.value && !capsulesRef.value.contains(event.target)) {
    closeKpiPopover()
  }
  openMenuKey.value = ''
}

function handleDocKeydown(event) {
  if (
    props.mergedHeader
    && event.key === '/'
    && !event.metaKey
    && !event.ctrlKey
    && !event.altKey
    && !event.defaultPrevented
  ) {
    const target = event.target
    const tag = target?.tagName
    const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable)
    if (!editable) {
      event.preventDefault()
      focusSearch()
      return
    }
  }
  if (event.key === 'Escape' && (openMenuKey.value || simMenuOpen.value || activePopKey.value)) {
    closeAllPopovers()
  }
}

defineExpose({ focusSearch })

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleDocKeydown)
})
onBeforeUnmount(() => {
  clearHoverTimer()
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleDocKeydown)
})

// null / undefined / 空串一律返回 null，不把缺失值悄悄折算成 0。
function known(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function pick(source, keys) {
  if (!source || typeof source !== 'object') return null
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    const value = known(source[key])
    if (value !== null) return value
  }
  return null
}

function text(value) {
  return value === null ? '—' : String(value)
}

function fraction(a, b) {
  if (a === null || b === null) return '—'
  return `${a}/${b}`
}

function sumKnown(a, b) {
  if (a === null && b === null) return null
  return (a ?? 0) + (b ?? 0)
}

const isStationScope = computed(() => props.kpiScope === 'station')
const summary = computed(() => props.overviewSummary || {})
const tasks = computed(() => props.taskStats || {})
const mobile = computed(() => props.mobileCounts || {})

const totalStations = computed(() => pick(summary.value, ['totalStations']))
const abnormalStations = computed(() => pick(summary.value, ['alertStations', 'abnormalStations']))
const onlineStations = computed(() => {
  const direct = pick(summary.value, ['onlineStations'])
  if (direct !== null) return direct
  const total = totalStations.value
  const abnormal = abnormalStations.value
  if (total === null || abnormal === null) return null
  return Math.max(0, total - abnormal)
})
const faultStations = computed(() => pick(summary.value, ['faultStations']))
const unverifiedStations = computed(() => pick(summary.value, ['unverifiedStations']))

const totalIdle = computed(() => pick(summary.value, ['totalIdle']))
const totalBays = computed(() => pick(summary.value, ['totalBays']))
const chargingCount = computed(() => pick(summary.value, ['totalCharging', 'chargingTotal', 'charging']))
const fullCount = computed(() => pick(summary.value, ['totalFull', 'fullTotal', 'full']))
const blockedCount = computed(() => pick(summary.value, ['totalBlocked', 'blockedTotal', 'blocked', 'occupiedTotal']))
const loadPct = computed(() => pick(summary.value, ['loadPct', 'avgLoadPct', 'averageLoadPct']))

const mobileOpen = computed(() => pick(mobile.value, ['open', 'total', 'unclosed', 'pending', 'active', 'openCount']))
const mobileUnread = computed(() => pick(mobile.value, ['unread', 'unreadCount', 'unreadTotal']))
const mobileIssue = computed(() => pick(mobile.value, ['issue', 'issues', 'issueCount', 'uploadIssue', 'uploadIssueCount']))
const mobileHigh = computed(() => pick(mobile.value, ['highPrio', 'highPriority', 'high', 'urgent', 'urgentCount']))
const mobileAlert = computed(() => sumKnown(mobileIssue.value, mobileHigh.value))

const waitAssign = computed(() => {
  const direct = pick(tasks.value, ['waitAssign'])
  if (direct !== null) return direct
  return pick(summary.value, ['unassignedTasks'])
})
const taskOpen = computed(() => pick(tasks.value, ['open', 'openCount']))
const processingTasks = computed(() => {
  const direct = pick(tasks.value, ['processing', 'inProgress'])
  if (direct !== null) return direct
  const open = taskOpen.value
  if (open === null) return null
  const wait = waitAssign.value
  if (wait === null) return open
  return Math.max(0, open - wait)
})
const impactTotal = computed(() => known(props.impactCount))

const stationScopeChipText = computed(() => {
  const snap = props.selectedStationSnapshot
  if (!snap?.station?.name) return '暂无可选站点'
  const prefix = props.selectedStationExplicit ? '当前站' : '首座问题站'
  return `${prefix}：${snap.station.name}`
})

const headerMeta = computed(() => {
  const parts = [`全网 ${text(totalStations.value)} 站`]
  const sync = String(props.syncLabel || '').trim()
  const role = String(props.activeRoleLabel || '').trim()
  if (sync) parts.push(sync)
  if (role) parts.push(`当前筛选：${role}`)
  return parts.join(' · ')
})

// 合并顶栏的紧凑状态徽标：只保留「全网 N 站 · 同步时间」，完整口径放 title。
const mergedMeta = computed(() => {
  const parts = [`全网 ${text(totalStations.value)} 站`]
  const sync = String(props.syncLabel || '').trim()
  if (sync) parts.push(sync)
  return parts.join(' · ')
})

const models = computed(() => {
  const slot = slotByCard.value

  // 选中站模式：全部 4 张卡同步展示当前选中站（或首座问题站）的实时态势
  if (isStationScope.value) {
    const snap = props.selectedStationSnapshot
    if (!snap) {
      return {
        stations: { main: '—', caption: '本站可用枪 / 总枪', sub: '请先在中左列表点击任意站点或等待站网同步' },
        charging: { main: '—', caption: '本站空闲枪 / 总枪', sub: '充电中 — · 满电 — · 占位 — · 负载 —' },
        mobile: { main: '—', caption: '本站未闭环回传', sub: '未读 — · 含待纠偏/高优 —' },
        dispatch: { main: '—', caption: '本站待委派工单', sub: '处理中 — · 服务覆盖收缩 —' },
      }
    }

    const totalGuns = Array.isArray(snap.bays) ? snap.bays.length : known(snap.station?.totalGuns)
    const stIdle = known(snap.idle)
    const stCharging = known(snap.charging)
    const stFull = known(snap.full)
    const stBlocked = known(snap.blocked)
    const stFault = known(snap.fault)
    const stOffline = known(snap.offline)
    const stUnverified = known(snap.unverifiedFaults)
    const stLoad = known(snap.loadPct)
    const stLoadText = stLoad === null ? '—' : `${Math.round(stLoad)}%`
    const badGuns = (stFault ?? 0) + (stOffline ?? 0)
    const usableGuns = totalGuns !== null && stFault !== null && stOffline !== null
      ? Math.max(0, totalGuns - badGuns)
      : null

    const stStats = props.selectedStationStats || {}
    const stOpenRecs = pick(stStats, ['openRecords'])
    const stUnreadRecs = pick(stStats, ['unreadRecords'])
    const stAlertRecs = pick(stStats, ['alertRecords'])
    const stWaitTasks = pick(stStats, ['waitAssignTasks'])
    const stProcTasks = pick(stStats, ['processingTasks'])
    const stCovLoss = pick(stStats, ['coverageLossPct'])
    const stStateTag = snap.fullStationSealed
      ? '全站封停'
      : (stFault !== null && stFault > 0 ? `${stFault} 枪故障` : (snap.stationClosed ? '暂停开放' : '正常运行'))

    return {
      stations: slot.stations === 'abnormal'
        ? {
            main: fraction(stFault !== null && stBlocked !== null ? stFault + stBlocked : stFault, totalGuns),
            caption: `本站异常枪 / 总枪（${stStateTag}）`,
            sub: `故障 ${text(stFault)} · 占位 ${text(stBlocked)} · 待核实 ${text(stUnverified)}`,
          }
        : {
            main: fraction(usableGuns, totalGuns),
            caption: `本站可用枪 / 总枪（${stStateTag}）`,
            sub: `故障 ${text(stFault)} · 离线 ${text(stOffline)} · 待核实 ${text(stUnverified)}`,
          },
      charging: slot.charging === 'load'
        ? {
            main: stLoadText,
            caption: '本站实时负载',
            sub: `空闲 ${fraction(stIdle, totalGuns)} · 充电中 ${text(stCharging)} · 占位 ${text(stBlocked)}`,
          }
        : {
            main: fraction(stIdle, totalGuns),
            caption: '本站空闲枪 / 总枪',
            sub: `充电中 ${text(stCharging)} · 满电 ${text(stFull)} · 占位 ${text(stBlocked)} · 负载 ${stLoadText}`,
          },
      mobile: slot.mobile === 'unread'
        ? {
            main: text(stUnreadRecs),
            caption: '本站未读回传',
            sub: `未闭环 ${text(stOpenRecs)} · 含待纠偏/高优 ${text(stAlertRecs)}`,
          }
        : {
            main: text(stOpenRecs),
            caption: '本站未闭环回传',
            sub: `未读 ${text(stUnreadRecs)} · 含待纠偏/高优 ${text(stAlertRecs)}`,
          },
      dispatch: slot.dispatch === 'impact'
        ? {
            main: stCovLoss === null ? '—' : `-${Math.round(stCovLoss)}%`,
            caption: '本站服务覆盖变化',
            sub: `待委派 ${text(stWaitTasks)} · 处理中 ${text(stProcTasks)}`,
          }
        : {
            main: text(stWaitTasks),
            caption: '本站待委派工单',
            sub: `处理中 ${text(stProcTasks)} · 覆盖收缩 ${stCovLoss === null ? '—' : `${Math.round(stCovLoss)}%`}`,
          },
    }
  }

  // 全区聚合模式
  const loadText = loadPct.value === null ? '—' : `${Math.round(loadPct.value)}%`
  const stationSub = `${text(faultStations.value)} 站故障 · ${text(unverifiedStations.value)} 站待核实`
  const chargingSub = `充电中 ${text(chargingCount.value)} · 满电 ${text(fullCount.value)} · 占位 ${text(blockedCount.value)} · 负载 ${loadText}`
  const mobileSub = `未读 ${text(mobileUnread.value)} · 含待纠偏/高优 ${text(mobileAlert.value)}`
  const dispatchSub = `处理中 ${text(processingTasks.value)} · 影响覆盖 ${text(impactTotal.value)} 站`

  return {
    stations: slot.stations === 'abnormal'
      ? { main: fraction(abnormalStations.value, totalStations.value), caption: '异常站 / 总站', sub: stationSub }
      : { main: fraction(onlineStations.value, totalStations.value), caption: '在线站 / 总站', sub: stationSub },
    charging: slot.charging === 'load'
      ? {
          main: loadText,
          caption: '全网实时负载',
          sub: `空闲 ${fraction(totalIdle.value, totalBays.value)} · 充电中 ${text(chargingCount.value)} · 占位 ${text(blockedCount.value)}`,
        }
      : {
          main: fraction(totalIdle.value, totalBays.value),
          caption: '空闲枪 / 总枪',
          sub: chargingSub,
        },
    mobile: slot.mobile === 'unread'
      ? {
          main: text(mobileUnread.value),
          caption: '未读回传',
          sub: `未闭环 ${text(mobileOpen.value)} · 含待纠偏/高优 ${text(mobileAlert.value)}`,
        }
      : {
          main: text(mobileOpen.value),
          caption: '未闭环回传',
          sub: mobileSub,
        },
    dispatch: slot.dispatch === 'impact'
      ? {
          main: text(impactTotal.value),
          caption: '影响覆盖站数',
          sub: `待委派 ${text(waitAssign.value)} · 处理中 ${text(processingTasks.value)}`,
        }
      : {
          main: text(waitAssign.value),
          caption: '待委派工单',
          sub: dispatchSub,
        },
  }
})

const hiddenSet = computed(() => new Set(Array.isArray(props.hiddenCards) ? props.hiddenCards : []))
const visibleMeta = computed(() => CARD_META.filter(meta => !hiddenSet.value.has(meta.key)))
</script>

<template>
  <section class="ds-kpi-strip" aria-label="运维协同台顶部概览">
    <header class="ds-kpi-header" :class="{ 'is-merged': props.mergedHeader }">
      <!-- 合并顶栏模式：Charge⚡Link + 面包屑/状态徽标 + 范围滑块 -->
      <div v-if="props.mergedHeader" class="ds-mh-left">
        <button
          type="button"
          class="ds-mh-brand"
          title="回到站点实况"
          @click="emit('go-home')"
        >
          <span class="ds-mh-brand-charge">Charge</span>
          <span class="ds-mh-brand-bolt" aria-hidden="true"><DsIcon name="bolt" :size="13" /></span>
          <span class="ds-mh-brand-link">Link</span>
        </button>

        <template v-if="props.crumbLabel">
          <span class="ds-mh-sep" aria-hidden="true">/</span>
          <button
            type="button"
            class="ds-mh-crumb"
            :title="props.crumbLabel"
            @click="emit('go-home')"
          >
            {{ props.crumbLabel }}
          </button>
        </template>

        <span class="ds-mh-sep" aria-hidden="true">·</span>
        <span class="ds-mh-status ds-num" :title="headerMeta">{{ mergedMeta }}</span>

        <RubberSegment
          class="ds-scope-slider ds-mh-scope" role="tablist" aria-label="KPI 统计范围切换"
          :items="scopeItems" :model-value="props.kpiScope" equal-slots
          @update:model-value="handleScopeChange"
        />

        <span
          v-if="isStationScope"
          class="ds-scope-station-pill ds-mh-station-pill"
          :title="stationScopeChipText"
        >
          <DsIcon name="station" :size="12" />
          <span>{{ stationScopeChipText }}</span>
        </span>
      </div>

      <div v-else class="ds-kpi-brand">
        <span class="ds-kpi-logo" aria-hidden="true">
          <DsIcon name="bolt" :size="18" />
        </span>
        <div class="ds-kpi-heading">
          <div class="ds-kpi-title-row">
            <h1 class="ds-kpi-title">站点运维协同台</h1>
            <!-- 全区 / 当前选中站 精致滑动切换滑块 -->
            <RubberSegment
              class="ds-scope-slider" role="tablist" aria-label="KPI 统计范围切换"
              :items="scopeItems" :model-value="props.kpiScope" equal-slots
              @update:model-value="handleScopeChange"
            />
            <span
              v-if="isStationScope"
              class="ds-scope-station-pill"
              :title="stationScopeChipText"
            >
              <DsIcon name="station" :size="12" />
              <span>{{ stationScopeChipText }}</span>
            </span>
          </div>
          <p class="ds-kpi-meta ds-num">{{ headerMeta }}</p>
        </div>
      </div>

      <!-- 合并顶栏模式：中部全局搜索框（`/` 快捷键聚焦 + 清空按钮） -->
      <div v-if="props.mergedHeader" class="ds-mh-search" role="search">
        <DsIcon name="search" :size="14" />
        <input
          ref="searchInputRef"
          class="ds-mh-search-input"
          type="text"
          :value="props.searchQuery"
          aria-label="搜索站点或枪号"
          placeholder="搜索站点或枪号"
          @input="handleSearchInput"
        >
        <button
          v-if="props.searchQuery"
          type="button"
          class="ds-mh-search-clear"
          aria-label="清空搜索"
          @click="clearSearch"
        >
          ✕
        </button>
        <span class="ds-mh-kbd" aria-hidden="true">/</span>
      </div>

      <!-- 顶部全局唯一的一套功能按钮（纯图标按钮 + hover 提示，避免拥挤裁切） -->
      <div class="ds-kpi-actions" :class="{ 'ds-mh-actions': props.mergedHeader }">
        <button
          v-if="props.showCards && hiddenSet.size > 0 && visibleMeta.length > 0"
          type="button"
          class="ds-kpi-btn is-icon-btn"
          :title="`恢复 ${hiddenSet.size} 张隐藏胶囊`"
          :aria-label="`恢复 ${hiddenSet.size} 张隐藏胶囊`"
          @click="emit('restore-cards')"
        >
          <DsIcon name="grid" :size="15" />
        </button>

        <button
          v-if="props.mergedHeader"
          type="button"
          class="ds-kpi-btn is-icon-btn ds-mh-home"
          title="返回主地图（需求 / 服务 / 选址）"
          aria-label="返回主地图"
          @click="emit('select-app-tab', 'monitoring')"
        >
          <DsIcon name="map" :size="15" />
        </button>

        <button
          type="button"
          class="ds-kpi-btn is-icon-btn"
          title="面板调优"
          aria-label="面板调优"
          @click="emit('open-customizer')"
        >
          <DsIcon name="sliders" :size="15" />
        </button>

        <button
          type="button"
          class="ds-kpi-btn is-icon-btn"
          title="导出快照"
          aria-label="导出快照"
          @click="emit('export-snapshot')"
        >
          <DsIcon name="export" :size="15" />
        </button>

        <span class="ds-kpi-act-sep" aria-hidden="true"></span>

        <span
          v-if="props.demoActive"
          class="ds-demo-mode-badge"
          title="当前处于模拟演练模式，模拟数据与真实工单严格区分"
        >
          <i aria-hidden="true"></i>
          演练模式
        </span>

        <button
          v-if="props.demoActive"
          type="button"
          class="ds-kpi-btn is-icon-btn ds-kpi-btn-warn"
          title="退出演练模式并清空模拟记录，恢复真实站网数据"
          aria-label="退出演练"
          @click="triggerClearSim"
        >
          <DsIcon name="refresh" :size="14" />
        </button>

        <div ref="simMenuRef" class="ds-sim-split">
          <button
            type="button"
            class="ds-kpi-btn is-icon-btn ds-kpi-btn-primary ds-sim-main"
            :title="props.demoActive ? '继续 3 步演练流程' : '开启 3 步模拟演练（① 报错封枪 → ② 服务页联动 → ③ 回执恢复）'"
            :aria-label="props.demoActive ? '演练步骤' : '开始演练'"
            @click.stop="triggerDemoStep(props.demoStep >= 1 && props.demoStep < 3 ? props.demoStep + 1 : 1)"
          >
            <DsIcon name="bolt" :size="14" />
          </button>
          <button
            type="button"
            class="ds-kpi-btn ds-kpi-btn-primary ds-sim-caret"
            :aria-expanded="simMenuOpen"
            aria-haspopup="menu"
            aria-label="展开 3 步演练菜单"
            title="展开 3 步演练菜单"
            @click.stop="toggleSimMenu"
          >
            <svg
              class="ds-sim-caret-ico"
              :class="{ 'is-open': simMenuOpen }"
              width="11"
              height="11"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M3 4.5 6 7.5l3-3" />
            </svg>
          </button>

          <div v-if="simMenuOpen" class="ds-sim-pop" role="menu" @click.stop>
            <div class="ds-sim-cap">3 步演练演示流程（不污染真实工单）</div>
            <button
              v-for="item in SIM_EVENT_BTNS"
              :key="item.key"
              type="button"
              role="menuitem"
              class="ds-sim-item"
              @click="item.step ? triggerDemoStep(item.step) : triggerSim(item.key)"
            >
              <span class="ds-sim-dot" :class="`tone-${item.dot}`"></span>
              <span class="ds-sim-name">{{ item.name }}</span>
              <small class="ds-sim-side">{{ item.side }}</small>
            </button>
            <template v-if="props.demoActive">
              <div class="ds-sim-sep"></div>
              <button
                type="button"
                role="menuitem"
                class="ds-sim-item is-danger"
                @click="triggerClearSim"
              >
                <span class="ds-sim-name">退出演练并恢复真实态</span>
                <small class="ds-sim-side">复原</small>
              </button>
            </template>
          </div>
        </div>
      </div>
    </header>

    <!-- 演练模式激活时显式展示 3 步演示引导条，明确区分模拟与真实工单 -->
    <section v-if="props.demoActive" class="ds-demo-banner" aria-label="模拟演练 3 步引导">
      <div class="ds-demo-banner-head">
        <span class="ds-demo-pill">演练模式</span>
        <span class="ds-demo-sub">
          <template v-if="props.demoTarget">
            当前演练站：<strong>{{ props.demoTarget.stationName }}</strong> · {{ props.demoTarget.bayNo }} 枪（模拟事件，与真实工单隔离）
          </template>
          <template v-else>
            模拟演练已开启，可按以下 3 步演示端到端闭环（与真实工单隔离）
          </template>
        </span>
        <button type="button" class="ds-demo-exit" @click="triggerClearSim">
          退出演练
        </button>
      </div>
      <div class="ds-demo-steps" role="group" aria-label="3 步演练操作">
        <button
          v-for="item in DEMO_GUIDED_STEPS"
          :key="item.step"
          type="button"
          class="ds-demo-step-btn"
          :class="{
            'is-done': props.demoStep >= item.step,
            'is-next': (props.demoStep + 1) === item.step || (props.demoStep === 0 && item.step === 1),
          }"
          :title="item.desc"
          @click="triggerDemoStep(item.step)"
        >
          <span class="ds-demo-step-title">{{ item.title }}</span>
          <span class="ds-demo-step-act">
            {{ props.demoStep >= item.step ? '已完成 ✓' : item.actionLabel }}
          </span>
        </button>
      </div>
    </section>

    <template v-if="props.showCards">
      <div v-if="visibleMeta.length > 0" ref="capsulesRef" class="ds-kpi-capsules" role="list" aria-label="核心运行指标胶囊">
        <div
          v-for="meta in visibleMeta"
          :key="meta.key"
          class="ds-kpi-cap-wrap"
          role="listitem"
          @mouseenter="handleCapsuleEnter(meta.key)"
          @mouseleave="handleCapsuleLeave"
        >
          <button
            type="button"
            class="ds-kpi-cap"
            :class="[`tone-${meta.tone}`, { 'is-active': activePopKey === meta.key }]"
            :aria-expanded="activePopKey === meta.key"
            :aria-label="`${meta.label}：${models[meta.key].main}，${models[meta.key].caption}`"
            @click.stop="handleCapsuleClick(meta.key)"
          >
            <span class="ds-kpi-cap-ico" aria-hidden="true">
              <DsIcon :name="meta.icon" :size="13" />
            </span>
            <span class="ds-kpi-cap-val ds-num">{{ models[meta.key].main }}</span>
            <span class="ds-kpi-cap-lbl">{{ meta.shortLabel }}</span>
            <span
              v-if="meta.key === 'mobile' && (mobileUnread ?? 0) > 0"
              class="ds-kpi-cap-dot"
              aria-hidden="true"
            ></span>
          </button>

          <!-- 悬停预览 / 点击固定的雾化详情浮层 -->
          <div
            v-if="activePopKey === meta.key"
            class="ds-kpi-pop"
            :class="{ 'is-wide': meta.key === 'mobile', 'is-right': meta.key === 'dispatch' }"
            role="dialog"
            :aria-label="`${meta.label}明细`"
            @mouseenter="clearHoverTimer"
            @mouseleave="handleCapsuleLeave"
            @click.stop
          >
            <div class="ds-kp-head">
              <span class="ds-kp-title">{{ meta.label }}</span>
              <div v-if="meta.key === 'mobile'" class="ds-kp-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  :class="{ 'is-on': mobilePopTab === 'open' }"
                  @click="mobilePopTab = 'open'"
                >
                  未闭环
                </button>
                <button
                  type="button"
                  role="tab"
                  :class="{ 'is-on': mobilePopTab === 'unread' }"
                  @click="mobilePopTab = 'unread'"
                >
                  未读({{ unreadPopCount }})
                </button>
              </div>
              <span v-else class="ds-kp-badge ds-num">{{ models[meta.key].caption }}</span>
            </div>

            <!-- 移动端待处置：直接列出接收到的报错/回传卡片 -->
            <template v-if="meta.key === 'mobile'">
              <div v-if="popMobileItems.length > 0" class="ds-kp-list">
                <button
                  v-for="rec in popMobileItems.slice(0, 6)"
                  :key="rec.id"
                  type="button"
                  class="ds-kp-rec"
                  :class="`tone-${recordTone(rec)}`"
                  @click="handleOpenPopRecord(rec.id)"
                >
                  <span class="ds-kp-rec-top">
                    <span class="ds-kp-rec-title">
                      <i v-if="rec.unread || rec.status === 'unread'" class="ds-kp-unread" aria-hidden="true"></i>
                      <span class="ds-num">{{ rec.id }}</span>
                      <span>· {{ rec.stationName || '未绑定站点' }}</span>
                    </span>
                    <span class="ds-kp-stage" :class="recordStageBadge(rec).cls">
                      {{ recordStageBadge(rec).label }}
                    </span>
                  </span>
                  <span class="ds-kp-rec-sub">
                    {{ rec.title || rec.desc || '现场异常回传' }}
                    <template v-if="rec.origin?.who"> · {{ rec.origin.who }}</template>
                  </span>
                </button>
              </div>
              <div v-else class="ds-kp-empty">当前筛选下暂无待处置报错</div>

              <div class="ds-kp-foot">
                <button
                  type="button"
                  class="ds-kp-demo-btn"
                  @click="closeKpiPopover(); triggerSim('pack')"
                >
                  + 模拟接收报错
                </button>
                <button
                  type="button"
                  class="ds-kp-link-btn"
                  @click="handleGoTriageFromPop"
                >
                  完整回传页 →
                </button>
              </div>
            </template>

            <!-- 其余 3 颗胶囊：完整指标明细 + 槽位切换 + 动作入口 -->
            <template v-else>
              <div class="ds-kp-summary">
                <div class="ds-kp-big ds-num">{{ models[meta.key].main }}</div>
                <div class="ds-kp-detail ds-num">{{ models[meta.key].sub }}</div>
              </div>

              <div v-if="meta.key === 'stations' && abnormalStationItems.length > 0" class="ds-kp-list">
                <button
                  v-for="snap in abnormalStationItems"
                  :key="snap.station.id"
                  type="button"
                  class="ds-kp-rec"
                  :class="snap.fault > 0 ? 'tone-danger' : 'tone-warn'"
                  @click="handleOpenPopStation(snap.station.id)"
                >
                  <span class="ds-kp-rec-top">
                    <span class="ds-kp-rec-title">{{ snap.station.name }}</span>
                    <span class="ds-kp-stage" :class="snap.fault > 0 ? 'is-danger' : 'is-warn'">
                      {{ snap.fault > 0 ? `${snap.fault} 故障` : (snap.unverifiedFaults > 0 ? `${snap.unverifiedFaults} 待核实` : '需关注') }}
                    </span>
                  </span>
                  <span class="ds-kp-rec-sub ds-num">空闲 {{ fraction(known(snap.idle), Array.isArray(snap.bays) ? snap.bays.length : known(snap.station?.totalGuns)) }} 枪</span>
                </button>
              </div>

              <div class="ds-kp-foot">
                <div class="ds-kp-slots">
                  <button
                    v-for="slot in meta.slots"
                    :key="slot.id"
                    type="button"
                    class="ds-kp-slot-btn"
                    :class="{ 'is-on': slotByCard[meta.key] === slot.id }"
                    @click="setSlot(meta.key, slot.id)"
                  >
                    {{ slot.label }}
                  </button>
                </div>
                <button
                  type="button"
                  class="ds-kp-link-btn"
                  @click="closeKpiPopover(); handleKpiClick(meta.key)"
                >
                  {{ meta.key === 'stations' ? '筛选问题站' : (meta.key === 'charging' ? '查看枪位' : '打开工单') }} →
                </button>
              </div>
            </template>
          </div>
        </div>
      </div>

      <div v-else class="ds-kpi-all-hidden">
        <span>全部 KPI 胶囊已隐藏，可一键恢复或在面板调优中调整</span>
        <div class="ds-kpi-actions">
          <button type="button" class="ds-kpi-btn" @click="emit('restore-cards')">
            <DsIcon name="grid" :size="15" />
            <span>恢复全部胶囊</span>
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.ds-kpi-strip {
  --kpi-surface: var(--ds-surface, var(--ib-surface-card, #ffffff));
  --kpi-surface-subtle: var(--ds-surface-subtle, var(--ib-surface-subtle, #f4f5f7));
  --kpi-surface-hover: var(--ds-surface-hover, var(--ib-scard-hover-bg, #fafbfd));
  --kpi-border: var(--ds-border, var(--ib-border-hairline, rgba(24, 24, 27, 0.09)));
  --kpi-border-strong: var(--ds-border-strong, var(--ib-border-strong, rgba(24, 24, 27, 0.18)));
  --kpi-text-1: var(--ds-text-1, var(--ib-text-primary, #18181b));
  --kpi-text-2: var(--ds-text-2, var(--ib-text-secondary, #52525b));
  --kpi-text-3: var(--ds-text-3, var(--ib-text-muted, #71717a));
  --kpi-accent: var(--ds-accent, var(--ib-accent, #2563eb));
  --kpi-danger: var(--ds-danger, var(--ib-status-danger, #dc2626));
  --kpi-warn: var(--ds-warn, var(--ib-status-warn, #d97706));
  --kpi-ok: var(--ds-ok, var(--ib-status-ok, #16a34a));
  --kpi-radius-card: var(--ds-radius-card, var(--ib-radius-card, 14px));
  --kpi-radius-control: var(--ds-radius-control, var(--ib-radius-control, 8px));
  --kpi-radius-pill: var(--ds-radius-pill, var(--ib-radius-pill, 999px));
  --kpi-shadow-card: var(--ds-shadow-card, var(--ib-shadow-card, 0 1px 2px rgba(15, 23, 42, 0.05)));
  --kpi-shadow-float: var(--ds-shadow-float, var(--ib-shadow-float, 0 12px 28px -4px rgba(20, 32, 56, 0.16)));
  --kpi-density: var(--ds-density, 1);
  --kpi-font-scale: var(--ds-font-scale, 1);

  display: flex;
  flex-direction: column;
  gap: calc(8px * var(--kpi-density));
  color: var(--kpi-text-1);
  font-family: var(--ds-font-sans, var(--ib-font-sans, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', sans-serif));
}

.ds-num {
  font-variant-numeric: tabular-nums;
}

/* ==================== 标题操作栏 + 滑块 ==================== */
.ds-kpi-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ds-kpi-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.ds-kpi-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
  color: #fffffe;
  background: #3da9fc;
  box-shadow: 0 4px 12px -2px rgba(61, 169, 252, 0.45);
}

.ds-kpi-heading {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.ds-kpi-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ds-kpi-title {
  margin: 0;
  font-size: calc(20px * var(--kpi-font-scale));
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--kpi-text-1);
  white-space: nowrap;
}

/* 全区 / 当前选中站 滑动切换滑块 */
.ds-scope-slider {
  width: 176px;
  flex: none;
  border: 1px solid var(--kpi-border);
  --rs-h: 30px;
  --rs-gap: 0px;
  --rs-radius: var(--kpi-radius-pill);
  --rs-thumb-radius: var(--kpi-radius-pill);
  --rs-track: var(--kpi-surface-subtle);
  --rs-thumb: var(--kpi-surface);
  --rs-thumb-shadow: 0 1px 4px rgba(15, 23, 42, 0.14);
  --rs-ink: var(--kpi-text-3);
  --rs-ink-active: var(--kpi-text-1);
  --rs-focus: var(--kpi-accent);
  --rs-font: calc(12px * var(--kpi-font-scale));
  --rs-weight: 550;
  --rs-weight-active: 650;
}

.ds-scope-station-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 240px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--kpi-radius-pill);
  border: 1px solid color-mix(in srgb, var(--kpi-accent) 26%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.09));
  color: var(--kpi-accent);
  font-size: calc(11.5px * var(--kpi-font-scale));
  font-weight: 600;
}

.ds-scope-station-pill span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-kpi-meta {
  margin: 0;
  font-size: calc(12px * var(--kpi-font-scale));
  color: var(--kpi-text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ds-kpi-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ds-kpi-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--kpi-radius-control);
  border: 1px solid var(--kpi-border);
  background: var(--kpi-surface);
  color: var(--kpi-text-2);
  font: inherit;
  font-size: calc(13px * var(--kpi-font-scale));
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 160ms ease-out,
    border-color 160ms ease-out,
    color 160ms ease-out,
    transform 160ms ease-out;
}

.ds-kpi-btn:hover {
  border-color: var(--kpi-border-strong);
  background: var(--kpi-surface-hover);
  color: var(--kpi-text-1);
}

.ds-kpi-btn:active {
  transform: scale(0.985);
}

.ds-kpi-btn:focus-visible {
  outline: 2px solid var(--kpi-accent);
  outline-offset: 2px;
}

.ds-kpi-btn-warn {
  border-color: color-mix(in srgb, var(--kpi-warn) 36%, transparent);
  background: var(--ds-warn-soft, rgba(245, 158, 11, 0.1));
  color: var(--kpi-warn);
}

.ds-kpi-btn-warn:hover {
  border-color: var(--kpi-warn);
  background: color-mix(in srgb, var(--kpi-warn) 18%, var(--kpi-surface));
  color: var(--kpi-warn);
}

.ds-kpi-btn-primary {
  border-color: var(--kpi-text-1);
  background: var(--kpi-text-1);
  color: var(--kpi-surface);
  box-shadow: var(--kpi-shadow-card);
}

.ds-kpi-btn-primary:hover {
  border-color: var(--kpi-text-1);
  background: color-mix(in srgb, var(--kpi-text-1) 86%, var(--kpi-surface));
  color: var(--kpi-surface);
}

/* 演练分体按钮与菜单 */
.ds-demo-mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(217, 119, 6, 0.35);
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}

.ds-demo-mode-badge i {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #d97706;
}

.ds-demo-banner {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 11px;
  border-radius: 10px;
  border: 1px solid rgba(217, 119, 6, 0.28);
  background: rgba(255, 251, 235, 0.85);
}

.ds-demo-banner-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ds-demo-pill {
  padding: 1px 7px;
  border-radius: 999px;
  background: #d97706;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}

.ds-demo-sub {
  flex: 1;
  min-width: 0;
  font-size: 11.5px;
  color: #78350f;
}

.ds-demo-exit {
  border: 1px solid rgba(180, 83, 9, 0.3);
  background: #ffffff;
  color: #b45309;
  border-radius: 6px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.ds-demo-exit:hover {
  background: #fef3c7;
}

.ds-demo-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
}

.ds-demo-step-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(217, 119, 6, 0.22);
  background: rgba(255, 255, 255, 0.86);
  color: #1e293b;
  font-size: 11.5px;
  font-weight: 560;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ds-demo-step-btn:hover {
  border-color: #d97706;
  background: #ffffff;
}

.ds-demo-step-btn.is-next {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
}

.ds-demo-step-btn.is-done {
  border-color: rgba(22, 163, 74, 0.32);
  background: rgba(240, 253, 244, 0.9);
  color: #15803d;
}

.ds-demo-step-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-demo-step-act {
  flex: none;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}
.ds-kpi-act-sep {
  width: 1px;
  height: 16px;
  background: var(--kpi-border);
  margin: 0 2px;
  flex: none;
}

.ds-sim-split {
  position: relative;
  display: inline-flex;
  align-items: center;
  border-radius: 8px;
  box-shadow: var(--kpi-shadow-card);
}

.ds-sim-split .ds-kpi-btn.is-icon-btn.ds-sim-main {
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 8px 0 0 8px;
  box-shadow: none;
}

.ds-sim-split .ds-sim-caret {
  border: 0;
  border-radius: 0 8px 8px 0;
  border-left: 1px solid color-mix(in srgb, var(--kpi-surface) 22%, transparent);
  box-shadow: none;
  padding: 0;
  width: 22px;
  height: 32px;
  justify-content: center;
}

.ds-sim-caret-ico {
  transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
}

.ds-sim-caret-ico.is-open {
  transform: rotate(180deg);
}

.ds-sim-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 220px;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid var(--kpi-border);
  background: var(--kpi-surface);
  box-shadow: var(--kpi-shadow-float);
}

.ds-sim-cap {
  padding: 4px 8px 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--kpi-text-3);
}

.ds-sim-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--kpi-text-1);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.ds-sim-item:hover {
  background: var(--kpi-surface-subtle);
}

.ds-sim-item.is-danger {
  color: var(--kpi-danger);
}

.ds-sim-name {
  flex: 1;
  min-width: 0;
}

.ds-sim-side {
  font-size: 11px;
  color: var(--kpi-text-3);
}

.ds-sim-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
}

.ds-sim-dot.tone-accent { background: #3da9fc; }
.ds-sim-dot.tone-danger { background: #ef4565; }
.ds-sim-dot.tone-warn { background: #d97706; }
.ds-sim-dot.tone-ok { background: #0e7c61; }

.ds-sim-sep {
  height: 1px;
  margin: 4px 4px;
  background: var(--kpi-border);
}

/* ==================== 4 颗极简压缩 KPI 胶囊（默认无辅助副文案，hover 预览 / 点击固定） ==================== */
.ds-kpi-capsules {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ds-kpi-cap-wrap {
  position: relative;
}

.ds-kpi-cap {
  height: 38px;
  padding: 0 13px 0 6px;
  border-radius: 999px;
  border: 1px solid var(--kpi-border);
  background: var(--kpi-surface);
  color: var(--kpi-text-1);
  box-shadow: var(--kpi-shadow-card);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 150ms ease-out,
    box-shadow 150ms ease-out,
    transform 130ms ease-out;
}

.ds-kpi-cap.tone-accent {
  --kpi-tone: #3da9fc;
  --kpi-icon-bg: #3da9fc;
  background: color-mix(in srgb, #3da9fc 9%, var(--kpi-surface));
  border-color: color-mix(in srgb, #3da9fc 28%, var(--kpi-border));
}
.ds-kpi-cap.tone-ok {
  --kpi-tone: #0e7c61;
  --kpi-icon-bg: #0e7c61;
  background: color-mix(in srgb, #0e7c61 8%, var(--kpi-surface));
  border-color: color-mix(in srgb, #0e7c61 24%, var(--kpi-border));
}
.ds-kpi-cap.tone-warn {
  --kpi-tone: #ef4565;
  --kpi-icon-bg: #ef4565;
  background: color-mix(in srgb, #ef4565 8%, var(--kpi-surface));
  border-color: color-mix(in srgb, #ef4565 26%, var(--kpi-border));
}
.ds-kpi-cap.tone-violet {
  --kpi-tone: #094067;
  --kpi-icon-bg: #094067;
  background: color-mix(in srgb, #90b4ce 18%, var(--kpi-surface));
  border-color: color-mix(in srgb, #90b4ce 42%, var(--kpi-border));
}

.ds-kpi-cap:hover {
  border-color: var(--kpi-border-strong);
  transform: translateY(-0.5px);
}

/* 干净单层语义色描边 + 轻投影，去除厚重双层光环 */
.ds-kpi-cap.is-active {
  border-color: color-mix(in srgb, var(--kpi-tone) 58%, transparent);
  box-shadow: 0 4px 12px -2px color-mix(in srgb, var(--kpi-tone) 22%, transparent);
}

.ds-kpi-cap:focus-visible {
  outline: 2px solid var(--kpi-tone);
  outline-offset: 2px;
}

.ds-kpi-cap-ico {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--kpi-icon-bg);
  color: #ffffff;
  flex: none;
}

.ds-kpi-cap-val {
  font-size: calc(14px * var(--kpi-font-scale));
  font-weight: 760;
  line-height: 1;
  color: var(--kpi-text-1);
}

.ds-kpi-cap-lbl {
  font-size: calc(11.5px * var(--kpi-font-scale));
  font-weight: 550;
  color: var(--kpi-text-2);
}

.ds-kpi-cap-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--kpi-danger);
  flex: none;
}

/* 浮动明细面板：圆角干净、卡片采用内缩直竖条避免圆角弯边 */
.ds-kpi-pop {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  z-index: 48;
  width: 320px;
  border-radius: 14px;
  border: 1px solid var(--kpi-border-strong);
  background: color-mix(in srgb, var(--kpi-surface) 95%, transparent);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  box-shadow: 0 12px 32px -6px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.06);
  overflow: hidden;
  animation: kpiPopIn 150ms cubic-bezier(0.22, 0.8, 0.2, 1);
}

.ds-kpi-pop.is-wide {
  width: 380px;
}

.ds-kpi-pop.is-right {
  left: auto;
  right: 0;
}

@keyframes kpiPopIn {
  from { opacity: 0; transform: translateY(-4px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.ds-kp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 13px;
  border-bottom: 1px solid var(--kpi-border);
}

.ds-kp-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--kpi-text-1);
}

.ds-kp-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-2);
}

.ds-kp-tabs {
  display: inline-flex;
  padding: 2px;
  border-radius: 999px;
  background: var(--kpi-surface-subtle);
  border: 1px solid var(--kpi-border);
}

.ds-kp-tabs button {
  height: 22px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--kpi-text-2);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.ds-kp-tabs button.is-on {
  background: var(--kpi-surface);
  color: var(--kpi-text-1);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
}

.ds-kp-summary {
  padding: 12px 13px 6px;
}

.ds-kp-big {
  font-size: 22px;
  font-weight: 780;
  line-height: 1.15;
  color: var(--kpi-text-1);
}

.ds-kp-detail {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--kpi-text-2);
}

.ds-kp-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  max-height: 280px;
  overflow-y: auto;
}

/* 干净发丝线圆角卡 + 内缩直竖指示条（彻底消除圆角左边框弯曲现象） */
.ds-kp-rec {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 9px 11px 9px 14px;
  border: 1px solid var(--kpi-border);
  border-radius: 10px;
  background: var(--kpi-surface);
  text-align: left;
  font: inherit;
  cursor: pointer;
  overflow: hidden;
  transition: background-color 140ms ease-out, border-color 140ms ease-out;
}

.ds-kp-rec::before {
  content: '';
  position: absolute;
  left: 4px;
  top: 9px;
  bottom: 9px;
  width: 3px;
  border-radius: 999px;
  background: var(--kpi-danger);
}

.ds-kp-rec.tone-ok::before { background: var(--kpi-ok); }
.ds-kp-rec.tone-warn::before { background: var(--kpi-warn); }
.ds-kp-rec.tone-muted::before { background: var(--kpi-text-3); }

.ds-kp-rec:hover {
  background: var(--kpi-surface-subtle);
  border-color: var(--kpi-border-strong);
}

.ds-kp-rec-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ds-kp-rec-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 680;
  color: var(--kpi-text-1);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-kp-unread {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--kpi-danger);
  flex: none;
}

.ds-kp-stage {
  flex: none;
  padding: 2px 7px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 680;
  white-space: nowrap;
}

.ds-kp-stage.is-danger { background: var(--ds-danger-soft, rgba(220, 38, 38, 0.1)); color: var(--kpi-danger); }
.ds-kp-stage.is-warn { background: var(--ds-warn-soft, rgba(217, 119, 6, 0.12)); color: var(--kpi-warn); }
.ds-kp-stage.is-ok { background: var(--ds-ok-soft, rgba(22, 163, 74, 0.11)); color: var(--kpi-ok); }
.ds-kp-stage.is-blue { background: var(--ds-accent-soft, rgba(37, 99, 235, 0.1)); color: var(--kpi-accent); }
.ds-kp-stage.is-muted { background: var(--kpi-surface-subtle); color: var(--kpi-text-3); }

.ds-kp-rec-sub {
  font-size: 11.5px;
  color: var(--kpi-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-kp-empty {
  padding: 18px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--kpi-text-3);
}

.ds-kp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-top: 1px solid var(--kpi-border);
  background: var(--kpi-surface-subtle);
}

.ds-kp-slots {
  display: inline-flex;
  gap: 4px;
  flex-wrap: wrap;
}

.ds-kp-slot-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--kpi-border);
  border-radius: 7px;
  background: transparent;
  color: var(--kpi-text-2);
  font: inherit;
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
}

.ds-kp-slot-btn.is-on {
  border-color: var(--kpi-accent);
  color: var(--kpi-accent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.09));
}

.ds-kp-demo-btn {
  height: 28px;
  padding: 0 11px;
  border: 1.5px dashed color-mix(in srgb, var(--kpi-warn) 72%, transparent);
  border-radius: 8px;
  background: var(--ds-warn-soft, rgba(217, 119, 6, 0.1));
  color: var(--kpi-warn);
  font: inherit;
  font-size: 11.5px;
  font-weight: 680;
  cursor: pointer;
}

.ds-kp-demo-btn:hover {
  border-color: var(--kpi-warn);
  background: color-mix(in srgb, var(--kpi-warn) 16%, var(--kpi-surface));
}

.ds-kp-link-btn {
  height: 28px;
  padding: 0 11px;
  border: 1px solid var(--kpi-border-strong);
  border-radius: 8px;
  background: var(--kpi-surface);
  color: var(--kpi-text-1);
  font: inherit;
  font-size: 11.5px;
  font-weight: 620;
  white-space: nowrap;
  cursor: pointer;
}

.ds-kp-link-btn:hover {
  background: var(--kpi-surface-hover);
}

/* ==================== 卡片右上角配置菜单 ==================== */
.ds-kpi-menu {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 5;
}

.ds-kpi-menu-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--kpi-text-3);
  cursor: pointer;
  transition: background-color 140ms ease-out, color 140ms ease-out;
}

.ds-kpi-menu-btn:hover,
.ds-kpi-menu-btn[aria-expanded='true'] {
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-1);
}

.ds-kpi-menu-btn:focus-visible {
  outline: 2px solid var(--kpi-accent);
  outline-offset: 1px;
}

.ds-kpi-menu-pop {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 172px;
  padding: 5px;
  border-radius: 10px;
  border: 1px solid var(--kpi-border);
  background: var(--kpi-surface);
  box-shadow: var(--kpi-shadow-float);
}

.ds-kpi-menu-extra {
  padding: 4px 8px 2px;
  font-size: 11px;
  color: var(--kpi-text-3);
}

.ds-kpi-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--kpi-text-2);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ds-kpi-menu-item:hover {
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-1);
}

.ds-kpi-menu-item.is-active {
  color: var(--kpi-tone);
  font-weight: 600;
}

.ds-kpi-menu-item.is-danger {
  color: var(--kpi-danger);
}

.ds-kpi-menu-check {
  font-size: 11px;
}

/* ==================== 全部卡片隐藏态 ==================== */
.ds-kpi-all-hidden {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: calc(12px * var(--kpi-density)) calc(16px * var(--kpi-density));
  border-radius: var(--kpi-radius-card);
  border: 1px dashed var(--kpi-border-strong);
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-2);
  font-size: calc(13px * var(--kpi-font-scale));
}

/* ==================== 合并顶栏模式（唯一清爽单行） ==================== */
.ds-kpi-header.is-merged {
  flex-wrap: nowrap;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid var(--kpi-border);
  border-radius: var(--kpi-radius-card);
  background: var(--kpi-surface);
  box-shadow: var(--kpi-shadow-card);
}

.ds-mh-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 0 1 auto;
}

.ds-mh-brand {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  flex: none;
  padding: 4px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 150ms ease-out;
}

.ds-mh-brand:hover {
  background: var(--kpi-surface-subtle);
}

.ds-mh-brand:focus-visible,
.ds-mh-crumb:focus-visible,
.ds-mh-search-clear:focus-visible {
  outline: 2px solid var(--kpi-accent);
  outline-offset: 2px;
}

.ds-mh-brand-charge {
  font-size: calc(15px * var(--kpi-font-scale));
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--kpi-text-1);
}

.ds-mh-brand-bolt {
  display: inline-flex;
  color: var(--kpi-accent);
}

.ds-mh-brand-link {
  font-size: calc(15px * var(--kpi-font-scale));
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--kpi-text-3);
}

.ds-mh-sep {
  flex: none;
  color: var(--kpi-text-3);
  opacity: 0.55;
  font-size: calc(12px * var(--kpi-font-scale));
}

.ds-mh-crumb {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 188px;
  padding: 2px 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--kpi-text-2);
  font: inherit;
  font-size: calc(12px * var(--kpi-font-scale));
  cursor: pointer;
  transition: background-color 150ms ease-out, color 150ms ease-out;
}

.ds-mh-crumb:hover {
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-1);
}

.ds-mh-status {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 220px;
  padding: 3px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--kpi-border);
  border-radius: var(--kpi-radius-pill);
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-3);
  font-size: calc(11.5px * var(--kpi-font-scale));
  font-weight: 500;
}

.ds-mh-scope {
  width: 158px;
  --rs-h: 28px;
  --rs-font: calc(11.5px * var(--kpi-font-scale));
}

.ds-mh-station-pill {
  height: 24px;
  max-width: 150px;
  padding: 0 8px;
  font-size: calc(11px * var(--kpi-font-scale));
  flex: 0 1 auto;
  min-width: 0;
}

.ds-mh-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 220px;
  min-width: 130px;
  max-width: 440px;
  height: 32px;
  padding: 0 8px 0 10px;
  border: 1px solid var(--kpi-border);
  border-radius: var(--kpi-radius-control);
  background: var(--kpi-surface-subtle);
  color: var(--kpi-text-3);
  transition:
    border-color 160ms ease-out,
    background-color 160ms ease-out,
    box-shadow 160ms ease-out,
    color 160ms ease-out;
}

.ds-mh-search:focus-within {
  border-color: #60a5fa;
  background: var(--kpi-surface);
  color: var(--kpi-accent);
  box-shadow: 0 0 0 3px rgba(96, 165, 250, 0.18);
}

.ds-mh-search-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--kpi-text-1);
  font: inherit;
  font-size: calc(12.5px * var(--kpi-font-scale));
}

.ds-mh-search-input::placeholder {
  color: var(--kpi-text-3);
}

.ds-mh-search-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--kpi-border);
  color: var(--kpi-text-2);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 140ms ease-out, color 140ms ease-out;
}

.ds-mh-search-clear:hover {
  background: var(--kpi-accent);
  color: #ffffff;
}

.ds-mh-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border: 1px solid var(--kpi-border-strong);
  border-radius: 5px;
  background: var(--kpi-surface);
  color: var(--kpi-text-3);
  font-size: 10.5px;
  line-height: 1;
  font-family: var(--ds-font-mono, ui-monospace, 'SFMono-Regular', Menlo, monospace);
}

.is-merged .ds-kpi-actions {
  flex: 0 0 auto;
  flex-wrap: nowrap;
  gap: 6px;
}

.ds-kpi-btn.is-icon-btn {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: 8px;
  justify-content: center;
}

.is-merged .ds-kpi-actions .ds-kpi-btn.is-icon-btn {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 8px;
}

.is-merged .ds-sim-split .ds-kpi-btn.is-icon-btn.ds-sim-main {
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 8px 0 0 8px;
}

.is-merged .ds-kpi-actions .ds-sim-caret {
  width: 22px;
  height: 30px;
  padding: 0;
  border-radius: 0 8px 8px 0;
  justify-content: center;
}

.is-merged .ds-mh-home {
  border-color: color-mix(in srgb, var(--kpi-accent) 30%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.08));
  color: var(--kpi-accent);
}

.is-merged .ds-mh-home:hover {
  border-color: var(--kpi-accent);
  background: color-mix(in srgb, var(--kpi-accent) 16%, var(--kpi-surface));
  color: var(--kpi-accent);
}

@media (max-width: 1400px) {
  .ds-mh-crumb {
    max-width: 120px;
  }

  .ds-mh-status {
    max-width: 168px;
  }

  .ds-mh-station-pill {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ds-kpi-card,
  .ds-kpi-btn,
  .ds-kpi-menu-btn,
  .ds-mh-brand,
  .ds-mh-crumb,
  .ds-mh-search,
  .ds-mh-search-clear {
    transition: none;
  }

  .ds-kpi-card:hover {
    transform: none;
  }
}
</style>
