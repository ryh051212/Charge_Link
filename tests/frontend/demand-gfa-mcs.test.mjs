import assert from 'node:assert/strict'
import test from 'node:test'
import { buildHexGfaWeights } from '../../scripts/lib/hex-gfa-dasymetric.mjs'
import {
  buildNonHomogeneousMarkovMatrix,
  solveDoublyConstrainedGravity,
} from '../../scripts/lib/demand-gravity-markov.mjs'
import {
  computeSpeedAdjustedEnergyKwhPerKm,
  DEFAULT_MC_PARAMS,
  runDemandSocMonteCarlo,
  SPEED_ENERGY_PARAMS,
} from '../../scripts/lib/demand-soc-mc.mjs'
import { mergeMcsDemandIntoSnapshot } from '../../frontend/src/features/map/models/demandMcsAdapter.js'
import { computeDualChannelTwoStepAccess } from '../../frontend/src/features/service/models/twoStepAccess.js'

const BOX_BOUNDARY = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { name: 'mini' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[113.80, 34.00], [113.825, 34.00], [113.825, 34.018], [113.80, 34.018], [113.80, 34.00]]],
      },
    },
  ],
}

test('P1: exact polygon clipping and short-radius Gaussian smoothing conserve total GFA and remove boundary cliff', () => {
  const base = buildHexGfaWeights({
    boundaryGeoJSON: BOX_BOUNDARY,
    buildingsGeoJSON: { type: 'FeatureCollection', features: [] },
    sideLengthM: 500,
    sigmaM: 200,
  })
  assert.ok(base.grids.length >= 2)

  // 找到一对相邻六边形，在它们共享边中点放置一座 20,000 m² 的大超市
  const gA = base.grids[Math.floor(base.grids.length / 2)]
  const gB = base.grids.find(g => gA.neighborGridIds.includes(g.gridId))
  assert.ok(gB, 'expected adjacent hex pair')
  const midLng = (gA.centerLng + gB.centerLng) / 2
  const midLat = (gA.centerLat + gB.centerLat) / 2
  const dLng = 0.0008
  const dLat = 0.0004
  const straddlingSupermarket = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 1, fz: 'commercial', gfa: 20000 },
        geometry: {
          type: 'Polygon',
          coordinates: [[[midLng - dLng, midLat - dLat], [midLng + dLng, midLat - dLat], [midLng + dLng, midLat + dLat], [midLng - dLng, midLat + dLat], [midLng - dLng, midLat - dLat]]],
        },
      },
    ],
  }

  const res = buildHexGfaWeights({
    boundaryGeoJSON: BOX_BOUNDARY,
    buildingsGeoJSON: straddlingSupermarket,
    sideLengthM: 500,
    sigmaM: 200,
    spillEdgeMarginM: 250,
  })

  assert.equal(res.conservation.passed, true)
  assert.ok(res.conservation.exactRelError < 1e-12)
  assert.ok(res.conservation.smoothedRelError < 1e-12)
  assert.equal(res.straddlingBuildings, 1)

  const outA = res.grids.find(g => g.gridId === gA.gridId)
  const outB = res.grids.find(g => g.gridId === gB.gridId)
  assert.ok(outA.gfaSmoothed.commercial > 5000, 'hex A should receive substantial share')
  assert.ok(outB.gfaSmoothed.commercial > 5000, 'hex B should receive substantial share')
  assert.ok(Math.abs(outA.gfaSmoothed.commercial - outB.gfaSmoothed.commercial) < 1500, 'on shared edge split should be nearly 50/50')
})

test('P2: doubly constrained gravity model and non-homogeneous Markov transitions conserve totals', () => {
  const origins = [100, 50, 20]
  const destinations = [0.2, 0.5, 0.3]
  const cost = [
    [1, 6, 12],
    [6, 1, 7],
    [12, 7, 1],
  ]
  const grav = solveDoublyConstrainedGravity({ origins, destinations, costMinutes: cost, beta: 0.14 })
  assert.ok(grav.maxRelError < 1e-8)
  for (let i = 0; i < origins.length; i += 1) {
    const rowSum = [...grav.flows[i]].reduce((s, v) => s + v, 0)
    assert.ok(Math.abs(rowSum - origins[i]) < 1e-6)
  }

  const prev = [8000, 2000, 600, 1000, 1300]
  const next = [3100, 4300, 1300, 1900, 2300]
  const markov = buildNonHomogeneousMarkovMatrix(prev, next, 'early_morning_to_morning')
  assert.ok(markov.maxColRelError < 1e-8)
  for (const row of markov.probs) {
    const sum = row.reduce((s, v) => s + v, 0)
    assert.ok(Math.abs(sum - 1) < 1e-9)
  }
})

