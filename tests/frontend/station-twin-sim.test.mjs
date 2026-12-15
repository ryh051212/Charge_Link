import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyGunManualAction,
  computeSocDeltaPct,
  computeSocPowerFactor,
  createStationTwinState,
  formatSimClock,
  GUN_STATE_ORDER,
  rebalanceStationPower,
  stepStationTwinState,
  summarizeStationTwinState,
} from '../../frontend/src/features/service/models/stationTwinSim.js'

const MINI_TEACHING_STATION = {
  id: 'st-mini-4',
  name: '4枪迷你教学站',
  statusKey: 'available',
  publicAccess: true,
  dcGuns: 3,
  acGuns: 1,
  dcGunRatedKw: 60,
  acGunRatedKw: 7,
  siteCapacityLimitKw: 100,
  installedPowerKw: 187,
  availabilityRate: 0.75,
  openingHours: '00:00-24:00',
  dailyOpenHours: 24,
}

const WENFENG_S04_STATION = {
  id: 'amap:B0LRK7IIGU',
  name: '特来电汽车充电站(特来电许昌市投文峰广场充电站)',
  statusKey: 'available',
  publicAccess: true,
  dcGuns: 12,
  acGuns: 4,
  dcGunRatedKw: 60,
  acGunRatedKw: 7,
  siteCapacityLimitKw: 448.8,
  installedPowerKw: 748,
  availabilityRate: 0.862,
  openingHours: '00:00-24:00',
  dailyOpenHours: 24,
}

test('CC-CV power factor, SOC delta formula, and station capacity power cap match hand calculation', () => {
  // CC-CV 分段系数手算核对
  assert.equal(computeSocPowerFactor(50), 1)
  assert.equal(computeSocPowerFactor(80), 1)
  assert.ok(Math.abs(computeSocPowerFactor(89.6) - 0.584) < 1e-6)
  assert.equal(computeSocPowerFactor(95), 0.15)
  assert.equal(computeSocPowerFactor(99), 0.15)

  // ΔSOC 手算核对：60 kW × (1/60)h × 0.92 / 60 kWh × 100% = 1.5333%
  const delta1 = computeSocDeltaPct({ actualPowerKw: 60, stepMinutes: 1, batteryKwh: 60 })
  assert.ok(Math.abs(delta1 - (0.92 / 60) * 100) < 1e-6)

  // 回归：7kW 交流慢充在 >=95% 降功率阶段步进 1 分钟必须前进，不得被 1 位舍入死锁在 95.0%
  const slowBase = createStationTwinState({
    station: MINI_TEACHING_STATION,
    dayType: 'weekday',
    activeHour: 9,
    baseLoadPctOverride: 60,
  })
  const slowStalledCandidate = {
    ...slowBase,
    guns: slowBase.guns.map((g, idx) => (idx === 3
      ? { ...g, state: 'charging', socPct: 95.0, targetSocPct: 100, batteryKwh: 60, ratedKw: 7, actualPowerKw: 1.05 }
      : { ...g, state: 'idle', socPct: null, actualPowerKw: 0 })),
  }
  const slowNext = stepStationTwinState(slowStalledCandidate)
  assert.ok(slowNext.guns[3].socPct > 95.0, `慢充在 95% 后应继续增长，实际 ${slowNext.guns[3].socPct}`)

  // 站级容量上限限流：两把 60 kW 恒流枪共请求 120 kW > 100 kW → 各限流至 50.0 kW
  const balanced = rebalanceStationPower([
    { id: 'DC-01', state: 'charging', ratedKw: 60, socPct: 50, targetSocPct: 90, batteryKwh: 60 },
    { id: 'DC-02', state: 'charging', ratedKw: 60, socPct: 55, targetSocPct: 90, batteryKwh: 60 },
    { id: 'DC-03', state: 'fault', ratedKw: 60, socPct: null, targetSocPct: null, batteryKwh: null },
    { id: 'AC-01', state: 'idle', ratedKw: 7, socPct: null, targetSocPct: null, batteryKwh: null },
  ], 100)

  assert.equal(balanced.powerLimited, true)
  assert.equal(balanced.totalRequestedKw, 120)
  assert.equal(balanced.totalOutputKw, 100)
  assert.equal(balanced.guns[0].actualPowerKw, 50)
  assert.equal(balanced.guns[1].actualPowerKw, 50)
  assert.equal(balanced.guns[2].actualPowerKw, null)
  assert.equal(balanced.guns[3].actualPowerKw, 0)
})

