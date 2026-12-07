import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSite3dEstimateSummary,
  countActiveAdvancedConstraints,
  resolveActiveSite3dPreset,
  SITE_3D_PRESETS,
} from '../../frontend/src/features/sites/models/site3dParams.js'

test('resolveActiveSite3dPreset matches standard, community, and hub presets accurately', () => {
  assert.equal(resolveActiveSite3dPreset(), 'standard')

  const community = SITE_3D_PRESETS.find(p => p.key === 'community')
  assert.equal(
    resolveActiveSite3dPreset({
      stationConfig: { tier: community.tier, gunCount: community.gunCount, gunPowerKw: community.gunPowerKw },
      landMode: community.landMode,
      bufferRadiusM: community.bufferRadiusM,
      bufferStationClearanceM: community.bufferStationClearanceM,
      maxLandPricePerM2: community.maxLandPricePerM2,
      maxBudgetWan: community.maxBudgetWan,
      maxTransformerKva: community.maxTransformerKva,
      maxQueueMinutes: community.maxQueueMinutes,
    }),
    'community',
  )

  const hub = SITE_3D_PRESETS.find(p => p.key === 'hub')
  assert.equal(
    resolveActiveSite3dPreset({
      stationConfig: { tier: hub.tier, gunCount: hub.gunCount, gunPowerKw: hub.gunPowerKw },
      landMode: hub.landMode,
      bufferRadiusM: hub.bufferRadiusM,
      bufferStationClearanceM: hub.bufferStationClearanceM,
      maxLandPricePerM2: hub.maxLandPricePerM2,
      maxBudgetWan: hub.maxBudgetWan,
      maxTransformerKva: hub.maxTransformerKva,
      maxQueueMinutes: hub.maxQueueMinutes,
    }),
    'hub',
  )

  // 修改单枪数后应退出预设高亮态
  assert.equal(
    resolveActiveSite3dPreset({
      stationConfig: { tier: 'standard', gunCount: 11, gunPowerKw: 120 },
    }),
    '',
  )
})

test('buildSite3dEstimateSummary reflects real impact values and constraint tones', () => {
  const okSummary = buildSite3dEstimateSummary({
    decisionImpact: { finance: { totalCapexWan: 149.6, dynamicPaybackYears: 2.14 } },
    localImpact: { summary: { anchorReliefPct: 31.2 } },
    postImpact: { loadEcon: { transformerKva: 800 }, queueSummary: { afterAvgQueueMin: 4.2 } },
    maxBudgetWan: 300,
    maxTransformerKva: 1600,
    maxQueueMinutes: 8,
  })
  assert.equal(okSummary.costWan, 150)
  assert.equal(okSummary.paybackText, '2.1 年')
  assert.equal(okSummary.reliefText, '-31%')
  assert.equal(okSummary.tone, 'ok')

  const warnSummary = buildSite3dEstimateSummary({
    decisionImpact: { finance: { totalCapexWan: 175 } },
    maxBudgetWan: 200,
  })
  assert.equal(warnSummary.tone, 'warn')

  const dangerSummary = buildSite3dEstimateSummary({
    decisionImpact: { finance: { totalCapexWan: 220 } },
    maxBudgetWan: 200,
  })
  assert.equal(dangerSummary.tone, 'danger')
})

test('countActiveAdvancedConstraints counts modified non-default advanced fields', () => {
  assert.equal(countActiveAdvancedConstraints(), 0)
  assert.equal(
    countActiveAdvancedConstraints({
      stationTier: 'hub',
      landMode: 'lease',
      maxLandPricePerM2: 2400,
      bufferStationClearanceM: 300,
      maxTransformerKva: 1600,
      maxQueueMinutes: 8,
    }),
    6,
  )
})
