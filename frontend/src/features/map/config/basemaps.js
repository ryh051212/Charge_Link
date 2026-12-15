// 导入坐标系纠偏库：用于在中国常见的 GCJ-02（高德/火星坐标）与国际标准 WGS84 之间互相转换
import coordtransform from 'coordtransform'

// 默认研究区中心点（未切换研究区时沿用许昌市魏都区 WGS84 坐标：[经度, 纬度]）
export const WEIDU_CENTER_WGS84 = [113.85, 34.04]
export const DEFAULT_REGION_CENTER_WGS84 = WEIDU_CENTER_WGS84

// 根据任意研究区边界 GeoJSON 动态计算 WGS84 包围盒与几何中心，供跨城市切区视角拟合
export function computeGeoJsonBoundsWgs84(geojson) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity

  function visitCoords(node) {
    if (!Array.isArray(node) || node.length === 0) return
    if (typeof node[0] === 'number' && typeof node[1] === 'number') {
      const [lng, lat] = node
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        if (lng < minLng) minLng = lng
        if (lat < minLat) minLat = lat
        if (lng > maxLng) maxLng = lng
        if (lat > maxLat) maxLat = lat
      }
      return
    }
    for (const item of node) {
      visitCoords(item)
    }
  }

  function visitGeo(node) {
    if (!node) return
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      node.features.forEach(visitGeo)
    } else if (node.type === 'Feature') {
      visitGeo(node.geometry)
    } else if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      node.geometries.forEach(visitGeo)
    } else if (node.coordinates) {
      visitCoords(node.coordinates)
    }
  }

  visitGeo(geojson)
  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return null

  return {
    bbox: [minLng, minLat, maxLng, maxLat],
    center: [
      Number(((minLng + maxLng) / 2).toFixed(6)),
      Number(((minLat + maxLat) / 2).toFixed(6)),
    ],
  }
}

// 初始默认缩放级别：12 级可以清晰看到魏都区主干道与城市街区骨架
export const DEFAULT_MAP_ZOOM = 12

// 仿高德 3D 建筑物模式默认俯仰角、旋转角与近景建议缩放级（高德全城 3D 楼块在 15.5+ 级清晰立起）
export const DEFAULT_3D_PITCH = 56
export const DEFAULT_3D_ROTATION = -18
export const DEFAULT_3D_MIN_ZOOM = 16

export const DEFAULT_BASEMAP_STYLE = 'light'

// 仿照高德地图的 4 套官方底图预设（均使用高德 JS API 2.0 原生 GCJ-02 引擎）
export const AMAP_BASEMAP_OPTIONS = [
  {
    id: 'light',
    label: '素雅规划',
    shortLabel: '素雅',
    description: '高德远山灰白素雅底图，突出需求热力',
    mapStyle: 'amap://styles/whitesmoke',
    isSatellite: false,
    supportsRoadNet: true,
    defaultRoadNet: false,
    isDark: false,
  },
  {
    id: 'standard',
    label: '标准地图',
    shortLabel: '标准',
    description: '高德原色标准矢量地图与地标',
    mapStyle: 'amap://styles/normal',
    isSatellite: false,
    supportsRoadNet: true,
    defaultRoadNet: false,
    isDark: false,
  },
  {
    id: 'satellite',
    label: '卫星影像',
    shortLabel: '卫星',
    description: '高德高清遥感卫星图，可叠加路网与 3D 建筑',
    mapStyle: 'F',
    isSatellite: true,
    supportsRoadNet: true,
    defaultRoadNet: false,
    isDark: true,
  },
  {
    id: 'clean',
    label: '纯净路网',
    shortLabel: '纯净',
    description: '隐藏商业注记的简洁路网底板',
    mapStyle: 'amap://styles/whitesmoke',
    isSatellite: false,
    supportsRoadNet: true,
    defaultRoadNet: false,
    isDark: false,
  },
]

