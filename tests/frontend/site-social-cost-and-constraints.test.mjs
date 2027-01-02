import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_TYPICAL_HARD_CONSTRAINTS } from '../../frontend/src/features/sites/models/siteConstants.js'
import {
  ANNUALIZED_SOCIAL_COST_PARAMS,
  buildAnnualizedSocialCostCurve,
  buildConstraintBeforeAfterSummary,
  computeAnnualizedSocialCost,
  computeCapitalRecoveryFactor,
} from '../../frontend/src/features/sites/models/siteEconomics.js'
import {
  buildSitingAssessmentReportData,
  renderReportToMarkdown,
  renderReportToPrintableHtml,
} from '../../frontend/src/features/sites/models/siteReportBuilder.js'

test('CRF 与年化综合社会成本四项汇总严格等于总额（万元/年），默认不计入网损', () => {
  const crf8 = computeCapitalRecoveryFactor(0.08, 10)
  const expectedCrf8 = (0.08 * (1.08 ** 10)) / ((1.08 ** 10) - 1)
  assert.ok(Math.abs(crf8 - expectedCrf8) < 1e-12)
  assert.equal(computeCapitalRecoveryFactor(0, 10), 0.1)
  assert.equal(computeCapitalRecoveryFactor(-0.05, 10), null)
  assert.equal(computeCapitalRecoveryFactor(0.08, 0), null)

  const res = computeAnnualizedSocialCost({
    stationCount: 2,
    totalCapexWan: 280,
    equipCostWan: 190,
    annualRentWan: 5.6,
    dailyTrips: 1200,
    avgDriveMinutes: 6.4,
    avgQueueMinutes: 4.2,
    dailyEnergyKwh: 31080,
  })

  assert.equal(res.unit, '万元/年')
  assert.equal(res.gridLossIncluded, false)
  assert.equal(res.annualGridLossWan, null)
  assert.match(res.gridLossNote, /未含真实配网潮流/)
  assert.deepEqual(res.missingComponents, [])

  const sum4 = Number((
    res.annualizedCapexWan
    + res.annualOmWan
    + res.annualDetourEnergyWan
    + res.annualQueueTimeWan
  ).toFixed(2))
  assert.equal(res.totalAnnualCostWan, sum4, '默认 4 项之和必须与总额严格一致')

  // 手算校验单一项量纲与数值
  const expectedCapex = Number((280 * crf8).toFixed(2))
  const expectedOm = Number((190 * 0.042 + 2 * 1.8 + 5.6).toFixed(2))
  const expectedDetour = Number(((1200 * 365 * ((6.4 / 60) * 25 * 0.16) * 1.05) / 10000).toFixed(2))
  const expectedQueue = Number(((1200 * 365 * (4.2 / 60) * 45) / 10000).toFixed(2))
  assert.equal(res.annualizedCapexWan, expectedCapex)
  assert.equal(res.annualOmWan, expectedOm)
  assert.equal(res.annualDetourEnergyWan, expectedDetour)
  assert.equal(res.annualQueueTimeWan, expectedQueue)

  // 开启可选网损粗估时：5 项之和与总额严格一致并显式声明非真实潮流
  const withLoss = computeAnnualizedSocialCost({
    stationCount: 2,
    totalCapexWan: 280,
    equipCostWan: 190,
    annualRentWan: 5.6,
    dailyTrips: 1200,
    avgDriveMinutes: 6.4,
    avgQueueMinutes: 4.2,
    dailyEnergyKwh: 31080,
    includeOptionalGridLoss: true,
  })
  assert.equal(withLoss.gridLossIncluded, true)
  assert.ok(withLoss.annualGridLossWan > 0)
  assert.match(withLoss.gridLossNote, /非真实配网潮流/)
  const sum5 = Number((
    withLoss.annualizedCapexWan
    + withLoss.annualOmWan
    + withLoss.annualDetourEnergyWan
    + withLoss.annualQueueTimeWan
    + withLoss.annualGridLossWan
  ).toFixed(2))
  assert.equal(withLoss.totalAnnualCostWan, sum5, '开启可选网损后 5 项之和必须与总额严格一致')
})