test('createStationTwinState matches 4-gun teaching sample and deterministic S04 16-gun conservation', () => {
  const mini = createStationTwinState({
    station: MINI_TEACHING_STATION,
    dayType: 'weekday',
    activeHour: 9,
    baseLoadPctOverride: 60,
  })
  const miniSummary = summarizeStationTwinState(mini)

  // 4 枪迷你站手算：targetLoadPct = 69.0%，异常 1 枪，可运营 3 枪中在充 2 枪、空闲 1 枪
  assert.equal(mini.targetLoadPct, 69)
  assert.equal(miniSummary.totalGuns, 4)
  assert.equal(miniSummary.dcTotal, 3)
  assert.equal(miniSummary.acTotal, 1)
  assert.equal(miniSummary.counts.charging, 2)
  assert.equal(miniSummary.counts.idle, 1)
  assert.equal(miniSummary.counts.occupied, 0)
  assert.equal(miniSummary.counts.fault + miniSummary.counts.offline, 1)
  assert.equal(
    GUN_STATE_ORDER.reduce((sum, key) => sum + miniSummary.counts[key], 0),
    4,
  )

  // 16 枪文峰广场 S04 站：确定性可复现，异常 2 枪拆为 1 故障 + 1 失联，总功率不超 448.8 kW
  const runA = createStationTwinState({
    station: WENFENG_S04_STATION,
    dayType: 'weekday',
    activeHour: 18,
  })
  const runB = createStationTwinState({
    station: WENFENG_S04_STATION,
    dayType: 'weekday',
    activeHour: 18,
  })
  assert.deepEqual(runA, runB)

  const summary = summarizeStationTwinState(runA)
  assert.equal(summary.totalGuns, 16)
  assert.equal(summary.dcTotal, 12)
  assert.equal(summary.acTotal, 4)
  assert.equal(summary.counts.fault, 1)
  assert.equal(summary.counts.offline, 1)
  assert.ok(summary.totalOutputKw <= 448.8 + 0.5)
  assert.ok(summary.avgChargingSocPct != null && summary.avgChargingSocPct > 0)
})

test('stepStationTwinState advances charging -> occupied/idle, occupied -> idle, and fault/offline -> idle while preserving invariants', () => {
  const base = createStationTwinState({
    station: MINI_TEACHING_STATION,
    dayType: 'weekday',
    activeHour: 9,
    baseLoadPctOverride: 60,
  })

  // 构造一把即将充满的在充枪、一把即将离场的占位枪、一把即将修复的故障枪
  const customState = {
    ...base,
    guns: [
      {
        ...base.guns[0],
        state: 'charging',
        socPct: 89.6,
        targetSocPct: 90,
        batteryKwh: 60,
        ratedKw: 60,
        actualPowerKw: 35,
        vehicleLabel: '豫K·A**11',
      },
      {
        ...base.guns[1],
        state: 'occupied',
        socPct: 95,
        targetSocPct: 95,
        batteryKwh: 60,
        vehicleLabel: '豫K·B**22',
        idleOccupiedMinutes: 9,
        occupiedLimitMinutes: 10,
        actualPowerKw: 0,
      },
      {
        ...base.guns[2],
        state: 'fault',
        socPct: null,
        actualPowerKw: null,
        abnormalMinutes: 19,
        recoverThresholdMinutes: 20,
        faultCode: 'E-MOD',
        faultLabel: '功率模块过温',
      },
      {
        ...base.guns[3],
        state: 'idle',
        socPct: null,
        actualPowerKw: 0,
      },
    ],
  }

  const next = stepStationTwinState(customState, { stepMinutes: 1 })
  assert.equal(next.simMinute, 1)
  assert.equal(next.clockLabel, '09:01')
  assert.equal(next.stepCount, 1)

  // DC-01 达到目标 90% 后停止供电，转为 occupied 或 idle
  assert.ok(next.guns[0].state === 'occupied' || next.guns[0].state === 'idle')
  assert.equal(next.guns[0].actualPowerKw, 0)
  // DC-02 占位达上限后驶离恢复空闲
  assert.equal(next.guns[1].state, 'idle')
  assert.equal(next.guns[1].socPct, null)
  // DC-03 故障达修复阈值恢复空闲
  assert.equal(next.guns[2].state, 'idle')
  assert.equal(next.guns[2].faultCode, null)
  assert.ok(next.recentEvents.length >= 3)

  // 对 16 枪站连续推进 30 分钟：始终 5 态守恒且 SOC 与功率边界合法
  let running = createStationTwinState({
    station: WENFENG_S04_STATION,
    dayType: 'weekday',
    activeHour: 19,
  })
  running = stepStationTwinState(running, { stepMinutes: 30 })
  const afterSummary = summarizeStationTwinState(running)
  assert.equal(running.simMinute, 30)
  assert.equal(running.clockLabel, '19:30')
  assert.equal(
    GUN_STATE_ORDER.reduce((sum, key) => sum + afterSummary.counts[key], 0),
    16,
  )
  assert.ok(afterSummary.totalOutputKw <= 448.8 + 1)
  for (const gun of running.guns) {
    if (gun.state === 'charging' || gun.state === 'occupied') {
      assert.ok(gun.socPct >= 0 && gun.socPct <= 100)
    } else {
      assert.equal(gun.socPct, null)
    }
  }
})

