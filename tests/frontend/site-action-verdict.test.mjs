import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildSitePinLabel,
  classifyGapZoneAction,
  evaluateTargetGapSatisfaction,
  extractPriorityGapGridIds,
  formatSiteGapPinsSummary,
  formatSitePinCode,
  isCandidateRelevantToPriorityGaps,
  resolveCandidateGapTargets,
  resolveDefaultPriorityGapFocus,
  resolveGapGridCoveringCandidates,
} from '../../frontend/src/features/sites/models/siteActionVerdict.js'

test('formatSitePinCode normalizes preset S-prefix and keeps custom P codes', () => {
  assert.equal(formatSitePinCode({ id: 'zone_north_A', code: 'S01' }), '01')
  assert.equal(formatSitePinCode({ id: 'zone_south_A', code: 'S07' }), '07')
  assert.equal(formatSitePinCode({ id: 'custom_1', code: 'P1' }), 'P1')
  assert.equal(formatSitePinCode({ id: 'fallback_id' }), 'fallback_id')
})

test('classifyGapZoneAction distinguishes 推荐新增站点 vs 改造升级 clearly', () => {
  assert.deepEqual(
    classifyGapZoneAction({ gClass: 'G1', reachableStations: [] }),
    { type: 'new_site', label: '推荐新增站点', tone: 'is-new-site' },
  )
  assert.deepEqual(
    classifyGapZoneAction({ gClass: 'G2', reachableStations: [{ powerLimitFactor: 0.72 }] }),
    { type: 'new_site', label: '推荐新增站点', tone: 'is-new-site' },
  )
  assert.deepEqual(
    classifyGapZoneAction({ gClass: 'G2', reachableStations: [] }),
    { type: 'new_site', label: '推荐新增站点', tone: 'is-new-site' },
  )
  assert.deepEqual(
    classifyGapZoneAction({ gClass: 'G2', reachableStations: [{ powerLimitFactor: 1 }] }),
    { type: 'upgrade', label: '改造升级', tone: 'is-upgrade' },
  )
})

test('G1/G2-only view hides unrelated G3/G4/G5 pins, preserves user picks, and picks top G1/G2 default focus', () => {
  const candidates = [
    {
      id: 'zone_north_B',
      code: 'S02',
      gridId: 'H068',
      feasible: true,
      gClass: 'G3',
      gains: { blindGain: 0.2, capacityGapGain: 0, replacementGain: 0 },
    },
    {
      id: 'zone_north_A',
      code: 'S01',
      gridId: 'H052',
      feasible: true,
      gClass: 'G4',
      gains: { blindGain: 0, capacityGapGain: 12.3, replacementGain: 0 },
    },
    {
      id: 'zone_south_A',
      code: 'S07',
      gridId: 'H126',
      feasible: true,
      gClass: 'G4',
      gains: { blindGain: 0, capacityGapGain: 6.8, replacementGain: 0 },
    },
    {
      id: 'zone_east_A',
      code: 'S11',
      gridId: 'H162',
      feasible: true,
      gClass: 'G5',
      gains: { blindGain: 0, capacityGapGain: 1.5, replacementGain: 0 },
    },
    {
      id: 'zone_east_B',
      code: 'S12',
      gridId: 'H169',
      feasible: true,
      gClass: 'G4',
      gains: { blindGain: 0, capacityGapGain: 4.1, replacementGain: 0 },
    },
    {
      id: 'custom_1',
      code: 'P1',
      gridId: 'H121',
      sourceType: 'custom_map_pick',
      feasible: true,
    },
  ]

  const travelMinutesMap = {
    zone_north_A: { H028: 4.7, H107: 6.6 },
    zone_north_B: { H068: 3.5 },
    zone_south_A: { H147: 7.2 },
    zone_east_A: {},
    zone_east_B: { H147: 9.9 },
    custom_1: { H121: 2.1 },
  }

  const twoStepAccess = {
    gridById: new Map([
      ['H028', { gClass: 'G2', gapVehicles: 3.0 }],
      ['H121', { gClass: 'G2', gapVehicles: 3.0 }],
      ['H107', { gClass: 'G2', gapVehicles: 2.1 }],
      ['H147', { gClass: 'G2', gapVehicles: 1.3 }],
      ['H068', { gClass: 'G3', gapVehicles: 0.2 }],
    ]),
  }

  const priorityIds = extractPriorityGapGridIds(twoStepAccess, null)
  assert.deepEqual([...priorityIds].sort(), ['H028', 'H107', 'H121', 'H147'])

  // 仅看 G1/G2：隐藏无关的 G3 02(H068) 和 G4/G5-only 11(H162)，保留 01/07/12 和用户自选 P1
  assert.equal(isCandidateRelevantToPriorityGaps(candidates[0], { priorityGapGridIds: priorityIds, travelMinutesByGrid: travelMinutesMap.zone_north_B }), false)
  assert.equal(isCandidateRelevantToPriorityGaps(candidates[3], { priorityGapGridIds: priorityIds, travelMinutesByGrid: travelMinutesMap.zone_east_A }), false)
  assert.equal(isCandidateRelevantToPriorityGaps(candidates[1], { priorityGapGridIds: priorityIds, travelMinutesByGrid: travelMinutesMap.zone_north_A }), true)
  assert.equal(isCandidateRelevantToPriorityGaps(candidates[5], { priorityGapGridIds: priorityIds, travelMinutesByGrid: travelMinutesMap.custom_1 }), true)
  // 若用户主动暂存或聚焦，即便非 G1/G2 也必须保留
  assert.equal(isCandidateRelevantToPriorityGaps(candidates[0], { priorityGapGridIds: priorityIds, travelMinutesByGrid: travelMinutesMap.zone_north_B, isStaged: true }), true)

  // 默认聚焦最大缺口 G1/G2 格及其可达推荐候选点（H028 → zone_north_A，不再落到 zone_north_B / H068）
  assert.deepEqual(
    resolveDefaultPriorityGapFocus({ twoStepAccess, candidates, travelMinutesMap }),
    { gridId: 'H028', candidateId: 'zone_north_A' },
  )

  const h147Pins = resolveGapGridCoveringCandidates('H147', {
    candidates,
    travelMinutesMap,
  })
  assert.deepEqual(h147Pins.map(p => p.code), ['07', '12'])
  assert.equal(formatSiteGapPinsSummary(h147Pins), '推荐 07·12')
  assert.equal(formatSiteGapPinsSummary([]), '无推荐 · 点此圈选')

  const h121Pins = resolveGapGridCoveringCandidates('H121', {
    candidates,
    travelMinutesMap,
  })
  assert.equal(formatSiteGapPinsSummary(h121Pins), '自选 P1')

  const s01Targets = resolveCandidateGapTargets(candidates[1], {
    priorityGapGridIds: priorityIds,
    travelMinutesByGrid: travelMinutesMap.zone_north_A,
  })
  assert.equal(buildSitePinLabel(candidates[1], s01Targets), '推荐 · H028+1')
  assert.equal(buildSitePinLabel(candidates[5], [{ gridId: 'H121', minutes: 2.1, isDirect: true }]), '自选 P1')
})

