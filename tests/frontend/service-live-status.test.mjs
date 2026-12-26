import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildService24hAnalytics,
  buildServiceLiveStatusSnapshot,
  estimateStationLoadPct,
  estimateStationQueueMetrics,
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
    totalCapacityVehicles: 1920,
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
  // 全区视图在充车辆数与在充枪数严格 1:1 一致，并单独保留本小时启动车次，杜绝「少车占多枪」矛盾
  assert.equal(district.chargingSummary.currentChargingVehicles, district.chargingSummary.chargingGuns)
  assert.ok(district.chargingSummary.hourlyStartVehicles > 0)
  assert.match(district.chargingSummary.headlineText, /本时启动 \d+ 车次/)

  const openStation = buildServiceLiveStatusSnapshot({
    totalCapacityVehicles: 1920,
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
      effectiveGuns: 14.4, simultaneousFactor: 0.6, installedPowerKw: 1468, siteCapacityLimitKw: 880,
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
    totalCapacityVehicles: 1920,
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
      effectiveGuns: 10.8, simultaneousFactor: 0.6, installedPowerKw: 1440, siteCapacityLimitKw: 864,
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
  assert.equal(openStation.queue.level, 'closed')
  assert.equal(openStation.queue.estimatedMinutes, null)
  assert.equal(pausedStation.queue.level, 'closed')
  assert.equal(pausedStation.queue.displayValue, '暂不开放')
  assert.ok(activeStation.queue.estimatedMinutes >= 0)
})

test('estimateStationQueueMetrics distinguishes closed, unknown, smooth, mild, busy, and congested stations', () => {
  // 暂停开放 / 非营业闭站：不编造 0 分钟，返回 null
  const unavailable = estimateStationQueueMetrics({
    isOpen: false,
    statusKey: 'unavailable',
    accessPolicy: '暂停开放',
    currentLoadPct: null,
    dcGuns: 8,
    acGuns: 0,
  })
  assert.equal(unavailable.estimatedMinutes, null)
  assert.equal(unavailable.level, 'closed')
  assert.equal(unavailable.displayValue, '暂不开放')

  const offHours = estimateStationQueueMetrics({
    isOpen: false,
    statusKey: 'available',
    currentLoadPct: null,
    dcGuns: 8,
    acGuns: 0,
  })
  assert.equal(offHours.estimatedMinutes, null)
  assert.equal(offHours.displayValue, '当前闭站')

  // 缺失枪数或负荷：返回 unknown，不填成 0
  const unknown = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: 'available',
    currentLoadPct: 72,
    dcGuns: null,
    acGuns: null,
  })
  assert.equal(unknown.estimatedMinutes, null)
  assert.equal(unknown.level, 'unknown')
  assert.equal(unknown.displayValue, '未知')

  // 低负荷（<65%）：无需排队（已知零值 0）
  const smooth = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: 'available',
    currentLoadPct: 48,
    dcGuns: 12,
    acGuns: 0,
  })
  assert.equal(smooth.estimatedMinutes, 0)
  assert.equal(smooth.level, 'smooth')
  assert.equal(smooth.displayValue, '无需排队')

  // 同等高负荷下：小站排队时长应高于大站，慢充站应高于快充站
  const bigFastPeak = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: 'available',
    currentLoadPct: 90,
    dcGuns: 16,
    acGuns: 0,
  })
  const smallFastPeak = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: 'available',
    currentLoadPct: 90,
    dcGuns: 4,
    acGuns: 0,
  })
  const smallSlowPeak = estimateStationQueueMetrics({
    isOpen: true,
    statusKey: 'available',
    currentLoadPct: 90,
    dcGuns: 0,
    acGuns: 4,
  })
  assert.ok(bigFastPeak.estimatedMinutes >= 1)
  assert.ok(smallFastPeak.estimatedMinutes > bigFastPeak.estimatedMinutes)
  assert.ok(smallSlowPeak.estimatedMinutes > smallFastPeak.estimatedMinutes)
  assert.match(smallFastPeak.displayValue, /^约 \d+ 分钟$/)
  assert.equal(smallSlowPeak.level, 'congested')
})

test('buildService24hAnalytics supports single-station vs district comparison, closed bands, and off-peak windows', () => {
  const sampleStation = {
    id: 'st-24h',
    name: '测试快充示范站',
    statusKey: 'available',
    publicAccess: true,
    dcGuns: 8,
    acGuns: 2,
    effectiveGuns: 9,
    simultaneousFactor: 0.6, installedPowerKw: 974, siteCapacityLimitKw: 584,
    availabilityRate: 0.85,
    openingHours: '08:00-22:00',
    dailyOpenHours: 14,
    totalPriceByPeriod: {
      early_morning: 0.68,
      morning: 1.05,
      afternoon: 1.38,
      night: 0.88,
    },
  }

  const stationView = buildService24hAnalytics({
    hourlyCapacityVehicles: Array(24).fill(320),
    dayType: 'weekday',
    scope: 'station',
    selectedStation: sampleStation,
    stations: [sampleStation],
  })

  assert.equal(stationView.effectiveScope, 'station')
  assert.equal(stationView.hours.length, 24)
  // 02:00 闭站严格保持 null 而非 0
  assert.equal(stationView.hours[2].isOpen, false)
  assert.equal(stationView.hours[2].loadPct, null)
  assert.equal(stationView.hours[2].queueMinutes, null)
  // 18:00 营业且有负荷、排队、电价与全区对照
  assert.equal(stationView.hours[18].isOpen, true)
  assert.equal(stationView.hours[18].loadPct, stationView.hours[18].districtLoadPct)
  assert.equal(stationView.hours[18].loadSourceLabel, '全区均值估算（待加载路网矩阵）')
  assert.equal(stationView.hours[18].priceYuan, 0.88)
  assert.ok(stationView.recommendedWindow)
  assert.ok(stationView.peakWarningWindow)
  assert.equal(stationView.hasPriceData, true)

  // 未选站时请求 station 自动安全回退到 district
  const fallbackDistrict = buildService24hAnalytics({
    hourlyCapacityVehicles: Array(24).fill(320),
    dayType: 'weekend',
    scope: 'station',
    selectedStation: null,
    stations: [sampleStation],
  })
  assert.equal(fallbackDistrict.effectiveScope, 'district')
  assert.equal(fallbackDistrict.hours.every(h => h.isOpen && h.loadPct != null), true)
})

test('S-4: parseOpeningHoursMask flags inferred opening windows explicitly', () => {
  assert.equal(parseOpeningHoursMask({ openingHours: '00:00-24:00', dailyOpenHours: 24, publicAccess: true }).isWindowInferred, false)
  assert.equal(parseOpeningHoursMask({ openingHours: '08:30-18:30', publicAccess: true }).isWindowInferred, false)
  assert.equal(parseOpeningHoursMask({ openingHours: '暂停开放', dailyOpenHours: 0, publicAccess: false }).isWindowInferred, false)
  assert.equal(parseOpeningHoursMask({ openingHours: null, dailyOpenHours: null, publicAccess: null }).isWindowInferred, false)
  assert.equal(parseOpeningHoursMask({ openingHours: '约 12h/日', dailyOpenHours: 12, publicAccess: true }).isWindowInferred, true)
  assert.equal(parseOpeningHoursMask({ openingHours: '', dailyOpenHours: null, publicAccess: true }).isWindowInferred, true)
})
