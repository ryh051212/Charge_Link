// 外业人员（ops / survey）真实注册、登录与会话管理，对接主后端 /api/v1/staff/*（独立于车主与 PC 管理员会话）。

export type StaffRole = 'ops' | 'survey'
export type StaffStatus = 'pending' | 'active' | 'rejected' | 'disabled'

export interface StaffProfile {
  staff_id: string
  username: string
  display_name: string
  role: StaffRole
  team: string
  phone_masked: string
  status: StaffStatus
  approved_by?: string
  approved_at?: string | null
  review_note?: string
  last_seen_at?: string | null
  created_at?: string
  updated_at?: string
}

export interface StaffSession {
  staff: StaffProfile
  token: string
}

export interface StaffAuthResponse {
  ok: boolean
  staff: StaffProfile
  token: string
  message?: string
}

export class StaffRequestError extends Error {
  status: number
  code: string

  constructor(message: string, status = 0, code = '') {
    super(message)
    this.name = 'StaffRequestError'
    this.status = status
    this.code = code
  }
}

export const STAFF_ROLE_LABEL: Record<StaffRole, string> = {
  ops: '运维',
  survey: '勘探',
}

export const STAFF_STATUS_LABEL: Record<StaffStatus, string> = {
  pending: '待确认',
  active: '已启用',
  rejected: '已驳回',
  disabled: '已停用',
}

const SESSION_PREFIX = 'chargelink.staff.session:'
const runtimeSessions = new Map<string, StaffSession | null>()

const USERNAME_RE = /^[A-Za-z0-9\u4e00-\u9fff_-]{2,24}$/
const PHONE_RE = /^[0-9+ -]*$/

export function normalizeBridgeOrigin(input: string): string {
  const url = new URL(input.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new StaffRequestError('请输入 http:// 或 https:// 开头的 PC 地址')
  }
  return url.origin
}

export function validateStaffUsername(raw: string): string | null {
  const name = raw.trim()
  if (!USERNAME_RE.test(name)) {
    return '账号需为 2–24 位字母、数字、汉字、下划线或短横线'
  }
  return null
}

export function validateStaffPassword(raw: string): string | null {
  if (raw.length < 8 || raw.length > 128 || !raw.trim()) {
    return '密码需为 8–128 位，且不能全为空白'
  }
  return null
}

export function validateStaffPhone(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > 24 || !PHONE_RE.test(trimmed)) {
    return '联系电话仅支持数字、空格、+ 和 -（不超过 24 位）'
  }
  return null
}

function isValidSession(value: unknown): value is StaffSession {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (typeof rec.token !== 'string' || !rec.token.trim()) return false
  if (!rec.staff || typeof rec.staff !== 'object') return false
  const staff = rec.staff as Record<string, unknown>
  return (
    typeof staff.staff_id === 'string' && staff.staff_id.length > 0
    && typeof staff.username === 'string' && staff.username.length > 0
    && (staff.role === 'ops' || staff.role === 'survey')
    && (staff.status === 'pending' || staff.status === 'active' || staff.status === 'rejected' || staff.status === 'disabled')
  )
}

export function loadStaffSession(baseUrl: string): StaffSession | null {
  if (!baseUrl) return null
  let origin: string
  try {
    origin = normalizeBridgeOrigin(baseUrl)
  } catch {
    return null
  }
  if (runtimeSessions.has(origin)) {
    return runtimeSessions.get(origin) ?? null
  }
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(SESSION_PREFIX + origin)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isValidSession(parsed)) return null
    runtimeSessions.set(origin, parsed)
    return parsed
  } catch {
    return null
  }
}

export function saveStaffSession(baseUrl: string, session: StaffSession | null): void {
  if (!baseUrl) return
  let origin: string
  try {
    origin = normalizeBridgeOrigin(baseUrl)
  } catch {
    return
  }
  runtimeSessions.set(origin, session)
  try {
    if (typeof localStorage === 'undefined') return
    const key = SESSION_PREFIX + origin
    if (session) {
      localStorage.setItem(key, JSON.stringify(session))
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // 浏览器禁用本地存储时仅保留当前内存会话。
  }
}

export function staffHeaders(baseUrl: string): Record<string, string> {
  const session = loadStaffSession(baseUrl)
  if (!session?.token) return {}
  return { 'X-Staff-Token': session.token }
}

interface NativeHttp {
  request(options: {
    url: string
    method: string
    headers: Record<string, string>
    data?: unknown
    responseType: 'json'
    connectTimeout: number
    readTimeout: number
  }): Promise<{ status: number; data: unknown }>
}

export function extractErrorMessage(data: unknown, status: number): { message: string; code: string } {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>
    const rawError = typeof rec.error === 'string' ? rec.error.trim() : ''
    const rawDetail = typeof rec.detail === 'string' ? rec.detail.trim() : ''
    const rawMsg = typeof rec.message === 'string' ? rec.message.trim() : ''
    if (rawDetail) return { message: rawDetail, code: rawError }
    if (rawMsg) return { message: rawMsg, code: rawError }
    if (rawError) return { message: rawError, code: rawError }
  }
  if (status === 401) return { message: '配对码无效或外业会话已失效，请重新检查', code: 'UNAUTHORIZED' }
  if (status === 403) return { message: '当前账号无权限或已被停用/驳回', code: 'FORBIDDEN' }
  if (status === 409) return { message: '该账号已存在，请直接登录', code: 'CONFLICT' }
  if (status === 422) return { message: '请检查账号、角色及密码格式', code: 'VALIDATION_ERROR' }
  return { message: 'PC 端未能完成请求，请稍后重试', code: 'REQUEST_FAILED' }
}

