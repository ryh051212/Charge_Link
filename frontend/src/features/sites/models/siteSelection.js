// 新增选址分析纯函数模型（L2 约束核查 + L3 最大覆盖贪心 + L4 固定 10 分钟并集去重对比 + E2SFCA 供需能力缺口）：
// 零 Vue / DOM 依赖，可独立进行小样例手算核对与单元测试。
import {
  computeDistrictServiceCapacity,
  computeStationServiceCapacity,
  DEFAULT_UTILIZATION_FACTOR,
} from '../../service/models/serviceCapacity.js'
import { estimateQueueWaitMinutes } from '../../service/models/serviceQueueModel.js'
import {
  computeDualChannelTwoStepAccess,
  DEFAULT_HIGH_DEMAND_PERCENTILE,
  e2sfcaWeight,
  FIVE_G_META,
  hasMatchingGridRoutes,
  RECOMMENDED_STATION_TYPE_META,
  scaleStationMinutesByGrid,
} from '../../service/models/twoStepAccess.js'

export const FIXED_SITE_TRAVEL_LIMIT_MIN = 10
// 配变设计同时率（电力/配变 kVA 核算口径）；与 serviceCapacity.js 的单枪有效利用率 DEFAULT_UTILIZATION_FACTOR (0.65) 职责区分。
export const GRID_SIMULTANEITY_FACTOR = 0.6
export const DISTRICT_ALL_ZONE_ID = 'district_all'
export const DEFAULT_SITING_MODE = 'capacity_gap'

export const SITING_MODE_OPTIONS = [
  { key: 'capacity_gap', label: '供需能力缺口（E2SFCA）', shortLabel: '能力缺口' },
  { key: 'geometry_reliability', label: '车程与可靠度（对照）', shortLabel: '车程对照' },
]

export const SITE_MAP_MODES = [
  { key: 'demand_gap', label: '供需缺口' },
  { key: 'blank_spots', label: '可建空间' },
  { key: 'coverage_gain', label: '覆盖收益' },
]

export const SITE_GAP_TIER_META = {
  critical_blank: {
    key: 'critical_blank',
    gClass: 'G1',
    label: 'G1 · 高需纯盲区',
    shortLabel: 'G1 补盲',
    desc: '高需求且 10 分钟无可达在服站（Sat = 0）',
    fill: '#ea580c',
    stroke: '#c2410c',
  },
  underserved: {
    key: 'underserved',
    gClass: 'G2',
    label: 'G2 · 高需低供',
    shortLabel: 'G2 扩容',
    desc: '高需求且有可达站，但保障率 Sat < 60%',
    fill: '#f59e0b',
    stroke: '#b45309',
  },
  low_demand_blank: {
    key: 'low_demand_blank',
    gClass: 'G3',
    label: 'G3 · 低需纯盲区',
    shortLabel: 'G3 远郊',
    desc: '超出 10 分钟但当前需求偏低',
    fill: '#94a3b8',
    stroke: '#64748b',
  },
  served: {
    key: 'served',
    gClass: 'G4/G5',
    label: 'G4/G5 · 供需达标',
    shortLabel: '供需达标',
    desc: '10 分钟内可达且供需基本平衡或充裕',
    fill: '#34d399',
    stroke: '#059669',
  },
  missing: {
    key: 'missing',
    gClass: 'G0',
    label: 'G0 · 缺失待核',
    shortLabel: 'G0 待核',
    desc: '需求或关键供给字段缺失（null ≠ 0）',
    fill: '#e2e8f0',
    stroke: '#64748b',
  },
}

export const STATION_TIER_OPTIONS = [
  {
    key: 'micro',
    label: '微型便民站',
    badge: '社区补盲',
    chargeMode: 'dc',
    defaultGunCount: 4,
    defaultGunPowerKw: 60,
    minAreaM2: 150,
    desc: '4 枪 · 60 kW 直流快充，适合支路与小型停车场',
  },
  {
    key: 'standard',
    label: '标准中型站',
    badge: '片区主力',
    chargeMode: 'dc',
    defaultGunCount: 10,
    defaultGunPowerKw: 120,
    minAreaM2: 380,
    desc: '10 枪 · 120 kW 双枪快充，适合主次干道与公共停车场',
  },
  {
    key: 'hub',
    label: '大型枢纽超充站',
    badge: '商圈超充',
    chargeMode: 'dc',
    defaultGunCount: 20,
    defaultGunPowerKw: 240,
    minAreaM2: 800,
    desc: '20 枪 · 240 kW 超充矩阵，适合商圈枢纽与高需片区',
  },
  {
    key: 'ac_community',
    label: '社区交流慢充站',
    badge: '慢充刚需',
    chargeMode: 'ac',
    defaultGunCount: 12,
    defaultGunPowerKw: 7,
    minAreaM2: 200,
    desc: '12 枪 · 7 kW 交流慢充，面向无快充口微电与居住/办公长停',
  },
  {
    key: 'mixed_standard',
    label: '交直流混合站',
    badge: '快慢兼顾',
    chargeMode: 'mixed',
    defaultGunCount: 12,
    defaultGunPowerKw: 120,
    minAreaM2: 420,
    desc: '6 快充（120 kW）+ 6 慢充（7 kW），兼顾临停快充与无快充口车辆',
  },
]

export const STATION_POWER_OPTIONS = [7, 60, 120, 180, 240]
export const SITE_SEARCH_RADIUS_OPTIONS = [600, 1000, 1500, 2000]
export const DEFAULT_SITE_SEARCH_RADIUS_M = 1000
export const SITE_ROAD_CORRIDOR_OPTIONS = [70, 95, 140, 180]
export const DEFAULT_SITE_ROAD_CORRIDOR_M = 95
export const SITE_STATION_CLEARANCE_OPTIONS = [150, 200, 300, 400]
export const DEFAULT_SITE_STATION_CLEARANCE_M = 200
export const SITE_LAND_PRICE_CAP_OPTIONS = [
  { value: null, label: '不限' },
  { value: 1800, label: '≤1800' },
  { value: 2200, label: '≤2200' },
  { value: 2600, label: '≤2600' },
  { value: 3000, label: '≤3000' },
]
export const SITE_BUDGET_CAP_OPTIONS = [
  { value: null, label: '不限' },
  { value: 180, label: '≤180万' },
  { value: 300, label: '≤300万' },
  { value: 450, label: '≤450万' },
]
export const SITE_TRANSFORMER_CAP_OPTIONS = [
  { value: null, label: '不限' },
  { value: 1000, label: '≤1000kVA' },
  { value: 1600, label: '≤1600kVA' },
  { value: 2500, label: '≤2500kVA' },
]
export const SITE_QUEUE_CAP_OPTIONS = [
  { value: null, label: '不限' },
  { value: 5, label: '≤5分' },
  { value: 8, label: '≤8分' },
  { value: 12, label: '≤12分' },
]
export const LAND_ACQUISITION_MODES = [
  { key: 'coop', label: '合作分成', capexFactor: 0.08, revSharePct: 0.15, annualRentPerGunWan: 0 },
  { key: 'lease', label: '年租金', capexFactor: 0.05, revSharePct: 0, annualRentPerGunWan: 0.28 },
  { key: 'buy', label: '自建购地', capexFactor: 1.0, revSharePct: 0, annualRentPerGunWan: 0 },
]
export const LINE_COST_WAN_PER_KM = 22
export const CIVIL_COST_WAN_PER_GUN = 1.5

// 国家及行业电动汽车充电站建设硬性规范摘要（供新增选址「?」规范弹窗查阅）
export const NATIONAL_SITE_MANDATORY_RULES = [
  {
    code: 'GB/T 50966-2024',
    title: '消防安全与安全退距红线',
    tag: '一票否决',
    tone: 'danger',
    points: [
      '严禁贴临甲/乙类火灾危险性厂房、加油加气站及危化品储罐，需严格满足规范防火间距。',
      '充电区周边须保留完整消防车通道与安全疏散出口，不得占用建筑防火间距及消防登高面。',
      '场内须配置相应等级灭火器材与急停断电装置，电池热失控风险区与主体建筑保持安全退距（≥8–16m）。',
    ],
  },
  {
    code: '遥感基底 + GB/T 50966',
    title: '建筑、水体与居住区用地底线',
    tag: '空间刚性',
    tone: 'primary',
    points: [
      '基于遥感影像与三维建筑底图，自动剔除既有建筑物本体、河湖水体、铁路/军事/墓园红线及加油加气站 50m 安全范围。',
      '居住区内部严禁建设标准中型站与大型枢纽超充站（系统已按站型自动避让居住区地块与小区核心）；仅微型便民站允许在社区边缘配建。',
      '单枪标准车位与回转通道须满足最小净面积：微型站 ≥150㎡、标准中型站 ≥380㎡、大型超充站 ≥800㎡。',
    ],
  },
  {
    code: 'CJJ 37 / 交通接入',
    title: '道路开口与交通微循环约束',
    tag: '交通准入',
    tone: 'amber',
    points: [
      '严禁在高速公路、城市快速路主线直接开口接入，应优先利用城市次干路、支路或公共停车场内部通道。',
      '主干道旁建站须实行“右进右出”并预留 ≥15–25m 进站蓄车缓冲段，避免排队溢出引发主路拥堵。',
      '建议避开高峰严重拥堵瓶颈路段（TTI > 1.9），提升车主实际 10 分钟可达性。',
    ],
  },
  {
    code: 'GB 50052 / 配电标准',
    title: '供配电容量、电能质量与防重复建设',
    tag: '电网与集约',
    tone: 'emerald',
    points: [
      '按总装机功率 × 同时系数（0.60）÷ 功率因数（≥0.90）核算所需配变容量（kVA），大功率超充须核验 10kV 线路余量。',
      '控制充电桩谐波畸变率并落实防雷接地保护，避免对邻近居民台区造成过载冲击。',
      '结合既有公开站避让半径（默认 200m）防止局部低效重复建设，优先向高需低供空白片区倾斜。',
    ],
  },
]

// 缓冲区可建区展示形态：默认规划底图（仿 Atlas 清爽底图），支持按需切卫星与 3D 地形
export const SITE_CONTOUR_VIEW_MODES = [
  { key: 'vector', label: '规划底图' },
  { key: 'satellite', label: '实景卫星' },
  { key: 'terrain3d', label: '3D 地形' },
]

export const CANDIDATE_FILTER_OPTIONS = [
  { key: 'all_buildable', label: '全部可建' },
  { key: 'high_demand_low_supply', label: '高需求低供给' },
  { key: 'high_value_land', label: '地价高性价比' },
  { key: 'meets_construction', label: '满足建设' },
]

const STANDARD_TRANSFORMER_KVA = [100, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000]
const ZONE_BASE_LAND_PRICE_PER_M2 = {
  zone_center: 3450,
  zone_east: 2950,
  zone_south: 2250,
  zone_north: 1950,
  zone_west: 1580,
}
const WEIDU_CORE_LNG = 113.822
const WEIDU_CORE_LAT = 34.034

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

// 结合五类 G 分型、快慢充短板结构、周边可达既有站配变受限比例（powerLimitFactor）与 21 座变电站距离，给出工程落地建议
export function buildSubstationActionRecommendation({
  gClass = null,
  shortfallTag = '',
  recommendedStationType = 'none',
  reachableStations = [],
  nearestSubstation = null,
} = {}) {
  const subHint = nearestSubstation?.name
    ? `最近变电站 ${nearestSubstation.name}（直线约 ${nearestSubstation.distKm} km）`
    : '请现场核验 10kV 接入余量'
  const recTypeLabel = RECOMMENDED_STATION_TYPE_META[recommendedStationType]?.label || ''
  const typeHint = recTypeLabel && recommendedStationType !== 'none' ? `推荐配置「${recTypeLabel}」；` : ''
  const tagPrefix = shortfallTag ? `（${shortfallTag}）` : ''

  if (gClass === 'G1') {
    return {
      action: 'new_blind_fill',
      label: `最高优补盲新建${tagPrefix}`,
      tone: 'danger',
      detail: `属高需纯盲区${tagPrefix}，${typeHint}${subHint}。`,
    }
  }
  if (gClass === 'G2') {
    const powerFactors = (Array.isArray(reachableStations) ? reachableStations : [])
      .map(s => s?.powerLimitFactor)
      .filter(v => typeof v === 'number' && Number.isFinite(v))
    const hasTransformerBottleneck = powerFactors.some(v => v < 0.95)
    if (hasTransformerBottleneck) {
      return {
        action: 'new_diversion_station',
        label: `配变受限·新建分流站${tagPrefix}`,
        tone: 'amber',
        detail: `周边既有站存在场地配变上限折减，${typeHint}建议就近新建分流站；${subHint}。`,
      }
    }
    if (powerFactors.length > 0) {
      return {
        action: 'expand_or_upgrade',
        label: `优先原地增容/补枪${tagPrefix}`,
        tone: 'amber',
        detail: `周边既有站配变尚有余量，${typeHint}可先评估原地增枪或慢改快，再决定是否新建分流；${subHint}。`,
      }
    }
    return {
      action: 'g2_relief',
      label: `核查配变余量后增容/新建${tagPrefix}`,
      tone: 'amber',
      detail: `属高需低供区${tagPrefix}，${typeHint}建议先核查周边既有站配变余量再决策；${subHint}。`,
    }
  }
  if (gClass === 'G3') {
    return {
      action: 'micro_backup',
      label: '低优备选微型便民站',
      tone: 'neutral',
      detail: `属低需纯盲区，建议在 G1/G2 核心区缓解后再配微型便民站；${subHint}。`,
    }
  }
  if (gClass === 'G4') {
    return {
      action: 'maintain',
      label: '维持运维·防重复投建',
      tone: 'emerald',
      detail: '高需高供区域，既有站群基本扛得住，建议重点关注高峰排队与运维而非重复新建。',
    }
  }
  if (gClass === 'G5') {
    return {
      action: 'avoid_duplicate',
      label: '控制重复建设',
      tone: 'neutral',
      detail: '低需高供区域（偏闲置），应严控新建，可通过错峰定价或引导分流提升利用率。',
    }
  }
  if (gClass === 'G0') {
    return {
      action: 'verify_data',
      label: '数据待核·补数后再判',
      tone: 'neutral',
      detail: '该格需求或周边关键供给字段缺失（null ≠ 0），补齐数据后自动归类。',
    }
  }
  return null
}

