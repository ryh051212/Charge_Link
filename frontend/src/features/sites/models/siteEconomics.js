// 新增选址工程经济性与周边载体纯计算模块（零 Vue / DOM 依赖）：
// 单向依赖 siteConstants.js，供 siteSelection.js 及上层模块统一复用，杜绝循环依赖。

import {
  CIVIL_COST_WAN_PER_GUN,
  GRID_SIMULTANEITY_FACTOR,
  LAND_ACQUISITION_MODES,
  LINE_COST_WAN_PER_KM,
  STANDARD_TRANSFORMER_KVA,
  STATION_TIER_OPTIONS,
  WEIDU_CORE_LAT,
  WEIDU_CORE_LNG,
  ZONE_BASE_LAND_PRICE_PER_M2,
} from './siteConstants.js'

const METERS_PER_DEG_LAT = (Math.PI * 6371008.8) / 180

export function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function approxMetersBetween(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity
  const midLatRad = (((a[1] + b[1]) / 2) * Math.PI) / 180
  const dx = (a[0] - b[0]) * METERS_PER_DEG_LAT * Math.max(0.1, Math.cos(midLatRad))
  const dy = (a[1] - b[1]) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

// 选定站点后，基于真实高德 POI 查询周边地上公共停车场与地下车库/地下室载体（仅作选后查勘参考，不作前置过滤约束）
export function findNearbyParkingCarriers(coordsWgs84, rawPoisGeojson, radiusM = 450) {
  const empty = {
    searchRadiusM: radiusM,
    surfaceParkings: [],
    undergroundParkings: [],
    surfaceCount: 0,
    undergroundCount: 0,
    osmParkingCount: 0,
  }
  if (!Array.isArray(coordsWgs84) || coordsWgs84.length < 2) return empty
  const features = rawPoisGeojson?.features || []
  if (features.length === 0) return empty

  const [lng0, lat0] = coordsWgs84
  const cosLat = Math.cos((lat0 * Math.PI) / 180)
  const surface = []
  const underground = []

  for (const feat of features) {
    const props = feat?.properties || {}
    const coords = feat?.geometry?.coordinates
    if (!Array.isArray(coords) || coords.length < 2) continue
    const rawCat = String(props.raw_category || '')
    const name = String(props.name || '')
    if (!rawCat.includes('停车场') && !name.includes('停车场') && !name.includes('地下车库')) continue

    const dx = (coords[0] - lng0) * 111320 * cosLat
    const dy = (coords[1] - lat0) * 111320
    const distM = Math.round(Math.hypot(dx, dy))
    if (distM > radiusM) continue

    const isUnderground = name.includes('地下') || rawCat.includes('地下')
    const item = {
      id: String(props.id || props.source_id || `${name}_${distM}`),
      name: name || (isUnderground ? '地下停车场' : '公共停车场'),
      address: String(props.address || ''),
      distM,
      kind: isUnderground ? 'underground' : 'surface',
      coordinates: coords,
    }
    if (isUnderground) underground.push(item)
    else surface.push(item)
  }

  surface.sort((a, b) => a.distM - b.distM)
  underground.sort((a, b) => a.distM - b.distM)

  return {
    searchRadiusM: radiusM,
    surfaceParkings: surface.slice(0, 4),
    undergroundParkings: underground.slice(0, 4),
    surfaceCount: surface.length,
    undergroundCount: underground.length,
    osmParkingCount: 0,
  }
}

// 根据站点等级、充电枪数与单枪额定功率计算装机规模、S04 口径配变参考容量、建议场地面积与设备参考投入
export function computeStationConfigMetrics(raw = {}) {
  const preset = STATION_TIER_OPTIONS.find(t => t.key === raw?.tier) || STATION_TIER_OPTIONS[1]
  const gunCount = Math.max(2, Math.min(32, Math.round(Number(raw?.gunCount) || preset.defaultGunCount)))
  const rawPower = Number(raw?.gunPowerKw) || preset.defaultGunPowerKw
  const chargeMode = preset.chargeMode || 'dc'
  const allowedPowers = chargeMode === 'ac' ? [7] : [60, 120, 180, 240]
  const gunPowerKw = allowedPowers.reduce((best, cur) => (
    Math.abs(cur - rawPower) < Math.abs(best - rawPower) ? cur : best
  ), preset.defaultGunPowerKw)

  const dcGunCount = chargeMode === 'ac' ? 0 : (chargeMode === 'mixed' ? Math.ceil(gunCount / 2) : gunCount)
  const acGunCount = chargeMode === 'ac' ? gunCount : (chargeMode === 'mixed' ? Math.floor(gunCount / 2) : 0)
  const totalPowerKw = dcGunCount * gunPowerKw + acGunCount * 7
  const rawKva = (totalPowerKw * GRID_SIMULTANEITY_FACTOR) / 0.9
  const transformerKva = STANDARD_TRANSFORMER_KVA.find(v => v >= rawKva) || Math.ceil(rawKva / 500) * 500
  const requiredAreaM2 = Math.max(preset.minAreaM2, Math.round(gunCount * 32 + 40))
  const unitDcCostWan = gunPowerKw <= 60 ? 4.2 : (gunPowerKw <= 120 ? 7.2 : (gunPowerKw <= 180 ? 9.8 : 12.8))
  const unitAcCostWan = 0.65
  const equipmentCostWan = roundTo(dcGunCount * unitDcCostWan + acGunCount * unitAcCostWan + transformerKva * 0.032, 1)

  return {
    tier: preset.key,
    tierLabel: preset.label,
    chargeMode,
    gunCount,
    dcGunCount,
    acGunCount,
    gunPowerKw,
    totalPowerKw,
    transformerKva,
    requiredAreaM2,
    equipmentCostWan,
  }
}

function approxKmToWeiduCore(coords) {
  if (!Array.isArray(coords) || coords.length < 2) return 3
  const dx = (coords[0] - WEIDU_CORE_LNG) * 92.2
  const dy = (coords[1] - WEIDU_CORE_LAT) * 111.2
  return Math.hypot(dx, dy)
}

// 统一估算任意候选场地的透明情景参考地价（元/㎡）与地价性价比标签（若已有后端轮廓估值则直接沿用）
export function estimateCandidateLandEconomics(candidate, gridDetail = null) {
  if (typeof candidate?.estimatedLandPricePerM2 === 'number' && Number.isFinite(candidate.estimatedLandPricePerM2)) {
    return {
      estimatedLandPricePerM2: candidate.estimatedLandPricePerM2,
      landPriceTier: candidate.landPriceTier || (candidate.estimatedLandPricePerM2 <= 2000 ? '偏低' : (candidate.estimatedLandPricePerM2 <= 2750 ? '适中' : '偏高')),
      costPerformanceLabel: candidate.costPerformanceLabel || (candidate.estimatedLandPricePerM2 <= 2350 ? '地价高性价比' : '性价比适中'),
      landUseContext: candidate.landUseContext || gridDetail?.dominantZone || '综合用地',
    }
  }
  const basePrice = ZONE_BASE_LAND_PRICE_PER_M2[candidate?.zoneId] ?? 2150
  const distKm = approxKmToWeiduCore(candidate?.coordinates)
  const distFactor = Math.max(0.86, Math.min(1.12, 1.12 - distKm * 0.045))
  const roadDist = typeof candidate?.snapDistM === 'number' ? candidate.snapDistM : 85
  const roadFactor = roadDist <= 65 ? 1.04 : (roadDist <= 140 ? 1.0 : 0.94)
  const hasParking = candidate?.sourceType === 'amap_parking_poi' || Boolean(candidate?.nearbyParking)
  const parkingFactor = hasParking ? 0.86 : 1.0
  const landUseContext = gridDetail?.dominantZone || (hasParking ? '公共停车设施' : '综合用地')
  const useFactor = String(landUseContext).includes('商') ? 1.08 : (String(landUseContext).includes('郊') ? 0.9 : 1.0)

  const estimatedLandPricePerM2 = Math.round((basePrice * distFactor * roadFactor * parkingFactor * useFactor) / 50) * 50
  const landPriceTier = estimatedLandPricePerM2 <= 2000
    ? '偏低'
    : (estimatedLandPricePerM2 <= 2750 ? '适中' : '偏高')
  const costPerformanceLabel = (estimatedLandPricePerM2 <= 2150 || (hasParking && estimatedLandPricePerM2 <= 2650))
    ? '地价高性价比'
    : (estimatedLandPricePerM2 >= 3100 && !hasParking ? '地价偏高' : '性价比适中')

  return {
    estimatedLandPricePerM2,
    landPriceTier,
    costPerformanceLabel,
    landUseContext,
  }
}

export function findNearestSubstationInfo(coordinates, substations = []) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null
  const list = Array.isArray(substations)
    ? substations
    : (Array.isArray(substations?.features) ? substations.features : [])
  if (list.length === 0) return null

  let best = null
  for (const item of list) {
    const coords = Array.isArray(item)
      ? item
      : (item?.geometry?.coordinates || item?.coordinates)
    if (!Array.isArray(coords) || coords.length < 2) continue
    const distM = approxMetersBetween(coordinates, coords)
    if (!Number.isFinite(distM)) continue
    if (!best || distM < best.distM) {
      const props = item?.properties || item || {}
      const kv = Number(props.voltage_kv_max) || null
      const kvText = kv ? `${kv}kV` : '10kV+'
      const roadHint = typeof props.nearest_roads_hint === 'string'
        ? props.nearest_roads_hint.split('、')[0]
        : ''
      const name = props.name || (roadHint ? `${kvText} 变电站（${roadHint}）` : `${kvText} 变电站`)
      best = {
        name,
        voltageKv: kv,
        coordinates: [Number(coords[0]), Number(coords[1])],
        distM: Math.round(distM),
        distKm: roundTo(distM / 1000, 2),
      }
    }
  }
  if (!best) return null
  return {
    ...best,
    lineCostWan: roundTo(Math.max(4, best.distKm * LINE_COST_WAN_PER_KM), 1),
  }
}

