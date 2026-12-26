// 3D 城市建模共享渲染层、配色调板、车位胶囊图标与近景过滤工具（纯 JS，供全区 3D 沙盘与局部 3D 踏勘共用）
import {
  CITY_DETAIL_ZOOM,
  cityDetailColor,
  landuseColor,
  ROAD_CLASS,
  roadColor,
  roadWidth,
  treeColor,
} from './city3dDetails.js'
import { STATION_DETAIL_ZOOM } from './city3dPlacement.js'

/**
 * 构造统一的 MapLibre 定向日光配置（浅色暖白雕塑感 / 暗夜清冷月光）。
 */
export function buildCity3DLightConfig({ dark = false, sunAzimuth = 195 } = {}) {
  const safeAzimuth = Number.isFinite(Number(sunAzimuth))
    ? Math.max(0, Math.min(360, Number(sunAzimuth)))
    : 195
  return {
    anchor: 'viewport',
    color: dark ? '#dce8ff' : '#fffdf7',
    intensity: dark ? 0.5 : 0.46,
    position: [1.35, safeAzimuth, 38],
  }
}

/**
 * 构造统一的素雅白模 / 暗夜炭灰建筑高度色阶表达式。
 */
export function buildCityClayBuildingColorExpression(dark = false) {
  return dark
    ? [
        'interpolate', ['linear'], ['coalesce', ['get', 'h'], ['get', 'height'], 10],
        4, '#1a1a1e',
        16, '#232328',
        30, '#2c2c33',
        56, '#383842',
      ]
    : [
        'interpolate', ['linear'], ['coalesce', ['get', 'h'], ['get', 'height'], 10],
        4, '#d7dee7',
        16, '#e2e8f0',
        30, '#ebeff5',
        56, '#f4f7fb',
      ]
}

/**
 * 构造统一的分层特色地标着色表达式（支持原色 / 随主题银灰雕塑质感）。
 */
export function buildCityLandmarkColorExpression(dark = false, originalColor = true) {
  if (originalColor) {
    return ['coalesce', ['get', 'color'], dark ? '#383d4a' : '#dde4ee']
  }
  return dark
    ? ['interpolate', ['linear'], ['coalesce', ['get', 'height'], 18], 6, '#26262c', 24, '#32323a', 48, '#40404a']
    : ['interpolate', ['linear'], ['coalesce', ['get', 'height'], 18], 6, '#cdd6e2', 24, '#dde4ee', 48, '#edf2f7']
}

/**
 * 构造统一的用地、面状水体、水岸线与线状河道图层定义。
 */
export function buildCityWaterAndLanduseLayers({ dark = false, satellite = false } = {}) {
  return [
    {
      id: 'landuse-fill',
      type: 'fill',
      source: 'landuse',
      // 大范围绿地作为底色，让校园、住宅、公园等小地块显示在上方
      layout: { 'fill-sort-key': ['match', ['get', 'kind'], 'green', 0, 'developed', 1, 2] },
      paint: {
        'fill-color': landuseColor(dark),
        'fill-opacity': satellite ? 0.14 : 0.9,
      },
    },
    {
      id: 'water-fill',
      type: 'fill',
      source: 'water',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'fill-color': dark ? '#111e24' : '#b5dff5',
        'fill-opacity': satellite ? 0.36 : 0.92,
      },
    },
    {
      id: 'water-bank',
      type: 'line',
      source: 'water',
      minzoom: 13,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {
        'line-color': '#579ca9',
        'line-opacity': satellite ? 0.35 : 0.58,
        'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 17, 2.4, 20, 6],
      },
    },
    {
      id: 'water-line',
      type: 'line',
      source: 'water',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: {
        'line-color': dark ? '#1f4b57' : '#6ab8e6',
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 12, 1.6, 16, 6, 20, 96],
        'line-opacity': satellite ? 0.42 : 0.88,
      },
    },
  ]
}

