import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, ref } from 'vue'
import {
  DEFAULT_FINANCE_ASSUMPTIONS,
  buildSiteDecisionImpact,
  computeBreakEvenDailyKwhPerGun,
  computeIrrPct,
} from '../../frontend/src/features/sites/models/sitePostImpact.js'
import {
  buildSitingAssessmentReportData,
  renderReportToMarkdown,
  renderReportToPrintableHtml,
} from '../../frontend/src/features/sites/models/siteReportBuilder.js'
import {
  STATIC_RELIABILITY_CSV_TEMPLATE,
  STATIC_RELIABILITY_PRESETS,
  mergeLongReliabilityFactors,
  parseStaticReliabilityCsv,
} from '../../frontend/src/features/sites/models/staticStationReliability.js'
import { reliabilityFactor } from '../../frontend/src/features/inbox/models/stationReliability.js'
import { useStationReliability } from '../../frontend/src/features/inbox/composables/useStationReliability.js'

const baseDecisionInput = {
  candidates: [{ id: 'S09', code: 'S09', coordinates: [113.82, 34.035], estimatedLandPricePerM2: 2600 }],
  stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
  stationRelief: { relievedStations: [] },
  investment: { dailyEnergyKwh: 3200, infillStarts: 24, divertedStarts: 56 },
  substations: [],
}
const decisionWithFinance = overrides => ({
  ...baseDecisionInput,
  financeAssumptions: { ...DEFAULT_FINANCE_ASSUMPTIONS, ...overrides },
})

test('computeIrrPct 手算基准精度达标，无解与边界返回 null', () => {
  // 初始投资 100 万、连续 10 年每年净流入 20 万，解析 IRR ≈ 15.098%。
  const irr = computeIrrPct([-100, ...Array(10).fill(20)])
  assert.ok(Math.abs(irr - 15.098) < 0.1)
  assert.equal(irr, Number(irr.toFixed(1)))
  assert.ok(computeIrrPct([-100, ...Array(10).fill(25)]) > irr)

  assert.equal(computeIrrPct([0, ...Array(10).fill(20)]), null)
  assert.equal(computeIrrPct([-100, ...Array(10).fill(0)]), null)
  assert.equal(computeIrrPct([-100, -10, ...Array(9).fill(-5)]), null)
  // 极端小额流入在折现区间端点仍同号，无解不造假。
  assert.equal(computeIrrPct([-1e16, ...Array(10).fill(1)]), null)
})

test('computeBreakEvenDailyKwhPerGun 手算基准与非法分母保护', () => {
  // 年需覆盖 = 维护 5 + 租金 5 + 直线折旧 100/10 = 20 万元；单枪日需量 = 200000 / (4 × 365 × 0.5) ≈ 273.97。
  const params = {
    totalCapexWan: 100,
    totalGuns: 4,
    annualMaintWan: 5,
    annualRentWan: 5,
    netServiceMarginYuanPerKwh: 0.5,
    revShareRatio: 0,
    opexRetentionRatio: 1,
    years: 10,
  }
  const breakEven = computeBreakEvenDailyKwhPerGun(params)
  assert.ok(Math.abs(breakEven - 274) < 0.2)
  assert.equal(computeBreakEvenDailyKwhPerGun({ ...params, totalGuns: 0 }), null)
  assert.equal(computeBreakEvenDailyKwhPerGun({ ...params, totalGuns: -2 }), null)
  assert.equal(computeBreakEvenDailyKwhPerGun({ ...params, netServiceMarginYuanPerKwh: 0 }), null)
})