async function requestStaff<T>(
  baseUrl: string,
  path: string,
  options: {
    method: 'GET' | 'POST'
    pairToken: string
    token?: string
    body?: Record<string, unknown>
    signal?: AbortSignal
    timeoutMs?: number
  },
): Promise<T> {
  const origin = normalizeBridgeOrigin(baseUrl)
  const cleanPair = options.pairToken.trim().toUpperCase()
  if (!cleanPair) {
    throw new StaffRequestError('请先填写并保存 PC 配对码', 401, 'PAIR_TOKEN_REQUIRED')
  }
  const url = `${origin}${path}`
  const headers: Record<string, string> = {
    'X-Pair-Token': cleanPair,
  }
  if (options.token) {
    headers['X-Staff-Token'] = options.token.trim()
  }
  if (options.body) {
    headers['Content-Type'] = 'application/json'
  }

  const controller = new AbortController()
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(onAbort, options.timeoutMs ?? 8000)

  try {
    if (options.signal?.aborted) controller.abort()
    let status = 0
    let data: unknown = null

    const win = typeof window !== 'undefined' ? (window as unknown as { Capacitor?: { Plugins?: { CapacitorHttp?: NativeHttp } } }) : undefined
    const native = win?.Capacitor?.Plugins?.CapacitorHttp
    if (native?.request) {
      const result = await new Promise<{ status: number; data: unknown }>((resolve, reject) => {
        const abortNative = () => reject(new DOMException('Aborted', 'AbortError'))
        controller.signal.addEventListener('abort', abortNative, { once: true })
        void native.request({
          url,
          method: options.method,
          headers,
          data: options.body,
          responseType: 'json',
          connectTimeout: 5000,
          readTimeout: 8000,
        }).then(resolve, reject).finally(() => controller.signal.removeEventListener('abort', abortNative))
      })
      status = result.status
      if (typeof result.data === 'string') {
        try { data = JSON.parse(result.data) } catch { data = null }
      } else {
        data = result.data
      }
    } else {
      const res = await fetch(url, {
        method: options.method,
        headers,
        cache: 'no-store',
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      })
      status = res.status
      data = await res.json().catch(() => null)
    }

    if (controller.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    if (status < 200 || status >= 300) {
      const { message, code } = extractErrorMessage(data, status)
      throw new StaffRequestError(message, status, code)
    }
    if (!data || typeof data !== 'object') {
      throw new StaffRequestError('PC 返回了无效响应', status, 'INVALID_RESPONSE')
    }
    return data as T
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

export function registerStaff(
  baseUrl: string,
  pairToken: string,
  payload: {
    username: string
    password: string
    role: StaffRole
    display_name?: string
    team?: string
    phone?: string
    device_id?: string
  },
  signal?: AbortSignal,
): Promise<StaffAuthResponse> {
  return requestStaff<StaffAuthResponse>(baseUrl, '/api/v1/staff/register', {
    method: 'POST',
    pairToken,
    signal,
    body: {
      username: payload.username.trim(),
      password: payload.password,
      role: payload.role,
      display_name: (payload.display_name || '').trim(),
      team: (payload.team || '').trim(),
      phone: (payload.phone || '').trim(),
      device_id: (payload.device_id || '').trim(),
    },
  })
}

export function loginStaff(
  baseUrl: string,
  pairToken: string,
  payload: {
    username: string
    password: string
    device_id?: string
  },
  signal?: AbortSignal,
): Promise<StaffAuthResponse> {
  return requestStaff<StaffAuthResponse>(baseUrl, '/api/v1/staff/login', {
    method: 'POST',
    pairToken,
    signal,
    body: {
      username: payload.username.trim(),
      password: payload.password,
      device_id: (payload.device_id || '').trim(),
    },
  })
}

export function fetchStaffMe(
  baseUrl: string,
  pairToken: string,
  token: string,
  signal?: AbortSignal,
): Promise<{ ok: boolean; staff: StaffProfile }> {
  return requestStaff<{ ok: boolean; staff: StaffProfile }>(baseUrl, '/api/v1/staff/me', {
    method: 'GET',
    pairToken,
    token,
    signal,
  })
}

export function logoutStaff(
  baseUrl: string,
  pairToken: string,
  token: string,
): Promise<{ ok: boolean }> {
  return requestStaff<{ ok: boolean }>(baseUrl, '/api/v1/staff/logout', {
    method: 'POST',
    pairToken,
    token,
    timeoutMs: 4000,
  })
}