/**
 * 构造统一的分级道路边线、主路面、高缩放虚线中线与铁路图层定义。
 */
export function buildCityRoadLayers({ dark = false, satellite = false } = {}) {
  return [
    ...['roads-casing', 'roads-main'].map(id => ({
      id,
      type: 'line',
      source: 'roads',
      filter: ['!=', ROAD_CLASS, 'standard_gauge'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': id === 'roads-casing' ? (dark ? '#0a0a0c' : '#c9c7bd') : roadColor(dark),
        'line-width': roadWidth(id === 'roads-casing'),
        'line-opacity': satellite ? 0.72 : 1,
      },
    })),
    {
      id: 'road-centerlines',
      type: 'line',
      source: 'roads',
      minzoom: 15.5,
      filter: ['in', ROAD_CLASS, ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]],
      paint: {
        'line-color': '#fff8dc',
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 17, satellite ? 0.52 : 0.84],
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 16, 1, 20, 3.2],
        'line-dasharray': [6, 5],
      },
    },
    {
      id: 'road-markings',
      type: 'line',
      source: 'road_marks',
      minzoom: 17,
      paint: {
        'line-color': ['match', ['get', 'kind'], 'median', '#f9c255', '#f7f8ef'],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 17, 0.46, 18.5, 0.89],
        'line-width': ['interpolate', ['exponential', 2], ['zoom'],
          17, ['max', 0.78, ['*', 2.02, ['get', 'width']]],
          23, ['*', 129.28, ['get', 'width']],
        ],
      },
    },
    {
      id: 'rail-line',
      type: 'line',
      source: 'roads',
      filter: ['==', ROAD_CLASS, 'standard_gauge'],
      paint: { 'line-color': '#94a3b8', 'line-width': 2.0, 'line-dasharray': [4, 3] },
    },
  ]
}

/**
 * 构造统一的建筑落地阴影、3D 建筑体块、分层地标、许都大剧院、立面窗带与行道树图层。
 */
export function buildCityArchitectureLayers({
  dark = false,
  heightFactor = 1,
  buildingOpacity = 0.92,
  landmarkOriginalColor = true,
  buildingsLayerId = 'city-buildings-3d',
  landmarksLayerId = 'hero-landmarks-3d',
  buildingsSourceId = 'buildings',
  landmarksSourceId = 'hero_3d',
  buildingsColorExpr = null,
  buildingsMinZoom = null,
  landmarkFallbackHeight = 18,
} = {}) {
  const safeFactor = Math.max(0.4, Math.min(2.6, Number(heightFactor) || 1))
  const safeOpacity = Math.max(0.2, Math.min(1, Number(buildingOpacity) || 0.92))
  const buildingLayer = {
    id: buildingsLayerId,
    type: 'fill-extrusion',
    source: buildingsSourceId,
    paint: {
      'fill-extrusion-color': buildingsColorExpr || buildCityClayBuildingColorExpression(dark),
      'fill-extrusion-height': ['*', ['coalesce', ['get', 'h'], ['get', 'height'], 10], safeFactor],
      'fill-extrusion-base': 0,
      'fill-extrusion-opacity': safeOpacity,
      'fill-extrusion-vertical-gradient': true,
    },
  }
  if (typeof buildingsMinZoom === 'number' && Number.isFinite(buildingsMinZoom)) {
    buildingLayer.minzoom = buildingsMinZoom
  }

  return [
    {
      id: 'building-footing',
      type: 'line',
      source: buildingsSourceId,
      minzoom: 14,
      paint: {
        'line-color': '#28394b',
        'line-opacity': 0.19,
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], 14, 1.6, 17, 5, 20, 24],
        'line-blur': ['interpolate', ['exponential', 2], ['zoom'], 14, 1, 17, 4, 20, 18],
      },
    },
    buildingLayer,
    {
      id: landmarksLayerId,
      type: 'fill-extrusion',
      source: landmarksSourceId,
      paint: {
        'fill-extrusion-color': buildCityLandmarkColorExpression(dark, landmarkOriginalColor),
        'fill-extrusion-base': ['*', ['coalesce', ['get', 'base'], 0], safeFactor],
        'fill-extrusion-height': ['*', ['coalesce', ['get', 'height'], landmarkFallbackHeight], safeFactor],
        'fill-extrusion-opacity': 0.96,
        'fill-extrusion-vertical-gradient': true,
      },
    },
    {
      id: 'xudu-theater',
      type: 'fill-extrusion',
      source: 'theater',
      minzoom: STATION_DETAIL_ZOOM,
      paint: {
        'fill-extrusion-base': ['*', ['get', 'base'], safeFactor],
        'fill-extrusion-height': ['*', ['get', 'height'], safeFactor],
        'fill-extrusion-color': landmarkOriginalColor ? ['get', 'color'] : (dark ? '#414d58' : '#dae3e9'),
      },
    },
    {
      id: 'city-facades',
      type: 'fill-extrusion',
      source: 'facades',
      minzoom: CITY_DETAIL_ZOOM,
      paint: {
        'fill-extrusion-base': ['*', ['get', 'base'], safeFactor],
        'fill-extrusion-height': ['*', ['get', 'height'], safeFactor],
        'fill-extrusion-color': cityDetailColor(dark),
        'fill-extrusion-opacity': safeOpacity,
      },
    },
    {
      id: 'street-trees',
      type: 'fill-extrusion',
      source: 'street_trees',
      minzoom: CITY_DETAIL_ZOOM,
      paint: {
        'fill-extrusion-base': ['get', 'base'],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-color': treeColor(dark),
      },
    },
  ]
}

