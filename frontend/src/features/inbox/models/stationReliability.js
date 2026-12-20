import { canonicalStationId } from '../../service/models/stationIdentity.js'

// CL-OPS-STD v2.0 情景初值。时间戳使用毫秒，时段按魏都区北京时间划分。
const HOUR = 3600000
const DAY = 24 * HOUR
export const RELIABILITY_DEFAULTS = Object.freeze({
  prior: 80, intensity: 80, smoothing: 4, halfLifeDays: 30,
  mergeHours: 2, recurrenceDays: 14, recurrenceWeight: 1.5,
  fastHours: 4, fastWeight: 0.75, slotRecurrenceWeight: 1.2,
  singleWeight: 0.35, multipleWeight: 0.75,
  longDays: 60, lowScore: 65, minVerified: 3, slowHours: 24,
  safeScore: 75, warningScore: 55, minutesPerFive: 1.5, severeMinutesPerFive: 2,
})

export function timeSlot(timestamp) {
  const hour = new Date(timestamp + 8 * HOUR).getUTCHours()
  if (hour >= 7 && hour < 10) return '早高峰'
  if (hour >= 17 && hour < 20) return '晚高峰'
  if (hour >= 22 || hour < 6) return '夜间'
  return '平峰'
}

export function reliabilityFactor(score) {
  if (score >= 80) return 1
  if (score >= 60) return 0.8 + 0.2 * (score - 60) / 20
  if (score >= 40) return 0.5 + 0.3 * (score - 40) / 20
  return Math.max(0.2, 0.2 + 0.3 * score / 40)
}

