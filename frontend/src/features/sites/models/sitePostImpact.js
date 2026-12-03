// 新增选址「建后影响评估」四维纯函数模型（零 Vue / DOM 依赖，支持小样例手算核对与单元测试）：
// 1. 空间覆盖与公平性对比：复用 L01 10 分钟纯道路矩阵 + 模块一需求，输出覆盖率、盲区清零、平均车程与基尼系数 Gini；
// 2. 周边老站减压与排队改善：联动模块二 S04 分时负荷 + M/M/c/K 排队估算，识别并量化最近 3–5 座老站分流回落与排队缩短；
// 3. 24h 负荷叠加与配电/投资测算：结合拟建站型功率、S04 负荷形态与情景参考地价，生成 24h 曲线、配变容量与静态回本参考；
// 4. 交通微循环与双碳环保估算：融合 S06 真实 8 情景路网 TTI（含入口缓冲段提示）、减少绕行里程与年等效 CO2 减排（标明情景估算）。

import {
  buildServiceHourlySeries,
} from '../../service/models/serviceHourlyCurve.js'
import {
  estimateStationLoadPct,
  estimateStationQueueMetrics,
  parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'
import {
  extractRoadFeatureScenarioView,
  ROAD_CONGESTION_STATUS,
} from '../../service/models/serviceRoadNetwork.js'
import { getTimePeriodHourRange } from '../../map/models/gridDemand.js'
import {
  computeStationConfigMetrics,
  estimateCandidateLandEconomics,
  evaluateSitePlan,
  FIXED_SITE_TRAVEL_LIMIT_MIN,
} from './siteSelection.js'

const DC_SIMULTANEITY_FACTOR = 0.58
const NET_SERVICE_MARGIN_YUAN_PER_KWH = 0.38
const ANNUAL_OPEX_RETENTION = 0.78
// 情景估算：华中电网排放因子 0.5703 kg/kWh、电耗 16 kWh/100km vs 燃油车 7.8L/100km * 2.30 kg/L，折算每度电净减碳约 0.55 kg CO2
const NET_CO2_KG_PER_KWH = 0.55
const DETOUR_CO2_KG_PER_KM = 0.145
const LAND_COOP_AMORTIZATION_FACTOR = 0.35

function roundTo(value, digits = 1) {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function approxMetersBetween(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 2 || b.length < 2) return Infinity
  const dx = (a[0] - b[0]) * 92200
  const dy = (a[1] - b[1]) * 111200
  return Math.hypot(dx, dy)
}

// 离散基尼系数 G = sum_i sum_j |x_i - x_j| / (2 * n * sum x)
export function computeGiniCoefficient(values = []) {
  const clean = values.filter(v => typeof v === 'number' && Number.isFinite(v) && v >= 0)
  const n = clean.length
  if (n <= 1) return 0
  const total = clean.reduce((sum, v) => sum + v, 0)
  if (total <= 1e-9) return 0

  const sorted = [...clean].sort((a, b) => a - b)
  let weightedSum = 0
  for (let i = 0; i < n; i += 1) {
    weightedSum += (2 * (i + 1) - n - 1) * sorted[i]
  }
  return roundTo(clamp(weightedSum / (n * total), 0, 1), 3)
}

function resolvePeriodPeakHour(dayType, timePeriod) {
  const series = buildServiceHourlySeries(dayType)
  const range = getTimePeriodHourRange(timePeriod)
  let bestHour = range.defaultHour
  let bestLoad = -1
  for (const h of series.hours || []) {
    if (h.hour < range.startHour || h.hour > range.endHour) continue
    if (h.loadPct > bestLoad) {
      bestLoad = h.loadPct
      bestHour = h.hour
    }
  }
  return {
    series,
    hour: bestHour,
    baseLoadPct: bestLoad >= 0 ? bestLoad : (series.hours?.[range.defaultHour]?.loadPct ?? 65),
  }
}

// 维度 1：空间覆盖与公平性对比（L01 10 分钟纯道路矩阵 + 模块一需求，支持单站或任意多站组合方案）
export function computeSpatialCoverageAndEquity({
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  demandSnapshot = null,
  selectedCandidateIds = [],
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
}) {
  const afterEval = evaluateSitePlan({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    selectedCandidateIds,
    travelLimitMinutes,
  })

  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null

  // 统计建前 vs 建后平均到站车程与空间可达性基尼系数
  let beforeTimeWeightedSum = 0
  let afterTimeWeightedSum = 0
  let timeWeightTotal = 0
  let improvedGridCount = 0
  let totalSavedMinutes = 0

  const beforeAccessScores = []
  const afterAccessScores = []

  const positiveDemands = zoneGridIds
    .map(gid => demandByGridId[gid])
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b)
  const highDemandFloor = positiveDemands.length > 0
    ? positiveDemands[Math.floor(positiveDemands.length * 0.6)]
    : 10
  const maxDemand = positiveDemands.length > 0
    ? Math.max(1, positiveDemands[positiveDemands.length - 1])
    : 1
  const gridDemandChanges = []

  let highDemandZeroBefore = 0
  let highDemandZeroImproved = 0

  for (const gid of zoneGridIds) {
    const state = afterEval.gridStates[gid]
    if (!state) continue
    const demand = state.demandValue > 0 ? state.demandValue : 0
    const demandNorm = clamp(demand / maxDemand, 0, 1)
    const weight = demand > 0 ? demand : 1

    const bMin = state.baselineMinutes
    const aMin = state.effectiveMinutes

    // 可达性得分：车程越短越高；超出 10 分钟或不可达取衰减低分
    const bScore = typeof bMin === 'number' && Number.isFinite(bMin)
      ? 1 / Math.max(1.5, bMin)
      : 1 / 18
    const aScore = typeof aMin === 'number' && Number.isFinite(aMin)
      ? 1 / Math.max(1.5, aMin)
      : 1 / 18
    beforeAccessScores.push(bScore)
    afterAccessScores.push(aScore)

    if (typeof bMin === 'number' && Number.isFinite(bMin)) {
      beforeTimeWeightedSum += bMin * weight
      afterTimeWeightedSum += (typeof aMin === 'number' && Number.isFinite(aMin) ? aMin : bMin) * weight
      timeWeightTotal += weight
    }

    const dropMin = (typeof bMin === 'number' && typeof aMin === 'number' && aMin < bMin)
      ? bMin - aMin
      : 0
    if (dropMin > 0.05) {
      improvedGridCount += 1
      totalSavedMinutes += dropMin
    }

    const detail = detailsMap?.get(gid) || null
    const existingStationCount = Array.isArray(detail?.stations) ? detail.stations.length : null
    if (existingStationCount === 0 && demand >= highDemandFloor) {
      highDemandZeroBefore += 1
      if ((!state.baselineCovered && state.coveredAfter) || dropMin >= 1.2) {
        highDemandZeroImproved += 1
      }
    }

    // 供需压力指数（0..1）：高需求 + 长车程/盲区 = 高压；补盲或缩短到站车程后压力显著回落
    const bStrain = !state.baselineCovered
      ? 1
      : clamp(((typeof bMin === 'number' ? bMin : 10) - 1.5) / 8.5, 0.12, 0.95)
    const aStrain = !state.coveredAfter
      ? 1
      : clamp(((typeof aMin === 'number' ? aMin : 10) - 1.5) / 8.5, 0.12, 0.95)
    const beforePressure = roundTo(demandNorm * (0.35 + 0.65 * bStrain), 3)
    const afterPressure = roundTo(demandNorm * (0.35 + 0.65 * aStrain), 3)
    const newlyCovered = !state.baselineCovered && Boolean(state.coveredAfter)
    gridDemandChanges.push({
      gridId: gid,
      demand: roundTo(demand, 1),
      demandNorm: roundTo(demandNorm, 3),
      beforeMinutes: typeof bMin === 'number' ? roundTo(bMin, 1) : null,
      afterMinutes: typeof aMin === 'number' ? roundTo(aMin, 1) : null,
      dropMin: roundTo(dropMin, 1),
      baselineCovered: Boolean(state.baselineCovered),
      coveredAfter: Boolean(state.coveredAfter),
      newlyCovered,
      beforePressure,
      afterPressure,
      pressureDrop: roundTo(Math.max(0, beforePressure - afterPressure), 3),
    })
  }

  const beforeAvgMinutes = timeWeightTotal > 0 ? roundTo(beforeTimeWeightedSum / timeWeightTotal, 2) : null
  const afterAvgMinutes = timeWeightTotal > 0 ? roundTo(afterTimeWeightedSum / timeWeightTotal, 2) : null
  const avgMinutesDrop = (beforeAvgMinutes !== null && afterAvgMinutes !== null)
    ? roundTo(Math.max(0, beforeAvgMinutes - afterAvgMinutes), 2)
    : 0

  const beforeGini = computeGiniCoefficient(beforeAccessScores)
  const afterGini = computeGiniCoefficient(afterAccessScores)
  const giniDelta = roundTo(afterGini - beforeGini, 3)

  const baselineBlindCount = afterEval.newlyCoveredGridCount + afterEval.uncoveredGridCount
  const afterBlindCount = afterEval.uncoveredGridCount

  return {
    beforeCoveragePct: afterEval.baselineCoveragePct,
    afterCoveragePct: afterEval.planCoveragePct,
    gainPctPoints: afterEval.gainPctPoints,
    baselineBlindCount,
    afterBlindCount,
    newlyCoveredGridCount: afterEval.newlyCoveredGridCount,
    beforeAvgMinutes,
    afterAvgMinutes,
    avgMinutesDrop,
    improvedGridCount,
    totalSavedMinutes: roundTo(totalSavedMinutes, 1),
    beforeGini,
    afterGini,
    giniDelta,
    equityImproved: giniDelta < -0.001 || highDemandZeroImproved > 0,
    highDemandZeroBefore,
    highDemandZeroImproved,
    highDemandZeroAfter: Math.max(0, highDemandZeroBefore - highDemandZeroImproved),
    gridDemandChanges,
    evaluation: afterEval,
  }
}