test('closed stations and missing gun metadata keep null semantics without fabricating vehicles', () => {
  // 非营业闭站（08:30-18:30 在 06:00 闭站）
  const offHours = createStationTwinState({
    station: {
      ...MINI_TEACHING_STATION,
      openingHours: '08:30-18:30',
      dailyOpenHours: 10,
    },
    dayType: 'weekday',
    activeHour: 6,
  })
  const offSummary = summarizeStationTwinState(offHours)
  assert.equal(offHours.stationOpen, false)
  assert.equal(offSummary.counts.charging, 0)
  assert.equal(offSummary.counts.occupied, 0)
  assert.equal(offSummary.totalOutputKw, 0)
  assert.equal(offSummary.avgChargingSocPct, null)
  assert.equal(offSummary.occupancyPct, null)
  // 闭站调用步进保持静止，不生成在充车
  assert.equal(stepStationTwinState(offHours, { stepMinutes: 5 }), offHours)

  // 暂停开放站点
  const paused = createStationTwinState({
    station: {
      ...MINI_TEACHING_STATION,
      statusKey: 'unavailable',
      publicAccess: false,
      accessPolicy: '暂停开放',
    },
    dayType: 'weekday',
    activeHour: 10,
  })
  assert.equal(paused.stationOpen, false)
  assert.equal(paused.closedReason, '暂停开放')
  assert.equal(summarizeStationTwinState(paused).counts.charging, 0)

  // 缺少枪数资料：不编造假枪
  const missingGuns = createStationTwinState({
    station: {
      id: 'st-no-guns',
      name: '未知枪数站',
      statusKey: 'available',
      publicAccess: true,
      dcGuns: null,
      acGuns: null,
      gunCount: null,
    },
    dayType: 'weekday',
    activeHour: 10,
  })
  assert.equal(missingGuns.hasKnownGuns, false)
  assert.equal(missingGuns.guns.length, 0)
  assert.equal(summarizeStationTwinState(missingGuns).avgChargingSocPct, null)
})

test('applyGunManualAction updates gun state, station power, and event log cleanly', () => {
  const initial = createStationTwinState({
    station: MINI_TEACHING_STATION,
    dayType: 'weekday',
    activeHour: 9,
    baseLoadPctOverride: 60,
  })
  const idleGun = initial.guns.find(g => g.state === 'idle')
  assert.ok(idleGun)

  const started = applyGunManualAction(initial, idleGun.id, 'start_charging')
  const startedGun = started.guns.find(g => g.id === idleGun.id)
  assert.equal(startedGun.state, 'charging')
  assert.ok(startedGun.socPct != null && startedGun.actualPowerKw > 0)
  assert.match(started.recentEvents[0].detail, /模拟插枪开充/)

  const faulted = applyGunManualAction(started, idleGun.id, 'set_fault')
  assert.equal(faulted.guns.find(g => g.id === idleGun.id).state, 'fault')
  assert.equal(faulted.guns.find(g => g.id === idleGun.id).actualPowerKw, null)

  const offlined = applyGunManualAction(faulted, idleGun.id, 'set_offline')
  assert.equal(offlined.guns.find(g => g.id === idleGun.id).state, 'offline')

  const recovered = applyGunManualAction(offlined, idleGun.id, 'recover_idle')
  assert.equal(recovered.guns.find(g => g.id === idleGun.id).state, 'idle')
  assert.equal(recovered.guns.find(g => g.id === idleGun.id).actualPowerKw, 0)

  // 跨午夜时钟格式化核对
  assert.equal(formatSimClock(23, 75), '00:15')
})
