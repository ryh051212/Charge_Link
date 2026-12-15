import { findNearestIdleReliefStation, shortStationName } from './stationInboxModel.js'

// ChargeLink 运营封锁跨模块联动标准（CL-OPS-STD v1.0 · 纯计算模型，零 Vue / DOM 副作用）
//
// 业务闭环口径：
// 1. 服务分析（10 分钟覆盖范围 · 即时联动）：
//    - 只要站点存在封锁/故障枪位即触发服务能力评估；
//    - 局部降容（degraded）：封锁 ≥ 1 枪且占比 < 50%，10 分钟有效服务能力与覆盖保留度小幅折减；
//    - 重度收缩/失能（outage）：封锁占比 ≥ 50% 或封锁 ≥ 3 枪（含全站封锁），10 分钟有效覆盖面积明显收缩（全站封锁归 0），
//      并在地图标红失能区与最近接管分流站。
// 2. 需求分析（仅「经常不能工作」触发，偶发封锁不受影响）：
//    - 设定明确频繁不可用门槛 CHRONIC_SEAL_THRESHOLD = 3（累计封锁/停服次数 ≥ 3 次 且 当前仍受封锁影响）；
//    - 若累计封锁次数 < 3 次：视为偶发故障，demandAffected = false，区域需求指数 0 折损；
//    - 若累计封锁次数 ≥ 3 次：在站点周边 800m 范围内因车主形成「经常充不上电」预期导致有效释放需求受抑 8%–28%，
//      在需求地图与详情抽屉中明确标注受抑网格、流失比例与诱因站点。
// 3. 新增选址（双因子综合联动加权）：
//    - 因子 A（服务覆盖补盲，1200m 替代圈）：承接封锁站点的 10 分钟覆盖收缩与溢出负荷，最高 +12 分；
//    - 因子 B（常障站点替代，1000m 替代圈）：承接频繁不可用导致需求受抑片区的可靠替代刚需，最高 +10 分；
//    - 综合最高 +22 分，自动生成候选点联动标签、受影响片区标注与原因说明，供选址列表、抽屉与地图联动展示。

export const OPS_IMPACT_STANDARD = {
  code: 'CL-OPS-STD v1.0',
  title: '充电站封锁跨模块运营联动标准',
  rules: [
    {
      module: 'service',
      label: '服务 10 分钟覆盖',
      trigger: '封锁 ≥ 1 枪即评估；占比 ≥ 50% 或 ≥ 3 枪触发重度覆盖收缩',
      effect: '即时折减有效覆盖面积与可用容量，并在地图标注失能区与溢出分流站',
    },
    {
      module: 'demand',
      label: '片区需求折损',
      trigger: '累计封锁/故障停服 ≥ 3 次且持续异常（< 3 次偶发封锁不受影响）',
      effect: '800m 辐射范围内有效充电需求受抑 8%–28%，地图高亮受抑网格并标出诱因站',
    },
    {
      module: 'sites',
      label: '新增选址优先补盲',
      trigger: '位于服务收缩 1200m 圈（最高 +12 分）或常障需求受抑 1000m 圈（最高 +10 分）',
      effect: '融合服务缺口与常障替代双因子动态加权（最高 +22 分），在选址地图与候选卡标注联动依据',
    },
  ],
}

export const CHRONIC_SEAL_THRESHOLD = 3
export const SERVICE_OUTAGE_RATIO_THRESHOLD = 0.5
export const SERVICE_OUTAGE_GUN_THRESHOLD = 3
export const DEMAND_IMPACT_RADIUS_M = 800
export const SITE_SERVICE_RELIEF_RADIUS_M = 1200
export const SITE_CHRONIC_REPLACE_RADIUS_M = 1000