// 按负荷回落幅度与排队缩短时长划分对周边既有老站的分流影响等级（用于主地图连线颜色/线宽分级）
export function classifyReliefImpactTier({ loadDropPct = 0, queueDropMin = 0 } = {}) {
  if (loadDropPct >= 14 || queueDropMin >= 3) {
    return {
      key: 'strong',
      label: '强减压',
      strokeColor: '#059669',
      fillColor: '#10b981',
      strokeWeight: 3.4,
      strokeOpacity: 0.94,
      dashArray: [10, 4],
      ringRadius: 13,
      ringStrokeWeight: 2.8,
      ringFillOpacity: 0.28,
    }
  }
  if (loadDropPct >= 8 || queueDropMin >= 1) {
    return {
      key: 'medium',
      label: '中减压',
      strokeColor: '#0284c7',
      fillColor: '#38bdf8',
      strokeWeight: 2.3,
      strokeOpacity: 0.84,
      dashArray: [6, 5],
      ringRadius: 10.5,
      ringStrokeWeight: 2.1,
      ringFillOpacity: 0.22,
    }
  }
  return {
    key: 'mild',
    label: '轻分流',
    strokeColor: '#64748b',
    fillColor: '#94a3b8',
    strokeWeight: 1.5,
    strokeOpacity: 0.72,
    dashArray: [3, 5],
    ringRadius: 8.5,
    ringStrokeWeight: 1.6,
    ringFillOpacity: 0.16,
  }
}

