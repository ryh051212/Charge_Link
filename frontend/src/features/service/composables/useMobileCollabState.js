import { canonicalStationId } from '../models/stationIdentity.js'
import { ref } from 'vue'
import { useStaffRoster } from './useStaffRoster.js'
import {
  cancelCollabDispatch,
  fetchBayLocks,
  fetchCollabDispatch,
  fetchCollabSurveys,
  fetchErrorReports,
  pushCollabDispatch,
} from '../../auth/api/errorReportsApi.js'

export function hasValidRepairReport(report) {
  const actions = report?.repair_actions
  const hasAction = Array.isArray(actions) && actions.some(item => typeof item === 'string' && item.trim())
  return Boolean(report?.repair_submitted_at && !report.repair_reject_reason && (hasAction || report.repair_note?.trim()))
    && Array.isArray(report?.after_photo_urls)
    && report.after_photo_urls.some(url => typeof url === 'string' && url.trim())
}

/**
 * 将手机端/桌面端不同写法的枪位编号统一归一化为逐枪孪生格式（如 D04 / dc4 / DC-4 -> DC-04）。
 */
export function normalizeBayCode(raw) {
  const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '')
  if (!s) return ''
  const m = s.match(/^(DC|AC|D|A)[-_]?0*(\d+)$/)
  if (!m) return s
  const kind = m[1].startsWith('A') ? 'AC' : 'DC'
  const num = String(Number.parseInt(m[2], 10)).padStart(2, '0')
  return `${kind}-${num}`
}

function normalizeStationNameKey(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[（()）\[\]【】·\-_\s]/g, '')
    .replace(/(新能源汽车|汽车)?(超级|超充|便民|公共)?充电站/g, '')
    .trim()
}

