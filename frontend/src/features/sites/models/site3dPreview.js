// 拟建充电站 1km 局部 3D 实景踏勘纯几何模型（零 DOM 依赖，全部输出 WGS84 GeoJSON）：
// 1. 按站型与枪数参数化生成多层 3D 充电站构造：硬化地坪、逐台充电桩体、光伏钢结构雨棚、支撑立柱与箱变配电房；
// 2. 生成 1km 踏勘范围圆环、建设所在六边形高亮边界与指向主减压方向的地面导流线。

import { computeStationConfigMetrics } from './siteSelection.js'

const METERS_PER_DEG_LAT = 111200
const METERS_PER_DEG_LNG = 92200

// 以中心经纬度为原点，将局部米坐标 (dx, dy) 按角度 headingDeg 旋转后转为 WGS84 坐标
function localMetersToLngLat(center, dxMeters, dyMeters, headingRad = 0) {
  const cosH = Math.cos(headingRad)
  const sinH = Math.sin(headingRad)
  const rx = dxMeters * cosH - dyMeters * sinH
  const ry = dxMeters * sinH + dyMeters * cosH
  return [
    Number((center[0] + rx / METERS_PER_DEG_LNG).toFixed(7)),
    Number((center[1] + ry / METERS_PER_DEG_LAT).toFixed(7)),
  ]
}

function buildLocalRectPolygon(center, cx, cy, widthM, depthM, headingRad = 0) {
  const hw = widthM / 2
  const hd = depthM / 2
  const ring = [
    localMetersToLngLat(center, cx - hw, cy - hd, headingRad),
    localMetersToLngLat(center, cx + hw, cy - hd, headingRad),
    localMetersToLngLat(center, cx + hw, cy + hd, headingRad),
    localMetersToLngLat(center, cx - hw, cy + hd, headingRad),
  ]
  ring.push(ring[0])
  return { type: 'Polygon', coordinates: [ring] }
}

// 参数化生成拟建充电站的多层 3D 建筑体块（适配 MapLibre fill-extrusion-base / fill-extrusion-height）
export function buildProposedStation3DGeoJSON({
  coordinates,
  stationConfig = null,
  headingDeg = 12,
  stationLabel = 'P1',
} = {}) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    return { type: 'FeatureCollection', features: [] }
  }
  const lng = Number(coordinates[0])
  const lat = Number(coordinates[1])
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    return { type: 'FeatureCollection', features: [] }
  }

  const center = [lng, lat]
  const cfg = computeStationConfigMetrics(stationConfig || {})
  const gunCount = Math.max(2, Math.min(36, Math.round(cfg.gunCount || 10)))
  const headingRad = (headingDeg * Math.PI) / 180

  // 按枪数自动决定单排（≤6 枪）或双排对称布局（>6 枪）
  const rows = gunCount > 6 ? 2 : 1
  const perRow = Math.ceil(gunCount / rows)
  const bayPitchM = 3.2
  const canopyLenM = Math.max(12, perRow * bayPitchM + 4.5)
  const canopyWidM = rows === 2 ? 15.5 : 8.5
  const padLenM = canopyLenM + 9.5
  const padWidM = canopyWidM + 7.0
  const features = []

  // 1. 硬化场地地坪基座（0 → 0.35m）
  features.push({
    type: 'Feature',
    properties: {
      part: 'pad',
      label: `${stationLabel} 站区硬化地坪`,
      base: 0,
      height: 0.35,
      color: '#cbd5e1',
    },
    geometry: buildLocalRectPolygon(center, 0, 0, padLenM, padWidM, headingRad),
  })

  // 2. 车位标线高亮岛（0.35 → 0.52m）
  features.push({
    type: 'Feature',
    properties: {
      part: 'bay_island',
      label: '充电车位区',
      base: 0.35,
      height: 0.52,
      color: '#dbeafe',
    },
    geometry: buildLocalRectPolygon(center, -1.2, 0, canopyLenM - 1.2, canopyWidM - 1.8, headingRad),
  })

  // 3. 逐台 3D 充电桩体（0.52 → 2.45m，双排居中对称排布）
  const rowOffsetsY = rows === 2 ? [-2.1, 2.1] : [0]
  let createdGuns = 0
  for (let r = 0; r < rows; r += 1) {
    const cy = rowOffsetsY[r]
    const rowGuns = r === 0 ? Math.ceil(gunCount / rows) : (gunCount - createdGuns)
    const startX = -1.2 - ((rowGuns - 1) * bayPitchM) / 2
    for (let i = 0; i < rowGuns; i += 1) {
      const cx = startX + i * bayPitchM
      features.push({
        type: 'Feature',
        properties: {
          part: 'charger',
          label: `${cfg.gunPowerKw}kW 充电桩 #${createdGuns + 1}`,
          base: 0.52,
          height: 2.55,
          color: '#2563eb',
        },
        geometry: buildLocalRectPolygon(center, cx, cy, 0.9, 0.65, headingRad),
      })
      createdGuns += 1
    }
  }

  // 4. 钢结构立柱（0.35 → 4.55m）
  const pillarCount = Math.max(2, Math.min(5, Math.ceil(canopyLenM / 8) + 1))
  const pillarStartX = -1.2 - (canopyLenM - 4.2) / 2
  const pillarStepX = pillarCount > 1 ? (canopyLenM - 4.2) / (pillarCount - 1) : 0
  for (let i = 0; i < pillarCount; i += 1) {
    const px = pillarStartX + i * pillarStepX
    features.push({
      type: 'Feature',
      properties: {
        part: 'pillar',
        label: '钢构立柱',
        base: 0.35,
        height: 4.55,
        color: '#475569',
      },
      geometry: buildLocalRectPolygon(center, px, 0, 0.55, 0.55, headingRad),
    })
  }

  // 5. 光伏钢结构悬浮雨棚（4.55 → 5.15m，顶部深海光伏蓝）
  features.push({
    type: 'Feature',
    properties: {
      part: 'canopy',
      label: `${stationLabel} 光伏雨棚（${gunCount}枪 × ${cfg.gunPowerKw}kW）`,
      base: 4.55,
      height: 5.15,
      color: '#1d4ed8',
    },
    geometry: buildLocalRectPolygon(center, -1.2, 0, canopyLenM, canopyWidM, headingRad),
  })

  // 6. 顶棚光伏微边框亮点条（5.15 → 5.38m）
  features.push({
    type: 'Feature',
    properties: {
      part: 'solar_deck',
      label: '屋顶光伏阵列',
      base: 5.15,
      height: 5.38,
      color: '#0ea5e9',
    },
    geometry: buildLocalRectPolygon(center, -1.2, 0, canopyLenM - 1.4, canopyWidM - 1.4, headingRad),
  })

  // 7. 站侧预装式箱变配电房（0.35 → 3.2m）
  const xfX = -1.2 + canopyLenM / 2 + 3.2
  features.push({
    type: 'Feature',
    properties: {
      part: 'transformer',
      label: `箱式变电站（${cfg.gunCount * cfg.gunPowerKw}kW 级）`,
      base: 0.35,
      height: 3.2,
      color: '#0f766e',
    },
    geometry: buildLocalRectPolygon(center, xfX, 0, 3.6, 5.2, headingRad),
  })

  return {
    type: 'FeatureCollection',
    features,
  }
}

