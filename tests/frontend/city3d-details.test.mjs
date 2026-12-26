import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { buildCityDetails, buildStreetTrees } from '../../frontend/src/features/map/models/city3dDetails.js'
import { buildStationModelPlacements, indexCityGeometry } from '../../frontend/src/features/map/models/city3dPlacement.js'
import { buildLiveChargingStations3D } from '../../frontend/src/features/map/models/city3dStations.js'
import { pointInPolygonRings } from '../../frontend/src/features/map/models/hexGrid.js'

const center = [113.8, 34.03]
const bounds = [113.7, 33.9, 114, 34.2]
function building(id, offset = 0, properties = {}) {
  const ring = [[0, 0], [30, 0], [30, 15], [0, 15], [0, 0]].map(([x, y]) => [
    center[0] + (x + offset) / 92200, center[1] + y / 111200,
  ])
  return {
    type: 'Feature',
    properties: { id, h: 19.2, f: 6, fz: 'public_edu', ...properties },
    geometry: { type: 'Polygon', coordinates: [ring] },
  }
}

test('移动相机可访问不同街区，离开近景清空，楼号零和原始轮廓保留', () => {
  const data = { features: [building(0), building(1, 1500)] }
  const original = structuredClone(data)
  const index = indexCityGeometry({ buildings: data }).buildingIndex
  assert.deepEqual(buildCityDetails(index, center, bounds, 15.9).features, [])
  const far = buildCityDetails(index, center, bounds, 16).features
  const near = buildCityDetails(index, center, bounds, 18).features
  assert.ok(near.length && near.every(f => f.properties.id === 0))
  assert.equal(far[0].geometry.coordinates.length, 4)
  assert.ok(near[0].geometry.coordinates.length > 4)
  const other = buildCityDetails(index, [113.8163, 34.03], bounds, 18).features
  assert.ok(other.length && other.every(f => f.properties.id === 1))
  assert.deepEqual(data, original)
})

test('不同用途的窗台与层高相符，设备间位于屋面内，缺层数、零高度和带孔屋顶单独处理', () => {
  const data = { features: [
    building(0), building(1, 40, { fz: 'commercial', h: null, height: 21 }),
    building(2, 80, { fz: 'work_ind' }), building(3, 120, { f: null }),
    building(4, 160, { h: 0, height: 19.2 }),
  ] }
  const hole = building(5, 85).geometry.coordinates[0].map(([x, y]) => [
    center[0] + (x - center[0]) * 0.98, center[1] + (y - center[1]) * 0.5 + 0.00002,
  ])
  data.features[2].geometry.coordinates.push(hole)
  const { features } = buildCityDetails(indexCityGeometry({ buildings: data }).buildingIndex, center, bounds, 18)
  const parts = (id, part) => features.filter(f => f.properties.id === id && f.properties.part === part)
  const windows = parts(0, 'window')
  assert.equal(windows.length, 6)
  assert.ok(Math.abs(windows[0].properties.base - 0.704) < 1e-6)
  assert.ok(Math.abs(windows[0].properties.height - 2.496) < 1e-6)
  assert.equal(parts(1, 'glass').length, 6)
  assert.ok(parts(2, 'window')[0].properties.base > windows[0].properties.base)
  assert.equal(parts(2, 'roofRoom').length, 0)
  assert.ok(features.every(f => f.properties.id < 3))
  const roof = parts(0, 'roofRoom')[0]
  assert.ok(roof.geometry.coordinates[0][0].every(p => pointInPolygonRings(p, data.features[0].geometry.coordinates)))
  for (const { geometry, properties } of features) {
    assert.ok(properties.height > properties.base)
    for (const [ring] of geometry.coordinates) {
      assert.deepEqual(ring.at(-1), ring[0])
      assert.ok(ring.flat().every(Number.isFinite))
    }
  }
})

test('密集视口按距离选楼，限额按整栋分配', () => {
  const features = Array.from({ length: 500 }, (_, i) => building(i, i * 0.3, { f: 16, h: 48 }))
  const { buildingIndex } = indexCityGeometry({ buildings: { features: features.reverse() } })
  const data = buildCityDetails(buildingIndex, center, bounds, 18)
  const counts = new Map()
  let total = 0
  for (const { properties, geometry } of data.features) {
    total += geometry.coordinates.length
    counts.set(properties.id, (counts.get(properties.id) || 0) + 1)
  }
  assert.ok(total <= 10000 && counts.size <= 360 && counts.has(0))
  assert.ok([...counts.values()].every(n => n === 18))
})

test('远离剧院且无地标资料时，选中站仍可按页加载车身和枪线，关闭后释放', () => {
  const station = { id: 'west', coordinates: center, dcGuns: 18, publicAccess: true }
  const { placements } = buildStationModelPlacements({ stations: [station] })
  assert.equal(placements.get('west').inDistrict, false)
  const input = { physicalStations: [station], placements, detailedStations: true, detailBounds: [] }
  const close = buildLiveChargingStations3D({ ...input, focusedDetail: { stationId: 'west', page: 1 } })
  assert.deepEqual(close.closeupBays.map(b => b.itemId), ['bay-17', 'bay-18'])
  assert.equal(close.stationStructures.features.filter(f => f.properties.part === 'terminal').length, 2)
  assert.deepEqual(buildLiveChargingStations3D(input).closeupBays, [])
})