// 按第一条上报固定窗口，避免连续报错无限延长。占位与设备故障互不吞并。
export function mergeReliabilityEvents(reports, now, params = RELIABILITY_DEFAULTS) {
  const rows = []
  for (const report of reports) {
    if (report.rejected || report.status === 'rejected' || report.uploadIssue?.code === 'wrong_bay') continue
    if (!['device_fault', 'offline', 'occupied'].includes(report.category)) continue
    const at = Date.parse(report.created_at)
    if (!Number.isFinite(at) || at > now || !report.station_id || !report.bay_id) continue
    const bay = String(report.bay_id).trim().toUpperCase()
      .replace(/^(A|D)C?[-_ ]?0*(\d+)$/, '$1$2').replace(/^#?0*(\d+)$/, '$1')
    if (!bay || bay === '全站') continue
    rows.push({ report, at, bay })
  }
  rows.sort((a, b) => a.at - b.at)
  const latest = new Map()
  const events = []
  for (const { report, at, bay } of rows) {
    const order = report.category === 'occupied'
    const key = JSON.stringify([report.station_id, bay, order])
    let event = latest.get(key)
    if (!event || at - event.at >= params.mergeHours * HOUR) {
      event = {
        stationId: report.station_id, bay, at, order, verified: false, resolved: false,
        accepted: null, devices: new Set(), categories: new Set(), recurrent: false,
      }
      latest.set(key, event)
      events.push(event)
    }
    event.categories.add(report.category)
    if (report.device_key != null && report.device_key !== '') event.devices.add(report.device_key)
    if (report.verified === true) event.verified = true
    if (report.resolved === true) event.resolved = true
    const accepted = Date.parse(report.accepted_at)
    if (accepted >= at && accepted <= now) {
      event.verified = true
      event.resolved = true
      event.accepted = Math.min(event.accepted ?? Infinity, accepted)
    }
  }
  const lastRepair = new Map()
  for (const event of events) {
    if (!event.order) {
      for (const category of event.categories) {
        const key = JSON.stringify([event.stationId, event.bay, category])
        const accepted = lastRepair.get(key)
        if (accepted != null && accepted < event.at && event.at - accepted <= params.recurrenceDays * DAY) {
          event.recurrent = true
        }
        if (event.accepted != null) lastRepair.set(key, event.accepted)
      }
    }
    event.confidence = event.devices.size >= 2 ? params.multipleWeight : params.singleWeight
    if (event.verified) event.confidence = 1
  }
  return events
}

// 仅核实故障可进入规划。两次事件之间分数单调恢复，检查每次新事件前及当前即可检出中途回升。
function longTermFactor(faults, now, p) {
  const start = now - p.longDays * DAY
  let recent = 0
  let slow = 0
  let loss = 0
  let last = start
  for (const event of faults) {
    if (!event.verified) continue
    if (event.at >= start) {
      recent++
      const end = event.accepted ?? (event.resolved ? null : now)
      if (end != null && end - event.at > p.slowHours * HOUR) slow++
    }
    if (event.at > start) {
      loss *= 0.5 ** ((event.at - last) / DAY / p.halfLifeDays)
      if (p.prior - loss >= p.lowScore) return 1
      last = event.at
      loss += event.penalty
    } else {
      loss += event.penalty * 0.5 ** ((start - event.at) / DAY / p.halfLifeDays)
    }
  }
  if (recent < p.minVerified || slow * 2 < recent) return 1
  const score = p.prior - loss * 0.5 ** ((now - last) / DAY / p.halfLifeDays)
  return score < p.lowScore ? reliabilityFactor(score) : 1
}

export function scoreStation(events, guns, now, options = {}) {
  const p = { ...RELIABILITY_DEFAULTS, ...options }
  if (!(p.halfLifeDays > 0 && p.smoothing >= 0 && p.prior >= 0 && p.prior <= 100)) {
    throw new RangeError('请核对先验分、平滑项与半衰期')
  }
  const score = loss => Math.max(0, Math.min(100, p.prior - loss))
  const losses = { 早高峰: 0, 平峰: 0, 晚高峰: 0, 夜间: 0 }
  const recurringSlots = new Set()
  const faults = []
  let equipmentLoss = 0
  let orderLoss = 0
  const hasGunCount = Number.isFinite(guns) && guns > 0
  for (const event of hasGunCount ? events : []) {
    const quick = event.accepted != null && event.accepted - event.at <= p.fastHours * HOUR
    const penalty = p.intensity * event.confidence / (guns + p.smoothing)
      * (event.recurrent ? p.recurrenceWeight : 1) * (quick ? p.fastWeight : 1)
    const loss = penalty * 0.5 ** ((now - event.at) / DAY / p.halfLifeDays)
    if (event.order) {
      orderLoss += loss
      continue
    }
    faults.push({ ...event, penalty })
    equipmentLoss += loss
    const slot = timeSlot(event.at)
    losses[slot] += loss
    if (event.recurrent) recurringSlots.add(slot)
  }
  const slots = {}
  for (const [slot, loss] of Object.entries(losses)) {
    slots[slot] = score(loss * (recurringSlots.has(slot) ? p.slotRecurrenceWeight : 1))
  }
  const equipment = score(equipmentLoss)
  return {
    equipment, order: score(orderLoss), slots, insufficient: faults.length === 0,
    eventCount: faults.length, factor: reliabilityFactor(equipment),
    longFactor: longTermFactor(faults, now, p),
  }
}

export function scoreNetwork(stations, reports, now, options = {}) {
  const params = { ...RELIABILITY_DEFAULTS, ...options }
  const byName = new Map()
  const ids = new Set()
  for (const station of stations) {
    const id = String(station.id)
    ids.add(id)
    if (station.name) byName.set(station.name, byName.has(station.name) ? null : id)
  }
  const matched = []
  for (const report of reports) {
    const rawId = String(report.station_id ?? '').trim()
    let id = ids.has(rawId) ? rawId : canonicalStationId(rawId)
    if (!id) id = byName.get(report.station_name)
    if (ids.has(id)) matched.push({ ...report, station_id: id })
  }
  const groups = new Map()
  for (const event of mergeReliabilityEvents(matched, now, params)) {
    if (!groups.has(event.stationId)) groups.set(event.stationId, [])
    groups.get(event.stationId).push(event)
  }
  const scores = Object.create(null)
  for (const st of stations) {
    const guns = (st.dcGuns ?? 0) + (st.acGuns ?? 0) || st.totalGuns || st.gunCount
    scores[st.id] = scoreStation(groups.get(String(st.id)) || [], guns, now, params)
  }
  return scores
}

export function arrivalRisk(reliability, timestamp, options = {}) {
  const p = { ...RELIABILITY_DEFAULTS, ...options }
  const slot = timeSlot(timestamp)
  const slotScore = reliability?.slots?.[slot] ?? p.prior
  const order = reliability?.order ?? p.prior
  function minutes(score) {
    const normal = Math.max(0, p.safeScore - Math.max(score, p.warningScore))
    const severe = Math.max(0, p.warningScore - score)
    return (normal * p.minutesPerFive + severe * p.severeMinutesPerFive) / 5
  }
  const labels = []
  if (!reliability || reliability.insufficient) labels.push('样本不足')
  if (slotScore < p.warningScore) labels.push(slot === '早高峰' ? '早高峰反复报错、易耽误上班' : slot + '反复报错')
  if (order < p.safeScore) labels.push('注意占位风险')
  return {
    slot, slotScore: Number(slotScore.toFixed(1)), orderScore: Number(order.toFixed(1)),
    riskMinutes: Number((minutes(slotScore) + minutes(order)).toFixed(1)),
    warning: slotScore < p.warningScore || order < p.warningScore,
    label: labels.join(' · '),
  }
}
