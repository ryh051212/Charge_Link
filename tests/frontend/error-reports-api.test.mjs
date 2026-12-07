import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildErrorReportPairQrUrl,
  deleteErrorReport,
  ERROR_REPORT_STAGE_META,
  fetchErrorReportPairInfo,
  fetchErrorReports,
  fetchUnreadErrorReportCount,
  importBridgeErrorReports,
  markAllErrorReportsRead,
  openErrorReportEventStream,
  patchErrorReport,
  resetErrorReportPairToken,
  submitMobileErrorReport,
} from '../../frontend/src/features/auth/api/errorReportsApi.js'

test('errorReportsApi 完整封装移动端上报、未读计数、列表、更新、配对与删除请求', async () => {
  const calls = []
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body || null })
    if (url.includes('/unread-count')) {
      return { ok: true, status: 200, json: async () => ({ unread_count: 4 }) }
    }
    if (url.includes('/mark-all-read')) {
      return { ok: true, status: 200, json: async () => ({ marked_count: 4, unread_count: 0 }) }
    }
    if (url.includes('/pair-info')) {
      return { ok: true, status: 200, json: async () => ({ pair_token: 'CLVXPT', lan_ip: '10.250.1.117' }) }
    }
    if (url.includes('/pair-token/reset')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, pair_token: 'CL8899' }) }
    }
    if (url.includes('/import-bridge')) {
      return { ok: true, status: 200, json: async () => ({ imported_count: 2, unread_count: 3 }) }
    }
    if (options.method === 'POST') {
      return { ok: true, status: 201, json: async () => ({ id: 9, is_read: false, status: 'pending' }) }
    }
    if (options.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({ id: 9, is_read: true, status: 'resolved', dispatch_stage: 'RESOLVED' }) }
    }
    if (options.method === 'DELETE') {
      return { ok: true, status: 200, json: async () => ({ deleted: true, id: 9 }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ items: [{ id: 9 }], total: 1, unread_count: 1 }),
    }
  }

  try {
    assert.equal(ERROR_REPORT_STAGE_META.ACKED.label, 'PC已确认')
    assert.equal(await fetchUnreadErrorReportCount(), 4)
    const created = await submitMobileErrorReport({ station_name: '测试站', description: '枪头故障' })
    assert.equal(created.id, 9)
    const list = await fetchErrorReports({ status: 'pending', keyword: '测试' })
    assert.equal(list.unread_count, 1)
    const patched = await patchErrorReport(9, { dispatch_stage: 'RESOLVED' })
    assert.equal(patched.status, 'resolved')
    const marked = await markAllErrorReportsRead()
    assert.equal(marked.unread_count, 0)
    const pair = await fetchErrorReportPairInfo({ base: 'https://demo.trycloudflare.com' })
    assert.equal(pair.pair_token, 'CLVXPT')
    const reset = await resetErrorReportPairToken()
    assert.equal(reset.pair_token, 'CL8899')
    const imported = await importBridgeErrorReports()
    assert.equal(imported.imported_count, 2)
    assert.ok(buildErrorReportPairQrUrl('https://demo.trycloudflare.com', 3).includes('base=https'))
    const deleted = await deleteErrorReport(9)
    assert.equal(deleted.deleted, true)

    assert.ok(calls[0].url.includes('/api/error-reports/unread-count'))
    assert.equal(calls[1].url, '/api/mobile/error-reports')
    assert.equal(calls[1].method, 'POST')
    assert.ok(calls[2].url.includes('status=pending'))
    assert.equal(calls[3].method, 'PATCH')
    assert.equal(calls[4].method, 'POST')
    assert.ok(calls[5].url.includes('/api/error-reports/pair-info?base='))
    assert.equal(calls[6].url, '/api/error-reports/pair-token/reset')
    assert.equal(calls[7].url, '/api/error-reports/import-bridge')
    assert.equal(calls[8].method, 'DELETE')
  } finally {
    globalThis.fetch = origFetch
  }
})

test('openErrorReportEventStream 订阅并分发 SSE 事件且支持释放连接', () => {
  const origES = globalThis.EventSource
  const listeners = new Map()
  let closed = false

  class FakeEventSource {
    constructor(url, opts) {
      this.url = url
      this.opts = opts
    }
    addEventListener(name, fn) {
      listeners.set(name, fn)
    }
    removeEventListener(name) {
      listeners.delete(name)
    }
    close() {
      closed = true
    }
  }

  globalThis.EventSource = FakeEventSource
  const received = []
  try {
    const cleanup = openErrorReportEventStream({
      lastEventId: '5',
      onEvent: (name, payload, id) => received.push({ name, payload, id }),
    })
    assert.ok(listeners.has('fault.created'))
    listeners.get('fault.created')({ data: JSON.stringify({ unread_count: 2 }), lastEventId: '6' })
    assert.deepEqual(received, [{ name: 'fault.created', payload: { unread_count: 2 }, id: '6' }])
    cleanup()
    assert.equal(closed, true)
    assert.equal(listeners.size, 0)
  } finally {
    globalThis.EventSource = origES
  }
})
