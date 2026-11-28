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
