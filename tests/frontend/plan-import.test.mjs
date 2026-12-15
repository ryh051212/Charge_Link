import assert from 'node:assert/strict'
import test from 'node:test'

import { parsePlanImportJson } from '../../frontend/src/features/sites/models/planImport.js'

// 导出的方案 JSON 再次导入时应原样还原为可入库的请求体
test('parsePlanImportJson 完整还原导出文件并保留地区与快照', () => {
  const exported = {
    exported_at: '2026-12-11T10:00:00.000Z',
    id: 12,
    region: 'zhengzhou_longzihu',
    name: '龙子湖早高峰补盲',
    scenario: 'weekday_morning',
    threshold_minutes: 8,
    max_stations: 2,
    coverage_rate: 0.990543,
    selected_candidate_ids: ['zhengzhou_longzihu_cand_1', 'custom_1'],
    note: '靠近高校园区',
    snapshot: {
      stationConfig: { tier: 'fast', gunCount: 12, gunPowerKw: 180 },
      candidates: [{ id: 'custom_1', coordinates: [113.8123, 34.0312], isCustom: true }],
    },
  }

  const { plan, warnings } = parsePlanImportJson(JSON.stringify(exported))
  assert.deepEqual(warnings, [])
  assert.equal(plan.region, 'zhengzhou_longzihu')
  assert.equal(plan.name, '龙子湖早高峰补盲')
  assert.equal(plan.scenario, 'weekday_morning')
  assert.equal(plan.threshold_minutes, 8)
  assert.equal(plan.max_stations, 2)
  assert.equal(plan.coverage_rate, 0.990543)
  assert.deepEqual(plan.selected_candidate_ids, ['zhengzhou_longzihu_cand_1', 'custom_1'])
  assert.equal(plan.note, '靠近高校园区')
  assert.deepEqual(plan.snapshot, exported.snapshot)
})

test('parsePlanImportJson 缺省字段时补默认值并给出告警', () => {
  const { plan, warnings } = parsePlanImportJson(JSON.stringify({ name: '  只有名称  ' }))

  assert.equal(plan.name, '只有名称')
  assert.equal(plan.region, '')
  assert.equal(plan.scenario, 'weekday_night')
  assert.equal(plan.threshold_minutes, 10)
  assert.equal(plan.max_stations, 5)
  assert.equal(plan.coverage_rate, null)
  assert.deepEqual(plan.selected_candidate_ids, [])
  assert.deepEqual(plan.snapshot, {})
  assert.ok(warnings.some(msg => msg.includes('情景')))
})

test('parsePlanImportJson 对非法数值收敛到合法区间并告警', () => {
  const { plan, warnings } = parsePlanImportJson(
    JSON.stringify({
      name: '脏数据方案',
      threshold_minutes: -3,
      max_stations: 99,
      coverage_rate: 1.5,
      selected_candidate_ids: [' A ', '', null, 7],
      note: 'x'.repeat(520),
      snapshot: ['不是对象'],
    }),
  )

  assert.equal(plan.threshold_minutes, 10)
  assert.equal(plan.max_stations, 20)
  assert.equal(plan.coverage_rate, null)
  assert.deepEqual(plan.selected_candidate_ids, ['A', '7'])
  assert.equal(plan.note.length, 500)
  assert.deepEqual(plan.snapshot, {})
  assert.ok(warnings.some(msg => msg.includes('情景')))
  assert.ok(warnings.some(msg => msg.includes('车程阈值')))
  assert.ok(warnings.some(msg => msg.includes('预算站数')))
  assert.ok(warnings.some(msg => msg.includes('覆盖率')))
  assert.ok(warnings.some(msg => msg.includes('备注')))
})

test('parsePlanImportJson 遇到无法修复的输入时抛出中文错误', () => {
  assert.throws(() => parsePlanImportJson('这不是 JSON'), /不是合法的 JSON/)
  assert.throws(() => parsePlanImportJson('[]'), /顶层必须是对象/)
  assert.throws(() => parsePlanImportJson(JSON.stringify({ scenario: 'weekday_night' })), /缺少方案名称/)
  assert.throws(() => parsePlanImportJson(JSON.stringify({ name: 'n'.repeat(101) })), /超过 100 字/)
})
