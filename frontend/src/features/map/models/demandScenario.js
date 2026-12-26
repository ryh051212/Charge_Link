// 需求分析纯函数扩展模块（第五批）：
// 1. 24h 四类潮汐节律分型（全天高需型 / 白昼通勤型 / 夜间归家型 / 潮汐波动型），确定性零随机；
// 2. 独立 What-If 情景推演沙盘（严守与基线、服务页、选址页完全隔离，使用固定基线 P75 门槛，追踪由达标转红网格）。

import {
  DEFAULT_MIN_AC_FLOOR_RATIO,
  getGridHourlyDemandCurve,
  summarizeDemandServiceGaps,
} from './gridDemand.js'
import { computeDistrictServiceCapacity, DEFAULT_UTILIZATION_FACTOR } from '../../service/models/serviceCapacity.js'
import {
  computeDualChannelTwoStepAccess,
  DEFAULT_ACCESS_THRESHOLD_MIN,
  DEFAULT_HIGH_DEMAND_PERCENTILE,
  hasMatchingGridRoutes,
  scaleStationMinutesByGrid,
} from '../../service/models/twoStepAccess.js'

export const TEMPORAL_ARCHETYPE_META = Object.freeze({
  all_day_high: {
    key: 'all_day_high',
    label: '全天高需型',
    shortLabel: '全天高需',
    tone: 'danger',
    advice: '昼夜负荷持续高企，建议优先布局交直流混合站或大功率快充站。',
  },
  day_work_peak: {
    key: 'day_work_peak',
    label: '白昼通勤型',
    shortLabel: '白昼通勤',
    tone: 'accent',
    advice: '白天通勤与商办集中，建议以直流快充为主、辅以办公长停慢充。',
  },
  night_home_peak: {
    key: 'night_home_peak',
    label: '夜间归家型',
    shortLabel: '夜间归家',
    tone: 'indigo',
    advice: '夜间居住回流显著，优先补充社区 7kW 交流慢充桩承接过夜补能。',
  },
  tidal_idle: {
    key: 'tidal_idle',
    label: '潮汐波动型',
    shortLabel: '潮汐波动',
    tone: 'muted',
    advice: '峰谷波动较大或整体低负荷，建议配置有序充电或共享慢充位。',
  },
})

export const DEFAULT_WHAT_IF_PARAMS = Object.freeze({
  evMultiplier: 1,
  publicChargeFactor: 1,
  dcShareDeltaPct: 0,
})

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function normalizeWhatIfParams(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const evRaw = Number(src.evMultiplier)
  const pubRaw = Number(src.publicChargeFactor)
  const dcRaw = Number(src.dcShareDeltaPct)
  return {
    evMultiplier: Number.isFinite(evRaw) ? roundTo(clamp(evRaw, 0.8, 2.5), 2) : DEFAULT_WHAT_IF_PARAMS.evMultiplier,
    publicChargeFactor: Number.isFinite(pubRaw) ? roundTo(clamp(pubRaw, 0.7, 1.3), 2) : DEFAULT_WHAT_IF_PARAMS.publicChargeFactor,
    dcShareDeltaPct: Number.isFinite(dcRaw) ? Math.round(clamp(dcRaw, -20, 20)) : DEFAULT_WHAT_IF_PARAMS.dcShareDeltaPct,
  }
}

export function isWhatIfActive(params = null) {
  const norm = normalizeWhatIfParams(params)
  return (
    Math.abs(norm.evMultiplier - 1) > 1e-4
    || Math.abs(norm.publicChargeFactor - 1) > 1e-4
    || Math.abs(norm.dcShareDeltaPct) > 1e-4
  )
}

/**
 * 基于网格 24 小时需求曲线确定性识别四类潮汐节律分型。
 * 严守 null ≠ 0：无有效曲线或缺少 POI 构成时返回 null。
 */
