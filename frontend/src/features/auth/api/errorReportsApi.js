// 移动端报错单前端 API 封装（含 CL-PROTO/1.0 配对、桥接导入与 SSE 实时事件流）

const DEFAULT_HEADERS = { 'Content-Type': 'application/json' }

async function parseJsonOrThrow(res, fallbackMessage) {
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    let detail = fallbackMessage
    if (typeof data?.error === 'string' && data.error.trim()) {
      detail = data.error.trim()
    } else if (typeof data?.detail === 'string' && data.detail.trim()) {
      detail = data.detail.trim()
    } else if (Array.isArray(data?.detail) && data.detail[0]?.msg) {
      detail = `参数校验失败：${data.detail[0].msg}`
    } else if (res.status === 502 || res.status === 503) {
      detail = '后端服务暂时不可用，请确认 FastAPI 服务与数据库已启动'
    }
    const err = new Error(detail)
    err.status = res.status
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
      onEvent?.(eventName, parsed, ev.lastEventId || '')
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

  const eventNames = ['fault.created', 'fault.updated', 'fault.deleted', 'reports.read']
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
