import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBudgetSensitivity,
  buildSavedPlansComparison,
  buildStationCountSensitivity,
  buildThresholdSensitivity,
} from '../../frontend/src/features/sites/models/siteSensitivity.js'
import {
  buildSitingAssessmentReportData,
  CARBON_SCENARIO_PARAMS,
  estimateCarbonSavings,
  renderReportToMarkdown,
  renderReportToPrintableHtml,
} from '../../frontend/src/features/sites/models/siteReportBuilder.js'

// 构造极小可手算 4 格 4 候选样例：
// - G1(20) 建前已覆盖（6分），G2(40)/G3(30)/G4(10) 为 10 分钟盲区，总有效需求 = 100
// - C1(100万) 覆盖 G2(7分) -> 第1站净增 +40% (20% -> 60%)
// - C2(100万) 覆盖 G3(8分) -> 第2站净增 +30% (60% -> 90%，此时累计已达总增量 80% 的 87.5%)
// - C3(100万) 覆盖 G4(9分) -> 第3站净增 +10% (90% -> 100%)
// - C4(100万) 覆盖 G1(5分) -> 无新增正增益
const SAMPLE_INPUT = {
  gridBaselines: {
    G1: { gridId: 'G1', baselineCovered: true, baselineMinutes: 6 },
    G2: { gridId: 'G2', baselineCovered: false, baselineMinutes: 13 },
    G3: { gridId: 'G3', baselineCovered: false, baselineMinutes: 14 },
    G4: { gridId: 'G4', baselineCovered: false, baselineMinutes: 16 },
  },
  demandByGridId: { G1: 20, G2: 40, G3: 30, G4: 10 },
  candidates: [
    { id: 'C1', name: '中心候选1', estimatedTotalCostWan: 100, feasible: true },
    { id: 'C2', name: '东区候选2', estimatedTotalCostWan: 100, feasible: true },
    { id: 'C3', name: '北郊候选3', estimatedTotalCostWan: 100, feasible: true },
    { id: 'C4', name: '冗余候选4', estimatedTotalCostWan: 100, feasible: true },
  ],
  candidateTravelMinutes: {
    C1: { G2: 7 },
    C2: { G3: 8 },
    C3: { G4: 9 },
    C4: { G1: 5 },
  },
}

test('L5 站数敏感性曲线精确匹配手算覆盖率并识别 K=2 性价比拐点', () => {
  const res = buildStationCountSensitivity({ ...SAMPLE_INPUT, maxK: 4, thresholdMinutes: 10 })
  assert.equal(res.baselineCoveragePct, 20)
  assert.equal(res.maxCoveragePct, 100)
  assert.equal(res.points[1].coveragePct, 60)
  assert.equal(res.points[1].marginalGainPct, 40)
  assert.equal(res.points[2].coveragePct, 90)
  assert.equal(res.points[2].marginalGainPct, 30)
  assert.equal(res.points[3].coveragePct, 100)
  assert.equal(res.points[3].marginalGainPct, 10)
  assert.equal(res.points[4].marginalGainPct, 0)
  // 第 2 站累计拿走 70/80 = 87.5% 增量，第 3 站骤降至 +10% (< 均值35%的45%=15.75%)，拐点应为 K=2
  assert.equal(res.kneeK, 2)
  assert.equal(res.points[2].isKnee, true)
  assert.match(res.insightText, /建议优先建 2 站/)
})

test('L5 车程阈值与预算上限敏感性正确反映阈值收紧和预算截断效应', () => {
  const thRes = buildThresholdSensitivity({
    ...SAMPLE_INPUT,
    thresholds: [6, 8, 10, 15],
    maxStations: 2,
  })
  const t6 = thRes.points.find(p => p.thresholdMinutes === 6)
  const t8 = thRes.points.find(p => p.thresholdMinutes === 8)
  const t15 = thRes.points.find(p => p.thresholdMinutes === 15)
  // 6 分钟下 C1(7分)/C2(8分)均不可达，仅基线 20%
  assert.equal(t6.coveragePct, 20)
  // 8 分钟下 C1(7分)+C2(8分) 可达 -> 90%
  assert.equal(t8.coveragePct, 90)
  // 15 分钟下 G2(13分)/G3(14分) 已属基线覆盖（90%），加 C3(9分) 后 100%
  assert.equal(t15.baselineCoveragePct, 90)
  assert.equal(t15.coveragePct, 100)

  const bdRes = buildBudgetSensitivity({
    ...SAMPLE_INPUT,
    budgetsWan: [100, 200, 300],
    maxStations: 4,
    thresholdMinutes: 10,
  })
  assert.equal(bdRes.points[0].selectedCount, 1)
  assert.equal(bdRes.points[0].coveragePct, 60)
  assert.equal(bdRes.points[1].selectedCount, 2)
  assert.equal(bdRes.points[1].coveragePct, 90)
  assert.equal(bdRes.points[2].selectedCount, 3)
  assert.equal(bdRes.points[2].coveragePct, 100)
})

