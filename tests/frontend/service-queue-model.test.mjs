import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyOperationalImpactToQueue,
  estimateQueueWaitMinutes,
  formatQueueShortText,
  MAX_ESTIMATED_QUEUE_MINUTES,
} from '../../frontend/src/features/service/models/serviceQueueModel.js'
import { estimateStationQueueMetrics } from '../../frontend/src/features/service/models/serviceLiveStatus.js'
import { buildServiceStageQueueSummary } from '../../frontend/src/features/service/models/serviceStageQueue.js'
import { computeStationServiceLoads } from '../../frontend/src/features/service/models/serviceStationLoad.js'
import {
  computeForwardTravelSecondsToSnap,
  computeTravelSecondsFromSnap,
  runForwardNodeCosts,
  runReverseNodeCosts,
} from '../../scripts/lib/site-selection-router.mjs'

test('第二批 · 统一排队模型：100% < 120% < 250% 未截断严格递增，达 45 分展示 ≥ 45 分钟，闭站/缺数保持 null', () => {
  const base = { isOpen: true, statusKey: 'available', dcGuns: 4, acGuns: 0, effectiveGuns: 4 }
  const q100 = estimateQueueWaitMinutes({ ...base, currentLoadPct: 100 })
  const q120 = estimateQueueWaitMinutes({ ...base, currentLoadPct: 120 })
  const q250 = estimateQueueWaitMinutes({ ...base, currentLoadPct: 250 })

  // 未截断估算严格递增，解除 >100% 负荷盲区
  assert.ok(q100.rawEstimatedMinutes > 0)
  assert.ok(q120.rawEstimatedMinutes > q100.rawEstimatedMinutes)
  assert.ok(q250.rawEstimatedMinutes > q120.rawEstimatedMinutes)

  // 与 serviceLiveStatus 导出完全同源
  const live120 = estimateStationQueueMetrics({ ...base, currentLoadPct: 120 })
  assert.deepEqual(live120, q120)

  // 极端超载达到展示上限（45 分钟）时提示「≥ 45 分钟 / ≥ 45 分」，并保留未截断参考值供排序
  assert.equal(q250.isCapped, true)
  assert.equal(q250.estimatedMinutes, MAX_ESTIMATED_QUEUE_MINUTES)
  assert.equal(q250.displayValue, '≥ 45 分钟')
  assert.equal(formatQueueShortText(q250), '≥ 45 分')
  assert.ok(q250.rawEstimatedMinutes > MAX_ESTIMATED_QUEUE_MINUTES)

  // 闭站、不可用与缺枪数/缺负荷严格保持 null
  assert.equal(estimateQueueWaitMinutes({ ...base, isOpen: false, currentLoadPct: 90 }).estimatedMinutes, null)
  assert.equal(estimateQueueWaitMinutes({ ...base, statusKey: 'unavailable', currentLoadPct: 90 }).estimatedMinutes, null)
  assert.equal(estimateQueueWaitMinutes({ isOpen: true, dcGuns: null, acGuns: null, currentLoadPct: 90 }).estimatedMinutes, null)
  assert.equal(estimateQueueWaitMinutes({ ...base, currentLoadPct: null }).estimatedMinutes, null)
})

