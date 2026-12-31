import { getTimePeriodHourRange, TIME_PERIOD_LABELS } from '../../map/models/gridDemand.js'
import {
  AC_AVG_SERVICE_MINUTES,
  DC_AVG_SERVICE_MINUTES,
  estimateAcServiceMinutes,
  estimateDcServiceMinutes,
  openingMinuteRange,
  parseOpeningHoursMask,
} from './serviceStationProfile.js'

export const DEFAULT_UTILIZATION_FACTOR = 0.65
// 与 estimateStationLoadPct 的中性可用率一致，不是运维可靠度评分。
const NEUTRAL_AVAILABILITY_RATE = 0.92
const PERIOD_HOURS = 6

function nonNegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : null
}

function fraction(value) {
  return nonNegative(value) !== null && value <= 1 ? value : null
}

// 监控总览和时间轴共用封枪状态。核算时优先有效枪数，缺失时才走可用率，不重复折减。
export function applyServiceRestrictions(stations, operationalImpact) {
  if (!Array.isArray(stations)) return []
  const byId = operationalImpact?.stationImpactsById
  if (!byId) return stations
  return stations.map(station => {
    const impact = byId[station.id]
    if (!impact?.serviceAffected) return station
    if (impact.fullStationSealed) {
      return { ...station, publicAccess: false, accessPolicy: '暂停开放', openingHours: '暂停开放', availabilityRate: 0 }
    }
    const factor = fraction(impact.serviceCapacityFactor)
    if (factor === null) return station
    const rate = fraction(station.availabilityRate) ?? NEUTRAL_AVAILABILITY_RATE
    return {
      ...station,
      effectiveGuns: Number.isFinite(station.effectiveGuns) ? station.effectiveGuns * factor : station.effectiveGuns,
      availabilityRate: rate * factor,
    }
  })
}

// 同时接受服务监控的结构化站点和 S04 原始 properties / GeoJSON Feature。
function stationFields(station) {
  const p = station?.properties ?? station ?? {}
  return {
    id: p.id ?? p.source_id ?? null,
    insideBoundary: p.insideBoundary ?? p.inside_boundary,
    publicAccess: p.publicAccess ?? p.public_access,
    accessPolicy: p.accessPolicy ?? p.access_policy,
    scopeReviewFlags: p.scopeReviewFlags ?? p.scope_review_flags,
    statusKey: p.statusKey,
    openingHours: p.openingHours ?? p.opening_hours,
    dailyOpenHours: p.dailyOpenHours ?? p.daily_open_hours,
    effectiveGuns: p.effectiveGuns ?? p.effective_guns,
    gunCount: p.gunCount ?? p.gun_count,
    availabilityRate: p.availabilityRate ?? p.availability_rate,
    dcGuns: p.dcGuns ?? p.dc_guns,
    acGuns: p.acGuns ?? p.ac_guns,
    dcGunRatedKw: p.dcGunRatedKw ?? p.dc_gun_rated_kw,
    acGunRatedKw: p.acGunRatedKw ?? p.ac_gun_rated_kw,
    simultaneousFactor: p.simultaneousFactor ?? p.simultaneous_factor,
    installedPowerKw: p.installedPowerKw ?? p.installed_power_kw,
    siteCapacityLimitKw: p.siteCapacityLimitKw ?? p.site_capacity_limit_kw,
  }
}

function exclusionReason(s) {
  if (s.insideBoundary === false) return 'outside_boundary'
  if (s.accessPolicy === '暂停开放' || s.openingHours === '暂停开放' || s.dailyOpenHours === 0) return 'closed'
  if (s.publicAccess === false) return 'non_public'
  if (s.statusKey === 'unavailable' || s.statusKey === 'closed') return 'closed'
  if (s.publicAccess === true && (s.statusKey === 'review' || s.scopeReviewFlags?.length)) return 'scope_review'
  return null
}

