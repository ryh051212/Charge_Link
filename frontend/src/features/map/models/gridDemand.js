// 六边形网格需求指数与格内要素统计模型（纯 JS 模块，零 Vue/DOM 依赖）：
// 1. 将五类高德 POI 与充电站点按 WGS84 坐标点落入正六边形网格；
// 2. 按五类 POI 区内份额分摊 S04 时段充电车辆数，以八个情景的共同峰值计算相对指数；
// 3. 严格区分「未加载/缺失（null）」与「已知为零（0）」，不把未知状态静默填成 0。

import { pointInPolygonRings } from './hexGrid.js'
import { POI_CATEGORIES } from './poiLayers.js'
import {
  estimateAcServiceMinutes,
  estimateDcServiceMinutes,
} from '../../service/models/serviceStationProfile.js'
import { FIVE_G_META } from '../../service/models/twoStepAccess.js'

// 研究区四个分析时段定义（与顶部导航栏选择器保持一致）
export const TIME_PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

export const DAY_TYPE_LABELS = {
  weekday: '工作日',
  weekend: '周末',
}

const DAY_TYPES = ['weekday', 'weekend']
const TIME_PERIODS = ['early_morning', 'morning', 'afternoon', 'night']
const CATEGORY_IDS = POI_CATEGORIES.map(cat => cat.id)

// 当前需求与供给情景版本号（对应 Cl资产整理/99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122）
export const SCENARIO_VERSION = 'S04_20261122'
// 13311.1 是地区保有量缩放基准；约 12906.96 是 S04 私人纯电车主分配总量。
// 相差约 404.14 辆，不把差额计入充电需求，也不推断差额的车辆构成。
export const DEFAULT_EV_TOTAL_VEHICLES = 13311.1

// 根据目标研究区电动车保有量计算相对于基准规模（13,311.1 辆）的缩放比例；未提供时保持 1
export function resolveRegionVehicleScaleFactor(evTotalVehicles = null) {
  if (typeof evTotalVehicles !== 'number' || !Number.isFinite(evTotalVehicles) || evTotalVehicles <= 0) {
    return 1
  }
  return evTotalVehicles / DEFAULT_EV_TOTAL_VEHICLES
}

// S04 五类功能 × 工作日/周末 × 四时段活动强度权重 A(k, d, t)
// 来源：01b_四时段活动强度权重表.csv（dynamicWeights 只描述格内活动结构，不参与热力评分）
export const ACTIVITY_INTENSITY_WEIGHT = {
  residential: {
    weekday: { early_morning: 1.0000, morning: 0.4167, afternoon: 0.3000, night: 0.8833 },
    weekend: { early_morning: 1.0000, morning: 0.6250, afternoon: 0.5500, night: 0.9250 },
  },
  work: {
    weekday: { early_morning: 0.1500, morning: 0.5750, afternoon: 1.0000, night: 0.1500 },
    weekend: { early_morning: 0.0675, morning: 0.2587, afternoon: 0.4500, night: 0.0675 },
  },
  commercial: {
    weekday: { early_morning: 0.1000, morning: 0.4000, afternoon: 1.0000, night: 0.5500 },
    weekend: { early_morning: 0.1000, morning: 0.4000, afternoon: 1.0000, night: 0.5500 },
  },
  leisure: {
    weekday: { early_morning: 0.2000, morning: 0.6000, afternoon: 1.0000, night: 0.6000 },
    weekend: { early_morning: 0.2000, morning: 0.6000, afternoon: 1.0000, night: 0.6000 },
  },
  public_service: {
    weekday: { early_morning: 0.2500, morning: 0.6167, afternoon: 0.8000, night: 0.2500 },
    weekend: { early_morning: 0.2500, morning: 0.6167, afternoon: 0.8000, night: 0.2500 },
  },
}

// S04 单一基准公共充电倾向（来源：01_情景参数与模拟方法总表.csv / 01b_四时段活动强度权重表.csv）
// 居住受私桩替代最低（0.42），购物/休闲公共倾向最高（0.88 / 0.85），全区加权约 0.62
export const PUBLIC_CHARGING_FACTOR = {
  residential: 0.42,
  work: 0.62,
  commercial: 0.88,
  leisure: 0.85,
  public_service: 0.78,
}

// 功能区 × 时段默认直流快充需求占比 α_DC(k, t)（情景假设参数，非实测车籍/订单）：
// - 居住夜间/凌晨长时停放与无快充口微电偏多 → 慢充占 70%、快充占 30%；
// - 工作白天停放 4–8h → 慢充占 55%、快充占 45%；
// - 商服/休闲/公共服务以短时临停补电为主 → 快充占 75%–80%，同时保留 15%–25% 刚性慢充兜底无快充口车辆。
export const DEFAULT_MIN_AC_FLOOR_RATIO = 0.15
export const DEFAULT_DC_DEMAND_SHARE_BY_CATEGORY_PERIOD = {
  residential: { early_morning: 0.3, morning: 0.5, afternoon: 0.5, night: 0.3 },
  work: { early_morning: 0.45, morning: 0.45, afternoon: 0.45, night: 0.5 },
  commercial: { early_morning: 0.8, morning: 0.8, afternoon: 0.8, night: 0.8 },
  leisure: { early_morning: 0.75, morning: 0.75, afternoon: 0.75, night: 0.75 },
  public_service: { early_morning: 0.75, morning: 0.75, afternoon: 0.75, night: 0.75 },
}

// 按五类功能区贡献把单格时段充电需求 D_i 守恒拆为快充需求 D_i^DC 与慢充需求 D_i^AC（D_DC + D_AC === D_i）
export function computeGridChargeTypeDemand(
  demandDecomposition,
  timePeriod = 'morning',
  { dcShareOverrides = null, minAcFloorRatio = DEFAULT_MIN_AC_FLOOR_RATIO } = {},
) {
  if (!Array.isArray(demandDecomposition) || demandDecomposition.length === 0) {
    return { dcDemandVehicles: null, acDemandVehicles: null, dcDemandSharePct: null, acDemandSharePct: null }
  }
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const acFloor = Number.isFinite(minAcFloorRatio) ? Math.max(0, Math.min(0.6, minAcFloorRatio)) : DEFAULT_MIN_AC_FLOOR_RATIO
  const maxDcShare = 1 - acFloor
  let dcSum = 0
  let acSum = 0
  for (const item of demandDecomposition) {
    const vehicles = Number.isFinite(item?.vehicles) && item.vehicles >= 0 ? item.vehicles : 0
    const override = dcShareOverrides?.[item.id]?.[safePeriod] ?? dcShareOverrides?.[item.id]
    const rawAlpha = Number.isFinite(override)
      ? override
      : (DEFAULT_DC_DEMAND_SHARE_BY_CATEGORY_PERIOD[item.id]?.[safePeriod] ?? 0.6)
    const alphaDc = Math.max(0, Math.min(maxDcShare, rawAlpha))
    dcSum += vehicles * alphaDc
    acSum += vehicles * (1 - alphaDc)
  }
  const total = dcSum + acSum
  return {
    dcDemandVehicles: dcSum,
    acDemandVehicles: acSum,
    dcDemandSharePct: total > 0 ? Number(((dcSum / total) * 100).toFixed(1)) : null,
    acDemandSharePct: total > 0 ? Number(((acSum / total) * 100).toFixed(1)) : null,
  }
}

// 不同功能区的时段 2026 私人纯电动车规模参数（单位：辆）
// 来源：魏都区缺失数据情景模拟_S04_20261122/02_功能地块缺失属性与2026四时段需求_1260地块.csv（bev2026_wd_nev_* 汇总）
// 口径：2024 基期私人纯电 7,678.83 辆 × 公安部 2024→2026 年化累计倍数 1.680851 ≈ 12,906.96 辆，按各功能区时段活动占比守恒分配。
export const PERIOD_EV_OWNER_SCALE = {
  residential: {
    weekday: { early_morning: 8081.48, morning: 3139.99, afternoon: 1018.87, night: 5887.73 },
    weekend: { early_morning: 8820.32, morning: 4746.82, afternoon: 2247.54, night: 6561.48 },
  },
  work: {
    weekday: { early_morning: 1965.75, morning: 4291.46, afternoon: 5507.36, night: 1606.93 },
    weekend: { early_morning: 965.46, morning: 2195.81, afternoon: 2981.96, night: 766.12 },
  },
  commercial: {
    weekday: { early_morning: 608.69, morning: 1319.04, afternoon: 2558.03, night: 2236.74 },
    weekend: { early_morning: 664.34, morning: 1482.83, afternoon: 3077.89, night: 2282.19 },
  },
  leisure: {
    weekday: { early_morning: 1051.63, morning: 1900.89, afternoon: 2209.73, night: 2195.09 },
    weekend: { early_morning: 1147.77, morning: 2126.96, afternoon: 2658.80, night: 2258.39 },
  },
  public_service: {
    weekday: { early_morning: 1199.42, morning: 2255.58, afternoon: 1612.97, night: 980.48 },
    weekend: { early_morning: 1309.07, morning: 2354.54, afternoon: 1940.77, night: 1038.78 },
  },
}

// 不同功能区的 2026 四时段公共充电车辆需求参数（单位：辆/时段）
// 来源：魏都区缺失数据情景模拟_S04_20261122/02_功能地块缺失属性与2026四时段需求_1260地块.csv（bev2026_wd_pub_ev_* / bev2026_we_pub_ev_* 汇总）
// 时段需求合计：工作日 3,740.18 辆，周末 3,995.24 辆，并非去重车主数或实测订单。
export const PERIOD_CHARGING_DEMAND_VEHICLES = {
  residential: {
    weekday: { early_morning: 42.42, morning: 159.18, afternoon: 320.25, night: 346.58 },
    weekend: { early_morning: 70.31, morning: 221.83, afternoon: 450.93, night: 414.62 },
  },
  work: {
    weekday: { early_morning: 61.10, morning: 226.59, afternoon: 402.14, night: 255.76 },
    weekend: { early_morning: 41.08, morning: 118.85, afternoon: 217.57, night: 150.19 },
  },
  commercial: {
    weekday: { early_morning: 52.61, morning: 130.34, afternoon: 263.28, night: 228.52 },
    weekend: { early_morning: 64.30, morning: 150.23, afternoon: 315.44, night: 283.84 },
  },
  leisure: {
    weekday: { early_morning: 63.15, morning: 147.87, afternoon: 267.11, night: 235.17 },
    weekend: { early_morning: 76.87, morning: 172.12, afternoon: 326.67, night: 282.09 },
  },
  public_service: {
    weekday: { early_morning: 37.08, morning: 123.29, afternoon: 203.59, night: 174.15 },
    weekend: { early_morning: 51.23, morning: 130.95, afternoon: 246.06, night: 210.06 },
  },
}

const RADAR_PERIOD_COLORS = {
  early_morning: '#6366f1',
  morning: '#2563eb',
  afternoon: '#d97706',
  night: '#e11d48',
}

// 将任意正数向上取整为适合 4 等分刻度的整洁上限（如 0.4 / 0.8 / 1.2 / 2 / 4 / 8 / 12 / 16 / 20 ...）
function computeNiceFourStepMax(rawMax, minFloor = 0.4) {
  const safe = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0
  if (safe <= 0) return minFloor
  // 留出约 15% 顶部余量，避免曲线峰值或雷达顶点紧贴外框
  const target = safe * 1.15
  const rawStep = target / 4
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const normalized = rawStep / magnitude
  let niceUnit = 1
  if (normalized <= 1) niceUnit = 1
  else if (normalized <= 1.5) niceUnit = 1.5
  else if (normalized <= 2) niceUnit = 2
  else if (normalized <= 2.5) niceUnit = 2.5
  else if (normalized <= 3) niceUnit = 3
  else if (normalized <= 4) niceUnit = 4
  else if (normalized <= 5) niceUnit = 5
  else niceUnit = 10
  const step = niceUnit * magnitude
  return Number((step * 4).toFixed(4))
}

function buildFourStepTicks(maxVal, includeZero = false) {
  const step = maxVal / 4
  const ticks = [1, 2, 3, 4].map(i => Number((step * i).toFixed(2)))
  return includeZero ? [0, ...ticks] : ticks
}

// 从单网格详情提取各功能区在全区同类 POI 中的守恒占比（与车主规模分配口径完全一致）
function extractGridCategoryShares(gridDetail) {
  const shares = {}
  const breakdown = Array.isArray(gridDetail?.ownerScaleBreakdown) ? gridDetail.ownerScaleBreakdown : []
  for (const cat of POI_CATEGORIES) {
    const item = breakdown.find(entry => entry.id === cat.id)
    const poiCount = item?.poiCount ?? 0
    const totalPois = item?.totalCategoryPois ?? 0
    shares[cat.id] = totalPois > 0 ? poiCount / totalPois : 0
  }
  return shares
}

// 将 S04 已估算的公共充电次数按网格 POI 份额分配，支持按研究区 EV 保有量等比缩放。
export function getGridChargingStartsByPeriod(
  gridDetail,
  dayType = 'weekday',
  { evTotalVehicles = null, vehicleScaleFactor = null } = {},
) {
  if (!Array.isArray(gridDetail?.ownerScaleBreakdown) || gridDetail.ownerScaleBreakdown.length === 0) return null
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const shares = extractGridCategoryShares(gridDetail)
  const startsByPeriod = {}
  for (const period of TIME_PERIODS) {
    startsByPeriod[period] = gridPeriodVehicles(shares, safeDay, period, scaleFactor)
  }
  return startsByPeriod
}

