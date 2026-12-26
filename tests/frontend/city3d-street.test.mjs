import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Float32BufferAttribute, Mesh, Scene } from 'three'
import { indexCityGeometry } from '../../frontend/src/features/map/models/city3dPlacement.js'
import { buildCityDetails, streetLayout } from '../../frontend/src/features/map/models/city3dDetails.js'
import { buildRoadMarkings } from '../../frontend/src/features/map/models/roadMarkings.js'
import { buildStreetInstances, prepareStreetKit } from '../../frontend/src/features/map/models/streetInstances.js'

const center = [113.83, 34.035]
const bounds = [113.829, 34.034, 113.831, 34.036]
const lngM = 111200 * Math.cos(center[1] * Math.PI / 180)
const point = (x, y) => [center[0] + x / lngM, center[1] + y / 111200]
const road = (a, b) => ({ properties: { cls: 'secondary' }, geometry: { type: 'LineString', coordinates: [a, b] } })
function area(properties, half) {
  const ring = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]]
  return { properties, geometry: { type: 'Polygon', coordinates: [ring.map(([x, y]) => point(x, y))] } }
}

test('平行车道只在分隔处放一对黄线，支路与远景不画标线', () => {
  const roads = { features: [road(point(-82, -6), point(82, -6)), road(point(82, 6), point(-82, 6))] }
  const { roadSegments } = indexCityGeometry({ roads })
  const marks = buildRoadMarkings(roadSegments, center, bounds, 18)
  const median = marks.features.find(f => f.properties.kind === 'median').geometry.coordinates
  assert.equal(median.length, 2)
  for (const line of median) {
    for (const [, y] of line) assert.ok(Math.abs(Math.abs(y - center[1]) * 111200 - 0.19) < 1e-5)
  }
  assert.deepEqual(buildRoadMarkings(roadSegments, center, bounds, 16.99).features, [])
  const local = roadSegments.map(segment => ({ ...segment, cls: 'residential' }))
  assert.deepEqual(buildRoadMarkings(local, center, bounds, 19).features, [])
})

test('主路路口留白，斑马线位于外侧且端点有限', () => {
  const roads = { features: [road(center, point(85, 0)), road(point(0, -80), point(0, 80))] }
  const { roadSegments } = indexCityGeometry({ roads })
  const marks = buildRoadMarkings(roadSegments, center, bounds, 18)
  const zebra = marks.features.find(f => f.properties.kind === 'crossing').geometry.coordinates
  assert.ok(zebra.length > 8 && zebra.flat(2).every(Number.isFinite))
  const median = marks.features.find(f => f.properties.kind === 'median').geometry.coordinates
  assert.ok(median.every(([a, b]) => (a[1] - center[1]) * (b[1] - center[1]) >= 0))
  assert.ok(zebra.every(([a, b]) => (a[0] - center[0]) * lngM > 8.5 && b[0] > a[0]))
})

test('公园内生成错落树木并避开站坪，不将区域背景当作公园', () => {
  const index = indexCityGeometry({ landuse: { features: [area({ kind: 'park' }, 80), area({ kind: 'green' }, 30000)] } })
  assert.equal(index.gardens.length, 1)
  const placements = new Map([['test', { center }]])
  const layout = streetLayout(index, placements, center, bounds, 18)
  assert.ok(layout.trees.length > 10 && layout.trees.length <= 240)
  for (const [x, y, angle] of layout.trees) {
    assert.equal(angle, undefined)
    assert.ok(Math.hypot((x - center[0]) * lngM, (y - center[1]) * 111200) >= 19)
  }
  assert.equal(streetLayout(index, placements, center, bounds, 15), null)
})

test('近景保留窗格与原楼高，灯光和窗框不改变归档轮廓', () => {
  const buildings = { features: [area({ id: 0, h: 15, f: 5, fz: 'residential' }, 12)] }
  const original = structuredClone(buildings)
  const { buildingIndex } = indexCityGeometry({ buildings })
  const { features } = buildCityDetails(buildingIndex, center, bounds, 18)
  const parts = new Set(features.map(f => f.properties.part))
  for (const kind of ['lit', 'window', 'pier', 'plinth', 'frame', 'sill', 'roofRoom']) assert.ok(parts.has(kind))
  assert.ok(features.every(f => f.properties.base >= 0 && f.properties.height > f.properties.base))
  assert.deepEqual(original, buildings)
})

test('街景模板缺件时拒绝替换，林地不附带树池或路灯，清理时释放光斑', () => {
  const scene = new Scene()
  assert.throws(() => prepareStreetKit(scene), /缺少/)
  for (const name of ['Tree_0', 'Tree_1', 'Tree_2', 'Tree_3', 'Planter', 'Lamp', 'Light']) {
    const geometry = new BoxGeometry()
    geometry.setAttribute('color', new Float32BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3))
    const part = new Mesh(geometry)
    part.name = name
    scene.add(part)
  }
  const kit = prepareStreetKit(scene)
  const rendered = buildStreetInstances({ center, trees: [center, [...point(25, 15), 0]] }, kit)
  assert.equal(rendered.getObjectByName('Planter').count, 1)
  assert.equal(rendered.children.filter(mesh => mesh.name.startsWith('Tree_')).reduce((n, mesh) => n + mesh.count, 0), 2)
  let disposed = false
  kit.parts.get('Pool').addEventListener('dispose', () => { disposed = true })
  kit.dispose()
  assert.ok(disposed)
})
