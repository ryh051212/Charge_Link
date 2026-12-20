// 公开 H5 回流与 PC 规划承接的前端请求层（对接 FastAPI /api 与 /api/collab 管理员路由）。
// 约定：全部使用相对路径由 Vite 代理转发；写接口依赖同源 Cookie 会话与后端 require_auth。

const JSON_HEADERS = { Accept: 'application/json' }

// 提取后端错误详情：兼容统一 payload.error、FastAPI 422 detail 数组以及 502 代理断连。
async function readErrorDetail(response, actionLabel) {
  if (response.status === 502) {
    return `${actionLabel}失败：无法连接 Python 后端（HTTP 502），请先运行 npm run dev:backend`
  }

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
      const message = first?.msg || '参数格式不正确'
      detail = field ? `参数 ${field} 不合法：${message}` : message
    }
  } catch {
    // 响应体不是合法 JSON 时保留 HTTP 状态码提示
  }
  return `${actionLabel}失败（${detail}）`
}

async function requestJson(url, { actionLabel, method = 'GET', body, signal } = {}) {
  const headers = body === undefined
    ? JSON_HEADERS
    : { ...JSON_HEADERS, 'Content-Type': 'application/json' }
  const response = await fetch(url, {
    method,
    signal,
    credentials: 'same-origin',
    cache: method === 'GET' ? 'no-store' : 'default',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, actionLabel))
  }
  return response.json()
}

function stationPath(stationId) {
  const value = String(stationId ?? '').trim()
  if (!value) throw new Error('缺少充电站编号')
  return encodeURIComponent(value)
}

// 近 7 日 / 30 日众包拥挤采样汇总；source 固定为 wechat_scan_crowd，不是真实订单数据。
export async function fetchStationCrowdSummary(stationId, { signal } = {}) {
  const data = await requestJson(`/api/stations/${stationPath(stationId)}/crowd-summary`, {
    actionLabel: '加载众包拥挤汇总',
    signal,
  })
  if (!data || typeof data !== 'object') throw new Error('众包拥挤汇总响应格式无效')
  return data
}

// 单站入口导视资料（限高、免停、收费、闸口说明、微信短链）；缺失数值由后端严格返回 null。
export async function fetchStationEntranceMeta(stationId, { signal } = {}) {
  const data = await requestJson(`/api/collab/stations/${stationPath(stationId)}/entrance-meta`, {
    actionLabel: '读取入口导视资料',
    signal,
  })
  if (!data || typeof data !== 'object') throw new Error('入口导视资料响应格式无效')
  return data
}

// 保存入口导视资料：原样透传字段值，保留 null 与 0 的差异（清空 vs 免费/免停 0）。
export async function updateStationEntranceMeta(stationId, payload = {}, { signal } = {}) {
  const data = await requestJson(`/api/collab/stations/${stationPath(stationId)}/entrance-meta`, {
    method: 'PATCH',
    body: payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {},
    actionLabel: '保存入口导视资料',
    signal,
  })
  if (!data || typeof data !== 'object') throw new Error('入口导视资料响应格式无效')
  return data
}

// 整站入口导视 + 各枪位矢量二维码包；bays 支持数组或逗号分隔字符串。
export async function fetchStationQrPack(stationId, { bays = [], baseUrl = '', signal } = {}) {
  const bayList = (Array.isArray(bays) ? bays : String(bays ?? '').split(','))
    .map(bay => String(bay ?? '').trim())
    .filter(Boolean)
  const query = new URLSearchParams()
  if (bayList.length > 0) query.set('bays', [...new Set(bayList)].join(','))
  if (typeof baseUrl === 'string' && baseUrl.trim()) query.set('base_url', baseUrl.trim())
  const queryText = query.toString()

  const data = await requestJson(
    `/api/collab/stations/${stationPath(stationId)}/qr-pack${queryText ? `?${queryText}` : ''}`,
    { actionLabel: '生成一桩一码贴纸', signal },
  )
  if (!data || !Array.isArray(data.items)) {
    throw new Error('二维码包响应格式无效：缺少 items 字段')
  }
  return data
}

// PC 管理员读取市民建站建议快照（含 GCJ-02 原始坐标、WGS84 转换坐标与画像统计）。
export async function fetchCollabSiteSuggestions({ signal } = {}) {
  const data = await requestJson('/api/collab/site-suggestions', {
    actionLabel: '加载市民建站建议',
    signal,
  })
  if (!data || !Array.isArray(data.items)) {
    throw new Error('市民建站建议响应格式无效：缺少 items 字段')
  }
  return data
}

// 更新单条建议的规划阶段与公开回复（回音壁），返回更新后的建议记录。
export async function updateSiteSuggestionProgress(id, { progress_stage, public_reply } = {}, { signal } = {}) {
  const pathId = String(id ?? '').trim()
  if (!pathId) throw new Error('缺少建站建议编号')
  const body = { progress_stage }
  if (public_reply !== undefined) body.public_reply = public_reply

  const data = await requestJson(`/api/collab/site-suggestions/${encodeURIComponent(pathId)}/progress`, {
    method: 'PATCH',
    body,
    actionLabel: '保存规划进度与公开回复',
    signal,
  })
  if (!data || typeof data !== 'object') throw new Error('建站建议进度响应格式无效')
  return data
}
