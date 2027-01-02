import {
  buildServiceHourlySeries,
  hourToTimePeriod,
  normalizeHourIndex,
  SERVICE_LOAD_CAUTION_PCT,
  SERVICE_LOAD_WARNING_PCT,
} from './serviceHourlyCurve.js'
import {
  formatStationShortTitle,
  parseOpeningHoursMask,
} from './serviceLiveStatus.js'
import { DEFAULT_TRAVEL_TIME_MIN } from './serviceNav.js'
import { computeStationServiceLoads, stationLoadAtHour } from './serviceStationLoad.js'
import { buildDistrictRoadCapabilitySummary } from './serviceRoadNetwork.js'
import { SERVICE_STATION_STATUS } from './serviceMap.js'

// 服务监控左侧三张卡（站点监控总览 / 时段服务效能 / 监控告警）共享纯数据模型：
// 1. 全量基于真实 S04 247 座站点结构化列表与 S04_20261122 分时需求曲线计算，无 DOM 副作用；
// 2. 四类状态（在服 / 闭站 / 非公开 / 待核）互斥且穷尽全区站点，不伪造 S04 缺失的「维护」遥测；
// 3. 未传入 S06 有向路网标注时，「10 分钟路网覆盖」「平均到站时长」「路网盲区」一律如实返回未接入状态（null / ready: false），绝不编造分钟数或虚假盲区网格。

// 站点监控总览 4 分类视觉字典（严格以地图站点点位配色 SERVICE_STATION_STATUS 为单一真源）
export const OVERVIEW_SEGMENT_META = [
  { key: 'in_service', label: '在服', color: SERVICE_STATION_STATUS.available.color },
  { key: 'closed', label: '闭站', color: SERVICE_STATION_STATUS.unavailable.color },
  { key: 'private', label: '非公开', color: SERVICE_STATION_STATUS.unavailable.color },
  { key: 'review', label: '待核', color: SERVICE_STATION_STATUS.review.color },
]

function formatClockLabel(hour) {
  return `${String(normalizeHourIndex(hour)).padStart(2, '0')}:00`
}

// 判定单座站点在指定时刻（0~23）所属的 4 分类监控桶与细分子原因：
// - 与 serviceMap.js 的地图状态分类保持一致，并进一步结合 S04 营业时段掩码区分「在服」与「非营业闭站」
export function classifyStationMonitoringBucket(station, activeHour = 9) {
  const safeHour = normalizeHourIndex(activeHour)

  if (!station) {
    return { bucket: 'review', subKind: 'unknown' }
  }

  // 1. 魏都区研究边界外（周边缓冲站点）归入「待核」，不计入区内有效供给
  if (station.insideBoundary === false) {
    return { bucket: 'review', subKind: 'outside_boundary' }
  }

  // 2. 区内明确非公开或暂停开放站点：区分「暂停开放（闭站）」与「内部专用/不对外开放（非公开）」
  if (station.publicAccess === false) {
    if (station.accessPolicy === '暂停开放' || station.openingHours === '暂停开放') {
      return { bucket: 'closed', subKind: 'paused' }
    }
    if (!station.accessPolicy && station.dailyOpenHours === 0) {
      return { bucket: 'closed', subKind: 'paused' }
    }
    return { bucket: 'private', subKind: 'non_public' }
  }

  // 3. 区内带重卡/公交/换电/出租范围待核标记，或开放属性未知的站点归入「待核」
  const hasReviewFlags = Array.isArray(station.scopeReviewFlags) && station.scopeReviewFlags.length > 0
  if (hasReviewFlags || station.statusKey === 'review' || station.publicAccess !== true) {
    return {
      bucket: 'review',
      subKind: hasReviewFlags ? 'scope_review' : 'unknown',
    }
  }

  // 4. 区内公开站点按 S04 营业时段判断当前时刻是否在服，非营业时段转入「闭站」
  const openingMask = parseOpeningHoursMask({
    openingHours: station.openingHours,
    dailyOpenHours: station.dailyOpenHours ?? null,
    publicAccess: station.publicAccess,
  })
  if (openingMask.known && openingMask.hours[safeHour] === false) {
    return { bucket: 'closed', subKind: 'off_hours' }
  }

  return { bucket: 'in_service', subKind: 'open' }
}

