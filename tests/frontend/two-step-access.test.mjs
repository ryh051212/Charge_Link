import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyFiveG,
  computeDualChannelTwoStepAccess,
  computeTwoStepAccess,
  e2sfcaWeight,
  hasMatchingGridRoutes,
  percentileThreshold,
} from '../../frontend/src/features/service/models/twoStepAccess.js'
import { computeStationServiceCapacity } from '../../frontend/src/features/service/models/serviceCapacity.js'
import { computeGridChargeTypeDemand } from '../../frontend/src/features/map/models/gridDemand.js'
import {
  buildGridDemandValueMap,
  computeStationConfigMetrics,
  enrichCandidatesWithPlanningSignals,
} from '../../frontend/src/features/sites/models/siteSelection.js'

test('CL-RFC-17 标准 2SFCA 极小手算样例（3 格 × 2 站）：严格守恒 Σ Served_i = Σ S_j = 70', () => {
  // A=60, B=40, C=40（总需求 140）；X=50（可达 A、B），Y=20（可达 B、C）（总供给 70）
  const res = computeTwoStepAccess({
    grids: { A: 60, B: 40, C: 40 },
    stations: [
      { id: 'X', capacityVehicles: 50 },
      { id: 'Y', capacityVehicles: 20 },
    ],
    stationMinutesByGrid: {
      A: { X: 4 },
      B: { X: 5, Y: 6 },
      C: { Y: 4 },
    },
    decayMode: 'uniform',
    thresholdMinutes: 10,
  })

  assert.equal(res.stationById.get('X').supplyRatio, 0.5)
  assert.equal(res.stationById.get('Y').supplyRatio, 0.25)

  assert.equal(res.gridById.get('A').satisfaction, 0.5)
  assert.equal(res.gridById.get('A').servedVehicles, 30)
  assert.equal(res.gridById.get('A').gapVehicles, 30)

  assert.equal(res.gridById.get('B').satisfaction, 0.75)
  assert.equal(res.gridById.get('B').servedVehicles, 30)
  assert.equal(res.gridById.get('B').gapVehicles, 10)

  assert.equal(res.gridById.get('C').satisfaction, 0.25)
  assert.equal(res.gridById.get('C').servedVehicles, 10)
  assert.equal(res.gridById.get('C').gapVehicles, 30)

  assert.equal(res.summary.totalValidDemand, 140)
  assert.equal(res.summary.totalServedDemand, 70)
  assert.equal(res.summary.totalGapDemand, 70)
  assert.equal(res.summary.conserved, true)
})

test('A/B 反例验证：A 格高需(100)+小站(20) 真实缺口 80，远高于 B 格低需(10)纯盲区缺口 10', () => {
  const res = computeTwoStepAccess({
    grids: {
      A: { estimatedChargingVehicles: 100 },
      B: { estimatedChargingVehicles: 10 },
    },
    stations: [{ id: 'S_small', capacityVehicles: 20 }],
    stationMinutesByGrid: {
      A: { S_small: 2.5 },
      B: { S_small: 12.0 },
    },
    decayMode: 'e2sfca',
    highDemandPercentile: 0.75,
  })

  const gridA = res.gridById.get('A')
  const gridB = res.gridById.get('B')
  assert.equal(gridA.satisfaction, 0.2)
  assert.equal(gridA.servedVehicles, 20)
  assert.equal(gridA.gapVehicles, 80)
  assert.equal(gridA.gClass, 'G2')

  assert.equal(gridB.satisfaction, 0)
  assert.equal(gridB.gapVehicles, 10)
  assert.equal(gridB.isBlind, true)
  assert.equal(gridB.gClass, 'G3')
  assert.ok(gridA.gapVehicles > gridB.gapVehicles)
  assert.equal(res.summary.conserved, true)
})