test('第二批 · 严重超载排序按未截断 rawEstimatedMinutes 区分轻重，闭站/封锁/缺数排除最优推荐', () => {
  const mk = (id, name) => ({
    id, name, lng: 113.82, lat: 34.03,
    dcGuns: 4, acGuns: 0, gunCount: 4, effectiveGuns: 4,
    statusKey: 'available', publicAccess: true, openingHours: '00:00-24:00', dailyOpenHours: 24,
  })
  const stExtreme = mk('st-250', '极端爆仓站')
  const stHeavy = mk('st-220', '重度超载站')
  const stClosed = { ...mk('st-closed', '闭站'), statusKey: 'unavailable' }

  const byId = new Map([
    ['st-250', { stationId: 'st-250', loadPct: 250, hourlyCapacityVehicles: Array(24).fill(10) }],
    ['st-220', { stationId: 'st-220', loadPct: 220, hourlyCapacityVehicles: Array(24).fill(10) }],
    ['st-closed', { stationId: 'st-closed', loadPct: null, hourlyCapacityVehicles: Array(24).fill(0) }],
  ])
  const summary = buildServiceStageQueueSummary({
    station: stExtreme,
    stations: [stExtreme, stHeavy, stClosed],
    ringsPayload: {
      stationId: 'st-250',
      direction: 'from_station',
      source: 'road_network',
      thresholds: [3, 6, 9],
      rings: { 3: null, 6: null, 9: null },
      stations: [
        { stationId: 'st-250', driveMinutes: 0 },
        { stationId: 'st-220', driveMinutes: 2.2 },
        { stationId: 'st-closed', driveMinutes: 1.0 },
      ],
    },
    stationLoads: { byId, dayType: 'weekday', timePeriod: 'morning', source: 'network', hourlyCapacityVehicles: Array(24).fill(20) },
    activeHour: 9,
  })

  const s3 = summary.stagesByMinute[3]
  assert.equal(summary.direction, 'from_station')
  // 两站均触达 ≥ 45 分钟展示上限，但 st-220 的未截断排队严格小于 st-250，应胜出而非随机并列
  assert.equal(s3.bestStation.id, 'st-220')
  assert.equal(s3.bestStation.isCapped, true)
  assert.equal(s3.shortWaitText, '≥ 45 分')
  assert.equal(s3.eligibleCount, 2)
})

test('第二批 · 排队反馈默认关闭；开启后保持纯车程 10 分钟可达，仅在可达站间分流且守恒', () => {
  const stBusy = {
    id: 'A', name: '繁忙小站', publicAccess: true, openingHours: '24h',
    dcGuns: 4, acGuns: 0, effectiveGuns: 4, simultaneousFactor: 1,
    installedPowerKw: 400, siteCapacityLimitKw: 400,
  }
  const stFree = {
    id: 'B', name: '空闲大站', publicAccess: true, openingHours: '24h',
    dcGuns: 20, acGuns: 0, effectiveGuns: 20, simultaneousFactor: 1,
    installedPowerKw: 2000, siteCapacityLimitKw: 2000,
  }
  const demandSnapshot = {
    dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
    detailsByGridId: new Map([
      // H0 仅能到达小站 A 使其形成真实高负荷，H1 同时可达 A 与空闲大站 B 用于验证排队分流
      ['H0', { estimatedChargingVehicles: 30, dcDemandVehicles: 30, acDemandVehicles: 0 }],
      ['H1', { estimatedChargingVehicles: 80, dcDemandVehicles: 80, acDemandVehicles: 0 }],
    ]),
  }
  const routes = { H0: { A: 2.0 }, H1: { A: 3.0, B: 3.0 } }

  // 默认关闭排队反馈：H1 按容量加权分流（24:120 = 1:5），A 合计 30 + 80/6，B 合计 80*5/6
  const off = computeStationServiceLoads({
    stations: [stBusy, stFree],
    utilizationFactor: 35 / 60,
    demandSnapshot,
    stationMinutesByGrid: routes,
  })
  assert.equal(off.queueFeedbackApplied, false)
  assert.ok(Math.abs(off.byId.get('A').allocatedVehicles - (30 + 80 / 6)) < 1e-6)
  assert.ok(Math.abs(off.byId.get('B').allocatedVehicles - (80 * 5) / 6) < 1e-6)

  // 开启可选单轮排队反馈：A 高负荷触发排队，H1 部分需求向 B 分流，且总量 110 严格守恒
  const on = computeStationServiceLoads({
    stations: [stBusy, stFree],
    utilizationFactor: 35 / 60,
    demandSnapshot,
    stationMinutesByGrid: routes,
    enableQueueFeedback: true,
  })
  assert.equal(on.queueFeedbackApplied, true)
  assert.ok(on.byId.get('A').allocatedVehicles < off.byId.get('A').allocatedVehicles)
  assert.ok(on.byId.get('B').allocatedVehicles > off.byId.get('B').allocatedVehicles)
  assert.ok(Math.abs(on.byId.get('A').allocatedVehicles + on.byId.get('B').allocatedVehicles - 110) < 1e-6)
  assert.equal(on.twoStepAccess.summary.conserved, true)

  // 车程 3 分钟 + 等候 8 分钟（t_eff = 11 > 10）：开启排队反馈后纯车程判定仍路网可达（不会退化为盲区）
  const onlyOneReachable = computeStationServiceLoads({
    stations: [stBusy],
    utilizationFactor: 35 / 60,
    demandSnapshot,
    stationMinutesByGrid: { H1: { A: 3.0 } },
    queueMinutesByStationId: { A: 8.0 },
  })
  assert.equal(onlyOneReachable.twoStepAccess.gridById.get('H1').hasReachableStation, true)
  assert.equal(onlyOneReachable.twoStepAccess.gridById.get('H1').isBlind, false)
})

