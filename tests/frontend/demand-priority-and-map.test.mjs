import assert from 'node:assert/strict'
import test from 'node:test'
import { effectScope, nextTick, ref } from 'vue'

import {
  buildPriorityDemandGrids,
  resolveDemandHexFillStyle,
  summarizeDemandServiceGaps,
} from '../../frontend/src/features/map/models/gridDemand.js'
import {
  computeDemandTwoStepAccess,
  useDemandTwoStepAccess,
} from '../../frontend/src/features/map/composables/useDemandTwoStepAccess.js'

function makeHex(ids) {
  return {
    type: 'FeatureCollection',
    features: ids.map((id, i) => ({
      type: 'Feature',
      properties: { gridId: id, sideLengthM: 500, areaKm2: 0.65, centerLng: 113.8 + i * 0.01, centerLat: 34.03 },
      geometry: { type: 'Polygon', coordinates: [[[113.8, 34.0], [113.81, 34.0], [113.81, 34.01], [113.8, 34.0]]] },
    })),
  }
}

test('第三批 · 需求诊断合流双通道 E2SFCA：单通道 G1 显短板与可达站数、格内 0 站但邻站可达不误判盲区、G0 排除补强榜', () => {
  const demandSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId: new Map([
      // H01：格内 0 站，但 2 分钟可达邻站 S_MIXED → G4/G5（绝不误判为盲区）
      ['H01', { gridId: 'H01', estimatedChargingVehicles: 20, dcDemandVehicles: 12, acDemandVehicles: 8, stations: [], dominantZone: { label: '混合区' } }],
      // H02：高需纯慢充短板，10 分钟可达 1 座纯快充站 S_DC_ONLY，无慢充 → 综合 G1（缺慢充）且显示可达 1 站
      ['H02', { gridId: 'H02', estimatedChargingVehicles: 100, dcDemandVehicles: 25, acDemandVehicles: 75, stations: [], dominantZone: { label: '居住区' } }],
      // H03：高需低供（G2），有快慢站但供给不足
      ['H03', { gridId: 'H03', estimatedChargingVehicles: 90, dcDemandVehicles: 80, acDemandVehicles: 10, stations: [], dominantZone: { label: '商圈' } }],
      // H04：缺失需求格 G0，严禁混入补强榜
      ['H04', { gridId: 'H04', estimatedChargingVehicles: null, dcDemandVehicles: null, acDemandVehicles: null, stations: [], dominantZone: { label: '待核' } }],
    ]),
  }
  const stations = [
    {
      id: 'S_DC_ONLY', publicAccess: true, openingHours: '24h',
      effectiveGuns: 20, gunCount: 20, dcGuns: 20, acGuns: 0,
      dcGunRatedKw: 120, acGunRatedKw: 0, simultaneousFactor: 0.6,
      installedPowerKw: 2400, siteCapacityLimitKw: 2400,
    },
    {
      id: 'S_MIXED', publicAccess: true, openingHours: '24h',
      effectiveGuns: 20, gunCount: 20, dcGuns: 10, acGuns: 10,
      dcGunRatedKw: 120, acGunRatedKw: 7, simultaneousFactor: 0.6,
      installedPowerKw: 1270, siteCapacityLimitKw: 1270,
    },
    {
      id: 'S_SMALL', publicAccess: true, openingHours: '24h',
      effectiveGuns: 4, gunCount: 4, dcGuns: 2, acGuns: 2,
      dcGunRatedKw: 60, acGunRatedKw: 7, simultaneousFactor: 0.6,
      installedPowerKw: 134, siteCapacityLimitKw: 134,
    },
  ]
  const stationMinutesByGrid = {
    H01: { S_MIXED: 2.0 },
    H02: { S_DC_ONLY: 2.0 },
    H03: { S_SMALL: 2.0 },
    H04: { S_SMALL: 2.0 },
  }

  const twoStepRes = computeDemandTwoStepAccess({
    demandSnapshot,
    stations,
    stationMinutesByGrid,
    displaySideM: 500,
    analysisSideM: 500,
  })
  const gapSummary = summarizeDemandServiceGaps(demandSnapshot, { twoStepAccessResult: twoStepRes })

  assert.equal(gapSummary.ready, true)
  assert.equal(gapSummary.scope, 'e2sfca_10min')

  // H01：格内 0 站但 10 分钟可达邻站 S_MIXED → 不误判为 blind，且在诊断文案里如实体现格内 0 站 + 邻站可达
  const g1 = gapSummary.byGridId.get('H01')
  assert.equal(g1.stationCount, 0)
  assert.equal(g1.reachableStationCount, 1)
  assert.notEqual(g1.status, 'blind')
  assert.match(g1.verdict, /格内 0 站.*10 分钟.*可达 1 座邻站/)

  // H02：综合 G1 源于单通道缺慢充，显示具体短板「缺慢充」与路网可达 1 站
  const g2 = gapSummary.byGridId.get('H02')
  assert.equal(g2.gClass, 'G1')
  assert.equal(g2.shortfallTag, '缺慢充')
  assert.equal(g2.reachableStationCount, 1)
  assert.match(g2.verdict, /缺慢充.*可达 1 座/)

  // H04：G0 缺失待核
  assert.equal(gapSummary.byGridId.get('H04').gClass, 'G0')

  // 急需补强榜：G1 排在 G2 之前，G0 和 H01 严格排除
  const priority = buildPriorityDemandGrids(makeHex(['H01', 'H02', 'H03', 'H04']), demandSnapshot, gapSummary)
  assert.deepEqual(priority.map(p => p.gridId), ['H02', 'H03'])
  assert.equal(priority[0].gClass, 'G1')
  assert.equal(priority[0].shortfallTag, '缺慢充')
  assert.equal(priority[1].gClass, 'G2')
  assert.ok(priority.every(p => p.gridId !== 'H04'))
})

