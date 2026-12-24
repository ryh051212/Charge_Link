import {
  Camera, DataTexture, DirectionalLight, EquirectangularReflectionMapping, HemisphereLight,
  Matrix4, Mesh, PCFSoftShadowMap, PlaneGeometry, ShadowMaterial, SRGBColorSpace, Vector3,
  Scene, Vector4, WebGLRenderer,
} from 'three'
import { buildStreetInstances } from './streetInstances.js'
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
  // 校园 GLB 在原版对比时保留，避免其反向持有已移除的灯光、接影面和环境贴图。
  model.campusGroup?.removeFromParent()
  model.sun.shadow.dispose()
  for (const object of model.scene.children) {
    if (!object.isMesh) continue
    // 车桩实例共享的几何由加载器释放，翻页时只回收实例缓冲和本页材质。
    if (object.isInstancedMesh) object.dispose()
    else object.geometry.dispose()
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
  let campus
  let station
  let street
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
    setCampus(origin, group, heightFactor) {
      // GLB 由校园加载器持有，临时切回原版时只回收灯光与接影面。
      disposeScene(campus)
      campus = null
      if (!group) return
      campus = setupScene(new Scene(), origin, 0, 1, 1, 690, environment)
      campus.campusGroup = group
      campus.scene.add(group)
      campus.transform.scale(new Vector3(1, 1, heightFactor))
    },
    setStreet(origin, layout, kit) {
      disposeScene(street)
      street = null
      if (!layout || !kit) return
      street = setupScene(buildStreetInstances(layout, kit), origin, 0, 1, 1, 320, environment)
    },
    setStation(origin, placement, bays, kit) {
      disposeScene(station)
      station = null
      if (!placement) return
      station = setupScene(buildStationDetails(bays, kit), origin, placement.headingRad, placement.scale, 1, 18, environment)
    },
    setLighting(azimuth, dark) {
      const angle = azimuth * Math.PI / 180
      for (const model of [theater, campus, street, station]) {
        if (!model) continue
        const { scene, sky, sun, radius } = model
        const depth = radius * 2
        sun.position.set(depth * Math.sin(angle), depth * Math.cos(angle), depth * 1.28)
        sun.intensity = dark ? 0.65 : 2.15
        sky.intensity = dark ? 0.62 : 1.25
        scene.environmentIntensity = dark ? 0.32 : 0.95
        if (model === street) {
          for (const mesh of scene.children) {
            if (mesh.name === 'Light') mesh.material.emissiveIntensity = dark ? 2.4 : 0
            if (mesh.name === 'Pool') mesh.visible = dark
          }
        }
        if (model === station) {
          for (const mesh of scene.children) {
            if (['EV_DRL', 'EV_Tail', 'DC_Logo', 'DC_Display'].includes(mesh.name)) {
              mesh.material.emissive.copy(mesh.material.color)
              mesh.material.emissiveIntensity = dark ? 1.05 : 0.24
            }
          }
        }
        if (model === campus) {
          scene.traverse(object => {
            if (object.material?.name === '天光玻璃') {
              object.material.emissive.setHex(dark ? 0xffbf76 : 0)
              object.material.emissiveIntensity = 0.68
            }
          })
        }
        sun.shadow.needsUpdate = true
      }
    },
    render(gl, frame) {
      if (failed || !renderer) return
      try {
        renderer.resetState()
        // 分栏或窗口缩放后，阴影绘制完成时也要恢复到地图当前的像素尺寸。
        renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
        for (const model of [theater, campus, street, station]) {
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
      disposeScene(campus)
      disposeScene(station)
      disposeScene(street)
      theater = campus = station = street = null
      environment.dispose()
      renderer?.dispose()
      renderer = null
    },
  }
}