/** 统一计算单站 5 项 CAPEX 明细，供求解器预算约束与建后回本看板共用。 */
export function estimateCandidateCapexBreakdown({
  candidate,
  stationConfig = null,
  landMode = 'coop',
  substations = [],
} = {}) {
  const cfg = computeStationConfigMetrics(candidate?.stationConfig || stationConfig || {})
  const landEcon = estimateCandidateLandEconomics(candidate)
  const modeMeta = LAND_ACQUISITION_MODES.find(m => m.key === landMode) || LAND_ACQUISITION_MODES[0]
  const nearestSubstation = findNearestSubstationInfo(candidate?.coordinates, substations)

  // 统一与 computeStationConfigMetrics 使用 0.032 万/kVA 配变单价，确保设备费 = 桩体 + 配变精确守恒
  const transformerCostWan = roundTo(cfg.transformerKva * 0.032, 1)
  const gunEquipWan = roundTo(Math.max(0, cfg.equipmentCostWan - transformerCostWan), 1)
  const lineCostWan = nearestSubstation ? nearestSubstation.lineCostWan : 16.5
  const civilCostWan = roundTo(cfg.gunCount * CIVIL_COST_WAN_PER_GUN, 1)
  const landCapexWan = roundTo((cfg.requiredAreaM2 * landEcon.estimatedLandPricePerM2 * modeMeta.capexFactor) / 10000, 1)
  const capexWan = roundTo(gunEquipWan + transformerCostWan + lineCostWan + civilCostWan + landCapexWan, 1)

  return {
    cfg,
    nearestSubstation,
    gunEquipWan,
    transformerCostWan,
    lineCostWan,
    civilCostWan,
    landCapexWan,
    capexWan,
  }
}
