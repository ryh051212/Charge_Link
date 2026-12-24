import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { computeDualChannelTwoStepAccess } from '../../frontend/src/features/service/models/twoStepAccess.js'
import {
  computeGapReductionPer10kWan,
  evaluateSitePlan,
  solveConstrainedGreedyMaxCoverage,
} from '../../frontend/src/features/sites/models/siteSelection.js'
import {
  computePlanStationRelief,
  evaluatePlanAcrossScenarios,
  PLAN_FINANCE_SCENARIOS,
} from '../../frontend/src/features/sites/models/sitePostImpact.js'
import { coverageComparisonNote } from '../../frontend/src/features/sites/models/planCoverage.js'
import { buildSavedPlansComparison } from '../../frontend/src/features/sites/models/siteSensitivity.js'
import { buildOptimizeSitingPayload } from '../../frontend/src/features/sites/api/sitingApi.js'

const readFrontend = rel => readFileSync(new URL(`../../frontend/src/${rel}`, import.meta.url), 'utf8')

test('第四批：快慢充通道匹配与容量守恒（纯快充不消减纯慢充缺口，重叠不超原缺口）', () => {
  // 网格 H_AC 只有慢充缺口 100（快充缺口 0）；网格 H_DC 只有快充缺口 60（慢充缺口 0）
  const grids = new Map([
    ['H_AC', { estimatedChargingVehicles: 100, dcDemandVehicles: 0, acDemandVehicles: 100 }],
    ['H_DC', { estimatedChargingVehicles: 60, dcDemandVehicles: 60, acDemandVehicles: 0 }],
  ])
  const twoStepAccess = computeDualChannelTwoStepAccess({
    grids,
    stations: [],
    stationMinutesByGrid: { H_AC: {}, H_DC: {} },
    channel: 'combined',
  })
  const zoneGridIds = ['H_AC', 'H_DC']
  const gridBaselines = {
    H_AC: { gridId: 'H_AC', baselineMinutes: null, baselineCovered: false },
    H_DC: { gridId: 'H_DC', baselineMinutes: null, baselineCovered: false },
  }
  const demandByGridId = { H_AC: 100, H_DC: 60 }

  // C_DC 纯快充（只能抵达 H_AC）应得到 0 增益；C_AC 纯慢充（能力 40）应消减 H_AC 最多 40；
  // C_MIX 混合站（DC=50, AC=30）同时可达两格，且 C_AC + C_MIX 重叠覆盖 H_AC 时总消减 <= 100
  const candidates = [
    { id: 'C_DC', code: 'C_DC', name: '纯快充候选' },
    { id: 'C_AC', code: 'C_AC', name: '纯慢充候选' },
    { id: 'C_MIX', code: 'C_MIX', name: '混合候选' },
  ]
  const candidateTravelMinutes = {
    C_DC: { H_AC: 2, H_DC: 25 },
    C_AC: { H_AC: 2, H_DC: 2 },
    C_MIX: { H_AC: 2, H_DC: 2 },
  }
  const resourceByCandidateId = {
    C_DC: { serviceCapacityVehicles: 90, dcServiceCapacityVehicles: 90, acServiceCapacityVehicles: 0, capexWan: 120 },
    C_AC: { serviceCapacityVehicles: 40, dcServiceCapacityVehicles: 0, acServiceCapacityVehicles: 40, capexWan: 60 },
    C_MIX: { serviceCapacityVehicles: 80, dcServiceCapacityVehicles: 50, acServiceCapacityVehicles: 30, capexWan: 150 },
  }

  // 1) 单建纯快充站 C_DC 覆盖纯慢充缺口格 H_AC，增益严格为 0
  const pureDcEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: ['C_DC'],
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
    candidates,
  })
  assert.equal(pureDcEval.channelMatched, true)
  assert.equal(pureDcEval.gainedDemand, 0)
  assert.equal(pureDcEval.coverage.dcGain, 0)
  assert.equal(pureDcEval.coverage.acGain, 0)

  // 2) 贪心最多选 2 站：先选 C_MIX（消减 50 DC + 30 AC = 80），再选 C_AC（消减 40 AC），绝不选 C_DC
  const greedy = solveConstrainedGreedyMaxCoverage({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  assert.equal(greedy.channelMatched, true)
  assert.deepEqual(greedy.selectedIds, ['C_MIX', 'C_AC'])
  assert.ok(!greedy.selectedIds.includes('C_DC'))
  assert.ok(greedy.evaluation.coverage.dcGain <= 50 + 1e-6)
  assert.ok(greedy.evaluation.coverage.acGain <= 70 + 1e-6)
  assert.ok(greedy.evaluation.gainedDemand <= 120 + 1e-6)

  // 3) API 请求体正确透传 dc_gap / ac_gap 与 dc_service_capacity_vehicles / ac_service_capacity_vehicles（保留 0）
  const payload = buildOptimizeSitingPayload({
    zoneGridIds,
    candidates,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: 2,
    sitingMode: 'capacity_gap',
    twoStepAccess,
    resourceByCandidateId,
  })
  const hAcGrid = payload.grids.find(g => g.grid_id === 'H_AC')
  assert.equal(hAcGrid.dc_gap, 0)
  assert.equal(hAcGrid.ac_gap, 100)
  const cDcItem = payload.candidates.find(c => c.candidate_id === 'C_DC')
  assert.equal(cDcItem.dc_service_capacity_vehicles, 90)
  assert.equal(cDcItem.ac_service_capacity_vehicles, 0)
})

