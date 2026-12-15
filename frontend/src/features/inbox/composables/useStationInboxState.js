import { computed, ref, watch } from 'vue'
import entrancePhotoUrl from '../../../assets/station-entrance-guide.jpg'
import topdownPhotoUrl from '../../../assets/login-charging-topdown.jpg'
import {
  createBayLock,
  deleteErrorReport,
  dispatchProspectSurvey,
  fetchErrorReportPairInfo,
  patchErrorReport,
  pushCollabDispatch,
  reviewCollabSurvey,
  submitMobileErrorReport,
  updateBayLock,
} from '../../auth/api/errorReportsApi.js'
import {
  buildBayConditionMeta,
  buildBayOverridesFor3D,
  buildCuratedInboxBaseline,
  buildDonutSegments,
  buildInboxPlots,
  buildInboxRecords,
  buildInboxStations,
  buildInboxTasks,
  buildShiftSummaryText,
  collectInboxRecordsForCleanup,
  computeFiveHourArrivals,
  computeInboxStationSnapshot,
  DEFAULT_FENCE_MAX_OFFSET,
  DEMO_PLATES,
  filterAndSortInboxSnapshots,
  findNearestIdleReliefStation,
  formatClockNow,
  formatPlusMinutes,
  getOwnerFeedbacksForBay,
  getUrgentNoChargeRecords,
  INBOX_BAY_ACTIONS,
  INBOX_BAY_LABEL,
  INBOX_FIELD_CHANNELS,
  INBOX_NAV_CHANNELS,
  INBOX_ROLES,
  INBOX_TASK_RANK,
  isActiveBackendErrorReport,
  OWNER_REPORT_GATE,
} from '../models/stationInboxModel.js'
import {
  buildOperationalImpactSnapshot,
  CHRONIC_SEAL_THRESHOLD,
} from '../models/operationalImpactStandard.js'

const GALLERY_PAGE_STEP = 24
const QUICK_LIST_LIMIT = 18
const RECORD_ARRIVAL_MS = 2600

function getMobileRecordTime(record) {
  const { created_at, updated_at } = record.raw.backend
  const timestamp = record.sourceKind === 'backend_survey' ? updated_at || created_at : created_at
  return Date.parse(timestamp) || 0
}

