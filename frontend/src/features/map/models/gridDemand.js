// 六边形网格需求指数与格内要素统计模型（纯 JS 模块，零 Vue/DOM 依赖）：
// 1. 将五类高德 POI 与充电站点按 WGS84 坐标点落入正六边形网格；
// 2. 基于五类 POI 活动强度、公共充电系数与「日型 × 时段」出行充电分布，计算固定 0~100 相对需求指数；
// 3. 严格区分「未加载/缺失（null）」与「已知为零（0）」，不把未知状态静默填成 0。

import { pointInPolygonRings } from './hexGrid.js'
import { POI_CATEGORIES } from './poiLayers.js'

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
export const DEFAULT_EV_TOTAL_VEHICLES = 13311.1

// 根据目标研究区电动车保有量计算相对于基准规模（13,311.1 辆）的缩放比例；未提供时保持 1
export function resolveRegionVehicleScaleFactor(evTotalVehicles = null) {
  if (typeof evTotalVehicles !== 'number' || !Number.isFinite(evTotalVehicles) || evTotalVehicles <= 0) {
    return 1
  }
  return evTotalVehicles / DEFAULT_EV_TOTAL_VEHICLES
}

// S04 五类功能 × 工作日/周末 × 四时段活动强度权重 A(k, d, t)
// 来源：01b_四时段活动强度权重表.csv（用于各六边形内部动态分配权重 w(i,k,d,t)，取代旧版等权 0.20）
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

