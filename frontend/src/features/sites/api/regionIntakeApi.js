// 新地区资料导入、渠道配置、透明模拟补齐与多城市 ETL 构建前端 API 封装（闭环 A）

const BASE_PATH = '/api/region-intake'

async function requestJson(url, options = {}) {
  let response
  try {
    response = await fetch(url, {
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...options,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    throw new Error('无法连接后端服务（请确认 FastAPI 服务已启动）')
  }

  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (!response.ok) {
    const message = payload?.error
      || payload?.detail
      || (response.status === 401 ? '登录会话已失效，请重新登录' : `请求失败（HTTP ${response.status}）`)
    const err = new Error(typeof message === 'string' ? message : `请求失败（HTTP ${response.status}）`)
    err.status = response.status
    err.payload = payload
    throw err
  }
  return payload
}

export function getIntakeTemplateUrl(itemKey) {
  return `${BASE_PATH}/templates/${encodeURIComponent(itemKey)}`
}

export function fetchSourceProfile({ signal } = {}) {
  return requestJson(`${BASE_PATH}/source-profile`, { method: 'GET', signal })
}

export function saveSourceProfile(profilePayload) {
  return requestJson(`${BASE_PATH}/source-profile`, {
    method: 'PUT',
    body: JSON.stringify(profilePayload),
  })
}

export function fetchIntakeDrafts({ signal } = {}) {
  return requestJson(`${BASE_PATH}/drafts`, { method: 'GET', signal })
}

export function createIntakeDraft(payload) {
  return requestJson(`${BASE_PATH}/drafts`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function fetchIntakeDraft(draftId, { signal } = {}) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}`, { method: 'GET', signal })
}

export function deleteIntakeDraft(draftId) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}`, { method: 'DELETE' })
}

export function saveDraftRegionMeta(draftId, metaPayload) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/region-meta`, {
    method: 'PUT',
    body: JSON.stringify(metaPayload),
  })
}

export function uploadDraftItem(draftId, itemKey, { filename, content, sourceUrl = '' }) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/items/${encodeURIComponent(itemKey)}/upload`, {
    method: 'POST',
    body: JSON.stringify({
      filename,
      content,
      source_url: sourceUrl || null,
    }),
  })
}

export function simulateDraftItem(draftId, itemKey, params) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/items/${encodeURIComponent(itemKey)}/simulate`, {
    method: 'POST',
    body: JSON.stringify(params || {}),
  })
}

export function skipDraftItem(draftId, itemKey) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/items/${encodeURIComponent(itemKey)}/skip`, {
    method: 'POST',
  })
}

export function validateIntakeDraft(draftId) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/validate`, {
    method: 'POST',
  })
}

export function collectDraftOfficialGis(draftId, { items = null, overwrite = false } = {}) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/collect`, {
    method: 'POST',
    body: JSON.stringify({
      items: Array.isArray(items) && items.length > 0 ? items : null,
      overwrite: Boolean(overwrite),
    }),
  })
}

export function geocodeRegionQuery(query, { signal } = {}) {
  const qs = new URLSearchParams({ query: String(query || '').trim() })
  return requestJson(`${BASE_PATH}/geocode?${qs.toString()}`, { method: 'GET', signal })
}

export function aiExtractRegionMeta(draftId, { urls = [], allowCustomUnlisted = false, signal } = {}) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/ai-extract-meta`, {
    method: 'POST',
    signal,
    body: JSON.stringify({
      urls,
      allow_custom_unlisted: Boolean(allowCustomUnlisted),
    }),
  })
}

export function aiParseSimulationRequirement(draftId, itemKey, requirement, { signal } = {}) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/items/${encodeURIComponent(itemKey)}/ai-parse-sim`, {
    method: 'POST',
    signal,
    body: JSON.stringify({ requirement }),
  })
}

export function fetchManagedRegionsForReplace({ signal } = {}) {
  return requestJson(`${BASE_PATH}/managed-regions`, { method: 'GET', signal })
}

export function prepareReplaceRegionDraft(regionId) {
  return requestJson(`${BASE_PATH}/managed-regions/${encodeURIComponent(regionId)}/prepare-replace`, {
    method: 'POST',
  })
}

export function buildIntakeDraft(draftId, { syncPostgis = false } = {}) {
  return requestJson(`${BASE_PATH}/drafts/${encodeURIComponent(draftId)}/build`, {
    method: 'POST',
    body: JSON.stringify({ sync_postgis: Boolean(syncPostgis) }),
  })
}