function approxDistanceMeters(lngA, latA, lngB, latB) {
  if (
    !Number.isFinite(lngA) || !Number.isFinite(latA)
    || !Number.isFinite(lngB) || !Number.isFinite(latB)
  ) {
    return Infinity
  }
  const cosLat = Math.cos(((latA + latB) * 0.5 * Math.PI) / 180)
  return Math.hypot((lngA - lngB) * 111320 * cosLat, (latA - latB) * 111320)
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function round2(value) {
  return Number((Number(value) || 0).toFixed(2))
}

function extractVoronoiAreaKm2ByStation(voronoiPayload) {
  const map = new Map()
  const vorFeats = voronoiPayload?.voronoi?.features || []
  for (const feat of vorFeats) {
    const sid = String(feat?.properties?.stationId || '')
    const area = Number(feat?.properties?.areaKm2 ?? feat?.properties?.voronoiAreaKm2)
    if (sid && Number.isFinite(area) && area > 0) {
      map.set(sid, area)
    }
  }
  const areaFeats = voronoiPayload?.stationServiceAreas?.features || []
  for (const feat of areaFeats) {
    const sid = String(feat?.properties?.stationId || '')
    if (!sid || map.has(sid)) continue
    const area = Number(feat?.properties?.areaKm2 ?? feat?.properties?.serviceAreaKm2)
    if (Number.isFinite(area) && area > 0) {
      map.set(sid, area)
    }
  }
  return map
}

function extractGridCenter(feature) {
  const props = feature?.properties || {}
  if (Number.isFinite(Number(props.centerLng)) && Number.isFinite(Number(props.centerLat))) {
    return [Number(props.centerLng), Number(props.centerLat)]
  }
  const ring = feature?.geometry?.coordinates?.[0]
  if (!Array.isArray(ring) || ring.length < 3) return null
  let sumLng = 0
  let sumLat = 0
  let count = 0
  const len = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.length - 1
    : ring.length
  for (let i = 0; i < len; i += 1) {
    const pt = ring[i]
    if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      sumLng += pt[0]
      sumLat += pt[1]
      count += 1
    }
  }
  return count > 0 ? [sumLng / count, sumLat / count] : null
}

/**
 * 统计各站累计封锁/故障停服事件次数（按事件次数而非枪数统计，用于严格区分「偶发封锁」与「经常不能工作」）：
 * - 若站点单次全站封锁 82 枪，只计为 1 次封锁事件，不会误触发 ≥3 次的频繁不可用需求折损；
 * - 以历史基线与当前活跃故障工单数的较大值作为起点，再叠加本班次人工封枪/全站封锁操作累计次数。
 */
export function resolveStationSealCount(stationId, {
  snapshot = null,
  records = [],
  sealHistoryByStation = {},
  baselineSealCounts = {},
} = {}) {
  const sid = String(stationId || '')
  if (!sid) return 0
  const historyExtra = Math.max(0, Math.round(Number(sealHistoryByStation[sid] || 0)))
  const baseHistorical = Math.max(0, Math.round(Number(baselineSealCounts[sid] || 0)))
  const faultRecordsCount = (records || []).filter(r => (
    r
    && String(r.stationId || '') === sid
    && (!r.uploadIssue || r.uploadIssue.code !== 'wrong_bay')
    && (r.raw?.event === 'fault.reported' || /封枪|封锁|故障|停机|无法充|破损|过温|绝缘/.test(`${r.title || ''} ${(r.flags || []).join(' ')}`))
  )).length
  const hasActiveFault = Number(snapshot?.fault || 0) > 0 ? 1 : 0
  return Math.max(hasActiveFault, Math.max(baseHistorical, faultRecordsCount) + historyExtra)
}

/**
 * 计算单座充电站在 CL-OPS-STD v1.0 标准下的三维度（服务 / 需求 / 选址）联动影响。
 */
