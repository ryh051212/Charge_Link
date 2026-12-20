import test from 'node:test'
import assert from 'node:assert/strict'
import { dispatchTarget } from '../../frontend/src/features/inbox/models/dispatchTarget.js'
import { toMapCoordinate } from '../../frontend/src/features/map/config/basemaps.js'

test('调度落点只转换一次，保留站名及原坐标', () => {
  const station = Object.freeze({ name: '测试站', lng: 113.82, lat: 34.02 })
  const snapshot = dispatchTarget(station)
  assert.deepEqual(snapshot, { station_name: '测试站', gcj02: toMapCoordinate([113.82, 34.02], 'street') })
  assert.notDeepEqual(snapshot.gcj02, [station.lng, station.lat])
})

test('缺失、越界或无效坐标不产生目标', () => {
  for (const lng of [undefined, null, 0, NaN, Infinity, 181, '113.82']) {
    assert.deepEqual(dispatchTarget({ name: '测试站', lng, lat: 34.02 }), {})
  }
  assert.deepEqual(dispatchTarget(), {})
})