// 生成 1km 局部踏勘边界圆环 GeoJSON
export function buildLocalRadiusCircleGeoJSON(coordinates, radiusM = 1000, segments = 64) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    return { type: 'FeatureCollection', features: [] }
  }
  const ring = []
  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2
    ring.push([
      Number((coordinates[0] + (Math.cos(theta) * radiusM) / METERS_PER_DEG_LNG).toFixed(6)),
      Number((coordinates[1] + (Math.sin(theta) * radiusM) / METERS_PER_DEG_LAT).toFixed(6)),
    ])
  }
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { radiusM },
        geometry: { type: 'Polygon', coordinates: [ring] },
      },
    ],
  }
}

// 生成指向真正减轻充电压力方向的地面导流线与标签点 GeoJSON
export function buildDirectionGuides3DGeoJSON(localImpact) {
  if (!localImpact?.anchorCoords || !Array.isArray(localImpact.primaryDirections)) {
    return {
      lines: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    }
  }
  const origin = localImpact.anchorCoords
  const lineFeatures = []
  const labelFeatures = []

  localImpact.primaryDirections.forEach((dir, idx) => {
    if (!Array.isArray(dir.targetCoords) || dir.targetCoords.length < 2) return
    const midLng = (origin[0] + dir.targetCoords[0]) / 2
    const midLat = (origin[1] + dir.targetCoords[1]) / 2
    lineFeatures.push({
      type: 'Feature',
      properties: {
        key: dir.key,
        isTop: idx === 0,
        color: idx === 0 ? '#059669' : '#2563eb',
      },
      geometry: {
        type: 'LineString',
        coordinates: [origin, dir.targetCoords],
      },
    })
    labelFeatures.push({
      type: 'Feature',
      properties: {
        key: dir.key,
        text: `${dir.label} 减压 -${Math.round(dir.avgReliefPct)}%`,
        isTop: idx === 0,
      },
      geometry: {
        type: 'Point',
        coordinates: [midLng, midLat],
      },
    })
  })

  return {
    lines: { type: 'FeatureCollection', features: lineFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  }
}