// 组装单网格「时段功能区需求」雷达图数据（单位：辆，按格内五类 POI 守恒比例与研究区保有量拆分）
export function getGridChargingDemandRadarData(
  gridDetail,
  dayType = 'weekday',
  { evTotalVehicles = null, vehicleScaleFactor = null } = {},
) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const shares = extractGridCategoryShares(gridDetail)
  const axes = POI_CATEGORIES.map(category => ({
    id: category.id,
    label: category.label,
    color: category.color,
  }))

  let maxAxisVal = 0
  const series = TIME_PERIODS.map(periodId => {
    const points = axes.map(axis => {
      const districtVehicles = (PERIOD_CHARGING_DEMAND_VEHICLES[axis.id]?.[safeDay]?.[periodId] ?? 0) * scaleFactor
      const vehicles = districtVehicles * shares[axis.id]
      if (vehicles > maxAxisVal) maxAxisVal = vehicles
      return {
        categoryId: axis.id,
        categoryLabel: axis.label,
        vehicles,
        valueHundreds: vehicles,
      }
    })
    const totalHundreds = points.reduce((sum, pt) => sum + pt.valueHundreds, 0)
    return {
      id: periodId,
      label: TIME_PERIOD_LABELS[periodId] || periodId,
      color: RADAR_PERIOD_COLORS[periodId] || '#0f766e',
      points,
      totalHundreds,
    }
  })

  const maxValueHundreds = computeNiceFourStepMax(maxAxisVal, 4)
  const ringTicks = buildFourStepTicks(maxValueHundreds, false)

  return {
    scope: 'grid',
    gridId: gridDetail?.gridId || '',
    dayType: safeDay,
    dayTypeLabel: DAY_TYPE_LABELS[safeDay] || '工作日',
    unitLabel: '辆',
    unitScale: 1,
    maxValueHundreds,
    ringTicks,
    axes,
    series,
  }
}

// 组装地图下方右侧雷达图所需的 S04 四时段 × 五类功能区公共充电车辆需求数据（统一换算为「百辆」单位）
export function getDistrictChargingDemandRadarData(dayType = 'weekday', { evTotalVehicles = null, vehicleScaleFactor = null } = {}) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const unitScale = 100

  const axes = POI_CATEGORIES.map(category => ({
    id: category.id,
    label: category.label,
    color: category.color,
  }))

  let rawMaxHundreds = 0
  const series = TIME_PERIODS.map(periodId => {
    const points = axes.map(axis => {
      const vehicles = (PERIOD_CHARGING_DEMAND_VEHICLES[axis.id]?.[safeDay]?.[periodId] ?? 0) * scaleFactor
      const valueHundreds = vehicles / unitScale
      if (valueHundreds > rawMaxHundreds) rawMaxHundreds = valueHundreds
      return {
        categoryId: axis.id,
        categoryLabel: axis.label,
        vehicles,
        valueHundreds,
      }
    })
    const totalHundreds = points.reduce((sum, pt) => sum + pt.valueHundreds, 0)
    return {
      id: periodId,
      label: TIME_PERIOD_LABELS[periodId] || periodId,
      color: RADAR_PERIOD_COLORS[periodId] || '#0f766e',
      points,
      totalHundreds,
    }
  })

  const maxValueHundreds = scaleFactor === 1 ? 6 : computeNiceFourStepMax(rawMaxHundreds, 0.4)
  const ringTicks = scaleFactor === 1 ? [1.5, 3, 4.5, 6] : buildFourStepTicks(maxValueHundreds, false)

  return {
    dayType: safeDay,
    dayTypeLabel: DAY_TYPE_LABELS[safeDay] || '工作日',
    unitLabel: '百辆',
    unitScale,
    maxValueHundreds,
    ringTicks,
    axes,
    series,
  }
}

// 24 小时各功能区充电启动分布权重（00–01 点至 23–24 点，全天合计为 1.0）
// 来源：Cl资产整理/99_新数据待整理/魏都区四时段充电需求_S02_20261113/来源凭据/公共充电场景24小时系数_意愿60%_20261107.xlsx（「时间系数」表）
export const HOURLY_CHARGING_SHARE = {
  residential: {
    weekday: [0.020905, 0.008457, 0.004941, 0.003326, 0.003611, 0.007602, 0.015013, 0.02176, 0.029932, 0.042664, 0.043235, 0.030692, 0.037343, 0.039624, 0.045515, 0.050646, 0.074781, 0.120867, 0.124192, 0.084189, 0.056918, 0.049411, 0.040764, 0.043615],
    weekend: [0.027944, 0.011976, 0.005988, 0.003137, 0.003992, 0.007699, 0.016253, 0.024522, 0.025093, 0.039065, 0.047619, 0.039065, 0.05931, 0.049045, 0.05047, 0.061021, 0.071001, 0.09866, 0.087539, 0.072997, 0.063302, 0.045908, 0.044197, 0.044197],
  },
  work: {
    weekday: [0.022971, 0.013102, 0.007779, 0.008168, 0.00598, 0.006612, 0.014123, 0.021197, 0.029608, 0.043147, 0.051777, 0.07978, 0.081458, 0.079343, 0.078127, 0.077106, 0.062959, 0.046283, 0.042856, 0.053333, 0.044217, 0.045311, 0.047572, 0.037192],
    weekend: [0.025278, 0.017915, 0.01135, 0.009878, 0.006135, 0.007301, 0.015277, 0.022701, 0.027486, 0.038714, 0.046383, 0.074667, 0.074913, 0.072336, 0.079637, 0.077367, 0.064421, 0.043622, 0.043377, 0.05939, 0.047119, 0.046751, 0.049021, 0.038959],
  },
  commercial: {
    weekday: [0.022331, 0.014053, 0.010949, 0.011383, 0.011282, 0.007978, 0.010248, 0.011216, 0.022198, 0.045764, 0.047633, 0.056112, 0.061453, 0.06656, 0.074271, 0.074738, 0.06459, 0.048568, 0.061286, 0.068663, 0.051405, 0.05688, 0.056946, 0.043494],
    weekend: [0.022669, 0.017001, 0.010084, 0.011751, 0.009334, 0.008167, 0.010834, 0.012834, 0.018752, 0.04092, 0.049921, 0.051338, 0.061755, 0.066589, 0.078173, 0.07484, 0.063589, 0.04267, 0.059838, 0.069839, 0.054255, 0.061755, 0.057588, 0.045504],
  },
  leisure: {
    weekday: [0.025434, 0.017374, 0.012043, 0.012153, 0.010883, 0.010647, 0.01659, 0.017029, 0.022612, 0.039704, 0.048548, 0.062818, 0.07036, 0.067114, 0.070109, 0.068337, 0.056388, 0.042166, 0.05573, 0.062269, 0.051229, 0.052625, 0.061328, 0.046509],
    weekend: [0.027085, 0.017409, 0.012498, 0.012791, 0.010739, 0.00909, 0.015247, 0.016347, 0.019719, 0.038741, 0.051679, 0.058936, 0.065056, 0.069418, 0.071947, 0.07191, 0.057983, 0.044532, 0.057103, 0.062088, 0.049993, 0.051532, 0.061978, 0.046181],
  },
  public_service: {
    weekday: [0.022434, 0.010284, 0.008375, 0.006292, 0.010892, 0.010631, 0.01228, 0.016793, 0.023953, 0.043176, 0.05524, 0.077674, 0.070818, 0.066305, 0.068909, 0.071165, 0.061836, 0.039314, 0.05281, 0.062443, 0.049208, 0.055153, 0.057887, 0.046127],
    weekend: [0.027493, 0.016542, 0.009786, 0.008737, 0.008038, 0.009669, 0.01596, 0.015494, 0.021202, 0.03856, 0.047996, 0.065937, 0.057549, 0.068034, 0.073392, 0.08178, 0.062092, 0.042637, 0.058597, 0.06116, 0.046016, 0.050909, 0.06151, 0.050909],
  },
}

const PERIOD_HOUR_RANGES = {
  early_morning: { startHour: 0, endHour: 5, defaultHour: 3 },
  morning: { startHour: 6, endHour: 11, defaultHour: 9 },
  afternoon: { startHour: 12, endHour: 17, defaultHour: 15 },
  night: { startHour: 18, endHour: 23, defaultHour: 20 },
}

// 将 0~23 小时整数映射到全局四时段编码（凌晨/上午/下午/夜间）
export function hourToTimePeriod(hour) {
  const safeHour = Math.max(0, Math.min(23, Math.floor(Number(hour) || 0)))
  if (safeHour < 6) return 'early_morning'
  if (safeHour < 12) return 'morning'
  if (safeHour < 18) return 'afternoon'
  return 'night'
}

export function getTimePeriodHourRange(timePeriod = 'morning') {
  return PERIOD_HOUR_RANGES[timePeriod] || PERIOD_HOUR_RANGES.morning
}

// 各类小时权重仅定义时段内形状。按六小时归一，保留原始精度到展示层再舍入。
function buildChargingHours(day, scale, unitScale, shares = null) {
  return TIME_PERIODS.flatMap(periodId => {
    const { startHour, endHour } = PERIOD_HOUR_RANGES[periodId]
    const profiles = POI_CATEGORIES.map(({ id, label, color }) => {
      const weights = HOURLY_CHARGING_SHARE[id][day].slice(startHour, endHour + 1)
      const sum = weights.reduce((total, value) => total + value, 0)
      const demand = PERIOD_CHARGING_DEMAND_VEHICLES[id][day][periodId] * scale * (shares ? shares[id] : 1)
      return { id, label, color, weights, factor: demand / sum }
    })
    return Array.from({ length: endHour - startHour + 1 }, (_, offset) => {
      const hour = startHour + offset
      let totalVehicles = 0
      const layers = profiles.map(({ id, label, color, weights, factor }) => {
        const vehicles = factor * weights[offset]
        const y0 = totalVehicles / unitScale
        totalVehicles += vehicles
        return {
          categoryId: id, categoryLabel: label, color, vehicles,
          valueHundreds: vehicles / unitScale, y0, y1: totalVehicles / unitScale,
        }
      })
      return {
        hour, label: `${String(hour).padStart(2, '0')}:00`, periodId,
        periodLabel: TIME_PERIOD_LABELS[periodId], totalVehicles, totalHundreds: totalVehicles / unitScale, layers,
      }
    })
  })
}

// 组装单网格「24 小时需求曲线」分小时堆叠面积与总需求折线数据（单位：辆/时，与单网格雷达图严格守恒）
export function getGridHourlyDemandCurve(
  gridDetail,
  dayType = 'weekday',
  { evTotalVehicles = null, vehicleScaleFactor = null } = {},
) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const shares = extractGridCategoryShares(gridDetail)

  const hours = buildChargingHours(safeDay, scaleFactor, 1, shares)

  const sortedByTotal = [...hours].sort((a, b) => b.totalHundreds - a.totalHundreds || a.hour - b.hour)
  const peakHour = sortedByTotal[0] || hours[0]
  const offPeakHour = sortedByTotal[sortedByTotal.length - 1] || hours[0]
  const yMaxHundreds = computeNiceFourStepMax(peakHour.totalHundreds, 2)
  const yTicks = buildFourStepTicks(yMaxHundreds, true)

  return {
    scope: 'grid',
    gridId: gridDetail?.gridId || '',
    dayType: safeDay,
    dayTypeLabel: DAY_TYPE_LABELS[safeDay] || '工作日',
    unitLabel: '辆/时',
    unitScale: 1,
    yMaxHundreds,
    yTicks,
    categories: POI_CATEGORIES.map(cat => ({ id: cat.id, label: cat.label, color: cat.color })),
    hours,
    peakHour,
    offPeakHour,
  }
}

// 组装地图下方「24 小时需求曲线」所需的 S04 分小时堆叠面积与总需求折线数据（单位：百辆/时）
export function getDistrictHourlyDemandCurve(dayType = 'weekday', { evTotalVehicles = null, vehicleScaleFactor = null } = {}) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const unitScale = 100
  const yMaxHundreds = scaleFactor === 1 ? 4 : computeNiceFourStepMax(4 * scaleFactor * 0.85, 0.4)
  const yTicks = scaleFactor === 1 ? [0, 1, 2, 3, 4] : buildFourStepTicks(yMaxHundreds, true)

  const hours = buildChargingHours(safeDay, scaleFactor, unitScale)

  const sortedByTotal = [...hours].sort((a, b) => b.totalHundreds - a.totalHundreds || a.hour - b.hour)
  const peakHour = sortedByTotal[0] || hours[0]
  const offPeakHour = sortedByTotal[sortedByTotal.length - 1] || hours[0]

  return {
    dayType: safeDay,
    dayTypeLabel: DAY_TYPE_LABELS[safeDay] || '工作日',
    unitLabel: '百辆/时',
    unitScale,
    yMaxHundreds,
    yTicks,
    categories: POI_CATEGORIES.map(cat => ({ id: cat.id, label: cat.label, color: cat.color })),
    hours,
    peakHour,
    offPeakHour,
  }
}

// 获取指定日型与时段下，全区五类功能区的 2026 私人纯电车主规模明细（默认 S04 基准，支持按研究区保有量等比缩放）
export function getDistrictOwnerScaleBreakdown(
  dayType = 'weekday',
  timePeriod = 'morning',
  { evTotalVehicles = null, vehicleScaleFactor = null } = {},
) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const scaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const rawItems = POI_CATEGORIES.map(category => {
    const defaultValue = (PERIOD_EV_OWNER_SCALE[category.id]?.[safeDay]?.[safePeriod] ?? 0) * scaleFactor
    return {
      id: category.id,
      label: category.label,
      color: category.color,
      defaultVehicles: defaultValue,
      scaleVehicles: Number(defaultValue.toFixed(2)),
    }
  })

  const totalVehicles = Number(
    rawItems.reduce((sum, item) => sum + item.scaleVehicles, 0).toFixed(2),
  )

  return {
    dayType: safeDay,
    timePeriod: safePeriod,
    totalVehicles,
    items: rawItems.map(item => ({
      ...item,
      sharePercent: totalVehicles > 0 ? Number(((item.scaleVehicles / totalVehicles) * 100).toFixed(1)) : 0,
    })),
  }
}

// 计算单个多边形环数组的外包矩形 [minLng, minLat, maxLng, maxLat]，用于快速排斥网格外点位
function computePolygonBBox(rings) {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const ring of rings) {
    for (const [lng, lat] of ring) {
      if (lng < minLng) minLng = lng
      if (lat < minLat) minLat = lat
      if (lng > maxLng) maxLng = lng
      if (lat > maxLat) maxLat = lat
    }
  }
  return [minLng, minLat, maxLng, maxLat]
}

