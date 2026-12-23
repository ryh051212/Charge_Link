import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_UTILIZATION_FACTOR,
  computeStationServiceCapacity,
  computeStationHourlyCapacity,
  computeDistrictServiceCapacity,
} from '../../frontend/src/features/service/models/serviceCapacity.js'

const station = Object.freeze({
  id: 'A', insideBoundary: true, publicAccess: true, openingHours: '00:00-24:00',
  gunCount: 4, effectiveGuns: 4, dcGuns: 4, acGuns: 0, availabilityRate: 0.9,
  simultaneousFactor: 1, installedPowerKw: 400, siteCapacityLimitKw: 400,
})
const sixPerGun = { utilizationFactor: 35 / 60 }
const capacity = (fields, options) => computeStationServiceCapacity({ ...station, ...fields }, options)
const near = (actual, expected) => {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10, `${actual} ≠ ${expected}`)
}

test('手算：单枪 6 辆/时段，小站 24、大站 120，同分 30 辆时分别负荷 125% 与 25%', () => {
  const large = { ...station, id: 'B', gunCount: 20, effectiveGuns: 20, dcGuns: 20 }
  const district = computeDistrictServiceCapacity([station, large], sixPerGun)
  const [a, b] = district.stationCapacities
  assert.equal(a.capacityBreakdown.vehiclesPerGun, 6)
  assert.equal(a.capacityVehicles, 24)
  assert.equal(b.capacityVehicles, 120)
  assert.equal(30 / a.capacityVehicles * 100, 125)
  assert.equal(30 / b.capacityVehicles * 100, 25)
  assert.equal(district.totalCapacityVehicles, 144)
  assert.deepEqual(district.hourlyCapacityVehicles, Array(24).fill(24))
  assert.deepEqual(a.missingFields, [])
  assert.equal(a.estimated, false)
})

test('按 DC/AC 单枪周转量加权，同时系数与配变比例各作用一次，配变富余不放大', () => {
  assert.equal(DEFAULT_UTILIZATION_FACTOR, 0.65)
  near(capacity({}).capacityVehicles, 4 * 360 / 35 * 0.65)
  near(capacity({ dcGuns: 0, acGuns: 4 }).capacityVehicles, 4 * 2.6)
  const mixed = capacity({ dcGuns: 1, acGuns: 3, simultaneousFactor: 0.8, siteCapacityLimitKw: 200 })
  const details = mixed.capacityBreakdown
  assert.equal(details.dcShare, 0.25)
  assert.equal(details.acShare, 0.75)
  assert.equal(details.powerLimitFactor, 0.5)
  near(mixed.capacityVehicles, (360 / 35 + 3 * 360 / 90) * 0.65 * 0.8 * 0.5)
  assert.equal(capacity({ siteCapacityLimitKw: 800 }, sixPerGun).capacityVehicles, 24)
})

test('优先实有有效枪，不重复扣可用率；缺枪时按可用率或中性先验估算并留痕', () => {
  const known = capacity({ availabilityRate: null, gunCount: null }, sixPerGun)
  assert.equal(known.capacityVehicles, 24)
  assert.equal(known.estimated, false)
  assert.deepEqual(known.missingFields, [])
  const estimated = capacity({ effectiveGuns: null, availabilityRate: 0.75 }, sixPerGun)
  assert.equal(estimated.capacityBreakdown.effectiveGuns, 3)
  assert.equal(estimated.estimated, true)
  assert.deepEqual(estimated.missingFields, ['effectiveGuns'])
  assert.equal(estimated.capacityVehicles, 18)
  const prior = capacity({ effectiveGuns: null, availabilityRate: null }, sixPerGun)
  assert.equal(prior.estimated, true)
  assert.equal(prior.capacityBreakdown.availabilityRate, 0.92)
  assert.deepEqual(prior.missingFields, ['effectiveGuns', 'availabilityRate'])
  near(prior.capacityVehicles, 24 * 0.92)
})

test('缺有效枪与总枪、交直流、并发、配变、公开性或时间均保留 null，非法输入不冒充零', () => {
  for (const fields of [
    { effectiveGuns: null, gunCount: null }, { dcGuns: null }, { acGuns: undefined },
    { simultaneousFactor: null }, { installedPowerKw: null }, { siteCapacityLimitKw: null },
    { openingHours: null }, { publicAccess: null }, { simultaneousFactor: 1.2 },
    { effectiveGuns: NaN }, { siteCapacityLimitKw: -1 }, { installedPowerKw: Infinity },
    { effectiveGuns: null, availabilityRate: 2 },
  ]) {
    const result = capacity(fields)
    assert.equal(result.capacityVehicles, null)
    assert.deepEqual(result.hourlyCapacityVehicles, Array(24).fill(null))
    for (const key of Object.keys(fields)) assert.ok(result.missingFields.includes(key), key)
  }
  assert.equal(computeStationServiceCapacity(null).capacityVehicles, null)
  for (const options of [{ utilizationFactor: null }, { reliabilityFactor: NaN }, { timePeriod: 'invalid' }]) {
    assert.equal(capacity({}, options).capacityVehicles, null)
  }
})