test('行道树沿主路分布并避开站坪、楼栋、水面和交叉道路', () => {
  const point = (x, y) => [center[0] + x / 92200, center[1] + y / 111200]
  const line = (a, b) => ({ properties: { cls: 'primary' }, geometry: { type: 'LineString', coordinates: [a, b] } })
  const roads = { features: [line(point(0, 0), point(200, 0)), line(point(100, -50), point(100, 50))] }
  const buildings = { features: [building(1, 25)] }
  const water = { features: [building(2, 145)] }
  const placements = new Map([['s', { center: point(75, -14) }]])
  const index = indexCityGeometry({ roads, buildings, water })
  const trees = buildStreetTrees(index, placements, center, bounds, 17)
  assert.deepEqual(trees.features.map(f => f.properties.part), ['trunk', 'crown', 'top'])
  assert.deepEqual(buildStreetTrees(index, placements, center, bounds, 15).features, [])
  const crowns = trees.features[1].geometry.coordinates
  assert.ok(crowns.length > 0 && crowns.length <= 240)
  for (const [ring] of crowns) {
    for (const p of ring) {
      assert.ok(!pointInPolygonRings(p, buildings.features[0].geometry.coordinates))
      assert.ok(!pointInPolygonRings(p, water.features[0].geometry.coordinates))
      const x = (p[0] - center[0]) * 92200
      const y = (p[1] - center[1]) * 111200
      assert.ok(Math.abs(y) > 10.5 && Math.abs(x - 100) > 10.5)
      assert.ok(Math.hypot(x - 75, y + 14) > 16)
    }
  }
})

test('魏都归档在西部、老城、北部、东部和南部街区均可生成立面', t => {
  const path = resolveAssetFile('city3dBuildings')
  if (!path || !existsSync(path)) return t.skip('本机没有魏都区归档资产')
  const index = indexCityGeometry({ buildings: JSON.parse(readFileSync(path, 'utf8')) }).buildingIndex
  const areas = [[113.78, 34.02], [113.817, 34.025], [113.82677, 34.04132], [113.85918, 34.0418], [113.83174, 34.01888]]
  for (const point of areas) {
    const { features } = buildCityDetails(index, point, bounds, 17.8)
    assert.ok(features.some(f => f.properties.part === 'window'))
    assert.ok(features.some(f => f.properties.part === 'eave'))
  }
})

test('普通楼按用途细化，二层起设阳台，拉远、缺层数与过低层高不外挑', () => {
  const kinds = [
    ['residential', 'rail'], ['commercial', 'shopfront'], ['public_edu', 'shade'],
    ['work_ind', 'louver'], ['parking_hub', 'louver'],
  ]
  for (const [fz, part] of kinds) {
    const source = building(0, 0, { fz })
    const { buildingIndex } = indexCityGeometry({ buildings: { features: [source] } })
    const near = buildCityDetails(buildingIndex, center, bounds, 18).features
    assert.ok(near.some(f => f.properties.part === part))
    assert.equal(near.some(f => f.properties.part === 'balcony'), fz === 'residential')
    assert.ok(near.every(({ properties: p }) => p.id === 0 && p.base >= 0 && p.height > p.base))
    const rails = near.filter(f => f.properties.part === 'rail')
    if (fz === 'residential') {
      assert.equal(new Set(rails.map(f => f.properties.base)).size, 5)
      assert.ok(rails.every(f => f.properties.base > 3.2 && f.properties.height < 19.2))
    }
    const far = buildCityDetails(buildingIndex, center, bounds, 17.99).features
    assert.ok(!far.some(f => f.properties.part === part))
  }
  for (const props of [{ h: 12 }, { f: null }, { h: 0, height: 19.2 }]) {
    const source = building(1, 0, { fz: 'residential', ...props })
    const { buildingIndex } = indexCityGeometry({ buildings: { features: [source] } })
    const near = buildCityDetails(buildingIndex, center, bounds, 19).features
    assert.ok(!near.some(f => f.properties.part === 'balcony' || f.properties.part === 'canopy'))
  }
})

test('正反绕向的阳台均朝外，视口外两米处有邻楼时整面退让', () => {
  for (const reverse of [false, true]) {
    const home = building(0, 0, { fz: 'residential' })
    if (reverse) home.geometry.coordinates[0].reverse()
    const neighbor = building(1, 0, { f: null })
    for (const p of neighbor.geometry.coordinates[0]) p[1] += 17 / 111200
    const view = [bounds[0], bounds[1], bounds[2], center[1] + 16 / 111200]
    function railDepths(features) {
      const { buildingIndex } = indexCityGeometry({ buildings: { features } })
      const { features: details } = buildCityDetails(buildingIndex, center, view, 19)
      const rails = details.filter(f => f.properties.part === 'rail')
      return rails.flatMap(f => f.geometry.coordinates.map(([ring]) => (ring[0][1] - center[1]) * 111200))
    }
    const free = railDepths([home])
    assert.ok(free.some(y => y > 16.2) && free.some(y => y < -1.2))
    const blocked = railDepths([home, neighbor])
    assert.ok(blocked.some(y => y < -1.2) && blocked.every(y => y <= 15))
  }
})

test('密集住宅保留完整楼层或整栋降级，所有多边形合计不超限', () => {
  const features = Array.from({ length: 72 }, (_, i) => {
    const house = building(i, (i % 9 - 4) * 40, { fz: 'residential' })
    for (const p of house.geometry.coordinates[0]) p[1] += (Math.floor(i / 9) - 4) * 26 / 111200
    return house
  })
  const { buildingIndex } = indexCityGeometry({ buildings: { features } })
  const { features: details } = buildCityDetails(buildingIndex, center, bounds, 19)
  assert.ok(details.reduce((sum, f) => sum + f.geometry.coordinates.length, 0) <= 10000)
  const levels = new Map()
  for (const { properties: p } of details) {
    if (p.part !== 'rail') continue
    if (!levels.has(p.id)) levels.set(p.id, new Set())
    levels.get(p.id).add(p.base)
  }
  assert.ok(levels.size > 0 && levels.size < features.length)
  assert.ok([...levels.values()].every(floors => floors.size === 5))
})
