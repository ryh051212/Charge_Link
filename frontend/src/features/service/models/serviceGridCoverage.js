// 服务分析「网格保障」视图纯数据与着色模型（方案 3C）：
// 1. 复用双通道 E2SFCA（twoStepAccess）与站点负荷/排队估算，消除仅看单站孤岛的局限；
// 2. 支持「保障率 Sat_i（默认）」「可达站数」两项指标着色，并按同一基准 gridId 融合格内空间包含实体与全区经验排名；
// 3. 严格区分已知零值 0 与缺失值 null / G0（矩阵未就绪或数据缺失一律灰态虚线，不计入全区排名分母，绝不伪造盲区）。

import { estimateQueueWaitMinutes } from './serviceQueueModel.js'
import { stationLoadAtHour } from './serviceStationLoad.js'
import { parseOpeningHoursMask } from './serviceStationProfile.js'

export const SERVICE_GRID_COVERAGE_METRICS = [
  {
    key: 'sat',
    label: '保障率 Sat_i',
    shortLabel: '保障率',
    description: '保障率（Sat_i）：基于截断高斯衰减 E2SFCA 计算的 10 分钟车程内综合供需匹配度（0–100%），色带按总保障率着色；点击网格可查看全区排位、格内站点与快/慢充短板。',
  },
  {
    key: 'reachable',
    label: '可达站数',
    shortLabel: '可达站',
    description: '可达站数：基于格内 POI 需求加权代表点（无 POI 时回退几何中心）估算 10 分钟情景车程内可达在服站数；高斯衰减下近站权重更高。',
  },
]