test('E2SFCA 截断高斯连续衰减与旧三档对照（排队广义耗时 t_eff = t_ij + q_j 且守恒）', () => {
  // 1) 默认截断高斯连续衰减：G(0)=1、G(10)=0、单调递减且消除 3.0→3.1 / 6.0→6.1 台阶跳变
  assert.equal(e2sfcaWeight(0), 1.0)
  assert.ok(Math.abs(e2sfcaWeight(3) - 0.888) < 0.002)
  assert.ok(Math.abs(e2sfcaWeight(3.1) - 0.881) < 0.002)
  assert.ok(Math.abs(e2sfcaWeight(5) - 0.701) < 0.002)
  assert.ok(Math.abs(e2sfcaWeight(6) - 0.581) < 0.002)
  assert.ok(Math.abs(e2sfcaWeight(9) - 0.154) < 0.002)
  assert.equal(e2sfcaWeight(10), 0)
  assert.equal(e2sfcaWeight(10.01), 0)
  assert.equal(e2sfcaWeight(-1), 0)
  assert.equal(e2sfcaWeight(null), 0)
  assert.ok(e2sfcaWeight(3) > e2sfcaWeight(3.1) && e2sfcaWeight(3) - e2sfcaWeight(3.1) < 0.02)

  // 2) 显式 decayMode: 'step' 保留旧三档分段对照
  assert.equal(e2sfcaWeight(0, { decayMode: 'step' }), 1.0)
  assert.equal(e2sfcaWeight(3, { decayMode: 'step' }), 1.0)
  assert.equal(e2sfcaWeight(3.1, { decayMode: 'step' }), 0.7)
  assert.equal(e2sfcaWeight(6, { decayMode: 'step' }), 0.7)
  assert.equal(e2sfcaWeight(6.1, { decayMode: 'step' }), 0.35)
  assert.equal(e2sfcaWeight(10, { decayMode: 'step' }), 0.35)

  // S1 原车程 2 分，加上排队 q=3 分后 t_eff=5 分（旧三档对照下落入 3–6 分档 G=0.7）
  // S1 自身能力仍保持 35（绝不二次折减 S_j）
  const res = computeTwoStepAccess({
    grids: { G1: 100 },
    stations: [{ id: 'S1', capacityVehicles: 35 }],
    stationMinutesByGrid: { G1: { S1: 2 } },
    queueMinutesByStationId: { S1: 3 },
    decayMode: 'step',
  })

  const s1 = res.stationById.get('S1')
  const g1 = res.gridById.get('G1')
  assert.equal(s1.capacityVehicles, 35)
  assert.ok(Math.abs(s1.weightedDemand - 70) < 1e-9)
  assert.ok(Math.abs(s1.supplyRatio - 0.5) < 1e-9)
  assert.ok(Math.abs(g1.satisfaction - 0.35) < 1e-9)
  assert.ok(Math.abs(g1.servedVehicles - 35) < 1e-9)
  assert.ok(Math.abs(g1.gapVehicles - 65) < 1e-9)
  assert.equal(res.summary.conserved, true)

  // 默认高斯模式下同样严格守恒
  const gaussRes = computeTwoStepAccess({
    grids: { G1: 100 },
    stations: [{ id: 'S1', capacityVehicles: 35 }],
    stationMinutesByGrid: { G1: { S1: 2 } },
    queueMinutesByStationId: { S1: 3 },
  })
  assert.equal(gaussRes.summary.conserved, true)
  assert.ok(gaussRes.gridById.get('G1').servedVehicles <= 35 + 1e-9)

  // 若排队 9 分 → t_eff = 11 > 10 → 该站进入不可达
  const blocked = computeTwoStepAccess({
    grids: { G1: 100 },
    stations: [{ id: 'S1', capacityVehicles: 35 }],
    stationMinutesByGrid: { G1: { S1: 2 } },
    queueMinutesByStationId: { S1: 9 },
    decayMode: 'e2sfca',
  })
  assert.equal(blocked.gridById.get('G1').hasReachableStation, false)
  assert.equal(blocked.gridById.get('G1').satisfaction, 0)
  assert.equal(blocked.gridById.get('G1').gClass, 'G1')
})

