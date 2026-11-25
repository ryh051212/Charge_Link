import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildServiceLiveStatusSnapshot,
  estimateStationLoadPct,
  formatStationShortTitle,
  parseOpeningHoursMask,
} from '../../frontend/src/features/service/models/serviceLiveStatus.js'

test('parseOpeningHoursMask parses 24h, partial range, approx hours, paused, and unknown formats', () => {
  const fullDay = parseOpeningHoursMask({ openingHours: '00:00-24:00', dailyOpenHours: 24, publicAccess: true })
  assert.equal(fullDay.known, true)
  assert.equal(fullDay.hours.filter(Boolean).length, 24)
  assert.equal(fullDay.displayLabel, '00:00–24:00')

  const morningToMidnight = parseOpeningHoursMask({ openingHours: '06:00-24:00', publicAccess: true })
  assert.equal(morningToMidnight.hours.slice(0, 6).every(v => v === false), true)
  assert.equal(morningToMidnight.hours.slice(6).every(v => v === true), true)

  const approx12 = parseOpeningHoursMask({ openingHours: '约 12h/日', dailyOpenHours: 12, publicAccess: true })
  assert.equal(approx12.hours.filter(Boolean).length, 12)
  assert.equal(approx12.hours[7], false)
  assert.equal(approx12.hours[8], true)
  assert.equal(approx12.hours[19], true)
  assert.equal(approx12.hours[20], false)

  const paused = parseOpeningHoursMask({ openingHours: '暂停开放', dailyOpenHours: 0, publicAccess: false })
  assert.equal(paused.isClosedAllDay, true)
  assert.equal(paused.hours.every(v => v === false), true)

  const unknown = parseOpeningHoursMask({ openingHours: null, dailyOpenHours: null, publicAccess: null })
  assert.equal(unknown.known, false)
  assert.equal(unknown.displayLabel, '未知')
  assert.equal(unknown.hours.every(v => v === null), true)
})

test('buildServiceLiveStatusSnapshot switches cleanly between district summary, open station, closed hour, and paused station', () => {
  const district = buildServiceLiveStatusSnapshot({
    dayType: 'weekday',
    activeHour: 9,
    selectedStation: null,
  })
  assert.equal(district.scope, 'district')
  assert.equal(district.currentLabel, '09:00')
  assert.equal(district.nextLabel, '10:00')
  assert.ok(district.currentLoadPct > 0 && district.nextLoadPct > 0)
  assert.equal(district.openingMask.hours.every(v => v === true), true)
  assert.equal(district.dcRow.slots.length, 6)
  assert.equal(district.acRow.slots.length, 4)
  assert.equal(district.warningThresholdPct, 85)
  assert.equal(district.chargingSummary.streamTag, '待接实时流')

  const openStation = buildServiceLiveStatusSnapshot({
    dayType: 'weekday',
    activeHour: 7,
    selectedStation: {
      id: 'st-1',
      name: '京能汽车充电站(得瑞充电站)',
      address: '文峰北路12号',
      statusKey: 'available',
      statusLabel: '公开可用（情景）',
      statusReason: '模拟公开可用',
      publicAccess: true,
      dcGuns: 12,
      acGuns: 4,
      dcGunRatedKw: 120,
      acGunRatedKw: 7,
      currentPeriodPrice: 1.01,
      openingHours: '08:30-18:30',
      dailyOpenHours: 10,
      availabilityRate: 0.9,
    },
  })
  // 07:00 尚未开门 → 当前负荷为 null（显示闭站），08:00 (+1h) 已开门 → nextLoadPct 有数值
  assert.equal(openStation.scope, 'station')
  assert.equal(openStation.title, '得瑞充电站 · 实时实况')
  assert.equal(openStation.currentLoadPct, null)
  assert.equal(openStation.badge.label, '闭站 · 非营业')
  assert.equal(openStation.dcRow.specLabel, '12枪·120kW')
  assert.equal(openStation.acRow.specLabel, '4枪·7kW')
  assert.equal(openStation.dcRow.slots.every(s => s.state === 'closed'), true)
  assert.match(openStation.entryText, /文峰北路12号 · 1\.01 元\/度/)
  assert.ok(openStation.nextLoadPct > 0)

  // 15:00 营业中：交直流枪位按负荷比例点亮 charging 与 idle
  const activeStation = buildServiceLiveStatusSnapshot({
    dayType: 'weekday',
    activeHour: 15,
    selectedStation: {
      id: 'st-1',
      name: '京能汽车充电站(得瑞充电站)',
      statusKey: 'available',
      statusLabel: '公开可用（情景）',
      statusReason: '模拟公开可用',
      publicAccess: true,
      dcGuns: 12,
      acGuns: 0,
      dcGunRatedKw: 120,
      openingHours: '08:30-18:30',
      dailyOpenHours: 10,
      availabilityRate: 0.9,
    },
  })
  assert.equal(activeStation.badge.label, '在服 · 高负荷')
  assert.ok(activeStation.dcRow.chargingGuns > 0)
  assert.equal(activeStation.acRow.specLabel, '0枪·无配置')
  assert.equal(activeStation.acRow.slots.every(s => s.state === 'empty'), true)

  const pausedStation = buildServiceLiveStatusSnapshot({
    dayType: 'weekday',
    activeHour: 10,
    selectedStation: {
      id: 'st-2',
      name: '某暂停站点',
      statusKey: 'unavailable',
      statusLabel: '暂停 / 非公开',
      statusReason: '暂停开放',
      accessPolicy: '暂停开放',
      publicAccess: false,
      openingHours: '暂停开放',
      dailyOpenHours: 0,
      availabilityRate: 0,
    },
  })
  assert.equal(pausedStation.currentLoadPct, null)
  assert.equal(pausedStation.nextLoadPct, null)
  assert.equal(pausedStation.badge.label, '闭站 · 暂停开放')
  assert.equal(formatStationShortTitle('  '), '未命名充电站')
  assert.equal(estimateStationLoadPct(null, 0.9), null)
  assert.equal(estimateStationLoadPct(80, 0.92), 80)
  assert.ok(estimateStationLoadPct(80, 0.86) > 80)
})