test('方案库多方案横向对比高亮各维度最优并严格保留缺失值为 null', () => {
  const plans = [
    {
      id: 11,
      name: '两站性价比方案',
      region: 'weidu',
      scenario: 'weekday_morning',
      threshold_minutes: 10,
      selected_candidate_ids: ['C1', 'C2'],
      coverage_rate: 0.9,
      snapshot: {
        metrics: {
          baselineCoveragePct: 60,
          afterCoveragePct: 90,
          blindClearedCount: 8,
          totalCapexWan: 210,
          totalTransformerKva: 1260,
          paybackYears: 3.4,
          isGreedyOptimal: true,
          optimalityGapRatePct: 0,
        },
      },
    },
    {
      id: 12,
      name: '三站高覆盖方案',
      region: 'weidu',
      scenario: 'weekday_morning',
      threshold_minutes: 10,
      selected_candidate_ids: ['C1', 'C2', 'C3'],
      coverage_rate: 0.96,
      snapshot: {
        metrics: {
          baselineCoveragePct: 60,
          afterCoveragePct: 96,
          blindClearedCount: 11,
          totalCapexWan: 330,
          totalTransformerKva: 1890,
          paybackYears: 4.8,
          isGreedyOptimal: false,
          optimalityGapRatePct: 1.2,
        },
      },
    },
    {
      id: 13,
      name: '旧版无指标方案',
      region: 'zhengzhou_longzihu',
      scenario: 'weekday_morning',
      threshold_minutes: 10,
      selected_candidate_ids: ['L1'],
      coverage_rate: null,
      snapshot: {},
    },
  ]

  for (const plan of plans.slice(0, 2)) {
    plan.snapshot.coverage = {
      region: plan.region, scenario: plan.scenario, thresholdMinutes: 10,
      assetVersion: 'v1', trafficSource: 'static', trafficFactor: 1, basis: 'estimated_demand',
      grid: { before: 8, after: 8 + plan.snapshot.metrics.blindClearedCount, total: 20 },
      demand: { before: 60, after: plan.snapshot.metrics.afterCoveragePct, total: 100 },
    }
  }
  const matrix = buildSavedPlansComparison(plans, { weidu: '魏都区', zhengzhou_longzihu: '龙子湖大学城' })
  const covRow = matrix.rows.find(r => r.key === 'afterCoveragePct')
  const capexRow = matrix.rows.find(r => r.key === 'totalCapexWan')
  const gapRow = matrix.rows.find(r => r.key === 'optimalityGapRatePct')

  // 覆盖率最高为方案 #12，投资最低为方案 #11，缺失值显示 — 且不为 0
  assert.equal(covRow.cells[1].isBest, true)
  assert.equal(covRow.cells[2].text, '—')
  assert.equal(capexRow.cells[0].isBest, true)
  assert.equal(capexRow.cells[2].raw, null)
  assert.equal(gapRow.cells[0].text, '0.0%（全局最优）')
})

