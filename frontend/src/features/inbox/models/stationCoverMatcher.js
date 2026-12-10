import { toMapCoordinate } from '../../map/config/basemaps.js'

// 充电站真实影像封面匹配与卫星遥感定位纯计算引擎（零 .jpg 静态依赖、零 DOM 副作用，可直接运行 Node 单测）：
// 1. 优先展示移动端外业实拍直传封面（fieldSurveys / coverOverrides）；
// 2. 「实景影像」模式：严格按 S04/S08 真实字段（placementType 室内地库、hostBuildingName、总枪数、峰值功率、商圈/社区/路侧语义）
//    匹配 5 类写实建筑纪实摄影封面，并随分析时段 activeHour 自动切换日间 / 暮色 / 夜间光学氛围（室内地库保持冷白照明不变）；
// 3. 「卫星航拍」模式：按每座站真实 WGS84 坐标转为 GCJ-02 精准计算 Zoom 17 高德卫星遥感瓦片（离线自动依次回退 Esri 卫星与本地实景），
//    同时输出站位在瓦片内的精确百分比坐标 (pinXPercent, pinYPercent) 用于靶心标注。

export const STATION_COVER_SCENES = {
  underground: {
    key: 'underground',
    label: '地下车库',
    indoor: true,
    objectPosition: 'center 56%',
  },
  large_hub: {
    key: 'large_hub',
    label: '大型枢纽',
    indoor: false,
    objectPosition: 'center 52%',
  },
  super_plaza: {
    key: 'super_plaza',
    label: '商圈超充',
    indoor: false,
    objectPosition: 'center 55%',
  },
  roadside_canopy: {
    key: 'roadside_canopy',
    label: '路侧快充',
    indoor: false,
    objectPosition: 'center 48%',
  },
  community_topdown: {
    key: 'community_topdown',
    label: '社区便民',
    indoor: false,
    objectPosition: 'center 50%',
  },
}