test('真实零枪、零可用率、零同时系数、零配变或零利用率均返回已知零', () => {
  for (const fields of [
    { effectiveGuns: 0 }, { effectiveGuns: null, availabilityRate: 0 },
    { effectiveGuns: null, gunCount: 0, dcGuns: 0 }, { simultaneousFactor: 0 },
    { siteCapacityLimitKw: 0 }, { installedPowerKw: 0 },
  ]) assert.equal(capacity(fields).capacityVehicles, 0)
  assert.equal(capacity({}, { utilizationFactor: 0 }).capacityVehicles, 0)
})

test('暂停、非公开、边界外与范围待核站不贡献区内供给，闭站优先于参数缺失', () => {
  for (const fields of [
    { publicAccess: false }, { statusKey: 'unavailable' }, { openingHours: '暂停开放' },
    { accessPolicy: '暂停开放' }, { dailyOpenHours: 0 }, { insideBoundary: false },
    { scopeReviewFlags: ['公交'] }, { statusKey: 'review' },
  ]) {
    const row = capacity({ ...fields, effectiveGuns: null, gunCount: null })
    assert.equal(row.capacityVehicles, 0)
    assert.equal(row.capacityBreakdown.openFraction, 0)
    assert.ok(row.capacityBreakdown.exclusionReason)
    assert.deepEqual(row.hourlyCapacityVehicles, Array(24).fill(0))
  }
})

test('跨夜及半小时按实际重叠折算；两日型四时段均等于对应六小时之和', () => {
  const overnight = { ...station, openingHours: '21:30–02:15' }
  const hours = computeStationHourlyCapacity(overnight, sixPerGun)
  assert.deepEqual(hours, [4, 4, 1, ...Array(18).fill(0), 2, 4, 4])
  const periods = ['early_morning', 'morning', 'afternoon', 'night']
  for (const dayType of ['weekday', 'weekend']) {
    for (const [i, timePeriod] of periods.entries()) {
      const row = computeStationServiceCapacity(overnight, { ...sixPerGun, dayType, timePeriod })
      const sum = hours.slice(i * 6, i * 6 + 6).reduce((n, x) => n + x, 0)
      near(row.capacityVehicles, sum)
      near(row.capacityBreakdown.openFraction, sum / 24)
      assert.equal(row.estimated, false)
    }
  }
})

test('约 12h/日按已有掩码从 8 点推断；明确 24h 不标推断', () => {
  const inferred = capacity({ openingHours: '约 12h/日' }, sixPerGun)
  assert.equal(inferred.estimated, true)
  assert.equal(inferred.capacityBreakdown.isWindowInferred, true)
  assert.equal(inferred.capacityBreakdown.openHours, 4)
  assert.equal(inferred.capacityVehicles, 16)
  assert.equal(capacity({ openingHours: null, dailyOpenHours: 24 }).estimated, false)
})

test('可靠度按站传入，缺历史取 1，越界钳至 [0.2, 1]，保留 S04 原始字段', () => {
  const raw = { properties: {
    id: 'B', public_access: true, opening_hours: '24h', effective_guns: 4, dc_guns: 4,
    ac_guns: 0, simultaneous_factor: 1, installed_power_kw: 400, site_capacity_limit_kw: 400,
  } }
  const result = computeDistrictServiceCapacity([station, raw], { ...sixPerGun, longReliabilityById: { B: 0.5 } })
  assert.equal(result.stationCapacities[1].stationId, 'B')
  assert.equal(result.totalCapacityVehicles, 36)
  assert.equal(result.hourlyCapacityVehicles[0], 6)
  near(capacity({}, { ...sixPerGun, reliabilityFactor: 0 }).capacityVehicles, 4.8)
  assert.equal(capacity({}, { ...sixPerGun, reliabilityFactor: 1.5 }).capacityVehicles, 24)
})

test('全区已知小计不冒充总量；缺枪站只影响营业小时，未加载站表与空表不同', () => {
  const incomplete = { ...station, id: 'B', openingHours: '07:00-08:00', gunCount: null, effectiveGuns: null }
  const district = computeDistrictServiceCapacity([station, incomplete], sixPerGun)
  assert.equal(district.unknownStationCount, 1)
  assert.equal(district.knownCapacityVehicles, 24)
  assert.equal(district.totalCapacityVehicles, null)
  assert.equal(district.hourlyCapacityVehicles[7], null)
  assert.equal(district.hourlyCapacityVehicles[8], 4)
  assert.equal(computeDistrictServiceCapacity([incomplete], { timePeriod: 'night' }).totalCapacityVehicles, 0)
  assert.equal(computeDistrictServiceCapacity(null).totalCapacityVehicles, null)
  assert.equal(computeDistrictServiceCapacity([]).totalCapacityVehicles, 0)
})
