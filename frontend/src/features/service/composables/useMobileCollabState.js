import { ref } from 'vue'
import { useStaffRoster } from './useStaffRoster.js'
export { useStaffRoster } from './useStaffRoster.js'
import {
  cancelCollabDispatch,
  fetchBayLocks,
  fetchCollabDispatch,
  fetchCollabSurveys,
  fetchErrorReports,
  pushCollabDispatch,
} from '../../auth/api/errorReportsApi.js'

export {
  computeSmartStationRecommendations,
  extractStationCoord,
  findRecommendedRerouteTarget,
  findStationInList,
  getStationLatestSurvey,
  getStationLockedBays,
  getStationOwnerLockedBays,
  hasValidRepairReport,
  matchStationToRecord,
  normalizeBayCode,
} from '../models/mobileCollabHelpers.js'

/**
 * PC 主工作区共享的双端实时协同态（统一消费 TopNavBar SSE 事件流，无重复建连）。
 */
function applyLiveItem(list, changes, item, remove = false) {
  const id = String(item.id)
  changes?.set(id, remove ? null : item)
  const index = list.value.findIndex(current => String(current.id) === id)
  if (remove && index < 0) return
  const next = list.value.slice()
  if (remove) {
    next.splice(index, 1)
  } else if (index >= 0) {
    next[index] = item
  } else {
    next.unshift(item)
  }
  list.value = next
}

function mergeCollabSnapshot(items, changes) {
  // 快照请求期间到达的事件比该快照更新，已关闭/删除的记录也不能被旧响应恢复。
  const seen = new Set()
  const snapshot = []
  for (const item of items) {
    const id = String(item.id)
    seen.add(id)
    const current = changes.has(id) ? changes.get(id) : item
    if (current) snapshot.push(current)
  }
  const added = []
  for (const [id, item] of changes) {
    if (item && !seen.has(id)) added.push(item)
  }
  return [...added.reverse(), ...snapshot]
}

function updateSnapshot(list, items, changes) {
  // 空列表没有增量时保留原引用，避免切回工作台就重算全区枪位。
  if (!list.value.length && !items.length && !changes.size) return
  list.value = mergeCollabSnapshot(items, changes)
}

function isBackendReportResolved(item) {
  if (!item) return false
  return item.status === 'resolved' || String(item.dispatch_stage || '').toUpperCase() === 'RESOLVED'
}

