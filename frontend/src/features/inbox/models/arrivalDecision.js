import { arrivalRisk } from './stationReliability.js'
import {
  AC_AVG_SERVICE_MINUTES,
  DC_AVG_SERVICE_MINUTES,
  estimateStationQueueMetrics,
} from '../../service/models/serviceLiveStatus.js'
import { createStationTwinState, hashStringToSeed } from '../../service/models/stationTwinSim.js'
import { stationLoadAtHour } from '../../service/models/serviceStationLoad.js'
import { normalizeBayCode } from '../../service/models/bayCode.js'

export const choiceLabels = { stay: '留在本站', transfer: '前往邻站', dismissed: '稍后再看' }
export const decisionNotice = '剩余时长、路况和背景来车为模型估算，封锁、占位和引导来自工单。风险分钟是情景估计，已纳入广义耗时。'

export function canSendDecision(report) {
  return Boolean(report?.device_id && report.bay_id && report.bay_id !== '全站' && report.reporter_role === 'owner'
    && report.dispatch_stage !== 'RESOLVED' && report.status !== 'resolved'
    && ['device_fault', 'offline', 'occupied'].includes(report.category))
}

export function recommend(stay, transfer) {
  if (!transfer) return 'stay'
  const margin = transfer.risk === 'high' ? 8 : 3
  const total = stay.total ?? stay.wait
  return total == null || transfer.total + margin < total ? 'transfer' : 'stay'
}

function supply(snapshot, kind, exclude) {
  const guns = snapshot.bays.filter(b => b.kind === kind && b !== exclude)
  const charging = guns.filter(b => b.st === 'charging')
  const releases = charging.filter(b => Number.isFinite(b.remainingMinutes) && b.remainingMinutes >= 0)
    .sort((a, b) => a.remainingMinutes - b.remainingMinutes)
    .map(({ bayCode, soc, kw, remainingMinutes }) => ({ bayCode, soc, kw, remainingMinutes }))
  const idle = guns.filter(b => b.st === 'idle')
  return {
    idle: idle.length, freeBay: idle[0]?.bayCode, charging: charging.length,
    full: guns.filter(b => b.st === 'full').length, releases, queue: snapshot.queue || 0,
  }
}

function forecastStay(current, service) {
  const { releases, queue, idle, ...details } = current
  const stay = { ...details, queue, idle, fastest: releases.slice(0, 3) }
  if (idle) return { ...stay, wait: 0 }
  if (releases[queue]) return { ...stay, wait: releases[queue].remainingMinutes }
  if (!releases.length) return { ...stay, wait: null }
  const rounds = Math.floor(queue / releases.length)
  return { ...stay, wait: releases[queue % releases.length].remainingMinutes + rounds * service, estimated: true }
}

export function forecastTransfer(current, drive, background, guided, service) {
  const { releases, queue, idle, charging } = current
  const later = releases.filter(g => g.remainingMinutes > drive)
  const released = releases.length - later.length
  const net = Math.round((idle + released - queue - guided - background) * 10) / 10
  let risk = net >= 2 ? 'low' : 'medium'
  let wait = 0
  if (net < 1) {
    risk = 'high'
    const k = Math.ceil(1 - net)
    const next = later[k - 1]
    wait = next ? next.remainingMinutes - drive : Math.ceil(k * service / Math.max(1, idle + charging))
  }
  return { idle, drive, released, queue, background, guided, net, risk, wait, total: drive + wait }
}

export function arrivalDecision(source, snapshots, report, {
  history = [], scores = {}, traffic = {}, speedFor = () => null, now = Date.now(),
} = {}) {
  const code = normalizeBayCode(report.bay_id)
  const affected = source.bays.find(b => b.bayCode === code) || source.bays.find(b => b.no === code.padStart(2, '0'))
  if (!affected) return null
  const kind = affected.kind
  const service = kind === 'ac' ? AC_AVG_SERVICE_MINUTES : DC_AVG_SERVICE_MINUTES
  const a = source.station
  const stay = { ...forecastStay(supply(source, kind, affected), service), ...arrivalRisk(scores[a.id], now) }
  stay.total = stay.wait == null ? null : Number((stay.wait + stay.riskMinutes).toFixed(1))
  const candidates = []
  for (const snap of snapshots) {
    const b = snap.station
    if (!snap.isOpen || b.id === a.id || b.publicAccess === false || snap.fullStationSealed) continue
    if (![a.lng, a.lat, b.lng, b.lat].every(Number.isFinite)) continue
    const distance = Math.hypot((a.lng - b.lng) * 111320 * Math.cos(a.lat * Math.PI / 180), (a.lat - b.lat) * 111320)
    if (distance < 80 || distance > 5000) continue
    // 占位、封锁和预约已在枪位快照中剔除，不二次扣减。
    const current = supply(snap, kind)
    if (!current.idle && !current.charging) continue
    const speeds = [speedFor(a.id), speedFor(b.id)].filter(v => Number.isFinite(v) && v > 0)
    const speed = speeds.length ? speeds.reduce((sum, v) => sum + v, 0) / speeds.length : 28
    const factor = traffic.factor > 0 ? traffic.factor : 1
    const drive = Math.max(2, Math.ceil(distance * 1.32 / 1000 / speed * factor * 60))
    let travel_source = 'distance_fallback'
    if (speeds.length) travel_source = traffic.basis?.startsWith('amap_') ? 'road_speed_live' : 'road_speed_static'
    const guided = history.filter(d => d.active && d.dispatch_kind === 'ARRIVAL_DECISION'
      && d.target_device_id !== report.device_id && d.to_station === b.name && d.decision_payload?.transfer
      && !['stay', 'dismissed'].includes(d.chosen_option) && Date.parse(d.pushed_at) >= now - 1200000).length
    const scale = 0.82 + (hashStringToSeed(b.id) % 401) / 1000
    const throughput = snap.bays.reduce((sum, gun) => sum + 1 / (gun.kind === 'ac' ? AC_AVG_SERVICE_MINUTES : DC_AVG_SERVICE_MINUTES), 0)
    const background = Math.round(throughput * scale * snap.loadPct / 100 * drive * 10) / 10
    const forecast = forecastTransfer(current, drive, background, guided, service)
    const reliability = arrivalRisk(scores[b.id], now + drive * 60000)
    candidates.push({
      id: b.id, name: b.name, travel_source, distance: Math.round(distance),
      ...forecast, ...reliability,
      total: Number((forecast.total + reliability.riskMinutes).toFixed(1)),
    })
  }
  candidates.sort((x, y) => x.total - y.total || y.net - x.net || x.distance - y.distance)
  return { stay, candidates: candidates.slice(0, 3) }
}