// 掩码判定是否营业；有明确分钟范围时，只计入每小时的实际重叠部分（含跨夜）。
function openingFractions(s, excluded) {
  // 公开不代表全天营业，不使用实况卡在完全缺时刻时的 24h 显示兜底。
  const mask = parseOpeningHoursMask({ ...s, publicAccess: excluded ? false : null })
  const range = openingMinuteRange(s.openingHours)
  const hours = mask.hours.map((open, hour) => {
    if (open !== true) return open === false ? 0 : null
    if (!range || range.startMin === range.endMin) return 1
    const { startMin, endMin } = range
    const start = hour * 60
    const overlap = (a, b) => Math.max(0, Math.min(start + 60, b) - Math.max(start, a))
    if (endMin > startMin) return overlap(startMin, endMin) / 60
    return (overlap(startMin, 1440) + overlap(0, endMin)) / 60
  })
  return { hours, known: mask.known, isWindowInferred: mask.isWindowInferred }
}

function sumKnown(values) {
  if (values.some(value => value === null)) return null
  return values.reduce((sum, value) => sum + value, 0)
}

/** S_j = 有效枪数 × 时段营业占比 × 可靠度 × 单枪时段周转量。全程不舍入。 */
export function computeStationServiceCapacity(station, {
  dayType = 'weekday', timePeriod = 'morning', reliabilityFactor, longReliabilityById,
  utilizationFactor = DEFAULT_UTILIZATION_FACTOR,
} = {}) {
  const s = stationFields(station)
  const missingFields = []
  const excluded = exclusionReason(s)
  const { hours, known, isWindowInferred } = openingFractions(s, excluded)
  if (typeof s.publicAccess !== 'boolean' && !excluded) missingFields.push('publicAccess')
  if (!known) missingFields.push('openingHours')

  let effectiveGuns = nonNegative(s.effectiveGuns)
  const gunCount = nonNegative(s.gunCount)
  let availabilityRate = fraction(s.availabilityRate)
  const estimateGuns = s.effectiveGuns == null && gunCount !== null
  if (effectiveGuns === null) missingFields.push('effectiveGuns')
  if (estimateGuns) {
    if (availabilityRate === null) missingFields.push('availabilityRate')
    if (s.availabilityRate == null) availabilityRate = NEUTRAL_AVAILABILITY_RATE
    if (availabilityRate !== null) effectiveGuns = gunCount * availabilityRate
  } else if (effectiveGuns === null && gunCount === null) {
    missingFields.push('gunCount')
  }

  const dcGuns = nonNegative(s.dcGuns)
  const acGuns = nonNegative(s.acGuns)
  const simultaneousFactor = fraction(s.simultaneousFactor)
  const installedPowerKw = nonNegative(s.installedPowerKw)
  const siteCapacityLimitKw = nonNegative(s.siteCapacityLimitKw)
  const utilization = fraction(utilizationFactor)
  const rawReliability = reliabilityFactor ?? longReliabilityById?.[s.id] ?? 1
  const reliability = Number.isFinite(rawReliability) ? Math.min(1, Math.max(0.2, rawReliability)) : null
  const factors = {
    dcGuns, acGuns, simultaneousFactor, installedPowerKw, siteCapacityLimitKw,
    utilizationFactor: utilization, reliabilityFactor: reliability,
  }
  for (const [name, value] of Object.entries(factors)) {
    if (!Number.isFinite(value)) missingFields.push(name)
  }
  let powerLimitFactor = null
  if (installedPowerKw !== null && siteCapacityLimitKw !== null) {
    powerLimitFactor = installedPowerKw === 0 ? 0 : Math.min(1, siteCapacityLimitKw / installedPowerKw)
  }

  // 分别折算 DC/AC 单枪周转量再按枪数加权，不能用加权平均时长的倒数。
  // 有单枪额定功率时按功率与车端接收上限折算真实占桩时长；缺失时回退静态基准 35/90 分钟。
  const dcGunRatedKw = nonNegative(s.dcGunRatedKw)
  const acGunRatedKw = nonNegative(s.acGunRatedKw)
  const dcServiceMinutes = estimateDcServiceMinutes(dcGunRatedKw)
  const acServiceMinutes = estimateAcServiceMinutes(acGunRatedKw)
  const powerAwareTurnover = (dcGunRatedKw !== null && dcGunRatedKw > 0) || (acGunRatedKw !== null && acGunRatedKw > 0)

  const totalGuns = sumKnown([dcGuns, acGuns])
  const dcShare = totalGuns > 0 ? dcGuns / totalGuns : null
  const acShare = totalGuns > 0 ? acGuns / totalGuns : null
  const dcEffectiveGuns = effectiveGuns !== null && dcShare !== null ? effectiveGuns * dcShare : null
  const acEffectiveGuns = effectiveGuns !== null && acShare !== null ? effectiveGuns * acShare : null
  if (totalGuns === 0 && effectiveGuns > 0) missingFields.push('gunMix')

  let vehiclesPerDcGun = null
  let vehiclesPerAcGun = null
  let vehiclesPerGun = null
  if (totalGuns > 0 && utilization !== null && simultaneousFactor !== null && powerLimitFactor !== null) {
    const commonFactor = PERIOD_HOURS * 60 * utilization * simultaneousFactor * powerLimitFactor
    vehiclesPerDcGun = (1 / dcServiceMinutes) * commonFactor
    vehiclesPerAcGun = (1 / acServiceMinutes) * commonFactor
    vehiclesPerGun = dcShare * vehiclesPerDcGun + acShare * vehiclesPerAcGun
  }

  // S04 没有分日型的营业表；日型只标识情景，可靠度由调用方按情景传入。
  function channelCapacityForHours(open, channelGuns, channelVehiclesPerGun) {
    if (open === 0 || channelGuns === 0 || effectiveGuns === 0) return 0
    if (s.publicAccess !== true || open === null || channelGuns === null
      || channelVehiclesPerGun === null || reliability === null) return null
    return channelGuns * (open / PERIOD_HOURS) * reliability * channelVehiclesPerGun
  }
  function capacityForHours(open) {
    if (open === 0 || effectiveGuns === 0) return 0
    if (s.publicAccess !== true || open === null || effectiveGuns === null
      || vehiclesPerGun === null || reliability === null) return null
    return effectiveGuns * (open / PERIOD_HOURS) * reliability * vehiclesPerGun
  }
  const hourlyCapacityVehicles = hours.map(capacityForHours)
  const { startHour, endHour } = getTimePeriodHourRange(timePeriod)
  const validPeriod = Object.hasOwn(TIME_PERIOD_LABELS, timePeriod)
  if (!validPeriod) missingFields.push('timePeriod')
  const openHours = validPeriod ? sumKnown(hours.slice(startHour, endHour + 1)) : null
  const capacityVehicles = validPeriod ? capacityForHours(openHours) : null
  const dcCapacityVehicles = validPeriod ? channelCapacityForHours(openHours, dcEffectiveGuns, vehiclesPerDcGun) : null
  const acCapacityVehicles = validPeriod ? channelCapacityForHours(openHours, acEffectiveGuns, vehiclesPerAcGun) : null
  // 真实上限仅剥离规划利用率缓冲，严格保留配变限容、同时系数、可靠度与封枪折减；
  // 绝不回写 capacityVehicles 或需求缺口真源。utilization <= 0 或缺失时保持 null（严守 null ≠ 0）。
  const toMaxCap = value => (
    value !== null && Number.isFinite(value) && utilization !== null && utilization > 0
      ? value / utilization
      : null
  )
  const maxCapacityVehicles = toMaxCap(capacityVehicles)
  const dcMaxCapacityVehicles = toMaxCap(dcCapacityVehicles)
  const acMaxCapacityVehicles = toMaxCap(acCapacityVehicles)
  const dcInstalledPowerKw = dcGuns !== null && dcGunRatedKw !== null ? dcGuns * dcGunRatedKw : null
  const acInstalledPowerKw = acGuns !== null && acGunRatedKw !== null ? acGuns * acGunRatedKw : null
  let bottleneckType = 'none'
  if (excluded === 'closed') bottleneckType = 'full_sealed'
  else if (openHours === 0) bottleneckType = 'off_hours'
  else if (powerLimitFactor !== null && powerLimitFactor < 0.999) bottleneckType = 'power_limit'
  else if (availabilityRate !== null && availabilityRate < 0.85) bottleneckType = 'gun_sealed'

  return {
    stationId: s.id, dayType, timePeriod, capacityVehicles, dcCapacityVehicles, acCapacityVehicles,
    maxCapacityVehicles, dcMaxCapacityVehicles, acMaxCapacityVehicles,
    hourlyCapacityVehicles,
    bottleneckType,
    estimated: isWindowInferred || (estimateGuns && effectiveGuns !== null),
    missingFields,
    capacityBreakdown: {
      ...factors, gunCount, effectiveGuns, availabilityRate, dcShare, acShare,
      dcEffectiveGuns, acEffectiveGuns, dcGunRatedKw, acGunRatedKw,
      dcInstalledPowerKw, acInstalledPowerKw, powerAwareTurnover,
      effectiveGunsEstimated: estimateGuns && effectiveGuns !== null,
      dcServiceMinutes, acServiceMinutes,
      baselineDcServiceMinutes: DC_AVG_SERVICE_MINUTES,
      baselineAcServiceMinutes: AC_AVG_SERVICE_MINUTES,
      powerLimitFactor, vehiclesPerGun, vehiclesPerDcGun, vehiclesPerAcGun,
      openHours, isWindowInferred,
      openFraction: openHours === null ? null : openHours / PERIOD_HOURS,
      exclusionReason: excluded ?? (openHours === 0 ? 'off_hours' : null),
    },
  }
}

