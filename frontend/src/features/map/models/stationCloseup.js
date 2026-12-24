import {
  BoxGeometry, BufferGeometry, CatmullRomCurve3, Color, CylinderGeometry, Float32BufferAttribute,
  InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Scene, Shape, ShapeGeometry, TubeGeometry, Vector3,
} from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

// 断面依次为离地高度、半宽、半长与纵向偏移。圆角矩形沿高度逐层收束。
function vehicleShell(profile, x, y, side, paint) {
  const count = 48
  const vertices = []
  const indices = []
  for (const [z, width, length, shift] of profile) {
    const start = vertices.length / 3
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * i / count
      const dx = Math.cos(angle)
      const dy = Math.sin(angle)
      vertices.push(
        x + width * Math.sign(dx) * Math.abs(dx) ** 0.38,
        y + shift * side + length * Math.sign(dy) * Math.abs(dy) ** 0.38,
        z,
      )
      if (start === 0) continue
      const a = start + i
      const b = start + (i + 1) % count
      indices.push(a - count, b - count, a, b - count, b, a)
    }
  }
  const top = vertices.length / 3 - count
  for (let i = 1; i < count - 1; i++) {
    indices.push(0, i + 1, i, top, top + i, top + i + 1)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3))
  if (paint) {
    const tint = new Color(paint)
    const colors = new Float32Array(vertices.length)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
  }
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

const kitParts = [
  'EV_Paint', 'EV_Glass', 'EV_Trim', 'EV_Alloy', 'EV_DRL', 'EV_Tail', 'EV_Plate',
  'DC_Case', 'DC_Frame', 'DC_Display', 'DC_Status', 'DC_Warning', 'DC_Stop', 'DC_Logo',
]

export function prepareStationKit(scene) {
  const parts = kitParts.map(name => scene.getObjectByName(name))
  if (parts.some(part => !part?.isMesh || !part.geometry.attributes.position?.count || !part.material.isMeshStandardMaterial)) {
    throw new Error('车桩模型部件或材质不完整')
  }
  // 标准 glTF 为 Y 向上，恢复成站坪局部 Z 向上，翻页时直接复用网格。
  scene.updateMatrixWorld()
  for (const part of parts) part.geometry.applyMatrix4(part.matrixWorld).rotateX(Math.PI / 2)
  return parts
}

function addStationInstances(scene, bays, kit) {
  const parked = bays.filter(bay => bay.bayState === 'charging' || bay.bayState === 'occupied')
  const matrix = new Matrix4()
  for (const { name, geometry, material } of kit) {
    const vehicle = name.startsWith('EV_')
    const targets = vehicle ? parked : bays
    if (!targets.length) continue
    const finish = name === 'DC_Status' ? new MeshBasicMaterial() : material.clone()
    const mesh = new InstancedMesh(geometry, finish, targets.length)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    targets.forEach(({ x, y, chargerY, side, bodyColor, beacon }, index) => {
      matrix.makeRotationZ(side === 1 ? 0 : Math.PI)
      matrix.setPosition(x, vehicle ? y : chargerY, vehicle ? 0.31 : 0.22)
      mesh.setMatrixAt(index, matrix)
      if (name === 'EV_Paint') mesh.setColorAt(index, new Color(bodyColor))
      if (name === 'DC_Status') mesh.setColorAt(index, new Color(beacon))
    })
    scene.add(mesh)
  }
}

function addBayMarkings(add, x, y, side, hasVehicle) {
  for (const sign of [-1, 1]) {
    const strip = new BoxGeometry(0.29, 0.225, 0.015)
    add('reflector', strip.translate(x + sign * 0.635, y + side * 2.02, 0.437))
  }
  if (!hasVehicle) {
    const bolt = new Shape()
    bolt.moveTo(0.29, 0.813)
    bolt.lineTo(-0.402, -0.097)
    bolt.lineTo(-0.059, -0.097)
    bolt.lineTo(-0.31, -0.87)
    bolt.lineTo(0.434, 0.1)
    bolt.lineTo(0.071, 0.1)
    bolt.closePath()
    add('marking', new ShapeGeometry(bolt).rotateZ(side === 1 ? 0 : Math.PI).translate(x, y, 0.321))
    for (const sign of [-1, 1]) {
      for (const direction of [-1, 1]) {
        const edgeX = x + sign * 0.715
        const edgeY = y + direction * 1.19
        add('marking', new BoxGeometry(0.06, 0.382, 0.01).translate(edgeX, edgeY, 0.32))
        add('marking', new BoxGeometry(0.31, 0.06, 0.01).translate(edgeX - sign * 0.18, edgeY + direction * 0.161, 0.32))
      }
    }
  }
}

function addChargerCable(add, x, chargerY, side, charging) {
  const at = (dx, dy, z) => new Vector3(x + dx * side, chargerY + dy * side, z)
  // 绕开防撞柱和车尾，末段水平插入后翼子板或桩侧枪座。
  const socket = charging ? at(0.975, -0.94, 1.035) : at(0.449, 0, 1.15)
  const grip = socket.clone()
  grip.x += 0.166 * side
  const path = new CatmullRomCurve3([
    at(0.42, 0.075, 1.543), at(0.591, 0.04, 1.435), at(0.61, -0.16, 0.745),
    ...(charging
      ? [at(0.807, -0.41, 0.466), at(1.131, -0.714, 0.55)]
      : [at(0.58, -0.35, 0.486), at(0.59, -0.267, 0.754)]),
    grip.clone().add(new Vector3(side * 0.03, -0.045 * side, -0.12)), grip,
  ])
  add('rubber', new TubeGeometry(path, 32, 0.026, 8, false))
  const plug = new CylinderGeometry(0.055, 0.062, 0.218, 12).rotateZ(Math.PI / 2)
  add('handle', plug.translate(socket.x + side * 0.096, socket.y, socket.z))
  const sleeve = new CylinderGeometry(0.051, 0.039, 0.157, 12).rotateX(Math.PI / 2 - side * 0.31)
  add('rubber', sleeve.translate(grip.x, grip.y - side * 0.018, grip.z - 0.065))
}