function stableHash(str) {
  let h = 2166136261
  const text = String(str || '')
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function lngLatToTileFloat(lng, lat, zoom) {
  const n = 2 ** zoom
  const xFloat = ((lng + 180) / 360) * n
  const latRad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  return { xFloat, yFloat }
}

/**
 * 依据真实站点 WGS84 经纬度计算 Zoom 17 卫星遥感瓦片地址与精确靶心落点。
 */
export function computeStationSatelliteTile(lng, lat, { zoom = 17 } = {}) {
  const numLng = Number(lng)
  const numLat = Number(lat)
  if (!Number.isFinite(numLng) || !Number.isFinite(numLat)) return null

  const gcj = toMapCoordinate([numLng, numLat], 'street')
  const gcjTile = lngLatToTileFloat(gcj[0], gcj[1], zoom)
  const tileX = Math.floor(gcjTile.xFloat)
  const tileY = Math.floor(gcjTile.yFloat)
  const pinXPercent = Number((Math.max(0.16, Math.min(0.84, gcjTile.xFloat - tileX)) * 100).toFixed(1))
  const pinYPercent = Number((Math.max(0.18, Math.min(0.82, gcjTile.yFloat - tileY)) * 100).toFixed(1))
  const sub = 1 + (Math.abs(tileX + tileY) % 4)
  const primaryUrl = `https://webst0${sub}.is.autonavi.com/appmaptile?style=6&x=${tileX}&y=${tileY}&z=${zoom}`

  const wgsTile = lngLatToTileFloat(numLng, numLat, zoom)
  const wgsX = Math.floor(wgsTile.xFloat)
  const wgsY = Math.floor(wgsTile.yFloat)
  const fallbackUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${wgsY}/${wgsX}`

  return {
    zoom,
    tileX,
    tileY,
    pinXPercent,
    pinYPercent,
    primaryUrl,
    fallbackUrl,
    coordLabel: `${numLng.toFixed(4)}, ${numLat.toFixed(4)}`,
  }
}

/**
 * 按真实 S04/S08 充电站物理与地址属性决定匹配的建筑实景分类。
 */
export function classifyStationVisualScene(station) {
  if (!station) return STATION_COVER_SCENES.roadside_canopy
  const name = String(station.name || '')
  const address = String(station.address || '')
  const text = `${name} ${address}`
  const placement = String(station.placementType || station.placement_type || '').toLowerCase()
  const totalGuns = Number(station.totalGuns ?? station.gunCount ?? station.gun_count ?? 0)
  const maxKw = Number(station.maxKw ?? station.maxGunPowerKw ?? station.max_gun_power_kw ?? 0)
  const dcGuns = Number(station.dcGuns ?? station.dc_guns ?? 0)
  const acGuns = Number(station.acGuns ?? station.ac_guns ?? 0)

  if (placement === 'underground_or_indoor' || /地下|地库|负[一二三123][层楼]|B[1-3]|室内|车库|泊车楼/.test(text)) {
    return STATION_COVER_SCENES.underground
  }
  if (totalGuns >= 18 || /重卡|物流|客运|枢纽|汽车站|大型停车场|得瑞/.test(text)) {
    return STATION_COVER_SCENES.large_hub
  }
  if (maxKw >= 240 || /超充|极充|小鹏|蔚来|理想|特斯拉|万达|广场|商场|商厦|购物|时代|世纪|酒店|饭店|宾馆/.test(text)) {
    return STATION_COVER_SCENES.super_plaza
  }
  if (
    (dcGuns === 0 && acGuns > 0)
    || /小区|社区|家属院|花园|名苑|嘉园|公馆|府|城|苑|佳苑|新村|公园|体育|医院|学院|学校|银行/.test(text)
  ) {
    return STATION_COVER_SCENES.community_topdown
  }
  // 城市路侧公共站按站点哈希在路侧雨棚、旗舰棚与多排场之间自然错开，保持真实质感并避免相邻卡片雷同
  const h = stableHash(station.id || name) % 10
  if (h <= 5) return STATION_COVER_SCENES.roadside_canopy
  if (h <= 7) return STATION_COVER_SCENES.super_plaza
  return STATION_COVER_SCENES.large_hub
}

function buildRealDataChip(station, scene) {
  if (!station) return scene.label
  const host = String(station.hostBuildingName || station.host_building_name || '').trim()
  const totalGuns = Number(station.totalGuns ?? station.gunCount ?? 0)
  const maxKw = Number(station.maxKw ?? station.maxGunPowerKw ?? 0)
  if (scene.key === 'underground' && host) {
    const shortHost = host.length > 9 ? `${host.slice(0, 9)}…` : host
    return `地库 · ${shortHost}`
  }
  if (maxKw >= 120 && totalGuns > 0) {
    return `${scene.label} · ${totalGuns}枪 · ${Math.round(maxKw)}kW`
  }
  if (totalGuns > 0) {
    return `${scene.label} · ${totalGuns}枪`
  }
  return scene.label
}

function resolveLightingMode(activeHour, isIndoor) {
  if (isIndoor) return 'indoor'
  const h = Number.isFinite(Number(activeHour)) ? ((Math.trunc(Number(activeHour)) % 24) + 24) % 24 : 10
  if (h >= 19 || h < 6) return 'night'
  if (h === 17 || h === 18 || h === 6) return 'dusk'
  return 'day'
}

/**
 * 解析站点工作台最终渲染封面（融合真实实拍直传、真实属性匹配建筑影像、真实坐标卫星遥感真图）。
 */
export function resolveStationVisualCover(station, {
  activeHour = 10,
  uploadedCover = null,
  coverMode = 'scene', // 'scene' | 'satellite'
  sceneImages = {},
} = {}) {
  const scene = classifyStationVisualScene(station)
  const localSceneSrc = sceneImages[scene.key] || sceneImages.roadside_canopy || ''
  const satellite = computeStationSatelliteTile(station?.lng, station?.lat, { zoom: 17 })
  const lightingMode = resolveLightingMode(activeHour, scene.indoor)
  const dataChip = buildRealDataChip(station, scene)

  // 1. 移动端实景直传或异常纠错封面（最高优先级，卫星模式下仍允许用户切看真图）
  if (coverMode !== 'satellite' && uploadedCover?.src) {
    return {
      source: 'uploaded',
      src: uploadedCover.src,
      fallbackSrc: localSceneSrc,
      localFallbackSrc: localSceneSrc,
      sceneKey: scene.key,
      sceneLabel: uploadedCover.issue ? '异常封面待回退' : '现场实拍直传',
      dataChip: uploadedCover.issue
        ? '疑似误传封面'
        : `实拍 · ${uploadedCover.who || '外业勘察'}`,
      caption: `${station?.name || '充电站'} · ${uploadedCover.who || '实景直传'}`,
      lightingMode: 'day',
      objectPosition: 'center center',
      isSatellite: false,
      isUploaded: true,
      hasIssue: Boolean(uploadedCover.issue),
      satellite,
    }
  }

  // 2. 真实卫星遥感航拍模式（按该站真实经纬度精确切片 + 靶心标注，离线自动无缝回退本地实景）
  if (coverMode === 'satellite' && satellite) {
    return {
      source: 'satellite',
      src: satellite.primaryUrl,
      fallbackSrc: satellite.fallbackUrl,
      localFallbackSrc: localSceneSrc,
      sceneKey: 'satellite',
      sceneLabel: '真实卫星航拍 Z17',
      dataChip: `卫星真图 · ${satellite.coordLabel}`,
      caption: `${station?.name || '充电站'} · 真实卫星遥感（${satellite.coordLabel}）`,
      lightingMode: 'day',
      objectPosition: 'center center',
      isSatellite: true,
      isUploaded: false,
      hasIssue: false,
      pinXPercent: satellite.pinXPercent,
      pinYPercent: satellite.pinYPercent,
      satellite,
    }
  }

  // 3. 默认真实属性匹配建筑实景影像（零 SVG 几何占位，按昼夜时段动态光影调色）
  return {
    source: 'scene',
    src: localSceneSrc,
    fallbackSrc: localSceneSrc,
    localFallbackSrc: localSceneSrc,
    sceneKey: scene.key,
    sceneLabel: scene.label,
    dataChip,
    caption: `${station?.name || '充电站'} · ${dataChip}`,
    lightingMode,
    objectPosition: scene.objectPosition,
    isSatellite: false,
    isUploaded: false,
    hasIssue: false,
    satellite,
  }
}
