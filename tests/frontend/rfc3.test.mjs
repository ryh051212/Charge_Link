import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createRenderer, nextTick, reactive } from 'vue'
import { buildSavedPlansComparison } from '../../frontend/src/features/sites/models/siteSensitivity.js'
import { buildSitingAssessmentReportData, renderReportToMarkdown, renderReportToPrintableHtml } from '../../frontend/src/features/sites/models/siteReportBuilder.js'

import { prepareSavedPlan } from '../../frontend/src/features/sites/models/restorePlan.js'
import { evaluateSitePlan } from '../../frontend/src/features/sites/models/siteSelection.js'

const base = { region: 'weidu', scenario: 'weekday_morning' }

test('8 分钟快照 → 独立 10 分钟评价，约束保留，缺站与取消不提交', async t => {
  const plan = {
    ...base, threshold_minutes: 8, selected_candidate_ids: ['C1'], max_stations: 2,
    snapshot: { constraints: { maxBudgetWan: 115, maxQueueMinutes: 6, maxTotalTransformerKva: 800, stationClearanceM: 220 } },
  }
  const data = {
    zones: [], candidates: [{ id: 'C1' }], gridBaselines: { G: { baselineMinutes: 12 } },
    candidateTravelMinutes: { C1: { G: 9 } },
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(data))
  const controller = new AbortController()
  const prepare = p => prepareSavedPlan(p, [{ id: 'weidu' }], controller.signal)
  const next = await prepare(plan)
  assert.deepEqual(next.constraints, { budget: 115, queue: 6, transformer: 800, clearance: 220, landPrice: null, landMode: 'coop' })
  const copy = evaluateSitePlan({ ...next.data, selectedCandidateIds: next.ids, zoneGridIds: ['G'] })
  assert.equal(copy.travelLimitMinutes, 10)
  assert.equal(copy.coverage.grid.after, 1)
  assert.equal(plan.threshold_minutes, 8)
  await assert.rejects(prepare({ ...plan, selected_candidate_ids: ['C1', 'gone'] }), /仅匹配 1 \/ 2.*gone/)
  await assert.rejects(prepare({ ...plan, selected_candidate_ids: ['gone'] }), /仅匹配 0 \/ 1/)
  const pending = prepare(plan)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})

test('恢复自定义站前先拦截缺站，预设站配置不写入情景缓存', async t => {
  const plan = {
    ...base, threshold_minutes: 10, max_stations: 2, selected_candidate_ids: ['custom', 'gone'],
    snapshot: { candidates: [
      { id: 'custom', isCustom: true, coordinates: [113, 34] },
      { id: 'C1', stationConfig: { tier: 'micro' } },
    ] },
  }
  let evaluations = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('evaluate-point')) {
      evaluations++
      return Response.json({ feasible: true, checks: [], travelMinutes: { G: 6 } })
    }
    return Response.json({ zones: [], candidates: [{ id: 'C1' }], gridBaselines: { G: {} }, candidateTravelMinutes: { C1: { G: 4 } } })
  })
  const prepare = () => prepareSavedPlan(plan, [{ id: 'weidu' }], new AbortController().signal)
  await assert.rejects(prepare(), /gone/)
  assert.equal(evaluations, 0)
  plan.selected_candidate_ids = ['custom', 'C1']
  const next = await prepare()
  assert.equal(next.data.candidates[0].stationConfig, undefined)
  assert.equal(next.configs.get('C1').tier, 'micro')
  assert.equal(next.travel.custom.minutes.G, 6)
  assert.equal(evaluations, 1)
})

test('固定两站，放宽车程阈值不能标优', () => {
  const plans = [8, 10].map((limit, i) => ({
    ...base, id: i + 1, threshold_minutes: limit, coverage_rate: [0.978, 0.99][i],
    selected_candidate_ids: ['zone_center_B', 'zone_south_B'],
  }))
  const { rows } = buildSavedPlansComparison(plans)
  const row = rows.find(r => r.key === 'afterCoveragePct')
  assert.equal(row.cells.some(c => c.isBest), false)
  assert.match(row.label, /车程阈值不同，仅并列展示/)
  plans[0].threshold_minutes = 10
  const legacy = buildSavedPlansComparison(plans).rows.find(r => r.key === 'afterCoveragePct')
  assert.match(legacy.label, /口径未记录/)
  assert.equal(legacy.cells.some(c => c.isBest), false)
})

test('龙子湖补盲只增加网格覆盖，不增加需求覆盖', () => {
  const report = buildSitingAssessmentReportData({
    region: 'zhengzhou_longzihu', scenario: 'weekday_afternoon', threshold_minutes: 10,
    snapshot: {
      metrics: { baselineCoveragePct: 97.1, afterCoveragePct: 100 },
      coverage: {
        basis: 'grid_count_fallback',
        grid: { before: 34, after: 35, total: 35 },
        demand: { before: 100, after: 100, total: 100 },
      },
    },
  })
  for (const body of [renderReportToMarkdown(report), renderReportToPrintableHtml(report)]) {
    assert.match(body, /网格覆盖率.*\+2\.9 个百分点/)
    assert.match(body, /需求指数加权覆盖率.*0\.0 个百分点/)
  }
})