// 构造每个六边形的轻量空间索引条目（仅保留外包框、环坐标与行列编号，方便快速做点落网格）
function buildHexEntries(hexGridWgs84) {
  const features = Array.isArray(hexGridWgs84?.features) ? hexGridWgs84.features : []
  const entries = []
  for (const feature of features) {
    const props = feature?.properties || {}
    const gridId = props.gridId
    const rings = feature?.geometry?.type === 'Polygon' ? feature.geometry.coordinates : null
    if (!gridId || !Array.isArray(rings) || !rings.length) continue
    entries.push({
      gridId,
      col: typeof props.col === 'number' && Number.isFinite(props.col) ? props.col : null,
      row: typeof props.row === 'number' && Number.isFinite(props.row) ? props.row : null,
      rings,
      bbox: computePolygonBBox(rings),
    })
  }
  return entries
}

// 为六边形网格构建轻量经纬度空间哈希桶，将大城市万级 POI 落格从 O(P × G) 降为 O(P)
function buildHexSpatialBuckets(hexEntries) {
  if (!hexEntries.length) return { stepLng: 0.01, stepLat: 0.01, buckets: new Map() }
  const firstBbox = hexEntries[0].bbox
  const stepLng = Math.max(0.002, (firstBbox[2] - firstBbox[0]) * 1.2)
  const stepLat = Math.max(0.002, (firstBbox[3] - firstBbox[1]) * 1.2)
  const buckets = new Map()
  for (const entry of hexEntries) {
    const [minLng, minLat, maxLng, maxLat] = entry.bbox
    const x0 = Math.floor(minLng / stepLng)
    const x1 = Math.floor(maxLng / stepLng)
    const y0 = Math.floor(minLat / stepLat)
    const y1 = Math.floor(maxLat / stepLat)
    for (let bx = x0; bx <= x1; bx += 1) {
      for (let by = y0; by <= y1; by += 1) {
        const key = `${bx}:${by}`
        let list = buckets.get(key)
        if (!list) {
          list = []
          buckets.set(key, list)
        }
        list.push(entry)
      }
    }
  }
  return { stepLng, stepLat, buckets }
}

// 在六边形空间桶中查找包含指定 WGS84 坐标点 [lng, lat] 的首个网格 ID
function findContainingGridId(point, hexSpatialIndex) {
  const [lng, lat] = point
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  const key = `${Math.floor(lng / hexSpatialIndex.stepLng)}:${Math.floor(lat / hexSpatialIndex.stepLat)}`
  const candidates = hexSpatialIndex.buckets.get(key)
  if (!candidates) return null
  for (const entry of candidates) {
    const [minLng, minLat, maxLng, maxLat] = entry.bbox
    if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue
    if (pointInPolygonRings(point, entry.rings)) {
      return entry.gridId
    }
  }
  return null
}

function createEmptyCategoryCounts() {
  return Object.fromEntries(CATEGORY_IDS.map(id => [id, 0]))
}

// 提取站点展示摘要，保留原始 null（如枪数、功率、开放状态），并透传 S04 情景供给与分时电价字段
function extractStationSummary(feature, coords = null) {
  const props = feature?.properties || {}
  const lng = Array.isArray(coords) && Number.isFinite(coords[0]) ? coords[0] : null
  const lat = Array.isArray(coords) && Number.isFinite(coords[1]) ? coords[1] : null
  const totalPriceByPeriod = props.total_price_by_period && typeof props.total_price_by_period === 'object'
    ? props.total_price_by_period
    : null
  return {
    id: props.id || props.source_id || props.name || 'unknown-station',
    name: props.name || '未命名充电地点',
    address: props.address || null,
    operator: props.operator || null,
    publicAccess: props.public_access ?? null,
    accessPolicy: props.access_policy || null,
    chargeType: typeof props.charge_type === 'string' ? props.charge_type : null,
    acDcType: typeof props.ac_dc_type === 'string' ? props.ac_dc_type : null,
    gunCount: typeof props.gun_count === 'number' ? props.gun_count : null,
    dcGuns: typeof props.dc_guns === 'number' ? props.dc_guns : null,
    acGuns: typeof props.ac_guns === 'number' ? props.ac_guns : null,
    effectiveGuns: typeof props.effective_guns === 'number' ? props.effective_guns : null,
    chargerUnitCount: typeof props.charger_unit_count === 'number' ? props.charger_unit_count : null,
    maxGunPowerKw: typeof props.max_gun_power_kw === 'number' ? props.max_gun_power_kw : null,
    dcGunRatedKw: typeof props.dc_gun_rated_kw === 'number' ? props.dc_gun_rated_kw : null,
    acGunRatedKw: typeof props.ac_gun_rated_kw === 'number' ? props.ac_gun_rated_kw : null,
    simultaneousFactor: typeof props.simultaneous_factor === 'number' ? props.simultaneous_factor : null,
    installedPowerKw: typeof props.installed_power_kw === 'number' ? props.installed_power_kw : null,
    siteCapacityLimitKw: typeof props.site_capacity_limit_kw === 'number' ? props.site_capacity_limit_kw : null,
    transformerKva: typeof props.transformer_kva === 'number' ? props.transformer_kva : null,
    openingHours: props.opening_hours || null,
    dailyOpenHours: typeof props.daily_open_hours === 'number' ? props.daily_open_hours : null,
    availabilityRate: typeof props.availability_rate === 'number' ? props.availability_rate : null,
    serviceFeeCnyKwh: typeof props.service_fee_cny_kwh === 'number' ? props.service_fee_cny_kwh : null,
    totalPriceByPeriod,
    parkingFeeCnyPerHour: typeof props.parking_fee_cny_per_hour === 'number' ? props.parking_fee_cny_per_hour : null,
    freeParkingMinutes: typeof props.free_parking_minutes === 'number' ? props.free_parking_minutes : null,
    parkingDailyCapCny: typeof props.parking_daily_cap_cny === 'number' ? props.parking_daily_cap_cny : null,
    s04MatchBasis: typeof props.s04_match_basis === 'string' ? props.s04_match_basis : null,
    simulationVersion: typeof props.simulation_version === 'string' ? props.simulation_version : null,
    insideBoundary: props.inside_boundary ?? null,
    lng,
    lat,
  }
}

const CATEGORY_META_MAP = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, cat]))

// 【核心函数 1：空间点落网格】将 WGS84 POI 与充电站点按坐标聚合到每个六边形网格，并同步生成可检索点位索引
// 执行顺序：① 建网格外包框索引 → ② 初始化每格容器 gridMap → ③ POI 逐点落格并进 searchablePoints → ④ 充电站逐点落格并进 searchablePoints
export function spatialIndexPointsToHexGrid(hexGridWgs84, poiGeoJSON = null, stationGeoJSON = null) {
  // ① hexEntries：每个六边形的 { gridId, col, row, rings, bbox } 轻量条目，并建立空间哈希桶加速点落网格
  const hexEntries = buildHexEntries(hexGridWgs84)
  const hexSpatialIndex = buildHexSpatialBuckets(hexEntries)
  // poisLoaded / stationsLoaded：区分「尚未加载完成(false)」与「已加载(true)」
  const poisLoaded = Array.isArray(poiGeoJSON?.features)
  const stationsLoaded = Array.isArray(stationGeoJSON?.features)
  // searchablePoints：扁平点位数组，供左侧悬浮岛搜索联想按名称/地址模糊匹配并带出归属 gridId
  const searchablePoints = []

  // gridMap：以 gridId 为键的聚合桶 Map，存放各格内五类 POI 计数与充电站摘要数组
  const gridMap = new Map()
  // totalCountsByCategory：全区落入网格内的五类 POI 总数（供车主规模按比例守恒分摊作分母）
  const totalCountsByCategory = poisLoaded ? createEmptyCategoryCounts() : null
  let totalPoisInGrids = poisLoaded ? 0 : null
  let totalStationsInGrids = stationsLoaded ? 0 : null

  // ② 为每个六边形预建空桶；未加载的数据字段保持 null，不假填 0
  for (const entry of hexEntries) {
    gridMap.set(entry.gridId, {
      gridId: entry.gridId,
      col: entry.col,
      row: entry.row,
      counts: poisLoaded ? createEmptyCategoryCounts() : null,
      poiCount: poisLoaded ? 0 : null,
      pois: poisLoaded ? [] : null,
      stations: stationsLoaded ? [] : null,
    })
  }

  // ③ 若 POI 已到达，逐条判断落入哪个六边形，同时写入可检索列表 searchablePoints
  if (poisLoaded) {
    for (const feature of poiGeoJSON.features) {
      if (feature?.geometry?.type !== 'Point') continue
      const coords = feature.geometry.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      if (typeof coords[0] !== 'number' || typeof coords[1] !== 'number' || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) continue
      const gridId = findContainingGridId(coords, hexSpatialIndex)
      const category = typeof feature?.properties?.category === 'string' ? feature.properties.category : 'unknown'
      const name = feature?.properties?.name || '未命名地点'
      const id = feature?.properties?.id || `poi-${searchablePoints.length}`

      searchablePoints.push({
        kind: 'poi',
        id,
        name,
        address: feature?.properties?.address || '',
        category,
        categoryLabel: CATEGORY_META_MAP[category]?.label || 'POI',
        categoryColor: CATEGORY_META_MAP[category]?.color || '#64748b',
        lng: coords[0],
        lat: coords[1],
        gridId,
      })

      // 网格外的 POI 仍保留在 searchablePoints（提示「研究区网格外」），但不计入格内统计
      if (!gridId) continue

      const bucket = gridMap.get(gridId)
      bucket.poiCount += 1
      totalPoisInGrids += 1
      if (Object.hasOwn(bucket.counts, category)) {
        bucket.counts[category] += 1
        totalCountsByCategory[category] += 1
      }
      bucket.pois.push({
        id,
        name,
        category,
      })
    }
  }

  // ④ 若充电站已到达，逐条判断落入哪个六边形，提取摘要后同时写入可检索列表与对应网格桶
  if (stationsLoaded) {
    for (const feature of stationGeoJSON.features) {
      if (feature?.geometry?.type !== 'Point') continue
      const coords = feature.geometry.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      if (typeof coords[0] !== 'number' || typeof coords[1] !== 'number' || !Number.isFinite(coords[0]) || !Number.isFinite(coords[1])) continue
      const gridId = findContainingGridId(coords, hexSpatialIndex)
      const summary = extractStationSummary(feature, coords)

      searchablePoints.push({
        kind: 'station',
        id: summary.id,
        name: summary.name,
        address: summary.address || '',
        lng: coords[0],
        lat: coords[1],
        gridId,
      })

      if (!gridId) continue

      const bucket = gridMap.get(gridId)
      bucket.stations.push(summary)
      totalStationsInGrids += 1
    }
  }

  return {
    gridIds: hexEntries.map(entry => entry.gridId),
    poisLoaded,
    stationsLoaded,
    totalCountsByCategory,
    totalPoisInGrids,
    totalStationsInGrids,
    gridMap,
    searchablePoints,
  }
}

// 按 S04 公式计算单个六边形在指定日型与时段下的五类动态分配权重：
// w(i, k, d, t) = [X(i, k) × A(k, d, t)] / Σ_m [X(i, m) × A(m, d, t)]
export function computeGridDynamicWeights(countsByCategory, dayType = 'weekday', timePeriod = 'morning') {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const numerators = {}
  let denominator = 0

  for (const catId of CATEGORY_IDS) {
    const x = countsByCategory?.[catId] ?? 0
    const a = ACTIVITY_INTENSITY_WEIGHT[catId]?.[safeDay]?.[safePeriod] ?? 0
    const prod = x > 0 && a > 0 ? x * a : 0
    numerators[catId] = prod
    denominator += prod
  }

  const weights = {}
  for (const catId of CATEGORY_IDS) {
    weights[catId] = denominator > 0 ? numerators[catId] / denominator : 0
  }
  return weights
}

// 同类 POI 在全区为零时没有分摊依据，不向其它功能转移该类需求。
function gridPeriodVehicles(shares, day, period, scale, contributions = null) {
  let total = 0
  for (const id of CATEGORY_IDS) {
    const vehicles = PERIOD_CHARGING_DEMAND_VEHICLES[id][day][period] * scale * shares[id]
    if (contributions) contributions[id] = vehicles
    total += vehicles
  }
  return total
}

// 判定单个网格的功能区空间特征标签（基于格内五类 POI 计数占比，不把无 POI 格猜成某类功能区）
function summarizeGridFunctionalFeature(counts, totalPoiCount) {
  if (!counts || typeof totalPoiCount !== 'number') return null
  if (totalPoiCount === 0) {
    return {
      id: 'empty',
      label: '无功能 POI',
      description: '格内暂无五类功能 POI',
      color: '#94a3b8',
      topSharePercent: 0,
    }
  }

  let topCategory = POI_CATEGORIES[0]
  let topCount = -1
  for (const cat of POI_CATEGORIES) {
    const c = counts[cat.id] ?? 0
    if (c > topCount) {
      topCount = c
      topCategory = cat
    }
  }

  const rawTopShare = topCount / totalPoiCount
  const topSharePercent = Number((rawTopShare * 100).toFixed(1))
  // 与 backend/demand.py 一致，使用未舍入比例判定单一主导（>= 50%），避免 49.96% 边界分歧
  const isSingleDominant = rawTopShare >= 0.5
  return {
    id: isSingleDominant ? topCategory.id : 'mixed',
    label: isSingleDominant ? `${topCategory.label}主导` : `混合功能`,
    description: isSingleDominant
      ? `${topCategory.label} POI 占 ${topSharePercent.toFixed(1)}%`
      : `以${topCategory.label}为主（${topSharePercent.toFixed(1)}%）`,
    color: isSingleDominant ? topCategory.color : '#8b6f47',
    topSharePercent,
  }
}