// 构造卡片 2「站点监控总览」所需统计数据（全区 4 类环形分布与在服占比）
export function buildStationOverviewSummary(stations, activeHour = 9) {
  const list = Array.isArray(stations) ? stations : []
  const safeHour = normalizeHourIndex(activeHour)
  const counts = {
    in_service: 0,
    closed: 0,
    private: 0,
    review: 0,
  }
  const breakdown = {
    pausedCount: 0,
    offHoursCount: 0,
    nonPublicCount: 0,
    outsideBoundaryCount: 0,
    scopeReviewCount: 0,
    unknownCount: 0,
  }

  for (const station of list) {
    const classified = classifyStationMonitoringBucket(station, safeHour)
    counts[classified.bucket] += 1
    if (classified.subKind === 'paused') breakdown.pausedCount += 1
    else if (classified.subKind === 'off_hours') breakdown.offHoursCount += 1
    else if (classified.subKind === 'non_public') breakdown.nonPublicCount += 1
    else if (classified.subKind === 'outside_boundary') breakdown.outsideBoundaryCount += 1
    else if (classified.subKind === 'scope_review') breakdown.scopeReviewCount += 1
    else if (classified.subKind === 'unknown') breakdown.unknownCount += 1
  }

  const total = list.length
  const inServiceSharePct = total > 0
    ? Number(((counts.in_service / total) * 100).toFixed(1))
    : null

  const segmentDetails = {
    in_service: '区内公开且当前时刻处于营业时段',
    closed: `暂停开放 ${breakdown.pausedCount} 站 · 非营业时段 ${breakdown.offHoursCount} 站`,
    private: `内部专用 / 不对外开放 ${breakdown.nonPublicCount} 站（S04 未含实时维护遥测）`,
    review: `区外缓冲 ${breakdown.outsideBoundaryCount} 站 · 范围待核 ${breakdown.scopeReviewCount + breakdown.unknownCount} 站`,
  }

  const segments = OVERVIEW_SEGMENT_META.map(meta => {
    const count = counts[meta.key]
    const sharePct = total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0
    return {
      ...meta,
      count,
      sharePct,
      detail: segmentDetails[meta.key],
    }
  })

  return {
    total,
    activeHour: safeHour,
    clockLabel: formatClockLabel(safeHour),
    inServiceCount: counts.in_service,
    closedCount: counts.closed,
    privateCount: counts.private,
    reviewCount: counts.review,
    inServiceSharePct,
    breakdown,
    segments,
  }
}

