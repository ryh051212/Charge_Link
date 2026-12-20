import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import { useDemandMapLayers } from '../../frontend/src/features/map/composables/useDemandMapLayers.js'
import { useStationReliability } from '../../frontend/src/features/inbox/composables/useStationReliability.js'
import { matchStationToRecord } from '../../frontend/src/features/service/composables/useMobileCollabState.js'
import {
  arrivalRisk, mergeReliabilityEvents, reliabilityFactor, scoreNetwork, scoreStation, timeSlot,
} from '../../frontend/src/features/inbox/models/stationReliability.js'
import { arrivalDecision, recommend } from '../../frontend/src/features/inbox/models/arrivalDecision.js'
import { computeStationOperationalImpact } from '../../frontend/src/features/inbox/models/operationalImpactStandard.js'
import { compareReliability } from '../../frontend/src/features/sites/models/reliabilitySensitivity.js'

const now = Date.parse('2026-12-18T08:10:00+08:00')
const hour = 3600000
const day = 24 * hour
const ago = days => new Date(now - days * day).toISOString()
const record = (days, extra = {}) => ({
  station_id: 'B', bay_id: 'DC-03', category: 'device_fault', verified: true, created_at: ago(days), ...extra,
})
const score = (rows, guns = 6, options) => scoreStation(mergeReliabilityEvents(rows, now), guns, now, options)

test('同站同枪按首报两小时归并，独立设备提升置信度，误报、错误枪号和未来事件排除', () => {
  const first = record(1, { verified: false, device_key: 1 })
  const second = { ...first, bay_id: 'D3', created_at: ago(23 / 24) }
  assert.equal(score([first, second]).equipment, score([first]).equipment)
  const events = mergeReliabilityEvents([
    { ...second, device_key: 2 }, first, { ...second, created_at: ago(22 / 24) },
    record(2, { status: 'rejected' }), record(4, { uploadIssue: { code: 'wrong_bay' } }),
    record(-1), record(0, { created_at: null }), record(1, { station_id: 'A' }),
  ], now)
  assert.deepEqual(events.map(e => e.confidence), [0.75, 1, 0.35])
  assert.equal(score([record(30)]).equipment, 76)
  assert.equal(score([record(30, { resolved: true })]).equipment, 76)
  assert.equal(score([record(1, { accepted_at: ago(20 / 24) })], 6, { halfLifeDays: Infinity }).equipment, 74)
})

test('手算 A 大站与 C 冷启动，物理封枪乘设备系数，秩序不削弱能力', () => {
  const reports = Array.from({ length: 5 }, (_, device_key) => record(1, {
    verified: false, device_key, accepted_at: device_key ? null : ago(22 / 24),
  }))
  const a = score([...reports, record(0, { bay_id: 'DC-18' })], 36, { halfLifeDays: Infinity })
  assert.deepEqual([a.equipment, a.slots.早高峰, Number(a.factor.toFixed(3)), a.eventCount], [76.5, 76.5, 0.965, 2])
  const impact = computeStationOperationalImpact({ station: { id: 'A', totalGuns: 36 }, fault: 1 }, { reliability: a })
  assert.equal(impact.capacityLabel, '93.8%')
  const c = score([], 8)
  assert.deepEqual([c.equipment, c.insufficient, c.factor, c.longFactor], [80, true, 1, 1])
  const blocked = score([record(0, { category: 'occupied' })])
  assert.deepEqual([blocked.order, blocked.equipment, blocked.factor, blocked.longFactor], [72, 80, 1, 1])
  assert.equal(arrivalRisk(blocked, now).riskMinutes, 0.9)
  assert.deepEqual([0, 40, 60, 80, 100].map(reliabilityFactor), [0.2, 0.5, 0.8, 1, 1])
})

test('手算 B 的复发和通勤广义耗时，短期三次不满足选址门槛', () => {
  const b = score([record(0), record(3, { accepted_at: ago(1) }), record(6, { accepted_at: ago(4) })],
    6, { halfLifeDays: Infinity })
  assert.deepEqual([b.equipment, b.factor, b.slots.早高峰, b.slots.平峰, b.longFactor], [48, 0.62, 41.6, 80, 1])
  assert.equal(arrivalRisk(b, now).riskMinutes, 11.4)
  const source = { station: { id: 'B', lng: 113, lat: 34 },
    bays: [{ kind: 'dc', bayCode: 'DC-03' }, { kind: 'dc', st: 'charging', remainingMinutes: 6 }] }
  const { stay } = arrivalDecision(source, [], { bay_id: 'D3' }, { now, scores: { B: b } })
  assert.equal(stay.total, 17.4)
  assert.ok(stay.warning)
  assert.equal(recommend(stay, { total: 9, risk: 'low' }), 'transfer')
  assert.equal(timeSlot(now + hour * 2), '平峰')
  for (const [points, minutes] of [[75, 0], [70, 1.5], [55, 6], [50, 8]]) {
    assert.equal(arrivalRisk({ slots: { 早高峰: points }, order: 80 }, now).riskMinutes, minutes)
  }
})

test('连续低分、核实数、慢修同时达标才折减，期间回升与旧单未知耗时不算', () => {
  const rows = [66, 64, 62, 60, 53, 42, 31, 20, 10, 3].map(days => record(days))
  assert.ok(score(rows).longFactor < 1)
  assert.equal(score(rows.slice(5)).longFactor, 1)
  assert.equal(score(rows.map(r => ({ ...r, verified: false }))).longFactor, 1)
  assert.equal(score(rows.map(r => ({ ...r, resolved: true }))).longFactor, 1)
  assert.equal(score(rows.filter((_, i) => i < 4 || i > 6)).longFactor, 1)
  assert.equal(score(rows.map(r => ({ ...r, accepted_at: new Date(Date.parse(r.created_at) + hour).toISOString() }))).longFactor, 1)
})