test('P3 + P4: fixed-seed SOC Monte Carlo is reproducible, energy-conserved, and feeds twoStepAccess.js cleanly', () => {
  const fakeBuildings = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { fz: 'residential', gfa: 50000 }, geometry: { type: 'Polygon', coordinates: [[[113.805, 34.004], [113.807, 34.004], [113.807, 34.006], [113.805, 34.006], [113.805, 34.004]]] } },
      { type: 'Feature', properties: { fz: 'commercial', gfa: 40000 }, geometry: { type: 'Polygon', coordinates: [[[113.816, 34.009], [113.818, 34.009], [113.818, 34.011], [113.816, 34.011], [113.816, 34.009]]] } },
      { type: 'Feature', properties: { fz: 'work_ind', gfa: 35000 }, geometry: { type: 'Polygon', coordinates: [[[113.810, 34.012], [113.812, 34.012], [113.812, 34.014], [113.810, 34.014], [113.810, 34.012]]] } },
      { type: 'Feature', properties: { fz: 'leisure_park', gfa: 15000 }, geometry: { type: 'Polygon', coordinates: [[[113.819, 34.004], [113.821, 34.004], [113.821, 34.006], [113.819, 34.006], [113.819, 34.004]]] } },
      { type: 'Feature', properties: { fz: 'public_edu', gfa: 20000 }, geometry: { type: 'Polygon', coordinates: [[[113.806, 34.012], [113.808, 34.012], [113.808, 34.014], [113.806, 34.014], [113.806, 34.012]]] } },
    ],
  }
  const gfa = buildHexGfaWeights({ boundaryGeoJSON: BOX_BOUNDARY, buildingsGeoJSON: fakeBuildings, sideLengthM: 500, sigmaM: 200 })
  const n = gfa.grids.length
  const makeMat = () => ({
    minutes: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 1 : 4 + Math.abs(i - j)))),
    km: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 0.2 : 1.5 + Math.abs(i - j) * 0.6))),
  })
  const travel = Object.fromEntries(
    ['weekday', 'weekend'].flatMap(d => ['early_morning', 'morning', 'afternoon', 'night'].map(p => [`${d}_${p}`, makeMat()])),
  )

  const params = { seed: 42, replications: 20, basePrivateEvCount: 120, traceCount: 5 }
  const run1 = runDemandSocMonteCarlo({ grids: gfa.grids, travelMatricesByScenario: travel, params })
  const run2 = runDemandSocMonteCarlo({ grids: gfa.grids, travelMatricesByScenario: travel, params })

  assert.equal(run1.assertions.passed, true)
  assert.ok(run1.assertions.energyMaxRelError < 1e-10)
  assert.equal(run1.assertions.socBoundsViolations, 0)
  assert.equal(run1.sampleTraces.length, 5)
  assert.equal(run1.sampleTraces[0].steps.length, 8)
  // 严格可复现（含样本车行程卡与 homeHex/workHex 绑定）
  assert.deepEqual(run1.scenarios.weekday_morning.grids, run2.scenarios.weekday_morning.grids)
  assert.deepEqual(run1.sampleTraces, run2.sampleTraces)

  const validGridIds = new Set(gfa.grids.map(g => g.gridId))
  for (const trace of run1.sampleTraces) {
    assert.ok(validGridIds.has(trace.homeHex), 'sampleTrace 头部应输出合法 homeHex')
    assert.ok(validGridIds.has(trace.workHex), 'sampleTrace 头部应输出合法 workHex')
    for (const step of trace.steps) {
      if (step.zone === 'residential') {
        assert.equal(step.toHex, trace.homeHex, '同车回到 residential 时应固定落在 homeHex')
      } else if (step.zone === 'work') {
        assert.equal(step.toHex, trace.workHex, '同车前往 work 时应固定落在 workHex')
      }
    }
  }

  // P4 适配器与下游 twoStepAccess.js 契约联调
  const baseDetails = new Map(gfa.grids.map(g => [g.gridId, { gridId: g.gridId, poisLoaded: true, stationsLoaded: true, stations: [] }]))
  const baseSnapshot = { dayType: 'weekday', timePeriod: 'morning', poisLoaded: true, stationsLoaded: true, detailsByGridId: baseDetails }
  const payload = { version: 'test', method: 'gfa_mcs', gridVersion: gfa.gridVersion, dayType: 'weekday', timePeriod: 'morning', globalPeakP50: run1.globalPeakP50, ...run1.scenarios.weekday_morning }

  assert.equal(mergeMcsDemandIntoSnapshot(baseSnapshot, payload, { gridVersion: 'hex_800m_mismatch' }), null)
  const merged = mergeMcsDemandIntoSnapshot(baseSnapshot, payload, { quantile: 'p90', gridVersion: gfa.gridVersion })
  assert.ok(merged)
  assert.equal(merged.demandMethod, 'gfa_mcs')
  assert.equal(merged.demandQuantile, 'p90')

  const stationMinutesByGrid = Object.fromEntries(gfa.grids.map(g => [g.gridId, { S1: 5 }]))
  const access = computeDualChannelTwoStepAccess({
    grids: merged.detailsByGridId,
    stations: [{ id: 'S1', dcGuns: 4, acGuns: 4, dcServiceCapacity: 30, acServiceCapacity: 15, serviceCapacity: 45, isOpen: true }],
    stationMinutesByGrid,
    thresholdMinutes: 10,
  })
  assert.ok(access.gridById instanceof Map)
  assert.equal(access.gridById.size, gfa.grids.length)
})

