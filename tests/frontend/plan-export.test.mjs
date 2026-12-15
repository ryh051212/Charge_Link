import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildPlanExportPayload,
  sanitizeExportFilename,
  serializePlanToCsv,
  serializePlanToJson,
} from '../../frontend/src/features/sites/models/planExport.js'

test('serializePlanToJson 保留方案元信息与 snapshot 坐标', () => {
  const plan = {
    id: 12,
    name: '工作日夜间西区补盲',
    scenario: 'weekday_night',
    threshold_minutes: 10,
    max_stations: 3,
    selected_candidate_ids: ['C01', 'custom_1'],
    coverage_rate: 0.842,
    note: '靠近居民区',
    created_at: '2026-12-01T19:00:00Z',
    snapshot: {
      stationConfig: { tier: 'super', gunCount: 8, gunPowerKw: 240 },
      candidates: [
        { id: 'C01', name: '文化广场西侧', coordinates: [113.8123, 34.0312], isCustom: false },
        { id: 'custom_1', name: '自定义落点', coordinates: [113.8256, 34.0288], isCustom: true },
      ],
    },
  }

  const parsed = JSON.parse(serializePlanToJson(plan))
  assert.equal(parsed.id, 12)
  assert.equal(parsed.region, '')
  assert.equal(parsed.coverage_pct, '84.2%')
  assert.equal(parsed.candidates.length, 2)
  assert.equal(parsed.candidates[1].lng, '113.825600')
  assert.equal(parsed.candidates[1].type, '自定义(超充站)')
})

test('serializePlanToCsv 输出 UTF-8 BOM 并正确转义逗号与双引号', () => {
  const plan = {
    id: 7,
    region: 'zhengzhou_longzihu',
    name: '测试, "A1" 方案',
    scenario: 'weekend_morning',
    threshold_minutes: 10,
    max_stations: 2,
    selected_candidate_ids: ['C02'],
    coverage_rate: null,
    note: '含,逗号备注',
    snapshot: {},
  }

  const csv = serializePlanToCsv(plan)
  assert.ok(csv.startsWith('\uFEFF'))
  const lines = csv.slice(1).split('\r\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].startsWith('方案ID,方案名称,情景'))
  assert.ok(lines[0].endsWith(',所属研究区'))
  assert.ok(lines[1].includes('"测试, ""A1"" 方案"'))
  assert.ok(lines[1].includes('未计算'))
  assert.ok(lines[1].includes('"含,逗号备注"'))
  assert.ok(lines[1].endsWith(',zhengzhou_longzihu'))
})

test('sanitizeExportFilename 清理非法路径字符', () => {
  const cleaned = sanitizeExportFilename('plan:1/test*ok', 'json')
  assert.equal(cleaned, 'plan_1_test_ok.json')
  assert.ok(!/[\\/:*?"<>|]/.test(cleaned))
})

test('buildPlanExportPayload 兼容无站点与无 snapshot 的旧记录', () => {
  const payload = buildPlanExportPayload({
    id: 1,
    region: 'zhengzhou_longzihu',
    name: '基线方案',
    scenario: 'weekday_morning',
    selected_candidate_ids: [],
    coverage_rate: 0.5,
  })
  assert.equal(payload.region, 'zhengzhou_longzihu')
  assert.equal(payload.candidates.length, 0)
  assert.deepEqual(payload.snapshot, {})
})
