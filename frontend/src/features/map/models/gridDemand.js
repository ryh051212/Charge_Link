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
const EQUAL_ACTIVITY_WEIGHT = 0.2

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

// 中等情景下的公共充电倾向系数（相对系数，非概率）
export const PUBLIC_CHARGING_FACTOR = {
  residential: 0.8,
  work: 0.9,
  commercial: 1.1,
  leisure: 0.9,
  public_service: 1.0,
}

// 不同功能区的时段新能源车主规模参数（单位：辆）
// 来源：Cl资产整理/99_新数据待整理/魏都区四时段充电需求_S02_20261113/功能区四时段汇总.csv（class_nev 列）
// 口径：2024 年魏都区 59.7 万常住人口 × 全国人均新能源车率推算全区约 13,311.1 辆，按各功能区时段活动占比分配；
// 属于规划教学估算情景参数，不代表公安车辆登记实测数。
export const PERIOD_EV_OWNER_SCALE = {
  residential: {
    weekday: { early_morning: 8334.54, morning: 3238.32, afternoon: 1050.78, night: 6072.10 },
    weekend: { early_morning: 9096.52, morning: 4895.46, afternoon: 2317.92, night: 6766.95 },
  },
  work: {
    weekday: { early_morning: 2027.30, morning: 4425.85, afternoon: 5679.81, night: 1657.25 },
    weekend: { early_morning: 995.69, morning: 2264.57, afternoon: 3075.34, night: 790.11 },
  },
  commercial: {
    weekday: { early_morning: 627.75, morning: 1360.34, afternoon: 2638.13, night: 2306.78 },
    weekend: { early_morning: 685.15, morning: 1529.26, afternoon: 3174.27, night: 2353.66 },
  },
  leisure: {
    weekday: { early_morning: 1084.56, morning: 1960.41, afternoon: 2278.92, night: 2263.82 },
    weekend: { early_morning: 1183.71, morning: 2193.56, afternoon: 2742.06, night: 2329.11 },
  },
  public_service: {
    weekday: { early_morning: 1236.98, morning: 2326.21, afternoon: 1663.48, night: 1011.18 },
    weekend: { early_morning: 1350.06, morning: 2428.27, afternoon: 2001.54, night: 1071.31 },
  },
}

// 不同功能区的时段充电车辆需求参数（单位：辆）
// 来源：Cl资产整理/99_新数据待整理/魏都区四时段充电需求_S02_20261113/功能区四时段汇总.csv（class_charge_all 列）
export const PERIOD_CHARGING_DEMAND_VEHICLES = {
  residential: {
    weekday: { early_morning: 106.53, morning: 399.80, afternoon: 804.36, night: 870.48 },
    weekend: { early_morning: 163.52, morning: 515.89, afternoon: 1048.67, night: 964.22 },
  },
  work: {
    weekday: { early_morning: 103.95, morning: 385.53, afternoon: 684.21, night: 435.16 },
    weekend: { early_morning: 64.73, morning: 187.24, afternoon: 342.75, night: 236.61 },
  },
  commercial: {
    weekday: { early_morning: 63.07, morning: 156.25, afternoon: 315.60, night: 273.94 },
    weekend: { early_morning: 71.36, morning: 166.74, afternoon: 350.12, night: 315.04 },
  },
  leisure: {
    weekday: { early_morning: 78.37, morning: 183.51, afternoon: 331.50, night: 291.85 },
    weekend: { early_morning: 88.33, morning: 197.79, afternoon: 375.38, night: 324.16 },
  },
  public_service: {
    weekday: { early_morning: 50.15, morning: 166.74, afternoon: 275.34, night: 235.52 },
    weekend: { early_morning: 64.16, morning: 163.98, afternoon: 308.12, night: 263.05 },
  },
}

const RADAR_PERIOD_COLORS = {
  early_morning: '#6366f1',
  morning: '#0f766e',
  afternoon: '#d97706',
  night: '#e11d48',
}

