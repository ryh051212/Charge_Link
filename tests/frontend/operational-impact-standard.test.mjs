import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildBaselineInboxBays,
  buildCuratedInboxBaseline,
  buildInboxStations,
  computeInboxStationSnapshot,
} from '../../frontend/src/features/inbox/models/stationInboxModel.js'
import {
  applyOperationalImpactToCandidates,
  buildOperationalImpactSnapshot,
  CHRONIC_SEAL_THRESHOLD,
  computeStationOperationalImpact,
  resolveStationSealCount,
} from '../../frontend/src/features/inbox/models/operationalImpactStandard.js'

const SAMPLE_STATIONS = Array.from({ length: 14 }, (_, idx) => ({
  id: `st_${idx + 1}`,
  name: `魏都测试充电站(${idx + 1}号站)`,
  address: `魏都区测试路 ${idx + 1} 号`,
  lng: 113.81 + idx * 0.008,
  lat: 34.02 + (idx % 3) * 0.005,
  dcGuns: 10,
  acGuns: 2,
  gunCount: 12,
  dcGunRatedKw: 120,
  maxGunPowerKw: 240,
  installedPowerKw: 480,
  publicAccess: true,
  openingHours: '00:00-24:00',
  availabilityRate: 0.88,
  statusKey: 'available',
}))

test('精简运营基线每类错误仅留 2–3 处代表站且覆盖多类型，基线车位不再批量生成伪故障', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  // 即使 S04 availabilityRate = 0.88，基线车位也不自动制造上百个伪故障
  const cleanBays = buildBaselineInboxBays(stations[0], { dayType: 'weekday', activeHour: 10 })
  assert.equal(cleanBays.filter(b => b.st === 'fault').length, 0)

  const curated = buildCuratedInboxBaseline(stations, { maxTotal: 12, existingCount: 0 })
  assert.ok(curated.records.length >= 6 && curated.records.length <= 12)

  // 覆盖故障/占位/错报枪号/锁桩/勘察漂移等代表类型，且保持常障/偶发对照
  const distinctKinds = new Set(curated.records.map(r => (
    r.uploadIssue?.code || (r.status === 'needmore' ? 'needmore' : r.raw?.faultType || r.raw?.event)
  )))
  assert.ok(distinctKinds.size >= 6, `应覆盖至少 6 种代表类型，实际 ${distinctKinds.size}`)
  assert.ok(Object.values(curated.baselineSealCounts).some(cnt => cnt >= CHRONIC_SEAL_THRESHOLD))
  assert.ok(Object.values(curated.baselineSealCounts).some(cnt => cnt > 0 && cnt < CHRONIC_SEAL_THRESHOLD))
})

