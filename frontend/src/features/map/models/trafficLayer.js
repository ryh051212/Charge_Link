import {
  BoxGeometry, Camera, Color, CylinderGeometry, DirectionalLight, Float32BufferAttribute,
  HemisphereLight, InstancedMesh, Matrix4, MeshLambertMaterial, Scene, Vector3, WebGLRenderer,
} from 'three'
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { modelToMercator, syncCamera } from './districtDetailLayer.js'
import { carPose, MAX_CARS } from './city3dTraffic.js'

const PAINT = [0xf8fafc, 0x307bc5, 0xb9c9dc, 0xe65a43, 0x2e4156, 0x35b4a3, 0xe8e2d7]

// 车头沿局部 +X。按纵距、半宽、高度给出左右成对的控制点，构造低面数车壳。
function hull(points) {
  return new ConvexGeometry(points.flatMap(([x, width, z]) => [
    new Vector3(x, width, z), new Vector3(x, -width, z),
  ]))
}

// 车身使用实例颜色，玻璃、灯组和轮胎合为一个共享网格。
function buildTrim() {
  const parts = []
  function add(geometry, color) {
    const part = geometry.index ? geometry.toNonIndexed() : geometry
    part.deleteAttribute('uv')
    const tint = new Color(color)
    const colors = new Float32Array(part.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    part.setAttribute('color', new Float32BufferAttribute(colors, 3))
    parts.push(part)
  }
  add(hull([
    [-1.88, 0.73, 0.88], [-0.82, 0.65, 1.42], [-0.46, 0.66, 1.48],
    [0.31, 0.66, 1.46], [1.29, 0.78, 0.85], [0, 0.86, 0.89],
  ]), 0x283d57)
  add(new BoxGeometry(0.09, 1.51, 0.068).translate(-2.15, 0, 0.734), 0xff3548)
  add(new BoxGeometry(0.09, 1.22, 0.14).translate(2.12, 0, 0.31), 0x141f2a)
  add(new BoxGeometry(3.924, 1.72, 0.012).translate(0, 0, 0.014), 0x242c35)
  for (const side of [-1, 1]) {
    for (const axle of [-1.38, 1.38]) {
      add(new CylinderGeometry(0.34, 0.34, 0.2, 16).translate(axle, side * 0.86, 0.35), 0x151d28)
      add(new CylinderGeometry(0.212, 0.212, 0.03, 12).translate(axle, side * 0.97, 0.35), 0x99abbd)
      add(new CylinderGeometry(0.11, 0.11, 0.02, 8).translate(axle, side * 0.99, 0.35), 0x344456)
    }
    add(new BoxGeometry(0.09, 0.43, 0.075).translate(2.152, side * 0.56, 0.649), 0xfafaff)
    add(new BoxGeometry(0.114, 0.05, 0.559).rotateX(side * 0.35).translate(-0.12, side * 0.77, 1.174), 0x151d28)
    add(new BoxGeometry(0.14, 0.23, 0.109).translate(0.858, side * 0.91, 0.984), 0x243340)
    add(new BoxGeometry(0.055, 0.44, 0.142).translate(side * 2.173, 0, 0.487), 0x78cf9b)
  }
  return mergeGeometries(parts)
}

export function createTrafficLayer(onFailure) {
  const scene = new Scene()
  const camera = new Camera()
  const matrix = new Matrix4()
  const shell = hull([
    [-2.16, 0.71, 0.3], [-2.16, 0.74, 0.82], [-1.91, 0.91, 0.24], [-1.65, 0.92, 0.88],
    [-1.28, 0.81, 0.962], [1.1, 0.82, 0.912], [1.92, 0.91, 0.699],
    [1.94, 0.91, 0.217], [2.156, 0.734, 0.279], [2.156, 0.745, 0.677],
  ])
  const body = new InstancedMesh(shell, new MeshLambertMaterial(), MAX_CARS)
  const trim = new InstancedMesh(buildTrim(), new MeshLambertMaterial({ vertexColors: true }), MAX_CARS)
  body.frustumCulled = trim.frustumCulled = false
  const sun = new DirectionalLight(0xfff6e6, 1.9)
  sun.position.set(1, -1, 2)
  const sky = new HemisphereLight(0xe6f3ff, 0xffead3, 1.8)
  sky.position.set(0, 0, 1)
  scene.add(body, trim, sky, sun)
  let mapView
  let renderer
  let transform
  let cars = []
  let elapsed = 0
  let lastFrame = null
  let running = false
  let failed = false

  return {
    id: 'city-traffic',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      mapView = map
      renderer = new WebGLRenderer({ canvas: map.getCanvas(), context: gl })
      renderer.autoClear = false
    },
    update(origin, vehicles, animate, dark) {
      transform = modelToMercator(origin, 1)
      cars = vehicles
      body.count = trim.count = cars.length
      sun.intensity = dark ? 0.9 : 1.9
      sky.intensity = dark ? 1.15 : 1.8
      running = animate
      lastFrame = null
      cars.forEach((car, i) => body.setColorAt(i, new Color(PAINT[car.paint % PAINT.length])))
      if (body.instanceColor) body.instanceColor.needsUpdate = true
    },
    render(gl, frame) {
      if (failed || !renderer || !cars.length) return
      try {
        const now = performance.now()
        if (running && lastFrame !== null) elapsed += Math.min(0.1, (now - lastFrame) / 1000)
        lastFrame = now
        for (let i = 0; i < cars.length; i++) {
          const { x, y, angle } = carPose(cars[i], elapsed)
          matrix.makeRotationZ(angle).setPosition(x, y, 0)
          body.setMatrixAt(i, matrix)
          trim.setMatrixAt(i, matrix)
        }
        body.instanceMatrix.needsUpdate = trim.instanceMatrix.needsUpdate = true
        renderer.resetState()
        renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
        if (syncCamera(camera, frame.defaultProjectionData.mainMatrix, transform)) renderer.render(scene, camera)
        if (running) mapView.triggerRepaint()
      } catch (error) {
        failed = true
        queueMicrotask(() => onFailure(error))
      }
    },
    onRemove() {
      for (const mesh of [body, trim]) {
        mesh.dispose()
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
      renderer?.dispose()
      renderer = null
      mapView = null
    },
  }
}
