import { toMapCoordinate } from '../../map/config/basemaps.js'

// 手机直接在高德底图落点。仅发送本次操作的目标，避免把提醒定位到附近的分流站。
export function dispatchTarget(station) {
  if (!station?.name || !Number.isFinite(station.lng) || !Number.isFinite(station.lat)) return {}
  if (Math.abs(station.lng) > 180 || Math.abs(station.lat) > 90 || !station.lng || !station.lat) return {}
  return {
    station_name: station.name,
    gcj02: toMapCoordinate([station.lng, station.lat], 'street'),
  }
}
