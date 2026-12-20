// 移动端报错单前端 API 封装（含 CL-PROTO/1.0 配对、桥接导入与 SSE 实时事件流）

const DEFAULT_HEADERS = { 'Content-Type': 'application/json' }

// 后端错误码 → 值班员可读的中文说明；未登记的错误码原样透出，便于排查
const ERROR_CODE_MESSAGES = {
  PC_CONFIRMATION_REQUIRED: '该操作需要桌面端登录后确认',
  UNAUTHORIZED: '身份校验未通过，请重新登录或核对配对码',
  TICKET_NOT_FOUND: '工单不存在或已被删除',
}

async function parseJsonOrThrow(res, fallbackMessage) {
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    let detail = fallbackMessage
    if (typeof data?.error === 'string' && data.error.trim()) {
      const code = data.error.trim()
      detail = ERROR_CODE_MESSAGES[code] || code
    } else if (typeof data?.detail === 'string' && data.detail.trim()) {
      detail = data.detail.trim()
    } else if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
      detail = `参数校验失败：${data.detail[0].msg}`
    } else if (res.status === 502 || res.status === 503) {
      detail = '后端服务暂时不可用，请确认 FastAPI 服务与数据库已启动'
    }
    const err = new Error(detail)
    err.status = res.status
    err.code = typeof data?.error === 'string' ? data.error.trim() : ''
    throw err
  }
  return data
}

export const ERROR_REPORT_CATEGORIES = [
  { key: 'device_fault', label: '枪头/设备故障' },
  { key: 'offline', label: '断网/离线' },
  { key: 'occupied', label: '车位占位' },
  { key: 'price_issue', label: '电价/计费异常' },
  { key: 'location_error', label: '定位/引导偏差' },
  { key: 'other', label: '其他现场异常' },
]

export const ERROR_REPORT_CATEGORY_MAP = Object.fromEntries(
  ERROR_REPORT_CATEGORIES.map(item => [item.key, item.label]),
)

export const ERROR_REPORT_STATUS_META = {
  pending: { key: 'pending', label: '待处理' },
  processing: { key: 'processing', label: '处理中' },
  resolved: { key: 'resolved', label: '已解决' },
}

export const ERROR_REPORT_STAGE_META = {
  OPEN: { key: 'OPEN', label: '待处理', tone: 'pending' },
  ACKED: { key: 'ACKED', label: 'PC已确认', tone: 'acked' },
  DISPATCHED: { key: 'DISPATCHED', label: '已派修', tone: 'processing' },
  RESOLVED: { key: 'RESOLVED', label: '已解决', tone: 'resolved' },
}