// 维度 2：周边老站减压与排队改善（联动模块二 S04 + M/M/c/K 排队模型）
function computeNearbyStationRelief({
  candidate,
  stationConfig,
  stations = [],
  dayType = 'weekday',
  timePeriod = 'morning',
  maxRelievedStations = 5,
}) {
  const coords = candidate?.coordinates
  if (!Array.isArray(coords) || coords.length < 2 || !Array.isArray(stations) || stations.length === 0) {
    return {
      evalHour: getTimePeriodHourRange(timePeriod).defaultHour,
      evalClock: `${String(getTimePeriodHourRange(timePeriod).defaultHour).padStart(2, '0')}:00`,
      relievedStations: [],
      avgLoadDropPct: 0,
      maxQueueDropMin: 0,
      overloadedRelievedCount: 0,
    }
  }

  const { hour: evalHour, baseLoadPct } = resolvePeriodPeakHour(dayType, timePeriod)
  const evalClock = `${String(evalHour).padStart(2, '0')}:00`
  const newCapacity = Math.max(2, stationConfig.gunCount * Math.sqrt(stationConfig.gunPowerKw / 120))

  const nearbyCandidates = []
  for (const st of stations) {
    if (!st || st.insideBoundary === false || st.statusKey === 'unavailable') continue
    const stCoords = Array.isArray(st.coordinates)
      ? st.coordinates
      : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
    if (!stCoords) continue

    const dcGuns = typeof st.dcGuns === 'number' && Number.isFinite(st.dcGuns) ? st.dcGuns : 0
    const acGuns = typeof st.acGuns === 'number' && Number.isFinite(st.acGuns) ? st.acGuns : 0
    const totalGuns = dcGuns + acGuns
    if (totalGuns <= 0) continue

    const distM = Math.round(approxMetersBetween(coords, stCoords))
    if (!Number.isFinite(distM) || distM > 4500) continue

    const mask = parseOpeningHoursMask({
      openingHours: st.openingHours,
      dailyOpenHours: st.dailyOpenHours ?? null,
      publicAccess: st.publicAccess,
    })
    const isOpen = mask.known ? mask.hours[evalHour] !== false : true
    if (!isOpen) continue

    nearbyCandidates.push({
      st,
      coords: stCoords,
      distM,
      dcGuns,
      acGuns,
      totalGuns,
    })
  }

  nearbyCandidates.sort((a, b) => a.distM - b.distM)
  const picked = nearbyCandidates.slice(0, maxRelievedStations)

  const relievedStations = picked.map(item => {
    const { st, coords: stCoords, distM, dcGuns, acGuns, totalGuns } = item
    const beforeLoadPct = estimateStationLoadPct(baseLoadPct, st.availabilityRate ?? null) ?? baseLoadPct

    const beforeQueue = estimateStationQueueMetrics({
      isOpen: true,
      statusKey: st.statusKey || 'available',
      currentLoadPct: beforeLoadPct,
      dcGuns,
      acGuns,
      effectiveGuns: st.effectiveGuns ?? null,
    })

    // 距离衰减 + 装机规模分流模型（透明情景估算）
    const existingCap = Math.max(1, dcGuns + acGuns * 0.35)
    const distWeight = 1 / (1 + (distM / 1100) ** 2)
    const capacityShare = newCapacity / (newCapacity + existingCap)
    const offloadRatio = clamp(0.42 * distWeight * capacityShare, 0.04, 0.34)

    const afterLoadPct = roundTo(clamp(beforeLoadPct * (1 - offloadRatio), 5, 100), 1)
    const loadDropPct = roundTo(Math.max(0, beforeLoadPct - afterLoadPct), 1)

    const afterQueue = estimateStationQueueMetrics({
      isOpen: true,
      statusKey: st.statusKey || 'available',
      currentLoadPct: afterLoadPct,
      dcGuns,
      acGuns,
      effectiveGuns: st.effectiveGuns ?? null,
    })

    const beforeQueueMin = beforeQueue.estimatedMinutes ?? 0
    const afterQueueMin = afterQueue.estimatedMinutes ?? 0
    const queueDropMin = Math.max(0, beforeQueueMin - afterQueueMin)
    const impactMeta = classifyReliefImpactTier({ loadDropPct, queueDropMin })

    return {
      id: st.id,
      name: st.name,
      shortName: st.name && st.name.length > 14 ? `${st.name.slice(0, 14)}…` : (st.name || '既有充电站'),
      coordinates: stCoords,
      distanceM: distM,
      distanceText: distM >= 1000 ? `${(distM / 1000).toFixed(2)} km` : `${distM} m`,
      totalGuns,
      dcGuns,
      acGuns,
      beforeLoadPct: roundTo(beforeLoadPct, 1),
      afterLoadPct,
      loadDropPct,
      offloadPct: Math.round(offloadRatio * 100),
      beforeQueueMin,
      afterQueueMin,
      queueDropMin,
      beforeQueueLabel: beforeQueue.displayValue,
      afterQueueLabel: afterQueue.displayValue,
      wasOverloaded: beforeLoadPct >= 80,
      impactTier: impactMeta.key,
      impactLabel: impactMeta.label,
      impactColor: impactMeta.strokeColor,
      impactStyle: impactMeta,
    }
  })

  const avgLoadDropPct = relievedStations.length > 0
    ? roundTo(relievedStations.reduce((s, r) => s + r.loadDropPct, 0) / relievedStations.length, 1)
    : 0
  const maxQueueDropMin = relievedStations.reduce((m, r) => Math.max(m, r.queueDropMin), 0)
  const overloadedRelievedCount = relievedStations.filter(r => r.wasOverloaded && r.afterLoadPct < 80).length

  return {
    evalHour,
    evalClock,
    relievedStations,
    avgLoadDropPct,
    maxQueueDropMin,
    overloadedRelievedCount,
  }
}

