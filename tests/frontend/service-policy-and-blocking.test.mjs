import assert from 'node:assert/strict'
import test from 'node:test'

import { computeStationServiceCapacity } from '../../frontend/src/features/service/models/serviceCapacity.js'
import {
  classifyStationPolicyState,
  computeBlockingProbability,
  estimateAcBlockingRisk,
} from '../../frontend/src/features/service/models/serviceQueueModel.js'
import {
  buildService24hAnalytics,
  formatHourRangeLabel,
} from '../../frontend/src/features/service/models/serviceLiveStatus.js'
import { computeAllPeriodBaselineFromInputs } from '../../scripts/lib/all-period-baseline.mjs'

test('serviceCapacity 派生真实上限：保留配变限容、不改规划能力、零利用率返回 null', () => {
  const baseStation = {
    id: 'st-ac',
    publicAccess: true,
    openingHours: '00:00-24:00',
    effectiveGuns: 4.56,
    gunCount: 5,
    availabilityRate: 0.912,
    dcGuns: 0,
    acGuns: 5,
    acGunRatedKw: 7,
    simultaneousFactor: 0.6,
    installedPowerKw: 35,
    siteCapacityLimitKw: 35,
  }
  const normal = computeStationServiceCapacity(baseStation, { utilizationFactor: 0.65 })
  assert.ok(normal.capacityVehicles > 0)
  assert.ok(normal.maxCapacityVehicles > normal.capacityVehicles)
  assert.ok(Math.abs(normal.maxCapacityVehicles - normal.capacityVehicles / 0.65) < 1e-9)
  assert.equal(normal.bottleneckType, 'none')

  // 配变限容（保留 50%）：真实上限也必须保留 0.5 折减，不能抹平
  const limited = computeStationServiceCapacity(
    { ...baseStation, siteCapacityLimitKw: 17.5 },
    { utilizationFactor: 0.65 },
  )
  assert.equal(limited.bottleneckType, 'power_limit')
  assert.ok(Math.abs(limited.capacityVehicles - normal.capacityVehicles * 0.5) < 1e-9)
  assert.ok(Math.abs(limited.maxCapacityVehicles - normal.maxCapacityVehicles * 0.5) < 1e-9)

  // utilizationFactor = 0 时严格返回 null（严守 null ≠ 0）
  const zeroUtil = computeStationServiceCapacity(baseStation, { utilizationFactor: 0 })
  assert.equal(zeroUtil.capacityVehicles, 0)
  assert.equal(zeroUtil.maxCapacityVehicles, null)
})

test('慢充阻塞风险：5 枪 7kW 典型站不再虚报 ≥45 分排队，严格单调且 null ≠ 0', () => {
  assert.equal(computeBlockingProbability(0, 2), null)
  assert.equal(computeBlockingProbability(5, 0), 0)
  const b50 = computeBlockingProbability(4.56, 4.56 * 0.5)
  const b72 = computeBlockingProbability(4.56, 4.56 * 0.717)
  const b100 = computeBlockingProbability(4.56, 4.56 * 1.0)
  assert.ok(b50 < b72 && b72 < b100)
  assert.ok(b100 < 0.5)

  const typical = estimateAcBlockingRisk({
    isOpen: true,
    statusKey: 'available',
    physLoadPct: 71.7,
    effectiveGuns: 4.56,
    acGuns: 5,
  })
  assert.equal(typical.metricKind, 'blocking')
  assert.ok(typical.blockingPct > 15 && typical.blockingPct < 22)
  assert.equal(typical.displayValue, `满位风险 ${typical.blockingPct.toFixed(1)}%`)

  // 闭站 / 缺数保持 null
  assert.equal(estimateAcBlockingRisk({ isOpen: false, physLoadPct: 80, acGuns: 5 }).blockingPct, null)
  assert.equal(estimateAcBlockingRisk({ isOpen: true, physLoadPct: null, acGuns: 5 }).blockingPct, null)
})

test('三档策略状态：90% 触发 / 85% 滞回恢复，触顶保护锚定真实上限，纯中文无公式字母', () => {
  const normal = classifyStationPolicyState({ planLoadPct: 88, physLoadPct: 57 })
  assert.equal(normal.tier, 'normal')
  assert.equal(normal.label, '挺空')

  const enterManage = classifyStationPolicyState({ planLoadPct: 90, physLoadPct: 58.5 })
  assert.equal(enterManage.tier, 'manage')
  assert.equal(enterManage.label, '有点挤')

  // 滞回区间 85%–90%：此前处于调控中时保持调控，未进入过则保持正常
  const stayManage = classifyStationPolicyState({ planLoadPct: 87, physLoadPct: 56.5, previousTier: 'manage' })
  assert.equal(stayManage.tier, 'manage')
  const exitManage = classifyStationPolicyState({ planLoadPct: 84.9, physLoadPct: 55.2, previousTier: 'manage' })
  assert.equal(exitManage.tier, 'normal')

  // 触顶保护必须由真实上限触发，而非 65% 稳妥线
  const protect = classifyStationPolicyState({ planLoadPct: 155, physLoadPct: 100.8, powerLimitFactor: 0.6 })
  assert.equal(protect.tier, 'protect')
  assert.equal(protect.label, '满了')
  assert.match(protect.bottleneckLabel, /配电先卡住了（保留 60%）/)

  // 纯中文不含 A_j / S_j / R_j / Erlang 等公式字母
  for (const state of [normal, enterManage, stayManage, protect]) {
    const joined = `${state.label} ${state.bottleneckLabel} ${state.actionText}`
    assert.doesNotMatch(joined, /A_j|S_j|R_j|W_j|Erlang/i)
  }
})