function formatTodayMmDd(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${m}${d}`
}

/**
 * 站点回传协同台 v13 统一响应式状态：
 * - 六模块导航：站点实况 / 回传与纠错 / 协同工单 / 候选地块核验 / 值班复盘 / 通道与规则；
 * - 复用真实去重充电站、后端报错单/锁桩/外业勘察与实时 SSE，无缝驱动真实高德 2D 地图与魏都 3D 沙盘；
 * - 完整承接 5 类二次确认选人弹窗、逐枪处置回执日志、2D / 3D 沉浸式全屏与可折叠右侧信息流。
 */
export function useStationInboxState({
  stations,
  dayType,
  timePeriod,
  activeHour,
  openFaultReports,
  dispatchHistory,
  fieldSurveys,
  bayLocks,
  voronoiPayload = null,
  hexGridGeojson = null,
  siteCandidates = null,
  onCollabRefresh,
  onFocusStation,
  onSelect3DBay,
}) {
  // 1. 双侧导航与顶层视图态
  const navModule = ref('stations') // 'stations' | 'triage' | 'tasks' | 'plots' | 'review' | 'bridge'
  const navCollapsed = ref(false)
  const mobileRailCollapsed = ref(false)
  const activeView = ref('main') // 'main' | 'triage' | 'tasks' | 'plots' | 'review' | 'bridge'
  const gridMode = ref('cards') // 'cards' | 'list' | 'map' | '3d'
  const detailMode = ref('bays') // 'bays' | 'map' | '3d'
  const scene3dScope = ref('station') // 'station' | 'city'
  const mapLayers = ref({ errors: true, plots: true, arcs: true, heat: true })
  const mapFullscreen = ref(false)
  const mapCalloutHidden = ref(false)
  const mapOverviewStationId = ref('')
  const mapPendingFlyTo = ref(null)

  // 2. 各模块筛选、排序、分页与右侧栏态（默认仅展示异常站点；角色筛选统一由右侧「移动端信息」驱动，避免多处重复）
  const activeChannel = ref('abnormal')
  const stageFilter = ref('all') // 'all' | 'pending' | 'needmore' | 'closed'
  const showHealthyInRail = ref(false)
  const sortBy = ref('fault') // 'fault' | 'report' | 'name'
  const searchQuery = ref('')
  const visibleListLimit = ref(GALLERY_PAGE_STEP)
  const mobileRailRole = ref('all') // 全工作台唯一角色筛源：'all' | 'owner' | 'ops' | 'survey'
  const activeRole = mobileRailRole
  const triageRole = mobileRailRole
  const taskRoleFilter = mobileRailRole
  const mobileRailOnlyCurStation = ref(false)
  const triageKind = ref('all') // 'all' | 'wrong_bay' | 'bad_cover' | 'gps_drift'
  const taskStatusScope = ref('all') // 'all' | 'open' | '待接单' | '待验收' | '已完成'
  const plotFilter = ref('all') // 'all' | 'drift_out' | 'in_fence' | 'adopted'
  const reviewRange = ref('shift') // 'shift' | '24h' | 'week'

  // 3. 通道与守卫规则态
  const sseSimOffline = ref(false)
  const coldStartDemo = ref(false)
  const lastSyncAt = ref(formatClockNow())
  const pairInfo = ref(null)
  const ownerGate = ref(OWNER_REPORT_GATE)
  const fenceMaxOffset = ref(DEFAULT_FENCE_MAX_OFFSET)

  // 4. 站点详情、图六聚焦方案区、处置回执与图一 5 小时滚动窗口态
  const selectedStationId = ref('')
  const selectedBayNo = ref('')
  const bayFocused = ref(false)
  const bayPlanTab = ref('actions') // 'actions' | 'logs'
  const donutFilterState = ref('')
  const selectedRecId = ref('')
  const pushBanner = ref('')
  const hourOffset = ref(0)
  const clockHour = ref(new Date().getHours())
  const bayActionLogs = ref({})
  const freshReceiptId = ref('')
  const flashConfirmId = ref('')
  const recordArrivals = ref(new Map())
  const recordArrivalTimers = new Map()

  // 5. 7 类弹窗与灯箱态
  const quickFixRecId = ref('')
  const lightboxData = ref(null)
  const confirmModal = ref(null)

  // 6. 后端拉取与本地纠错/演练覆写态
  const dismissedRecordIds = ref({})
  const localRecords = ref([])
  const recordPatches = ref({})
  const bayOverridesByStation = ref({})
  const coverOverrides = ref({})
  const localTasks = ref([])
  const taskPatches = ref({})
  const localPlots = ref([])
  const plotPatches = ref({})
  const sealHistoryByStation = ref({})

  // 7. 灵动 Toast、单步撤销快照、单调计数器与句柄
  const toastState = ref({ visible: false, message: '', canUndo: false, duration: 2600, seq: 0 })
  const lastUndo = ref(null)
  let simSeq = 1
  let taskSeq = 1
  let receiptSeq = 1
  let flySeq = 1
  let toastTimer = null
  let toastRemaining = 0
  let toastStartedAt = 0
  let flashTimer = null
  let pairInfoAbortController = null

  // 每 30 秒检查本地时钟是否跨入下一整点，自动推进近 5 小时柱状图窗口
  let hourClockTimer = null
  if (typeof window !== 'undefined') {
    hourClockTimer = window.setInterval(() => {
      const nextHour = new Date().getHours()
      if (nextHour !== clockHour.value) {
        clockHour.value = nextHour
      }
    }, 30000)
  }

  // ==================== 核心派生数据集 ====================
  const inboxStations = computed(() => buildInboxStations(stations.value || []))

  const recentBackendReports = computed(() => (openFaultReports.value || []).slice(0, 20))

  // 精简多类型运营基线（每类错误仅保留 2–3 处代表站点，避免假数据过多；冷启动演示时自动置空）
  const curatedBaseline = computed(() => {
    if (coldStartDemo.value) {
      return { records: [], coverOverrides: {}, plots: [], baselineSealCounts: {} }
    }
    const existingCount = recentBackendReports.value.length + (bayLocks.value || []).length + (fieldSurveys.value || []).length
    return buildCuratedInboxBaseline(inboxStations.value, {
      entrancePhoto: entrancePhotoUrl,
      topdownPhoto: topdownPhotoUrl,
      maxTotal: 12,
      existingCount,
    })
  })

  const effectiveCoverOverrides = computed(() => ({
    ...curatedBaseline.value.coverOverrides,
    ...coverOverrides.value,
  }))

  const allRecords = computed(() => {
    if (coldStartDemo.value) return []
    const baseRecords = buildInboxRecords({
      stations: inboxStations.value,
      errorReports: recentBackendReports.value,
      bayLocks: bayLocks.value || [],
      fieldSurveys: fieldSurveys.value || [],
      localRecords: [...curatedBaseline.value.records, ...localRecords.value],
      recordPatches: recordPatches.value,
    })
    // 对精选记录同步应用本地补丁（如改绑、误报、补件、闭环），并过滤已手动删除的记录
    return baseRecords
      .filter(rec => !dismissedRecordIds.value[rec.id])
      .map((rec) => {
        if (rec.sourceKind !== 'curated_ops') return rec
        const patch = recordPatches.value[rec.id]
        return patch ? { ...rec, ...patch } : rec
      })
  })

  const activeIssueRecords = computed(() => (
    allRecords.value.filter(r => r.uploadIssue && r.status !== 'closed')
  ))

  const urgentNoChargeList = computed(() => getUrgentNoChargeRecords(allRecords.value))

  const allSnapshots = computed(() => inboxStations.value.map(st => computeInboxStationSnapshot(st, {
    dayType: dayType.value,
    activeHour: activeHour.value,
    records: allRecords.value,
    fieldSurveys: coldStartDemo.value ? [] : (fieldSurveys.value || []),
    bayOverridesByStation: bayOverridesByStation.value,
    coverOverrides: effectiveCoverOverrides.value,
  })))

  const snapshotsById = computed(() => {
    const map = {}
    for (const snap of allSnapshots.value) {
      map[snap.station.id] = snap
    }
    return map
  })

  const channelCounts = computed(() => {
    const counts = {}
    for (const ch of INBOX_NAV_CHANNELS) {
      counts[ch.id] = allSnapshots.value.filter(ch.test).length
    }
    return counts
  })

  const fieldScopeOptions = computed(() => (
    INBOX_FIELD_CHANNELS.map(ch => ({
      value: ch.id,
      label: `${ch.name} (${channelCounts.value[ch.id] ?? 0})`,
    }))
  ))

  const roleUnreadCounts = computed(() => ({
    all: allRecords.value.filter(r => r.unread).length,
    owner: allRecords.value.filter(r => r.unread && r.role === 'owner').length,
    ops: allRecords.value.filter(r => r.unread && r.role === 'ops').length,
    survey: allRecords.value.filter(r => r.unread && r.role === 'survey').length,
  }))

  const roleOpenCounts = computed(() => ({
    all: allRecords.value.filter(r => r.status !== 'closed').length,
    owner: allRecords.value.filter(r => r.status !== 'closed' && r.role === 'owner').length,
    ops: allRecords.value.filter(r => r.status !== 'closed' && r.role === 'ops').length,
    survey: allRecords.value.filter(r => r.status !== 'closed' && r.role === 'survey').length,
  }))

  const visibleSnapshots = computed(() => filterAndSortInboxSnapshots(allSnapshots.value, {
    channel: activeChannel.value,
    stageFilter: stageFilter.value,
    role: activeRole.value,
    query: searchQuery.value,
    sort: sortBy.value,
  }))

  const pagedSnapshots = computed(() => visibleSnapshots.value.slice(0, visibleListLimit.value))

  // 左侧悬浮子栏「重点站点 / 全部站点」直达列表（同步跟随右侧移动端信息角色筛选）
  const watchStationSnapshots = computed(() => {
    const base = showHealthyInRail.value
      ? allSnapshots.value
      : allSnapshots.value.filter(s => s.fault > 0 || s.uploadIssues > 0 || s.blocked > 0)
    return filterAndSortInboxSnapshots(base, {
      role: mobileRailRole.value,
      sort: 'fault',
    }).slice(0, QUICK_LIST_LIMIT)
  })

  // 模块二：回传与纠错列表
  const triageRecords = computed(() => (
    allRecords.value
      .filter(r => triageRole.value === 'all' || r.role === triageRole.value)
      .filter(r => triageKind.value === 'all' || r.uploadIssue?.code === triageKind.value)
      .slice()
      .sort((a, b) => (
        (a.status === 'closed' ? 1 : 0) - (b.status === 'closed' ? 1 : 0)
        || (b.uploadIssue ? 1 : 0) - (a.uploadIssue ? 1 : 0)
        || String(b.recvAt || '').localeCompare(String(a.recvAt || ''))
      ))
  ))

  const triageKindCounts = computed(() => ({
    all: allRecords.value.filter(r => r.status !== 'closed').length,
    wrong_bay: allRecords.value.filter(r => r.uploadIssue?.code === 'wrong_bay' && r.status !== 'closed').length,
    gps_drift: allRecords.value.filter(r => r.uploadIssue?.code === 'gps_drift' && r.status !== 'closed').length,
  }))

  // 模块三：协同工单
  const allTasks = computed(() => {
    const raw = buildInboxTasks({
      stations: inboxStations.value,
      dispatchHistory: dispatchHistory.value || [],
      fieldSurveys: fieldSurveys.value || [],
      localTasks: localTasks.value,
    })
    return raw.map(t => (taskPatches.value[t.id] ? { ...t, ...taskPatches.value[t.id] } : t))
  })

  const visibleTasks = computed(() => (
    allTasks.value
      .filter(t => taskRoleFilter.value === 'all' || t.to === taskRoleFilter.value)
      .filter((t) => {
        if (taskStatusScope.value === 'all') return true
        if (taskStatusScope.value === 'open') return t.status !== '已完成'
        return t.status === taskStatusScope.value
      })
      .slice()
      .sort((a, b) => (INBOX_TASK_RANK[a.status] ?? 9) - (INBOX_TASK_RANK[b.status] ?? 9))
  ))

  const openTasksCount = computed(() => allTasks.value.filter(t => t.status !== '已完成').length)
  const taskStats = computed(() => ({
    total: allTasks.value.length,
    open: openTasksCount.value,
    waitAssign: allTasks.value.filter(t => t.status === '待接单').length,
    waitAccept: allTasks.value.filter(t => t.status === '待验收').length,
    done: allTasks.value.filter(t => t.status === '已完成').length,
    byRoleOpen: {
      ops: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'ops').length,
      survey: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'survey').length,
      owner: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'owner').length,
    },
  }))

  // 模块四：候选地块核验（融合后端勘察、精选多类型基线与本地模拟地块）
  const allPlots = computed(() => {
    if (coldStartDemo.value) return []
    return buildInboxPlots({
      stations: inboxStations.value,
      fieldSurveys: fieldSurveys.value || [],
      localPlots: [...curatedBaseline.value.plots, ...localPlots.value],
      plotPatches: plotPatches.value,
      fenceMaxOffset: fenceMaxOffset.value,
    })
  })

  // 全区跨模块运营封锁联动快照（CL-OPS-STD v1.0：服务 10 分钟覆盖 + 频繁封锁需求折损 + 选址双因子补盲）
  const operationalImpact = computed(() => buildOperationalImpactSnapshot({
    allSnapshots: allSnapshots.value,
    records: allRecords.value,
    sealHistoryByStation: sealHistoryByStation.value,
    baselineSealCounts: curatedBaseline.value.baselineSealCounts,
    voronoiPayload: voronoiPayload?.value || null,
    hexGridGeojson: hexGridGeojson?.value || null,
    candidates: siteCandidates?.value || [],
  }))

  const visiblePlots = computed(() => (
    allPlots.value.filter(p => plotFilter.value === 'all' || p.fenceStatus === plotFilter.value)
  ))

  const plotStats = computed(() => ({
    total: allPlots.value.length,
    drift_out: allPlots.value.filter(p => p.fenceStatus === 'drift_out').length,
    in_fence: allPlots.value.filter(p => p.fenceStatus === 'in_fence').length,
    adopted: allPlots.value.filter(p => p.fenceStatus === 'adopted').length,
  }))

  // 总览与值班结论条汇总指标
  const overviewSummary = computed(() => {
    let faultStations = 0
    let alertStations = 0
    let issueStations = 0
    let issueTotal = 0
    let totalIdle = 0
    let totalBays = 0
    for (const snap of allSnapshots.value) {
      if (snap.fault > 0) faultStations += 1
      if (snap.fault > 0 || snap.uploadIssues > 0) alertStations += 1
      if (snap.uploadIssues > 0) issueStations += 1
      issueTotal += snap.uploadIssues
      totalIdle += snap.idle
      totalBays += snap.bays.length
    }
    return {
      totalStations: allSnapshots.value.length,
      faultStations,
      alertStations,
      issueStations,
      issueTotal: Math.max(issueTotal, activeIssueRecords.value.length),
      activeIssueCount: activeIssueRecords.value.length,
      topIssue: activeIssueRecords.value[0] || null,
      totalIdle,
      totalBays,
      unreadTotal: roleUnreadCounts.value.all,
      openTasksCount: openTasksCount.value,
      unassignedTasks: taskStats.value.waitAssign,
      driftPlots: plotStats.value.drift_out,
    }
  })

  // 按值班复盘时间窗（当前班次 8h / 近 24h / 本周 7 天）解析记录时间戳并筛选
  function resolveInboxRecordTimestampMs(rec, nowMs) {
    const rawIso = rec?.raw?.backend?.created_at
      || rec?.raw?.backend?.updated_at
      || rec?.createdAt
      || null
    if (rawIso) {
      const parsed = Date.parse(rawIso)
      if (Number.isFinite(parsed)) return parsed
    }
    const clock = typeof rec?.recvAt === 'string' ? rec.recvAt.trim() : ''
    const m = /^(\d{1,2}):(\d{2})$/.exec(clock)
    if (m) {
      const dt = new Date(nowMs)
      dt.setHours(Number(m[1]), Number(m[2]), 0, 0)
      if (dt.getTime() > nowMs + 60 * 60 * 1000) {
        dt.setDate(dt.getDate() - 1)
      }
      return dt.getTime()
    }
    return nowMs
  }

  // 模块五：值班复盘数据（随 reviewRange 实时重算统计窗内指标与热点榜）
  const reviewMetrics = computed(() => {
    const rangeKey = reviewRange.value || 'shift'
    const windowHours = rangeKey === 'week' ? 168 : (rangeKey === '24h' ? 24 : 8)
    const nowMs = Date.now()
    const cutoffMs = nowMs - windowHours * 3600 * 1000
    const scopedRecords = rangeKey === 'week'
      ? allRecords.value
      : allRecords.value.filter(rec => resolveInboxRecordTimestampMs(rec, nowMs) >= cutoffMs)

    const totalRecs = scopedRecords.length
    const closedRecs = scopedRecords.filter(r => r.status === 'closed').length
    const closeRate = totalRecs > 0 ? Math.round((closedRecs / totalRecs) * 100) : 0

    const scopedCountByStation = new Map()
    for (const rec of scopedRecords) {
      if (!rec.stationId) continue
      scopedCountByStation.set(rec.stationId, (scopedCountByStation.get(rec.stationId) || 0) + 1)
    }

    const rankedAll = allSnapshots.value
      .map(snap => {
        const repCount = scopedCountByStation.get(snap.station.id) || 0
        const faultBase = rangeKey === 'shift' ? (snap.fault + snap.blocked) : (repCount > 0 ? snap.fault + snap.blocked : 0)
        return {
          station: snap.station,
          score: repCount + faultBase,
          repCount,
          isHot: snap.fault > 0 || repCount > 0,
        }
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || b.repCount - a.repCount)
      .slice(0, 8)
    const maxScore = Math.max(...rankedAll.map(x => x.score), 1)
    const rankedStations = rankedAll.map(item => ({
      ...item,
      pct: Math.max(12, Math.round((item.score / maxScore) * 100)),
    }))

    const scopedIssueTotal = scopedRecords.filter(r => r.status !== 'closed' && Boolean(r.uploadIssue)).length
    const scopedOpenTasks = rangeKey === 'week'
      ? openTasksCount.value
      : allTasks.value.filter(t => t.status !== '已完成' && resolveInboxRecordTimestampMs(t, nowMs) >= cutoffMs).length

    return {
      rangeKey,
      totalRecs,
      closedRecs,
      closeRate,
      issueTotal: scopedIssueTotal,
      openTasks: scopedOpenTasks,
      waitAssign: taskStats.value.waitAssign,
      ownerCount: scopedRecords.filter(r => r.role === 'owner').length,
      opsCount: scopedRecords.filter(r => r.role === 'ops').length,
      surveyCount: scopedRecords.filter(r => r.role === 'survey').length,
      rankedStations,
      leftovers: scopedRecords.filter(r => r.status !== 'closed').slice(0, 5),
    }
  })

  // 当前已打开详情的站点（未打开时为 null，保持总览态）
  const currentSnapshot = computed(() => {
    if (!selectedStationId.value) return null
    return snapshotsById.value[selectedStationId.value] || null
  })

  const currentStation = computed(() => currentSnapshot.value?.station || null)

  // 供总览 2D / 3D 模式聚焦的目标站快照
  const spatialFocusSnapshot = computed(() => {
    if (currentSnapshot.value) return currentSnapshot.value
    if (mapOverviewStationId.value && snapshotsById.value[mapOverviewStationId.value]) {
      return snapshotsById.value[mapOverviewStationId.value]
    }
    return visibleSnapshots.value[0] || allSnapshots.value[0] || null
  })

  const currentBay = computed(() => {
    const bays = currentSnapshot.value?.bays || []
    if (bays.length === 0) return null
    return bays.find(b => b.no === selectedBayNo.value) || bays[0]
  })

  const currentConflictRecord = computed(() => {
    const conflictId = currentBay.value?.conflict
    if (!conflictId) return null
    return allRecords.value.find(r => r.id === conflictId) || null
  })

  const currentBayOwnerFbCount = computed(() => {
    if (!currentStation.value || !currentBay.value) return 0
    return getOwnerFeedbacksForBay(allRecords.value, currentStation.value.id, currentBay.value.no).length
  })

  const currentBayCondition = computed(() => (
    buildBayConditionMeta(currentBay.value, currentBayOwnerFbCount.value, ownerGate.value)
  ))

  const currentBayActions = computed(() => {
    const b = currentBay.value
    if (!b) return []
    return INBOX_BAY_ACTIONS[b.st] || []
  })

  const currentBayLogs = computed(() => {
    if (!currentStation.value || !currentBay.value) return []
    const key = `${currentStation.value.id}:${currentBay.value.no}`
    return bayActionLogs.value[key] || []
  })

  // 当前聚焦枪位关联的移动端回传记录（严格校验归属当前站点）
  const currentBayActiveRecord = computed(() => {
    const snap = currentSnapshot.value
    const b = currentBay.value
    if (!snap || !b) return null
    const bayReps = snap.reps.filter(r => r.bayNo === b.no)
    if (selectedRecId.value) {
      const picked = snap.reps.find(r => r.id === selectedRecId.value)
      if (picked && (picked.bayNo === b.no || !picked.bayNo)) {
        return picked
      }
    }
    if (b.rec) {
      const byBayRec = snap.reps.find(r => r.id === b.rec)
      if (byBayRec) return byBayRec
    }
    return bayReps[0] || null
  })

  const currentSiteRecord = computed(() => (
    currentSnapshot.value?.reps.find(r => r.id === selectedRecId.value && r.status !== 'closed') || null
  ))

  // 右侧信息流只显示待处理记录，按角色和站点筛选。
  const mobileRailRecords = computed(() => {
    const curId = selectedStationId.value
    return allRecords.value
      .filter(r => r.status !== 'closed')
      .filter(r => mobileRailRole.value === 'all' || r.role === mobileRailRole.value)
      .filter(r => !(curId && mobileRailOnlyCurStation.value) || r.stationId === curId)
      .sort((a, b) => {
        // 真回传按完整时间排序，避免旧的未读演练卡把新消息挤出默认三条。
        const backendOrder = Number(Boolean(b.raw?.backend)) - Number(Boolean(a.raw?.backend))
        if (backendOrder) return backendOrder
        if (a.raw?.backend && b.raw?.backend) {
          const timeOrder = getMobileRecordTime(b) - getMobileRecordTime(a)
          if (timeOrder) return timeOrder
        }
        return Number(Boolean(b.uploadIssue)) - Number(Boolean(a.uploadIssue))
          || Number(Boolean(b.unread)) - Number(Boolean(a.unread))
          || String(b.recvAt || '').localeCompare(String(a.recvAt || ''))
      })
  })

  // 图一底部双图表数据
  const currentFiveHourArrivals = computed(() => (
    currentSnapshot.value
      ? computeFiveHourArrivals(currentSnapshot.value, {
          dayType: dayType.value,
          baseHour: clockHour.value,
          hourOffset: hourOffset.value,
        })
      : null
  ))

  const currentDonutData = computed(() => (
    buildDonutSegments(currentSnapshot.value?.bays || [])
  ))

  const quickFixRecord = computed(() => (
    quickFixRecId.value ? (allRecords.value.find(r => r.id === quickFixRecId.value) || null) : null
  ))

  const isInMapView = computed(() => {
    const mode = selectedStationId.value ? detailMode.value : gridMode.value
    return activeView.value === 'main' && (mode === 'map' || mode === '3d')
  })

  const isAnyModalOpen = computed(() => (
    Boolean(quickFixRecord.value || lightboxData.value || confirmModal.value)
  ))

  // 实时同步至 3D 沙盘的逐枪状态覆写表
  const bayOverridesFor3D = computed(() => buildBayOverridesFor3D(snapshotsById.value))

  watch(isInMapView, (inMap) => {
    if (!inMap && mapFullscreen.value) {
      mapFullscreen.value = false
    }
  })

  watch(searchQuery, (val) => {
    visibleListLimit.value = GALLERY_PAGE_STEP
    if (String(val || '').trim()) {
      selectedStationId.value = ''
      bayFocused.value = false
      donutFilterState.value = ''
      activeView.value = 'main'
      navModule.value = 'stations'
    }
  })

  // ==================== 辅助工具与回执日志 ====================
  function nextSimCode(prefix) {
    const code = `${prefix}-${formatTodayMmDd()}-${String(simSeq).padStart(3, '0')}`
    simSeq += 1
    return code
  }

  function triggerFlashConfirm(id) {
    flashConfirmId.value = id
    if (flashTimer !== null) window.clearTimeout(flashTimer)
    flashTimer = window.setTimeout(() => {
      flashConfirmId.value = ''
      flashTimer = null
    }, 900)
  }

  function recordBayReceipt(stationId, bayNo, entry) {
    if (!stationId || !bayNo) return null
    const key = `${stationId}:${bayNo}`
    const prev = bayActionLogs.value[key] || []
    const item = {
      id: `RC-${Date.now()}-${receiptSeq++}`,
      at: formatClockNow(),
      tone: 'ok',
      ...entry,
    }
    const next = [item, ...prev].slice(0, 8)
    bayActionLogs.value = {
      ...bayActionLogs.value,
      [key]: next,
    }
    freshReceiptId.value = item.id
    return item
  }

  function pickPriorityBay(bays = []) {
    return bays.find(b => b.conflict)
      || bays.find(b => b.st === 'fault')
      || bays.find(b => b.st === 'blocked')
      || bays.find(b => b.rec)
      || bays[0]
      || null
  }

  function scheduleToastHide(ms) {
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastRemaining = ms
    toastStartedAt = performance.now()
    toastTimer = window.setTimeout(() => {
      toastState.value = { ...toastState.value, visible: false }
      toastTimer = null
    }, ms)
  }

  function showToast(message, withUndo = false) {
    const duration = withUndo ? 4500 : 2600
    toastState.value = {
      visible: true,
      message,
      canUndo: Boolean(withUndo && lastUndo.value),
      duration,
      seq: toastState.value.seq + 1,
    }
    scheduleToastHide(duration)
  }

  function pauseToast() {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer)
      toastTimer = null
    }
    toastRemaining = Math.max(600, toastRemaining - (performance.now() - toastStartedAt))
  }

  function resumeToast() {
    if (toastState.value.visible) {
      scheduleToastHide(toastRemaining || 1500)
    }
  }

  function saveUndoSnapshot(label) {
    lastUndo.value = {
      label,
      snap: {
        localRecords: JSON.parse(JSON.stringify(localRecords.value)),
        recordPatches: JSON.parse(JSON.stringify(recordPatches.value)),
        bayOverridesByStation: JSON.parse(JSON.stringify(bayOverridesByStation.value)),
        coverOverrides: JSON.parse(JSON.stringify(coverOverrides.value)),
        localTasks: JSON.parse(JSON.stringify(localTasks.value)),
        taskPatches: JSON.parse(JSON.stringify(taskPatches.value)),
        plotPatches: JSON.parse(JSON.stringify(plotPatches.value)),
        sealHistoryByStation: JSON.parse(JSON.stringify(sealHistoryByStation.value)),
        dismissedRecordIds: { ...dismissedRecordIds.value },
        selectedStationId: selectedStationId.value,
        selectedBayNo: selectedBayNo.value,
        bayFocused: bayFocused.value,
        selectedRecId: selectedRecId.value,
      },
    }
  }

  function performUndo() {
    if (!lastUndo.value) return
    const { label, snap } = lastUndo.value
    localRecords.value = snap.localRecords
    recordPatches.value = snap.recordPatches
    bayOverridesByStation.value = snap.bayOverridesByStation
    coverOverrides.value = snap.coverOverrides
    localTasks.value = snap.localTasks
    taskPatches.value = snap.taskPatches || {}
    plotPatches.value = snap.plotPatches || {}
    sealHistoryByStation.value = snap.sealHistoryByStation || {}
    dismissedRecordIds.value = snap.dismissedRecordIds || {}
    selectedStationId.value = snap.selectedStationId
    selectedBayNo.value = snap.selectedBayNo
    bayFocused.value = snap.bayFocused
    selectedRecId.value = snap.selectedRecId
    pushBanner.value = ''
    lastUndo.value = null
    showToast(`已撤销：${label}`, false)
  }

  function showRecordArrival(id, severity = 'low') {
    window.clearTimeout(recordArrivalTimers.get(id))
    recordArrivals.value.set(id, { severity, startedAt: performance.now() })
    recordArrivalTimers.set(id, window.setTimeout(() => {
      recordArrivals.value.delete(id)
      recordArrivalTimers.delete(id)
    }, RECORD_ARRIVAL_MS))
  }

  // 双端协同状态接收数据，此处按同一事件触发右栏提示。
  function handleLiveMobileEvent(evt) {
    if (!evt || !evt.name || sseSimOffline.value) return
    const { name, payload } = evt
    lastSyncAt.value = formatClockNow()

    if (name === 'fault.created' && isActiveBackendErrorReport(payload?.report)) {
      const rep = payload.report
      showRecordArrival(rep.ticket_code || `ER-${rep.id}`, rep.severity || 'medium')
      showToast(`手机端实时上报：${rep.station_name || '充电站'}${rep.bay_id ? ` ${rep.bay_id}` : ''}`)
      return
    }

    if (name === 'bay_lock.created' && payload?.bay_lock) {
      const lk = payload.bay_lock
      showRecordArrival(lk.lock_code || `LK-${lk.id}`)
      showToast(`手机车主锁桩：${lk.station_name || '充电站'} ${lk.bay_id || ''}`)
      return
    }

    if ((name === 'survey.created' || name === 'survey.returned' || name === 'survey.replied') && payload?.survey) {
      const sv = payload.survey
      showRecordArrival(sv.survey_id || `SV-${sv.id}`)
      showToast(`手机勘察回传：${sv.station_name || sv.survey_id || '现场核验'}`)
      return
    }

    if (name === 'dispatch.acked' && payload?.dispatch) {
      const d = payload.dispatch
      const verb = d.driver_ack?.action === 'accepted' ? '已接受改道领券' : '已忽略改道推送'
      showToast(`手机车主回执：${verb}（→ ${d.to_station || ''}）`)
    }
  }

  async function loadPairInfo() {
    pairInfoAbortController?.abort()
    const controller = new AbortController()
    pairInfoAbortController = controller
    try {
      const info = await fetchErrorReportPairInfo({ signal: controller.signal })
      if (!controller.signal.aborted && info) pairInfo.value = info
    } catch {
      // 配对接口暂不可用时保留上一份连接信息。
    } finally {
      if (pairInfoAbortController === controller) pairInfoAbortController = null
    }
  }

  function syncNow() {
    sseSimOffline.value = false
    lastSyncAt.value = formatClockNow()
    onCollabRefresh?.()
    void loadPairInfo()
    showToast(`已同步 ${inboxStations.value.length} 座真实站点与移动端回传`)
  }

  // ==================== 导航、总览与站点详情切换 ====================
  function toggleNavPanel(forceCollapsed) {
    navCollapsed.value = typeof forceCollapsed === 'boolean' ? forceCollapsed : !navCollapsed.value
  }

  function toggleMobileRail(forceCollapsed) {
    mobileRailCollapsed.value = typeof forceCollapsed === 'boolean'
      ? forceCollapsed
      : !mobileRailCollapsed.value
  }

  function toggleMapFullscreen(forceVal) {
    const next = typeof forceVal === 'boolean' ? forceVal : !mapFullscreen.value
    mapFullscreen.value = next
    if (next) {
      showToast('已进入全屏 · 按 Esc 退出')
    } else {
      showToast('已退出全屏地图')
    }
  }

  function selectNavModule(modId, allowToggle = true) {
    const sameView = navModule.value === modId && (modId !== 'stations' || !selectedStationId.value)
    if (allowToggle && sameView && !navCollapsed.value) {
      navCollapsed.value = true
      return
    }
    navModule.value = modId
    activeView.value = modId === 'stations' ? 'main' : modId
    if (modId !== 'stations') {
      selectedStationId.value = ''
      bayFocused.value = false
    }
    if (navCollapsed.value) navCollapsed.value = false
  }

  function goOverview({ channel, stage, mode } = {}) {
    navModule.value = 'stations'
    activeView.value = 'main'
    selectedStationId.value = ''
    bayFocused.value = false
    bayPlanTab.value = 'actions'
    donutFilterState.value = ''
    pushBanner.value = ''
    if (channel !== undefined) activeChannel.value = channel
    if (stage !== undefined) stageFilter.value = stage
    if (mode !== undefined) gridMode.value = mode
  }

  function openStation(stationId, {
    mode = 'bays',
    focusBay = false,
    bayNo = null,
    recId = null,
    syncMainMap = false,
  } = {}) {
    const snap = snapshotsById.value[stationId]
    if (!snap) return
    navModule.value = 'stations'
    selectedStationId.value = snap.station.id
    mapOverviewStationId.value = snap.station.id
    const priority = pickPriorityBay(snap.bays)
    const matchedBay = bayNo ? snap.bays.find(b => b.no === bayNo) : null
    selectedBayNo.value = matchedBay?.no || priority?.no || ''
    bayFocused.value = Boolean(focusBay && snap.bays.length > 0)
    bayPlanTab.value = 'actions'
    donutFilterState.value = ''
    selectedRecId.value = recId || (focusBay && matchedBay?.rec) || ''
    pushBanner.value = ''
    activeView.value = 'main'
    if (mode) detailMode.value = mode
    if (mode === '3d') scene3dScope.value = 'station'
    if (syncMainMap) {
      onFocusStation?.(snap.station)
    }
  }

  function switchStationInFullscreenMap(stationId, isOverview) {
    const snap = snapshotsById.value[stationId]
    if (!snap) return
    mapOverviewStationId.value = snap.station.id
    if (!isOverview) {
      selectedStationId.value = snap.station.id
      const priority = pickPriorityBay(snap.bays)
      selectedBayNo.value = priority?.no || ''
      selectedRecId.value = priority?.rec || ''
    }
    showToast(`已切换站点 · ${snap.station.name}`)
  }

  function selectStationFromMap(stationOrId) {
    const sid = typeof stationOrId === 'string'
      ? stationOrId
      : String(stationOrId?.id ?? stationOrId?.stationId ?? '')
    if (!sid) return
    if (snapshotsById.value[sid]) {
      openStation(sid, { mode: selectedStationId.value ? detailMode.value : 'bays', focusBay: false })
      return
    }
    const targetName = typeof stationOrId === 'object' ? String(stationOrId?.name || '') : ''
    if (!targetName) return
    const byName = allSnapshots.value.find(s => s.station.name === targetName)
    if (byName) {
      openStation(byName.station.id, { mode: selectedStationId.value ? detailMode.value : 'bays', focusBay: false })
    }
  }

  function selectBay(bayNo, { focus = true, sync3D = true } = {}) {
    if (!bayNo) return
    const sameRecord = currentSiteRecord.value?.bayNo === bayNo
    selectedBayNo.value = bayNo
    bayPlanTab.value = 'actions'
    if (focus) bayFocused.value = true
    const picked = currentSnapshot.value?.bays.find(b => b.no === bayNo)
    if (!sameRecord) selectedRecId.value = picked?.rec || ''
    pushBanner.value = ''
    if (sync3D && currentStation.value) {
      const bayNumber = Number.parseInt(bayNo, 10)
      if (Number.isFinite(bayNumber) && bayNumber > 0) {
        onSelect3DBay?.({ stationId: currentStation.value.id, bayNumber })
      }
    }
  }

  function exitBayFocus() {
    bayFocused.value = false
    bayPlanTab.value = 'actions'
    donutFilterState.value = ''
    pushBanner.value = ''
  }

  function handle3DBaySelected(payload, { openPlan = false } = {}) {
    if (!payload) return
    const targetSid = payload.stationId || selectedStationId.value
    const rawNo = payload.bayNo || (payload.bayNumber ? String(payload.bayNumber).padStart(2, '0') : '')
    if (targetSid && targetSid !== selectedStationId.value && snapshotsById.value[targetSid]) {
      openStation(targetSid, {
        mode: openPlan ? 'bays' : '3d',
        focusBay: openPlan,
        bayNo: rawNo || null,
      })
      return
    }
    const picked = currentSnapshot.value?.bays.find(b => b.no === rawNo)
    if (picked) {
      if (rawNo !== selectedBayNo.value) {
        selectedRecId.value = picked.rec || ''
      }
      selectedBayNo.value = rawNo
      if (openPlan) {
        detailMode.value = 'bays'
        bayFocused.value = true
      }
    }
  }

  function openRecordContext(recId) {
    const r = allRecords.value.find(item => item.id === recId)
    if (!r) return
    if (r.unread) {
      patchRecordLocal(r.id, { unread: false })
    }
    const snapshot = snapshotsById.value[r.stationId]
    if (snapshot) {
      openStation(r.stationId, {
        mode: 'bays',
        focusBay: snapshot.bays.some(bay => bay.no === r.bayNo),
        bayNo: r.bayNo || null,
        recId: r.id,
      })
      return
    }
    if (r.plot) {
      navModule.value = 'plots'
      activeView.value = 'plots'
      selectedStationId.value = ''
      selectedRecId.value = r.id
      quickFixRecId.value = r.id
      return
    }
    quickFixRecId.value = r.id
  }

  function focusBayByState(stateKey) {
    const snap = currentSnapshot.value
    if (!snap) return
    const found = snap.bays.find(b => b.st === stateKey)
    if (!found) {
      showToast(`当前站点暂无「${INBOX_BAY_LABEL[stateKey]?.label || stateKey}」状态车位`)
      return
    }
    detailMode.value = 'bays'
    selectedBayNo.value = found.no
    bayFocused.value = true
    bayPlanTab.value = 'actions'
    donutFilterState.value = stateKey
    selectedRecId.value = found.rec || ''
    pushBanner.value = ''
  }

  function focusFirstErrorBay() {
    const snap = currentSnapshot.value
    const errBay = snap?.errorBays?.[0]
    if (!errBay) return
    selectedBayNo.value = errBay.no
    bayFocused.value = true
    bayPlanTab.value = 'actions'
    donutFilterState.value = errBay.st
    detailMode.value = 'bays'
    selectedRecId.value = errBay.rec || ''
    pushBanner.value = ''
    showToast(`已展开异常枪位方案处理 · ${errBay.no} 枪`)
  }

  function toggleMapLayer(layerKey) {
    if (!Object.prototype.hasOwnProperty.call(mapLayers.value, layerKey)) return
    mapLayers.value = {
      ...mapLayers.value,
      [layerKey]: !mapLayers.value[layerKey],
    }
  }

  function advanceChartHour() {
    hourOffset.value += 1
    const curSlot = currentFiveHourArrivals.value?.currentSlot
    if (curSlot) {
      showToast(`已切换至下一小时窗口（${curSlot.label}）`)
    }
  }

  function resetChartHour() {
    hourOffset.value = 0
  }

  function closeAllModals() {
    quickFixRecId.value = ''
    lightboxData.value = null
    confirmModal.value = null
  }

  // ==================== 车位覆写、一键纠错与封面回退 ====================
  function setBayOverride(stationId, bayNo, patch) {
    const prevStation = bayOverridesByStation.value[stationId] || {}
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [stationId]: {
        ...prevStation,
        [bayNo]: { ...(prevStation[bayNo] || {}), ...patch },
      },
    }
  }

  function clearBayOverride(stationId, bayNo) {
    const prevStation = bayOverridesByStation.value[stationId]
    if (!prevStation || !prevStation[bayNo]) return
    const nextStation = { ...prevStation }
    delete nextStation[bayNo]
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [stationId]: nextStation,
    }
  }

  function patchRecordLocal(recId, patch) {
    const localIdx = localRecords.value.findIndex(r => r.id === recId)
    if (localIdx >= 0) {
      const next = localRecords.value.slice()
      next[localIdx] = { ...next[localIdx], ...patch }
      localRecords.value = next
      return
    }
    recordPatches.value = {
      ...recordPatches.value,
      [recId]: { ...(recordPatches.value[recId] || {}), ...patch },
    }
  }

  function quickSetBayState(stationId, bayNo, newState, reason = '') {
    const snap = snapshotsById.value[stationId]
    const bay = snap?.bays.find(b => b.no === bayNo)
    if (!snap || !bay || !INBOX_BAY_LABEL[newState]) return
    const prevLabel = INBOX_BAY_LABEL[bay.st]?.label || bay.st
    const label = INBOX_BAY_LABEL[newState].label
    saveUndoSnapshot(`${snap.station.name} ${bayNo} 枪改为${label}`)

    const numIdx = Number.parseInt(bayNo, 10) || 1
    const nextPatch = {
      st: newState,
      conflict: '',
      at: formatClockNow(),
    }
    if (newState === 'idle') {
      Object.assign(nextPatch, { plate: '', soc: null, kw: 0, err: '', rec: '', note: reason || '已确认完成 · 恢复空闲' })
    } else if (newState === 'charging') {
      Object.assign(nextPatch, {
        plate: bay.plate || DEMO_PLATES[numIdx % DEMO_PLATES.length],
        soc: bay.soc || 52,
        kw: bay.kw || 78,
        err: '',
        note: '',
      })
    } else if (newState === 'full') {
      Object.assign(nextPatch, {
        plate: bay.plate || DEMO_PLATES[numIdx % DEMO_PLATES.length],
        soc: 100,
        kw: 0,
        err: '',
        note: '已充满 · 待取车',
      })
    } else if (newState === 'fault') {
      Object.assign(nextPatch, { plate: '', soc: null, kw: 0, err: reason || bay.err || '人工封锁故障', note: '' })
    } else if (newState === 'blocked') {
      Object.assign(nextPatch, { plate: '', soc: null, kw: 0, err: '', note: reason || '油车占位' })
    } else if (newState === 'locked') {
      Object.assign(nextPatch, { plate: bay.plate || '豫K·D81203', soc: null, kw: 0, err: '', note: reason || '人工锁止 15m' })
    } else if (newState === 'offline') {
      Object.assign(nextPatch, { plate: '', soc: null, kw: 0, err: '', note: reason || '人工标为离线' })
    }

    setBayOverride(stationId, bayNo, nextPatch)
    if (newState === 'fault' && bay.st !== 'fault') {
      sealHistoryByStation.value = {
        ...sealHistoryByStation.value,
        [stationId]: (sealHistoryByStation.value[stationId] || 0) + 1,
      }
    }
    recordBayReceipt(stationId, bayNo, {
      tone: newState === 'fault' ? 'danger' : newState === 'idle' ? 'ok' : 'accent',
      title: `状态变更 · ${prevLabel} → ${label}`,
      detail: reason || '已确认变更并同步移动端、环形图与 2D/3D 沙盘',
    })
    const stImpact = operationalImpact.value.stationImpactsById[stationId]
    const impactHint = newState === 'fault' && stImpact
      ? (stImpact.demandAffected
        ? `（累计封锁 ${stImpact.sealCount} 次，已联动服务覆盖与需求折损）`
        : `（已联动服务 10 分钟覆盖，偶发 ${stImpact.sealCount}/${CHRONIC_SEAL_THRESHOLD} 次暂不影响需求）`)
      : ''
    pushBanner.value = `${bayNo} 枪已更新为「${label}」并同步服务/需求/选址与 2D/3D${impactHint}`
    showToast(`${bayNo} 枪已更新为「${label}」${impactHint}`, true)
  }

  // 一键全站封锁或恢复运营（便于验证单站停服对服务 10 分钟覆盖、频繁故障需求折损与选址补盲的实时联动）
  function toggleStationFullSeal(stationId, { seal = true, reason = '' } = {}) {
    const snap = snapshotsById.value[stationId]
    if (!snap || !snap.bays.length) return
    saveUndoSnapshot(seal ? `全站封锁 · ${snap.station.name}` : `恢复运营 · ${snap.station.name}`)

    const nextStationOverrides = { ...(bayOverridesByStation.value[stationId] || {}) }
    const nowClock = formatClockNow()
    for (const bay of snap.bays) {
      if (seal) {
        nextStationOverrides[bay.no] = {
          st: 'fault',
          plate: '',
          soc: null,
          kw: 0,
          conflict: '',
          err: reason || '全站临时封锁停服',
          note: '',
          at: nowClock,
        }
      } else {
        nextStationOverrides[bay.no] = {
          st: 'idle',
          plate: '',
          soc: null,
          kw: 0,
          conflict: '',
          err: '',
          note: reason || '全站解封恢复运营',
          at: nowClock,
        }
      }
    }
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [stationId]: nextStationOverrides,
    }

    if (seal) {
      sealHistoryByStation.value = {
        ...sealHistoryByStation.value,
        [stationId]: (sealHistoryByStation.value[stationId] || 0) + 1,
      }
      // 同步记录到当前聚焦枪回执
      const firstBayNo = selectedBayNo.value || snap.bays[0].no
      recordBayReceipt(stationId, firstBayNo, {
        tone: 'danger',
        title: `全站封锁停服 · ${snap.bays.length} 枪全封`,
        detail: reason || '已同步折减服务 10 分钟覆盖范围，并依据累计次数评估需求与选址联动',
      })
      const stImpact = operationalImpact.value.stationImpactsById[stationId]
      const extra = stImpact?.demandAffected
        ? ` · 累计 ${stImpact.sealCount} 次已触发需求受抑与选址双因子补盲`
        : ` · 10分覆盖归零（偶发 ${stImpact?.sealCount || 1}/${CHRONIC_SEAL_THRESHOLD} 次暂不影响需求）`
      showToast(`已封锁「${snap.station.name}」全站 ${snap.bays.length} 枪${extra}`, true)
    } else {
      const firstBayNo = selectedBayNo.value || snap.bays[0].no
      const openStationRecords = allRecords.value.filter(r => (
        r.stationId === stationId && r.status !== 'closed' && r.sourceKind !== 'backend_survey'
      ))
      if (openStationRecords.length > 0) {
        void removeResolvedRecords({ records: openStationRecords, releaseLocks: false })
      }
      recordBayReceipt(stationId, firstBayNo, {
        tone: 'ok',
        title: `全站恢复运营 · ${snap.bays.length} 枪解封`,
        detail: reason || '已恢复 10 分钟服务覆盖能力并同步 2D/3D',
      })
      showToast(`已恢复「${snap.station.name}」全站正常运营`, true)
    }
  }

  // 统一清理已处理通过/恢复空闲对应的移动端报错单与回传条目，避免残留占用队列与右侧信息流
  async function removeResolvedRecords({
    records = [],
    stationId = '',
    bayNo = '',
    releaseLocks = true,
    resolveTasks = true,
    skipBackendDelete = false,
    resolveFaultViaPatch = false,
    faultHandleNote = '',
  } = {}) {
    const cleanup = collectInboxRecordsForCleanup({
      records: allRecords.value,
      explicitRecords: records,
      stationId,
      bayNo,
      stations: inboxStations.value,
      backendReports: openFaultReports.value || [],
    })

    // 先落后端再清本地：工单结单/删除与释放锁桩全部成功后才清理界面，
    // 否则会出现“界面已清空、后端工单仍在”的假成功，刷新后工单又冒出来。
    const backendErrors = []
    if (!skipBackendDelete && !sseSimOffline.value) {
      const requests = []
      for (const fid of cleanup.backendFaultIds) {
        const req = resolveFaultViaPatch
          ? patchErrorReport(fid, {
              status: 'resolved',
              dispatch_stage: 'RESOLVED',
              is_read: true,
              ...(faultHandleNote ? { handle_note: faultHandleNote } : {}),
            })
          : deleteErrorReport(fid)
        requests.push(req.catch((err) => {
          backendErrors.push(`报错单 #${fid}：${err?.message || (resolveFaultViaPatch ? '结单失败' : '删除失败')}`)
        }))
      }
      if (releaseLocks) {
        for (const lid of cleanup.backendLockIds) {
          requests.push(updateBayLock(lid, { action: 'release' }).catch((err) => {
            backendErrors.push(`锁桩 ${lid}：${err?.message || '释放失败'}`)
          }))
        }
      }
      if (requests.length > 0) {
        await Promise.all(requests)
        onCollabRefresh?.()
      }
    }
    if (backendErrors.length > 0) {
      showToast(`后端未同步，本地记录保持不变 · ${backendErrors[0]}`)
      return { ...cleanup, ok: false, errors: backendErrors }
    }

    if (cleanup.recordIds.length > 0) {
      const removedSet = new Set(cleanup.recordIds)
      const nextDismissed = { ...dismissedRecordIds.value }
      for (const id of cleanup.recordIds) {
        nextDismissed[id] = true
      }
      dismissedRecordIds.value = nextDismissed
      localRecords.value = localRecords.value.filter(item => !removedSet.has(item.id))

      if (removedSet.has(selectedRecId.value)) {
        selectedRecId.value = ''
      }
      if (removedSet.has(quickFixRecId.value)) {
        quickFixRecId.value = ''
      }

      const nextOverrides = { ...bayOverridesByStation.value }
      let overridesChanged = false
      for (const r of cleanup.matchedRecords) {
        if (!r.stationId || !r.bayNo) continue
        const stPatch = nextOverrides[r.stationId]
        if (stPatch?.[r.bayNo]) {
          nextOverrides[r.stationId] = {
            ...stPatch,
            [r.bayNo]: { ...stPatch[r.bayNo], conflict: '', rec: '' },
          }
          overridesChanged = true
        }
      }
      if (overridesChanged) {
        bayOverridesByStation.value = nextOverrides
      }
    }

    if (resolveTasks && stationId && bayNo) {
      const nextLocalTasks = localTasks.value.map(t => (
        t.stationId === stationId && t.bay === bayNo && t.to !== 'survey' && t.status !== '已完成'
          ? { ...t, status: '已完成' }
          : t
      ))
      localTasks.value = nextLocalTasks
      const nextTaskPatches = { ...taskPatches.value }
      let patchedAnyTask = false
      for (const t of allTasks.value) {
        if (t.stationId === stationId && t.bay === bayNo && t.to !== 'survey' && t.status !== '已完成') {
          nextTaskPatches[t.id] = { ...(nextTaskPatches[t.id] || {}), status: '已完成' }
          patchedAnyTask = true
        }
      }
      if (patchedAnyTask) {
        taskPatches.value = nextTaskPatches
      }
    }

    return { ...cleanup, ok: true, errors: [] }
  }

  // 左侧 6 态快捷点击：封锁故障或中断在充车辆时触发二次校验弹窗（与 v13 保持一致）
  function requestQuickBayState(stationId, bayNo, targetState) {
    const snap = snapshotsById.value[stationId]
    const bay = snap?.bays.find(b => b.no === bayNo)
    if (!snap || !bay) return
    if (bay.st === targetState) {
      showToast(`${bay.no} 枪当前已是「${INBOX_BAY_LABEL[targetState]?.label || targetState}」状态`)
      return
    }
    if (targetState === 'fault' || bay.st === 'charging') {
      openStateControlModal(snap.station, bay, {
        targetState,
        actionLabel: `改为${INBOX_BAY_LABEL[targetState]?.label || targetState}`,
      })
      return
    }
    quickSetBayState(stationId, bayNo, targetState, '左侧快捷矩阵修正状态')
    if (targetState === 'idle') {
      void removeResolvedRecords({ stationId, bayNo })
    }
  }

  async function quickMarkFalseAlarm(recId) {
    const r = allRecords.value.find(item => item.id === recId)
    if (!r) return
    saveUndoSnapshot(`标为误报 · ${r.id}`)
    triggerFlashConfirm(r.id)

    // 后端删除成功后才改本地状态，失败时保持原样并由 removeResolvedRecords 提示原因
    const removed = await removeResolvedRecords({ records: [r], stationId: r.stationId, bayNo: r.bayNo })
    if (!removed.ok) return

    if (r.stationId && r.bayNo) {
      clearBayOverride(r.stationId, r.bayNo)
      recordBayReceipt(r.stationId, r.bayNo, {
        tone: 'ok',
        title: `标为误报 · ${r.id}`,
        detail: '已撤销误报并恢复基线遥测状态',
      })
    }
    selectedRecId.value = ''
    quickFixRecId.value = ''
    pushBanner.value = `${r.id} 已标为误报，枪位恢复基线并移除对应回传信息`
    showToast('已标为误报并删除对应回传信息', true)
  }

  function quickReassignBay(recId, newBayNo) {
    const r = allRecords.value.find(item => item.id === recId)
    if (!r || !r.stationId || !newBayNo) return
    const snap = snapshotsById.value[r.stationId]
    if (!snap || !snap.bays.some(b => b.no === newBayNo)) {
      showToast('目标枪号超出本站枪位范围')
      return
    }
    const oldBayNo = r.bayNo
    if (oldBayNo === newBayNo) {
      showToast('请选择与当前不同的正确枪号')
      return
    }
    saveUndoSnapshot(`改绑枪号 ${oldBayNo || '—'}→${newBayNo}`)
    triggerFlashConfirm(r.id)

    if (oldBayNo) clearBayOverride(r.stationId, oldBayNo)
    patchRecordLocal(r.id, {
      bayNo: newBayNo,
      bayRaw: newBayNo,
      title: r.title.replace(/\d{2}\s*枪/, `${newBayNo} 枪`).replace(/疑似枪号误报（心跳正常充电?）/, '已纠偏改绑'),
      uploadIssue: null,
      status: 'pending',
      unread: false,
      flags: [...(r.flags || []).filter(f => f !== '疑似误报' && f !== '心跳冲突'), `已改绑 ${oldBayNo}→${newBayNo}`],
      events: [...(r.events || []), { t: formatClockNow(), name: 'PC 一键改绑枪号', note: `${oldBayNo} 枪 → ${newBayNo} 枪` }],
    })

    const nextState = r.raw?.event === 'owner.feedback' && /占位/.test(r.title) ? 'blocked' : 'fault'
    setBayOverride(r.stationId, newBayNo, {
      rec: r.id,
      conflict: '',
      st: nextState,
      plate: '',
      soc: null,
      kw: 0,
      err: nextState === 'fault' ? '已改绑故障核查' : '',
      note: nextState === 'blocked' ? '油车占位（改绑迁移）' : '',
      at: formatClockNow(),
    })

    recordBayReceipt(r.stationId, newBayNo, {
      tone: 'accent',
      title: `枪号纠偏改绑 · ${oldBayNo || '原枪'} → ${newBayNo} 枪`,
      detail: `来源 ${r.id}，原枪位已自动恢复基线`,
    })

    navModule.value = 'stations'
    activeView.value = 'main'
    selectedStationId.value = r.stationId
    selectedBayNo.value = newBayNo
    bayFocused.value = true
    selectedRecId.value = r.id
    quickFixRecId.value = ''
    pushBanner.value = `已将 ${r.id} 从 ${oldBayNo || '原枪'} 改绑至 ${newBayNo} 枪，原枪位已复原`
    showToast(`已一键改绑至 ${newBayNo} 枪，原 ${oldBayNo || '原'} 枪已复原`, true)
  }

  function applyQuickFixModal({ recordId, stationId, bayNo, targetState, faultType, note }) {
    const r = allRecords.value.find(item => item.id === recordId)
    if (!r) return
    if (faultType === '误报（现场正常）') {
      void quickMarkFalseAlarm(r.id)
      return
    }
    saveUndoSnapshot(`一键修改 ${r.id}`)
    triggerFlashConfirm(r.id)

    if (r.stationId && r.bayNo && (r.stationId !== stationId || r.bayNo !== bayNo)) {
      clearBayOverride(r.stationId, r.bayNo)
    }
    const targetStation = inboxStations.value.find(s => s.id === stationId)
    const nextTitle = targetStation
      ? `${targetStation.name}${bayNo ? ` ${bayNo} 枪` : ''} · ${faultType}`
      : `${r.plot || r.stationName || '点位'} · ${faultType}`

    patchRecordLocal(r.id, {
      stationId: stationId || r.stationId,
      stationName: targetStation?.name || r.stationName,
      bayNo: bayNo || r.bayNo,
      bayRaw: bayNo || r.bayRaw,
      title: nextTitle,
      desc: `PC 已纠错修正 · ${note || faultType}`,
      uploadIssue: null,
      status: 'pending',
      unread: false,
      flags: [...(r.flags || []).filter(f => f !== '疑似误报' && f !== '心跳冲突'), 'PC已纠错'],
      events: [...(r.events || []), { t: formatClockNow(), name: 'PC 一键修改上报', note: `${nextTitle}${note ? ` · ${note}` : ''}` }],
    })

    if (stationId && bayNo && targetState) {
      const nextPatch = {
        rec: r.id,
        conflict: '',
        st: targetState,
        err: targetState === 'fault' ? faultType : '',
        note: targetState === 'fault' ? '' : (note || faultType),
        at: formatClockNow(),
      }
      if (targetState !== 'charging' && targetState !== 'full') {
        nextPatch.soc = null
        nextPatch.kw = 0
      }
      if (targetState === 'idle') nextPatch.plate = ''
      setBayOverride(stationId, bayNo, nextPatch)
      recordBayReceipt(stationId, bayNo, {
        tone: 'accent',
        title: `一键修改上报 · ${r.id}`,
        detail: `${faultType} · 状态同步为 ${INBOX_BAY_LABEL[targetState]?.label || targetState}`,
      })
      navModule.value = 'stations'
      activeView.value = 'main'
      selectedStationId.value = stationId
      selectedBayNo.value = bayNo
      bayFocused.value = true
    }

    quickFixRecId.value = ''
    pushBanner.value = `${r.id} 已一键修改并同步至移动端与图表`
    showToast('已一键修改上报内容并同步站点状态', true)
  }

  function returnNeedmore({ recordId, note = '' }) {
    const r = allRecords.value.find(item => item.id === recordId)
    if (!r) return
    saveUndoSnapshot(`退回补拍 ${r.id}`)
    patchRecordLocal(r.id, {
      status: 'needmore',
      unread: false,
      events: [...(r.events || []), { t: formatClockNow(), name: '退回移动端补拍', note: note || '要求重新拍摄现场照片' }],
    })
    quickFixRecId.value = ''
    showToast('已退回移动端补拍并推送提醒', true)
  }

  function closeCoverIssueRecords(stationId) {
    for (const r of allRecords.value) {
      if (r.stationId === stationId && r.uploadIssue?.code === 'bad_cover') {
        patchRecordLocal(r.id, {
          status: 'closed',
          unread: false,
          uploadIssue: null,
        })
      }
    }
  }

  function revertStationCover(stationId) {
    const snap = snapshotsById.value[stationId]
    if (!snap) return
    saveUndoSnapshot(`恢复 ${snap.station.name} 默认封面`)
    coverOverrides.value = { ...coverOverrides.value, [stationId]: null }
    closeCoverIssueRecords(stationId)
    showToast('已撤下异常封面，恢复为默认封面', true)
  }

  function restoreStationHistoryCover(stationId) {
    const snap = snapshotsById.value[stationId]
    const historySrc = snap?.cover?.history?.[0]
    if (!snap || !historySrc) return
    saveUndoSnapshot(`切换 ${snap.station.name} 历史合规封面`)
    coverOverrides.value = {
      ...coverOverrides.value,
      [stationId]: {
        src: historySrc,
        who: '系统历史归档',
        role: 'survey',
        device: '历史合规移动端实拍',
        at: formatClockNow(),
        gps: '±4m · 围栏已验',
        issue: '',
        history: [],
      },
    }
    closeCoverIssueRecords(stationId)
    showToast('已一键切换为历史合规移动端封面', true)
  }

  function approveStationCover(stationId) {
    const snap = snapshotsById.value[stationId]
    if (!snap?.cover) return
    saveUndoSnapshot(`核验通过 ${snap.station.name} 封面`)
    coverOverrides.value = {
      ...coverOverrides.value,
      [stationId]: { ...snap.cover, issue: '' },
    }
    closeCoverIssueRecords(stationId)
    showToast('已清除封面异常标记', true)
  }

  // ==================== 派单与 5 类二次确认选人弹窗体系 ====================
  function dispatchLocalTask(to, stationId, bayNo, title, source, opts = {}) {
    const st = inboxStations.value.find(s => s.id === stationId)
    const id = `WO-${formatTodayMmDd()}-${String(taskSeq).padStart(2, '0')}`
    taskSeq += 1
    const dueMin = opts.dueMin || 90
    const who = opts.who || '待指派'
    const task = {
      id,
      to,
      stationId,
      stationName: st?.name || '充电站',
      bay: bayNo || '全站',
      title,
      source: source || '-',
      who,
      due: formatPlusMinutes(dueMin),
      status: opts.status || (who !== '待指派' ? '已接单' : '待接单'),
    }
    localTasks.value = [task, ...localTasks.value]
    return task
  }

  async function executeRecordActionDirect(r, actionKey) {
    if (!r) return false
    if (actionKey === 'revertCover') {
      revertStationCover(r.stationId)
      return true
    }
    const meta = (r.actions || []).find(a => a.key === actionKey) || { label: actionKey }
    saveUndoSnapshot(`${meta.label} · ${r.id}`)
    triggerFlashConfirm(r.id)

    // 解封 / 释放 / 核销要先让后端处理成功，失败时界面保持原样，避免“界面已清、后端仍在”
    const needsBackendCleanup = actionKey === 'unseal' || actionKey === 'release' || actionKey === 'redeem'
    if (needsBackendCleanup) {
      const removed = await removeResolvedRecords({
        records: [r],
        stationId: r.stationId,
        bayNo: r.bayNo,
        releaseLocks: actionKey === 'release',
        resolveFaultViaPatch: actionKey === 'unseal',
        faultHandleNote: actionKey === 'unseal' ? 'PC 回传台确认修复并解封' : '',
      })
      if (!removed.ok) return false
    }

    const nextStatus = actionKey === 'needmore' ? 'needmore' : (actionKey === 'seal' ? 'awaiting' : 'closed')
    patchRecordLocal(r.id, {
      status: nextStatus,
      unread: false,
      ...(nextStatus === 'closed' ? { uploadIssue: null } : {}),
      events: [...(r.events || []), { t: formatClockNow(), name: `PC 处置 · ${meta.label}`, note: '调度员操作 · 已留痕' }],
    })

    if (r.stationId && r.bayNo) {
      if (actionKey === 'seal') {
        setBayOverride(r.stationId, r.bayNo, { st: 'fault', conflict: '', err: '已封枪 · 分流券已下发', plate: '', soc: null, kw: 0, at: formatClockNow() })
      } else if (actionKey === 'unseal' || actionKey === 'release') {
        setBayOverride(r.stationId, r.bayNo, { st: 'idle', conflict: '', err: '', rec: '', note: actionKey === 'unseal' ? '已解封 · 分流令已撤销' : '已释放锁桩', plate: '', soc: null, kw: 0, at: formatClockNow() })
      } else if (actionKey === 'redeem') {
        setBayOverride(r.stationId, r.bayNo, { st: 'charging', conflict: '', rec: '', plate: r.origin?.who || '豫K·D81203', soc: 22, kw: 84, note: '已核销入充', at: formatClockNow() })
      }
    }

    if (actionKey === 'adopt' && r.plot) {
      plotPatches.value = {
        ...plotPatches.value,
        [r.plot]: { ...(plotPatches.value[r.plot] || {}), fenceStatus: 'adopted', offsetM: 6 },
      }
    }

    // 同步结果决定回执措辞：后端不可达时必须明说“仅本地生效”，不能继续宣称已同步
    let syncNote = '已执行并同步移动端'
    if (needsBackendCleanup) {
      if (actionKey === 'redeem' && r.sourceKind === 'backend_lock' && r.backendId != null) {
        try {
          await updateBayLock(r.backendId, { action: 'checkin' })
          onCollabRefresh?.()
        } catch (err) {
          syncNote = `已在本地执行，但到站核销未同步后端：${err?.message || '请求失败'}`
        }
      }
    } else if (r.sourceKind === 'backend_fault' && r.backendId != null) {
      try {
        if (actionKey === 'seal') {
          await patchErrorReport(r.backendId, { dispatch_stage: 'DISPATCHED', bay_sealed: true, is_read: true, handle_note: 'PC 回传台确认封枪并派修' })
        } else {
          await patchErrorReport(r.backendId, { dispatch_stage: 'ACKED', is_read: true, handle_note: meta.label })
        }
        onCollabRefresh?.()
      } catch (err) {
        syncNote = `已在本地执行，但未同步后端：${err?.message || '请求失败'}`
      }
    } else if (r.sourceKind === 'backend_survey' && r.backendId != null) {
      try {
        if (actionKey === 'adopt') {
          await reviewCollabSurvey(r.backendId, { status: 'APPROVED' })
          await removeResolvedRecords({ records: [r], releaseLocks: false, resolveTasks: false, skipBackendDelete: true })
          onCollabRefresh?.()
        } else if (actionKey === 'needmore') {
          await reviewCollabSurvey(r.backendId, { status: 'REJECTED' })
          onCollabRefresh?.()
        }
      } catch (err) {
        syncNote = `已在本地执行，但未同步后端：${err?.message || '请求失败'}`
      }
    } else {
      syncNote = '已执行（本地记录，无需同步）'
    }

    pushBanner.value = `${meta.label} ${syncNote}`
    showToast(syncNote.startsWith('已执行并同步') ? `${meta.label} 已生效` : `${meta.label} · ${syncNote}`, true)
    return true
  }

  // 1) 现场复核选人弹窗
  function openSurveyAssignModal(station, bay) {
    if (!station || !bay) return
    confirmModal.value = { kind: 'surveyAssign', station, bay }
  }

  async function submitSurveyAssign({ station, bay, staffName, checks, dueMin, note }) {
    const cleanWho = String(staffName || '周工').replace(/（.*?）/, '')
    const t = dispatchLocalTask('survey', station.id, bay.no, `现场复核 · ${checks[0] || '核验实况'}`, bay.rec, {
      who: cleanWho,
      dueMin,
      status: '已接单',
    })
    let syncedRemote = false
    let syncError = ''
    try {
      await dispatchProspectSurvey({
        station_id: String(station.id || ''),
        station_name: station.name,
        lng: Number.isFinite(station.lng) ? station.lng : null,
        lat: Number.isFinite(station.lat) ? station.lat : null,
        planned_dc: Number(station.dcGuns || 0),
        planned_ac: Number(station.acGuns || 0),
        checklist: Array.isArray(checks) && checks.length ? checks : ['核验车位实况'],
        pc_note: `${bay.no} 枪复核 · 时限 ${dueMin}m${note ? ` · ${note}` : ''}`,
        surveyor_id: cleanWho,
        linked_task_id: t.id,
      })
      syncedRemote = true
      onCollabRefresh?.()
    } catch (err) {
      syncError = err?.message || '请求失败'
    }
    recordBayReceipt(station.id, bay.no, {
      tone: syncedRemote ? 'ok' : 'warn',
      title: `已指派现场复核 · ${cleanWho}${syncedRemote ? '（已推手机勘察端）' : '（仅本地工单，未推手机勘察端）'}`,
      taskId: t.id,
      detail: `核验项：${checks.join('、')} · 时限 ${t.due}${note ? ` · ${note}` : ''}${syncError ? ` · 未同步原因：${syncError}` : ''}`,
    })
    pushBanner.value = syncedRemote
      ? `已指派 ${cleanWho} 前往现场复核（${t.id} · 时限 ${t.due}）`
      : `复核工单 ${t.id} 仅在本地指派，未推送手机勘察端：${syncError}`
    confirmModal.value = null
    showToast(syncedRemote
      ? `已指派 ${cleanWho} 现场复核并同步至手机勘察端 · 工单 ${t.id}`
      : `已指派本地复核工单 ${t.id}，但未推送手机勘察端：${syncError}`)
  }

  // 2) 派单二次确认弹窗
  function openDispatchConfirmModal(station, bay, opts = {}) {
    if (!station || !bay) return
    confirmModal.value = {
      kind: 'dispatchConfirm',
      station,
      bay,
      role: opts.role === 'survey' ? 'survey' : 'ops',
      actionLabel: opts.actionLabel || '派发工单',
      taskTitle: opts.taskTitle || '现场处置',
      sourceId: opts.sourceId || bay.rec || '值班台直派',
      issueDetail: opts.issueDetail || bay.err || bay.note || (bay.plate ? `涉事车辆 ${bay.plate}` : INBOX_BAY_LABEL[bay.st]?.label || bay.st),
      defaultSla: opts.defaultSla || 60,
      defaultPrio: opts.defaultPrio || '高',
      defaultNote: opts.defaultNote || '',
      linkedRec: opts.linkedRec || null,
    }
  }

  async function submitDispatchConfirm({ station, bay, role, taskTitle, sourceId, staffId, staffName, slaMin, prio, note, linkedRec }) {
    const isPool = staffId === 'ops-pool'
    const whoName = isPool ? '待指派' : String(staffName || '李工').replace(/（.*?）/, '')
    const t = dispatchLocalTask(role, station.id, bay.no, taskTitle, sourceId === '值班台直派' ? '-' : sourceId, {
      who: whoName,
      dueMin: slaMin,
      status: isPool ? '待接单' : '已接单',
    })
    if (linkedRec) {
      patchRecordLocal(linkedRec.id, { status: 'pending', unread: false })
    }
    let syncedRemote = false
    let syncError = ''
    const targetBackendReportId = linkedRec?.sourceKind === 'backend_fault' && linkedRec?.backendId
      ? linkedRec.backendId
      : (allRecords.value.find(r => (
        r.sourceKind === 'backend_fault'
        && r.backendId
        && r.stationId === station.id
        && r.bayNo === bay.no
        && r.status !== 'closed'
      ))?.backendId || null)
    try {
      if (targetBackendReportId) {
        await patchErrorReport(targetBackendReportId, {
          dispatch_stage: 'DISPATCHED',
          is_read: true,
          handle_note: `PC 回传台派发「${taskTitle}」给 ${isPool ? '抢单池' : whoName}（${slaMin}m）${note ? ` · ${note}` : ''}`,
        })
        syncedRemote = true
      } else {
        await submitMobileErrorReport({
          station_id: String(station.id || ''),
          station_name: station.name,
          category: /占位/.test(taskTitle) ? 'occupied' : 'device_fault',
          severity: prio === '高' ? 'high' : 'medium',
          description: `PC 派单「${taskTitle}」· 指派 ${isPool ? '抢单池' : whoName}${note ? ` · ${note}` : ''}`,
          reporter_name: `PC 值班台 → ${whoName}`,
          source: 'pc_dispatch',
          lng: Number.isFinite(station.lng) ? station.lng : null,
          lat: Number.isFinite(station.lat) ? station.lat : null,
          bay_id: bay.bayCode || bay.no,
          fault_labels: [taskTitle],
        })
        syncedRemote = true
      }
      onCollabRefresh?.()
    } catch (err) {
      syncError = err?.message || '请求失败'
    }
    recordBayReceipt(station.id, bay.no, {
      tone: syncedRemote ? 'accent' : 'warn',
      title: `已派发「${taskTitle}」· ${isPool ? '抢单池' : whoName}${syncedRemote ? '（已同步手机端）' : '（仅本地工单，未同步手机端）'}`,
      taskId: t.id,
      detail: `优先级 ${prio} · 时限 ${t.due}（${slaMin}m）${note ? ` · ${note}` : ''}${syncError ? ` · 未同步原因：${syncError}` : ''}`,
    })
    pushBanner.value = syncedRemote
      ? `已派发工单 ${t.id} 给 ${isPool ? '运维抢单池' : whoName} · 时限 ${t.due}`
      : `工单 ${t.id} 仅在本地派发，未同步手机端：${syncError}`
    confirmModal.value = null
    showToast(syncedRemote
      ? `已派发 ${t.id} 并同步至手机端（${isPool ? '抢单池' : whoName} · 时限 ${t.due}）`
      : `已派发本地工单 ${t.id}，但未同步手机端：${syncError}`)
  }

  // 3) 车主通知 / 回复 / 锁桩保障二次确认弹窗
  function openNotifyConfirmModal(station, bay, opts = {}) {
    if (!station || !bay) return
    const snap = snapshotsById.value[station.id]
    const idleAlternatives = (snap?.bays || []).filter(x => x.st === 'idle' && x.no !== bay.no)
    confirmModal.value = {
      kind: 'notifyConfirm',
      station,
      bay,
      actionKey: opts.key || 'reply',
      actionLabel: opts.actionLabel || '通知车主',
      targetWho: opts.targetWho || (bay.plate ? `车牌 ${bay.plate}` : (opts.linkedRec?.origin?.who || `${station.name} ${bay.no} 枪关联车主`)),
      idleAlternatives,
      linkedRec: opts.linkedRec || null,
    }
  }

  // 车主触达 / 锁桩类操作失败时的统一回执：只写失败原因，不改动枪位状态
  function reportNotifyFailure(station, bay, actionLabel, reason) {
    recordBayReceipt(station.id, bay.no, {
      tone: 'danger',
      title: `未执行「${actionLabel}」`,
      detail: reason,
    })
    pushBanner.value = `「${actionLabel}」未执行 · ${reason}`
    confirmModal.value = null
    showToast(`未执行「${actionLabel}」：${reason}`)
  }

  async function submitNotifyConfirm({ station, bay, actionKey, actionLabel, targetWho, channels, extraChoice, holdPlate, holdDur, guaranteeBayNo, message, linkedRec }) {
    let suffix = channels.join(' + ')
    if (extraChoice) suffix += ` · ${extraChoice}`

    // 全部分支都先让后端落库成功，再改本地枪位状态；
    // 失败时直接返回并提示原因，避免“界面显示已锁桩、数据库里没有记录”。
    if (actionKey === 'holdForOwner') {
      const plate = (holdPlate || '豫K·D81203').trim()
      const dur = holdDur || '15 分钟'
      const durMin = Math.max(5, Math.min(60, Number.parseInt(dur, 10) || 15))
      try {
        await createBayLock({
          station_id: String(station.id || ''),
          station_name: station.name,
          bay_id: bay.bayCode || bay.no,
          plate,
          duration_min: durMin,
          source: 'PC工作台代客锁桩',
          note: message || `PC 值班台代客预锁 ${dur}`,
        })
      } catch (err) {
        reportNotifyFailure(station, bay, actionLabel, `代客锁桩未写入后端：${err?.message || '请求失败'}`)
        return
      }
      onCollabRefresh?.()
      saveUndoSnapshot(`代客锁桩 ${bay.no} 枪`)
      setBayOverride(station.id, bay.no, { st: 'locked', conflict: '', plate, soc: null, kw: 0, err: '', note: `代客预锁 ${dur}`, at: formatClockNow() })
      suffix += ` · 车牌 ${plate}（${dur}）`
    } else if (actionKey === 'extendLock') {
      const extMin = Math.max(5, Math.min(30, Number.parseInt(extraChoice || '10', 10) || 10))
      const activeLock = (bayLocks.value || []).find(lk => (
        String(lk.status || '').toUpperCase() === 'ACTIVE'
        && (String(lk.station_id || '') === String(station.id) || lk.station_name === station.name)
      ))
      if (!activeLock) {
        reportNotifyFailure(station, bay, actionLabel, '本站当前没有生效中的锁桩记录，无法延锁')
        return
      }
      try {
        await updateBayLock(activeLock.lock_code || activeLock.id, { action: 'extend', extend_min: extMin })
      } catch (err) {
        reportNotifyFailure(station, bay, actionLabel, `延锁未写入后端：${err?.message || '请求失败'}`)
        return
      }
      onCollabRefresh?.()
      setBayOverride(station.id, bay.no, { note: `已延锁 ${extraChoice || '+10 分钟'}`, at: formatClockNow() })
    } else if (actionKey === 'guarantee' && guaranteeBayNo) {
      const targetPlate = bay.plate || '豫K·D81203'
      try {
        await createBayLock({
          station_id: String(station.id || ''),
          station_name: station.name,
          bay_id: guaranteeBayNo,
          plate: targetPlate,
          duration_min: 15,
          source: 'PC工作台保底转锁',
          note: message || `原 ${bay.no} 枪故障/占位，已保底转锁至 ${guaranteeBayNo} 枪`,
        })
      } catch (err) {
        reportNotifyFailure(station, bay, actionLabel, `保底转锁未写入后端：${err?.message || '请求失败'}`)
        return
      }
      onCollabRefresh?.()
      saveUndoSnapshot(`保底转锁至 ${guaranteeBayNo} 枪`)
      setBayOverride(station.id, guaranteeBayNo, {
        st: 'locked',
        conflict: '',
        plate: targetPlate,
        soc: null,
        kw: 0,
        err: '',
        note: '保底转锁预留 15m',
        at: formatClockNow(),
      })
      suffix += ` · 转锁至 ${guaranteeBayNo} 枪`
    } else {
      // 其余车主触达（发安抚券 / 提醒取车 / 提醒挪车 / 推送进度 / 回复）走实时调度推送接口直达手机端
      const relief = findNearestIdleReliefStation(station, allSnapshots.value)
      const voucherYuan = actionKey === 'pushCoupon' ? (Number.parseInt(extraChoice || '8', 10) || 8) : 5
      try {
        await pushCollabDispatch({
          from_station: station.name,
          to_station: relief?.station?.name || station.name,
          bay_id: bay.bayCode || bay.no,
          load_pct: Math.max(10, Math.min(100, Math.round(snapshotsById.value[station.id]?.loadPct || 76))),
          wait_min: 12,
          save_min: 10,
          voucher_yuan: Math.max(0, Math.min(50, voucherYuan)),
          reason: message || `PC 值班台「${actionLabel}」· ${station.name} ${bay.no} 枪`,
          operator: 'PC 站点回传台',
          dispatch_kind: actionKey === 'pushCoupon' ? 'OFFPEAK' : 'RECOMMEND',
        })
      } catch (err) {
        reportNotifyFailure(station, bay, actionLabel, `未推送至手机端：${err?.message || '请求失败'}`)
        return
      }
      onCollabRefresh?.()
    }
    if (linkedRec) {
      patchRecordLocal(linkedRec.id, { unread: false })
    }

    const preview = message ? ` · 「${message.slice(0, 34)}${message.length > 34 ? '…' : ''}」` : ''
    recordBayReceipt(station.id, bay.no, {
      tone: 'ok',
      title: `已执行「${actionLabel}」（已直推手机端）`,
      detail: `对象：${targetWho} · 通道：${suffix}${preview}`,
    })
    pushBanner.value = `已向 ${targetWho} 发送「${actionLabel}」（${channels.join('+')}）`
    confirmModal.value = null
    showToast(`已发送「${actionLabel}」至手机端 · ${channels.join(' + ')}`, actionKey === 'holdForOwner' || actionKey === 'guarantee')
  }

  // 4) 状态控制二次校验弹窗
  function openStateControlModal(station, bay, opts = {}) {
    if (!station || !bay) return
    confirmModal.value = {
      kind: 'stateControl',
      station,
      bay,
      targetState: opts.targetState || 'idle',
      actionLabel: opts.actionLabel || '状态变更',
      linkedRec: opts.linkedRec || null,
      linkedActKey: opts.linkedActKey || '',
    }
  }

  async function submitStateControl({ station, bay, targetState, actionLabel, reason, extraNote, linkedFlags, linkedRec, linkedActKey }) {
    const fullReason = extraNote ? `${reason} · ${extraNote}` : reason
    confirmModal.value = null

    if (linkedRec && linkedActKey) {
      const applied = await executeRecordActionDirect(linkedRec, linkedActKey)
      if (!applied) return
      recordBayReceipt(station.id, bay.no, {
        tone: targetState === 'fault' ? 'danger' : 'ok',
        title: `${actionLabel} · ${linkedRec.id}`,
        detail: fullReason,
      })
    } else {
      quickSetBayState(station.id, bay.no, targetState, fullReason)
      // 当人工验收通过 / 恢复空闲时，直接删除对应的移动端报错单与回传信息；封枪时补写或保留工单
      if (targetState === 'idle') {
        const removed = await removeResolvedRecords({ stationId: station.id, bayNo: bay.no })
        if (!removed.ok) {
          pushBanner.value = `${bay.no} 枪仅在本地恢复空闲，后端工单尚未清理`
          return
        }
      } else if (targetState === 'fault') {
        const openBayReports = allRecords.value.filter(r => (
          r.sourceKind === 'backend_fault'
          && r.backendId
          && r.stationId === station.id
          && r.bayNo === bay.no
          && r.status !== 'closed'
        ))
        if (openBayReports.length === 0) {
          try {
            await submitMobileErrorReport({
              station_id: String(station.id || ''),
              station_name: station.name,
              category: 'device_fault',
              severity: 'high',
              description: `PC 回传台封锁 ${bay.no} 枪：${fullReason}`,
              reporter_name: 'PC 值班台',
              source: 'pc_seal',
              lng: Number.isFinite(station.lng) ? station.lng : null,
              lat: Number.isFinite(station.lat) ? station.lat : null,
              bay_id: bay.bayCode || bay.no,
              fault_labels: [reason || '封枪管控'],
            })
            onCollabRefresh?.()
          } catch (err) {
            showToast(`${bay.no} 枪已本地封锁，但封枪工单未写入后端：${err?.message || '请求失败'}`)
            pushBanner.value = `${bay.no} 枪已本地封锁，后端未生成封枪工单`
            return
          }
        }
      }
    }

    if (Array.isArray(linkedFlags) && linkedFlags.includes('autoTask')) {
      const t = dispatchLocalTask('ops', station.id, bay.no, `封枪现场检修 · ${reason}`, bay.rec, {
        who: '李工',
        dueMin: 60,
        status: '已接单',
      })
      recordBayReceipt(station.id, bay.no, {
        tone: 'accent',
        title: '联动派发检修单 · 李工',
        taskId: t.id,
        detail: `封锁联动自动派发 · 时限 ${t.due}`,
      })
    }
    if (Array.isArray(linkedFlags) && linkedFlags.includes('divert')) {
      const relief = findNearestIdleReliefStation(station, allSnapshots.value)
      try {
        await pushCollabDispatch({
          from_station: station.name,
          to_station: relief?.station?.name || station.name,
          bay_id: bay.bayCode || bay.no,
          load_pct: 92,
          wait_min: 18,
          save_min: 14,
          voucher_yuan: 8,
          reason: `${station.name} ${bay.no} 枪临时封锁（${reason}），已引导至周边空闲站`,
          operator: 'PC 站点回传台',
          dispatch_kind: 'REROUTE',
        })
        onCollabRefresh?.()
        pushBanner.value = `${bay.no} 枪已封锁并向排队车主下发分流引导`
      } catch (err) {
        pushBanner.value = `${bay.no} 枪已封锁，但分流引导未下发至手机端：${err?.message || '请求失败'}`
        showToast(`分流引导未同步手机端：${err?.message || '请求失败'}`)
      }
    }
  }

  // 5) 驳回补件二次确认弹窗
  function openNeedmoreConfirmModal(record, station, bay) {
    if (!record || !station || !bay) return
    confirmModal.value = {
      kind: 'needmoreConfirm',
      record,
      station,
      bay,
    }
  }

  async function submitNeedmoreConfirm({ record, station, bay, reasons, note }) {
    confirmModal.value = null
    const applied = await executeRecordActionDirect(record, 'needmore')
    if (!applied) return
    recordBayReceipt(station.id, bay.no, {
      tone: 'warn',
      title: `已退回补件 · ${record.id}`,
      detail: `${reasons.length ? reasons.join('、') : '需补拍'}${note ? ` · ${note}` : ''}`,
    })
  }

  // 统一入口：现场实拍动作接入二次确认弹窗
  function handleRecordAction(r, actionKey) {
    if (!r) return
    if (actionKey === 'revertCover') {
      revertStationCover(r.stationId)
      return
    }
    const station = currentStation.value || inboxStations.value.find(s => s.id === r.stationId)
    const bay = currentBay.value || snapshotsById.value[r.stationId]?.bays?.[0]
    const meta = (r.actions || []).find(a => a.key === actionKey)
    if (!meta || !station || !bay) {
      void executeRecordActionDirect(r, actionKey)
      return
    }

    if (actionKey === 'toOps') {
      openDispatchConfirmModal(station, bay, {
        role: 'ops',
        actionLabel: meta.label,
        taskTitle: `${meta.label} · ${bay.no} 枪`,
        sourceId: r.id,
        issueDetail: r.title,
        linkedRec: r,
      })
      return
    }
    if (actionKey === 'reply') {
      openNotifyConfirmModal(station, bay, {
        key: 'reply',
        actionLabel: meta.label,
        targetWho: r.origin?.who,
        linkedRec: r,
      })
      return
    }
    if (actionKey === 'needmore') {
      openNeedmoreConfirmModal(r, station, bay)
      return
    }
    const stateMap = { seal: 'fault', unseal: 'idle', release: 'idle', redeem: 'charging' }
    if (stateMap[actionKey]) {
      openStateControlModal(station, bay, {
        targetState: stateMap[actionKey],
        actionLabel: meta.label,
        linkedRec: r,
        linkedActKey: actionKey,
      })
      return
    }
    void executeRecordActionDirect(r, actionKey).then((applied) => {
      if (!applied) return
      recordBayReceipt(station.id, bay.no, {
        tone: 'ok',
        title: `${meta.label} · ${r.id}`,
        detail: '已确认生效并同步移动端',
      })
    })
  }

  // 统一入口：枪位处置动作接入二次确认弹窗
  function handleBayAction(actionKey) {
    const st = currentStation.value
    const b = currentBay.value
    if (!st || !b) return
    const action = (INBOX_BAY_ACTIONS[b.st] || []).find(a => a.key === actionKey)
    if (!action) return
    if (actionKey === 'toSurvey') {
      openSurveyAssignModal(st, b)
      return
    }
    if (action.task) {
      openDispatchConfirmModal(st, b, {
        role: action.role,
        actionLabel: action.label,
        taskTitle: action.task,
        sourceId: b.rec || '值班台直派',
      })
      return
    }
    if (action.push) {
      openNotifyConfirmModal(st, b, { key: action.key, actionLabel: action.label })
      return
    }
    const mapKey = { stopCharge: 'idle', markFault: 'fault', releaseLock: 'idle', unseal: 'idle', wake: 'idle' }
    openStateControlModal(st, b, {
      targetState: mapKey[actionKey] || 'idle',
      actionLabel: action.label,
    })
  }

  function handleDispatchGateRepair() {
    const st = currentStation.value
    const b = currentBay.value
    if (!st || !b) return
    const list = getOwnerFeedbacksForBay(allRecords.value, st.id, b.no)
    if (list.length < ownerGate.value) {
      showToast(`车主上报不足 ${ownerGate.value} 条，暂不可派发`)
      return
    }
    openDispatchConfirmModal(st, b, {
      role: 'ops',
      actionLabel: '派发修复单',
      taskTitle: `车主上报 ${list.length} 条 · 现场核查修复`,
      sourceId: list[0]?.id || '值班台直派',
      defaultSla: 30,
      defaultPrio: '高',
    })
  }

  function jumpToTaskFromReceipt(taskId) {
    if (!taskId) return
    navModule.value = 'tasks'
    activeView.value = 'tasks'
    selectedStationId.value = ''
    taskRoleFilter.value = 'all'
    taskStatusScope.value = 'all'
    triggerFlashConfirm(taskId)
  }

  function handleTaskAction(task, actionType) {
    if (!task) return
    triggerFlashConfirm(task.id)
    if (actionType === 'urge') {
      showToast(`已催办 ${task.id} · 移动端 30 秒内收到`)
      return
    }

    let nextPatch = null
    if (actionType === 'assign') {
      const who = task.to === 'ops' ? '李工' : '周工'
      nextPatch = { who, status: '已接单' }
      showToast(`已指派 ${task.id} 给 ${who}`)
    } else if (actionType === 'accept') {
      nextPatch = { status: '已完成' }
      showToast(`${task.id} 已验收闭环`)
    } else if (actionType === 'reassign') {
      const who = task.to === 'ops' ? '王工' : '陈工'
      nextPatch = { who, status: '待接单' }
      showToast(`${task.id} 已转派给 ${who}`)
    }
    if (!nextPatch) return

    const idx = localTasks.value.findIndex(t => t.id === task.id)
    if (idx >= 0) {
      const next = localTasks.value.slice()
      next[idx] = { ...next[idx], ...nextPatch }
      localTasks.value = next
    } else {
      taskPatches.value = {
        ...taskPatches.value,
        [task.id]: { ...(taskPatches.value[task.id] || {}), ...nextPatch },
      }
    }
  }

  // ==================== 模块四：候选地块核验动作 ====================
  async function adoptPlot(plotId) {
    const plot = allPlots.value.find(p => p.id === plotId)
    if (!plot) return
    saveUndoSnapshot(`采纳候选地块 ${plot.id}`)
    triggerFlashConfirm(plot.id)
    // 勘察端审核先落库，失败时不改本地采纳状态
    if (plot.sourceKind === 'backend_survey' && plot.backendId != null) {
      try {
        await reviewCollabSurvey(plot.backendId, { status: 'APPROVED' })
      } catch (err) {
        showToast(`${plot.id} 采纳未同步勘察端：${err?.message || '请求失败'}`)
        pushBanner.value = `${plot.id} 采纳失败，勘察端仍为待审`
        return
      }
      onCollabRefresh?.()
    }
    plotPatches.value = {
      ...plotPatches.value,
      [plot.id]: {
        ...(plotPatches.value[plot.id] || {}),
        fenceStatus: 'adopted',
        offsetM: Math.min(plot.offsetM, 8),
        note: '已由 PC 调度员人工校准围栏并采纳入库',
      },
    }
    if (plot.recId) {
      const targetRec = allRecords.value.find(r => r.id === plot.recId)
      if (targetRec && targetRec.sourceKind !== 'backend_survey') {
        void removeResolvedRecords({ records: [targetRec], releaseLocks: false, resolveTasks: false, skipBackendDelete: true })
      } else {
        patchRecordLocal(plot.recId, { status: 'closed', uploadIssue: null, unread: false })
      }
    }
    showToast(`${plot.id} 已校准并采纳入库`, true)
  }

  async function rejectPlot(plotId) {
    const plot = allPlots.value.find(p => p.id === plotId)
    if (!plot) return
    triggerFlashConfirm(plot.id)
    if (plot.sourceKind === 'backend_survey' && plot.backendId != null) {
      try {
        await reviewCollabSurvey(plot.backendId, { status: 'REJECTED' })
      } catch (err) {
        showToast(`${plot.id} 退回未同步勘察端：${err?.message || '请求失败'}`)
        pushBanner.value = `${plot.id} 退回失败，勘察端仍显示待审`
        return
      }
      onCollabRefresh?.()
    }
    if (plot.recId) {
      patchRecordLocal(plot.recId, { status: 'needmore', unread: false })
    }
    showToast(`已退回勘察端重拍 · 要求在 ${plot.id} 围栏内重新定位`)
  }

  function locatePlotOnMap(plot) {
    if (!plot) return
    navModule.value = 'stations'
    activeView.value = 'main'
    selectedStationId.value = ''
    gridMode.value = 'map'
    mapLayers.value = { ...mapLayers.value, plots: true }
    mapPendingFlyTo.value = {
      lng: plot.lng,
      lat: plot.lat,
      zoom: 16.2,
      label: plot.id,
      seq: flySeq++,
    }
    showToast(`已在 2D 地图定位候选地块 ${plot.id}`)
  }

  // ==================== 模块五 & 六：复盘摘要与规则配置 ====================
  function copyShiftSummary() {
    const rangeMap = { shift: '当前班次', '24h': '近 24 小时', week: '本周累计' }
    const txt = buildShiftSummaryText({
      stationCount: allSnapshots.value.length,
      records: allRecords.value,
      tasks: allTasks.value,
      lastSyncAt: lastSyncAt.value,
      rangeLabel: rangeMap[reviewRange.value] || '当前班次',
    })
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(txt)
        .then(() => showToast('已复制交接班摘要至剪贴板'))
        .catch(() => showToast('复制到剪贴板失败，摘要未复制'))
    } else {
      showToast('当前环境不支持剪贴板，摘要未复制')
    }
  }

  function setOwnerGate(val) {
    ownerGate.value = Math.max(1, Math.min(10, Number.parseInt(val, 10) || OWNER_REPORT_GATE))
    showToast(`同枪派单门槛已更新为 ${ownerGate.value} 条`)
  }

  function setFenceMaxOffset(val) {
    fenceMaxOffset.value = Math.max(5, Math.min(100, Number.parseInt(val, 10) || DEFAULT_FENCE_MAX_OFFSET))
    showToast(`围栏偏移阈值已更新为 ±${fenceMaxOffset.value}m`)
  }

  function toggleSseOfflineSim(forceOffline) {
    const next = typeof forceOffline === 'boolean' ? forceOffline : !sseSimOffline.value
    sseSimOffline.value = next
    if (!next) lastSyncAt.value = formatClockNow()
    showToast(next ? '已切换为 SSE 断连离线快照' : 'SSE 通道已重连在线')
  }

  function toggleColdStartDemo(forceCold) {
    coldStartDemo.value = typeof forceCold === 'boolean' ? forceCold : !coldStartDemo.value
  }

  // ==================== 模拟移动端回传演练 ====================
  function resolveSimTargetStationId(overrideId) {
    if (overrideId && snapshotsById.value[overrideId]) return overrideId
    if (selectedStationId.value && snapshotsById.value[selectedStationId.value]) return selectedStationId.value
    const withBays = visibleSnapshots.value.find(snap => snap.bays.length >= 4)
      || allSnapshots.value.find(snap => snap.bays.length >= 4)
    return withBays?.station.id || inboxStations.value[0]?.id || ''
  }

  function simulateMobileCover(stationId, isBad) {
    const snap = snapshotsById.value[stationId]
    if (!snap) return
    const st = snap.station
    const prevSrc = snap.cover && !snap.cover.issue ? snap.cover.src : topdownPhotoUrl
    const t = formatClockNow()

    if (isBad) {
      coverOverrides.value = {
        ...coverOverrides.value,
        [st.id]: {
          src: topdownPhotoUrl,
          who: '王工',
          role: 'ops',
          device: '运维端 v3.2 · APK',
          at: t,
          gps: '±36m · 围栏外偏移',
          issue: '疑似误传无关生活照作为站点封面，建议一键退回默认封面',
          history: prevSrc ? [prevSrc] : [],
        },
      }
      const id = nextSimCode('CV')
      localRecords.value = [{
        id,
        sourceKind: 'sim',
        role: 'ops',
        status: 'needmore',
        unread: true,
        prio: 'high',
        stationId: st.id,
        stationName: st.name,
        bayNo: '',
        bayRaw: '',
        title: `${st.name} 封面上传异常 · 疑似误传无关图`,
        desc: '运维端上传了一张非站区实拍图作为封面',
        recvAt: t,
        flags: ['封面误传'],
        uploadIssue: { code: 'bad_cover', label: '封面疑似误传且定位漂移，请点击「退回默认封面」或切回历史实拍' },
        origin: { device: '运维端 v3.2 · APK', who: '王工', gps: '±36m · 围栏外' },
        compare: [{ k: '封面校验', old: '站区入口实拍', neu: '异常无关图（误传）', changed: true }],
        shots: [{ label: '移动端误传封面', time: t, src: topdownPhotoUrl }],
        events: [{ t, name: 'station.cover_uploaded', note: '自动告警' }],
        actions: [{ key: 'revertCover', label: '一键退回默认封面', note: '撤下异常封面' }],
        raw: { event: 'station.cover_uploaded', data: { station_id: st.id } },
      }, ...localRecords.value]

      showRecordArrival(id, 'medium')
      openStation(st.id, { mode: 'bays', focusBay: true, recId: id })
      showToast('已模拟移动端误传封面 · 右侧移动端信息与方案区已同步')
      return
    }

    coverOverrides.value = {
      ...coverOverrides.value,
      [st.id]: {
        src: entrancePhotoUrl,
        who: '周工',
        role: 'survey',
        device: '勘察端 v3.2 · Mate 60',
        at: t,
        gps: '±3m · 站内围栏已验',
        issue: '',
        history: prevSrc && prevSrc !== entrancePhotoUrl ? [prevSrc] : [],
      },
    }
    closeCoverIssueRecords(st.id)
    showToast(`移动端合规封面已上传 · ${st.name} 封面已更新`)
  }

  function simulateWrongUpload(stationId) {
    const snap = snapshotsById.value[stationId]
    if (!snap || snap.bays.length === 0) {
      showToast('目标站点暂无枪位档案，请切换其他多枪站点演练')
      return
    }
    const st = snap.station
    const chargingBay = snap.bays.find(b => b.st === 'charging') || snap.bays[0]
    const altBay = snap.bays.find(b => b.st === 'idle' && b.no !== chargingBay.no)
      || snap.bays.find(b => b.no !== chargingBay.no)
      || chargingBay
    const t = formatClockNow()
    const id = nextSimCode('ER')
    const hasAlt = altBay.no !== chargingBay.no

    localRecords.value = [{
      id,
      sourceKind: 'sim',
      role: 'owner',
      status: 'unread',
      unread: true,
      prio: 'high',
      stationId: st.id,
      stationName: st.name,
      bayNo: chargingBay.no,
      bayRaw: chargingBay.no,
      title: `${st.name} ${chargingBay.no} 枪疑似枪号误报（心跳正常）`,
      desc: hasAlt ? `遥测正常，疑似误选成邻枪 ${altBay.no}` : '遥测正常，疑似误报',
      recvAt: t,
      flags: ['疑似误报', '心跳冲突'],
      uploadIssue: {
        code: 'wrong_bay',
        label: hasAlt
          ? `遥测显示 ${chargingBay.no} 枪正常充电，建议改绑至 ${altBay.no} 枪或标为误报`
          : `遥测显示 ${chargingBay.no} 枪状态正常，建议核验后标为误报`,
        suggestBay: hasAlt ? altBay.no : '',
      },
      origin: { device: '车主端 v3.2 · 模拟', who: '模拟车主', gps: '±6m · 站内' },
      compare: [{ k: '冲突校验', old: `${chargingBay.no} 枪正常供电`, neu: '上报无输出（冲突）', changed: true }],
      shots: [{ label: '现场误报图', time: t, src: topdownPhotoUrl }],
      events: [{ t, name: 'owner.feedback', note: '心跳冲突' }],
      actions: [{ key: 'needmore', label: '退回补拍枪号', note: '通知车主补拍' }],
      raw: { event: 'owner.feedback', data: { feedback_id: id, station_id: st.id, bay_id: chargingBay.no } },
    }, ...localRecords.value]

    showRecordArrival(id, 'medium')
    openStation(st.id, { mode: 'bays', focusBay: true, bayNo: chargingBay.no, recId: id })
    showToast('已收到疑似错误上传 · 方案区可直接一键改绑或标为误报')
  }

  function simulatePlotDrift() {
    const t = formatClockNow()
    const plotNo = `P-${String(10 + localPlots.value.length + 1).padStart(2, '0')}`
    const recId = nextSimCode('SV')
    const anchor = inboxStations.value[localPlots.value.length % Math.max(1, inboxStations.value.length)]
    const lng = (anchor?.lng ?? 113.8364) + 0.004
    const lat = (anchor?.lat ?? 34.0342) + 0.003

    localPlots.value = [{
      id: plotNo,
      sourceKind: 'sim',
      recId,
      name: `魏都候选地块 ${plotNo}`,
      lng,
      lat,
      cab: '58m',
      estBays: 10,
      offsetM: Math.max(fenceMaxOffset.value + 13, 38),
      fenceStatus: 'drift_out',
      surveyor: '陈工',
      at: t,
      shot: entrancePhotoUrl,
      note: 'GPS 定位漂移至地块围栏外，需人工校准采纳或退回重传',
    }, ...localPlots.value]

    localRecords.value = [{
      id: recId,
      sourceKind: 'sim',
      role: 'survey',
      status: 'needmore',
      unread: true,
      prio: 'mid',
      stationId: '',
      stationName: `候选地块 ${plotNo}`,
      plot: plotNo,
      lng,
      lat,
      bayNo: '',
      bayRaw: '',
      title: `候选点 ${plotNo} 回传位置在围栏外`,
      desc: '勘察 · 陈工 · 定位偏移 ±38m，结论暂不采信',
      recvAt: t,
      flags: ['围栏外 ±38m'],
      uploadIssue: { code: 'gps_drift', label: 'GPS 定位漂移至地块围栏外 ±38m，可人工核对后一键校准采纳或退回重传' },
      origin: { device: '勘察端 v3.2 · 模拟', who: '陈工', gps: '±38m · 围栏外' },
      compare: [{ k: '定位校验', old: '围栏内', neu: '围栏外 ±38m', changed: true }],
      shots: [{ label: '现场全景', time: t, src: entrancePhotoUrl }],
      events: [{ t, name: 'survey.replied', note: '定位校验未通过 · 待补件' }],
      actions: [
        { key: 'needmore', label: '驳回围栏内重传', note: '退回勘察端重拍' },
        { key: 'adopt', label: '校准并人工采纳', note: '人工确认后入库' },
      ],
      raw: { event: 'survey.replied', data: { survey_id: recId, plot_id: plotNo, gps_offset_m: 38 } },
    }, ...localRecords.value]

    showRecordArrival(recId, 'medium')
    navModule.value = 'plots'
    activeView.value = 'plots'
    selectedStationId.value = ''
    showToast(`已模拟勘察地块 ${plotNo} 围栏漂移回传`)
  }

  function simulateBayEvent(stationId, bayNo, kind) {
    const snap = snapshotsById.value[stationId]
    if (!snap || snap.bays.length === 0) {
      showToast('目标站点暂无枪位档案，请切换其他站点演练')
      return
    }
    const st = snap.station
    const picked = (bayNo && snap.bays.find(b => b.no === bayNo))
      || snap.bays.find(b => b.st === 'idle')
      || snap.bays[0]
    const targetBayNo = picked.no
    const t = formatClockNow()
    const id = nextSimCode('CL')

    const kinds = ['fault', 'lock', 'repair', 'block']
    const resolvedKind = kind === 'here' ? kinds[simSeq % kinds.length] : kind

    let recObj
    if (resolvedKind === 'fault') {
      recObj = {
        id,
        sourceKind: 'sim',
        role: 'ops',
        status: 'unread',
        unread: true,
        prio: 'high',
        stationId: st.id,
        stationName: st.name,
        bayNo: targetBayNo,
        bayRaw: targetBayNo,
        title: `${st.name} ${targetBayNo} 枪急停触发`,
        desc: '运维申请封枪，附现场实拍',
        recvAt: t,
        flags: ['申请封枪'],
        uploadIssue: null,
        origin: { device: '运维端 v3.2 · 模拟', who: '李工', gps: '±5m · 站内' },
        compare: [{ k: '上报类型', old: '正常', neu: '急停触发', changed: true }],
        shots: [{ label: '现场入口', time: t, src: entrancePhotoUrl }],
        events: [{ t, name: 'fault.reported', note: '模拟到达' }],
        actions: [
          { key: 'seal', label: '确认封枪并联动分流', note: '封枪后下发分流券' },
          { key: 'needmore', label: '驳回补件', note: '补拍故障码' },
        ],
        raw: { event: 'fault.reported', data: { report_id: id, station_id: st.id, bay_id: targetBayNo } },
      }
    } else if (resolvedKind === 'lock') {
      const plate = `豫K·D${Math.floor(10000 + Math.random() * 89999)}`
      recObj = {
        id,
        sourceKind: 'sim',
        role: 'owner',
        status: 'unread',
        unread: true,
        prio: 'mid',
        stationId: st.id,
        stationName: st.name,
        bayNo: targetBayNo,
        bayRaw: targetBayNo,
        title: `车主预约锁桩 · ${plate}`,
        desc: `${targetBayNo} 枪 · 15 分钟`,
        recvAt: t,
        flags: ['锁 15m'],
        uploadIssue: null,
        origin: { device: '车主端 v3.2 · 模拟', who: plate, gps: '在途 1.4km' },
        compare: [{ k: '锁止时长', old: '空闲', neu: '15 分钟', changed: true }],
        shots: [],
        events: [{ t, name: 'bay_lock.created', note: '模拟到达' }],
        actions: [
          { key: 'redeem', label: '确认核销入充', note: '到站核销' },
          { key: 'release', label: '释放锁桩', note: '车位回绿' },
        ],
        raw: { event: 'bay_lock.created', data: { lock_id: id, station_id: st.id, bay_id: targetBayNo, plate } },
      }
    } else if (resolvedKind === 'repair') {
      recObj = {
        id,
        sourceKind: 'sim',
        role: 'ops',
        status: 'unread',
        unread: true,
        prio: 'mid',
        stationId: st.id,
        stationName: st.name,
        bayNo: targetBayNo,
        bayRaw: targetBayNo,
        title: `${st.name} ${targetBayNo} 枪修复回传`,
        desc: '更换枪头线缆与绝缘测试',
        recvAt: t,
        flags: ['含修后图'],
        uploadIssue: null,
        origin: { device: '运维端 v3.2 · 模拟', who: '李工', gps: '±4m · 站内' },
        compare: [{ k: '修复动作', old: '待修复', neu: '更换枪头线缆', changed: true }],
        shots: [{ label: '修后验收', time: t, src: entrancePhotoUrl }],
        events: [{ t, name: 'fault.repaired', note: '模拟到达' }],
        actions: [{ key: 'unseal', label: '确认完成并解封', note: '解封并撤分流' }],
        raw: { event: 'fault.repaired', data: { report_id: id, station_id: st.id, bay_id: targetBayNo } },
      }
    } else {
      recObj = {
        id,
        sourceKind: 'sim',
        role: 'owner',
        status: 'unread',
        unread: true,
        prio: 'mid',
        stationId: st.id,
        stationName: st.name,
        bayNo: targetBayNo,
        bayRaw: targetBayNo,
        title: `${st.name} ${targetBayNo} 枪被油车占位`,
        desc: '附现场照片 1 张',
        recvAt: t,
        flags: ['油车占位'],
        uploadIssue: null,
        origin: { device: '车主端 v3.2 · 模拟', who: '模拟车主', gps: '±6m · 站内' },
        compare: [{ k: '占位类型', old: '空闲', neu: '非充电车占位', changed: true }],
        shots: [{ label: '占位现场', time: t, src: topdownPhotoUrl }],
        events: [{ t, name: 'owner.feedback', note: '模拟到达' }],
        actions: [
          { key: 'toOps', label: '通知运维清场', note: '派发清场单' },
          { key: 'needmore', label: '驳回补件', note: '补拍车牌' },
        ],
        raw: { event: 'owner.feedback', data: { feedback_id: id, station_id: st.id, bay_id: targetBayNo } },
      }
    }

    localRecords.value = [recObj, ...localRecords.value]
    showRecordArrival(id, 'medium')
    clearBayOverride(st.id, targetBayNo)
    openStation(st.id, { mode: 'bays', focusBay: true, bayNo: targetBayNo, recId: id })

    if (resolvedKind === 'block') {
      const cnt = getOwnerFeedbacksForBay(allRecords.value, st.id, targetBayNo).length
      showToast(`已收到车主占位上报 · ${cnt}/${ownerGate.value}`)
    } else {
      showToast(`已收到移动端回传 · ${recObj.raw.event}`)
    }
  }

  function runSimulation(actKey, { stationId = '', bayNo = '' } = {}) {
    coldStartDemo.value = false
    if (actKey === 'plot-drift') {
      simulatePlotDrift()
      return
    }
    const stId = resolveSimTargetStationId(stationId)
    if (!stId) {
      showToast('当前尚未加载到真实站点数据')
      return
    }
    const pickBay = bayNo || (selectedStationId.value === stId ? selectedBayNo.value : '')
    if (actKey === 'wrong-bay') simulateWrongUpload(stId)
    else if (actKey === 'fault') simulateBayEvent(stId, pickBay, 'fault')
    else if (actKey === 'owner-block') simulateBayEvent(stId, pickBay, 'block')
    else if (actKey === 'repair') simulateBayEvent(stId, pickBay, 'repair')
    else if (actKey === 'lock') simulateBayEvent(stId, pickBay, 'lock')
    else if (actKey === 'here') simulateBayEvent(stId, pickBay, 'here')
  }

  function exportSnapshotJson() {
    const payload = allSnapshots.value.map(snap => ({
      id: snap.station.id,
      name: snap.station.name,
      address: snap.station.address,
      coordinates: [snap.station.lng, snap.station.lat],
      totalGuns: snap.station.totalGuns,
      loadPct: snap.loadPct,
      bays: snap.bays,
      records: snap.reps.map(r => ({ id: r.id, role: r.role, status: r.status, title: r.title, bayNo: r.bayNo })),
    }))
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `chargelink-stations-${dayType.value}-${timePeriod.value}.json`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    showToast(`已导出 ${payload.length} 座真实站点快照 JSON`)
  }

  // 处理单快捷操作：确认收到 / 派单维修 / 标记已解决（真实后端单同步落库并经 SSE 通知手机端）
  async function handleTriageStatusUpdate({ record, stage, note = '' }) {
    if (!record) return
    const cleanNote = String(note || '').trim()
    const stageMeta = {
      ACKED: { status: 'pending', backendStatus: 'processing', label: '已确认收到' },
      DISPATCHED: { status: 'awaiting', backendStatus: 'processing', label: '已派单维修' },
      RESOLVED: { status: 'closed', backendStatus: 'resolved', label: '已标记解决' },
    }[stage] || { status: 'pending', backendStatus: 'processing', label: '已更新处理进度' }

    if (stage === 'RESOLVED') {
      // 先让后端标记已解决并触发同枪兄弟单联动，再清本地队列与恢复枪位；失败时界面保持原样
      const removed = await removeResolvedRecords({
        records: [record],
        stationId: record.stationId,
        bayNo: record.bayNo,
        resolveFaultViaPatch: true,
        faultHandleNote: cleanNote || 'PC 回传台确认已解决并恢复空闲',
      })
      if (!removed.ok) return
      if (record.stationId && record.bayNo) {
        setBayOverride(record.stationId, record.bayNo, { st: 'idle', err: '', rec: '', conflict: '', note: cleanNote || '已解决恢复空闲' })
      }
      triggerFlashConfirm(record.id)
      showToast(`已通过并同步「已解决」状态 · ${record.stationName || record.id}`)
      return
    }

    const applyLocalStage = () => {
      patchRecordLocal(record.id, {
        status: stageMeta.status,
        unread: false,
        ...(cleanNote ? { desc: `${record.desc ? `${record.desc} · ` : ''}备注：${cleanNote}` } : {}),
      })
      triggerFlashConfirm(record.id)
    }

    if (record.sourceKind === 'backend_fault' && record.backendId && !sseSimOffline.value) {
      try {
        await patchErrorReport(record.backendId, {
          status: stageMeta.backendStatus,
          dispatch_stage: stage,
          is_read: true,
          ...(stage === 'DISPATCHED' && record.raw?.event !== 'owner.feedback' ? { bay_sealed: true } : {}),
          ...(cleanNote ? { handle_note: cleanNote } : {}),
        })
      } catch (err) {
        showToast(`${stageMeta.label}未同步后端：${err?.message || '请求失败'}`)
        pushBanner.value = `${record.stationName || record.id} ${stageMeta.label}未同步后端，界面状态保持不变`
        return
      }
      onCollabRefresh?.()
      applyLocalStage()
      showToast(`${stageMeta.label} · 已同步回手机端「近期上报进度」`)
      return
    }

    applyLocalStage()
    showToast(`${stageMeta.label} · ${record.stationName || record.id}（未同步后端）`)
  }

  async function handleTriagePushReroute({ record, note = '' }) {
    if (!record) return
    const snap = record.stationId ? snapshotsById.value[record.stationId] : null
    const fromStationName = String(record.stationName || snap?.station?.name || '').trim()
    if (!fromStationName) {
      showToast('该记录未关联既有充电站，暂不支持向车主端推送改道')
      return
    }
    const relief = snap ? findNearestIdleReliefStation(snap.station, allSnapshots.value) : null
    const toStationName = relief?.station?.name || '就近空闲充电站'
    const cleanNote = String(note || '').trim()

    if (!sseSimOffline.value) {
      try {
        await pushCollabDispatch({
          from_station: fromStationName,
          to_station: toStationName,
          save_min: 10,
          voucher_yuan: 10,
          reason: cleanNote || `现场异常已推送改道至 ${toStationName}`,
        })
        onCollabRefresh?.()
        showToast(`已向手机端推送改道 → ${toStationName}`)
        return
      } catch (err) {
        showToast(`改道未推送至手机端：${err?.message || '请求失败'}`)
        return
      }
    }
    showToast(`已生成改道引导 → ${toStationName}（离线快照，未推送手机端）`)
  }

  async function handleTriageDelete(record) {
    if (!record) return
    if (record.sourceKind === 'backend_fault' && record.backendId && !sseSimOffline.value) {
      try {
        await deleteErrorReport(record.backendId)
      } catch (err) {
        // 删除失败时不能只在界面隐藏，否则刷新后工单会重新出现
        showToast(`删除报错单 ${record.id} 失败：${err?.message || '请求失败'}`)
        return
      }
      dismissedRecordIds.value = { ...dismissedRecordIds.value, [record.id]: true }
      onCollabRefresh?.()
      showToast(`已删除报错单 ${record.id}`)
      return
    }
    if (record.sourceKind === 'backend_lock' && record.backendId && !sseSimOffline.value) {
      try {
        await updateBayLock(record.backendId, { action: 'release' })
      } catch (err) {
        showToast(`释放锁桩 ${record.id} 失败：${err?.message || '请求失败'}`)
        return
      }
      dismissedRecordIds.value = { ...dismissedRecordIds.value, [record.id]: true }
      onCollabRefresh?.()
      showToast(`已释放并移除锁桩记录 ${record.id}`)
      return
    }
    dismissedRecordIds.value = { ...dismissedRecordIds.value, [record.id]: true }
    showToast(
      record.sourceKind === 'backend_survey'
        ? `已从待办列表隐藏勘察记录 ${record.id}（后端档案保留）`
        : `已移除处理单 ${record.id}（离线快照，未删除后端工单）`,
    )
  }

  function openRecordInTriage(recId) {
    navModule.value = 'triage'
    activeView.value = 'triage'
    selectedStationId.value = ''
    bayFocused.value = false
    if (recId) {
      selectedRecId.value = recId
      patchRecordLocal(recId, { unread: false })
    }
  }

  function loadMoreList() {
    visibleListLimit.value += GALLERY_PAGE_STEP
  }

  function resetFilters() {
    activeChannel.value = 'abnormal'
    stageFilter.value = 'all'
    activeRole.value = 'all'
    mobileRailRole.value = 'all'
    searchQuery.value = ''
    visibleListLimit.value = GALLERY_PAGE_STEP
  }

  function dispose() {
    pairInfoAbortController?.abort()
    pairInfoAbortController = null
    for (const timer of recordArrivalTimers.values()) window.clearTimeout(timer)
    recordArrivalTimers.clear()
    recordArrivals.value.clear()
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer)
      toastTimer = null
    }
    if (flashTimer !== null) {
      window.clearTimeout(flashTimer)
      flashTimer = null
    }
    if (hourClockTimer !== null) {
      window.clearInterval(hourClockTimer)
      hourClockTimer = null
    }
  }

  return {
    // 导航与布局态
    navModule,
    navCollapsed,
    mobileRailCollapsed,
    activeView,
    gridMode,
    detailMode,
    scene3dScope,
    mapLayers,
    mapFullscreen,
    mapCalloutHidden,
    mapOverviewStationId,
    mapPendingFlyTo,
    isInMapView,

    // 筛选与各视图态
    activeChannel,
    stageFilter,
    showHealthyInRail,
    activeRole,
    sortBy,
    searchQuery,
    visibleListLimit,
    mobileRailRole,
    mobileRailOnlyCurStation,
    triageRole,
    triageKind,
    taskRoleFilter,
    taskStatusScope,
    plotFilter,
    reviewRange,

    // 通道与规则态
    sseSimOffline,
    coldStartDemo,
    lastSyncAt,
    pairInfo,
    ownerGate,
    fenceMaxOffset,

    // 站点详情、聚焦、回执、图表与弹窗态
    selectedStationId,
    selectedBayNo,
    bayFocused,
    bayPlanTab,
    donutFilterState,
    selectedRecId,
    pushBanner,
    hourOffset,
    bayActionLogs,
    freshReceiptId,
    flashConfirmId,
    recordArrivals,
    quickFixRecId,
    lightboxData,
    confirmModal,
    isAnyModalOpen,
    toastState,

    // 计算数据
    inboxStations,
    allRecords,
    activeIssueRecords,
    urgentNoChargeList,
    allSnapshots,
    snapshotsById,
    channelCounts,
    fieldScopeOptions,
    roleUnreadCounts,
    roleOpenCounts,
    visibleSnapshots,
    pagedSnapshots,
    watchStationSnapshots,
    triageRecords,
    triageKindCounts,
    allTasks,
    visibleTasks,
    openTasksCount,
    taskStats,
    allPlots,
    visiblePlots,
    plotStats,
    operationalImpact,
    sealHistoryByStation,
    overviewSummary,
    reviewMetrics,
    currentSnapshot,
    currentStation,
    spatialFocusSnapshot,
    currentBay,
    currentConflictRecord,
    currentBayOwnerFbCount,
    currentBayCondition,
    currentBayActions,
    currentBayLogs,
    currentBayActiveRecord,
    currentSiteRecord,
    mobileRailRecords,
    currentFiveHourArrivals,
    currentDonutData,
    quickFixRecord,
    bayOverridesFor3D,

    // 动作
    handleLiveMobileEvent,
    loadPairInfo,
    syncNow,
    toggleNavPanel,
    toggleMobileRail,
    toggleMapFullscreen,
    selectNavModule,
    goOverview,
    openStation,
    switchStationInFullscreenMap,
    selectStationFromMap,
    selectBay,
    exitBayFocus,
    handle3DBaySelected,
    openRecordContext,
    focusBayByState,
    focusFirstErrorBay,
    toggleMapLayer,
    advanceChartHour,
    resetChartHour,
    closeAllModals,
    quickSetBayState,
    toggleStationFullSeal,
    requestQuickBayState,
    quickMarkFalseAlarm,
    quickReassignBay,
    applyQuickFixModal,
    returnNeedmore,
    revertStationCover,
    restoreStationHistoryCover,
    approveStationCover,
    openSurveyAssignModal,
    submitSurveyAssign,
    openDispatchConfirmModal,
    submitDispatchConfirm,
    openNotifyConfirmModal,
    submitNotifyConfirm,
    openStateControlModal,
    submitStateControl,
    openNeedmoreConfirmModal,
    submitNeedmoreConfirm,
    handleRecordAction,
    handleTriageStatusUpdate,
    handleTriagePushReroute,
    handleTriageDelete,
    openRecordInTriage,
    handleBayAction,
    handleDispatchGateRepair,
    jumpToTaskFromReceipt,
    handleTaskAction,
    adoptPlot,
    rejectPlot,
    locatePlotOnMap,
    copyShiftSummary,
    setOwnerGate,
    setFenceMaxOffset,
    toggleSseOfflineSim,
    toggleColdStartDemo,
    runSimulation,
    exportSnapshotJson,
    loadMoreList,
    resetFilters,
    performUndo,
    showToast,
    pauseToast,
    resumeToast,
    dispose,
  }
}