// 维度 3：24h 预测负荷曲线 + 配电容量 + 静态投资与回本测算
function computeLoadAndInvestment({
  candidate,
  stationConfig,
  demandSnapshot = null,
  dayType = 'weekday',
}) {
  const series = buildServiceHourlySeries(dayType)
  const detailsMap = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId
    : null
  const gridDetail = candidate?.gridId && detailsMap ? detailsMap.get(candidate.gridId) : null
  const districtMean = demandSnapshot?.districtMeanIndex ?? 12
  const gridDemand = gridDetail?.demandIndex ?? candidate?.demandIndex ?? districtMean
  const demandRatio = districtMean > 0 ? gridDemand / districtMean : 1
  const localDemandFactor = clamp(0.84 + demandRatio * 0.16, 0.82, 1.18)

  const hourlyCurve = (series.hours || []).map(h => {
    const loadPct = roundTo(clamp(h.loadPct * localDemandFactor, 6, 96), 1)
    const powerKw = roundTo(stationConfig.totalPowerKw * DC_SIMULTANEITY_FACTOR * (loadPct / 100), 1)
    return {
      hour: h.hour,
      label: h.label,
      loadPct,
      powerKw,
    }
  })

  let peakPoint = hourlyCurve[0] || { hour: 18, label: '18:00', loadPct: 0, powerKw: 0 }
  let dailyEnergyKwh = 0
  let sumUtilPct = 0
  for (const pt of hourlyCurve) {
    dailyEnergyKwh += pt.powerKw
    sumUtilPct += pt.loadPct
    if (pt.powerKw > peakPoint.powerKw) {
      peakPoint = pt
    }
  }

  dailyEnergyKwh = Math.round(dailyEnergyKwh)
  const avgUtilizationPct = hourlyCurve.length > 0 ? roundTo(sumUtilPct / hourlyCurve.length, 1) : 0
  const peakTransformerLoadPct = stationConfig.transformerKva > 0
    ? roundTo(clamp((peakPoint.powerKw / (stationConfig.transformerKva * 0.9)) * 100, 0, 120), 1)
    : 0

  const econ = estimateCandidateLandEconomics(candidate, gridDetail)
  const equipmentCostWan = stationConfig.equipmentCostWan
  const landCostWan = roundTo(
    (stationConfig.requiredAreaM2 * econ.estimatedLandPricePerM2 * LAND_COOP_AMORTIZATION_FACTOR) / 10000,
    1,
  )
  const totalInvestWan = roundTo(equipmentCostWan + landCostWan, 1)
  const equipmentSharePct = totalInvestWan > 0 ? Math.round((equipmentCostWan / totalInvestWan) * 100) : 65
  const landSharePct = Math.max(0, 100 - equipmentSharePct)

  const annualNetRevenueWan = roundTo(
    (dailyEnergyKwh * 365 * NET_SERVICE_MARGIN_YUAN_PER_KWH * ANNUAL_OPEX_RETENTION) / 10000,
    1,
  )
  const paybackYears = annualNetRevenueWan > 0.1
    ? roundTo(clamp(totalInvestWan / annualNetRevenueWan, 1.5, 18), 1)
    : null

  return {
    hourlyCurve,
    peakHourLabel: peakPoint.label,
    peakPowerKw: peakPoint.powerKw,
    peakLoadPct: peakPoint.loadPct,
    transformerKva: stationConfig.transformerKva,
    peakTransformerLoadPct,
    dailyEnergyKwh,
    avgUtilizationPct,
    estimatedLandPricePerM2: econ.estimatedLandPricePerM2,
    equipmentCostWan,
    landCostWan,
    totalInvestWan,
    equipmentSharePct,
    landSharePct,
    annualNetRevenueWan,
    paybackYears,
  }
}

// 从 S06 真实 8 情景路网 GeoJSON 匹配候选点的接入道路 TTI
function matchAccessRoadTti({
  candidate,
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
}) {
  const features = roadSpeedsGeojson?.features || []
  const targetName = String(candidate?.snappedRoadName || '').trim()
  const coords = candidate?.coordinates

  let matchedFeat = null
  if (targetName && features.length > 0) {
    matchedFeat = features.find(f => String(f?.properties?.name || '').trim() === targetName) || null
  }
  if (!matchedFeat && Array.isArray(coords) && coords.length >= 2 && features.length > 0) {
    let bestDist = Infinity
    for (const f of features) {
      const line = f?.geometry?.coordinates
      if (!Array.isArray(line) || line.length === 0) continue
      const mid = line[Math.floor(line.length / 2)]
      const d = approxMetersBetween(coords, mid)
      if (d < bestDist) {
        bestDist = d
        matchedFeat = f
      }
    }
  }

  if (matchedFeat) {
    const view = extractRoadFeatureScenarioView(matchedFeat, dayType, timePeriod)
    const tti = typeof view?.tti === 'number' && Number.isFinite(view.tti) ? roundTo(view.tti, 2) : 1.25
    const speedKmh = typeof view?.speedKmh === 'number' && Number.isFinite(view.speedKmh) ? roundTo(view.speedKmh, 1) : 34
    const statusKey = view?.statusKey || (tti > 1.9 ? 'congested' : (tti > 1.4 ? 'slow' : 'smooth'))
    const statusMeta = ROAD_CONGESTION_STATUS[statusKey] || ROAD_CONGESTION_STATUS.smooth
    return {
      roadName: targetName || matchedFeat.properties?.name || '接入市政道路',
      tti,
      speedKmh,
      statusKey,
      statusLabel: statusMeta.label,
      statusColor: statusMeta.color,
      fromRealS06: true,
    }
  }

  return {
    roadName: targetName || '周边市政道路',
    tti: 1.28,
    speedKmh: 34.5,
    statusKey: 'smooth',
    statusLabel: ROAD_CONGESTION_STATUS.smooth.label,
    statusColor: ROAD_CONGESTION_STATUS.smooth.color,
    fromRealS06: false,
  }
}