test('buildSiteDecisionImpact 默认财务假设向后兼容，增容 null/0/50 与调参单调变化正确', () => {
  const base = buildSiteDecisionImpact(baseDecisionInput)
  const explicitDefaults = buildSiteDecisionImpact(decisionWithFinance({}))
  for (const key of ['totalCapexWan', 'npv10Wan', 'staticPaybackYears', 'dynamicPaybackYears']) {
    assert.equal(explicitDefaults.finance[key], base.finance[key], key)
  }
  assert.equal(base.finance.assumptions.isCustom, false)
  assert.equal(explicitDefaults.finance.assumptions.isCustom, false)
  assert.ok(Number.isFinite(base.finance.irrPct) && base.finance.irrPct > 0)
  assert.ok(Number.isFinite(base.finance.breakEvenDailyKwhPerGun) && base.finance.breakEvenDailyKwhPerGun > 0)

  const zeroExtra = buildSiteDecisionImpact(decisionWithFinance({ gridUpgradeExtraWan: 0 }))
  const extra50 = buildSiteDecisionImpact(decisionWithFinance({ gridUpgradeExtraWan: 50 }))
  assert.equal(zeroExtra.finance.gridUpgradeExtraWan, 0)
  assert.notEqual(zeroExtra.finance.gridUpgradeExtraWan, null)
  assert.equal(zeroExtra.finance.totalCapexWan, base.finance.totalCapexWan)
  assert.equal(extra50.finance.gridUpgradeExtraWan, 50)
  assert.equal(extra50.finance.totalCapexWan, Number((base.finance.totalCapexWan + 50).toFixed(1)))
  assert.equal(extra50.finance.assumptions.isCustom, true)

  const lowMargin = buildSiteDecisionImpact(decisionWithFinance({ netServiceMarginYuanPerKwh: 0.3 }))
  const highMargin = buildSiteDecisionImpact(decisionWithFinance({ netServiceMarginYuanPerKwh: 0.5 }))
  assert.ok(lowMargin.finance.npv10Wan < base.finance.npv10Wan)
  assert.ok(base.finance.npv10Wan < highMargin.finance.npv10Wan)
  assert.ok(highMargin.finance.breakEvenDailyKwhPerGun < lowMargin.finance.breakEvenDailyKwhPerGun)

  const highDiscount = buildSiteDecisionImpact(decisionWithFinance({ discountRatePct: 12 }))
  assert.ok(highDiscount.finance.npv10Wan < base.finance.npv10Wan)
  assert.equal(highDiscount.finance.staticPaybackYears, base.finance.staticPaybackYears)
})

test('五项 CAPEX 自定义报价覆盖后联动重算 CAPEX/NPV/IRR/盈亏平衡并保留估算值', () => {
  const base = buildSiteDecisionImpact(baseDecisionInput)
  const estimated = base.finance.estimatedCapex
  assert.ok(estimated.equip > 0 && estimated.transformer > 0 && estimated.gridLine > 0 && estimated.civil > 0 && estimated.land > 0)
  assert.equal(DEFAULT_FINANCE_ASSUMPTIONS.equipCostWan, null)
  assert.equal(DEFAULT_FINANCE_ASSUMPTIONS.landCapexWan, null)

  const baseItems = Object.fromEntries(base.finance.capexItems.map(item => [item.key, item.valueWan]))
  assert.equal(baseItems.equip, estimated.equip)
  assert.equal(baseItems.land, estimated.land)

  const custom = buildSiteDecisionImpact(decisionWithFinance({
    equipCostWan: estimated.equip + 80,
    transformerCostWan: 12.5,
    gridLineCostWan: 8,
    civilCostWan: 20,
    landCapexWan: 0,
  }))
  assert.equal(custom.finance.assumptions.isCustom, true)
  assert.equal(custom.finance.assumptions.landCapexWan, 0)
  assert.notEqual(custom.finance.assumptions.landCapexWan, null)
  assert.deepEqual(custom.finance.estimatedCapex, estimated)
  const customItems = Object.fromEntries(custom.finance.capexItems.map(item => [item.key, item.valueWan]))
  assert.equal(customItems.equip, estimated.equip + 80)
  assert.equal(customItems.transformer, 12.5)
  assert.equal(customItems.gridLine, 8)
  assert.equal(customItems.civil, 20)
  assert.equal(customItems.land, 0)
  assert.equal(
    custom.finance.totalCapexWan,
    Number((customItems.equip + 12.5 + 8 + 20 + 0).toFixed(1)),
  )

  const rank = value => (typeof value === 'number' && Number.isFinite(value) ? value : Infinity)
  assert.ok(custom.finance.npv10Wan < base.finance.npv10Wan)
  assert.ok(custom.finance.irrPct < base.finance.irrPct)
  assert.ok(custom.finance.breakEvenDailyKwhPerGun > base.finance.breakEvenDailyKwhPerGun)
  assert.ok(rank(custom.finance.staticPaybackYears) >= rank(base.finance.staticPaybackYears))
  assert.ok(rank(custom.finance.dynamicPaybackYears) >= rank(base.finance.dynamicPaybackYears))
  assert.ok(rank(custom.finance.paybackRangeYears.base) >= rank(base.finance.paybackRangeYears.base))
  assert.notEqual(custom.finance.npvSeries[6].npvWan, base.finance.npvSeries[6].npvWan)

  // 显式 0 报价区别于未覆盖：仅 landCapexWan 为 0 时其余四项仍沿用估算值
  const zeroLand = buildSiteDecisionImpact(decisionWithFinance({ landCapexWan: 0 }))
  assert.equal(zeroLand.finance.assumptions.isCustom, true)
  assert.equal(zeroLand.finance.estimatedCapex.land, estimated.land)
  assert.equal(zeroLand.finance.capexItems.find(item => item.key === 'land').valueWan, 0)
  assert.equal(
    zeroLand.finance.totalCapexWan,
    Number((base.finance.totalCapexWan - estimated.land).toFixed(1)),
  )

  // 报告口径同步：totalCapexWan 与自定义报价摘要反映在 Markdown / 打印 HTML
  const plan = {
    id: 33,
    name: '五项报价覆盖方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    selected_candidate_ids: ['S09'],
    snapshot: {
      candidates: [{ id: 'S09', name: 'S09', coordinates: [113.82, 34.035] }],
      metrics: { totalCapexWan: base.finance.totalCapexWan },
    },
  }
  const report = buildSitingAssessmentReportData(plan, { financeDecision: custom.finance })
  assert.equal(report.finance.totalCapexWan, custom.finance.totalCapexWan)
  assert.equal(report.finance.assumptions.isCustom, true)
  for (const body of [renderReportToMarkdown(report), renderReportToPrintableHtml(report)]) {
    assert.match(body, /自定义报价/)
    assert.match(body, /用地 0 万元/)
    assert.ok(body.includes(`${custom.finance.totalCapexWan.toFixed(1)} 万元`))
  }
})