/**
 * 构造统一的开放式 3D 充电站体块、情景车辆、Three.js 透明命中体与车位状态胶囊图层。
 */
export function buildCityStationExtrusionLayers() {
  return [
    {
      id: 'stations-structures-3d',
      type: 'fill-extrusion',
      source: 'stations_structures',
      minzoom: 14,
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-base': ['coalesce', ['get', 'base'], 0],
        'fill-extrusion-height': ['coalesce', ['get', 'height'], 4],
        'fill-extrusion-opacity': 0.96,
        'fill-extrusion-vertical-gradient': true,
      },
    },
    {
      id: 'stations-vehicles-3d',
      type: 'fill-extrusion',
      source: 'stations_vehicles',
      minzoom: 14,
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-base': ['coalesce', ['get', 'base'], 0.3],
        'fill-extrusion-height': ['coalesce', ['get', 'height'], 1.5],
        'fill-extrusion-opacity': 0.98,
        'fill-extrusion-vertical-gradient': true,
      },
    },
    // Three.js 网格不能直接拾取，保留原车桩轮廓供鼠标命中。
    ...[
      ['station-vehicle-hit', 'stations_vehicles'],
      ['station-hardware-hit', 'stations_structures'],
    ].map(([id, source]) => ({
      id,
      type: 'fill-extrusion',
      source,
      filter: ['literal', false],
      paint: {
        'fill-extrusion-base': ['get', 'base'],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-opacity': 0,
      },
    })),
    {
      id: 'station-bay-numbers',
      type: 'symbol',
      source: 'station_bay_labels',
      minzoom: STATION_DETAIL_ZOOM,
      layout: {
        'icon-image': ['concat', 'bay-pill-', ['get', 'shortCode'], '-', ['get', 'bayState'], '-', ['get', 'shortStatus']],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 17, 0.56, 19.2, 0.86, 20.2, 1],
        'icon-padding': 0,
        'icon-ignore-placement': true,
      },
    },
  ]
}

/**
 * 为车位状态胶囊按需生成并注册 @2x 离线 Canvas 图标（避免重复绘制和缺图告警）。
 */