// 综合需求分析快照、E2SFCA 五类 G 分型、情景参考地价与可建性核验，为「候选场地核验」提供多维识别标签与筛选能力
export function enrichCandidatesWithPlanningSignals({
  candidates = [],
  demandSnapshot = null,
  gridBaselines = {},
  checklistByCandidateId = {},
  zoneGridIds = [],
  twoStepAccess = null,
  substations = [],
}) {
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const accessGridMap = twoStepAccess?.gridById instanceof Map
    ? twoStepAccess.gridById
    : null

  // 计算当前分析范围的真实充电需求（辆/时段）分位数门槛，严禁回落 0–100 相对热力分 demandIndex（E-1）
  const zoneDemands = []
  for (const gid of zoneGridIds) {
    const detail = detailsMap?.get(gid)
    const val = detail?.estimatedChargingVehicles
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      zoneDemands.push(val)
    }
  }
  zoneDemands.sort((a, b) => a - b)
  const medianDemand = zoneDemands.length > 0
    ? zoneDemands[Math.floor(zoneDemands.length * 0.5)]
    : 12

  let presetSeq = 0
  let customSeq = 0

  return candidates.map(cand => {
    let displayCode = cand.code
    if (cand.sourceType === 'custom_map_pick') {
      customSeq += 1
      displayCode = cand.code || `P${customSeq}`
    } else {
      presetSeq += 1
      displayCode = `S${String(presetSeq).padStart(2, '0')}`
    }

    const verification = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    const gridDetail = cand.gridId && detailsMap ? detailsMap.get(cand.gridId) : null
    const gridBase = cand.gridId ? gridBaselines[cand.gridId] : null
    const gridAccess = cand.gridId && accessGridMap ? accessGridMap.get(cand.gridId) : null

    const rawDemand = gridDetail?.estimatedChargingVehicles
    const demandIndex = typeof rawDemand === 'number' && Number.isFinite(rawDemand) ? roundTo(rawDemand, 1) : null
    const existingStationCount = Array.isArray(gridDetail?.stations) ? gridDetail.stations.length : null
    const baselineMinutes = typeof gridBase?.baselineMinutes === 'number' ? gridBase.baselineMinutes : null

    const economics = estimateCandidateLandEconomics(cand, gridDetail)
    const meetsConstruction = verification.eligible && cand.feasible !== false

    // E-3：存在 E2SFCA 五类 G 分型时直接消费（仅 G1 / G2 打高需低供标）；尚未加载路网能力时保留按站数初筛并显式标注来源
    let isHighDemandLowSupply = false
    let signalSource = 'station_count_fallback'
    if (gridAccess) {
      signalSource = 'e2sfca_five_g'
      isHighDemandLowSupply = Boolean(
        meetsConstruction && (gridAccess.gClass === 'G1' || gridAccess.gClass === 'G2'),
      )
    } else {
      isHighDemandLowSupply = Boolean(
        meetsConstruction
        && (
          (demandIndex !== null && demandIndex >= Math.max(8, medianDemand * 0.85) && (existingStationCount === null || existingStationCount <= 1))
          || (gridBase && !gridBase.baselineCovered && (demandIndex === null || demandIndex > 0))
          || (baselineMinutes !== null && baselineMinutes >= 6.5 && (existingStationCount === null || existingStationCount <= 1))
        ),
      )
    }

    const isHighValueLandPrice = Boolean(
      meetsConstruction
      && (economics.costPerformanceLabel === '地价高性价比' || economics.estimatedLandPricePerM2 <= 2250),
    )

    const gClass = gridAccess?.gClass || null
    const gMeta = gClass ? FIVE_G_META[gClass] : null
    const nearestSubstation = findNearestSubstationInfo(cand.coordinates, substations)
    const substationAction = gClass
      ? buildSubstationActionRecommendation({
          gClass,
          shortfallTag: gridAccess?.shortfallTag || '',
          recommendedStationType: gridAccess?.recommendedStationType || 'none',
          reachableStations: gridAccess?.reachableStations || [],
          nearestSubstation,
        })
      : null

    const planningTags = []
    if (gClass && gMeta) {
      planningTags.push({ key: `five_g_${gClass}`, label: gMeta.shortLabel, tone: gMeta.tone })
    }
    if (isHighDemandLowSupply) {
      planningTags.push({ key: 'high_demand_low_supply', label: '高需求·低供给', tone: 'blue' })
    }
    if (isHighValueLandPrice) {
      planningTags.push({ key: 'high_value_land', label: '地价高性价比', tone: 'emerald' })
    }
    if (meetsConstruction) {
      planningTags.push({ key: 'meets_construction', label: '满足建设', tone: 'teal' })
    } else {
      planningTags.push({ key: 'infeasible', label: '暂不满足', tone: 'red' })
    }

    return {
      ...cand,
      rawCode: cand.code,
      code: displayCode,
      verification,
      demandIndex,
      existingStationCount,
      baselineMinutes,
      gClass,
      gClassDc: gridAccess?.gClassDc || null,
      gClassAc: gridAccess?.gClassAc || null,
      gSubLabel: gridAccess?.gSubLabel || null,
      shortfallTag: gridAccess?.shortfallTag || '',
      lowDemandGapHint: gridAccess?.lowDemandGapHint || '',
      recommendedStationType: gridAccess?.recommendedStationType || null,
      gMeta,
      satisfaction: gridAccess?.satisfaction ?? null,
      satDc: gridAccess?.satDc ?? null,
      satAc: gridAccess?.satAc ?? null,
      gapVehicles: gridAccess?.gapVehicles != null ? roundTo(gridAccess.gapVehicles, 1) : null,
      gapDc: gridAccess?.gapDc != null ? roundTo(gridAccess.gapDc, 1) : null,
      gapAc: gridAccess?.gapAc != null ? roundTo(gridAccess.gapAc, 1) : null,
      substationAction,
      signalSource,
      ...economics,
      meetsConstruction,
      isHighDemandLowSupply,
      isHighValueLandPrice,
      planningTags,
    }
  })
}

export const CHECKLIST_DIMENSIONS = [
  { key: 'parking', label: '停车条件', description: '车位与充电位布置', defaultPendingLabel: '待踏勘' },
  { key: 'land', label: '产权与用地', description: '使用权与建设许可', defaultPendingLabel: '待核验' },
  { key: 'roadAccess', label: '道路接入', description: '入口位置与车辆进出', defaultPendingLabel: '待核验' },
  { key: 'power', label: '配电条件', description: '容量与接入位置', defaultPendingLabel: '待核验' },
]

export const CHECKLIST_STATUS_CYCLE = ['pending', 'passed', 'blocked']

export const CHECKLIST_STATUS_META = {
  pending: { key: 'pending', label: '待核验', tone: 'amber' },
  passed: { key: 'passed', label: '已满足', tone: 'teal' },
  blocked: { key: 'blocked', label: '受限', tone: 'red' },
}

export const SITE_HEX_COLORS = {
  existing_covered: {
    fill: '#a7d7c5',
    fillOpacity: 0.72,
    stroke: '#46826d',
    strokeWidth: 1.4,
    labelColor: '#134e4a',
  },
  newly_covered: {
    fill: '#7ea8f8',
    fillOpacity: 0.78,
    stroke: '#2563eb',
    strokeWidth: 1.8,
    labelColor: '#1e3a8a',
  },
  uncovered: {
    fill: '#edd59f',
    fillOpacity: 0.74,
    stroke: '#b07d2b',
    strokeWidth: 1.5,
    labelColor: '#713f12',
  },
  dimmed_covered: {
    fill: '#e2e8f0',
    fillOpacity: 0.34,
    stroke: '#94a3b8',
    strokeWidth: 0.9,
    labelColor: '#64748b',
  },
  gap_highlight: {
    fill: '#f5c26b',
    fillOpacity: 0.82,
    stroke: '#b45309',
    strokeWidth: 1.8,
    labelColor: '#78350f',
  },
  candidate_context: {
    fill: '#cbd5e1',
    fillOpacity: 0.28,
    stroke: '#64748b',
    strokeWidth: 1.0,
    labelColor: '#334155',
  },
  // 非当前分析片区的暗淡样式（按要求保持可见不可隐藏，低饱和冷雾灰）
  inactive_zone: {
    fill: '#cbd5e1',
    fillOpacity: 0.24,
    stroke: '#94a3b8',
    strokeWidth: 0.85,
    labelColor: '#64748b',
  },
}

function toNonNegativeFiniteOrNull(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : null
}

function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

// 将模块一需求快照（detailsByGridId Map 或 byGridId 字典）映射到目标网格 ID；
// 未知网格返回 null（不伪造需求），已知零需求保持 0；支持按 combined / dc / ac 通道提取对应需求量。
export function buildGridDemandValueMap(gridIds = [], demandSnapshot = null, { channel = 'combined' } = {}) {
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const byGridId = demandSnapshot?.byGridId || null
  const field = channel === 'dc'
    ? 'dcDemandVehicles'
    : (channel === 'ac' ? 'acDemandVehicles' : 'estimatedChargingVehicles')
  const result = {}
  for (const gid of gridIds) {
    const entry = detailsMap ? detailsMap.get(gid) : byGridId?.[gid]
    if (!entry) {
      result[gid] = null
      continue
    }
    const raw = entry[field]
    result[gid] = typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : null
  }
  return result
}

// L2 约束核查：将候选场地的实时可建性硬约束 + 4 项现场踏勘维度归结为「不可建设 / 暂排除 / 已核验 / 待踏勘」
export function evaluateCandidateVerification(candidate, checklistOverride = null) {
  const base = candidate?.defaultChecklist || {}
  const merged = {}
  for (const dim of CHECKLIST_DIMENSIONS) {
    const val = checklistOverride?.[dim.key] ?? base[dim.key] ?? 'pending'
    merged[dim.key] = CHECKLIST_STATUS_META[val] ? val : 'pending'
  }

  const statuses = Object.values(merged)
  const blockedDims = CHECKLIST_DIMENSIONS.filter(dim => merged[dim.key] === 'blocked')
  const passedCount = statuses.filter(s => s === 'passed').length
  const pendingCount = statuses.filter(s => s === 'pending').length

  // 若地图选点实时可建性判别已触发硬约束阻断（区外 / 距既有站 < 150 m / 无普通道路接入），直接判为不可建设
  if (candidate?.feasible === false) {
    const reasons = Array.isArray(candidate.blockReasons) && candidate.blockReasons.length > 0
      ? candidate.blockReasons.join('；')
      : '未通过空间与道路接入硬约束'
    return {
      checklist: merged,
      eligibility: 'infeasible',
      eligible: false,
      badgeLabel: '不可建设',
      badgeTone: 'red',
      summaryLabel: reasons,
      passedCount,
      pendingCount,
      blockedCount: Math.max(1, blockedDims.length),
    }
  }

  if (blockedDims.length > 0) {
    return {
      checklist: merged,
      eligibility: 'excluded',
      eligible: false,
      badgeLabel: '暂排除',
      badgeTone: 'red',
      summaryLabel: `${blockedDims.map(d => d.label).join('、')}受限`,
      passedCount,
      pendingCount,
      blockedCount: blockedDims.length,
    }
  }

  if (passedCount === CHECKLIST_DIMENSIONS.length) {
    return {
      checklist: merged,
      eligibility: 'verified',
      eligible: true,
      badgeLabel: '已核验',
      badgeTone: 'teal',
      summaryLabel: '4 项现场条件已核验',
      passedCount,
      pendingCount: 0,
      blockedCount: 0,
    }
  }

  if (candidate?.sourceType === 'custom_map_pick') {
    return {
      checklist: merged,
      eligibility: 'pending',
      eligible: true,
      badgeLabel: '可建·待踏勘',
      badgeTone: 'teal',
      summaryLabel: passedCount > 0 ? `已通过空间判别，核验 ${passedCount}/4 项` : '通过空间与路网判别，待现场踏勘',
      passedCount,
      pendingCount,
      blockedCount: 0,
    }
  }

  const isDemo = candidate?.sourceType === 'road_node_demo'
  return {
    checklist: merged,
    eligibility: 'pending',
    eligible: true,
    badgeLabel: isDemo ? '教学待勘' : '待踏勘',
    badgeTone: 'amber',
    summaryLabel: passedCount > 0 ? `已核验 ${passedCount}/4 项，余项待踏勘` : '待核验',
    passedCount,
    pendingCount,
    blockedCount: 0,
  }
}

export function getNextChecklistStatus(currentStatus) {
  const idx = CHECKLIST_STATUS_CYCLE.indexOf(currentStatus)
  return CHECKLIST_STATUS_CYCLE[(idx + 1) % CHECKLIST_STATUS_CYCLE.length]
}

// 构造「魏都区全区（182 格）」虚拟索引片区，用于从单一缺口片区返回全区总览
export function buildDistrictAllZone(scenarioData) {
  if (!scenarioData?.gridBaselines) return null
  const gridIds = Object.keys(scenarioData.gridBaselines)
  const allCandidateIds = (scenarioData.candidates || []).map(c => c.id)
  const baselineCoveredGridCount = gridIds.filter(id => scenarioData.gridBaselines[id]?.baselineCovered).length
  return {
    id: DISTRICT_ALL_ZONE_ID,
    code: '全区总览',
    name: '魏都区全区 · 182 个网格',
    subtitle: '汇总全部缺口片区与跨区候选场地（最多新增 5 站）',
    gridIds,
    seedBlindGridIds: gridIds.filter(id => !scenarioData.gridBaselines[id]?.baselineCovered),
    gridCount: gridIds.length,
    centerWgs84: [113.82, 34.035],
    defaultBudget: 3,
    maxRecommendedBudget: 5,
    candidateIds: allCandidateIds,
    baselineCoveredGridCount,
    baselineBlindGridCount: gridIds.length - baselineCoveredGridCount,
    referenceStations: [],
    isDistrictAll: true,
  }
}

function isGridBaselineCoveredAtLimit(base, limit) {
  const baselineMinutes = typeof base?.baselineMinutes === 'number' && Number.isFinite(base.baselineMinutes)
    ? base.baselineMinutes
    : null
  if (Math.abs(limit - FIXED_SITE_TRAVEL_LIMIT_MIN) < 1e-6 && typeof base?.baselineCovered === 'boolean') {
    return base.baselineCovered
  }
  return base?.routeStatus !== 'distant_snap'
    && baselineMinutes !== null
    && baselineMinutes >= 0
    && baselineMinutes <= limit
}

// 仅最近站有长期折减的网格可能产生替代收益。矩阵缺失时不凭单站记录推断缺少备用站。
export function attachStationReliability(data, stationMinutesByGrid, longReliabilityById) {
  if (!data || !stationMinutesByGrid || !longReliabilityById) return data
  const gridBaselines = { ...data.gridBaselines }
  for (const [gid, base] of Object.entries(gridBaselines)) {
    const nearest = base.baselineStationId ?? base.nearestStationId
    const factor = longReliabilityById[nearest]
    const times = stationMinutesByGrid[gid]
    if (!Number.isFinite(factor) || factor < 0.2 || factor >= 1 || !Number.isFinite(times?.[nearest])) continue
    const routes = []
    for (const [id, minutes] of Object.entries(times)) {
      if (!Number.isFinite(minutes) || minutes < 0) continue
      const value = longReliabilityById[id]
      const reliability = Number.isFinite(value) && value >= 0.2 && value <= 1 ? value : 1
      routes.push({ id, minutes: minutes * (data.liveTrafficFactor ?? 1), reliability })
    }
    gridBaselines[gid] = { ...base, routes }
  }
  return { ...data, gridBaselines }
}

export function reachableReliability(base, limit) {
  if (!base?.routes || !isGridBaselineCoveredAtLimit(base, limit)) return {}
  return Object.fromEntries(base.routes.filter(route => route.minutes <= limit)
    .map(route => [route.id, route.reliability]))
}

function bestSupply(base, limit) {
  const factors = Object.values(reachableReliability(base, limit))
  return factors.length ? Math.max(...factors) : 1
}

function resolveGridDemandInput(gid, acc, demandByGridId, useCapacityGap, accessChannel) {
  if (useCapacityGap && acc?.gClass === 'G0') return null
  // 单通道（dc / ac）下优先消费 E2SFCA 同通道需求量，防止调用方误传总需求导致缺口被放大
  if (
    useCapacityGap
    && acc
    && (accessChannel === 'dc' || accessChannel === 'ac')
    && typeof acc.demandVehicles === 'number'
    && Number.isFinite(acc.demandVehicles)
  ) {
    return Math.max(0, acc.demandVehicles)
  }
  return demandByGridId?.[gid]
}

function resolveGridBlindFlags(acc, baselineCovered, useCapacityGap, accessChannel) {
  if (!useCapacityGap || !acc || acc.gClass === 'G0') {
    const blind = !baselineCovered
    return { isBlind: blind, dcIsBlind: blind, acIsBlind: blind }
  }
  if (accessChannel === 'dc') {
    const dcBlind = typeof acc.isBlind === 'boolean' ? acc.isBlind : !baselineCovered
    return { isBlind: dcBlind, dcIsBlind: dcBlind, acIsBlind: false }
  }
  if (accessChannel === 'ac') {
    const acBlind = typeof acc.isBlind === 'boolean' ? acc.isBlind : !baselineCovered
    return { isBlind: acBlind, dcIsBlind: false, acIsBlind: acBlind }
  }
  if (typeof acc.hasReachableDc === 'boolean' || typeof acc.hasReachableAc === 'boolean') {
    const dcBlind = typeof acc.hasReachableDc === 'boolean' ? !acc.hasReachableDc : Boolean(acc.isBlind)
    const acBlind = typeof acc.hasReachableAc === 'boolean' ? !acc.hasReachableAc : Boolean(acc.isBlind)
    const hasBlindDcGap = dcBlind && (acc.gapDc ?? 0) > 1e-9
    const hasCapDcGap = !dcBlind && (acc.gapDc ?? 0) > 1e-9
    const hasBlindAcGap = acBlind && (acc.gapAc ?? 0) > 1e-9
    const hasCapAcGap = !acBlind && (acc.gapAc ?? 0) > 1e-9
    const isBlind = !baselineCovered || ((hasBlindDcGap || hasBlindAcGap) && !hasCapDcGap && !hasCapAcGap)
    return { isBlind, dcIsBlind: dcBlind, acIsBlind: acBlind }
  }
  const blind = typeof acc.isBlind === 'boolean' ? acc.isBlind : !baselineCovered
  return { isBlind: blind, dcIsBlind: blind, acIsBlind: blind }
}

