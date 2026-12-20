import { ref, watch } from 'vue'
import { MercatorCoordinate } from 'maplibre-gl'
import { syncCity3DVehicleCloseupFilter } from '../models/city3dSharedLayers.js'

/**
 * 复用 Three.js 近景精细建模图层（曲面新能源车、充电枪线与许都大剧院精模），
 * 供全区 3D 沙盘（Weidu3DCityCanvas）与局部 3D 踏勘（SiteLocal3DModal）共享同一套挂载、灯光同步与失败回退逻辑。
 */
export function useCity3dCloseupLayer({
  getMap,
  isReady,
  theaterModel,
  stationModel,
  heightScale,
  sunAzimuth,
  darkMode,
  onTheaterRenderedChange,
  warningPrefix = '近景',
}) {
  const theaterRendered = ref(false)
  let districtLayer = null

  function removeDistrictLayer() {
    const map = getMap()
    if (districtLayer && map?.getLayer?.(districtLayer.id)) {
      map.removeLayer(districtLayer.id)
    }
    districtLayer = null
    theaterRendered.value = false
    if (isReady.value && map) {
      syncCity3DVehicleCloseupFilter(map, null)
      onTheaterRenderedChange?.(false)
    }
  }

  watch(
    [theaterModel, stationModel, heightScale, sunAzimuth, darkMode],
    async ([theater, station, height, azimuth, dark], [oldTheater, oldStation, oldHeight], onCleanup) => {
      const map = getMap()
      if ((!theater && !station) || !map || !isReady.value) {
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
        if (initial || station !== oldStation) {
          const origin = station ? MercatorCoordinate.fromLngLat(station.placement.center) : null
          districtLayer.setStation(origin, station?.placement, station?.bays)
          if (initial || station?.stationId !== oldStation?.stationId) {
            syncCity3DVehicleCloseupFilter(scene, station?.stationId || null)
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
    removeDistrictLayer,
  }
}
