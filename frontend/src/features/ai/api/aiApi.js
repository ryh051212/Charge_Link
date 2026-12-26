/**
 * AI 助手对话接口客户端。
 * 统一经 Vite 代理转发至 FastAPI POST /api/ai/chat，携带登录会话 Cookie。
 */

/**
 * 向后端发送一轮 AI 对话请求。
 * @param {Object} params
 * @param {string} params.message 当前用户输入
 * @param {Array<{role: 'user'|'assistant', content: string}>} [params.history] 最近对话历史
 * @param {string} [params.region] 当前研究区 ID（如 weidu / zhengzhou_longzihu）
 * @param {string} [params.contextTab] 提问时所在的工作台页签
 * @param {AbortSignal} [params.signal] 用于取消请求的信号
 * @returns {Promise<{reply: string, actions: Array<Object>, model?: string}>}
 */
export async function sendAiChat({ message, history = [], region = '', contextTab = '', signal } = {}) {
  const payloadBody = { message, history }
  if (typeof region === 'string' && region.trim()) {
    payloadBody.region = region.trim()
  }
  if (typeof contextTab === 'string' && contextTab.trim()) {
    payloadBody.context_tab = contextTab.trim()
  }
  const response = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    signal,
    body: JSON.stringify(payloadBody),
  })

  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    let message = ''
    if (typeof payload?.error === 'string' && payload.error.trim()) {
      message = payload.error.trim()
    } else if (typeof payload?.detail === 'string' && payload.detail.trim()) {
      message = payload.detail.trim()
    } else if (Array.isArray(payload?.detail) && payload.detail[0]?.msg) {
      message = `请求参数不合法：${payload.detail[0].msg}`
    } else if (response.status === 401) {
      message = '登录状态已失效，请重新登录后再试'
    } else if (response.status === 502 || response.status === 503) {
      message = 'AI 后端服务暂时不可用，请确认后端已启动或稍后再试'
    } else {
      message = `AI 请求失败（HTTP ${response.status}）`
    }
    const err = new Error(message)
    err.status = response.status
    throw err
  }

  return {
    reply: String(payload?.reply || ''),
    actions: Array.isArray(payload?.actions) ? payload.actions : [],
    model: payload?.model || '',
  }
}