function splitGridGainByBlindness({
  gid,
  totalDelta,
  dcDelta = 0,
  acDelta = 0,
  useChannelMatching = false,
  resolvedMode = 'geometry_reliability',
  zoneCtx,
}) {
  if (!(totalDelta > 1e-9)) return { blind: 0, capacityGap: 0, replacement: 0 }
  if (resolvedMode !== 'capacity_gap') {
    const covered = Boolean(zoneCtx.baselineCoveredByGrid.get(gid))
    return covered
      ? { blind: 0, capacityGap: 0, replacement: totalDelta }
      : { blind: totalDelta, capacityGap: 0, replacement: 0 }
  }
  let blind = 0
  if (useChannelMatching) {
    const dcIsBlind = Boolean(zoneCtx.dcBlindByGrid.get(gid))
    const acIsBlind = Boolean(zoneCtx.acBlindByGrid.get(gid))
    blind = Math.min(totalDelta, Math.max(0, (dcIsBlind ? dcDelta : 0) + (acIsBlind ? acDelta : 0)))
  } else {
    const share = zoneCtx.blindShareByGrid.get(gid)
    blind = Number.isFinite(share)
      ? Math.min(totalDelta, Math.max(0, totalDelta * share))
      : (zoneCtx.baselineCoveredByGrid.get(gid) ? 0 : totalDelta)
  }
  return {
    blind,
    capacityGap: Math.max(0, totalDelta - blind),
    replacement: 0,
  }
}

// 需求分母固定。贪心、精确求解与 L5 仅对既有供给未满足的部分计一次收益。
// 支持双口径：capacity_gap（E2SFCA 真实供给保障率 Sat_i）与 geometry_reliability（既有车程与长期可靠度对照）。
export function buildZoneDemandContext(
  zoneGridIds,
  gridBaselines,
  demandByGridId,
  limit,
  { sitingMode = 'geometry_reliability', twoStepAccess = null } = {},
) {
  const accessGridMap = sitingMode === 'capacity_gap' && twoStepAccess?.gridById instanceof Map
    ? twoStepAccess.gridById
    : null
  const useCapacityGap = Boolean(accessGridMap && zoneGridIds.some(gid => accessGridMap.has(gid)))
  const resolvedMode = useCapacityGap ? 'capacity_gap' : 'geometry_reliability'
  const accessChannel = twoStepAccess?.channel || 'combined'

  let totalEstimatedDemand = 0
  let gapDemand = 0
  let hasGap = false
  const baselineCoveredByGrid = new Map()
  const supplyByGrid = new Map()
  const gClassByGrid = new Map()
  const dcBlindByGrid = new Map()
  const acBlindByGrid = new Map()
  const blindShareByGrid = new Map()
  const effectiveDemandByGrid = new Map()

  for (const gid of zoneGridIds) {
    const acc = useCapacityGap ? accessGridMap.get(gid) : null
    let covered = false
    let supply = 0
    if (acc && acc.gClass !== 'G0' && typeof acc.satisfaction === 'number' && Number.isFinite(acc.satisfaction)) {
      covered = Boolean(acc.hasReachableStation)
      supply = acc.satisfaction
      gClassByGrid.set(gid, acc.gClass)
    } else if (acc && acc.gClass === 'G0') {
      covered = false
      supply = 0
      gClassByGrid.set(gid, 'G0')
    } else {
      covered = isGridBaselineCoveredAtLimit(gridBaselines?.[gid], limit)
      supply = covered ? bestSupply(gridBaselines?.[gid], limit) : 0
    }
    baselineCoveredByGrid.set(gid, covered)
    supplyByGrid.set(gid, supply)
    const blindFlags = resolveGridBlindFlags(acc, covered, useCapacityGap, accessChannel)
    dcBlindByGrid.set(gid, blindFlags.dcIsBlind)
    acBlindByGrid.set(gid, blindFlags.acIsBlind)
    blindShareByGrid.set(gid, blindFlags.isBlind ? 1 : 0)
    if (supply < 1 - 1e-9) hasGap = true
    const rawVal = resolveGridDemandInput(gid, acc, demandByGridId, useCapacityGap, accessChannel)
    effectiveDemandByGrid.set(gid, rawVal)
    if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
      totalEstimatedDemand += rawVal
      gapDemand += rawVal * (1 - supply)
    }
  }

  const useDemandWeight = totalEstimatedDemand > 0 && (!hasGap || gapDemand > 0)
  const gapByGrid = new Map()
  const dcGapByGrid = new Map()
  const acGapByGrid = new Map()
  let hasChannelGaps = false
  const gapGridIds = []
  let totalWeight = 0
  let baselineCoveredWeight = 0
  for (const gid of zoneGridIds) {
    const isMissingG0 = useCapacityGap && gClassByGrid.get(gid) === 'G0'
    const rawDemand = isMissingG0 ? null : effectiveDemandByGrid.get(gid)
    const gridDemand = typeof rawDemand === 'number' && Number.isFinite(rawDemand) ? Math.max(0, rawDemand) : 0
    const weight = useDemandWeight ? gridDemand : (isMissingG0 ? 0 : 1)
    totalWeight += weight
    const supply = supplyByGrid.get(gid)
    // 等权回退只衡量几何覆盖，无估算需求时不凭空增加替代/能力收益。
    const served = useDemandWeight ? supply : Number(baselineCoveredByGrid.get(gid))
    baselineCoveredWeight += weight * served
    const gap = weight * (1 - served)
    gapByGrid.set(gid, gap)

    if (useCapacityGap && useDemandWeight && !isMissingG0) {
      const acc = accessGridMap.get(gid)
      if (acc) {
        if (accessChannel === 'dc') {
          dcGapByGrid.set(gid, gap)
          acGapByGrid.set(gid, 0)
          hasChannelGaps = true
          blindShareByGrid.set(gid, dcBlindByGrid.get(gid) ? 1 : 0)
        } else if (accessChannel === 'ac') {
          dcGapByGrid.set(gid, 0)
          acGapByGrid.set(gid, gap)
          hasChannelGaps = true
          blindShareByGrid.set(gid, acBlindByGrid.get(gid) ? 1 : 0)
        } else if (typeof acc.gapDc === 'number' && Number.isFinite(acc.gapDc) && typeof acc.gapAc === 'number' && Number.isFinite(acc.gapAc)) {
          const rawDc = Math.max(0, acc.gapDc)
          const rawAc = Math.max(0, acc.gapAc)
          const rawSum = rawDc + rawAc
          let effDc = rawDc
          let effAc = rawAc
          if (rawSum > 1e-9 && Math.abs(rawSum - gap) > 1e-4 && gap > 1e-9) {
            const scale = gap / rawSum
            effDc = rawDc * scale
            effAc = rawAc * scale
          }
          dcGapByGrid.set(gid, effDc)
          acGapByGrid.set(gid, effAc)
          const effSum = effDc + effAc
          if (effSum > 1e-9) {
            const blindPart = (dcBlindByGrid.get(gid) ? effDc : 0) + (acBlindByGrid.get(gid) ? effAc : 0)
            blindShareByGrid.set(gid, Math.max(0, Math.min(1, blindPart / effSum)))
          }
          hasChannelGaps = true
        }
      }
    }

    // 需求加权时保留已知零需求盲格，便于与后端按改善格数决胜。
    if (gap > 1e-9 || (!baselineCoveredByGrid.get(gid) && rawDemand === 0)) gapGridIds.push(gid)
  }

  return {
    sitingMode: resolvedMode,
    accessChannel,
    useDemandWeight,
    totalWeight,
    baselineCoveredWeight,
    baselineCoveredByGrid,
    effectiveDemandByGrid,
    dcBlindByGrid,
    acBlindByGrid,
    blindShareByGrid,
    supplyByGrid,
    gapByGrid,
    dcGapByGrid,
    acGapByGrid,
    hasChannelGaps,
    gapGridIds,
    gClassByGrid,
  }
}

/**
 * 选址页共享双通道 E2SFCA 入口（与需求页、服务页复用同一套 gridDemand / serviceCapacity / twoStepAccess）。
 * P75 高需门槛默认按整个研究区 demandSnapshot 计算，框选子片区时沿用该门槛。
 */
export function computeSiteTwoStepAccess({
  demandSnapshot = null,
  stations = [],
  stationMinutesByGrid = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  reliabilityById = null,
  utilizationFactor = DEFAULT_UTILIZATION_FACTOR,
  trafficFactor = 1,
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
  channel = 'combined',
  queueMinutesByStationId = null,
} = {}) {
  const grids = demandSnapshot?.detailsByGridId
  if (
    !stationMinutesByGrid
    || !Object.keys(stationMinutesByGrid).length
    || !(grids instanceof Map)
    || !grids.size
    || demandSnapshot.poisLoaded === false
    || !Array.isArray(stations)
    || !stations.length
  ) {
    return null
  }
  if (
    (demandSnapshot.dayType && demandSnapshot.dayType !== dayType)
    || (demandSnapshot.timePeriod && demandSnapshot.timePeriod !== timePeriod)
  ) {
    return null
  }
  if (!hasMatchingGridRoutes(grids, stationMinutesByGrid)) return null

  const scaledRoutes = scaleStationMinutesByGrid(stationMinutesByGrid, trafficFactor)
  const supply = computeDistrictServiceCapacity(stations, {
    dayType,
    timePeriod,
    longReliabilityById: reliabilityById,
    utilizationFactor,
  })
  return computeDualChannelTwoStepAccess({
    grids,
    stations: supply.stationCapacities,
    stationMinutesByGrid: scaledRoutes,
    queueMinutesByStationId,
    thresholdMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
    decayMode: 'e2sfca',
    highDemandPercentile,
    channel,
  })
}

/**
 * 统一按 serviceCapacity.js 同源公式核算拟建候选站有效服务能力 S_c（辆/6h 时段）：
 * - 候选站型、枪数、功率、营业窗口与配变约束使用同一套输入；
 * - 严守 null ≠ 0：显式传 null 或缺少站型配置时返回 null（标待核）；0 枪或 0 配变或闭站返回 0。
 */
export function computeCandidateServiceCapacity({
  candidate = null,
  stationConfig = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  reliabilityFactor = 1,
  utilizationFactor = DEFAULT_UTILIZATION_FACTOR,
} = {}) {
  if (candidate && Object.hasOwn(candidate, 'serviceCapacityVehicles')) {
    const explicit = toNonNegativeFiniteOrNull(candidate.serviceCapacityVehicles)
    return {
      capacityVehicles: explicit,
      dcCapacityVehicles: toNonNegativeFiniteOrNull(candidate.dcServiceCapacityVehicles),
      acCapacityVehicles: toNonNegativeFiniteOrNull(candidate.acServiceCapacityVehicles),
      missingFields: explicit === null ? ['serviceCapacityVehicles'] : [],
      capacityBreakdown: null,
    }
  }

  const rawConfig = candidate?.stationConfig ?? stationConfig
  if (!rawConfig || typeof rawConfig !== 'object') {
    return {
      capacityVehicles: null,
      dcCapacityVehicles: null,
      acCapacityVehicles: null,
      missingFields: ['stationConfig'],
      capacityBreakdown: null,
    }
  }

  const cfg = computeStationConfigMetrics(rawConfig)
  const transformerCapKva = toNonNegativeFiniteOrNull(candidate?.transformerCapacityKva)
  const siteCapacityLimitKw = transformerCapKva !== null
    ? transformerCapKva * 0.9
    : cfg.transformerKva * 0.9
  const openingHours = candidate?.openingHours ?? rawConfig.openingHours ?? '24h'

  const res = computeStationServiceCapacity({
    id: candidate?.id ?? 'candidate',
    publicAccess: candidate?.publicAccess ?? true,
    openingHours,
    effectiveGuns: cfg.gunCount,
    gunCount: cfg.gunCount,
    dcGuns: cfg.dcGunCount,
    acGuns: cfg.acGunCount,
    dcGunRatedKw: cfg.dcGunCount > 0 ? cfg.gunPowerKw : 0,
    acGunRatedKw: cfg.acGunCount > 0 ? 7 : 0,
    simultaneousFactor: GRID_SIMULTANEITY_FACTOR,
    installedPowerKw: cfg.totalPowerKw,
    siteCapacityLimitKw,
  }, {
    dayType,
    timePeriod,
    reliabilityFactor,
    utilizationFactor,
  })

  return {
    capacityVehicles: res.capacityVehicles,
    dcCapacityVehicles: res.dcCapacityVehicles,
    acCapacityVehicles: res.acCapacityVehicles,
    missingFields: res.missingFields,
    capacityBreakdown: res.capacityBreakdown,
  }
}

function resolveCandidateServiceCapacity(candId, cand, resourceByCandidateId) {
  const res = resourceByCandidateId?.[candId]
  const hasCap = Boolean((res && Object.hasOwn(res, 'serviceCapacityVehicles')) || (cand && Object.hasOwn(cand, 'serviceCapacityVehicles')))
  const hasDc = Boolean((res && Object.hasOwn(res, 'dcServiceCapacityVehicles')) || (cand && Object.hasOwn(cand, 'dcServiceCapacityVehicles')))
  const hasAc = Boolean((res && Object.hasOwn(res, 'acServiceCapacityVehicles')) || (cand && Object.hasOwn(cand, 'acServiceCapacityVehicles')))
  const rawCap = res && Object.hasOwn(res, 'serviceCapacityVehicles')
    ? res.serviceCapacityVehicles
    : (cand && Object.hasOwn(cand, 'serviceCapacityVehicles') ? cand.serviceCapacityVehicles : null)
  const rawDc = res && Object.hasOwn(res, 'dcServiceCapacityVehicles')
    ? res.dcServiceCapacityVehicles
    : (cand && Object.hasOwn(cand, 'dcServiceCapacityVehicles') ? cand.dcServiceCapacityVehicles : null)
  const rawAc = res && Object.hasOwn(res, 'acServiceCapacityVehicles')
    ? res.acServiceCapacityVehicles
    : (cand && Object.hasOwn(cand, 'acServiceCapacityVehicles') ? cand.acServiceCapacityVehicles : null)

  const dcCapacity = hasDc ? toNonNegativeFiniteOrNull(rawDc) : null
  const acCapacity = hasAc ? toNonNegativeFiniteOrNull(rawAc) : null
  let capacity = hasCap ? toNonNegativeFiniteOrNull(rawCap) : null
  if (capacity === null && dcCapacity !== null && acCapacity !== null) {
    capacity = dcCapacity + acCapacity
  }
  return {
    hasField: hasCap || hasDc || hasAc,
    hasChannelFields: hasDc || hasAc,
    capacity,
    dcCapacity,
    acCapacity,
  }
}

function hasBoundedCapacityContext(resolvedMode, candidateIds, candidateById, resourceByCandidateId) {
  if (resolvedMode !== 'capacity_gap') return false
  for (const cid of candidateIds) {
    const info = resolveCandidateServiceCapacity(cid, candidateById.get(cid), resourceByCandidateId)
    // 只要候选集显式声明了容量字段（即使全员为 null 待核），即启用有限容量口径，避免全缺容量时退回无限消减
    if (info.hasField) return true
  }
  return false
}

function hasChannelMatchingContext(resolvedMode, hasChannelGaps, candidateIds, candidateById, resourceByCandidateId) {
  if (resolvedMode !== 'capacity_gap' || !hasChannelGaps) return false
  for (const cid of candidateIds) {
    const info = resolveCandidateServiceCapacity(cid, candidateById.get(cid), resourceByCandidateId)
    if (info.hasChannelFields && (info.dcCapacity !== null || info.acCapacity !== null)) return true
  }
  return false
}