// 【核心函数 2：计算全区需求与车主规模快照】
// 按格分摊各类充电车辆及车主规模 → 求跨日型、时段共同峰值 → 线性归一化与排名。
export function buildGridDemandSnapshot(
  spatialIndex,
  dayType = 'weekday',
  timePeriod = 'morning',
  { evTotalVehicles = null, vehicleScaleFactor = null } = {},
) {
  // safeDay / safePeriod：兜底合法的日型与时段键；districtOwnerScale：当前时段 S04 全区五类车主规模参数（支持按研究区保有量等比缩放）
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const districtOwnerScale = getDistrictOwnerScaleBreakdown(safeDay, safePeriod, {
    evTotalVehicles,
    vehicleScaleFactor,
  })
  const districtScaleMap = Object.fromEntries(
    districtOwnerScale.items.map(item => [item.id, item.scaleVehicles]),
  )

  // ② 提前返回保护：POI 尚未就绪时，demandIndex / poiCount 保持 null（界面显示「待计算/加载中」），但仍保留已到的站点数据
  if (!spatialIndex || !spatialIndex.poisLoaded) {
    const totalGridCount = spatialIndex?.gridIds?.length ?? 0
    return {
      dayType: safeDay,
      timePeriod: safePeriod,
      poisLoaded: false,
      stationsLoaded: Boolean(spatialIndex?.stationsLoaded),
      globalPeak: null,
      districtMeanIndex: null,
      totalGridCount,
      totalPoisInGrids: null,
      totalStationsInGrids: spatialIndex?.totalStationsInGrids ?? null,
      districtOwnerScale,
      detailsByGridId: new Map(
        (spatialIndex?.gridIds || []).map(gridId => {
          const bucket = spatialIndex.gridMap.get(gridId)
          return [gridId, {
            gridId,
            col: bucket?.col ?? null,
            row: bucket?.row ?? null,
            poisLoaded: false,
            stationsLoaded: Boolean(spatialIndex?.stationsLoaded),
            estimatedChargingVehicles: null,
            dcDemandVehicles: null,
            acDemandVehicles: null,
            dcDemandSharePct: null,
            acDemandSharePct: null,
            demandDecomposition: null,
            demandIndex: null,
            demandRank: null,
            totalGridCount,
            districtMeanIndex: null,
            poiCount: null,
            counts: null,
            dominantZone: null,
            estimatedOwnerScale: null,
            ownerScaleBreakdown: [],
            categoryBreakdown: [],
            stations: bucket?.stations ?? null,
          }]
        }),
      ),
    }
  }

  const resolvedScaleFactor = Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)
  const sharesByGrid = new Map()
  let globalPeak = 0
  for (const gridId of spatialIndex.gridIds) {
    const counts = spatialIndex.gridMap.get(gridId).counts
    const shares = {}
    for (const id of CATEGORY_IDS) {
      const total = spatialIndex.totalCountsByCategory[id]
      shares[id] = total > 0 ? counts[id] / total : 0
    }
    sharesByGrid.set(gridId, shares)
    for (const day of DAY_TYPES) {
      for (const period of TIME_PERIODS) {
        globalPeak = Math.max(globalPeak, gridPeriodVehicles(shares, day, period, resolvedScaleFactor))
      }
    }
  }

  const detailsByGridId = new Map()
  for (const gridId of spatialIndex.gridIds) {
    const bucket = spatialIndex.gridMap.get(gridId)
    const shares = sharesByGrid.get(gridId)
    const contributions = {}
    const total = gridPeriodVehicles(shares, safeDay, safePeriod, resolvedScaleFactor, contributions)
    const demandIndex = globalPeak > 0 ? total / globalPeak * 100 : 0
    const demandDecomposition = POI_CATEGORIES.map(({ id, label, color }) => ({
      id, label, color, vehicles: contributions[id],
      sharePercent: total > 0 ? contributions[id] / total * 100 : 0,
    }))
    const dynamicWeights = computeGridDynamicWeights(bucket.counts, safeDay, safePeriod)
    const categoryBreakdown = demandDecomposition.map(item => ({
      ...item,
      count: bucket.counts[item.id],
      activityWeight: ACTIVITY_INTENSITY_WEIGHT[item.id][safeDay][safePeriod],
      dynamicWeight: dynamicWeights[item.id],
      qFactor: PUBLIC_CHARGING_FACTOR[item.id],
      indexContribution: globalPeak > 0 ? item.vehicles / globalPeak * 100 : 0,
    }))

    // 将全区各功能区时段充电车主规模参数按「格内该类 POI 数 / 全区格内该类 POI 总数」守恒分配到网格
    // 先用未舍入浮点求和再舍入总计，与 backend/demand.py 一致，避免大城市千级网格逐类舍入累计漂移
    let rawOwnerSum = 0
    const rawOwnerAllocations = POI_CATEGORIES.map(category => {
      const poiCount = bucket.counts[category.id] ?? 0
      const totalCategoryPois = spatialIndex.totalCountsByCategory?.[category.id] ?? 0
      const districtScaleVehicles = districtScaleMap[category.id] ?? 0
      const rawGridVehicles = districtScaleVehicles * shares[category.id]
      rawOwnerSum += rawGridVehicles
      const gridScaleVehicles = Number(rawGridVehicles.toFixed(2))
      return {
        id: category.id,
        label: category.label,
        color: category.color,
        poiCount,
        totalCategoryPois,
        districtScaleVehicles,
        gridScaleVehicles,
      }
    })

    const estimatedOwnerScale = Number(rawOwnerSum.toFixed(2))

    const ownerScaleBreakdown = rawOwnerAllocations.map(item => ({
      ...item,
      sharePercent: estimatedOwnerScale > 0
        ? Number(((item.gridScaleVehicles / estimatedOwnerScale) * 100).toFixed(1))
        : 0,
    }))

    const chargeTypeDemand = computeGridChargeTypeDemand(demandDecomposition, safePeriod)
    detailsByGridId.set(gridId, {
      gridId,
      col: bucket.col ?? null,
      row: bucket.row ?? null,
      poisLoaded: true,
      stationsLoaded: spatialIndex.stationsLoaded,
      estimatedChargingVehicles: total,
      dcDemandVehicles: chargeTypeDemand.dcDemandVehicles,
      acDemandVehicles: chargeTypeDemand.acDemandVehicles,
      dcDemandSharePct: chargeTypeDemand.dcDemandSharePct,
      acDemandSharePct: chargeTypeDemand.acDemandSharePct,
      demandDecomposition,
      demandIndex,
      demandRank: null,
      totalGridCount: spatialIndex.gridIds.length,
      districtMeanIndex: null,
      poiCount: bucket.poiCount,
      counts: { ...bucket.counts },
      dominantZone: summarizeGridFunctionalFeature(bucket.counts, bucket.poiCount),
      estimatedOwnerScale,
      ownerScaleBreakdown,
      categoryBreakdown,
      pois: bucket.pois,
      stations: bucket.stations,
    })
  }

  // 按未舍入的车辆数排名，等量并列；不改变 detailsByGridId 的网格顺序。
  const detailList = Array.from(detailsByGridId.values())
  const districtMeanIndex = detailList.length > 0
    ? Number((detailList.reduce((sum, d) => sum + d.demandIndex, 0) / detailList.length).toFixed(1))
    : null
  detailList.sort((a, b) => b.estimatedChargingVehicles - a.estimatedChargingVehicles)
  let rank = 0
  for (const [i, detail] of detailList.entries()) {
    if (detail.estimatedChargingVehicles !== detailList[i - 1]?.estimatedChargingVehicles) rank = i + 1
    detail.districtMeanIndex = districtMeanIndex
    detail.demandRank = rank
  }

  return {
    dayType: safeDay,
    timePeriod: safePeriod,
    poisLoaded: true,
    stationsLoaded: spatialIndex.stationsLoaded,
    vehicleScaleFactor: resolvedScaleFactor,
    globalPeak,
    districtMeanIndex,
    totalGridCount: spatialIndex.gridIds.length,
    totalPoisInGrids: spatialIndex.totalPoisInGrids,
    totalStationsInGrids: spatialIndex.totalStationsInGrids,
    districtOwnerScale,
    detailsByGridId,
  }
}

export function getGridDemandDetail(snapshot, gridId) {
  if (!snapshot || !gridId) return null
  return snapshot.detailsByGridId.get(gridId) || null
}

const OWNER_LEVELS = ['偏低', '全区均衡', '偏高', '全区高聚集']
const PRESSURE_LEVELS = ['宽松', '全区均衡', '偏紧', '高负荷']

function compareWithDistrict(value, mean, labels) {
  // 全区均值为 0 时保留本格实值，但不能划入最低档。
  if (value == null || !(mean > 0)) {
    return { status: 'missing', value, ratio: null, level: null, label: value == null ? '数据未就绪' : '暂无可比基准' }
  }
  const ratio = value / mean
  let level = 1
  if (ratio >= 1.8) level = 4
  else if (ratio >= 1.2) level = 3
  else if (ratio >= 0.7) level = 2
  return { status: 'ok', value, ratio, level, label: labels[level - 1] }
}

// 车主规模按有效格平均；站均压力先在格内除以站数，再对有站格等权平均。
export function evaluateGridDistrictRelativeMetrics(gridDetail, demandSnapshot) {
  function ownerValue(detail) {
    const value = detail?.estimatedOwnerScale
    if (demandSnapshot?.poisLoaded === false || detail?.poisLoaded === false) return null
    return Number.isFinite(value) && value >= 0 ? value : null
  }

  function countStations(detail) {
    if (demandSnapshot?.stationsLoaded === false || detail?.stationsLoaded === false) return null
    return Array.isArray(detail?.stations) ? detail.stations.length : null
  }

  const owners = ownerValue(gridDetail)
  const stationCount = countStations(gridDetail)
  const details = demandSnapshot?.detailsByGridId
  let districtTotalOwners = 0
  let validGridCount = 0
  let higherOwnerCount = 0
  let pressureSum = 0
  let stationedGridCount = 0
  for (const detail of details instanceof Map ? details.values() : []) {
    const value = ownerValue(detail)
    if (value == null) continue
    districtTotalOwners += value
    validGridCount++
    if (owners != null && value > owners) higherOwnerCount++
    const count = countStations(detail)
    if (count > 0) {
      pressureSum += value / count
      stationedGridCount++
    }
  }

  const districtMeanOwners = validGridCount ? districtTotalOwners / validGridCount : null
  const districtMeanPressure = stationedGridCount ? pressureSum / stationedGridCount : null
  const zeroStation = owners != null && stationCount === 0
  const pressure = owners != null && stationCount > 0 ? owners / stationCount : null
  return {
    owners: {
      ...compareWithDistrict(owners, districtMeanOwners, OWNER_LEVELS),
      districtMeanOwners,
      districtTotalOwners: validGridCount ? districtTotalOwners : null,
      validGridCount,
      sharePct: owners != null && districtTotalOwners > 0 ? owners / districtTotalOwners * 100 : null,
      rank: owners != null && details instanceof Map && details.has(gridDetail.gridId) ? higherOwnerCount + 1 : null,
    },
    pressure: {
      ...compareWithDistrict(pressure, districtMeanPressure, PRESSURE_LEVELS),
      ...(zeroStation ? { status: 'zero_station', label: '0 站空白格' } : {}),
      districtMeanPressure,
      stationedGridCount,
      stationCount,
    },
  }
}

// 解析单站可用枪数：优先 effectiveGuns，其次 gunCount，再其次 dcGuns + acGuns；缺失返回 null（严守 null ≠ 0）
function resolveStationGuns(station) {
  if (!station || typeof station !== 'object') return null
  if (typeof station.effectiveGuns === 'number' && Number.isFinite(station.effectiveGuns) && station.effectiveGuns >= 0) {
    return station.effectiveGuns
  }
  if (typeof station.gunCount === 'number' && Number.isFinite(station.gunCount) && station.gunCount >= 0) {
    return station.gunCount
  }
  const hasDc = typeof station.dcGuns === 'number' && Number.isFinite(station.dcGuns) && station.dcGuns >= 0
  const hasAc = typeof station.acGuns === 'number' && Number.isFinite(station.acGuns) && station.acGuns >= 0
  if (hasDc || hasAc) {
    return (hasDc ? station.dcGuns : 0) + (hasAc ? station.acGuns : 0)
  }
  return null
}