// 计算高德 JS API 2.0 底图样式、矢量要素集合、卫星/路网图层及 3D 建筑楼块层开关配置
// 说明：统一使用独立的 AMap.Buildings 图层（zIndex 高于地面六边形热力）呈现高德全城 3D 建筑，
// 避免底层矢量 building 被半透明六边形遮糊，同时在 4 套底图（含卫星影像）下保持一致清晰的立体建筑效果。
export function resolveAmapDisplayConfig(
  styleId = DEFAULT_BASEMAP_STYLE,
  { basemapVisible = true, roadNetVisible = true, is3DMode = false, darkTheme = false } = {},
) {
  const option = AMAP_BASEMAP_OPTIONS.find(item => item.id === styleId) || AMAP_BASEMAP_OPTIONS[0]

  if (!basemapVisible) {
    return {
      option,
      mapStyle: darkTheme ? 'amap://styles/dark' : option.mapStyle,
      features: [],
      showSatellite: false,
      showRoadNetTile: false,
      show3DBuildings: Boolean(is3DMode),
      isDarkBasemap: Boolean(darkTheme),
    }
  }

  if (option.isSatellite) {
    return {
      option,
      mapStyle: option.mapStyle,
      features: ['bg'],
      showSatellite: true,
      showRoadNetTile: Boolean(roadNetVisible),
      show3DBuildings: Boolean(is3DMode),
      isDarkBasemap: true,
    }
  }

  const features = ['bg', 'road']
  const includePoints = option.id === 'clean' ? Boolean(roadNetVisible) : true
  if (includePoints) {
    features.push('point')
  }

  return {
    option,
    mapStyle: darkTheme ? 'amap://styles/dark' : option.mapStyle,
    features,
    showSatellite: false,
    showRoadNetTile: false,
    show3DBuildings: Boolean(is3DMode),
    isDarkBasemap: Boolean(darkTheme),
  }
}

// 需求热力分段插值节点（浅色模式：柔薄荷绿 → 珊瑚橙红；暗夜黑模式仿 Atlas 新西兰图谱：深翠暗底 → 霓虹薄荷青，衬托红偏紫充电站）
const DEMAND_HEAT_STOPS = [
  { value: 0.1, rgb: [167, 243, 208], opacity: 0.24 }, // #a7f3d0 极低：柔薄荷绿
  { value: 15, rgb: [110, 231, 183], opacity: 0.30 },  // #6ee7b7 偏低：清新草青
  { value: 35, rgb: [253, 224, 71], opacity: 0.38 },   // #fde047 中等：明快暖金
  { value: 60, rgb: [251, 146, 60], opacity: 0.48 },   // #fb923c 偏高：活力琥珀
  { value: 85, rgb: [249, 115, 22], opacity: 0.56 },   // #f97316 极高：珊瑚橙红
]

const DARK_DEMAND_HEAT_STOPS = [
  { value: 0.1, rgb: [16, 46, 38], opacity: 0.38 },
  { value: 15, rgb: [15, 86, 65], opacity: 0.46 },
  { value: 35, rgb: [14, 138, 98], opacity: 0.54 },
  { value: 60, rgb: [16, 185, 129], opacity: 0.62 },
  { value: 85, rgb: [16, 232, 160], opacity: 0.7 },
]

