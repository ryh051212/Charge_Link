import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createPlan,
  deletePlan,
  fetchPlans,
  patchPlan,
} from '../../frontend/src/features/sites/api/plansApi.js'

// 轻量替换全局 fetch，测试完成后自动恢复，不向真实端口发网络请求
async function withMockFetch(handler, fn) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = handler
  try {
    await fn()
  } finally {
    globalThis.fetch = originalFetch
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body
    },
  }
}

test('fetchPlans builds query string with scenario, keyword, limit and offset', async () => {
  let capturedUrl = ''
  let capturedMethod = ''

  await withMockFetch(
    async (url, options) => {
      capturedUrl = String(url)
      capturedMethod = options.method
      return jsonResponse(200, { items: [{ id: 1, name: '西区补盲' }], total: 5, limit: 10, offset: 10 })
    },
    async () => {
      const result = await fetchPlans({
        scenario: 'weekday_night',
        keyword: '万达',
        limit: 10,
        offset: 10,
      })
      assert.equal(capturedMethod, 'GET')
      assert.equal(
        capturedUrl,
        '/api/plans?scenario=weekday_night&keyword=%E4%B8%87%E8%BE%BE&limit=10&offset=10',
      )
      assert.equal(result.total, 5)
      assert.equal(result.items.length, 1)
    },
  )
})

test('fetchPlans 按研究区筛选时把 region 放在查询串最前面，未传时省略该参数', async () => {
  let capturedUrl = ''

  await withMockFetch(
    async (url) => {
      capturedUrl = String(url)
      return jsonResponse(200, { items: [], total: 0, limit: 10, offset: 0 })
    },
    async () => {
      await fetchPlans({ region: 'zhengzhou_longzihu', scenario: 'weekday_morning' })
      assert.equal(capturedUrl, '/api/plans?region=zhengzhou_longzihu&scenario=weekday_morning&limit=10&offset=0')

      await fetchPlans({ region: '   ' })
      assert.equal(capturedUrl, '/api/plans?limit=10&offset=0')
    },
  )
})

test('createPlan, patchPlan and deletePlan send correct HTTP methods and JSON payloads', async () => {
  const calls = []

  await withMockFetch(
    async (url, options) => {
      calls.push({
        url: String(url),
        method: options.method,
        body: options.body ? JSON.parse(options.body) : null,
      })
      if (options.method === 'POST') return jsonResponse(201, { id: 7, name: '新方案' })
      if (options.method === 'PATCH') return jsonResponse(200, { id: 7, note: '已复核' })
      return jsonResponse(200, { deleted: true, id: 7 })
    },
    async () => {
      const created = await createPlan({ name: '新方案', max_stations: 3 })
      assert.equal(created.id, 7)

      const updated = await patchPlan(7, { note: '已复核' })
      assert.equal(updated.note, '已复核')

      const removed = await deletePlan(7)
      assert.equal(removed.deleted, true)
    },
  )

  assert.deepEqual(calls, [
    { url: '/api/plans', method: 'POST', body: { name: '新方案', max_stations: 3 } },
    { url: '/api/plans/7', method: 'PATCH', body: { note: '已复核' } },
    { url: '/api/plans/7', method: 'DELETE', body: null },
  ])
})

test('plansApi surfaces 503 error, 422 Pydantic validation detail, and 502 offline hint', async () => {
  await withMockFetch(
    async () => jsonResponse(503, { error: '未配置 DB_PASSWORD，请检查 backend/.env.local' }),
    async () => {
      await assert.rejects(
        () => fetchPlans(),
        /未配置 DB_PASSWORD/,
      )
    },
  )

  await withMockFetch(
    async () => jsonResponse(422, { detail: [{ loc: ['body', 'name'], msg: 'String should have at least 1 character' }] }),
    async () => {
      await assert.rejects(
        () => createPlan({ name: '' }),
        /参数 name 不合法/,
      )
    },
  )

  await withMockFetch(
    async () => ({
      ok: false,
      status: 502,
      async json() {
        throw new Error('not json')
      },
    }),
    async () => {
      await assert.rejects(
        () => deletePlan(1),
        /npm run dev:backend/,
      )
    },
  )
})