// 维度 4：交通微循环与双碳环保估算（S06 路网 TTI + 减少绕行里程 + 年等效 CO2 减排）
function computeTrafficAndCarbon({
  candidate,
  spatial,
  loadEcon,
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
}) {
  const accessRoad = matchAccessRoadTti({
    candidate,
    roadSpeedsGeojson,
    dayType,
    timePeriod,
  })

  let bufferAdvice = '接入道路当前畅通，按标准右进右出设置入口即可。'
  let adviceTone = 'smooth'
  if (accessRoad.tti > 1.9) {
    bufferAdvice = '临近高峰拥堵路段，建议退让红线增设 ≥25m 进站蓄车缓冲段，避免排队溢出主路。'
    adviceTone = 'congested'
  } else if (accessRoad.tti > 1.4) {
    bufferAdvice = '高峰呈缓行态势，建议采取右进右出组织并预留 ≥15m 入口缓冲车道。'
    adviceTone = 'slow'
  }

  // 估算减少车主绕行里程：基于新站日服务车次（日充电量 / 单车均充 36 kWh）与平均缩短车程折算往返公里
  const dailyVehiclesServed = Math.max(12, Math.round(loadEcon.dailyEnergyKwh / 36))
  const effectiveSavedMinPerTrip = Math.max(
    0.6,
    spatial.avgMinutesDrop * 3.5 + (spatial.newlyCoveredGridCount > 0 ? 1.8 : 0.4),
  )
  const kmPerMin = Math.max(0.35, accessRoad.speedKmh / 60)
  const dailySavedDetourKm = roundTo(dailyVehiclesServed * effectiveSavedMinPerTrip * kmPerMin * 0.48, 0)
  const annualSavedDetourWanKm = roundTo((dailySavedDetourKm * 365) / 10000, 1)

  // 年等效 CO2 减排量（吨/年）：电代油净减碳 + 减少绕行减碳（显式标明情景估算）
  const annualEnergyCo2Tons = (loadEcon.dailyEnergyKwh * 365 * NET_CO2_KG_PER_KWH) / 1000
  const annualDetourCo2Tons = (dailySavedDetourKm * 365 * DETOUR_CO2_KG_PER_KM) / 1000
  const annualCo2ReductionTons = roundTo(annualEnergyCo2Tons + annualDetourCo2Tons, 1)
  const equivalentTrees = Math.round(annualCo2ReductionTons * 54)

  return {
    accessRoad,
    bufferAdvice,
    adviceTone,
    dailyVehiclesServed,
    dailySavedDetourKm,
    annualSavedDetourWanKm,
    annualCo2ReductionTons,
    equivalentTrees,
    scenarioFootnote: '情景估算（华中电网排放因子 · 非实测碳核查）',
  }
}

// 8 地理方位定义（按数学极角 atan2(dy, dx) 弧度顺次划分，用于计算真正减轻充电压力的主方向）
const COMPASS_SECTORS = [
  { key: 'E', label: '正东', shortLabel: '东', centerDeg: 0 },
  { key: 'NE', label: '东北', shortLabel: '东北', centerDeg: 45 },
  { key: 'N', label: '正北', shortLabel: '北', centerDeg: 90 },
  { key: 'NW', label: '西北', shortLabel: '西北', centerDeg: 135 },
  { key: 'W', label: '正西', shortLabel: '西', centerDeg: 180 },
  { key: 'SW', label: '西南', shortLabel: '西南', centerDeg: -135 },
  { key: 'S', label: '正南', shortLabel: '南', centerDeg: -90 },
  { key: 'SE', label: '东南', shortLabel: '东南', centerDeg: -45 },
]

function resolveCompassSector(dxMeters, dyMeters) {
  const deg = (Math.atan2(dyMeters, dxMeters) * 180) / Math.PI
  const normalized = ((deg + 22.5 + 360) % 360)
  const index = Math.floor(normalized / 45) % 8
  return COMPASS_SECTORS[index]
}

function estimateExistingStationEquivGuns(station) {
  const dcGuns = typeof station?.dcGuns === 'number' && Number.isFinite(station.dcGuns) ? station.dcGuns : 0
  const acGuns = typeof station?.acGuns === 'number' && Number.isFinite(station.acGuns) ? station.acGuns : 0
  const totalGuns = typeof station?.gunCount === 'number' && Number.isFinite(station.gunCount)
    ? station.gunCount
    : (dcGuns + acGuns)
  if (dcGuns > 0 || acGuns > 0) {
    const dcPower = typeof station?.dcGunRatedKw === 'number' && station.dcGunRatedKw > 0 ? station.dcGunRatedKw : 90
    const acPower = typeof station?.acGunRatedKw === 'number' && station.acGunRatedKw > 0 ? station.acGunRatedKw : 7
    return dcGuns * Math.sqrt(dcPower / 120) + acGuns * Math.sqrt(acPower / 120)
  }
  if (totalGuns > 0) {
    const avgKw = typeof station?.installedPowerKw === 'number' && station.installedPowerKw > 0
      ? station.installedPowerKw / totalGuns
      : 60
    return totalGuns * Math.sqrt(clamp(avgKw, 7, 240) / 120)
  }
  return 3.5
}

function computeHexCentroid(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return null
  const isClosed = ring.length > 3
    && ring[0][0] === ring[ring.length - 1][0]
    && ring[0][1] === ring[ring.length - 1][1]
  const count = isClosed ? ring.length - 1 : ring.length
  if (count <= 0) return null
  let sumLng = 0
  let sumLat = 0
  for (let i = 0; i < count; i += 1) {
    sumLng += ring[i][0]
    sumLat += ring[i][1]
  }
  return [sumLng / count, sumLat / count]
}

function pressureRatioToScore(rawRatio) {
  if (!Number.isFinite(rawRatio) || rawRatio <= 0) return 0
  return roundTo(clamp((100 * rawRatio) / (rawRatio + 1.4), 0, 99), 1)
}