// 构造卡片 3「时段服务效能」所需统计数据（区内有效服务站点、在服供给枪数/功率，并在传入 S06 路网标注时输出 10 分钟覆盖率与平均到站时长）
export function buildPeriodEfficiencySummary(
  stations,
  activeHour = 9,
  {
    travelTimeMinutes = DEFAULT_TRAVEL_TIME_MIN,
    dayType = 'weekday',
    stationRoadAnnotations = null,
  } = {},
) {
  const list = Array.isArray(stations) ? stations : []
  const safeHour = normalizeHourIndex(activeHour)

  let insideTotalStations = 0
  let inServiceStations = 0
  let insideTotalGuns = 0
  let inServiceGuns = 0
  let inServiceEffectiveGuns = 0
  let inServicePowerKw = 0
  let insideGunKnownCount = 0
  let inServiceGunKnownCount = 0
  let inServiceEffectiveGunKnownCount = 0
  let inServicePowerKnownCount = 0

  for (const station of list) {
    if (!station || station.insideBoundary === false) continue
    insideTotalStations += 1

    const gunCount = typeof station.gunCount === 'number' && Number.isFinite(station.gunCount)
      ? station.gunCount
      : null
    if (gunCount !== null) {
      insideTotalGuns += gunCount
      insideGunKnownCount += 1
    }

    const classified = classifyStationMonitoringBucket(station, safeHour)
    if (classified.bucket !== 'in_service') continue

    inServiceStations += 1
    if (gunCount !== null) {
      inServiceGuns += gunCount
      inServiceGunKnownCount += 1
    }
    if (typeof station.effectiveGuns === 'number' && Number.isFinite(station.effectiveGuns)) {
      inServiceEffectiveGuns += station.effectiveGuns
      inServiceEffectiveGunKnownCount += 1
    }
    if (typeof station.installedPowerKw === 'number' && Number.isFinite(station.installedPowerKw)) {
      inServicePowerKw += station.installedPowerKw
      inServicePowerKnownCount += 1
    }
  }

  const stationRatioPct = insideTotalStations > 0
    ? Number(((inServiceStations / insideTotalStations) * 100).toFixed(1))
    : null
  const gunRatioPct = insideGunKnownCount > 0 && insideTotalGuns > 0
    ? Number(((inServiceGuns / insideTotalGuns) * 100).toFixed(1))
    : null

  const roadPeriod = hourToTimePeriod(safeHour)
  const roadSummary = stationRoadAnnotations
    ? buildDistrictRoadCapabilitySummary(stationRoadAnnotations, dayType, roadPeriod)
    : null
  const hexCov = roadSummary?.loaded ? roadSummary.hexCoverage : null
  const avgReachableMin = typeof hexCov?.avgReachableMinutes === 'number' && Number.isFinite(hexCov.avgReachableMinutes)
    ? hexCov.avgReachableMinutes
    : null
  const avgTravelRatioPct = avgReachableMin != null && travelTimeMinutes > 0
    ? Number(Math.min(100, (avgReachableMin / travelTimeMinutes) * 100).toFixed(1))
    : null

  const coverageThresholdMin = Number(hexCov?.travelTimeLimitMin) || 10
  const voronoiStatus = roadSummary?.loaded
    ? {
        ready: true,
        label: `${coverageThresholdMin} 分钟路网覆盖`,
        statusText: hexCov?.covered10MinPct != null
          ? `${hexCov.covered10MinPct}% · ${roadSummary.avgSpeedKmh}km/h`
          : `均速 ${roadSummary.avgSpeedKmh}km/h`,
        note: `OSM 有向路网 + 政府规范/治堵 + 高德 POI/TTI 情景（非实时遥测）：${hexCov?.covered10MinCount ?? '—'}/${hexCov?.totalGrids ?? '—'} 个网格在 ${coverageThresholdMin} 分钟内可达公开在服站，全区均速 ${roadSummary.avgSpeedKmh} km/h（TTI ${roadSummary.avgTti?.toFixed(2) ?? '--'}）；点击叠加道路耗时图层。`,
      }
    : {
        ready: false,
        label: `${travelTimeMinutes} 分钟路网覆盖`,
        statusText: '暂无路网矩阵',
        note: `当前地区暂无有向路网与 ${travelTimeMinutes} 分钟服务域标注，当前展示 S04 真实供给效能（使用全区均值估算），不绘制虚假服务域。`,
      }

  const avgTravelStatus = avgReachableMin != null
    ? {
        ready: true,
        displayValue: `${avgReachableMin.toFixed(1)} 分 · TTI ${roadSummary.avgTti?.toFixed(2) ?? '--'}`,
        note: `基于有向路网反向 Dijkstra 计算：可达网格至最近在服充电站的平均车程 ${avgReachableMin.toFixed(2)} 分钟（畅通站 ${roadSummary.smoothServiceStationCount} 座，缓行/拥堵受限站 ${roadSummary.constrainedStationCount} 座）。`,
      }
    : {
        ready: false,
        displayValue: '暂无路网矩阵',
        note: '当前地区暂无有向路网最短路径耗时矩阵（使用全区均值估算），当前如实标注未就绪。',
      }

  return {
    activeHour: safeHour,
    clockLabel: formatClockLabel(safeHour),
    travelTimeMinutes,
    voronoiStatus,
    insideTotalStations,
    inServiceStations,
    stationRatioPct,
    insideTotalGuns: insideGunKnownCount > 0 ? insideTotalGuns : null,
    inServiceGuns: inServiceGunKnownCount > 0 ? inServiceGuns : null,
    inServiceEffectiveGuns: inServiceEffectiveGunKnownCount > 0
      ? Number(inServiceEffectiveGuns.toFixed(1))
      : null,
    inServiceEffectiveGunKnownCount,
    inServicePowerKw: inServicePowerKnownCount > 0
      ? Math.round(inServicePowerKw)
      : null,
    gunRatioPct,
    avgTravelMinutes: avgReachableMin,
    avgTravelRatioPct,
    avgTravelStatus,
  }
}

function compareStationsByScale(a, b) {
  const gunsA = typeof a.gunCount === 'number' && Number.isFinite(a.gunCount) ? a.gunCount : -1
  const gunsB = typeof b.gunCount === 'number' && Number.isFinite(b.gunCount) ? b.gunCount : -1
  if (gunsB !== gunsA) return gunsB - gunsA

  const powerA = typeof a.installedPowerKw === 'number' && Number.isFinite(a.installedPowerKw) ? a.installedPowerKw : -1
  const powerB = typeof b.installedPowerKw === 'number' && Number.isFinite(b.installedPowerKw) ? b.installedPowerKw : -1
  if (powerB !== powerA) return powerB - powerA

  return String(a.id || '').localeCompare(String(b.id || ''))
}

