import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildGridDemandSnapshot,
  evaluateGridDemandServiceBalance,
  spatialIndexPointsToHexGrid,
} from '../../frontend/src/features/map/models/gridDemand.js'

function makeSnapshot(entries) {
  const detailsByGridId = new Map(entries.map(item => [item.gridId, item]))
  return {
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId,
  }
}

test('evaluateGridDemandServiceBalance classifies high-demand low-supply, blind, balanced, and low-demand grids', () => {
  const h06 = {
    gridId: 'H06',
    estimatedChargingVehicles: 32,
    stations: [{ id: 's1', effectiveGuns: 4 }],
  }
  const h02 = {
    gridId: 'H02',
    estimatedChargingVehicles: 25,
    stations: [],
  }
  const h07 = {
    gridId: 'H07',
    estimatedChargingVehicles: 38,
    stations: [
      { id: 's2', effectiveGuns: 16 },
      { id: 's3', gunCount: 14 },
    ],
  }
  const h01 = {
    gridId: 'H01',
    estimatedChargingVehicles: 5,
    stations: [],
  }
  const snap = makeSnapshot([h06, h02, h07, h01])

  const r06 = evaluateGridDemandServiceBalance(h06, snap)
  assert.equal(r06.status, 'underserved')
  assert.equal(r06.tagLabel, '高需低供')
  assert.equal(r06.guns, 4)
  assert.equal(r06.loadPerGun, 8)
  assert.equal(r06.suggestSiting, true)
  assert.equal(r06.demandPct, 84)
  assert.equal(r06.supplyPct, 13)

  const r02 = evaluateGridDemandServiceBalance(h02, snap)
  assert.equal(r02.status, 'blind')
  assert.equal(r02.guns, 0)
  assert.equal(r02.loadPerGun, null)
  assert.equal(r02.suggestSiting, true)

  const r07 = evaluateGridDemandServiceBalance(h07, snap)
  assert.equal(r07.status, 'balanced')
  assert.equal(r07.guns, 30)
  assert.equal(r07.suggestSiting, false)

  const r01 = evaluateGridDemandServiceBalance(h01, snap)
  assert.equal(r01.status, 'low_demand')
  assert.equal(r01.suggestSiting, false)
})

test('evaluateGridDemandServiceBalance preserves null vs 0 for missing gun counts and falls back to dc+ac', () => {
  const missing = {
    gridId: 'H08',
    estimatedChargingVehicles: 20,
    stations: [{ id: 's1', effectiveGuns: null, gunCount: null, dcGuns: null, acGuns: null }],
  }
  const dcAc = {
    gridId: 'H09',
    estimatedChargingVehicles: 20,
    stations: [{ id: 's2', effectiveGuns: null, gunCount: null, dcGuns: 6, acGuns: 4 }],
  }
  const snap = makeSnapshot([missing, dcAc])

  const rm = evaluateGridDemandServiceBalance(missing, snap)
  assert.equal(rm.status, 'missing_guns')
  assert.equal(rm.guns, null)
  assert.equal(rm.supplyPct, null)
  assert.equal(rm.loadPerGun, null)
  assert.equal(rm.suggestSiting, false)

  const rd = evaluateGridDemandServiceBalance(dcAc, snap)
  assert.equal(rd.guns, 10)
  assert.equal(rd.loadPerGun, 2)
  assert.equal(rd.status, 'balanced')
  assert.equal(rd.scope, 'local_grid_snapshot')
  assert.match(rd.scopeLabel, /单格本地能力快照.*E2SFCA/)
})