export function computeStationOperationalImpact(snapshot, {
  sealCount = 0,
  voronoiAreaKm2 = null,
  allSnapshots = [],
} = {}) {
  const st = snapshot?.station
  if (!st) return null

  const totalGuns = Math.max(1, Number(snapshot.bays?.length || st.totalGuns || 1))
  const sealedGuns = Math.max(0, Number(snapshot.fault || 0))
  const blockedGuns = Math.max(0, Number(snapshot.blocked || 0))
  const sealedRatio = clamp(sealedGuns / totalGuns, 0, 1)
  const fullStationSealed = sealedGuns >= totalGuns
  const safeSealCount = Math.max(sealedGuns > 0 ? 1 : 0, Math.round(Number(sealCount) || 0))

  // 1. 服务 10 分钟覆盖影响（即时判定）
  let serviceLevel = 'normal'
  if (fullStationSealed || sealedRatio >= SERVICE_OUTAGE_RATIO_THRESHOLD || sealedGuns >= SERVICE_OUTAGE_GUN_THRESHOLD) {
    serviceLevel = 'outage'
  } else if (sealedGuns >= 1) {
    serviceLevel = 'degraded'
  }
  const serviceAffected = serviceLevel !== 'normal'
  const serviceCapacityFactor = round2(Math.max(0, 1 - sealedRatio))
  const coverageRetention = !serviceAffected
    ? 1
    : (fullStationSealed
      ? 0
      : round2(serviceLevel === 'outage'
        ? Math.max(0.28, 1 - sealedRatio * 0.78)
        : Math.max(0.68, 1 - sealedRatio * 0.55)))
  const coverageLossPct = Math.round((1 - coverageRetention) * 100)
  // 若 S07 真实泰森面积已加载则直接引用，否则按单站典型 10 分钟覆盖基准 1.85 km² 估算用于即时提示
  const baselineAreaKm2 = Number.isFinite(voronoiAreaKm2) && voronoiAreaKm2 > 0 ? round2(voronoiAreaKm2) : 1.85
  const lostAreaKm2 = serviceAffected ? round2(baselineAreaKm2 * (1 - coverageRetention)) : 0
  const reliefStation = serviceAffected ? findNearestIdleReliefStation(st, allSnapshots) : null

  // 2. 需求分析影响（仅「当前仍在封锁且累计封锁 >= 3 次频繁不可用」时生效，全站恢复运行后即解除受抑）
  const isChronic = safeSealCount >= CHRONIC_SEAL_THRESHOLD && sealedGuns >= 1
  const demandAffected = Boolean(isChronic)
  const demandSuppressionPct = demandAffected
    ? clamp(8 + (safeSealCount - CHRONIC_SEAL_THRESHOLD) * 4 + Math.round(sealedRatio * 12), 8, 28)
    : 0
  const demandReason = demandAffected
    ? `累计封锁 ${safeSealCount} 次（≥${CHRONIC_SEAL_THRESHOLD} 次频繁不可用），${DEMAND_IMPACT_RADIUS_M}m 内有效需求受抑 -${demandSuppressionPct}%`
    : (serviceAffected
      ? `累计封锁仅 ${safeSealCount} 次（<${CHRONIC_SEAL_THRESHOLD} 次偶发封锁），片区需求不受影响`
      : '运行稳定，片区需求不受影响')

  // 3. 选址联动触发分类
  let siteTriggerType = 'none'
  if (serviceAffected && demandAffected) siteTriggerType = 'dual'
  else if (serviceAffected) siteTriggerType = 'service_only'
  else if (demandAffected) siteTriggerType = 'chronic_only'

  const badges = []
  if (serviceLevel === 'outage') {
    badges.push(fullStationSealed ? '全站封锁 · 10分覆盖归零' : `重度封锁 · 10分覆盖-${coverageLossPct}%`)
  } else if (serviceLevel === 'degraded') {
    badges.push(`局部封枪 ${sealedGuns}/${totalGuns} · 覆盖-${coverageLossPct}%`)
  }
  if (demandAffected) {
    badges.push(`常障(${safeSealCount}次) · 需求-${demandSuppressionPct}%`)
  } else if (serviceAffected) {
    badges.push(`偶发(${safeSealCount}次) · 需求不受影响`)
  }
  if (siteTriggerType === 'dual') {
    badges.push('选址双因子优先补盲')
  } else if (siteTriggerType === 'service_only') {
    badges.push('选址服务补盲加权')
  } else if (siteTriggerType === 'chronic_only') {
    badges.push('选址常障替代加权')
  }

  return {
    stationId: st.id,
    stationName: st.name,
    shortName: shortStationName(st.name),
    lng: st.lng,
    lat: st.lat,
    totalGuns,
    sealedGuns,
    blockedGuns,
    sealedRatio: round2(sealedRatio),
    fullStationSealed,
    sealCount: safeSealCount,
    serviceLevel,
    serviceAffected,
    serviceCapacityFactor,
    coverageRetention,
    coverageLossPct,
    baselineAreaKm2,
    lostAreaKm2,
    reliefStation,
    demandAffected,
    demandSuppressionPct,
    demandRadiusM: DEMAND_IMPACT_RADIUS_M,
    demandReason,
    siteTriggerType,
    badges,
  }
}

/**
 * 聚合全区「封锁运营联动态势快照」：
 * 供站点回传台、服务分析（10 分钟泰森覆盖）、需求分析（六边形网格受抑）、新增选址（双因子补盲加权）实时共享。
 */
