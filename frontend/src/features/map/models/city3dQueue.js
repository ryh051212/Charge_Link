import {
  AC_AVG_SERVICE_MINUTES, DC_AVG_SERVICE_MINUTES, openingMinuteRange, parseOpeningHoursMask,
} from '../../service/models/serviceLiveStatus.js'
import { computeSocDeltaPct, DEFAULT_CHARGING_EFFICIENCY, hashStringToSeed, nextPrng } from '../../service/models/stationTwinSim.js'

const DAY = 1440
const BATTERY_KWH = 60
const MAX_WAIT = 60
export const QUEUE_STEP = 15

function serviceMinutes(gun) {
  return gun.kind === 'ac' ? AC_AVG_SERVICE_MINUTES : DC_AVG_SERVICE_MINUTES
}

// 明确的营业时间精确到分钟。仅有日开放时长时沿用服务监控的估算窗口。
function operatingWindow(station) {
  const mask = parseOpeningHoursMask(station)
  if (station.statusKey === 'unavailable' || mask.isClosedAllDay) return () => 0
  const range = openingMinuteRange(station.openingHours)
  if (range) {
    const length = (range.endMin - range.startMin + DAY) % DAY
    if (!length) return () => Infinity
    return minute => Math.max(0, length - (minute - range.startMin + DAY) % DAY)
  }
  if (!mask.hours.includes(false)) return () => Infinity
  const end = (mask.hours.lastIndexOf(true) + 1) * 60
  return minute => mask.hours[Math.floor(minute / 60)] ? end - minute : 0
}

// 先到的车已预订最早释放的枪。新车需等到所有预订之后的第一个可用时刻。
function earliestGun(servers) {
  let first = null
  for (const server of servers) {
    if (!first || server.freeAt < first.freeAt) first = server
  }
  return first
}

export function simulateStationDay(station, guns, hours, capacityKw) {
  const remainingOpen = operatingWindow(station)
  const servers = []
  let throughput = 0
  let totalKw = 0
  for (const gun of guns) {
    // 封枪减少供给，不能同时让原本会到站的车消失。
    throughput += 1 / serviceMinutes(gun)
    if (gun.liveLocked || gun.state !== 'idle') continue
    servers.push({ gun, freeAt: -DAY, sessions: [] })
    totalKw += gun.ratedKw
  }
  const powerScale = capacityKw > 0 && totalKw > 0 ? Math.min(1, capacityKw / totalKw) : 1
  const seed = hashStringToSeed(station.id)
  const demandScale = 0.82 + (seed % 401) / 1000
  const slots = []

  const warmupSeed = hashStringToSeed(`${station.id}|warmup`)

  // 预热日与正式日分别使用独立确定性种子，既保证跨日独立随机到达又严格可复现，午夜自然继承在充与候充车辆。
  for (const offset of [-DAY, 0]) {
    let cursor = offset < 0 ? warmupSeed : seed
    function random() {
      const sample = nextPrng(cursor)
      cursor = sample.nextSeed
      return sample.value
    }
    let gap = -Math.log(1 - random())
    for (let minute = 0; minute < DAY; minute++) {
      const now = offset + minute
      const remaining = remainingOpen(minute)
      const open = remaining > 0
      const hour = Math.floor(minute / 60)
      const fraction = minute % 60 / 60
      const currentLoad = hours[hour].loadPct
      const nextLoad = hours[(hour + 1) % 24].loadPct
      if (open && servers.length && Number.isFinite(currentLoad)) {
        // 供给断档时不跨缺口插值，也不将未知负荷当零。
        const load = Number.isFinite(nextLoad) ? currentLoad * (1 - fraction) + nextLoad * fraction : currentLoad
        gap -= throughput * demandScale * load / 100
        while (gap <= 0) {
          const server = earliestGun(servers)
          const start = Math.max(now, server.freeAt)
          const duration = Math.round(serviceMinutes(server.gun) * (0.75 + 0.5 * random()))
          const dwell = 2 + Math.floor(random() * 5)
          const initialSoc = 20 + Math.floor(random() * 30)
          gap += -Math.log(1 - random())
          // 闭站前无法进场或需要等待超过一小时的来车按分流处理。
          if (start >= now + remaining || start - now > MAX_WAIT) continue
          const charging = Math.max(1, duration - dwell)
          const energy = (90 - initialSoc) / 100 * BATTERY_KWH
          const power = Math.min(server.gun.ratedKw * powerScale, energy * 60 / charging / DEFAULT_CHARGING_EFFICIENCY)
          const end = Math.min(start + duration, now + remaining)
          // 闭站截断时同步约束充电结束时刻 finish <= end，保证剩余时长与充电状态一致
          const finish = Math.min(start + charging, end)
          server.freeAt = end
          server.sessions.push({ start, finish, end, initialSoc, power })
        }
      }
      if (minute % QUEUE_STEP) continue
      const sessions = []
      const waits = []
      for (const server of servers) {
        while (server.sessions.length && server.sessions[0].end <= now) server.sessions.shift()
        for (const session of server.sessions) {
          if (session.start > now) waits.push(session.start - now)
          else sessions[server.gun.index] = session
        }
      }
      if (offset < 0) continue
      waits.sort((a, b) => a - b)
      const next = earliestGun(servers)
      let waitMinutes = null
      if (open && next && next.freeAt < now + remaining && next.freeAt - now <= MAX_WAIT) {
        waitMinutes = Math.max(0, next.freeAt - now)
      }
      slots.push({ open, sessions, waits, waitMinutes })
    }
  }
  return { guns, slots }
}

export function stationSnapshot(day, slotIndex) {
  const { open, sessions, waits, waitMinutes } = day.slots[slotIndex]
  const now = slotIndex * QUEUE_STEP
  const guns = day.guns.map(gun => {
    const session = sessions[gun.index]
    if (!session) return gun
    const elapsed = Math.min(now, session.finish) - session.start
    const charging = now < session.finish
    return {
      ...gun,
      state: charging ? 'charging' : 'occupied',
      socPct: session.initialSoc + computeSocDeltaPct({
        stepMinutes: elapsed, actualPowerKw: session.power, batteryKwh: BATTERY_KWH,
      }),
      actualPowerKw: charging ? session.power : 0,
      remainingMinutes: charging ? Math.min(session.end, session.finish) - now : null,
    }
  })
  const usable = guns.filter(gun => gun.state === 'idle' || gun.state === 'charging' || gun.state === 'occupied')
  const busy = usable.filter(gun => gun.state !== 'idle').length
  const loadPct = open && usable.length ? Math.round(busy * 100 / usable.length) : 0
  let stateKey = 'smooth'
  if (!open || !usable.length) stateKey = 'closed'
  else if (waits.length) stateKey = 'congested'
  else if (loadPct >= 75) stateKey = 'busy'
  return {
    guns, isOpen: open, stateKey, loadPct, totalGuns: guns.length, lockedBays: day.lockedBays,
    queueVehicles: waits.length, waits, waitMinutes,
  }
}