test('evaluateGridDemandServiceBalance 消除浮点枪数尾巴，并按功率/配变核算快充 DC 与慢充 AC 本地能力', () => {
  // 浮点相加 13.79 + 12.26 + 12.27 === 38.32（避免 JS 二进制 38.31999999999999 泄漏到界面）
  const h129 = {
    gridId: 'H129',
    estimatedChargingVehicles: 42.2,
    dcDemandVehicles: 25.0,
    acDemandVehicles: 17.2,
    stations: [
      {
        id: 's1', publicAccess: true, effectiveGuns: 13.79, dcGuns: 12, acGuns: 4,
        dcGunRatedKw: 60, acGunRatedKw: 7, installedPowerKw: 748, siteCapacityLimitKw: 448.8, simultaneousFactor: 0.6,
      },
      {
        id: 's2', publicAccess: true, effectiveGuns: 12.26, dcGuns: 14, acGuns: 0,
        dcGunRatedKw: 120, acGunRatedKw: 0, installedPowerKw: 1680, siteCapacityLimitKw: 1008, simultaneousFactor: 0.6,
      },
      {
        id: 's3', publicAccess: true, effectiveGuns: 12.27, dcGuns: 14, acGuns: 0,
        dcGunRatedKw: 60, acGunRatedKw: 0, installedPowerKw: 840, siteCapacityLimitKw: 504, simultaneousFactor: 0.6,
      },
    ],
  }
  const snap = makeSnapshot([h129])
  const res = evaluateGridDemandServiceBalance(h129, snap)

  // 严格保留 1 位小数，绝不出现 38.31999999999999
  assert.equal(res.guns, 38.3)
  assert.equal(res.installedPowerKw, 3268)
  assert.equal(res.useCapacityBar, true)
  assert.ok(res.dc.capacityVehicles > 40)
  assert.ok(res.ac.capacityVehicles < 5)
  // B1 + 85% 总盘优先：总能力远高于需求（负荷 < 85%）归入高需高供，但保留慢充短板副标而非误判高需低供
  assert.equal(res.ac.status, 'shortage')
  assert.equal(res.status, 'balanced')
  assert.equal(res.tagLabel, '高需高供')
  assert.equal(res.structuralGap, 'ac_tight')
  assert.equal(res.structuralGapLabel, '慢充偏紧')
  assert.match(res.verdict, /充足.*交流慢充偏紧/)
  // 同单位同标尺：总供给 > 总需求时，右侧供给条严格长于左侧需求条
  assert.ok(res.supplyPct > res.demandPct)
  // 右侧堆叠色块比例严格守恒：dcSupplyPct + acSupplyPct === supplyPct
  assert.equal(res.dcSupplyPct + res.acSupplyPct, res.supplyPct)
  assert.ok(res.dcSupplyPct > res.acSupplyPct && res.acSupplyPct >= 2)
})

test('evaluateGridDemandServiceBalance B1 + 85% 阈值与同标尺天平条回归防护（严防总量充足格误判高需低供）', () => {
  // 复现魏都真实案例：纯快充站总量远超需求（如 9.5 vs 56.9），以及高需真偏紧（14.2 vs 10.1）
  const pureDcAmple = {
    gridId: 'H061',
    estimatedChargingVehicles: 9.5,
    dcDemandVehicles: 5.6,
    acDemandVehicles: 3.9,
    stations: [
      {
        id: 's-dc', publicAccess: true, effectiveGuns: 18, dcGuns: 18, acGuns: 0,
        dcGunRatedKw: 120, acGunRatedKw: 0, installedPowerKw: 2160, siteCapacityLimitKw: 1300, simultaneousFactor: 0.6,
      },
    ],
  }
  const trueShortage = {
    gridId: 'H100',
    estimatedChargingVehicles: 14.2,
    dcDemandVehicles: 9.2,
    acDemandVehicles: 5.0,
    stations: [
      {
        id: 's-small', publicAccess: true, effectiveGuns: 4, dcGuns: 2, acGuns: 2,
        dcGunRatedKw: 60, acGunRatedKw: 7, installedPowerKw: 134, siteCapacityLimitKw: 120, simultaneousFactor: 0.6,
      },
    ],
  }
  const lowGrid = {
    gridId: 'H001',
    estimatedChargingVehicles: 2.0,
    stations: [],
  }
  const snap = makeSnapshot([pureDcAmple, trueShortage, lowGrid])

  const rAmple = evaluateGridDemandServiceBalance(pureDcAmple, snap)
  assert.ok(rAmple.capacityVehicles > rAmple.demandVehicles)
  assert.ok(rAmple.totalLoadRatio < 0.85)
  assert.equal(rAmple.status, 'balanced')
  assert.equal(rAmple.tagLabel, '高需高供')
  assert.equal(rAmple.structuralGap, 'missing_ac')
  assert.equal(rAmple.structuralGapLabel, '缺慢充')
  assert.equal(rAmple.suggestSiting, false)
  // 同标尺校验：供给远大于需求时，supplyPct = 100 > demandPct
  assert.equal(rAmple.supplyPct, 100)
  assert.ok(rAmple.demandPct < 40)

  const rShort = evaluateGridDemandServiceBalance(trueShortage, snap)
  assert.ok(rShort.totalLoadRatio >= 0.85)
  assert.equal(rShort.status, 'underserved')
  assert.equal(rShort.tagLabel, '高需低供')
  assert.equal(rShort.suggestSiting, true)
  // 需求大于供给时，左侧需求条严格长于右侧供给条
  assert.equal(rShort.demandPct, 100)
  assert.ok(rShort.supplyPct < 100)
})