export const SERVICE_GRID_COVERAGE_LEGENDS = {
  sat: [
    { label: '高保障 ≥85%', color: '#10b981' },
    { label: '基本 60–85%', color: '#38bdf8' },
    { label: '低供 30–60%', color: '#f59e0b' },
    { label: '紧张/盲区 <30%', color: '#ef4444' },
    { label: '待核/无矩阵', color: '#94a3b8' },
  ],
  reachable: [
    { label: '≥10 站', color: '#0f766e' },
    { label: '5–9 站', color: '#0ea5e9' },
    { label: '2–4 站', color: '#60a5fa' },
    { label: '1 站单点', color: '#f59e0b' },
    { label: '0 站盲区', color: '#ef4444' },
    { label: '待核/无矩阵', color: '#94a3b8' },
  ],
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function medianOfSorted(sorted) {
  const n = sorted.length
  if (n === 0) return null
  const mid = Math.floor(n / 2)
  return n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// 计算当前网格在全区有效网格（剔除 G0 / 缺失路网格）中的竞争排名、经验百分位与中位数对照。
function buildDistrictCoverageRanking(twoStepAccess, currentEntry) {
  if (!(twoStepAccess?.gridById instanceof Map) || !currentEntry) return null
  const currentSat = finiteOrNull(currentEntry.satisfaction)
  if (currentSat === null) return null

  const validEntries = []
  for (const entry of twoStepAccess.gridById.values()) {
    if (!entry || entry.gClass === 'G0' || entry.missingRoute) continue
    const sat = finiteOrNull(entry.satisfaction)
    if (sat === null) continue
    validEntries.push({
      sat,
      gap: finiteOrNull(entry.gapVehicles) ?? 0,
      reachable: Array.isArray(entry.reachableStations)
        ? entry.reachableStations.length
        : (finiteOrNull(entry.reachableStationCount) ?? 0),
    })
  }
  const n = validEntries.length
  if (n === 0) return null

  const EPS = 1e-9
  let satBetter = 0
  let satTied = 0
  let satWorse = 0
  for (const row of validEntries) {
    if (row.sat > currentSat + EPS) satBetter += 1
    else if (row.sat < currentSat - EPS) satWorse += 1
    else satTied += 1
  }

  const satSorted = validEntries.map(r => r.sat).sort((a, b) => a - b)
  const medianSat = medianOfSorted(satSorted)
  const meanSat = satSorted.reduce((s, v) => s + v, 0) / n
  const currentSatPct = Number((currentSat * 100).toFixed(1))
  const districtMedianSatPct = Number((medianSat * 100).toFixed(1))
  const districtMeanSatPct = Number((meanSat * 100).toFixed(1))

  const currentGap = finiteOrNull(currentEntry.gapVehicles) ?? 0
  const gapGridEntries = validEntries.filter(r => r.gap > EPS)
  const gapRank = currentGap > EPS
    ? gapGridEntries.filter(r => r.gap > currentGap + EPS).length + 1
    : null

  const currentReachable = Array.isArray(currentEntry.reachableStations)
    ? currentEntry.reachableStations.length
    : (finiteOrNull(currentEntry.reachableStationCount) ?? 0)
  const reachableRank = validEntries.filter(r => r.reachable > currentReachable).length + 1
  const reachableSorted = validEntries.map(r => r.reachable).sort((a, b) => a - b)
  const districtMedianReachable = medianOfSorted(reachableSorted)

  // 经验百分位：当前格保障率高于全区多少比例的其他有效网格（0–100%）
  const satBetterThanPct = n > 1 ? Math.round((satWorse / (n - 1)) * 100) : 100

  return {
    validGridCount: n,
    satRank: satBetter + 1,
    satTiedCount: satTied,
    satBetterThanPct,
    districtMedianSatPct,
    districtMeanSatPct,
    deltaVsMedianPct: Number((currentSatPct - districtMedianSatPct).toFixed(1)),
    gapRank,
    districtGapGridCount: gapGridEntries.length,
    reachableRank,
    districtMedianReachable: districtMedianReachable != null ? Number(districtMedianReachable.toFixed(1)) : null,
  }
}

function isStationOpenAtHour(station, activeHour) {
  if (!station) return false
  if (station.statusKey === 'unavailable' || station.publicAccess === false) return false
  if (typeof activeHour !== 'number' || !Number.isFinite(activeHour)) return true
  const mask = parseOpeningHoursMask({
    openingHours: station.openingHours,
    dailyOpenHours: station.dailyOpenHours ?? null,
    publicAccess: station.publicAccess,
  })
  return !mask.known || mask.hours[activeHour] !== false
}

function resolveStationHourLoadPct(sid, stationLoads, accessStation, activeHour, stationMeta = null) {
  if (stationMeta && !isStationOpenAtHour(stationMeta, activeHour)) return null
  if (stationLoads && typeof activeHour === 'number' && Number.isFinite(activeHour)) {
    const atHour = stationLoadAtHour(stationLoads, sid, activeHour, null)
    const hrPct = finiteOrNull(atHour?.loadPct)
    if (hrPct !== null) return hrPct
    // 若已加载该小时所属路网负荷且返回 null，说明该站在当前小时闭站或无供给，不可回退时段均值
    if (stationLoads.source === 'network' || stationLoads.isAllPeriodLocked) return null
  }
  const loadRow = stationLoads?.byId instanceof Map ? stationLoads.byId.get(sid) || null : null
  return finiteOrNull(loadRow?.loadPct ?? accessStation?.loadPct)
}

function estimateStationWaitMinutes(station, loadRow, explicitLoadPct = null, activeHour = null) {
  if (!station || !isStationOpenAtHour(station, activeHour)) return null
  const loadPct = finiteOrNull(explicitLoadPct ?? loadRow?.loadPct)
  if (loadPct === null) return null
  const bd = loadRow?.capacityBreakdown || {}
  const q = estimateQueueWaitMinutes({
    isOpen: true,
    statusKey: station.statusKey || 'available',
    currentLoadPct: loadPct,
    dcGuns: bd.dcGuns ?? station.dcGuns ?? null,
    acGuns: bd.acGuns ?? station.acGuns ?? null,
    effectiveGuns: bd.effectiveGuns ?? station.effectiveGuns ?? null,
    dcGunRatedKw: bd.dcGunRatedKw ?? station.dcGunRatedKw ?? null,
    acGunRatedKw: bd.acGunRatedKw ?? station.acGunRatedKw ?? null,
  })
  return finiteOrNull(q?.rawEstimatedMinutes ?? q?.estimatedMinutes)
}

function buildInCellSummary({ gridDetail, stationMetaById, stationLoads, twoStepAccess, activeHour, hexSummary }) {
  const areaKm2 = finiteOrNull(hexSummary?.areaKm2)
  if (!gridDetail) {
    return {
      hasDemandDetail: false,
      areaKm2,
      poiCount: null,
      dominantZoneLabel: null,
      demandIndex: null,
      demandRank: null,
      totalGridCount: null,
      estimatedOwnerScale: null,
      dcDemandVehicles: null,
      acDemandVehicles: null,
      stationsLoaded: false,
      inCellStationCount: null,
      inCellDcGuns: null,
      inCellAcGuns: null,
      inCellTotalGuns: null,
      inCellInstalledPowerKw: null,
      inCellCapacityVehicles: null,
      inCellDcCapacityVehicles: null,
      inCellAcCapacityVehicles: null,
      inCellUnknownCapacityCount: 0,
      inCellAvgLoadPct: null,
      inCellOverWarnCount: null,
      inCellBusyCount: null,
      inCellSmoothCount: null,
      inCellStations: [],
      inCellStationIds: new Set(),
    }
  }

  const stationsLoaded = gridDetail.stationsLoaded !== false
  const rawStations = stationsLoaded && Array.isArray(gridDetail.stations) ? gridDetail.stations : []
  const inCellStationIds = new Set()
  let dcGunsSum = 0
  let acGunsSum = 0
  let totalGunsSum = 0
  let hasAnyGunCount = false
  let powerSum = 0
  let hasAnyPower = false
  let capacitySum = 0
  let dcCapacitySum = 0
  let acCapacitySum = 0
  let knownCapacityCount = 0
  let unknownCapacityCount = 0
  let loadSum = 0
  let knownLoadCount = 0
  let overWarnCount = 0
  let busyCount = 0
  let smoothCount = 0

  const inCellStations = rawStations
    .map(raw => {
      const sid = String(raw?.id ?? '')
      if (!sid) return null
      inCellStationIds.add(sid)
      const meta = stationMetaById.get(sid) || null
      const loadRow = stationLoads?.byId instanceof Map ? stationLoads.byId.get(sid) || null : null
      const accessStation = twoStepAccess?.stationById instanceof Map
        ? twoStepAccess.stationById.get(sid) || null
        : null
      const dcGuns = finiteOrNull(meta?.dcGuns ?? raw?.dcGuns)
      const acGuns = finiteOrNull(meta?.acGuns ?? raw?.acGuns)
      const gunCount = finiteOrNull(meta?.gunCount ?? raw?.gunCount)
        ?? ((dcGuns !== null || acGuns !== null) ? (dcGuns ?? 0) + (acGuns ?? 0) : null)
      const installedPowerKw = finiteOrNull(meta?.installedPowerKw ?? raw?.installedPowerKw)
      const capTotal = finiteOrNull(loadRow?.capacityVehicles ?? accessStation?.capacityVehicles)
      const capDc = finiteOrNull(loadRow?.dcCapacityVehicles ?? accessStation?.dcCapacityVehicles)
      const capAc = finiteOrNull(loadRow?.acCapacityVehicles ?? accessStation?.acCapacityVehicles)
      if (dcGuns !== null) dcGunsSum += dcGuns
      if (acGuns !== null) acGunsSum += acGuns
      if (gunCount !== null) {
        totalGunsSum += gunCount
        hasAnyGunCount = true
      }
      if (installedPowerKw !== null) {
        powerSum += installedPowerKw
        hasAnyPower = true
      }
      if (capTotal !== null) {
        capacitySum += capTotal
        dcCapacitySum += capDc ?? 0
        acCapacitySum += capAc ?? 0
        knownCapacityCount += 1
      } else {
        unknownCapacityCount += 1
      }
      const loadPct = resolveStationHourLoadPct(sid, stationLoads, accessStation, activeHour, meta)
      if (loadPct !== null) {
        loadSum += loadPct
        knownLoadCount += 1
        if (loadPct >= 85) overWarnCount += 1
        else if (loadPct >= 65) busyCount += 1
        else smoothCount += 1
      }
      const waitMinutes = estimateStationWaitMinutes(
        meta || { id: sid, statusKey: raw?.statusKey || 'available', dcGuns, acGuns },
        loadRow || accessStation,
        loadPct,
        activeHour,
      )
      return {
        stationId: sid,
        name: meta?.name || raw?.name || sid,
        address: meta?.address || raw?.address || '',
        statusKey: meta?.statusKey || raw?.statusKey || 'available',
        statusLabel: meta?.statusLabel || raw?.statusLabel || '',
        dcGuns,
        acGuns,
        gunCount,
        installedPowerKw,
        capacityVehicles: capTotal,
        loadPct,
        waitMinutes,
        station: meta,
      }
    })
    .filter(Boolean)
    .sort((a, b) => (b.loadPct ?? -1) - (a.loadPct ?? -1) || (b.gunCount ?? -1) - (a.gunCount ?? -1) || a.stationId.localeCompare(b.stationId))

  const inCellCapacityVehicles = !stationsLoaded
    ? null
    : (inCellStations.length === 0
      ? 0
      : (knownCapacityCount > 0 ? Number(capacitySum.toFixed(1)) : null))
  const inCellDcCapacityVehicles = !stationsLoaded
    ? null
    : (inCellStations.length === 0
      ? 0
      : (knownCapacityCount > 0 ? Number(dcCapacitySum.toFixed(1)) : null))
  const inCellAcCapacityVehicles = !stationsLoaded
    ? null
    : (inCellStations.length === 0
      ? 0
      : (knownCapacityCount > 0 ? Number(acCapacitySum.toFixed(1)) : null))

  const inCellAvgLoadPct = stationsLoaded && knownLoadCount > 0
    ? Number((loadSum / knownLoadCount).toFixed(1))
    : null

  return {
    hasDemandDetail: true,
    areaKm2,
    poiCount: gridDetail.poisLoaded === false ? null : finiteOrNull(gridDetail.poiCount),
    dominantZoneLabel: gridDetail.dominantZone?.label || null,
    demandIndex: finiteOrNull(gridDetail.demandIndex),
    demandRank: finiteOrNull(gridDetail.demandRank),
    totalGridCount: finiteOrNull(gridDetail.totalGridCount),
    estimatedOwnerScale: finiteOrNull(gridDetail.estimatedOwnerScale),
    dcDemandVehicles: finiteOrNull(gridDetail.dcDemandVehicles),
    acDemandVehicles: finiteOrNull(gridDetail.acDemandVehicles),
    stationsLoaded,
    inCellStationCount: stationsLoaded ? inCellStations.length : null,
    inCellDcGuns: stationsLoaded && hasAnyGunCount ? dcGunsSum : null,
    inCellAcGuns: stationsLoaded && hasAnyGunCount ? acGunsSum : null,
    inCellTotalGuns: stationsLoaded && hasAnyGunCount ? totalGunsSum : null,
    inCellInstalledPowerKw: stationsLoaded && hasAnyPower ? Math.round(powerSum) : null,
    inCellCapacityVehicles,
    inCellDcCapacityVehicles,
    inCellAcCapacityVehicles,
    inCellUnknownCapacityCount: stationsLoaded ? unknownCapacityCount : 0,
    inCellAvgLoadPct,
    inCellOverWarnCount: stationsLoaded ? overWarnCount : null,
    inCellBusyCount: stationsLoaded ? busyCount : null,
    inCellSmoothCount: stationsLoaded ? smoothCount : null,
    inCellStations,
    inCellStationIds,
  }
}

/**
 * 为指定网格构建「网格保障」视图结构化详情、全区相对排名、格内实体画像与 10 分钟实际可达站清单。
 */
export function buildServiceGridCoverageDetail({
  gridId,
  twoStepAccess = null,
  stationLoads = null,
  stations = [],
  demandSnapshot = null,
  activeHour = null,
  metric = 'sat',
  hexSummary = null,
} = {}) {
  const gid = String(gridId || '').trim()
  if (!gid) return null
  const gridEntry = twoStepAccess?.gridById instanceof Map
    ? twoStepAccess.gridById.get(gid) || null
    : null
  const stationMetaById = new Map()
  for (const st of Array.isArray(stations) ? stations : []) {
    if (st?.id != null) stationMetaById.set(String(st.id), st)
  }

  const gridDetail = demandSnapshot?.detailsByGridId instanceof Map
    ? demandSnapshot.detailsByGridId.get(gid) || null
    : null
  const inCell = buildInCellSummary({
    gridDetail,
    stationMetaById,
    stationLoads,
    twoStepAccess,
    activeHour,
    hexSummary,
  })

  const isMissing = !gridEntry || gridEntry.gClass === 'G0' || Boolean(gridEntry.missingRoute)
  const rawReachable = Array.isArray(gridEntry?.reachableStations) ? gridEntry.reachableStations : []
  const reachableStations = rawReachable
    .map(item => {
      const sid = String(item?.stationId ?? '')
      if (!sid) return null
      const meta = stationMetaById.get(sid) || null
      const loadRow = stationLoads?.byId instanceof Map ? stationLoads.byId.get(sid) || null : null
      const accessStation = twoStepAccess?.stationById instanceof Map
        ? twoStepAccess.stationById.get(sid) || null
        : null
      const loadPct = resolveStationHourLoadPct(sid, stationLoads, accessStation, activeHour, meta)
      const waitMinutes = estimateStationWaitMinutes(meta || { id: sid, statusKey: 'available' }, loadRow || accessStation, loadPct, activeHour)
      return {
        stationId: sid,
        name: meta?.name || sid,
        address: meta?.address || '',
        lng: finiteOrNull(meta?.lng),
        lat: finiteOrNull(meta?.lat),
        travelMinutes: finiteOrNull(item?.travelMinutes),
        weight: finiteOrNull(item?.weight),
        supplyRatio: finiteOrNull(item?.supplyRatio ?? accessStation?.supplyRatio),
        loadPct,
        waitMinutes,
        isInCell: inCell.inCellStationIds.has(sid),
        station: meta,
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.travelMinutes ?? 999) - (b.travelMinutes ?? 999) || a.stationId.localeCompare(b.stationId))

  const waitValues = reachableStations.map(st => st.waitMinutes).filter(v => v !== null)
  const avgQueueMinutes = waitValues.length > 0
    ? Number((waitValues.reduce((s, v) => s + v, 0) / waitValues.length).toFixed(1))
    : null

  const matrixReady = Boolean(twoStepAccess?.gridById instanceof Map && twoStepAccess.gridById.size > 0)
  const ranking = matrixReady && !isMissing
    ? buildDistrictCoverageRanking(twoStepAccess, gridEntry)
    : null

  const demandVehicles = isMissing ? null : finiteOrNull(gridEntry?.demandVehicles)
  const dcDemandVehicles = isMissing
    ? null
    : (finiteOrNull(gridEntry?.dcDemandVehicles) ?? inCell.dcDemandVehicles)
  const acDemandVehicles = isMissing
    ? null
    : (finiteOrNull(gridEntry?.acDemandVehicles) ?? inCell.acDemandVehicles)
  const gapVehicles = isMissing ? null : finiteOrNull(gridEntry?.gapVehicles)
  const gapDc = isMissing ? null : finiteOrNull(gridEntry?.gapDc)
  const gapAc = isMissing ? null : finiteOrNull(gridEntry?.gapAc)
  const servedVehicles = isMissing
    ? null
    : (finiteOrNull(gridEntry?.servedVehicles)
      ?? (demandVehicles !== null && gapVehicles !== null ? Math.max(0, demandVehicles - gapVehicles) : null))
  const servedDc = isMissing
    ? null
    : (finiteOrNull(gridEntry?.servedDc)
      ?? (dcDemandVehicles !== null && gapDc !== null ? Math.max(0, dcDemandVehicles - gapDc) : null))
  const servedAc = isMissing
    ? null
    : (finiteOrNull(gridEntry?.servedAc)
      ?? (acDemandVehicles !== null && gapAc !== null ? Math.max(0, acDemandVehicles - gapAc) : null))
  const localSelfSufficiencyPct = !isMissing
    && inCell.inCellCapacityVehicles !== null
    && demandVehicles !== null
    && demandVehicles > 0
    ? Number(((inCell.inCellCapacityVehicles / demandVehicles) * 100).toFixed(1))
    : null
  const reachable3MinCount = isMissing
    ? null
    : reachableStations.filter(st => st.travelMinutes !== null && st.travelMinutes <= 3 + 1e-9).length
  const reachable5MinCount = isMissing
    ? null
    : reachableStations.filter(st => st.travelMinutes !== null && st.travelMinutes <= 5 + 1e-9).length

  return {
    gridId: gid,
    activeMetric: metric === 'reachable' ? 'reachable' : 'sat',
    matrixReady,
    isMissing,
    missingRoute: Boolean(gridEntry?.missingRoute),
    gClass: gridEntry?.gClass || 'G0',
    gClassDc: gridEntry?.gClassDc || null,
    gClassAc: gridEntry?.gClassAc || null,
    shortfallTag: gridEntry?.shortfallTag || '',
    gSubLabel: gridEntry?.gSubLabel || (!matrixReady ? '矩阵加载中' : (isMissing ? '数据待核 / 无路网矩阵' : '')),
    demandVehicles,
    dcDemandVehicles,
    acDemandVehicles,
    servedVehicles,
    servedDc,
    servedAc,
    localSelfSufficiencyPct,
    satisfaction: isMissing ? null : finiteOrNull(gridEntry?.satisfaction),
    satisfactionPct: !isMissing && finiteOrNull(gridEntry?.satisfaction) !== null
      ? Number((gridEntry.satisfaction * 100).toFixed(1))
      : null,
    satDcPct: !isMissing && finiteOrNull(gridEntry?.satDc) !== null
      ? Number((gridEntry.satDc * 100).toFixed(1))
      : null,
    satAcPct: !isMissing && finiteOrNull(gridEntry?.satAc) !== null
      ? Number((gridEntry.satAc * 100).toFixed(1))
      : null,
    gapVehicles,
    gapDc,
    gapAc,
    isBlind: isMissing ? null : Boolean(gridEntry?.isBlind),
    reachableStationCount: isMissing ? null : reachableStations.length,
    reachable3MinCount,
    reachable5MinCount,
    avgQueueMinutes: isMissing ? null : avgQueueMinutes,
    minTravelMinutes: isMissing ? null : finiteOrNull(gridEntry?.minTravelMinutes),
    worstScenario: isMissing ? null : (gridEntry?.worstScenario || null),
    worstSatisfactionPct: !isMissing && finiteOrNull(gridEntry?.worstSatisfaction) !== null
      ? Number((gridEntry.worstSatisfaction * 100).toFixed(1))
      : null,
    gapScenarioCount: isMissing ? null : finiteOrNull(gridEntry?.gapScenarioCount),
    blindScenarioCount: isMissing ? null : finiteOrNull(gridEntry?.blindScenarioCount),
    ranking,
    inCell: {
      hasDemandDetail: inCell.hasDemandDetail,
      areaKm2: inCell.areaKm2,
      poiCount: inCell.poiCount,
      dominantZoneLabel: inCell.dominantZoneLabel,
      demandIndex: inCell.demandIndex,
      demandRank: inCell.demandRank,
      totalGridCount: inCell.totalGridCount,
      estimatedOwnerScale: inCell.estimatedOwnerScale,
      dcDemandVehicles: inCell.dcDemandVehicles,
      acDemandVehicles: inCell.acDemandVehicles,
      stationsLoaded: inCell.stationsLoaded,
      inCellStationCount: inCell.inCellStationCount,
      inCellDcGuns: inCell.inCellDcGuns,
      inCellAcGuns: inCell.inCellAcGuns,
      inCellTotalGuns: inCell.inCellTotalGuns,
      inCellInstalledPowerKw: inCell.inCellInstalledPowerKw,
      inCellCapacityVehicles: inCell.inCellCapacityVehicles,
      inCellDcCapacityVehicles: inCell.inCellDcCapacityVehicles,
      inCellAcCapacityVehicles: inCell.inCellAcCapacityVehicles,
      inCellUnknownCapacityCount: inCell.inCellUnknownCapacityCount,
      inCellAvgLoadPct: inCell.inCellAvgLoadPct,
      inCellOverWarnCount: inCell.inCellOverWarnCount,
      inCellBusyCount: inCell.inCellBusyCount,
      inCellSmoothCount: inCell.inCellSmoothCount,
      inCellStations: inCell.inCellStations,
    },
    reachableStations,
    centerLng: finiteOrNull(hexSummary?.centerLng),
    centerLat: finiteOrNull(hexSummary?.centerLat),
  }
}

/**
 * 解析「网格保障」视图下单个六边形的填充与描边样式（严守 null ≠ 0 与暗色底图适配）。
 */
export function resolveServiceGridCoverageStyle({
  gridEntry = null,
  metric = 'sat',
  darkTheme = false,
  selected = false,
  hovered = false,
} = {}) {
  const missingStyle = {
    tier: 'missing',
    fillColor: darkTheme ? '#334155' : '#cbd5e1',
    fillOpacity: selected ? 0.52 : (hovered ? 0.42 : 0.28),
    strokeColor: selected ? (darkTheme ? '#f8fafc' : '#0f172a') : (darkTheme ? '#64748b' : '#94a3b8'),
    strokeWeight: selected ? 2.4 : (hovered ? 1.6 : 1),
    strokeStyle: 'dashed',
  }

  if (!gridEntry || gridEntry.gClass === 'G0' || gridEntry.missingRoute) {
    return missingStyle
  }

  let fillColor = '#94a3b8'
  let strokeColor = darkTheme ? '#475569' : '#ffffff'
  let tier = 'missing'

  if (metric === 'reachable') {
    const count = finiteOrNull(gridEntry.reachableStationCount)
    if (count === null) return missingStyle
    if (count === 0) {
      tier = 'blind'
      fillColor = '#ef4444'
    } else if (count === 1) {
      tier = 'single'
      fillColor = '#f59e0b'
    } else if (count <= 4) {
      tier = 'low'
      fillColor = '#60a5fa'
    } else if (count <= 9) {
      tier = 'mid'
      fillColor = '#0ea5e9'
    } else {
      tier = 'high'
      fillColor = '#0f766e'
    }
  } else {
    const sat = finiteOrNull(gridEntry.satisfaction)
    if (sat === null) return missingStyle
    if (gridEntry.isBlind || sat < 0.3) {
      tier = 'critical'
      fillColor = '#ef4444'
    } else if (sat < 0.6) {
      tier = 'shortage'
      fillColor = '#f59e0b'
    } else if (sat < 0.85) {
      tier = 'fair'
      fillColor = '#38bdf8'
    } else {
      tier = 'healthy'
      fillColor = '#10b981'
    }
  }

  if (selected) strokeColor = darkTheme ? '#f8fafc' : '#0f172a'
  else if (hovered) strokeColor = darkTheme ? '#e2e8f0' : '#334155'

  return {
    tier,
    fillColor,
    fillOpacity: selected ? 0.72 : (hovered ? 0.62 : (darkTheme ? 0.56 : 0.48)),
    strokeColor,
    strokeWeight: selected ? 2.6 : (hovered ? 1.8 : 1.0),
    strokeStyle: 'solid',
  }
}
