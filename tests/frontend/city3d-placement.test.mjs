import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStationModelPlacements, indexCityGeometry } from '../../frontend/src/features/map/models/city3dPlacement.js'
import { buildLiveChargingStations3D } from '../../frontend/src/features/map/models/city3dStations.js'

const origin = [113.83, 34.035]
const lngM = 111200 * Math.cos(origin[1] * Math.PI / 180)
const point = (x, y) => [origin[0] + x / lngM, origin[1] + y / 111200]
const rectangle = r => [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]].map(([x, y]) => point(x, y))
const area = (properties, ...rings) => ({ features: [{ properties, geometry: { type: 'Polygon', coordinates: rings } }] })
const station = { id: 'existing', coordinates: origin, dcGuns: 16, placementType: 'outdoor_canopy' }
const proposal = { id: 'p', coordinates: origin, gunCount: 16, isProposed: true }

test('路口旋转拟建站后，实际渲染的四角仍在两条道路的人行道以外', () => {
  const roads = { features: [
    { properties: { highway: 'primary' }, geometry: { type: 'LineString', coordinates: [point(-100, 0), point(100, 0)] } },
    { properties: { cls: 'secondary' }, geometry: { type: 'LineString', coordinates: [point(0, -100), point(0, 100)] } },
  ] }
  const index = indexCityGeometry({ roads })
  for (const headingRad of [0, 0.2, Math.PI / 2]) {
    const { placements } = buildStationModelPlacements({ stations: [{ ...proposal, headingRad }], index })
    assert.equal(placements.get('p').headingRad, headingRad)
    const scene = buildLiveChargingStations3D({ placements, proposedStation: proposal, stationConfig: { gunCount: 16 } })
    const pad = scene.stationStructures.features.find(f => f.properties.part === 'pad')
    const [x, y] = placements.get('p').center
    for (const [lng, lat] of pad.geometry.coordinates[0]) {
      assert.ok(Math.sign(x - origin[0]) * (lng - origin[0]) * lngM > 12.8)
      assert.ok(Math.sign(y - origin[1]) * (lat - origin[1]) * 111200 > 14.8)
    }
  }
  assert.deepEqual(proposal.coordinates, [113.83, 34.035])
})

test('不足两米的步道、铁路和河道不能从站坪中间穿过', () => {
  for (const cls of ['footway', 'cycleway', 'steps', 'standard_gauge', 'river']) {
    const lines = { features: [{ properties: { cls }, geometry: { type: 'MultiLineString', coordinates: [[point(-0.4, 0), point(0.4, 0)]] } }] }
    const input = cls === 'river' ? { water: lines } : { roads: lines }
    const { placements } = buildStationModelPlacements({ ...input, stations: [station] })
    assert.ok(placements.get('existing').offsetM > 9)
  }
})

test('地块外环禁放，内环可用，整片无解时拟建站和既有站都只保留点标', () => {
  const park = area({ kind: 'park' }, rectangle(100), rectangle(18))
  const free = buildStationModelPlacements({ stations: [station], landuse: park })
  assert.equal(free.placements.get('existing').offsetM, 0)
  for (const kind of ['park', 'forest', 'green', 'horticulture', 'recreation', 'cemetery', 'military', 'pedestrian']) {
    const landuse = area({ kind }, rectangle(100))
    const { placements } = buildStationModelPlacements({ stations: [station, proposal], landuse })
    assert.equal(placements.size, 0)
    const result = buildLiveChargingStations3D({
      placements, physicalStations: [station], proposedStation: proposal, focusedDetail: { stationId: 'p', page: 0 },
    })
    assert.equal(result.stationPoints.features.length, 2)
    assert.ok(result.stationPoints.features.every(f => f.properties.markerOnly))
    assert.deepEqual(result.stationStructures.features, [])
    assert.deepEqual(result.liveVehicles.features, [])
    assert.deepEqual(result.closeupBays, [])
  }
})

test('压楼的露天站移到墙外，地库剖视必须完全落在宿主内且不能压水', () => {
  const garage = { ...station, placementType: 'underground_or_indoor' }
  const buildings = area({ id: 12 }, rectangle(16))
  const outside = buildStationModelPlacements({ stations: [station], buildings }).placements.get('existing')
  assert.equal(outside.indoor, false)
  assert.ok(outside.offsetM > 16)
  const landuse = area({ kind: 'park' }, rectangle(80))
  const input = { stations: [garage], buildings, landuse }
  assert.equal(buildStationModelPlacements(input).placements.get('existing').hasHost, true)
  const tiny = area({ id: 13 }, rectangle(0.8))
  assert.equal(buildStationModelPlacements({ ...input, buildings: tiny }).placements.size, 0)
  const blocked = buildStationModelPlacements({ ...input, water: area({}, rectangle(80)) })
  assert.equal(blocked.placements.size, 0)
  assert.deepEqual(blocked.indoorHits.features, [])
})

test('既有站先占位，旋转时复用结果与全量计算一致，互不覆盖', () => {
  const base = buildStationModelPlacements({ stations: [station] })
  const rotated = { ...proposal, headingRad: 0.3 }
  const incremental = buildStationModelPlacements({ stations: [rotated], base })
  const combined = buildStationModelPlacements({ stations: [rotated, station] })
  assert.equal(base.placements.size, 1)
  assert.deepEqual(combined.placements, incremental.placements)
  assert.equal(combined.placements.get('existing').offsetM, 0)
  assert.ok(combined.placements.get('p').offsetM >= 19)
})
