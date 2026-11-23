import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_TRAVEL_TIME_MIN,
  formatServiceTimeLabel,
  resolveRoadTrafficScenario,
  SERVICE_DATA_SCOPE,
} from '../../frontend/src/features/service/models/serviceNav.js'

test('DEFAULT_TRAVEL_TIME_MIN stays fixed at 10 minutes', () => {
  assert.equal(DEFAULT_TRAVEL_TIME_MIN, 10)
})

test('formatServiceTimeLabel prefixes representative clock time only for active monitoring nodes', () => {
  assert.equal(formatServiceTimeLabel('morning', '上午', true), '09:00 · 上午')
  assert.equal(formatServiceTimeLabel('early_morning', '凌晨', true), '02:00 · 凌晨')
  assert.equal(formatServiceTimeLabel('afternoon', '下午', true), '15:00 · 下午')
  assert.equal(formatServiceTimeLabel('night', '夜间', true), '20:00 · 夜间')
  assert.equal(formatServiceTimeLabel('morning', '上午', false), '上午')
  assert.equal(formatServiceTimeLabel('unknown_period', '自定义', true), '自定义')
})

test('resolveRoadTrafficScenario maps weekday and weekend periods to scenario tags with non-realtime note', () => {
  const weekdayMorning = resolveRoadTrafficScenario('weekday', 'morning')
  assert.equal(weekdayMorning.label, '路网早高峰')
  assert.equal(weekdayMorning.tone, 'peak')
  assert.match(weekdayMorning.note, /非实时路况/)

  const weekdayEarly = resolveRoadTrafficScenario('weekday', 'early_morning')
  assert.equal(weekdayEarly.label, '凌晨路网畅通')
  assert.equal(weekdayEarly.tone, 'clear')

  const weekendAfternoon = resolveRoadTrafficScenario('weekend', 'afternoon')
  assert.equal(weekendAfternoon.label, '周末出行高峰')
  assert.equal(weekendAfternoon.tone, 'peak')

  const weekendMorning = resolveRoadTrafficScenario('weekend', 'morning')
  assert.equal(weekendMorning.label, '周末早间平峰')
  assert.equal(weekendMorning.tone, 'steady')

  // 未知输入安全回退到工作日上午情景，避免出现 undefined
  const fallback = resolveRoadTrafficScenario('holiday', 'noon')
  assert.equal(fallback.label, '路网早高峰')

  // 数据口径声明明确标明情景数据性质
  assert.equal(SERVICE_DATA_SCOPE.label, '情景数据')
  assert.match(SERVICE_DATA_SCOPE.note, /非实时/)
})