test('年化综合社会成本严格守住 null ≠ 0：缺任一必需项保留 null 且总额为 null，0 值正常参与计算', () => {
  // 0 站现状且 0 排队：0 是有效数值，不应被当作缺失
  const zeroBaseline = computeAnnualizedSocialCost({
    stationCount: 0,
    totalCapexWan: 0,
    equipCostWan: null,
    dailyTrips: 800,
    avgDriveMinutes: 8,
    avgQueueMinutes: 0,
  })
  assert.equal(zeroBaseline.annualizedCapexWan, 0)
  assert.equal(zeroBaseline.annualOmWan, 0)
  assert.equal(zeroBaseline.annualQueueTimeWan, 0)
  assert.ok(zeroBaseline.annualDetourEnergyWan > 0)
  assert.equal(zeroBaseline.totalAnnualCostWan, zeroBaseline.annualDetourEnergyWan)

  // 缺失 CAPEX
  const missCapex = computeAnnualizedSocialCost({
    stationCount: 1, totalCapexWan: null, equipCostWan: 100, dailyTrips: 800, avgDriveMinutes: 6, avgQueueMinutes: 3,
  })
  assert.equal(missCapex.annualizedCapexWan, null)
  assert.equal(missCapex.totalAnnualCostWan, null)
  assert.ok(missCapex.missingComponents.includes('annualizedCapexWan'))

  // 建站数 > 0 但缺设备费 -> 运维缺失，总额为 null
  const missOm = computeAnnualizedSocialCost({
    stationCount: 1, totalCapexWan: 150, equipCostWan: null, dailyTrips: 800, avgDriveMinutes: 6, avgQueueMinutes: 3,
  })
  assert.equal(missOm.annualOmWan, null)
  assert.equal(missOm.totalAnnualCostWan, null)

  // 缺排队时长 -> 排队成本 null，总额 null
  const missQueue = computeAnnualizedSocialCost({
    stationCount: 1, totalCapexWan: 150, equipCostWan: 100, dailyTrips: 800, avgDriveMinutes: 6, avgQueueMinutes: null,
  })
  assert.equal(missQueue.annualQueueTimeWan, null)
  assert.equal(missQueue.totalAnnualCostWan, null)

  // 开启可选网损但缺日电量 -> 网损 null 且总额 null
  const missEnergyForLoss = computeAnnualizedSocialCost({
    stationCount: 1, totalCapexWan: 150, equipCostWan: 100, dailyTrips: 800, avgDriveMinutes: 6, avgQueueMinutes: 3,
    dailyEnergyKwh: null, includeOptionalGridLoss: true,
  })
  assert.equal(missEnergyForLoss.annualGridLossWan, null)
  assert.equal(missEnergyForLoss.totalAnnualCostWan, null)
  assert.ok(missEnergyForLoss.missingComponents.includes('annualGridLossWan'))
})

test('按推荐站数 N 变化的权衡曲线各项汇总与总额严格一致、缺失需求时保留 null', () => {
  const candidates = [
    { id: 'c1', coordinates: [113.82, 34.03], zoneId: 'zone_center' },
    { id: 'c2', coordinates: [113.84, 34.04], zoneId: 'zone_east' },
    { id: 'c3', coordinates: [113.80, 34.02], zoneId: 'zone_west' },
  ]
  const zoneGridIds = ['g1', 'g2', 'g3', 'g4']
  const gridBaselines = {
    g1: { baselineCovered: false, baselineMinutes: null },
    g2: { baselineCovered: false, baselineMinutes: null },
    g3: { baselineCovered: true, baselineMinutes: 8.5 },
    g4: { baselineCovered: true, baselineMinutes: 6.0 },
  }
  const demandByGridId = { g1: 120, g2: 100, g3: 90, g4: 70 }
  const candidateTravelMinutes = {
    c1: { g1: 3.5, g2: 9.0, g3: 5.0, g4: 6.0 },
    c2: { g1: 11.0, g2: 3.0, g3: 4.5, g4: 5.0 },
    c3: { g1: 9.0, g2: 12.0, g3: 4.0, g4: 4.0 },
  }
  const resourceByCandidateId = {
    c1: { capexWan: 150, estimatedQueueMinutes: 3.2 },
    c2: { capexWan: 145, estimatedQueueMinutes: 2.8 },
    c3: { capexWan: 140, estimatedQueueMinutes: 2.5 },
  }

  const curve = buildAnnualizedSocialCostCurve({
    orderedCandidates: candidates,
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    resourceByCandidateId,
    maxN: 3,
  })

  assert.equal(curve.unit, '万元/年')
  assert.equal(curve.points.length, 4)
  assert.equal(curve.includeOptionalGridLoss, false)
  assert.ok(curve.optimalN !== null && curve.optimalN >= 0 && curve.optimalN <= 3)

  for (let i = 0; i < curve.points.length; i += 1) {
    const pt = curve.points[i]
    const sum = Number((
      pt.annualizedCapexWan + pt.annualOmWan + pt.annualDetourEnergyWan + pt.annualQueueTimeWan
    ).toFixed(2))
    assert.equal(pt.totalAnnualCostWan, sum, `N=${pt.n} 各项之和应与总额严格一致`)
    assert.equal(pt.annualGridLossWan, null)
    if (i > 0) {
      assert.ok(pt.annualizedCapexWan > curve.points[i - 1].annualizedCapexWan, '年化固投应随 N 单调上升')
      assert.ok(pt.annualOmWan > curve.points[i - 1].annualOmWan, '年化运维应随 N 单调上升')
      assert.ok(pt.annualDetourEnergyWan <= curve.points[i - 1].annualDetourEnergyWan, '用户转移耗电应随 N 非增')
      assert.ok(pt.annualQueueTimeWan <= curve.points[i - 1].annualQueueTimeWan, '排队时间成本应随 N 非增')
    }
  }

  // 缺失需求与基线时：严守 null ≠ 0，用户转移耗电、排队与总额保持 null
  const missingCurve = buildAnnualizedSocialCostCurve({
    orderedCandidates: candidates,
    zoneGridIds,
    gridBaselines: {},
    candidateTravelMinutes,
    demandByGridId: {},
    maxN: 2,
  })
  assert.equal(missingCurve.optimalN, null)
  for (const pt of missingCurve.points) {
    assert.equal(pt.annualDetourEnergyWan, null)
    assert.equal(pt.annualQueueTimeWan, null)
    assert.equal(pt.totalAnnualCostWan, null)
  }
})