test('spatialIndexPointsToHexGrid 透传 S04 单枪额定功率与同时系数，使真实站表直接核算辆/6h能力并拆出快慢充色块', () => {
  const hexGrid = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { gridId: 'H01', col: 0, row: 0 },
      geometry: {
        type: 'Polygon',
        coordinates: [[[113.8, 34.0], [113.9, 34.0], [113.9, 34.1], [113.8, 34.1], [113.8, 34.0]]],
      },
    }],
  }
  const pois = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'p1', name: '住宅1', category: 'residential' }, geometry: { type: 'Point', coordinates: [113.85, 34.05] } },
      { type: 'Feature', properties: { id: 'p2', name: '商场1', category: 'commercial' }, geometry: { type: 'Point', coordinates: [113.85, 34.05] } },
    ],
  }
  const stations = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          id: 'st-dc', name: '快充站', public_access: true, access_policy: '模拟公开可用',
          dc_guns: 16, ac_guns: 0, effective_guns: 14.5,
          dc_gun_rated_kw: 120, ac_gun_rated_kw: 0,
          installed_power_kw: 1920, site_capacity_limit_kw: 1152,
          simultaneous_factor: 0.6, daily_open_hours: 24,
        },
        geometry: { type: 'Point', coordinates: [113.85, 34.05] },
      },
      {
        type: 'Feature',
        properties: {
          id: 'st-ac', name: '慢充站', public_access: true, access_policy: '模拟公开可用',
          dc_guns: 0, ac_guns: 20, effective_guns: 18.2,
          dc_gun_rated_kw: 0, ac_gun_rated_kw: 7,
          installed_power_kw: 140, site_capacity_limit_kw: 84,
          simultaneous_factor: 0.6, daily_open_hours: 24,
        },
        geometry: { type: 'Point', coordinates: [113.85, 34.05] },
      },
    ],
  }

  const index = spatialIndexPointsToHexGrid(hexGrid, pois, stations)
  const snapshot = buildGridDemandSnapshot(index, 'weekday', 'afternoon')
  const detail = snapshot.detailsByGridId.get('H01')
  assert.equal(detail.stations[0].dcGunRatedKw, 120)
  assert.equal(detail.stations[0].simultaneousFactor, 0.6)
  assert.equal(detail.stations[1].acGunRatedKw, 7)

  const balance = evaluateGridDemandServiceBalance(detail, snapshot)
  assert.equal(balance.useCapacityBar, true)
  assert.ok(balance.capacityVehicles > 0)
  assert.ok(balance.dc.capacityVehicles > 0 && balance.ac.capacityVehicles > 0)
  assert.equal(balance.dcSupplyPct + balance.acSupplyPct, balance.supplyPct)
})
