import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  SCORE_METRICS,
  classifyScoreGrade,
  scoreStations,
} from '../../frontend/src/features/service/models/stationScoreModel.js'
import { extractServiceStationDetail } from '../../frontend/src/features/service/models/serviceMap.js'

function makeDirectStation(id, overrides = {}) {
  return {
    id,
    name: `测试站-${id}`,
    publicAccess: true,
    statusKey: 'available',
    openingHours: '00:00-24:00',
    dcGuns: 8,
    acGuns: 0,
    powerKw: 120,
    reliability: 92,
    waitMinutes: 4,
    effectiveGuns: 7.5,
    loadPct: 48,
    serviceFee: 0.42,
    ...overrides,
  }
}

test('熵权法 + TOPSIS 严格满足正向与反向指标单调性、权重和为 1 与边界 [0, 100]', () => {
  // 构造明确包含理想极值站、最弱极值站和中间梯度站的样本，保证 6 项指标均有区分度
  const stations = [
    makeDirectStation('best', {
      powerKw: 240, reliability: 98, waitMinutes: 0, effectiveGuns: 16, loadPct: 15, serviceFee: 0.25,
    }),
    makeDirectStation('worst', {
      powerKw: 60, reliability: 70, waitMinutes: 30, effectiveGuns: 2, loadPct: 95, serviceFee: 0.65,
    }),
    makeDirectStation('mid_base', {
      powerKw: 120, reliability: 86, waitMinutes: 10, effectiveGuns: 8, loadPct: 55, serviceFee: 0.45,
    }),
    makeDirectStation('mid_faster', {
      powerKw: 180, reliability: 86, waitMinutes: 10, effectiveGuns: 8, loadPct: 55, serviceFee: 0.45,
    }),
    makeDirectStation('mid_more_reliable', {
      powerKw: 120, reliability: 94, waitMinutes: 10, effectiveGuns: 8, loadPct: 55, serviceFee: 0.45,
    }),
    makeDirectStation('mid_more_guns', {
      powerKw: 120, reliability: 86, waitMinutes: 10, effectiveGuns: 12, loadPct: 55, serviceFee: 0.45,
    }),
    makeDirectStation('mid_longer_wait', {
      powerKw: 120, reliability: 86, waitMinutes: 22, effectiveGuns: 8, loadPct: 55, serviceFee: 0.45,
    }),
    makeDirectStation('mid_higher_load', {
      powerKw: 120, reliability: 86, waitMinutes: 10, effectiveGuns: 8, loadPct: 82, serviceFee: 0.45,
    }),
    makeDirectStation('mid_higher_fee', {
      powerKw: 120, reliability: 86, waitMinutes: 10, effectiveGuns: 8, loadPct: 55, serviceFee: 0.60,
    }),
  ]

  const res = scoreStations(stations)
  assert.equal(res.validCount, stations.length)
  assert.equal(res.hasDifferentiation, true)

  // 有效权重之和严格为 1，每项权重大于 0 且无 NaN
  assert.ok(Math.abs(res.weightSum - 1) < 1e-9, `权重和应为 1，实际 ${res.weightSum}`)
  const manualSum = SCORE_METRICS.reduce((acc, m) => acc + res.weights[m.key], 0)
  assert.ok(Math.abs(manualSum - 1) < 1e-9)
  for (const m of SCORE_METRICS) {
    assert.ok(Number.isFinite(res.weights[m.key]) && res.weights[m.key] > 0)
  }

  // 极值边界 [0, 100]：全优站必为 100 分 A 级，全劣站必为 0 分 D 级
  const best = res.byId.get('best')
  const worst = res.byId.get('worst')
  assert.equal(best.score, 100)
  assert.equal(best.grade.code, 'A')
  assert.equal(best.mainBottleneck, null)
  assert.equal(worst.score, 0)
  assert.equal(worst.grade.code, 'D')
  assert.ok(worst.mainBottleneck !== null)

  for (const entry of res.ranked) {
    assert.ok(Number.isFinite(entry.score) && entry.score >= 0 && entry.score <= 100)
  }

  // 正向指标单调递增（功率、可靠度、有效枪数）
  const baseScore = res.byId.get('mid_base').rawScore
  assert.ok(res.byId.get('mid_faster').rawScore > baseScore, '功率提升应提高得分')
  assert.ok(res.byId.get('mid_more_reliable').rawScore > baseScore, '可靠度提升应提高得分')
  assert.ok(res.byId.get('mid_more_guns').rawScore > baseScore, '有效枪数提升应提高得分')

  // 反向指标单调递减（等待时长、负荷率、服务费）
  assert.ok(res.byId.get('mid_longer_wait').rawScore < baseScore, '等待时长增加应降低得分')
  assert.ok(res.byId.get('mid_higher_load').rawScore < baseScore, '负荷率升高应降低得分')
  assert.ok(res.byId.get('mid_higher_fee').rawScore < baseScore, '服务费升高应降低得分')
})