test('第四批：建后老站分流接入统一双通道 E2SFCA 重算，缺矩阵时显性回退', () => {
  const existingStation = {
    id: 'st_overload',
    name: '高负荷既有快充站',
    coordinates: [113.82, 34.03],
    insideBoundary: true,
    publicAccess: true,
    statusKey: 'available',
    openingHours: '00:00-24:00',
    dcGuns: 4,
    acGuns: 0,
    effectiveGuns: 4,
    gunCount: 4,
    dcGunRatedKw: 120,
    simultaneousFactor: 0.6,
    installedPowerKw: 480,
    siteCapacityLimitKw: 432,
  }
  const demandSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    poisLoaded: true,
    detailsByGridId: new Map([
      ['G1', { gridId: 'G1', estimatedChargingVehicles: 120, dcDemandVehicles: 120, acDemandVehicles: 0, estimatedOwnerScale: 120 }],
      ['G2', { gridId: 'G2', estimatedChargingVehicles: 90, dcDemandVehicles: 90, acDemandVehicles: 0, estimatedOwnerScale: 90 }],
    ]),
  }
  const stationMinutesByGrid = {
    G1: { st_overload: 3 },
    G2: { st_overload: 4 },
  }
  const candidate = {
    id: 'cand_new',
    code: 'N1',
    name: '新建分流快充站',
    coordinates: [113.825, 34.032],
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
  }
  const candidateTravelMinutes = {
    cand_new: { G1: 2.5, G2: 2.0 },
  }
  const gridBaselines = {
    G1: { gridId: 'G1', baselineStationId: 'st_overload', baselineMinutes: 3, baselineCovered: true },
    G2: { gridId: 'G2', baselineStationId: 'st_overload', baselineMinutes: 4, baselineCovered: true },
  }

  const e2sfcaRelief = computePlanStationRelief({
    candidates: [candidate],
    zoneGridIds: ['G1', 'G2'],
    gridBaselines,
    candidateTravelMinutes,
    demandSnapshot,
    stations: [existingStation],
    stationMinutesByGrid,
    dayType: 'weekday',
    timePeriod: 'morning',
  })
  assert.equal(e2sfcaRelief.status, 'ready')
  assert.equal(e2sfcaRelief.reliefBasis, 'e2sfca_recompute')
  assert.equal(e2sfcaRelief.relievedStations.length, 1)
  const [relieved] = e2sfcaRelief.relievedStations
  assert.ok(relieved.beforeLoadPct > 100)
  assert.ok(relieved.afterLoadPct < relieved.beforeLoadPct)
  assert.ok(relieved.loadDropPct > 0)
  assert.ok(relieved.afterQueueMin <= relieved.beforeQueueMin)

  // 无路网矩阵时显性回退到车程分流估算
  const fallbackRelief = computePlanStationRelief({
    candidates: [candidate],
    zoneGridIds: ['G1', 'G2'],
    gridBaselines,
    candidateTravelMinutes,
    demandSnapshot,
    stations: [existingStation],
    stationMinutesByGrid: null,
    dayType: 'weekday',
    timePeriod: 'morning',
  })
  assert.equal(fallbackRelief.status, 'ready')
  assert.equal(fallbackRelief.reliefBasis, 'diversion_fallback')
})