export function classifyGridTemporalArchetype(
  gridDetail,
  {
    dayType = 'weekday',
    evTotalVehicles = null,
    vehicleScaleFactor = null,
    curve = null,
  } = {},
) {
  let hours = Array.isArray(curve?.hours) ? curve.hours : null
  if (!hours && gridDetail?.poisLoaded !== false && Array.isArray(gridDetail?.ownerScaleBreakdown) && gridDetail.ownerScaleBreakdown.length > 0) {
    const derived = getGridHourlyDemandCurve(gridDetail, dayType, { evTotalVehicles, vehicleScaleFactor })
    hours = Array.isArray(derived?.hours) ? derived.hours : null
  }
  if (!hours || hours.length < 24) return null

  const values = hours.slice(0, 24).map(h => {
    const v = Number(h?.totalVehicles ?? h?.totalHundreds ?? h)
    return Number.isFinite(v) && v >= 0 ? v : null
  })
  if (values.some(v => v === null)) return null

  let daySum = 0
  let nightSum = 0
  let peakVal = -1
  let peakHour = 0
  let troughVal = Infinity
  for (let h = 0; h < 24; h += 1) {
    const v = values[h]
    if (h >= 7 && h <= 18) daySum += v
    else nightSum += v
    if (v > peakVal) {
      peakVal = v
      peakHour = h
    }
    if (v < troughVal) troughVal = v
  }

  const total = daySum + nightSum
  if (total <= 1e-6) {
    return {
      ...TEMPORAL_ARCHETYPE_META.tidal_idle,
      daySharePct: 0,
      nightSharePct: 0,
      peakHour,
      peakToMean: 0,
    }
  }

  const mean = total / 24
  const dayShare = daySum / total
  const nightShare = nightSum / total
  const peakToMean = mean > 1e-9 ? peakVal / mean : 0
  const troughToPeak = peakVal > 1e-9 ? troughVal / peakVal : 0

  let archetypeKey = 'tidal_idle'
  if (dayShare > 0.55) {
    archetypeKey = 'day_work_peak'
  } else if (nightShare > 0.55) {
    archetypeKey = 'night_home_peak'
  } else if (troughToPeak >= 0.32 || peakToMean <= 1.65) {
    archetypeKey = 'all_day_high'
  } else {
    archetypeKey = 'tidal_idle'
  }

  return {
    ...TEMPORAL_ARCHETYPE_META[archetypeKey],
    daySharePct: Math.round(dayShare * 100),
    nightSharePct: Math.round(nightShare * 100),
    peakHour,
    peakToMean: roundTo(peakToMean, 2),
  }
}

/**
 * 纯函数派生 What-If 推演需求快照：
 * - 绝不修改基线 demandSnapshot 或其 detailsByGridId；
 * - 严守 null ≠ 0（缺失需求格保持 null）；
 * - 快充占比偏移 Δα_DC 严格遵守 DEFAULT_MIN_AC_FLOOR_RATIO (0.15) 慢充刚需下限，且 DC + AC 严格守恒。
 */
export function deriveScenarioDemandSnapshot(baselineSnapshot, rawParams = null) {
  if (!baselineSnapshot || !(baselineSnapshot.detailsByGridId instanceof Map)) return null
  const params = normalizeWhatIfParams(rawParams)
  if (!isWhatIfActive(params)) return null

  const combinedFactor = params.evMultiplier * params.publicChargeFactor
  const dcDeltaRatio = params.dcShareDeltaPct / 100
  const maxDcShare = 1 - DEFAULT_MIN_AC_FLOOR_RATIO

  const nextDetails = new Map()
  for (const [gid, detail] of baselineSnapshot.detailsByGridId.entries()) {
    if (!detail) continue
    const baseTotal = typeof detail.estimatedChargingVehicles === 'number' && Number.isFinite(detail.estimatedChargingVehicles)
      ? detail.estimatedChargingVehicles
      : null

    if (baseTotal === null) {
      nextDetails.set(gid, { ...detail })
      continue
    }

    const nextTotal = roundTo(baseTotal * combinedFactor, 4)
    const baseDc = typeof detail.dcDemandVehicles === 'number' && Number.isFinite(detail.dcDemandVehicles)
      ? detail.dcDemandVehicles
      : null
    const baseDcShare = baseTotal > 1e-9 && baseDc !== null
      ? clamp(baseDc / baseTotal, 0, 1)
      : 0.6
    const nextDcShare = clamp(baseDcShare + dcDeltaRatio, 0, maxDcShare)
    const nextAcShare = 1 - nextDcShare
    const nextDc = roundTo(nextTotal * nextDcShare, 4)
    const nextAc = roundTo(Math.max(0, nextTotal - nextDc), 4)
    const baseOwner = typeof detail.estimatedOwnerScale === 'number' && Number.isFinite(detail.estimatedOwnerScale)
      ? detail.estimatedOwnerScale
      : null

    nextDetails.set(gid, {
      ...detail,
      estimatedChargingVehicles: nextTotal,
      // 估算车主规模仅随 EV 保有量倍率变化，公共桩依赖系数只影响公共充电需求转化，不虚增车主总数
      estimatedOwnerScale: baseOwner !== null ? roundTo(baseOwner * params.evMultiplier, 4) : null,
      dcDemandVehicles: nextDc,
      acDemandVehicles: nextAc,
      dcDemandShare: roundTo(nextDcShare, 4),
      acDemandShare: roundTo(nextAcShare, 4),
    })
  }

  return {
    ...baselineSnapshot,
    isWhatIf: true,
    whatIfParams: params,
    detailsByGridId: nextDetails,
  }
}

