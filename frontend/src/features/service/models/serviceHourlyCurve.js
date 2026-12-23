import {
  getDistrictHourlyDemandCurve,
  getTimePeriodHourRange,
  hourToTimePeriod,
} from '../../map/models/gridDemand.js'

// 24 小时服务监控情景负荷与「+1h 推演」纯数据模型：
// 1. 直接复用需求分析 S04_20261122 的 24 小时分时充电需求（单位：百辆/时），不编造独立随机曲线；
// 2. 采用工作日与周末共享的固定峰值基准归一化，确保切换日型时真实保留高低差异，不把不同情景都拉满到 100%；
// 3. 将「未来 1 小时推演」整合为时间曲线上的 +1h 区间与 15/30/45/60 分钟四步推演数据。

// 高负荷警戒阈值（%）：情景参考警戒线，用于标识高压力时段
export const SERVICE_LOAD_WARNING_PCT = 85

// 接近警戒提示阈值（%）
export const SERVICE_LOAD_CAUTION_PCT = 75

// 全区共享峰值对应的情景负荷上限（%）：将工作日/周末最高小时需求映射到 92%，使高峰自然越过 85% 警戒线又不贴顶截断
const SHARED_PEAK_TARGET_LOAD_PCT = 92

// 固定跨日型共享归一化基准：仅在模块加载时基于 S04_20261122 基准表计算一次，保证工作日与周末同口径可比
const SHARED_PEAK_HUNDREDS = (() => {
  const weekdayPeak = getDistrictHourlyDemandCurve('weekday').peakHour?.totalHundreds || 0
  const weekendPeak = getDistrictHourlyDemandCurve('weekend').peakHour?.totalHundreds || 0
  return Math.max(weekdayPeak, weekendPeak, 1)
})()

// 规范化 0~23 小时整数输入
export function normalizeHourIndex(hour) {
  const numeric = Number(hour)
  if (!Number.isFinite(numeric)) return 0
  return Math.max(0, Math.min(23, Math.floor(numeric)))
}

// 根据负荷率返回统一的状态等级与中文标签
export function classifyServiceLoadLevel(loadPct) {
  if (loadPct >= SERVICE_LOAD_WARNING_PCT) {
    return { level: 'exceed', label: '高于警戒阈值' }
  }
  if (loadPct >= SERVICE_LOAD_CAUTION_PCT) {
    return { level: 'caution', label: '接近警戒阈值' }
  }
  return { level: 'normal', label: '负荷平稳' }
}

// 构造「24 小时服务监控」曲线数据（按固定共享基准将 S04_20261122 需求换算为情景负荷率 %）
export function buildServiceHourlySeries(dayType = 'weekday') {
  const baseCurve = getDistrictHourlyDemandCurve(dayType)
  const hours = baseCurve.hours.map(item => {
    const rawPct = (item.totalHundreds / SHARED_PEAK_HUNDREDS) * SHARED_PEAK_TARGET_LOAD_PCT
    const loadPct = Number(Math.max(0, Math.min(100, rawPct)).toFixed(1))
    const status = classifyServiceLoadLevel(loadPct)
    return {
      hour: item.hour,
      label: item.label,
      periodId: item.periodId,
      periodLabel: item.periodLabel,
      totalHundreds: item.totalHundreds,
      totalVehicles: item.totalVehicles,
      loadPct,
      loadLevel: status.level,
      loadStatusLabel: status.label,
    }
  })

  const sorted = [...hours].sort((a, b) => b.loadPct - a.loadPct || a.hour - b.hour)
  return {
    dayType: baseCurve.dayType,
    dayTypeLabel: baseCurve.dayTypeLabel,
    warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
    sharedPeakHundreds: Number(SHARED_PEAK_HUNDREDS.toFixed(3)),
    yTicks: [0, 25, 50, 75, 100],
    hours,
    peakHour: sorted[0] || hours[0],
  }
}

// 基于 24 小时序列构造集成在时间曲线上的「+1h 推演」（含 +15/+30/+45/+60 分钟 4 步过渡点）
export function buildNextHourForecast(hours, currentHour) {
  if (!Array.isArray(hours) || hours.length === 0) return null
  const safeHour = normalizeHourIndex(currentHour)
  const current = hours[safeHour] || hours[0]
  const crossesMidnight = safeHour === 23
  const nextIndex = crossesMidnight ? 0 : safeHour + 1
  const next = hours[nextIndex] || hours[0]

  const deltaLoadPct = Number((next.loadPct - current.loadPct).toFixed(1))
  const deltaVehicles = Number((next.totalVehicles - current.totalVehicles).toFixed(1))
  const nextStatus = classifyServiceLoadLevel(next.loadPct)

  let trendDirection = 'flat'
  let trendLabel = '基本持平'
  if (deltaLoadPct > 0.5) {
    trendDirection = 'up'
    trendLabel = '负荷走高'
  } else if (deltaLoadPct < -0.5) {
    trendDirection = 'down'
    trendLabel = '负荷回落'
  }

  // 把原独立右下角 1 小时预测卡的 15 分钟步进折线融合为 4 个内插微节点
  const stepPoints = [15, 30, 45, 60].map(minutes => {
    const ratio = minutes / 60
    const interpolatedLoad = Number((current.loadPct + (next.loadPct - current.loadPct) * ratio).toFixed(1))
    return {
      offsetMinutes: minutes,
      label: minutes === 60 ? next.label : `+${minutes}分`,
      hourPosition: safeHour + ratio,
      loadPct: interpolatedLoad,
    }
  })

  return {
    currentHour: current.hour,
    currentLabel: current.label,
    currentLoadPct: current.loadPct,
    currentHundreds: current.totalHundreds,
    currentVehicles: current.totalVehicles,
    nextHour: next.hour,
    nextLabel: crossesMidnight ? `次日 ${next.label}` : next.label,
    nextShortLabel: next.label,
    crossesMidnight,
    nextLoadPct: next.loadPct,
    nextHundreds: next.totalHundreds,
    nextVehicles: next.totalVehicles,
    deltaLoadPct,
    deltaVehicles,
    trendDirection,
    trendLabel,
    statusLevel: nextStatus.level,
    statusLabel: nextStatus.label,
    stepPoints,
  }
}

export { getTimePeriodHourRange, hourToTimePeriod }