function computeSingleChannelMarginalReduction({
  candId,
  coverList,
  remainingChannelGap,
  candidateTravelMinutes,
  limit,
  channelCapacityVehicles,
}) {
  if (channelCapacityVehicles === null || channelCapacityVehicles <= 1e-9) {
    return { gainsByGrid: new Map(), totalGain: 0 }
  }
  const times = candidateTravelMinutes?.[candId] || {}
  const weights = []
  let weightedGapSum = 0
  for (const gid of coverList) {
    const rem = remainingChannelGap.get(gid) || 0
    if (rem <= 1e-9) continue
    const m = times[gid]
    if (typeof m !== 'number' || !Number.isFinite(m) || m < 0 || m > limit) continue
    // 与 backend/siting.py:_e2sfca_decay_weight 严格同口径（暂保留三档分段，避免破坏共享契约样例 siting_bounded_capacity.json）
    const w = e2sfcaWeight(m, { thresholdMinutes: limit, decayMode: 'step' })
    if (w <= 0) continue
    weights.push({ gid, rem, w })
    weightedGapSum += rem * w
  }
  if (weightedGapSum <= 1e-9) {
    return { gainsByGrid: new Map(), totalGain: 0 }
  }
  const ratio = Math.min(1, channelCapacityVehicles / weightedGapSum)
  const gainsByGrid = new Map()
  let totalGain = 0
  for (const { gid, rem, w } of weights) {
    const delta = rem * Math.min(1, ratio * w)
    if (delta > 1e-9) {
      gainsByGrid.set(gid, delta)
      totalGain += delta
    }
  }
  return { gainsByGrid, totalGain }
}

// 与 backend/siting.py:_compute_candidate_marginal_reduction 同构的有限容量边际消减函数：
// 单站总消减严格 <= S_c，每格消减严格 <= 剩余缺口，支持快慢充双通道独立守恒（互不虚抵）。
function computeCandidateMarginalReduction({
  candId,
  coverList,
  remainingGapByGrid,
  remainingDcGapByGrid = null,
  remainingAcGapByGrid = null,
  candidateTravelMinutes,
  limit,
  serviceCapacityVehicles,
  dcServiceCapacityVehicles = null,
  acServiceCapacityVehicles = null,
  hasChannelMatching = false,
}) {
  if (
    hasChannelMatching
    && remainingDcGapByGrid instanceof Map
    && remainingAcGapByGrid instanceof Map
    && (dcServiceCapacityVehicles !== null || acServiceCapacityVehicles !== null)
  ) {
    const dcRes = computeSingleChannelMarginalReduction({
      candId,
      coverList,
      remainingChannelGap: remainingDcGapByGrid,
      candidateTravelMinutes,
      limit,
      channelCapacityVehicles: dcServiceCapacityVehicles ?? 0,
    })
    const acRes = computeSingleChannelMarginalReduction({
      candId,
      coverList,
      remainingChannelGap: remainingAcGapByGrid,
      candidateTravelMinutes,
      limit,
      channelCapacityVehicles: acServiceCapacityVehicles ?? 0,
    })
    const gainsByGrid = new Map()
    const dcGainsByGrid = new Map()
    const acGainsByGrid = new Map()
    const improvedIds = []
    let totalGain = 0
    let dcGain = 0
    let acGain = 0
    for (const gid of coverList) {
      let dg = dcRes.gainsByGrid.get(gid) || 0
      let ag = acRes.gainsByGrid.get(gid) || 0
      let sum = dg + ag
      if (sum <= 1e-9) continue
      const remTotal = remainingGapByGrid.get(gid) || 0
      if (sum > remTotal && sum > 1e-9) {
        const scale = remTotal / sum
        dg *= scale
        ag *= scale
        sum = dg + ag
      }
      if (sum > 1e-9) {
        gainsByGrid.set(gid, sum)
        if (dg > 1e-9) dcGainsByGrid.set(gid, dg)
        if (ag > 1e-9) acGainsByGrid.set(gid, ag)
        improvedIds.push(gid)
        totalGain += sum
        dcGain += dg
        acGain += ag
      }
    }
    return { improvedIds, gainsByGrid, dcGainsByGrid, acGainsByGrid, totalGain, dcGain, acGain }
  }

  const single = computeSingleChannelMarginalReduction({
    candId,
    coverList,
    remainingChannelGap: remainingGapByGrid,
    candidateTravelMinutes,
    limit,
    channelCapacityVehicles: serviceCapacityVehicles,
  })
  return {
    improvedIds: [...single.gainsByGrid.keys()],
    gainsByGrid: single.gainsByGrid,
    dcGainsByGrid: new Map(),
    acGainsByGrid: new Map(),
    totalGain: single.totalGain,
    dcGain: 0,
    acGain: 0,
  }
}

/**
 * 辅助决策指标：每万元消减缺口量（辆/时段·万元）。
 * 严守 null ≠ 0：投资成本缺失或 <= 0、或增量非有限数时返回 null（前端标「待核」）。
 */
export function computeGapReductionPer10kWan(gainedDemand, totalCapexWan) {
  if (typeof gainedDemand !== 'number' || !Number.isFinite(gainedDemand) || gainedDemand < 0) return null
  if (typeof totalCapexWan !== 'number' || !Number.isFinite(totalCapexWan) || totalCapexWan <= 0) return null
  return roundTo(gainedDemand / totalCapexWan, 3)
}