test('严格守住 null ≠ 0：缺任一核心指标或闭站/全站封锁剔除出权重计算，0 值作为有效值参评', () => {
  const validPair = [
    makeDirectStation('v1', {
      powerKw: 180, reliability: 95, waitMinutes: 0, effectiveGuns: 12, loadPct: 0, serviceFee: 0,
    }),
    makeDirectStation('v2', {
      powerKw: 60, reliability: 82, waitMinutes: 15, effectiveGuns: 4, loadPct: 80, serviceFee: 0.50,
    }),
  ]
  const baseline = scoreStations(validPair, { activeHour: 22 })
  assert.equal(baseline.validCount, 2)
  assert.equal(baseline.byId.get('v1').score, 100)
  assert.equal(baseline.byId.get('v1').rawMetrics.waitMinutes, 0)
  assert.equal(baseline.byId.get('v1').rawMetrics.loadPct, 0)
  assert.equal(baseline.byId.get('v1').rawMetrics.serviceFee, 0)

  const polluted = [
    ...validPair,
    makeDirectStation('missing_fee', { serviceFee: null }),
    makeDirectStation('missing_wait', { waitMinutes: null }),
    makeDirectStation('missing_power', { powerKw: 0 }),
    makeDirectStation('missing_rel', { reliability: null }),
    makeDirectStation('missing_guns', { effectiveGuns: null, dcGuns: undefined, acGuns: undefined, gunCount: undefined }),
    makeDirectStation('missing_load', { loadPct: null }),
    makeDirectStation('closed_night', { openingHours: '08:00-18:00' }),
    makeDirectStation('sealed_all', { id: 'sealed_all' }),
  ]

  const res = scoreStations(polluted, {
    activeHour: 22,
    operationalImpact: {
      stationImpactsById: {
        sealed_all: { fullStationSealed: true, sealedGuns: 8, totalGuns: 8 },
      },
    },
  })

  // 缺失与闭站站点完全不参与权重与排名，原有两站得分和权重完全一致
  assert.equal(res.validCount, 2)
  assert.equal(res.excludedCount, 8)
  for (const m of SCORE_METRICS) {
    assert.ok(Math.abs(res.weights[m.key] - baseline.weights[m.key]) < 1e-12)
  }
  assert.equal(res.byId.get('v1').score, baseline.byId.get('v1').score)
  assert.equal(res.byId.get('v2').score, baseline.byId.get('v2').score)

  for (const badId of ['missing_fee', 'missing_wait', 'missing_power', 'missing_rel', 'missing_guns', 'missing_load', 'closed_night', 'sealed_all']) {
    const entry = res.byId.get(badId)
    assert.equal(entry.status, 'insufficient_data', `${badId} 应标记为 insufficient_data`)
    assert.equal(entry.score, null, `${badId} score 必须为 null`)
    assert.equal(entry.rank, null, `${badId} rank 必须为 null`)
  }
  assert.equal(res.byId.get('closed_night').excludeReason, '当前时段闭站')
  assert.equal(res.byId.get('sealed_all').excludeReason, '全站封锁')
})

