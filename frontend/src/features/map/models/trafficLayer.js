import {
  BoxGeometry, Camera, Color, CylinderGeometry, DirectionalLight, Float32BufferAttribute,
  HemisphereLight, InstancedMesh, Matrix4, MeshLambertMaterial, Scene, WebGLRenderer,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { modelToMercator, syncCamera } from './districtDetailLayer.js'
import { carPose, MAX_CARS } from './city3dTraffic.js'

const PAINT = [0xf8fafc, 0x307bc5, 0xb9c9dc, 0xe65a43, 0x2e4156, 0x35b4a3, 0xe8e2d7]

// 车身使用实例颜色，玻璃、灯组和轮胎合为一个共享网格。
function buildTrim() {
  const parts = []
  function add(geometry, color) {
    const part = geometry.index ? geometry.toNonIndexed() : geometry
    const tint = new Color(color)
    const colors = new Float32Array(part.attributes.position.count * 3)
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i)
    part.setAttribute('color', new Float32BufferAttribute(colors, 3))
    parts.push(part)
  }
  add(new RoundedBoxGeometry(2.75, 1.57, 0.8, 1, 0.32).translate(-0.14, 0, 1.08), 0x27394e)
  for (const side of [-1, 1]) {
    for (const axle of [-1.38, 1.38]) {
      add(new CylinderGeometry(0.33, 0.33, 0.2, 12).translate(axle, side * 0.86, 0.36), 0x172233)
    }
    add(new BoxGeometry(0.15, 0.43, 0.16).translate(2.12, side * 0.56, 0.72), 0xfff8ca)
    add(new BoxGeometry(0.15, 0.43, 0.16).translate(-2.12, side * 0.56, 0.72), 0xff3735)
  }
  return mergeGeometries(parts)
}

export function createTrafficLayer(onFailure) {
  const scene = new Scene()
  const camera = new Camera()
  const matrix = new Matrix4()
  const body = new InstancedMesh(new RoundedBoxGeometry(4.35, 1.83, 0.8, 1, 0.21).translate(0, 0, 0.71),
    new MeshLambertMaterial(), MAX_CARS)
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