test('CL-OPS-STD v1.0 严格区分「偶发封锁不影响需求」与「频繁不可用(>=3次)触发需求受抑与选址双因子」', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS.slice(0, 3))
  const stChronic = stations[0] // 113.810, 34.020
  const stOccasional = stations[1] // 113.818, 34.025
  const stHealthy = stations[2] // 113.826, 34.030

  // 1. 构造：stChronic 封锁 6/12 枪且累计封锁 4 次；stOccasional 封锁 1/12 枪且累计仅 1 次；stHealthy 正常
  const snapChronic = computeInboxStationSnapshot(stChronic, {
    dayType: 'weekday',
    activeHour: 10,
    bayOverridesByStation: {
      [stChronic.id]: {
        '01': { st: 'fault', err: '线缆破损' },
        '02': { st: 'fault', err: '过温保护' },
        '03': { st: 'fault', err: '绝缘异常' },
        '04': { st: 'fault', err: '急停触发' },
        '05': { st: 'fault', err: '黑屏' },
        '06': { st: 'fault', err: '锁死' },
      },
    },
  })
  const snapOccasional = computeInboxStationSnapshot(stOccasional, {
    dayType: 'weekday',
    activeHour: 10,
    bayOverridesByStation: {
      [stOccasional.id]: {
        '01': { st: 'fault', err: '地锁卡滞' },
      },
    },
  })
  const snapHealthy = computeInboxStationSnapshot(stHealthy, { dayType: 'weekday', activeHour: 10 })

  // 2. 单独核对全站偶发封锁（12/12 枪封锁但仅 1 次）：服务 10 分钟覆盖归零，但因 < 3 次，需求仍不受影响！
  const allSealedOverrides = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [String(i + 1).padStart(2, '0'), { st: 'fault', err: '临时施工封站' }]),
  )
  const snapFullOnce = computeInboxStationSnapshot(stOccasional, {
    dayType: 'weekday',
    activeHour: 10,
    bayOverridesByStation: { [stOccasional.id]: allSealedOverrides },
  })
  const impactFullOnce = computeStationOperationalImpact(snapFullOnce, { sealCount: 1, voronoiAreaKm2: 2.0 })
  assert.equal(impactFullOnce.serviceLevel, 'outage')
  assert.equal(impactFullOnce.coverageRetention, 0)
  assert.equal(impactFullOnce.lostAreaKm2, 2.0)
  assert.equal(impactFullOnce.demandAffected, false)
  assert.equal(impactFullOnce.demandSuppressionPct, 0)

  // 3. 全区联动快照核对（含 3 个网格与 3 个选址候选点）
  const hexGridGeojson = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { gridId: 'H-NEAR-CHRONIC', centerLng: stChronic.lng + 0.001, centerLat: stChronic.lat }, geometry: { type: 'Polygon', coordinates: [[]] } },
      { type: 'Feature', properties: { gridId: 'H-NEAR-OCCASIONAL', centerLng: stOccasional.lng + 0.0005, centerLat: stOccasional.lat }, geometry: { type: 'Polygon', coordinates: [[]] } },
      { type: 'Feature', properties: { gridId: 'H-FAR', centerLng: 113.95, centerLat: 34.12 }, geometry: { type: 'Polygon', coordinates: [[]] } },
    ],
  }
  const candidates = [
    { id: 'C-DUAL', name: '常障站旁候选', coordinates: [stChronic.lng + 0.002, stChronic.lat], score: 70 },
    { id: 'C-SVC', name: '偶发站旁候选', coordinates: [stOccasional.lng + 0.002, stOccasional.lat], score: 70 },
    { id: 'C-FAR', name: '远郊无关候选', coordinates: [113.95, 34.12], score: 70 },
  ]

  const snapshot = buildOperationalImpactSnapshot({
    allSnapshots: [snapChronic, snapOccasional, snapHealthy],
    baselineSealCounts: { [stChronic.id]: 4, [stOccasional.id]: 1 },
    hexGridGeojson,
    candidates,
  })

  // 服务分析：2 站受影响（1 重度 + 1 轻度）
  assert.equal(snapshot.serviceAffectedStations.length, 2)
  assert.equal(snapshot.outageStations.length, 1)
  assert.equal(snapshot.degradedStations.length, 1)

  // 需求分析：仅常障站附近网格 H-NEAR-CHRONIC 受抑，偶发站附近网格 H-NEAR-OCCASIONAL 绝对不受影响！
  assert.equal(snapshot.chronicDemandStations.length, 1)
  assert.equal(snapshot.occasionalSealedStations.length, 1)
  assert.ok(snapshot.demandImpactByGridId.has('H-NEAR-CHRONIC'))
  assert.equal(snapshot.demandImpactByGridId.has('H-NEAR-OCCASIONAL'), false)
  assert.equal(snapshot.demandImpactByGridId.has('H-FAR'), false)

  // 新增选址：C-DUAL 获得服务+常障双因子加权，C-SVC 仅获服务补盲加权，C-FAR 不加权
  const boosted = applyOperationalImpactToCandidates(candidates, snapshot)
  const cDual = boosted.find(c => c.id === 'C-DUAL')
  const cSvc = boosted.find(c => c.id === 'C-SVC')
  const cFar = boosted.find(c => c.id === 'C-FAR')

  assert.equal(cDual.opsImpact.mode, 'dual')
  assert.ok(cDual.opsImpact.serviceReliefBonus > 0 && cDual.opsImpact.chronicReplacementBonus > 0)
  assert.ok(cDual.score > cSvc.score && cSvc.score > cFar.score)
  assert.equal(cSvc.opsImpact.mode, 'service')
  assert.equal(cSvc.opsImpact.chronicReplacementBonus, 0)
  assert.equal(cFar.opsImpact, undefined)

  // 4. 回归边界：82 枪大站单次全站封锁仅计 1 次封锁事件，不因枪数多而误触发 ≥3 次频繁故障需求折损
  const bigStationCount = resolveStationSealCount('st_big', {
    snapshot: { fault: 82 },
    records: [],
    sealHistoryByStation: { st_big: 1 },
    baselineSealCounts: {},
  })
  assert.equal(bigStationCount, 1)
})