// 构造卡片 4「监控告警」3 项监测列表（负荷监测 / 闭站冲突与退出 / 路网盲区）：
// - 负荷项与站点清单、单站抽屉共用同一份时段路网分配结果；
// - 闭站项优先提示当前时刻非营业闭站的公开站，其次提示区内最大规模暂停开放站；
// - 路网盲区在未传入 S06 有向路网标注时如实标注未接入，不计入已触发告警数，也不造假网格编号。
export function buildMonitoringAlerts({
  stations, evTotalVehicles, reliabilityById, hourlyCapacityVehicles, stationLoads,
  demandSnapshot, stationMinutesByGrid,
  dayType = 'weekday',
  activeHour = 9,
  travelTimeMinutes = DEFAULT_TRAVEL_TIME_MIN,
  stationRoadAnnotations = null,
} = {}) {
  const list = Array.isArray(stations) ? stations : []
  const safeHour = normalizeHourIndex(activeHour)
  const loads = stationLoads ?? computeStationServiceLoads({
    stations, dayType, timePeriod: hourToTimePeriod(safeHour), reliabilityById, demandSnapshot, stationMinutesByGrid,
  })
  const series = buildServiceHourlySeries(dayType, {
    evTotalVehicles, hourlyCapacityVehicles: hourlyCapacityVehicles ?? loads.hourlyCapacityVehicles,
  })
  const baseLoadPct = series.hours[safeHour]?.loadPct ?? null

  const inServiceCandidates = []
  const offHoursStations = []
  const pausedStations = []

  for (const station of list) {
    if (!station) continue
    const classified = classifyStationMonitoringBucket(station, safeHour)
    if (classified.bucket === 'in_service') {
      const { loadPct: estimatedLoadPct } = stationLoadAtHour(loads, station.id, safeHour, baseLoadPct)
      inServiceCandidates.push({ station, estimatedLoadPct })
    } else if (classified.bucket === 'closed') {
      if (classified.subKind === 'off_hours') {
        offHoursStations.push(station)
      } else if (classified.subKind === 'paused') {
        pausedStations.push(station)
      }
    }
  }

  // ① 负荷监测项：按估算负荷率降序、规模降序、编号升序确定性选取首位站点
  inServiceCandidates.sort((a, b) => {
    const loadA = a.estimatedLoadPct ?? -1
    const loadB = b.estimatedLoadPct ?? -1
    if (loadB !== loadA) return loadB - loadA
    return compareStationsByScale(a.station, b.station)
  })

  const topLoadCandidate = inServiceCandidates[0] || null
  let loadAlert
  if (!topLoadCandidate || topLoadCandidate.estimatedLoadPct == null) {
    loadAlert = {
      id: 'alert-load',
      kind: 'load',
      tone: 'muted',
      isActiveAlert: false,
      pendingS2: false,
      title: topLoadCandidate ? '负荷监测 · 供给能力待补' : '负荷监测 · 暂无在服站',
      statusText: '暂无数据',
      detail: topLoadCandidate ? '当前时段缺少可用供给，无法评估负荷。' : '当前时刻没有可用于负荷评估的区内公开在服站点。',
      station: null,
      actionType: 'none',
    }
  } else {
    const { station, estimatedLoadPct } = topLoadCandidate
    const shortName = formatStationShortTitle(station.name)
    const highLoadCount = inServiceCandidates.filter(
      item => (item.estimatedLoadPct ?? 0) >= SERVICE_LOAD_CAUTION_PCT,
    ).length

    if (estimatedLoadPct >= SERVICE_LOAD_WARNING_PCT) {
      loadAlert = {
        id: 'alert-load',
        kind: 'load',
        tone: 'warning',
        isActiveAlert: true,
        pendingS2: false,
        title: `高负荷 · ${shortName}`,
        statusText: `超警戒 ${estimatedLoadPct.toFixed(0)}%`,
        detail: `${station.name} 在 ${formatClockLabel(safeHour)} 估算负荷 ${estimatedLoadPct.toFixed(1)}%（高于 ${SERVICE_LOAD_WARNING_PCT}% 警戒线，全区共 ${highLoadCount} 站 ≥ ${SERVICE_LOAD_CAUTION_PCT}%）；点击定位并联动实况。`,
        station,
        actionType: 'focus_station',
      }
    } else if (estimatedLoadPct >= SERVICE_LOAD_CAUTION_PCT) {
      loadAlert = {
        id: 'alert-load',
        kind: 'load',
        tone: 'warning',
        isActiveAlert: true,
        pendingS2: false,
        title: `高负荷 · ${shortName}`,
        statusText: `接近阈值 ${estimatedLoadPct.toFixed(0)}%`,
        detail: `${station.name} 在 ${formatClockLabel(safeHour)} 估算负荷 ${estimatedLoadPct.toFixed(1)}%（接近 ${SERVICE_LOAD_WARNING_PCT}% 警戒线，全区共 ${highLoadCount} 站 ≥ ${SERVICE_LOAD_CAUTION_PCT}%）；点击定位并联动实况。`,
        station,
        actionType: 'focus_station',
      }
    } else {
      loadAlert = {
        id: 'alert-load',
        kind: 'load',
        tone: 'calm',
        isActiveAlert: false,
        pendingS2: false,
        title: `负荷平稳 · ${shortName}`,
        statusText: `最高 ${estimatedLoadPct.toFixed(0)}%`,
        detail: `${formatClockLabel(safeHour)} 全区在服站点最高估算负荷为 ${station.name}（${estimatedLoadPct.toFixed(1)}%），未达 ${SERVICE_LOAD_CAUTION_PCT}% 预警阈值；点击可定位查看该站。`,
        station,
        actionType: 'focus_station',
      }
    }
  }

  if (loads.source === 'district' && topLoadCandidate?.estimatedLoadPct != null) {
    // 未分配时只有一个全区读数，不能把任一站宣传为全区最高。
    loadAlert.title = `${loadAlert.isActiveAlert ? '高负荷' : '负荷平稳'} · 全区均值`
    loadAlert.statusText = loadAlert.statusText.replace('最高', '均值')
    loadAlert.detail = `${loads.sourceLabel} · ${formatClockLabel(safeHour)} 负荷 ${baseLoadPct.toFixed(1)}%`
    loadAlert.actionType = 'none'
    loadAlert.station = null
  }

  // ② 闭站冲突/退出项：优先提示当前非营业闭站的公开站，否则提示区内规模最大的暂停开放站
  offHoursStations.sort(compareStationsByScale)
  pausedStations.sort(compareStationsByScale)
  const totalClosedCount = offHoursStations.length + pausedStations.length

  let closedAlert
  if (offHoursStations.length > 0) {
    const target = offHoursStations[0]
    const shortName = formatStationShortTitle(target.name)
    closedAlert = {
      id: 'alert-closed',
      kind: 'closed',
      tone: 'danger',
      isActiveAlert: true,
      pendingS2: false,
      title: `闭站冲突 · ${shortName}`,
      statusText: `非营业 · 共${totalClosedCount}站`,
      detail: `${target.name}（营业 ${target.openingHours || '分段'}）在 ${formatClockLabel(safeHour)} 处于非营业时段；区内另含 ${pausedStations.length} 站暂停开放。点击地图定位核查。`,
      station: target,
      actionType: 'focus_station',
    }
  } else if (pausedStations.length > 0) {
    const target = pausedStations[0]
    const shortName = formatStationShortTitle(target.name)
    closedAlert = {
      id: 'alert-closed',
      kind: 'closed',
      tone: 'danger',
      isActiveAlert: true,
      pendingS2: false,
      title: `闭站退出 · ${shortName}`,
      statusText: `暂停 · 共${pausedStations.length}站`,
      detail: `${target.name}（${target.gunCount ?? '未知'} 枪）在 S04 情景中标记为「暂停开放」，区内共 ${pausedStations.length} 站退出有效服务。点击定位查看。`,
      station: target,
      actionType: 'focus_station',
    }
  } else {
    closedAlert = {
      id: 'alert-closed',
      kind: 'closed',
      tone: 'calm',
      isActiveAlert: false,
      pendingS2: false,
      title: '闭站冲突 · 暂无异常',
      statusText: '区内无闭站',
      detail: `${formatClockLabel(safeHour)} 魏都区内未检测到暂停开放或非营业闭站冲突。`,
      station: null,
      actionType: 'none',
    }
  }

  // ③ 路网拥堵与盲区监测项：未传入有向路网标注时如实标明当前地区暂无路网矩阵；已传入时展示真实拥堵瓶颈路与 >10 分钟盲区格
  const roadSummary = stationRoadAnnotations
    ? buildDistrictRoadCapabilitySummary(stationRoadAnnotations, dayType, hourToTimePeriod(safeHour))
    : null

  let blindSpotAlert
  if (!roadSummary?.loaded) {
    blindSpotAlert = {
      id: 'alert-blind-spot',
      kind: 'blind_spot',
      tone: 'muted',
      isActiveAlert: false,
      pendingS2: true,
      title: '路网盲区',
      statusText: '暂无路网矩阵',
      detail: `当前地区暂无有向路网矩阵，车程 > ${travelTimeMinutes} 分钟的服务盲区暂无法核算（使用全区均值估算），不生成估算盲区。`,
      station: null,
      roadSummary: null,
      actionType: 'open_travel_mode',
    }
  } else {
    const topRoad = roadSummary.topBottlenecks[0] || null
    const congestedRoadCount = (roadSummary.statusCounts.congested || 0) + (roadSummary.statusCounts.severe || 0)
    const uncoveredCount = roadSummary.hexCoverage?.uncoveredCount ?? 0
    const covThresholdMin = Number(roadSummary.hexCoverage?.travelTimeLimitMin) || 10

    if (congestedRoadCount > 0 && topRoad) {
      blindSpotAlert = {
        id: 'alert-blind-spot',
        kind: 'blind_spot',
        tone: 'warning',
        isActiveAlert: true,
        pendingS2: false,
        title: `拥堵受限 · ${topRoad.name}`,
        statusText: `TTI ${topRoad.avgTti.toFixed(2)} · 盲区${uncoveredCount}格`,
        detail: `${topRoad.name}当前均速 ${topRoad.avgSpeedKmh} km/h、延时指数 TTI ${topRoad.avgTti.toFixed(2)}（${topRoad.reasons.join('、')}）；全区共 ${congestedRoadCount} 条路段拥堵、${roadSummary.constrainedStationCount} 座在服站受缓行/拥堵制约、${uncoveredCount} 个网格车程 > ${covThresholdMin} 分钟。点击定位至该路段。`,
        station: null,
        roadSummary: topRoad,
        actionType: 'focus_road',
      }
    } else {
      blindSpotAlert = {
        id: 'alert-blind-spot',
        kind: 'blind_spot',
        tone: 'calm',
        isActiveAlert: false,
        pendingS2: false,
        title: `路网畅通 · 边缘盲区`,
        statusText: `均速${roadSummary.avgSpeedKmh} · 盲区${uncoveredCount}格`,
        detail: `当前时段全区路网整体畅通（均速 ${roadSummary.avgSpeedKmh} km/h，TTI ${roadSummary.avgTti?.toFixed(2) ?? '--'}），仅外缘 ${uncoveredCount} 个网格到在服充电站车程 > ${covThresholdMin} 分钟；点击叠加道路耗时图层。`,
        station: null,
        roadSummary: null,
        actionType: 'open_travel_mode',
      }
    }
  }

  const items = [loadAlert, closedAlert, blindSpotAlert]
  const activeAlertCount = items.filter(item => item.isActiveAlert).length

  return {
    activeHour: safeHour,
    clockLabel: formatClockLabel(safeHour),
    activeAlertCount,
    totalRows: items.length,
    items,
  }
}

function clampScale(value, min, max) {
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

// 根据卡片当前宽高与基准宽高计算内容自适应缩放系数（--card-scale）：
// - 同时响应横向拉宽与纵向拉高（加权混合宽高比），并受单轴上限约束防止单向拉高时文字横向溢出；
// - 供服务监控各卡片在拖拉大小时驱动内部字体、图标槽位、环形图与内边距同步缩放。
export function computeCardResponsiveScale({
  width,
  height,
  baseWidth = 348,
  baseHeight = 200,
  minScale = 0.78,
  maxScale = 1.38,
} = {}) {
  const safeW = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : baseWidth
  const safeH = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : baseHeight
  const wRatio = baseWidth > 0 ? safeW / baseWidth : 1
  const hRatio = baseHeight > 0 ? safeH / baseHeight : 1

  const blended = wRatio * 0.45 + hRatio * 0.55
  const axisCap = Math.min(wRatio * 1.25, hRatio * 1.28)
  const rawScale = Math.min(blended, axisCap)

  return Number(clampScale(rawScale, minScale, maxScale).toFixed(3))
}