test('第二批 · 有向单行路验证：从本站出发（正向 Dijkstra）与到达本站（反向 Dijkstra）车程正反向不同', () => {
  // 构造最小有向单行环：0 -> 1（120 秒 = 2 分钟），1 -> 2 -> 0（240 + 240 = 480 秒 = 8 分钟）
  const sc = 'weekday_morning'
  const edges = [
    { aIdx: 0, bIdx: 1, osmWayId: 'w01', secondsByScenario: { [sc]: 120 } },
    { aIdx: 1, bIdx: 2, osmWayId: 'w12', secondsByScenario: { [sc]: 240 } },
    { aIdx: 2, bIdx: 0, osmWayId: 'w20', secondsByScenario: { [sc]: 240 } },
  ]
  const router = {
    routableEdges: edges,
    forwardAdj: [[0], [1], [2]],
    reverseAdj: [[2], [0], [1]],
    nodeIdsStr: ['n0', 'n1', 'n2'],
    nodeCount: 3,
    restrictions: { forbidden: new Map(), only: new Map(), noUturn: new Set(), onlyUturn: new Set() },
  }
  const snapA = { connectorSeconds: 0, branches: [{ edgeIdx: 0, fraction: 0, bIdx: 1 }] } // 位于节点 0
  const snapB = { connectorSeconds: 0, branches: [{ edgeIdx: 1, fraction: 0, bIdx: 2 }] } // 位于节点 1

  // 正向：从 A 出发到 B = 2 分钟（120 秒）；从 B 出发到 A = 8 分钟（480 秒）
  const fwdFromA = runForwardNodeCosts(snapA, router, sc, 600)
  const fwdFromB = runForwardNodeCosts(snapB, router, sc, 600)
  const aToB = computeForwardTravelSecondsToSnap(snapA, snapB, fwdFromA, edges, sc)
  const bToA = computeForwardTravelSecondsToSnap(snapB, snapA, fwdFromB, edges, sc)
  assert.equal(aToB, 120)
  assert.equal(bToA, 480)
  assert.notEqual(aToB, bToA)

  // 对照反向 Dijkstra（到达 A 的耗时 = B -> A = 480 秒），与正向（A -> B = 120 秒）语义严格区分
  const revToA = runReverseNodeCosts(snapA, router, sc, 600)
  const toAFromB = computeTravelSecondsFromSnap(snapB, snapA, revToA, edges, sc)
  assert.equal(toAFromB, 480)
  assert.notEqual(aToB, toAFromB)
})