function summarizeGridGuns(detail, demandSnapshot) {
  if (demandSnapshot?.stationsLoaded === false || detail?.stationsLoaded === false) {
    return {
      stationCount: null,
      guns: null,
      dcGuns: null,
      acGuns: null,
      dcPowerKw: null,
      acPowerKw: null,
      installedPowerKw: null,
      dcCapacityVehicles: null,
      acCapacityVehicles: null,
      capacityVehicles: null,
      stationMix: { dcOnly: 0, acOnly: 0, mixed: 0 },
    }
  }
  if (!Array.isArray(detail?.stations)) {
    return {
      stationCount: null,
      guns: null,
      dcGuns: null,
      acGuns: null,
      dcPowerKw: null,
      acPowerKw: null,
      installedPowerKw: null,
      dcCapacityVehicles: null,
      acCapacityVehicles: null,
      capacityVehicles: null,
      stationMix: { dcOnly: 0, acOnly: 0, mixed: 0 },
    }
  }
  const stationCount = detail.stations.length
  if (stationCount === 0) {
    return {
      stationCount: 0,
      guns: 0,
      dcGuns: 0,
      acGuns: 0,
      dcPowerKw: 0,
      acPowerKw: 0,
      installedPowerKw: 0,
      dcCapacityVehicles: 0,
      acCapacityVehicles: 0,
      capacityVehicles: 0,
      stationMix: { dcOnly: 0, acOnly: 0, mixed: 0 },
    }
  }
  let sum = 0
  let dcGunsSum = 0
  let acGunsSum = 0
  let hasAllMix = true
  let dcPowerSum = 0
  let acPowerSum = 0
  let installedPowerSum = 0
  let hasAnyPower = false
  let dcCapSum = 0
  let acCapSum = 0
  let hasAllCapacity = true
  const stationMix = { dcOnly: 0, acOnly: 0, mixed: 0 }

  for (const station of detail.stations) {
    const count = resolveStationGuns(station)
    if (count === null) {
      return {
        stationCount,
        guns: null,
        dcGuns: null,
        acGuns: null,
        dcPowerKw: null,
        acPowerKw: null,
        installedPowerKw: null,
        dcCapacityVehicles: null,
        acCapacityVehicles: null,
        capacityVehicles: null,
        stationMix,
      }
    }
    sum += count

    const dc = station?.dcGuns ?? station?.dc_guns
    const ac = station?.acGuns ?? station?.ac_guns
    const hasDc = typeof dc === 'number' && Number.isFinite(dc) && dc >= 0
    const hasAc = typeof ac === 'number' && Number.isFinite(ac) && ac >= 0
    if (hasDc && hasAc) {
      dcGunsSum += dc
      acGunsSum += ac
      if (dc > 0 && ac > 0) stationMix.mixed += 1
      else if (dc > 0) stationMix.dcOnly += 1
      else if (ac > 0) stationMix.acOnly += 1
    } else {
      hasAllMix = false
    }

    const dcRatedKw = station?.dcGunRatedKw ?? station?.dc_gun_rated_kw
    const acRatedKw = station?.acGunRatedKw ?? station?.ac_gun_rated_kw
    const installedKw = station?.installedPowerKw ?? station?.installed_power_kw
    const limitKw = station?.siteCapacityLimitKw ?? station?.site_capacity_limit_kw
    const simFactor = station?.simultaneousFactor ?? station?.simultaneous_factor
    const openHoursRaw = station?.dailyOpenHours ?? station?.daily_open_hours
    const openRatio = Number.isFinite(openHoursRaw) && openHoursRaw >= 0
      ? Math.min(1, openHoursRaw / 24)
      : 1

    if (typeof installedKw === 'number' && Number.isFinite(installedKw) && installedKw >= 0) {
      installedPowerSum += installedKw
      hasAnyPower = true
    }
    if (hasDc && typeof dcRatedKw === 'number' && Number.isFinite(dcRatedKw) && dcRatedKw >= 0) {
      dcPowerSum += dc * dcRatedKw
    }
    if (hasAc && typeof acRatedKw === 'number' && Number.isFinite(acRatedKw) && acRatedKw >= 0) {
      acPowerSum += ac * acRatedKw
    }

    const validCapInputs = (
      hasDc && hasAc && (dc + ac > 0)
      && typeof installedKw === 'number' && Number.isFinite(installedKw) && installedKw >= 0
      && typeof limitKw === 'number' && Number.isFinite(limitKw) && limitKw >= 0
      && typeof simFactor === 'number' && Number.isFinite(simFactor) && simFactor >= 0 && simFactor <= 1
    )
    if (station?.publicAccess === false || station?.accessPolicy === '暂停开放' || count === 0) {
      // 闭站、非公开站或零枪站点贡献已知零能力
    } else if (validCapInputs) {
      const powerLimitFactor = installedKw === 0 ? 0 : Math.min(1, limitKw / installedKw)
      const dcShare = dc / (dc + ac)
      const acShare = ac / (dc + ac)
      const common = 360 * 0.65 * simFactor * powerLimitFactor * openRatio
      dcCapSum += count * dcShare * (common / estimateDcServiceMinutes(dcRatedKw))
      acCapSum += count * acShare * (common / estimateAcServiceMinutes(acRatedKw))
    } else {
      hasAllCapacity = false
    }
  }

  const roundedGuns = Number(sum.toFixed(1))
  const dcCap = hasAllCapacity ? Number(dcCapSum.toFixed(1)) : null
  const acCap = hasAllCapacity ? Number(acCapSum.toFixed(1)) : null
  return {
    stationCount,
    guns: roundedGuns,
    dcGuns: hasAllMix ? dcGunsSum : null,
    acGuns: hasAllMix ? acGunsSum : null,
    dcPowerKw: hasAllMix && hasAnyPower ? Math.round(dcPowerSum) : null,
    acPowerKw: hasAllMix && hasAnyPower ? Math.round(acPowerSum) : null,
    installedPowerKw: hasAnyPower ? Math.round(installedPowerSum) : null,
    dcCapacityVehicles: dcCap,
    acCapacityVehicles: acCap,
    capacityVehicles: dcCap !== null && acCap !== null ? Number((dcCap + acCap).toFixed(1)) : null,
    stationMix,
  }
}

// 供需缺口与五类 G 色板统一复用 twoStepAccess.js 的 FIVE_G_META 单一真源，杜绝跨页图例与地图配色漂移。
export const DEMAND_GAP_TIERS = [
  { id: 'underserved', label: '高需低供', color: FIVE_G_META.G2.fill },
  { id: 'blind', label: '高需盲区', color: FIVE_G_META.G1.fill },
  { id: 'balanced', label: '高需高供', color: FIVE_G_META.G4.fill },
  { id: 'missing_guns', label: '枪数缺失', color: FIVE_G_META.G0.stroke },
  { id: 'low_demand', label: '低需区', color: FIVE_G_META.G3.fill },
]

export const DEMAND_MAP_METRIC_OPTIONS = [
  { key: 'index', label: '需求热度' },
  { key: 'gap', label: '供需缺口' },
  { key: 'charge_mix', label: '快慢充错配' },
]

const E2SFCA_GCLASS_TIER_MAP = {
  G1: { status: 'blind', tagLabel: 'G1 高需纯盲区', tone: 'orange', fill: FIVE_G_META.G1.fill, fillOpacity: FIVE_G_META.G1.fillOpacity, stroke: FIVE_G_META.G1.stroke },
  G2: { status: 'underserved', tagLabel: 'G2 高需低供', tone: 'amber', fill: FIVE_G_META.G2.fill, fillOpacity: FIVE_G_META.G2.fillOpacity, stroke: FIVE_G_META.G2.stroke },
  G3: { status: 'low_demand', tagLabel: 'G3 低需盲区', tone: 'neutral', fill: FIVE_G_META.G3.fill, fillOpacity: FIVE_G_META.G3.fillOpacity, stroke: FIVE_G_META.G3.stroke },
  G4: { status: 'balanced', tagLabel: 'G4 高需高供', tone: 'green', fill: FIVE_G_META.G4.fill, fillOpacity: FIVE_G_META.G4.fillOpacity, stroke: FIVE_G_META.G4.stroke },
  G5: { status: 'low_demand', tagLabel: 'G5 低需高供', tone: 'neutral', fill: FIVE_G_META.G5.fill, fillOpacity: FIVE_G_META.G5.fillOpacity, stroke: FIVE_G_META.G5.stroke },
  G0: { status: 'missing_guns', tagLabel: 'G0 缺失待核', tone: 'neutral', fill: FIVE_G_META.G0.fill, fillOpacity: FIVE_G_META.G0.fillOpacity, stroke: FIVE_G_META.G0.stroke, strokeStyle: 'dashed' },
}

const LOCAL_STATUS_FILL_MAP = {
  blind: { fill: FIVE_G_META.G1.fill, fillOpacity: FIVE_G_META.G1.fillOpacity, stroke: FIVE_G_META.G1.stroke },
  underserved: { fill: FIVE_G_META.G2.fill, fillOpacity: FIVE_G_META.G2.fillOpacity, stroke: FIVE_G_META.G2.stroke },
  balanced: { fill: FIVE_G_META.G4.fill, fillOpacity: FIVE_G_META.G4.fillOpacity, stroke: FIVE_G_META.G4.stroke },
  missing_guns: { fill: FIVE_G_META.G0.fill, fillOpacity: FIVE_G_META.G0.fillOpacity, stroke: FIVE_G_META.G0.stroke, strokeStyle: 'dashed' },
  low_demand: { fill: FIVE_G_META.G3.fill, fillOpacity: 0.16, stroke: FIVE_G_META.G3.stroke },
}

/**
 * 需求分析 2D 六边形三视角着色与缺口筛选高亮纯函数：
 * - index：沿用相对需求热度渐变；
 * - gap：消费同源五类 G（E2SFCA）或本地 5 类供需缺口色板；
 * - charge_mix：快充短板（蓝紫）/ 慢充短板（青绿）/ 双缺（深红）/ 均衡（淡灰）/ G0（虚线灰）；
 * - activeGapTier 激活时高亮匹配网格，非匹配网格 fillOpacity 压暗至 0.10。
 */
export function resolveDemandHexFillStyle({
  indexFill = { fillColor: '#e2e8f0', fillOpacity: 0.18 },
  balance = null,
  metric = 'index',
  activeGapTier = '',
  darkTheme = false,
  isWhatIfDegraded = false,
} = {}) {
  let fillColor = indexFill.fillColor
  let fillOpacity = indexFill.fillOpacity
  let strokeColor = null
  let strokeStyle = 'solid'

  if (metric === 'gap' && balance) {
    const style = (balance.gClass && E2SFCA_GCLASS_TIER_MAP[balance.gClass])
      || LOCAL_STATUS_FILL_MAP[balance.status]
      || null
    if (style) {
      fillColor = style.fill
      fillOpacity = darkTheme ? Math.min(0.62, style.fillOpacity + 0.08) : style.fillOpacity
      strokeColor = style.stroke
      strokeStyle = style.strokeStyle || 'solid'
    }
  } else if (metric === 'charge_mix' && balance) {
    if (balance.gClass === 'G0' || balance.status === 'missing_guns' || balance.status === 'missing_demand') {
      fillColor = '#cbd5e1'
      fillOpacity = 0.24
      strokeColor = '#64748b'
      strokeStyle = 'dashed'
    } else {
      const gapDc = typeof balance.gapDc === 'number' && Number.isFinite(balance.gapDc) ? balance.gapDc : null
      const gapAc = typeof balance.gapAc === 'number' && Number.isFinite(balance.gapAc) ? balance.gapAc : null
      const tag = String(balance.shortfallTag || balance.structuralGapLabel || '')
      const dcShort = (gapDc !== null && gapDc > 0.1 && (balance.satDc ?? 1) < 0.6)
        || tag.includes('双盲') || tag.includes('双缺') || tag.includes('快充') || balance.structuralGap === 'both' || balance.structuralGap === 'missing_dc' || balance.structuralGap === 'dc_tight'
      const acShort = (gapAc !== null && gapAc > 0.1 && (balance.satAc ?? 1) < 0.6)
        || tag.includes('双盲') || tag.includes('双缺') || tag.includes('慢充') || balance.structuralGap === 'both' || balance.structuralGap === 'missing_ac' || balance.structuralGap === 'ac_tight'

      if (dcShort && acShort) {
        fillColor = '#be123c'
        fillOpacity = 0.46
        strokeColor = '#881337'
      } else if (dcShort) {
        fillColor = '#4f46e5'
        fillOpacity = 0.42
        strokeColor = '#3730a3'
      } else if (acShort) {
        fillColor = '#0d9488'
        fillOpacity = 0.42
        strokeColor = '#115e59'
      } else {
        fillColor = darkTheme ? '#334155' : '#cbd5e1'
        fillOpacity = 0.14
        strokeColor = '#94a3b8'
      }
    }
  }

  let isDimmed = false
  let isHighlighted = false
  if (activeGapTier) {
    const matched = Boolean(
      balance && (balance.status === activeGapTier || balance.gClass === activeGapTier),
    )
    if (matched) {
      isHighlighted = true
      fillOpacity = Math.max(fillOpacity, 0.46)
    } else {
      isDimmed = true
      fillOpacity = 0.1
    }
  }

  let strokeDasharray = null
  let strokeWeight = null
  if (isWhatIfDegraded) {
    // What-If 推演下「由达标转红（G4/G5 → G1/G2）」网格显性叠加红虚线告警描边
    strokeColor = '#dc2626'
    strokeStyle = 'dashed'
    strokeDasharray = [6, 4]
    strokeWeight = 2.2
  }

  return {
    fillColor,
    fillOpacity,
    strokeColor,
    strokeStyle,
    strokeDasharray,
    strokeWeight,
    isDimmed,
    isHighlighted,
    isWhatIfDegraded: Boolean(isWhatIfDegraded),
  }
}

// 一次性汇总全区需求与本地能力基准，供单格评估与全区供需分类统计共用（避免 O(N²) 重复扫描）
function computeDemandServiceDistrictStats(demandSnapshot) {
  const details = demandSnapshot?.detailsByGridId
  let maxDemand = 0
  let maxGuns = 0
  let maxCapacity = 0
  let demandSum = 0
  let demandCount = 0
  const supplyByGridId = new Map()
  for (const [gridId, item] of details instanceof Map ? details.entries() : []) {
    const dVal = item?.estimatedChargingVehicles
    if (typeof dVal === 'number' && Number.isFinite(dVal) && dVal >= 0) {
      if (dVal > maxDemand) maxDemand = dVal
      demandSum += dVal
      demandCount += 1
    }
    const itemSupply = summarizeGridGuns(item, demandSnapshot)
    supplyByGridId.set(gridId, itemSupply)
    if (itemSupply.guns != null && itemSupply.guns > maxGuns) {
      maxGuns = itemSupply.guns
    }
    if (itemSupply.capacityVehicles != null && itemSupply.capacityVehicles > maxCapacity) {
      maxCapacity = itemSupply.capacityVehicles
    }
  }
  return {
    maxDemand,
    maxGuns,
    maxCapacity,
    meanDemand: demandCount > 0 ? demandSum / demandCount : null,
    supplyByGridId,
  }
}

// 供需双向对照天平模型（方案 B + 快慢充能力增强 + B1 总盘优先与同标尺）：
// - 存在站点功率与配变参数时，同单位同标尺对比「需求(辆/6h) vs 格内有效服务能力(辆/6h)」，并拆示快充 DC / 慢充 AC；
// - 判定遵循总盘优先（负荷率 >= 85% 判高需低供），总量充足但缺单类枪归入高需高供并输出结构副标（structuralGap）；
// - 缺功率参数时退回每枪负担，严守 null ≠ 0，并对枪数保留 1 位小数消除浮点尾巴。
export const DEFAULT_UNDERSERVED_LOAD_RATIO = 0.85