test('五类 G 分型（G1–G5 + G0）与分位数高需门槛（P75 / P50）完整覆盖', () => {
  assert.equal(percentileThreshold([10, 20, 30, 40], 0.5), 25)
  assert.equal(percentileThreshold([10, 20, 30, 40], 0.75), 32.5)
  assert.equal(percentileThreshold([], 0.75), null)

  assert.equal(classifyFiveG({ demandVehicles: null, highDemandThreshold: 30 }).gClass, 'G0')
  assert.equal(classifyFiveG({ demandVehicles: 50, missingSupply: true, highDemandThreshold: 30 }).gClass, 'G0')
  assert.equal(classifyFiveG({ demandVehicles: 50, hasReachableStation: false, highDemandThreshold: 30 }).gClass, 'G1')
  assert.equal(classifyFiveG({ demandVehicles: 50, hasReachableStation: true, satisfaction: 0.4, highDemandThreshold: 30 }).gClass, 'G2')
  assert.equal(classifyFiveG({ demandVehicles: 10, hasReachableStation: false, highDemandThreshold: 30 }).gClass, 'G3')

  const g4Balanced = classifyFiveG({ demandVehicles: 50, hasReachableStation: true, satisfaction: 0.72, highDemandThreshold: 30 })
  assert.equal(g4Balanced.gClass, 'G4')
  assert.equal(g4Balanced.isBalancedTransition, true)

  const g4High = classifyFiveG({ demandVehicles: 50, hasReachableStation: true, satisfaction: 0.9, highDemandThreshold: 30 })
  assert.equal(g4High.gClass, 'G4')
  assert.equal(g4High.isBalancedTransition, false)

  const g5Idle = classifyFiveG({ demandVehicles: 10, hasReachableStation: true, satisfaction: 0.98, highDemandThreshold: 30 })
  assert.equal(g5Idle.gClass, 'G5')
  assert.equal(g5Idle.isOverSupplied, true)
})

test('E-1 与 null ≠ 0 回归防护：严禁把 demandIndex（0–100 相对热力分）冒充真实需求辆数', () => {
  const onlyIndexSnapshot = {
    detailsByGridId: new Map([
      ['H1', { demandIndex: 88, stations: [] }],
      ['H2', { estimatedChargingVehicles: 0, demandIndex: 0, stations: [] }],
      ['H3', { estimatedChargingVehicles: 42, demandIndex: 65, stations: [] }],
    ]),
  }

  // buildGridDemandValueMap：缺 estimatedChargingVehicles 保持 null，真 0 保持 0
  const valueMap = buildGridDemandValueMap(['H1', 'H2', 'H3'], onlyIndexSnapshot)
  assert.equal(valueMap.H1, null)
  assert.equal(valueMap.H2, 0)
  assert.equal(valueMap.H3, 42)

  // computeTwoStepAccess：H1 必须归入 G0，不得使用 88 参与计算
  const access = computeTwoStepAccess({
    grids: onlyIndexSnapshot.detailsByGridId,
    stations: [{ id: 'S1', capacityVehicles: 50 }],
    stationMinutesByGrid: { H1: { S1: 2 }, H2: { S1: 2 }, H3: { S1: 2 } },
  })
  assert.equal(access.gridById.get('H1').demandVehicles, null)
  assert.equal(access.gridById.get('H1').gClass, 'G0')
  assert.equal(access.gridById.get('H2').demandVehicles, 0)
  assert.equal(access.gridById.get('H3').demandVehicles, 42)
  // H1 缺数会污染可达站 S1 的分配负荷（null ≠ 0）
  assert.equal(access.stationById.get('S1').allocatedVehicles, null)

  // enrichCandidatesWithPlanningSignals：H1 只有 demandIndex 时，demandIndex 字段返回 null 不混用
  const enriched = enrichCandidatesWithPlanningSignals({
    candidates: [{ id: 'c1', code: 'A', gridId: 'H1', feasible: true }],
    demandSnapshot: onlyIndexSnapshot,
    gridBaselines: { H1: { baselineMinutes: 4, baselineCovered: true } },
    zoneGridIds: ['H1', 'H2', 'H3'],
  })
  assert.equal(enriched[0].demandIndex, null)
})