export function useMobileCollabState(openStaffReview) {
  const roster = useStaffRoster(openStaffReview)
  const openFaultReports = ref([])
  const resolvedFaultReports = ref([])
  const activeDispatch = ref(null)
  const dispatchHistory = ref([])
  const fieldSurveys = ref([])
  const bayLocks = ref([])
  const loading = ref(false)
  const lastSyncedAt = ref('')
  let currentRefresh = null

  async function refreshCollabState() {
    currentRefresh?.controller.abort()
    const controller = new AbortController()
    const { signal } = controller
    const changes = {
      controller,
      dispatches: new Map(),
      reports: new Map(),
      resolvedReports: new Map(),
      surveys: new Map(),
      locks: new Map(),
    }
    currentRefresh = changes
    loading.value = true
    try {
      const [reportsRes, dispatchRes, surveysRes, locksRes] = await Promise.all([
        fetchErrorReports({ limit: 100, offset: 0, signal }).catch(() => null),
        fetchCollabDispatch({ limit: 100, signal }).catch(() => null),
        fetchCollabSurveys({ limit: 100, offset: 0, signal }).catch(() => null),
        fetchBayLocks({ limit: 80, signal }).catch(() => null),
      ])
      if (currentRefresh !== changes) return
      if (Array.isArray(reportsRes?.items)) {
        const openReports = reportsRes.items.filter(item => !isBackendReportResolved(item))
        const closedReports = reportsRes.items.filter(item => isBackendReportResolved(item))
        updateSnapshot(openFaultReports, openReports, changes.reports)
        updateSnapshot(resolvedFaultReports, closedReports, changes.resolvedReports)
      }
      if (Array.isArray(dispatchRes?.history)) {
        const history = mergeCollabSnapshot(dispatchRes.history, changes.dispatches)
        const activeTargets = new Set()
        for (const item of history) {
          if (!item.active) continue
          if (activeTargets.has(item.target_device_id)) item.active = false
          activeTargets.add(item.target_device_id)
        }
        dispatchHistory.value = history
        activeDispatch.value = history.find(item => item.active) || null
      }
      if (Array.isArray(surveysRes?.items)) {
        updateSnapshot(fieldSurveys, surveysRes.items, changes.surveys)
      }
      if (Array.isArray(locksRes?.items)) {
        updateSnapshot(bayLocks, locksRes.items, changes.locks)
      }
      lastSyncedAt.value = new Date().toISOString()
    } finally {
      if (currentRefresh === changes) {
        currentRefresh = null
        loading.value = false
      }
    }
  }

  function clearCollabState() {
    roster.clear()
    currentRefresh?.controller.abort()
    currentRefresh = null
    loading.value = false
    openFaultReports.value = []
    resolvedFaultReports.value = []
    activeDispatch.value = null
    dispatchHistory.value = []
    fieldSurveys.value = []
    bayLocks.value = []
    lastSyncedAt.value = ''
  }

  function applyLiveCollabEvent(evt) {
    if (!evt || !evt.name) return
    const { name, payload } = evt
    if (name === 'staff.registered' || name === 'staff.updated') {
      roster.applyStaff(payload?.staff)
      return
    }
    if ((name === 'fault.created' || name === 'fault.updated') && payload?.report) {
      const report = payload.report
      const isResolved = isBackendReportResolved(report)
      applyLiveItem(openFaultReports, currentRefresh?.reports, report, isResolved)
      applyLiveItem(resolvedFaultReports, currentRefresh?.resolvedReports, report, !isResolved)
      return
    }
    if (name === 'fault.deleted' && payload?.id != null) {
      applyLiveItem(openFaultReports, currentRefresh?.reports, payload, true)
      applyLiveItem(resolvedFaultReports, currentRefresh?.resolvedReports, payload, true)
      return
    }
    if ((name === 'dispatch.pushed' || name === 'dispatch.acked' || name === 'dispatch.updated') && payload?.dispatch) {
      const incoming = payload.dispatch
      currentRefresh?.dispatches.set(String(incoming.id), incoming)
      if (incoming.active) {
        dispatchHistory.value = dispatchHistory.value.map(item => (
          item.active && item.target_device_id === incoming.target_device_id && item.id !== incoming.id
            ? { ...item, active: false } : item
        ))
      }
      const exists = dispatchHistory.value.some(it => it.id === payload.dispatch.id)
      dispatchHistory.value = exists
        ? dispatchHistory.value.map(it => (it.id === payload.dispatch.id ? payload.dispatch : it))
        : [payload.dispatch, ...dispatchHistory.value]
      activeDispatch.value = dispatchHistory.value.find(item => item.active) || null
      return
    }
    if ((name === 'survey.created' || name === 'survey.updated' || name === 'survey.dispatched'
      || name === 'survey.returned' || name === 'survey.replied') && payload?.survey) {
      applyLiveItem(fieldSurveys, currentRefresh?.surveys, payload.survey)
      return
    }
    if ((name === 'bay_lock.created' || name === 'bay_lock.updated') && payload?.bay_lock) {
      applyLiveItem(bayLocks, currentRefresh?.locks, payload.bay_lock)
      return
    }
    if (name === 'survey.deleted') {
      void refreshCollabState()
    }
  }

  async function quickPushDispatch(payload) {
    const res = await pushCollabDispatch(payload)
    if (res?.dispatch) {
      activeDispatch.value = res.dispatch
    }
    return res?.dispatch || null
  }

  async function quickCancelDispatch(taskId = null) {
    const res = await cancelCollabDispatch(taskId)
    if (res?.dispatch) {
      activeDispatch.value = res.dispatch
    }
    return res?.dispatch || null
  }

  return {
    roster,
    openFaultReports,
    resolvedFaultReports,
    activeDispatch,
    dispatchHistory,
    fieldSurveys,
    bayLocks,
    loading,
    lastSyncedAt,
    refreshCollabState,
    clearCollabState,
    applyLiveCollabEvent,
    quickPushDispatch,
    quickCancelDispatch,
  }
}
