// 服务分析「网格保障」视图纯数据与着色模型（方案 3C）：
// 1. 复用双通道 E2SFCA（twoStepAccess）与站点负荷/排队估算，消除仅看单站孤岛的局限；
// 2. 支持「保障率 Sat_i（默认）」「可达站数」「平均排队时长」三项指标着色；
// 3. 严格区分已知零值 0 与缺失值 null / G0（矩阵未就绪或数据缺失一律灰态虚线，绝不伪造盲区）。

import { estimateQueueWaitMinutes } from './serviceQueueModel.js'

export const SERVICE_GRID_COVERAGE_METRICS = [
  {
    key: 'sat',
    label: '保障率 Sat_i',
    shortLabel: '保障率',
    description: '保障率（Sat_i）：基于截断高斯衰减 E2SFCA 计算的 10 分钟车程内综合供需匹配度（0–100%），色带按总保障率着色；点击网格可查看快/慢充各自保障率与短板。',
  },
  {
    key: 'reachable',
    label: '可达站数',
    shortLabel: '可达站',
    description: '可达站数：基于格内 POI 需求加权代表点（无 POI 时回退几何中心）估算 10 分钟情景车程内可达在服站数；高斯衰减下近站权重更高。',
  },
  {
    key: 'queue',
    label: '平均排队',
    shortLabel: '排队',
    description: '平均排队：10 分钟可达站点在当前时段估算负荷下的平均排队等待时长（分钟），0 分表示免排队。',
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
  queue: [
    { label: '免排队 0 分', color: '#10b981' },
    { label: '轻度 ≤8 分', color: '#38bdf8' },
    { label: '繁忙 8–20 分', color: '#f59e0b' },
    { label: '拥堵 >20 分', color: '#ef4444' },
    { label: '待核/无站', color: '#94a3b8' },
  ],
}

function finiteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function estimateStationWaitMinutes(station, loadRow) {
  if (!station || !loadRow) return null
  const loadPct = finiteOrNull(loadRow.loadPct)
  if (loadPct === null) return null
  const bd = loadRow.capacityBreakdown || {}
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

/**
 * 为指定网格构建「网格保障」视图结构化详情与 10 分钟实际可达站清单（含车程、负荷与排队）。
 */
export function buildServiceGridCoverageDetail({
  gridId,
  twoStepAccess = null,
  stationLoads = null,
  stations = [],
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
      const loadPct = finiteOrNull(loadRow?.loadPct ?? accessStation?.loadPct)
      const waitMinutes = estimateStationWaitMinutes(meta || { id: sid, statusKey: 'available' }, loadRow || accessStation)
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
        station: meta,
      }
    })
    .filter(Boolean)
    .sort((a, b) => (a.travelMinutes ?? 999) - (b.travelMinutes ?? 999) || a.stationId.localeCompare(b.stationId))

  const waitValues = reachableStations.map(st => st.waitMinutes).filter(v => v !== null)
  const avgQueueMinutes = waitValues.length > 0
    ? Number((waitValues.reduce((s, v) => s + v, 0) / waitValues.length).toFixed(1))
    : null

  return {
    gridId: gid,
    matrixReady: Boolean(twoStepAccess?.gridById instanceof Map && twoStepAccess.gridById.size > 0),
    isMissing,
    missingRoute: Boolean(gridEntry?.missingRoute),
    gClass: gridEntry?.gClass || 'G0',
    gClassDc: gridEntry?.gClassDc || null,
    gClassAc: gridEntry?.gClassAc || null,
    shortfallTag: gridEntry?.shortfallTag || '',
    gSubLabel: gridEntry?.gSubLabel || (isMissing ? '数据待核 / 无路网矩阵' : ''),
    demandVehicles: isMissing ? null : finiteOrNull(gridEntry?.demandVehicles),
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
    gapVehicles: isMissing ? null : finiteOrNull(gridEntry?.gapVehicles),
    gapDc: isMissing ? null : finiteOrNull(gridEntry?.gapDc),
    gapAc: isMissing ? null : finiteOrNull(gridEntry?.gapAc),
    isBlind: isMissing ? null : Boolean(gridEntry?.isBlind),
    reachableStationCount: isMissing ? null : reachableStations.length,
    avgQueueMinutes: isMissing ? null : avgQueueMinutes,
    minTravelMinutes: isMissing ? null : finiteOrNull(gridEntry?.minTravelMinutes),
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
  avgQueueMinutes = null,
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
  } else if (metric === 'queue') {
    const q = finiteOrNull(avgQueueMinutes)
    if (q === null) return missingStyle
    if (q <= 0.1) {
      tier = 'free'
      fillColor = '#10b981'
    } else if (q <= 8) {
      tier = 'mild'
      fillColor = '#38bdf8'
    } else if (q <= 20) {
      tier = 'busy'
      fillColor = '#f59e0b'
    } else {
      tier = 'congested'
      fillColor = '#ef4444'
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
