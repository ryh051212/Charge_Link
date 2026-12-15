import {
  buildServiceHourlySeries,
  normalizeHourIndex,
} from './serviceHourlyCurve.js'
import {
  estimateStationLoadPct,
  parseOpeningHoursMask,
} from './serviceLiveStatus.js'

// 单站逐枪 5 态监控与基于 S04 的轻量数字孪生仿真状态机（纯函数、无 DOM/Vue 副作用）：
// 1. 复用 S02 分时负荷与 S04 交直流枪数、额定功率、容量上限、可用率与营业时段；
// 2. 使用确定性伪随机种子推进状态机（在充 / 空闲 / 占位 / 故障 / 失联），保证同一情景与操作可复现；
// 3. 严格区分缺失值 null（无在充车时的平均 SOC、未知枪数、异常枪功率）与已知零值 0（空闲/占位输出 0 kW）。

export const GUN_STATES = {
  charging: {
    key: 'charging',
    label: '在充',
    shortLabel: '在充',
    tone: 'charging',
    description: '车辆已插枪且正在供电',
  },
  idle: {
    key: 'idle',
    label: '空闲',
    shortLabel: '空闲',
    tone: 'idle',
    description: '设备正常待机，可随到随充',
  },
  occupied: {
    key: 'occupied',
    label: '占位',
    shortLabel: '占位',
    tone: 'occupied',
    description: '已停充但车辆未驶离占枪',
  },
  fault: {
    key: 'fault',
    label: '故障',
    shortLabel: '故障',
    tone: 'fault',
    description: '设备告警停机，暂不可服务',
  },
  offline: {
    key: 'offline',
    label: '失联',
    shortLabel: '失联',
    tone: 'offline',
    description: '通信心跳超时，状态待恢复',
  },
}

export const GUN_STATE_ORDER = ['charging', 'idle', 'occupied', 'fault', 'offline']

// 桌面端轻量仿真倍速选项（单位：每次每秒推进的仿真分钟数）
export const SIM_SPEED_OPTIONS = [1, 5, 15]

export const DEFAULT_CHARGING_EFFICIENCY = 0.92
const MAX_RECENT_EVENTS = 8

const FAULT_CODES = [
  { code: 'E-INSUL', label: '绝缘检测异常' },
  { code: 'E-MOD', label: '功率模块过温' },
  { code: 'E-STOP', label: '急停回路触发' },
  { code: 'E-LOCK', label: '枪头电子锁异常' },
]

const DC_BATTERY_KWH_OPTIONS = [60, 75, 65, 80]
const AC_BATTERY_KWH_OPTIONS = [45, 55, 60]
const TARGET_SOC_OPTIONS = [90, 95, 100]

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function round1(value) {
  return Number(value.toFixed(1))
}

function toPositiveNumberOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value
}

function toNonNegativeIntOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.round(value)
}

// 将字符串哈希为无符号 32 位确定性种子，便于同一站点同一时刻稳定复现初始状态
export function hashStringToSeed(text) {
  let hash = 2166136261
  const safe = String(text || 'chargelink')
  for (let i = 0; i < safe.length; i += 1) {
    hash ^= safe.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) || 1
}

// 纯函数 LCG 伪随机步进：输入当前种子，返回 [0, 1) 浮点值与下一种子
export function nextPrng(seed) {
  const nextSeed = (Math.imul(seed >>> 0, 1664525) + 1013904223) >>> 0
  return {
    value: nextSeed / 4294967296,
    nextSeed: nextSeed || 1,
  }
}

