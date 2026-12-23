import {
  getDistrictHourlyDemandCurve,
  getTimePeriodHourRange,
  hourToTimePeriod,
} from '../../map/models/gridDemand.js'

import { computeDistrictServiceCapacity } from './serviceCapacity.js'

// 高负荷警戒阈值（%）：情景参考警戒线，用于标识高压力时段
export const SERVICE_LOAD_WARNING_PCT = 85

// 接近警戒提示阈值（%）
export const SERVICE_LOAD_CAUTION_PCT = 75

// 负荷图保持四等分，超载时按 20 个百分点向上取整，不截断供需比。
export function serviceLoadAxis(peakPct) {
  const yMax = Number.isFinite(peakPct) ? Math.max(100, Math.ceil(peakPct / 20) * 20) : 100
  return { yMax, yTicks: [0, 1, 2, 3, 4].map(i => i * yMax / 4) }
}

// 规范化 0~23 小时整数输入
export function normalizeHourIndex(hour) {
  const numeric = Number(hour)
  if (!Number.isFinite(numeric)) return 0
  return Math.max(0, Math.min(23, Math.floor(numeric)))
}

// 根据负荷率返回统一的状态等级与中文标签
export function classifyServiceLoadLevel(loadPct) {
  if (!Number.isFinite(loadPct)) return { level: 'unknown', label: '供给能力待补' }
  if (loadPct > 100) return { level: 'exceed', label: '超载' }
  if (loadPct >= SERVICE_LOAD_WARNING_PCT) {
    return { level: 'exceed', label: '高于警戒阈值' }
  }
  if (loadPct >= SERVICE_LOAD_CAUTION_PCT) {
    return { level: 'caution', label: '接近警戒阈值' }
  }
  return { level: 'normal', label: '负荷平稳' }
}

// 优先使用逐小时供给。仅有六小时总量时等分到对应时段，不将其当作每小时供给。
function resolveHourlySupply(dayType, options) {
  const { hourlyCapacityVehicles, stations, totalCapacityVehicles, timePeriod } = options
  if (Array.isArray(hourlyCapacityVehicles)) return hourlyCapacityVehicles
  if (Array.isArray(stations) && stations.length) {
    return computeDistrictServiceCapacity(stations, {
      dayType, utilizationFactor: options.utilizationFactor,
      longReliabilityById: options.reliabilityById ?? options.longReliabilityById,
    }).hourlyCapacityVehicles
  }
  return Array.from({ length: 24 }, (_, hour) => {
    const period = hourToTimePeriod(hour)
    if (timePeriod && timePeriod !== period) return null
    const total = typeof totalCapacityVehicles === 'number' ? totalCapacityVehicles : totalCapacityVehicles?.[period]
    return Number.isFinite(total) ? total / 6 : null
  })
}

export function buildServiceHourlySeries(dayType = 'weekday', options = {}) {
  const baseCurve = getDistrictHourlyDemandCurve(dayType, {
    evTotalVehicles: options.evTotalVehicles, vehicleScaleFactor: options.vehicleScaleFactor,
  })
  const supply = resolveHourlySupply(baseCurve.dayType, options)
  const hours = baseCurve.hours.map(item => {
    const value = supply[item.hour]
    const capacityVehicles = Number.isFinite(value) && value >= 0 ? value : null
    const loadPct = capacityVehicles > 0 && Number.isFinite(item.totalVehicles)
      ? item.totalVehicles / capacityVehicles * 100 : null
    const status = classifyServiceLoadLevel(loadPct)
    return {
      hour: item.hour,
      label: item.label,
      periodId: item.periodId,
      periodLabel: item.periodLabel,
      totalHundreds: item.totalHundreds,
      totalVehicles: item.totalVehicles,
      capacityVehicles,
      loadPct,
      loadLevel: status.level,
      loadStatusLabel: capacityVehicles === 0 ? '当前无可用供给' : status.label,
    }
  })

  const peakHour = hours.reduce((best, h) => {
    if (h.loadPct === null) return best
    return !best || h.loadPct > best.loadPct ? h : best
  }, null)
  return {
    dayType: baseCurve.dayType,
    dayTypeLabel: baseCurve.dayTypeLabel,
    warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
    ...serviceLoadAxis(peakHour?.loadPct),
    hours,
    peakHour,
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
  if (!Number.isFinite(current?.loadPct) || !Number.isFinite(next?.loadPct)) return null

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
    const interpolatedLoad = minutes === 60 ? next.loadPct : current.loadPct + (next.loadPct - current.loadPct) * ratio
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
