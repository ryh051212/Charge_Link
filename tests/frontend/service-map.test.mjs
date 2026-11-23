import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyServiceStation,
  extractGeoJSONPolygonPaths,
  extractServiceStationDetail,
  searchServiceStations,
  summarizeServiceStations,
} from '../../frontend/src/features/service/models/serviceMap.js'

const SAMPLE_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.79, 34.05] },
      properties: {
        id: 'st-open',
        name: '京能汽车充电站(得瑞充电站)',
        address: '许昌市魏都区文峰路',
        inside_boundary: true,
        public_access: true,
        access_policy: '模拟公开可用',
        dc_guns: 12,
        ac_guns: 0,
        gun_count: 12,
        installed_power_kw: 1440,
        opening_hours: '00:00-24:00',
        availability_rate: 0.906,
        total_price_by_period: {
          early_morning: 0.72,
          morning: 1.01,
          afternoon: 1.11,
          night: 1.53,
        },
        is_simulated: true,
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.84, 34.03] },
      properties: {
        id: 'st-closed',
        name: '某内部专用站',
        inside_boundary: true,
        public_access: false,
        access_policy: '暂停开放',
        dc_guns: 0,
        ac_guns: 4,
        gun_count: 4,
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.91, 34.02] },
      properties: {
        id: 'st-outside',
        name: '建安区缓冲重卡站',
        inside_boundary: false,
        public_access: true,
        scope_review_flags: ['重卡'],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.82, 34.04] },
      properties: {
        id: 'st-unknown',
        name: '未核实状态站',
        inside_boundary: true,
        public_access: null,
      },
    },
  ],
}

test('classifyServiceStation and summarizeServiceStations distinguish available, unavailable, and review stations', () => {
  const available = classifyServiceStation(SAMPLE_GEOJSON.features[0])
  assert.equal(available.key, 'available')

  const unavailable = classifyServiceStation(SAMPLE_GEOJSON.features[1])
  assert.equal(unavailable.key, 'unavailable')

  const outside = classifyServiceStation(SAMPLE_GEOJSON.features[2])
  assert.equal(outside.key, 'review')

  const unknown = classifyServiceStation(SAMPLE_GEOJSON.features[3])
  assert.equal(unknown.key, 'review')

  const summary = summarizeServiceStations(SAMPLE_GEOJSON, 'afternoon')
  assert.deepEqual(summary.counts, {
    total: 4,
    available: 1,
    unavailable: 1,
    review: 2,
    insideBoundary: 3,
    outsideBoundary: 1,
  })

  // 缺失与零值必须区分：第一座站 acGuns 为 0（不是 null），第二座站 dcGuns 为 0，第四座站功率为 null
  assert.equal(summary.stations[0].acGuns, 0)
  assert.equal(summary.stations[0].currentPeriodPrice, 1.11)
  assert.equal(summary.stations[3].installedPowerKw, null)
  assert.equal(summary.stations[3].currentPeriodPrice, null)
})

test('extractServiceStationDetail guards invalid coordinates and searchServiceStations matches by name or address', () => {
  assert.equal(extractServiceStationDetail({ type: 'Feature', geometry: null, properties: {} }), null)
  assert.equal(extractServiceStationDetail({ type: 'Feature', geometry: { type: 'Point', coordinates: ['bad', 34] } }), null)

  const { stations } = summarizeServiceStations(SAMPLE_GEOJSON, 'morning')
  const byName = searchServiceStations(stations, '京能', 5)
  assert.equal(byName.length, 1)
  assert.equal(byName[0].id, 'st-open')

  const byAddr = searchServiceStations(stations, '文峰路', 5)
  assert.equal(byAddr.length, 1)
  assert.equal(searchServiceStations(stations, '   ', 5).length, 0)
})

test('extractGeoJSONPolygonPaths extracts Polygon and MultiPolygon ring lists cleanly', () => {
  const fc = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [[[113.8, 34.0], [113.9, 34.0], [113.9, 34.1], [113.8, 34.0]]],
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [[[113.7, 34.0], [113.75, 34.0], [113.75, 34.05], [113.7, 34.0]]],
          ],
        },
      },
    ],
  }
  const paths = extractGeoJSONPolygonPaths(fc)
  assert.equal(paths.length, 2)
})
