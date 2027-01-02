// 运维协同台精简与闭环纯数据模型（无 DOM / Vue 副作用）：
// 1. 统一三段式工单/回传状态归类（待派单 → 处理中 → 待核验 / 已闭环）；
// 2. 严格守住 null ≠ 0 的超时未处理计算（缺失或非法时间戳安全跳过，绝不编造时间）；
// 3. 异常优先站点排序与状态色标（封枪 / 故障 / 高频报错自动置顶）；
// 4. 运维 → 选址「改造 / 扩容复核名单」纯状态流转与本地存储解析；
// 5. 模拟演练 3 步演示流程元数据与状态解析。

import { hasValidRepairReport } from '../../service/models/mobileCollabHelpers.js'

export const THREE_STAGE_DEFS = [
  { key: 'to_dispatch', label: '待派单', tone: 'danger', dot: 'danger' },
  { key: 'in_progress', label: '处理中', tone: 'sky', dot: 'sky' },
  { key: 'review_or_closed', label: '待核验 / 已闭环', tone: 'ok', dot: 'ok' },
]

export const OVERDUE_THRESHOLDS_MIN = {
  high: 20,
  normal: 60,
}

export const RETROFIT_REVIEW_STORAGE_KEY = 'chargelink.ops.retrofitReviewList.v1'

export const DEMO_GUIDED_STEPS = [
  {
    step: 1,
    key: 'fault_seal',
    shortLabel: '模拟报错封枪',
    title: '① 模拟车主报错封枪',
    actionLabel: '触发封枪',
    desc: '在真实站点触发模拟报错并封锁 1 把枪，立即联动列表置顶、2D 地图与 KPI。',
  },
  {
    step: 2,
    key: 'inspect_service',
    shortLabel: '查看服务页联动',
    title: '② 查看服务页能力与推荐联动变化',
    actionLabel: '前往服务页',
    desc: '切到服务分析页聚焦该站，查看有效容量扣减、覆盖变化与周边推荐分流。',
  },
  {
    step: 3,
    key: 'receipt_restore',
    shortLabel: '派单回执并恢复',
    title: '③ 模拟派单回执并恢复枪位',
    actionLabel: '回执并恢复',
    desc: '模拟运维提交修后回执、验收解封枪位并闭环工单，全网恢复常态。',
  },
]

/**
 * 将移动端回传记录或协同工单归一化到「待派单 → 处理中 → 待核验 / 已闭环」三段式状态。
 * 返回 { stage, label, subStage, subLabel, tone, dot }。
 */
export function classifyThreeStageStatus(item) {
  if (!item || typeof item !== 'object') {
    return {
      stage: 'to_dispatch',
      label: '待派单',
      subStage: 'to_dispatch',
      subLabel: '待派单',
      tone: 'danger',
      dot: 'danger',
    }
  }

  // 1. 协同工单形态（中文状态：待接单 / 已接单 / 待验收 / 已完成）
  const rawTaskStatus = String(item.status || '').trim()
  if (rawTaskStatus === '已完成') {
    return {
      stage: 'review_or_closed',
      label: '待核验 / 已闭环',
      subStage: 'closed',
      subLabel: '已闭环',
      tone: 'ok',
      dot: 'ok',
    }
  }
  if (rawTaskStatus === '待验收') {
    return {
      stage: 'review_or_closed',
      label: '待核验 / 已闭环',
      subStage: 'awaiting_verify',
      subLabel: '待核验',
      tone: 'violet',
      dot: 'violet',
    }
  }
  if (rawTaskStatus === '已接单' || rawTaskStatus === '处理中') {
    return {
      stage: 'in_progress',
      label: '处理中',
      subStage: 'in_progress',
      subLabel: '处理中',
      tone: 'sky',
      dot: 'sky',
    }
  }
  if (rawTaskStatus === '待接单') {
    return {
      stage: 'to_dispatch',
      label: '待派单',
      subStage: 'to_dispatch',
      subLabel: '待派单',
      tone: 'danger',
      dot: 'danger',
    }
  }

  // 2. 回传记录形态（status + backend.dispatch_stage + repair report）
  const backend = item.raw?.backend || null
  const dispatchStage = String(backend?.dispatch_stage || '').toUpperCase()
  const isClosed = rawTaskStatus === 'closed' || dispatchStage === 'RESOLVED' || backend?.status === 'resolved'
  if (isClosed) {
    return {
      stage: 'review_or_closed',
      label: '待核验 / 已闭环',
      subStage: 'closed',
      subLabel: '已闭环',
      tone: 'ok',
      dot: 'ok',
    }
  }

  const awaitingVerify = Boolean(
    hasValidRepairReport(backend)
    || backend?.repair_submitted_at
    || item.raw?.event === 'fault.repaired'
    || (Array.isArray(item.flags) && item.flags.includes('待验收'))
    || (Array.isArray(item.actions) && item.actions.some(act => act?.key === 'unseal')),
  )
  if (awaitingVerify) {
    return {
      stage: 'review_or_closed',
      label: '待核验 / 已闭环',
      subStage: 'awaiting_verify',
      subLabel: '待核验',
      tone: 'violet',
      dot: 'violet',
    }
  }

  if (rawTaskStatus === 'awaiting' || dispatchStage === 'DISPATCHED') {
    return {
      stage: 'in_progress',
      label: '处理中',
      subStage: 'in_progress',
      subLabel: '处理中',
      tone: 'sky',
      dot: 'sky',
    }
  }

  // unread / pending / needmore / OPEN / ACKED 均归入「待派单」
  return {
    stage: 'to_dispatch',
    label: '待派单',
    subStage: rawTaskStatus === 'needmore' ? 'needmore' : 'to_dispatch',
    subLabel: rawTaskStatus === 'needmore' ? '待补件/派单' : '待派单',
    tone: 'danger',
    dot: 'danger',
  }
}