// 各时段平均充电开始占比（%，基于原 24 小时情景按 00–05 / 06–11 / 12–17 / 18–23 四段均值汇总）
// 注：属于教学与规划情景参数，不代表本地实测充电订单。
export const PERIOD_CHARGING_START_PERCENT = {
  residential: {
    weekday: { early_morning: 1.17, morning: 2.50, afternoon: 3.83, night: 9.17 },
    weekend: { early_morning: 1.17, morning: 2.17, afternoon: 5.17, night: 8.17 },
  },
  work: {
    weekday: { early_morning: 0.17, morning: 7.67, afternoon: 7.33, night: 1.50 },
    weekend: { early_morning: 0.17, morning: 5.17, afternoon: 8.67, night: 2.67 },
  },
  commercial: {
    weekday: { early_morning: 0.00, morning: 2.33, afternoon: 8.67, night: 5.67 },
    weekend: { early_morning: 0.00, morning: 2.33, afternoon: 9.67, night: 4.67 },
  },
  leisure: {
    weekday: { early_morning: 0.00, morning: 1.83, afternoon: 8.50, night: 6.33 },
    weekend: { early_morning: 0.00, morning: 2.17, afternoon: 9.33, night: 5.17 },
  },
  public_service: {
    weekday: { early_morning: 1.33, morning: 6.17, afternoon: 6.50, night: 2.67 },
    weekend: { early_morning: 1.33, morning: 5.50, afternoon: 7.17, night: 2.67 },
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

// 不同功能区的 2026 四时段公共充电车辆需求参数（单位：辆/次）
// 来源：魏都区缺失数据情景模拟_S04_20261122/02_功能地块缺失属性与2026四时段需求_1260地块.csv（bev2026_wd_pub_ev_* / bev2026_we_pub_ev_* 汇总）
// 合计：工作日全天 3,740.18 次，周末全天 3,995.24 次（与 校验结果.json 一致）。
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
    startsByPeriod[period] = CATEGORY_IDS.reduce(
      (sum, id) => sum + PERIOD_CHARGING_DEMAND_VEHICLES[id][safeDay][period] * scaleFactor * shares[id],
      0,
    )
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
      const vehicles = Number((districtVehicles * (shares[axis.id] ?? 0)).toFixed(2))
      if (vehicles > maxAxisVal) maxAxisVal = vehicles
      return {
        categoryId: axis.id,
        categoryLabel: axis.label,
        vehicles: Number(vehicles.toFixed(1)),
        valueHundreds: vehicles,
      }
    })
    const totalHundreds = Number(
      points.reduce((sum, pt) => sum + pt.valueHundreds, 0).toFixed(2),
    )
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
      const valueHundreds = Number((vehicles / unitScale).toFixed(2))
      if (valueHundreds > rawMaxHundreds) rawMaxHundreds = valueHundreds
      return {
        categoryId: axis.id,
        categoryLabel: axis.label,
        vehicles: Number(vehicles.toFixed(1)),
        valueHundreds,
      }
    })
    const totalHundreds = Number(
      points.reduce((sum, pt) => sum + pt.valueHundreds, 0).toFixed(2),
    )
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

  const dailyVehiclesByCat = {}
  for (const cat of POI_CATEGORIES) {
    const periodValues = PERIOD_CHARGING_DEMAND_VEHICLES[cat.id]?.[safeDay] || {}
    const districtDaily = TIME_PERIODS.reduce((sum, p) => sum + (periodValues[p] ?? 0) * scaleFactor, 0)
    dailyVehiclesByCat[cat.id] = districtDaily * (shares[cat.id] ?? 0)
  }

  let peakTotal = 0
  const hours = Array.from({ length: 24 }, (_, hour) => {
    let runningVal = 0
    const layers = POI_CATEGORIES.map(cat => {
      const share = HOURLY_CHARGING_SHARE[cat.id]?.[safeDay]?.[hour] ?? 0
      const vehicles = (dailyVehiclesByCat[cat.id] ?? 0) * share
      const y0 = runningVal
      runningVal += vehicles
      return {
        categoryId: cat.id,
        categoryLabel: cat.label,
        color: cat.color,
        vehicles: Number(vehicles.toFixed(2)),
        valueHundreds: Number(vehicles.toFixed(3)),
        y0: Number(y0.toFixed(4)),
        y1: Number(runningVal.toFixed(4)),
      }
    })

    const totalVal = Number(runningVal.toFixed(3))
    if (totalVal > peakTotal) peakTotal = totalVal
    const periodId = hourToTimePeriod(hour)
    return {
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      periodId,
      periodLabel: TIME_PERIOD_LABELS[periodId] || periodId,
      totalVehicles: Number(totalVal.toFixed(2)),
      totalHundreds: totalVal,
      layers,
    }
  })

  const sortedByTotal = [...hours].sort((a, b) => b.totalHundreds - a.totalHundreds || a.hour - b.hour)
  const peakHour = sortedByTotal[0] || hours[0]
  const offPeakHour = sortedByTotal[sortedByTotal.length - 1] || hours[0]
  const yMaxHundreds = computeNiceFourStepMax(peakTotal, 2)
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

  const dailyVehiclesByCat = {}
  for (const cat of POI_CATEGORIES) {
    const periodValues = PERIOD_CHARGING_DEMAND_VEHICLES[cat.id]?.[safeDay] || {}
    dailyVehiclesByCat[cat.id] = TIME_PERIODS.reduce((sum, p) => sum + (periodValues[p] ?? 0) * scaleFactor, 0)
  }

  const hours = Array.from({ length: 24 }, (_, hour) => {
    let runningHundreds = 0
    const layers = POI_CATEGORIES.map(cat => {
      const share = HOURLY_CHARGING_SHARE[cat.id]?.[safeDay]?.[hour] ?? 0
      const vehicles = (dailyVehiclesByCat[cat.id] ?? 0) * share
      const valueHundreds = vehicles / unitScale
      const y0 = runningHundreds
      runningHundreds += valueHundreds
      return {
        categoryId: cat.id,
        categoryLabel: cat.label,
        color: cat.color,
        vehicles: Number(vehicles.toFixed(1)),
        valueHundreds: Number(valueHundreds.toFixed(3)),
        y0: Number(y0.toFixed(4)),
        y1: Number(runningHundreds.toFixed(4)),
      }
    })

    const totalVehicles = layers.reduce((sum, item) => sum + item.vehicles, 0)
    const totalHundreds = Number(runningHundreds.toFixed(3))
    const periodId = hourToTimePeriod(hour)
    return {
      hour,
      label: `${String(hour).padStart(2, '0')}:00`,
      periodId,
      periodLabel: TIME_PERIOD_LABELS[periodId] || periodId,
      totalVehicles: Number(totalVehicles.toFixed(1)),
      totalHundreds,
      layers,
    }
  })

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