// 格式化仿真时钟（如 09:00 + 15 分钟 -> 09:15）
export function formatSimClock(baseHour, elapsedMinutes) {
  const safeHour = normalizeHourIndex(baseHour)
  const safeElapsed = Math.max(0, Math.floor(Number(elapsedMinutes) || 0))
  const totalMinutes = (safeHour * 60 + safeElapsed) % 1440
  const hour = Math.floor(totalMinutes / 60)
  const minute = totalMinutes % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

// 恒流-恒压（CC-CV）功率衰减系数：
// - SOC < 80% 保持 1.0 倍恒流快充；
// - 80% <= SOC < 95% 线性降至 0.35 倍；
// - SOC >= 95% 进入 0.15 倍末段涓流。
export function computeSocPowerFactor(socPct) {
  if (typeof socPct !== 'number' || !Number.isFinite(socPct)) return 0
  const safeSoc = clamp(socPct, 0, 100)
  if (safeSoc < 80) return 1
  if (safeSoc < 95) {
    return 1 - ((safeSoc - 80) / 15) * 0.65
  }
  return 0.15
}

// 单步 SOC 增量（%）：ΔSOC = (实际功率 × 时长小时 × 效率 / 电池容量) × 100
export function computeSocDeltaPct({
  actualPowerKw,
  stepMinutes = 1,
  batteryKwh = 60,
  efficiency = DEFAULT_CHARGING_EFFICIENCY,
}) {
  if (!Number.isFinite(actualPowerKw) || actualPowerKw <= 0) return 0
  if (!Number.isFinite(stepMinutes) || stepMinutes <= 0) return 0
  if (!Number.isFinite(batteryKwh) || batteryKwh <= 0) return 0
  const addedKwh = actualPowerKw * (stepMinutes / 60) * efficiency
  return (addedKwh / batteryKwh) * 100
}

function createVehicleProfile(gunKind, seed) {
  let cursor = seed
  const platePick = nextPrng(cursor)
  cursor = platePick.nextSeed
  const batteryPick = nextPrng(cursor)
  cursor = batteryPick.nextSeed
  const targetPick = nextPrng(cursor)
  cursor = targetPick.nextSeed

  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const prefixLetter = letters[Math.floor(platePick.value * letters.length) % letters.length]
  const tailNum = String(10 + (cursor % 90))
  const vehicleLabel = `豫K·${prefixLetter}**${tailNum}`

  const batteryPool = gunKind === 'ac' ? AC_BATTERY_KWH_OPTIONS : DC_BATTERY_KWH_OPTIONS
  const batteryKwh = batteryPool[Math.floor(batteryPick.value * batteryPool.length) % batteryPool.length]
  const targetSocPct = TARGET_SOC_OPTIONS[Math.floor(targetPick.value * TARGET_SOC_OPTIONS.length) % TARGET_SOC_OPTIONS.length]

  return {
    vehicleLabel,
    batteryKwh,
    targetSocPct,
    nextSeed: cursor,
  }
}

function estimateRemainingMinutes(gun, actualPowerKw) {
  if (gun.state !== 'charging' || gun.socPct == null || gun.targetSocPct == null) return null
  const remainingSoc = Math.max(0, gun.targetSocPct - gun.socPct)
  if (remainingSoc <= 0) return 0
  if (!Number.isFinite(actualPowerKw) || actualPowerKw <= 0) return null
  const neededKwh = (remainingSoc / 100) * (gun.batteryKwh || 60)
  const rawMinutes = (neededKwh / (actualPowerKw * DEFAULT_CHARGING_EFFICIENCY)) * 60
  return Math.max(1, Math.min(480, Math.ceil(rawMinutes)))
}

// 依据各在充枪的 CC-CV 请求功率与 S04 站级容量上限重新核算实际输出功率：
// 当总请求功率超过 siteCapacityLimitKw 时按比例统一限流，确保总功率不突破站级变压器/容量上限。
export function rebalanceStationPower(guns, siteCapacityLimitKw = null) {
  const safeLimit = toPositiveNumberOrNull(siteCapacityLimitKw)
  let totalRequestedKw = 0

  const requestedByIndex = guns.map(gun => {
    if (gun.state !== 'charging') return 0
    const rated = toPositiveNumberOrNull(gun.ratedKw) || 0
    const factor = computeSocPowerFactor(gun.socPct)
    const req = rated * factor
    totalRequestedKw += req
    return req
  })

  const powerLimited = Boolean(safeLimit !== null && totalRequestedKw > safeLimit + 1e-6)
  const scaleRatio = powerLimited ? safeLimit / totalRequestedKw : 1

  const nextGuns = guns.map((gun, idx) => {
    if (gun.state === 'charging') {
      const requestedPowerKw = round1(requestedByIndex[idx])
      const actualPowerKw = round1(requestedByIndex[idx] * scaleRatio)
      return {
        ...gun,
        requestedPowerKw,
        actualPowerKw,
        remainingMinutes: estimateRemainingMinutes(gun, actualPowerKw),
      }
    }
    if (gun.state === 'idle' || gun.state === 'occupied') {
      return {
        ...gun,
        requestedPowerKw: 0,
        actualPowerKw: 0,
        remainingMinutes: null,
      }
    }
    return {
      ...gun,
      requestedPowerKw: null,
      actualPowerKw: null,
      remainingMinutes: null,
    }
  })

  const totalOutputKw = round1(
    nextGuns.reduce((sum, gun) => sum + (typeof gun.actualPowerKw === 'number' ? gun.actualPowerKw : 0), 0),
  )

  return {
    guns: nextGuns,
    totalRequestedKw: round1(totalRequestedKw),
    totalOutputKw,
    powerLimited,
  }
}

// 依据 S04 枪位结构生成初始物理枪骨架（保留快充 DC / 慢充 AC 与额定功率语义）
function buildGunSkeletons(station) {
  const safeDc = toNonNegativeIntOrNull(station?.dcGuns)
  const safeAc = toNonNegativeIntOrNull(station?.acGuns)
  const safeFallbackTotal = toNonNegativeIntOrNull(station?.gunCount)

  const hasSplitGuns = safeDc !== null || safeAc !== null
  const dcCount = safeDc ?? 0
  const acCount = safeAc ?? 0
  const totalGuns = hasSplitGuns ? (dcCount + acCount) : (safeFallbackTotal ?? 0)

  if (totalGuns <= 0) {
    return {
      hasKnownGuns: false,
      guns: [],
    }
  }

  const dcRatedKw = toPositiveNumberOrNull(station?.dcGunRatedKw)
    ?? (dcCount > 0 ? toPositiveNumberOrNull(station?.maxGunPowerKw) : null)
    ?? 60
  const acRatedKw = toPositiveNumberOrNull(station?.acGunRatedKw)
    ?? (acCount > 0 && dcCount === 0 ? toPositiveNumberOrNull(station?.maxGunPowerKw) : null)
    ?? 7
  const genericRatedKw = toPositiveNumberOrNull(station?.maxGunPowerKw) ?? 60

  const skeletons = []
  if (hasSplitGuns) {
    for (let i = 0; i < dcCount; i += 1) {
      const code = `DC-${String(i + 1).padStart(2, '0')}`
      skeletons.push({
        id: code,
        code,
        index: skeletons.length,
        kind: 'dc',
        kindLabel: '直流快充',
        ratedKw: dcRatedKw,
      })
    }
    for (let i = 0; i < acCount; i += 1) {
      const code = `AC-${String(i + 1).padStart(2, '0')}`
      skeletons.push({
        id: code,
        code,
        index: skeletons.length,
        kind: 'ac',
        kindLabel: '交流慢充',
        ratedKw: acRatedKw,
      })
    }
  } else {
    for (let i = 0; i < totalGuns; i += 1) {
      const code = `G-${String(i + 1).padStart(2, '0')}`
      skeletons.push({
        id: code,
        code,
        index: i,
        kind: 'dc',
        kindLabel: '充电枪',
        ratedKw: genericRatedKw,
      })
    }
  }

  return {
    hasKnownGuns: true,
    guns: skeletons,
  }
}

// 按 S04 可用率与当前负荷率计算初始 5 态数量，严格保证五态之和等于 totalGuns
function resolveInitialStateCounts({
  totalGuns,
  stationOpen,
  targetLoadPct,
  availabilityRate,
  seed,
}) {
  if (totalGuns <= 0) {
    return { charging: 0, idle: 0, occupied: 0, fault: 0, offline: 0 }
  }

  const hasAvail = typeof availabilityRate === 'number' && Number.isFinite(availabilityRate)
  const clampedAvail = hasAvail ? clamp(availabilityRate, 0, 1) : 1
  const unavailableCount = hasAvail
    ? Math.min(totalGuns, Math.max(0, Math.round(totalGuns * (1 - clampedAvail))))
    : 0

  let faultCount = 0
  let offlineCount = 0
  if (unavailableCount === 1) {
    // 单把异常枪按站点哈希稳定归为故障或失联，不随机跳变
    faultCount = seed % 2 === 0 ? 1 : 0
    offlineCount = 1 - faultCount
  } else if (unavailableCount >= 2) {
    faultCount = Math.max(1, Math.min(unavailableCount - 1, Math.round(unavailableCount * 0.6)))
    offlineCount = unavailableCount - faultCount
  }

  const operableCount = Math.max(0, totalGuns - unavailableCount)
  if (!stationOpen || targetLoadPct === null) {
    return {
      charging: 0,
      idle: operableCount,
      occupied: 0,
      fault: faultCount,
      offline: offlineCount,
    }
  }

  const busyCount = Math.min(operableCount, Math.max(0, Math.round((operableCount * targetLoadPct) / 100)))
  // 仅当占用枪数 >= 3 时划出少量已充满占位枪，便于小站与大站都符合直觉
  const occupiedCount = busyCount >= 3
    ? Math.min(busyCount - 1, Math.max(1, Math.round(busyCount * 0.14)))
    : 0
  const chargingCount = Math.max(0, busyCount - occupiedCount)
  const idleCount = Math.max(0, operableCount - busyCount)

  return {
    charging: chargingCount,
    idle: idleCount,
    occupied: occupiedCount,
    fault: faultCount,
    offline: offlineCount,
  }
}

function makeIdleGun(skeleton) {
  return {
    ...skeleton,
    state: 'idle',
    socPct: null,
    targetSocPct: null,
    batteryKwh: null,
    vehicleLabel: null,
    requestedPowerKw: 0,
    actualPowerKw: 0,
    remainingMinutes: null,
    idleOccupiedMinutes: 0,
    occupiedLimitMinutes: null,
    abnormalMinutes: 0,
    recoverThresholdMinutes: null,
    faultCode: null,
    faultLabel: null,
  }
}

function makeFaultGun(skeleton, seed) {
  const p1 = nextPrng(seed)
  const p2 = nextPrng(p1.nextSeed)
  const faultInfo = FAULT_CODES[Math.floor(p1.value * FAULT_CODES.length) % FAULT_CODES.length]
  const abnormalMinutes = 2 + Math.floor(p2.value * 16)
  return {
    gun: {
      ...makeIdleGun(skeleton),
      state: 'fault',
      requestedPowerKw: null,
      actualPowerKw: null,
      abnormalMinutes,
      recoverThresholdMinutes: abnormalMinutes + 18 + Math.floor(p1.value * 20),
      faultCode: faultInfo.code,
      faultLabel: faultInfo.label,
    },
    nextSeed: p2.nextSeed,
  }
}

function makeOfflineGun(skeleton, seed) {
  const p1 = nextPrng(seed)
  const p2 = nextPrng(p1.nextSeed)
  const abnormalMinutes = 3 + Math.floor(p1.value * 20)
  return {
    gun: {
      ...makeIdleGun(skeleton),
      state: 'offline',
      requestedPowerKw: null,
      actualPowerKw: null,
      abnormalMinutes,
      recoverThresholdMinutes: abnormalMinutes + 12 + Math.floor(p2.value * 16),
      faultCode: 'NET-TIMEOUT',
      faultLabel: '心跳通信超时',
    },
    nextSeed: p2.nextSeed,
  }
}

function makeOccupiedGun(skeleton, seed) {
  const profile = createVehicleProfile(skeleton.kind, seed)
  const p1 = nextPrng(profile.nextSeed)
  const p2 = nextPrng(p1.nextSeed)
  const idleOccupiedMinutes = 2 + Math.floor(p1.value * 10)
  const occupiedLimitMinutes = idleOccupiedMinutes + 6 + Math.floor(p2.value * 10)
  return {
    gun: {
      ...makeIdleGun(skeleton),
      state: 'occupied',
      socPct: profile.targetSocPct,
      targetSocPct: profile.targetSocPct,
      batteryKwh: profile.batteryKwh,
      vehicleLabel: profile.vehicleLabel,
      idleOccupiedMinutes,
      occupiedLimitMinutes,
    },
    nextSeed: p2.nextSeed,
  }
}

function makeChargingGun(skeleton, seed, { initialMode = 'existing' } = {}) {
  const profile = createVehicleProfile(skeleton.kind, seed)
  const pSoc = nextPrng(profile.nextSeed)
  const minSoc = initialMode === 'arrival' ? 18 : 24
  const maxSoc = initialMode === 'arrival'
    ? Math.min(54, profile.targetSocPct - 18)
    : Math.min(88, profile.targetSocPct - 4)
  const socPct = round1(minSoc + pSoc.value * Math.max(4, maxSoc - minSoc))
  return {
    gun: {
      ...makeIdleGun(skeleton),
      state: 'charging',
      socPct,
      targetSocPct: profile.targetSocPct,
      batteryKwh: profile.batteryKwh,
      vehicleLabel: profile.vehicleLabel,
    },
    nextSeed: pSoc.nextSeed,
  }
}

// 创建单站数字孪生初始快照（完全确定性，绑定 S04 站点字段 + 日型 + 小时）
export function createStationTwinState({
  station = null,
  dayType = 'weekday',
  activeHour = 9,
  seedOffset = 0,
  baseLoadPctOverride = null,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const safeDayType = dayType === 'weekend' ? 'weekend' : 'weekday'
  const stationId = String(station?.id || 'unknown-station')

  const openingMask = parseOpeningHoursMask({
    openingHours: station?.openingHours,
    dailyOpenHours: station?.dailyOpenHours ?? null,
    publicAccess: station?.publicAccess,
  })
  const currentOpen = openingMask.known ? openingMask.hours[safeHour] : true
  const isUnavailable = station?.statusKey === 'unavailable' || station?.publicAccess === false
  const stationOpen = !isUnavailable && currentOpen !== false

  const baseSeries = buildServiceHourlySeries(safeDayType)
  const baseLoadPct = typeof baseLoadPctOverride === 'number' && Number.isFinite(baseLoadPctOverride)
    ? clamp(baseLoadPctOverride, 0, 100)
    : (baseSeries.hours[safeHour]?.loadPct ?? 50)
  const targetLoadPct = stationOpen
    ? estimateStationLoadPct(baseLoadPct, station?.availabilityRate)
    : null

  const { hasKnownGuns, guns: skeletons } = buildGunSkeletons(station)
  const siteCapacityLimitKw = toPositiveNumberOrNull(station?.siteCapacityLimitKw)
    ?? toPositiveNumberOrNull(station?.installedPowerKw)
  const availabilityRate = typeof station?.availabilityRate === 'number' && Number.isFinite(station.availabilityRate)
    ? clamp(station.availabilityRate, 0, 1)
    : null

  let seed = hashStringToSeed(`${stationId}|${safeDayType}|${safeHour}|${seedOffset}`)

  if (!hasKnownGuns) {
    return {
      stationId,
      stationName: station?.name || '未命名充电站',
      dayType: safeDayType,
      baseHour: safeHour,
      simMinute: 0,
      clockLabel: formatSimClock(safeHour, 0),
      stepCount: 0,
      stationOpen,
      closedReason: isUnavailable
        ? (station?.accessPolicy || '暂停开放')
        : (!stationOpen ? '当前非营业时段' : null),
      hasKnownGuns: false,
      targetLoadPct,
      availabilityRate,
      siteCapacityLimitKw,
      totalRequestedKw: 0,
      totalOutputKw: 0,
      powerLimited: false,
      prngSeed: seed,
      eventSeq: 0,
      guns: [],
      recentEvents: [],
    }
  }

  const initialCounts = resolveInitialStateCounts({
    totalGuns: skeletons.length,
    stationOpen,
    targetLoadPct,
    availabilityRate,
    seed,
  })

  // 按顺序铺排：先安排在充与占位，再安排空闲，异常枪放在后部以便直观查看（同时保留快慢充物理编号）
  const assignedStates = [
    ...Array(initialCounts.charging).fill('charging'),
    ...Array(initialCounts.occupied).fill('occupied'),
    ...Array(initialCounts.idle).fill('idle'),
    ...Array(initialCounts.fault).fill('fault'),
    ...Array(initialCounts.offline).fill('offline'),
  ]

  const builtGuns = skeletons.map((skeleton, idx) => {
    const targetState = assignedStates[idx] || 'idle'
    if (targetState === 'charging') {
      const built = makeChargingGun(skeleton, seed, { initialMode: 'existing' })
      seed = built.nextSeed
      return built.gun
    }
    if (targetState === 'occupied') {
      const built = makeOccupiedGun(skeleton, seed)
      seed = built.nextSeed
      return built.gun
    }
    if (targetState === 'fault') {
      const built = makeFaultGun(skeleton, seed)
      seed = built.nextSeed
      return built.gun
    }
    if (targetState === 'offline') {
      const built = makeOfflineGun(skeleton, seed)
      seed = built.nextSeed
      return built.gun
    }
    return makeIdleGun(skeleton)
  })

  const balanced = rebalanceStationPower(builtGuns, siteCapacityLimitKw)

  return {
    stationId,
    stationName: station?.name || '未命名充电站',
    dayType: safeDayType,
    baseHour: safeHour,
    simMinute: 0,
    clockLabel: formatSimClock(safeHour, 0),
    stepCount: 0,
    stationOpen,
    closedReason: isUnavailable
      ? (station?.accessPolicy || '暂停开放')
      : (!stationOpen ? '当前非营业时段' : null),
    hasKnownGuns: true,
    targetLoadPct,
    availabilityRate,
    siteCapacityLimitKw,
    totalRequestedKw: balanced.totalRequestedKw,
    totalOutputKw: balanced.totalOutputKw,
    powerLimited: balanced.powerLimited,
    prngSeed: seed,
    eventSeq: 0,
    guns: balanced.guns,
    recentEvents: [],
  }
}

function pushEvent(events, seq, clockLabel, gunCode, fromState, toState, detail) {
  const nextSeq = seq + 1
  const entry = {
    id: `evt-${nextSeq}-${gunCode}`,
    clockLabel,
    gunCode,
    fromState,
    toState,
    detail,
  }
  return {
    events: [entry, ...events].slice(0, MAX_RECENT_EVENTS),
    nextSeq,
  }
}

// 推进 1 分钟细步的状态机转移，确保高倍速（如 5×/15×）与单步在事件与电量演化上保持一致
function advanceOneMinute(state) {
  const nextMinute = state.simMinute + 1
  const clockLabel = formatSimClock(state.baseHour, nextMinute)
  let seed = state.prngSeed
  let eventSeq = state.eventSeq || 0
  let recentEvents = state.recentEvents

  function recordEvent(gunCode, fromState, toState, detail) {
    const pushed = pushEvent(recentEvents, eventSeq, clockLabel, gunCode, fromState, toState, detail)
    recentEvents = pushed.events
    eventSeq = pushed.nextSeq
  }

  const operableCount = state.guns.filter(g => g.state !== 'fault' && g.state !== 'offline').length
  const busyCount = state.guns.filter(g => g.state === 'charging' || g.state === 'occupied').length
  const targetRatio = state.targetLoadPct != null ? state.targetLoadPct / 100 : 0.5
  const currentRatio = operableCount > 0 ? busyCount / operableCount : 0
  // 目标负荷高于当前占用时提高新车到达概率，低于当前占用时降低到达概率，实现动态稳态回归
  const loadGap = clamp(targetRatio - currentRatio, -0.5, 0.5)
  const arrivalProb = clamp(0.035 + loadGap * 0.22, 0.008, 0.16)

  const unavailFactor = state.availabilityRate != null ? clamp(1 - state.availabilityRate, 0, 0.4) : 0.04
  const randomFaultProb = clamp(0.0008 + unavailFactor * 0.006, 0.0005, 0.004)
  const randomOfflineProb = clamp(0.0006 + unavailFactor * 0.004, 0.0004, 0.003)

  const nextGuns = state.guns.map(gun => {
    const roll = nextPrng(seed)
    seed = roll.nextSeed

    if (gun.state === 'charging') {
      const deltaSoc = computeSocDeltaPct({
        actualPowerKw: gun.actualPowerKw ?? 0,
        stepMinutes: 1,
        batteryKwh: gun.batteryKwh ?? 60,
      })
      const targetSoc = gun.targetSocPct ?? 90
      // 保留 3 位小数推进 SOC，避免 7kW 慢充在 >=95% 降功率阶段（每分钟约 +0.028%）被 1 位舍入锁死
      const nextSoc = Number(Math.min(targetSoc, (gun.socPct ?? 0) + deltaSoc).toFixed(3))

      if (nextSoc >= targetSoc) {
        const stayRoll = nextPrng(seed)
        seed = stayRoll.nextSeed
        if (stayRoll.value < 0.7) {
          const limitRoll = nextPrng(seed)
          seed = limitRoll.nextSeed
          recordEvent(
            gun.code,
            'charging',
            'occupied',
            `${gun.code} 充至 ${Math.round(targetSoc)}% 转占位`,
          )
          return {
            ...gun,
            state: 'occupied',
            socPct: targetSoc,
            requestedPowerKw: 0,
            actualPowerKw: 0,
            remainingMinutes: null,
            idleOccupiedMinutes: 0,
            occupiedLimitMinutes: 8 + Math.floor(limitRoll.value * 12),
          }
        }
        recordEvent(
          gun.code,
          'charging',
          'idle',
          `${gun.code} 充满即拔枪离场`,
        )
        return makeIdleGun(gun)
      }

      if (roll.value < randomFaultProb) {
        const built = makeFaultGun(gun, seed)
        seed = built.nextSeed
        recordEvent(
          gun.code,
          'charging',
          'fault',
          `${gun.code} 触发${built.gun.faultLabel}停充`,
        )
        return { ...built.gun, abnormalMinutes: 0 }
      }
      if (roll.value < randomFaultProb + randomOfflineProb) {
        const built = makeOfflineGun(gun, seed)
        seed = built.nextSeed
        recordEvent(
          gun.code,
          'charging',
          'offline',
          `${gun.code} 通信失联中断`,
        )
        return { ...built.gun, abnormalMinutes: 0 }
      }

      return {
        ...gun,
        socPct: nextSoc,
      }
    }

    if (gun.state === 'occupied') {
      const nextOccupied = (gun.idleOccupiedMinutes || 0) + 1
      const limit = gun.occupiedLimitMinutes ?? 12
      if (nextOccupied >= limit) {
        recordEvent(
          gun.code,
          'occupied',
          'idle',
          `${gun.code} 占位 ${nextOccupied} 分后驶离恢复空闲`,
        )
        return makeIdleGun(gun)
      }
      return {
        ...gun,
        idleOccupiedMinutes: nextOccupied,
      }
    }

    if (gun.state === 'idle') {
      if (roll.value < arrivalProb) {
        const built = makeChargingGun(gun, seed, { initialMode: 'arrival' })
        seed = built.nextSeed
        recordEvent(
          gun.code,
          'idle',
          'charging',
          `${gun.code} 新车入场开充（SOC ${Math.round(built.gun.socPct)}%）`,
        )
        return built.gun
      }
      if (roll.value > 1 - randomFaultProb * 0.5) {
        const built = makeFaultGun(gun, seed)
        seed = built.nextSeed
        recordEvent(
          gun.code,
          'idle',
          'fault',
          `${gun.code} 待机自检报故障`,
        )
        return { ...built.gun, abnormalMinutes: 0 }
      }
      if (roll.value > 1 - randomFaultProb * 0.5 - randomOfflineProb * 0.5) {
        const built = makeOfflineGun(gun, seed)
        seed = built.nextSeed
        recordEvent(
          gun.code,
          'idle',
          'offline',
          `${gun.code} 心跳超时失联`,
        )
        return { ...built.gun, abnormalMinutes: 0 }
      }
      return gun
    }

    if (gun.state === 'fault' || gun.state === 'offline') {
      const nextAbnormal = (gun.abnormalMinutes || 0) + 1
      const threshold = gun.recoverThresholdMinutes ?? 24
      if (nextAbnormal >= threshold) {
        const actionText = gun.state === 'fault' ? '故障修复恢复空闲' : '通信重连恢复空闲'
        recordEvent(
          gun.code,
          gun.state,
          'idle',
          `${gun.code} ${actionText}`,
        )
        return makeIdleGun(gun)
      }
      return {
        ...gun,
        abnormalMinutes: nextAbnormal,
      }
    }

    return gun
  })

  const balanced = rebalanceStationPower(nextGuns, state.siteCapacityLimitKw)
  return {
    ...state,
    simMinute: nextMinute,
    clockLabel,
    stepCount: state.stepCount + 1,
    prngSeed: seed,
    eventSeq,
    totalRequestedKw: balanced.totalRequestedKw,
    totalOutputKw: balanced.totalOutputKw,
    powerLimited: balanced.powerLimited,
    guns: balanced.guns,
    recentEvents,
  }
}

// 推进单站孪生状态机（stepMinutes 默认 1 分钟，最大单次限制 60 分钟防止误传死循环）
export function stepStationTwinState(state, { stepMinutes = 1 } = {}) {
  if (!state || !state.hasKnownGuns || !state.stationOpen) {
    return state
  }
  const steps = Math.max(1, Math.min(60, Math.floor(Number(stepMinutes) || 1)))
  let current = state
  for (let i = 0; i < steps; i += 1) {
    current = advanceOneMinute(current)
  }
  return current
}

// 单枪手动演练动作（用于学习观察故障注入、失联、复归或模拟开充对站级功率与 5 态守恒的影响）
export function applyGunManualAction(state, gunId, action) {
  if (!state || !state.hasKnownGuns || !Array.isArray(state.guns)) return state
  const targetIndex = state.guns.findIndex(gun => gun.id === gunId)
  if (targetIndex < 0) return state

  const targetGun = state.guns[targetIndex]
  let seed = state.prngSeed
  let updatedGun = targetGun
  let detail = ''

  if (action === 'set_fault') {
    const built = makeFaultGun(targetGun, seed)
    seed = built.nextSeed
    updatedGun = { ...built.gun, abnormalMinutes: 0 }
    detail = `${targetGun.code} 手动注入故障（${updatedGun.faultCode}）`
  } else if (action === 'set_offline') {
    const built = makeOfflineGun(targetGun, seed)
    seed = built.nextSeed
    updatedGun = { ...built.gun, abnormalMinutes: 0 }
    detail = `${targetGun.code} 手动模拟失联`
  } else if (action === 'recover_idle') {
    updatedGun = makeIdleGun(targetGun)
    detail = targetGun.state === 'occupied'
      ? `${targetGun.code} 手动清理占位恢复空闲`
      : `${targetGun.code} 手动复位恢复空闲`
  } else if (action === 'start_charging') {
    if (!state.stationOpen) return state
    const built = makeChargingGun(targetGun, seed, { initialMode: 'arrival' })
    seed = built.nextSeed
    updatedGun = built.gun
    detail = `${targetGun.code} 手动模拟插枪开充（SOC ${Math.round(updatedGun.socPct)}%）`
  } else {
    return state
  }

  const nextGuns = state.guns.map((gun, idx) => (idx === targetIndex ? updatedGun : gun))
  const balanced = rebalanceStationPower(nextGuns, state.siteCapacityLimitKw)
  const pushed = pushEvent(
    state.recentEvents,
    state.eventSeq || 0,
    state.clockLabel,
    targetGun.code,
    targetGun.state,
    updatedGun.state,
    detail,
  )

  return {
    ...state,
    prngSeed: seed,
    eventSeq: pushed.nextSeq,
    totalRequestedKw: balanced.totalRequestedKw,
    totalOutputKw: balanced.totalOutputKw,
    powerLimited: balanced.powerLimited,
    guns: balanced.guns,
    recentEvents: pushed.events,
  }
}

// 汇总单站 5 态分布、交直流枪数、总功率、容量利用与在充均 SOC（无在充车时 avgChargingSocPct 严格返回 null）
export function summarizeStationTwinState(state) {
  const counts = {
    charging: 0,
    idle: 0,
    occupied: 0,
    fault: 0,
    offline: 0,
  }

  const guns = Array.isArray(state?.guns) ? state.guns : []
  let dcTotal = 0
  let acTotal = 0
  let chargingSocSum = 0
  let chargingSocCount = 0
  let maxOccupiedMinutes = 0

  for (const gun of guns) {
    if (gun.kind === 'ac') acTotal += 1
    else dcTotal += 1

    if (Object.hasOwn(counts, gun.state)) {
      counts[gun.state] += 1
    }
    if (gun.state === 'charging' && typeof gun.socPct === 'number' && Number.isFinite(gun.socPct)) {
      chargingSocSum += gun.socPct
      chargingSocCount += 1
    }
    if (gun.state === 'occupied' && typeof gun.idleOccupiedMinutes === 'number') {
      maxOccupiedMinutes = Math.max(maxOccupiedMinutes, gun.idleOccupiedMinutes)
    }
  }

  const totalGuns = guns.length
  const operableGuns = counts.charging + counts.idle + counts.occupied
  const occupiedOrCharging = counts.charging + counts.occupied
  const occupancyPct = state?.stationOpen && operableGuns > 0
    ? Math.round((occupiedOrCharging / operableGuns) * 100)
    : null
  const avgChargingSocPct = chargingSocCount > 0
    ? round1(chargingSocSum / chargingSocCount)
    : null

  const siteCapacityLimitKw = toPositiveNumberOrNull(state?.siteCapacityLimitKw)
  const totalOutputKw = typeof state?.totalOutputKw === 'number' && Number.isFinite(state.totalOutputKw)
    ? state.totalOutputKw
    : 0
  const capacityUsagePct = siteCapacityLimitKw !== null
    ? clamp(Math.round((totalOutputKw / siteCapacityLimitKw) * 100), 0, 100)
    : null

  return {
    counts,
    totalGuns,
    dcTotal,
    acTotal,
    operableGuns,
    occupancyPct,
    avgChargingSocPct,
    maxOccupiedMinutes,
    totalOutputKw,
    totalRequestedKw: state?.totalRequestedKw ?? 0,
    siteCapacityLimitKw,
    capacityUsagePct,
    powerLimited: Boolean(state?.powerLimited),
  }
}