function isCompliantGClass(entry) {
  if (!entry) return false
  if (entry.gClass === 'G4' || entry.gClass === 'G5') return true
  if (!entry.gClass && (entry.status === 'balanced' || entry.status === 'abundant')) return true
  return false
}

function isRedGClass(entry) {
  if (!entry) return false
  if (entry.gClass === 'G1' || entry.gClass === 'G2') return true
  if (!entry.gClass && (entry.status === 'blind' || entry.status === 'shortage')) return true
  return false
}

/**
 * 对比 What-If 推演快照与当前基线：
 * - 采用固定基线 P75 高需门槛（防止推演放大需求后门槛漂移遮掩新增风险）；
 * - 汇总新增总缺口与「由达标转红（G4/G5 → G1/G2）」退化网格列表。
 */
export function compareWhatIfAgainstBaseline({
  baselineSnapshot = null,
  baselineGapSummary = null,
  baselineTwoStepAccess = null,
  whatIfParams = null,
  stations = [],
  stationMinutesByGrid = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  reliabilityById = null,
  utilizationFactor = DEFAULT_UTILIZATION_FACTOR,
  trafficFactor = 1,
  isBaselineScale = true,
  highDemandPercentile = DEFAULT_HIGH_DEMAND_PERCENTILE,
} = {}) {
  const params = normalizeWhatIfParams(whatIfParams)
  if (!isWhatIfActive(params) || !baselineSnapshot) return null

  const whatIfSnapshot = deriveScenarioDemandSnapshot(baselineSnapshot, params)
  if (!whatIfSnapshot) return null

  const fixedHighDemandThreshold = (
    typeof baselineTwoStepAccess?.highDemandThreshold === 'number'
    && Number.isFinite(baselineTwoStepAccess.highDemandThreshold)
    && baselineTwoStepAccess.highDemandThreshold > 0
  )
    ? baselineTwoStepAccess.highDemandThreshold
    : null
  const fixedDcHighDemandThreshold = (
    typeof baselineTwoStepAccess?.dcHighDemandThreshold === 'number'
    && Number.isFinite(baselineTwoStepAccess.dcHighDemandThreshold)
    && baselineTwoStepAccess.dcHighDemandThreshold > 0
  )
    ? baselineTwoStepAccess.dcHighDemandThreshold
    : null
  const fixedAcHighDemandThreshold = (
    typeof baselineTwoStepAccess?.acHighDemandThreshold === 'number'
    && Number.isFinite(baselineTwoStepAccess.acHighDemandThreshold)
    && baselineTwoStepAccess.acHighDemandThreshold > 0
  )
    ? baselineTwoStepAccess.acHighDemandThreshold
    : null

  let whatIfTwoStepAccess = null
  const canUseNetwork = Boolean(
    isBaselineScale
    && stationMinutesByGrid
    && Object.keys(stationMinutesByGrid).length > 0
    && Array.isArray(stations)
    && stations.length > 0
    && hasMatchingGridRoutes(whatIfSnapshot.detailsByGridId, stationMinutesByGrid),
  )

  if (canUseNetwork) {
    const scaledRoutes = scaleStationMinutesByGrid(stationMinutesByGrid, trafficFactor)
    const supply = computeDistrictServiceCapacity(stations, {
      dayType,
      timePeriod,
      longReliabilityById: reliabilityById,
      utilizationFactor,
    })
    whatIfTwoStepAccess = computeDualChannelTwoStepAccess({
      grids: whatIfSnapshot.detailsByGridId,
      stations: supply.stationCapacities,
      stationMinutesByGrid: scaledRoutes,
      thresholdMinutes: DEFAULT_ACCESS_THRESHOLD_MIN,
      decayMode: 'e2sfca',
      highDemandPercentile,
      fixedHighDemandThreshold,
      fixedDcHighDemandThreshold,
      fixedAcHighDemandThreshold,
      channel: 'combined',
    })
  }

  const whatIfGapSummary = summarizeDemandServiceGaps(whatIfSnapshot, {
    twoStepAccessResult: whatIfTwoStepAccess
      ? {
          scope: 'e2sfca_10min',
          scopeLabel: 'What-If 推演 · 10 分钟双通道 E2SFCA',
          fallbackReason: null,
          dayType,
          timePeriod,
          twoStepAccess: whatIfTwoStepAccess,
        }
      : {
          scope: 'local_grid_snapshot',
          scopeLabel: isBaselineScale
            ? 'What-If 推演 · 格内供需快照'
            : 'What-If 推演 · 格内供需快照（自定义边长）',
          fallbackReason: isBaselineScale ? 'matrix_pending' : 'scale_mismatch',
          dayType,
          timePeriod,
          twoStepAccess: null,
        },
  })

  const baseGapMap = baselineGapSummary?.byGridId instanceof Map ? baselineGapSummary.byGridId : new Map()
  const nextGapMap = whatIfGapSummary?.byGridId instanceof Map ? whatIfGapSummary.byGridId : new Map()

  let baselineTotalGap = 0
  let whatIfTotalGap = 0
  let hasNumericGap = false
  const degradedGrids = []

  for (const [gid, nextEntry] of nextGapMap.entries()) {
    const baseEntry = baseGapMap.get(gid) || null
    const baseGap = typeof baseEntry?.gapVehicles === 'number' && Number.isFinite(baseEntry.gapVehicles)
      ? baseEntry.gapVehicles
      : null
    const nextGap = typeof nextEntry?.gapVehicles === 'number' && Number.isFinite(nextEntry.gapVehicles)
      ? nextEntry.gapVehicles
      : null
    if (baseGap !== null && nextGap !== null) {
      baselineTotalGap += baseGap
      whatIfTotalGap += nextGap
      hasNumericGap = true
    }

    if (isCompliantGClass(baseEntry) && isRedGClass(nextEntry)) {
      degradedGrids.push({
        gridId: gid,
        baselineGClass: baseEntry?.gClass || baseEntry?.status || 'G4',
        whatIfGClass: nextEntry?.gClass || nextEntry?.status || 'G2',
        whatIfTagLabel: nextEntry?.tagLabel || '高需低供',
        addedGapVehicles: baseGap !== null && nextGap !== null ? roundTo(Math.max(0, nextGap - baseGap), 1) : null,
        whatIfGapVehicles: nextGap !== null ? roundTo(nextGap, 1) : null,
      })
    }
  }

  degradedGrids.sort((a, b) => (
    (b.whatIfGapVehicles ?? 0) - (a.whatIfGapVehicles ?? 0)
    || (b.addedGapVehicles ?? 0) - (a.addedGapVehicles ?? 0)
    || a.gridId.localeCompare(b.gridId)
  ))

  return {
    params,
    whatIfSnapshot,
    whatIfTwoStepAccess,
    whatIfGapSummary,
    fixedHighDemandThreshold,
    fixedDcHighDemandThreshold,
    fixedAcHighDemandThreshold,
    baselineTotalGap: hasNumericGap ? roundTo(baselineTotalGap, 1) : null,
    whatIfTotalGap: hasNumericGap ? roundTo(whatIfTotalGap, 1) : null,
    addedGapVehicles: hasNumericGap ? roundTo(whatIfTotalGap - baselineTotalGap, 1) : null,
    degradedGridIds: degradedGrids.map(item => item.gridId),
    degradedGrids,
  }
}
