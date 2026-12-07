import { ref } from 'vue'
import { toMapCoordinate } from '../config/basemaps.js'

// 浏览器定位组合式函数（Composable）：
// 封装原生 navigator.geolocation 的安全上下文校验、WGS84 → GCJ-02 转换、蓝点标注与卸载清理，
// 支持页面打开时自动定位，也支持通过传入 mock platform 进行无浏览器单元测试。
export function useMapLocation({
  getMap,
  signal,
  Marker,
  createMarkerElement,
  platform = globalThis,
  onLocateSuccess = () => {},
  onInitialFailed = () => {},
} = {}) {
  const locating = ref(false)
  const locationError = ref('')
  const userLocationWgs84 = ref(null)

  let userMarker = null
  let pendingIsInitial = false

  function dismissLocationError() {
    locationError.value = ''
  }

  function handleLocationFailure(error) {
    if (signal?.aborted) return
    locating.value = false
    const code = error?.code
    if (code === 1 || error?.name === 'SecurityError') {
      locationError.value = '请在浏览器中允许位置权限，再点击「定位」重试'
    } else if (code === 2) {
      locationError.value = '当前设备位置服务不可用，请检查系统定位开关或网络定位'
    } else if (code === 3) {
      locationError.value = '定位超时，请点击「定位」重试或检查系统定位服务'
    } else {
      locationError.value = pendingIsInitial
        ? '暂时无法获取当前位置，已保持研究区视野'
        : '暂时无法获取当前位置，请稍后重试'
    }
    if (pendingIsInitial) {
      pendingIsInitial = false
      onInitialFailed()
    }
  }

  function handleLocationSuccess(position) {
    if (signal?.aborted) return
    locating.value = false
    pendingIsInitial = false

    const map = getMap?.()
    if (!map) return

    const longitude = position?.coords?.longitude
    const latitude = position?.coords?.latitude
    if (
      !Number.isFinite(longitude)
      || !Number.isFinite(latitude)
      || Math.abs(longitude) > 180
      || Math.abs(latitude) > 90
    ) {
      handleLocationFailure({ code: 2 })
      return
    }

    // 浏览器定位接口返回国际标准 WGS84 坐标；落到高德标准底图前需转为 GCJ-02
    const wgs84 = [longitude, latitude]
    userLocationWgs84.value = wgs84
    onLocateSuccess(wgs84)
    const displayCoord = toMapCoordinate(wgs84, 'street')

    if (!userMarker && Marker) {
      const markerOptions = createMarkerElement
        ? { element: createMarkerElement() }
        : { color: '#2563eb' }
      userMarker = new Marker(markerOptions).setLngLat(displayCoord).addTo(map)
    } else {
      userMarker?.setLngLat(displayCoord)
    }

    map.flyTo({
      center: displayCoord,
      zoom: 15,
      bearing: 0,
      pitch: 0,
      duration: 600,
    })
  }

  // 发起一次定位；isInitial=true 表示打开页面自动触发，失败时会温和回退到魏都区全貌
  function locateUser({ isInitial = false } = {}) {
    const map = getMap?.()
    if (!map || locating.value || signal?.aborted) return

    locationError.value = ''
    pendingIsInitial = isInitial

    if (platform?.isSecureContext === false) {
      locationError.value = '请通过 localhost 或 HTTPS 打开页面后再使用定位功能'
      if (isInitial) {
        pendingIsInitial = false
        onInitialFailed()
      }
      return
    }

    const geolocation = platform?.navigator?.geolocation
    if (!geolocation || typeof geolocation.getCurrentPosition !== 'function') {
      locationError.value = '当前浏览器不支持地理定位'
      if (isInitial) {
        pendingIsInitial = false
        onInitialFailed()
      }
      return
    }

    locating.value = true
    try {
      geolocation.getCurrentPosition(
        handleLocationSuccess,
        handleLocationFailure,
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
      )
    } catch (error) {
      handleLocationFailure(error)
    }
  }

  function disposeLocation() {
    locating.value = false
    pendingIsInitial = false
    userMarker?.remove?.()
    userMarker = null
  }

  return {
    locating,
    locationError,
    userLocationWgs84,
    locateUser,
    dismissLocationError,
    disposeLocation,
  }
}
