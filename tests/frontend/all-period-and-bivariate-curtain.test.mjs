import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'
import {
  computeAllPeriodBaselineFromInputs,
  STANDARD_SCENARIO_WEIGHTS,
} from '../../scripts/lib/all-period-baseline.mjs'
import {
  adaptAllPeriodBaselinePayload,
  useAllPeriodBaseline,
} from '../../frontend/src/features/sites/composables/useAllPeriodBaseline.js'
import { useDemandTwoStepAccess } from '../../frontend/src/features/map/composables/useDemandTwoStepAccess.js'
import { useServiceStationLoads } from '../../frontend/src/features/service/composables/useServiceStationLoads.js'
import { clearAllPeriodBaselineCache, clearStationTravelCache } from '../../frontend/src/features/sites/api/sitingApi.js'
import {
  extractCurtainReachableStationLinks,
  resolveCurtainSupplyFill,
  summarizeDemandServiceGaps,
} from '../../frontend/src/features/map/models/gridDemand.js'

test('B4 手算反例：2 格 × 2 站 × 2 时段严格证明路径 A ≠ 路径 B、VSS > 0 且每情景守恒 Σ Served_i(s) ≤ Σ S_j(s)', () => {
  // 构造明确手算反例：
  // - 时段 s1（高峰，权重 0.5）：H1 快充需求 100、H2 快充需求 0；S1 营业容量 40（距 H1=2 分），S2 营业容量 100（距 H2=2 分）
  //   → s1 中 H1 缺口 60 辆（服务 40 辆），H2 缺口 0 辆；
  // - 时段 s2（低谷，权重 0.5）：H1 快充需求 0、H2 快充需求 20；S1 营业容量 100（距 H1=2 分），S2 闭站容量 0
  //   → s2 中 H1 缺口 0 辆，H2 缺口 20 辆；
  // 路径 B（逐情景 E2SFCA 再聚合）：
  //   E[Gap(H1)] = 0.5*60 + 0.5*0 = 30 辆，E[Gap(H2)] = 0.5*0 + 0.5*20 = 10 辆 → 总期望缺口 = 40 辆；
  // 路径 A（先聚合输入再单次 E2SFCA）：
  //   均值需求 H1=50, H2=10；均值容量 S1=70, S2=50 → 单次 E2SFCA 下两站容量全部覆盖各自均值需求，
  //   Gap_A(H1)=0, Gap_A(H2)=0 → 总缺口 = 0 辆（严重低估 40 辆！）
  // 候选站对比（K=1，候选容量 40）：
  //   C_H1 仅覆盖 H1（2 分）→ 路径 B 收益 0.5*40 = 20 辆；
  //   C_H2 仅覆盖 H2（2 分）→ 路径 B 收益 0.5*20 = 10 辆；
  // 若再让路径 A 中 H2 略缺 2 辆（把 S2 在 s1 容量降为 16 → 均值 8 < 10，Gap_A(H2)=2 > Gap_A(H1)=0），
  // 则路径 A 唯一选 C_H2（收益 2），放到路径 B 真实期望仅服务 10 辆，而路径 B 选 C_H1 服务 20 辆 → VSS = 20 - 10 = 10 > 0！
  const result = computeAllPeriodBaselineFromInputs({
    gridIds: ['H1', 'H2'],
    expectedScenarioKeys: ['weekday_afternoon', 'weekday_early_morning'],
    scenarioWeights: { weekday_afternoon: 0.5, weekday_early_morning: 0.5 },
    scenarioInputsByKey: {
      weekday_afternoon: {
        grids: new Map([
          ['H1', { estimatedChargingVehicles: 100, dcDemandVehicles: 100, acDemandVehicles: 0 }],
          ['H2', { estimatedChargingVehicles: 0, dcDemandVehicles: 0, acDemandVehicles: 0 }],
        ]),
        stations: [
          { stationId: 'S1', capacityVehicles: 40, dcCapacityVehicles: 40, acCapacityVehicles: 0 },
          { stationId: 'S2', capacityVehicles: 16, dcCapacityVehicles: 16, acCapacityVehicles: 0 },
        ],
        stationMinutesByGrid: { H1: { S1: 2 }, H2: { S2: 2 } },
      },
      weekday_early_morning: {
        grids: new Map([
          ['H1', { estimatedChargingVehicles: 0, dcDemandVehicles: 0, acDemandVehicles: 0 }],
          ['H2', { estimatedChargingVehicles: 20, dcDemandVehicles: 20, acDemandVehicles: 0 }],
        ]),
        stations: [
          { stationId: 'S1', capacityVehicles: 100, dcCapacityVehicles: 100, acCapacityVehicles: 0 },
          { stationId: 'S2', capacityVehicles: 0, dcCapacityVehicles: 0, acCapacityVehicles: 0 },
        ],
        stationMinutesByGrid: { H1: { S1: 2 }, H2: { S2: 2 } },
      },
    },
    candidateIds: ['C_H1', 'C_H2'],
    candidateTravelByScenario: {
      weekday_afternoon: { C_H1: { H1: 2 }, C_H2: { H2: 2 } },
      weekday_early_morning: { C_H1: { H1: 2 }, C_H2: { H2: 2 } },
    },
    candidateCapById: {
      C_H1: { dc: 40, ac: 0, total: 40 },
      C_H2: { dc: 40, ac: 0, total: 40 },
    },
    decayMode: 'step',
  })

  // 1) 守恒成立：Σ Served_i(s) ≤ Σ S_j(s)
  assert.equal(result.per_scenario.summary.conserved, true)
  assert.equal(result.pre_aggregate.summary.conserved, true)

  // 2) 路径 A ≠ 路径 B：路径 B 总缺口 40 辆 vs 路径 A 仅 2 辆（琴生不等式低估 38 辆）
  assert.ok(Math.abs(result.per_scenario.summary.totalGapDemand - 40) < 1e-6)
  assert.ok(Math.abs(result.pre_aggregate.summary.totalGapDemand - 2) < 1e-6)
  assert.ok(Math.abs(result.jensen_bias.deltaGapBMinusA - 38) < 1e-6)
  assert.ok(Math.abs(result.per_scenario.grids.H1.gapVehicles - 30) < 1e-6)
  assert.ok(Math.abs(result.pre_aggregate.grids.H1.gapVehicles - 0) < 1e-6)

  // 3) VSS 严格 > 0：路径 A 错选 C_H2，放到路径 B 下仅救回 10 辆；路径 B 选 C_H1 救回 20 辆 → VSS = 10 辆
  const k1 = result.candidate_robustness.vss_summary.k1
  assert.deepEqual(k1.pickA, ['C_H2'])
  assert.deepEqual(k1.pickB, ['C_H1'])
  assert.ok(Math.abs(k1.vssVehicles - 10) < 1e-6)
  assert.ok(k1.vssVehicles > 0)
})