export function registerStationBayPillImages(mapInstance, bayLabels) {
  if (!mapInstance || !bayLabels?.features?.length) return
  if (typeof document === 'undefined') return
  let drawing = null
  const W = 120
  const H = 36
  for (const feature of bayLabels.features) {
    const p = feature.properties || {}
    const shortCode = String(p.shortCode || p.label || '01')
    const bayState = String(p.bayState || 'idle')
    const shortStatus = String(p.shortStatus || '空闲')
    const pillBg = String(p.pillBg || '#15803d')
    const imageId = `bay-pill-${shortCode}-${bayState}-${shortStatus}`
    if (mapInstance.hasImage?.(imageId)) continue
    if (!drawing) {
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      drawing = canvas.getContext('2d')
      if (!drawing) break
      drawing.textBaseline = 'middle'
    }
    drawing.clearRect(0, 0, W, H)
    const r = 10
    drawing.beginPath()
    drawing.moveTo(r + 2, 3)
    drawing.lineTo(W - r - 2, 3)
    drawing.quadraticCurveTo(W - 2, 3, W - 2, r + 3)
    drawing.lineTo(W - 2, H - r - 3)
    drawing.quadraticCurveTo(W - 2, H - 3, W - r - 2, H - 3)
    drawing.lineTo(r + 2, H - 3)
    drawing.quadraticCurveTo(2, H - 3, 2, H - r - 3)
    drawing.lineTo(2, r + 3)
    drawing.quadraticCurveTo(2, 3, r + 2, 3)
    drawing.closePath()
    drawing.fillStyle = pillBg
    drawing.fill()
    drawing.lineWidth = p.liveLocked ? 2.6 : 1.8
    drawing.strokeStyle = p.liveLocked ? '#fef08a' : 'rgba(255,255,255,0.92)'
    drawing.stroke()
    drawing.font = 'bold 16px "Microsoft YaHei", "PingFang SC", sans-serif'
    drawing.textAlign = 'center'
    drawing.fillStyle = '#ffffff'
    drawing.fillText(`${shortCode} ${shortStatus}`, W / 2, H / 2 + 1)
    mapInstance.addImage?.(imageId, drawing.getImageData(0, 0, W, H), { pixelRatio: 2 })
  }
}

/**
 * 批量切换一组 MapLibre 图层的可见性。
 */
export function setCity3DLayerGroupVisibility(mapInstance, layerIds, visible) {
  if (!mapInstance) return
  const value = visible ? 'visible' : 'none'
  for (const id of layerIds) {
    if (mapInstance.getLayer?.(id)) {
      mapInstance.setLayoutProperty(id, 'visibility', value)
    }
  }
}

/**
 * Three.js 近景曲面车辆启用时，隐藏对应站点的平顶车辆拉伸体并切换到透明命中层，防穿模。
 */
export function syncCity3DVehicleCloseupFilter(mapInstance, stationId, kitReady = false) {
  if (!mapInstance) return
  function replaceParts(layer, hitLayer, parts) {
    const match = stationId && parts.length
      ? ['all', ['==', ['get', 'stationId'], stationId], ['in', ['get', 'part'], ['literal', parts]]]
      : null
    if (mapInstance.getLayer?.(layer)) mapInstance.setFilter(layer, match ? ['!', match] : null)
    if (mapInstance.getLayer?.(hitLayer)) mapInstance.setFilter(hitLayer, match || ['literal', false])
  }
  const vehicle = ['ev_body', 'ev_cabin']
  if (kitReady) vehicle.push('headlamp', 'tail_lamp', 'ev_charge_glow')
  replaceParts('stations-vehicles-3d', 'station-vehicle-hit', vehicle)
  replaceParts('stations-structures-3d', 'station-hardware-hit', kitReady ? [
    'charger_pedestal', 'charger_body', 'charger_screen', 'charger_status', 'charger_cap',
    'bollard', 'reflector', 'terminal', 'holster',
  ] : [])
}

/**
 * 同步卫星底图显隐与用地/水体/路网半透明叠底系数。
 */