export async function fetchUnreadErrorReportCount({ signal } = {}) {
  const res = await fetch('/api/error-reports/unread-count', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  const data = await parseJsonOrThrow(res, '获取未读报错提醒失败')
  return Number(data?.unread_count) || 0
}

export async function fetchReliabilityHistory({ signal } = {}) {
  const res = await fetch('/api/error-reports/reliability-history', {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  const items = await parseJsonOrThrow(res, '加载可靠度历史失败')
  if (!Array.isArray(items)) throw new Error('可靠度历史响应格式错误')
  return items
}

export async function fetchErrorReports({
  status = '',
  unreadOnly = false,
  keyword = '',
  limit = 20,
  offset = 0,
  signal,
} = {}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (unreadOnly) params.set('unread_only', 'true')
  if (keyword) params.set('keyword', keyword)
  params.set('limit', String(limit))
  params.set('offset', String(offset))

  const res = await fetch(`/api/error-reports?${params.toString()}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  return parseJsonOrThrow(res, '加载移动端报错单失败')
}

export async function submitMobileErrorReport(payload, { signal } = {}) {
  const res = await fetch('/api/mobile/error-reports', {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '提交移动端报错提醒失败')
}

export async function patchErrorReport(reportId, updates, { signal } = {}) {
  const res = await fetch(`/api/error-reports/${encodeURIComponent(reportId)}`, {
    method: 'PATCH',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(updates),
    signal,
  })
  return parseJsonOrThrow(res, '更新报错单状态失败')
}

export async function markAllErrorReportsRead({ signal } = {}) {
  const res = await fetch('/api/error-reports/mark-all-read', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '标记全部已读失败')
}

export async function deleteErrorReport(reportId, { signal } = {}) {
  const res = await fetch(`/api/error-reports/${encodeURIComponent(reportId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '删除报错单失败')
}

export async function fetchErrorReportPairInfo({ base = '', signal } = {}) {
  const query = base ? `?base=${encodeURIComponent(base)}` : ''
  const res = await fetch(`/api/error-reports/pair-info${query}`, {
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '获取手机端配对信息失败')
}

export async function resetErrorReportPairToken({ signal } = {}) {
  const res = await fetch('/api/error-reports/pair-token/reset', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '重置配对码失败')
}

export async function importBridgeErrorReports({ signal } = {}) {
  const res = await fetch('/api/error-reports/import-bridge', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '同步桥接历史报错单失败')
}

export const SURVEY_STATUS_META = {
  DISPATCHED: { key: 'DISPATCHED', label: '已派发勘察', tone: 'processing' },
  SUBMITTED: { key: 'SUBMITTED', label: '已回传待审', tone: 'acked' },
  APPROVED: { key: 'APPROVED', label: '已审核入库', tone: 'resolved' },
  REJECTED: { key: 'REJECTED', label: '已退回重采', tone: 'pending' },
}

export async function dispatchProspectSurvey(payload, { signal } = {}) {
  const res = await fetch('/api/collab/surveys/dispatch', {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '派发 3D 选址实地勘察失败')
}

export async function replyProspectSurvey(surveyRef, payload, { signal } = {}) {
  const res = await fetch(`/api/v1/surveys/${encodeURIComponent(surveyRef)}/reply`, {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '回传实地勘察结果失败')
}

export async function fetchBayLocks({ status = '', stationId = '', limit = 50, signal } = {}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (stationId) params.set('station_id', stationId)
  params.set('limit', String(limit))
  const res = await fetch(`/api/collab/bay-locks?${params.toString()}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  return parseJsonOrThrow(res, '加载车主预约锁桩列表失败')
}

export async function createBayLock(payload, { signal } = {}) {
  const res = await fetch('/api/collab/bay-locks', {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '发起预约锁桩失败')
}

export async function updateBayLock(lockRef, payload, { signal } = {}) {
  const res = await fetch(`/api/collab/bay-locks/${encodeURIComponent(lockRef)}`, {
    method: 'PATCH',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '更新锁桩状态失败')
}

export async function fetchCollabStaff({ role, status, signal } = {}) {
  const query = new URLSearchParams()
  if (role) query.set('role', role)
  if (status) query.set('status', status)
  const res = await fetch('/api/collab/staff' + (query.size ? '?' + query : ''), {
    credentials: 'include', cache: 'no-store', signal,
  })
  return parseJsonOrThrow(res, '外业人员加载失败')
}
export async function updateCollabStaff(staffId, payload, { signal } = {}) {
  const res = await fetch(`/api/collab/staff/${encodeURIComponent(staffId)}`, {
    method: 'PATCH', headers: DEFAULT_HEADERS, credentials: 'include',
    body: JSON.stringify(payload), signal,
  })
  return parseJsonOrThrow(res, '人员审核失败')
}
export async function fetchCollabDispatch({ limit = 20, signal } = {}) {
  const res = await fetch(`/api/collab/dispatch?limit=${encodeURIComponent(limit)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  return parseJsonOrThrow(res, '加载动态调度状态失败')
}

export async function pushCollabDispatch(payload, { signal } = {}) {
  const res = await fetch('/api/v1/dispatch/push', {
    method: 'POST',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '发送车主通知失败')
}

export async function cancelCollabDispatch(taskId = null, { signal } = {}) {
  const qs = taskId != null ? `?task_id=${encodeURIComponent(taskId)}` : ''
  const res = await fetch(`/api/v1/dispatch/cancel${qs}`, {
    method: 'POST',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '撤销动态调度失败')
}

export async function fetchCollabSurveys({
  status = '',
  keyword = '',
  limit = 50,
  offset = 0,
  signal,
} = {}) {
  const params = new URLSearchParams()
  if (status) params.set('status', status)
  if (keyword) params.set('keyword', keyword)
  params.set('limit', String(limit))
  params.set('offset', String(offset))
  const res = await fetch(`/api/collab/surveys?${params.toString()}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  })
  return parseJsonOrThrow(res, '加载外业勘察列表失败')
}

export async function reviewCollabSurvey(surveyRef, payload, { signal } = {}) {
  const res = await fetch(`/api/collab/surveys/${encodeURIComponent(surveyRef)}`, {
    method: 'PATCH',
    headers: DEFAULT_HEADERS,
    credentials: 'same-origin',
    body: JSON.stringify(payload),
    signal,
  })
  return parseJsonOrThrow(res, '更新外业勘察审核状态失败')
}

export async function deleteCollabSurvey(surveyRef, { signal } = {}) {
  const res = await fetch(`/api/collab/surveys/${encodeURIComponent(surveyRef)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '删除外业勘察记录失败')
}

export async function importBridgeSurveys({ signal } = {}) {
  const res = await fetch('/api/collab/surveys/import-bridge', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
  })
  return parseJsonOrThrow(res, '同步旧桥接勘察记录失败')
}

export function buildErrorReportPairQrUrl(base = '', nonce = '') {
  const params = new URLSearchParams()
  if (base) params.set('base', base)
  if (nonce) params.set('v', String(nonce))
  const qs = params.toString()
  return qs ? `/api/error-reports/pair-qr.svg?${qs}` : '/api/error-reports/pair-qr.svg'
}

/**
 * 订阅桌面端报错单 SSE 实时推送流；返回清理函数供组件卸载时释放连接。
 */
export function openErrorReportEventStream({
  lastEventId = '',
  onOpen,
  onError,
  onEvent,
} = {}) {
  if (typeof globalThis.EventSource !== 'function') {
    return () => {}
  }
  const query = lastEventId ? `?lastEventId=${encodeURIComponent(lastEventId)}` : ''
  const es = new globalThis.EventSource(`/api/error-reports/events/stream${query}`, {
    withCredentials: true,
  })

  const handleNamedEvent = eventName => (ev) => {
    try {
      const parsed = JSON.parse(ev.data)
      const unwrapped = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed
      onEvent?.(eventName, unwrapped, ev.lastEventId || '')
    } catch {
      // 忽略异常帧，防止中断事件流监听
    }
  }

  es.onopen = () => {
    onOpen?.()
  }
  es.onerror = () => {
    onError?.()
  }

  const eventNames = [
    'staff.registered',
    'staff.updated',
    'fault.created',
    'fault.updated',
    'fault.deleted',
    'reports.read',
    'dispatch.pushed',
    'dispatch.acked',
    'dispatch.updated',
    'survey.created',
    'survey.updated',
    'survey.dispatched',
    'survey.returned',
    'survey.deleted',
    'bay_lock.created',
    'bay_lock.updated',
  ]
  const listeners = eventNames.map((name) => {
    const fn = handleNamedEvent(name)
    es.addEventListener(name, fn)
    return [name, fn]
  })

  return () => {
    for (const [name, fn] of listeners) {
      es.removeEventListener(name, fn)
    }
    es.close()
  }
}
