import type { PcDispatchPush } from '@/data/appState'
import type { ClProtoDispatch } from './clProto'
import { WEIDU_STATIONS } from '../data/stations'

const clean = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const amount = (value: unknown) => Number.isFinite(value) && Number(value) > 0 ? Number(value) : 0

export function readDispatch(data: ClProtoDispatch, deviceId: string): PcDispatchPush | null {
  if (!data || typeof data.active !== 'boolean') return null
  const fromStation = clean(data.from_station)
  const toStation = clean(data.to_station)
  const reason = clean(data.reason)
  const ticketRef = clean(data.ticket_ref)
  if (data.active && !ticketRef && !fromStation && !toStation && !reason) return null
  let kind = clean(data.dispatch_kind).toUpperCase()
  // 旧版桥接可能没有类型。先看正文，不能单凭金额判断，PC 普通提醒也可能带默认券额。
  if (!kind) {
    if (/提醒|挪车|取车|进度|回复/.test(reason)) kind = 'RECOMMEND'
    else if (/改道|分流|绕行/.test(reason)) kind = 'REROUTE'
    else if (/优惠|券|错峰/.test(reason)) kind = 'OFFPEAK'
    else kind = toStation && fromStation !== toStation ? 'REROUTE' : 'RECOMMEND'
  }
  if (kind === 'REROUTE') return null
  const reroute = kind === 'ARRIVAL_DECISION'
  if (data.target_device_id && data.target_device_id !== deviceId) return null
  if (reroute && (!deviceId || !data.id || data.target_device_id !== deviceId || !data.decision_payload?.stay)) return null
  const coupon = kind === 'OFFPEAK'
  const target = reroute ? toStation : fromStation || toStation
  const snapshot = data.spatial_snapshot
  const point = snapshot?.gcj02
  let coords: [number, number] | undefined
  if (target && clean(snapshot?.station_name) === target && Array.isArray(point) && point.length === 2 &&
      point.every(Number.isFinite) && point[0] > 0 && point[0] <= 180 && point[1] > 0 && point[1] <= 90) {
    coords = [point[0], point[1]]
  }
  return {
    key: data.id || data.pushed_at
      ? JSON.stringify([data.id, ticketRef, data.pushed_at])
      : JSON.stringify([ticketRef, fromStation, toStation, data.bay_id, kind, reason, data.voucher_yuan]),
    taskId: data.id,
    decision: reroute ? data.decision_payload : undefined,
    kind, coords, active: data.active, ticketRef, fromStation, toStation, reason,
    operator: clean(data.operator) || 'PC 调度中心',
    bayId: clean(data.bay_id), loadPct: amount(data.load_pct),
    waitMin: amount(data.wait_min), saveMin: amount(data.save_min),
    voucherYuan: coupon ? amount(data.voucher_yuan) : 0,
    driverAck: data.driver_ack ? { action: data.driver_ack.action, ackedAt: data.driver_ack.acked_at } : null,
  }
}

export function dispatchView(d: PcDispatchPush) {
  const reroute = d.kind === 'ARRIVAL_DECISION'
  const coupon = d.kind === 'OFFPEAK'
  const name = reroute ? d.toStation : d.fromStation || d.toStation
  const local = WEIDU_STATIONS.find(station => [station.name, station.short, station.id].includes(name)
    || (station.id === 'xpeng' && name === '亨源通小鹏超充'))
  const coords = d.coords ?? local?.lngLat
  const title = reroute ? '到站方案' : coupon ? '充电优惠' : '站点提醒'
  let action = '查看详情'
  if (coupon) action = '查看优惠'
  else if (coords) action = reroute ? '查看推荐站' : '定位提醒站'
  return { name, coords, reroute, coupon, title, action }
}
