import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildBaselineInboxBays,
  buildCuratedInboxBaseline,
  buildInboxStations,
  computeInboxStationSnapshot,
} from '../../frontend/src/features/inbox/models/stationInboxModel.js'
import {
  buildOperationalImpactSnapshot,
  computeStationOperationalImpact,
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
})

test('短期封锁只改变即时服务能力，旧版累计次数不再折损潜在需求或加权候选', () => {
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
  assert.equal(impactFullOnce.serviceCapacityFactor, 0)
  const snapshot = buildOperationalImpactSnapshot({
    allSnapshots: [snapChronic, snapOccasional, snapHealthy],
    baselineSealCounts: { [stChronic.id]: 4, [stOccasional.id]: 1 },
  })
  // 服务分析：2 站受影响（1 重度 + 1 轻度）
  assert.equal(snapshot.serviceAffectedStations.length, 2)
  assert.equal(snapshot.outageStations.length, 1)
  assert.equal(snapshot.degradedStations.length, 1)

  assert.deepEqual(snapshot.longReliabilityById, {})
  assert.equal(snapshot.demandImpactByGridId, undefined)
  assert.equal(snapshot.siteImpactByCandidateId, undefined)
  assert.equal(snapshot.stationImpactsById[stChronic.id].serviceCapacityFactor, 0.5)
})