test('回归 · MCS 适配器 P90 档使用 P90 峰值作分母，demandIndex 不超 100 且 DC+AC 守恒', () => {
  const baseSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    detailsByGridId: new Map([
      ['H001', { gridId: 'H001' }],
      ['H002', { gridId: 'H002' }],
    ]),
  }
  const mcs = {
    method: 'gfa_mcs',
    dayType: 'weekday',
    timePeriod: 'morning',
    globalPeakP50: 10,
    grids: [
      { gridId: 'H001', estimatedChargingVehicles: 10, dcDemandVehicles: 6, acDemandVehicles: 4, p90Vehicles: 14, p90DcVehicles: 15, p90AcVehicles: 0 },
      { gridId: 'H002', estimatedChargingVehicles: 5, dcDemandVehicles: 2, acDemandVehicles: 3, p90Vehicles: 7, p90DcVehicles: 3, p90AcVehicles: 4 },
    ],
  }
  const merged = mergeMcsDemandIntoSnapshot(baseSnapshot, mcs, { quantile: 'p90' })
  const h1 = merged.detailsByGridId.get('H001')
  const h2 = merged.detailsByGridId.get('H002')
  assert.equal(merged.globalPeak, 14)
  assert.equal(h1.demandIndex, 100)
  assert.equal(h2.demandIndex, 50)
  assert.equal(h1.dcDemandVehicles, 14)
  assert.equal(h1.acDemandVehicles, 0)
  assert.equal(h1.dcDemandVehicles + h1.acDemandVehicles, h1.estimatedChargingVehicles)
})