// 桩在正 Y 侧时车头朝负 Y，另一排的车、枪线与桩统一转半圈。
export function buildStationDetails(bays, kit = null) {
  const scene = new Scene()
  if (kit) addStationInstances(scene, bays, kit)
  const groups = new Map()
  function add(material, geometry) {
    if (!groups.has(material)) groups.set(material, [])
    groups.get(material).push(geometry)
  }

  for (const { x, y, side, chargerY, bayState, bodyColor = '#f1f5f9' } of bays) {
    const charging = bayState === 'charging'
    const hasVehicle = charging || bayState === 'occupied'
    if (kit) {
      addBayMarkings(add, x, y, side, hasVehicle)
      addChargerCable(add, x, chargerY, side, charging)
      continue
    }
    const at = (dx, dy, z) => new Vector3(x + dx, chargerY + dy * side, z)
    // 在充时接至后侧车身，其余状态将枪线收回桩侧，弧线最低点高于站坪。
    const end = charging ? at(0.97, -1.31, 0.94) : at(0.45, -0.08, 1.15)
    const path = new CatmullRomCurve3([
      at(0.35, 0.1, 1.52), at(0.62, 0.13, 1.25), at(0.65, -0.14, 0.52),
      charging ? at(1.12, -1.02, 0.57) : at(0.55, -0.33, 0.76), end,
    ])
    add('rubber', new TubeGeometry(path, 24, 0.036, 8, false))
    add('handle', new BoxGeometry(0.2, 0.1, 0.12).translate(end.x, end.y, end.z))
    if (!hasVehicle) continue

    for (const sign of [-1, 1]) {
      for (const axle of [-1.37, 1.37]) {
        const wheel = new CylinderGeometry(0.34, 0.34, 0.2, 20).rotateZ(Math.PI / 2)
        add('rubber', wheel.translate(x + sign * 0.9, y + axle, 0.65))
        const rim = new CylinderGeometry(0.21, 0.21, 0.03, 16).rotateZ(Math.PI / 2)
        add('alloy', rim.translate(x + sign * 1.01, y + axle, 0.65))
        const hub = new CylinderGeometry(0.17, 0.17, 0.02, 16).rotateZ(Math.PI / 2)
        add('rubber', hub.translate(x + sign * 1.026, y + axle, 0.65))
        for (let spoke = 0; spoke < 4; spoke++) {
          const bar = new BoxGeometry(0.02, 0.35, 0.04).rotateX(spoke * Math.PI / 4)
          add('alloy', bar.translate(x + sign * 1.036, y + axle, 0.65))
        }
      }
      add('alloy', new BoxGeometry(0.25, 0.16, 0.11).translate(x + sign * 0.86, y - side * 0.87, 1.16))
      add('rubber', new BoxGeometry(1.32, 0.08, 0.11).translate(x, y + sign * 2.14, 0.47))
      add('rubber', new BoxGeometry(0.47, 0.06, 0.17).translate(x, y + sign * 2.15, 0.69))
      add('alloy', new BoxGeometry(0.42, 0.02, 0.135).translate(x, y + sign * 2.18, 0.69))
    }
    add('paint', vehicleShell([
      [0.46, 0.81, 2.03, 0], [0.54, 0.92, 2.14, 0], [0.78, 0.94, 2.16, 0],
      [0.93, 0.93, 2.11, 0], [1.02, 0.89, 1.97, 0.04], [1.08, 0.83, 1.8, 0.08],
    ], x, y, side, bodyColor))
    add('glass', vehicleShell([
      [1.065, 0.82, 1.74, 0.09], [1.22, 0.8, 1.55, 0.11], [1.45, 0.74, 1.2, 0.14],
      [1.54, 0.68, 1.04, 0.16],
    ], x, y, side))
    add('paint', vehicleShell([
      [1.53, 0.695, 1.06, 0.16], [1.58, 0.645, 0.97, 0.16], [1.60, 0.55, 0.84, 0.16],
    ], x, y, side, bodyColor))
    add('glass', vehicleShell([
      [1.59, 0.54, 0.8, 0.16], [1.61, 0.52, 0.78, 0.16],
    ], x, y, side))
    for (const sign of [-1, 1]) {
      const pillar = new BoxGeometry(0.055, 0.11, 0.46).rotateY(-sign * 0.23)
      add('rubber', pillar.translate(x + sign * 0.78, y + side * 0.12, 1.28))
    }
  }

  const finishes = {
    marking: { color: 0xc4d6df, roughness: 0.92 },
    reflector: { color: 0xffbc32, roughness: 0.54 },
    rubber: { color: 0x172031, roughness: 0.92 },
    handle: { color: 0x19cbbb, roughness: 0.44 },
    alloy: { color: 0xc3cfdb, metalness: 0.45, roughness: 0.35 },
    paint: { vertexColors: true, metalness: 0.21, roughness: 0.28 },
    glass: { color: 0x244361, metalness: 0.37, roughness: 0.16 },
  }
  // 每种材质只提交一次绘制，分页上限仍由原站坪模型决定。
  for (const [name, parts] of groups) {
    const mesh = new Mesh(mergeGeometries(parts), new MeshStandardMaterial(finishes[name]))
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
    for (const part of parts) part.dispose()
  }
  return scene
}
