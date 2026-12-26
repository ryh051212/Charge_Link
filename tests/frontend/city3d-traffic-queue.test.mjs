import assert from 'node:assert/strict'
import test from 'node:test'
import { buildQueueDay, buildLiveChargingStations3D } from '../../frontend/src/features/map/models/city3dStations.js'
import { stationSnapshot } from '../../frontend/src/features/map/models/city3dQueue.js'
import { buildServiceHourlySeries } from '../../frontend/src/features/service/models/serviceHourlyCurve.js'
import { buildTrafficPaths, carPose, MAX_CARS } from '../../frontend/src/features/map/models/city3dTraffic.js'
import { createTrafficLayer } from '../../frontend/src/features/map/models/trafficLayer.js'

const center = [113.83, 34.03]
const bounds = [113.82, 34.02, 113.84, 34.04]
const station = {
  id: 'test-day', coordinates: center, dcGuns: 10, acGuns: 2, availabilityRate: 0.92,
  siteCapacityLimitKw: 270, openingHours: '00:00-24:00',
}

test('分时快照可复现，排队时没有空枪，站牌、逐枪和汇总使用同一排程', () => {
  const stations = [station]
  // 排程只渲染一站，背景供给显式给出，避免把全区需求全部分配给这 12 把枪。
  const hours = day => buildServiceHourlySeries(day, { totalCapacityVehicles: 1800 }).hours
  const queueDay = buildQueueDay(stations, 'weekend', [], hours('weekend'))
  const day = queueDay.get(station.id)
  assert.equal(day.slots.length, 96)
  assert.deepEqual(day, buildQueueDay(stations, 'weekend', [], hours('weekend')).get(station.id))
  assert.notDeepEqual(day.slots, buildQueueDay(stations, 'weekday', [], hours('weekday')).get(station.id).slots)
  assert.ok(day.slots.some(slot => slot.waits.length >= 2))
  assert.ok(day.slots.some(slot => slot.waits.length === 0 && slot.waitMinutes > 0))
  assert.ok(day.slots[0].sessions.some(session => session.start < 0))
  for (let i = 0; i < day.slots.length; i++) {
    const snapshot = stationSnapshot(day, i)
    const power = snapshot.guns.reduce((sum, gun) => sum + (gun.actualPowerKw ?? 0), 0)
    assert.ok(power <= station.siteCapacityLimitKw + 1e-6)
    const scene = buildLiveChargingStations3D({
      stations, queueDay, dayType: 'weekend', activeHour: Math.floor(i / 4), minute: (i % 4) * 15,
    })
    const p = scene.stationPoints.features[0].properties
    assert.equal(p.occupiedGuns + p.freeGuns + p.occupiedOnlyGuns + p.faultGuns + p.offlineGuns, p.totalGuns)
    assert.equal(p.occupiedGuns, scene.details.filter(item => item.bayState === 'charging').length)
    assert.equal(p.occupiedGuns, scene.summary.totalChargingVehicles)
    assert.equal(p.queueVehicles, scene.summary.totalQueueVehicles)
    assert.equal(p.queueVehicles, day.slots[i].waits.length)
    if (p.freeGuns) assert.equal(p.waitMinutes, 0)
    if (!p.queueVehicles) continue
    assert.equal(p.freeGuns, 0)
    assert.equal(p.stateKey, 'congested')
    const queue = scene.details.filter(item => item.bayState === 'queue')
    assert.equal(queue.length, Math.min(4, p.queueVehicles))
    assert.deepEqual(queue.map(item => item.waitMinutes), snapshot.waits.slice(0, 4))
    assert.deepEqual(snapshot.waits, [...snapshot.waits].sort((a, b) => a - b))
    if (p.waitMinutes != null) assert.ok(snapshot.waits.at(-1) <= p.waitMinutes)
  }
})