test('回归 · 单车行程卡在同一轮内固定家庭与工作六边形，跨时段回 residential / 去 work gridId 一致', () => {
  // 在多个分散位置布置居住与办公建筑，确保候选家庭/工作六边形不唯一
  const dispersedBuildings = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { fz: 'residential', gfa: 40000 }, geometry: { type: 'Polygon', coordinates: [[[113.802, 34.002], [113.804, 34.002], [113.804, 34.004], [113.802, 34.004], [113.802, 34.002]]] } },
      { type: 'Feature', properties: { fz: 'residential', gfa: 45000 }, geometry: { type: 'Polygon', coordinates: [[[113.818, 34.013], [113.820, 34.013], [113.820, 34.015], [113.818, 34.015], [113.818, 34.013]]] } },
      { type: 'Feature', properties: { fz: 'work_ind', gfa: 35000 }, geometry: { type: 'Polygon', coordinates: [[[113.803, 34.013], [113.805, 34.013], [113.805, 34.015], [113.803, 34.015], [113.803, 34.013]]] } },
      { type: 'Feature', properties: { fz: 'work_ind', gfa: 38000 }, geometry: { type: 'Polygon', coordinates: [[[113.819, 34.003], [113.821, 34.003], [113.821, 34.005], [113.819, 34.005], [113.819, 34.003]]] } },
      { type: 'Feature', properties: { fz: 'commercial', gfa: 30000 }, geometry: { type: 'Polygon', coordinates: [[[113.811, 34.008], [113.813, 34.008], [113.813, 34.010], [113.811, 34.010], [113.811, 34.008]]] } },
      { type: 'Feature', properties: { fz: 'leisure_park', gfa: 15000 }, geometry: { type: 'Polygon', coordinates: [[[113.815, 34.006], [113.817, 34.006], [113.817, 34.008], [113.815, 34.008], [113.815, 34.006]]] } },
      { type: 'Feature', properties: { fz: 'public_edu', gfa: 18000 }, geometry: { type: 'Polygon', coordinates: [[[113.807, 34.009], [113.809, 34.009], [113.809, 34.011], [113.807, 34.011], [113.807, 34.009]]] } },
    ],
  }
  const gfa = buildHexGfaWeights({ boundaryGeoJSON: BOX_BOUNDARY, buildingsGeoJSON: dispersedBuildings, sideLengthM: 500, sigmaM: 200 })
  const n = gfa.grids.length
  const makeMat = () => ({
    minutes: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 1 : 4 + Math.abs(i - j)))),
    km: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 0.2 : 1.5 + Math.abs(i - j) * 0.6))),
  })
  const travel = Object.fromEntries(
    ['weekday', 'weekend'].flatMap(d => ['early_morning', 'morning', 'afternoon', 'night'].map(p => [`${d}_${p}`, makeMat()])),
  )

  const res = runDemandSocMonteCarlo({
    grids: gfa.grids,
    travelMatricesByScenario: travel,
    params: { seed: 20261228, replications: 15, basePrivateEvCount: 150, traceCount: 30 },
  })

  assert.equal(res.assertions.passed, true)
  assert.equal(res.assertions.vehicleConservationDiff, 0)
  assert.ok(res.assertions.energyMaxRelError < 1e-10)
  assert.equal(res.assertions.socBoundsViolations, 0)
  assert.equal(res.sampleTraces.length, 30)

  const validGridIds = new Set(gfa.grids.map(g => g.gridId))
  const seenHomeHexes = new Set()
  const seenWorkHexes = new Set()
  let multiResidentialCount = 0
  let multiWorkCount = 0

  for (const trace of res.sampleTraces) {
    assert.ok(validGridIds.has(trace.homeHex))
    assert.ok(validGridIds.has(trace.workHex))
    seenHomeHexes.add(trace.homeHex)
    seenWorkHexes.add(trace.workHex)

    const residentialToHexes = trace.steps.filter(s => s.zone === 'residential').map(s => s.toHex)
    const workToHexes = trace.steps.filter(s => s.zone === 'work').map(s => s.toHex)

    if (residentialToHexes.length >= 2) {
      multiResidentialCount += 1
      assert.equal(new Set(residentialToHexes).size, 1, `${trace.vehicleId} 多次回 residential 应落同一 gridId`)
      assert.equal(residentialToHexes[0], trace.homeHex)
    }
    if (workToHexes.length >= 2) {
      multiWorkCount += 1
      assert.equal(new Set(workToHexes).size, 1, `${trace.vehicleId} 多次去 work 应落同一 gridId`)
      assert.equal(workToHexes[0], trace.workHex)
    }
  }

  assert.ok(multiResidentialCount >= 1, '应至少有 1 辆样本车在多个时段回到 residential')
  assert.ok(multiWorkCount >= 1, '应至少有 1 辆样本车在多个时段前往 work')
  assert.ok(seenHomeHexes.size >= 2, '车队应分布在不同家庭六边形而非坍缩为单格')
  assert.ok(seenWorkHexes.size >= 2, '车队应分布在不同工作六边形而非坍缩为单格')
})

