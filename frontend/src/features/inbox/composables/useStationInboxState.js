import { computed, ref, watch } from 'vue'
import { choiceLabels } from '../models/arrivalDecision.js'
import { dispatchTarget } from '../models/dispatchTarget.js'
import entrancePhotoUrl from '../../../assets/station-entrance-guide.jpg'
import topdownPhotoUrl from '../../../assets/login-charging-topdown.jpg'
import {
  createBayLock,
  deleteErrorReport,
  fetchErrorReportPairInfo,
  patchErrorReport,
  pushCollabDispatch,
  reviewCollabSurvey,
  submitMobileErrorReport,
  updateBayLock,
} from '../../auth/api/errorReportsApi.js'
import {
  buildBayOverridesFor3D,
  buildCuratedInboxBaseline,
  buildDonutSegments,
  buildInboxPlots,
  buildInboxRecords,
  buildInboxStations,
  buildInboxTasks,
  buildShiftSummaryText,
  classifyInboxTriageBucket,
  collectInboxRecordsForCleanup,
  computeFiveHourArrivals,
  computeInboxStationSnapshot,
  DEFAULT_FENCE_MAX_OFFSET,
  DEMO_PLATES,
  filterAndSortInboxSnapshots,
  formatClockNow,
  formatPlusMinutes,
  getOwnerFeedbacksForBay,
  getUrgentNoChargeRecords,
  INBOX_BAY_ACTIONS,
  INBOX_BAY_LABEL,
  INBOX_FIELD_CHANNELS,
  INBOX_NAV_CHANNELS,
  INBOX_TASK_RANK,
  isActiveBackendErrorReport,
  OWNER_REPORT_GATE,
} from '../models/stationInboxModel.js'
import { buildServiceHourlySeries } from '../../service/models/serviceHourlyCurve.js'
import {
  buildOperationalImpactSnapshot,
} from '../models/operationalImpactStandard.js'
import {
  classifyThreeStageStatus,
  summarizeThreeStageCounts,
} from '../models/inboxWorkflowModel.js'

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
  roster = null,
  stations,
  dayType,
  timePeriod,
  activeHour,
  openFaultReports,
  resolvedFaultReports = ref([]),
  dispatchHistory,
  fieldSurveys,
  bayLocks,
  voronoiPayload = null,
  reliability,
  onCollabRefresh,
  onFocusStation,
  onSelect3DBay,
}) {
  // 1. 双侧导航与顶层视图态
  const navModule = ref('stations') // 'stations' | 'triage' | 'tasks' | 'plots' | 'review' | 'bridge'
  const navCollapsed = ref(true)
  const mobileRailCollapsed = ref(false)
  const activeView = ref('main') // 'main' | 'triage' | 'tasks' | 'plots' | 'review' | 'bridge'
  const gridMode = ref('split') // 'split'（异常优先列表+2D地图默认） | 'list' | 'cards' | 'map' | '3d'
  const detailMode = ref('bays') // 'bays' | 'map' | '3d'
  const scene3dScope = ref('station') // 'station' | 'city'
  const mapLayers = ref({ errors: true, plots: true, arcs: true, heat: true })
  const mapFullscreen = ref(false)
  const mapCalloutHidden = ref(false)
  const mapOverviewStationId = ref('')
  const mapPendingFlyTo = ref(null)

  // 2. 各模块筛选、排序、分页与右侧栏态（默认仅展示异常站点；角色筛选统一由右侧「移动端信息」驱动，避免多处重复）
  const activeChannel = ref('all')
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
  const triageKind = ref('all') // 'all' | 'repair' | 'survey' | 'aftersales' | 'resolved'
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
  const deletedRecordIds = ref({})
  const localRecords = ref([])
  const recordPatches = ref({})
  const bayOverridesByStation = ref({})
  const coverOverrides = ref({})
  const localTasks = ref([])
  const taskPatches = ref({})
  const localPlots = ref([])
  const plotPatches = ref({})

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
  let dispatchAbortController = null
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

  const recentBackendReports = computed(() => (openFaultReports.value || []).filter(
    (report, index) => index < 20 || report.bay_sealed === true || ['occupied', 'device_fault', 'offline'].includes(report.category),
  ))

  // 默认仅展示真实后端回传与手动触发的演练，不自动填充前端演示报错基线；
  // 手动开启演练时传入 existingCount: 0，确保无论当前后端已有多少工单都能立即生成完整的演练事件包。
  const curatedBaselineEnabled = ref(false)
  const curatedBaseline = computed(() => {
    if (coldStartDemo.value || !curatedBaselineEnabled.value) {
      return { records: [], coverOverrides: {}, plots: [] }
    }
    return buildCuratedInboxBaseline(inboxStations.value, {
      entrancePhoto: entrancePhotoUrl,
      topdownPhoto: topdownPhotoUrl,
      maxTotal: 12,
      existingCount: 0,
    })
  })

  // 模拟演练 3 步演示流程状态：0 未启动 | 1 已模拟报错封枪 | 2 已查看服务页联动 | 3 已回执解封闭环
  const demoStep = ref(0)
  const demoTarget = ref(null)

  const demoSimulationActive = computed(() => (
    demoStep.value > 0
    || curatedBaselineEnabled.value
    || localRecords.value.length > 0
    || localPlots.value.length > 0
    || Object.keys(bayOverridesByStation.value).length > 0
    || Object.keys(coverOverrides.value).length > 0
  ))

  const effectiveCoverOverrides = computed(() => ({
    ...curatedBaseline.value.coverOverrides,
    ...coverOverrides.value,
  }))

  const allRecords = computed(() => {
    if (coldStartDemo.value) {
      return buildInboxRecords({
        stations: inboxStations.value,
        errorReports: recentBackendReports.value.filter(report => report.bay_sealed),
      })
    }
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

  // 一次核算全表，避免每座站独立发起无供给的曲线计算。
  const serviceSeries = computed(() => buildServiceHourlySeries(dayType.value, {
    stations: stations.value, reliabilityById: reliability.longReliabilityFactors?.value?.factorsById,
  }))
  const allSnapshots = computed(() => inboxStations.value.map(st => computeInboxStationSnapshot(st, {
    serviceSeries: serviceSeries.value,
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
  const watchStationSnapshots = computed(() => filterAndSortInboxSnapshots(allSnapshots.value, {
    channel: showHealthyInRail.value ? 'all' : 'abnormal',
    role: mobileRailRole.value,
    sort: 'fault',
  }).slice(0, QUICK_LIST_LIMIT))

  // 模块二：回传处理单（仅接收情况修复、勘察回传、其他售后/纠错，以及已解决归档；未解决的实时故障/占位/锁桩统一放右侧栏）
  const resolvedInboxRecords = computed(() => {
    if (coldStartDemo.value) return []
    const closedBackend = buildInboxRecords({
      stations: inboxStations.value,
      errorReports: (resolvedFaultReports.value || []).slice(0, 50),
      recordPatches: recordPatches.value,
    }).map(rec => ({ ...rec, status: 'closed', unread: false }))
    return closedBackend.filter(rec => !deletedRecordIds.value[rec.id])
  })

  const triagePoolRecords = computed(() => {
    const merged = new Map()
    for (const r of allRecords.value) {
      if (deletedRecordIds.value[r.id]) continue
      if (classifyInboxTriageBucket(r) !== null) {
        merged.set(r.id, r)
      }
    }
    for (const r of resolvedInboxRecords.value) {
      if (!merged.has(r.id)) {
        merged.set(r.id, r)
      }
    }
    return Array.from(merged.values())
  })

  const triageRecords = computed(() => (
    triagePoolRecords.value
      .filter(r => triageRole.value === 'all' || r.role === triageRole.value)
      .filter(r => triageKind.value === 'all' || classifyInboxTriageBucket(r) === triageKind.value)
      .slice()
      .sort((a, b) => (
        (a.status === 'closed' ? 1 : 0) - (b.status === 'closed' ? 1 : 0)
        || (classifyInboxTriageBucket(a) === 'repair' ? 0 : 1) - (classifyInboxTriageBucket(b) === 'repair' ? 0 : 1)
        || (b.uploadIssue ? 1 : 0) - (a.uploadIssue ? 1 : 0)
        || String(b.recvAt || '').localeCompare(String(a.recvAt || ''))
      ))
  ))

  const triageKindCounts = computed(() => {
    const list = triagePoolRecords.value
    const counts = { all: list.length, open: 0, repair: 0, survey: 0, aftersales: 0, resolved: 0 }
    for (const r of list) {
      const bucket = classifyInboxTriageBucket(r)
      if (bucket && Object.prototype.hasOwnProperty.call(counts, bucket)) {
        counts[bucket] += 1
        if (bucket !== 'resolved') counts.open += 1
      }
    }
    return counts
  })

  // 模块三：协同工单
  const allTasks = computed(() => {
    const raw = buildInboxTasks({
      stations: inboxStations.value,
      dispatchHistory: dispatchHistory.value || [],
      fieldSurveys: fieldSurveys.value || [],
      localTasks: localTasks.value,
    })
    return raw.map(task => {
      const patch = taskPatches.value[task.key ?? task.id]
      return patch ? { ...task, ...patch } : task
    })
  })

  const visibleTasks = computed(() => (
    allTasks.value
      .filter(t => taskRoleFilter.value === 'all' || t.to === taskRoleFilter.value)
      .filter((t) => {
        if (taskStatusScope.value === 'all') return true
        if (taskStatusScope.value === 'open') return t.status !== '已完成'
        if (
          taskStatusScope.value === 'to_dispatch'
          || taskStatusScope.value === 'in_progress'
          || taskStatusScope.value === 'review_or_closed'
        ) {
          return classifyThreeStageStatus(t).stage === taskStatusScope.value
        }
        return t.status === taskStatusScope.value
      })
      .slice()
      .sort((a, b) => (INBOX_TASK_RANK[a.status] ?? 9) - (INBOX_TASK_RANK[b.status] ?? 9))
  ))

  const openTasksCount = computed(() => allTasks.value.filter(t => t.status !== '已完成').length)
  const taskStats = computed(() => {
    const threeStage = summarizeThreeStageCounts(allTasks.value)
    return {
      total: allTasks.value.length,
      open: openTasksCount.value,
      waitAssign: allTasks.value.filter(t => t.status === '待接单').length,
      waitAccept: allTasks.value.filter(t => t.status === '待验收').length,
      done: allTasks.value.filter(t => t.status === '已完成').length,
      toDispatch: threeStage.to_dispatch,
      inProgress: threeStage.in_progress,
      reviewOrClosed: threeStage.review_or_closed,
      byRoleOpen: {
        ops: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'ops').length,
        survey: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'survey').length,
        owner: allTasks.value.filter(t => t.status !== '已完成' && t.to === 'owner').length,
      },
    }
  })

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

  // 站网评分使用完整清单，展示层的空间去重不应删掉参与路网计算的站点。
  const operationalImpact = computed(() => {
    const scores = reliability.scores.value
    const snapshots = stations.value.map(st => snapshotsById.value[st.id] || computeInboxStationSnapshot(st, {
      serviceSeries: serviceSeries.value,
      dayType: dayType.value, activeHour: activeHour.value, records: allRecords.value,
    }))
    return buildOperationalImpactSnapshot({
      allSnapshots: snapshots,
      scores,
      historyStatus: reliability.status.value,
      voronoiPayload: voronoiPayload?.value,
    })
  })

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
    let unverifiedStations = 0
    let issueStations = 0
    let issueTotal = 0
    let totalIdle = 0
    let totalBays = 0
    for (const snap of allSnapshots.value) {
      if (snap.unverifiedFaults > 0) unverifiedStations += 1
      if (snap.uploadIssues > 0) issueStations += 1
      issueTotal += snap.uploadIssues
      totalIdle += snap.idle
      totalBays += snap.bays.length
    }
    return {
      totalStations: allSnapshots.value.length,
      faultStations: channelCounts.value.fault,
      alertStations: channelCounts.value.abnormal,
      unverifiedStations,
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
    const bayReps = snap.reps.filter(r => r.bayNo === b.no && r.status !== 'closed')
    if (b.st === 'fault') {
      const seals = bayReps.filter(r => r.raw?.backend?.bay_sealed)
      if (seals.length) {
        return seals.find(r => r.id === selectedRecId.value)
          || seals.find(r => r.actions.some(a => a.key === 'unseal'))
          || seals[0]
      }
      const repaired = bayReps.find(r => r.raw?.event === 'fault.repaired')
      if (repaired) return repaired
    }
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
    return activeView.value === 'main' && (mode === 'split' || mode === 'map' || mode === '3d')
  })

  const isAnyModalOpen = computed(() => (
    Boolean(quickFixRecord.value || lightboxData.value || confirmModal.value)
  ))

  // 实时同步至 3D 沙盘的逐枪状态覆写表
  const bayOverridesFor3D = computed(() => buildBayOverridesFor3D(snapshotsById.value))

  // 后端封枪一旦同步，撤掉临时覆盖，其他工作台完成验收后本页也能更新。
  watch(allRecords, records => {
    for (const record of records) {
      if (!record.raw?.backend?.bay_sealed) continue
      const patch = bayOverridesByStation.value[record.stationId]?.[record.bayNo]
      if (patch && !patch.stationHold) clearBayOverride(record.stationId, record.bayNo)
    }
  })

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
    dismissedRecordIds.value = snap.dismissedRecordIds || {}
    selectedStationId.value = snap.selectedStationId
    selectedBayNo.value = snap.selectedBayNo
    bayFocused.value = snap.bayFocused
    selectedRecId.value = snap.selectedRecId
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
      const verb = choiceLabels[d.chosen_option] || (d.driver_ack?.action === 'accepted' ? '已接受通知' : '已忽略通知')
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
      || triagePoolRecords.value.find(item => item.id === recId)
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
    showToast(curSlot ? `已切换至下一小时窗口（${curSlot.label}）` : '已切换至下一小时窗口')
  }

  function resetChartHour() {
    hourOffset.value = 0
  }

  function closeAllModals() {
    dispatchAbortController?.abort()
    dispatchAbortController = null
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
    if (!bay || bay.st === 'fault' || !INBOX_BAY_LABEL[newState]) return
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
    recordBayReceipt(stationId, bayNo, {
      tone: newState === 'fault' ? 'danger' : newState === 'idle' ? 'ok' : 'accent',
      title: `状态变更 · ${prevLabel} → ${label}`,
      detail: reason || '已确认变更并同步移动端、环形图与 2D/3D 沙盘',
    })
    showToast(`${bayNo} 枪 · ${label}`, newState !== 'fault')
  }

  // 一键全站封锁或恢复运营（便于验证单站停服对服务 10 分钟覆盖、供给能力的即时影响）
  function toggleStationFullSeal(stationId, { seal = true, reason = '' } = {}) {
    const snap = snapshotsById.value[stationId]
    if (!snap || !snap.bays.length) return
    saveUndoSnapshot(seal ? `全站封锁 · ${snap.station.name}` : `恢复运营 · ${snap.station.name}`)

    const nextStationOverrides = { ...(bayOverridesByStation.value[stationId] || {}) }
    // 临时停站只覆盖非故障枪，恢复时还原停站前的状态，保留故障工单。
    let changed = 0
    for (const bay of snap.bays) {
      const previous = nextStationOverrides[bay.no]
      if (seal) {
        if (bay.st === 'fault') continue
        nextStationOverrides[bay.no] = {
          st: 'fault', plate: '', soc: null, kw: 0, conflict: '',
          err: reason || '全站临时停服', note: '', at: formatClockNow(),
          stationHold: true, previous,
        }
      } else {
        if (!previous?.stationHold) continue
        if (previous.previous) nextStationOverrides[bay.no] = previous.previous
        else delete nextStationOverrides[bay.no]
      }
      changed++
    }
    if (!changed) return
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [stationId]: nextStationOverrides,
    }

    if (seal) {
      // 同步记录到当前聚焦枪回执
      const firstBayNo = selectedBayNo.value || snap.bays[0].no
      recordBayReceipt(stationId, firstBayNo, {
        tone: 'danger',
        title: `全站封锁停服 · ${snap.bays.length} 枪全封`,
        detail: reason || '已同步折减服务 10 分钟覆盖范围，潜在需求保持不变',
      })
      showToast(`已封锁「${snap.station.name}」全站 ${snap.bays.length} 枪 · 服务覆盖归零，潜在需求不变`, true)
    } else {
      const firstBayNo = selectedBayNo.value || snap.bays[0].no
      recordBayReceipt(stationId, firstBayNo, {
        tone: 'ok',
        title: `解除临时停服 · ${changed} 枪`,
        detail: reason || '恢复停站前状态',
      })
      showToast(`已解除「${snap.station.name}」临时停服`, true)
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
    let cleanup = collectInboxRecordsForCleanup({
      records: allRecords.value,
      explicitRecords: records,
      stationId,
      bayNo,
      stations: inboxStations.value,
      backendReports: openFaultReports.value || [],
    })

    // 单据核销由后端联动同类重复单，不能顺带释放预约或核销其他类型。
    const explicit = records[0]
    const singleReport = explicit?.sourceKind === 'backend_fault'
    if (singleReport) {
      cleanup = collectInboxRecordsForCleanup({ explicitRecords: [explicit] })
      releaseLocks = false
      if (sseSimOffline.value) {
        showToast('离线时无法同步工单')
        return { ok: false }
      }
    }
    if (isFaultBay(stationId, bayNo) && (!singleReport || explicit.raw?.backend?.bay_sealed)) {
      const current = allRecords.value.find(r => r.id === records[0]?.id && r.stationId === stationId
        && r.bayNo === bayNo && r.status !== 'closed')
      const accepted = current?.actions?.some(action => action.key === 'unseal')
      const hasBackend = cleanup.backendFaultIds.length > 0
      if (hasBackend && sseSimOffline.value) {
        showToast('离线时无法验收')
        return { ok: false }
      }
      if (!resolveFaultViaPatch || !accepted || (hasBackend && !current.backendId)) {
        showToast('封枪尚未验收')
        return { ok: false }
      }
      // 同枪多张封枪单逐单验收，不能借一张照片替其他工单结单。
      const otherSeals = cleanup.matchedRecords.some(r => r.id !== current.id && r.raw?.backend?.bay_sealed)
      if (otherSeals) {
        cleanup = collectInboxRecordsForCleanup({ explicitRecords: [current] })
        resolveTasks = false
      }
      if (hasBackend) cleanup.backendFaultIds = [String(current.backendId)]
    }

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
      const matchesTask = t => t.stationId === stationId && t.bay === bayNo
        && t.to !== 'survey' && t.status !== '已完成' && (!singleReport || t.source === explicit.id)
      const nextLocalTasks = localTasks.value.map(t => (
        matchesTask(t)
          ? { ...t, status: '已完成' }
          : t
      ))
      localTasks.value = nextLocalTasks
      const nextTaskPatches = { ...taskPatches.value }
      let patchedAnyTask = false
      for (const t of allTasks.value) {
        if (matchesTask(t)) {
          const key = t.key ?? t.id
          nextTaskPatches[key] = { ...nextTaskPatches[key], status: '已完成' }
          patchedAnyTask = true
        }
      }
      if (patchedAnyTask) {
        taskPatches.value = nextTaskPatches
      }
    }

    return { ...cleanup, ok: true, errors: [] }
  }

  function isFaultBay(stationId, bayNo) {
    return snapshotsById.value[stationId]?.bays.some(b => b.no === bayNo && b.st === 'fault')
  }

  async function requestQuickBayState(stationId, bayNo, targetState) {
    const snap = snapshotsById.value[stationId]
    const bay = snap?.bays.find(b => b.no === bayNo)
    if (!bay || bay.st === 'fault') return
    if (bay.st === targetState) {
      showToast(`${bay.no} 枪当前已是「${INBOX_BAY_LABEL[targetState]?.label || targetState}」状态`)
      return
    }
    if (bay.st === 'blocked' && targetState === 'idle') {
      const report = snap.reps.find(r => r.bayNo === bayNo && r.status !== 'closed' && r.raw?.backend?.category === 'occupied')
      if (report) return handleTriageStatusUpdate({ record: report, stage: 'RESOLVED', note: 'PC 核实已驶离' })
    }
    if (targetState === 'fault' || bay.st === 'charging') {
      openStateControlModal(snap.station, bay, {
        targetState,
        actionLabel: `改为${INBOX_BAY_LABEL[targetState]?.label || targetState}`,
      })
      return
    }
    if (targetState === 'idle') {
      const removed = await removeResolvedRecords({ stationId, bayNo })
      if (!removed.ok) return
    }
    quickSetBayState(stationId, bayNo, targetState, '快捷修正')
  }

  async function quickMarkFalseAlarm(recId) {
    const r = allRecords.value.find(item => item.id === recId)
    if (!r) return
    if (isFaultBay(r.stationId, r.bayNo)) return showToast('封枪尚未验收')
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
    if (isFaultBay(r.stationId, r.bayNo) || isFaultBay(r.stationId, newBayNo)) return showToast('封枪尚未验收')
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
    showToast(`已一键改绑至 ${newBayNo} 枪，原 ${oldBayNo || '原'} 枪已复原`, true)
  }

  function applyQuickFixModal({ recordId, stationId, bayNo, targetState, faultType, note }) {
    const r = allRecords.value.find(item => item.id === recordId)
    if (!r) return
    if (isFaultBay(r.stationId, r.bayNo) || isFaultBay(stationId, bayNo)) return showToast('封枪尚未验收')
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
      reportId: opts.reportId,
      who,
      due: formatPlusMinutes(dueMin),
      status: opts.status || (who !== '待指派' ? '已接单' : '待接单'),
    }
    localTasks.value = [task, ...localTasks.value]
    return task
  }

  async function executeRecordActionDirect(r, actionKey, reason = '') {
    if (!r) return false
    if (actionKey === 'revertCover') {
      revertStationCover(r.stationId)
      return true
    }
    if (actionKey === 'unseal' && (!reason || !isFaultBay(r.stationId, r.bayNo))) {
      showToast('枪位状态已变更')
      return false
    }
    if (actionKey === 'seal' && r.sourceKind === 'backend_fault') {
      try {
        await patchErrorReport(r.backendId, {
          bay_sealed: true, is_read: true, handle_note: reason || 'PC 回传台确认封枪',
          ...(r.raw.backend.dispatch_stage === 'OPEN' ? { dispatch_stage: 'ACKED' } : {}),
        })
        onCollabRefresh?.()
      } catch (err) {
        showToast(err?.message || '封枪失败')
        return false
      }
    }
    const meta = (r.actions || []).find(a => a.key === actionKey) || { label: actionKey }
    if (actionKey !== 'unseal' && actionKey !== 'seal') saveUndoSnapshot(`${meta.label} · ${r.id}`)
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
        faultHandleNote: actionKey === 'unseal' ? reason : '',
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
        const synced = allRecords.value.some(item => item.id === r.id && item.raw?.backend?.bay_sealed)
        if (!synced) setBayOverride(r.stationId, r.bayNo, { st: 'fault', conflict: '', err: reason || '已封枪', plate: '', soc: null, kw: 0, at: formatClockNow() })
      } else if (actionKey === 'unseal' && allRecords.value.some(item => item.stationId === r.stationId
        && item.bayNo === r.bayNo && item.raw?.backend?.bay_sealed)) {
        showToast('验收通过 · 仍有封枪工单')
        return true
      } else if (actionKey === 'unseal' || actionKey === 'release') {
        setBayOverride(r.stationId, r.bayNo, { st: 'idle', conflict: '', err: '', rec: '', note: actionKey === 'unseal' ? '已解封 · 到站建议已撤销' : '已释放锁桩', plate: '', soc: null, kw: 0, at: formatClockNow() })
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
    } else if (actionKey === 'seal') {
      if (r.sourceKind !== 'backend_fault') syncNote = '本地演练'
    } else if (r.sourceKind === 'backend_fault' && r.backendId != null) {
      try {
        await patchErrorReport(r.backendId, { dispatch_stage: 'ACKED', is_read: true, handle_note: meta.label })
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

    showToast(syncNote.startsWith('已执行并同步') ? `${meta.label} 已生效` : `${meta.label} · ${syncNote}`, actionKey !== 'unseal' && actionKey !== 'seal')
    return true
  }

  function findActiveStaff(staffId) {
    const cleanId = String(staffId || '').trim()
    if (!cleanId || !roster) return null
    const pool = roster.activeOpsStaff
    if (!Array.isArray(pool)) return null
    return pool.find(item => item.staff_id === cleanId) || null
  }

  function formatStaffDisplayName(staff) {
    return String(staff?.display_name || staff?.username || '').trim()
  }

  function openDispatchConfirmModal(station, bay, opts = {}) {
    if (!station || !bay) return
    confirmModal.value = {
      kind: 'dispatchConfirm',
      station,
      bay,
      role: 'ops',
      actionLabel: opts.actionLabel || '派发工单',
      taskTitle: opts.taskTitle || '现场处置',
      sourceId: opts.sourceId || bay.rec || '值班台直派',
      defaultSla: opts.defaultSla || 60,
      defaultPrio: opts.defaultPrio || '高',
      defaultNote: opts.defaultNote || '',
      linkedRec: opts.linkedRec || null,
    }
  }

  async function submitDispatchConfirm({ station, bay, role, taskTitle, sourceId, staffId, slaMin, prio, note, linkedRec }) {
    const modal = confirmModal.value
    if (!modal || modal.kind !== 'dispatchConfirm' || modal.sending) return
    if (role === 'survey') return showToast('请在 3D 新增选址中派发勘探')
    const staff = findActiveStaff(staffId)
    if (!staff) {
      confirmModal.value = { ...modal, error: '请选择已启用的运维人员，若列表已变更请刷新' }
      return
    }
    const whoName = formatStaffDisplayName(staff)
    const reports = allRecords.value.filter(r => r.sourceKind === 'backend_fault'
      && r.stationId === station.id && r.bayNo === bay.no && r.status !== 'closed'
      && ['device_fault', 'offline', 'occupied'].includes(r.raw?.backend?.category))
    const clear = /清场|占位/.test(taskTitle)
    const selectedReport = reports.find(r => r.id === sourceId)
      || reports.find(r => clear ? r.raw.backend.category === 'occupied' : r.raw.backend.bay_sealed)
      || reports.find(r => (r.raw.backend.category === 'occupied') === clear)
    const targetBackendReportId = linkedRec?.sourceKind === 'backend_fault'
      ? linkedRec.backendId
      : selectedReport?.backendId
    const controller = new AbortController()
    dispatchAbortController?.abort()
    dispatchAbortController = controller
    confirmModal.value = { ...modal, sending: true, error: '' }
    try {
      let remoteTaskId = ''
      let assignedWho = whoName
      if (targetBackendReportId) {
        const updated = await patchErrorReport(targetBackendReportId, {
          dispatch_stage: 'DISPATCHED',
          assignee_staff_id: staff.staff_id,
          is_read: true,
          handle_note: `PC 回传台派发「${taskTitle}」给 ${whoName}（${slaMin}m）${note ? ` · ${note}` : ''}`,
        }, { signal: controller.signal })
        remoteTaskId = updated?.ticket_code || ''
        assignedWho = updated?.operator_id || whoName
      } else {
        const created = await submitMobileErrorReport({
          station_id: String(station.id || ''),
          station_name: station.name,
          category: /占位|清场/.test(taskTitle) ? 'occupied' : 'device_fault',
          severity: prio === '高' ? 'high' : 'medium',
          description: `PC 派单「${taskTitle}」· 指派 ${whoName}${note ? ` · ${note}` : ''}`,
          reporter_name: `PC 值班台 → ${whoName}`,
          source: 'pc_dispatch',
          assignee_staff_id: staff.staff_id,
          lng: Number.isFinite(station.lng) ? station.lng : null,
          lat: Number.isFinite(station.lat) ? station.lat : null,
          bay_id: bay.bayCode || bay.no,
          fault_labels: [taskTitle],
        }, { signal: controller.signal })
        remoteTaskId = created?.ticket_code || ''
        assignedWho = created?.operator_id || whoName
      }
      if (controller.signal.aborted) return
      const t = dispatchLocalTask('ops', station.id, bay.no, taskTitle, sourceId === '值班台直派' ? '-' : sourceId, {
        who: assignedWho,
        reportId: remoteTaskId,
        dueMin: slaMin,
        status: '已接单',
      })
      if (linkedRec) {
        patchRecordLocal(linkedRec.id, { status: 'pending', unread: false })
      }
      onCollabRefresh?.()
      const receiptId = remoteTaskId || t.id
      recordBayReceipt(station.id, bay.no, {
        tone: 'accent',
        title: `已派发「${taskTitle}」· ${assignedWho}（已同步手机端）`,
        taskId: t.id,
        detail: `${remoteTaskId ? remoteTaskId + ' · ' : ''}优先级 ${prio} · 时限 ${t.due}（${slaMin}m）${note ? ` · ${note}` : ''}`,
      })
      confirmModal.value = null
      showToast(`已派发 ${receiptId} 并同步至手机端（${assignedWho} · 时限 ${t.due}）`)
    } catch (err) {
      if (controller.signal.aborted) return
      if (err?.status === 422) void roster?.refresh?.()
      const msg = err?.message || '派发失败，请确认人员状态后重试'
      if (confirmModal.value?.kind === 'dispatchConfirm') {
        confirmModal.value = { ...confirmModal.value, sending: false, error: msg }
      }
    } finally {
      if (dispatchAbortController === controller) {
        dispatchAbortController = null
      }
    }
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
      targetWho: opts.key === 'pushMoveOwner'
        ? '配对设备公共提醒（未识别占位车主）'
        : opts.targetWho || bay.plate || opts.linkedRec?.origin?.who || '关联车主',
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
    confirmModal.value = null
    showToast(`未执行「${actionLabel}」：${reason}`)
  }

  async function submitNotifyConfirm({ station, bay, actionKey, actionLabel, targetWho, channels, extraChoice, holdPlate, holdDur, guaranteeBayNo, message, linkedRec }) {
    if (['holdForOwner', 'extendLock', 'guarantee'].includes(actionKey)
      && (isFaultBay(station.id, bay.no) || isFaultBay(station.id, guaranteeBayNo))) {
      return showToast('该枪已封锁')
    }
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
      const voucherYuan = actionKey === 'pushCoupon' ? (Number.parseInt(extraChoice || '8', 10) || 8) : 0
      try {
        await pushCollabDispatch({
          from_station: station.name,
          to_station: station.name,
          bay_id: bay.bayCode || bay.no,
          load_pct: Math.max(10, Math.min(100, Math.round(snapshotsById.value[station.id]?.loadPct || 76))),
          wait_min: 0,
          save_min: 0,
          voucher_yuan: Math.max(0, Math.min(50, voucherYuan)),
          reason: message || `PC 值班台「${actionLabel}」· ${station.name} ${bay.no} 枪`,
          operator: 'PC 站点回传台',
          dispatch_kind: actionKey === 'pushCoupon' ? 'OFFPEAK' : 'RECOMMEND',
          spatial_snapshot: dispatchTarget(station),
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
    const modal = confirmModal.value
    if (modal?.kind !== 'stateControl' || modal.sending) return
    if (isFaultBay(station.id, bay.no) && linkedActKey !== 'unseal') {
      confirmModal.value = null
      return showToast('该枪已封锁')
    }
    if (linkedActKey === 'unseal' && (linkedRec?.stationId !== station.id || linkedRec?.bayNo !== bay.no)) return
    const fullReason = extraNote ? `${reason} · ${extraNote}` : reason
    modal.sending = true
    if (linkedRec && linkedActKey) {
      const applied = await executeRecordActionDirect(linkedRec, linkedActKey, fullReason)
      if (!applied) {
        modal.sending = false
        return
      }
      recordBayReceipt(station.id, bay.no, {
        tone: targetState === 'fault' ? 'danger' : 'ok',
        title: `${actionLabel} · ${linkedRec.id}`,
        detail: fullReason,
      })
    } else {
      if (targetState === 'idle') {
        const removed = await removeResolvedRecords({ stationId: station.id, bayNo: bay.no })
        if (!removed.ok) {
          modal.sending = false
          return
        }
      }
      if (targetState === 'fault') {
        const openBayReports = allRecords.value.filter(r => (
          r.sourceKind === 'backend_fault'
          && r.backendId
          && ['device_fault', 'offline'].includes(r.raw?.backend?.category)
          && r.stationId === station.id
          && r.bayNo === bay.no
          && r.status !== 'closed'
        ))
        try {
          if (!openBayReports.length && bay.st === 'blocked') {
            modal.sending = false
            return showToast('占位请派清场，不能封锁设备')
          }
          if (openBayReports.length) {
            await patchErrorReport(openBayReports[0].backendId, { bay_sealed: true, is_read: true, handle_note: fullReason })
          } else {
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
          }
        } catch (err) {
          modal.sending = false
          showToast(err?.message || '封枪失败')
          return
        }
      }
      quickSetBayState(station.id, bay.no, targetState, fullReason)
      if (targetState === 'fault') onCollabRefresh?.()
    }
    if (confirmModal.value !== modal) return
    confirmModal.value = null

    const shouldPickOps = Array.isArray(linkedFlags) && linkedFlags.includes('autoTask')
    if (shouldPickOps && !confirmModal.value && currentStation.value?.id === station.id && currentBay.value?.no === bay.no) {
      openDispatchConfirmModal(station, bay, {
        role: 'ops',
        actionLabel: '选择运维派修',
        taskTitle: `封枪现场检修 · ${reason}`,
        sourceId: bay.rec || '封枪联动',
        defaultSla: 60,
        defaultPrio: '高',
        defaultNote: `封枪联动检修：${fullReason}`,
      })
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
    if (['unseal', 'seal'].includes(actionKey) && (!meta || station?.id !== r.stationId || bay?.no !== r.bayNo)) return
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
    if (b.stationHold) return
    const action = (INBOX_BAY_ACTIONS[b.st] || []).find(a => a.key === actionKey)
    if (!action) return
    if (action.task) {
      openDispatchConfirmModal(st, b, {
        role: action.role,
        actionLabel: action.label,
        taskTitle: action.task,
        sourceId: currentBayActiveRecord.value?.id || b.rec || '值班台直派',
      })
      return
    }
    if (action.push) {
      openNotifyConfirmModal(st, b, { key: action.key, actionLabel: action.label })
      return
    }
    const mapKey = { stopCharge: 'idle', markFault: 'fault', releaseLock: 'idle', wake: 'idle' }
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
    if (!list.some(r => r.raw?.backend?.photo_urls?.length) && list.length < ownerGate.value) {
      showToast(`车主上报不足 ${ownerGate.value} 条，暂不可派发`)
      return
    }
    openDispatchConfirmModal(st, b, {
      role: 'ops',
      actionLabel: '派清场单',
      taskTitle: `车主上报 ${list.length} 条 · 占位清场`,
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
    if (!task || task.readonlyBackend) return
    triggerFlashConfirm(task.id)
    if (actionType === 'urge') {
      showToast(`已催办 ${task.id} · 移动端 30 秒内收到`)
      return
    }

    let nextPatch = null
    if (actionType === 'assign' || actionType === 'reassign') {
      if (task.to === 'survey') return showToast('请从 3D 新增选址发起勘探')
      const snap = task.stationId ? snapshotsById.value[task.stationId] : null
      const bay = snap?.bays.find(b => b.no === task.bay)
      if (snap?.station && bay) {
        openDispatchConfirmModal(snap.station, bay, {
          role: 'ops',
          actionLabel: actionType === 'reassign' ? '转派工单' : '指派工单',
          taskTitle: task.title || '现场处置',
          sourceId: task.reportId || (task.source && task.source !== '-' ? task.source : task.id),
        })
      } else {
        showToast('请在站点详情中选择已启用的外业人员进行指派')
      }
      return
    } else if (actionType === 'accept') {
      nextPatch = { status: '已完成' }
      showToast(`${task.id} 已验收闭环`)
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

  function simulateWrongUpload(stationId, { stayInOverview = false } = {}) {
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

    lastSyncAt.value = t
    showRecordArrival(id, 'medium')
    if (stayInOverview) {
      selectedRecId.value = id
      mapOverviewStationId.value = st.id
    } else {
      openStation(st.id, { mode: 'bays', focusBay: true, bayNo: chargingBay.no, recId: id })
    }
    showToast('已生成演练事件：疑似填错枪号，已同步至右侧处置面板')
  }

  function simulatePlotDrift({ stayInOverview = false } = {}) {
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

    lastSyncAt.value = t
    showRecordArrival(recId, 'medium')
    if (stayInOverview) {
      selectedRecId.value = recId
    } else {
      navModule.value = 'plots'
      activeView.value = 'plots'
      selectedStationId.value = ''
    }
    showToast(`已模拟勘察地块 ${plotNo} 围栏漂移回传`)
  }

  function simulateBayEvent(stationId, bayNo, kind, { stayInOverview = false } = {}) {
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

    if (picked.st === 'fault' && (resolvedKind !== 'repair' || picked.stationHold
      || snap.reps.some(r => r.bayNo === picked.no && r.sourceKind === 'backend_fault' && r.status !== 'closed'))) {
      return showToast('该枪已封锁')
    }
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
        actions: [{ key: 'unseal', label: '验收解封', note: '解封并撤分流' }],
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
    lastSyncAt.value = t
    showRecordArrival(id, 'medium')
    clearBayOverride(st.id, targetBayNo)
    if (stayInOverview) {
      selectedRecId.value = id
      mapOverviewStationId.value = st.id
    } else {
      openStation(st.id, { mode: 'bays', focusBay: true, bayNo: targetBayNo, recId: id })
    }

    if (resolvedKind === 'block') {
      const cnt = getOwnerFeedbacksForBay(allRecords.value, st.id, targetBayNo).length
      showToast(`已收到车主占位上报 · ${cnt}/${ownerGate.value}`)
    } else {
      showToast(`已收到移动端演练回传 · ${st.name} ${targetBayNo} 枪`)
    }
  }

  // 演练 3 步演示流程：① 模拟车主报错封枪 → ② 查看服务页能力与推荐联动变化 → ③ 模拟派单回执并恢复枪位
  function runDemoStep1FaultSeal({ stationId = '', bayNo = '', stayInOverview = true } = {}) {
    coldStartDemo.value = false
    const stId = resolveSimTargetStationId(stationId)
    const snap = stId ? snapshotsById.value[stId] : null
    if (!snap?.station) {
      showToast('当前尚未加载到真实站点数据')
      return null
    }
    const st = snap.station
    const candidateBay = (bayNo && snap.bays.find(b => b.no === bayNo))
      || snap.bays.find(b => b.st === 'idle' || b.st === 'charging')
      || snap.bays[0]
    const targetBayNo = candidateBay?.no || '01'
    const nowIso = new Date().toISOString()
    const t = formatClockNow()
    const id = `DEMO-${formatTodayMmDd()}-${String(simSeq).padStart(2, '0')}`
    simSeq += 1

    const recObj = {
      id,
      sourceKind: 'sim',
      isDemoStep: true,
      role: 'owner',
      status: 'unread',
      unread: true,
      prio: 'high',
      stationId: st.id,
      stationName: st.name,
      bayNo: targetBayNo,
      bayRaw: candidateBay?.bayCode || targetBayNo,
      title: `${st.name} ${targetBayNo} 枪车主报错封枪（演练）`,
      desc: '模拟车主上报枪头故障并触发封枪，同步联动服务页容量扣减与周边推荐。',
      recvAt: t,
      createdAt: nowIso,
      flags: ['演练模式', '故障封枪'],
      uploadIssue: null,
      origin: { device: '车主端 · 演练模式', who: '模拟车主', gps: '±5m · 站内' },
      compare: [{ k: '枪位状态', old: '可用', neu: '故障封枪', changed: true }],
      shots: [{ label: '修前现场（演练）', time: t, src: entrancePhotoUrl }],
      events: [{ t, name: 'fault.reported', note: '演练 ① 模拟车主报错封枪' }],
      actions: [
        { key: 'seal', label: '确认封枪', note: '已触发封枪演练' },
      ],
      raw: {
        event: 'fault.reported',
        data: { report_id: id, station_id: st.id, bay_id: targetBayNo, demo: true },
      },
    }

    localRecords.value = [recObj, ...localRecords.value.filter(r => !r.isDemoStep)]
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [st.id]: {
        ...(bayOverridesByStation.value[st.id] || {}),
        [targetBayNo]: {
          st: 'fault',
          plate: '',
          soc: null,
          kw: 0,
          rec: id,
          err: '演练封枪 · 枪头故障',
          note: '演练模式已封锁',
        },
      },
    }

    demoStep.value = 1
    demoTarget.value = {
      stationId: st.id,
      stationName: st.name,
      bayNo: targetBayNo,
      recordId: id,
    }
    selectedRecId.value = id
    mapOverviewStationId.value = st.id
    lastSyncAt.value = t
    showRecordArrival(id, 'medium')
    if (!stayInOverview) {
      openStation(st.id, { mode: 'bays', focusBay: true, bayNo: targetBayNo, recId: id })
    }
    showToast(`演练 ① 已完成：${st.name} ${targetBayNo} 枪模拟报错并封枪`)
    return demoTarget.value
  }

  function runDemoStep2InspectService() {
    if (demoStep.value < 1 || !demoTarget.value) {
      const created = runDemoStep1FaultSeal({ stayInOverview: true })
      if (!created) return null
    }
    demoStep.value = Math.max(demoStep.value, 2)
    const target = demoTarget.value
    const snap = target?.stationId ? snapshotsById.value[target.stationId] : null
    if (snap?.station) {
      onFocusStation?.(snap.station)
    }
    showToast(`演练 ②：已联动服务页查看「${target?.stationName || '目标站'}」容量与推荐变化`)
    return snap?.station || null
  }

  function runDemoStep3ReceiptRestore() {
    if (demoStep.value < 1 || !demoTarget.value) {
      showToast('请先执行第 ① 步：模拟车主报错封枪')
      return false
    }
    const { stationId, stationName, bayNo, recordId } = demoTarget.value
    const t = formatClockNow()
    const nowIso = new Date().toISOString()

    // 1. 生成运维修后回执并闭环模拟报错单
    localRecords.value = localRecords.value.map((rec) => {
      if (rec.id !== recordId) return rec
      return {
        ...rec,
        status: 'closed',
        unread: false,
        flags: ['演练模式', '已验收恢复'],
        desc: '演练 ③ 运维已提交修后回执，验收解封并恢复枪位可用。',
        shots: [
          ...(Array.isArray(rec.shots) ? rec.shots : []),
          { label: '修后验收（演练）', time: t, src: topdownPhotoUrl },
        ],
        events: [
          ...(Array.isArray(rec.events) ? rec.events : []),
          { t, name: 'fault.repaired', note: '演练 ③ 派单回执并验收解封' },
        ],
        actions: [],
      }
    })

    // 2. 同步写入一条已完成的演练回执工单（供工单表直观看到三段闭环）
    const taskId = `WO-DEMO-${String(taskSeq).padStart(2, '0')}`
    taskSeq += 1
    localTasks.value = [
      {
        id: taskId,
        key: taskId,
        to: 'ops',
        stationId,
        stationName,
        bay: bayNo,
        title: '演练派单回执 · 更换枪头并验收恢复',
        summary: '演练派单回执 · 恢复枪位',
        source: recordId,
        who: '李工（演练）',
        due: t,
        createdAt: nowIso,
        status: '已完成',
      },
      ...localTasks.value.filter(item => !String(item.id || '').startsWith('WO-DEMO-')),
    ]

    // 3. 恢复枪位至空闲可用
    clearBayOverride(stationId, bayNo)
    bayOverridesByStation.value = {
      ...bayOverridesByStation.value,
      [stationId]: {
        ...(bayOverridesByStation.value[stationId] || {}),
        [bayNo]: {
          st: 'idle',
          plate: '',
          soc: null,
          kw: 0,
          rec: '',
          err: '',
          note: '演练验收已恢复空闲',
        },
      },
    }

    demoStep.value = 3
    lastSyncAt.value = t
    showToast(`演练 ③ 已完成：${stationName} ${bayNo} 枪已回执解封并恢复可用`)
    return true
  }

  function activateDemoSimulation() {
    coldStartDemo.value = false
    curatedBaselineEnabled.value = true
    lastSyncAt.value = formatClockNow()
    if (inboxStations.value.length === 0) {
      showToast('正在同步真实站点数据，就绪后自动填充演练态势')
      return
    }
    const firstRec = curatedBaseline.value.records[0] || mobileRailRecords.value[0] || null
    if (firstRec) {
      selectedRecId.value = firstRec.id
      if (firstRec.stationId) mapOverviewStationId.value = firstRec.stationId
      showRecordArrival(firstRec.id, 'medium')
    }
    showToast(`已生成 ${curatedBaseline.value.records.length} 条演练事件，KPI、问题站、处置面板与回传表已联动`)
  }

  function clearDemoSimulation() {
    demoStep.value = 0
    demoTarget.value = null
    curatedBaselineEnabled.value = false
    localRecords.value = []
    localTasks.value = []
    localPlots.value = []
    bayOverridesByStation.value = {}
    coverOverrides.value = {}
    recordPatches.value = {}
    taskPatches.value = {}
    plotPatches.value = {}
    dismissedRecordIds.value = {}
    deletedRecordIds.value = {}
    lastSyncAt.value = formatClockNow()
    selectedRecId.value = mobileRailRecords.value[0]?.id || ''
    showToast('已退出演练模式并清空模拟数据，恢复全网真实态势')
  }

  watch(inboxStations, (list) => {
    if (!curatedBaselineEnabled.value || list.length === 0) return
    const curValid = selectedRecId.value && allRecords.value.some(r => r.id === selectedRecId.value && r.status !== 'closed')
    if (curValid) return
    const firstRec = curatedBaseline.value.records[0] || mobileRailRecords.value[0] || null
    if (firstRec) {
      selectedRecId.value = firstRec.id
      if (firstRec.stationId) mapOverviewStationId.value = firstRec.stationId
    }
  })

  function runSimulation(actKey, { stationId = '', bayNo = '', stayInOverview = false } = {}) {
    coldStartDemo.value = false
    if (actKey === 'pack') {
      activateDemoSimulation()
      return
    }
    if (actKey === 'clear') {
      clearDemoSimulation()
      return
    }
    if (actKey === 'plot-drift') {
      simulatePlotDrift({ stayInOverview })
      return
    }
    const stId = resolveSimTargetStationId(stationId)
    if (!stId) {
      showToast('当前尚未加载到真实站点数据')
      return
    }
    const pickBay = bayNo || (selectedStationId.value === stId ? selectedBayNo.value : '')
    if (actKey === 'wrong-bay') simulateWrongUpload(stId, { stayInOverview })
    else if (actKey === 'fault') simulateBayEvent(stId, pickBay, 'fault', { stayInOverview })
    else if (actKey === 'owner-block') simulateBayEvent(stId, pickBay, 'block', { stayInOverview })
    else if (actKey === 'repair') simulateBayEvent(stId, pickBay, 'repair', { stayInOverview })
    else if (actKey === 'lock') simulateBayEvent(stId, pickBay, 'lock', { stayInOverview })
    else if (actKey === 'here') simulateBayEvent(stId, pickBay, 'here', { stayInOverview })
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

    if (stage === 'DISPATCHED') {
      const snap = record.stationId ? snapshotsById.value[record.stationId] : null
      const bay = snap?.bays?.find(b => b.no === record.bayNo) || snap?.bays?.[0] || { no: record.bayNo || 'D01', bayCode: record.bayNo || 'D01' }
      const station = snap?.station || { id: record.stationId || '', name: record.stationName || '充电站' }
      openDispatchConfirmModal(station, bay, {
        role: 'ops',
        actionLabel: record.raw?.backend?.category === 'occupied' ? '派清场单' : '派单维修',
        taskTitle: record.title || '现场检修',
        sourceId: record.id,
        defaultNote: cleanNote,
        linkedRec: record,
      })
      return
    }

    if (stage === 'RESOLVED' && record.raw?.backend?.category === 'price_issue' && !cleanNote) {
      return showToast('请填写核账处理说明')
    }
    if (stage === 'RESOLVED' && record.raw?.backend?.bay_sealed && !isFaultBay(record.stationId, record.bayNo)) {
      return showToast('请核对枪位')
    }
    if (stage === 'RESOLVED' && record.raw?.backend?.bay_sealed) {
      if (!record.actions?.some(a => a.key === 'unseal')) return showToast('请等待运维提交完整修复报告单')
      const snap = snapshotsById.value[record.stationId]
      const bay = snap?.bays.find(b => b.no === record.bayNo)
      if (!bay) return showToast('请核对枪位')
      openStateControlModal(snap.station, bay, {
        targetState: 'idle', actionLabel: '验收解封', linkedRec: record, linkedActKey: 'unseal',
      })
      return
    }
    if (stage === 'RESOLVED') {
      // 先让后端标记已解决并触发同枪兄弟单联动，再清本地队列与恢复枪位；失败时界面保持原样
      const removed = await removeResolvedRecords({
        records: [record],
        stationId: record.stationId,
        bayNo: record.bayNo,
        resolveFaultViaPatch: true,
        faultHandleNote: cleanNote || 'PC 回传台已核实解决',
      })
      if (!removed.ok) return
      if (record.stationId && record.bayNo && record.raw?.backend?.category === 'occupied') {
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

  async function handleTriageDelete(record) {
    if (!record) return
    if (record.status !== 'closed' && isFaultBay(record.stationId, record.bayNo)) return showToast('封枪尚未验收')
    if (record.sourceKind === 'backend_fault' && record.backendId && !sseSimOffline.value) {
      try {
        await deleteErrorReport(record.backendId)
      } catch (err) {
        // 删除失败时不能只在界面隐藏，否则刷新后工单会重新出现
        showToast(`删除报错单 ${record.id} 失败：${err?.message || '请求失败'}`)
        return
      }
      dismissedRecordIds.value = { ...dismissedRecordIds.value, [record.id]: true }
      deletedRecordIds.value = { ...deletedRecordIds.value, [record.id]: true }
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
      deletedRecordIds.value = { ...deletedRecordIds.value, [record.id]: true }
      onCollabRefresh?.()
      showToast(`已释放并移除锁桩记录 ${record.id}`)
      return
    }
    dismissedRecordIds.value = { ...dismissedRecordIds.value, [record.id]: true }
    deletedRecordIds.value = { ...deletedRecordIds.value, [record.id]: true }
    showToast(
      record.sourceKind === 'backend_survey'
        ? `已从待办列表隐藏勘察记录 ${record.id}（后端档案保留）`
        : `已移除处理单 ${record.id}（离线快照，未删除后端工单）`,
    )
  }

  function openRecordInTriage(recId) {
    if (recId) {
      const inTriage = triagePoolRecords.value.some(item => item.id === recId)
      if (!inTriage) {
        openRecordContext(recId)
        return
      }
    }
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
    dispatchAbortController?.abort()
    dispatchAbortController = null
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
    curatedBaselineEnabled,
    demoSimulationActive,
    demoStep,
    demoTarget,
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
    clockHour,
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
    overviewSummary,
    reviewMetrics,
    currentSnapshot,
    currentStation,
    spatialFocusSnapshot,
    currentBay,
    currentConflictRecord,
    currentBayOwnerFbCount,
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
    toggleStationFullSeal,
    requestQuickBayState,
    quickMarkFalseAlarm,
    quickReassignBay,
    applyQuickFixModal,
    returnNeedmore,
    revertStationCover,
    restoreStationHistoryCover,
    approveStationCover,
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
    activateDemoSimulation,
    runDemoStep1FaultSeal,
    runDemoStep2InspectService,
    runDemoStep3ReceiptRestore,
    clearDemoSimulation,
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