test('快充 DC × 慢充 AC 双通道 E2SFCA：互不虚抵、功率折算严格可加、综合五类 G 显性暴露短板', () => {
  // 1. 功率感知单车时长与 DC/AC 能力严格可加（S_DC + S_AC === S_total）
  const st60 = computeStationServiceCapacity({
    id: 'S_mix', publicAccess: true, openingHours: '24h',
    effectiveGuns: 16, dcGuns: 12, acGuns: 4,
    dcGunRatedKw: 60, acGunRatedKw: 7,
    simultaneousFactor: 0.6, installedPowerKw: 748, siteCapacityLimitKw: 448.8,
  })
  const st120 = computeStationServiceCapacity({
    id: 'S_fast', publicAccess: true, openingHours: '24h',
    effectiveGuns: 16, dcGuns: 12, acGuns: 4,
    dcGunRatedKw: 120, acGunRatedKw: 7,
    simultaneousFactor: 0.6, installedPowerKw: 1468, siteCapacityLimitKw: 880.8,
  })
  assert.ok(Math.abs((st60.dcCapacityVehicles + st60.acCapacityVehicles) - st60.capacityVehicles) < 1e-9)
  assert.ok(st120.dcCapacityVehicles > st60.dcCapacityVehicles)
  assert.ok(st60.capacityBreakdown.acServiceMinutes > 150)

  // 2. 需求侧分轨严格守恒（D_DC + D_AC === D_total）
  const split = computeGridChargeTypeDemand([
    { id: 'residential', vehicles: 20 },
    { id: 'commercial', vehicles: 20 },
  ], 'night')
  assert.ok(Math.abs(split.dcDemandVehicles + split.acDemandVehicles - 40) < 1e-9)
  // 居住夜间慢充为主（α=0.3）、商业快充为主（α=0.8）→ 20*0.3 + 20*0.8 = 22 DC, 18 AC
  assert.ok(Math.abs(split.dcDemandVehicles - 22) < 1e-9)
  assert.ok(Math.abs(split.acDemandVehicles - 18) < 1e-9)

  // 3. 双通道 E2SFCA 关键场景：
  //    - 商业格 COM：D_DC=95, D_AC=5；旁有大快充站（S_DC=200, S_AC=0）→ 快充 G4，慢充因 5 < D_high^AC 仅 G3 → 综合保持 G4（不误报红 G1）并留痕「低需慢充待补」
  //    - 居住格 RES：D_DC=30, D_AC=70；旁有大快充站（S_DC=200, S_AC=0）→ 快充 G4，慢充因 70 >= D_high^AC 且无慢充枪判 G1 → 综合升为 G1（缺慢充），推荐建交流慢充站！
  const dual = computeDualChannelTwoStepAccess({
    grids: new Map([
      ['COM', { estimatedChargingVehicles: 100, dcDemandVehicles: 95, acDemandVehicles: 5 }],
      ['RES', { estimatedChargingVehicles: 100, dcDemandVehicles: 30, acDemandVehicles: 70 }],
    ]),
    stations: [
      { stationId: 'DC_HUB', dcCapacityVehicles: 200, acCapacityVehicles: 0, powerLimitFactor: 1.0 },
    ],
    stationMinutesByGrid: {
      COM: { DC_HUB: 2.0 },
      RES: { DC_HUB: 2.0 },
    },
    decayMode: 'step',
    highDemandPercentile: 0.75,
  })

  const com = dual.gridById.get('COM')
  const res = dual.gridById.get('RES')
  assert.equal(com.gClass, 'G4')
  assert.equal(com.lowDemandGapHint, '低需慢充待补')
  assert.equal(res.gClass, 'G1')
  assert.equal(res.shortfallTag, '缺慢充')
  assert.equal(res.recommendedStationType, 'ac_slow')
  assert.equal(res.gapAc, 70)
  assert.equal(res.gapDc, 0)
  assert.equal(dual.summary.conserved, true)

  // 4. 单通道视角切换（dc / ac）与新增交流慢充/混合站型配置核算
  const acOnly = computeDualChannelTwoStepAccess({
    grids: new Map([
      ['COM', { estimatedChargingVehicles: 100, dcDemandVehicles: 95, acDemandVehicles: 5 }],
      ['RES', { estimatedChargingVehicles: 100, dcDemandVehicles: 30, acDemandVehicles: 70 }],
    ]),
    stations: [{ stationId: 'DC_HUB', dcCapacityVehicles: 200, acCapacityVehicles: 0 }],
    stationMinutesByGrid: { COM: { DC_HUB: 2.0 }, RES: { DC_HUB: 2.0 } },
    channel: 'ac',
  })
  assert.equal(acOnly.channel, 'ac')
  assert.equal(acOnly.gridById.get('RES').gClass, 'G1')

  const acStation = computeStationConfigMetrics({ tier: 'ac_community' })
  assert.equal(acStation.chargeMode, 'ac')
  assert.equal(acStation.dcGunCount, 0)
  assert.equal(acStation.acGunCount, 12)
  assert.equal(acStation.gunPowerKw, 7)

  const mixedStation = computeStationConfigMetrics({ tier: 'mixed_standard' })
  assert.equal(mixedStation.chargeMode, 'mixed')
  assert.equal(mixedStation.dcGunCount, 6)
  assert.equal(mixedStation.acGunCount, 6)
})