// 局域六边形影响分析（不按全区稀释）：
// 聚焦「建设所在六边形 + 可真正辐射减压的周边局域六边形圈」，计算建前/建后局部供给压力降幅与 8 方位真实减压方向向量
export function computeLocalHexImpact({
  anchorCandidate = null,
  planCandidates = [],
  hexGridGeojson = null,
  spatialImpact = null,
  stations = [],
  stationConfig = null,
  relief = null,
  radiusKm = 2.0,
} = {}) {
  const activeSites = (Array.isArray(planCandidates) ? planCandidates : [])
    .filter(c => c && Array.isArray(c.coordinates) && c.coordinates.length >= 2)
  const primarySite = (anchorCandidate && Array.isArray(anchorCandidate.coordinates) && anchorCandidate.coordinates.length >= 2)
    ? anchorCandidate
    : (activeSites[0] || null)

  if (!primarySite) return null

  const features = Array.isArray(hexGridGeojson?.features) ? hexGridGeojson.features : []
  if (features.length === 0) return null

  const changeById = new Map()
  for (const rec of spatialImpact?.gridDemandChanges || []) {
    if (rec?.gridId) changeById.set(String(rec.gridId), rec)
  }

  // 1. 提取全部六边形质心并定位建设所在锚点六边形
  const hexEntries = []
  let anchorEntry = null
  let bestAnchorDist = Infinity

  for (const feat of features) {
    const gid = String(feat?.properties?.gridId || '')
    const ring = feat?.geometry?.coordinates?.[0]
    const centroid = computeHexCentroid(ring)
    if (!gid || !centroid) continue
    const distToPrimaryKm = approxMetersBetween(centroid, primarySite.coordinates) / 1000
    const entry = {
      gridId: gid,
      ring,
      centroid,
      distToPrimaryKm,
      rec: changeById.get(gid) || null,
    }
    hexEntries.push(entry)

    if (primarySite.gridId && gid === String(primarySite.gridId)) {
      anchorEntry = entry
      bestAnchorDist = -1
    } else if (bestAnchorDist >= 0 && distToPrimaryKm < bestAnchorDist) {
      bestAnchorDist = distToPrimaryKm
      anchorEntry = entry
    }
  }

  if (!anchorEntry) return null

  // 2. 筛选建设点周边可影响局域六边形（默认 2.0km 内约 15-24 格，若多站则取并集）
  const evalSites = activeSites.length > 0 ? activeSites : [primarySite]
  const siteSpecs = evalSites.map(site => {
    const cfg = computeStationConfigMetrics(site.stationConfig || stationConfig || {})
    const equivGuns = Math.max(2, cfg.gunCount * Math.sqrt(cfg.gunPowerKw / 120))
    return {
      site,
      id: site.id,
      code: site.code || '新',
      name: site.shortName || site.name || site.id,
      coordinates: site.coordinates,
      gunCount: cfg.gunCount,
      gunPowerKw: cfg.gunPowerKw,
      equivGuns,
    }
  })

  const availableStations = (Array.isArray(stations) ? stations : [])
    .filter(st => {
      if (!st || st.insideBoundary === false) return false
      if (st.statusKey === 'unavailable' || st.publicAccess === false) return false
      const coords = Array.isArray(st.coordinates)
        ? st.coordinates
        : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
      return Boolean(coords)
    })
    .map(st => ({
      id: st.id,
      coordinates: Array.isArray(st.coordinates) ? st.coordinates : [st.lng, st.lat],
      equivGuns: estimateExistingStationEquivGuns(st),
    }))

  const localEntries = hexEntries.filter(entry => {
    if (entry.gridId === anchorEntry.gridId) return true
    for (const spec of siteSpecs) {
      const dKm = approxMetersBetween(entry.centroid, spec.coordinates) / 1000
      if (dKm <= radiusKm) return true
    }
    return Boolean(entry.rec?.newlyCovered)
  })

  // 3. 计算每个局域六边形的建前/建后局部供给压力与真实压力降幅
  const hasAddedPlan = activeSites.length > 0
  const localGrids = []
  let localDemandSum = 0
  let localDemandReducedSum = 0
  let beforeTimeWeighted = 0
  let afterTimeWeighted = 0
  let timeWeightTotal = 0
  let newlyCoveredCount = 0
  let affectedGridCount = 0

  for (const entry of localEntries) {
    const rec = entry.rec
    const demand = typeof rec?.demand === 'number' && Number.isFinite(rec.demand) ? Math.max(0, rec.demand) : 0
    const demandNorm = typeof rec?.demandNorm === 'number' && Number.isFinite(rec.demandNorm) ? rec.demandNorm : 0
    const isAnchor = entry.gridId === anchorEntry.gridId

    // 建前局部有效枪力（1.8km 邻域既有可用站按距离核聚合）
    let beforeSupplyGuns = 0
    for (const st of availableStations) {
      const dKm = approxMetersBetween(entry.centroid, st.coordinates) / 1000
      if (dKm > 1.8) continue
      beforeSupplyGuns += st.equivGuns * Math.exp(-dKm / 0.85)
    }

    // 建后新增局部有效枪力（锚点 100% 承接，周边按距离与车程阻抗衰减）
    let addedSupplyGuns = 0
    let nearestNewDistKm = Infinity
    if (hasAddedPlan) {
      for (const spec of siteSpecs) {
        const dKm = approxMetersBetween(entry.centroid, spec.coordinates) / 1000
        if (dKm < nearestNewDistKm) nearestNewDistKm = dKm
        const isSiteHomeHex = isAnchor && spec.id === primarySite.id
          || (spec.site.gridId && String(spec.site.gridId) === entry.gridId)
          || dKm <= 0.36
        if (isSiteHomeHex) {
          addedSupplyGuns += spec.equivGuns
          continue
        }
        if (dKm > 2.15) continue
        const afterMin = rec?.afterMinutes
        const roadReachFactor = (typeof afterMin === 'number' && Number.isFinite(afterMin))
          ? clamp(1.08 - afterMin / 12, 0.28, 1)
          : (dKm <= 1.25 ? 0.62 : 0.25)
        addedSupplyGuns += spec.equivGuns * Math.exp(-dKm / 0.95) * roadReachFactor
      }
    }

    const beforeMin = typeof rec?.beforeMinutes === 'number' && Number.isFinite(rec.beforeMinutes)
      ? rec.beforeMinutes
      : null
    const afterMinRaw = typeof rec?.afterMinutes === 'number' && Number.isFinite(rec.afterMinutes)
      ? rec.afterMinutes
      : beforeMin
    // 锚点六边形新建站后到站车程不高于 1.2 分钟
    const afterMin = hasAddedPlan && isAnchor
      ? (afterMinRaw !== null ? Math.min(afterMinRaw, 1.2) : 1.0)
      : afterMinRaw
    const baselineCovered = Boolean(rec?.baselineCovered)
    const coveredAfter = hasAddedPlan
      ? (Boolean(rec?.coveredAfter) || isAnchor || (afterMin !== null && afterMin <= 10))
      : baselineCovered
    const newlyCovered = !baselineCovered && coveredAfter
    const dropMin = (beforeMin !== null && afterMin !== null && afterMin < beforeMin)
      ? roundTo(beforeMin - afterMin, 1)
      : 0

    const beforeTimeFactor = baselineCovered
      ? 0.76 + 0.055 * Math.min(10, beforeMin ?? 6)
      : 1.52
    const afterTimeFactor = coveredAfter
      ? 0.76 + 0.055 * Math.min(10, afterMin ?? 6)
      : 1.52

    // 有效需求量（确保有需求的格子按需求加权，零需求格子不虚构高压力）
    const effectiveDemand = demand > 0 ? demand : (demandNorm > 0 ? demandNorm * 20 : 0)
    const rawBefore = effectiveDemand > 0
      ? (effectiveDemand / (beforeSupplyGuns + 3.5)) * beforeTimeFactor
      : 0
    const rawAfter = effectiveDemand > 0
      ? (effectiveDemand / (beforeSupplyGuns + addedSupplyGuns + 3.5)) * afterTimeFactor
      : 0

    const beforeScore = pressureRatioToScore(rawBefore)
    const afterScore = hasAddedPlan ? pressureRatioToScore(rawAfter) : beforeScore
    const scoreDrop = roundTo(Math.max(0, beforeScore - afterScore), 1)
    const reliefPct = beforeScore > 0.1
      ? roundTo(clamp(((beforeScore - afterScore) / beforeScore) * 100, 0, 95), 1)
      : (newlyCovered ? 35 : 0)

    let reliefTier = 'neutral'
    if (hasAddedPlan) {
      if (newlyCovered || reliefPct >= 22) reliefTier = 'strong'
      else if (reliefPct >= 10) reliefTier = 'medium'
      else if (reliefPct >= 3) reliefTier = 'mild'
    }

    if (reliefTier !== 'neutral') {
      affectedGridCount += 1
    }
    if (newlyCovered) {
      newlyCoveredCount += 1
    }

    const w = effectiveDemand > 0 ? effectiveDemand : 1
    localDemandSum += effectiveDemand
    if (hasAddedPlan && effectiveDemand > 0 && reliefPct > 0) {
      localDemandReducedSum += effectiveDemand * (reliefPct / 100)
    }
    if (beforeMin !== null) {
      beforeTimeWeighted += beforeMin * w
      afterTimeWeighted += (afterMin ?? beforeMin) * w
      timeWeightTotal += w
    }

    localGrids.push({
      gridId: entry.gridId,
      ring: entry.ring,
      centroid: entry.centroid,
      isAnchor,
      distKm: roundTo(entry.distToPrimaryKm, 2),
      demand: roundTo(demand, 1),
      demandNorm: roundTo(demandNorm, 3),
      beforeMinutes: beforeMin,
      afterMinutes: afterMin,
      dropMin,
      baselineCovered,
      coveredAfter,
      newlyCovered,
      beforeSupplyGuns: roundTo(beforeSupplyGuns, 1),
      addedSupplyGuns: roundTo(addedSupplyGuns, 1),
      beforePressureScore: beforeScore,
      afterPressureScore: afterScore,
      scoreDrop,
      reliefPct,
      reliefTier,
    })
  }

  // 4. 计算 8 方位真实减压方向向量（按需求×压力降幅加权，排除零需求空地）
  const sectorBuckets = new Map(
    COMPASS_SECTORS.map(s => [s.key, {
      ...s,
      weightedRelief: 0,
      reliefPctSum: 0,
      gridCount: 0,
      sumLngW: 0,
      sumLatW: 0,
      maxDistKm: 0,
      topGridId: '',
      topGridReliefPct: 0,
    }]),
  )

  if (hasAddedPlan) {
    for (const g of localGrids) {
      if (g.isAnchor || g.reliefPct < 3) continue
      const dxM = (g.centroid[0] - primarySite.coordinates[0]) * 92200
      const dyM = (g.centroid[1] - primarySite.coordinates[1]) * 111200
      if (Math.hypot(dxM, dyM) < 80) continue
      const sector = resolveCompassSector(dxM, dyM)
      const bucket = sectorBuckets.get(sector.key)
      const weight = Math.max(1, g.demand) * Math.max(1, g.scoreDrop + (g.newlyCovered ? 15 : 0))
      bucket.weightedRelief += weight
      bucket.reliefPctSum += g.reliefPct
      bucket.gridCount += 1
      bucket.sumLngW += g.centroid[0] * weight
      bucket.sumLatW += g.centroid[1] * weight
      bucket.maxDistKm = Math.max(bucket.maxDistKm, g.distKm)
      if (g.reliefPct > bucket.topGridReliefPct) {
        bucket.topGridReliefPct = g.reliefPct
        bucket.topGridId = g.gridId
      }
    }
  }

  const rawDirections = Array.from(sectorBuckets.values())
    .filter(b => b.gridCount > 0 && b.weightedRelief > 0)
    .sort((a, b) => b.weightedRelief - a.weightedRelief)

  const peakWeight = rawDirections[0]?.weightedRelief || 1
  const reliefDirections = rawDirections.map((b, idx) => {
    const shareNorm = clamp(b.weightedRelief / peakWeight, 0.2, 1)
    return {
      key: b.key,
      label: b.label,
      shortLabel: b.shortLabel,
      centerDeg: b.centerDeg,
      gridCount: b.gridCount,
      avgReliefPct: roundTo(b.reliefPctSum / b.gridCount, 1),
      topGridId: b.topGridId,
      topGridReliefPct: b.topGridReliefPct,
      strengthNorm: roundTo(shareNorm, 2),
      isPrimary: idx < 3 && shareNorm >= 0.32,
      targetCoords: [b.sumLngW / b.weightedRelief, b.sumLatW / b.weightedRelief],
    }
  })

  // 5. 汇总影响圈 4 项核心对比指标（不按全区稀释）
  const anchorGrid = localGrids.find(g => g.isAnchor) || localGrids[0]
  // 影响圈物理既有在服总枪力 + 本方案新增等效枪力
  let ringBeforeGuns = 0
  for (const st of availableStations) {
    const dKm = approxMetersBetween(st.coordinates, primarySite.coordinates) / 1000
    if (dKm <= 1.6) ringBeforeGuns += st.equivGuns
  }
  const totalAddedEquivGuns = hasAddedPlan
    ? siteSpecs.reduce((sum, s) => sum + s.equivGuns, 0)
    : 0
  const ringBeforeRounded = roundTo(ringBeforeGuns, 1)
  const ringAfterRounded = roundTo(ringBeforeGuns + totalAddedEquivGuns, 1)
  const supplyGrowthPct = ringBeforeGuns > 0.5
    ? roundTo((totalAddedEquivGuns / ringBeforeGuns) * 100, 1)
    : (totalAddedEquivGuns > 0 ? 100 : 0)

  const beforeAvgMin = timeWeightTotal > 0 ? roundTo(beforeTimeWeighted / timeWeightTotal, 2) : null
  const afterAvgMin = timeWeightTotal > 0 ? roundTo(afterTimeWeighted / timeWeightTotal, 2) : null
  const avgMinDrop = (beforeAvgMin !== null && afterAvgMin !== null)
    ? roundTo(Math.max(0, beforeAvgMin - afterAvgMin), 2)
    : 0

  const relievedStations = Array.isArray(relief?.relievedStations) ? relief.relievedStations : []
  const maxStationLoadDropPct = relievedStations.length > 0
    ? roundTo(Math.max(...relievedStations.map(s => s.loadDropPct || 0)), 1)
    : 0
  const maxQueueDropMin = relief?.maxQueueDropMin ?? 0
  const primaryDirections = reliefDirections.filter(d => d.isPrimary)

  // 按单支 120kW 等效快充枪日均周转 18 车次估算影响圈可服务车辆数
  const DAILY_VEHICLES_PER_EQUIV_GUN = 18
  const servedVehiclesBefore = Math.round(ringBeforeGuns * DAILY_VEHICLES_PER_EQUIV_GUN)
  const servedVehiclesAdded = Math.round(totalAddedEquivGuns * DAILY_VEHICLES_PER_EQUIV_GUN)
  const servedVehiclesAfter = servedVehiclesBefore + servedVehiclesAdded

  const localDemandBefore = roundTo(localDemandSum, 1)
  const localDemandReduced = roundTo(Math.min(localDemandSum, localDemandReducedSum), 1)
  const localDemandAfter = roundTo(Math.max(0, localDemandBefore - localDemandReduced), 1)
  const localDemandReliefPct = localDemandBefore > 0.1
    ? roundTo((localDemandReduced / localDemandBefore) * 100, 1)
    : 0

  const relievedStationsTop = relievedStations.slice(0, 2).map(s => ({
    id: s.id,
    name: s.name || s.id,
    coordinates: Array.isArray(s.coordinates) ? s.coordinates : null,
    beforeLoadPct: s.beforeLoadPct ?? 0,
    afterLoadPct: s.afterLoadPct ?? 0,
    loadDropPct: s.loadDropPct ?? 0,
    queueDropMin: s.queueDropMin ?? 0,
  }))

  return {
    anchorGridId: anchorGrid.gridId,
    anchorCoords: primarySite.coordinates,
    anchorCode: primarySite.code || 'P1',
    anchorName: primarySite.shortName || primarySite.name || anchorGrid.gridId,
    hasAddedPlan,
    radiusKm,
    localGridCount: localGrids.length,
    localDemandSum: roundTo(localDemandSum, 1),
    localGrids,
    siteSpecs,
    reliefDirections,
    primaryDirections,
    summary: {
      anchorBeforePressure: anchorGrid.beforePressureScore,
      anchorAfterPressure: anchorGrid.afterPressureScore,
      anchorReliefPct: anchorGrid.reliefPct,
      localDemandBefore,
      localDemandAfter,
      localDemandReduced,
      localDemandReliefPct,
      localBeforeGuns: ringBeforeRounded,
      localAfterGuns: ringAfterRounded,
      localAddedGuns: roundTo(totalAddedEquivGuns, 1),
      supplyGrowthPct,
      servedVehiclesBefore,
      servedVehiclesAfter,
      servedVehiclesAdded,
      affectedGridCount,
      beforeAvgMin,
      afterAvgMin,
      avgMinDrop,
      newlyCoveredCount,
      primaryDirectionText: primaryDirections.length > 0
        ? primaryDirections.slice(0, 2).map(d => d.label).join(' · ')
        : '以本六边形为主',
      maxStationLoadDropPct,
      maxQueueDropMin,
      relievedStationCount: relievedStations.length,
      relievedStationsTop,
    },
  }
}

