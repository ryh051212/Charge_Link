import undergroundGarageImg from '../../../assets/station-covers/cover-underground-garage.jpg'
import superHubDayImg from '../../../assets/station-covers/cover-superhub-day.jpg'
import largeHubImg from '../../../assets/station-covers/cover-large-hub.jpg'
import entranceGuideImg from '../../../assets/station-entrance-guide.jpg'
import topdownChargingImg from '../../../assets/login-charging-topdown.jpg'
import { resolveStationVisualCover } from './stationCoverMatcher.js'

// Vite 打包静态实景影像资产表（与 stationCoverMatcher.js 纯计算逻辑分离，保证 Node 单测零打包依赖）
export const STATION_COVER_IMAGES = {
  underground: undergroundGarageImg,
  large_hub: largeHubImg,
  super_plaza: superHubDayImg,
  roadside_canopy: entranceGuideImg,
  community_topdown: topdownChargingImg,
}

export function resolveStationCoverWithAssets(station, options = {}) {
  return resolveStationVisualCover(station, {
    ...options,
    sceneImages: STATION_COVER_IMAGES,
  })
}