test('审计回归 I.4：区分合法稀疏矩阵、真实空行盲区与跨版本错配，未匹配网格归 G0 不误判盲区', () => {
  const grids = new Map([
    ['H1', { estimatedChargingVehicles: 50, dcDemandVehicles: 30, acDemandVehicles: 20 }],
    ['H2', { estimatedChargingVehicles: 100, dcDemandVehicles: 60, acDemandVehicles: 40 }],
  ])
  const stations = [{ stationId: 'S1', dcCapacityVehicles: 50, acCapacityVehicles: 50 }]

  // 1) 合法稀疏矩阵（仅含 H1，无外来脏 ID）：匹配校验通过，但缺少矩阵行的 H2 归 G0（路网未匹配），不误判 G1 盲区
  const sparseRoutes = { H1: { S1: 2.0 } }
  assert.equal(hasMatchingGridRoutes(grids, sparseRoutes), true)
  const sparseRes = computeDualChannelTwoStepAccess({ grids, stations, stationMinutesByGrid: sparseRoutes })
  assert.equal(sparseRes.gridById.get('H1').gClass, 'G4')
  const h2Sparse = sparseRes.gridById.get('H2')
  assert.equal(h2Sparse.gClass, 'G0')
  assert.equal(h2Sparse.missingRoute, true)
  assert.equal(h2Sparse.isBlind, false)
  assert.equal(h2Sparse.gapVehicles, null)

  // 2) 显式空行（H2: {} 表示已吸附且真实无可达站）：H2 正确识别为 G1 盲区
  const explicitEmpty = { H1: { S1: 2.0 }, H2: {} }
  assert.equal(hasMatchingGridRoutes(grids, explicitEmpty), true)
  const emptyRes = computeDualChannelTwoStepAccess({ grids, stations, stationMinutesByGrid: explicitEmpty })
  assert.equal(emptyRes.gridById.get('H2').gClass, 'G1')
  assert.equal(emptyRes.gridById.get('H2').isBlind, true)
  assert.equal(emptyRes.gridById.get('H2').missingRoute, false)

  // 3) 混入其他版本网格 ID 的矩阵：校验必须拒绝（返回 false）
  const foreignMixed = { H1: { S1: 2.0 }, OTHER_V2_GRID: { S1: 2.0 } }
  assert.equal(hasMatchingGridRoutes(grids, foreignMixed), false)
})
