import assert from 'node:assert/strict'
import test from 'node:test'

import { fetchNearbyStations } from '../../frontend/src/features/map/api/mapData.js'

test('fetchNearbyStations 正确拼接查询参数并解析 PostGIS 响应', async () => {
  const originalFetch = globalThis.fetch
  let capturedUrl = ''
  globalThis.fetch = async (url) => {
    capturedUrl = String(url)
    return new Response(
      JSON.stringify({
        query_lng: 113.826,
        query_lat: 34.028,
        radius_m: 1500,
        public_only: true,
        total: 1,
        items: [
          {
            station_id: 'S001',
            name: '豫来电-奎楼商业街便民充电站',
            distance_m: 319.3,
            gun_count: 10,
            max_gun_power_kw: 120,
            public_access: true,
            lng: 113.828,
            lat: 34.029,
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  try {
    const res = await fetchNearbyStations({
      lng: 113.826,
      lat: 34.028,
      radiusM: 1500,
      limit: 5,
      publicOnly: true,
      region: 'zhengzhou_longzihu',
    })
    assert.ok(capturedUrl.startsWith('/api/stations/nearby?'))
    assert.ok(capturedUrl.includes('radius_m=1500'))
    assert.ok(capturedUrl.includes('limit=5'))
    assert.ok(capturedUrl.includes('public_only=true'))
    assert.ok(capturedUrl.includes('region=zhengzhou_longzihu'))
    assert.equal(res.total, 1)
    assert.equal(res.items[0].distance_m, 319.3)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fetchNearbyStations 在后端离线或数据库不可用时抛出明确中文错误', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('', { status: 502 })
    await assert.rejects(
      () => fetchNearbyStations({ lng: 113.826, lat: 34.028 }),
      /HTTP 502/,
    )

    globalThis.fetch = async () => new Response(
      JSON.stringify({ error: 'PostgreSQL 未配置 DB_PASSWORD' }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    )
    await assert.rejects(
      () => fetchNearbyStations({ lng: 113.826, lat: 34.028 }),
      /DB_PASSWORD/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