// 线性插值 P95 百分位数（用于稳健标准化，避免单个极端商业中心压扁其余全部网格）
export function percentile95(values) {
  const valid = values
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b)
  if (!valid.length) return null
  const index = (valid.length - 1) * 0.95
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  return valid[lower] + (valid[upper] - valid[lower]) * (index - lower)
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

// 计算单网格在指定日型与时段下的原始需求贡献与总分：
// - 单类需求贡献采用单调可加的 S04 活动强度权重 A(k, d, t)/5 × 标准化 POI 强度 × 公共充电倾向 Q × 时段启动占比，
//   保证增加任意类功能 POI 不会稀释格内总需求，同时保持核心高密度区在全区热力中正确凸显；
// - 同步计算 S04 六边形内部动态分配权重 w(i, k, d, t) 供权重明细表与结构剖析展示。
function computeGridRawPeriodScore(intensityByCategory, countsByCategory, dayType, timePeriod) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const dynamicWeights = computeGridDynamicWeights(countsByCategory, safeDay, safePeriod)
  const contributions = {}
  let total = 0

  for (const catId of CATEGORY_IDS) {
    const intensity = intensityByCategory[catId]
    const activityWeight = ACTIVITY_INTENSITY_WEIGHT[catId]?.[safeDay]?.[safePeriod]
    const factor = PUBLIC_CHARGING_FACTOR[catId]
    const startPercent = PERIOD_CHARGING_START_PERCENT[catId]?.[safeDay]?.[safePeriod]
    if (intensity == null || activityWeight == null || factor == null || startPercent == null) {
      contributions[catId] = null
      continue
    }
    const contribution = (activityWeight / CATEGORY_IDS.length) * intensity * factor * (startPercent / 100)
    contributions[catId] = contribution
    total += contribution
  }

  return { contributions, dynamicWeights, total }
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
// 执行顺序：① 取全区 S04 车主基准 → ② 若 POI 未加载则提前返回空指标占位 → ③ 算 5 类 P95 基准与强度(0~1) → ④ 取跨全时段共同峰值 globalPeak → ⑤ 用 S04 动态权重算各格 0~100 需求指数与格内车主守恒分配 → ⑥ 计算全区均值与需求排位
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
      benchmarks: null,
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

  // 1. 计算五类活动在研究区网格中的 P95 标准化基准（稀疏类别回退非零 P95）
  const benchmarks = {}
  for (const catId of CATEGORY_IDS) {
    const values = []
    for (const gridId of spatialIndex.gridIds) {
      const count = spatialIndex.gridMap.get(gridId)?.counts?.[catId]
      if (typeof count === 'number' && Number.isFinite(count)) {
        values.push(count)
      }
    }
    const p95 = percentile95(values)
    const nonZero = values.filter(v => v > 0)
    benchmarks[catId] = p95 > 0 ? p95 : (nonZero.length ? percentile95(nonZero) : null)
  }

  // 2. 计算每个网格的标准化活动强度（0~1）
  const intensityByGridId = new Map()
  for (const gridId of spatialIndex.gridIds) {
    const counts = spatialIndex.gridMap.get(gridId).counts
    const intensity = {}
    for (const catId of CATEGORY_IDS) {
      const count = counts[catId]
      const ref = benchmarks[catId]
      if (count === 0) {
        intensity[catId] = 0
      } else if (ref > 0) {
        intensity[catId] = Math.min(1, count / ref)
      } else {
        intensity[catId] = 0
      }
    }
    intensityByGridId.set(gridId, intensity)
  }

  // 3. 在全部网格 × 全部日型 × 全部时段上取共同峰值，确保切换时段时 0~100 尺度不变形
  let globalPeak = 0
  for (const gridId of spatialIndex.gridIds) {
    const intensity = intensityByGridId.get(gridId)
    const counts = spatialIndex.gridMap.get(gridId).counts
    for (const d of DAY_TYPES) {
      for (const t of TIME_PERIODS) {
        const { total } = computeGridRawPeriodScore(intensity, counts, d, t)
        if (total > globalPeak) globalPeak = total
      }
    }
  }

  // 4. 组装当前选中日型与时段下每个网格的相对需求指数、五类动态权重贡献分解与格内 2026 车主规模
  const detailsByGridId = new Map()
  for (const gridId of spatialIndex.gridIds) {
    const bucket = spatialIndex.gridMap.get(gridId)
    const intensity = intensityByGridId.get(gridId)
    const { contributions, dynamicWeights, total } = computeGridRawPeriodScore(
      intensity,
      bucket.counts,
      safeDay,
      safePeriod,
    )
    const demandIndex = globalPeak > 0
      ? Number(((total / globalPeak) * 100).toFixed(1))
      : 0

    const categoryBreakdown = POI_CATEGORIES.map(category => {
      const count = bucket.counts[category.id] ?? 0
      const rawContribution = contributions[category.id] ?? 0
      const sharePercent = total > 0 ? Number(((rawContribution / total) * 100).toFixed(1)) : 0
      const indexContribution = globalPeak > 0
        ? Number(((rawContribution / globalPeak) * 100).toFixed(1))
        : 0
      return {
        id: category.id,
        label: category.label,
        color: category.color,
        count,
        intensity: Number((intensity[category.id] ?? 0).toFixed(3)),
        activityWeight: ACTIVITY_INTENSITY_WEIGHT[category.id]?.[safeDay]?.[safePeriod] ?? null,
        dynamicWeight: Number((dynamicWeights[category.id] ?? 0).toFixed(4)),
        benchmarkP95: benchmarks[category.id] ?? null,
        qFactor: PUBLIC_CHARGING_FACTOR[category.id] ?? null,
        startPercent: PERIOD_CHARGING_START_PERCENT[category.id]?.[safeDay]?.[safePeriod] ?? null,
        sharePercent,
        indexContribution,
      }
    })

    // 将全区各功能区时段充电车主规模参数按「格内该类 POI 数 / 全区格内该类 POI 总数」守恒分配到网格
    // 先用未舍入浮点求和再舍入总计，与 backend/demand.py 一致，避免大城市千级网格逐类舍入累计漂移
    let rawOwnerSum = 0
    const rawOwnerAllocations = POI_CATEGORIES.map(category => {
      const poiCount = bucket.counts[category.id] ?? 0
      const totalCategoryPois = spatialIndex.totalCountsByCategory?.[category.id] ?? 0
      const districtScaleVehicles = districtScaleMap[category.id] ?? 0
      const poiShareInDistrict = totalCategoryPois > 0 ? poiCount / totalCategoryPois : 0
      const rawGridVehicles = districtScaleVehicles * poiShareInDistrict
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

    detailsByGridId.set(gridId, {
      gridId,
      col: bucket.col ?? null,
      row: bucket.row ?? null,
      poisLoaded: true,
      stationsLoaded: spatialIndex.stationsLoaded,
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

  // 5. 计算全区需求均值与当前情景下各网格的全区需求排位（同分按并列排名处理）
  const detailList = Array.from(detailsByGridId.values())
  const districtMeanIndex = detailList.length > 0
    ? Number((detailList.reduce((sum, d) => sum + d.demandIndex, 0) / detailList.length).toFixed(1))
    : null
  const sortedScores = detailList
    .map(d => d.demandIndex)
    .sort((a, b) => b - a)

  for (const detail of detailList) {
    detail.districtMeanIndex = districtMeanIndex
    detail.demandRank = sortedScores.indexOf(detail.demandIndex) + 1
  }

  const resolvedScaleFactor = typeof vehicleScaleFactor === 'number' && Number.isFinite(vehicleScaleFactor) && vehicleScaleFactor > 0
    ? vehicleScaleFactor
    : resolveRegionVehicleScaleFactor(evTotalVehicles)

  return {
    dayType: safeDay,
    timePeriod: safePeriod,
    poisLoaded: true,
    stationsLoaded: spatialIndex.stationsLoaded,
    vehicleScaleFactor: resolvedScaleFactor,
    globalPeak,
    districtMeanIndex,
    benchmarks,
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