export function applyCity3DSatelliteBlending(mapInstance, satelliteEnabled) {
  if (!mapInstance) return
  if (mapInstance.getLayer?.('satellite-imagery')) {
    mapInstance.setLayoutProperty('satellite-imagery', 'visibility', satelliteEnabled ? 'visible' : 'none')
  }
  if (mapInstance.getLayer?.('landuse-fill')) {
    mapInstance.setPaintProperty('landuse-fill', 'fill-opacity', satelliteEnabled ? 0.14 : 0.9)
  }
  if (mapInstance.getLayer?.('water-fill')) {
    mapInstance.setPaintProperty('water-fill', 'fill-opacity', satelliteEnabled ? 0.36 : 0.92)
  }
  if (mapInstance.getLayer?.('water-bank')) {
    mapInstance.setPaintProperty('water-bank', 'line-opacity', satelliteEnabled ? 0.35 : 0.58)
  }
  if (mapInstance.getLayer?.('water-line')) {
    mapInstance.setPaintProperty('water-line', 'line-opacity', satelliteEnabled ? 0.42 : 0.88)
  }
  for (const roadId of ['roads-casing', 'roads-main']) {
    if (mapInstance.getLayer?.(roadId)) {
      mapInstance.setPaintProperty(roadId, 'line-opacity', satelliteEnabled ? 0.72 : 1)
    }
  }
  if (mapInstance.getLayer?.('road-centerlines')) {
    mapInstance.setPaintProperty('road-centerlines', 'line-opacity', [
      'interpolate', ['linear'], ['zoom'],
      15.5, 0,
      17, satelliteEnabled ? 0.52 : 0.84,
    ])
  }
}

/**
 * 统一同步全区 3D 沙盘与局部 3D 踏勘的基础环境色板、建筑高度/透明度、地标外观、图层开关与日光方向。
 */
