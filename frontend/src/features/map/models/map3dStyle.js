// 3D 城市建模外观、建筑分区着色与地面功能饼盘高亮计算模块（纯 JS，零 Vue/DOM 及第三方依赖）
import { POI_CATEGORIES } from './poiLayers.js'

export const BUILDING_COLOR_MODES = [
  { id: 'building_fz', label: '建模分区', description: '按建模文件每栋建筑实测功能分区 (fz) 精准着色' },
  { id: 'dominant_zone', label: '需求融色', description: '色相表主导功能区，鲜明度随网格需求大小渐变' },
  { id: 'default', label: '素雅白模', description: '高雅浅灰/暗夜雕塑质感白模' },
  { id: 'custom', label: '自定义色', description: '统一使用自定义建筑颜色' },
]

export const BUILDING_PRESET_COLORS = [
  { id: 'porcelain', label: '素白', color: '#e2e8f0' },
  { id: 'sand', label: '暖砂', color: '#e7d5be' },
  { id: 'slate', label: '青灰', color: '#94a3b8' },
  { id: 'cobalt', label: '靛蓝', color: '#3b82f6' },
  { id: 'amber', label: '琥珀', color: '#f59e0b' },
  { id: 'teal', label: '青碧', color: '#0d9488' },
]

// 对应 08_魏都区3D城市建模 资产文件的可视化图层清单
export const CITY3D_MODEL_LAYER_ITEMS = [
  { key: 'buildings', label: '实测建筑', meta: '37,071 栋' },
  { key: 'landmarks', label: '特色地标', meta: '14 座精模' },
  { key: 'roads', label: '矢量路网', meta: '2,253 路' },
  { key: 'roadLabels', label: '道路注记', meta: '97 路名' },
  { key: 'water', label: '河湖水系', meta: '86 水体' },
  { key: 'landuse', label: '绿地用地', meta: '408 地块' },
  { key: 'maskBoundary', label: '边界遮罩', meta: '魏都范围' },
  { key: 'stations3D', label: '3D 充电站', meta: '实时车位' },
]

// 建模文件 buildings_all.geojson 的 fz 字段到 5 类功能区及配色的映射
export const BUILDING_FZ_TO_CATEGORY = {
  residential: 'residential',
  work_ind: 'work',
  commercial: 'commercial',
  leisure_park: 'leisure',
  public_edu: 'public_service',
  parking_hub: 'public_service',
}

const BUILDING_FZ_COLORS = {
  residential: '#8b7ce0',
  work_ind: '#4a8cd4',
  commercial: '#ea9540',
  leisure_park: '#28ab90',
  public_edu: '#d86f94',
  parking_hub: '#38bdf8',
}

const CATEGORY_COLOR_MAP = new Map(
  POI_CATEGORIES.map(cat => [cat.id, cat]),
)

const METERS_PER_DEG_LAT = 111320
const LIGHT_BASE_BUILDING_RGB = [220, 227, 237] // #dce3ed
const DARK_BASE_BUILDING_RGB = [37, 40, 50]     // #252832

export function createDefault3DConfig() {
  return {
    buildingColorMode: 'dominant_zone',
    buildingCustomColor: '#94a3b8',
    buildingHeightFactor: 1.0,
    buildingOpacity: 0.92,
    landmarkOriginalColor: true,
    groundSectorsVisible: true,
    groundSectorsOpacity: 0.28,
    groundSectorsScale: 1.0,
    highlightedZoneId: '',
    sunAzimuth: 195,
    modelLayers: {
      buildings: true,
      landmarks: true,
      roads: true,
      roadLabels: true,
      water: true,
      landuse: true,
      maskBoundary: true,
      stations3D: true,
    },
  }
}

export function merge3DConfig(rawConfig = {}) {
  const defaults = createDefault3DConfig()
  return {
    ...defaults,
    ...(rawConfig || {}),
    modelLayers: {
      ...defaults.modelLayers,
      ...(rawConfig?.modelLayers || {}),
    },
  }
}

