<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  INBOX_BRIDGE_MODULE,
  INBOX_FIELD_CHANNELS,
  INBOX_RAIL_MODULES,
  INBOX_RECORD_STATUS,
  INBOX_ROLES,
  INBOX_STAGE_FILTERS,
  shortStationName,
} from '../models/stationInboxModel.js'
import InboxOverviewGallery from './InboxOverviewGallery.vue'
import InboxStationDetail from './InboxStationDetail.vue'
import InboxTriageView from './InboxTriageView.vue'
import InboxTasksView from './InboxTasksView.vue'
import InboxOpsViews from './InboxOpsViews.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'
import StationInboxModals from './StationInboxModals.vue'

// ChargeLink 站点回传协同台主工作台（v13 完整 Vue 结构）：
// - 左侧 58px 极简图标轨 + Hover 弹出白灰悬浮子栏（移入子栏可直接筛选/点选，释放 236px 主舞台宽度）
// - 中央 48px 顶栏（符号化「主图」「导出」操作）+ 单行值班状态条（含空闲枪与 SSE 状态入口）+ 独立滚动六模块主舞台
// - 右侧 296px 移动端信息流（可折叠为 48px 竖条，快捷键 `]`），作为全工作台唯一的回传角色筛选依据
// - 2D/3D 空间舞台完全复用真实高德地图与魏都 3D 城市建筑建模，并支持 2D 沉浸式全屏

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
])

const searchInputRef = ref(null)
const mainScrollRef = ref(null)
const navSidebarRef = ref(null)
const hoverSubpanelRef = ref(null)
const subBodyRef = ref(null)
const topbarRef = ref(null)
const hookBannerRef = ref(null)
const mobileRailListRef = ref(null)
const simMenuOpen = ref(false)
const simMenuRef = ref(null)

// 滚动容器底部 24px 渐隐遮罩状态（内容滚到底或未溢出时自动消失）
const fadeMainStage = ref(false)
const fadeSubBody = ref(false)
const fadeMobileRail = ref(false)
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
  updateScrollFade(mobileRailListRef.value, fadeMobileRail)
}

function handleMainStageScroll() {
  updateScrollFade(mainScrollRef.value, fadeMainStage)
}

function handleSubBodyScroll() {
  updateScrollFade(subBodyRef.value, fadeSubBody)
}

function handleMobileRailScroll() {
  updateScrollFade(mobileRailListRef.value, fadeMobileRail)
}

function scheduleSyncScrollFades() {
  if (fadeSyncRaf !== null) return
  fadeSyncRaf = window.requestAnimationFrame(() => {
    fadeSyncRaf = null
    syncAllScrollFades()
  })
}

// 左侧窄图标轨 hover 悬浮白灰子栏状态（让出顶部面包屑与状态条，其余位置以父按钮中心垂直对齐）
const hoveredModule = ref('')
const hoveredAnchorCenterY = ref(0)
const subpanelTopPx = ref(112)
const subpanelSafeTopPx = ref(112)
const subpanelNotchTopPx = ref(24)
const showSubpanelNotch = ref(true)
let hoverCloseTimer = null

function clearHoverCloseTimer() {
  if (hoverCloseTimer !== null) {
    window.clearTimeout(hoverCloseTimer)
    hoverCloseTimer = null
  }
}

// 计算子栏顶部安全下沿，保证展开时不遮挡顶栏面包屑与可见的值班状态条
function computeSubpanelSafeTop() {
  if (!navSidebarRef.value) return 0
  const sTop = navSidebarRef.value.getBoundingClientRect().top
  const topbarBottom = topbarRef.value ? topbarRef.value.getBoundingClientRect().bottom : sTop
  const hookBottom = hookBannerRef.value ? hookBannerRef.value.getBoundingClientRect().bottom : topbarBottom
  const clearBottom = Math.max(topbarBottom, hookBottom)
  return Math.max(0, Math.ceil(clearBottom - sTop) + 6)
}

function repositionHoverSubpanel() {
  if (!hoveredModule.value || !navSidebarRef.value || !hoverSubpanelRef.value) return
  const sidebarH = navSidebarRef.value.clientHeight
  const safeTop = computeSubpanelSafeTop()
  subpanelSafeTopPx.value = safeTop
  const panelH = hoverSubpanelRef.value.offsetHeight
  const rawTop = hoveredAnchorCenterY.value - panelH / 2
  const maxTop = Math.max(safeTop, sidebarH - panelH)
  const clampedTop = Math.round(Math.min(Math.max(safeTop, rawTop), maxTop))
  subpanelTopPx.value = clampedTop
  const idealNotch = hoveredAnchorCenterY.value - clampedTop
  showSubpanelNotch.value = idealNotch >= 14 && idealNotch <= panelH - 14
  subpanelNotchTopPx.value = Math.round(Math.min(Math.max(18, idealNotch), Math.max(18, panelH - 18)))
  updateScrollFade(subBodyRef.value, fadeSubBody)
}

function openHoverSubpanel(modId, event) {
  clearHoverCloseTimer()
  const btnEl = event?.currentTarget
  if (btnEl && navSidebarRef.value) {
    const sRect = navSidebarRef.value.getBoundingClientRect()
    const bRect = btnEl.getBoundingClientRect()
    hoveredAnchorCenterY.value = (bRect.top - sRect.top) + (bRect.height / 2)
  }
  hoveredModule.value = modId
  nextTick(repositionHoverSubpanel)
}

function scheduleCloseHoverSubpanel() {
  clearHoverCloseTimer()
  hoverCloseTimer = window.setTimeout(() => {
    hoveredModule.value = ''
    hoverCloseTimer = null
  }, 150)
}

function closeHoverSubpanelNow() {
  clearHoverCloseTimer()
  hoveredModule.value = ''
}

const hoverModuleMeta = computed(() => {
  if (hoveredModule.value === 'bridge') return INBOX_BRIDGE_MODULE
  if (hoveredModule.value === 'triage') return { ...INBOX_RAIL_MODULES[1], title: '回传处理单' }
  return INBOX_RAIL_MODULES.find(m => m.id === hoveredModule.value) || INBOX_RAIL_MODULES[0]
})

// 重点站点按异常类型分组抽屉展开态（全部默认折叠，点击按需展开）
const watchGroupOpen = ref({
  fault: false,
  issue: false,
  blocked: false,
})

// 右侧移动端信息流默认仅展示前 3 条，点击底部按钮可展开全部
const mobileRailExpanded = ref(false)
const pendingTriageRecords = ref(new Set())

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

const MOBILE_RAIL_DEFAULT_LIMIT = 3

const displayedMobileRailRecords = computed(() => {
  const list = st.value.mobileRailRecords.value || []
  return mobileRailExpanded.value ? list : list.slice(0, MOBILE_RAIL_DEFAULT_LIMIT)
})

const hiddenMobileRailCount = computed(() => {
  const total = (st.value.mobileRailRecords.value || []).length
  return Math.max(0, total - MOBILE_RAIL_DEFAULT_LIMIT)
})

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

const SIM_EVENT_BTNS = [
  { key: 'wrong-bay', dot: 'danger', name: '填错枪号', side: '改绑' },
  { key: 'fault', dot: 'danger', name: '故障封枪', side: '运维' },
  { key: 'owner-block', dot: 'warn', name: '油车占位', side: '车主' },
  { key: 'repair', dot: 'ok', name: '修后回传', side: '运维' },
  { key: 'lock', dot: 'accent', name: '预约锁桩', side: '车主' },
  { key: 'plot-drift', dot: 'warn', name: '地块围栏漂移', side: '勘察' },
]

const MOBILE_ROLE_CHIPS = [
  { key: 'all', label: '全部', cls: '' },
  { key: 'owner', label: '车主', cls: 'c-owner' },
  { key: 'ops', label: '运维', cls: 'c-ops' },
  { key: 'survey', label: '勘察', cls: 'c-survey' },
]

const TRIAGE_KIND_LIST = [
  { id: 'all', label: '全部回传', dot: 'accent' },
  { id: 'wrong_bay', label: '枪号冲突', dot: 'danger' },
  { id: 'gps_drift', label: '围栏漂移', dot: 'warn' },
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
  if (modId === 'triage') return sum.activeIssueCount
  if (modId === 'tasks') return sum.openTasksCount
  if (modId === 'plots') return sum.driftPlots
  return 0
}

