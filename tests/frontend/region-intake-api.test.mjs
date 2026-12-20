import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aiExtractRegionMeta,
  aiParseSimulationRequirement,
  buildIntakeDraft,
  collectDraftOfficialGis,
  createIntakeDraft,
  fetchManagedRegionsForReplace,
  fetchSourceProfile,
  geocodeRegionQuery,
  getIntakeTemplateUrl,
  prepareReplaceRegionDraft,
  saveDraftRegionMeta,
  saveSourceProfile,
  simulateDraftItem,
  skipDraftItem,
  uploadDraftItem,
  validateIntakeDraft,
} from '../../frontend/src/features/sites/api/regionIntakeApi.js'

test('regionIntakeApi 完整封装渠道配置、草稿、上传、模拟、体检与构建请求', async () => {
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    if (String(url).includes('/invalid')) {
      return {
        ok: false,
        status: 422,
        json: async () => ({ error: '自定义来源网址必须是有效的 http/https 地址' }),
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, draft_id: 'luoyang_01' }),
    }
  }

  try {
    assert.equal(getIntakeTemplateUrl('stations'), '/api/region-intake/templates/stations')

    await fetchSourceProfile()
    await saveSourceProfile({ official_domains: ['gov.cn'], custom_sources: [] })
    await createIntakeDraft({ region_query: '洛阳市洛龙区' })
    await saveDraftRegionMeta('luoyang_01', { ev_total_vehicles: 15000 })
    await uploadDraftItem('luoyang_01', 'boundary', { filename: 'boundary.geojson', content: '{}' })
    await simulateDraftItem('luoyang_01', 'pois', { profile: 'campus', count: 80 })
    await skipDraftItem('luoyang_01', 'buildings')
    await validateIntakeDraft('luoyang_01')
    await collectDraftOfficialGis('luoyang_01', { items: ['boundary', 'pois'], overwrite: true })
    await geocodeRegionQuery('洛阳市洛龙区')
    await aiExtractRegionMeta('luoyang_01', { urls: ['https://tjj.ly.gov.cn/2025.html'] })
    await aiParseSimulationRequirement('luoyang_01', 'stations', '生成20座快充站')
    await fetchManagedRegionsForReplace()
    await prepareReplaceRegionDraft('luoyang_luolong')
    await buildIntakeDraft('luoyang_01', { syncPostgis: true })

    assert.equal(calls.length, 15)
    assert.equal(calls[8].url, '/api/region-intake/drafts/luoyang_01/collect')
    assert.deepEqual(calls[8].body, { items: ['boundary', 'pois'], overwrite: true })
    assert.ok(calls[9].url.startsWith('/api/region-intake/geocode?query='))
    assert.equal(calls[10].url, '/api/region-intake/drafts/luoyang_01/ai-extract-meta')
    assert.equal(calls[11].url, '/api/region-intake/drafts/luoyang_01/items/stations/ai-parse-sim')
    assert.equal(calls[12].url, '/api/region-intake/managed-regions')
    assert.equal(calls[13].url, '/api/region-intake/managed-regions/luoyang_luolong/prepare-replace')
    assert.deepEqual(calls[14].body, { sync_postgis: true })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('regionIntakeApi 在后端返回 422 / 401 时透出可读中文错误', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: false,
    status: 422,
    json: async () => ({ error: '边界文件缺少有效 Polygon 要素' }),
  })

  try {
    await assert.rejects(
      () => uploadDraftItem('d1', 'boundary', { filename: 'b.geojson', content: '{}' }),
      /边界文件缺少有效 Polygon 要素/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