// L4 单方案覆盖评价（固定 10 分钟纯道路阈值，严格并集去重，每一格仅计一次）
export function evaluateSitePlan({
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  selectedCandidateIds = [],
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  resourceByCandidateId = null,
  candidates = null,
}) {
  const safeSelected = [...new Set(selectedCandidateIds.filter(Boolean))]
  const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
    ? travelLimitMinutes
    : FIXED_SITE_TRAVEL_LIMIT_MIN

  const zoneCtx = buildZoneDemandContext(zoneGridIds, gridBaselines, demandByGridId, limit, { sitingMode, twoStepAccess })
  const {
    sitingMode: resolvedMode,
    useDemandWeight,
    totalWeight,
    baselineCoveredByGrid,
    effectiveDemandByGrid,
    baselineCoveredWeight,
    supplyByGrid,
    gapByGrid,
    dcGapByGrid,
    acGapByGrid,
    hasChannelGaps,
    gClassByGrid,
  } = zoneCtx

  const candidateById = new Map((Array.isArray(candidates) ? candidates : []).filter(Boolean).map(c => [c.id, c]))
  const allCandidateIds = [...new Set([
    ...safeSelected,
    ...(Array.isArray(candidates) ? candidates.filter(Boolean).map(c => c.id) : []),
    ...(resourceByCandidateId ? Object.keys(resourceByCandidateId) : []),
  ])]
  const useBoundedCapacity = hasBoundedCapacityContext(resolvedMode, allCandidateIds, candidateById, resourceByCandidateId)
  const useChannelMatching = useBoundedCapacity && hasChannelMatchingContext(
    resolvedMode,
    hasChannelGaps,
    allCandidateIds,
    candidateById,
    resourceByCandidateId,
  )

  const boundedGainByGrid = new Map()
  const boundedDcGainByGrid = new Map()
  const boundedAcGainByGrid = new Map()
  let hasPendingCapacity = false
  let totalDcGain = 0
  let totalAcGain = 0
  if (useBoundedCapacity && safeSelected.length > 0) {
    const remainingGap = new Map(gapByGrid)
    const remainingDcGap = useChannelMatching ? new Map(dcGapByGrid) : null
    const remainingAcGap = useChannelMatching ? new Map(acGapByGrid) : null
    for (const cid of safeSelected) {
      const capInfo = resolveCandidateServiceCapacity(cid, candidateById.get(cid), resourceByCandidateId)
      if (capInfo.capacity === null) {
        hasPendingCapacity = true
        continue
      }
      const reduced = computeCandidateMarginalReduction({
        candId: cid,
        coverList: zoneGridIds,
        remainingGapByGrid: remainingGap,
        remainingDcGapByGrid: remainingDcGap,
        remainingAcGapByGrid: remainingAcGap,
        candidateTravelMinutes,
        limit,
        serviceCapacityVehicles: capInfo.capacity,
        dcServiceCapacityVehicles: capInfo.dcCapacity,
        acServiceCapacityVehicles: capInfo.acCapacity,
        hasChannelMatching: useChannelMatching,
      })
      for (const [gid, delta] of reduced.gainsByGrid) {
        boundedGainByGrid.set(gid, (boundedGainByGrid.get(gid) || 0) + delta)
        remainingGap.set(gid, Math.max(0, (remainingGap.get(gid) || 0) - delta))
      }
      if (useChannelMatching) {
        for (const [gid, dg] of reduced.dcGainsByGrid) {
          boundedDcGainByGrid.set(gid, (boundedDcGainByGrid.get(gid) || 0) + dg)
          remainingDcGap.set(gid, Math.max(0, (remainingDcGap.get(gid) || 0) - dg))
          totalDcGain += dg
        }
        for (const [gid, ag] of reduced.acGainsByGrid) {
          boundedAcGainByGrid.set(gid, (boundedAcGainByGrid.get(gid) || 0) + ag)
          remainingAcGap.set(gid, Math.max(0, (remainingAcGap.get(gid) || 0) - ag))
          totalAcGain += ag
        }
      }
    }
  }

  const demand = { before: 0, after: 0, total: 0 }
  let blindGain = 0
  let capacityGapGain = 0
  let replacementGain = 0
  let g1RelievedCount = 0
  let g2RelievedCount = 0
  let existingCoveredGridCount = 0
  const newlyCoveredGridIds = []
  const uncoveredGridIds = []
  const gridStates = {}

  for (const gid of zoneGridIds) {
    const base = gridBaselines[gid] || {
      gridId: gid,
      baselineMinutes: null,
      baselineCovered: false,
      routeStatus: 'unreachable',
    }
    const gClass = gClassByGrid.get(gid) || null
    const rawDemand = gClass === 'G0' ? null : effectiveDemandByGrid.get(gid)
    const gridDemand = typeof rawDemand === 'number' && Number.isFinite(rawDemand) ? Math.max(0, rawDemand) : 0

    const baselineMinutes = typeof base.baselineMinutes === 'number' && Number.isFinite(base.baselineMinutes)
      ? base.baselineMinutes
      : null
    const baselineCovered = Boolean(baselineCoveredByGrid.get(gid))

    let bestCandidateId = null
    let bestCandidateMinutes = null
    for (const cid of safeSelected) {
      const m = candidateTravelMinutes?.[cid]?.[gid]
      if (typeof m !== 'number' || !Number.isFinite(m) || m < 0) continue
      if (bestCandidateMinutes === null || m < bestCandidateMinutes) {
        bestCandidateMinutes = m
        bestCandidateId = cid
      }
    }

    const candidateReaches = bestCandidateMinutes !== null && bestCandidateMinutes <= limit
    const boundedDelta = useBoundedCapacity ? (boundedGainByGrid.get(gid) || 0) : null
    const effectiveReaches = useBoundedCapacity ? boundedDelta > 1e-9 : candidateReaches
    const coveredAfter = baselineCovered || effectiveReaches
    demand.total += gridDemand
    const supply = supplyByGrid.get(gid)
    const gap = gapByGrid.get(gid)
    const gainedOnGrid = useBoundedCapacity ? boundedDelta : (candidateReaches ? gap : 0)
    demand.before += gridDemand * supply
    demand.after += useBoundedCapacity
      ? Math.min(gridDemand, gridDemand * supply + (useDemandWeight ? gainedOnGrid : 0))
      : (candidateReaches ? gridDemand : gridDemand * supply)
    let status = 'uncovered'
    if (baselineCovered) {
      status = 'existing_covered'
      existingCoveredGridCount += 1
    } else if (effectiveReaches) {
      status = 'newly_covered'
      newlyCoveredGridIds.push(gid)
    } else {
      uncoveredGridIds.push(gid)
    }
    if (gainedOnGrid > 1e-9) {
      const split = splitGridGainByBlindness({
        gid,
        totalDelta: gainedOnGrid,
        dcDelta: useChannelMatching ? (boundedDcGainByGrid.get(gid) || 0) : 0,
        acDelta: useChannelMatching ? (boundedAcGainByGrid.get(gid) || 0) : 0,
        useChannelMatching,
        resolvedMode,
        zoneCtx,
      })
      blindGain += split.blind
      capacityGapGain += split.capacityGap
      replacementGain += split.replacement
      if (resolvedMode === 'capacity_gap') {
        if (gClass === 'G1') g1RelievedCount += 1
        else if (gClass === 'G2') g2RelievedCount += 1
      }
    }

    let effectiveMinutes = baselineMinutes
    if (bestCandidateMinutes !== null && (effectiveMinutes === null || bestCandidateMinutes < effectiveMinutes)) {
      effectiveMinutes = bestCandidateMinutes
    }

    gridStates[gid] = {
      gridId: gid,
      status,
      gClass,
      baselineCovered,
      coveredAfter,
      baselineMinutes,
      bestCandidateId,
      bestCandidateMinutes,
      effectiveMinutes,
      routeStatus: base.routeStatus || 'ok',
      demandValue: Number.isFinite(rawDemand) ? gridDemand : null,
      baselineSupply: supply,
      reliableGap: Number.isFinite(rawDemand) ? gridDemand * (1 - supply) : null,
    }
  }

  const planCoveredWeight = Math.min(totalWeight, baselineCoveredWeight + blindGain + capacityGapGain + replacementGain)
  const baselineCoveragePct = totalWeight > 0 ? roundTo((baselineCoveredWeight / totalWeight) * 100, 1) : 0
  const planCoveragePct = totalWeight > 0 ? roundTo((planCoveredWeight / totalWeight) * 100, 1) : 0
  const gainPctPoints = roundTo(planCoveragePct - baselineCoveragePct, 1)
  const baselineGapDemand = roundTo(Math.max(0, totalWeight - baselineCoveredWeight), 1)
  const remainingGapDemand = roundTo(Math.max(0, totalWeight - planCoveredWeight), 1)
  const gainedDemand = roundTo(Math.max(0, planCoveredWeight - baselineCoveredWeight), 1)

  const existingGridSharePct = zoneGridIds.length > 0
    ? roundTo((existingCoveredGridCount / zoneGridIds.length) * 100, 1)
    : 0
  const newlyGridSharePct = zoneGridIds.length > 0
    ? roundTo((newlyCoveredGridIds.length / zoneGridIds.length) * 100, 1)
    : 0

  return {
    sitingMode: resolvedMode,
    boundedCapacity: useBoundedCapacity,
    channelMatched: useChannelMatching,
    hasPendingCapacity,
    selectedCandidateIds: safeSelected,
    travelLimitMinutes: limit,
    demandBasis: useDemandWeight ? 'estimated_demand' : 'grid_count_fallback',
    demandUnitLabel: useDemandWeight ? (resolvedMode === 'capacity_gap' ? '辆 / 时段' : '需求指数 / 时段') : '格 / 时段',
    totalGridCount: zoneGridIds.length,
    coverage: {
      mode: resolvedMode,
      boundedCapacity: useBoundedCapacity,
      channelMatched: useChannelMatching,
      blindGain: roundTo(blindGain, 6),
      capacityGapGain: roundTo(capacityGapGain, 6),
      replacementGain: roundTo(replacementGain, 6),
      dcGain: roundTo(totalDcGain, 6),
      acGain: roundTo(totalAcGain, 6),
      g1RelievedCount,
      g2RelievedCount,
      grid: {
        before: existingCoveredGridCount,
        after: existingCoveredGridCount + newlyCoveredGridIds.length,
        total: zoneGridIds.length,
      },
      demand: demand.total > 0 ? demand : null,
    },
    totalDemandWeight: roundTo(totalWeight, 1),
    baselineCoveragePct,
    planCoveragePct,
    gainPctPoints,
    baselineGapDemand,
    remainingGapDemand,
    gainedDemand,
    existingCoveredGridCount,
    newlyCoveredGridIds,
    newlyCoveredGridCount: newlyCoveredGridIds.length,
    uncoveredGridIds,
    uncoveredGridCount: uncoveredGridIds.length,
    existingGridSharePct,
    newlyGridSharePct,
    gridStates,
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

/** 估算候选点参与带约束选址时的工程资源属性（CAPEX、配变负荷/上限、高峰排队时长与有效服务能力 S_c）。 */
export function estimateCandidateSitingResources({
  candidate,
  stationConfig = null,
  landMode = 'coop',
  substations = [],
  zoneGridIds = [],
  gridBaselines = null,
  demandByGridId = {},
  candidateTravelMinutes = {},
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  dayType = 'weekday',
  timePeriod = 'morning',
  utilizationFactor = DEFAULT_UTILIZATION_FACTOR,
} = {}) {
  if (!candidate) return null
  const breakdown = estimateCandidateCapexBreakdown({ candidate, stationConfig, landMode, substations })
  const explicitCapex = toNonNegativeFiniteOrNull(candidate.capexWan)
  const capexWan = explicitCapex !== null ? explicitCapex : breakdown.capexWan

  const explicitLoad = toNonNegativeFiniteOrNull(candidate.transformerLoadKva)
  const transformerLoadKva = explicitLoad !== null
    ? explicitLoad
    : breakdown.cfg.transformerKva

  const transformerCapacityKva = toNonNegativeFiniteOrNull(candidate.transformerCapacityKva)
  const serviceCapacity = computeCandidateServiceCapacity({
    candidate,
    stationConfig,
    dayType,
    timePeriod,
    utilizationFactor,
  })

  let estimatedQueueMinutes = toNonNegativeFiniteOrNull(candidate.estimatedQueueMinutes)
  if (estimatedQueueMinutes === null) {
    const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
      ? travelLimitMinutes
      : FIXED_SITE_TRAVEL_LIMIT_MIN
    const times = candidateTravelMinutes?.[candidate.id] || {}
    const hasBaselines = Boolean(gridBaselines && typeof gridBaselines === 'object' && Object.keys(gridBaselines).length > 0)
    let capturedDemand = 0

    for (const gid of zoneGridIds) {
      const m = times[gid]
      const d = demandByGridId?.[gid]
      if (typeof m !== 'number' || !Number.isFinite(m) || m < 0 || m > limit || typeof d !== 'number' || !Number.isFinite(d) || d <= 0) {
        continue
      }
      if (hasBaselines) {
        const base = gridBaselines[gid]
        const baseCovered = isGridBaselineCoveredAtLimit(base, limit)
        if (!baseCovered) {
          // 盲区网格缺乏既有竞争站，新站按距离衰减直接承接
          capturedDemand += d * Math.max(0.45, Math.exp(-m / 12))
        } else {
          // 已覆盖网格存在既有站分担：按邻近引力 + 车程缩短分流系数估算新站实际获客
          const proximityShare = 0.08 * Math.exp(-m / 5.5)
          const baseMin = typeof base?.baselineMinutes === 'number' && Number.isFinite(base.baselineMinutes)
            ? base.baselineMinutes
            : null
          const diversionShare = baseMin !== null && baseMin > m && baseMin > 0
            ? Math.min(0.34, 0.42 * (baseMin - m) / baseMin)
            : 0
          capturedDemand += d * Math.min(0.42, proximityShare + diversionShare)
        }
      } else {
        // 未提供基线时按竞争性距离衰减折算单站可获客份额，避免把全片区需求全部压到单站
        capturedDemand += d * 0.15 * Math.exp(-m / 5.5)
      }
    }

    // 统一复用 serviceQueueModel.js 排队估算模型，消除选址与服务监控排队公式分裂
    const powerFactor = Math.max(0.75, Math.min(1.35, Math.sqrt(breakdown.cfg.gunPowerKw / 120)))
    const hourlyGunCapacity = Math.max(1, breakdown.cfg.gunCount * (60 / 35) * powerFactor)
    const peakHourlyArrivals = capturedDemand * 0.28
    const hourlyRatio = peakHourlyArrivals / hourlyGunCapacity
    const queueResult = estimateQueueWaitMinutes({
      isOpen: true,
      statusKey: 'available',
      loadRatio: hourlyRatio,
      dcGuns: breakdown.cfg.dcGunCount,
      acGuns: breakdown.cfg.acGunCount,
      effectiveGuns: breakdown.cfg.gunCount,
      dcGunRatedKw: breakdown.cfg.dcGunCount > 0 ? breakdown.cfg.gunPowerKw : null,
      acGunRatedKw: breakdown.cfg.acGunCount > 0 ? 7 : null,
    })
    estimatedQueueMinutes = queueResult.estimatedMinutes
  }

  return {
    capexWan,
    transformerLoadKva,
    transformerCapacityKva,
    estimatedQueueMinutes,
    serviceCapacityVehicles: serviceCapacity.capacityVehicles,
    dcServiceCapacityVehicles: serviceCapacity.dcCapacityVehicles,
    acServiceCapacityVehicles: serviceCapacity.acCapacityVehicles,
    capacityPending: serviceCapacity.capacityVehicles === null,
  }
}

function checkCandidateResourceConstraints(cand, resource, constraints = {}) {
  const reasons = []
  const capex = toNonNegativeFiniteOrNull(resource?.capexWan ?? cand?.capexWan)
  const kvaLoad = toNonNegativeFiniteOrNull(resource?.transformerLoadKva ?? cand?.transformerLoadKva)
  const kvaCap = toNonNegativeFiniteOrNull(resource?.transformerCapacityKva ?? cand?.transformerCapacityKva)
  const queueMin = toNonNegativeFiniteOrNull(resource?.estimatedQueueMinutes ?? cand?.estimatedQueueMinutes)

  const maxBudget = toNonNegativeFiniteOrNull(constraints?.maxBudgetWan)
  const maxTotalKva = toNonNegativeFiniteOrNull(constraints?.maxTotalTransformerKva)
  const maxQueue = toNonNegativeFiniteOrNull(constraints?.maxQueueMinutes)

  if (kvaLoad !== null && kvaCap !== null && kvaLoad > kvaCap + 1e-6) {
    reasons.push('transformer_capacity_exceeded')
  }
  if (maxQueue !== null && queueMin !== null && queueMin > maxQueue + 1e-6) {
    reasons.push('queue_limit_exceeded')
  }
  if (maxBudget !== null) {
    if (capex === null) reasons.push('missing_capex_for_budget')
    else if (capex > maxBudget + 1e-6) reasons.push('budget_exceeded')
  }
  if (maxTotalKva !== null) {
    if (kvaLoad === null) reasons.push('missing_transformer_load')
    else if (kvaLoad > maxTotalKva + 1e-6) reasons.push('total_transformer_exceeded')
  }
  return reasons
}

function summarizeResourceUsage(selectedIds, resourceByCandidateId, constraints = {}) {
  let totalCapexWan = 0
  let totalTransformerKva = 0
  let allCapexKnown = true
  let allKvaKnown = true
  let maxStationQueueMinutes = null
  for (const cid of selectedIds) {
    const res = resourceByCandidateId?.[cid] || {}
    const c = toNonNegativeFiniteOrNull(res.capexWan)
    const k = toNonNegativeFiniteOrNull(res.transformerLoadKva)
    const q = toNonNegativeFiniteOrNull(res.estimatedQueueMinutes)
    if (c !== null) totalCapexWan += c
    else allCapexKnown = false
    if (k !== null) totalTransformerKva += k
    else allKvaKnown = false
    if (q !== null) {
      maxStationQueueMinutes = maxStationQueueMinutes === null ? q : Math.max(maxStationQueueMinutes, q)
    }
  }
  return {
    stationCount: selectedIds.length,
    totalCapexWan: allCapexKnown ? roundTo(totalCapexWan, 1) : null,
    maxBudgetWan: constraints?.maxBudgetWan ?? null,
    totalTransformerKva: allKvaKnown ? roundTo(totalTransformerKva, 1) : null,
    maxTotalTransformerKva: constraints?.maxTotalTransformerKva ?? null,
    maxStationQueueMinutes: maxStationQueueMinutes === null ? null : roundTo(maxStationQueueMinutes, 1),
    maxQueueMinutes: constraints?.maxQueueMinutes ?? null,
  }
}

// L3 最大覆盖贪心求解（支持无约束基线与预算/配变/排队工程约束）
export function solveGreedyMaxCoverage(options = {}) {
  return solveConstrainedGreedyMaxCoverage({
    ...options,
    constraints: null,
  })
}

export function solveConstrainedGreedyMaxCoverage({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  maxStations = 2,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  constraints = null,
  resourceByCandidateId = {},
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
}) {
  const budget = Math.max(0, Math.min(20, Math.floor(Number(maxStations) || 0)))
  const safeConstraints = constraints || {}
  const maxBudget = safeConstraints.maxBudgetWan ?? null
  const maxTotalKva = safeConstraints.maxTotalTransformerKva ?? null

  const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
    ? travelLimitMinutes
    : FIXED_SITE_TRAVEL_LIMIT_MIN
  const zoneCtx = buildZoneDemandContext(zoneGridIds, gridBaselines, demandByGridId, limit, { sitingMode, twoStepAccess })
  const {
    sitingMode: resolvedMode,
    totalWeight,
    baselineCoveredWeight,
    baselineCoveredByGrid,
    gapByGrid,
    dcGapByGrid,
    acGapByGrid,
    hasChannelGaps,
    gapGridIds,
  } = zoneCtx

  const candidateById = new Map(candidates.filter(Boolean).map(c => [c.id, c]))
  const candidateIds = candidates.filter(Boolean).map(c => c.id)
  const hasBoundedCapacity = hasBoundedCapacityContext(
    resolvedMode,
    candidateIds,
    candidateById,
    resourceByCandidateId,
  )
  const hasChannelMatching = hasBoundedCapacity && hasChannelMatchingContext(
    resolvedMode,
    hasChannelGaps,
    candidateIds,
    candidateById,
    resourceByCandidateId,
  )

  const rejectedCandidates = []
  const eligibleCandidates = []
  for (const cand of candidates) {
    const ver = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    if (!ver.eligible) continue
    const res = resourceByCandidateId[cand.id] || {
      capexWan: cand.capexWan,
      transformerLoadKva: cand.transformerLoadKva,
      transformerCapacityKva: cand.transformerCapacityKva,
      estimatedQueueMinutes: cand.estimatedQueueMinutes,
    }
    const reasons = checkCandidateResourceConstraints(cand, res, safeConstraints)
    if (hasBoundedCapacity) {
      const capInfo = resolveCandidateServiceCapacity(cand.id, cand, resourceByCandidateId)
      if (capInfo.capacity === null) {
        reasons.push('missing_service_capacity')
      }
    }
    if (reasons.length > 0) {
      rejectedCandidates.push({ candidateId: cand.id, reasons })
    } else {
      eligibleCandidates.push(cand)
    }
  }

  // 只对候选点可触达的缺口算边际，保留未舍入权重。
  const coverableByCandId = new Map()
  for (const cand of eligibleCandidates) {
    const times = candidateTravelMinutes?.[cand.id] || {}
    const coverList = []
    for (const gid of gapGridIds) {
      const m = times[gid]
      if (typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= limit) {
        coverList.push(gid)
      }
    }
    coverableByCandId.set(cand.id, coverList)
  }

  function runGreedyPass(strategy) {
    const passSelectedIds = []
    const passSelectedSet = new Set()
    const passCoveredNew = new Set()
    const remainingGap = new Map(gapByGrid)
    const remainingDcGap = hasChannelMatching ? new Map(dcGapByGrid) : null
    const remainingAcGap = hasChannelMatching ? new Map(acGapByGrid) : null
    const passRounds = []
    let passCoveredWeight = baselineCoveredWeight
    let usedBudgetWan = 0
    let usedTransformerKva = 0
    let passStoppedReason = budget === 0 ? 'budget_zero' : 'budget_reached'

    for (let roundIdx = 1; roundIdx <= budget; roundIdx += 1) {
      const notSelected = eligibleCandidates.filter(c => !passSelectedSet.has(c.id))
      if (notSelected.length === 0) {
        passStoppedReason = 'no_eligible_candidates'
        break
      }

      const remaining = notSelected.filter((cand) => {
        const res = resourceByCandidateId[cand.id] || cand
        const cost = Number(res.capexWan) || 0
        const kva = Number(res.transformerLoadKva) || 0
        if (maxBudget != null && usedBudgetWan + cost > maxBudget + 1e-6) return false
        if (maxTotalKva != null && usedTransformerKva + kva > maxTotalKva + 1e-6) return false
        return true
      })
      if (remaining.length === 0) {
        passStoppedReason = 'resource_limit_reached'
        break
      }

      let bestPick = null
      for (const cand of remaining) {
        const coverList = coverableByCandId.get(cand.id) || []
        let marginalDemand = 0
        let newGrids = []
        let gainsByGrid = null
        let dcGainsByGrid = null
        let acGainsByGrid = null
        if (hasBoundedCapacity) {
          const capInfo = resolveCandidateServiceCapacity(cand.id, cand, resourceByCandidateId)
          const reduced = computeCandidateMarginalReduction({
            candId: cand.id,
            coverList,
            remainingGapByGrid: remainingGap,
            remainingDcGapByGrid: remainingDcGap,
            remainingAcGapByGrid: remainingAcGap,
            candidateTravelMinutes,
            limit,
            serviceCapacityVehicles: capInfo.capacity,
            dcServiceCapacityVehicles: capInfo.dcCapacity,
            acServiceCapacityVehicles: capInfo.acCapacity,
            hasChannelMatching,
          })
          marginalDemand = reduced.totalGain
          newGrids = reduced.improvedIds
          gainsByGrid = reduced.gainsByGrid
          dcGainsByGrid = reduced.dcGainsByGrid
          acGainsByGrid = reduced.acGainsByGrid
        } else {
          for (const gid of coverList) {
            if (passCoveredNew.has(gid)) continue
            const w = gapByGrid.get(gid) || 0
            marginalDemand += w
            newGrids.push(gid)
          }
        }
        if (marginalDemand <= 1e-9) continue

        let rankScore = marginalDemand
        if (strategy === 'density') {
          const res = resourceByCandidateId[cand.id] || cand
          const cost = Number(res.capexWan) || 0
          const kva = Number(res.transformerLoadKva) || 0
          let costRatio = 0
          if (maxBudget != null && maxBudget > 0) costRatio = Math.max(costRatio, cost / maxBudget)
          if (maxTotalKva != null && maxTotalKva > 0) costRatio = Math.max(costRatio, kva / maxTotalKva)
          rankScore = costRatio <= 1e-9 ? Infinity : marginalDemand / costRatio
        }

        if (!bestPick) {
          bestPick = { candidate: cand, rankScore, marginalDemand, newGrids, gainsByGrid, dcGainsByGrid, acGainsByGrid }
        } else {
          const sameScore = (
            (!Number.isFinite(rankScore) && !Number.isFinite(bestPick.rankScore))
            || Math.abs(rankScore - bestPick.rankScore) <= 1e-9
          )
          const sameGain = Math.abs(marginalDemand - bestPick.marginalDemand) <= 1e-9
          const isBetter = (
            (!sameScore && rankScore > bestPick.rankScore)
            || (sameScore && !sameGain && marginalDemand > bestPick.marginalDemand)
            || (sameScore && sameGain && newGrids.length > bestPick.newGrids.length)
            || (
              sameScore
              && sameGain
              && newGrids.length === bestPick.newGrids.length
              && cand.id.localeCompare(bestPick.candidate.id) < 0
            )
          )
          if (isBetter) {
            bestPick = { candidate: cand, rankScore, marginalDemand, newGrids, gainsByGrid, dcGainsByGrid, acGainsByGrid }
          }
        }
      }

      if (!bestPick) {
        passStoppedReason = 'no_positive_gain'
        break
      }

      const prevPct = totalWeight > 0 ? roundTo((passCoveredWeight / totalWeight) * 100, 1) : 0
      const chosenRes = resourceByCandidateId[bestPick.candidate.id] || bestPick.candidate
      usedBudgetWan += Number(chosenRes.capexWan) || 0
      usedTransformerKva += Number(chosenRes.transformerLoadKva) || 0

      passSelectedIds.push(bestPick.candidate.id)
      passSelectedSet.add(bestPick.candidate.id)
      if (hasBoundedCapacity && bestPick.gainsByGrid) {
        for (const [gid, delta] of bestPick.gainsByGrid) {
          const nextRem = Math.max(0, (remainingGap.get(gid) || 0) - delta)
          remainingGap.set(gid, nextRem)
          if (nextRem <= 1e-9) passCoveredNew.add(gid)
        }
        if (hasChannelMatching) {
          if (bestPick.dcGainsByGrid) {
            for (const [gid, dg] of bestPick.dcGainsByGrid) {
              remainingDcGap.set(gid, Math.max(0, (remainingDcGap.get(gid) || 0) - dg))
            }
          }
          if (bestPick.acGainsByGrid) {
            for (const [gid, ag] of bestPick.acGainsByGrid) {
              remainingAcGap.set(gid, Math.max(0, (remainingAcGap.get(gid) || 0) - ag))
            }
          }
        }
      } else {
        for (const gid of bestPick.newGrids) passCoveredNew.add(gid)
      }
      passCoveredWeight += bestPick.marginalDemand

      const nextPct = totalWeight > 0 ? roundTo((passCoveredWeight / totalWeight) * 100, 1) : 0
      const blind = bestPick.newGrids.filter(gid => !baselineCoveredByGrid.get(gid))
      let blindGain = 0
      let capacityGapGain = 0
      let replacementGain = 0
      for (const gid of bestPick.newGrids) {
        const delta = hasBoundedCapacity && bestPick.gainsByGrid
          ? (bestPick.gainsByGrid.get(gid) || 0)
          : (gapByGrid.get(gid) || 0)
        const split = splitGridGainByBlindness({
          gid,
          totalDelta: delta,
          dcDelta: hasChannelMatching && bestPick.dcGainsByGrid ? (bestPick.dcGainsByGrid.get(gid) || 0) : 0,
          acDelta: hasChannelMatching && bestPick.acGainsByGrid ? (bestPick.acGainsByGrid.get(gid) || 0) : 0,
          useChannelMatching: hasChannelMatching,
          resolvedMode,
          zoneCtx,
        })
        blindGain += split.blind
        capacityGapGain += split.capacityGap
        replacementGain += split.replacement
      }
      passRounds.push({
        round: roundIdx,
        candidateId: bestPick.candidate.id,
        candidateCode: bestPick.candidate.code,
        candidateName: bestPick.candidate.name,
        marginalDemand: roundTo(bestPick.marginalDemand, 1),
        marginalPctPoints: roundTo(nextPct - prevPct, 1),
        marginalGrids: bestPick.newGrids.length,
        newlyCoveredGridIds: blind,
        blindGain: roundTo(blindGain, 6),
        capacityGapGain: resolvedMode === 'capacity_gap' ? roundTo(capacityGapGain, 6) : 0,
        replacementGain: resolvedMode === 'capacity_gap' ? 0 : roundTo(replacementGain, 6),
        cumulativeCoveragePct: nextPct,
        remainingGapDemand: roundTo(Math.max(0, totalWeight - passCoveredWeight), 1),
      })
    }

    return {
      selectedIds: passSelectedIds,
      rounds: passRounds,
      stoppedReason: passStoppedReason,
      totalGain: passCoveredWeight - baselineCoveredWeight,
      newGridCount: passCoveredNew.size,
    }
  }

  let bestPass = runGreedyPass('gain')
  if (maxBudget != null || maxTotalKva != null) {
    // 带预算/配变容量上限时同步跑「单位资源性价比贪心」，两路取优防止单座高价站占满预算
    const densityPass = runGreedyPass('density')
    const gainDiff = densityPass.totalGain - bestPass.totalGain
    const densityBetter = (
      gainDiff > 1e-9
      || (Math.abs(gainDiff) <= 1e-9 && densityPass.newGridCount > bestPass.newGridCount)
      || (
        Math.abs(gainDiff) <= 1e-9
        && densityPass.newGridCount === bestPass.newGridCount
        && densityPass.selectedIds.length < bestPass.selectedIds.length
      )
    )
    if (densityBetter) bestPass = densityPass
  }

  const finalEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: bestPass.selectedIds,
    travelLimitMinutes: limit,
    sitingMode,
    twoStepAccess,
    resourceByCandidateId: hasBoundedCapacity ? resourceByCandidateId : null,
    candidates,
  })

  return {
    sitingMode: resolvedMode,
    boundedCapacity: hasBoundedCapacity,
    channelMatched: hasChannelMatching,
    selectedIds: bestPass.selectedIds,
    rounds: bestPass.rounds,
    stoppedReason: bestPass.stoppedReason,
    evaluation: finalEval,
    rejectedCandidates,
    resourceUsage: summarizeResourceUsage(bestPass.selectedIds, resourceByCandidateId, safeConstraints),
  }
}