test('常数列 max === min 权重严格置 0 且无 NaN；全常数退化不除零', () => {
  // 部分常数列：powerKw / waitMinutes / serviceFee 完全相同
  const partialConst = [
    makeDirectStation('a', { powerKw: 120, waitMinutes: 0, serviceFee: 0.40, reliability: 96, effectiveGuns: 12, loadPct: 20 }),
    makeDirectStation('b', { powerKw: 120, waitMinutes: 0, serviceFee: 0.40, reliability: 88, effectiveGuns: 8, loadPct: 50 }),
    makeDirectStation('c', { powerKw: 120, waitMinutes: 0, serviceFee: 0.40, reliability: 76, effectiveGuns: 4, loadPct: 85 }),
  ]
  const res = scoreStations(partialConst)
  assert.equal(res.hasDifferentiation, true)
  assert.equal(res.weights.powerKw, 0)
  assert.equal(res.weights.waitMinutes, 0)
  assert.equal(res.weights.serviceFee, 0)
  assert.equal(res.metricStats.powerKw.isConstant, true)
  assert.ok(Math.abs(res.weightSum - 1) < 1e-9)
  assert.equal(res.byId.get('a').score, 100)
  assert.equal(res.byId.get('c').score, 0)
  assert.ok(res.byId.get('b').score > 0 && res.byId.get('b').score < 100)

  // 全常数列：所有站点 6 项指标完全一致 -> 全部权重 0，无 NaN，分数在 [0, 100]
  const allConst = [
    makeDirectStation('same1'),
    makeDirectStation('same2'),
  ]
  const deg = scoreStations(allConst)
  assert.equal(deg.hasDifferentiation, false)
  assert.equal(deg.weightSum, 0)
  for (const m of SCORE_METRICS) {
    assert.equal(deg.weights[m.key], 0)
  }
  for (const entry of deg.ranked) {
    assert.ok(Number.isFinite(entry.score) && entry.score >= 0 && entry.score <= 100)
    assert.equal(entry.mainBottleneck, null)
  }
})

test('支持通道筛选（all / dc / ac）避免慢充与快充硬比功率，且短板识别准确', () => {
  const stations = [
    {
      id: 'dc1', name: '快充旗舰站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
      dcGuns: 12, acGuns: 0, dcGunRatedKw: 180, acGunRatedKw: 0, maxGunPowerKw: 180,
      effectiveGuns: 11.4, availabilityRate: 0.95, loadPct: 35, waitMinutes: 0, serviceFee: 0.38,
    },
    {
      id: 'dc2', name: '快充排队站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
      dcGuns: 12, acGuns: 0, dcGunRatedKw: 180, acGunRatedKw: 0, maxGunPowerKw: 180,
      effectiveGuns: 11.4, availabilityRate: 0.95, loadPct: 35, waitMinutes: 40, serviceFee: 0.38,
    },
    {
      id: 'dc3', name: '快充基础站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
      dcGuns: 4, acGuns: 0, dcGunRatedKw: 60, acGunRatedKw: 0, maxGunPowerKw: 60,
      effectiveGuns: 3.6, availabilityRate: 0.80, loadPct: 82, waitMinutes: 8, serviceFee: 0.56,
    },
    {
      id: 'ac1', name: '社区慢充优站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
      dcGuns: 0, acGuns: 10, dcGunRatedKw: 0, acGunRatedKw: 7, maxGunPowerKw: 7,
      effectiveGuns: 9.5, availabilityRate: 0.95, loadPct: 25, waitMinutes: 0, serviceFee: 0.35,
    },
    {
      id: 'ac2', name: '社区慢充弱站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
      dcGuns: 0, acGuns: 4, dcGunRatedKw: 0, acGunRatedKw: 7, maxGunPowerKw: 7,
      effectiveGuns: 3.2, availabilityRate: 0.82, loadPct: 78, waitMinutes: 12, serviceFee: 0.52,
    },
  ]

  // 慢充通道内仅慢充站参评：7 kW 常数列权重自动置 0，ac1 可拿到满分 100，不被 180 kW 快充压分
  const acRes = scoreStations(stations, { channel: 'ac' })
  assert.equal(acRes.validCount, 2)
  assert.equal(acRes.weights.powerKw, 0)
  assert.equal(acRes.byId.get('ac1').score, 100)
  assert.equal(acRes.byId.get('ac2').score, 0)
  assert.equal(acRes.byId.get('dc1').status, 'out_of_channel')

  // 快充通道内 dc2 其余 5 项均处于最优、仅排队高达 40 分 -> 最大短板必为 waitMinutes（短板：排队偏长）
  const dcRes = scoreStations(stations, { channel: 'dc' })
  assert.equal(dcRes.validCount, 3)
  assert.equal(dcRes.byId.get('ac1').status, 'out_of_channel')
  const dc2 = dcRes.byId.get('dc2')
  assert.equal(dc2.mainBottleneck?.key, 'waitMinutes')
  assert.equal(dc2.mainBottleneck?.text, '短板：排队偏长')
})