test('规划评估报告正确估算双碳减排、生成 Markdown 与安全转义的可打印 HTML', () => {
  assert.equal(estimateCarbonSavings(null), null)
  assert.equal(estimateCarbonSavings(0), null)

  const carbon = estimateCarbonSavings(100000)
  const expectedTons = Number(((100000 * CARBON_SCENARIO_PARAMS.netKgCo2SavedPerKwh) / 1000).toFixed(1))
  assert.equal(carbon.netCo2TonsPerYear, expectedTons)

  const plan = {
    id: 28,
    name: '测试<脚本>方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    max_stations: 3,
    selected_candidate_ids: ['C1', 'C2'],
    coverage_rate: 0.912,
    note: '答辩演示',
    snapshot: {
      candidates: [
        { id: 'C1', name: '七一路快充站', coordinates: [113.82, 34.03], stationConfig: { tierLabel: '标准中型站', gunCount: 10, gunPowerKw: 120, transformerKva: 800 } },
      ],
      metrics: {
        baselineCoveragePct: 78.4,
        afterCoveragePct: 91.2,
        addedCoveragePct: 12.8,
        blindClearedCount: 7,
        remainingBlindCount: 4,
        beforeGini: 0.342,
        afterGini: 0.258,
        giniDelta: -0.084,
        savedJourneyMin: 2.3,
        totalCapexWan: 230,
        totalTransformerKva: 1600,
        dailyAddedKwh: 1800,
        annualNetRevenueWan: 62.5,
        paybackYears: 3.7,
        relievedStationCount: 4,
        overloadRelievedCount: 2,
        relievedStations: [{ id: 's1', name: '老城广场站', beforeLoadPct: 92, afterLoadPct: 74, loadDropPct: 18, queueDropMin: 4.5 }],
        isGreedyOptimal: true,
        optimalityGapRatePct: 0,
      },
    },
  }

  const report = buildSitingAssessmentReportData(plan, { regionName: '魏都区', sensitivityInsight: '建议优先建 2 站' })
  const md = renderReportToMarkdown(report)
  const html = renderReportToPrintableHtml(report)

  assert.match(md, /选址规划评估报告/)
  assert.match(md, /七一路快充站/)
  assert.match(md, /老城广场站/)
  assert.match(md, /tCO2\/年/)
  assert.match(md, /已达分支定界全局精确最优/)

  assert.match(html, /@media print/)
  assert.ok(!html.includes('<脚本>'), 'HTML 报告必须转义尖括号防 XSS')
  assert.ok(html.includes('&lt;脚本&gt;'))
})

test('L5 敏感性锚定不同当前候选站时，续建演进与车程弹性曲线实时随选站变化', () => {
  const sC1 = buildStationCountSensitivity({
    ...SAMPLE_INPUT,
    maxK: 4,
    thresholdMinutes: 10,
    anchoredCandidateIds: ['C1'],
    anchoredLabel: '中心候选1',
  })
  const sC3 = buildStationCountSensitivity({
    ...SAMPLE_INPUT,
    maxK: 4,
    thresholdMinutes: 10,
    anchoredCandidateIds: ['C3'],
    anchoredLabel: '北郊候选3',
  })

  // 点击 C1（+40%）与点击 C3（+10%）时，当前站覆盖与后续补盲路径明显不同
  assert.equal(sC1.mode, 'anchored')
  assert.equal(sC3.mode, 'anchored')
  assert.equal(sC1.points[1].isCurrent, true)
  assert.equal(sC1.points[1].coveragePct, 60)
  assert.equal(sC3.points[1].coveragePct, 30)
  assert.notEqual(sC1.points[1].coveragePct, sC3.points[1].coveragePct)
  assert.notEqual(sC1.insightText, sC3.insightText)

  // 车程标准维度：C1 在 7 分钟即覆盖 G2(+40%)，而 C3 在 8 分钟仍未覆盖 G4(9分)
  const tC1 = buildThresholdSensitivity({
    ...SAMPLE_INPUT,
    thresholds: [6, 8, 10, 15],
    anchoredCandidateIds: ['C1'],
    anchoredLabel: '中心候选1',
  })
  const tC3 = buildThresholdSensitivity({
    ...SAMPLE_INPUT,
    thresholds: [6, 8, 10, 15],
    anchoredCandidateIds: ['C3'],
    anchoredLabel: '北郊候选3',
  })
  assert.equal(tC1.points.find(p => p.thresholdMinutes === 8).coveragePct, 60)
  assert.equal(tC3.points.find(p => p.thresholdMinutes === 8).coveragePct, 20)
  assert.equal(tC3.points.find(p => p.thresholdMinutes === 10).coveragePct, 30)
})

