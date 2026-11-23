import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  classifyServiceLoadLevel,
  normalizeHourIndex,
  SERVICE_LOAD_WARNING_PCT,
} from '../../frontend/src/features/service/models/serviceHourlyCurve.js'

test('buildServiceHourlySeries produces 24 hours with a shared weekday/weekend normalization peak', () => {
  const weekday = buildServiceHourlySeries('weekday')
  const weekend = buildServiceHourlySeries('weekend')

  assert.equal(weekday.hours.length, 24)
  assert.equal(weekend.hours.length, 24)
  assert.equal(weekday.warningThresholdPct, SERVICE_LOAD_WARNING_PCT)
  assert.equal(weekday.sharedPeakHundreds, weekend.sharedPeakHundreds)

  const combinedPeak = Math.max(weekday.peakHour.loadPct, weekend.peakHour.loadPct)
  assert.equal(combinedPeak, 92)

  for (const item of [...weekday.hours, ...weekend.hours]) {
    assert.ok(item.loadPct >= 0 && item.loadPct <= 100)
    assert.ok(['normal', 'caution', 'exceed'].includes(item.loadLevel))
  }
})

test('buildNextHourForecast integrates +1h trend and 15/30/45/60 minute interpolation steps', () => {
  const { hours } = buildServiceHourlySeries('weekday')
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
  const { hours } = buildServiceHourlySeries('weekday')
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
