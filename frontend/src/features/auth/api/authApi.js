// 前端身份认证请求与路由守卫纯辅助模块（B10）：
// 1. 对接 FastAPI Cookie Session 接口（POST /api/login、GET /api/check-auth、POST /api/logout）；
// 2. 所有请求带 credentials: 'same-origin'，让浏览器自动随同源请求携带并保存 HttpOnly Cookie；
// 3. 把纯路线守卫判断（resolveAuthRedirect）抽成纯函数，方便单元测试覆盖所有跳页边界。

export const LOGIN_ROUTE_HASH = '#/login'
export const CHECK_AUTH_TIMEOUT_MS = 8000
export const LOGIN_TIMEOUT_MS = 10000
export const LOGOUT_TIMEOUT_MS = 5000

// 统一从非 2xx 响应构建清晰中文 Error（附带 HTTP status 供上层判断是否为 502 重载瞬断）
async function buildAuthError(response, fallbackLabel) {
  let message
  if (response.status === 502) {
    message = `${fallbackLabel}失败：无法连接 Python 后端（HTTP 502），请先运行 npm run dev:backend`
  } else {
    let detail = `HTTP ${response.status}`
    try {
      const payload = await response.json()
      if (typeof payload?.error === 'string' && payload.error.trim()) {
        detail = payload.error.trim()
      } else if (typeof payload?.detail === 'string' && payload.detail.trim()) {
        detail = payload.detail.trim()
      } else if (Array.isArray(payload?.detail) && payload.detail.length > 0) {
        const first = payload.detail[0]
        const field = Array.isArray(first?.loc) ? first.loc[first.loc.length - 1] : ''
        detail = field ? `参数 ${field} 不能为空` : '输入参数不合法'
      }
    } catch {
      // 响应体不是 JSON 时保留状态码提示
    }
    message = `${fallbackLabel}失败（${detail}）`
  }

  const error = new Error(message)
  error.status = response.status
  return error
}

// 统一合并外部取消信号与内部超时保护，防止后端僵死时请求永久悬空
async function fetchWithTimeout(url, { signal, timeoutMs, timeoutMessage, ...fetchOptions } = {}) {
  const timeoutController = new AbortController()
  let timedOut = false
  const handleExternalAbort = () => timeoutController.abort()

  if (signal) {
    if (signal.aborted) {
      timeoutController.abort()
    } else {
      signal.addEventListener('abort', handleExternalAbort, { once: true })
    }
  }

  let timer = null
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      timeoutController.abort()
    }, timeoutMs)
  }

  try {
    return await fetch(url, {
      ...fetchOptions,
      signal: timeoutController.signal,
    })
  } catch (error) {
    if (timedOut) {
      throw new Error(timeoutMessage)
    }
    throw error
  } finally {
    if (timer !== null) clearTimeout(timer)
    signal?.removeEventListener('abort', handleExternalAbort)
  }
}

// 路由守卫纯决策函数：根据当前是否已登录、地址栏 hash 与目标页，决定应该跳转去哪里
export function resolveAuthGuardTarget({
  authenticated,
  currentHash = '',
  defaultHash = '#/planning/overview',
  pendingHash = '',
  validHashes = [],
}) {
  const safeHash = String(currentHash || '').trim()
  const isValidRoute = h => Boolean(h && h !== LOGIN_ROUTE_HASH && (!validHashes.length || validHashes.includes(h)))

  if (!authenticated) {
    // 未登录访问业务路由时，记住用户原本想去的目标地址，登录成功后自动跳回
    const nextPending = isValidRoute(safeHash) ? safeHash : pendingHash
    return {
      redirectHash: safeHash === LOGIN_ROUTE_HASH ? null : LOGIN_ROUTE_HASH,
      pendingHash: nextPending || '',
    }
  }

  // 已登录却还停在 #/login（或刚登录成功）：优先跳回之前记住的目标页，否则去默认首页
  if (safeHash === LOGIN_ROUTE_HASH || !safeHash) {
    const target = isValidRoute(pendingHash) ? pendingHash : defaultHash
    return {
      redirectHash: target,
      pendingHash: '',
    }
  }

  return {
    redirectHash: null,
    pendingHash: '',
  }
}

// 向后端校验当前 Cookie 会话是否有效：
// 返回 { authenticated: true, user } 或 { authenticated: false, user: null, message }
export async function checkAuth({ signal, timeoutMs = CHECK_AUTH_TIMEOUT_MS } = {}) {
  const response = await fetchWithTimeout('/api/check-auth', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    timeoutMs,
    timeoutMessage: '校验登录状态超时：后端服务无响应，请检查或重启 npm run dev:backend',
    headers: { Accept: 'application/json' },
  })

  if (response.status === 401) {
    let message = '身份认证信息未提供，请先登录'
    try {
      const payload = await response.json()
      if (payload?.error) message = payload.error
    } catch {
      // 保留默认中文提示
    }
    return { authenticated: false, user: null, message }
  }

  if (!response.ok) {
    throw await buildAuthError(response, '校验登录状态')
  }

  const data = await response.json()
  return {
    authenticated: Boolean(data?.authenticated),
    user: data?.user || null,
    message: '',
  }
}

// 提交用户名与密码登录：后端校验通过后通过 Set-Cookie 下发 HttpOnly 会话凭证
export async function login({ username, password, signal, timeoutMs = LOGIN_TIMEOUT_MS } = {}) {
  const response = await fetchWithTimeout('/api/login', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    timeoutMs,
    timeoutMessage: '登录请求超时：后端服务无响应，请检查或重启 npm run dev:backend',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      username: String(username || '').trim(),
      password: String(password || ''),
    }),
  })

  if (!response.ok) {
    throw await buildAuthError(response, '登录')
  }

  return response.json()
}

// 退出登录：通知后端删除服务端会话并清理 Cookie
export async function logout({ signal, timeoutMs = LOGOUT_TIMEOUT_MS } = {}) {
  const response = await fetchWithTimeout('/api/logout', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    timeoutMs,
    timeoutMessage: '退出登录超时：后端服务无响应，请检查或重启 npm run dev:backend',
    headers: { Accept: 'application/json' },
  })

  if (!response.ok) {
    throw await buildAuthError(response, '退出登录')
  }

  return response.json()
}