test('S06 分时路速动态能耗修正：U 型物理特性、极端车速限幅与固定/动态模式守恒可复现', () => {
  const base = DEFAULT_MC_PARAMS.energyKwhPerKmMean
  const eLow = computeSpeedAdjustedEnergyKwhPerKm(14, base)
  const eRef = computeSpeedAdjustedEnergyKwhPerKm(35, base)
  const eCruise = computeSpeedAdjustedEnergyKwhPerKm(45, base)
  const eHigh = computeSpeedAdjustedEnergyKwhPerKm(95, base)
  const eExtremeLow = computeSpeedAdjustedEnergyKwhPerKm(0.5, base)
  const eExtremeHigh = computeSpeedAdjustedEnergyKwhPerKm(260, base)

  assert.ok(Math.abs(eRef - base) < 1e-12, '35 km/h 参考车速应严格等于基准单耗')
  assert.ok(eLow > eRef, '拥堵低速单耗应高于参考车速')
  assert.ok(eCruise < eRef, '45 km/h 经济巡航单耗应略低于参考车速')
  assert.ok(eHigh > eRef, '高速气动阻力区间单耗应高于参考车速')

  const minBound = base * SPEED_ENERGY_PARAMS.minMultiplier
  const maxBound = base * SPEED_ENERGY_PARAMS.maxMultiplier
  assert.ok(eExtremeLow >= minBound && eExtremeLow <= maxBound + 1e-12, '极端低速必须受物理上下限钳制')
  assert.ok(eExtremeHigh >= minBound && eExtremeHigh <= maxBound + 1e-12, '极端高速必须受物理上下限钳制')
  assert.equal(computeSpeedAdjustedEnergyKwhPerKm(null, base), base)
  assert.equal(computeSpeedAdjustedEnergyKwhPerKm(NaN, base), base)

  // 构造早晚高峰低速拥堵（14 km/h）与平峰畅通（45 km/h）矩阵对比固定 vs 动态模式
  const fakeBuildings = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { fz: 'residential', gfa: 50000 }, geometry: { type: 'Polygon', coordinates: [[[113.805, 34.004], [113.807, 34.004], [113.807, 34.006], [113.805, 34.006], [113.805, 34.004]]] } },
      { type: 'Feature', properties: { fz: 'commercial', gfa: 40000 }, geometry: { type: 'Polygon', coordinates: [[[113.816, 34.009], [113.818, 34.009], [113.818, 34.011], [113.816, 34.011], [113.816, 34.009]]] } },
      { type: 'Feature', properties: { fz: 'work_ind', gfa: 35000 }, geometry: { type: 'Polygon', coordinates: [[[113.810, 34.012], [113.812, 34.012], [113.812, 34.014], [113.810, 34.014], [113.810, 34.012]]] } },
      { type: 'Feature', properties: { fz: 'leisure_park', gfa: 15000 }, geometry: { type: 'Polygon', coordinates: [[[113.819, 34.004], [113.821, 34.004], [113.821, 34.006], [113.819, 34.006], [113.819, 34.004]]] } },
      { type: 'Feature', properties: { fz: 'public_edu', gfa: 20000 }, geometry: { type: 'Polygon', coordinates: [[[113.806, 34.012], [113.808, 34.012], [113.808, 34.014], [113.806, 34.014], [113.806, 34.012]]] } },
    ],
  }
  const gfa = buildHexGfaWeights({ boundaryGeoJSON: BOX_BOUNDARY, buildingsGeoJSON: fakeBuildings, sideLengthM: 500, sigmaM: 200 })
  const n = gfa.grids.length
  const makeMat = (spd) => ({
    minutes: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 1 : (1.5 + Math.abs(i - j) * 0.6) / spd * 60))),
    km: Array.from({ length: n }, (_, i) => Float32Array.from({ length: n }, (__, j) => (i === j ? 0.2 : 1.5 + Math.abs(i - j) * 0.6))),
    speedKmh: Array.from({ length: n }, () => Float32Array.from({ length: n }, () => spd)),
    avgRoadSpeedKmh: spd,
  })
  const travel = {
    weekday_early_morning: makeMat(45),
    weekday_morning: makeMat(14),
    weekday_afternoon: makeMat(35),
    weekday_night: makeMat(14),
    weekend_early_morning: makeMat(45),
    weekend_morning: makeMat(30),
    weekend_afternoon: makeMat(22),
    weekend_night: makeMat(28),
  }

  const fixed = runDemandSocMonteCarlo({
    grids: gfa.grids,
    travelMatricesByScenario: travel,
    params: { seed: 2026, replications: 15, basePrivateEvCount: 150, traceCount: 5, useSpeedAdjustedEnergy: false },
  })
  const dyn1 = runDemandSocMonteCarlo({
    grids: gfa.grids,
    travelMatricesByScenario: travel,
    params: { seed: 2026, replications: 15, basePrivateEvCount: 150, traceCount: 5, useSpeedAdjustedEnergy: true },
  })
  const dyn2 = runDemandSocMonteCarlo({
    grids: gfa.grids,
    travelMatricesByScenario: travel,
    params: { seed: 2026, replications: 15, basePrivateEvCount: 150, traceCount: 5, useSpeedAdjustedEnergy: true },
  })

  assert.equal(fixed.assertions.passed, true)
  assert.equal(dyn1.assertions.passed, true)
  assert.equal(fixed.diagnostics.actualAvgEnergyKwhPerKm, base)
  assert.equal(fixed.scenarios.weekday_morning.totals.avgEnergyKwhPerKm, base)
  assert.ok(dyn1.scenarios.weekday_morning.totals.avgEnergyKwhPerKm > dyn1.scenarios.weekday_early_morning.totals.avgEnergyKwhPerKm)
  assert.ok(dyn1.scenarios.weekday_night.totals.avgEnergyKwhPerKm > base)
  assert.deepEqual(dyn1.scenarios.weekday_morning.totals, dyn2.scenarios.weekday_morning.totals)
})
