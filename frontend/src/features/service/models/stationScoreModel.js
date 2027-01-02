// 单站服务能力综合打分只读模型（熵权法 + TOPSIS）：
// - 零 Vue / DOM 依赖，不修改底层供需、容量或排队计算口径；
// - 按「服务效率（单枪主力功率、运行可靠度、估算平均等待时间）+ 服务感知（有效可用枪数、拥挤负荷率、充电服务费）」
//   两大维 6 项指标计算客观权重与相对贴近度（0~100 分）；
// - 严格守住 null ≠ 0：缺任意核心指标或当前时段闭站/停服的站点标记 status: 'insufficient_data'、score: null，
//   不参与熵权计算与排名；常数列（max === min）置 w_j = 0，约定 0·ln0 = 0，杜绝 NaN 与除零。

import { hourToTimePeriod } from '../../map/models/gridDemand.js'
import { normalizeHourIndex } from './serviceHourlyCurve.js'
import { applyOperationalImpactToQueue, estimateQueueWaitMinutes } from './serviceQueueModel.js'
import { modulateStationHourlyLoadPct, stationLoadAtHour } from './serviceStationLoad.js'
import { parseOpeningHoursMask } from './serviceStationProfile.js'

const RANGE_EPS = 1e-12
const GAP_EPS = 1e-9

export const SCORE_CHANNELS = Object.freeze([
  Object.freeze({ key: 'all', label: '全部站点' }),
  Object.freeze({ key: 'dc', label: '快充通道' }),
  Object.freeze({ key: 'ac', label: '慢充通道' }),
])

export const SCORE_METRICS = Object.freeze([
  Object.freeze({
    key: 'powerKw',
    label: '单枪主力功率',
    shortLabel: '单枪功率',
    dimension: 'efficiency',
    dimensionLabel: '服务效率',
    direction: 'positive',
    unit: 'kW',
    bottleneckLabel: '单枪功率偏低',
  }),
  Object.freeze({
    key: 'reliability',
    label: '运行可靠度',
    shortLabel: '运行可靠度',
    dimension: 'efficiency',
    dimensionLabel: '服务效率',
    direction: 'positive',
    unit: '%',
    bottleneckLabel: '运行可靠度偏低',
  }),
  Object.freeze({
    key: 'waitMinutes',
    label: '估算平均等待时间',
    shortLabel: '排队等候',
    dimension: 'efficiency',
    dimensionLabel: '服务效率',
    direction: 'negative',
    unit: '分钟',
    bottleneckLabel: '排队偏长',
  }),
  Object.freeze({
    key: 'effectiveGuns',
    label: '有效可用枪数',
    shortLabel: '有效枪数',
    dimension: 'perception',
    dimensionLabel: '服务感知',
    direction: 'positive',
    unit: '枪',
    bottleneckLabel: '可用枪数偏少',
  }),
  Object.freeze({
    key: 'loadPct',
    label: '拥挤负荷率',
    shortLabel: '拥挤负荷',
    dimension: 'perception',
    dimensionLabel: '服务感知',
    direction: 'negative',
    unit: '%',
    bottleneckLabel: '拥挤负荷偏高',
  }),
  Object.freeze({
    key: 'serviceFee',
    label: '充电服务费',
    shortLabel: '服务费',
    dimension: 'perception',
    dimensionLabel: '服务感知',
    direction: 'negative',
    unit: '元/度',
    bottleneckLabel: '服务费偏高',
  }),
])

export const SCORE_GRADES = Object.freeze([
  Object.freeze({ code: 'A', label: '优秀', minScore: 75, tone: 'good' }),
  Object.freeze({ code: 'B', label: '良好', minScore: 55, tone: 'normal' }),
  Object.freeze({ code: 'C', label: '一般', minScore: 35, tone: 'warn' }),
  Object.freeze({ code: 'D', label: '偏弱', minScore: 0, tone: 'danger' }),
])

