import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Color, Matrix4, Mesh, MeshStandardMaterial, Scene, Vector3 } from 'three'
import { buildStationDetails, prepareStationKit } from '../../frontend/src/features/map/models/stationCloseup.js'
import { createDistrictLayer } from '../../frontend/src/features/map/models/districtDetailLayer.js'

function template() {
  const scene = new Scene()
  for (const name of [
    'EV_Paint', 'EV_Glass', 'EV_Trim', 'EV_Alloy', 'EV_DRL', 'EV_Tail', 'EV_Plate',
    'DC_Case', 'DC_Frame', 'DC_Display', 'DC_Status', 'DC_Warning', 'DC_Stop', 'DC_Logo',
  ]) {
    const mesh = new Mesh(new BoxGeometry(1, 2, 3), new MeshStandardMaterial())
    mesh.name = name
    scene.add(mesh)
  }
  return scene
}

const bay = { x: 0, side: 1, y: 5.25, chargerY: 8.07, bayState: 'charging', bodyColor: '#4287aa', beacon: '#3b82f6' }
const reverse = { ...bay, side: -1, y: -5.25, chargerY: -8.07 }

test('车桩模板缺件时拒绝接管地图，完整模板恢复站坪 Z 轴', () => {
  const incomplete = template()
  incomplete.getObjectByName('DC_Case').removeFromParent()
  assert.throws(() => prepareStationKit(incomplete), /不完整/)
  const [paint] = prepareStationKit(template())
  paint.geometry.computeBoundingBox()
  assert.deepEqual(paint.geometry.boundingBox.getSize(new Vector3()).toArray(), [1, 3, 2])
})

test('相向车位共用网格，充电口、枪头和车辆一起转向，桩灯按枪位着色', () => {
  const kit = prepareStationKit(template())
  const scene = buildStationDetails([bay, reverse, { ...bay, x: 3, bayState: 'idle', beacon: '#22c55e' }], kit)
  const paint = scene.getObjectByName('EV_Paint')
  const status = scene.getObjectByName('DC_Status')
  assert.equal(paint.count, 2)
  assert.equal(paint.geometry, kit[0].geometry)
  assert.equal(status.count, 3)
  const tint = new Color()
  status.getColorAt(2, tint)
  assert.equal(tint.getHex(), 0x22c55e)
  assert.equal(scene.getObjectByName('paint'), undefined)
  const matrix = new Matrix4()
  paint.getMatrixAt(1, matrix)
  const port = new Vector3(0.975, 1.88, 0.725).applyMatrix4(matrix)
  assert.ok(port.distanceTo(new Vector3(-0.975, -7.13, 1.035)) < 1e-5)
  const plug = buildStationDetails([reverse], kit).getObjectByName('handle').geometry
  plug.computeBoundingBox()
  assert.ok(plug.boundingBox.containsPoint(port))
  const cable = scene.getObjectByName('rubber').geometry
  cable.computeBoundingBox()
  assert.ok(cable.boundingBox.min.z > 0.31)
})

test('占位车不接枪，故障与空闲位不生成车，换页释放实例时保留共享几何', () => {
  const kit = prepareStationKit(template())
  const bays = ['occupied', 'fault', 'idle'].map((bayState, i) => ({ ...bay, x: i * 3, bayState }))
  const scene = buildStationDetails(bays, kit)
  assert.equal(scene.getObjectByName('EV_Paint').count, 1)
  const plug = scene.getObjectByName('handle').geometry
  plug.computeBoundingBox()
  assert.ok(plug.boundingBox.min.y > 7.9)
  const layer = createDistrictLayer(assert.fail)
  const origin = { x: 0.5, y: 0.5, meterInMercatorCoordinateUnits: () => 1e-7 }
  const placement = { headingRad: 0, scale: 1 }
  const geometry = kit[0].geometry
  let released = false
  geometry.addEventListener('dispose', () => { released = true })
  layer.setStation(origin, placement, bays, kit)
  layer.setLighting(155, true)
  layer.setStation(origin, placement, [bay], kit)
  layer.setLighting(155, false)
  layer.onRemove()
  assert.equal(released, false)
})
