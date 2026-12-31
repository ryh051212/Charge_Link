import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSavedPlansComparison,
} from '../../frontend/src/features/sites/models/siteSensitivity.js'
import {
  buildSitingAssessmentReportData,
  CARBON_SCENARIO_PARAMS,
  estimateCarbonSavings,
  renderReportToMarkdown,
  renderReportToPrintableHtml,
} from '../../frontend/src/features/sites/models/siteReportBuilder.js'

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