/** 零依赖前端同口径全局精确求解器（分支定界 Branch-and-Bound，与后端 MILP/BnB 等价）。 */
export function solveExactMaxCoverage({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  maxStations = 2,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  constraints = null,
  resourceByCandidateId = {},
  nodeLimit = 120000,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
}) {
  const budget = Math.max(0, Math.min(20, Math.floor(Number(maxStations) || 0)))
  const safeConstraints = constraints || {}
  const maxBudget = safeConstraints.maxBudgetWan ?? null
  const maxTotalKva = safeConstraints.maxTotalTransformerKva ?? null
  const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
    ? travelLimitMinutes
    : FIXED_SITE_TRAVEL_LIMIT_MIN

  const greedySeed = solveConstrainedGreedyMaxCoverage({
    zoneGridIds,
    candidates,
    checklistByCandidateId,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    maxStations: budget,
    travelLimitMinutes: limit,
    constraints: safeConstraints,
    resourceByCandidateId,
    sitingMode,
    twoStepAccess,
  })

  if (greedySeed.boundedCapacity) {
    // 带单站容量上限的连续分配问题返回贪心可行解并显式标明 optimal=false，避免位掩码高估容量。
    return {
      selectedIds: [...greedySeed.selectedIds],
      optimal: false,
      boundedCapacity: true,
      method: 'bounded_capacity_greedy',
      nodesExplored: 0,
      evaluation: greedySeed.evaluation,
      rejectedCandidates: greedySeed.rejectedCandidates,
      resourceUsage: greedySeed.resourceUsage,
    }
  }

  // 与 evaluateSitePlan / 贪心严格共用同一套按 limit 重算的基线覆盖集合与未舍入需求权重
  const { gapByGrid, gapGridIds: uncoveredGrids } = buildZoneDemandContext(
    zoneGridIds,
    gridBaselines,
    demandByGridId,
    limit,
    { sitingMode, twoStepAccess },
  )
  const demandWeights = uncoveredGrids.map(gid => gapByGrid.get(gid))

  if (budget === 0 || uncoveredGrids.length === 0) {
    return {
      selectedIds: [...greedySeed.selectedIds].sort(),
      optimal: true,
      nodesExplored: 1,
      evaluation: greedySeed.evaluation,
      rejectedCandidates: greedySeed.rejectedCandidates,
      resourceUsage: greedySeed.resourceUsage,
    }
  }

  const rejectedSet = new Set(greedySeed.rejectedCandidates.map(r => r.candidateId))
  const nGrids = uncoveredGrids.length
  const items = []
  const itemById = new Map()
  for (const cand of candidates) {
    const ver = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    if (!ver.eligible || rejectedSet.has(cand.id)) continue
    const times = candidateTravelMinutes?.[cand.id] || {}
    const coveredIndices = []
    let soloGain = 0
    for (let i = 0; i < nGrids; i += 1) {
      const m = times[uncoveredGrids[i]]
      if (typeof m === 'number' && Number.isFinite(m) && m >= 0 && m <= limit) {
        coveredIndices.push(i)
        soloGain += demandWeights[i]
      }
    }
    if (soloGain <= 0) continue
    const res = resourceByCandidateId[cand.id] || cand
    const item = {
      id: cand.id,
      coveredIndices,
      soloGain,
      gridCount: coveredIndices.length,
      cost: Number(res.capexWan) || 0,
      kva: Number(res.transformerLoadKva) || 0,
    }
    items.push(item)
    itemById.set(cand.id, item)
  }
  items.sort((a, b) => (b.soloGain - a.soloGain) || (b.gridCount - a.gridCount) || a.id.localeCompare(b.id))

  // 用未舍入的精确权重重算贪心种子下界，杜绝 0.1 向上舍入虚高 bestGain 导致剪掉真正全局最优解
  const seedSorted = [...greedySeed.selectedIds].sort()
  const seedCoveredMask = new Uint8Array(nGrids)
  let bestGain = 0
  let bestGridCount = 0
  for (const cid of seedSorted) {
    const item = itemById.get(cid)
    if (!item) continue
    for (const gi of item.coveredIndices) {
      if (seedCoveredMask[gi] === 0) {
        seedCoveredMask[gi] = 1
        bestGain += demandWeights[gi]
        bestGridCount += 1
      }
    }
  }
  let bestIds = seedSorted

  const coveredCount = new Int32Array(nGrids)
  let nodesExplored = 0
  let truncated = false

  function isBetterExact(gain, gridCount, ids) {
    if (gain > bestGain + 1e-9) return true
    if (Math.abs(gain - bestGain) > 1e-9) return false
    if (gridCount !== bestGridCount) return gridCount > bestGridCount
    if (ids.length !== bestIds.length) return ids.length < bestIds.length
    const aStr = ids.join('|')
    const bStr = bestIds.join('|')
    return aStr < bStr
  }

  function dfs(startIdx, chosenIds, usedBudget, usedKva, currentGain, currentGridCount) {
    if (nodesExplored >= nodeLimit) {
      truncated = true
      return
    }
    nodesExplored += 1

    const sorted = [...chosenIds].sort()
    if (isBetterExact(currentGain, currentGridCount, sorted)) {
      bestGain = currentGain
      bestGridCount = currentGridCount
      bestIds = sorted
    }

    const slotsLeft = budget - chosenIds.length
    if (slotsLeft <= 0 || startIdx >= items.length) return

    const branchList = []
    for (let idx = startIdx; idx < items.length; idx += 1) {
      const item = items[idx]
      if (maxBudget != null && usedBudget + item.cost > maxBudget + 1e-6) continue
      if (maxTotalKva != null && usedKva + item.kva > maxTotalKva + 1e-6) continue

      let mGain = 0
      let mGrids = 0
      for (const gi of item.coveredIndices) {
        if (coveredCount[gi] === 0) {
          mGain += demandWeights[gi]
          mGrids += 1
        }
      }
      if (mGain <= 0) continue
      branchList.push({ item, mGain, mGrids, origIdx: idx })
    }

    if (branchList.length === 0) return
    branchList.sort((a, b) => (b.mGain - a.mGain) || (b.mGrids - a.mGrids) || a.item.id.localeCompare(b.item.id))

    let optimistic = currentGain
    for (let i = 0; i < Math.min(slotsLeft, branchList.length); i += 1) {
      optimistic += branchList[i].mGain
    }
    if (optimistic < bestGain - 1e-9) return

    for (const branch of branchList) {
      if (truncated) break
      const { item, mGain, mGrids, origIdx } = branch
      for (const gi of item.coveredIndices) coveredCount[gi] += 1
      chosenIds.push(item.id)

      dfs(
        origIdx + 1,
        chosenIds,
        usedBudget + item.cost,
        usedKva + item.kva,
        currentGain + mGain,
        currentGridCount + mGrids,
      )

      chosenIds.pop()
      for (const gi of item.coveredIndices) coveredCount[gi] -= 1
    }
  }

  dfs(0, [], 0, 0, 0, 0)

  const evaluation = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: bestIds,
    travelLimitMinutes,
    sitingMode,
    twoStepAccess,
  })

  return {
    selectedIds: bestIds,
    optimal: !truncated,
    nodesExplored,
    evaluation,
    rejectedCandidates: greedySeed.rejectedCandidates,
    resourceUsage: summarizeResourceUsage(bestIds, resourceByCandidateId, safeConstraints),
  }
}

export function compareSitingSolvers(options = {}) {
  const greedy = solveConstrainedGreedyMaxCoverage(options)
  const exact = solveExactMaxCoverage(options)
  const gapDemand = roundTo(Math.max(0, (exact.evaluation?.gainedDemand ?? 0) - (greedy.evaluation?.gainedDemand ?? 0)), 3)
  const gapPctPoints = roundTo(Math.max(0, (exact.evaluation?.planCoveragePct ?? 0) - (greedy.evaluation?.planCoveragePct ?? 0)), 1)
  return {
    greedy,
    exact,
    comparison: {
      isGreedyOptimal: Boolean(exact.optimal) && gapDemand <= 1e-4,
      optimalityGapDemand: gapDemand,
      optimalityGapRatePct: gapPctPoints,
      exactProvenOptimal: Boolean(exact.optimal),
      boundedCapacity: Boolean(greedy.boundedCapacity),
    },
  }
}

function summarizePlanSiteStatus(selectedIds, candidateById, checklistByCandidateId) {
  if (selectedIds.length === 0) return '—'
  const items = selectedIds
    .map(id => {
      const cand = candidateById.get(id)
      if (!cand) return null
      const ver = evaluateCandidateVerification(cand, checklistByCandidateId[id])
      return { cand, ver }
    })
    .filter(Boolean)

  if (items.length === 1) {
    const { cand, ver } = items[0]
    const prefix = cand.sourceType === 'amap_parking_poi'
      ? '停车场'
      : (cand.sourceType === 'custom_map_pick' ? '手动选点' : '教学候选')
    return `${prefix} · ${ver.badgeLabel}`
  }

  const excludedCount = items.filter(i => !i.ver.eligible).length
  if (excludedCount > 0) return `含 ${excludedCount} 处受限排除`
  const verifiedCount = items.filter(i => i.ver.eligibility === 'verified').length
  if (verifiedCount === items.length) return `${items.length} 处均已核验`
  if (verifiedCount === 0) return `${items.length} 处均待踏勘`
  return `${verifiedCount}/${items.length} 处已核验`
}