function rgbToHex(r, g, b) {
  const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

// 图例取同一套需求色阶和数值节点，避免地图切换主题后两者颜色不一致。
export function getDemandHeatLegendGradient({ darkTheme = false } = {}) {
  const stops = darkTheme ? DARK_DEMAND_HEAT_STOPS : DEMAND_HEAT_STOPS
  const colors = stops.map(({ value, rgb }) => `${rgbToHex(...rgb)} ${value}%`)
  return `linear-gradient(90deg, ${colors.join(', ')})`
}

// 根据单格相对需求指数（0~100 或 null）计算六边形填充色与透明度；严格区分 null 缺失与 0 已知零值
export function getHexDemandFillStyle(demandIndex, { darkTheme = false } = {}) {
  const stops = darkTheme ? DARK_DEMAND_HEAT_STOPS : DEMAND_HEAT_STOPS
  if (typeof demandIndex !== 'number' || !Number.isFinite(demandIndex)) {
    return darkTheme
      ? { fillColor: '#27272a', fillOpacity: 0.18 }
      : { fillColor: '#94a3b8', fillOpacity: 0.08 }
  }
  if (demandIndex <= 0) {
    return darkTheme
      ? { fillColor: '#1f1f23', fillOpacity: 0.24 }
      : { fillColor: '#cbd5e1', fillOpacity: 0.12 }
  }
  if (demandIndex <= stops[0].value) {
    const [r, g, b] = stops[0].rgb
    return { fillColor: rgbToHex(r, g, b), fillOpacity: stops[0].opacity }
  }

  const last = stops[stops.length - 1]
  if (demandIndex >= last.value) {
    const [r, g, b] = last.rgb
    return { fillColor: rgbToHex(r, g, b), fillOpacity: last.opacity }
  }

  for (let i = 0; i < stops.length - 1; i++) {
    const start = stops[i]
    const end = stops[i + 1]
    if (demandIndex >= start.value && demandIndex <= end.value) {
      const ratio = (demandIndex - start.value) / (end.value - start.value)
      const r = start.rgb[0] + (end.rgb[0] - start.rgb[0]) * ratio
      const g = start.rgb[1] + (end.rgb[1] - start.rgb[1]) * ratio
      const b = start.rgb[2] + (end.rgb[2] - start.rgb[2]) * ratio
      const opacity = Number((start.opacity + (end.opacity - start.opacity) * ratio).toFixed(3))
      return { fillColor: rgbToHex(r, g, b), fillOpacity: opacity }
    }
  }

  return darkTheme
    ? { fillColor: '#27272a', fillOpacity: 0.18 }
    : { fillColor: '#94a3b8', fillOpacity: 0.08 }
}

// 把单个分析基准坐标（WGS84）转换为当前底图使用的展示坐标（GCJ-02）
export function toMapCoordinate(coordinate, basemap = 'street') {
  if (basemap !== 'street') return [...coordinate]
  return [...coordtransform.wgs84togcj02(coordinate[0], coordinate[1]), ...coordinate.slice(2)]
}

// 把底图上的显示坐标（GCJ-02）反向还原回分析基准坐标（WGS84）
export function fromMapCoordinate(coordinate, basemap = 'street') {
  if (basemap !== 'street') return [...coordinate]
  let point = coordtransform.gcj02towgs84(coordinate[0], coordinate[1])
  for (let index = 0; index < 3; index++) {
    const projected = coordtransform.wgs84togcj02(...point)
    point = [
      point[0] + coordinate[0] - projected[0],
      point[1] + coordinate[1] - projected[1],
    ]
  }
  return [...point, ...coordinate.slice(2)]
}

// 递归转换任意深度的 GeoJSON coordinates 数组（兼容 Point / LineString / Polygon / MultiPolygon）
function convertCoordinateTree(coords, basemap) {
  if (!Array.isArray(coords) || coords.length === 0) return []
  if (typeof coords[0] === 'number') {
    return toMapCoordinate(coords, basemap)
  }
  const result = []
  for (const item of coords) {
    result.push(convertCoordinateTree(item, basemap))
  }
  return result
}

// 将整份 WGS84 GeoJSON 数据转换为适合高德底图（GCJ-02）叠加展示的新对象（不修改传入的原数据）
export function toMapGeoJSON(data, basemap = 'street') {
  if (!data || basemap !== 'street') return data

  const { bbox: _unusedBbox, ...rest } = data

  if (data.type === 'FeatureCollection') {
    return {
      ...rest,
      features: data.features.map(feature => toMapGeoJSON(feature, basemap)),
    }
  }
  if (data.type === 'Feature') {
    return {
      ...rest,
      geometry: toMapGeoJSON(data.geometry, basemap),
    }
  }
  if (data.type === 'GeometryCollection') {
    return {
      ...rest,
      geometries: data.geometries.map(geometry => toMapGeoJSON(geometry, basemap)),
    }
  }
  if (Array.isArray(data.coordinates)) {
    return {
      ...rest,
      coordinates: convertCoordinateTree(data.coordinates, basemap),
    }
  }
  return data
}

// 计算任意 GeoJSON 对象的外包矩形范围 [[最小经度, 最小纬度], [最大经度, 最大纬度]]
export function computeGeoJSONBounds(geojson) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity

  function visitCoordinates(coords) {
    if (!Array.isArray(coords) || coords.length === 0) return
    if (typeof coords[0] === 'number') {
      const [lng, lat] = coords
      if (lng < minLng) minLng = lng
      if (lat < minLat) minLat = lat
      if (lng > maxLng) maxLng = lng
      if (lat > maxLat) maxLat = lat
      return
    }
    for (const child of coords) {
      visitCoordinates(child)
    }
  }

  function visitNode(node) {
    if (!node) return
    if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
      for (const feature of node.features) visitNode(feature)
      return
    }
    if (node.type === 'Feature') {
      visitNode(node.geometry)
      return
    }
    if (node.type === 'GeometryCollection' && Array.isArray(node.geometries)) {
      for (const geometry of node.geometries) visitNode(geometry)
      return
    }
    if (Array.isArray(node.coordinates)) {
      visitCoordinates(node.coordinates)
    }
  }

  visitNode(geojson)
  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return null
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ]
}
