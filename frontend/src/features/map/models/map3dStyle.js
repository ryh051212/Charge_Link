// 3D 建筑融合着色与地面功能区扇形拼盘计算模块（纯 JS，零 Vue/DOM 及第三方依赖）
import { POI_CATEGORIES } from './poiLayers.js'

export const BUILDING_COLOR_MODES = [
  { id: 'dominant_zone', label: '功能分区', description: '色相表示主导功能区，鲜明度随需求大小渐变' },
  { id: 'default', label: '白模', description: '高雅浅灰雕塑质感建筑白模' },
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

const CATEGORY_COLOR_MAP = new Map(
  POI_CATEGORIES.map(cat => [cat.id, cat]),
)

const METERS_PER_DEG_LAT = 111320
const LIGHT_BASE_BUILDING_RGB = [220, 227, 237] // #dce3ed 素雅建筑浅灰
const DARK_BASE_BUILDING_RGB = [37, 40, 50]     // #252832 暗夜建筑炭灰

export function createDefault3DConfig() {
  return {
    buildingsVisible: true,
    buildingColorMode: 'dominant_zone',
    buildingCustomColor: '#94a3b8',
    groundSectorsVisible: true,
    groundSectorsOpacity: 0.28,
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

// 计算建筑融合着色：色相由主导功能区决定，鲜明度由需求大小调制（高需求鲜亮、低需求素雅浅灰）
export function computeDemandFusedBuildingColor(detail, { darkMode = false } = {}) {
  const baseRgb = darkMode ? DARK_BASE_BUILDING_RGB : LIGHT_BASE_BUILDING_RGB
  const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
    ? detail.demandIndex
    : null
  if (demandIndex === null || demandIndex <= 0) {
    return rgbToHex(baseRgb)
  }

  const domRgb = getDominantCategoryRgb(detail)
  if (!domRgb) {
    return rgbToHex(baseRgb)
  }

  // 非线性提亮曲线：低需求柔和微染（~20%），中高需求清晰显色（~65%-96%）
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

// 生成从 startAngle 到 endAngle 的光滑扇形多边形（含投影经度修正，保证视觉为正圆扇形）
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

// 为每个六边形地面生成柔和扇形拼盘 GeoJSON：圆盘半径映射需求大小，扇形角度映射五类功能区占比
export function buildHexZoneSectorsGeoJSON(
  hexGridWgs84,
  demandSnapshot,
  selectedGridId = '',
) {
  const empty = { type: 'FeatureCollection', features: [] }
  if (!Array.isArray(hexGridWgs84?.features) || hexGridWgs84.features.length === 0) {
    return empty
  }

  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const byId = demandSnapshot?.byGridId || {}
  const sideLengthM = Number(hexGridWgs84?.metadata?.sideLengthM) || 600
  const maxRadiusM = sideLengthM * 0.72

  const features = []
  for (const hexFeat of hexGridWgs84.features) {
    const gridId = hexFeat?.properties?.gridId
    if (!gridId) continue
    const center = extractFeatureCenter(hexFeat)
    if (!center) continue

    const detail = (detailsMap ? detailsMap.get(gridId) : null) || byId[gridId] || null
    const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
      ? detail.demandIndex
      : null

    // 严格区分 null 缺失与 0 已知零值：缺失或零需求不绘制彩色功能扇形
    if (demandIndex === null || demandIndex <= 0) continue

    const isSelected = Boolean(selectedGridId && gridId === selectedGridId)
    const norm = Math.max(0, Math.min(1, demandIndex / 100))
    // 需求越大，地面功能饼盘越舒展（半径在 32% ~ 72% 边长间平滑过渡）
    const radiusM = sideLengthM * (0.32 + Math.pow(norm, 0.7) * 0.4)
    const finalRadiusM = Math.min(maxRadiusM, isSelected ? radiusM * 1.06 : radiusM)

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

    // 从正上方（12 点钟方向）顺时针切分扇形
    let angleCursor = Math.PI / 2
    for (let i = 0; i < activeSegments.length; i++) {
      const seg = activeSegments[i]
      const ratio = seg.weight / totalWeight
      const sweep = ratio * Math.PI * 2
      const nextAngle = i === activeSegments.length - 1
        ? (Math.PI / 2) - Math.PI * 2
        : angleCursor - sweep
      const ring = buildGroundSectorRing(center[0], center[1], finalRadiusM, nextAngle, angleCursor)

      features.push({
        type: 'Feature',
        properties: {
          gridId,
          categoryId: seg.id,
          categoryLabel: seg.label,
          sharePercent: Number((ratio * 100).toFixed(1)),
          demandIndex,
          color: seg.color,
          isSelected,
        },
        geometry: { type: 'Polygon', coordinates: [ring] },
      })
      angleCursor = nextAngle
    }
  }

  return { type: 'FeatureCollection', features }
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
  const merged = { ...createDefault3DConfig(), ...config }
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
        ? computeDemandFusedBuildingColor(detail, { darkMode })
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
  { darkMode = false } = {},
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