// 生成「建设方案对比」表行（现状 / 仅建 A / 仅建 B / 组合方案），保持清晰可点选对比
export function buildComparisonPlans({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  greedyResult = null,
  exactResult = null,
  stagedCandidateIds = [],
  maxStations = 5,
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  resourceByCandidateId = null,
}) {
  const candidateById = new Map(candidates.map(c => [c.id, c]))
  const plans = []

  // 1. 现状基线
  plans.push({
    key: 'baseline',
    label: '现状',
    shortLabel: '现状',
    selectedIds: [],
    isGreedyMatch: false,
    hasExcluded: false,
    siteStatusLabel: '—',
    evaluation: evaluateSitePlan({
      zoneGridIds,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      selectedCandidateIds: [],
      travelLimitMinutes,
      sitingMode,
      twoStepAccess,
    }),
  })

  // 1b. 用户主动暂存到「当前方案」的自选站点集合（支持单站/多站自由增删，不自动落库，需主动点击保存）
  const normalizedStagedIds = []
  const seenStaged = new Set()
  for (const rawId of Array.isArray(stagedCandidateIds) ? stagedCandidateIds : []) {
    if (!rawId || seenStaged.has(rawId) || !candidateById.has(rawId)) continue
    seenStaged.add(rawId)
    normalizedStagedIds.push(rawId)
  }
  if (normalizedStagedIds.length > 0) {
    const stagedCodes = normalizedStagedIds.map(id => candidateById.get(id)?.code || id)
    const stagedJoined = stagedCodes.join(' + ')
    const stagedHasExcluded = normalizedStagedIds.some(id => {
      const c = candidateById.get(id)
      return c ? !evaluateCandidateVerification(c, checklistByCandidateId[id]).eligible : false
    })
    plans.push({
      key: 'staged_current',
      label: `当前方案（${stagedJoined}）`,
      shortLabel: `当前方案 ${stagedJoined}`,
      selectedIds: normalizedStagedIds,
      isStagedCustom: true,
      isGreedyMatch: false,
      hasExcluded: stagedHasExcluded,
      siteStatusLabel: summarizePlanSiteStatus(normalizedStagedIds, candidateById, checklistByCandidateId),
      evaluation: evaluateSitePlan({
        zoneGridIds,
        gridBaselines,
        candidateTravelMinutes,
        demandByGridId,
        selectedCandidateIds: normalizedStagedIds,
        travelLimitMinutes,
        sitingMode,
        twoStepAccess,
        resourceByCandidateId,
        candidates,
      }),
    })
  }

  // 2. 每个候选都可从列表或详情进入单站对比，自选位置优先列出。
  const singleCandidates = [
    ...candidates.filter(c => c.sourceType === 'custom_map_pick'),
    ...candidates.filter(c => c.sourceType !== 'custom_map_pick'),
  ]
  for (const cand of singleCandidates) {
    const ver = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    const selectedIds = [cand.id]
    plans.push({
      key: `only_${cand.id}`,
      label: `仅建 ${cand.code}`,
      shortLabel: `仅建 ${cand.code}`,
      selectedIds,
      isGreedyMatch: Boolean(
        greedyResult && greedyResult.selectedIds.length === 1 && greedyResult.selectedIds[0] === cand.id,
      ),
      hasExcluded: !ver.eligible,
      siteStatusLabel: summarizePlanSiteStatus(selectedIds, candidateById, checklistByCandidateId),
      evaluation: evaluateSitePlan({
        zoneGridIds,
        gridBaselines,
        candidateTravelMinutes,
        demandByGridId,
        selectedCandidateIds: selectedIds,
        travelLimitMinutes,
        sitingMode,
        twoStepAccess,
        resourceByCandidateId,
        candidates,
      }),
    })
  }

  // 3. 组合方案行：优先展示当前贪心组合（若选出 >= 2 站），否则展示前两可用候选组合 A + B
  let comboIds = []
  let comboLabel = ''
  let isGreedyCombo = false

  if (greedyResult && greedyResult.selectedIds.length >= 2 && greedyResult.selectedIds.length <= maxStations) {
    comboIds = [...greedyResult.selectedIds]
    comboLabel = comboIds.map(id => candidateById.get(id)?.code || id).join(' + ')
    isGreedyCombo = true
  } else if (maxStations >= 2) {
    const eligiblePair = singleCandidates.filter(c => (
      evaluateCandidateVerification(c, checklistByCandidateId[c.id]).eligible
    )).slice(0, 2)
    comboIds = eligiblePair.map(c => c.id)
    comboLabel = eligiblePair.map(c => c.code).join(' + ')
  }

  if (comboIds.length >= 2) {
    const hasExcluded = comboIds.some(id => {
      const c = candidateById.get(id)
      return c ? !evaluateCandidateVerification(c, checklistByCandidateId[id]).eligible : false
    })
    plans.push({
      key: `combo_${comboIds.join('_')}`,
      label: comboLabel,
      shortLabel: comboLabel,
      selectedIds: comboIds,
      isGreedyMatch: isGreedyCombo,
      hasExcluded,
      siteStatusLabel: summarizePlanSiteStatus(comboIds, candidateById, checklistByCandidateId),
      evaluation: evaluateSitePlan({
        zoneGridIds,
        gridBaselines,
        candidateTravelMinutes,
        demandByGridId,
        selectedCandidateIds: comboIds,
        travelLimitMinutes,
        sitingMode,
        twoStepAccess,
        resourceByCandidateId,
        candidates,
      }),
    })
  }

  // 4. 全局精确最优对照方案（若 Exact 选址与当前已有单/组合方案不完全相同，单独追加可供一键切换对照）
  const exactIds = Array.isArray(exactResult?.selectedIds) ? [...exactResult.selectedIds] : []
  if (exactIds.length >= 1) {
    const exactSetKey = [...exactIds].sort().join('|')
    const matchedPlan = plans.find(p => [...p.selectedIds].sort().join('|') === exactSetKey)
    if (matchedPlan) {
      matchedPlan.isExactMatch = true
    } else {
      const exactLabel = `精确最优 ${exactIds.map(id => candidateById.get(id)?.code || id).join(' + ')}`
      const hasExcluded = exactIds.some(id => {
        const c = candidateById.get(id)
        return c ? !evaluateCandidateVerification(c, checklistByCandidateId[id]).eligible : false
      })
      plans.push({
        key: `exact_${exactIds.join('_')}`,
        label: exactLabel,
        shortLabel: exactLabel,
        selectedIds: exactIds,
        isGreedyMatch: false,
        isExactMatch: true,
        hasExcluded,
        siteStatusLabel: summarizePlanSiteStatus(exactIds, candidateById, checklistByCandidateId),
        evaluation: evaluateSitePlan({
          zoneGridIds,
          gridBaselines,
          candidateTravelMinutes,
          demandByGridId,
          selectedCandidateIds: exactIds,
          travelLimitMinutes,
          sitingMode,
          twoStepAccess,
          resourceByCandidateId,
          candidates,
        }),
      })
    }
  }

  return plans
}

// 构造地图右上角「候选详情浮卡」摘要（单建该候选的覆盖提升 + 最具代表性的车程缩短格）
export function buildCandidateImpactSummary({
  candidate,
  verification,
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  resourceByCandidateId = null,
}) {
  if (!candidate) return null
  const singleEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: [candidate.id],
    travelLimitMinutes,
    sitingMode,
    twoStepAccess,
    resourceByCandidateId,
    candidates: [candidate],
  })

  // 找一个最具代表性的耗时缩短网格（优先选新变可达且基准有明确分钟数的盲区格）
  let sampleImprovement = null
  const candTimes = candidateTravelMinutes?.[candidate.id] || {}
  for (const gid of singleEval.newlyCoveredGridIds) {
    const baseMin = gridBaselines[gid]?.baselineMinutes
    const newMin = candTimes[gid]
    if (typeof newMin !== 'number') continue
    const drop = typeof baseMin === 'number' ? roundTo(baseMin - newMin, 1) : 99
    if (!sampleImprovement || drop > sampleImprovement.drop) {
      sampleImprovement = {
        gridId: gid,
        beforeMinutes: typeof baseMin === 'number' ? baseMin : null,
        afterMinutes: newMin,
        drop,
      }
    }
  }

  if (!sampleImprovement) {
    // 若无新覆盖盲区，则找片区内耗时缩短最明显的格
    for (const gid of zoneGridIds) {
      const baseMin = gridBaselines[gid]?.baselineMinutes
      const newMin = candTimes[gid]
      if (typeof baseMin !== 'number' || typeof newMin !== 'number' || newMin >= baseMin) continue
      const drop = roundTo(baseMin - newMin, 1)
      if (!sampleImprovement || drop > sampleImprovement.drop) {
        sampleImprovement = {
          gridId: gid,
          beforeMinutes: baseMin,
          afterMinutes: newMin,
          drop,
        }
      }
    }
  }

  return {
    candidate,
    verification,
    sitingMode: singleEval.sitingMode,
    coverage: singleEval.coverage,
    gainPctPoints: singleEval.gainPctPoints,
    newlyCoveredGridCount: singleEval.newlyCoveredGridCount,
    newlyCoveredGridIds: singleEval.newlyCoveredGridIds,
    planCoveragePct: singleEval.planCoveragePct,
    remainingGapDemand: singleEval.remainingGapDemand,
    demandUnitLabel: singleEval.demandUnitLabel,
    sampleImprovement,
  }
}

// 综合可建性 + 10 分钟覆盖增益 + 填补盲区格数 + 片区平均到站车程缩短，对全部候选（含用户地图选点）寻找最优位置
export function rankOptimalCandidates({
  zoneGridIds = [],
  candidates = [],
  checklistByCandidateId = {},
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
  sitingMode = 'geometry_reliability',
  twoStepAccess = null,
  resourceByCandidateId = null,
}) {
  const candidateById = new Map(candidates.filter(Boolean).map(c => [c.id, c]))
  const useBoundedCapacity = hasBoundedCapacityContext(
    sitingMode,
    candidates.filter(Boolean).map(c => c.id),
    candidateById,
    resourceByCandidateId,
  )
  const scored = candidates.map(cand => {
    const verification = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    const capInfo = resolveCandidateServiceCapacity(cand.id, cand, resourceByCandidateId)
    const capacityPending = useBoundedCapacity && capInfo.capacity === null
    const rankEligible = verification.eligible && !capacityPending
    const singleEval = evaluateSitePlan({
      zoneGridIds,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      selectedCandidateIds: rankEligible ? [cand.id] : [],
      travelLimitMinutes,
      sitingMode,
      twoStepAccess,
      resourceByCandidateId: useBoundedCapacity ? resourceByCandidateId : null,
      candidates: [cand],
    })

    // 计算片区可达网格的平均车程缩短（分钟），便于全覆盖片区（如东城片区）也能客观分出最优
    let improvedGridCount = 0
    let totalSavedMin = 0
    const candTimes = candidateTravelMinutes?.[cand.id] || {}
    if (rankEligible) {
      for (const gid of zoneGridIds) {
        const baseMin = gridBaselines[gid]?.baselineMinutes
        const newMin = candTimes[gid]
        if (typeof baseMin === 'number' && typeof newMin === 'number' && newMin < baseMin) {
          improvedGridCount += 1
          totalSavedMin += baseMin - newMin
        }
      }
    }
    const avgSavedMinutes = improvedGridCount > 0 ? roundTo(totalSavedMin / improvedGridCount, 2) : 0
    const hasParkingSupport = cand.sourceType === 'amap_parking_poi' || Boolean(cand.nearbyParking)

    return {
      candidate: cand,
      verification,
      eligible: rankEligible,
      capacityPending,
      serviceCapacityVehicles: capInfo.hasField ? capInfo.capacity : null,
      gain: singleEval.coverage.blindGain + singleEval.coverage.capacityGapGain + singleEval.coverage.replacementGain,
      gainPctPoints: singleEval.gainPctPoints,
      newlyCoveredGridCount: singleEval.newlyCoveredGridCount,
      improvedGridCount,
      avgSavedMinutes,
      totalSavedMinutes: roundTo(totalSavedMin, 1),
      hasParkingSupport,
      evaluation: singleEval,
    }
  })

  scored.sort((a, b) => (
    Number(b.eligible) - Number(a.eligible)
    || b.gain - a.gain
    || b.gainPctPoints - a.gainPctPoints
    || b.newlyCoveredGridCount - a.newlyCoveredGridCount
    || b.totalSavedMinutes - a.totalSavedMinutes
    || Number(b.hasParkingSupport) - Number(a.hasParkingSupport)
    || a.candidate.id.localeCompare(b.candidate.id)
  ))

  const best = scored.find(item => item.eligible) || null
  let bestReason = '当前片区暂无通过可建性判别的候选场地'
  if (best) {
    if (best.evaluation.coverage.capacityGapGain > 0) {
      bestReason = `E2SFCA 供需缺口优先：纯盲区 +${best.evaluation.coverage.blindGain.toFixed(1)} · 能力缺口 +${best.evaluation.coverage.capacityGapGain.toFixed(1)} 辆/时段`
    } else if (best.evaluation.coverage.replacementGain > 0) {
      bestReason = '包含长期低可靠站替代收益，请先比较旧站整改或换桩与新建站成本。'
    } else if (best.newlyCoveredGridCount > 0) {
      bestReason = `通过可建性判别，单站新增覆盖 +${best.gainPctPoints.toFixed(1)} 个百分点（填补 ${best.newlyCoveredGridCount} 格盲区）`
    } else if (best.improvedGridCount > 0) {
      bestReason = `该点可缩短 ${best.improvedGridCount} 格到站车程，平均节约 ${best.avgSavedMinutes} 分钟`
    } else {
      bestReason = '通过可建性判别，该候选点未带来新增可靠覆盖收益'
    }
  }

  return {
    ranked: scored,
    bestCandidateId: best?.candidate?.id || null,
    bestReason,
  }
}

// 构造可复算的「导出方案」JSON 对象
export function buildSiteExportPayload({
  scenarioMetadata,
  zone,
  dayType,
  timePeriod,
  maxStations,
  activePlan,
  greedyResult,
  candidates,
  checklistByCandidateId,
}) {
  return {
    exportedAt: new Date().toISOString(),
    module: 'ChargeLink 新增选址分析',
    dataVersion: scenarioMetadata?.version || 'L01_site_selection_10min_20261125',
    dataNature: scenarioMetadata?.dataNature || '情景模拟数据，非实测施工条件',
    parameters: {
      dayType,
      timePeriod,
      travelLimitMinutes: FIXED_SITE_TRAVEL_LIMIT_MIN,
      maxStations,
      zoneId: zone?.id || null,
      zoneName: zone?.name || null,
      gridCount: zone?.gridCount || 0,
    },
    activePlan: activePlan ? {
      key: activePlan.key,
      label: activePlan.label,
      selectedCandidateIds: activePlan.selectedIds,
      baselineCoveragePct: activePlan.evaluation.baselineCoveragePct,
      planCoveragePct: activePlan.evaluation.planCoveragePct,
      gainPctPoints: activePlan.evaluation.gainPctPoints,
      remainingGapDemand: activePlan.evaluation.remainingGapDemand,
      coverage: activePlan.evaluation.coverage,
      demandBasis: activePlan.evaluation.demandBasis,
      newlyCoveredGridIds: activePlan.evaluation.newlyCoveredGridIds,
    } : null,
    greedySolution: greedyResult ? {
      selectedIds: greedyResult.selectedIds,
      stoppedReason: greedyResult.stoppedReason,
      rounds: greedyResult.rounds,
    } : null,
    candidates: (candidates || []).map(cand => ({
      id: cand.id,
      code: cand.code,
      name: cand.name,
      sourceType: cand.sourceType,
      sourceLabel: cand.sourceLabel,
      gridId: cand.gridId,
      coordinates: cand.coordinates,
      verification: evaluateCandidateVerification(cand, checklistByCandidateId?.[cand.id]),
    })),
  }
}

const METERS_PER_DEG_LAT = (Math.PI * 6371008.8) / 180

