import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { buildXuduDistrict, THEATER_KEY } from '../../frontend/src/features/map/models/xuduDistrict.js'
import { Camera, Matrix4, PerspectiveCamera, Vector3 } from 'three'
import { buildStationDetails } from '../../frontend/src/features/map/models/stationCloseup.js'
import { buildTheaterDetails } from '../../frontend/src/features/map/models/theaterCloseup.js'
import { createDistrictLayer, modelToMercator, syncCamera } from '../../frontend/src/features/map/models/districtDetailLayer.js'
import { buildStationModelPlacements } from '../../frontend/src/features/map/models/city3dPlacement.js'
import { buildLiveChargingStations3D, deduplicateNearbyStationsFor3D } from '../../frontend/src/features/map/models/city3dStations.js'
import { pointInPolygonRings } from '../../frontend/src/features/map/models/hexGrid.js'
import { extractServiceStationDetail } from '../../frontend/src/features/service/models/serviceMap.js'

function rectangle(x, width, depth, properties) {
  const ring = [[-1, 1], [1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => [
    113.84 + (x + i * width / 2) / 92200, 34.03 + j * depth / 222400,
  ])
  return { type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [ring] } }
}

const landmarks = { features: [rectangle(0, 130, 88, { key: THEATER_KEY, role: 'plinth', height: 10 })] }
const buildings = { features: [
  rectangle(150, 40, 20, { id: 1, f: 5, h: 15 }),
  rectangle(650, 40, 20, { id: 2, f: 5, h: 15 }),
] }
const district = buildXuduDistrict({ landmarks, buildings })

test('剧院主体按 152 × 90 × 24 米建模，缺地标回退原图', () => {
  const [a, b, c] = district.footprint.geometry.coordinates[0]
  assert.equal(Math.round(district.distance(a, b)), 152)
  assert.equal(Math.round(district.distance(b, c)), 90)
  assert.equal(Math.max(...district.theater.features.map(f => f.properties.height)), 24)
  for (const f of district.theater.features) {
    const ring = f.geometry.coordinates[0]
    assert.deepEqual(ring[0], ring.at(-1))
    assert.ok(ring.flat().every(Number.isFinite))
    assert.ok(f.properties.height > f.properties.base)
  }
  assert.equal(buildXuduDistrict({ landmarks: { features: [] }, buildings }), null)
})

test('落入剧院的室外站退让，明确的室内站仍剖视，搜索无解不强放实体', () => {
  const station = { id: 'out', coordinates: [...district.center], gunCount: 4, placementType: 'outdoor_canopy' }
  const indoor = { ...station, id: 'in', placementType: 'underground_or_indoor' }
  const input = { landmarks, buildings, district, stations: [station, indoor] }
  const { placements, indoorHits } = buildStationModelPlacements(input)
  assert.equal(placements.get('out').indoor, false)
  assert.ok(placements.get('out').offsetM > 45)
  assert.equal(placements.get('in').landmarkKey, THEATER_KEY)
  assert.deepEqual(indoorHits.features.map(f => f.properties.stationId), ['in'])
  assert.deepEqual(station.coordinates, district.center)
  const blocked = buildStationModelPlacements({ ...input, water: { features: [rectangle(0, 300, 300, {})] } })
  assert.equal(blocked.placements.has('out'), false)
  // 只剩原始地标时也须遵守室外类型，不能把压楼的站点转成地库。
  const original = buildStationModelPlacements({ ...input, district: null })
  assert.equal(original.placements.get('out').indoor, false)
  assert.ok(original.placements.get('out').offsetM > 44)
  assert.equal(original.placements.get('in').indoor, true)
  assert.deepEqual(original.indoorHits.features.map(f => f.properties.stationId), ['in'])
})