export function evaluateGridDemandServiceBalance(gridDetail, demandSnapshot, options = {}) {
  const loadPerGunLimit = Number.isFinite(options.loadPerGunLimit) && options.loadPerGunLimit > 0
    ? options.loadPerGunLimit
    : 5
  const underservedLoadRatio = Number.isFinite(options.underservedLoadRatio) && options.underservedLoadRatio > 0
    ? options.underservedLoadRatio
    : DEFAULT_UNDERSERVED_LOAD_RATIO
  const rawDemand = gridDetail?.estimatedChargingVehicles
  const demandVehicles = (
    demandSnapshot?.poisLoaded !== false
    && gridDetail?.poisLoaded !== false
    && typeof rawDemand === 'number'
    && Number.isFinite(rawDemand)
    && rawDemand >= 0
  )
    ? rawDemand
    : null
  const districtStats = options._districtStats || computeDemandServiceDistrictStats(demandSnapshot)
  const gridSupply = (gridDetail?.gridId && districtStats.supplyByGridId.get(gridDetail.gridId))
    || summarizeGridGuns(gridDetail, demandSnapshot)
  const {
    stationCount,
    guns,
    dcGuns,
    acGuns,
    dcPowerKw,
    acPowerKw,
    installedPowerKw,
    dcCapacityVehicles,
    acCapacityVehicles,
    capacityVehicles,
    stationMix,
  } = gridSupply

  const maxDemand = Math.max(districtStats.maxDemand, demandVehicles ?? 0)
  const maxGuns = Math.max(districtStats.maxGuns, guns ?? 0)
  const maxCapacity = Math.max(districtStats.maxCapacity, capacityVehicles ?? 0)
  const meanDemand = districtStats.meanDemand
  const useCapacityBar = capacityVehicles !== null && maxCapacity > 0
  // 同单位（辆/6h）下采用单格共同标尺，确保「供给 > 需求」时右条严格长于左条，彻底消除双标尺视觉倒挂
  const sameUnitScaleMax = useCapacityBar
    ? Math.max(demandVehicles ?? 0, capacityVehicles ?? 0, meanDemand ?? 0)
    : 0
  const demandPct = useCapacityBar
    ? (demandVehicles != null && sameUnitScaleMax > 0
        ? Math.min(100, Math.round((demandVehicles / sameUnitScaleMax) * 100))
        : (demandVehicles === 0 ? 0 : null))
    : (demandVehicles != null && maxDemand > 0
        ? Math.min(100, Math.round((demandVehicles / maxDemand) * 100))
        : (demandVehicles === 0 ? 0 : null))
  const supplyPct = guns === null
    ? null
    : (useCapacityBar
        ? (sameUnitScaleMax > 0 ? Math.min(100, Math.round((capacityVehicles / sameUnitScaleMax) * 100)) : 0)
        : (maxGuns > 0 ? Math.min(100, Math.round((guns / maxGuns) * 100)) : 0))
  // 将右侧供给条按快充 DC / 慢充 AC 占比拆分为相邻色块，严格满足 dcSupplyPct + acSupplyPct === supplyPct
  let dcSupplyPct = null
  let acSupplyPct = null
  if (supplyPct !== null) {
    const dcBarVal = useCapacityBar ? dcCapacityVehicles : dcGuns
    const acBarVal = useCapacityBar ? acCapacityVehicles : acGuns
    if (dcBarVal != null && acBarVal != null) {
      const sumBarVal = dcBarVal + acBarVal
      if (sumBarVal <= 0 || supplyPct === 0) {
        dcSupplyPct = 0
        acSupplyPct = 0
      } else if (dcBarVal > 0 && acBarVal > 0 && supplyPct >= 4) {
        dcSupplyPct = Math.max(2, Math.min(supplyPct - 2, Math.round(supplyPct * (dcBarVal / sumBarVal))))
        acSupplyPct = supplyPct - dcSupplyPct
      } else if (dcBarVal > 0) {
        dcSupplyPct = supplyPct
        acSupplyPct = 0
      } else {
        dcSupplyPct = 0
        acSupplyPct = supplyPct
      }
    }
  }
  const loadPerGun = demandVehicles != null && guns != null && guns > 0
    ? demandVehicles / guns
    : null
  const totalLoadRatio = demandVehicles != null && capacityVehicles != null && capacityVehicles > 0
    ? demandVehicles / capacityVehicles
    : null
  const capacityLoadPct = totalLoadRatio != null
    ? Math.round(totalLoadRatio * 100)
    : null

  const rawDcDemand = gridDetail?.dcDemandVehicles
  const rawAcDemand = gridDetail?.acDemandVehicles
  const dcDemandVehicles = demandVehicles != null
    ? (typeof rawDcDemand === 'number' && Number.isFinite(rawDcDemand) ? Number(rawDcDemand.toFixed(1)) : Number((demandVehicles * 0.6).toFixed(1)))
    : null
  const acDemandVehicles = demandVehicles != null
    ? (typeof rawAcDemand === 'number' && Number.isFinite(rawAcDemand) ? Number(rawAcDemand.toFixed(1)) : Number((demandVehicles * 0.4).toFixed(1)))
    : null

  function buildChannelRow(dVal, capVal, gunVal, powerVal) {
    let channelStatus = 'missing'
    let channelLabel = '待核'
    if (dVal == null || gunVal === null) {
      channelStatus = 'missing'
      channelLabel = '待核'
    } else if (gunVal === 0 || capVal === 0) {
      channelStatus = dVal > 0 ? 'blind' : 'idle'
      channelLabel = dVal > 0 ? '无对应枪' : '无需求'
    } else if (capVal != null) {
      const ratio = dVal / capVal
      if (ratio > 1) {
        channelStatus = 'shortage'
        channelLabel = `超载 ${Math.round(ratio * 100)}%`
      } else if (ratio >= 0.75) {
        channelStatus = 'tight'
        channelLabel = `偏紧 ${Math.round(ratio * 100)}%`
      } else {
        channelStatus = 'ok'
        channelLabel = `充裕 ${Math.round(ratio * 100)}%`
      }
    } else {
      channelStatus = 'guns_only'
      channelLabel = `${gunVal} 枪`
    }
    return {
      demandVehicles: dVal,
      capacityVehicles: capVal,
      guns: gunVal,
      powerKw: powerVal,
      status: channelStatus,
      label: channelLabel,
    }
  }

  const dc = buildChannelRow(dcDemandVehicles, dcCapacityVehicles, dcGuns, dcPowerKw)
  const ac = buildChannelRow(acDemandVehicles, acCapacityVehicles, acGuns, acPowerKw)

  let structuralGap = 'none'
  let structuralGapLabel = ''
  if (capacityVehicles !== null && stationCount > 0 && guns > 0) {
    const dcShort = dc.status === 'blind' || dc.status === 'shortage'
    const acShort = ac.status === 'blind' || ac.status === 'shortage'
    if (dcShort && acShort) {
      structuralGap = 'both'
      structuralGapLabel = '快慢均紧'
    } else if (dcShort) {
      structuralGap = dc.status === 'blind' ? 'missing_dc' : 'dc_tight'
      structuralGapLabel = dc.status === 'blind' ? '缺快充' : '快充偏紧'
    } else if (acShort) {
      structuralGap = ac.status === 'blind' ? 'missing_ac' : 'ac_tight'
      structuralGapLabel = ac.status === 'blind' ? '缺慢充' : '慢充偏紧'
    }
  }

  const highDemandThreshold = meanDemand != null ? meanDemand : 5
  const isTotalUnderserved = capacityVehicles !== null
    ? (capacityVehicles <= 0 || (totalLoadRatio !== null && totalLoadRatio >= underservedLoadRatio))
    : (loadPerGun != null && loadPerGun >= loadPerGunLimit)
  let status = 'missing_demand'
  let tagLabel = '数据未就绪'
  let tone = 'neutral'
  let verdict = '正在等待需求与站点数据就绪'
  let suggestSiting = false

  if (demandVehicles == null) {
    status = 'missing_demand'
  } else if (stationCount === null || guns === null) {
    status = stationCount === null ? 'missing_stations' : 'missing_guns'
    tagLabel = stationCount === null ? '站点未就绪' : '枪数缺失'
    tone = 'amber'
    verdict = stationCount === null
      ? '格内站点数据尚未就绪'
      : '格内站点枪数缺失（null ≠ 0），暂不核算本地能力'
  } else if (demandVehicles < highDemandThreshold) {
    status = 'low_demand'
    tagLabel = '低需区'
    tone = 'neutral'
    structuralGap = 'none'
    structuralGapLabel = ''
    verdict = stationCount === 0
      ? '当前时段需求低于全区均值，暂不优先补站'
      : (capacityVehicles != null
          ? `格内有效能力 ${capacityVehicles.toFixed(1)} 辆/6h，当前需求低于全区均值`
          : `当前需求低于全区均值，每枪约 ${loadPerGun != null ? loadPerGun.toFixed(1) : '—'} 辆`)
  } else if (stationCount === 0 || guns === 0) {
    status = 'blind'
    tagLabel = '高需盲区'
    tone = 'orange'
    structuralGap = 'none'
    structuralGapLabel = ''
    verdict = '高于全区均值且格内 0 可用枪，建议优先选址补盲'
    suggestSiting = true
  } else if (isTotalUnderserved) {
    status = 'underserved'
    tagLabel = '高需低供'
    tone = 'red'
    if (capacityVehicles !== null) {
      const loadText = capacityLoadPct != null ? `负荷 ${capacityLoadPct}%` : '能力不足'
      const gapNote = structuralGapLabel ? `（${structuralGapLabel}）` : ''
      verdict = `格内总能力偏紧（需求 ${demandVehicles.toFixed(1)} vs 能力 ${capacityVehicles.toFixed(1)} 辆/6h，${loadText}）${gapNote}`
    } else {
      verdict = `每枪扛 ${loadPerGun.toFixed(1)} 辆，格内服务能力偏紧`
    }
    suggestSiting = true
  } else {
    status = 'balanced'
    tagLabel = '高需高供'
    tone = 'green'
    if (capacityVehicles != null) {
      if (structuralGap === 'missing_ac') {
        verdict = `格内总能力 ${capacityVehicles.toFixed(1)} 辆/6h（负荷 ${capacityLoadPct ?? 0}%）充足，但缺少交流慢充枪（慢充需求 ${ac.demandVehicles} 辆/6h）`
      } else if (structuralGap === 'ac_tight') {
        verdict = `格内总能力 ${capacityVehicles.toFixed(1)} 辆/6h（负荷 ${capacityLoadPct ?? 0}%）充足，交流慢充偏紧（需 ${ac.demandVehicles} vs 能 ${ac.capacityVehicles}）`
      } else if (structuralGap === 'missing_dc') {
        verdict = `格内总能力 ${capacityVehicles.toFixed(1)} 辆/6h（负荷 ${capacityLoadPct ?? 0}%）充足，但缺少直流快充枪（快充需求 ${dc.demandVehicles} 辆/6h）`
      } else if (structuralGap === 'dc_tight') {
        verdict = `格内总能力 ${capacityVehicles.toFixed(1)} 辆/6h（负荷 ${capacityLoadPct ?? 0}%）充足，直流快充偏紧（需 ${dc.demandVehicles} vs 能 ${dc.capacityVehicles}）`
      } else {
        verdict = `格内快慢充总能力 ${capacityVehicles.toFixed(1)} 辆/6h（负荷 ${capacityLoadPct ?? 0}%），本地承接充足`
      }
    } else {
      verdict = `每枪扛 ${loadPerGun != null ? loadPerGun.toFixed(1) : '—'} 辆，当前格内能力充足`
    }
  }

  return {
    scope: 'local_grid_snapshot',
    scopeLabel: '单格本地能力快照（同单位同标尺，含功率与配变折算；跨格 10 分钟 E2SFCA 见新增选址）',
    demandVehicles,
    hourlyMeanVehicles: demandVehicles != null ? Number((demandVehicles / 6).toFixed(2)) : null,
    meanDemand,
    maxDemand: maxDemand > 0 ? maxDemand : null,
    demandPct,
    stationCount,
    stationMix,
    guns,
    dcGuns,
    acGuns,
    installedPowerKw,
    capacityVehicles,
    dcCapacityVehicles,
    acCapacityVehicles,
    totalLoadRatio,
    capacityLoadPct,
    useCapacityBar,
    structuralGap,
    structuralGapLabel,
    dc,
    ac,
    maxGuns: maxGuns > 0 ? maxGuns : null,
    supplyPct,
    dcSupplyPct,
    acSupplyPct,
    loadPerGun,
    status,
    tagLabel,
    tone,
    verdict,
    suggestSiting,
  }
}

function finiteNumberOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// 全区供需分类汇总（单一数据源入口，供左岛圆环、2D 卷帘图例与右抽屉共用）：
// 将双通道 E2SFCA 单格结果合流进单格供需对象，保证地图、图例、榜单、右抽屉同读一个结果。
function mergeTwoStepAccessIntoBalance(localBalance, acc, scopeLabel, meta = {}) {
  const isAllPeriodLocked = Boolean(meta.isAllPeriodLocked)
  const gClass = acc.gClass || 'G0'
  const mapped = E2SFCA_GCLASS_TIER_MAP[gClass] || E2SFCA_GCLASS_TIER_MAP.G0
  const satPct = typeof acc.satisfaction === 'number' && Number.isFinite(acc.satisfaction)
    ? Math.round(acc.satisfaction * 100)
    : null
  const gapTotal = typeof acc.gapVehicles === 'number' && Number.isFinite(acc.gapVehicles)
    ? Number(acc.gapVehicles.toFixed(1))
    : null
  const gapDc = typeof acc.gapDc === 'number' && Number.isFinite(acc.gapDc)
    ? Number(acc.gapDc.toFixed(1))
    : null
  const gapAc = typeof acc.gapAc === 'number' && Number.isFinite(acc.gapAc)
    ? Number(acc.gapAc.toFixed(1))
    : null
  const reachableCount = Number.isFinite(acc.reachableStationCount) ? acc.reachableStationCount : 0
  const shortfallTag = acc.shortfallTag || ''
  const localStations = localBalance.stationCount

  // 全时段综合锁定态下，需求量必须来自路径 B 聚合真源，严禁用单时段 localBalance 冒充。
  const effectiveDemand = isAllPeriodLocked
    ? finiteNumberOrNull(acc.demandVehicles)
    : localBalance.demandVehicles
  const effectiveHourlyMean = isAllPeriodLocked
    ? (effectiveDemand != null ? Number((effectiveDemand / 6).toFixed(2)) : null)
    : localBalance.hourlyMeanVehicles
  const effectiveDc = isAllPeriodLocked
    ? { ...localBalance.dc, demandVehicles: finiteNumberOrNull(acc.dcDemandVehicles) }
    : localBalance.dc
  const effectiveAc = isAllPeriodLocked
    ? { ...localBalance.ac, demandVehicles: finiteNumberOrNull(acc.acDemandVehicles) }
    : localBalance.ac

  let verdict = localBalance.verdict
  if (gClass === 'G0') {
    verdict = '需求或周边关键供给字段缺失（null ≠ 0），补齐数据后再诊断'
  } else if (gClass === 'G1') {
    if (reachableCount > 0 && shortfallTag) {
      verdict = `G1 高需纯盲区（${shortfallTag}）：10 分钟路网可达 ${reachableCount} 座在服站，但该通道缺口 ${shortfallTag === '缺慢充' ? (gapAc ?? gapTotal ?? '—') : (gapDc ?? gapTotal ?? '—')} 辆/6h`
    } else {
      verdict = `G1 高需纯盲区（${shortfallTag || '快慢双盲'}）：10 分钟路网 0 座可达在服站，缺口 ${gapTotal ?? '—'} 辆/6h`
    }
  } else if (gClass === 'G2') {
    const channelHint = shortfallTag ? `（${shortfallTag}）` : ''
    const neighborHint = localStations === 0 && reachableCount > 0
      ? `格内 0 站，10 分钟可达 ${reachableCount} 座邻站，`
      : `10 分钟可达 ${reachableCount} 座站，`
    verdict = `G2 高需低供${channelHint}：${neighborHint}保障率 ${satPct ?? '—'}%，真实缺口 ${gapTotal ?? '—'} 辆/6h`
  } else if (gClass === 'G4') {
    const neighborHint = localStations === 0 && reachableCount > 0
      ? `格内 0 站，但 10 分钟路网可达 ${reachableCount} 座邻站，`
      : `10 分钟可达 ${reachableCount} 座站，`
    const lowHint = acc.lowDemandGapHint ? `（${acc.lowDemandGapHint}）` : ''
    verdict = `${acc.gSubLabel || 'G4 高需高供'}：${neighborHint}保障率 ${satPct ?? '—'}%${lowHint}`
  } else if (gClass === 'G3') {
    verdict = `G3 低需纯盲区：10 分钟路网 0 座可达在服站，当前需求 ${effectiveDemand?.toFixed(1) ?? '—'} 辆/6h`
  } else {
    const neighborHint = localStations === 0 && reachableCount > 0
      ? `格内 0 站，10 分钟可达 ${reachableCount} 座邻站，`
      : ''
    verdict = `${acc.gSubLabel || 'G5 低需高供'}：${neighborHint}保障率 ${satPct ?? '—'}%，严控重复建设`
  }

  return {
    ...localBalance,
    demandVehicles: effectiveDemand,
    hourlyMeanVehicles: effectiveHourlyMean,
    dc: effectiveDc,
    ac: effectiveAc,
    scope: 'e2sfca_10min',
    scopeLabel: scopeLabel || '10 分钟双通道 E2SFCA',
    fallbackReason: null,
    isAllPeriodLocked,
    allPeriodPending: false,
    baselineMode: isAllPeriodLocked ? 'all_period_per_scenario' : 'single_scenario',
    allPeriodMeta: isAllPeriodLocked ? (meta.allPeriodMeta || null) : null,
    worstScenario: isAllPeriodLocked ? (acc.worstScenario || null) : null,
    worstSatisfaction: isAllPeriodLocked ? finiteNumberOrNull(acc.worstSatisfaction) : null,
    gapScenarioCount: isAllPeriodLocked && Number.isFinite(acc.gapScenarioCount) ? acc.gapScenarioCount : null,
    blindScenarioCount: isAllPeriodLocked && Number.isFinite(acc.blindScenarioCount) ? acc.blindScenarioCount : null,
    status: mapped.status,
    tagLabel: mapped.tagLabel,
    tone: mapped.tone,
    verdict,
    suggestSiting: gClass === 'G1' || gClass === 'G2',
    gClass,
    gClassDc: acc.gClassDc || 'G0',
    gClassAc: acc.gClassAc || 'G0',
    gSubClass: acc.gSubClass || gClass,
    gSubLabel: acc.gSubLabel || mapped.tagLabel,
    shortfallTag,
    lowDemandGapHint: acc.lowDemandGapHint || '',
    recommendedStationType: acc.recommendedStationType || 'none',
    satisfaction: acc.satisfaction ?? null,
    satDc: acc.satDc ?? null,
    satAc: acc.satAc ?? null,
    servedVehicles: acc.servedVehicles ?? null,
    gapVehicles: gapTotal,
    gapDc,
    gapAc,
    hasReachableStation: Boolean(acc.hasReachableStation),
    hasReachableDc: Boolean(acc.hasReachableDc),
    hasReachableAc: Boolean(acc.hasReachableAc),
    reachableStationCount: reachableCount,
    reachableStations: Array.isArray(acc.reachableStations) ? acc.reachableStations : [],
    minTravelMinutes: acc.minTravelMinutes ?? null,
  }
}

// 全区供需分类汇总（单一数据源入口，供左岛圆环、急需补强榜、2D 缺口着色/卷帘与右抽屉共用）：
// - 传入 twoStepAccessResult 且 scope === 'e2sfca_10min' 时，消费双通道 E2SFCA（G1–G5 + G0）；
// - 边长不一致或路网矩阵未就绪时，诚实降级为「格内供需快照」并显式标注 fallbackReason。
export function summarizeDemandServiceGaps(demandSnapshot, options = {}) {
  const poisLoaded = Boolean(demandSnapshot?.poisLoaded)
  const stationsLoaded = Boolean(demandSnapshot?.stationsLoaded)
  const details = demandSnapshot?.detailsByGridId
  const twoStepResult = options.twoStepAccessResult || null
  const useNetworkE2sfca = Boolean(
    twoStepResult?.scope === 'e2sfca_10min'
    && twoStepResult.twoStepAccess?.gridById instanceof Map
    && twoStepResult.twoStepAccess.gridById.size > 0,
  )
  const isAllPeriodLocked = Boolean(
    twoStepResult?.isAllPeriodLocked
    || twoStepResult?.twoStepAccess?.baselineMode === 'all_period_per_scenario',
  )
  const allPeriodMeta = twoStepResult?.twoStepAccess?.allPeriodMeta || null
  const allPeriodPending = Boolean(isAllPeriodLocked && !useNetworkE2sfca)
  const resolvedScope = useNetworkE2sfca ? 'e2sfca_10min' : 'local_grid_snapshot'
  const resolvedScopeLabel = useNetworkE2sfca
    ? (twoStepResult.scopeLabel || '10 分钟双通道 E2SFCA')
    : (twoStepResult?.scopeLabel || '格内供需快照')
  const fallbackReason = useNetworkE2sfca ? null : (twoStepResult?.fallbackReason || null)

  const emptyCounts = Object.fromEntries(DEMAND_GAP_TIERS.map(tier => [tier.id, 0]))
  const emptyTiers = DEMAND_GAP_TIERS.map(tier => ({
    ...tier,
    count: 0,
    sharePct: 0,
    gridIds: [],
    firstGridId: '',
  }))

  if (!poisLoaded || !stationsLoaded || !(details instanceof Map)) {
    return {
      ready: false,
      scope: resolvedScope,
      scopeLabel: resolvedScopeLabel,
      fallbackReason,
      isAllPeriodLocked,
      allPeriodPending,
      allPeriodMeta,
      poisLoaded,
      stationsLoaded,
      totalGridCount: details instanceof Map ? details.size : 0,
      meanDemand: null,
      highDemandThreshold: null,
      maxDemand: null,
      maxGuns: null,
      maxCapacity: null,
      gClassCounts: null,
      counts: emptyCounts,
      tiers: emptyTiers,
      byGridId: new Map(),
    }
  }

  const districtStats = computeDemandServiceDistrictStats(demandSnapshot)
  const byGridId = new Map()
  const buckets = Object.fromEntries(DEMAND_GAP_TIERS.map(tier => [tier.id, []]))
  const accessGridById = useNetworkE2sfca ? twoStepResult.twoStepAccess.gridById : null

  for (const [gridId, detail] of details.entries()) {
    const localBalance = evaluateGridDemandServiceBalance(detail, demandSnapshot, {
      ...options,
      _districtStats: districtStats,
    })
    const acc = accessGridById ? accessGridById.get(gridId) : null
    const balance = acc
      ? mergeTwoStepAccessIntoBalance(localBalance, acc, resolvedScopeLabel, { isAllPeriodLocked, allPeriodMeta })
      : {
          ...localBalance,
          scope: 'local_grid_snapshot',
          scopeLabel: resolvedScopeLabel,
          fallbackReason,
          isAllPeriodLocked,
          allPeriodPending,
          allPeriodMeta,
          gClass: null,
          shortfallTag: localBalance.structuralGapLabel || '',
          recommendedStationType: null,
          satisfaction: null,
          satDc: null,
          satAc: null,
          gapVehicles: localBalance.demandVehicles != null && localBalance.capacityVehicles != null
            ? Number(Math.max(0, localBalance.demandVehicles - localBalance.capacityVehicles).toFixed(1))
            : (localBalance.status === 'blind' ? localBalance.demandVehicles : null),
          gapDc: localBalance.dc?.demandVehicles != null && localBalance.dc?.capacityVehicles != null
            ? Number(Math.max(0, localBalance.dc.demandVehicles - localBalance.dc.capacityVehicles).toFixed(1))
            : null,
          gapAc: localBalance.ac?.demandVehicles != null && localBalance.ac?.capacityVehicles != null
            ? Number(Math.max(0, localBalance.ac.demandVehicles - localBalance.ac.capacityVehicles).toFixed(1))
            : null,
          reachableStationCount: null,
          reachableStations: [],
        }

    byGridId.set(gridId, balance)
    if (Object.hasOwn(buckets, balance.status)) {
      const sortMetric = typeof balance.gapVehicles === 'number' && Number.isFinite(balance.gapVehicles)
        ? balance.gapVehicles
        : (typeof balance.demandVehicles === 'number' ? balance.demandVehicles : -1)
      buckets[balance.status].push({
        gridId,
        sortMetric,
        demandVehicles: typeof balance.demandVehicles === 'number' ? balance.demandVehicles : -1,
      })
    }
  }

  const totalGridCount = details.size
  const counts = {}
  const tiers = DEMAND_GAP_TIERS.map(tier => {
    const items = buckets[tier.id]
    items.sort((a, b) => (
      (b.sortMetric - a.sortMetric)
      || (b.demandVehicles - a.demandVehicles)
      || a.gridId.localeCompare(b.gridId)
    ))
    const gridIds = items.map(item => item.gridId)
    const count = gridIds.length
    counts[tier.id] = count
    return {
      ...tier,
      count,
      sharePct: totalGridCount > 0 ? Number(((count / totalGridCount) * 100).toFixed(1)) : 0,
      gridIds,
      firstGridId: gridIds[0] || '',
    }
  })

  return {
    ready: true,
    scope: resolvedScope,
    scopeLabel: resolvedScopeLabel,
    fallbackReason,
    isAllPeriodLocked,
    allPeriodPending,
    allPeriodMeta,
    poisLoaded: true,
    stationsLoaded: true,
    totalGridCount,
    meanDemand: districtStats.meanDemand,
    highDemandThreshold: useNetworkE2sfca ? (twoStepResult.twoStepAccess.highDemandThreshold ?? null) : null,
    maxDemand: districtStats.maxDemand > 0 ? districtStats.maxDemand : null,
    maxGuns: districtStats.maxGuns > 0 ? districtStats.maxGuns : null,
    maxCapacity: districtStats.maxCapacity > 0 ? districtStats.maxCapacity : null,
    gClassCounts: useNetworkE2sfca ? { ...twoStepResult.twoStepAccess.gClassCounts } : null,
    counts,
    tiers,
    byGridId,
  }
}

// 从六边形 GeoJSON 中提取以 gridId 为键的摘要映射，供搜索联想与高需求定位共用
function extractGridSummaryMap(hexGridWgs84) {
  const features = Array.isArray(hexGridWgs84?.features) ? hexGridWgs84.features : []
  const gridSummaryById = new Map()
  for (const feature of features) {
    const props = feature?.properties || {}
    const gridId = typeof props.gridId === 'string' ? props.gridId.trim() : ''
    if (!gridId) continue
    gridSummaryById.set(gridId, {
      gridId,
      sideLengthM: typeof props.sideLengthM === 'number' ? props.sideLengthM : null,
      areaKm2: typeof props.areaKm2 === 'number' ? props.areaKm2 : null,
      centerLng: typeof props.centerLng === 'number' ? props.centerLng : null,
      centerLat: typeof props.centerLat === 'number' ? props.centerLat : null,
    })
  }
  return gridSummaryById
}

// 【核心函数 3：生成高需求网格 Top N 排行】
// 执行顺序：① 校验 POI 已加载 → ② 关联网格几何摘要 → ③ 按需求指数降序排序 → ④ 截断返回前 limit 条
export function buildTopDemandGrids(hexGridWgs84, demandSnapshot, { limit = 10 } = {}) {
  // 未加载 POI 时返回空数组，不编造假排名
  if (!demandSnapshot?.poisLoaded || !(demandSnapshot.detailsByGridId instanceof Map)) {
    return []
  }

  // gridSummaryById：按 gridId 索引的几何摘要表（包含中心经纬度，供地图 flyTo 使用）
  const gridSummaryById = extractGridSummaryMap(hexGridWgs84)
  const ranked = []

  for (const [gridId, detail] of demandSnapshot.detailsByGridId.entries()) {
    const gridSummary = gridSummaryById.get(gridId)
    if (!gridSummary || typeof detail?.demandIndex !== 'number') continue
    ranked.push({
      gridId,
      demandIndex: detail.demandIndex,
      estimatedOwnerScale: typeof detail.estimatedOwnerScale === 'number' ? detail.estimatedOwnerScale : null,
      stationCount: Array.isArray(detail.stations) ? detail.stations.length : null,
      poiCount: typeof detail.poiCount === 'number' ? detail.poiCount : null,
      dominantLabel: detail.dominantZone?.label || '待判定',
      dominantColor: detail.dominantZone?.color || '#64748b',
      gridSummary,
    })
  }

  // 排序优先级：1. 需求指数高优先 → 2. 同分时估算车主多优先 → 3. 仍相同时按 gridId 字典序稳定排列
  ranked.sort((a, b) => (
    b.demandIndex - a.demandIndex
    || (b.estimatedOwnerScale ?? -1) - (a.estimatedOwnerScale ?? -1)
    || a.gridId.localeCompare(b.gridId)
  ))

  return ranked.slice(0, Math.max(0, limit))
}