test('同名站不串单，L5 使用完整站表，同分并列，单项变化可改变排序', () => {
  const stations = [{ id: 'A', name: '同名', gunCount: 12 }, { id: 'B', name: '同名', gunCount: 6 }]
  const rows = [record(0, { station_id: 'A' }), record(22), record(0, { station_id: '', station_name: '同名' })]
  const scores = scoreNetwork(stations, rows, now)
  assert.equal(scores.A.eventCount, 1)
  assert.equal(scores.B.eventCount, 1)
  assert.equal(compareReliability(stations, [], now).rows.some(row => row.changed), false)
  assert.ok(compareReliability(stations, rows, now).rows.some(row => row.changed === 2))
})

test('车主短编号与 S04 同站同枪只扣一次，商场相同的其他运营站不受影响', () => {
  const xpeng = { id: 'amap:B0IAFZ7NQR', name: '小鹏超充许昌亨源通世纪广场', gunCount: 4 }
  const other = { id: 'amap:B0K13LUMOR', name: '极氪能源许昌亨源通世纪广场', gunCount: 4 }
  const report = record(0, { station_id: 'xpeng', station_name: '小鹏超充 · 亨源通世纪广场' })
  assert.ok(matchStationToRecord(xpeng, report))
  assert.equal(matchStationToRecord(other, report), false)
  const scores = scoreNetwork([other, xpeng], [report, record(0, { station_id: xpeng.id, bay_id: 'D03' })], now)
  assert.equal(scores[xpeng.id].equipment, 70)
  assert.equal(scores[other.id].equipment, 80)
})

test('历史请求切区取消、迟到保护、失败回退、退出清空和卸载回收', async t => {
  const pending = []
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise(resolve => pending.push({ signal, resolve })))
  const scope = effectScope()
  t.after(() => scope.stop())
  const user = ref({ username: 'test' })
  const epoch = ref(0)
  const model = scope.run(() => useStationReliability(ref([{ id: 'B', gunCount: 6 }]), user, epoch, ref('')))
  const settle = () => new Promise(resolve => setImmediate(resolve))
  epoch.value++
  await nextTick()
  assert.equal(pending[0].signal.aborted, true)
  pending[1].resolve(Response.json([record(1, { created_at: new Date(Date.now() - day).toISOString() })]))
  await settle()
  pending[0].resolve(Response.json([]))
  await settle()
  assert.equal(model.scores.value.B.eventCount, 1)
  model.refresh()
  await nextTick()
  pending[2].resolve(Response.json({}, { status: 503 }))
  await settle()
  assert.equal(model.status.value, 'error')
  assert.equal(model.scores.value.B.equipment, 80)
  model.refresh()
  await nextTick()
  pending[3].resolve(Response.json([record(1)]))
  await settle()
  assert.equal(model.status.value, 'ready')
  user.value = null
  await nextTick()
  assert.deepEqual(model.reports.value, [])
  user.value = { username: 'next' }
  await nextTick()
  scope.stop()
  assert.ok(pending.at(-1).signal.aborted)
})

test('14 天边界复发只作用于相同枪位与类别，未验收不触发复发', () => {
  const fixed = record(16, { accepted_at: ago(14) })
  const last = extra => mergeReliabilityEvents([fixed, record(0, extra)], now).at(-1)
  assert.equal(last({}).recurrent, true)
  assert.equal(last({ bay_id: 'AC-03' }).recurrent, false)
  assert.equal(last({ category: 'offline' }).recurrent, false)
  assert.equal(mergeReliabilityEvents([record(1), record(0)], now).at(-1).recurrent, false)
  assert.equal(mergeReliabilityEvents([record(18, { accepted_at: ago(15) }), record(0)], now).at(-1).recurrent, false)
})

test('外部底图不可用时仍计算本地需求，网格统计与选址使用同一基准', async t => {
  const boundary = { type: 'Polygon', coordinates: [[[113, 34], [113.02, 34], [113.02, 34.02], [113, 34.02], [113, 34]]] }
  const point = { type: 'Point', coordinates: [113.01, 34.01] }
  t.mock.method(globalThis, 'fetch', async url => Response.json({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: url.includes('boundary') ? boundary : point, properties: { category: 'residential' } }],
  }))
  const scope = effectScope()
  t.after(() => scope.stop())
  const layers = scope.run(() => useDemandMapLayers({
    getMap: () => null, getAMap: () => null, isUnmounted: () => false, selectedGrid: () => null,
    dayType: () => 'weekday', timePeriod: () => 'morning', rawStationsWgs84: ref(null),
  }))
  await Promise.all([layers.loadWeiduBoundary(), layers.loadWeiduPois()])
  assert.equal(layers.boundaryError.value, '')
  assert.equal(layers.poiError.value, '')
  assert.ok(layers.hexGridStats.value.cellCount > 0)
  assert.equal(layers.siteAnalysis.value.demandSnapshot, layers.demandSnapshot.value)
  assert.ok(layers.demandSnapshot.value.poisLoaded)
  layers.dispose()
  assert.equal(layers.siteAnalysis.value.demandSnapshot, null)
})