/** 从 00:00 起的 24 项辆/小时，非营业为 0，无法核算为 null。 */
export function computeStationHourlyCapacity(station, options) {
  return computeStationServiceCapacity(station, options).hourlyCapacityVehicles
}

/** 全区总量不把缺数站当零；部分已知量单列，不能用来冒充完整供给。 */
export function computeDistrictServiceCapacity(stations, options = {}) {
  const loaded = Array.isArray(stations)
  const stationCapacities = loaded ? stations.map(s => computeStationServiceCapacity(s, options)) : []
  const known = stationCapacities.filter(row => row.capacityVehicles !== null)
  const unknownStationCount = stationCapacities.length - known.length
  const knownCapacityVehicles = known.reduce((sum, row) => sum + row.capacityVehicles, 0)
  const knownDcCapacityVehicles = known.reduce((sum, row) => sum + (row.dcCapacityVehicles ?? 0), 0)
  const knownAcCapacityVehicles = known.reduce((sum, row) => sum + (row.acCapacityVehicles ?? 0), 0)
  return {
    stationCapacities, unknownStationCount,
    estimatedStationCount: stationCapacities.filter(row => row.estimated).length,
    knownCapacityVehicles: known.length ? knownCapacityVehicles : null,
    knownDcCapacityVehicles: known.length ? knownDcCapacityVehicles : null,
    knownAcCapacityVehicles: known.length ? knownAcCapacityVehicles : null,
    totalCapacityVehicles: loaded && !unknownStationCount ? knownCapacityVehicles : null,
    totalDcCapacityVehicles: loaded && !unknownStationCount ? knownDcCapacityVehicles : null,
    totalAcCapacityVehicles: loaded && !unknownStationCount ? knownAcCapacityVehicles : null,
    hourlyCapacityVehicles: Array.from({ length: 24 }, (_, hour) => loaded
      ? sumKnown(stationCapacities.map(row => row.hourlyCapacityVehicles[hour])) : null),
  }
}