// 组装右上角雷达图所需的四时段 × 五类功能区充电车辆需求数据（统一换算为「百辆」单位）
export function getDistrictChargingDemandRadarData(dayType = 'weekday') {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const unitScale = 100
  const maxValueHundreds = 12
  const ringTicks = [3, 6, 9, 12]

  const axes = POI_CATEGORIES.map(category => ({
    id: category.id,
    label: category.label,
    color: category.color,
  }))

  const series = TIME_PERIODS.map(periodId => {
    const points = axes.map(axis => {
      const vehicles = PERIOD_CHARGING_DEMAND_VEHICLES[axis.id]?.[safeDay]?.[periodId] ?? 0
      const valueHundreds = Number((vehicles / unitScale).toFixed(2))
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

// 组装地图下方「24 小时需求曲线」所需的分小时堆叠面积与总需求折线数据（单位：百辆/时）
export function getDistrictHourlyDemandCurve(dayType = 'weekday') {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const unitScale = 100
  const yMaxHundreds = 6
  const yTicks = [0, 2, 4, 6]

  const dailyVehiclesByCat = {}
  for (const cat of POI_CATEGORIES) {
    const periodValues = PERIOD_CHARGING_DEMAND_VEHICLES[cat.id]?.[safeDay] || {}
    dailyVehiclesByCat[cat.id] = TIME_PERIODS.reduce((sum, p) => sum + (periodValues[p] ?? 0), 0)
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

// 获取指定日型与时段下，全区五类功能区的默认充电车主规模明细（固定读取 S02 基准参数）
export function getDistrictOwnerScaleBreakdown(
  dayType = 'weekday',
  timePeriod = 'morning',
) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const rawItems = POI_CATEGORIES.map(category => {
    const defaultValue = PERIOD_EV_OWNER_SCALE[category.id]?.[safeDay]?.[safePeriod] ?? 0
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

// 在六边形列表中查找包含指定 WGS84 坐标点 [lng, lat] 的首个网格 ID
function findContainingGridId(point, hexEntries) {
  const [lng, lat] = point
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
  for (const entry of hexEntries) {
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

// 提取站点展示摘要，保留原始 null（如枪数、功率、开放状态），不将缺失字段填成 0
function extractStationSummary(feature, coords = null) {
  const props = feature?.properties || {}
  const lng = Array.isArray(coords) && Number.isFinite(coords[0]) ? coords[0] : null
  const lat = Array.isArray(coords) && Number.isFinite(coords[1]) ? coords[1] : null
  return {
    id: props.id || props.source_id || props.name || 'unknown-station',
    name: props.name || '未命名充电地点',
    address: props.address || null,
    operator: props.operator || null,
    publicAccess: props.public_access ?? null,
    accessPolicy: props.access_policy || null,
    chargeType: typeof props.charge_type === 'string' ? props.charge_type : null,
    gunCount: typeof props.gun_count === 'number' ? props.gun_count : null,
    chargerUnitCount: typeof props.charger_unit_count === 'number' ? props.charger_unit_count : null,
    maxGunPowerKw: typeof props.max_gun_power_kw === 'number' ? props.max_gun_power_kw : null,
    installedPowerKw: typeof props.installed_power_kw === 'number' ? props.installed_power_kw : null,
    openingHours: props.opening_hours || null,
    insideBoundary: props.inside_boundary ?? null,
    lng,
    lat,
  }
}

const CATEGORY_META_MAP = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, cat]))

// 【核心函数 1：空间点落网格】将 WGS84 POI 与充电站点按坐标聚合到每个六边形网格，并同步生成可检索点位索引
// 执行顺序：① 建网格外包框索引 → ② 初始化每格容器 gridMap → ③ POI 逐点落格并进 searchablePoints → ④ 充电站逐点落格并进 searchablePoints
export function spatialIndexPointsToHexGrid(hexGridWgs84, poiGeoJSON = null, stationGeoJSON = null) {
  // ① hexEntries：每个六边形的 { gridId, col, row, rings, bbox } 轻量条目，用于外包框快速排斥
  const hexEntries = buildHexEntries(hexGridWgs84)
  // poisLoaded / stationsLoaded：区分「尚未加载完成(false)」与「已加载(true)」
  const poisLoaded = Array.isArray(poiGeoJSON?.features)
  const stationsLoaded = Array.isArray(stationGeoJSON?.features)
  // searchablePoints：扁平点位数组，供 MapSearchBox 直接按名称/地址模糊匹配并带出归属 gridId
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
      const gridId = findContainingGridId(coords, hexEntries)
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
      const gridId = findContainingGridId(coords, hexEntries)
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

// 计算单网格在指定日型与时段下的原始需求贡献与总分
function computeGridRawPeriodScore(intensityByCategory, dayType, timePeriod) {
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const contributions = {}
  let total = 0

  for (const catId of CATEGORY_IDS) {
    const intensity = intensityByCategory[catId]
    const factor = PUBLIC_CHARGING_FACTOR[catId]
    const startPercent = PERIOD_CHARGING_START_PERCENT[catId]?.[safeDay]?.[safePeriod]
    if (intensity == null || factor == null || startPercent == null) {
      contributions[catId] = null
      continue
    }
    const contribution = EQUAL_ACTIVITY_WEIGHT * intensity * factor * (startPercent / 100)
    contributions[catId] = contribution
    total += contribution
  }

  return { contributions, total }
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

  const topSharePercent = Number(((topCount / totalPoiCount) * 100).toFixed(1))
  const isSingleDominant = topSharePercent >= 50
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
// 执行顺序：① 取全区 S02 车主基准 → ② 若 POI 未加载则提前返回空指标占位 → ③ 算 5 类 P95 基准与强度(0~1) → ④ 取跨全时段共同峰值 globalPeak → ⑤ 算各格 0~100 需求指数与格内车主守恒分配 → ⑥ 计算全区均值与需求排位
export function buildGridDemandSnapshot(
  spatialIndex,
  dayType = 'weekday',
  timePeriod = 'morning',
) {
  // safeDay / safePeriod：兜底合法的日型与时段键；districtOwnerScale：当前时段 S02 全区五类车主规模参数
  const safeDay = DAY_TYPES.includes(dayType) ? dayType : 'weekday'
  const safePeriod = TIME_PERIODS.includes(timePeriod) ? timePeriod : 'morning'
  const districtOwnerScale = getDistrictOwnerScaleBreakdown(safeDay, safePeriod)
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
    for (const d of DAY_TYPES) {
      for (const t of TIME_PERIODS) {
        const { total } = computeGridRawPeriodScore(intensity, d, t)
        if (total > globalPeak) globalPeak = total
      }
    }
  }

  // 4. 组装当前选中日型与时段下每个网格的相对需求指数、五类贡献分解与按功能区时段车主规模参数分配的格内规模
  const detailsByGridId = new Map()
  for (const gridId of spatialIndex.gridIds) {
    const bucket = spatialIndex.gridMap.get(gridId)
    const intensity = intensityByGridId.get(gridId)
    const { contributions, total } = computeGridRawPeriodScore(intensity, safeDay, safePeriod)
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
        benchmarkP95: benchmarks[category.id] ?? null,
        qFactor: PUBLIC_CHARGING_FACTOR[category.id] ?? null,
        startPercent: PERIOD_CHARGING_START_PERCENT[category.id]?.[safeDay]?.[safePeriod] ?? null,
        sharePercent,
        indexContribution,
      }
    })

    // 将全区各功能区时段充电车主规模参数按「格内该类 POI 数 / 全区格内该类 POI 总数」守恒分配到网格
    const rawOwnerAllocations = POI_CATEGORIES.map(category => {
      const poiCount = bucket.counts[category.id] ?? 0
      const totalCategoryPois = spatialIndex.totalCountsByCategory?.[category.id] ?? 0
      const districtScaleVehicles = districtScaleMap[category.id] ?? 0
      const poiShareInDistrict = totalCategoryPois > 0 ? poiCount / totalCategoryPois : 0
      const gridScaleVehicles = Number((districtScaleVehicles * poiShareInDistrict).toFixed(2))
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

    const estimatedOwnerScale = Number(
      rawOwnerAllocations.reduce((sum, item) => sum + item.gridScaleVehicles, 0).toFixed(2),
    )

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

  return {
    dayType: safeDay,
    timePeriod: safePeriod,
    poisLoaded: true,
    stationsLoaded: spatialIndex.stationsLoaded,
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
      badgeColor: '#0f766e',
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