export function applyCity3DEnvironmentPalette(mapInstance, {
  dark = false,
  heightFactor = 1,
  buildingOpacity = 0.92,
  landmarkOriginalColor = true,
  sunAzimuth = 195,
  modelLayers = null,
  bgLayerId = 'bg',
  buildingsLayerId = 'city-buildings-3d',
  landmarksLayerId = 'hero-landmarks-3d',
  buildingsColorExpr = null,
  landmarkFallbackHeight = 18,
  stationLayerIds = null,
} = {}) {
  if (!mapInstance) return
  const safeFactor = Math.max(0.4, Math.min(2.6, Number(heightFactor) || 1))
  const safeOpacity = Math.max(0.2, Math.min(1, Number(buildingOpacity) || 0.92))

  if (modelLayers) {
    setCity3DLayerGroupVisibility(mapInstance, [buildingsLayerId, 'city-facades', 'building-footing'], Boolean(modelLayers.buildings))
    setCity3DLayerGroupVisibility(mapInstance, [landmarksLayerId, 'xudu-theater'], Boolean(modelLayers.landmarks))
    setCity3DLayerGroupVisibility(mapInstance, ['roads-casing', 'roads-main', 'road-centerlines', 'road-markings', 'rail-line'], Boolean(modelLayers.roads))
    setCity3DLayerGroupVisibility(mapInstance, ['road-labels'], Boolean(modelLayers.roadLabels))
    setCity3DLayerGroupVisibility(mapInstance, ['water-fill', 'water-bank', 'water-line', 'water-labels'], Boolean(modelLayers.water))
    setCity3DLayerGroupVisibility(mapInstance, ['landuse-fill', 'street-trees'], Boolean(modelLayers.landuse))
    setCity3DLayerGroupVisibility(mapInstance, ['weidu-mask-fill', 'weidu-boundary-glow', 'weidu-boundary-line'], Boolean(modelLayers.maskBoundary))
    if (Array.isArray(stationLayerIds) && stationLayerIds.length > 0) {
      setCity3DLayerGroupVisibility(mapInstance, stationLayerIds, Boolean(modelLayers.stations3D))
    }
  }

  if (mapInstance.getLayer?.(bgLayerId)) {
    mapInstance.setPaintProperty(bgLayerId, 'background-color', dark ? '#0c0c0e' : '#f1f4f8')
  }
  if (mapInstance.getLayer?.('landuse-fill')) {
    mapInstance.setPaintProperty('landuse-fill', 'fill-color', landuseColor(dark))
  }
  if (mapInstance.getLayer?.('water-fill')) {
    mapInstance.setPaintProperty('water-fill', 'fill-color', dark ? '#111e24' : '#b5dff5')
  }
  if (mapInstance.getLayer?.('water-line')) {
    mapInstance.setPaintProperty('water-line', 'line-color', dark ? '#1f4b57' : '#6ab8e6')
  }
  if (mapInstance.getLayer?.('roads-casing')) {
    mapInstance.setPaintProperty('roads-casing', 'line-color', dark ? '#0a0a0c' : '#c9c7bd')
  }
  if (mapInstance.getLayer?.('roads-main')) {
    mapInstance.setPaintProperty('roads-main', 'line-color', roadColor(dark))
  }
  if (mapInstance.getLayer?.('street-trees')) {
    mapInstance.setPaintProperty('street-trees', 'fill-extrusion-color', treeColor(dark))
  }
  if (mapInstance.getLayer?.('city-facades')) {
    mapInstance.setPaintProperty('city-facades', 'fill-extrusion-color', cityDetailColor(dark))
    mapInstance.setPaintProperty('city-facades', 'fill-extrusion-base', ['*', ['get', 'base'], safeFactor])
    mapInstance.setPaintProperty('city-facades', 'fill-extrusion-height', ['*', ['get', 'height'], safeFactor])
    mapInstance.setPaintProperty('city-facades', 'fill-extrusion-opacity', safeOpacity)
  }
  if (mapInstance.getLayer?.('xudu-theater')) {
    const neutralStone = dark ? '#414d58' : '#dae3e9'
    mapInstance.setPaintProperty('xudu-theater', 'fill-extrusion-base', ['*', ['get', 'base'], safeFactor])
    mapInstance.setPaintProperty('xudu-theater', 'fill-extrusion-height', ['*', ['get', 'height'], safeFactor])
    mapInstance.setPaintProperty('xudu-theater', 'fill-extrusion-color', landmarkOriginalColor ? ['get', 'color'] : neutralStone)
  }
  if (mapInstance.getLayer?.(buildingsLayerId)) {
    mapInstance.setPaintProperty(buildingsLayerId, 'fill-extrusion-height', [
      '*',
      ['coalesce', ['get', 'h'], ['get', 'height'], 10],
      safeFactor,
    ])
    mapInstance.setPaintProperty(buildingsLayerId, 'fill-extrusion-opacity', safeOpacity)
    mapInstance.setPaintProperty(
      buildingsLayerId,
      'fill-extrusion-color',
      buildingsColorExpr || buildCityClayBuildingColorExpression(dark),
    )
  }
  if (mapInstance.getLayer?.(landmarksLayerId)) {
    mapInstance.setPaintProperty(landmarksLayerId, 'fill-extrusion-height', [
      '*',
      ['coalesce', ['get', 'height'], landmarkFallbackHeight],
      safeFactor,
    ])
    mapInstance.setPaintProperty(landmarksLayerId, 'fill-extrusion-base', [
      '*',
      ['coalesce', ['get', 'base'], 0],
      safeFactor,
    ])
    mapInstance.setPaintProperty(
      landmarksLayerId,
      'fill-extrusion-color',
      buildCityLandmarkColorExpression(dark, landmarkOriginalColor),
    )
  }
  if (typeof mapInstance.setLight === 'function') {
    mapInstance.setLight(buildCity3DLightConfig({ dark, sunAzimuth }))
  }
}
