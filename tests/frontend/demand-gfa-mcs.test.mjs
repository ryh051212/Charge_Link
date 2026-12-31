import assert from 'node:assert/strict'
import test from 'node:test'
import { buildHexGfaWeights } from '../../scripts/lib/hex-gfa-dasymetric.mjs'
import {
  buildNonHomogeneousMarkovMatrix,
  solveDoublyConstrainedGravity,
} from '../../scripts/lib/demand-gravity-markov.mjs'
import { runDemandSocMonteCarlo } from '../../scripts/lib/demand-soc-mc.mjs'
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
  // 严格可复现
  assert.deepEqual(run1.scenarios.weekday_morning.grids, run2.scenarios.weekday_morning.grids)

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
