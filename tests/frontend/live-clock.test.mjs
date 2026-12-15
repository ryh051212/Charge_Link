import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatLiveTrafficSummary,
  hourToTimePeriod,
  resolveBeijingTimeSnapshot,
} from '../../frontend/src/features/service/models/liveClock.js'

test('resolveBeijingTimeSnapshot 按北京时间准确映射工作日/周末与四时段', () => {
  // 2026-12-15（周二）21:05:09 北京时间 = 13:05:09 UTC
  const tueNight = resolveBeijingTimeSnapshot(new Date('2026-12-15T13:05:09Z'))
  assert.equal(tueNight.dayType, 'weekday')
  assert.equal(tueNight.timePeriod, 'night')
  assert.equal(tueNight.hour, 21)
  assert.equal(tueNight.minute, 5)
  assert.equal(tueNight.shortClockText, '21:05')
  assert.equal(tueNight.clockText, '21:05:09')

  // 2026-12-19（周六）09:30:00 北京时间 = 01:30:00 UTC
  const satMorning = resolveBeijingTimeSnapshot(new Date('2026-12-19T01:30:00Z'))
  assert.equal(satMorning.dayType, 'weekend')
  assert.equal(satMorning.timePeriod, 'morning')
  assert.equal(satMorning.hour, 9)
  assert.equal(satMorning.shortClockText, '09:30')

  assert.equal(hourToTimePeriod(0), 'early_morning')
  assert.equal(hourToTimePeriod(5), 'early_morning')
  assert.equal(hourToTimePeriod(6), 'morning')
  assert.equal(hourToTimePeriod(12), 'afternoon')
  assert.equal(hourToTimePeriod(18), 'night')
})

test('formatLiveTrafficSummary 区分瓦片兜底与高德 Web API 数值态势', () => {
  assert.match(formatLiveTrafficSummary({ ok: true, configured: false }), /瓦片/)
  const text = formatLiveTrafficSummary({
    ok: true,
    configured: true,
    status_label: '畅通',
    expedite_pct: 88.2,
    congested_pct: 9.5,
    blocked_pct: 2.3,
  })
  assert.equal(text, '高德实时路况 · 畅通 · 畅通 88.2% · 缓行 9.5% · 拥堵 2.3%')
})
