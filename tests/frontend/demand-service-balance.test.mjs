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
  // 交流慢充需求 17.2 > 本地慢充能力（仅 4 把 7kW 慢充枪）→ 自动暴露慢充短板而非只看总枪数误判「充足」！
  assert.equal(res.ac.status, 'shortage')
  assert.equal(res.status, 'underserved')
  assert.match(res.verdict, /交流慢充能力偏紧/)
  // 右侧堆叠色块比例严格守恒：dcSupplyPct + acSupplyPct === supplyPct
  assert.equal(res.dcSupplyPct + res.acSupplyPct, res.supplyPct)
  assert.ok(res.dcSupplyPct > res.acSupplyPct && res.acSupplyPct >= 2)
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
