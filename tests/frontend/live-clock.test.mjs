import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyLiveTrafficToRoadAnnotations,
  applyLiveTrafficToSitingData,
  computeLiveTrafficFactor,
  formatLiveTrafficSummary,
  hourToTimePeriod,
  resolveBeijingTimeSnapshot,
  scaleTravelMinutesMap,
} from '../../frontend/src/features/service/models/liveClock.js'
import { buildServiceLiveStatusSnapshot } from '../../frontend/src/features/service/models/serviceLiveStatus.js'

test('resolveBeijingTimeSnapshot 按北京时间准确映射工作日/周末与四时段', () => {
  const tueNight = resolveBeijingTimeSnapshot(new Date('2026-12-15T13:05:09Z'))
  assert.equal(tueNight.dayType, 'weekday')
  assert.equal(tueNight.timePeriod, 'night')
  assert.equal(tueNight.hour, 21)
  assert.equal(tueNight.minute, 5)
  assert.equal(tueNight.shortClockText, '21:05')
  assert.equal(tueNight.clockText, '21:05:09')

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

test('computeLiveTrafficFactor 默认关闭恒为 1，开启后区分高德数值态势与时段路阻', () => {
  const off = computeLiveTrafficFactor({ enabled: false })
  assert.equal(off.factor, 1)
  assert.equal(off.basis, 'static')

  const apiCongested = computeLiveTrafficFactor({
    enabled: true,
    trafficPayload: {
      ok: true,
      configured: true,
      status_label: '拥堵',
      expedite_pct: 40,
      congested_pct: 35,
      blocked_pct: 25,
    },
  })
  assert.equal(apiCongested.basis, 'amap_web_api')
  assert.ok(apiCongested.factor > 1.35 && apiCongested.factor <= 1.85)
  assert.equal(apiCongested.tone, 'danger')

  const rushTile = computeLiveTrafficFactor({
    enabled: true,
    trafficPayload: { ok: true, configured: false },
    beijingSnapshot: { dayType: 'weekday', hour: 18, minute: 30 },
  })
  const midnightTile = computeLiveTrafficFactor({
    enabled: true,
    trafficPayload: { ok: true, configured: false },
    beijingSnapshot: { dayType: 'weekday', hour: 23, minute: 30 },
  })
  assert.equal(rushTile.basis, 'amap_tile_time_profile')
  assert.ok(rushTile.factor > 1.2)
  assert.ok(midnightTile.factor < 0.95)
})

test('applyLiveTrafficToRoadAnnotations 与 applyLiveTrafficToSitingData 不可变联动参数且保留 null/distant_snap', () => {
  const rawAnn = {
    districtSummaryByScenario: {
      weekday_morning: {
        avgSpeedKmh: 36,
        avgTti: 1.2,
        topBottlenecks: [{ name: '解放路', speedKmh: 24, tti: 1.5, statusKey: 'slow' }],
      },
    },
    stations: {
      S1: {
        stationId: 'S1',
        byScenario: {
          weekday_morning: {
            nearbyAvgSpeedKmh: 30,
            nearbyAvgTti: 1.2,
            reachable10MinRoadKm: 4.0,
            nearbyCongestedSharePct: 20,
            nearbyStatusKey: 'smooth',
            nearbyStatusLabel: '畅通',
          },
        },
      },
    },
  }
  assert.equal(applyLiveTrafficToRoadAnnotations(rawAnn, 1, { dayType: 'weekday', timePeriod: 'morning' }), rawAnn)
  const scaledAnn = applyLiveTrafficToRoadAnnotations(rawAnn, 1.25, { dayType: 'weekday', timePeriod: 'morning' })
  assert.equal(rawAnn.districtSummaryByScenario.weekday_morning.avgSpeedKmh, 36)
  assert.equal(scaledAnn.districtSummaryByScenario.weekday_morning.avgSpeedKmh, 28.8)
  assert.equal(scaledAnn.districtSummaryByScenario.weekday_morning.avgTti, 1.5)
  assert.equal(scaledAnn.stations.S1.byScenario.weekday_morning.reachable10MinRoadKm, 3.2)
  assert.equal(scaledAnn.stations.S1.byScenario.weekday_morning.nearbyStatusKey, 'slow')

  const rawSiting = {
    gridBaselines: {
      H1: { baselineMinutes: 8.5, baselineCovered: true, routeStatus: 'ok' },
      H2: { baselineMinutes: 6.0, baselineCovered: false, routeStatus: 'distant_snap' },
      H3: { baselineMinutes: null, baselineCovered: false, routeStatus: 'unreachable' },
    },
    candidateTravelMinutes: {
      C1: { H1: 8.0, H3: null },
    },
  }
  assert.equal(applyLiveTrafficToSitingData(rawSiting, 1, 10), rawSiting)
  const scaledSiting = applyLiveTrafficToSitingData(rawSiting, 1.25, 10)
  // H1: 8.5 * 1.25 = 10.6 > 10 -> 转为盲区；H2 distant_snap 仍保持未覆盖；H3 null 仍保持 null
  assert.equal(rawSiting.gridBaselines.H1.baselineCovered, true)
  assert.equal(scaledSiting.gridBaselines.H1.baselineMinutes, 10.6)
  assert.equal(scaledSiting.gridBaselines.H1.baselineCovered, false)
  assert.equal(scaledSiting.gridBaselines.H2.baselineCovered, false)
  assert.equal(scaledSiting.gridBaselines.H3.baselineMinutes, null)
  assert.equal(scaledSiting.candidateTravelMinutes.C1.H1, 10)
  assert.equal(scaledSiting.candidateTravelMinutes.C1.H3, null)
  assert.deepEqual(scaleTravelMinutesMap({ H1: 8.0, H3: null }, 1.25), { H1: 10, H3: null })
})

test('buildServiceLiveStatusSnapshot 在实时模式下按分钟插值并受实时路况系数联动且保持车枪 1:1', () => {
  const stations = [
    {
      id: 'S1', name: '示例站', publicAccess: true, dcGuns: 10, acGuns: 2, availabilityRate: 0.9, statusKey: 'available',
      gunCount: 12, simultaneousFactor: 0.6, installedPowerKw: 1200, siteCapacityLimitKw: 720, dailyOpenHours: 24,
    },
  ]
  const staticSnap = buildServiceLiveStatusSnapshot({ dayType: 'weekday', activeHour: 17, selectedStation: null, stations })
  const liveSnap = buildServiceLiveStatusSnapshot({
    dayType: 'weekday',
    activeHour: 17,
    selectedStation: null,
    stations,
    liveMode: true,
    liveMinute: 30,
    liveTrafficFactor: 1.24,
  })
  assert.equal(staticSnap.currentLabel, '17:00')
  assert.equal(staticSnap.chargingSummary.streamTag, '待接实时流')
  assert.equal(liveSnap.currentLabel, '17:30')
  assert.equal(liveSnap.chargingSummary.streamTag, '实时时钟驱动')
  assert.equal(liveSnap.chargingSummary.currentChargingVehicles, liveSnap.chargingSummary.chargingGuns)
  assert.notEqual(liveSnap.currentLoadPct, staticSnap.currentLoadPct)
})

test('切区期间明确退回静态基线，不借用旧区或早晚高峰系数', () => {
  const pending = computeLiveTrafficFactor({ enabled: true, trafficPayload: null })
  assert.match(formatLiveTrafficSummary(null, pending), /更新中.*静态基线/)
  const minutes = payload => {
    const info = computeLiveTrafficFactor({ enabled: true, trafficPayload: payload })
    return scaleTravelMinutesMap({ G: 8 }, info.factor).G
  }
  assert.equal(minutes({ ok: true, configured: true, expedite_pct: 0, congested_pct: 100 }), 11.8)
  assert.equal(minutes(null), 8)
  assert.equal(minutes({ ok: true, configured: true, expedite_pct: 100 }), 7.4)
})

test('formatLiveTrafficSummary 区分瓦片兜底与高德 Web API 数值态势', () => {
  assert.match(formatLiveTrafficSummary({ ok: true, configured: false }, { factor: 1.14 }), /路阻 ×1\.14/)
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