test('SiteBottomDock 财务调参使用 Teleport to="body" 并绑定五项投资报价输入', () => {
  const source = readFileSync(
    new URL('../../frontend/src/features/sites/components/SiteBottomDock.vue', import.meta.url),
    'utf8',
  )
  assert.ok(source.includes('<Teleport to="body">'))
  assert.ok(source.includes('ref="financeTuneBtnRef"'))
  for (const key of ['equipCostWan', 'transformerCostWan', 'gridLineCostWan', 'civilCostWan', 'landCapexWan']) {
    assert.ok(source.includes(key), `缺少 ${key} 绑定`)
  }
  assert.ok(source.includes('financeEstimatedCapex'))
  assert.ok(source.includes('estimatedCapex'))
  assert.ok(source.includes("event.key !== 'Escape'"))
  assert.ok(source.includes('data-finance-tune-trigger'))
  assert.match(source, /五项投资（万，留空用估算）/)
  assert.match(source, /收益与折现/)
})

test('利用率情景缩放日均电量，回收期区间满足保守≥基准≥乐观', () => {
  const base = buildSiteDecisionImpact(baseDecisionInput)
  const conservative = buildSiteDecisionImpact(decisionWithFinance({ utilizationScenario: 'conservative' }))
  const optimistic = buildSiteDecisionImpact(decisionWithFinance({ utilizationScenario: 'optimistic' }))

  assert.ok(conservative.finance.dailyEnergyKwh < base.finance.dailyEnergyKwh)
  assert.ok(base.finance.dailyEnergyKwh < optimistic.finance.dailyEnergyKwh)
  assert.ok(conservative.finance.npv10Wan < base.finance.npv10Wan)
  assert.ok(base.finance.npv10Wan < optimistic.finance.npv10Wan)
  assert.equal(conservative.finance.assumptions.isCustom, true)

  const rank = value => (typeof value === 'number' && Number.isFinite(value) ? value : Infinity)
  const range = base.finance.paybackRangeYears
  assert.deepEqual(Object.keys(range).sort(), ['base', 'conservative', 'optimistic'])
  assert.ok(rank(range.conservative) >= rank(range.base))
  assert.ok(rank(range.base) >= rank(range.optimistic))
})

