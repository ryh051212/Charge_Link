import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  checkAuth,
  LOGIN_ROUTE_HASH,
  logout as logoutAuth,
  resolveAuthGuardTarget,
} from '../api/authApi.js'

export function useAppAuthSession({ appRoutes, defaultRouteHash, activeTab, currentRouteHash, onBeforeLogout }) {
  // 登录门禁与路由守卫状态：checking（校验中） | unauthenticated（拦截进 #/login） | authenticated（放行）
  const authState = ref('checking')
  const authUser = ref(null)
  const authNotice = ref('')
  const pendingTargetHash = ref('')
  const loggingOut = ref(false)
  let authCheckController = null
  let disposed = false

  // 从浏览器地址栏同步激活页签与登录路由守卫（用于初次打开带 hash 的链接，或用户手动修改 URL / 前进后退）
  function syncHashFromUrl() {
    const hash = window.location.hash
    const validHashes = appRoutes.map(tab => tab.hash)

    // 未登录前一律由路由守卫拦回 #/login，但先记住用户本来想访问的业务路由
    if (authState.value !== 'authenticated') {
      const decision = resolveAuthGuardTarget({
        authenticated: false,
        currentHash: hash,
        defaultHash: defaultRouteHash,
        pendingHash: pendingTargetHash.value,
        validHashes,
      })
      pendingTargetHash.value = decision.pendingHash
      if (decision.redirectHash && window.location.hash !== decision.redirectHash) {
        window.history.replaceState(null, '', decision.redirectHash)
      }
      return
    }

    // 已登录若停留在 #/login，则自动放行跳回目标页或默认页
    if (hash === LOGIN_ROUTE_HASH || !hash) {
      const decision = resolveAuthGuardTarget({
        authenticated: true,
        currentHash: hash,
        defaultHash: currentRouteHash.value,
        pendingHash: pendingTargetHash.value,
        validHashes,
      })
      pendingTargetHash.value = ''
      const targetHash = decision.redirectHash || currentRouteHash.value
      const matchedTarget = appRoutes.find(tab => tab.hash === targetHash)
      if (matchedTarget) activeTab.value = matchedTarget.key
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash)
      }
      return
    }

    const matched = appRoutes.find(tab => tab.hash === hash)
    if (matched) activeTab.value = matched.key
  }

  // 等待一小段时间并支持外部取消，用于桥接后端热重载瞬断
  function waitAbortable(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error('The operation was aborted')
        err.name = 'AbortError'
        reject(err)
        return
      }
      const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      function onAbort() {
        window.clearTimeout(timer)
        const err = new Error('The operation was aborted')
        err.name = 'AbortError'
        reject(err)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  // 首次挂载校验会话：命中 Cookie 放行并进入目标页，否则拦截跳至 #/login
  async function verifySessionOnBoot() {
    if (disposed || loggingOut.value) return
    authCheckController?.abort()
    const controller = new AbortController()
    authCheckController = controller

    try {
      let status
      try {
        status = await checkAuth({ signal: controller.signal })
      } catch (firstError) {
        // uvicorn --reload 切换工作进程期间代理会短暂返回 502，延迟 600ms 重试一次避免误踢回登录页
        if (firstError?.status !== 502 || controller.signal.aborted) {
          throw firstError
        }
        await waitAbortable(600, controller.signal)
        status = await checkAuth({ signal: controller.signal })
      }
      if (controller.signal.aborted) return

      if (status.authenticated) {
        authUser.value = status.user
        authNotice.value = ''
        authState.value = 'authenticated'
        syncHashFromUrl()
      } else {
        // 首次进入未登录保持登录页静默干净，仅在已有会话失效或服务异常时提示原因
        const hadSessionBefore = Boolean(authUser.value)
        authUser.value = null
        authNotice.value = hadSessionBefore ? (status.message || '当前登录会话已失效，请重新登录') : ''
        authState.value = 'unauthenticated'
        syncHashFromUrl()
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') return
      authUser.value = null
      authNotice.value = error?.message || '无法连接登录服务，请先运行 npm run dev:backend'
      authState.value = 'unauthenticated'
      syncHashFromUrl()
    }
  }

  // 登录成功回调：刷新状态并跳转到用户原本想去的页签
  function handleLoginSuccess(user) {
    authUser.value = user || { username: 'admin' }
    authNotice.value = ''
    authState.value = 'authenticated'
    syncHashFromUrl()
  }

  // 退出登录：清理后端会话与 Cookie，并由路由守卫切回 #/login
  async function handleLogout() {
    if (loggingOut.value) return
    loggingOut.value = true
    authCheckController?.abort()
    try {
      await logoutAuth()
    } catch {
      // 即使后端已重启离线，前端仍切回登录页防止卡死
    }
    if (disposed) return
    loggingOut.value = false
    onBeforeLogout()
    authUser.value = null
    authNotice.value = '已安全退出登录'
    authState.value = 'unauthenticated'
    pendingTargetHash.value = currentRouteHash.value
    if (window.location.hash !== LOGIN_ROUTE_HASH) {
      window.history.replaceState(null, '', LOGIN_ROUTE_HASH)
    }
  }

  // 切换当前导航模块（响应子组件 TopNavBar 触发的 select-tab 事件）
  function selectTab(tabKey) {
    // 先在字典里校验传入的 tabKey 是否存在
    const matched = appRoutes.find(tab => tab.key === tabKey)
    // 无效 key 直接提前返回，避免写入非法状态
    if (!matched) return
    // 更新响应式状态 activeTab，会立刻触发 currentRouteHash 重算与界面重新渲染
    activeTab.value = matched.key
    // 仅当浏览器当前 hash 与目标不一致时才压入历史记录，防止反复点同一页签产生冗余后退步骤
    if (window.location.hash !== matched.hash) {
      // 使用 pushState 修改地址栏 hash，不触发页面整体刷新
      window.history.pushState(null, '', matched.hash)
    }
  }

  onMounted(() => {
    syncHashFromUrl()
    void verifySessionOnBoot()
    window.addEventListener('hashchange', syncHashFromUrl)
  })
  onBeforeUnmount(() => {
    disposed = true
    window.removeEventListener('hashchange', syncHashFromUrl)
    authCheckController?.abort()
  })

  return { authState, authUser, authNotice, loggingOut, verifySessionOnBoot, handleLoginSuccess, handleLogout, selectTab }
}