test('运行可靠度不与实时封枪重复扣减；复用 serviceQueueModel 与显式标记 S04 情景模拟字段', () => {
  const s1 = {
    id: 'st_sealed', name: '封枪测试站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
    dcGuns: 8, acGuns: 0, dcGunRatedKw: 120, effectiveGuns: 7.4, availabilityRate: 0.925,
    loadPct: 80, serviceFee: 0.44, isSimulated: true, simulatedFields: ['s04_linked_supply_and_cost'],
  }
  const s2 = {
    id: 'st_clean', name: '正常对照站', publicAccess: true, statusKey: 'available', openingHours: '00:00-24:00',
    dcGuns: 8, acGuns: 0, dcGunRatedKw: 120, effectiveGuns: 7.4, availabilityRate: 0.925,
    loadPct: 40, serviceFee: 0.36, isSimulated: false,
  }
  const res = scoreStations([s1, s2], {
    operationalImpact: {
      stationImpactsById: {
        st_sealed: {
          fullStationSealed: false,
          serviceAffected: true,
          sealedGuns: 2,
          totalGuns: 8,
          serviceCapacityFactor: 0.75,
          reliability: { equipment: 80, factor: 1, insufficient: true },
        },
      },
    },
  })

  const e1 = res.byId.get('st_sealed')
  const e2 = res.byId.get('st_clean')
  // 有效枪数扣减了实时封枪 2 把（7.4 -> 5.4），但可靠度仍保持 92.5%，未乘 0.75 二次扣减
  assert.equal(e1.rawMetrics.effectiveGuns, 5.4)
  assert.equal(e1.rawMetrics.reliability, 92.5)
  // 未传 waitMinutes 时自动复用 serviceQueueModel.js 估算排队时长（80% 负荷 > 0 分，40% 负荷 = 0 分）
  assert.ok(e1.rawMetrics.waitMinutes > 0)
  assert.equal(e2.rawMetrics.waitMinutes, 0)
  assert.equal(e1.hasSimulatedField, true)
  assert.equal(e2.hasSimulatedField, false)
  assert.equal(res.hasSimulatedField, true)
})

test('分级阈值严格符合 A≥75 / B 55~74.9 / C 35~54.9 / D<35，且 serviceMap 正确透传服务费与模拟标记', () => {
  assert.equal(classifyScoreGrade(100).code, 'A')
  assert.equal(classifyScoreGrade(75).code, 'A')
  assert.equal(classifyScoreGrade(74.9).code, 'B')
  assert.equal(classifyScoreGrade(55).code, 'B')
  assert.equal(classifyScoreGrade(54.9).code, 'C')
  assert.equal(classifyScoreGrade(35).code, 'C')
  assert.equal(classifyScoreGrade(34.9).code, 'D')
  assert.equal(classifyScoreGrade(0).code, 'D')
  assert.equal(classifyScoreGrade(null), null)

  const detail = extractServiceStationDetail({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [113.85, 34.03] },
    properties: {
      id: 'st_geo_1',
      name: '测试映射站',
      public_access: true,
      service_fee_cny_kwh: 0.43,
      is_simulated: true,
      simulated_fields: ['s04_linked_supply_and_cost'],
    },
  })
  assert.equal(detail.serviceFee, 0.43)
  assert.deepEqual(detail.simulatedFields, ['s04_linked_supply_and_cost'])
  assert.equal(detail.isSimulated, true)
})

test('UI 接入契约：详情抽屉胶囊与服务侧栏 Top 10 / 末 10 榜单默认折叠且克制呈现', () => {
  const drawerSrc = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceStationDrawer.vue', import.meta.url),
    'utf8',
  )
  const islandSrc = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceLeftIsland.vue', import.meta.url),
    'utf8',
  )

  assert.match(drawerSrc, /const scoreOpen = ref\(false\)/, '抽屉综合评分胶囊必须默认折叠')
  assert.match(drawerSrc, /综合服务分/, '抽屉应展示综合服务分紧凑胶囊')
  assert.match(drawerSrc, /含情景模拟参数/, '抽屉展开态应包含情景模拟参数轻注')

  assert.match(islandSrc, /const scoreRankOpen = ref\(false\)/, '服务侧栏评分榜单必须默认折叠')
  assert.match(islandSrc, /Top 10/, '服务侧栏评分榜单应支持 Top 10')
  assert.match(islandSrc, /末 10/, '服务侧栏评分榜单应支持 末 10')
})