test('可研报告 Markdown 与打印 HTML 同步输出 IRR、盈亏平衡、10 年 NPV 与缺失占位', () => {
  const assumptions = { ...DEFAULT_FINANCE_ASSUMPTIONS, utilizationScenario: 'optimistic', isCustom: true }
  const financeDecision = {
    irrPct: 18.4,
    breakEvenDailyKwhPerGun: 142,
    npv10Wan: 123.4,
    paybackRangeYears: { conservative: 7.2, base: 6.1, optimistic: 5.3 },
    assumptions,
  }
  const plan = {
    id: 31,
    name: 'D3-A 财务投决测试方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    threshold_minutes: 10,
    max_stations: 2,
    selected_candidate_ids: ['C1'],
    snapshot: {
      candidates: [{
        id: 'C1',
        name: '七一路快充站',
        coordinates: [113.82, 34.03],
        stationConfig: { tierLabel: '标准中型站', gunCount: 10, gunPowerKw: 120 },
      }],
      metrics: {
        totalCapexWan: 230,
        dailyAddedKwh: 1800,
        annualNetRevenueWan: 62.5,
        paybackYears: 3.7,
        paybackMode: 'dynamic',
        irrPct: financeDecision.irrPct,
        breakEvenDailyKwhPerGun: financeDecision.breakEvenDailyKwhPerGun,
        npv10Wan: financeDecision.npv10Wan,
        paybackRangeYears: financeDecision.paybackRangeYears,
        assumptions,
      },
    },
  }
  const report = buildSitingAssessmentReportData(plan, { regionName: '魏都区', financeDecision })
  for (const body of [renderReportToMarkdown(report), renderReportToPrintableHtml(report)]) {
    assert.match(body, /IRR|内部收益率/)
    assert.match(body, /18\.4/)
    assert.match(body, /盈亏平衡/)
    assert.match(body, /142/)
    assert.match(body, /NPV/)
    assert.match(body, /123\.4/)
    assert.doesNotMatch(body, /undefined/)
  }

  const emptyPlan = {
    id: 32,
    name: '缺失财评占位方案',
    region: 'weidu',
    scenario: 'weekday_morning',
    snapshot: { metrics: {} },
  }
  const emptyReport = buildSitingAssessmentReportData(emptyPlan)
  for (const body of [renderReportToMarkdown(emptyReport), renderReportToPrintableHtml(emptyReport)]) {
    assert.match(body, /IRR|内部收益率/)
    assert.match(body, /盈亏平衡/)
    assert.match(body, /—/)
    assert.doesNotMatch(body, /NaN|undefined/)
  }
})

test('静态标定预设与 CSV 模板有效，解析支持 BOM、制表符、中文表头、0 分与站名回退', () => {
  assert.deepEqual(STATIC_RELIABILITY_PRESETS.map(p => p.score), [45, 58, 64])
  assert.ok(STATIC_RELIABILITY_CSV_TEMPLATE.includes('station_id,station_name,score,note'))
  const stations = [
    { id: 'ST001', name: '老城站' },
    { id: 'ST002', name: '东区站' },
    { id: 'ST003', name: '北环站' },
  ]

  // 制表符 + 中文表头 + BOM；0 分是有效标定，不能被当作缺失。
  const csv = '\uFEFF站点ID\t站名\t健康度\t备注\r\nST001\t\t0\t设备老化停用\n\t东区站\t58\t频繁故障\nST999\t不存在站\t66\t\nST003\t\t120\t超界\nST002\t\tNaN\t\n'
  const { matched, unmatched } = parseStaticReliabilityCsv(csv, stations)
  assert.deepEqual(
    matched.map(row => [row.stationId, row.stationName, row.score, row.factor, row.note, row.source]),
    [
      ['ST001', '老城站', 0, reliabilityFactor(0), '设备老化停用', 'csv'],
      ['ST002', '东区站', 58, reliabilityFactor(58), '频繁故障', 'csv'],
    ],
  )
  assert.equal(matched[0].factor, 0.2)
  assert.equal(matched[1].factor, 0.77)
  assert.deepEqual(unmatched.map(row => row.line), [4, 5, 6])
  assert.match(unmatched[0].reason, /未匹配/)
  assert.match(unmatched[1].reason, /0–100/)
  assert.match(unmatched[2].reason, /无效/)

  // 英文表头 + 逗号 + 带引号备注，站点 ID 精确优先于同名站名。
  const english = parseStaticReliabilityCsv(
    'station_id,station_name,score,note\nST002,老城站,45,"老化, 待复核"\n',
    stations,
  )
  assert.equal(english.matched.length, 1)
  assert.equal(english.matched[0].stationId, 'ST002')
  assert.equal(english.matched[0].stationName, '东区站')
  assert.equal(english.matched[0].note, '老化, 待复核')
  assert.equal(english.unmatched.length, 0)

  // 标准模板本身可被解析：ST001 按站点 ID 命中，站名取站点集合真实名称。
  const templateResult = parseStaticReliabilityCsv(STATIC_RELIABILITY_CSV_TEMPLATE, stations)
  assert.equal(templateResult.matched.length, 1)
  assert.equal(templateResult.matched[0].stationName, '老城站')
  assert.equal(templateResult.unmatched.length, 0)
})