test('样板枪位继承枪号，未启用全区细节时保留原模型', () => {
  const station = { id: 's', coordinates: [113.84, 34.031], dcGuns: 4, publicAccess: true }
  const placements = new Map([['s', { inDistrict: true, center: station.coordinates, offsetM: 6 }]])
  const input = { physicalStations: [station], placements }
  const result = buildLiveChargingStations3D(input)
  const terminals = result.stationStructures.features.filter(f => f.properties.part === 'terminal')
  assert.equal(terminals.length, 4)
  assert.ok(terminals.every(f => result.details.some(d => d.itemId === f.properties.itemId)))
  assert.equal(result.stationPoints.features[0].properties.offsetM, 6)
  assert.equal(buildLiveChargingStations3D({ ...input, detailBounds: [] }).stationStructures.features.length, 0)
  const ordinary = buildLiveChargingStations3D({ physicalStations: [station] })
  assert.equal(ordinary.stationStructures.features.some(f => f.properties.part === 'terminal'), false)
})

test('魏都归档联检，两座剧院室外站的完整站坪均避开剧院，新旧轮廓不参与室内命中', t => {
  const files = ['city3dBuildings', 'city3dLandmarks', 'city3dRoads', 'city3dWater', 'stationsDedup'].map(key => resolveAssetFile(key))
  if (!files.every(file => file && existsSync(file))) return t.skip('本机没有魏都区归档资产')
  const [buildings, landmarks, roads, water, dataset] = files.map(file => JSON.parse(readFileSync(file, 'utf8')))
  const district = buildXuduDistrict({ landmarks, buildings })
  const stations = deduplicateNearbyStationsFor3D(dataset.features.map(f => extractServiceStationDetail(f)))
    .filter(s => s.name.includes('许都大剧院') && s.placementType === 'outdoor_canopy')
  assert.equal(stations.length, 2)
  const { placements, indoorHits } = buildStationModelPlacements({ stations, buildings, landmarks, roads, water, district })
  assert.equal(indoorHits.features.length, 0)
  const result = buildLiveChargingStations3D({ physicalStations: stations, placements })
  const pads = result.stationStructures.features.filter(f => f.properties.part === 'pad')
  assert.equal(pads.length, 2)
  const obstacles = [district.footprint, ...landmarks.features.filter(f => f.properties.key === THEATER_KEY)]
  for (const pad of pads) {
    for (const corner of pad.geometry.coordinates[0]) {
      assert.ok(obstacles.every(f => !pointInPolygonRings(corner, f.geometry.coordinates)))
    }
  }
  assert.ok([...placements.values()].some(p => p.offsetM > 0))
})

test('仅选中站传递当页枪位，翻页与时段状态沿用地图编号', () => {
  const station = { id: 's', coordinates: [113.84, 34.031], dcGuns: 18, publicAccess: true }
  const placements = new Map([['s', { inDistrict: true, center: station.coordinates }]])
  const input = { physicalStations: [station], placements }
  assert.deepEqual(buildLiveChargingStations3D(input).closeupBays, [])
  const focusedDetail = { stationId: 's', page: 1 }
  const result = buildLiveChargingStations3D({ ...input, focusedDetail, activeHour: 17 })
  assert.deepEqual(result.closeupBays.map(b => b.itemId), ['bay-17', 'bay-18'])
  for (const bay of result.closeupBays) {
    assert.equal(bay.bayState, result.details.find(d => d.itemId === bay.itemId).bayState)
    assert.equal(bay.chargerY, bay.y + 2.82 * bay.side)
  }
  placements.get('s').inDistrict = false
  assert.deepEqual(buildLiveChargingStations3D({ ...input, focusedDetail }).closeupBays, [])
})

