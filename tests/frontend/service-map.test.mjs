import assert from 'node:assert/strict'
import test from 'node:test'
import { computed, effectScope, nextTick, ref } from 'vue'
import { useServiceMapLayers } from '../../frontend/src/features/service/composables/useServiceMapLayers.js'
import {
  classifyServiceStation,
  computePopoverWireLayout,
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

test('选址切入工作台并同步选站时，每个标记只更新一次，返回时仍遵守选址范围', async t => {
  const tab = ref('sites')
  const hasSavedRange = ref(false)
  const writes = []
  class Marker {
    on() {}
    show() { this.visible = true }
    hide() { this.visible = false }
    setOptions(options) { writes.push(options) }
  }
  let markers
  class OverlayGroup {
    constructor(items) { markers = items }
    hide() {}
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(SAMPLE_GEOJSON))
  const scope = effectScope()
  const layers = scope.run(() => useServiceMapLayers({
    getMap: () => ({ add() {}, remove() {} }),
    getAMap: () => ({ CircleMarker: Marker, OverlayGroup }),
    isUnmounted: () => false,
    isMonitoringTab: computed(() => tab.value === 'monitoring'),
    isSitesTab: computed(() => tab.value === 'sites'),
    isInboxTab: computed(() => tab.value === 'inbox'),
    getSiteSelectionContext: () => ({ hasSavedRange: hasSavedRange.value }),
    dayType: () => 'weekday',
    timePeriod: () => 'morning',
    activeMeasureTool: () => '',
    darkTheme: () => false,
    updateSelectedServiceStationProjection() {},
  }))
  t.after(() => {
    scope.stop()
    layers.dispose()
  })
  layers.stationsVisible.value = true
  await layers.loadWeiduStations()
  assert.equal(layers.stationsError.value, '')
  assert.equal(markers[0].visible, true)
  assert.equal(markers[1].visible, false)
  writes.length = 0
  tab.value = 'inbox'
  layers.selectedServiceStationId.value = 'st-open'
  await nextTick()
  assert.equal(writes.length, markers.length)
  assert.ok(writes[0].radius > writes[1].radius)
  assert.ok(markers.every(marker => marker.visible))
  tab.value = 'sites'
  hasSavedRange.value = true
  await nextTick()
  assert.ok(markers.every(marker => !marker.visible))
  hasSavedRange.value = false
  await nextTick()
  assert.equal(markers[0].visible, true)
})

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
  assert.deepEqual(summary.stations[2].scopeReviewFlags, ['重卡'])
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

test('computePopoverWireLayout computes cubic bezier wire from nearest card edge and hides when occluded or out of bounds', () => {
  const cardRect = { x: 640, y: 12, width: 272, height: 190 }
  const stageSize = { width: 960, height: 600 }

  // 站点位于浮窗左下方：应从浮窗左边缘 (x = 640) 引出平滑贝塞尔曲线
  const leftWire = computePopoverWireLayout({
    cardRect,
    targetPoint: { x: 320, y: 240 },
    stageSize,
  })
  assert.equal(leftWire.visible, true)
  assert.equal(leftWire.anchorX, 640)
  assert.equal(leftWire.tx, 320)
  assert.equal(leftWire.ty, 240)
  assert.match(leftWire.wirePath, /^M 640\.0 /)

  // 站点位于浮窗正下方：应从浮窗下边缘 (y = 202) 引出曲线
  const bottomWire = computePopoverWireLayout({
    cardRect,
    targetPoint: { x: 760, y: 420 },
    stageSize,
  })
  assert.equal(bottomWire.visible, true)
  assert.equal(bottomWire.anchorY, 202)

  // 站点刚好被拖拽后的浮窗本体遮住：隐藏电话线避免穿心
  const occluded = computePopoverWireLayout({
    cardRect,
    targetPoint: { x: 700, y: 100 },
    stageSize,
  })
  assert.equal(occluded.visible, false)

  // 缺失坐标或超出舞台范围：隐藏电话线
  assert.equal(computePopoverWireLayout({ cardRect, targetPoint: null, stageSize }).visible, false)
  assert.equal(computePopoverWireLayout({ cardRect, targetPoint: { x: -100, y: 200 }, stageSize }).visible, false)
})

test('刷新直达服务页时开启站点图层且不自动弹出默认泰森多边形', async () => {
  const { readFileSync } = await import('node:fs')
  const mapCardSource = readFileSync(new URL('../../frontend/src/features/map/components/DemandMapCard.vue', import.meta.url), 'utf8')

  assert.match(
    mapCardSource,
    /if \(isMonitoringTab\.value \|\| isInboxTab\.value\) \{[\s\S]*?if \(isMonitoringTab\.value\) \{[\s\S]*?savedDemandHexVisible = hexGridVisible\.value[\s\S]*?hexGridVisible\.value = false[\s\S]*?stationsVisible\.value = true/,
  )

  const polygonCalls = []
  class FakePolygon {
    constructor(opts) { polygonCalls.push(opts) }
    on() {}
  }
  class FakeOverlayGroup {
    constructor(items) { this.items = items }
  }
  const origFetch = globalThis.fetch
  globalThis.fetch = async () => Response.json({
    metadata: { scenarioKey: 'weekday_morning' },
    voronoi: {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: { stationId: 'st-auto', stationLng: 113.828, stationLat: 34.035, areaKm2: 0.65 },
        geometry: { type: 'Polygon', coordinates: [[[113.82, 34.03], [113.83, 34.03], [113.83, 34.04], [113.82, 34.03]]] },
      }],
    },
    stationServiceAreas: { type: 'FeatureCollection', features: [] },
  })
  const scope = effectScope()
  const layers = scope.run(() => useServiceMapLayers({
    getMap: () => ({ add() {}, remove() {} }),
    getAMap: () => ({ Polygon: FakePolygon, OverlayGroup: FakeOverlayGroup }),
    isUnmounted: () => false,
    isMonitoringTab: computed(() => true),
    isSitesTab: computed(() => false),
    isInboxTab: computed(() => false),
    dayType: () => 'weekday',
    timePeriod: () => 'morning',
    activeMeasureTool: () => '',
    darkTheme: () => false,
    updateSelectedServiceStationProjection() {},
  }))
  try {
    await layers.loadServiceVoronoiData()
    assert.equal(layers.activeSingleVoronoiId.value, '')
    assert.equal(polygonCalls.length, 0)
  } finally {
    globalThis.fetch = origFetch
    scope.stop()
    layers.dispose()
  }
})