test('B4 缺情景保护：缺 1 个情景时显式报 7/8 有效并列明 missing_scenarios，绝不按 0 填补', () => {
  const all8 = Object.keys(STANDARD_SCENARIO_WEIGHTS)
  const inputs7 = {}
  for (const sc of all8) {
    if (sc === 'weekend_early_morning') continue
    inputs7[sc] = {
      grids: new Map([
        ['H1', { estimatedChargingVehicles: 20, dcDemandVehicles: 20, acDemandVehicles: 0 }],
      ]),
      stations: [
        { stationId: 'S1', capacityVehicles: 10, dcCapacityVehicles: 10, acCapacityVehicles: 0 },
      ],
      stationMinutesByGrid: { H1: { S1: 2 } },
    }
  }
  const result = computeAllPeriodBaselineFromInputs({
    gridIds: ['H1'],
    expectedScenarioKeys: all8,
    scenarioWeights: STANDARD_SCENARIO_WEIGHTS,
    scenarioInputsByKey: inputs7,
  })
  assert.equal(result.valid_scenario_count, 7)
  assert.equal(result.total_scenario_count, 8)
  assert.deepEqual(result.missing_scenarios, ['weekend_early_morning'])
  // 若错误把缺失情景填 0，均值需求会被稀释为 < 20；正确从分母剔除后应保持精确 20
  assert.ok(Math.abs(result.per_scenario.grids.H1.demandVehicles - 20) < 1e-6)
  assert.ok(Math.abs(result.per_scenario.grids.H1.gapVehicles - 10) < 1e-6)

  const adapted = adaptAllPeriodBaselinePayload({ region_id: 'weidu', asset_version: 'v1', ...result })
  assert.match(adapted.statusLabel, /7\/8 情景有效/)
})