test('formatHourRangeLabel 修复全天 00:00–24:00 标签，不回绕为 00:00–00:00', () => {
  assert.equal(formatHourRangeLabel(0, 23), '00:00–24:00')
  assert.equal(formatHourRangeLabel(9, 11), '09:00–12:00')
  assert.equal(formatHourRangeLabel(22, 23), '22:00–24:00')
})

test('全时段综合 4 代表时段聚合柱不拉平，且区分分摊供给比与 E2SFCA 供需比', () => {
  const mkStation = cap => ({
    stationId: 'S1',
    capacityVehicles: cap,
    dcCapacityVehicles: 0,
    acCapacityVehicles: cap,
    maxCapacityVehicles: cap / 0.65,
    dcMaxCapacityVehicles: 0,
    acMaxCapacityVehicles: cap / 0.65,
  })
  const baseline = computeAllPeriodBaselineFromInputs({
    gridIds: ['G1', 'G2'],
    expectedScenarioKeys: ['weekday_early_morning', 'weekday_morning', 'weekday_afternoon', 'weekday_night'],
    scenarioWeights: {
      weekday_early_morning: 0.25,
      weekday_morning: 0.25,
      weekday_afternoon: 0.25,
      weekday_night: 0.25,
    },
    scenarioInputsByKey: {
      weekday_early_morning: {
        grids: { G1: { demandVehicles: 1, acDemandVehicles: 1, dcDemandVehicles: 0 }, G2: { demandVehicles: 1, acDemandVehicles: 1, dcDemandVehicles: 0 } },
        stations: [mkStation(10)],
        stationMinutesByGrid: { G1: { S1: 2 }, G2: { S1: 3 } },
      },
      weekday_morning: {
        grids: { G1: { demandVehicles: 3, acDemandVehicles: 3, dcDemandVehicles: 0 }, G2: { demandVehicles: 2, acDemandVehicles: 2, dcDemandVehicles: 0 } },
        stations: [mkStation(10)],
        stationMinutesByGrid: { G1: { S1: 2 }, G2: { S1: 3 } },
      },
      weekday_afternoon: {
        grids: { G1: { demandVehicles: 8, acDemandVehicles: 8, dcDemandVehicles: 0 }, G2: { demandVehicles: 6, acDemandVehicles: 6, dcDemandVehicles: 0 } },
        stations: [mkStation(10)],
        stationMinutesByGrid: { G1: { S1: 2 }, G2: { S1: 3 } },
      },
      weekday_night: {
        grids: { G1: { demandVehicles: 5, acDemandVehicles: 5, dcDemandVehicles: 0 }, G2: { demandVehicles: 4, acDemandVehicles: 4, dcDemandVehicles: 0 } },
        stations: [mkStation(10)],
        stationMinutesByGrid: { G1: { S1: 2 }, G2: { S1: 3 } },
      },
    },
  })
  assert.equal(baseline.per_scenario.summary.conserved, true)
  const st = baseline.station_summary.S1
  assert.ok(st.maxCapacityVehicles > st.capacityVehicles)
  assert.ok(typeof st.huffSupplyRatio === 'number')
  assert.ok(typeof st.weightedSupplyRatioE2sfca === 'number')
  assert.ok(st.periodSummary.afternoon.loadPct > st.periodSummary.early_morning.loadPct)

  const analytics = buildService24hAnalytics({
    scope: 'station',
    selectedStation: {
      id: 'S1',
      name: '测试慢充站',
      statusKey: 'available',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 0,
      acGuns: 5,
      effectiveGuns: 4.56,
    },
    stationLoads: {
      byId: new Map([['S1', st]]),
      timePeriod: 'all',
      isAllPeriodLocked: true,
      source: 'network',
      sourceLabel: '全时段综合',
    },
  })
  assert.equal(analytics.isAllPeriodLocked, true)
  assert.equal(analytics.isBlockingMetric, true)
  assert.equal(analytics.periodSummaryBars.length, 4)
  assert.ok(analytics.periodSummaryBars[2].loadPct > analytics.periodSummaryBars[0].loadPct)
})

import { FIVE_G_META } from '../../frontend/src/features/service/models/twoStepAccess.js'
import { DEMAND_GAP_TIERS, resolveDemandHexFillStyle } from '../../frontend/src/features/map/models/gridDemand.js'

test('跨页图例与地图配色单一真源：需求缺口与 FIVE_G_META 严格同色', () => {
  const byId = Object.fromEntries(DEMAND_GAP_TIERS.map(t => [t.id, t.color]))
  assert.equal(byId.blind, FIVE_G_META.G1.fill)
  assert.equal(byId.underserved, FIVE_G_META.G2.fill)
  assert.equal(byId.balanced, FIVE_G_META.G4.fill)
  assert.equal(byId.low_demand, FIVE_G_META.G3.fill)
  assert.equal(byId.missing_guns, FIVE_G_META.G0.stroke)

  for (const code of ['G1', 'G2', 'G3', 'G4', 'G5', 'G0']) {
    const style = resolveDemandHexFillStyle({
      metric: 'gap',
      balance: { gClass: code, status: 'balanced' },
    })
    assert.equal(style.fillColor, FIVE_G_META[code].fill)
    assert.equal(style.strokeColor, FIVE_G_META[code].stroke)
  }
})
