import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_TRAVEL_TIME_MIN,
  formatServiceAreaCoverage,
  formatAnalysisPeriodLabel,
  resolveRoadTrafficScenario,
  SERVICE_DATA_SCOPE,
} from '../../frontend/src/features/service/models/serviceNav.js'

test('DEFAULT_TRAVEL_TIME_MIN stays fixed at 10 minutes', () => {
  assert.equal(DEFAULT_TRAVEL_TIME_MIN, 10)
})

test('formatAnalysisPeriodLabel shows the range instead of a representative hour', () => {
  assert.equal(formatAnalysisPeriodLabel('morning', '上午', true), '上午 06:00–12:00')
  assert.equal(formatAnalysisPeriodLabel('early_morning', '凌晨', true), '凌晨 00:00–06:00')
  assert.equal(formatAnalysisPeriodLabel('afternoon', '下午', true), '下午 12:00–18:00')
  assert.equal(formatAnalysisPeriodLabel('night', '夜间', true), '夜间 18:00–24:00')
  assert.equal(formatAnalysisPeriodLabel('morning', '上午', false), '上午')
  assert.equal(formatAnalysisPeriodLabel('unknown_period', '自定义', true), '自定义')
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
  assert.equal(SERVICE_DATA_SCOPE.label, '情景估算')
  assert.match(SERVICE_DATA_SCOPE.note, /服务区仅计车程/)
})

test('formatServiceAreaCoverage identifies the area metric and keeps zero distinct from missing data', () => {
  assert.equal(formatServiceAreaCoverage(90), '10 分钟车程面积覆盖 90%')
  assert.equal(formatServiceAreaCoverage(0, 15), '15 分钟车程面积覆盖 0%')
  assert.equal(formatServiceAreaCoverage(null), '10 分钟车程面积覆盖 —')
})