test('B4 跨三页同格一致（误差 < 1e-6）且开启全时段仅发 1 次 all-period-baseline 请求、0 次 station-travel', async t => {
  clearAllPeriodBaselineCache()
  clearStationTravelCache()
  const urls = []
  const originalFetch = globalThis.fetch
  const samplePayload = {
    region_id: 'weidu',
    asset_version: 'v1',
    stat: 'weighted_mean',
    weight_profile: 'standard',
    threshold_minutes: 10,
    valid_scenario_count: 8,
    total_scenario_count: 8,
    missing_scenarios: [],
    per_scenario: {
      highDemandThreshold: 12,
      gClassCounts: { G1: 0, G2: 1, G3: 0, G4: 0, G5: 0, G0: 0 },
      summary: { totalValidDemand: 24.5, totalServedDemand: 12.25, totalGapDemand: 12.25, conserved: true },
      grids: {
        H100: {
          gridId: 'H100',
          gClass: 'G2',
          demandVehicles: 24.5,
          dcDemandVehicles: 14.5,
          acDemandVehicles: 10,
          servedVehicles: 12.25,
          gapVehicles: 12.25,
          gapDc: 7.25,
          gapAc: 5,
          satisfaction: 0.5,
          isBlind: false,
          hasReachableStation: true,
          reachableStationCount: 2,
          reachableStations: [{ stationId: 'S1', travelMinutes: 3.2, weight: 0.7, supplyRatio: 0.5 }],
        },
      },
    },
    pre_aggregate: { summary: { totalGapDemand: 8.1 }, grids: {} },
    jensen_bias: { totalGapA: 8.1, totalGapB: 12.25, deltaGapBMinusA: 4.15, deltaPctOfGapB: 33.88 },
    station_summary: {
      S1: { stationId: 'S1', capacityVehicles: 30, allocatedVehicles: 18, loadPct: 60, supplyRatio: 0.8 },
    },
    candidate_robustness: { top5_jaccard: 0.8, by_candidate_id: {} },
    candidate_travel_minutes: {},
  }

  globalThis.fetch = async (url) => {
    urls.push(String(url))
    return { ok: true, status: 200, json: async () => samplePayload }
  }
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    globalThis.fetch = originalFetch
    clearAllPeriodBaselineCache()
    clearStationTravelCache()
  })

  const authState = ref('authenticated')
  const activeTab = ref('demand')
  const activeRegionId = ref('weidu')
  const regionEpoch = ref(0)
  const dayType = ref('weekday')
  const timePeriod = ref('morning')

  const { allPeriod, demandAccess, serviceLoads } = scope.run(() => {
    const ap = useAllPeriodBaseline({ authState, activeRegionId, regionEpoch })
    const da = useDemandTwoStepAccess({
      authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
      networkStations: ref([]), gridPanelContext: ref({}), operationalImpact: ref(null),
      reliability: { longReliabilityFactors: ref({ factorsById: {} }) }, allPeriodBaseline: ap,
    })
    const sl = useServiceStationLoads({
      authState, activeTab, activeRegionId, regionEpoch, dayType, timePeriod,
      networkStations: ref([]), gridPanelContext: ref({}), operationalImpact: ref(null),
      reliability: { longReliabilityFactors: ref({ factorsById: {} }) }, allPeriodBaseline: ap,
    })
    return { allPeriod: ap, demandAccess: da, serviceLoads: sl }
  })

  // 清空初始单时段挂载前的请求记录，专门断言开启「全时段综合」锁定后的网络行为
  urls.length = 0
  allPeriod.toggleAllPeriodMode(true)
  await nextTick()
  await new Promise(r => setTimeout(r, 20))

  // 切时段和切页签均不触发新的 station-travel 或重复 all-period-baseline 请求
  dayType.value = 'weekend'
  timePeriod.value = 'night'
  activeTab.value = 'monitoring'
  await nextTick()
  await new Promise(r => setTimeout(r, 20))

  const allPeriodHits = urls.filter(u => u.includes('/api/site-selection/all-period-baseline')).length
  const travelHits = urls.filter(u => u.includes('/api/site-selection/station-travel')).length
  assert.equal(allPeriodHits, 1, '开启全时段并切时段/切页签只应发起 1 次 all-period-baseline 请求')
  assert.equal(travelHits, 0, '全时段锁定态下不应再发起单时段 station-travel 请求')

  // 三页（需求、服务、选址共享基线）同格 H100 数值误差 < 1e-6
  const gDemand = demandAccess.value.twoStepAccess.gridById.get('H100')
  const gService = serviceLoads.value.twoStepAccess.gridById.get('H100')
  const gSite = allPeriod.twoStepAccess.value.gridById.get('H100')
  assert.ok(Math.abs(gDemand.satisfaction - gService.satisfaction) < 1e-6)
  assert.ok(Math.abs(gDemand.satisfaction - gSite.satisfaction) < 1e-6)
  assert.ok(Math.abs(gDemand.gapVehicles - gService.gapVehicles) < 1e-6)
  assert.ok(Math.abs(gDemand.gapVehicles - gSite.gapVehicles) < 1e-6)
  assert.equal(gDemand.gClass, gService.gClass)
  assert.equal(gDemand.gClass, gSite.gClass)

  // 验证 summarizeDemandServiceGaps 在全时段综合下覆盖需求/分通道需求，避免抽屉仍停留在单时段值。
  const fakeSnapshot = {
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId: new Map([
      ['H100', {
        gridId: 'H100',
        estimatedChargingVehicles: 10.5,
        dcDemandVehicles: 6.3,
        acDemandVehicles: 4.2,
        demandIndex: 15.2,
        stations: [],
      }],
    ]),
  }
  const allPeriodGapSummary = summarizeDemandServiceGaps(fakeSnapshot, {
    twoStepAccessResult: demandAccess.value,
  })
  const h100Bal = allPeriodGapSummary.byGridId.get('H100')
  assert.equal(allPeriodGapSummary.isAllPeriodLocked, true)
  assert.equal(allPeriodGapSummary.allPeriodPending, false)
  assert.equal(h100Bal.isAllPeriodLocked, true)
  assert.ok(Math.abs(h100Bal.demandVehicles - 24.5) < 1e-6, '全时段下 demandVehicles 应切换为路径 B 聚合值')
  assert.ok(Math.abs(h100Bal.dc.demandVehicles - 14.5) < 1e-6)
  assert.ok(Math.abs(h100Bal.ac.demandVehicles - 10) < 1e-6)
  assert.ok(Math.abs(h100Bal.servedVehicles - 12.25) < 1e-6)

  // 未就绪（加载中）时应标出 allPeriodPending，绝不拿旧单时段数字冒充。
  const pendingGapSummary = summarizeDemandServiceGaps(fakeSnapshot, {
    twoStepAccessResult: {
      isAllPeriodLocked: true,
      scope: 'local_grid_snapshot',
      scopeLabel: '全时段综合基线加载中…',
      fallbackReason: 'all_period_pending',
      twoStepAccess: null,
    },
  })
  assert.equal(pendingGapSummary.isAllPeriodLocked, true)
  assert.equal(pendingGapSummary.allPeriodPending, true)
})