test('L5 锚定预算敏感性严格单调不降，且预算约束下支持性价比双路优选', () => {
  // 锚定次优高价站 C3(150万, +10%)，低预算 100 万不得偷切自由贪心(选 C1=+40%) 造成 150 万处覆盖率反跌
  const anchoredBudgets = buildBudgetSensitivity({
    ...SAMPLE_INPUT,
    candidates: [
      { id: 'C1', name: '中心候选1', estimatedTotalCostWan: 100, feasible: true },
      { id: 'C2', name: '东区候选2', estimatedTotalCostWan: 100, feasible: true },
      { id: 'C3', name: '北郊高价站', estimatedTotalCostWan: 150, feasible: true },
    ],
    budgetsWan: [100, 150, 250],
    maxStations: 3,
    anchoredCandidateIds: ['C3'],
    anchoredLabel: '北郊高价站',
  })
  assert.equal(anchoredBudgets.points[0].isBelowAnchor, true)
  assert.equal(anchoredBudgets.points[0].selectedCount, 0)
  assert.equal(anchoredBudgets.points[0].coveragePct, 20)
  assert.equal(anchoredBudgets.points[1].coveragePct, 30)
  assert.equal(anchoredBudgets.points[2].coveragePct, 70)
  for (let i = 1; i < anchoredBudgets.points.length; i += 1) {
    assert.ok(anchoredBudgets.points[i].coveragePct >= anchoredBudgets.points[i - 1].coveragePct)
  }

  // 性价比双路：预算 100 万下，两座 50 万站(共 +70%) 应胜过单座 100 万站(+40%)
  const densityBudgets = buildBudgetSensitivity({
    ...SAMPLE_INPUT,
    candidates: [
      { id: 'C1', name: '高价站', estimatedTotalCostWan: 100, feasible: true },
      { id: 'C2', name: '低价A', estimatedTotalCostWan: 50, feasible: true },
      { id: 'C3', name: '低价B', estimatedTotalCostWan: 50, feasible: true },
    ],
    candidateTravelMinutes: {
      C1: { G2: 7 },
      C2: { G3: 8 },
      C3: { G4: 9 },
    },
    demandByGridId: { G1: 20, G2: 35, G3: 30, G4: 15 },
    budgetsWan: [100],
    maxStations: 2,
  })
  assert.equal(densityBudgets.points[0].selectedCount, 2)
  assert.equal(densityBudgets.points[0].coveragePct, 65)
})

test('CL-RFC-17 可研报告展示 E2SFCA 口径、G1/G2 缓解量与变电余量工程建议', () => {
  const report = buildSitingAssessmentReportData({
    id: 42,
    name: 'E2SFCA 供需闭环方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    selected_candidate_ids: ['C1'],
    snapshot: {
      coverage: {
        mode: 'capacity_gap',
        basis: 'estimated_demand',
        blindGain: 15.5,
        capacityGapGain: 64.5,
        g1RelievedCount: 2,
        g2RelievedCount: 4,
        grid: { before: 10, after: 12, total: 20 },
        demand: { before: 100, after: 180, total: 200 },
      },
      substationRecommendations: [
        {
          candidateId: 'C1',
          candidateName: '七一路分流站',
          gClass: 'G2',
          action: 'new_diversion_station',
          label: '配变受限·新建分流站',
          detail: '周边既有站受场地配变上限约束，建议就近新建分流站。',
        },
      ],
      candidates: [
        { id: 'C1', name: '七一路分流站', coordinates: [113.82, 34.03], stationConfig: { tierLabel: '标准中型站', gunCount: 10, gunPowerKw: 120 } },
      ],
      metrics: {
        baselineCoveragePct: 50,
        afterCoveragePct: 90,
        addedCoveragePct: 40,
      },
    },
  })

  assert.equal(report.sitingMode, 'capacity_gap')
  const md = renderReportToMarkdown(report)
  assert.match(md, /供需能力缺口（E2SFCA 三档衰减）/)
  assert.match(md, /G1 2 格 · G2 4 格/)
  assert.match(md, /纯盲区 \+15\.5 辆 · 能力缺口 \+64\.5 辆/)
  assert.match(md, /配变受限·新建分流站/)

  const html = renderReportToPrintableHtml(report)
  assert.match(html, /供需能力缺口（E2SFCA 三档衰减）/)
})