function hasOwn(obj, key) {
  return obj != null && Object.prototype.hasOwnProperty.call(obj, key)
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function toNonNegativeOrNull(value) {
  const num = toFiniteNumber(value)
  return num !== null && num >= 0 ? num : null
}

function toPositiveOrNull(value) {
  const num = toFiniteNumber(value)
  return num !== null && num > 0 ? num : null
}

function toUnitFractionOrNull(value) {
  const num = toFiniteNumber(value)
  return num !== null && num >= 0 && num <= 1 ? num : null
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function normalizeChannel(channel) {
  if (channel === 'dc' || channel === 'ac') return channel
  return 'all'
}

function getChannelLabel(channel) {
  const hit = SCORE_CHANNELS.find(item => item.key === channel)
  return hit ? hit.label : '全部站点'
}

export function classifyScoreGrade(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null
  for (const grade of SCORE_GRADES) {
    if (score >= grade.minScore) return grade
  }
  return SCORE_GRADES[SCORE_GRADES.length - 1]
}

// 兼容结构化站点对象与原始 GeoJSON Feature / properties
function readStationSource(station) {
  if (!station || typeof station !== 'object') return {}
  return station.properties && typeof station.properties === 'object' ? station.properties : station
}

export function classifyStationChannel(station) {
  const s = readStationSource(station)
  if (s.channel === 'dc' || s.channel === 'ac' || s.channel === 'mixed') return s.channel
  const dcGuns = toNonNegativeOrNull(s.dcGuns ?? s.dc_guns)
  const acGuns = toNonNegativeOrNull(s.acGuns ?? s.ac_guns)
  if (dcGuns !== null || acGuns !== null) {
    const hasDc = (dcGuns ?? 0) > 0
    const hasAc = (acGuns ?? 0) > 0
    if (hasDc && hasAc) return 'mixed'
    if (hasDc) return 'dc'
    if (hasAc) return 'ac'
  }
  const acDcText = String(s.acDcType ?? s.ac_dc_type ?? '').toUpperCase()
  const hasDcText = acDcText.includes('DC') || acDcText.includes('直流')
  const hasAcText = acDcText.includes('AC') || acDcText.includes('交流')
  if (hasDcText && hasAcText) return 'mixed'
  if (hasDcText) return 'dc'
  if (hasAcText) return 'ac'
  if (s.chargeType === 'fast' || s.charge_type === 'fast') return 'dc'
  if (s.chargeType === 'regular' || s.charge_type === 'regular') return 'ac'
  return 'unknown'
}

export function stationMatchesChannel(station, channel = 'all') {
  const target = normalizeChannel(channel)
  if (target === 'all') return true
  const stChannel = classifyStationChannel(station)
  if (target === 'dc') return stChannel === 'dc' || stChannel === 'mixed'
  if (target === 'ac') return stChannel === 'ac' || stChannel === 'mixed'
  return true
}

function detectSimulatedFields(s) {
  const rawList = Array.isArray(s.simulatedFields)
    ? s.simulatedFields
    : (Array.isArray(s.simulated_fields) ? s.simulated_fields : [])
  const fields = rawList.map(item => String(item || '').trim()).filter(Boolean)
  const flag = Boolean(s.isSimulated ?? s.is_simulated ?? s.hasSimulatedField ?? s.serviceFeeSimulated)
  const hasSimulatedField = flag || fields.length > 0
  return { hasSimulatedField, simulatedFields: fields }
}

function resolveOpenState(s, ops, activeHour) {
  if (ops?.fullStationSealed) {
    return { isOpen: false, reason: '全站封锁' }
  }
  if (s.isOpen === false || s.closed === true) {
    return { isOpen: false, reason: '当前时段闭站' }
  }
  if (s.statusKey === 'unavailable' || s.publicAccess === false || s.public_access === false) {
    return { isOpen: false, reason: s.accessPolicy || s.access_policy || '暂停开放' }
  }
  const openingHours = s.openingHours ?? s.opening_hours
  const dailyOpenHours = toFiniteNumber(s.dailyOpenHours ?? s.daily_open_hours)
  const publicAccess = typeof s.publicAccess === 'boolean'
    ? s.publicAccess
    : (typeof s.public_access === 'boolean' ? s.public_access : null)
  if (openingHours === '暂停开放' || dailyOpenHours === 0) {
    return { isOpen: false, reason: '暂停开放' }
  }
  if (activeHour !== null && activeHour !== undefined) {
    const safeHour = normalizeHourIndex(activeHour)
    const mask = parseOpeningHoursMask({ openingHours, dailyOpenHours, publicAccess })
    if (mask.known && mask.hours[safeHour] === false) {
      return { isOpen: false, reason: '当前时段闭站' }
    }
  }
  return { isOpen: true, reason: null }
}

function extractPowerKw(s, channel) {
  if (hasOwn(s, 'powerKw')) {
    return toPositiveOrNull(s.powerKw)
  }
  const dcGuns = toNonNegativeOrNull(s.dcGuns ?? s.dc_guns)
  const acGuns = toNonNegativeOrNull(s.acGuns ?? s.ac_guns)
  const dcRatedKw = toPositiveOrNull(s.dcGunRatedKw ?? s.dc_gun_rated_kw)
  const acRatedKw = toPositiveOrNull(s.acGunRatedKw ?? s.ac_gun_rated_kw)
  const maxGunPowerKw = toPositiveOrNull(s.maxGunPowerKw ?? s.max_gun_power_kw)

  if (channel === 'dc') {
    if (dcRatedKw !== null) return dcRatedKw
    return !(acGuns > 0) ? maxGunPowerKw : null
  }
  if (channel === 'ac') {
    if (acRatedKw !== null) return acRatedKw
    return !(dcGuns > 0) ? maxGunPowerKw : null
  }
  if ((dcGuns ?? 0) > 0 && dcRatedKw !== null) return dcRatedKw
  if ((acGuns ?? 0) > 0 && acRatedKw !== null) return acRatedKw
  return maxGunPowerKw
}

// 运行可靠度复用站点基础可用率 / 历史设备可靠度（0~100），严格不与实时封枪比例重复扣减。
function extractReliability(s, stationId, { ops, reliabilityScores, reliabilityById }) {
  if (hasOwn(s, 'reliability')) {
    const explicit = toNonNegativeOrNull(s.reliability)
    if (explicit === null) return null
    const pct = explicit > 0 && explicit <= 1 ? explicit * 100 : explicit
    return Number(clamp(pct, 0, 100).toFixed(2))
  }

  const relScore = reliabilityScores?.[stationId] ?? ops?.reliability ?? null
  const longFactor = toUnitFractionOrNull(reliabilityById?.[stationId])
  const availRate = toUnitFractionOrNull(s.availabilityRate ?? s.availability_rate)

  if (availRate !== null) {
    let histFactor = 1
    if (longFactor !== null && longFactor < 1) {
      histFactor = longFactor
    } else if (relScore && !relScore.insufficient && Number.isFinite(relScore.factor) && relScore.factor < 1) {
      histFactor = clamp(relScore.factor, 0.2, 1)
    }
    return Number(clamp(availRate * 100 * histFactor, 0, 100).toFixed(2))
  }

  if (relScore && !relScore.insufficient && Number.isFinite(relScore.equipment)) {
    return Number(clamp(relScore.equipment, 0, 100).toFixed(2))
  }
  if (longFactor !== null) {
    return Number(clamp(longFactor * 100, 0, 100).toFixed(2))
  }
  return null
}

// 有效可用枪数扣减实时封枪（ops.sealedGuns），仅在此项体现封枪损失，不与可靠度重复扣减。
function extractEffectiveGuns(s, channel, ops) {
  const dcGuns = toNonNegativeOrNull(s.dcGuns ?? s.dc_guns)
  const acGuns = toNonNegativeOrNull(s.acGuns ?? s.ac_guns)
  const gunCount = toNonNegativeOrNull(s.gunCount ?? s.gun_count)
  const hasSplit = dcGuns !== null || acGuns !== null
  const totalGuns = hasSplit ? (dcGuns ?? 0) + (acGuns ?? 0) : gunCount
  const availRate = toUnitFractionOrNull(s.availabilityRate ?? s.availability_rate)

  const hasExplicitEffective = hasOwn(s, 'effectiveGuns') || hasOwn(s, 'effective_guns')
  const rawEffective = toNonNegativeOrNull(s.effectiveGuns ?? s.effective_guns)

  let baseAll = null
  if (rawEffective !== null) {
    baseAll = rawEffective
  } else if (hasExplicitEffective && totalGuns === null) {
    return null
  } else if (totalGuns !== null) {
    baseAll = availRate !== null ? totalGuns * availRate : totalGuns
  }

  if (baseAll === null && channel === 'all') return null

  const sealedGuns = toNonNegativeOrNull(ops?.sealedGuns) ?? 0
  if (channel === 'dc') {
    if (dcGuns === null) {
      return baseAll !== null ? Number(Math.max(0, baseAll - sealedGuns).toFixed(2)) : null
    }
    const dcShare = totalGuns > 0 ? dcGuns / totalGuns : 1
    const baseDc = baseAll !== null ? baseAll * dcShare : (availRate !== null ? dcGuns * availRate : dcGuns)
    const sealedDc = sealedGuns * dcShare
    return Number(Math.max(0, baseDc - sealedDc).toFixed(2))
  }

  if (channel === 'ac') {
    if (acGuns === null) {
      return baseAll !== null ? Number(Math.max(0, baseAll - sealedGuns).toFixed(2)) : null
    }
    const acShare = totalGuns > 0 ? acGuns / totalGuns : 1
    const baseAc = baseAll !== null ? baseAll * acShare : (availRate !== null ? acGuns * availRate : acGuns)
    const sealedAc = sealedGuns * acShare
    return Number(Math.max(0, baseAc - sealedAc).toFixed(2))
  }

  return Number(Math.max(0, baseAll - sealedGuns).toFixed(2))
}

function toPhysicalLoadPct(planLoadPct, planCap, maxCap) {
  if (planLoadPct === null) return null
  if (typeof planCap === 'number' && planCap > 0 && typeof maxCap === 'number' && maxCap > 0) {
    return Number((planLoadPct * (planCap / maxCap)).toFixed(2))
  }
  return Number((planLoadPct * 0.65).toFixed(2))
}

function resolveChannelPeriodPlanLoad({
  rawChannelLoad,
  periodField,
  isAllPeriodLocked,
  activePeriod,
  loadRow,
  hourlyDemandVehicles,
  safeHour,
  fallbackPlanLoad,
}) {
  if (isAllPeriodLocked) {
    const pRow = loadRow?.periodSummary?.[activePeriod]
    const pVal = toNonNegativeOrNull(pRow?.[periodField])
    if (pVal !== null) return pVal
    return toNonNegativeOrNull(rawChannelLoad) ?? fallbackPlanLoad
  }
  const baseVal = toNonNegativeOrNull(rawChannelLoad)
  if (baseVal === null) return fallbackPlanLoad
  if (Array.isArray(hourlyDemandVehicles) && hourlyDemandVehicles.length >= 24 && Array.isArray(loadRow?.hourlyCapacityVehicles)) {
    const modulated = modulateStationHourlyLoadPct(baseVal, loadRow.hourlyCapacityVehicles, safeHour, hourlyDemandVehicles)
    if (typeof modulated === 'number' && Number.isFinite(modulated)) return modulated
  }
  return baseVal
}

// 拥挤负荷率：优先复用路网物理运行占用率（不含 0.65 规划缓冲），退化时使用规划负荷率并显式注明口径。
function extractLoadMetrics(s, stationId, { channel, stationLoads, activeHour, districtLoadPct }) {
  if (hasOwn(s, 'loadPct')) {
    const direct = toNonNegativeOrNull(s.loadPct)
    return {
      loadPct: direct,
      planLoadPct: direct,
      allocatedVehicles: null,
      capacityVehicles: null,
      basis: direct !== null ? 'direct' : null,
      basisLabel: direct !== null ? '站点负荷率' : null,
    }
  }
  if (hasOwn(s, 'physLoadPct')) {
    const directPhys = toNonNegativeOrNull(s.physLoadPct)
    return {
      loadPct: directPhys,
      planLoadPct: directPhys,
      allocatedVehicles: null,
      capacityVehicles: null,
      basis: directPhys !== null ? 'physical' : null,
      basisLabel: directPhys !== null ? '物理运行占用率（不含 0.65 规划缓冲）' : null,
    }
  }

  if (!stationLoads) {
    return {
      loadPct: null,
      planLoadPct: null,
      allocatedVehicles: null,
      capacityVehicles: null,
      basis: null,
      basisLabel: null,
    }
  }

  const safeHour = normalizeHourIndex(activeHour ?? 9)
  const activePeriod = hourToTimePeriod(safeHour)
  const isAllPeriodLocked = Boolean(stationLoads.isAllPeriodLocked || stationLoads.timePeriod === 'all')
  const activePeriodLoads = stationLoads.timePeriod === activePeriod
    ? stationLoads
    : (stationLoads.periodLoadsByPeriod?.[activePeriod] || stationLoads)
  const loadRow = activePeriodLoads?.byId?.get(stationId) || stationLoads.byId?.get(stationId) || null
  const stationPlanLoad = toNonNegativeOrNull(
    stationLoadAtHour(stationLoads, stationId, safeHour, districtLoadPct).loadPct,
  )
  const hourlyDemandVehicles = stationLoads.hourlyDemandVehicles || activePeriodLoads?.hourlyDemandVehicles || null

  const isNetwork = activePeriodLoads?.source === 'network' || stationLoads.source === 'network' || isAllPeriodLocked
  if (!isNetwork) {
    return {
      loadPct: stationPlanLoad,
      planLoadPct: stationPlanLoad,
      allocatedVehicles: null,
      capacityVehicles: loadRow?.capacityVehicles ?? null,
      basis: stationPlanLoad !== null ? 'planning' : null,
      basisLabel: stationPlanLoad !== null ? '规划负荷率（全区均值 · 待路网矩阵）' : null,
    }
  }

  let planLoadPct = stationPlanLoad
  let physLoadPct = null
  if (channel === 'dc') {
    planLoadPct = resolveChannelPeriodPlanLoad({
      rawChannelLoad: loadRow?.dcLoadPct,
      periodField: 'dcLoadPct',
      isAllPeriodLocked,
      activePeriod,
      loadRow,
      hourlyDemandVehicles,
      safeHour,
      fallbackPlanLoad: stationPlanLoad,
    })
    physLoadPct = toPhysicalLoadPct(planLoadPct, loadRow?.dcCapacityVehicles, loadRow?.dcMaxCapacityVehicles)
  } else if (channel === 'ac') {
    planLoadPct = resolveChannelPeriodPlanLoad({
      rawChannelLoad: loadRow?.acLoadPct,
      periodField: 'acLoadPct',
      isAllPeriodLocked,
      activePeriod,
      loadRow,
      hourlyDemandVehicles,
      safeHour,
      fallbackPlanLoad: stationPlanLoad,
    })
    physLoadPct = toPhysicalLoadPct(planLoadPct, loadRow?.acCapacityVehicles, loadRow?.acMaxCapacityVehicles)
  } else {
    const pRow = isAllPeriodLocked ? loadRow?.periodSummary?.[activePeriod] : null
    if (typeof pRow?.physLoadPct === 'number' && Number.isFinite(pRow.physLoadPct)) {
      physLoadPct = Number(pRow.physLoadPct.toFixed(2))
    } else {
      physLoadPct = toPhysicalLoadPct(planLoadPct, loadRow?.capacityVehicles, loadRow?.maxCapacityVehicles)
    }
  }

  const resolved = physLoadPct ?? planLoadPct
  const basis = physLoadPct !== null ? 'physical' : (planLoadPct !== null ? 'planning' : null)
  const basisLabel = basis === 'physical'
    ? '物理运行占用率（不含 0.65 规划缓冲）'
    : (basis === 'planning' ? '规划负荷率（含 0.65 稳妥缓冲）' : null)

  return {
    loadPct: resolved,
    planLoadPct,
    allocatedVehicles: activePeriodLoads?.source === 'network' ? (loadRow?.allocatedVehicles ?? null) : null,
    capacityVehicles: loadRow?.capacityVehicles ?? null,
    basis,
    basisLabel,
  }
}

// 估算平均等待时间复用 serviceQueueModel.js，优先读取未截断的 rawEstimatedMinutes 以保证超载区严格单调。
function extractWaitMinutes(s, { channel, loadInfo, effectiveGuns, ops }) {
  if (hasOwn(s, 'waitMinutes')) {
    return toNonNegativeOrNull(s.waitMinutes)
  }
  const planLoadPct = loadInfo.planLoadPct
  if (planLoadPct === null) return null

  const dcGuns = toNonNegativeOrNull(s.dcGuns ?? s.dc_guns)
  const acGuns = toNonNegativeOrNull(s.acGuns ?? s.ac_guns)
  const gunCount = toNonNegativeOrNull(s.gunCount ?? s.gun_count)
  const dcGunRatedKw = toPositiveOrNull(s.dcGunRatedKw ?? s.dc_gun_rated_kw)
  const acGunRatedKw = toPositiveOrNull(s.acGunRatedKw ?? s.ac_gun_rated_kw)

  let qDcGuns = dcGuns
  let qAcGuns = acGuns
  if (channel === 'dc' && dcGuns !== null) {
    qDcGuns = dcGuns
    qAcGuns = 0
  } else if (channel === 'ac' && acGuns !== null) {
    qDcGuns = 0
    qAcGuns = acGuns
  } else if (dcGuns === null && acGuns === null) {
    qDcGuns = gunCount ?? effectiveGuns
    qAcGuns = 0
  }

  const baseQueue = estimateQueueWaitMinutes({
    isOpen: true,
    statusKey: s.statusKey || 'available',
    accessPolicy: s.accessPolicy ?? s.access_policy ?? null,
    currentLoadPct: planLoadPct,
    dcGuns: qDcGuns,
    acGuns: qAcGuns,
    effectiveGuns,
    dcGunRatedKw,
    acGunRatedKw,
    allocatedVehicles: loadInfo.allocatedVehicles,
    capacityVehicles: loadInfo.capacityVehicles,
  })
  const finalQueue = applyOperationalImpactToQueue(baseQueue, {
    ops,
    effectiveLoadPct: planLoadPct,
  })
  return toNonNegativeOrNull(finalQueue?.rawEstimatedMinutes ?? finalQueue?.estimatedMinutes)
}

function extractServiceFee(s) {
  if (hasOwn(s, 'serviceFee')) return toNonNegativeOrNull(s.serviceFee)
  if (hasOwn(s, 'serviceFeeCnyKwh')) return toNonNegativeOrNull(s.serviceFeeCnyKwh)
  if (hasOwn(s, 'service_fee_cny_kwh')) return toNonNegativeOrNull(s.service_fee_cny_kwh)
  return null
}

function formatMetricDisplayValue(metricKey, value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  switch (metricKey) {
    case 'powerKw':
      return `${Math.round(value)} kW`
    case 'reliability':
      return `${value.toFixed(1)}%`
    case 'waitMinutes':
      return value === 0 ? '免排队 (0 分)' : `${value.toFixed(1)} 分`
    case 'effectiveGuns':
      return `${Number(value.toFixed(1))} 枪`
    case 'loadPct':
      return `${value.toFixed(1)}%`
    case 'serviceFee':
      return `${value.toFixed(2)} 元/度`
    default:
      return String(value)
  }
}

function resolveDatasetLoadBasis(validRows) {
  const bases = new Set(validRows.map(row => row.loadBasis).filter(Boolean))
  if (bases.size === 0) return { loadBasis: 'none', loadBasisLabel: '暂无负荷口径' }
  if (bases.size === 1) {
    const only = [...bases][0]
    const sample = validRows.find(row => row.loadBasis === only)
    return { loadBasis: only, loadBasisLabel: sample?.loadBasisLabel || '站点负荷率' }
  }
  return { loadBasis: 'mixed', loadBasisLabel: '物理运行占用率 / 规划负荷率混合口径' }
}

/**
 * 计算单站服务能力客观综合评分（极值归一化 + 熵权法 + TOPSIS）。
 * 严守 null ≠ 0：缺任一核心指标或闭站/停服站点不参与权重与排名，返回 status: 'insufficient_data', score: null。
 */
export function scoreStations(stations = [], {
  channel = 'all',
  stationLoads = null,
  operationalImpact = null,
  reliabilityScores = null,
  reliabilityById = null,
  activeHour = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  districtLoadPct = null,
  topN = 10,
} = {}) {
  const activeChannel = normalizeChannel(channel)
  const list = Array.isArray(stations) ? stations : []
  const safeTopN = Math.max(1, Math.floor(Number(topN) || 10))
  const opsById = operationalImpact?.stationImpactsById || {}

  const prepared = []
  const validRows = []
  let channelMatchedCount = 0

  for (let idx = 0; idx < list.length; idx += 1) {
    const station = list[idx]
    const s = readStationSource(station)
    const stationId = String(s.id ?? s.source_id ?? `station_${idx}`)
    const stationName = String(s.name || stationId)
    const stChannel = classifyStationChannel(station)
    const { hasSimulatedField, simulatedFields } = detectSimulatedFields(s)

    if (!stationMatchesChannel(station, activeChannel)) {
      prepared.push({
        stationId,
        stationName,
        station,
        channel: stChannel,
        status: 'out_of_channel',
        excludeReason: '非当前通道',
        missingMetrics: [],
        hasSimulatedField,
        simulatedFields,
        loadBasis: null,
        loadBasisLabel: null,
        rawMetrics: null,
      })
      continue
    }

    channelMatchedCount += 1
    const ops = opsById[stationId] || opsById[s.id] || null
    const openState = resolveOpenState(s, ops, activeHour)

    const powerKw = extractPowerKw(s, activeChannel)
    const reliability = extractReliability(s, stationId, { ops, reliabilityScores, reliabilityById })
    const effectiveGuns = extractEffectiveGuns(s, activeChannel, ops)
    const loadInfo = extractLoadMetrics(s, stationId, {
      channel: activeChannel,
      stationLoads,
      activeHour,
      districtLoadPct,
    })
    const waitMinutes = openState.isOpen
      ? extractWaitMinutes(s, { channel: activeChannel, loadInfo, effectiveGuns, ops })
      : null
    const serviceFee = extractServiceFee(s)

    const rawMetrics = {
      powerKw,
      reliability,
      waitMinutes,
      effectiveGuns,
      loadPct: openState.isOpen ? loadInfo.loadPct : null,
      serviceFee,
    }

    const missingMetrics = SCORE_METRICS
      .filter(metric => rawMetrics[metric.key] === null)
      .map(metric => metric.key)

    if (!openState.isOpen || missingMetrics.length > 0) {
      prepared.push({
        stationId,
        stationName,
        station,
        channel: stChannel,
        status: 'insufficient_data',
        excludeReason: !openState.isOpen ? openState.reason : '缺少核心指标',
        missingMetrics,
        hasSimulatedField,
        simulatedFields,
        loadBasis: loadInfo.basis,
        loadBasisLabel: loadInfo.basisLabel,
        rawMetrics,
      })
      continue
    }

    const row = {
      stationId,
      stationName,
      station,
      channel: stChannel,
      status: 'scored',
      excludeReason: null,
      missingMetrics: [],
      hasSimulatedField,
      simulatedFields,
      loadBasis: loadInfo.basis,
      loadBasisLabel: loadInfo.basisLabel,
      rawMetrics,
    }
    prepared.push(row)
    validRows.push(row)
  }

  // 1. 极值归一化 + 熵权法（仅对有效参评站点计算）
  const m = validRows.length
  const metricStats = {}
  const normalizedByMetric = {}
  const rawDivergence = {}
  let divergenceSum = 0

  for (const metric of SCORE_METRICS) {
    const key = metric.key
    if (m === 0) {
      metricStats[key] = { min: null, max: null, isConstant: true, entropy: 1, divergence: 0, weight: 0 }
      normalizedByMetric[key] = []
      rawDivergence[key] = 0
      continue
    }

    let min = Infinity
    let max = -Infinity
    for (let i = 0; i < m; i += 1) {
      const val = validRows[i].rawMetrics[key]
      if (val < min) min = val
      if (val > max) max = val
    }

    const span = max - min
    const isConstant = m <= 1 || !Number.isFinite(span) || Math.abs(span) <= RANGE_EPS

    if (isConstant) {
      // 常数列无信息区分度：权重严格置 0，避免 0/0 与 NaN。
      normalizedByMetric[key] = new Array(m).fill(1)
      metricStats[key] = { min, max, isConstant: true, entropy: 1, divergence: 0, weight: 0 }
      rawDivergence[key] = 0
      continue
    }

    const normValues = new Array(m)
    let normSum = 0
    for (let i = 0; i < m; i += 1) {
      const val = validRows[i].rawMetrics[key]
      const r = metric.direction === 'positive'
        ? (val - min) / span
        : (max - val) / span
      const clampedR = clamp(r, 0, 1)
      normValues[i] = clampedR
      normSum += clampedR
    }
    normalizedByMetric[key] = normValues

    // 约定 0·ln0 = 0；m >= 2 且非全等列必有 normSum >= 1 > 0
    let entropy = 1
    if (normSum > RANGE_EPS && m > 1) {
      const invLnM = 1 / Math.log(m)
      let sumPLnP = 0
      for (let i = 0; i < m; i += 1) {
        const p = normValues[i] / normSum
        if (p > 0) {
          sumPLnP += p * Math.log(p)
        }
      }
      entropy = clamp(-invLnM * sumPLnP, 0, 1)
    }
    const divergence = Math.max(0, 1 - entropy)
    rawDivergence[key] = divergence
    divergenceSum += divergence
    metricStats[key] = { min, max, isConstant: false, entropy, divergence, weight: 0 }
  }

  const weights = {}
  const entropy = {}
  const hasDifferentiation = divergenceSum > RANGE_EPS
  let weightSum = 0

  for (const metric of SCORE_METRICS) {
    const key = metric.key
    const w = hasDifferentiation && !metricStats[key].isConstant
      ? rawDivergence[key] / divergenceSum
      : 0
    weights[key] = w
    entropy[key] = metricStats[key].entropy
    metricStats[key].weight = w
    weightSum += w
  }

  // 2. TOPSIS 正负理想解贴近度（0~100 分）与最大短板识别
  const scoredEntries = []
  for (let i = 0; i < m; i += 1) {
    const row = validRows[i]
    let dPlusSq = 0
    let dMinusSq = 0
    let maxGap = 0
    let bottleneckMetric = null
    let bottleneckNormGap = 0

    const metricDrafts = []
    for (const metric of SCORE_METRICS) {
      const key = metric.key
      const w = weights[key]
      const r = normalizedByMetric[key][i]
      const isConstant = metricStats[key].isConstant
      // 加权理想解 v_j^+ = w_j，负理想解 v_j^- = 0
      const gap = w * (1 - r)
      const gain = w * r
      dPlusSq += gap * gap
      dMinusSq += gain * gain

      if (w > 0 && gap > maxGap + GAP_EPS) {
        maxGap = gap
        bottleneckMetric = metric
        bottleneckNormGap = 1 - r
      }

      metricDrafts.push({
        key,
        label: metric.label,
        shortLabel: metric.shortLabel,
        dimension: metric.dimension,
        dimensionLabel: metric.dimensionLabel,
        direction: metric.direction,
        unit: metric.unit,
        rawValue: row.rawMetrics[key],
        displayValue: formatMetricDisplayValue(key, row.rawMetrics[key]),
        normalized: Number(r.toFixed(4)),
        weight: w,
        weightPct: Number((w * 100).toFixed(1)),
        gap: Number(gap.toFixed(4)),
        isConstant,
        isBottleneck: false,
      })
    }

    const dPlus = Math.sqrt(dPlusSq)
    const dMinus = Math.sqrt(dMinusSq)
    const denom = dPlus + dMinus
    const closeness = denom > RANGE_EPS ? clamp(dMinus / denom, 0, 1) : 0.5
    const rawScore = closeness * 100
    const score = Number(clamp(rawScore, 0, 100).toFixed(1))
    const grade = classifyScoreGrade(score)

    let mainBottleneck = null
    if (bottleneckMetric && maxGap > GAP_EPS) {
      const hit = metricDrafts.find(item => item.key === bottleneckMetric.key)
      if (hit) hit.isBottleneck = true
      mainBottleneck = {
        key: bottleneckMetric.key,
        label: bottleneckMetric.label,
        shortLabel: bottleneckMetric.shortLabel,
        dimension: bottleneckMetric.dimension,
        reason: bottleneckMetric.bottleneckLabel,
        text: `短板：${bottleneckMetric.bottleneckLabel}`,
        gap: Number(maxGap.toFixed(4)),
        normalizedGap: Number(bottleneckNormGap.toFixed(4)),
      }
    }

    scoredEntries.push({
      ...row,
      score,
      rawScore,
      closeness: Number(closeness.toFixed(6)),
      distancePositive: Number(dPlus.toFixed(6)),
      distanceNegative: Number(dMinus.toFixed(6)),
      rank: null,
      totalRanked: m,
      grade,
      mainBottleneck,
      displayMetrics: metricDrafts,
    })
  }

  // 3. 排序并写入名次（主序：rawScore 降序；并列按 stationId 稳定升序）
  const ranked = [...scoredEntries].sort((a, b) => (
    (b.rawScore - a.rawScore)
    || a.stationId.localeCompare(b.stationId, 'zh-CN')
  ))
  ranked.forEach((entry, idx) => {
    entry.rank = idx + 1
  })

  const scoredById = new Map(ranked.map(entry => [entry.stationId, entry]))
  const byId = new Map()
  const entries = prepared.map(row => {
    const scored = scoredById.get(row.stationId)
    if (scored) {
      byId.set(row.stationId, scored)
      return scored
    }
    const excludedEntry = {
      ...row,
      score: null,
      rawScore: null,
      closeness: null,
      distancePositive: null,
      distanceNegative: null,
      rank: null,
      totalRanked: m,
      grade: null,
      mainBottleneck: null,
      displayMetrics: SCORE_METRICS.map(metric => ({
        key: metric.key,
        label: metric.label,
        shortLabel: metric.shortLabel,
        dimension: metric.dimension,
        dimensionLabel: metric.dimensionLabel,
        direction: metric.direction,
        unit: metric.unit,
        rawValue: row.rawMetrics ? row.rawMetrics[metric.key] : null,
        displayValue: row.rawMetrics ? formatMetricDisplayValue(metric.key, row.rawMetrics[metric.key]) : '—',
        normalized: null,
        weight: weights[metric.key],
        weightPct: Number((weights[metric.key] * 100).toFixed(1)),
        gap: null,
        isConstant: Boolean(metricStats[metric.key]?.isConstant),
        isBottleneck: false,
      })),
    }
    byId.set(row.stationId, excludedEntry)
    return excludedEntry
  })

  const topStations = ranked.slice(0, safeTopN)
  const bottomStations = ranked.length > 0
    ? ranked.slice(Math.max(0, ranked.length - safeTopN)).reverse()
    : []
  const datasetBasis = resolveDatasetLoadBasis(validRows)

  return {
    channel: activeChannel,
    channelLabel: getChannelLabel(activeChannel),
    dayType,
    timePeriod,
    activeHour: activeHour !== null && activeHour !== undefined ? normalizeHourIndex(activeHour) : null,
    totalInputCount: list.length,
    channelMatchedCount,
    validCount: m,
    excludedCount: list.length - m,
    hasDifferentiation,
    hasSimulatedField: ranked.some(entry => entry.hasSimulatedField),
    loadBasis: datasetBasis.loadBasis,
    loadBasisLabel: datasetBasis.loadBasisLabel,
    metrics: SCORE_METRICS,
    weights,
    weightSum: Number(weightSum.toFixed(12)),
    entropy,
    metricStats,
    byId,
    entries,
    ranked,
    topStations,
    bottomStations,
  }
}