test('约束前 vs 约束后摘要对比准确统计站数、覆盖率与淘汰原因，且默认启用典型硬约束', () => {
  const diff = buildConstraintBeforeAfterSummary({
    unconstrainedResult: {
      selectedIds: ['c1', 'c2'],
      evaluation: { planCoveragePct: 76.4, gainedDemand: 180 },
      resourceUsage: { totalCapexWan: 340 },
    },
    constrainedResult: {
      selectedIds: ['c1'],
      evaluation: { planCoveragePct: 62.1, gainedDemand: 112 },
      resourceUsage: { totalCapexWan: 165 },
      rejectedCandidates: [
        { candidateId: 'c3', reasons: ['budget_exceeded', 'queue_limit_exceeded'] },
        { candidateId: 'c4', reasons: ['total_transformer_exceeded'] },
      ],
    },
    constraints: DEFAULT_TYPICAL_HARD_CONSTRAINTS,
    candidates: [
      { id: 'c1', feasible: true },
      { id: 'c2', feasible: true },
      { id: 'c3', feasible: true },
      { id: 'c4', feasible: true },
      { id: 'c5', feasible: false },
    ],
  })

  assert.equal(diff.hasActiveConstraints, true)
  assert.equal(diff.before.stationCount, 2)
  assert.equal(diff.before.coveragePct, 76.4)
  assert.equal(diff.after.stationCount, 1)
  assert.equal(diff.after.coveragePct, 62.1)
  assert.equal(diff.delta.stationCount, -1)
  assert.equal(diff.delta.coveragePctPoints, -14.3)
  assert.equal(diff.hardConstraintRejectedCount, 2)
  assert.equal(diff.redlineBlockedCount, 1)
  assert.equal(diff.rejectedTotalCount, 3)

  // 验证工作区默认已切换为典型硬约束情景，且可折叠曲线默认收起
  const workspaceSrc = readFileSync(
    new URL('../../frontend/src/features/sites/composables/useSiteWorkspace.js', import.meta.url),
    'utf8',
  )
  const dockSrc = readFileSync(
    new URL('../../frontend/src/features/sites/components/SiteBottomDock.vue', import.meta.url),
    'utf8',
  )
  assert.match(workspaceSrc, /siteMaxBudgetWan = ref\(DEFAULT_TYPICAL_HARD_CONSTRAINTS\.maxBudgetWan\)/)
  assert.match(workspaceSrc, /siteMaxTransformerKva = ref\(DEFAULT_TYPICAL_HARD_CONSTRAINTS\.maxTotalTransformerKva\)/)
  assert.match(workspaceSrc, /siteMaxQueueMinutes = ref\(DEFAULT_TYPICAL_HARD_CONSTRAINTS\.maxQueueMinutes\)/)
  assert.match(workspaceSrc, /siteIncludeOptionalGridLoss = ref\(false\)/)
  assert.match(dockSrc, /const socialCostOpen = ref\(false\)/)
  assert.match(dockSrc, /年化综合社会成本权衡/)
  // 底部看板已移除重复卷帘按钮，且成本回本容器支持纵向滚动、两栏不硬占 100% 高度，防止卡片重叠
  assert.doesNotMatch(dockSrc, /toggle-curtain/, '底部看板不应保留重复的卷帘开关')
  assert.doesNotMatch(dockSrc, /主图卷帘/, '底部看板不应保留主图卷帘按钮')
  assert.match(dockSrc, /\.dock-tab-body\s*\{[\s\S]*?overflow-y:\s*auto/)

  // 卷帘开启时仅展示相关线路与端点，取消六边形与辐射面着色，并隐藏底图彩色叠加层与顶栏重叠加条
  const curtainSrc = readFileSync(
    new URL('../../frontend/src/features/sites/components/SiteCurtainOverlay.vue', import.meta.url),
    'utf8',
  )
  const siteLayersSrc = readFileSync(
    new URL('../../frontend/src/features/sites/composables/useSiteMapLayers.js', import.meta.url),
    'utf8',
  )
  const mapCardSrc = readFileSync(
    new URL('../../frontend/src/features/map/components/DemandMapCard.vue', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(curtainSrc, /hexCells/, '卷帘层不应绘制彩色六边形面')
  assert.doesNotMatch(curtainSrc, /ringAfterPx|ringBeforePx/, '卷帘层不应绘制着色辐射圈')
  assert.match(curtainSrc, /curtain-flow-arc/, '卷帘层应保留新站到老站分流线路')
  assert.match(curtainSrc, /curtain-substation/, '卷帘层应保留最近 10kV 变电站连线')
  assert.match(siteLayersSrc, /if \(ctx\?\.curtainOpen\) return/, '卷帘开启时底图应清空无关彩色选址图层')
  assert.match(mapCardSrc, /v-if="!isSiteCurtainActive" class="atlas-top-stack"/, '卷帘开启时应隐藏顶部重叠加条')
})

test('一页式比选报告同步输出约束前后对照、年化综合社会成本表与 SVG 曲线', () => {
  const curve = buildAnnualizedSocialCostCurve({
    orderedCandidates: [{ id: 'c1', coordinates: [113.82, 34.03] }],
    zoneGridIds: ['g1'],
    gridBaselines: { g1: { baselineCovered: false, baselineMinutes: null } },
    candidateTravelMinutes: { c1: { g1: 4.0 } },
    demandByGridId: { g1: 100 },
    maxN: 1,
  })
  const diff = buildConstraintBeforeAfterSummary({
    unconstrainedResult: { selectedIds: ['c1'], evaluation: { planCoveragePct: 80 } },
    constrainedResult: { selectedIds: ['c1'], evaluation: { planCoveragePct: 80 }, rejectedCandidates: [] },
    constraints: DEFAULT_TYPICAL_HARD_CONSTRAINTS,
  })

  const report = buildSitingAssessmentReportData({
    name: '硬约束与社会成本验证方案',
    scenario: 'weekday_morning',
    selected_candidate_ids: ['c1'],
    snapshot: {
      candidates: [{ id: 'c1', name: '测试候选站', coordinates: [113.82, 34.03] }],
      constraints: { ...DEFAULT_TYPICAL_HARD_CONSTRAINTS },
      constraintComparison: diff,
      annualizedSocialCostCurve: curve,
    },
  })

  const md = renderReportToMarkdown(report)
  const html = renderReportToPrintableHtml(report)
  assert.match(md, /约束前 vs 约束后摘要对比/)
  assert.match(md, /按推荐站数 N 变化的年化综合社会成本权衡（万元\/年）/)
  assert.match(md, /未含真实配网潮流 \/ 暂不计入/)
  assert.match(html, /约束前 vs 约束后摘要对比/)
  assert.match(html, /年化综合社会成本权衡曲线/)
  assert.match(html, /<svg viewBox="0 0 540 148"/)
  assert.ok(ANNUALIZED_SOCIAL_COST_PARAMS.discountRate === 0.08)
})