/**
 * 急需补强网格 Top N 排行（与供需地图、图例、右侧诊断卡同读同一份 gapSummary）：
 * - 严格剔除 G0 / 缺失待核（missing_guns / missing_demand / missing_stations）；
 * - 按 G1 纯盲区（blind） → G2 高需低供（underserved）分层，组内按缺口辆/6h（gapVehicles）降序，稳定按 gridId 破平。
 */
export function buildPriorityDemandGrids(hexGridWgs84, demandSnapshot, gapSummary, { limit = 10 } = {}) {
  if (!gapSummary?.ready || !(gapSummary.byGridId instanceof Map) || !demandSnapshot?.poisLoaded) {
    return []
  }
  const gridSummaryById = extractGridSummaryMap(hexGridWgs84)
  const ranked = []

  for (const [gridId, balance] of gapSummary.byGridId.entries()) {
    if (!balance || balance.gClass === 'G0' || balance.status === 'missing_guns' || balance.status === 'missing_demand' || balance.status === 'missing_stations') {
      continue
    }
    const isBlind = balance.gClass === 'G1' || balance.status === 'blind'
    const isUnderserved = balance.gClass === 'G2' || balance.status === 'underserved'
    if (!isBlind && !isUnderserved) continue

    const detail = demandSnapshot.detailsByGridId?.get(gridId) || null
    const gridSummary = gridSummaryById.get(gridId) || { gridId }
    const gapVehicles = typeof balance.gapVehicles === 'number' && Number.isFinite(balance.gapVehicles)
      ? balance.gapVehicles
      : (typeof balance.demandVehicles === 'number' && Number.isFinite(balance.demandVehicles) ? balance.demandVehicles : null)
    if (gapVehicles === null) continue

    ranked.push({
      gridId,
      priorityTier: isBlind ? 2 : 1,
      gClass: balance.gClass || null,
      status: balance.status,
      tagLabel: balance.tagLabel,
      tone: balance.tone,
      shortfallTag: balance.shortfallTag || '',
      recommendedStationType: balance.recommendedStationType || null,
      demandVehicles: balance.demandVehicles,
      gapVehicles,
      gapDc: balance.gapDc ?? null,
      gapAc: balance.gapAc ?? null,
      satisfaction: balance.satisfaction ?? null,
      stationCount: balance.stationCount,
      reachableStationCount: balance.reachableStationCount ?? null,
      dominantLabel: detail?.dominantZone?.label || '待判定',
      gridSummary,
    })
  }

  ranked.sort((a, b) => (
    (b.priorityTier - a.priorityTier)
    || (b.gapVehicles - a.gapVehicles)
    || ((b.demandVehicles ?? -1) - (a.demandVehicles ?? -1))
    || a.gridId.localeCompare(b.gridId)
  ))

  return ranked.slice(0, Math.max(0, limit))
}

// 【核心函数 4：生成搜索联想前 5 条】支持搜网格编号、充电站名称与 POI 地点名称/地址
// 执行顺序：① 提取网格摘要与标准化关键字 → ② 空关键字直接推前 5 个高需求网格 → ③ 非空关键字同时匹配网格与点位并打分 → ④ 综合排序取前 limit 条
export function buildSearchSuggestions(
  query,
  { hexGridWgs84, spatialIndex = null, demandSnapshot = null, limit = 5 } = {},
) {
  const gridSummaryById = extractGridSummaryMap(hexGridWgs84)

  // keyword：去掉首尾空格并转小写，实现大小写不敏感匹配
  const keyword = typeof query === 'string' ? query.trim().toLowerCase() : ''

  // 内部辅助函数：把单个网格摘要包装成搜索下拉条目（含实时需求指数、站数、POI 数副标题）
  const toGridSuggestion = (gridSummary, score = 0) => {
    const detail = getGridDemandDetail(demandSnapshot, gridSummary.gridId)
    const parts = []
    if (typeof detail?.demandIndex === 'number') {
      parts.push(`相对需求 ${detail.demandIndex.toFixed(1)}`)
    }
    if (Array.isArray(detail?.stations)) {
      parts.push(`${detail.stations.length} 站`)
    }
    if (typeof detail?.poiCount === 'number') {
      parts.push(`${detail.poiCount} POI`)
    }
    return {
      key: `grid:${gridSummary.gridId}`,
      kind: 'grid',
      iconKey: 'grid',
      badgeLabel: '网格',
      badgeColor: '#2563eb',
      title: `网格 ${gridSummary.gridId}`,
      subtitle: parts.length ? parts.join(' · ') : '点击定位到网格中心',
      lng: gridSummary.centerLng,
      lat: gridSummary.centerLat,
      gridSummary,
      demandIndex: typeof detail?.demandIndex === 'number' ? detail.demandIndex : null,
      score,
    }
  }

  // ② 空关键字分支：一点开搜索框尚未打字时，按需求指数降序推荐前 limit 个高需求网格
  if (!keyword) {
    const defaults = [...gridSummaryById.values()].map(summary => toGridSuggestion(summary))
    defaults.sort((a, b) => (b.demandIndex ?? -1) - (a.demandIndex ?? -1) || a.title.localeCompare(b.title))
    return defaults.slice(0, limit)
  }

  // ③ 非空关键字分支：分别遍历网格编号与点位索引，按匹配程度打分存入 matches
  const matches = []

  // ③-1 匹配网格编号（完全相等 100 分 > 前缀匹配 90 分 > 包含匹配 75 分）
  for (const summary of gridSummaryById.values()) {
    const lowerId = summary.gridId.toLowerCase()
    if (!lowerId.includes(keyword)) continue
    const score = lowerId === keyword ? 100 : lowerId.startsWith(keyword) ? 90 : 75
    matches.push(toGridSuggestion(summary, score))
  }

  // ③-2 匹配充电站与五类 POI（充电站基础分 60 > POI 40；名称前缀 +15 > 名称包含 +8 > 地址包含 +2）
  const points = Array.isArray(spatialIndex?.searchablePoints) ? spatialIndex.searchablePoints : []
  for (const point of points) {
    const lowerName = point.name.toLowerCase()
    const lowerAddr = (point.address || '').toLowerCase()
    const nameMatch = lowerName.includes(keyword)
    const addrMatch = !nameMatch && lowerAddr.includes(keyword)
    if (!nameMatch && !addrMatch) continue

    const gridSummary = point.gridId ? (gridSummaryById.get(point.gridId) || null) : null
    const detail = point.gridId ? getGridDemandDetail(demandSnapshot, point.gridId) : null
    const subParts = []
    if (gridSummary) {
      subParts.push(`所在网格 ${gridSummary.gridId}`)
      if (typeof detail?.demandIndex === 'number') {
        subParts.push(`相对需求 ${detail.demandIndex.toFixed(1)}`)
      }
    } else {
      subParts.push('研究区网格外')
    }
    if (point.address) {
      subParts.push(point.address)
    }

    const baseScore = point.kind === 'station' ? 60 : 40
    const matchBonus = nameMatch ? (lowerName.startsWith(keyword) ? 15 : 8) : 2
    matches.push({
      key: `${point.kind}:${point.id}`,
      kind: point.kind,
      iconKey: point.kind === 'station' ? 'station' : (point.category || 'poi'),
      badgeLabel: point.kind === 'station' ? '充电站' : point.categoryLabel,
      badgeColor: point.kind === 'station' ? '#0284c7' : point.categoryColor,
      title: point.name,
      subtitle: subParts.join(' · '),
      lng: point.lng,
      lat: point.lat,
      gridSummary,
      demandIndex: typeof detail?.demandIndex === 'number' ? detail.demandIndex : null,
      score: baseScore + matchBonus,
    })
  }

  // ④ 排序并截断：匹配分高优先 → 同分时所属网格需求高优先 → 标题字典序兜底
  matches.sort((a, b) => (
    b.score - a.score
    || (b.demandIndex ?? -1) - (a.demandIndex ?? -1)
    || a.title.localeCompare(b.title)
  ))

  return matches.slice(0, limit)
}

/**
 * 方案 2A：同网格供需反差卷帘右侧单源配色（保障率 Sat_i / 缺口量 Gap_i）。
 * 严守 null ≠ 0：缺失矩阵、G0 或 null 一律灰态虚线，绝不伪造 G1 盲区。
 */
export function resolveCurtainSupplyFill({
  twoStepEntry = null,
  balance = null,
  metric = 'sat',
  activeGapTier = '',
  darkTheme = false,
  isSelected = false,
} = {}) {
  const gClass = twoStepEntry?.gClass || balance?.gClass || 'G0'
  const isMissing = !twoStepEntry
    || gClass === 'G0'
    || Boolean(twoStepEntry.missingRoute)
    || twoStepEntry.satisfaction == null

  if (isMissing) {
    return {
      gClass: 'G0',
      tier: 'missing',
      fill: darkTheme ? 'rgba(71, 85, 105, 0.36)' : 'rgba(148, 163, 184, 0.30)',
      stroke: isSelected ? (darkTheme ? '#f8fafc' : '#0f172a') : (darkTheme ? '#94a3b8' : '#64748b'),
      strokeDasharray: '4 3',
      opacity: isSelected ? 0.95 : 0.72,
      dimmed: Boolean(activeGapTier && activeGapTier !== 'G0'),
    }
  }

  const tierKey = balance?.tierId || gClass
  const dimmed = Boolean(activeGapTier && activeGapTier !== gClass && activeGapTier !== tierKey)

  let fill = darkTheme ? 'rgba(16, 185, 129, 0.44)' : 'rgba(16, 185, 129, 0.48)'
  let stroke = darkTheme ? 'rgba(226, 232, 240, 0.35)' : 'rgba(15, 23, 42, 0.28)'

  if (metric === 'gap') {
    const gap = Number(twoStepEntry.gapVehicles)
    if (!Number.isFinite(gap) || gap <= 0.05) {
      fill = darkTheme ? 'rgba(16, 185, 129, 0.32)' : 'rgba(16, 185, 129, 0.36)'
    } else if (gap < 2) {
      fill = darkTheme ? 'rgba(56, 189, 248, 0.45)' : 'rgba(56, 189, 248, 0.48)'
    } else if (gap < 6) {
      fill = darkTheme ? 'rgba(245, 158, 11, 0.56)' : 'rgba(245, 158, 11, 0.58)'
    } else {
      fill = darkTheme ? 'rgba(220, 38, 38, 0.66)' : 'rgba(220, 38, 38, 0.64)'
    }
  } else if (gClass === 'G1') {
    fill = darkTheme ? 'rgba(220, 38, 38, 0.68)' : 'rgba(220, 38, 38, 0.64)'
  } else if (gClass === 'G2') {
    fill = darkTheme ? 'rgba(245, 158, 11, 0.62)' : 'rgba(245, 158, 11, 0.60)'
  } else if (gClass === 'G4') {
    fill = darkTheme ? 'rgba(16, 185, 129, 0.56)' : 'rgba(16, 185, 129, 0.54)'
  } else if (gClass === 'G3') {
    fill = darkTheme ? 'rgba(148, 163, 184, 0.34)' : 'rgba(148, 163, 184, 0.38)'
  } else {
    fill = darkTheme ? 'rgba(52, 211, 153, 0.28)' : 'rgba(110, 231, 183, 0.36)'
  }

  if (isSelected) {
    stroke = darkTheme ? '#f8fafc' : '#0f172a'
  }

  return {
    gClass,
    tier: gClass,
    fill,
    stroke,
    strokeDasharray: '',
    opacity: dimmed ? 0.22 : (isSelected ? 1 : 0.92),
    dimmed,
  }
}

/**
 * 方案 2A：从双通道 E2SFCA 提取选中网格的 10 分钟实际可达站 OD 连线（彻底取代误导性 inGridStations）。
 */
export function extractCurtainReachableStationLinks({
  gridId = '',
  twoStepAccess = null,
  stationsList = [],
} = {}) {
  const gid = String(gridId || '').trim()
  const hasMatrix = Boolean(twoStepAccess?.gridById instanceof Map && twoStepAccess.gridById.size > 0)
  if (!gid || !hasMatrix) {
    return { hasMatrix, isMissing: true, isBlind: false, entry: null, links: [] }
  }

  const entry = twoStepAccess.gridById.get(gid) || null
  if (!entry || entry.gClass === 'G0' || entry.missingRoute) {
    return { hasMatrix: true, isMissing: true, isBlind: false, entry, links: [] }
  }

  const stationById = new Map()
  for (const st of Array.isArray(stationsList) ? stationsList : []) {
    if (st?.id != null) stationById.set(String(st.id), st)
  }

  const rawList = Array.isArray(entry.reachableStations) ? entry.reachableStations : []
  const links = []
  for (const item of rawList) {
    const sid = String(item?.stationId ?? '')
    if (!sid) continue
    const meta = stationById.get(sid) || null
    const lng = Number(meta?.lng ?? meta?.coordinates?.[0])
    const lat = Number(meta?.lat ?? meta?.coordinates?.[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    const stAcc = twoStepAccess.stationById instanceof Map ? twoStepAccess.stationById.get(sid) || null : null
    const travelMinutes = typeof item.travelMinutes === 'number' && Number.isFinite(item.travelMinutes)
      ? item.travelMinutes
      : null
    const loadPct = typeof stAcc?.loadPct === 'number' && Number.isFinite(stAcc.loadPct)
      ? stAcc.loadPct
      : null
    links.push({
      stationId: sid,
      name: meta?.name || sid,
      lng,
      lat,
      travelMinutes,
      loadPct,
      supplyRatio: typeof item.supplyRatio === 'number' && Number.isFinite(item.supplyRatio) ? item.supplyRatio : null,
    })
  }
  links.sort((a, b) => (a.travelMinutes ?? 999) - (b.travelMinutes ?? 999) || a.stationId.localeCompare(b.stationId))

  return {
    hasMatrix: true,
    isMissing: false,
    isBlind: Boolean(entry.isBlind || rawList.length === 0),
    entry,
    links,
  }
}