// 统一入口：生成单个候选站或自定义缓冲区 P1 的「建后四维综合影响评估报告」
export function buildSitePostConstructionImpact({
  candidate,
  stationConfig = null,
  zoneGridIds = [],
  gridBaselines = {},
  candidateTravelMinutes = {},
  demandByGridId = {},
  demandSnapshot = null,
  stations = [],
  roadSpeedsGeojson = null,
  dayType = 'weekday',
  timePeriod = 'morning',
  travelLimitMinutes = FIXED_SITE_TRAVEL_LIMIT_MIN,
} = {}) {
  if (!candidate || candidate.feasible === false) return null

  const effectiveConfig = computeStationConfigMetrics(candidate.stationConfig || stationConfig || {})

  const spatial = computeSpatialCoverageAndEquity({
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    demandSnapshot,
    selectedCandidateIds: [candidate.id],
    travelLimitMinutes,
  })

  const relief = computeNearbyStationRelief({
    candidate,
    stationConfig: effectiveConfig,
    stations,
    dayType,
    timePeriod,
    maxRelievedStations: 5,
  })

  const loadEcon = computeLoadAndInvestment({
    candidate,
    stationConfig: effectiveConfig,
    demandSnapshot,
    dayType,
  })

  const trafficCarbon = computeTrafficAndCarbon({
    candidate,
    spatial,
    loadEcon,
    roadSpeedsGeojson,
    dayType,
    timePeriod,
  })

  return {
    candidateId: candidate.id,
    candidateCode: candidate.code,
    stationConfig: effectiveConfig,
    spatial,
    relief,
    loadEcon,
    trafficCarbon,
  }
}