async function mountAssistant(t) {
  const path = new URL('../../frontend/src/features/ai/components/AiAssistantPanel.vue', import.meta.url)
  const { descriptor } = parse(await readFile(path, 'utf8'))
  const { content } = compileScript(descriptor, { id: 'assistant' })
  const script = content.replace(/from '([^']+)'/g, (_, name) =>
    "from '" + (name.startsWith('.') ? new URL(name, path).href : import.meta.resolve(name)) + "'")
  const { default: panel } = await import('data:text/javascript,' + encodeURIComponent(script))
  const props = reactive({ open: true, activeRegionId: 'weidu' })
  const actions = []
  // 挂载真实 setup 与生命周期，测试不需要地图或浏览器 DOM。
  const { createApp } = createRenderer({ createComment: () => ({}), insert() {}, remove() {} })
  const previousWindow = globalThis.window
  globalThis.window = new EventTarget()
  let vm
  const app = createApp({
    setup() {
      vm = panel.setup(props, { expose() {}, emit: (...args) => actions.push(args) })
      return () => null
    },
  })
  let mounted = false
  function unmount() {
    if (mounted) app.unmount()
    mounted = false
  }
  t.after(() => {
    unmount()
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })
  app.mount({})
  mounted = true
  return { vm, props, actions, unmount }
}

test('AI 普通和优化卡片入库时保留计算口径与约束', async t => {
  const { vm } = await mountAssistant(t)
  const saved = []
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    saved.push(JSON.parse(init.body))
    return Response.json({ id: saved.length })
  })
  for (const type of ['siting_plan', 'siting_optimize']) {
    const coverage = { basis: 'grid_count_fallback', grid: { before: 34, after: 35, total: 35 } }
    const constraints = { maxBudgetWan: 115, maxQueueMinutes: 6 }
    await vm.saveGeneratedPlan({ ...base, type, coverage, constraints, threshold_minutes: 8, sites: [{ id: 'C1' }] }, type, 0)
    assert.deepEqual(saved.at(-1).snapshot.coverage, coverage)
    assert.deepEqual(saved.at(-1).snapshot.constraints, constraints)
    assert.equal(saved.at(-1).threshold_minutes, 8)
  }
})

test('助手 A → B → A：迟到定位无效，B 不携带 A 的问题', async t => {
  const { vm, props, actions } = await mountAssistant(t)
  const requests = []
  t.mock.method(globalThis, 'fetch', (_, init) => new Promise(resolve => {
    requests.push({ ...init, finish: () => resolve(Response.json({ reply: '迟到', actions: [{ type: 'fly_to' }] })) })
  }))
  const first = vm.submitPrompt('魏都定位')
  assert.equal(requests.length, 1)
  props.activeRegionId = 'zhengzhou_longzihu'
  await nextTick()
  props.activeRegionId = 'weidu'
  await nextTick()
  requests[0].finish()
  await first
  assert.deepEqual(actions, [])
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(vm.sending.value, false)
  assert.deepEqual(vm.messages.value.map(m => m.id), ['welcome'])
  props.activeRegionId = 'zhengzhou_longzihu'
  await nextTick()
  const second = vm.submitPrompt('龙子湖定位')
  assert.equal(JSON.parse(requests[1].body).region, 'zhengzhou_longzihu')
  assert.deepEqual(JSON.parse(requests[1].body).history, [])
  props.open = false
  await nextTick()
  assert.equal(requests[1].signal.aborted, true)
  requests[1].finish()
  await second
  assert.deepEqual(actions, [])
})

test('助手卸载取消进行中的请求，AbortError 不回填错误消息', async t => {
  const { vm, actions, unmount } = await mountAssistant(t)
  let signal
  t.mock.method(globalThis, 'fetch', (_, init) => new Promise((resolve, reject) => {
    signal = init.signal
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const pending = vm.submitPrompt('定位')
  unmount()
  await pending
  assert.equal(signal.aborted, true)
  assert.equal(vm.sending.value, false)
  assert.deepEqual(vm.messages.value.map(m => m.id), ['welcome'])
  assert.deepEqual(actions, [])
})

test('当前地区的主动切区动作携带来源地区和本次序号', async t => {
  const { vm, actions, props } = await mountAssistant(t)
  props.regionEpoch = 3
  const switchAction = { type: 'switch_region', region_id: 'zhengzhou_longzihu' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ actions: [switchAction] }))
  await vm.submitPrompt('切换到龙子湖')
  assert.deepEqual(actions, [['execute-actions', [switchAction], 'weidu', 3]])
})
