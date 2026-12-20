// 新增选址分析纯函数模型（L2 约束核查 + L3 最大覆盖贪心 + L4 固定 10 分钟并集去重对比）：
// 零 Vue / DOM 依赖，可独立进行小样例手算核对与单元测试。

export const FIXED_SITE_TRAVEL_LIMIT_MIN = 10
export const DISTRICT_ALL_ZONE_ID = 'district_all'

export const SITE_MAP_MODES = [
  { key: 'demand_gap', label: '供需缺口' },
  { key: 'blank_spots', label: '可建空间' },
  { key: 'coverage_gain', label: '覆盖收益' },
]

export const SITE_GAP_TIER_META = {
  critical_blank: {
    key: 'critical_blank',
    label: '优先空白缺口',
    shortLabel: '优先空白',
    desc: '10 分钟盲区或高需 0 站薄弱区',
    fill: '#f97316',
    stroke: '#c2410c',
  },
  underserved: {
    key: 'underserved',
    label: '高需弱覆盖',
    shortLabel: '弱覆盖',
    desc: '需求偏高且站内无站或车程偏长',
    fill: '#f59e0b',
    stroke: '#b45309',
  },
  low_demand_blank: {
    key: 'low_demand_blank',
    label: '低需远郊盲区',
    shortLabel: '远郊盲区',
    desc: '超出 10 分钟但当前需求偏低',
    fill: '#cbd5e1',
    stroke: '#94a3b8',
  },
  served: {
    key: 'served',
    label: '服务已覆盖',
    shortLabel: '已覆盖',
    desc: '10 分钟内可达且供需基本平衡',
    fill: '#e2e8f0',
    stroke: '#cbd5e1',
  },
}

export const STATION_TIER_OPTIONS = [
  {
    key: 'micro',
    label: '微型便民站',
    badge: '社区补盲',
    defaultGunCount: 4,
    defaultGunPowerKw: 60,
    minAreaM2: 150,
    desc: '4 枪 · 60 kW 直流快充，适合支路与小型停车场',
  },
  {
    key: 'standard',
    label: '标准中型站',
    badge: '片区主力',
    defaultGunCount: 10,
    defaultGunPowerKw: 120,
    minAreaM2: 380,
    desc: '10 枪 · 120 kW 双枪快充，适合主次干道与公共停车场',
  },
  {
    key: 'hub',
    label: '大型枢纽超充站',
    badge: '商圈超充',
    defaultGunCount: 20,
    defaultGunPowerKw: 240,
    minAreaM2: 800,
    desc: '20 枪 · 240 kW 超充矩阵，适合商圈枢纽与高需片区',
  },
]