function quickStationBadge(snap) {
  if (snap.fullStationSealed) return { text: '全站封停', cls: 'sealed', dot: 'danger', group: 'fault' }
  if (snap.fault > 0) return { text: `${snap.fault}故障`, cls: 'hot', dot: 'danger', group: 'fault' }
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

function mobileCardStatusMeta(recItem) {
  if (recItem.uploadIssue && recItem.status !== 'closed') {
    return { cls: 'is-issue', label: '待纠错' }
  }
  const stKey = recItem.status || 'pending'
  const baseLabel = INBOX_RECORD_STATUS[stKey]?.label || stKey
  const text = recItem.bayNo ? `${recItem.bayNo} 枪 · ${baseLabel}` : baseLabel
  if (stKey === 'unread') return { cls: 'is-unread', label: text }
  if (stKey === 'needmore') return { cls: 'is-needmore', label: text }
  if (stKey === 'closed') return { cls: 'is-closed', label: text }
  if (stKey === 'awaiting') return { cls: 'is-awaiting', label: text }
  return { cls: 'is-pending', label: text }
}

function openStationAndScrollTop({ stationId, mode = 'bays', focusBay = false, bayNo = null }) {
  if (mode !== '3d') st.value.mapFullscreen.value = false
  st.value.openStation(stationId, { mode, focusBay, bayNo })
  closeHoverSubpanelNow()
  if (mainScrollRef.value) mainScrollRef.value.scrollTop = 0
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

function handleSimTrigger(actKey) {
  simMenuOpen.value = false
  st.value.runSimulation(actKey)
}

function handleRailHome() {
  st.value.goOverview({ channel: 'abnormal', stage: 'all' })
  closeHoverSubpanelNow()
}

function pickSubpanelModuleAction(modId, callback) {
  st.value.selectNavModule(modId, false)
  callback?.()
  closeHoverSubpanelNow()
}

function handleHookAction(actKey) {
  if (actKey === 'fault') {
    st.value.goOverview({ channel: 'fault', stage: 'all', mode: 'cards' })
  } else if (actKey === 'top-issue') {
    const top = st.value.overviewSummary.value.topIssue
    if (top) st.value.openRecordContext(top.id)
    else st.value.selectNavModule('triage', false)
  } else if (actKey === 'tasks') {
    st.value.selectNavModule('tasks', false)
  }
}

function handleDocClick(event) {
  if (simMenuOpen.value && simMenuRef.value && !simMenuRef.value.contains(event.target)) {
    simMenuOpen.value = false
  }
}

function handleKeydown(event) {
  if (event.key === 'Escape') {
    if (st.value.isAnyModalOpen.value) {
      st.value.closeAllModals()
      return
    }
    if (st.value.mapFullscreen.value) {
      st.value.toggleMapFullscreen(false)
      return
    }
    if (hoveredModule.value) {
      closeHoverSubpanelNow()
      return
    }
    if (simMenuOpen.value) {
      simMenuOpen.value = false
      return
    }
    if (event.target?.tagName === 'INPUT') {
      event.target.blur()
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
    st.value.isAnyModalOpen.value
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
    searchInputRef.value?.focus()
  } else if (event.key === ']') {
    event.preventDefault()
    st.value.toggleMobileRail()
  }
}

function handleWorkspaceResize() {
  repositionHoverSubpanel()
  syncAllScrollFades()
}

watch(
  [watchGroupOpen, () => st.value.showHealthyInRail.value, hoveredModule],
  () => {
    if (hoveredModule.value) {
      nextTick(repositionHoverSubpanel)
    } else {
      fadeSubBody.value = false
    }
  },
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
    () => displayedMobileRailRecords.value.length,
    () => st.value.mobileRailCollapsed.value,
    mobileRailExpanded,
  ],
  () => {
    nextTick(syncAllScrollFades)
  },
)

onMounted(() => {
  document.addEventListener('click', handleDocClick)
  document.addEventListener('keydown', handleKeydown)
  window.addEventListener('resize', handleWorkspaceResize)
  if (typeof ResizeObserver !== 'undefined') {
    scrollFadeObserver = new ResizeObserver(() => {
      scheduleSyncScrollFades()
    })
    if (mainScrollRef.value) scrollFadeObserver.observe(mainScrollRef.value)
    if (mobileRailListRef.value) scrollFadeObserver.observe(mobileRailListRef.value)
  }
  // 监听主区内部展开/折叠导致的高度变化，及时刷新底部 24px 渐隐遮罩
  if (typeof MutationObserver !== 'undefined' && mainScrollRef.value) {
    scrollFadeMutationObserver = new MutationObserver(() => {
      scheduleSyncScrollFades()
    })
    scrollFadeMutationObserver.observe(mainScrollRef.value, { childList: true, subtree: true })
  }
  nextTick(syncAllScrollFades)
})

onBeforeUnmount(() => {
  clearHoverCloseTimer()
  if (fadeSyncRaf !== null) {
    window.cancelAnimationFrame(fadeSyncRaf)
    fadeSyncRaf = null
  }
  scrollFadeObserver?.disconnect()
  scrollFadeObserver = null
  scrollFadeMutationObserver?.disconnect()
  scrollFadeMutationObserver = null
  document.removeEventListener('click', handleDocClick)
  document.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('resize', handleWorkspaceResize)
})
</script>

<template>
  <div
    class="inbox-v13-shell"
    :class="{
      'is-dark': props.darkTheme,
      'is-map-fullscreen': isMapFs,
    }"
  >
    <!-- 1. 左侧 58px 雾化玻璃图标轨 + Hover 居中弹出白灰悬浮子栏（释放 236px 宽幅主舞台） -->
    <div
      v-if="!isMapFs"
      ref="navSidebarRef"
      class="ib-nav-sidebar"
      @mouseleave="scheduleCloseHoverSubpanel"
    >
      <aside class="ib-nav-rail" aria-label="一级模块导航">
        <button
          type="button"
          class="ib-rail-brand"
          title="回到主地图"
          aria-label="回到主地图"
          @mouseenter="closeHoverSubpanelNow"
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
            :class="{ on: st.navModule.value === mod.id, 'is-hovered': hoveredModule === mod.id }"
            :aria-pressed="st.navModule.value === mod.id"
            :aria-label="mod.title"
            :title="mod.title"
            @mouseenter="openHoverSubpanel(mod.id, $event)"
            @focus="openHoverSubpanel(mod.id, $event)"
            @click="st.selectNavModule(mod.id, false)"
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
            :class="{ on: st.navModule.value === 'bridge', 'is-hovered': hoveredModule === 'bridge' }"
            title="通道与规则（SSE 心跳 / 扫码配对 / 守卫规则）"
            aria-label="通道与规则"
            @mouseenter="openHoverSubpanel('bridge', $event)"
            @focus="openHoverSubpanel('bridge', $event)"
            @click="st.selectNavModule('bridge', false)"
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
            @mouseenter="closeHoverSubpanelNow"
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
        </div>
      </aside>

      <!-- Hover 悬浮白灰子栏（不透明实底并让出顶栏面包屑与状态条，移入可自由选择） -->
      <Transition name="ib-sub-pop">
        <aside
          v-if="hoveredModule"
          ref="hoverSubpanelRef"
          class="ib-hover-subpanel"
          :style="{
            top: `${subpanelTopPx}px`,
            '--ib-sub-safe-top': `${subpanelSafeTopPx}px`,
            '--ib-sub-notch-y': `${subpanelNotchTopPx}px`,
          }"
          aria-label="模块快捷子栏"
          @mouseenter="clearHoverCloseTimer"
          @mouseleave="scheduleCloseHoverSubpanel"
        >
          <span v-if="showSubpanelNotch" class="ib-sub-notch" aria-hidden="true"></span>
          <div class="ib-sub-hd">
            <h2 class="ib-panel-hd-title">{{ hoverModuleMeta.title }}</h2>
            <span v-if="hoveredModule === 'stations'" class="ib-panel-hd-meta ib-num">
              {{ st.overviewSummary.value.alertStations }}/{{ st.overviewSummary.value.totalStations }} 站
            </span>
            <span
              v-else-if="hoveredModule === 'triage'"
              class="ib-panel-hd-meta"
              :class="st.overviewSummary.value.activeIssueCount ? 'danger' : 'ok'"
            >
              {{ st.overviewSummary.value.activeIssueCount }} 待纠错
            </span>
            <span
              v-else-if="hoveredModule === 'tasks'"
              class="ib-panel-hd-meta"
              :class="st.openTasksCount.value ? 'danger' : 'ok'"
            >
              {{ st.openTasksCount.value }} 待办
            </span>
            <span
              v-else-if="hoveredModule === 'plots'"
              class="ib-panel-hd-meta"
              :class="st.plotStats.value.drift_out ? 'danger' : 'ok'"
            >
              {{ st.plotStats.value.total }} 处
            </span>
            <span v-else-if="hoveredModule === 'review'" class="ib-panel-hd-meta ok">
              {{ st.reviewMetrics.value.closeRate }}%
            </span>
            <span v-else class="ib-panel-hd-meta" :class="effectiveSseOnline ? 'ok' : 'danger'">
              {{ effectiveSseOnline ? '在线' : '断开' }}
            </span>
          </div>

          <div
            ref="subBodyRef"
            class="ib-sub-body ib-scroll-fade"
            :class="{ 'has-bottom-fade': fadeSubBody }"
            @scroll.passive="handleSubBodyScroll"
          >
            <!-- 子栏 A：站点实况（不重复回传角色，角色统一以右侧移动端信息为准） -->
            <template v-if="hoveredModule === 'stations'">
              <div class="ib-panel-kpi-strip">
                <button
                  type="button"
                  class="ib-pk-cell"
                  @click="pickSubpanelModuleAction('stations', () => st.goOverview({ channel: 'abnormal', stage: 'all', mode: 'cards' }))"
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
                  @click="pickSubpanelModuleAction('stations', () => st.goOverview({ channel: 'all', stage: 'all', mode: 'cards' }))"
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
                        :class="{ on: st.activeView.value === 'main' && st.selectedStationId.value === snap.station.id }"
                        @click="openStationAndScrollTop({ stationId: snap.station.id, mode: st.selectedStationId.value ? st.detailMode.value : 'bays' })"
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
                    :class="{ on: st.activeView.value === 'main' && st.selectedStationId.value === snap.station.id }"
                    @click="openStationAndScrollTop({ stationId: snap.station.id, mode: st.selectedStationId.value ? st.detailMode.value : 'bays' })"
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

            <!-- 子栏 B：回传处理单（角色筛选统一跟随右侧移动端信息） -->
            <template v-else-if="hoveredModule === 'triage'">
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
                      hot: item.id !== 'all' && (st.triageKindCounts.value[item.id] ?? 0) > 0,
                      'is-zero': (st.triageKindCounts.value[item.id] ?? 0) === 0,
                    }"
                  >
                    {{ st.triageKindCounts.value[item.id] ?? 0 }}
                  </span>
                </button>
              </div>
            </template>

            <!-- 子栏 C：协同工单（角色筛选统一跟随右侧移动端信息） -->
            <template v-else-if="hoveredModule === 'tasks'">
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

            <!-- 子栏 D：候选地块核验 -->
            <template v-else-if="hoveredModule === 'plots'">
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

            <!-- 子栏 E：值班复盘 -->
            <template v-else-if="hoveredModule === 'review'">
              <div class="ib-menu-sec">
                <div class="ib-menu-sec-hd"><span>复盘与交接</span></div>
                <button type="button" class="ib-menu-btn" @click="pickSubpanelModuleAction('review')">
                  <span class="ib-dot accent"></span>
                  <span class="ib-m-text"><span class="ib-m-main">查看班次复盘</span></span>
                </button>
                <button type="button" class="ib-menu-btn" @click="st.copyShiftSummary(); closeHoverSubpanelNow()">
                  <span class="ib-m-text"><span class="ib-m-main">复制交接摘要</span></span>
                </button>
                <button type="button" class="ib-menu-btn" @click="st.exportSnapshotJson(); closeHoverSubpanelNow()">
                  <span class="ib-m-text"><span class="ib-m-main">导出快照 JSON</span></span>
                </button>
              </div>
            </template>

            <!-- 子栏 F：通道与规则 -->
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
                  <span class="ib-m-text"><span class="ib-m-main">打开配对二维码与规则</span></span>
                </button>
              </div>
            </template>
          </div>
        </aside>
      </Transition>
    </div>

    <!-- 2. 中央主工作区（52px 浮动雾化顶栏 + 独立滚动主舞台） -->
    <div class="ib-workspace">
      <header v-if="!isMapFs" ref="topbarRef" class="ib-topbar">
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
            type="button"
            class="ib-pill icon-only ghost"
            title="返回主地图（需求 / 服务 / 选址）"
            aria-label="返回主地图"
            @click="emit('select-app-tab', 'monitoring')"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 3.8 5.8 2.2l4.4 1.6L14 2.2v9.9l-3.8 1.6-4.4-1.6L2 13.7z" />
              <path d="M5.8 2.2v9.9M10.2 3.8v9.9" />
            </svg>
          </button>

          <button
            type="button"
            class="ib-pill icon-only ghost"
            title="导出站点快照 JSON"
            aria-label="导出站点快照 JSON"
            @click="st.exportSnapshotJson()"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M8 2.5v7.5M5.2 7.4 8 10.2l2.8-2.8" />
              <path d="M2.8 11.4v1.3a1 1 0 0 0 1 1h8.4a1 1 0 0 0 1-1v-1.3" />
            </svg>
          </button>

          <div ref="simMenuRef" class="ib-menu-wrap">
            <button
              type="button"
              class="ib-pill card-bg"
              :aria-expanded="simMenuOpen"
              @click.stop="simMenuOpen = !simMenuOpen"
            >
              <span>演练</span>
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 4.5 6 7.5l3-3" />
              </svg>
            </button>

            <div v-if="simMenuOpen" class="ib-pop-menu" role="menu">
              <div class="ib-mcap">异常上报演练</div>
              <button
                v-for="item in SIM_EVENT_BTNS"
                :key="item.key"
                type="button"
                class="ib-mi"
                @click="handleSimTrigger(item.key)"
              >
                <span class="ib-dot" :class="item.dot"></span>
                <span>{{ item.name }}</span>
                <small>{{ item.side }}</small>
              </button>
            </div>
          </div>

          <button
            type="button"
            class="ib-pill icon-only"
            :title="st.mobileRailCollapsed.value ? '展开右侧移动端信息流 (])' : '收起右侧移动端信息流 (])'"
            aria-label="切换右侧移动端信息流"
            :aria-expanded="!st.mobileRailCollapsed.value"
            @click="st.toggleMobileRail()"
          >
            <svg v-if="st.mobileRailCollapsed.value" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="2" />
              <path d="M10 2.5v11M7 6l-2 2 2 2" />
            </svg>
            <svg v-else width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="2" y="2.5" width="12" height="11" rx="2" />
              <path d="M10 2.5v11M5 6l2 2-2 2" />
            </svg>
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
          <!-- 顶部值班状态条（雾化浅底 + 黑色边框） -->
          <section
            v-if="!isMapFs && !(st.activeView.value === 'main' && st.currentSnapshot.value)"
            ref="hookBannerRef"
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
                <span v-else class="ib-hook-clause is-ok">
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
                    title="点击前往服务分析查看 10 分钟覆盖收缩与需求/选址联动（CL-OPS-STD v1.0）"
                    @click="emit('select-app-tab', 'monitoring')"
                  >
                    <span>联动 {{ st.operationalImpact.value.serviceAffectedStations.length }} 站{{ st.operationalImpact.value.chronicDemandStations.length ? ` · ${st.operationalImpact.value.chronicDemandStations.length} 站常障` : '' }}</span>
                  </button>
                </template>
              </div>

              <div class="ib-hook-right">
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
            @push-reroute="payload => st.handleTriagePushReroute(payload)"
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
            :task-role-filter="st.taskRoleFilter.value"
            :task-status-scope="st.taskStatusScope.value"
            :task-stats="st.taskStats.value"
            :flash-confirm-id="st.flashConfirmId.value"
            @update:task-role-filter="val => { st.taskRoleFilter.value = val }"
            @update:task-status-scope="val => { st.taskStatusScope.value = val }"
            @task-action="({ task, action }) => st.handleTaskAction(task, action)"
            @jump-station="({ stationId, bayNo }) => openStationAndScrollTop({ stationId, mode: 'bays', focusBay: true, bayNo })"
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
            :bay-condition="st.currentBayCondition.value"
            :bay-actions="st.currentBayActions.value"
            :active-record="st.currentBayActiveRecord.value"
            :site-record="st.currentSiteRecord.value"
            :site-record-busy="pendingTriageRecords.has(st.currentSiteRecord.value?.id)"
            :owner-fb-count="st.currentBayOwnerFbCount.value"
            :owner-gate="st.ownerGate.value"
            :push-banner="st.pushBanner.value"
            :five-hour-arrivals="st.currentFiveHourArrivals.value"
            :donut-data="st.currentDonutData.value"
            :hour-offset="st.hourOffset.value"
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
            @focus-state="key => st.focusBayByState(key)"
            @focus-first-error="st.focusFirstErrorBay()"
            @request-quick-state="({ stationId, bayNo, state }) => st.requestQuickBayState(stationId, bayNo, state)"
            @open-state-control="({ station, bay, targetState, actionLabel }) => st.openStateControlModal(station, bay, { targetState, actionLabel })"
            @quick-set-state="({ stationId, bayNo, state, reason }) => st.quickSetBayState(stationId, bayNo, state, reason)"
            @toggle-full-seal="({ stationId, seal }) => st.toggleStationFullSeal(stationId, { seal })"
            @jump-app-tab="tabKey => emit('select-app-tab', tabKey)"
            @bay-action="key => st.handleBayAction(key)"
            @dispatch-gate-repair="st.handleDispatchGateRepair()"
            @record-action="({ record, actionKey }) => st.handleRecordAction(record, actionKey)"
            @update-record-status="updateTriageStatus"
            @jump-task="taskId => st.jumpToTaskFromReceipt(taskId)"
            @quick-reassign="({ recordId, newBayNo }) => st.quickReassignBay(recordId, newBayNo)"
            @quick-false-alarm="recId => st.quickMarkFalseAlarm(recId)"
            @open-quickfix="recId => { st.quickFixRecId.value = recId }"
            @open-lightbox="payload => { st.lightboxData.value = payload }"
            @revert-cover="sid => st.revertStationCover(sid)"
            @restore-history-cover="sid => st.restoreStationHistoryCover(sid)"
            @approve-cover="sid => st.approveStationCover(sid)"
            @run-sim="({ actKey, stationId, bayNo }) => st.runSimulation(actKey, { stationId, bayNo })"
            @advance-hour="st.advanceChartHour()"
            @reset-hour="st.resetChartHour()"
            @select-station="sid => handleSelectStationInMap(sid, false)"
            @open-survey="handleOpenSurvey"
            @toggle-layer="key => st.toggleMapLayer(key)"
            @toggle-fullscreen="st.toggleMapFullscreen()"
            @update:map-callout-hidden="val => { st.mapCalloutHidden.value = val }"
            @select-3d-bay="payload => st.handle3DBaySelected(payload)"
            @notify="msg => st.showToast(msg)"
          />

          <InboxOverviewGallery
            v-else
            :active-channel="st.activeChannel.value"
            :active-role="st.mobileRailRole.value"
            :search-query="st.searchQuery.value"
            :scope-options="st.fieldScopeOptions.value"
            :grid-mode="st.gridMode.value"
            :sort-by="st.sortBy.value"
            :paged-snapshots="st.pagedSnapshots.value"
            :total-visible-count="st.visibleSnapshots.value.length"
            :all-snapshots="st.allSnapshots.value"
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
            @select-overview-station="sid => handleSelectStationInMap(sid, true)"
            @open-station="openStationAndScrollTop"
            @load-more="st.loadMoreList()"
            @reset-filters="st.resetFilters()"
            @fix-bay="({ stationId, bayNo }) => openStationAndScrollTop({ stationId, mode: 'bays', focusBay: true, bayNo })"
            @fix-cover="sid => st.revertStationCover(sid)"
            @open-survey="handleOpenSurvey"
            @toggle-layer="key => st.toggleMapLayer(key)"
            @toggle-fullscreen="st.toggleMapFullscreen()"
            @update:map-callout-hidden="val => { st.mapCalloutHidden.value = val }"
            @notify="msg => st.showToast(msg)"
          />
        </main>
      </div>
    </div>

    <!-- 3. 右侧镜像雾化浮动面板（300px，可一键折叠成 48px 竖条） -->
    <aside
      v-if="!isMapFs"
      class="ib-mobile-rail"
      :class="{ 'is-collapsed': st.mobileRailCollapsed.value }"
      aria-label="移动端信息流"
    >
      <div v-if="st.mobileRailCollapsed.value" class="ib-mrail-collapsed-strip">
        <button
          type="button"
          class="ib-mrail-expand-btn"
          title="展开移动端信息流 (])"
          aria-label="展开移动端信息流"
          @click="st.toggleMobileRail(false)"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <path d="M10 2.5v11M7 6l-2 2 2 2" />
          </svg>
        </button>
        <span
          class="ib-menu-cnt"
          :class="{ hot: st.roleUnreadCounts.value.all > 0 }"
          style="margin:0"
        >
          {{ st.roleUnreadCounts.value.all > 0 ? st.roleUnreadCounts.value.all : st.allRecords.value.length }}
        </span>
        <span class="ib-mrail-vert-lbl">移动端信息</span>
      </div>

      <template v-else>
        <div class="ib-mrail-hd">
          <div class="ib-mrail-title-row">
            <h2>移动端信息</h2>
            <span class="ib-mrail-cnt">{{ st.mobileRailRecords.value.length }}</span>
            <button
              v-if="st.selectedStationId.value"
              type="button"
              class="ib-mrail-scope-btn"
              :class="{ on: st.mobileRailOnlyCurStation.value }"
              @click="st.mobileRailOnlyCurStation.value = !st.mobileRailOnlyCurStation.value"
            >
              {{ st.mobileRailOnlyCurStation.value ? '仅本站' : '全站' }}
            </button>
            <button
              type="button"
              class="ib-mrail-fold-btn"
              title="收起右侧信息流 (])"
              aria-label="收起右侧信息流"
              @click="st.toggleMobileRail(true)"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="2" y="2.5" width="12" height="11" rx="2" />
                <path d="M10 2.5v11M5 6l2 2-2 2" />
              </svg>
            </button>
          </div>

          <div class="ib-mrail-filters" title="切换角色将同步筛选站点实况、处理单与协同工单">
            <button
              v-for="chip in MOBILE_ROLE_CHIPS"
              :key="chip.key"
              type="button"
              class="ib-mrail-chip"
              :class="[chip.cls, { on: st.mobileRailRole.value === chip.key }]"
              @click="st.mobileRailRole.value = chip.key"
            >
              <InboxRoleIcon :role="chip.key" :size="12" />
              <span>{{ chip.label }}</span>
              <span v-if="chip.key !== 'all'" class="ib-mchip-cnt ib-num">{{ st.roleOpenCounts.value[chip.key] ?? 0 }}</span>
            </button>
          </div>
        </div>

        <div
          ref="mobileRailListRef"
          class="ib-mrail-list ib-scroll-fade"
          :class="{ 'has-bottom-fade': fadeMobileRail }"
          @scroll.passive="handleMobileRailScroll"
        >
          <button
            v-for="recItem in displayedMobileRailRecords"
            :key="recItem.id"
            type="button"
            class="ib-mcard"
            :class="[
              `role-${recItem.role}`,
              {
                'is-urgent': Boolean(recItem.uploadIssue && recItem.status !== 'closed'),
                'is-sel': st.selectedRecId.value === recItem.id,
              },
            ]"
            @click="st.openRecordContext(recItem.id)"
          >
            <span
              v-if="st.recordArrivals.value.has(recItem.id)"
              :key="st.recordArrivals.value.get(recItem.id).startedAt"
              class="ib-mcard-arrival"
              :data-severity="st.recordArrivals.value.get(recItem.id).severity"
              aria-hidden="true"
            ></span>
            <div class="ib-mcard-top">
              <span class="ib-mcard-id-badge">
                <InboxRoleIcon :role="recItem.role" :size="12" />
                <span>{{ INBOX_ROLES[recItem.role]?.side || '移动端' }}</span>
              </span>
              <span class="ib-mcard-time">
                <i v-if="recItem.unread" class="ib-dot accent"></i>
                <span>{{ recItem.recvAt }}</span>
              </span>
            </div>

            <div class="ib-mcard-title">{{ recItem.title }}</div>

            <div class="ib-mcard-foot">
              <span class="ib-mcard-loc">
                {{ recItem.stationId ? `${shortStationName(recItem.stationName)}${recItem.bayNo ? ` · ${recItem.bayNo}枪` : ''}` : `候选点 ${recItem.plot || recItem.stationName || '-'}` }}
              </span>
              <span
                class="ib-mcard-pill"
                :class="mobileCardStatusMeta(recItem).cls"
              >
                <i class="ib-mcard-st-dot" aria-hidden="true"></i>
                <span>{{ mobileCardStatusMeta(recItem).label }}</span>
              </span>
            </div>
          </button>

          <button
            v-if="hiddenMobileRailCount > 0"
            type="button"
            class="ib-mrail-more-btn"
            @click="mobileRailExpanded = !mobileRailExpanded"
          >
            <span>{{ mobileRailExpanded ? '收起，仅看前 3 条' : `展开其余 ${hiddenMobileRailCount} 条` }}</span>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" :style="{ transform: mobileRailExpanded ? 'rotate(180deg)' : 'none' }" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" />
            </svg>
          </button>

          <div v-if="st.mobileRailRecords.value.length === 0" class="ib-mrail-empty">
            <span class="ib-empty-ico" aria-hidden="true">
              <svg v-if="st.mobileRailRole.value !== 'all' || (st.selectedStationId.value && st.mobileRailOnlyCurStation.value)" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2.5 3.5h13l-4.8 5.6v4.4l-3.4 1.5V9.1L2.5 3.5z" />
              </svg>
              <svg v-else width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="3.5" width="12" height="11" rx="2" />
                <path d="M3 10.5h3.5l1.2 1.6h2.6l1.2-1.6H15" />
              </svg>
            </span>
            <template v-if="st.selectedStationId.value && st.mobileRailOnlyCurStation.value">
              <strong class="ib-empty-title">本站暂无回传记录</strong>
              <span class="ib-empty-desc">
                已限定「仅本站」{{ st.mobileRailRole.value !== 'all' ? `与「${INBOX_ROLES[st.mobileRailRole.value]?.name || ''}」角色` : '' }}
              </span>
              <div class="ib-empty-acts">
                <button type="button" class="ib-pill xs card-bg" @click="st.mobileRailOnlyCurStation.value = false">
                  切回全站
                </button>
                <button
                  v-if="st.mobileRailRole.value !== 'all'"
                  type="button"
                  class="ib-pill xs card-bg"
                  @click="st.mobileRailRole.value = 'all'"
                >
                  清除角色筛选
                </button>
              </div>
            </template>
            <template v-else-if="st.mobileRailRole.value !== 'all'">
              <strong class="ib-empty-title">该角色下暂无回传</strong>
              <span class="ib-empty-desc">
                当前仅显示「{{ INBOX_ROLES[st.mobileRailRole.value]?.name || st.mobileRailRole.value }}」角色，共 {{ st.allRecords.value.length }} 条全部回传
              </span>
              <button type="button" class="ib-pill xs card-bg" @click="st.mobileRailRole.value = 'all'">
                清除角色筛选
              </button>
            </template>
            <template v-else>
              <strong class="ib-empty-title">暂无移动端回传信息</strong>
              <span class="ib-empty-desc">手机端上报故障、锁桩或勘察后将在此实时显示</span>
              <button type="button" class="ib-pill xs card-bg" @click="st.runSimulation('owner-block')">
                模拟回传演练
              </button>
            </template>
          </div>
        </div>
      </template>
    </aside>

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
      @submit-survey-assign="payload => st.submitSurveyAssign(payload)"
      @submit-dispatch-confirm="payload => st.submitDispatchConfirm(payload)"
      @submit-notify-confirm="payload => st.submitNotifyConfirm(payload)"
      @submit-state-control="payload => st.submitStateControl(payload)"
      @submit-needmore-confirm="payload => st.submitNeedmoreConfirm(payload)"
      @undo="st.performUndo()"
      @pause-toast="st.pauseToast()"
      @resume-toast="st.resumeToast()"
      @notify="msg => st.showToast(msg)"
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

  --ib-rail-w: 60px;
  --ib-mobile-rail-w: 300px;
  --ib-mobile-rail-collapsed-w: 48px;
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

  /* 表面基底与层级直接映射全站 style.css token，保留用户确认的蓝/杏黄柔和背景光晕 */
  --ib-surface-page: var(--surface-page);
  --ib-surface-page-bg:
    radial-gradient(ellipse 64% 58% at 3% 4%, rgba(142, 188, 238, 0.72) 0%, rgba(178, 210, 244, 0.34) 44%, transparent 74%),
    radial-gradient(ellipse 64% 58% at 97% 96%, rgba(238, 212, 146, 0.72) 0%, rgba(244, 226, 178, 0.34) 44%, transparent 74%),
    var(--ib-surface-page);
  --ib-surface-panel: rgba(244, 247, 252, 0.50);
  --ib-surface-card: var(--surface-card);
  --ib-popover-bg: rgba(250, 251, 254, 0.96);
  --ib-surface-subtle: var(--surface-subtle);
  --ib-surface-raised: var(--surface-raised);

  /* 两侧浮动边栏与顶栏雾化玻璃透底层（清晰透出背后蓝黄光晕 + 高光白边） */
  --ib-sidebar-glass-bg: rgba(244, 247, 252, 0.42);
  --ib-sidebar-glass-border: rgba(255, 255, 255, 0.62);
  --ib-sidebar-chrome-bg: rgba(236, 241, 248, 0.36);
  --ib-sidebar-card-bg: rgba(248, 250, 253, 0.66);
  /* 左侧 Hover 白灰悬浮子栏（不透明实底映射全站 --surface-card，防止透出背后页面文字） */
  --ib-subpanel-bg: var(--surface-card);
  --ib-subpanel-hd-bg: var(--surface-subtle);
  --ib-subpanel-border: rgba(255, 255, 255, 0.88);
  --ib-subpanel-ring: var(--border-strong);
  --ib-subpanel-shadow: 0 18px 42px -10px rgba(15, 23, 42, 0.18), 0 4px 14px -4px rgba(15, 23, 42, 0.08);

  --ib-rail-bg: rgba(225, 231, 241, 0.46);
  --ib-rail-hover: rgba(37, 99, 235, 0.08);
  --ib-rail-active-bg: #2563eb;
  --ib-rail-active-ring: rgba(37, 99, 235, 0.30);
  --ib-rail-border: rgba(20, 32, 56, 0.08);
  --ib-rail-ink: #5a6678;
  --ib-rail-ink-hover: #1d4ed8;
  --ib-rail-ink-active: #ffffff;
  --ib-rail-badge-bg: var(--ib-status-danger-fill);
  --ib-rail-badge-text: var(--ib-on-danger);

  /* 品牌字标对齐全站 TopNavBar（Charge 深灰 + 实心蓝闪电 + Link 灰） */
  --ib-brand-charge: #111827;
  --ib-brand-bolt: #2563eb;
  --ib-brand-link: #6b7280;

  --ib-border-hairline: var(--border-hairline);
  --ib-border-strong: var(--border-strong);
  --ib-shadow-sidebar: 0 10px 28px -8px rgba(15, 23, 42, 0.12), 0 3px 10px -3px rgba(15, 23, 42, 0.06);
  --ib-shadow-card: 0 6px 18px -4px rgba(15, 23, 42, 0.12), 0 2px 5px -1px rgba(15, 23, 42, 0.07);
  --ib-shadow-wing-item: 0 2px 6px -2px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.05);
  --ib-shadow-item: 0 2px 8px -2px rgba(15, 23, 42, 0.10), 0 1px 2px rgba(15, 23, 42, 0.05);
  --ib-shadow-btn: 0 2px 6px -1px rgba(15, 23, 42, 0.12), 0 1px 2px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.72);
  --ib-shadow-float: 0 12px 28px -4px rgba(20, 32, 56, 0.16), 0 3px 8px rgba(20, 32, 56, 0.07);
  --ib-shadow-popover: 0 18px 42px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);
  --ib-shadow-cta: 0 6px 16px -4px rgba(37, 99, 235, 0.36), 0 2px 4px rgba(37, 99, 235, 0.18);
  --ib-shadow-badge: 0 2px 8px rgba(15, 23, 42, 0.16);
  /* 弹窗半透明中性遮罩与不透明实底，隔绝底层页面重影 */
  --ib-modal-backdrop: rgba(15, 23, 42, 0.45);
  --ib-modal-surface: #fbfcfe;

  --ib-btn-sec-bg: linear-gradient(180deg, #f8fafe 0%, #e7ecf4 100%);
  --ib-btn-ghost-bg: linear-gradient(180deg, #eaeff7 0%, #dce3ee 100%);
  --ib-btn-border: rgba(20, 32, 56, 0.18);

  /* 原黑色背景压舱横幅/站头/双图表改用清晰黑色边框 + 雾化浅底替代，保留原版 v13 层级 */
  --ib-ink-frame: #141820;
  --ib-ink-frame-bg: rgba(249, 250, 253, 0.86);
  --ib-hook-bar-bg: rgba(249, 250, 253, 0.86);
  --ib-hook-bar-border: #141820;
  --ib-hook-bar-shadow: 0 6px 18px -6px rgba(15, 23, 42, 0.12), 0 2px 5px -1px rgba(15, 23, 42, 0.06);
  --ib-hook-chip-bg: rgba(226, 232, 241, 0.62);
  --ib-hook-chip-bg-hover: rgba(212, 220, 232, 0.85);
  --ib-hook-chip-border: rgba(20, 32, 56, 0.14);
  --ib-hook-chip-ink: #141a26;
  --ib-hook-chip-danger-bg: var(--ib-status-danger-fill);
  --ib-hook-chip-danger-ink: var(--ib-on-danger);
  --ib-hook-chip-warn-bg: var(--ib-status-warn-fill);
  --ib-hook-chip-warn-ink: var(--ib-on-warn);
  --ib-hook-chip-ok-bg: var(--ib-status-ok-soft);
  --ib-hook-chip-ok-ink: var(--ib-on-ok);
  --ib-hook-sim-bg: rgba(226, 232, 241, 0.56);
  --ib-hook-sim-ink: #3c475a;

  /* 雾化玻璃分段控件（通透磨砂轨 + 钴蓝高光滑块） */
  --ib-glass-seg-bg: linear-gradient(155deg, rgba(255, 255, 255, 0.60) 0%, rgba(244, 247, 252, 0.32) 55%, rgba(255, 255, 255, 0.52) 100%);
  --ib-glass-seg-border: rgba(255, 255, 255, 0.88);
  --ib-glass-seg-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95), inset 0 -1px 0 rgba(17, 20, 26, 0.06), 0 8px 22px -8px rgba(15, 23, 42, 0.14), 0 1px 2px rgba(15, 23, 42, 0.05), 0 0 0 1px rgba(17, 20, 26, 0.07);
  --ib-glass-seg-hover: rgba(255, 255, 255, 0.56);
  --ib-glass-thumb-bg: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  --ib-glass-thumb-ink: #ffffff;
  --ib-glass-thumb-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 -1px 0 rgba(29, 78, 216, 0.35), 0 5px 14px -3px rgba(37, 99, 235, 0.38);

  /* 单色黑/白站点微缩枪位条（黑块空闲、白框非空闲、柔粉斜纹报错）与右栏白底胶囊 */
  --ib-mono-idle-fill: #141820;
  --ib-mono-busy-fill: #fcfdff;
  --ib-mono-busy-border: rgba(20, 24, 32, 0.24);
  --ib-mono-err-fill: #f6e2e5;
  --ib-mono-err-stripe: #d48d98;
  --ib-mono-err-border: #ad6672;
  --ib-mchip-bg: #fcfdff;
  --ib-mchip-stroke: #181c24;
  --ib-mchip-shadow: 0 3px 10px -3px rgba(15, 23, 42, 0.14), 0 1px 2px rgba(15, 23, 42, 0.08);
  --ib-mchip-shadow-on: 0 5px 14px -3px rgba(37, 99, 235, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.22);

  --ib-text-primary: var(--text-primary);
  --ib-text-secondary: var(--text-secondary);
  --ib-text-muted: var(--text-muted);

  --ib-accent: #2563eb;
  --ib-accent-hover: #1d4ed8;
  --ib-accent-soft: rgba(37, 99, 235, 0.10);
  --ib-accent-border: rgba(37, 99, 235, 0.28);
  --ib-on-accent: #ffffff;
  --ib-ink-pill: #2563eb;
  --ib-ink-pill-hover: #1d4ed8;
  --ib-ink-pill-text: #ffffff;
  --ib-bay-sel-border: #2563eb;
  --ib-bay-sel-ring: rgba(37, 99, 235, 0.16);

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
  --ib-mcard-owner-a: rgba(124, 96, 188, 0.08);
  --ib-mcard-owner-b: rgba(255, 255, 255, 0.56);
  --ib-mcard-owner-pill-bg: rgba(124, 96, 188, 0.11);
  --ib-mcard-owner-pill-ink: #5d4a88;

  --ib-mcard-ops-a: rgba(61, 125, 168, 0.08);
  --ib-mcard-ops-b: rgba(255, 255, 255, 0.56);
  --ib-mcard-ops-pill-bg: rgba(61, 125, 168, 0.11);
  --ib-mcard-ops-pill-ink: #2f5f7e;

  --ib-mcard-survey-a: rgba(74, 152, 126, 0.08);
  --ib-mcard-survey-b: rgba(255, 255, 255, 0.56);
  --ib-mcard-survey-pill-bg: rgba(74, 152, 126, 0.11);
  --ib-mcard-survey-pill-ink: #2e6654;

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
    radial-gradient(ellipse 62% 58% at 4% 4%, rgba(62, 126, 224, 0.24) 0%, transparent 68%),
    radial-gradient(ellipse 62% 58% at 96% 96%, rgba(226, 174, 72, 0.18) 0%, transparent 68%),
    var(--ib-surface-page);
  --ib-surface-panel: rgba(22, 22, 25, 0.62);
  --ib-popover-bg: var(--surface-card);

  --ib-sidebar-glass-bg: rgba(22, 22, 25, 0.58);
  --ib-sidebar-glass-border: rgba(255, 255, 255, 0.12);
  --ib-sidebar-chrome-bg: rgba(31, 31, 35, 0.44);
  --ib-sidebar-card-bg: rgba(28, 28, 33, 0.68);
  --ib-subpanel-border: rgba(255, 255, 255, 0.12);
  --ib-subpanel-shadow: 0 20px 44px -8px rgba(0, 0, 0, 0.64), 0 4px 12px -2px rgba(0, 0, 0, 0.44);

  --ib-rail-bg: rgba(22, 22, 25, 0.56);
  --ib-rail-hover: rgba(59, 130, 246, 0.16);
  --ib-rail-active-bg: #2563eb;
  --ib-rail-active-ring: rgba(37, 99, 235, 0.45);
  --ib-rail-border: rgba(255, 255, 255, 0.10);
  --ib-rail-ink: #a1a1aa;
  --ib-rail-ink-hover: #f4f4f5;
  --ib-rail-ink-active: #ffffff;
  --ib-brand-charge: #f4f4f5;
  --ib-brand-bolt: #10e8a0;
  --ib-brand-link: #a1a1aa;

  --ib-shadow-sidebar: 0 14px 32px -8px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(255, 255, 255, 0.07);
  --ib-shadow-card: 0 6px 18px -3px rgba(0, 0, 0, 0.52), 0 2px 5px rgba(0, 0, 0, 0.34);
  --ib-shadow-wing-item: 0 2px 7px -2px rgba(0, 0, 0, 0.34), 0 1px 2px rgba(0, 0, 0, 0.22);
  --ib-shadow-item: 0 3px 10px -2px rgba(0, 0, 0, 0.42), 0 1px 2px rgba(0, 0, 0, 0.28);
  --ib-shadow-btn: 0 3px 8px -1px rgba(0, 0, 0, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.09);
  --ib-shadow-float: 0 14px 32px rgba(0, 0, 0, 0.56), 0 3px 8px rgba(0, 0, 0, 0.36);
  --ib-shadow-popover: 0 18px 44px rgba(0, 0, 0, 0.68), 0 2px 8px rgba(0, 0, 0, 0.44);
  --ib-shadow-cta: 0 6px 18px -4px rgba(0, 0, 0, 0.48);
  --ib-shadow-badge: 0 2px 10px rgba(0, 0, 0, 0.44);
  --ib-modal-backdrop: rgba(2, 6, 18, 0.62);
  --ib-modal-surface: var(--surface-card);

  --ib-btn-sec-bg: linear-gradient(180deg, #27272c 0%, #1f1f23 100%);
  --ib-btn-ghost-bg: linear-gradient(180deg, #1f1f23 0%, #161619 100%);
  --ib-btn-border: var(--border-strong);

  --ib-ink-frame: rgba(244, 244, 245, 0.32);
  --ib-ink-frame-bg: rgba(22, 22, 25, 0.88);
  --ib-hook-bar-bg: rgba(22, 22, 25, 0.88);
  --ib-hook-bar-border: rgba(244, 244, 245, 0.32);
  --ib-hook-bar-shadow: 0 10px 26px -6px rgba(2, 6, 18, 0.52), 0 2px 6px rgba(2, 6, 18, 0.34);
  --ib-hook-chip-bg: rgba(255, 255, 255, 0.08);
  --ib-hook-chip-bg-hover: rgba(255, 255, 255, 0.15);
  --ib-hook-chip-border: rgba(255, 255, 255, 0.14);
  --ib-hook-chip-ink: #eef2f8;
  --ib-hook-sim-bg: rgba(255, 255, 255, 0.07);
  --ib-hook-sim-ink: #a6b4cb;

  --ib-glass-seg-bg: linear-gradient(155deg, rgba(40, 52, 78, 0.54) 0%, rgba(19, 25, 39, 0.38) 55%, rgba(32, 43, 64, 0.48) 100%);
  --ib-glass-seg-border: rgba(255, 255, 255, 0.16);
  --ib-glass-seg-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 -1px 0 rgba(0, 0, 0, 0.34), 0 8px 22px -6px rgba(2, 6, 18, 0.56), 0 0 0 1px rgba(148, 163, 184, 0.12);
  --ib-glass-seg-hover: rgba(255, 255, 255, 0.09);
  --ib-glass-thumb-bg: linear-gradient(180deg, #3b82f6 0%, #2563eb 100%);
  --ib-glass-thumb-ink: #ffffff;
  --ib-glass-thumb-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24), 0 0 0 1px rgba(96, 165, 250, 0.35), 0 5px 16px -3px rgba(37, 99, 235, 0.48);

  --ib-mono-idle-fill: #f1f5f9;
  --ib-mono-busy-fill: #121722;
  --ib-mono-busy-border: rgba(241, 245, 249, 0.24);
  --ib-mono-err-fill: #472830;
  --ib-mono-err-stripe: #d48996;
  --ib-mono-err-border: #dfa0ab;
  --ib-mchip-bg: rgba(245, 248, 255, 0.94);
  --ib-mchip-stroke: #141820;
  --ib-mchip-shadow: 0 3px 10px -2px rgba(0, 0, 0, 0.44);
  --ib-mchip-shadow-on: 0 5px 14px -2px rgba(37, 99, 235, 0.52), 0 0 0 1px rgba(96, 165, 250, 0.32);

  --ib-accent: #3b82f6;
  --ib-accent-hover: #2563eb;
  --ib-accent-soft: rgba(59, 130, 246, 0.16);
  --ib-accent-border: rgba(96, 165, 250, 0.34);
  --ib-on-accent: #ffffff;
  --ib-ink-pill: #2563eb;
  --ib-ink-pill-hover: #1d4ed8;
  --ib-ink-pill-text: #ffffff;
  --ib-bay-sel-border: #60a5fa;
  --ib-bay-sel-ring: rgba(96, 165, 250, 0.24);

  --ib-status-sky: #83acc7;
  --ib-status-sky-soft: rgba(131, 172, 199, 0.12);
  --ib-status-violet: #aba0c9;
  --ib-status-violet-soft: rgba(171, 160, 201, 0.12);

  --ib-mcard-owner-a: rgba(182, 162, 222, 0.10);
  --ib-mcard-owner-b: rgba(25, 32, 48, 0.60);
  --ib-mcard-owner-pill-bg: rgba(182, 162, 222, 0.18);
  --ib-mcard-owner-pill-ink: #e4dbf6;

  --ib-mcard-ops-a: rgba(124, 182, 217, 0.10);
  --ib-mcard-ops-b: rgba(25, 32, 48, 0.60);
  --ib-mcard-ops-pill-bg: rgba(124, 182, 217, 0.18);
  --ib-mcard-ops-pill-ink: #d4ecf8;

  --ib-mcard-survey-a: rgba(124, 197, 173, 0.10);
  --ib-mcard-survey-b: rgba(25, 32, 48, 0.60);
  --ib-mcard-survey-pill-bg: rgba(124, 197, 173, 0.18);
  --ib-mcard-survey-pill-ink: #d0f0e4;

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

/* ==================== 1. 左侧 58px 图标轨 + Hover 白灰悬浮子栏 ==================== */
.ib-nav-sidebar {
  position: relative;
  flex: none;
  margin: var(--ib-sidebar-gap);
  height: calc(100% - var(--ib-sidebar-gap) * 2);
  display: flex;
  overflow: visible;
  z-index: 65;
}

.ib-nav-rail {
  width: var(--ib-rail-w);
  flex: none;
  height: 100%;
  border-radius: var(--ib-radius-sidebar);
  background: var(--ib-rail-bg);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  box-shadow: var(--ib-shadow-sidebar), inset 0 1px 0 var(--ib-sidebar-glass-border), 0 0 0 1px var(--ib-sidebar-glass-border);
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 12px 0 14px;
  user-select: none;
}

.ib-rail-brand {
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

.ib-rail-btn:hover,
.ib-rail-btn.is-hovered:not(.on) {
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

.ib-rail-util:hover,
.ib-rail-util.is-hovered:not(.on) {
  background: var(--ib-rail-hover);
  color: var(--ib-rail-ink-hover);
}

.ib-rail-util.on {
  background: var(--ib-rail-active-bg);
  color: var(--ib-rail-ink-active);
}

/* Hover 弹出白灰悬浮子栏（不透明实底 + 让出顶栏面包屑与状态条 + 左侧过渡桥防移入闪退） */
.ib-hover-subpanel {
  position: absolute;
  left: calc(100% + 10px);
  top: 0;
  width: 246px;
  max-height: calc(100% - var(--ib-sub-safe-top, 112px));
  border-radius: var(--ib-radius-sidebar);
  background: var(--ib-subpanel-bg);
  border: 1px solid var(--ib-subpanel-border);
  box-shadow: var(--ib-subpanel-shadow), 0 0 0 1px var(--ib-subpanel-ring);
  display: flex;
  flex-direction: column;
  z-index: 70;
}

/* 上延 64px 左侧透明过渡桥，确保从顶部按钮斜向右下方进入让位后的子栏不触发闪退 */
.ib-hover-subpanel::before {
  content: '';
  position: absolute;
  top: -64px;
  bottom: -12px;
  left: -16px;
  width: 18px;
}

.ib-sub-notch {
  position: absolute;
  left: -5px;
  top: var(--ib-sub-notch-y, 24px);
  width: 10px;
  height: 10px;
  margin-top: -5px;
  transform: rotate(45deg);
  background: var(--ib-subpanel-bg);
  border-left: 1px solid var(--ib-subpanel-ring);
  border-bottom: 1px solid var(--ib-subpanel-ring);
  pointer-events: none;
}

.ib-sub-hd {
  height: 44px;
  flex: none;
  padding: 0 14px;
  border-bottom: 1px solid var(--ib-border-hairline);
  border-radius: var(--ib-radius-sidebar) var(--ib-radius-sidebar) 0 0;
  background: var(--ib-subpanel-hd-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ib-panel-hd-title {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 13.5px;
  font-weight: 680;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-panel-hd-meta {
  font-size: 12px;
  font-weight: 560;
  padding: 2px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  color: var(--ib-text-secondary);
  white-space: nowrap;
}

.ib-panel-hd-meta.ok { background: var(--ib-status-ok-soft); border-color: transparent; color: var(--ib-status-ok); }
.ib-panel-hd-meta.danger { background: var(--ib-status-danger-soft); border-color: transparent; color: var(--ib-status-danger); }

.ib-sub-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ib-sub-pop-enter-active {
  transition: opacity 140ms var(--ib-ease-out), transform 160ms var(--ib-ease-out);
}

.ib-sub-pop-leave-active {
  transition: opacity 100ms var(--ib-ease-out), transform 120ms var(--ib-ease-out);
}

.ib-sub-pop-enter-from,
.ib-sub-pop-leave-to {
  opacity: 0;
  transform: translateX(-6px);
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

@container ibwork (max-width: 660px) {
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

/* ==================== 3. 右侧镜像雾化浮动面板（300px / 折叠 48px） ==================== */
.ib-mobile-rail {
  width: var(--ib-mobile-rail-w);
  flex: none;
  margin: var(--ib-sidebar-gap);
  height: calc(100% - var(--ib-sidebar-gap) * 2);
  background: var(--ib-sidebar-glass-bg);
  backdrop-filter: blur(26px) saturate(165%);
  -webkit-backdrop-filter: blur(26px) saturate(165%);
  border-radius: var(--ib-radius-sidebar);
  box-shadow: var(--ib-shadow-sidebar), inset 0 1px 0 var(--ib-sidebar-glass-border), 0 0 0 1px var(--ib-sidebar-glass-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 35;
  transition: width 220ms var(--ib-ease-drawer);
}

.ib-mobile-rail.is-collapsed {
  width: var(--ib-mobile-rail-collapsed-w);
}

.ib-mrail-collapsed-strip {
  height: 100%;
  padding: 12px 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.ib-mrail-expand-btn {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--ib-btn-sec-bg);
  border: 1px solid var(--ib-btn-border);
  box-shadow: var(--ib-shadow-btn);
  color: var(--ib-text-primary);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.ib-mrail-vert-lbl {
  writing-mode: vertical-rl;
  font-size: 12px;
  font-weight: 660;
  color: var(--ib-text-secondary);
  letter-spacing: 0.08em;
}

.ib-mrail-hd {
  flex: none;
  padding: 12px 13px 10px;
  background: var(--ib-sidebar-chrome-bg);
  border-bottom: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-mrail-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ib-mrail-title-row h2 {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 14px;
  font-weight: 760;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-mrail-cnt {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
}

.ib-mrail-scope-btn {
  margin-left: auto;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  border: 1px solid var(--ib-btn-border);
  background: var(--ib-btn-sec-bg);
  color: var(--ib-text-primary);
  font-size: 12px;
  font-weight: 620;
  cursor: pointer;
}

.ib-mrail-scope-btn.on {
  background: var(--ib-accent-soft);
  border-color: var(--ib-accent-border);
  color: var(--ib-accent);
}

.ib-mrail-fold-btn {
  margin-left: auto;
  width: 28px;
  height: 28px;
  border: 0;
  background: transparent;
  border-radius: var(--ib-radius-control);
  color: var(--ib-text-muted);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.ib-mrail-scope-btn + .ib-mrail-fold-btn {
  margin-left: 0;
}

.ib-mrail-fold-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

/* 原版 v13 角色过滤胶囊：白底黑线勾勒 + 柔和立体投影，选中反转黑底白字 */
.ib-mrail-filters {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
}

.ib-mrail-chip {
  flex: 1;
  min-width: 0;
  height: 29px;
  padding: 0 4px;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 640;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1px solid var(--ib-mchip-stroke);
  background: var(--ib-mchip-bg);
  color: var(--ib-mchip-stroke);
  box-shadow: var(--ib-mchip-shadow);
  white-space: nowrap;
  cursor: pointer;
  transition: transform 140ms var(--ib-ease-out), box-shadow 140ms var(--ib-ease-out);
}

.ib-mchip-cnt {
  font-size: 10.5px;
  font-weight: 600;
  color: inherit;
  opacity: 0.72;
  line-height: 1;
}

.ib-mrail-chip:hover:not(.on) {
  transform: translateY(-0.5px);
  box-shadow: var(--ib-mchip-shadow-on);
}

.ib-mrail-chip.on {
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  border-color: var(--ib-ink-pill);
  font-weight: 660;
  box-shadow: var(--ib-mchip-shadow-on);
}

.ib-mrail-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

/* 原版 v13 右侧雾化信息卡：轻透白底 + 极轻角色晕染 + 柔和投影 */
.ib-mcard {
  position: relative;
  flex: 0 0 auto;
  width: 100%;
  text-align: left;
  padding: 11px 12px 10px;
  border-radius: 13px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-sidebar-card-bg);
  box-shadow: var(--ib-shadow-wing-item);
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
  overflow: hidden;
  transition: border-color 150ms var(--ib-ease-out), transform 150ms var(--ib-ease-out), box-shadow 150ms var(--ib-ease-out);
}

.ib-mcard.role-owner {
  background: linear-gradient(145deg, var(--ib-mcard-owner-a) 0%, var(--ib-mcard-owner-b) 42%, var(--ib-sidebar-card-bg) 100%);
}

.ib-mcard.role-ops {
  background: linear-gradient(145deg, var(--ib-mcard-ops-a) 0%, var(--ib-mcard-ops-b) 42%, var(--ib-sidebar-card-bg) 100%);
}

.ib-mcard.role-survey {
  background: linear-gradient(145deg, var(--ib-mcard-survey-a) 0%, var(--ib-mcard-survey-b) 42%, var(--ib-sidebar-card-bg) 100%);
}

.ib-mcard:hover {
  transform: translateY(-1px);
  border-color: var(--ib-border-strong);
  box-shadow: var(--ib-shadow-float);
}

.ib-mcard.is-sel {
  border-color: var(--ib-ink-pill);
  box-shadow: 0 0 0 2px var(--ib-ink-pill), var(--ib-shadow-float);
}

.ib-mcard-arrival {
  --arrival-color: #d97706;
  --arrival-width: 1px;
  --arrival-strength: 66%;
  --arrival-blur: 17px;
  --arrival-glow: 27%;
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  box-shadow:
    inset 0 0 0 var(--arrival-width) color-mix(in srgb, var(--arrival-color) var(--arrival-strength), transparent),
    inset 0 0 var(--arrival-blur) color-mix(in srgb, var(--arrival-color) var(--arrival-glow), transparent);
  animation: ib-mobile-arrival 2600ms ease-out both;
}

.ib-mcard-arrival[data-severity='high'] {
  --arrival-color: #dc2626;
  --arrival-width: 2px;
  --arrival-strength: 95%;
  --arrival-blur: 24px;
  --arrival-glow: 38%;
}

.ib-mcard-arrival[data-severity='low'] {
  --arrival-color: #3b82f6;
  --arrival-strength: 44%;
  --arrival-blur: 9px;
  --arrival-glow: 18%;
}

@keyframes ib-mobile-arrival {
  0%, 77% { opacity: 1; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .ib-mcard-arrival { animation: none; }
}

.ib-mcard-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ib-mcard-id-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--ib-radius-pill);
  font-size: 12px;
  font-weight: 700;
  color: var(--ib-text-secondary);
  background: var(--ib-surface-subtle);
  white-space: nowrap;
}

.ib-mcard.role-owner .ib-mcard-id-badge { background: var(--ib-mcard-owner-pill-bg); color: var(--ib-mcard-owner-pill-ink); }
.ib-mcard.role-ops .ib-mcard-id-badge { background: var(--ib-mcard-ops-pill-bg); color: var(--ib-mcard-ops-pill-ink); }
.ib-mcard.role-survey .ib-mcard-id-badge { background: var(--ib-mcard-survey-pill-bg); color: var(--ib-mcard-survey-pill-ink); }

.ib-mcard-time {
  font-family: var(--ib-font-mono);
  font-size: 11.5px;
  color: var(--ib-text-muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ib-mcard-title {
  font-size: 13px;
  font-weight: 660;
  line-height: 1.38;
  color: var(--ib-text-primary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ib-mcard-loc {
  min-width: 0;
  flex: 1;
  font-size: 12px;
  color: var(--ib-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-mcard-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 2px;
}

.ib-mcard-pill {
  height: 23px;
  padding: 0 9px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-wing-item);
  font-size: 12px;
  font-weight: 620;
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex: none;
}

.ib-mcard-st-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--ib-text-muted);
  flex: none;
}

.ib-mcard-pill.is-issue { background: var(--ib-status-danger-fill); color: var(--ib-on-danger); }
.ib-mcard-pill.is-issue .ib-mcard-st-dot { background: var(--ib-status-danger-dot); }
.ib-mcard-pill.is-unread { background: var(--ib-status-sky-soft); color: var(--ib-status-sky); }
.ib-mcard-pill.is-unread .ib-mcard-st-dot { background: var(--ib-status-sky); }
.ib-mcard-pill.is-pending { background: var(--ib-status-warn-fill); color: var(--ib-on-warn); }
.ib-mcard-pill.is-pending .ib-mcard-st-dot { background: var(--ib-status-warn-dot); }
.ib-mcard-pill.is-needmore { background: var(--ib-status-warn-fill); color: var(--ib-on-warn); }
.ib-mcard-pill.is-needmore .ib-mcard-st-dot { background: var(--ib-status-warn-dot); }
.ib-mcard-pill.is-awaiting { background: var(--ib-status-violet-soft); color: var(--ib-status-violet); }
.ib-mcard-pill.is-awaiting .ib-mcard-st-dot { background: var(--ib-status-violet); }
.ib-mcard-pill.is-closed { color: var(--ib-text-muted); }
.ib-mcard-pill.is-closed .ib-mcard-st-dot { background: var(--ib-status-ok-fill); }

.ib-mrail-more-btn {
  width: 100%;
  height: 30px;
  border-radius: 8px;
  border: 1px dashed var(--ib-border-strong);
  background: transparent;
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  flex: none;
}

.ib-mrail-more-btn:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-mrail-empty {
  padding: 26px 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  color: var(--ib-text-muted);
  font-size: 12px;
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
  .inbox-v13-shell :deep(.ib-mcard:hover),
  .inbox-v13-shell :deep(.ib-pill:hover),
  .inbox-v13-shell :deep(.ib-bay-tile:hover),
  .inbox-v13-shell :deep(.ib-hook-clause:hover),
  .inbox-v13-shell :deep(.ib-mrail-chip:hover),
  .inbox-v13-shell :deep(.ib-rail-brand:active),
  .inbox-v13-shell :deep(.ib-qst-btn:active),
  .inbox-v13-shell :deep(.ib-sub-pop-enter-from),
  .inbox-v13-shell :deep(.ib-sub-pop-leave-to) {
    transform: none !important;
  }
}
</style>