export function buildOperationalImpactSnapshot({
  allSnapshots = [],
  records = [],
  sealHistoryByStation = {},
  baselineSealCounts = {},
  voronoiPayload = null,
  hexGridGeojson = null,
  candidates = [],
} = {}) {
  const voronoiAreaById = extractVoronoiAreaKm2ByStation(voronoiPayload)
  const stationImpactsById = {}
  const serviceAffectedStations = []
  const outageStations = []
  const degradedStations = []
  const chronicDemandStations = []
  const occasionalSealedStations = []

  for (const snap of (allSnapshots || [])) {
    if (!snap?.station) continue
    const sid = snap.station.id
    const sealCount = resolveStationSealCount(sid, {
      snapshot: snap,
      records,
      sealHistoryByStation,
      baselineSealCounts,
    })
    const impact = computeStationOperationalImpact(snap, {
      sealCount,
      voronoiAreaKm2: voronoiAreaById.get(sid) ?? null,
      allSnapshots,
    })
    if (!impact) continue
    stationImpactsById[sid] = impact

    if (impact.serviceAffected) {
      serviceAffectedStations.push(impact)
      if (impact.serviceLevel === 'outage') outageStations.push(impact)
      else degradedStations.push(impact)
      if (!impact.demandAffected) {
        occasionalSealedStations.push(impact)
      }
    }
    if (impact.demandAffected) {
      chronicDemandStations.push(impact)
    }
  }

  serviceAffectedStations.sort((a, b) => (
    (b.serviceLevel === 'outage' ? 1 : 0) - (a.serviceLevel === 'outage' ? 1 : 0)
    || b.lostAreaKm2 - a.lostAreaKm2
    || b.sealedRatio - a.sealedRatio
  ))
  chronicDemandStations.sort((a, b) => b.demandSuppressionPct - a.demandSuppressionPct || b.sealCount - a.sealCount)

  // 计算需求分析受抑网格映射（仅由 chronicDemandStations 驱动，偶发封锁站绝不污染网格）
  const demandImpactByGridId = new Map()
  const hexFeatures = hexGridGeojson?.features || []
  if (chronicDemandStations.length > 0 && hexFeatures.length > 0) {
    for (const feat of hexFeatures) {
      const gid = String(feat?.properties?.gridId || feat?.properties?.id || '')
      if (!gid) continue
      const center = extractGridCenter(feat)
      if (!center) continue
      let combinedRetention = 1
      const drivers = []

      for (const stImpact of chronicDemandStations) {
        const distM = approxDistanceMeters(center[0], center[1], stImpact.lng, stImpact.lat)
        if (distM > stImpact.demandRadiusM) continue
        // 距离越近折损越显著（中心 100% 权重，800m 边缘 45% 权重）
        const decay = clamp(1 - (distM / stImpact.demandRadiusM) * 0.55, 0.45, 1)
        const localLoss = (stImpact.demandSuppressionPct / 100) * decay
        combinedRetention *= (1 - localLoss)
        drivers.push({
          stationId: stImpact.stationId,
          stationName: stImpact.stationName,
          shortName: stImpact.shortName,
          sealCount: stImpact.sealCount,
          distM: Math.round(distM),
          localLossPct: Math.max(3, Math.round(localLoss * 100)),
        })
      }

      if (drivers.length > 0) {
        const totalSuppressionPct = clamp(Math.round((1 - combinedRetention) * 100), 4, 32)
        const primary = drivers.sort((a, b) => b.localLossPct - a.localLossPct)[0]
        demandImpactByGridId.set(gid, {
          gridId: gid,
          centerLng: center[0],
          centerLat: center[1],
          suppressionPct: totalSuppressionPct,
          effectiveScaleFactor: round2(1 - totalSuppressionPct / 100),
          drivers,
          primaryStationName: primary.shortName,
          primarySealCount: primary.sealCount,
          reason: `${primary.shortName} 累计封锁 ${primary.sealCount} 次（距格心 ${primary.distM}m），片区有效需求受抑 -${totalSuppressionPct}%`,
        })
      }
    }
  }

  // 计算新增选址双因子联动加权映射
  const siteImpactByCandidateId = new Map()
  for (const cand of (candidates || [])) {
    if (!cand || !Array.isArray(cand.coordinates) || cand.coordinates.length < 2) continue
    const [cLng, cLat] = cand.coordinates
    let serviceReliefBonus = 0
    let chronicReplacementBonus = 0
    const relatedService = []
    const relatedChronic = []

    for (const stImpact of serviceAffectedStations) {
      const distM = approxDistanceMeters(cLng, cLat, stImpact.lng, stImpact.lat)
      if (distM > SITE_SERVICE_RELIEF_RADIUS_M) continue
      const proximity = clamp(1 - distM / SITE_SERVICE_RELIEF_RADIUS_M, 0.2, 1)
      const basePts = stImpact.serviceLevel === 'outage' ? 12 : 6
      const pts = Math.max(1, Math.round(basePts * proximity * (0.65 + 0.35 * stImpact.sealedRatio)))
      if (pts > serviceReliefBonus) serviceReliefBonus = pts
      relatedService.push({
        stationId: stImpact.stationId,
        stationName: stImpact.stationName,
        shortName: stImpact.shortName,
        distM: Math.round(distM),
        serviceLevel: stImpact.serviceLevel,
        coverageLossPct: stImpact.coverageLossPct,
      })
    }

    for (const stImpact of chronicDemandStations) {
      const distM = approxDistanceMeters(cLng, cLat, stImpact.lng, stImpact.lat)
      if (distM > SITE_CHRONIC_REPLACE_RADIUS_M) continue
      const proximity = clamp(1 - distM / SITE_CHRONIC_REPLACE_RADIUS_M, 0.25, 1)
      const pts = Math.max(2, Math.round(10 * proximity * clamp(stImpact.demandSuppressionPct / 20, 0.6, 1.1)))
      if (pts > chronicReplacementBonus) chronicReplacementBonus = pts
      relatedChronic.push({
        stationId: stImpact.stationId,
        stationName: stImpact.stationName,
        shortName: stImpact.shortName,
        distM: Math.round(distM),
        sealCount: stImpact.sealCount,
        demandSuppressionPct: stImpact.demandSuppressionPct,
      })
    }

    serviceReliefBonus = Math.min(12, serviceReliefBonus)
    chronicReplacementBonus = Math.min(10, chronicReplacementBonus)
    const totalBoost = serviceReliefBonus + chronicReplacementBonus

    if (totalBoost > 0) {
      const reasons = []
      if (serviceReliefBonus > 0 && relatedService.length > 0) {
        const topS = relatedService.sort((a, b) => a.distM - b.distM)[0]
        reasons.push(`承接「${topS.shortName}」10分钟覆盖收缩(-${topS.coverageLossPct}%)分流 +${serviceReliefBonus}`)
      }
      if (chronicReplacementBonus > 0 && relatedChronic.length > 0) {
        const topC = relatedChronic.sort((a, b) => a.distM - b.distM)[0]
        reasons.push(`替代常障站「${topC.shortName}」(封锁${topC.sealCount}次/需求-${topC.demandSuppressionPct}%) +${chronicReplacementBonus}`)
      }

      const mode = serviceReliefBonus > 0 && chronicReplacementBonus > 0
        ? 'dual'
        : (serviceReliefBonus > 0 ? 'service' : 'chronic')
      const tag = mode === 'dual'
        ? `双因子补盲 +${totalBoost}`
        : (mode === 'service' ? `封锁补盲 +${serviceReliefBonus}` : `常障替代 +${chronicReplacementBonus}`)

      siteImpactByCandidateId.set(String(cand.id), {
        candidateId: String(cand.id),
        mode,
        serviceReliefBonus,
        chronicReplacementBonus,
        totalBoost,
        tag,
        reasons,
        relatedService,
        relatedChronic,
      })
    }
  }

  const totalLostCoverageKm2 = round2(
    serviceAffectedStations.reduce((sum, item) => sum + item.lostAreaKm2, 0),
  )

  return {
    standard: OPS_IMPACT_STANDARD,
    stationImpactsById,
    serviceAffectedStations,
    outageStations,
    degradedStations,
    chronicDemandStations,
    occasionalSealedStations,
    totalLostCoverageKm2,
    demandImpactByGridId,
    affectedDemandGridCount: demandImpactByGridId.size,
    siteImpactByCandidateId,
    boostedCandidateCount: siteImpactByCandidateId.size,
    hasAnyImpact: serviceAffectedStations.length > 0 || chronicDemandStations.length > 0,
  }
}

/**
 * 将运营联动双因子加权合入候选站点列表（baseScore 保留原始得分，score / adjustedScore 为联动加权后得分）。
 */
export function applyOperationalImpactToCandidates(candidates = [], impactSnapshot = null) {
  if (!Array.isArray(candidates)) return []
  const byId = impactSnapshot?.siteImpactByCandidateId
  if (!(byId instanceof Map) || byId.size === 0) return candidates

  return candidates.map((cand) => {
    const ops = byId.get(String(cand?.id || ''))
    if (!ops) return cand
    const baseScore = Number(cand.score ?? cand.compositeScore ?? 0)
    const adjustedScore = Math.min(100, Number((baseScore + ops.totalBoost * 0.65).toFixed(1)))
    return {
      ...cand,
      baseScore,
      adjustedScore,
      score: adjustedScore,
      opsImpact: ops,
    }
  })
}
