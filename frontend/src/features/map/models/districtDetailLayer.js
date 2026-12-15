import {
  Camera, DataTexture, DirectionalLight, EquirectangularReflectionMapping, HemisphereLight,
  Matrix4, Mesh, PCFSoftShadowMap, PlaneGeometry, ShadowMaterial, SRGBColorSpace, Vector3,
  Vector4, WebGLRenderer,
} from 'three'
import { buildStationDetails } from './stationCloseup.js'
import { buildTheaterDetails } from './theaterCloseup.js'

// 程序化天空和地平线只提供反射环境，不代表许昌真实天际线。
function skyTexture() {
  const width = 256
  const height = 128
  const pixels = new Uint8Array(width * height * 4)
  for (let x = 0; x < width; x++) {
    const horizon = 64 + Math.round(5 * Math.sin(Math.floor(x / 5) * 2.57))
    for (let y = 0; y < height; y++) {
      const t = Math.max(0, (y - 64) / 64)
      const sky = [236 - 153 * t, 244 - 112 * t, 250 - 55 * t, 255]
      const ground = [77 + y, 91 + y, 97 + y, 255]
      pixels.set(y >= horizon ? sky : ground, (y * width + x) * 4)
    }
  }
  const texture = new DataTexture(pixels, width, height)
  texture.mapping = EquirectangularReflectionMapping
  texture.colorSpace = SRGBColorSpace
  texture.needsUpdate = true
  return texture
}

export function modelToMercator(origin, scale) {
  const meters = scale * origin.meterInMercatorCoordinateUnits()
  // 局部 Y 向北，墨卡托 Y 向南。只在投影时换轴，避免 Three.js 反转模型正面。
  return new Matrix4().makeTranslation(origin.x, origin.y, 0)
    .scale(new Vector3(meters, -meters, meters))
}

function setupScene(scene, origin, heading, scale, heightFactor, radius, environment) {
  const transform = modelToMercator(origin, scale)
  for (const mesh of scene.children) {
    mesh.rotation.z = heading
    mesh.scale.z = heightFactor
  }
  scene.environment = environment
  scene.environmentRotation.x = Math.PI / 2
  const floor = new Mesh(new PlaneGeometry(radius * 2.5, radius * 2.5),
    new ShadowMaterial({ opacity: 0.25, depthWrite: false }))
  floor.position.z = radius > 30 ? 0.04 : 0.32
  floor.receiveShadow = true
  scene.add(floor)
  const sky = new HemisphereLight(0xe2f0ff, 0xffe7c9)
  sky.position.set(0, 0, 1)
  const sun = new DirectionalLight(0xfff4db)
  sun.castShadow = true
  const shadow = sun.shadow
  Object.assign(shadow.camera, {
    left: -radius, right: radius, top: radius, bottom: -radius, near: 0.1, far: radius * 6,
  })
  shadow.camera.updateProjectionMatrix()
  const resolution = radius > 30 ? 2048 : 1024
  shadow.mapSize.set(resolution, resolution)
  shadow.normalBias = radius / resolution
  shadow.bias = -0.00015
  shadow.autoUpdate = false
  scene.add(sky, sun)
  return { scene, transform, sky, sun, radius }
}

function disposeScene(model) {
  if (!model) return
  model.sun.shadow.dispose()
  for (const object of model.scene.children) {
    if (!object.isMesh) continue
    object.geometry.dispose()
    object.material.map?.dispose()
    object.material.dispose()
  }
}

// 反投影相机中心，避免材质着色器始终将站坪原点当成观察者。
export function syncCamera(camera, matrix, transform) {
  const projection = camera.projectionMatrix.fromArray(matrix).multiply(transform)
  const eye = new Vector4(0, 0, 1, 0).applyMatrix4(camera.projectionMatrixInverse.copy(projection).invert())
  if (Math.abs(eye.w) < 1e-12) return false
  camera.position.set(eye.x / eye.w, eye.y / eye.w, eye.z / eye.w)
  camera.updateMatrixWorld()
  projection.multiply(camera.matrixWorld)
  camera.projectionMatrixInverse.copy(projection).invert()
  return true
}

export function createDistrictLayer(onFailure) {
  const camera = new Camera()
  const environment = skyTexture()
  let renderer
  let theater
  let station
  let failed = false
  return {
    id: 'xudu-detail',
    type: 'custom',
    renderingMode: '3d',
    onAdd(map, gl) {
      renderer = new WebGLRenderer({ canvas: map.getCanvas(), context: gl })
      renderer.autoClear = false
      renderer.shadowMap.enabled = true
      renderer.shadowMap.type = PCFSoftShadowMap
    },
    setTheater(origin, district, heightFactor) {
      disposeScene(theater)
      theater = null
      if (!district) return
      const scene = buildTheaterDetails(district.theaterBlocks)
      theater = setupScene(scene, origin, district.headingRad, 1, heightFactor, 110, environment)
    },
    setStation(origin, placement, bays) {
      disposeScene(station)
      station = null
      if (!placement) return
      station = setupScene(buildStationDetails(bays), origin, placement.headingRad, placement.scale, 1, 18, environment)
    },
    setLighting(azimuth, dark) {
      const angle = azimuth * Math.PI / 180
      for (const model of [theater, station]) {
        if (!model) continue
        const { scene, sky, sun, radius } = model
        const depth = radius * 2
        sun.position.set(depth * Math.sin(angle), depth * Math.cos(angle), depth * 1.28)
        sun.intensity = dark ? 0.65 : 2.15
        sky.intensity = dark ? 0.62 : 1.25
        scene.environmentIntensity = dark ? 0.32 : 0.95
        sun.shadow.needsUpdate = true
      }
    },
    render(gl, frame) {
      if (failed || !renderer) return
      try {
        renderer.resetState()
        // 分栏或窗口缩放后，阴影绘制完成时也要恢复到地图当前的像素尺寸。
        renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
        for (const model of [theater, station]) {
          if (!model) continue
          if (!syncCamera(camera, frame.defaultProjectionData.mainMatrix, model.transform)) {
            throw new Error('无法确定近景相机位置')
          }
          renderer.render(model.scene, camera)
        }
      } catch (error) {
        failed = true
        // 地图完成当前帧后再移除图层。
        queueMicrotask(() => onFailure(error))
      }
    },
    onRemove() {
      disposeScene(theater)
      disposeScene(station)
      theater = station = null
      environment.dispose()
      renderer?.dispose()
      renderer = null
    },
  }
}