test('B4 方案 2A 双变量卷帘：区分 G1/G2/G4/G0、点选格画 reachableStations OD 连线且不强制拉取 service-voronoi', () => {
  const g1Style = resolveCurtainSupplyFill({
    twoStepEntry: { gClass: 'G1', satisfaction: 0, gapVehicles: 15 },
    metric: 'sat',
  })
  const g2Style = resolveCurtainSupplyFill({
    twoStepEntry: { gClass: 'G2', satisfaction: 0.45, gapVehicles: 8 },
    metric: 'sat',
  })
  const g4Style = resolveCurtainSupplyFill({
    twoStepEntry: { gClass: 'G4', satisfaction: 0.92, gapVehicles: 1 },
    metric: 'sat',
  })
  const g0Style = resolveCurtainSupplyFill({
    twoStepEntry: { gClass: 'G0', satisfaction: null, gapVehicles: null },
    metric: 'sat',
  })
  assert.equal(g1Style.tier, 'G1')
  assert.equal(g2Style.tier, 'G2')
  assert.equal(g4Style.tier, 'G4')
  assert.equal(g0Style.tier, 'missing')
  assert.equal(g0Style.strokeDasharray, '4 3')

  // G2 格（格内 0 站，但 6 分钟内有 2 座可达站）准确输出 2 条 OD 连线
  const twoStepAccess = {
    gridById: new Map([
      ['H_G2', {
        gClass: 'G2',
        satisfaction: 0.45,
        gapVehicles: 8,
        isBlind: false,
        reachableStations: [
          { stationId: 'S2', travelMinutes: 5.8, supplyRatio: 0.5 },
          { stationId: 'S1', travelMinutes: 3.1, supplyRatio: 0.7 },
        ],
      }],
      ['H_G1', { gClass: 'G1', satisfaction: 0, gapVehicles: 15, isBlind: true, reachableStations: [] }],
      ['H_G0', { gClass: 'G0', satisfaction: null, gapVehicles: null, missingRoute: true, reachableStations: [] }],
    ]),
    stationById: new Map([
      ['S1', { loadPct: 82 }],
      ['S2', { loadPct: 65 }],
    ]),
  }
  const stationsList = [
    { id: 'S1', name: '邻近快充站 A', lng: 113.82, lat: 34.03 },
    { id: 'S2', name: '邻近混合站 B', lng: 113.83, lat: 34.04 },
  ]

  const odG2 = extractCurtainReachableStationLinks({ gridId: 'H_G2', twoStepAccess, stationsList })
  assert.equal(odG2.isBlind, false)
  assert.equal(odG2.links.length, 2)
  assert.deepEqual(odG2.links.map(l => l.stationId), ['S1', 'S2'])
  assert.equal(odG2.links[0].loadPct, 82)

  const odG1 = extractCurtainReachableStationLinks({ gridId: 'H_G1', twoStepAccess, stationsList })
  assert.equal(odG1.isBlind, true)
  assert.equal(odG1.links.length, 0)

  const odG0 = extractCurtainReachableStationLinks({ gridId: 'H_G0', twoStepAccess, stationsList })
  assert.equal(odG0.isMissing, true)
  assert.equal(odG0.isBlind, false)

  // 确认卷帘组件不再含误导性 inGridStations，且打开卷帘不调用 loadServiceVoronoiData
  const curtainSrc = readFileSync(new URL('../../frontend/src/features/map/components/DemandServiceCurtainOverlay.vue', import.meta.url), 'utf8')
  assert.equal(curtainSrc.includes('inGridStations'), false)
  assert.equal(curtainSrc.includes('无格内泰森范围'), false)
  const mapViewSrc = readFileSync(new URL('../../frontend/src/features/map/composables/useMap3DAndView.js', import.meta.url), 'utf8')
  assert.equal(mapViewSrc.includes('ensureServiceVoronoiLoaded'), false)
})