test('充电时枪头接车，空闲时收回，双排线缆保持在站坪上方', () => {
  const bay = { x: 0, y: 5.25, side: 1, chargerY: 8.07 }
  const empty = buildStationDetails([{ ...bay, bayState: 'idle' }])
  assert.equal(empty.getObjectByName('glass'), undefined)
  const stored = empty.getObjectByName('handle').geometry
  stored.computeBoundingBox()
  assert.ok(stored.boundingBox.min.y > 7.9)
  const bays = [
    { ...bay, bayState: 'charging' },
    { ...bay, y: -5.25, side: -1, chargerY: -8.07, bayState: 'charging' },
  ]
  const scene = buildStationDetails(bays)
  assert.equal(scene.children.filter(child => child.isMesh).length, 5)
  const body = scene.getObjectByName('paint').geometry
  body.computeBoundingBox()
  assert.ok(body.boundingBox.max.x < 1 && body.boundingBox.min.x > -1)
  assert.ok(body.attributes.position.count > 100)
  assert.ok(body.attributes.normal.array.every(Number.isFinite))
  const handle = scene.getObjectByName('handle').geometry
  handle.computeBoundingBox()
  assert.ok(handle.boundingBox.max.y < 7 && handle.boundingBox.min.y > -7)
  const cable = scene.getObjectByName('rubber').geometry
  cable.computeBoundingBox()
  assert.ok(cable.boundingBox.min.z >= 0.30)
  assert.ok(cable.boundingBox.max.x < 1.38)
  const layer = createDistrictLayer()
  const origin = { x: 0.5, y: 0.5, meterInMercatorCoordinateUnits: () => 1e-8 }
  const placement = { headingRad: 0.45, scale: 0.6 }
  layer.setStation(origin, placement, bays)
  layer.setTheater(origin, district, 1)
  layer.setLighting(0, false)
  layer.setStation(null, null)
  layer.setTheater(null, null)
  layer.onRemove()
})

test('材质版保留剧院外包络，石材贴图与玻璃分组且接收阴影', () => {
  const scene = buildTheaterDetails(district.theaterBlocks)
  assert.equal(scene.children.length, 5)
  assert.ok(scene.getObjectByName('stone').material.map.isDataTexture)
  assert.ok(scene.getObjectByName('glass').material.roughness < 0.2)
  const extent = new Vector3()
  for (const mesh of scene.children) {
    mesh.geometry.computeBoundingBox()
    extent.max(mesh.geometry.boundingBox.max)
    assert.ok(mesh.castShadow && mesh.receiveShadow)
    assert.ok(mesh.geometry.attributes.normal.array.every(Number.isFinite))
  }
  assert.deepEqual(extent.toArray().map(Math.round), [76, 45, 24])
})

test('剧院与缩放站坪按东、北、上投影，俯视时屋顶仍为正面', () => {
  const origin = { x: 0.8, y: 0.4, meterInMercatorCoordinateUnits: () => 3e-8 }
  const view = new PerspectiveCamera(45, 1, 0.1, 500)
  view.position.z = 120
  view.updateMatrixWorld()
  const mapProjection = view.projectionMatrix.clone().multiply(view.matrixWorldInverse)
  const units = 1 / origin.meterInMercatorCoordinateUnits()
  // 模拟 MapLibre 从墨卡托坐标转到屏幕时的 Y 轴翻转。
  mapProjection.multiply(new Matrix4().makeScale(units, -units, units))
  mapProjection.multiply(new Matrix4().makeTranslation(-origin.x, -origin.y, 0))
  for (const scale of [1, 0.6]) {
    const transform = modelToMercator(origin, scale)
    const camera = new Camera()
    assert.ok(syncCamera(camera, mapProjection.elements, transform))
    const center = new Vector3(0, 0, 1).project(camera)
    const east = new Vector3(2, 0, 1).project(camera).sub(center)
    const north = new Vector3(0, 2, 1).project(camera).sub(center)
    assert.ok(east.x > 0 && north.y > 0)
    assert.ok(east.cross(north).z > 0)
    assert.ok(Math.abs(camera.position.z * scale - 120) < 1e-6)
  }
})

test('反射相机复原眼点且保持地物像素投影不变', () => {
  const view = new PerspectiveCamera(48, 1.5, 0.1, 3000)
  const camera = new Camera()
  const transform = new Matrix4().makeTranslation(16, 37, 0)
  for (const x of [-65, 90]) {
    view.position.set(x, 80, 72)
    view.lookAt(16, 37, 0)
    view.updateMatrixWorld()
    const matrix = view.projectionMatrix.clone().multiply(view.matrixWorldInverse)
    assert.ok(syncCamera(camera, matrix.elements, transform))
    const worldEye = camera.position.clone().applyMatrix4(transform)
    assert.ok(worldEye.distanceTo(view.position) < 1e-7)
    const point = new Vector3(10, -24, 6)
    const expected = point.clone().applyMatrix4(transform).project(view)
    assert.ok(point.project(camera).distanceTo(expected) < 1e-7)
  }
})