test('evaluateTargetGapSatisfaction resolves target G2 grid H147 instead of own G5 grid H126 and flags slow-charge mismatch', () => {
  const twoStepAccess = {
    gridById: new Map([
      ['H126', { gClass: 'G5', demandVehicles: 3.5, servedVehicles: 3.5, gapVehicles: 0, gapDc: 0, gapAc: 0 }],
      ['H147', { gClass: 'G2', demandVehicles: 8.7, servedVehicles: 7.4, gapVehicles: 1.3, gapDc: 0, gapAc: 1.3 }],
    ]),
  }
  const cand07 = {
    id: 'zone_south_A',
    code: 'S07',
    gridId: 'H126',
    gClass: 'G5',
    gapVehicles: 0,
    serviceCapacityVehicles: 3.5,
    dcServiceCapacityVehicles: 3.5,
    acServiceCapacityVehicles: 0,
    transformerLoadKva: 800,
  }
  const pureFast = evaluateTargetGapSatisfaction({
    candidate: cand07,
    activeGridId: 'H147',
    twoStepAccess,
    travelMinutesByGrid: { H147: 7.2 },
  })
  assert.equal(pureFast.targetGridId, 'H147')
  assert.equal(pureFast.isRadiated, true)
  assert.equal(pureFast.gapTotal, 1.3)
  assert.equal(pureFast.allSatisfied, false)
  assert.equal(pureFast.checks[0].status, 'warn')
  assert.equal(pureFast.checks[1].status, 'warn')
  assert.equal(pureFast.checks[2].status, 'ok')
  assert.match(pureFast.note, /H126.*G5 充裕.*7\.2 分.*H147/)

  const withSlow = evaluateTargetGapSatisfaction({
    candidate: { ...cand07, dcServiceCapacityVehicles: 1.2, acServiceCapacityVehicles: 1.5, serviceCapacityVehicles: 2.7 },
    activeGridId: 'H147',
    twoStepAccess,
    travelMinutesByGrid: { H147: 7.2 },
  })
  assert.equal(withSlow.allSatisfied, true)
  assert.equal(withSlow.closurePct, 100)

  // null ≠ 0 语义：缺少能力字段时返回 pending 而非误判已满足
  const missingCap = evaluateTargetGapSatisfaction({
    candidate: { id: 'x', code: 'S99', gridId: 'H147' },
    activeGridId: 'H147',
    twoStepAccess,
  })
  assert.equal(missingCap.allSatisfied, false)
  assert.equal(missingCap.overallStatus, 'pending')
})
