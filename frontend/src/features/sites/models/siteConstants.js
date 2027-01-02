// 新增选址分析静态配置与常量真源（零 Vue / DOM 依赖）：
// 供 siteEconomics.js 与 siteSelection.js 共用，保持单一配置来源与零循环依赖。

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

// 新增选址默认启用的「典型硬约束情景」（预算 / 配变 / 排队 + 默认空间红线），与参数面板「常规」预设一致
export const DEFAULT_TYPICAL_HARD_CONSTRAINTS = Object.freeze({
  maxBudgetWan: 300,
  maxTotalTransformerKva: 1600,
  maxQueueMinutes: 8,
})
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

export const STANDARD_TRANSFORMER_KVA = [100, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000]
export const ZONE_BASE_LAND_PRICE_PER_M2 = {
  zone_center: 3450,
  zone_east: 2950,
  zone_south: 2250,
  zone_north: 1950,
  zone_west: 1580,
}
export const WEIDU_CORE_LNG = 113.822
export const WEIDU_CORE_LAT = 34.034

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
