// 新增选址方案库前端请求模块（对接 FastAPI + PostgreSQL /api/plans CRUD 接口）
// 约定：所有请求都使用相对路径 /api/plans，由 Vite 开发代理自动转发到 http://127.0.0.1:8000。

// 从非 2xx 响应中尽量提取人类可读的中文错误信息：
// 1. 优先读取后端统一约定的 payload.error（404 / 503 / 500）
// 2. 兼容 FastAPI Pydantic 422 校验错误（payload.detail）
// 3. 代理连不上后端（502）或返回非 JSON 时给出明确操作提示
async function extractApiErrorMessage(response, actionLabel) {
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
      const msg = first?.msg || '参数格式不正确'
      detail = field ? `参数 ${field} 不合法：${msg}` : msg
    }
  } catch {
    // 响应体不是合法 JSON 时保留 HTTP 状态码提示
  }

  return `${actionLabel}失败（${detail}）`
}

// 查询已保存的选址方案列表（支持按研究区、情景筛选、关键词模糊搜索与分页）
export async function fetchPlans(
  { region = '', scenario = '', keyword = '', limit = 10, offset = 0, signal } = {},
) {
  const params = new URLSearchParams()
  if (region && String(region).trim()) {
    params.set('region', String(region).trim())
  }
  if (scenario && String(scenario).trim()) {
    params.set('scenario', String(scenario).trim())
  }
  if (keyword && String(keyword).trim()) {
    params.set('keyword', String(keyword).trim())
  }
  params.set('limit', String(limit))
  params.set('offset', String(offset))

  const response = await fetch(`/api/plans?${params.toString()}`, {
    method: 'GET',
    signal,
    headers: { Accept: 'application/json' },
  })

  if (!response.ok) {
    throw new Error(await extractApiErrorMessage(response, '加载方案列表'))
  }

  const data = await response.json()
  if (!data || !Array.isArray(data.items) || typeof data.total !== 'number') {
    throw new Error('方案列表响应格式无效：缺少 items 或 total 字段')
  }
  return data
}

// 保存一条新的选址方案到 PostgreSQL（后端成功返回 HTTP 201）
export async function createPlan(planInput, { signal } = {}) {
  const response = await fetch('/api/plans', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(planInput),
  })

  if (!response.ok) {
    throw new Error(await extractApiErrorMessage(response, '保存选址方案'))
  }

  return response.json()
}

// 局部更新单条选址方案（PATCH：只发送要修改的字段，如 { note: "已复核" }）
export async function patchPlan(planId, updates, { signal } = {}) {
  const response = await fetch(`/api/plans/${encodeURIComponent(String(planId))}`, {
    method: 'PATCH',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(updates),
  })

  if (!response.ok) {
    throw new Error(await extractApiErrorMessage(response, '更新选址方案'))
  }

  return response.json()
}

// 按主键 ID 删除单条选址方案
export async function deletePlan(planId, { signal } = {}) {
  const response = await fetch(`/api/plans/${encodeURIComponent(String(planId))}`, {
    method: 'DELETE',
    signal,
    headers: { Accept: 'application/json' },
  })

  if (!response.ok) {
    throw new Error(await extractApiErrorMessage(response, '删除选址方案'))
  }

  return response.json()
}