/**
 * 统计一组记录或工单在三段式状态下的分布数量。
 */
export function summarizeThreeStageCounts(items = []) {
  const counts = {
    all: 0,
    to_dispatch: 0,
    in_progress: 0,
    review_or_closed: 0,
    awaiting_verify: 0,
    closed: 0,
  }
  for (const item of items || []) {
    if (!item) continue
    counts.all += 1
    const meta = classifyThreeStageStatus(item)
    counts[meta.stage] += 1
    if (meta.subStage === 'awaiting_verify') counts.awaiting_verify += 1
    if (meta.subStage === 'closed') counts.closed += 1
  }
  return counts
}

/**
 * 解析记录或工单的明确时间戳（毫秒）；缺失或非法时严格返回 null，绝不编造时间。
 */
export function resolveExplicitTimestampMs(item) {
  if (!item || typeof item !== 'object') return null
  const candidates = [
    item.raw?.backend?.created_at,
    item.createdAt,
    item.created_at,
    item.dispatchedAt,
    item.raw?.backend?.updated_at,
    item.updatedAt,
    item.updated_at,
  ]
  for (const raw of candidates) {
    if (raw === null || raw === undefined || raw === '') continue
    if (typeof raw === 'number') {
      if (Number.isFinite(raw) && raw > 0) return raw
      continue
    }
    const text = String(raw).trim()
    if (!text) continue
    // 仅接受包含完整日期的时间戳（ISO 或标准日期串），拒绝纯 HH:MM 模糊时钟
    if (!/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(text)) continue
    const parsed = Date.parse(text)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function isHighPriorityItem(item) {
  const sev = String(item?.prio ?? item?.severity ?? item?.raw?.backend?.severity ?? '').toLowerCase()
  if (sev === 'high' || sev === 'urgent') return true
  if (item?.raw?.backend?.bay_sealed === true) return true
  if (item?.raw?.event === 'fault.reported') return true
  if (item?.uploadIssue) return true
  return false
}

function formatOverdueDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes < 1) return '刚刚超时'
  if (minutes < 60) return `超时 ${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return mins > 0 ? `超时 ${hours} 小时 ${mins} 分` : `超时 ${hours} 小时`
}

/**
 * 计算工单/回传的超时未处理状态：
 * - 缺时间戳：保留 null 并安全跳过（isOverdue: false, elapsedMinutes: null）；
 * - 已闭环：不计超时；
 * - 高危/封枪阈值为 20 分钟，常规阈值为 60 分钟。
 */
export function computeOverdueState(item, { nowMs = Date.now(), thresholds = OVERDUE_THRESHOLDS_MIN } = {}) {
  const empty = {
    hasTimestamp: false,
    timestampMs: null,
    elapsedMinutes: null,
    thresholdMinutes: null,
    isOverdue: false,
    overdueMinutes: null,
    tone: 'none',
    label: '',
  }
  if (!item || typeof item !== 'object') return empty

  const stageMeta = classifyThreeStageStatus(item)
  if (stageMeta.subStage === 'closed') return empty

  const ts = resolveExplicitTimestampMs(item)
  if (ts === null || !Number.isFinite(nowMs)) return empty

  const elapsedMinutes = Math.max(0, Math.floor((nowMs - ts) / 60_000))
  const high = isHighPriorityItem(item)
  const thresholdMinutes = high
    ? Number(thresholds?.high ?? OVERDUE_THRESHOLDS_MIN.high)
    : Number(thresholds?.normal ?? OVERDUE_THRESHOLDS_MIN.normal)

  if (!Number.isFinite(thresholdMinutes) || thresholdMinutes <= 0) return empty

  const isOverdue = elapsedMinutes >= thresholdMinutes
  const overdueMinutes = isOverdue ? elapsedMinutes - thresholdMinutes : 0

  return {
    hasTimestamp: true,
    timestampMs: ts,
    elapsedMinutes,
    thresholdMinutes,
    isOverdue,
    overdueMinutes: isOverdue ? overdueMinutes : null,
    tone: isOverdue ? (high ? 'danger' : 'warn') : 'ok',
    label: isOverdue ? `超时未处理 · ${formatOverdueDuration(overdueMinutes)}` : '',
  }
}

/**
 * 计算单站异常优先级分数与主色标（用于总览「异常优先列表」自动置顶）。
 * 排序优先级：全站封停 > 故障封枪 > 高频未闭环报错（>=2） > 单条待核/纠错/占位 > 高峰排队 > 正常站。
 */
export function computeStationExceptionPriority(snap) {
  if (!snap || typeof snap !== 'object') {
    return {
      isAbnormal: false,
      tier: 0,
      score: 0,
      openReportCount: 0,
      isHighFreqReport: false,
      badgeText: '正常',
      badgeTone: 'ok',
    }
  }

  const reps = Array.isArray(snap.reps) ? snap.reps : []
  const openReportCount = reps.filter(r => r && r.status !== 'closed').length
  const totalReportCount = reps.length
  const fault = Number(snap.fault) || 0
  const unverifiedFaults = Number(snap.unverifiedFaults) || 0
  const uploadIssues = Number(snap.uploadIssues) || 0
  const blocked = Number(snap.blocked) || 0
  const queue = Number(snap.queue) || 0
  const fullSealed = Boolean(snap.fullStationSealed)
  const isHighFreqReport = openReportCount >= 2 || totalReportCount >= 3

  const isAbnormal = fullSealed
    || fault > 0
    || unverifiedFaults > 0
    || uploadIssues > 0
    || blocked > 0
    || openReportCount > 0
    || queue > 0

  let tier = 0
  let badgeText = snap.stationClosed ? '暂停' : `空闲 ${snap.idle ?? 0}`
  let badgeTone = snap.stationClosed ? 'muted' : 'ok'

  if (fullSealed) {
    tier = 6
    badgeText = '全站封停'
    badgeTone = 'danger'
  } else if (fault > 0) {
    tier = 5
    badgeText = `${fault} 枪封停/故障`
    badgeTone = 'danger'
  } else if (isHighFreqReport) {
    tier = 4
    badgeText = `高频报错 · ${openReportCount || totalReportCount} 条`
    badgeTone = 'danger'
  } else if (unverifiedFaults > 0 || uploadIssues > 0) {
    tier = 3
    badgeText = unverifiedFaults > 0 ? `${unverifiedFaults} 待核实` : `${uploadIssues} 待纠错`
    badgeTone = 'warn'
  } else if (blocked > 0 || openReportCount > 0) {
    tier = 2
    badgeText = blocked > 0 ? `${blocked} 枪占位` : `${openReportCount} 待处理`
    badgeTone = 'warn'
  } else if (queue > 0) {
    tier = 1
    badgeText = `排队 ${queue} 车`
    badgeTone = 'warn'
  }

  const score = tier * 1000
    + fault * 60
    + openReportCount * 35
    + uploadIssues * 25
    + unverifiedFaults * 20
    + blocked * 15
    + totalReportCount * 5
    + queue

  return {
    isAbnormal,
    tier,
    score,
    openReportCount,
    isHighFreqReport,
    badgeText,
    badgeTone,
  }
}

/**
 * 判断站点是否值得在界面上突出提示「建议加入改造 / 扩容复核」。
 */
export function shouldRecommendRetrofitReview({
  faultCount = 0,
  sealedGuns = 0,
  openReportCount = 0,
  totalReportCount = 0,
  reliabilityEquipment = null,
  reliabilityLongFactor = null,
} = {}) {
  const reasons = []
  const sealed = Math.max(Number(faultCount) || 0, Number(sealedGuns) || 0)
  if (sealed > 0) reasons.push(`存在封枪/故障（${sealed} 枪）`)
  if ((Number(openReportCount) || 0) >= 2 || (Number(totalReportCount) || 0) >= 3) {
    reasons.push(`高频报错（${Math.max(Number(openReportCount) || 0, Number(totalReportCount) || 0)} 条）`)
  }
  if (typeof reliabilityEquipment === 'number' && Number.isFinite(reliabilityEquipment) && reliabilityEquipment < 80) {
    reasons.push(`设备可靠度偏低（${reliabilityEquipment.toFixed(1)}）`)
  }
  if (typeof reliabilityLongFactor === 'number' && Number.isFinite(reliabilityLongFactor) && reliabilityLongFactor < 1) {
    reasons.push(`已触发长期折减（${reliabilityLongFactor.toFixed(2)}）`)
  }
  return {
    recommended: reasons.length > 0,
    reasons,
    summary: reasons.join(' · ') || '可按需列入老站改造或周边扩容复核',
  }
}

/**
 * 解析本地持久化的改造/扩容复核名单（非法 JSON 或脏项自动忽略）。
 */
export function parseRetrofitReviewList(rawText) {
  if (!rawText) return []
  try {
    const parsed = typeof rawText === 'string' ? JSON.parse(rawText) : rawText
    if (!Array.isArray(parsed)) return []
    const seen = new Set()
    const list = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const stationId = String(item.stationId || '').trim()
      if (!stationId || seen.has(stationId)) continue
      seen.add(stationId)
      const coords = Array.isArray(item.coordinates)
        && item.coordinates.length >= 2
        && Number.isFinite(Number(item.coordinates[0]))
        && Number.isFinite(Number(item.coordinates[1]))
        ? [Number(item.coordinates[0]), Number(item.coordinates[1])]
        : null
      list.push({
        stationId,
        stationName: String(item.stationName || stationId).trim(),
        coordinates: coords,
        reason: String(item.reason || '运维标记改造 / 扩容复核').trim(),
        addedAt: typeof item.addedAt === 'string' && item.addedAt ? item.addedAt : null,
        reliabilityEquipment: typeof item.reliabilityEquipment === 'number' && Number.isFinite(item.reliabilityEquipment)
          ? item.reliabilityEquipment
          : null,
        faultCount: typeof item.faultCount === 'number' && Number.isFinite(item.faultCount)
          ? item.faultCount
          : null,
        reportCount: typeof item.reportCount === 'number' && Number.isFinite(item.reportCount)
          ? item.reportCount
          : null,
      })
    }
    return list
  } catch {
    return []
  }
}

/**
 * 纯函数：切换某站是否在「改造 / 扩容复核名单」中。
 */
export function toggleRetrofitReviewItem(list = [], entry = null, { nowIso = null } = {}) {
  const safeList = Array.isArray(list) ? list : []
  const stationId = String(entry?.stationId || '').trim()
  if (!stationId) {
    return { added: false, list: safeList }
  }
  if (safeList.some(item => item.stationId === stationId)) {
    return {
      added: false,
      list: safeList.filter(item => item.stationId !== stationId),
    }
  }
  const coords = Array.isArray(entry.coordinates)
    && entry.coordinates.length >= 2
    && Number.isFinite(Number(entry.coordinates[0]))
    && Number.isFinite(Number(entry.coordinates[1]))
    ? [Number(entry.coordinates[0]), Number(entry.coordinates[1])]
    : null
  const nextItem = {
    stationId,
    stationName: String(entry.stationName || stationId).trim(),
    coordinates: coords,
    reason: String(entry.reason || '运维标记改造 / 扩容复核').trim(),
    addedAt: nowIso || new Date().toISOString(),
    reliabilityEquipment: typeof entry.reliabilityEquipment === 'number' && Number.isFinite(entry.reliabilityEquipment)
      ? entry.reliabilityEquipment
      : null,
    faultCount: typeof entry.faultCount === 'number' && Number.isFinite(entry.faultCount)
      ? entry.faultCount
      : null,
    reportCount: typeof entry.reportCount === 'number' && Number.isFinite(entry.reportCount)
      ? entry.reportCount
      : null,
  }
  return {
    added: true,
    list: [nextItem, ...safeList],
  }
}

/**
 * 纯函数：从复核名单移除指定站点。
 */
export function removeRetrofitReviewItem(list = [], stationId = '') {
  const sid = String(stationId || '').trim()
  if (!sid || !Array.isArray(list)) return Array.isArray(list) ? list : []
  return list.filter(item => item.stationId !== sid)
}

/**
 * 构建运维 → 新增选址跳转载荷（与 useSiteWorkspace.handleJumpToSitingWithParams 契约一致）。
 */
export function buildOpsToSitingJumpPayload(station, { reason = '', recommendedChannel = '' } = {}) {
  if (!station) return null
  const stationId = String(station.id || station.stationId || '').trim()
  if (!stationId) return null
  const lng = Number(station.lng ?? station.coordinates?.[0])
  const lat = Number(station.lat ?? station.coordinates?.[1])
  const coordinates = Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null
  return {
    source: 'ops_retrofit',
    focusStationId: stationId,
    focusStationName: String(station.name || station.stationName || stationId).trim(),
    coordinates,
    reason: String(reason || '运维改造 / 扩容复核').trim(),
    ...(recommendedChannel ? { recommendedChannel } : {}),
  }
}