test('闭站和跨午夜营业按分钟截断，重新开站时不保留上一班的队列', () => {
  const night = { ...station, openingHours: '22:30-06:15' }
  const { hours } = buildServiceHourlySeries('weekday', { totalCapacityVehicles: 1800 })
  const day = buildQueueDay([night], 'weekday', [], hours).get(night.id)
  assert.ok(day.slots[0].open && day.slots[24].open && day.slots[90].open)
  assert.equal(day.slots[90].waits.length, 0)
  for (const slot of day.slots.slice(25, 90)) {
    assert.equal(slot.open, false)
    assert.equal(slot.waitMinutes, null)
    assert.deepEqual(slot.waits, [])
    assert.deepEqual(slot.sessions, [])
  }
  // 任意营业时段的充电会话都必须满足 finish <= end 且输出功率有限大于 0
  for (const slot of day.slots) {
    for (const sess of slot.sessions) {
      if (!sess) continue
      assert.ok(sess.finish <= sess.end)
      assert.ok(Number.isFinite(sess.power) && sess.power > 0)
    }
  }
})

test('封枪、缺失枪数、暂停开放均不会产生虚假的零等待', () => {
  const single = { ...station, dcGuns: 1, acGuns: 0, availabilityRate: 1 }
  const report = { bay_sealed: true, station_id: single.id, bay_id: 'D01', status: 'pending', ticket_code: 'test-lock' }
  const queueDay = buildQueueDay([single], 'weekday', [report])
  const scene = buildLiveChargingStations3D({ stations: [single], queueDay })
  assert.equal(scene.details[0].bayState, 'locked')
  assert.equal(scene.details[0].ticketCode, 'test-lock')
  assert.equal(scene.stationPoints.features[0].properties.waitMinutes, null)
  for (const s of [{ id: 'missing' }, { ...single, publicAccess: false }, { ...single, availabilityRate: 0 }]) {
    const day = buildQueueDay([s], 'weekday').get(s.id)
    assert.ok(day.slots.every(slot => slot.waitMinutes === null && !slot.waits.length))
  }
})

function road(cls, oneway) {
  return {
    properties: { cls, oneway },
    geometry: { type: 'LineString', coordinates: [center, center, [113.833, 34.03], [113.833, 34.032]] },
  }
}

test('只沿机动车道靠右行驶，速度、往返方向、弯道及单行约束有效', () => {
  const features = ['path', 'footway', 'cycleway', 'standard_gauge', 'steps'].map(cls => road(cls))
  assert.deepEqual(buildTrafficPaths({ features }, center, bounds, 85, 36), [])
  features.push(road('secondary'))
  const cars = buildTrafficPaths({ features }, center, bounds, 85, 36)
  const forward = { ...cars[0], offset: 0 }
  const reverse = { ...cars.at(-1), offset: 0 }
  assert.ok(carPose(forward, 0).y < 0)
  assert.ok(Math.abs(carPose(forward, 1).x - 10) < 0.01)
  assert.ok(carPose(reverse, 1).y < carPose(reverse, 0).y)
  assert.ok(Math.abs(carPose(forward, 35).angle - Math.PI / 2) < 1e-6)
  assert.ok(cars.length > buildTrafficPaths({ features }, center, bounds, 10, 36).length)
  const oneWay = buildTrafficPaths({ features: [road('primary', '-1')] }, center, bounds, 75, 0)
  assert.ok(oneWay.length && oneWay.every(car => car.path.direction === -1))
  assert.deepEqual(carPose(oneWay[0], 0), carPose(oneWay[0], 10))
})

test('车流按视口筛选并限制实例数，无需绘制即可释放图层', () => {
  const roads = { features: Array(100).fill(road('primary')) }
  assert.deepEqual(buildTrafficPaths(roads, [114, 35], [113.99, 34.99, 114.01, 35.01], 100, 30), [])
  const cars = buildTrafficPaths(roads, center, bounds, 100, 30)
  assert.equal(cars.length, MAX_CARS)
  const layer = createTrafficLayer(assert.fail)
  layer.update({ x: 0, y: 0, meterInMercatorCoordinateUnits: () => 1e-8 }, cars, false, true)
  layer.onRemove()
})