test('第三批 · 自定义边长时降级为格内供需快照，三视角着色与缺口筛选高亮/压暗准确', () => {
  const demandSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId: new Map([
      ['H01', { gridId: 'H01', estimatedChargingVehicles: 40, stations: [] }],
    ]),
  }
  const fallbackTwoStep = computeDemandTwoStepAccess({
    demandSnapshot,
    stations: [],
    stationMinutesByGrid: { H01: { S1: 2 } },
    displaySideM: 800,
    analysisSideM: 500,
  })
  const summary = summarizeDemandServiceGaps(demandSnapshot, { twoStepAccessResult: fallbackTwoStep })
  assert.equal(summary.scope, 'local_grid_snapshot')
  assert.equal(summary.fallbackReason, 'scale_mismatch')
  assert.match(summary.scopeLabel, /格内供需快照/)

  // 三视角着色与筛选压暗
  const g1Bal = { gClass: 'G1', status: 'blind', shortfallTag: '缺慢充', gapDc: 0, gapAc: 60, satDc: 1, satAc: 0 }
  const g0Bal = { gClass: 'G0', status: 'missing_guns' }
  const gapG1 = resolveDemandHexFillStyle({ balance: g1Bal, metric: 'gap', activeGapTier: 'blind' })
  const gapG0Dimmed = resolveDemandHexFillStyle({ balance: g0Bal, metric: 'gap', activeGapTier: 'blind' })
  assert.equal(gapG1.fillColor, '#ea580c')
  assert.equal(gapG1.isHighlighted, true)
  assert.equal(gapG0Dimmed.isDimmed, true)
  assert.equal(gapG0Dimmed.fillOpacity, 0.1)
  assert.equal(gapG0Dimmed.strokeStyle, 'dashed')

  const mixAc = resolveDemandHexFillStyle({ balance: g1Bal, metric: 'charge_mix' })
  assert.equal(mixAc.fillColor, '#0d9488')
})

test('第三批 · 需求页切区或切时段时取消旧路网请求，迟到响应不污染当前场景', async t => {
  const pending = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, { signal }) => new Promise((resolve) => {
    pending.push({ url, signal, send: data => resolve({ ok: true, json: async () => ({ stationMinutesByGrid: data }) }) })
  })
  const scope = effectScope()
  t.after(() => { scope.stop(); globalThis.fetch = originalFetch })

  const activeRegionId = ref('weidu')
  const timePeriod = ref('morning')
  const demandSnapshot = ref({
    dayType: 'weekday',
    timePeriod: 'afternoon',
    poisLoaded: true,
    detailsByGridId: new Map([['H01', { estimatedChargingVehicles: 30, dcDemandVehicles: 20, acDemandVehicles: 10 }]]),
  })
  const stations = ref([{
    id: 'S1', publicAccess: true, openingHours: '24h',
    effectiveGuns: 10, gunCount: 10, dcGuns: 6, acGuns: 4,
    dcGunRatedKw: 120, acGunRatedKw: 7, simultaneousFactor: 0.6,
    installedPowerKw: 748, siteCapacityLimitKw: 748,
  }])

  const result = scope.run(() => useDemandTwoStepAccess({
    authState: ref('authenticated'),
    activeTab: ref('demand'),
    activeRegionId,
    regionEpoch: ref(0),
    dayType: ref('weekday'),
    timePeriod,
    networkStations: stations,
    gridPanelContext: ref({
      isBaselineScale: true,
      hexSideLengthM: 500,
      analysisSideM: 500,
      get demandSnapshot() { return demandSnapshot.value },
    }),
    operationalImpact: ref(null),
    reliability: { longReliabilityFactors: ref({ factorsById: {} }) },
  }))

  // 切时段：旧请求必须立刻 abort
  timePeriod.value = 'afternoon'
  await nextTick()
  assert.equal(pending[0].signal.aborted, true)
  assert.match(pending[1].url, /scenario=weekday_afternoon/)

  // 迟到的旧请求先回来不得生效
  pending[0].send({ H01: { S1: 9.5 } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(result.value.scope, 'local_grid_snapshot')

  // 新请求返回后启用 10 分钟双通道 E2SFCA
  pending[1].send({ H01: { S1: 2.0 } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(result.value.scope, 'e2sfca_10min')
  assert.equal(result.value.twoStepAccess.gridById.get('H01').minTravelMinutes, 2.0)
})