function inferOutageKind(station) {
  const dc = Number(station?.dcGuns)
  const ac = Number(station?.acGuns)
  if (Number.isFinite(dc) && dc > 0) return 'dc'
  if (Number.isFinite(ac) && ac > 0) return 'ac'
  return 'dc'
}

// 将服务分析抽屉拿到的原始站点映射为 arrivalDecision 需要的邻站快照；有路网分配结果时优先使用真实单站负荷，避免写死 50% 误报免排队。
function buildOutageSnapshot(rawStation, { dayType, activeHour, stationLoads = null }) {
  const networkLoad = stationLoads?.source === 'network'
    ? stationLoadAtHour(stationLoads, rawStation.id, activeHour, null).loadPct
    : null
  const hasRealLoad = typeof networkLoad === 'number' && Number.isFinite(networkLoad)
  const capacityRow = stationLoads?.byId?.get(String(rawStation.id)) || null
  const twin = createStationTwinState({
    station: rawStation,
    dayType,
    activeHour,
    baseLoadPctOverride: hasRealLoad ? networkLoad : undefined,
  })
  const effectiveLoadPct = hasRealLoad ? networkLoad : twin.targetLoadPct
  const bays = twin.guns.map((gun) => {
    let st = 'full'
    if (gun.state === 'charging') st = 'charging'
    else if (gun.state === 'idle') st = 'idle'
    return {
      bayCode: gun.code,
      kind: gun.kind,
      st,
      remainingMinutes: gun.remainingMinutes,
    }
  })
  const queueMetrics = estimateStationQueueMetrics({
    isOpen: twin.stationOpen,
    statusKey: rawStation.statusKey,
    accessPolicy: rawStation.accessPolicy,
    currentLoadPct: effectiveLoadPct,
    dcGuns: rawStation.dcGuns,
    acGuns: rawStation.acGuns,
    effectiveGuns: rawStation.effectiveGuns,
    dcGunRatedKw: rawStation.dcGunRatedKw,
    acGunRatedKw: rawStation.acGunRatedKw,
    allocatedVehicles: hasRealLoad ? (capacityRow?.allocatedVehicles ?? null) : null,
    capacityVehicles: capacityRow?.capacityVehicles ?? null,
  })
  return {
    station: rawStation,
    isOpen: twin.stationOpen,
    fullStationSealed: false,
    loadPct: effectiveLoadPct ?? 0,
    queue: Number.isFinite(queueMetrics.queueVehicles) ? queueMetrics.queueVehicles : 0,
    bays,
  }
}

/**
 * 只读 N-1 单站失效应急承接推演：假设本站整体不可用，按邻站当前情景估算最多 3 座承接邻站。
 * 复用 arrivalDecision 的距离、路况车速、背景来车、forecastTransfer 与 arrivalRisk 计算，不发起任何调度或推送。
 */
export function simulateStationOutageBackup(station, stations, {
  dayType = 'weekday',
  activeHour = 9,
  stationLoads = null,
  kind = null,
  now = Date.now(),
  scores = {},
  traffic = {},
  speedFor = () => null,
  history = [],
  snapshotsById = null,
} = {}) {
  if (!station || !Array.isArray(stations)) return []
  const sourceKind = kind || inferOutageKind(station)
  const report = { bay_id: sourceKind === 'ac' ? 'A01' : 'D01', device_id: '' }
  const snapshots = []
  for (const item of stations) {
    if (!item) continue
    const raw = item.station || item
    if (!raw?.id || raw.id === station.id) continue
    if (snapshotsById?.[raw.id]) {
      snapshots.push(snapshotsById[raw.id])
      continue
    }
    if (Array.isArray(item.bays)) {
      snapshots.push(item)
      continue
    }
    snapshots.push(buildOutageSnapshot(raw, { dayType, activeHour, stationLoads }))
  }
  const source = {
    station,
    queue: 0,
    bays: [{ bayCode: sourceKind === 'ac' ? 'AC-01' : 'DC-01', kind: sourceKind, st: 'idle', remainingMinutes: null }],
  }
  const result = arrivalDecision(source, snapshots, report, { history, scores, traffic, speedFor, now })
  return result ? result.candidates : []
}