test('第四批：方案快照通道与模型版本隔离、每万元消减缺口量辅助列与 8 情景校验', () => {
  const baseCoverage = {
    region: 'weidu',
    scenario: 'weekday_morning',
    assetVersion: 'baseline',
    trafficSource: 'scenario_base',
    trafficFactor: 1,
    thresholdMinutes: 10,
    basis: 'estimated_demand',
    mode: 'capacity_gap',
    boundedCapacity: true,
    channel: 'combined',
    modelVersion: 'cl-rfc-27-v1',
    grid: { before: 4, after: 8, total: 10 },
    demand: { before: 40, after: 80, total: 100 },
  }
  const planCombined = {
    id: 1,
    name: '综合方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    selected_candidate_ids: ['C1'],
    snapshot: {
      coverage: baseCoverage,
      metrics: { afterCoveragePct: 80, baselineCoveragePct: 40, addedCoveragePct: 40, totalCapexWan: 200, gainedDemand: 40 },
    },
  }
  const planDcOnly = {
    ...planCombined,
    id: 2,
    name: '纯快充通道方案',
    snapshot: {
      coverage: { ...baseCoverage, channel: 'dc' },
      metrics: { afterCoveragePct: 85, baselineCoveragePct: 40, addedCoveragePct: 45, totalCapexWan: null, gainedDemand: 45 },
    },
  }
  const note = coverageComparisonNote([planCombined, planDcOnly])
  assert.match(note, /选址通道口径不同/)

  // 辅助列：每万元消减缺口量（有成本算比值，缺成本标「待核」，绝不覆盖主决策高亮）
  assert.equal(computeGapReductionPer10kWan(40, 200), 0.2)
  assert.equal(computeGapReductionPer10kWan(40, null), null)
  assert.equal(computeGapReductionPer10kWan(40, 0), null)

  const cmp = buildSavedPlansComparison([planCombined, planDcOnly])
  const roiRow = cmp.rows.find(r => r.key === 'gapPer10kWan')
  assert.ok(roiRow)
  assert.equal(roiRow.cells[0].text, '0.20 辆/万')
  assert.equal(roiRow.cells[1].text, '待核')
  assert.equal(roiRow.cells.some(c => c.isBest), false)

  // 8 情景校验：识别最薄弱时段并严守未就绪情景为 null
  const scenariosByKey = {}
  const demandByScenario = {}
  for (const sc of PLAN_FINANCE_SCENARIOS) {
    if (sc.key === 'weekend_early_morning') continue // 故意留空 1 个情景验证非 0 处理
    scenariosByKey[sc.key] = {
      gridBaselines: {
        G1: { gridId: 'G1', baselineMinutes: 14, baselineCovered: false },
        G2: { gridId: 'G2', baselineMinutes: 15, baselineCovered: false },
      },
      candidateTravelMinutes: {
        C1: { G1: 3, G2: 18 },
      },
    }
    const mult = sc.key === 'weekday_night' ? 3 : 1
    demandByScenario[sc.key] = { G1: 30 * mult, G2: 50 * mult }
  }
  const eight = evaluatePlanAcrossScenarios({
    selectedCandidateIds: ['C1'],
    candidates: [{ id: 'C1', code: 'C1' }],
    zoneGridIds: ['G1', 'G2'],
    scenariosByKey,
    demandByScenario,
    sitingMode: 'geometry_reliability',
  })
  assert.equal(eight.totalCount, 8)
  assert.equal(eight.readyCount, 7)
  assert.equal(eight.isComplete, false)
  assert.equal(eight.weakestScenario.key, 'weekday_night')
  assert.equal(eight.weakestScenario.isWeakest, true)
  const missingRow = eight.scenarios.find(r => r.key === 'weekend_early_morning')
  assert.equal(missingRow.ready, false)
  assert.equal(missingRow.afterCoveragePct, null)
})

test('第四批：需求与服务页带参数直达新增选址链路接线完整', () => {
  const demandDrawer = readFrontend('features/map/components/DemandGridDrawer.vue')
  assert.ok(demandDrawer.includes('focusGridId:'))
  assert.ok(demandDrawer.includes('recommendedChannel:'))
  const serviceDrawer = readFrontend('features/service/components/ServiceStationDrawer.vue')
  assert.ok(serviceDrawer.includes("'jump-to-siting'"))
  assert.ok(serviceDrawer.includes('focusStationId:'))
  const serviceIsland = readFrontend('features/service/components/ServiceLeftIsland.vue')
  assert.ok(serviceIsland.includes("'jump-to-siting'"))
  assert.ok(serviceIsland.includes('handleJumpAlertToSiting'))
  const mapView = readFrontend('features/map/composables/useMap3DAndView.js')
  assert.ok(mapView.includes('handleJumpToSitingWithParams'))
  const siteWs = readFrontend('features/sites/composables/useSiteWorkspace.js')
  assert.ok(siteWs.includes('handleJumpToSitingWithParams'))
  assert.ok(siteWs.includes('ac_community'))
  assert.ok(siteWs.includes('mixed_standard'))
})