export function hexToRgb(hex) {
  if (typeof hex !== 'string') return [148, 163, 184]
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [148, 163, 184]
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

export function rgbToHex(rgb) {
  const toHex = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${toHex(rgb[0] ?? 0)}${toHex(rgb[1] ?? 0)}${toHex(rgb[2] ?? 0)}`
}

export function lerpRgb(fromRgb, toRgb, ratio) {
  const t = Math.max(0, Math.min(1, Number(ratio) || 0))
  return [
    Math.round(fromRgb[0] + (toRgb[0] - fromRgb[0]) * t),
    Math.round(fromRgb[1] + (toRgb[1] - fromRgb[1]) * t),
    Math.round(fromRgb[2] + (toRgb[2] - fromRgb[2]) * t),
  ]
}

export function darkenRgb(rgb, factor = 0.82) {
  return [
    Math.round((rgb[0] ?? 0) * factor),
    Math.round((rgb[1] ?? 0) * factor),
    Math.round((rgb[2] ?? 0) * factor),
  ]
}

export function lightenRgb(rgb, ratio = 0.14) {
  return [
    Math.round((rgb[0] ?? 0) + (255 - (rgb[0] ?? 0)) * ratio),
    Math.round((rgb[1] ?? 0) + (255 - (rgb[1] ?? 0)) * ratio),
    Math.round((rgb[2] ?? 0) + (255 - (rgb[2] ?? 0)) * ratio),
  ]
}

function getDominantCategoryRgb(detail) {
  const domId = detail?.dominantZone?.id
  if (domId && CATEGORY_COLOR_MAP.has(domId)) {
    return hexToRgb(CATEGORY_COLOR_MAP.get(domId).color)
  }
  const colorStr = detail?.dominantZone?.color
  return colorStr ? hexToRgb(colorStr) : null
}

// 计算建筑需求融合着色：色相由主导功能区决定，鲜明度由需求大小调制；支持单功能区聚焦高亮
export function computeDemandFusedBuildingColor(
  detail,
  { darkMode = false, highlightedZoneId = '' } = {},
) {
  const baseRgb = darkMode ? DARK_BASE_BUILDING_RGB : LIGHT_BASE_BUILDING_RGB
  const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
    ? detail.demandIndex
    : null
  if (demandIndex === null || demandIndex <= 0) {
    return rgbToHex(baseRgb)
  }

  const domId = detail?.dominantZone?.id || ''
  if (highlightedZoneId) {
    // 聚焦某功能区时，根据该功能区在格内的占比点亮建筑，其余淡化为素雅底色
    const breakdown = Array.isArray(detail?.categoryBreakdown) ? detail.categoryBreakdown : []
    const matched = breakdown.find(item => item?.id === highlightedZoneId)
    const share = typeof matched?.sharePercent === 'number' ? matched.sharePercent / 100 : 0
    if (share <= 0 && domId !== highlightedZoneId) {
      return rgbToHex(baseRgb)
    }
    const targetHex = CATEGORY_COLOR_MAP.get(highlightedZoneId)?.color
    if (!targetHex) return rgbToHex(baseRgb)
    const intensity = Math.max(0.32, Math.min(0.98, 0.28 + share * 0.7))
    return rgbToHex(lerpRgb(baseRgb, hexToRgb(targetHex), intensity))
  }

  const domRgb = getDominantCategoryRgb(detail)
  if (!domRgb) {
    return rgbToHex(baseRgb)
  }

  const norm = Math.max(0, Math.min(1, demandIndex / 100))
  const intensity = 0.18 + Math.pow(norm, 0.78) * 0.78
  const targetRgb = darkMode ? lightenRgb(domRgb, 0.08) : domRgb
  return rgbToHex(lerpRgb(baseRgb, targetRgb, intensity))
}

function extractFeatureCenter(feature) {
  const pLng = feature?.properties?.centerLng
  const pLat = feature?.properties?.centerLat
  if (typeof pLng === 'number' && typeof pLat === 'number' && Number.isFinite(pLng) && Number.isFinite(pLat)) {
    return [pLng, pLat]
  }
  const ring = feature?.geometry?.coordinates?.[0]
  if (!Array.isArray(ring) || ring.length < 4) return null
  const count = ring.length - 1
  let sumLng = 0
  let sumLat = 0
  for (let i = 0; i < count; i++) {
    sumLng += ring[i][0]
    sumLat += ring[i][1]
  }
  return [sumLng / count, sumLat / count]
}

// 生成从 startAngle 到 endAngle 的光滑扇形多边形（含投影经度修正）
export function buildGroundSectorRing(centerLng, centerLat, radiusM, startAngle, endAngle) {
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180))
  const dLat = radiusM / METERS_PER_DEG_LAT
  const dLng = radiusM / (METERS_PER_DEG_LAT * cosLat)
  const sweep = endAngle - startAngle
  const isFullCircle = sweep >= Math.PI * 2 - 1e-4
  const steps = Math.max(4, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 32))

  const ring = []
  if (!isFullCircle) {
    ring.push([Number(centerLng.toFixed(6)), Number(centerLat.toFixed(6))])
  }
  for (let i = 0; i <= steps; i++) {
    const angle = startAngle + (sweep * i) / steps
    ring.push([
      Number((centerLng + Math.cos(angle) * dLng).toFixed(6)),
      Number((centerLat + Math.sin(angle) * dLat).toFixed(6)),
    ])
  }
  if (!isFullCircle) {
    ring.push([Number(centerLng.toFixed(6)), Number(centerLat.toFixed(6))])
  } else if (ring.length > 0) {
    ring[ring.length - 1] = ring[0]
  }
  return ring
}

// 为每个六边形地面生成柔和扇形拼盘与选中饼盘发光外环
export function buildHexZoneSectorsGeoJSON(
  hexGridWgs84,
  demandSnapshot,
  selectedGridId = '',
  { scale = 1.0, highlightedZoneId = '' } = {},
) {
  const empty = {
    sectors: { type: 'FeatureCollection', features: [] },
    selectedHalo: { type: 'FeatureCollection', features: [] },
  }
  if (!Array.isArray(hexGridWgs84?.features) || hexGridWgs84.features.length === 0) {
    return empty
  }

  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const byId = demandSnapshot?.byGridId || {}
  const sideLengthM = Number(hexGridWgs84?.metadata?.sideLengthM) || 600
  const safeScale = Math.max(0.55, Math.min(1.45, Number(scale) || 1.0))
  const maxRadiusM = sideLengthM * 0.84

  const sectorFeatures = []
  const haloFeatures = []

  for (const hexFeat of hexGridWgs84.features) {
    const gridId = hexFeat?.properties?.gridId
    if (!gridId) continue
    const center = extractFeatureCenter(hexFeat)
    if (!center) continue

    const detail = (detailsMap ? detailsMap.get(gridId) : null) || byId[gridId] || null
    const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
      ? detail.demandIndex
      : null

    if (demandIndex === null || demandIndex <= 0) continue

    const isSelected = Boolean(selectedGridId && gridId === selectedGridId)
    const norm = Math.max(0, Math.min(1, demandIndex / 100))
    const rawRadiusM = sideLengthM * (0.3 + Math.pow(norm, 0.7) * 0.38) * safeScale
    const finalRadiusM = Math.min(maxRadiusM, isSelected ? rawRadiusM * 1.08 : rawRadiusM)

    const breakdown = Array.isArray(detail?.categoryBreakdown) ? detail.categoryBreakdown : []
    const activeSegments = []
    let totalWeight = 0

    for (const cat of POI_CATEGORIES) {
      const item = breakdown.find(row => row?.id === cat.id)
      const weight = typeof item?.sharePercent === 'number' && item.sharePercent > 0
        ? item.sharePercent
        : (typeof item?.count === 'number' && item.count > 0 ? item.count : 0)
      if (weight > 0) {
        activeSegments.push({
          id: cat.id,
          label: cat.label,
          color: item?.color || cat.color,
          weight,
        })
        totalWeight += weight
      }
    }

    if (activeSegments.length === 0 || totalWeight <= 0) continue

    if (isSelected) {
      const haloRing = buildGroundSectorRing(center[0], center[1], finalRadiusM * 1.04, 0, Math.PI * 2)
      haloFeatures.push({
        type: 'Feature',
        properties: { gridId, demandIndex },
        geometry: { type: 'Polygon', coordinates: [haloRing] },
      })
    }

    let angleCursor = Math.PI / 2
    for (let i = 0; i < activeSegments.length; i++) {
      const seg = activeSegments[i]
      const ratio = seg.weight / totalWeight
      const sweep = ratio * Math.PI * 2
      const nextAngle = i === activeSegments.length - 1
        ? (Math.PI / 2) - Math.PI * 2
        : angleCursor - sweep
      const ring = buildGroundSectorRing(center[0], center[1], finalRadiusM, nextAngle, angleCursor)

      const isZoneHit = Boolean(highlightedZoneId && seg.id === highlightedZoneId)
      const isZoneDimmed = Boolean(highlightedZoneId && seg.id !== highlightedZoneId)
      const baseColor = seg.color
      const displayColor = isZoneHit
        ? rgbToHex(lightenRgb(hexToRgb(baseColor), 0.12))
        : (isSelected ? rgbToHex(lightenRgb(hexToRgb(baseColor), 0.08)) : baseColor)

      sectorFeatures.push({
        type: 'Feature',
        properties: {
          gridId,
          categoryId: seg.id,
          categoryLabel: seg.label,
          sharePercent: Number((ratio * 100).toFixed(1)),
          demandIndex,
          color: displayColor,
          isSelected,
          isZoneHit,
          isZoneDimmed,
        },
        geometry: { type: 'Polygon', coordinates: [ring] },
      })
      angleCursor = nextAngle
    }
  }

  return {
    sectors: { type: 'FeatureCollection', features: sectorFeatures },
    selectedHalo: { type: 'FeatureCollection', features: haloFeatures },
  }
}

// 为 MapLibre GL 3D 沙盘合成带实时需求指数与建筑需求融合着色的六边形 GeoJSON
export function enrichHexGridFor3D(
  hexGridWgs84,
  demandSnapshot,
  config = {},
  { darkMode = false } = {},
) {
  if (!Array.isArray(hexGridWgs84?.features) || hexGridWgs84.features.length === 0) {
    return null
  }
  const merged = merge3DConfig(config)
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const byId = demandSnapshot?.byGridId || {}
  const fallbackColor = rgbToHex(darkMode ? DARK_BASE_BUILDING_RGB : LIGHT_BASE_BUILDING_RGB)

  return {
    type: 'FeatureCollection',
    features: hexGridWgs84.features.map(feat => {
      const gid = feat?.properties?.gridId || ''
      const detail = (gid && detailsMap ? detailsMap.get(gid) : null) || (gid ? byId[gid] : null)
      const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
        ? detail.demandIndex
        : null

      const buildingColor = merged.buildingColorMode === 'dominant_zone'
        ? computeDemandFusedBuildingColor(detail, {
            darkMode,
            highlightedZoneId: merged.highlightedZoneId,
          })
        : fallbackColor

      return {
        ...feat,
        properties: {
          ...feat.properties,
          demandIndex,
          buildingColor,
        },
      }
    }),
  }
}

// 生成 MapLibre GL `city-buildings-3d` 图层的 `fill-extrusion-color` 表达式
export function buildMapLibreBuildingColorExpression(
  enrichedHexGeojson,
  mode = 'default',
  customColor = '#94a3b8',
  { darkMode = false, highlightedZoneId = '' } = {},
) {
  const fallbackColor = rgbToHex(darkMode ? DARK_BASE_BUILDING_RGB : LIGHT_BASE_BUILDING_RGB)

  if (mode === 'default') {
    return darkMode
      ? [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
          4, '#1b1d24',
          16, '#23262f',
          30, '#2c303a',
          56, '#363b47',
        ]
      : [
          'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
          4, '#d7dee7',
          16, '#e2e8f0',
          30, '#ebeff5',
          56, '#f4f7fb',
        ]
  }

  if (mode === 'custom') {
    const baseRgb = hexToRgb(customColor)
    const darker = rgbToHex(darkenRgb(baseRgb, 0.84))
    const lighter = rgbToHex(lightenRgb(baseRgb, 0.16))
    return [
      'interpolate', ['linear'], ['coalesce', ['get', 'h'], 10],
      4, darker,
      24, rgbToHex(baseRgb),
      56, lighter,
    ]
  }

  // 直接按 08_魏都区3D城市建模/buildings_all.geojson 每栋建筑实测 fz 字段逐栋着色
  if (mode === 'building_fz') {
    const dimColor = darkMode ? '#1e2028' : '#dde3ec'
    const expr = ['match', ['coalesce', ['get', 'fz'], '']]
    for (const [fzKey, hexColor] of Object.entries(BUILDING_FZ_COLORS)) {
      const mappedCat = BUILDING_FZ_TO_CATEGORY[fzKey]
      if (highlightedZoneId && mappedCat !== highlightedZoneId) {
        expr.push(fzKey, dimColor)
      } else {
        const finalHex = highlightedZoneId
          ? rgbToHex(lightenRgb(hexToRgb(hexColor), 0.08))
          : (darkMode ? hexColor : rgbToHex(lerpRgb(LIGHT_BASE_BUILDING_RGB, hexToRgb(hexColor), 0.72)))
        expr.push(fzKey, finalHex)
      }
    }
    expr.push(fallbackColor)
    return expr
  }

  const features = Array.isArray(enrichedHexGeojson?.features) ? enrichedHexGeojson.features : []
  if (features.length === 0) {
    return fallbackColor
  }

  const seen = new Set()
  const expr = ['match', ['coalesce', ['get', 'gridId'], '']]
  for (const feat of features) {
    const gid = feat?.properties?.gridId
    const color = feat?.properties?.buildingColor
    if (gid && color && !seen.has(gid)) {
      seen.add(gid)
      expr.push(gid, color)
    }
  }
  if (expr.length <= 2) {
    return fallbackColor
  }
  expr.push(fallbackColor)
  return expr
}

// 用六边形包围盒预筛选 + 射线法，为全城 3D 建筑物 GeoJSON 批量标注所属 gridId
export function tagBuildingsWithHexGridId(buildingsGeojson, hexGridWgs84) {
  const bFeatures = Array.isArray(buildingsGeojson?.features) ? buildingsGeojson.features : []
  const hFeatures = Array.isArray(hexGridWgs84?.features) ? hexGridWgs84.features : []
  if (bFeatures.length === 0 || hFeatures.length === 0) return buildingsGeojson

  const hexBoxes = []
  for (const hFeat of hFeatures) {
    const gid = hFeat?.properties?.gridId
    const ring = hFeat?.geometry?.coordinates?.[0]
    if (!gid || !Array.isArray(ring) || ring.length < 4) continue
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const pt of ring) {
      if (pt[0] < minX) minX = pt[0]
      if (pt[0] > maxX) maxX = pt[0]
      if (pt[1] < minY) minY = pt[1]
      if (pt[1] > maxY) maxY = pt[1]
    }
    hexBoxes.push({ gid, ring, minX, minY, maxX, maxY })
  }

  const pointInRing = (px, py, ring) => {
    let inside = false
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0]
      const yi = ring[i][1]
      const xj = ring[j][0]
      const yj = ring[j][1]
      if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)) {
        inside = !inside
      }
    }
    return inside
  }

  const taggedFeatures = bFeatures.map(bFeat => {
    if (bFeat?.properties?.gridId) return bFeat
    const geom = bFeat?.geometry
    const firstRing = geom?.type === 'Polygon'
      ? geom.coordinates?.[0]
      : (geom?.type === 'MultiPolygon' ? geom.coordinates?.[0]?.[0] : null)
    const sample = Array.isArray(firstRing) && firstRing.length > 0 ? firstRing[0] : null
    if (!sample) return bFeat

    const px = sample[0]
    const py = sample[1]
    let matchedGid = ''
    for (const box of hexBoxes) {
      if (px < box.minX || px > box.maxX || py < box.minY || py > box.maxY) continue
      if (pointInRing(px, py, box.ring)) {
        matchedGid = box.gid
        break
      }
    }
    if (!matchedGid) return bFeat
    return {
      ...bFeat,
      properties: {
        ...bFeat.properties,
        gridId: matchedGid,
      },
    }
  })

  return {
    ...buildingsGeojson,
    features: taggedFeatures,
  }
}

// 约束 3D 大倾角下的 MapLibre getBounds 远地平线发散，使其精准反映眼前真实 3D 街区视野框
export function clamp3DViewportBounds(rawBounds, centerLngLat, zoom = 15) {
  if (!Array.isArray(rawBounds) || rawBounds.length < 4) return null
  const [rawW, rawS, rawE, rawN] = rawBounds.map(Number)
  if (![rawW, rawS, rawE, rawN].every(Number.isFinite)) return null

  const cLng = Number(centerLngLat?.[0])
  const cLat = Number(centerLngLat?.[1])
  if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) {
    return [rawW, rawS, rawE, rawN]
  }

  // 按当前缩放层级限制单侧最大半跨度（度），避免 60° 俯仰角远端地平线把整个城市全包进来
  const safeZoom = Math.max(11, Math.min(20, Number(zoom) || 15))
  const maxHalfLat = Math.max(0.0025, Math.min(0.065, 0.045 / Math.pow(2, Math.max(0, safeZoom - 12.2))))
  const maxHalfLng = maxHalfLat * 1.25

  const west = Math.max(rawW, cLng - maxHalfLng)
  const east = Math.min(rawE, cLng + maxHalfLng)
  const south = Math.max(rawS, cLat - maxHalfLat)
  const north = Math.min(rawN, cLat + maxHalfLat)
  if (west >= east || south >= north) {
    return [cLng - maxHalfLng, cLat - maxHalfLat, cLng + maxHalfLng, cLat + maxHalfLat]
  }
  return [
    Number(west.toFixed(6)),
    Number(south.toFixed(6)),
    Number(east.toFixed(6)),
    Number(north.toFixed(6)),
  ]
}

// 筛选当前 3D 视野范围内的充电站，并单独提取当前选中的充电站
export function filterStationsInViewport(stations, bounds, selectedStationId = '') {
  const list = Array.isArray(stations) ? stations : []
  const hasBounds = Array.isArray(bounds) && bounds.length >= 4 && bounds.every(Number.isFinite)
  const [west, south, east, north] = hasBounds ? bounds : [-180, -90, 180, 90]
  const selId = selectedStationId ? String(selectedStationId) : ''

  const inViewStations = []
  let selectedStation = null

  for (const st of list) {
    const lng = Number(st?.lng ?? st?.coordinates?.[0])
    const lat = Number(st?.lat ?? st?.coordinates?.[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue

    const idStr = String(st?.id ?? st?.stationId ?? '')
    const isSelected = Boolean(selId && idStr === selId)
    if (isSelected) {
      selectedStation = { ...st, id: idStr, lng, lat }
    }

    if (!hasBounds || (lng >= west && lng <= east && lat >= south && lat <= north)) {
      inViewStations.push({ ...st, id: idStr, lng, lat, isSelected })
    }
  }

  return { inViewStations, selectedStation }
}