function approxMetersBetween(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity
  const midLatRad = (((a[1] + b[1]) / 2) * Math.PI) / 180
  const dx = (a[0] - b[0]) * METERS_PER_DEG_LAT * Math.max(0.1, Math.cos(midLatRad))
  const dy = (a[1] - b[1]) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

function extractFeatureCenterWgs84(feature) {
  const props = feature?.properties || {}
  if (typeof props.centerLng === 'number' && typeof props.centerLat === 'number') {
    return [roundTo(props.centerLng, 6), roundTo(props.centerLat, 6)]
  }
  if (typeof props.center_lng === 'number' && typeof props.center_lat === 'number') {
    return [roundTo(props.center_lng, 6), roundTo(props.center_lat, 6)]
  }
  const ring = feature?.geometry?.coordinates?.[0]
  if (!Array.isArray(ring) || ring.length < 3) return null
  const n = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.length - 1
    : ring.length
  if (n <= 0) return null
  let sumLng = 0
  let sumLat = 0
  for (let i = 0; i < n; i += 1) {
    sumLng += ring[i][0]
    sumLat += ring[i][1]
  }
  return [roundTo(sumLng / n, 6), roundTo(sumLat / n, 6)]
}

// 全区连续空间「需求 × 服务」缺口诊断与空白地址自动发现（不按人工片区切分）：
// 优先直接消费 E2SFCA 五类 G 分型（G1–G5 + G0）；未加载路网能力矩阵时回退到既有四级诊断。
export function buildDistrictDemandServiceGap({
  gridIds = [],
  gridBaselines = {},
  demandSnapshot = null,
  hexFeaturesById = null,
  twoStepAccess = null,
  maxBlankSpots = 12,
  minClusterSpacingM = 620,
} = {}) {
  const allGridIds = gridIds.length > 0 ? gridIds : Object.keys(gridBaselines || {})
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const hexMap = hexFeaturesById instanceof Map ? hexFeaturesById : null
  const accessGridMap = twoStepAccess?.gridById instanceof Map ? twoStepAccess.gridById : null
  const hasTwoStepAccess = Boolean(accessGridMap && allGridIds.some(gid => accessGridMap.has(gid)))

  const positiveDemands = []
  let maxDemand = 0
  let totalDemandVehicles = 0
  const rawEntries = []

  for (const gid of allGridIds) {
    const base = gridBaselines[gid] || {}
    const detail = detailsMap ? detailsMap.get(gid) : null
    const feature = hexMap ? hexMap.get(gid) : null
    const acc = hasTwoStepAccess ? accessGridMap.get(gid) : null

    const rawDemand = acc
      ? acc.demandVehicles
      : (detail?.estimatedChargingVehicles ?? detail?.estimatedOwnerScale)
    const demandVehicles = typeof rawDemand === 'number' && Number.isFinite(rawDemand)
      ? roundTo(rawDemand, 1)
      : (hasTwoStepAccess ? null : 0)
    const stationCount = Array.isArray(detail?.stations) ? detail.stations.length : 0
    const poiCount = typeof detail?.poiCount === 'number'
      ? detail.poiCount
      : (typeof detail?.totalPoiCount === 'number' ? detail.totalPoiCount : 0)
    const rawDom = detail?.dominantZone
    const dominantZone = typeof rawDom === 'string' && rawDom
      ? rawDom
      : (rawDom?.label && rawDom.id !== 'empty' ? rawDom.label : (poiCount > 0 ? '混合功能区' : '待拓展片带'))
    const baselineMinutes = typeof base.baselineMinutes === 'number' && Number.isFinite(base.baselineMinutes)
      ? roundTo(base.baselineMinutes, 1)
      : (acc?.minTravelMinutes != null ? roundTo(acc.minTravelMinutes, 1) : null)
    const baselineCovered = acc
      ? Boolean(acc.hasReachableStation)
      : (typeof base.baselineCovered === 'boolean'
          ? base.baselineCovered
          : (baselineMinutes !== null && baselineMinutes <= FIXED_SITE_TRAVEL_LIMIT_MIN))
    const centerWgs84 = (typeof detail?.centerLng === 'number' && typeof detail?.centerLat === 'number')
      ? [roundTo(detail.centerLng, 6), roundTo(detail.centerLat, 6)]
      : extractFeatureCenterWgs84(feature)

    if (demandVehicles !== null && demandVehicles > 0) {
      positiveDemands.push(demandVehicles)
      totalDemandVehicles += demandVehicles
      if (demandVehicles > maxDemand) maxDemand = demandVehicles
    }
    rawEntries.push({
      gridId: gid,
      demandVehicles,
      stationCount,
      poiCount,
      dominantZone,
      baselineMinutes,
      baselineCovered,
      centerWgs84,
      supply: acc ? (acc.satisfaction ?? 0) : (baselineCovered ? bestSupply(base, FIXED_SITE_TRAVEL_LIMIT_MIN) : 0),
      acc,
    })
  }

  positiveDemands.sort((a, b) => a - b)
  const medianDemand = positiveDemands.length > 0
    ? positiveDemands[Math.floor(positiveDemands.length * 0.5)]
    : 5
  const highDemandThreshold = hasTwoStepAccess && Number.isFinite(twoStepAccess?.highDemandThreshold)
    ? twoStepAccess.highDemandThreshold
    : (positiveDemands.length > 0 ? positiveDemands[Math.floor(positiveDemands.length * 0.65)] : 12)
  const lowDemandFloor = positiveDemands.length > 0
    ? Math.max(0.5, positiveDemands[Math.floor(positiveDemands.length * 0.15)])
    : 0.5

  const gridGapById = {}
  const quadrantCounts = {
    critical_blank: 0,
    underserved: 0,
    low_demand_blank: 0,
    served: 0,
    missing: 0,
  }
  const gClassCounts = { G1: 0, G2: 0, G3: 0, G4: 0, G5: 0, G0: 0 }

  let coveredGridCount = 0
  let blindGridCount = 0
  let zeroStationGridCount = 0
  let unmetDemandVehicles = 0
  let coveredDemandVehicles = 0
  const rankedCandidates = []

  for (const item of rawEntries) {
    if (item.stationCount === 0) zeroStationGridCount += 1

    if (hasTwoStepAccess && item.acc) {
      const acc = item.acc
      const gClass = acc.gClass
      const gMeta = FIVE_G_META[gClass] || FIVE_G_META.G0
      const gapTier = gMeta.gapTier
      gClassCounts[gClass] = (gClassCounts[gClass] || 0) + 1
      quadrantCounts[gapTier] = (quadrantCounts[gapTier] || 0) + 1

      if (gClass !== 'G0') {
        if (acc.hasReachableStation) {
          coveredGridCount += 1
        } else {
          blindGridCount += 1
        }
        coveredDemandVehicles += acc.servedVehicles ?? 0
        unmetDemandVehicles += acc.gapVehicles ?? 0
      }

      const satPct = acc.satisfaction != null ? Math.round(acc.satisfaction * 100) : null
      const gapNum = acc.gapVehicles != null ? roundTo(acc.gapVehicles, 1) : null
      let reason = gMeta.desc
      if (gClass === 'G1') {
        reason = `G1 高需纯盲区：需求 ${item.demandVehicles?.toFixed(1) ?? '—'} 辆/时段，10 分钟无可达在服站（Sat = 0%）`
      } else if (gClass === 'G2') {
        reason = `G2 高需低供：需求 ${item.demandVehicles?.toFixed(1) ?? '—'} 辆/时段，E2SFCA 保障率 ${satPct}%，真实缺口 ${gapNum?.toFixed(1) ?? '—'} 辆`
      } else if (gClass === 'G3') {
        reason = `G3 低需纯盲区：10 分钟无可达在服站，当前需求 ${item.demandVehicles?.toFixed(1) ?? '—'} 辆/时段`
      } else if (gClass === 'G4') {
        reason = `${acc.gSubLabel}：需求 ${item.demandVehicles?.toFixed(1) ?? '—'} 辆/时段，E2SFCA 保障率 ${satPct}%`
      } else if (gClass === 'G5') {
        reason = `${acc.gSubLabel}：E2SFCA 保障率 ${satPct}%，控制重复建设`
      } else if (gClass === 'G0') {
        reason = `G0 缺失待核：${acc.gSubLabel}（严守 null ≠ 0）`
      }

      const demandNorm = maxDemand > 0 && item.demandVehicles != null
        ? Math.min(1, Math.sqrt(item.demandVehicles / maxDemand))
        : 0
      const shortfall = acc.satisfaction != null ? 1 - acc.satisfaction : 0
      const tierBonus = gClass === 'G1' ? 28 : (gClass === 'G2' ? 18 : (gClass === 'G3' ? 4 : 0))
      const gapScore = gClass === 'G0'
        ? 0
        : Math.min(100, Math.round(demandNorm * 42 + shortfall * 30 + tierBonus))

      const gapRecord = {
        gridId: item.gridId,
        demandVehicles: item.demandVehicles,
        stationCount: item.stationCount,
        poiCount: item.poiCount,
        dominantZone: item.dominantZone,
        baselineMinutes: item.baselineMinutes,
        baselineCovered: item.baselineCovered,
        centerWgs84: item.centerWgs84,
        supply: item.supply,
        gClass,
        gSubClass: acc.gSubClass,
        gSubLabel: acc.gSubLabel,
        satisfaction: acc.satisfaction,
        servedVehicles: acc.servedVehicles != null ? roundTo(acc.servedVehicles, 1) : null,
        gapVehicles: gapNum,
        gapTier,
        gapLabel: gMeta.label,
        gapShortLabel: gMeta.shortLabel,
        gapScore,
        reason,
      }
      gridGapById[item.gridId] = gapRecord
      if (gClass === 'G1' || gClass === 'G2' || gClass === 'G3') {
        rankedCandidates.push(gapRecord)
      }
      continue
    }

    const safeDemand = item.demandVehicles ?? 0
    if (item.baselineCovered) {
      coveredGridCount += 1
      coveredDemandVehicles += safeDemand * item.supply
      unmetDemandVehicles += safeDemand * (1 - item.supply)
    } else {
      blindGridCount += 1
      unmetDemandVehicles += safeDemand
    }

    const demandNorm = maxDemand > 0 ? Math.min(1, Math.sqrt(safeDemand / maxDemand)) : 0
    let serviceShortfall = 0
    if (!item.baselineCovered) {
      serviceShortfall = 1
    } else if (item.baselineMinutes !== null && item.baselineMinutes >= 6.0 && item.stationCount === 0) {
      serviceShortfall = 0.55 + ((item.baselineMinutes - 6.0) / 4.0) * 0.35
    } else if (item.stationCount === 0 && safeDemand >= highDemandThreshold) {
      serviceShortfall = 0.48 + Math.min(0.25, ((item.baselineMinutes ?? 4) / 10) * 0.25)
    } else {
      serviceShortfall = Math.min(0.28, ((item.baselineMinutes ?? 3) / 10) * 0.24)
    }

    serviceShortfall = Math.max(serviceShortfall, 1 - item.supply)
    let gapTier = 'served'
    let reason = '10 分钟内可达且供需基本平衡'
    if (!item.baselineCovered && safeDemand >= lowDemandFloor) {
      gapTier = 'critical_blank'
      reason = item.baselineMinutes !== null
        ? `10 分钟服务盲区（到站 ${item.baselineMinutes.toFixed(1)} 分），存在 ${safeDemand.toFixed(1)} 辆估算需求`
        : `10 分钟路网盲区，存在 ${safeDemand.toFixed(1)} 辆估算需求`
    } else if (!item.baselineCovered) {
      gapTier = 'low_demand_blank'
      reason = item.baselineMinutes !== null
        ? `超出 10 分钟（${item.baselineMinutes.toFixed(1)} 分），当前需求偏低`
        : '超出 10 分钟可达边界，属远郊低需空白'
    } else if (item.supply < 1 && safeDemand > 0) {
      gapTier = 'underserved'
      reason = `长期可靠供给缺口 ${(safeDemand * (1 - item.supply)).toFixed(1)} 辆，先比选整改与新建成本`
    } else if (
      item.stationCount === 0
      && item.baselineMinutes !== null
      && item.baselineMinutes >= 6.5
      && safeDemand >= medianDemand
    ) {
      gapTier = 'critical_blank'
      reason = `格内 0 站且到站偏长（${item.baselineMinutes.toFixed(1)} 分），需求 ${safeDemand.toFixed(1)} 辆`
    } else if (
      (item.stationCount === 0 && safeDemand >= highDemandThreshold)
      || (item.stationCount === 0 && item.baselineMinutes !== null && item.baselineMinutes >= 5.5 && safeDemand >= lowDemandFloor)
    ) {
      gapTier = 'underserved'
      reason = safeDemand >= highDemandThreshold
        ? `高需求零站网格（${safeDemand.toFixed(1)} 辆 · 0 站），建议就近加密`
        : `0 站弱覆盖区（到站 ${item.baselineMinutes?.toFixed(1) ?? '—'} 分），适合补充站点`
    }

    quadrantCounts[gapTier] += 1

    const tierBonus = gapTier === 'critical_blank'
      ? 24
      : (gapTier === 'underserved' ? 12 : (gapTier === 'low_demand_blank' ? 4 : 0))
    const zeroStationBonus = item.stationCount === 0 ? 8 : 0
    const gapScore = Math.min(
      100,
      Math.round(demandNorm * 44 + serviceShortfall * 30 + zeroStationBonus + tierBonus),
    )

    const gapRecord = {
      ...item,
      demandVehicles: safeDemand,
      gClass: null,
      gapTier,
      gapLabel: SITE_GAP_TIER_META[gapTier].label,
      gapShortLabel: SITE_GAP_TIER_META[gapTier].shortLabel,
      gapScore,
      reason,
    }
    gridGapById[item.gridId] = gapRecord

    if (gapTier !== 'served') {
      rankedCandidates.push(gapRecord)
    }
  }

  // 按缺口等级优先级 → 综合缺口分 → 真实缺口/估算需求量 → 网格编号排序，并做空间去重使空白地址分散覆盖全区不同热区
  const tierWeight = { critical_blank: 3, underserved: 2, low_demand_blank: 1, served: 0, missing: 0 }
  rankedCandidates.sort((a, b) => (
    (tierWeight[b.gapTier] - tierWeight[a.gapTier])
    || (b.gapScore - a.gapScore)
    || ((b.gapVehicles ?? b.demandVehicles ?? 0) - (a.gapVehicles ?? a.demandVehicles ?? 0))
    || a.gridId.localeCompare(b.gridId)
  ))

  const blankSpots = []
  for (const cand of rankedCandidates) {
    if (blankSpots.length >= maxBlankSpots) break
    if (cand.centerWgs84 && minClusterSpacingM > 0) {
      const tooClose = blankSpots.some(
        existing => existing.centerWgs84 && approxMetersBetween(existing.centerWgs84, cand.centerWgs84) < minClusterSpacingM,
      )
      if (tooClose) continue
    }
    const rank = blankSpots.length + 1
    blankSpots.push({
      ...cand,
      rank,
      code: cand.gClass || `G${rank}`,
      title: `${cand.gridId} · ${cand.dominantZone}`,
      subtitle: cand.gClass
        ? `${cand.gapShortLabel} · 缺口 ${cand.gapVehicles?.toFixed(1) ?? '—'} 辆`
        : (cand.baselineCovered
            ? `0 站 · 现状 ${cand.baselineMinutes?.toFixed(1) ?? '—'} 分`
            : (cand.baselineMinutes !== null ? `10分盲区 · 现状 ${cand.baselineMinutes.toFixed(1)} 分` : '10分路网盲区')),
    })
  }

  const totalGridCount = rawEntries.length
  const coveragePct = totalDemandVehicles > 0
    ? roundTo((coveredDemandVehicles / totalDemandVehicles) * 100, 1)
    : (totalGridCount > 0 ? roundTo((coveredGridCount / totalGridCount) * 100, 1) : 0)
  const unmetDemandSharePct = totalDemandVehicles > 0
    ? roundTo((unmetDemandVehicles / totalDemandVehicles) * 100, 1)
    : (totalGridCount > 0 ? roundTo((blindGridCount / totalGridCount) * 100, 1) : 0)

  return {
    source: hasTwoStepAccess ? 'e2sfca_five_g' : 'baseline_quadrant',
    gridGapById,
    quadrantCounts,
    gClassCounts: hasTwoStepAccess ? gClassCounts : null,
    blankSpots,
    summary: {
      totalGridCount,
      coveredGridCount,
      blindGridCount,
      zeroStationGridCount,
      coveragePct,
      criticalBlankCount: quadrantCounts.critical_blank,
      underservedCount: quadrantCounts.underserved,
      lowDemandBlankCount: quadrantCounts.low_demand_blank,
      servedCount: quadrantCounts.served,
      missingCount: quadrantCounts.missing,
      totalDemandVehicles: roundTo(totalDemandVehicles, 1),
      unmetDemandVehicles: roundTo(unmetDemandVehicles, 1),
      unmetDemandSharePct,
      highDemandThreshold: roundTo(highDemandThreshold, 1),
    },
  }
}

/**
 * 跨模块直达新增选址时匹配目标候选点：
 * - 来自需求分析（携带 focusGridId）：严格匹配该网格内的可行候选点，避免跨格误选中远处站点；
 * - 来自服务分析（仅携带过载站坐标，无 focusGridId）：在距离阈值内匹配最近的可行候选点。
 */
export function findJumpTargetCandidate(
  candidates = [],
  { focusGridId = '', coordinates = null, maxDistanceM = 1200 } = {},
) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null
  const feasible = candidates.filter(c => c && c.feasible !== false)
  if (feasible.length === 0) return null

  const normalizedGridId = String(focusGridId || '').trim()
  if (normalizedGridId) {
    const exact = feasible.find(c => String(c.gridId || '') === normalizedGridId)
    return exact ? { candidate: exact, matchType: 'grid', distanceM: 0 } : null
  }

  const hasCoords = Array.isArray(coordinates)
    && coordinates.length >= 2
    && Number.isFinite(Number(coordinates[0]))
    && Number.isFinite(Number(coordinates[1]))
  if (!hasCoords) return null

  const origin = [Number(coordinates[0]), Number(coordinates[1])]
  const limitM = Number.isFinite(maxDistanceM) && maxDistanceM > 0 ? maxDistanceM : 1200
  let best = null
  let minDist = Infinity
  for (const cand of feasible) {
    const c = cand.coordinates
    if (!Array.isArray(c) || c.length < 2) continue
    const lng = Number(c[0])
    const lat = Number(c[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const dist = approxMetersBetween(origin, [lng, lat])
    if (dist <= limitM && dist < minDist) {
      minDist = dist
      best = cand
    }
  }
  return best ? { candidate: best, matchType: 'nearby', distanceM: Math.round(minDist) } : null
}
