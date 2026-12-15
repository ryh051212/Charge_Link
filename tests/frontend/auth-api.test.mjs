import assert from 'node:assert/strict'
import test from 'node:test'

import {
  checkAuth,
  LOGIN_ROUTE_HASH,
  login,
  logout,
  resolveAuthGuardTarget,
} from '../../frontend/src/features/auth/api/authApi.js'

async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = handler
  try {
    await fn()
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('resolveAuthGuardTarget redirects unauthenticated user to #/login and remembers target hash', () => {
  const validHashes = ['#/planning/overview', '#/monitoring/stations', '#/planning/sites']

  // 1) 未登录访问服务监控页 -> 记住目标页并跳转去 #/login
  const res1 = resolveAuthGuardTarget({
    authenticated: false,
    currentHash: '#/monitoring/stations',
    validHashes,
  })
  assert.equal(res1.redirectHash, LOGIN_ROUTE_HASH)
  assert.equal(res1.pendingHash, '#/monitoring/stations')

  // 2) 登录成功回到原本记住的 #/monitoring/stations
  const res2 = resolveAuthGuardTarget({
    authenticated: true,
    currentHash: LOGIN_ROUTE_HASH,
    pendingHash: res1.pendingHash,
    validHashes,
  })
  assert.equal(res2.redirectHash, '#/monitoring/stations')
  assert.equal(res2.pendingHash, '')

  // 3) 没有记住目标页时跳去默认页
  const res3 = resolveAuthGuardTarget({
    authenticated: true,
    currentHash: LOGIN_ROUTE_HASH,
    defaultHash: '#/planning/overview',
    pendingHash: '',
    validHashes,
  })
  assert.equal(res3.redirectHash, '#/planning/overview')
})

test('checkAuth handles 401 unauthenticated and 200 authenticated with same-origin credentials', async () => {
  let capturedOptions = null

  await withMockFetch(
    async (_url, options) => {
      capturedOptions = options
      return {
        ok: false,
        status: 401,
        async json() {
          return { error: '身份认证信息未提供或已失效，请先登录' }
        },
      }
    },
    async () => {
      const status = await checkAuth()
      assert.equal(capturedOptions.credentials, 'same-origin')
      assert.equal(status.authenticated, false)
      assert.match(status.message, /身份认证/)
    },
  )

  await withMockFetch(
    async () => ({
      ok: true,
      status: 200,
      async json() {
        return { authenticated: true, user: { username: 'admin' } }
      },
    }),
    async () => {
      const status = await checkAuth()
      assert.equal(status.authenticated, true)
      assert.equal(status.user.username, 'admin')
    },
  )
})

test('login and logout send expected methods and surface 503/401/502 errors', async () => {
  await withMockFetch(
    async (url, options) => {
      assert.equal(String(url), '/api/login')
      assert.equal(options.method, 'POST')
      assert.equal(options.credentials, 'same-origin')
      return {
        ok: false,
        status: 503,
        async json() {
          return { error: '管理员登录尚未配置' }
        },
      }
    },
    async () => {
      await assert.rejects(() => login({ username: 'admin', password: '123' }), /尚未配置/)
    },
  )

  await withMockFetch(
    async (url, options) => {
      assert.equal(String(url), '/api/logout')
      assert.equal(options.method, 'POST')
      return {
        ok: true,
        status: 200,
        async json() {
          return { logged_out: true }
        },
      }
    },
    async () => {
      const res = await logout()
      assert.equal(res.logged_out, true)
    },
  )
})

test('checkAuth throws timeout error when backend hangs and preserves external abort', async () => {
  // 1) 后端连接成功但永不响应 -> 超时后抛出普通 Error（非 AbortError），确保路由守卫退出 checking
  await withMockFetch(
    (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const abortErr = new Error('The operation was aborted')
        abortErr.name = 'AbortError'
        reject(abortErr)
      }, { once: true })
    }),
    async () => {
      await assert.rejects(
        () => checkAuth({ timeoutMs: 25 }),
        error => error.name !== 'AbortError' && /校验登录状态超时/.test(error.message),
      )
    },
  )

  // 2) 调用方主动 abort -> 仍按 AbortError 抛出，供组件卸载/重入时静默忽略
  const externalController = new AbortController()
  await withMockFetch(
    (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const abortErr = new Error('The operation was aborted')
        abortErr.name = 'AbortError'
        reject(abortErr)
      }, { once: true })
      setTimeout(() => externalController.abort(), 15)
    }),
    async () => {
      await assert.rejects(
        () => checkAuth({ signal: externalController.signal, timeoutMs: 500 }),
        error => error.name === 'AbortError',
      )
    },
  )

  // 3) login 超时保护 -> 抛出中文超时 Error，防止按钮永久卡在「正在校验身份…」
  await withMockFetch(
    (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        const abortErr = new Error('The operation was aborted')
        abortErr.name = 'AbortError'
        reject(abortErr)
      }, { once: true })
    }),
    async () => {
      await assert.rejects(
        () => login({ username: 'admin', password: 'secret', timeoutMs: 25 }),
        error => error.name !== 'AbortError' && /登录请求超时/.test(error.message),
      )
    },
  )

  // 4) checkAuth 返回 502 时应在 Error 上保留 status=502，供启动重试识别重载瞬断
  await withMockFetch(
    async () => ({
      ok: false,
      status: 502,
      async json() {
        return {}
      },
    }),
    async () => {
      await assert.rejects(
        () => checkAuth(),
        error => error.status === 502 && /HTTP 502/.test(error.message),
      )
    },
  )
})
