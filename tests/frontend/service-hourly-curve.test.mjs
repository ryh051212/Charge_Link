import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  classifyServiceLoadLevel,
  normalizeHourIndex,
  SERVICE_LOAD_WARNING_PCT,
} from '../../frontend/src/features/service/models/serviceHourlyCurve.js'

import { DEFAULT_EV_TOTAL_VEHICLES } from '../../frontend/src/features/map/models/gridDemand.js'
import { summarizeServiceStations } from '../../frontend/src/features/service/models/serviceMap.js'
import { applyServiceRestrictions } from '../../frontend/src/features/service/models/serviceCapacity.js'
import { buildService24hAnalytics, buildServiceLiveStatusSnapshot } from '../../frontend/src/features/service/models/serviceLiveStatus.js'

const supply = { totalCapacityVehicles: 1500 }
const station = {
  id: 'A', publicAccess: true, openingHours: '24h', gunCount: 20, dcGuns: 20, acGuns: 0,
  availabilityRate: 0.9, simultaneousFactor: 0.6, installedPowerKw: 2400, siteCapacityLimitKw: 1440,
}

test('逐小时供需比：增加 20 枪降低负荷，可用率、可靠度和运营封枪折减提高负荷', () => {
  const peak = (stations, reliabilityById) => buildServiceHourlySeries('weekday', { stations, reliabilityById }).peakHour.loadPct
  const before = peak([station])
  assert.equal(peak([station, { ...station, id: 'B' }]), before / 2)
  assert.equal(peak([{ ...station, availabilityRate: 0.45 }]), before * 2)
  assert.equal(peak([station], { A: 0.5 }), before * 2)
  const restricted = applyServiceRestrictions([{ ...station, effectiveGuns: 18 }], {
    stationImpactsById: { A: { serviceAffected: true, serviceCapacityFactor: 0.5 } },
  })
  assert.equal(peak(restricted), before * 2)
})

test('六小时供给与区域保有量按量纲换算，超载坐标轴覆盖主曲线与对比日', () => {
  const weekday = buildServiceHourlySeries('weekday', supply)
  assert.equal(weekday.hours.length, 24)
  assert.equal(weekday.warningThresholdPct, SERVICE_LOAD_WARNING_PCT)
  assert.ok(weekday.peakHour.loadPct > 100)
  assert.equal(weekday.peakHour.loadStatusLabel, '超载')
  assert.deepEqual(weekday.yTicks, [0, 30, 60, 90, 120])
  const scaled = buildServiceHourlySeries('weekday', { ...supply, evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 2 })
  for (const item of weekday.hours) {
    assert.equal(item.loadPct, item.totalVehicles / 250 * 100)
    assert.equal(scaled.hours[item.hour].loadPct, item.loadPct * 2)
  }
  const analytics = buildService24hAnalytics({ totalCapacityVehicles: 1600, showCompareDay: true })
  assert.ok(analytics.hours.some(h => h.compareLoadPct > 100))
  assert.ok(analytics.hours.every(h => h.loadPct < 100 && h.compareLoadPct <= analytics.yMax))
  assert.equal(analytics.yTicks.at(-1), analytics.yMax)
  assert.equal(buildService24hAnalytics({ totalCapacityVehicles: 1600 }).yMax, 100)
})

test('缺容量、无在服供给与跨时段缺口不插值、不补零，单小时缺数不抹去前一时刻', () => {
  for (const options of [{}, { stations: [] }, { stations: [{ ...station, simultaneousFactor: null }] }, { totalCapacityVehicles: 0 }]) {
    const curve = buildServiceHourlySeries('weekday', options)
    assert.equal(curve.peakHour, null)
    assert.ok(curve.hours.every(h => h.loadPct === null && h.loadLevel === 'unknown' && h.loadStatusLabel.includes('供给')))
    assert.equal(buildNextHourForecast(curve.hours, 9), null)
  }
  const hourlyCapacityVehicles = Array(24).fill(100)
  hourlyCapacityVehicles[10] = null
  const snap = buildServiceLiveStatusSnapshot({ activeHour: 9, hourlyCapacityVehicles })
  assert.ok(snap.currentLoadPct > 100)
  assert.equal(snap.nextLoadPct, null)
  const { hours } = buildServiceHourlySeries('weekday', { ...supply, timePeriod: 'morning' })
  assert.equal(hours[11].capacityVehicles, 250)
  assert.equal(hours[12].capacityVehicles, null)
  assert.equal(buildNextHourForecast(hours, 11), null)
})

test('S04 站表映射后可核算，不重复折减有效枪数，时间轴、对照线和实况一致', () => {
  const { stations } = summarizeServiceStations({ features: [{
    geometry: { coordinates: [113.8, 34] }, properties: {
      id: 'A', public_access: true, daily_open_hours: 24, gun_count: 20, effective_guns: 18,
      dc_guns: 20, ac_guns: 0, simultaneous_factor: 0.6, installed_power_kw: 2400,
      site_capacity_limit_kw: 1440, availability_rate: 0.9,
    },
  }] })
  assert.equal(stations[0].simultaneousFactor, 0.6)
  const options = { stations, reliabilityById: { A: 0.8 }, evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 0.5 }
  const row = buildService24hAnalytics(options).hours[9]
  assert.ok(Math.abs(row.capacityVehicles - 18 * 0.8 * 60 / 35 * 0.65 * 0.6 * 0.6) < 1e-10)
  assert.equal(row.loadPct, row.districtLoadPct)
  assert.equal(row.loadPct, buildServiceLiveStatusSnapshot(options).currentLoadPct)
})

test('buildNextHourForecast integrates +1h trend and 15/30/45/60 minute interpolation steps', () => {
  const { hours } = buildServiceHourlySeries('weekday', supply)
  const forecast = buildNextHourForecast(hours, 9)

  assert.ok(forecast)
  assert.equal(forecast.currentHour, 9)
  assert.equal(forecast.currentLabel, '09:00')
  assert.equal(forecast.nextHour, 10)
  assert.equal(forecast.nextLabel, '10:00')
  assert.equal(forecast.crossesMidnight, false)
  assert.equal(
    forecast.deltaLoadPct,
    Number((forecast.nextLoadPct - forecast.currentLoadPct).toFixed(1)),
  )

  assert.equal(forecast.stepPoints.length, 4)
  assert.deepEqual(
    forecast.stepPoints.map(pt => pt.offsetMinutes),
    [15, 30, 45, 60],
  )
  assert.equal(forecast.stepPoints[3].loadPct, forecast.nextLoadPct)
  assert.equal(forecast.stepPoints[3].label, '10:00')
})

test('buildNextHourForecast handles 23:00 midnight rollover and guards empty or out-of-range inputs', () => {
  const { hours } = buildServiceHourlySeries('weekday', supply)
  const midnight = buildNextHourForecast(hours, 23)

  assert.ok(midnight)
  assert.equal(midnight.currentHour, 23)
  assert.equal(midnight.nextHour, 0)
  assert.equal(midnight.crossesMidnight, true)
  assert.equal(midnight.nextLabel, '次日 00:00')

  assert.equal(buildNextHourForecast([], 9), null)
  assert.equal(normalizeHourIndex(-5), 0)
  assert.equal(normalizeHourIndex(29), 23)
  assert.equal(normalizeHourIndex('bad'), 0)

  assert.equal(classifyServiceLoadLevel(85).level, 'exceed')
  assert.equal(classifyServiceLoadLevel(75).level, 'caution')
  assert.equal(classifyServiceLoadLevel(74.9).level, 'normal')
})
