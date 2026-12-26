import { ref, shallowRef, watch } from 'vue'
import { MercatorCoordinate } from 'maplibre-gl'
import { syncCity3DVehicleCloseupFilter } from '../models/city3dSharedLayers.js'
import { XCU_CENTER } from '../models/xcuCampus.js'
import { buildRoadMarkings } from '../models/roadMarkings.js'
import { fallbackTrees, streetLayout } from '../models/city3dDetails.js'

// 两类展示模板分别按可见性加载，离开时取消请求并释放共享几何。
function useModelKit(model, filename, loadParser) {
  const kit = shallowRef(null)
  watch(() => Boolean(model.value), async (visible, _, onCleanup) => {
    if (!visible) return
    const controller = new AbortController()
    const { signal } = controller
    let template
    function disposeTemplate() {
      template.traverse(object => {
        if (!object.isMesh) return
        object.geometry.dispose()
        object.material.dispose()
      })
    }
    onCleanup(() => {
      controller.abort()
      kit.value?.dispose?.()
      kit.value = null
      if (template) disposeTemplate()
    })
    try {
      const [response, { GLTFLoader }, prepare] = await Promise.all([
        fetch('/api/city3d/weidu/' + filename, { signal }),
        import('three/addons/loaders/GLTFLoader.js'),
        loadParser(),
      ])
      if (!response.ok) throw new Error(`模型请求失败 HTTP ${response.status}`)
      const data = await response.arrayBuffer()
      if (signal.aborted) return
      template = (await new GLTFLoader().parseAsync(data, '')).scene
      if (signal.aborted) {
        disposeTemplate()
        return
      }
      kit.value = prepare(template)
    } catch (error) {
      if (signal.aborted) return
      console.warn(filename + ' 不可用，保留基础模型。', error)
    }
  }, { immediate: true })
  return kit
}

/**
 * 复用 Three.js 近景图层（街景、车桩、许都大剧院和可选校园模型），
 * 供全区 3D 沙盘（Weidu3DCityCanvas）与局部 3D 踏勘（SiteLocal3DModal）共享同一套挂载、灯光同步与失败回退逻辑。
 */
export function useCity3dCloseupLayer({
  getMap,
  isReady,
  theaterModel,
  campusModel = () => null,
  stationModel,
  heightScale,
  sunAzimuth,
  darkMode,
  onTheaterRenderedChange,
  warningPrefix = '近景',
}) {
  const theaterRendered = ref(false)
  const campusRendered = ref(false)
  let districtLayer = null
  const streetModel = shallowRef(null)
  const streetKit = useModelKit(streetModel, 'streets.glb',
    async () => (await import('../models/streetInstances.js')).prepareStreetKit)
  const stationKit = useModelKit(stationModel, 'ev-kit.glb',
    async () => (await import('../models/stationCloseup.js')).prepareStationKit)

  function syncStreet(geometry, placements, center, bounds, zoom, layers) {
    const map = getMap()
    if (!map || !isReady.value) return
    const showTrees = layers?.landuse !== false && geometry?.water?.features?.length
    const layout = showTrees ? streetLayout(geometry.index, placements, center, bounds, zoom) : null
    streetModel.value = layout
    map.getSource('street_trees')?.setData(fallbackTrees(layout))

    const marks = geometry && layers?.roads !== false
      ? buildRoadMarkings(geometry.index.roadSegments, center, bounds, zoom)
      : { type: 'FeatureCollection', features: [] }
    map.getSource('road_marks')?.setData(marks)
    // 仅在标线数据有效时替换地图中线，其余区域和低缩放沿用原图。
    if (map.getLayer('road-centerlines')) {
      map.setLayerZoomRange('road-centerlines', 15.5, marks.features.length ? 17 : 24)
    }
  }

  function removeDistrictLayer() {
    const map = getMap()
    if (districtLayer && map?.getLayer?.(districtLayer.id)) {
      map.removeLayer(districtLayer.id)
    }
    districtLayer = null
    theaterRendered.value = false
    campusRendered.value = false
    if (isReady.value && map) {
      if (map.getLayer('street-trees')) map.setFilter('street-trees', null)
      syncCity3DVehicleCloseupFilter(map, null)
      onTheaterRenderedChange?.(false)
    }
  }

  watch(
    [theaterModel, stationModel, heightScale, campusModel, sunAzimuth, darkMode, stationKit, streetModel, streetKit],
    async (current, previous, onCleanup) => {
      const [theater, station, height, campus, azimuth, dark, kit, street, vegetation] = current
      const [oldTheater, oldStation, oldHeight, oldCampus, , , oldKit, oldStreet, oldVegetation] = previous
      const map = getMap()
      if ((!theater && !station && !campus && !(street && vegetation)) || !map || !isReady.value) {
        if (districtLayer) removeDistrictLayer()
        return
      }
      const scene = map
      let cancelled = false
      onCleanup(() => { cancelled = true })
      const initial = !districtLayer
      try {
        if (initial) {
          const { createDistrictLayer } = await import('../models/districtDetailLayer.js')
          if (cancelled || getMap() !== scene) return
          const layer = createDistrictLayer(error => {
            if (getMap() !== scene || districtLayer !== layer) return
            removeDistrictLayer()
            console.warn(`${warningPrefix}渲染失败，已恢复基础模型。`, error)
          })
          districtLayer = layer
          scene.addLayer(layer, 'station-bay-numbers')
        }
        if (initial || theater !== oldTheater || height !== oldHeight) {
          const origin = theater ? MercatorCoordinate.fromLngLat(theater.center) : null
          districtLayer.setTheater(origin, theater, height)
          theaterRendered.value = Boolean(theater)
          onTheaterRenderedChange?.(theaterRendered.value)
        }
        if (initial || campus !== oldCampus || height !== oldHeight) {
          const origin = campus ? MercatorCoordinate.fromLngLat(XCU_CENTER) : null
          districtLayer.setCampus(origin, campus, height)
          campusRendered.value = Boolean(campus)
        }
        if (initial || street !== oldStreet || vegetation !== oldVegetation) {
          const origin = street ? MercatorCoordinate.fromLngLat(street.center) : null
          districtLayer.setStreet(origin, street, vegetation)
          if (initial || Boolean(street && vegetation) !== Boolean(oldStreet && oldVegetation)) {
            scene.setFilter('street-trees', street && vegetation ? ['literal', false] : null)
          }
        }
        if (initial || station !== oldStation || kit !== oldKit) {
          const origin = station ? MercatorCoordinate.fromLngLat(station.placement.center) : null
          districtLayer.setStation(origin, station?.placement, station?.bays, kit)
          if (initial || kit !== oldKit || station?.stationId !== oldStation?.stationId) {
            syncCity3DVehicleCloseupFilter(scene, station?.stationId || null, Boolean(kit))
          }
        }
        districtLayer.setLighting(azimuth, dark)
        scene.triggerRepaint()
      } catch (error) {
        if (cancelled || getMap() !== scene) return
        removeDistrictLayer()
        console.warn(`${warningPrefix}精细模型不可用，保留原始建筑、车位和充电桩。`, error)
      }
    },
  )

  return {
    theaterRendered,
    campusRendered,
    syncStreet,
    removeDistrictLayer,
  }
}