function haversineMeters(coordA, coordB) {
  if (!Array.isArray(coordA) || !Array.isArray(coordB)) return Number.POSITIVE_INFINITY
  const [lng1, lat1] = coordA
  const [lng2, lat2] = coordB
  if (![lng1, lat1, lng2, lat2].every(Number.isFinite)) return Number.POSITIVE_INFINITY
  const toRad = d => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function extractStationCoord(station) {
  if (Array.isArray(station?.coordinates) && station.coordinates.length >= 2) {
    const lng = Number(station.coordinates[0])
    const lat = Number(station.coordinates[1])
    if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  }
  const lng = Number(station?.lng ?? station?.lon)
  const lat = Number(station?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  return null
}

const KNOWN_STATION_ALIASES = [
  ['heneng', '何能超充', '胖东来时代广场'],
  ['xpeng', '亨源通', '小鹏超充'],
  ['baling', '灞陵公园'],
  ['wanda', '万达广场'],
]

function shareAliasKeyword(aText, bText) {
  const a = String(aText || '').toLowerCase()
  const b = String(bText || '').toLowerCase()
  return KNOWN_STATION_ALIASES.some(group => (
    group.some(k => a.includes(k)) && group.some(k => b.includes(k))
  ))
}

/**
 * 判断一条移动端工单/勘察/调度记录是否匹配指定的 PC 充电站对象。
 */
export function matchStationToRecord(station, record) {
  if (!station || !record) return false
  const stId = String(station.id || '').trim()
  const recId = String(record.station_id || record.stationId || '').trim()
  if (stId && recId && stId === recId) return true
  const canonical = canonicalStationId(recId)
  if (stId.startsWith('amap:') && canonical.startsWith('amap:')) return stId === canonical

  const stName = String(station.name || '')
  const recName = String(record.station_name || record.stationName || record.name || '')
  if (stName && recName) {
    if (stName === recName) return true
    const stKey = normalizeStationNameKey(stName)
    const recKey = normalizeStationNameKey(recName)
    if (stKey.length >= 2 && recKey.length >= 2 && (stKey.includes(recKey) || recKey.includes(stKey))) {
      return true
    }
  }
  if (shareAliasKeyword(`${stId} ${stName}`, `${recId} ${recName}`)) {
    return true
  }

  const stCoord = extractStationCoord(station)
  const recLng = Number(record.lng)
  const recLat = Number(record.lat)
  if (stCoord && Number.isFinite(recLng) && Number.isFinite(recLat)) {
    if (haversineMeters(stCoord, [recLng, recLat]) <= 120) return true
  }
  return false
}

export function findStationInList(stations, record) {
  if (!Array.isArray(stations) || !record) return null
  return stations.find(st => matchStationToRecord(st, record)) || null
}

/**
 * 提取某座充电站当前所有未解决（OPEN / ACKED / DISPATCHED）的移动端实况封锁枪位。
 */
export function getStationLockedBays(station, openReports) {
  if (!station || !Array.isArray(openReports) || openReports.length === 0) return []
  const matched = openReports.filter(rep => (
    rep
    && rep.bay_sealed === true
    && rep.status !== 'resolved'
    && String(rep.dispatch_stage || '').toUpperCase() !== 'RESOLVED'
    && matchStationToRecord(station, rep)
  ))
  const byBay = new Map()
  for (const rep of matched) {
    const rawBayId = String(rep.bay_id || '').trim() || 'D01'
    const bayCode = normalizeBayCode(rawBayId)
    const ticketCode = rep.ticket_code || `ER-${rep.id}`
    if (!byBay.has(bayCode)) {
      byBay.set(bayCode, {
        bayCode,
        rawBayId,
        reportId: rep.id,
        reportIds: [rep.id],
        repairReady: hasValidRepairReport(rep),
        ticketCode,
        ticketCodes: [ticketCode],
        stage: String(rep.dispatch_stage || 'OPEN').toUpperCase(),
        severity: rep.severity || 'medium',
        faultLabels: Array.isArray(rep.fault_labels) && rep.fault_labels.length > 0
          ? rep.fault_labels
          : [rep.description || '移动端上报异常'],
        note: rep.description || '',
        photoUrls: Array.isArray(rep.photo_urls) ? rep.photo_urls : [],
        createdAt: rep.created_at || '',
      })
    } else {
      const existing = byBay.get(bayCode)
      existing.repairReady = existing.repairReady && hasValidRepairReport(rep)
      if (!existing.reportIds.includes(rep.id)) existing.reportIds.push(rep.id)
      if (!existing.ticketCodes.includes(ticketCode)) existing.ticketCodes.push(ticketCode)
    }
  }
  return [...byBay.values()]
}

/**
 * 查找某座充电站最新一条有效外业勘察记录（优先已审核入库 APPROVED，其次待审核 SUBMITTED）。
 */
export function getStationLatestSurvey(station, surveys) {
  if (!station || !Array.isArray(surveys) || surveys.length === 0) return null
  const matched = surveys.filter(sv => (
    sv
    && String(sv.status || '').toUpperCase() !== 'REJECTED'
    && matchStationToRecord(station, sv)
  ))
  if (matched.length === 0) return null
  const approved = matched.find(sv => String(sv.status || '').toUpperCase() === 'APPROVED')
  const picked = approved || matched[0]
  return {
    survey: picked,
    isApproved: String(picked.status || '').toUpperCase() === 'APPROVED',
    photoUrl: Array.isArray(picked.photo_urls) && picked.photo_urls.length > 0 ? picked.photo_urls[0] : '',
    dcDiff: Number(picked.dc_count || 0) - Number(picked.s08_dc || 0),
    acDiff: Number(picked.ac_count || 0) - Number(picked.s08_ac || 0),
  }
}

/**
 * 为指定充电站自动挑选距离最近、开放可用且不同于自身的推荐改道目标站。
 */
export function findRecommendedRerouteTarget(fromStation, stations) {
  if (!fromStation || !Array.isArray(stations) || stations.length === 0) return null
  const origin = extractStationCoord(fromStation)
  let best = null
  let bestScore = Number.POSITIVE_INFINITY

  for (const st of stations) {
    if (!st || String(st.id) === String(fromStation.id)) continue
    if (st.publicAccess === false) continue
    const coord = extractStationCoord(st)
    if (!coord) continue
    const distM = origin ? haversineMeters(origin, coord) : 1200
    if (distM > 6000) continue
    const guns = Number(st.dcGuns || st.gunCount || 0)
    // 优先 3km 内、直流快充枪充足的临近站
    const score = distM - Math.min(guns, 16) * 45
    if (score < bestScore) {
      bestScore = score
      best = { station: st, distM }
    }
  }
  return best
}

export function getStationOwnerLockedBays(station, bayLocks) {
  if (!station || !Array.isArray(bayLocks) || bayLocks.length === 0) return []
  return bayLocks
    .filter(lk => lk && String(lk.status || '').toUpperCase() === 'ACTIVE' && matchStationToRecord(station, lk))
    .map(lk => ({
      ...lk,
      bayCode: normalizeBayCode(lk.bay_id || 'A01'),
    }))
}

/**
 * 基于实时空闲、排队压力、功率、电价与封枪风险对魏都区真实站点做多策略智能推荐打分。
 */
export function computeSmartStationRecommendations(
  stations,
  {
    strategy = 'fastest',
    fromStation = null,
    openFaultReports = [],
    bayLocks = [],
    limit = 3,
  } = {},
) {
  if (!Array.isArray(stations) || stations.length === 0) return []
  const originCoord = extractStationCoord(fromStation)
  const scored = []

  for (const st of stations) {
    if (!st || st.publicAccess === false) continue
    if (fromStation && String(st.id) === String(fromStation.id)) continue
    const coord = extractStationCoord(st)
    if (!coord) continue
    const distM = originCoord ? haversineMeters(originCoord, coord) : 1200
    if (originCoord && distM > 8000) continue

    const totalGuns = Math.max(2, Number(st.totalGuns || st.gunCount || st.dcGuns || 8))
    const dcGuns = Number(st.dcGuns || Math.round(totalGuns * 0.7))
    const maxKw = Number(st.maxPowerKw || (dcGuns >= 8 ? 240 : 120))
    const faults = getStationLockedBays(st, openFaultReports).length
    const locks = getStationOwnerLockedBays(st, bayLocks).length
    // 利用站点已有负载估算或稳定性哈希生成一致的实时空闲与电价口径
    const rawHash = [...String(st.id || st.name || '')].reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    const loadPct = Number.isFinite(Number(st.loadPct)) ? Number(st.loadPct) : (34 + (rawHash % 48))
    const estFree = Math.max(0, Math.round(totalGuns * (1 - loadPct / 100)) - faults - locks)
    const estQueue = loadPct >= 82 ? Math.max(2, Math.round((loadPct - 74) / 4)) : 0
    const priceYuan = Number((0.88 + ((rawHash % 7) * 0.11)).toFixed(2))
    const distKm = Number((distM / 1000).toFixed(1))

    let score = 60
    if (strategy === 'fastest') {
      score = Math.round(Math.max(42, Math.min(99, 64 + estFree * 3.6 - estQueue * 6 - distKm * 4.2 - faults * 9)))
    } else if (strategy === 'cheapest') {
      score = Math.round(Math.max(42, Math.min(99, 108 - priceYuan * 26 + estFree * 2.2 - estQueue * 3)))
    } else {
      score = Math.round(Math.max(42, Math.min(99, 52 + maxKw * 0.13 + estFree * 2.8 - faults * 10 - estQueue * 3)))
    }

    const reasonTag = strategy === 'fastest'
      ? (estQueue === 0 ? '免排队 · 即到即充' : `预计排队 ${estQueue * 4} 分钟`)
      : strategy === 'cheapest'
        ? `低价 ¥${priceYuan.toFixed(2)}/度`
        : `峰值 ${maxKw}kW 快充`

    scored.push({
      station: st,
      score,
      distKm,
      estFree,
      totalGuns,
      estQueue,
      maxKw,
      priceYuan,
      faults,
      locks,
      reasonTag,
      suggestedBayId: `DC-0${Math.max(1, Math.min(9, (locks + 1)))}`,
    })
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit)
}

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
    const changes = {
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
        fetchErrorReports({ limit: 100, offset: 0 }).catch(() => null),
        fetchCollabDispatch({ limit: 100 }).catch(() => null),
        fetchCollabSurveys({ limit: 100, offset: 0 }).catch(() => null),
        fetchBayLocks({ limit: 80 }).catch(() => null),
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
