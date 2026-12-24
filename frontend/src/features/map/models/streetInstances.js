import {
  CircleGeometry, Float32BufferAttribute, InstancedMesh, Matrix4, MeshBasicMaterial,
  MeshLambertMaterial, Scene, Vector3,
} from 'three'

// 模板只在进入街景时解析一次，平移和切换日夜时不重复烘焙坐标。
export function prepareStreetKit(scene) {
  const names = ['Tree_0', 'Tree_1', 'Tree_2', 'Tree_3', 'Planter', 'Lamp', 'Light']
  const parts = new Map()
  scene.updateMatrixWorld()
  for (const name of names) {
    const mesh = scene.getObjectByName(name)
    if (!mesh?.isMesh || !mesh.geometry.attributes.color) throw new Error(`街景模板缺少带顶点色的 ${name}`)
    mesh.geometry.applyMatrix4(mesh.matrixWorld).rotateX(Math.PI / 2)
    parts.set(name, mesh.geometry)
  }
  // 顶点透明度从中心向外衰减，只在夜景模拟路灯照亮的地面。
  const pool = new CircleGeometry(5.4, 24)
  const colors = new Float32Array(pool.attributes.position.count * 4)
  colors[3] = 0.36
  for (let i = 0; i < colors.length; i += 4) colors.set([1, 0.71, 0.32], i)
  pool.setAttribute('color', new Float32BufferAttribute(colors, 4))
  parts.set('Pool', pool)
  return { parts, dispose: () => pool.dispose() }
}

export function buildStreetInstances({ center, trees }, { parts }) {
  const scene = new Scene()
  const lngM = 111200 * Math.cos(center[1] * Math.PI / 180)
  const matrices = new Map(Array.from(parts.keys(), key => [key, []]))
  const lamps = []
  for (const [lng, lat, towardRoad] of trees) {
    const x = (lng - center[0]) * lngM
    const y = (lat - center[1]) * 111200
    // 固定地理种子，使树形、角度和灯位不随视口内的排序改变。
    const seed = (Math.imul(Math.round(lng * 1e6), 73856093) ^ Math.imul(Math.round(lat * 1e6), 19349663)) >>> 0
    const size = 0.89 + (seed % 21) / 100
    const tree = new Matrix4().makeRotationZ(seed % 360 * Math.PI / 180)
    tree.scale(new Vector3(size, size, size)).setPosition(x, y, 0)
    matrices.get('Tree_' + seed % 4).push(tree)
    if (towardRoad === undefined) continue
    const bed = new Matrix4().makeRotationZ(towardRoad)
    bed.scale(new Vector3(1, 1.78, 1)).setPosition(x, y, 0)
    matrices.get('Planter').push(bed)
    if (seed % 3 !== 0) continue
    const dx = Math.cos(towardRoad)
    const dy = Math.sin(towardRoad)
    const px = x + 2.2 * dx
    const py = y + 2.2 * dy
    if (lamps.some(([a, b]) => Math.hypot(px - a, py - b) < 18)) continue
    lamps.push([px, py])
    const post = new Matrix4().makeRotationZ(towardRoad).setPosition(px, py, 0)
    matrices.get('Lamp').push(post)
    matrices.get('Light').push(post)
    matrices.get('Pool').push(new Matrix4().makeTranslation(px + 3.2 * dx, py + 3.2 * dy, 0.055))
  }

  for (const [name, transforms] of matrices) {
    if (!transforms.length) continue
    const material = name === 'Pool'
      ? new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false })
      : new MeshLambertMaterial({ vertexColors: true })
    if (name === 'Light') material.emissive.setHex(0xffcf86)
    const mesh = new InstancedMesh(parts.get(name), material, transforms.length)
    mesh.name = name
    mesh.castShadow = name !== 'Pool'
    mesh.receiveShadow = name !== 'Pool'
    transforms.forEach((transform, i) => mesh.setMatrixAt(i, transform))
    scene.add(mesh)
  }
  return scene
}