test('第二批回归 · 闭站或数据待补站遭遇部分封枪时不得虚构排队时长，外部传 queueFeedbackMode 可覆盖默认值', () => {
  const closedBase = estimateQueueWaitMinutes({ isOpen: false, dcGuns: 4, acGuns: 0, currentLoadPct: 90 })
  const unknownBase = estimateQueueWaitMinutes({ isOpen: true, dcGuns: null, acGuns: null, currentLoadPct: 90 })
  const partialSealOps = { fullStationSealed: false, serviceAffected: true, totalGuns: 4, sealedGuns: 1, serviceCapacityFactor: 0.75 }

  // 闭站和缺数站即使存在部分封枪，也不得走 4 * factor 兜底编造分钟数
  assert.deepEqual(
    applyOperationalImpactToQueue(closedBase, { ops: partialSealOps, effectiveLoadPct: 95 }),
    closedBase,
  )
  assert.deepEqual(
    applyOperationalImpactToQueue(unknownBase, { ops: partialSealOps, effectiveLoadPct: 95 }),
    unknownBase,
  )

  // 外部传入 queueMinutesByStationId 时，可显式指定 effective_time 模式对照旧口径
  const st = {
    id: 'A', name: '站A', publicAccess: true, openingHours: '24h',
    effectiveGuns: 4, gunCount: 4, dcGuns: 4, acGuns: 0,
    dcGunRatedKw: 120, acGunRatedKw: 0, simultaneousFactor: 1,
    installedPowerKw: 480, siteCapacityLimitKw: 480,
  }
  const demandSnapshot = {
    poisLoaded: true, dayType: 'weekday', timePeriod: 'morning',
    detailsByGridId: new Map([
      ['H1', { gridId: 'H1', estimatedChargingVehicles: 80, dcDemandVehicles: 80, acDemandVehicles: 0 }],
    ]),
  }
  const effMode = computeStationServiceLoads({
    stations: [st],
    utilizationFactor: 35 / 60,
    demandSnapshot,
    stationMinutesByGrid: { H1: { A: 3.0 } },
    queueMinutesByStationId: { A: 8.0 },
    queueFeedbackMode: 'effective_time',
  })
  assert.equal(effMode.twoStepAccess.gridById.get('H1').hasReachableStation, false)
  assert.equal(effMode.twoStepAccess.gridById.get('H1').isBlind, true)
})

test('回归 · 2 枪小站高负荷不再被 Math.max(2) 放大到高于时段总需求（守恒封顶）', () => {
  const withoutDemandCap = estimateQueueWaitMinutes({
    isOpen: true, statusKey: 'available', currentLoadPct: 212.1,
    dcGuns: 2, acGuns: 0, effectiveGuns: 1.72, dcGunRatedKw: 60, acGunRatedKw: 0,
  })
  assert.ok(withoutDemandCap.queueVehicles <= 4, `不应再算出 13 车，实际：${withoutDemandCap.queueVehicles}`)

  const withDemandCap = estimateQueueWaitMinutes({
    isOpen: true, statusKey: 'available', currentLoadPct: 127.2,
    dcGuns: 2, acGuns: 0, effectiveGuns: 1.72, dcGunRatedKw: 60, acGunRatedKw: 0,
    allocatedVehicles: 6.83, capacityVehicles: 5.37,
  })
  assert.ok(withDemandCap.queueVehicles <= 2, `排队车数不得超过超额需求 ceil(6.83-5.37)=2，实际：${withDemandCap.queueVehicles}`)
  assert.ok(withDemandCap.queueVehicles >= 1)

  const tinyDemand = estimateQueueWaitMinutes({
    isOpen: true, statusKey: 'available', currentLoadPct: 90,
    dcGuns: 2, acGuns: 0, effectiveGuns: 1.72,
    allocatedVehicles: 0.5, capacityVehicles: 0.55,
  })
  assert.equal(tinyDemand.queueVehicles, 0)
})

test('回归 · 低负荷站部分封枪后仍低于排队门槛时，不得强造 3 分钟排队', () => {
  const base = estimateQueueWaitMinutes({
    isOpen: true, statusKey: 'available', currentLoadPct: 15, dcGuns: 20, acGuns: 0,
  })
  const impacted = applyOperationalImpactToQueue(base, {
    ops: { fullStationSealed: false, serviceAffected: true, totalGuns: 20, sealedGuns: 1, serviceCapacityFactor: 19 / 20 },
    effectiveLoadPct: 15.8,
  })
  assert.equal(impacted.estimatedMinutes, 0)
  assert.equal(impacted.level, 'smooth')
  assert.equal(impacted.queueVehicles, 0)
  assert.match(impacted.detail, /封锁 1\/20 枪/)

  const crossed = applyOperationalImpactToQueue(base, {
    ops: { fullStationSealed: false, serviceAffected: true, totalGuns: 20, sealedGuns: 10, serviceCapacityFactor: 0.5 },
    effectiveLoadPct: 78,
  })
  assert.ok(crossed.estimatedMinutes > 0)
  assert.equal(crossed.level, 'busy')
})