export const STATION_POWER_OPTIONS = [60, 120, 180, 240]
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
  const gunPowerKw = STATION_POWER_OPTIONS.reduce((best, cur) => (
    Math.abs(cur - rawPower) < Math.abs(best - rawPower) ? cur : best
  ), preset.defaultGunPowerKw)

  const totalPowerKw = gunCount * gunPowerKw
  const rawKva = (totalPowerKw * 0.6) / 0.9
  const transformerKva = STANDARD_TRANSFORMER_KVA.find(v => v >= rawKva) || Math.ceil(rawKva / 500) * 500
  const requiredAreaM2 = Math.max(preset.minAreaM2, Math.round(gunCount * 32 + 40))
  const unitGunCostWan = gunPowerKw <= 60 ? 4.2 : (gunPowerKw <= 120 ? 7.2 : (gunPowerKw <= 180 ? 9.8 : 12.8))
  const equipmentCostWan = roundTo(gunCount * unitGunCostWan + transformerKva * 0.032, 1)

  return {
    tier: preset.key,
    tierLabel: preset.label,
    gunCount,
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

// 综合需求分析快照、现状充电站供给、情景参考地价与可建性核验，为「候选场地核验」提供多维识别标签与筛选能力
export function enrichCandidatesWithPlanningSignals({
  candidates = [],
  demandSnapshot = null,
  gridBaselines = {},
  checklistByCandidateId = {},
  zoneGridIds = [],
}) {
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null

  // 计算当前分析范围的需求指数中位数，作为「高需求」客观判定门槛
  const zoneDemands = []
  for (const gid of zoneGridIds) {
    const detail = detailsMap?.get(gid)
    const val = detail?.estimatedChargingVehicles ?? detail?.demandIndex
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

    const rawDemand = gridDetail?.estimatedChargingVehicles ?? gridDetail?.demandIndex
    const demandIndex = typeof rawDemand === 'number' && Number.isFinite(rawDemand) ? roundTo(rawDemand, 1) : null
    const existingStationCount = Array.isArray(gridDetail?.stations) ? gridDetail.stations.length : null
    const baselineMinutes = typeof gridBase?.baselineMinutes === 'number' ? gridBase.baselineMinutes : null

    const economics = estimateCandidateLandEconomics(cand, gridDetail)
    const meetsConstruction = verification.eligible && cand.feasible !== false

    // 高需求但充电供给偏低：网格估算需求处于片区中高位，且格内既有站 <= 1 座（或现状未 10 分钟覆盖/到站车程偏长）
    const isHighDemandLowSupply = Boolean(
      meetsConstruction
      && (
        (demandIndex !== null && demandIndex >= Math.max(8, medianDemand * 0.85) && (existingStationCount === null || existingStationCount <= 1))
        || (gridBase && !gridBase.baselineCovered && (demandIndex === null || demandIndex > 0))
        || (baselineMinutes !== null && baselineMinutes >= 6.5 && (existingStationCount === null || existingStationCount <= 1))
      ),
    )

    const isHighValueLandPrice = Boolean(
      meetsConstruction
      && (economics.costPerformanceLabel === '地价高性价比' || economics.estimatedLandPricePerM2 <= 2250),
    )

    const planningTags = []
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
// 未知网格返回 null（不伪造需求），已知零需求保持 0。
export function buildGridDemandValueMap(gridIds = [], demandSnapshot = null) {
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const byGridId = demandSnapshot?.byGridId || null
  const result = {}
  for (const gid of gridIds) {
    const entry = detailsMap ? detailsMap.get(gid) : byGridId?.[gid]
    if (!entry) {
      result[gid] = null
      continue
    }
    const raw = entry.estimatedChargingVehicles ?? entry.demandIndex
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

// 需求分母固定。贪心、精确求解与 L5 仅对既有供给未满足的部分计一次收益。
export function buildZoneDemandContext(zoneGridIds, gridBaselines, demandByGridId, limit) {
  let totalEstimatedDemand = 0
  let gapDemand = 0
  let hasGap = false
  const baselineCoveredByGrid = new Map()
  const supplyByGrid = new Map()

  for (const gid of zoneGridIds) {
    const covered = isGridBaselineCoveredAtLimit(gridBaselines?.[gid], limit)
    baselineCoveredByGrid.set(gid, covered)
    const supply = covered ? bestSupply(gridBaselines?.[gid], limit) : 0
    supplyByGrid.set(gid, supply)
    if (supply < 1) hasGap = true
    const val = demandByGridId?.[gid]
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      totalEstimatedDemand += val
      gapDemand += val * (1 - supply)
    }
  }

  const useDemandWeight = totalEstimatedDemand > 0 && (!hasGap || gapDemand > 0)
  const gapByGrid = new Map()
  const gapGridIds = []
  let totalWeight = 0
  let baselineCoveredWeight = 0
  for (const gid of zoneGridIds) {
    const rawDemand = demandByGridId?.[gid]
    const gridDemand = typeof rawDemand === 'number' && Number.isFinite(rawDemand) ? Math.max(0, rawDemand) : 0
    const weight = useDemandWeight ? gridDemand : 1
    totalWeight += weight
    const supply = supplyByGrid.get(gid)
    // 等权回退只衡量几何覆盖，无估算需求时不凭空增加替代收益。
    const served = useDemandWeight ? supply : Number(baselineCoveredByGrid.get(gid))
    baselineCoveredWeight += weight * served
    const gap = weight * (1 - served)
    gapByGrid.set(gid, gap)
    // 需求加权时保留已知零需求盲格，便于与后端按改善格数决胜。
    if (gap > 0 || (!baselineCoveredByGrid.get(gid) && rawDemand === 0)) gapGridIds.push(gid)
  }

  return {
    useDemandWeight,
    totalWeight,
    baselineCoveredWeight,
    baselineCoveredByGrid,
    supplyByGrid,
    gapByGrid,
    gapGridIds,
  }
}

// L4 单方案覆盖评价（固定 10 分钟纯道路阈值，严格并集去重，每一格仅计一次）
export function evaluateSitePlan({
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  selectedCandidateIds = [],
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
}) {
  const safeSelected = [...new Set(selectedCandidateIds.filter(Boolean))]
  const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
    ? travelLimitMinutes
    : FIXED_SITE_TRAVEL_LIMIT_MIN

  const {
    useDemandWeight,
    totalWeight,
    baselineCoveredByGrid,
    baselineCoveredWeight,
    supplyByGrid,
    gapByGrid,
  } = buildZoneDemandContext(zoneGridIds, gridBaselines, demandByGridId, limit)

  const demand = { before: 0, after: 0, total: 0 }
  let blindGain = 0
  let replacementGain = 0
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
    const rawDemand = demandByGridId[gid]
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
    const coveredAfter = baselineCovered || candidateReaches
    demand.total += gridDemand
    const supply = supplyByGrid.get(gid)
    const gap = gapByGrid.get(gid)
    demand.before += gridDemand * supply
    demand.after += candidateReaches ? gridDemand : gridDemand * supply
    let status = 'uncovered'
    if (baselineCovered) {
      status = 'existing_covered'
      existingCoveredGridCount += 1
      if (candidateReaches) replacementGain += gap
    } else if (candidateReaches) {
      status = 'newly_covered'
      newlyCoveredGridIds.push(gid)
      blindGain += gap
    } else {
      uncoveredGridIds.push(gid)
    }

    let effectiveMinutes = baselineMinutes
    if (bestCandidateMinutes !== null && (effectiveMinutes === null || bestCandidateMinutes < effectiveMinutes)) {
      effectiveMinutes = bestCandidateMinutes
    }

    gridStates[gid] = {
      gridId: gid,
      status,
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

  const planCoveredWeight = Math.min(totalWeight, baselineCoveredWeight + blindGain + replacementGain)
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
    selectedCandidateIds: safeSelected,
    travelLimitMinutes: limit,
    demandBasis: useDemandWeight ? 'estimated_demand' : 'grid_count_fallback',
    demandUnitLabel: useDemandWeight ? '需求指数 / 时段' : '格 / 时段',
    totalGridCount: zoneGridIds.length,
    coverage: {
      blindGain: roundTo(blindGain, 6),
      replacementGain: roundTo(replacementGain, 6),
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

/** 估算候选点参与带约束选址时的工程资源属性（CAPEX、配变负荷/上限、高峰排队时长）。 */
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

    // 按单枪功率修正小时周转能力（基准 120kW 快充 35 分钟/车次 ≈ 1.71 车/时），并限制合理排队上限（45 分钟）
    const powerFactor = Math.max(0.75, Math.min(1.35, Math.sqrt(breakdown.cfg.gunPowerKw / 120)))
    const hourlyGunCapacity = Math.max(1, breakdown.cfg.gunCount * (60 / 35) * powerFactor)
    const peakHourlyArrivals = capturedDemand * 0.28
    const hourlyRatio = peakHourlyArrivals / hourlyGunCapacity
    if (hourlyRatio <= 0.65) {
      estimatedQueueMinutes = roundTo(hourlyRatio * 2.4, 1)
    } else if (hourlyRatio <= 1.0) {
      estimatedQueueMinutes = roundTo(1.56 + ((hourlyRatio - 0.65) / 0.35) * 5.94, 1)
    } else {
      estimatedQueueMinutes = roundTo(Math.min(45, 7.5 + (hourlyRatio - 1.0) * 14), 1)
    }
  }

  return {
    capexWan,
    transformerLoadKva,
    transformerCapacityKva,
    estimatedQueueMinutes,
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
}) {
  const budget = Math.max(0, Math.min(20, Math.floor(Number(maxStations) || 0)))
  const safeConstraints = constraints || {}
  const maxBudget = safeConstraints.maxBudgetWan ?? null
  const maxTotalKva = safeConstraints.maxTotalTransformerKva ?? null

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
    if (reasons.length > 0) {
      rejectedCandidates.push({ candidateId: cand.id, reasons })
    } else {
      eligibleCandidates.push(cand)
    }
  }

  const limit = Number.isFinite(travelLimitMinutes) && travelLimitMinutes > 0
    ? travelLimitMinutes
    : FIXED_SITE_TRAVEL_LIMIT_MIN
  const zoneCtx = buildZoneDemandContext(zoneGridIds, gridBaselines, demandByGridId, limit)
  const { totalWeight, baselineCoveredWeight, baselineCoveredByGrid, gapByGrid, gapGridIds } = zoneCtx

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
        const newGrids = []
        for (const gid of coverList) {
          if (passCoveredNew.has(gid)) continue
          const w = gapByGrid.get(gid) || 0
          marginalDemand += w
          newGrids.push(gid)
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
          bestPick = { candidate: cand, rankScore, marginalDemand, newGrids }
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
            bestPick = { candidate: cand, rankScore, marginalDemand, newGrids }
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
      for (const gid of bestPick.newGrids) passCoveredNew.add(gid)
      passCoveredWeight += bestPick.marginalDemand

      const nextPct = totalWeight > 0 ? roundTo((passCoveredWeight / totalWeight) * 100, 1) : 0
      const blind = bestPick.newGrids.filter(gid => !baselineCoveredByGrid.get(gid))
      const blindGain = blind.reduce((sum, gid) => sum + gapByGrid.get(gid), 0)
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
        replacementGain: roundTo(bestPick.marginalDemand - blindGain, 6),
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
  })

  return {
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
  })

  // 与 evaluateSitePlan / 贪心严格共用同一套按 limit 重算的基线覆盖集合与未舍入需求权重
  const { gapByGrid, gapGridIds: uncoveredGrids } = buildZoneDemandContext(
    zoneGridIds,
    gridBaselines,
    demandByGridId,
    limit,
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
      isGreedyOptimal: gapDemand <= 1e-4,
      optimalityGapDemand: gapDemand,
      optimalityGapRatePct: gapPctPoints,
      exactProvenOptimal: Boolean(exact.optimal),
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
}) {
  if (!candidate) return null
  const singleEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds: [candidate.id],
    travelLimitMinutes,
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
}) {
  const scored = candidates.map(cand => {
    const verification = evaluateCandidateVerification(cand, checklistByCandidateId[cand.id])
    const singleEval = evaluateSitePlan({
      zoneGridIds,
      gridBaselines,
      candidateTravelMinutes,
      demandByGridId,
      selectedCandidateIds: verification.eligible ? [cand.id] : [],
      travelLimitMinutes,
    })

    // 计算片区可达网格的平均车程缩短（分钟），便于全覆盖片区（如东城片区）也能客观分出最优
    let improvedGridCount = 0
    let totalSavedMin = 0
    const candTimes = candidateTravelMinutes?.[cand.id] || {}
    if (verification.eligible) {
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
      eligible: verification.eligible,
      gain: singleEval.coverage.blindGain + singleEval.coverage.replacementGain,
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
    if (best.evaluation.coverage.replacementGain > 0) {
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
// 融合模块一潜在需求估算与模块二 10 分钟纯道路到站耗时/站点数，按 Atlas/CARTO 四级供需象限识别高优先空白选址点。
export function buildDistrictDemandServiceGap({
  gridIds = [],
  gridBaselines = {},
  demandSnapshot = null,
  hexFeaturesById = null,
  maxBlankSpots = 12,
  minClusterSpacingM = 620,
} = {}) {
  const allGridIds = gridIds.length > 0 ? gridIds : Object.keys(gridBaselines || {})
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const hexMap = hexFeaturesById instanceof Map ? hexFeaturesById : null

  const positiveDemands = []
  let maxDemand = 0
  let totalDemandVehicles = 0
  const rawEntries = []

  for (const gid of allGridIds) {
    const base = gridBaselines[gid] || {}
    const detail = detailsMap ? detailsMap.get(gid) : null
    const feature = hexMap ? hexMap.get(gid) : null
    const rawDemand = detail?.estimatedOwnerScale ?? detail?.estimatedChargingVehicles ?? detail?.demandIndex
    const demandVehicles = typeof rawDemand === 'number' && Number.isFinite(rawDemand)
      ? roundTo(rawDemand, 1)
      : 0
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
      : null
    const baselineCovered = typeof base.baselineCovered === 'boolean'
      ? base.baselineCovered
      : (baselineMinutes !== null && baselineMinutes <= FIXED_SITE_TRAVEL_LIMIT_MIN)
    const centerWgs84 = (typeof detail?.centerLng === 'number' && typeof detail?.centerLat === 'number')
      ? [roundTo(detail.centerLng, 6), roundTo(detail.centerLat, 6)]
      : extractFeatureCenterWgs84(feature)

    if (demandVehicles > 0) {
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
      supply: baselineCovered ? bestSupply(base, FIXED_SITE_TRAVEL_LIMIT_MIN) : 0,
    })
  }

  positiveDemands.sort((a, b) => a - b)
  const medianDemand = positiveDemands.length > 0
    ? positiveDemands[Math.floor(positiveDemands.length * 0.5)]
    : 5
  const highDemandThreshold = positiveDemands.length > 0
    ? positiveDemands[Math.floor(positiveDemands.length * 0.65)]
    : 12
  const lowDemandFloor = positiveDemands.length > 0
    ? Math.max(0.5, positiveDemands[Math.floor(positiveDemands.length * 0.15)])
    : 0.5

  const gridGapById = {}
  const quadrantCounts = {
    critical_blank: 0,
    underserved: 0,
    low_demand_blank: 0,
    served: 0,
  }

  let coveredGridCount = 0
  let blindGridCount = 0
  let zeroStationGridCount = 0
  let unmetDemandVehicles = 0
  let coveredDemandVehicles = 0
  const rankedCandidates = []

  for (const item of rawEntries) {
    if (item.baselineCovered) {
      coveredGridCount += 1
      coveredDemandVehicles += item.demandVehicles * item.supply
      unmetDemandVehicles += item.demandVehicles * (1 - item.supply)
    } else {
      blindGridCount += 1
      unmetDemandVehicles += item.demandVehicles
    }
    if (item.stationCount === 0) zeroStationGridCount += 1

    const demandNorm = maxDemand > 0 ? Math.min(1, Math.sqrt(item.demandVehicles / maxDemand)) : 0
    let serviceShortfall = 0
    if (!item.baselineCovered) {
      serviceShortfall = 1
    } else if (item.baselineMinutes !== null && item.baselineMinutes >= 6.0 && item.stationCount === 0) {
      serviceShortfall = 0.55 + ((item.baselineMinutes - 6.0) / 4.0) * 0.35
    } else if (item.stationCount === 0 && item.demandVehicles >= highDemandThreshold) {
      serviceShortfall = 0.48 + Math.min(0.25, ((item.baselineMinutes ?? 4) / 10) * 0.25)
    } else {
      serviceShortfall = Math.min(0.28, ((item.baselineMinutes ?? 3) / 10) * 0.24)
    }

    serviceShortfall = Math.max(serviceShortfall, 1 - item.supply)
    let gapTier = 'served'
    let reason = '10 分钟内可达且供需基本平衡'
    if (!item.baselineCovered && item.demandVehicles >= lowDemandFloor) {
      gapTier = 'critical_blank'
      reason = item.baselineMinutes !== null
        ? `10 分钟服务盲区（到站 ${item.baselineMinutes.toFixed(1)} 分），存在 ${item.demandVehicles.toFixed(1)} 辆估算需求`
        : `10 分钟路网盲区，存在 ${item.demandVehicles.toFixed(1)} 辆估算需求`
    } else if (!item.baselineCovered) {
      gapTier = 'low_demand_blank'
      reason = item.baselineMinutes !== null
        ? `超出 10 分钟（${item.baselineMinutes.toFixed(1)} 分），当前需求偏低`
        : '超出 10 分钟可达边界，属远郊低需空白'
    } else if (item.supply < 1 && item.demandVehicles > 0) {
      gapTier = 'underserved'
      reason = `长期可靠供给缺口 ${(item.demandVehicles * (1 - item.supply)).toFixed(1)} 辆，先比选整改与新建成本`
    } else if (
      item.stationCount === 0
      && item.baselineMinutes !== null
      && item.baselineMinutes >= 6.5
      && item.demandVehicles >= medianDemand
    ) {
      gapTier = 'critical_blank'
      reason = `格内 0 站且到站偏长（${item.baselineMinutes.toFixed(1)} 分），需求 ${item.demandVehicles.toFixed(1)} 辆`
    } else if (
      (item.stationCount === 0 && item.demandVehicles >= highDemandThreshold)
      || (item.stationCount === 0 && item.baselineMinutes !== null && item.baselineMinutes >= 5.5 && item.demandVehicles >= lowDemandFloor)
    ) {
      gapTier = 'underserved'
      reason = item.demandVehicles >= highDemandThreshold
        ? `高需求零站网格（${item.demandVehicles.toFixed(1)} 辆 · 0 站），建议就近加密`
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

  // 按缺口等级优先级 → 综合缺口分 → 估算需求量 → 网格编号排序，并做空间去重使空白地址分散覆盖全区不同热区
  const tierWeight = { critical_blank: 3, underserved: 2, low_demand_blank: 1, served: 0 }
  rankedCandidates.sort((a, b) => (
    (tierWeight[b.gapTier] - tierWeight[a.gapTier])
    || (b.gapScore - a.gapScore)
    || (b.demandVehicles - a.demandVehicles)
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
      code: `G${rank}`,
      title: `${cand.gridId} · ${cand.dominantZone}`,
      subtitle: cand.baselineCovered
        ? `0 站 · 现状 ${cand.baselineMinutes?.toFixed(1) ?? '—'} 分`
        : (cand.baselineMinutes !== null ? `10分盲区 · 现状 ${cand.baselineMinutes.toFixed(1)} 分` : '10分路网盲区'),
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
    gridGapById,
    quadrantCounts,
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
      totalDemandVehicles: roundTo(totalDemandVehicles, 1),
      unmetDemandVehicles: roundTo(unmetDemandVehicles, 1),
      unmetDemandSharePct,
      highDemandThreshold: roundTo(highDemandThreshold, 1),
    },
  }
}