test('mergeLongReliabilityFactors 双轨合并：保留实时折减，静态标定显式覆盖并可抬回健康', () => {
  const liveScores = {
    A: { longFactor: 0.65 },
    B: { longFactor: 0.8 },
    C: { longFactor: 1 },
  }
  const manualById = {
    B: { score: 45, note: '老化', source: 'manual' },
    C: { score: 58, note: 'CSV 标定', source: 'csv' },
    A: { score: 90, note: '已整改', source: 'manual' },
  }
  const merged = mergeLongReliabilityFactors(liveScores, manualById)
  assert.deepEqual(Object.keys(merged.factorsById).sort(), ['B', 'C'])
  assert.equal(merged.factorsById.B, reliabilityFactor(45))
  assert.equal(merged.factorsById.C, reliabilityFactor(58))
  assert.deepEqual(merged.counts, { history: 2, manual: 2, total: 2 })

  const empty = mergeLongReliabilityFactors()
  assert.deepEqual(empty, { factorsById: {}, counts: { history: 0, manual: 0, total: 0 } })
})

test('离线或历史请求失败时静态标定仍可增删、导入 CSV 并输出长期系数', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  const scope = effectScope()
  t.after(() => scope.stop())
  const stations = ref([
    { id: 'ST001', name: '老城站', gunCount: 6 },
    { id: 'ST002', name: '东区站', gunCount: 4 },
  ])
  const model = scope.run(() => useStationReliability(stations, ref({ username: 'tester' }), ref(0), ref('')))
  model.clearManualStations()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(model.status.value, 'error')
  assert.equal(model.longReliabilityFactors.value.counts.total, 0)

  assert.equal(model.setManualStation('', { score: 50 }), false)
  assert.equal(model.setManualStation('ST001', { score: '' }), false)
  assert.equal(model.setManualStation('ST001', { score: 101 }), false)
  assert.equal(model.setManualStation('ST001', { score: 0, note: '严重老化', source: 'manual' }), true)
  assert.equal(model.manualById.value.ST001.score, 0)
  assert.equal(model.longReliabilityFactors.value.factorsById.ST001, 0.2)

  const imported = model.importManualCsv(
    'station_id,station_name,score,note\nST002,东区站,58,频繁故障\nX9,无此站,40,\n',
  )
  assert.equal(imported.matched.length, 1)
  assert.equal(imported.matched[0].source, 'csv')
  assert.equal(imported.unmatched.length, 1)
  assert.equal(model.manualById.value.ST002.source, 'csv')
  assert.equal(model.longReliabilityFactors.value.factorsById.ST002, reliabilityFactor(58))
  assert.deepEqual(model.longReliabilityFactors.value.counts, { history: 0, manual: 2, total: 2 })

  model.removeManualStation('ST001')
  assert.equal(model.manualById.value.ST001, undefined)
  assert.equal(model.longReliabilityFactors.value.counts.total, 1)
  model.clearManualStations()
  assert.deepEqual(model.manualById.value, {})
})
