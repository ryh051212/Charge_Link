import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  classifyServiceLoadLevel,
  normalizeHourIndex,
  SERVICE_LOAD_WARNING_PCT,
} from './serviceHourlyCurve.js'
import {
  buildDistrictRoadCapabilitySummary,
  ROAD_CONGESTION_STATUS,
} from './serviceRoadNetwork.js'

// 左上角「实时实况 / 情景实况」卡片纯数据模型（对齐参考图「枪位状态 + 车辆充电情况 + 阈值刻度负荷条 + 开闭条 + 入口电价」）：
// 1. 复用 serviceHourlyCurve.js 的 S02 分时负荷基准与 +1h 推演，不另起平行随机曲线；
// 2. 结合真实 S04 交直流枪数（dcGuns / acGuns）、单枪功率与当前负荷率，折算在充车辆/枪位占用格（快充 6 格、慢充 4 格）与空闲枪数；
// 3. 严格区分「暂停/闭站（不可用）」「负荷（%）」与「未知（null）」，并显式标注「待接实时流」。

const DC_VISUAL_SLOT_COUNT = 6
const AC_VISUAL_SLOT_COUNT = 4
// 单站排队估算常量：负荷率低于 65% 视为随到随充；快/慢充平均单车服务时长按 35 / 90 分钟加权
const QUEUE_LOAD_THRESHOLD_PCT = 65
export const DC_AVG_SERVICE_MINUTES = 35
export const AC_AVG_SERVICE_MINUTES = 90
const MAX_ESTIMATED_QUEUE_MINUTES = 45

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

// 依据站点实时/情景负荷率、交直流枪数与有效枪数估算单站排队时长（分钟）：
// - 严格区分闭站（closed）、未知枪数/负荷（unknown）与无需排队（0 分钟），绝不把缺失值静默填成 0；
// - 利用率高于 65% 后按快慢充加权服务时长与并行枪数 1/sqrt(c/4) 效应非线性爬升，显式标注为情景估算。
export function estimateStationQueueMetrics({
  isOpen = false,
  statusKey = 'available',
  accessPolicy = null,
  currentLoadPct = null,
  dcGuns = null,
  acGuns = null,
  effectiveGuns = null,
} = {}) {
  if (statusKey === 'unavailable') {
    return {
      estimatedMinutes: null,
      queueVehicles: 0,
      level: 'closed',
      label: accessPolicy || '暂停开放',
      displayValue: '暂不开放',
      detail: '当前站点未对外开放',
    }
  }

  if (!isOpen) {
    return {
      estimatedMinutes: null,
      queueVehicles: 0,
      level: 'closed',
      label: '非营业时段',
      displayValue: '当前闭站',
      detail: '当前时刻不在营业时段内',
    }
  }

  const safeDc = typeof dcGuns === 'number' && Number.isFinite(dcGuns) && dcGuns >= 0 ? dcGuns : null
  const safeAc = typeof acGuns === 'number' && Number.isFinite(acGuns) && acGuns >= 0 ? acGuns : null
  const hasKnownGuns = safeDc !== null || safeAc !== null
  const totalGuns = (safeDc ?? 0) + (safeAc ?? 0)

  if (typeof currentLoadPct !== 'number' || !Number.isFinite(currentLoadPct) || !hasKnownGuns || totalGuns <= 0) {
    return {
      estimatedMinutes: null,
      queueVehicles: null,
      level: 'unknown',
      label: '数据待补',
      displayValue: '未知',
      detail: '缺少枪数或负荷参数',
    }
  }

  const safeLoadPct = clampNumber(currentLoadPct, 0, 100)
  if (safeLoadPct < QUEUE_LOAD_THRESHOLD_PCT) {
    return {
      estimatedMinutes: 0,
      queueVehicles: 0,
      level: 'smooth',
      label: '随到随充',
      displayValue: '无需排队',
      detail: '枪位余量充足',
    }
  }

  const serviceChannels = typeof effectiveGuns === 'number' && Number.isFinite(effectiveGuns) && effectiveGuns > 0
    ? effectiveGuns
    : totalGuns
  const dcShare = (safeDc ?? 0) / totalGuns
  const acShare = (safeAc ?? 0) / totalGuns
  const avgServiceMin = dcShare * DC_AVG_SERVICE_MINUTES + acShare * AC_AVG_SERVICE_MINUTES

  const excessRatio = (safeLoadPct - QUEUE_LOAD_THRESHOLD_PCT) / (100 - QUEUE_LOAD_THRESHOLD_PCT)
  const rawMinutes = avgServiceMin * 0.45 * (excessRatio ** 1.65) / Math.sqrt(Math.max(1, serviceChannels / 4))
  const estimatedMinutes = Math.max(1, Math.min(MAX_ESTIMATED_QUEUE_MINUTES, Math.round(rawMinutes)))

  let queueVehicles = 0
  if (safeLoadPct >= SERVICE_LOAD_WARNING_PCT) {
    queueVehicles = Math.max(1, Math.round(((safeLoadPct - 80) / 20) * Math.max(2, serviceChannels * 0.35)))
  } else if (safeLoadPct >= 72) {
    queueVehicles = 1
  }

  let level = 'mild'
  let label = '轻微排队'
  if (estimatedMinutes > 12) {
    level = 'congested'
    label = '排队较长'
  } else if (estimatedMinutes > 5) {
    level = 'busy'
    label = '短时排队'
  }

  const detail = queueVehicles > 0
    ? `预估约 ${queueVehicles} 车排队`
    : '高峰临界，可能需短时等候'

  return {
    estimatedMinutes,
    queueVehicles,
    level,
    label,
    displayValue: `约 ${estimatedMinutes} 分钟`,
    detail,
  }
}

// 依据全区基线负荷与站点可用率估算单站当前负荷（%）：
// 可用率偏低时等效可用枪更少，单站压力系数略高（限定在 0.85~1.15 倍内保持合理边界）；
// 由「情景实况」与「监控告警」共用，确保单站读数与告警触发口径完全一致。
export function estimateStationLoadPct(baseLoadPct, availabilityRate = null) {
  if (typeof baseLoadPct !== 'number' || !Number.isFinite(baseLoadPct)) return null
  const availabilityFactor = typeof availabilityRate === 'number' && Number.isFinite(availabilityRate) && availabilityRate > 0
    ? clampNumber(0.92 / Math.max(availabilityRate, 0.5), 0.85, 1.15)
    : 1
  return Number(clampNumber(baseLoadPct * availabilityFactor, 0, 100).toFixed(1))
}

// 将 'HH:MM' 文本解析为当天 0..1440 分钟数；格式非法返回 null
function parseClockMinutes(clockText) {
  const match = String(clockText || '').trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour === 24 && minute === 0) return 1440
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return hour * 60 + minute
}

export function openingMinuteRange(openingHours) {
  const match = String(openingHours ?? '').match(/(\d{1,2}:\d{2})\s*[-–~至]\s*(\d{1,2}:\d{2})/)
  if (!match) return null
  const startMin = parseClockMinutes(match[1])
  const endMin = parseClockMinutes(match[2])
  if (startMin === null || endMin === null) return null
  return { startMin, endMin, label: `${match[1]}–${match[2]}` }
}

// 解析充电站 24 小时开闭时段（返回 24 项数组：true=营业，false=闭站，null=未知）
export function parseOpeningHoursMask({
  openingHours = null,
  dailyOpenHours = null,
  publicAccess = null,
} = {}) {
  const rawText = typeof openingHours === 'string' ? openingHours.trim() : ''

  if (publicAccess === false || rawText === '暂停开放' || dailyOpenHours === 0) {
    return {
      known: true,
      isClosedAllDay: true,
      isWindowInferred: false,
      displayLabel: rawText || '暂停开放',
      hours: Array(24).fill(false),
    }
  }

  // 匹配 '00:00-24:00' 或 '08:30–18:30'
  const range = openingMinuteRange(rawText)
  if (range) {
    const { startMin, endMin } = range
    const hours = Array.from({ length: 24 }, (_, hour) => {
      const slotStart = hour * 60
      const slotEnd = (hour + 1) * 60
      if (startMin === endMin) return true
      if (endMin > startMin) return slotStart < endMin && slotEnd > startMin
      return slotStart < endMin || slotEnd > startMin
    })
    return {
      known: true,
      isClosedAllDay: hours.every(open => !open),
      isWindowInferred: false,
      displayLabel: range.label,
      hours,
    }
  }

  // 匹配 '约 24h/日' 或日开放时长 24h
  if (rawText.includes('24h') || dailyOpenHours === 24) {
    return {
      known: true,
      isClosedAllDay: false,
      isWindowInferred: false,
      displayLabel: rawText || '00:00–24:00',
      hours: Array(24).fill(true),
    }
  }

  // 匹配 '约 12h/日' 等按日开放小时数（缺少起止时刻，按白天 08:00 起算并标记推断窗口）
  const approxHoursMatch = rawText.match(/(\d{1,2})\s*h/i)
  const effectiveDailyHours = Number.isFinite(dailyOpenHours) && dailyOpenHours > 0
    ? Math.round(dailyOpenHours)
    : (approxHoursMatch ? Number(approxHoursMatch[1]) : null)

  if (effectiveDailyHours && effectiveDailyHours > 0 && effectiveDailyHours < 24) {
    const startHour = 8
    const endHour = Math.min(24, startHour + effectiveDailyHours)
    const hours = Array.from({ length: 24 }, (_, hour) => hour >= startHour && hour < endHour)
    return {
      known: true,
      isClosedAllDay: false,
      isWindowInferred: true,
      displayLabel: rawText || `约 ${effectiveDailyHours}h/日`,
      hours,
    }
  }

  if (publicAccess === true) {
    return {
      known: true,
      isClosedAllDay: false,
      isWindowInferred: true,
      displayLabel: '00:00–24:00',
      hours: Array(24).fill(true),
    }
  }

  return {
    known: false,
    isClosedAllDay: false,
    isWindowInferred: false,
    displayLabel: '未知',
    hours: Array(24).fill(null),
  }
}

// 简化站点显示标题（去掉过长括号前后缀仍保留辨识度，供紧凑左卡标题使用）
export function formatStationShortTitle(name) {
  const safe = String(name || '').trim()
  if (!safe) return '未命名充电站'
  const parenMatch = safe.match(/\(([^()]{2,20})\)$/)
  if (parenMatch) return parenMatch[1]
  return safe.length > 14 ? `${safe.slice(0, 14)}…` : safe
}

// 生成右上角复合状态徽标（对齐参考图「在服 · 高负荷 / 在服 · 平稳 / 闭站 · 暂停开放」）
function resolveLiveStatusBadge({ station, currentOpen, currentLoadPct }) {
  if (station && (station.statusKey === 'unavailable' || station.publicAccess === false)) {
    return {
      label: `闭站 · ${station.accessPolicy || '暂停开放'}`,
      tone: 'closed',
    }
  }
  if (currentOpen === false) {
    return {
      label: '闭站 · 非营业',
      tone: 'closed',
    }
  }
  if (currentLoadPct == null) {
    return {
      label: station?.statusLabel || '待核查',
      tone: 'caution',
    }
  }
  const level = classifyServiceLoadLevel(currentLoadPct)
  if (level.level === 'exceed') {
    return { label: '在服 · 超预警', tone: 'exceed' }
  }
  if (level.level === 'caution') {
    return { label: '在服 · 高负荷', tone: 'caution' }
  }
  return { label: '在服 · 平稳', tone: 'normal' }
}

// 生成负荷卡片内部的紧凑状态胶囊（超预警 / 高负荷 / 平稳 / 闭站）
function resolveLoadPill(loadPct) {
  if (loadPct == null) {
    return { label: '闭站', tone: 'closed' }
  }
  const level = classifyServiceLoadLevel(loadPct)
  if (level.level === 'exceed') {
    return { label: '超预警', tone: 'exceed' }
  }
  if (level.level === 'caution') {
    return { label: '高负荷', tone: 'caution' }
  }
  return { label: '平稳', tone: 'normal' }
}

// 构造快充 DC（6 槽）或慢充 AC（4 槽）的枪位图标格与在充数量：
// - 有真实枪数且当前营业时，按负荷率点亮对应比例的充电槽位（state: 'charging' | 'idle'）；
// - 0 枪或未知时置为虚线空槽（state: 'empty'）。
function buildVisualGunRow({
  gunCount,
  ratedKw,
  fallbackPowerText = '',
  slotCapacity,
  currentLoadPct,
  isOpen,
}) {
  const safeGuns = typeof gunCount === 'number' && Number.isFinite(gunCount) && gunCount >= 0
    ? Math.round(gunCount)
    : null
  const activeLoad = isOpen && typeof currentLoadPct === 'number' && Number.isFinite(currentLoadPct)
    ? clampNumber(currentLoadPct, 0, 100)
    : null

  if (!safeGuns || safeGuns <= 0) {
    return {
      gunCount: safeGuns ?? 0,
      chargingGuns: 0,
      idleGuns: 0,
      specLabel: safeGuns === 0 ? '0枪·无配置' : '未知枪数',
      slots: Array.from({ length: slotCapacity }, (_, idx) => ({
        index: idx,
        state: 'empty',
      })),
    }
  }

  const chargingGuns = activeLoad != null
    ? Math.min(safeGuns, Math.max(0, Math.round((activeLoad / 100) * safeGuns)))
    : 0
  const idleGuns = Math.max(0, safeGuns - chargingGuns)

  const activeSlots = activeLoad != null
    ? Math.min(
        slotCapacity,
        Math.max(activeLoad > 0 && chargingGuns > 0 ? 1 : 0, Math.round((activeLoad / 100) * slotCapacity)),
      )
    : 0

  const slots = Array.from({ length: slotCapacity }, (_, idx) => ({
    index: idx,
    state: activeLoad == null ? 'closed' : (idx < activeSlots ? 'charging' : 'idle'),
  }))

  let powerText = fallbackPowerText
  if (typeof ratedKw === 'number' && Number.isFinite(ratedKw) && ratedKw > 0) {
    powerText = `${Math.round(ratedKw)}kW`
  }

  return {
    gunCount: safeGuns,
    chargingGuns,
    idleGuns,
    specLabel: powerText ? `${safeGuns}枪·${powerText}` : `${safeGuns}枪`,
    slots,
  }
}

// 汇总全区在服站点的快/慢充枪数与当前时段平均电价（当未传站点列表时回退到 S04 基准统计值 1091 快 / 462 慢）
function summarizeDistrictInServiceGuns(stations, activeHour) {
  const list = Array.isArray(stations) ? stations : []
  if (list.length === 0) {
    return {
      inServiceStations: 168,
      dcGuns: 1091,
      acGuns: 462,
      avgPrice: 1.04,
    }
  }

  let inServiceStations = 0
  let dcGuns = 0
  let acGuns = 0
  let priceSum = 0
  let priceCount = 0

  for (const st of list) {
    if (!st || st.insideBoundary === false || st.publicAccess !== true || st.statusKey !== 'available') {
      continue
    }
    const mask = parseOpeningHoursMask({
      openingHours: st.openingHours,
      dailyOpenHours: st.dailyOpenHours ?? null,
      publicAccess: st.publicAccess,
    })
    if (mask.known && mask.hours[activeHour] === false) continue

    inServiceStations += 1
    if (typeof st.dcGuns === 'number' && Number.isFinite(st.dcGuns)) dcGuns += st.dcGuns
    if (typeof st.acGuns === 'number' && Number.isFinite(st.acGuns)) acGuns += st.acGuns
    if (typeof st.currentPeriodPrice === 'number' && Number.isFinite(st.currentPeriodPrice)) {
      priceSum += st.currentPeriodPrice
      priceCount += 1
    }
  }

  return {
    inServiceStations,
    dcGuns,
    acGuns,
    avgPrice: priceCount > 0 ? Number((priceSum / priceCount).toFixed(2)) : null,
  }
}

// 构造左上角「实时实况 / 情景实况」卡片完整快照（含快慢充枪位状态、在充车辆估算、85% 警戒线负荷条、开闭条与入口电价）
export function buildServiceLiveStatusSnapshot({
  dayType = 'weekday',
  activeHour = 9,
  selectedStation = null,
  stations = [],
  liveMode = false,
  liveMinute = null,
  liveTrafficFactor = 1,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const baseSeries = buildServiceHourlySeries(dayType)
  const rawForecast = buildNextHourForecast(baseSeries.hours, safeHour)
  const hasLiveMinute = Boolean(liveMode) && typeof liveMinute === 'number' && Number.isFinite(liveMinute)
  const clampedMinute = hasLiveMinute ? Math.max(0, Math.min(59, Math.floor(liveMinute))) : null
  const trafficLoadScale = Number.isFinite(liveTrafficFactor) && Math.abs(liveTrafficFactor - 1) >= 0.005
    ? Math.max(0.88, Math.min(1.22, 1 + (liveTrafficFactor - 1) * 0.45))
    : 1

  let baseForecast = rawForecast
  if (rawForecast && (hasLiveMinute || trafficLoadScale !== 1)) {
    const frac = hasLiveMinute ? clampedMinute / 60 : 0
    const interpLoad = rawForecast.currentLoadPct != null && rawForecast.nextLoadPct != null
      ? rawForecast.currentLoadPct + (rawForecast.nextLoadPct - rawForecast.currentLoadPct) * frac
      : rawForecast.currentLoadPct
    const adjustedLoad = interpLoad != null
      ? Number(Math.min(100, Math.max(0, interpLoad * trafficLoadScale)).toFixed(1))
      : null
    const interpVehicles = rawForecast.currentVehicles != null && rawForecast.nextVehicles != null
      ? rawForecast.currentVehicles + (rawForecast.nextVehicles - rawForecast.currentVehicles) * frac
      : rawForecast.currentVehicles
    const adjustedVehicles = interpVehicles != null
      ? Number(Math.max(0, interpVehicles * trafficLoadScale).toFixed(1))
      : null
    baseForecast = {
      ...rawForecast,
      currentLabel: hasLiveMinute
        ? `${String(safeHour).padStart(2, '0')}:${String(clampedMinute).padStart(2, '0')}`
        : rawForecast.currentLabel,
      currentLoadPct: adjustedLoad,
      currentVehicles: adjustedVehicles,
    }
  }

  // 未选中站点时：展示魏都区全区在服站点汇总实况
  if (!selectedStation) {
    const openingMask = parseOpeningHoursMask({ publicAccess: true })
    const currentLoadPct = baseForecast?.currentLoadPct ?? null
    const nextLoadPct = baseForecast?.nextLoadPct ?? null
    const badge = resolveLiveStatusBadge({
      station: null,
      currentOpen: true,
      currentLoadPct,
    })

    const districtGuns = summarizeDistrictInServiceGuns(stations, safeHour)
    const dcRow = buildVisualGunRow({
      gunCount: districtGuns.dcGuns,
      ratedKw: 120,
      slotCapacity: DC_VISUAL_SLOT_COUNT,
      currentLoadPct,
      isOpen: true,
    })
    const acRow = buildVisualGunRow({
      gunCount: districtGuns.acGuns,
      ratedKw: 7,
      slotCapacity: AC_VISUAL_SLOT_COUNT,
      currentLoadPct,
      isOpen: true,
    })

    const totalGuns = dcRow.gunCount + acRow.gunCount
    const chargingGuns = dcRow.chargingGuns + acRow.chargingGuns
    const idleGuns = Math.max(0, totalGuns - chargingGuns)
    // 物理上 1 把在充枪对应 1 辆瞬时在充车，S02 分时启动车次单独字段记录，避免出现「258 车占 1287 枪」矛盾
    const currentChargingVehicles = chargingGuns
    const nextChargingVehicles = nextLoadPct != null && totalGuns > 0
      ? Math.min(totalGuns, Math.max(0, Math.round((nextLoadPct / 100) * totalGuns)))
      : chargingGuns
    const hourlyStartVehicles = Math.round(baseForecast?.currentVehicles ?? 0)
    const nextHourlyStartVehicles = Math.round(baseForecast?.nextVehicles ?? 0)

    return {
      scope: 'district',
      title: '魏都全区 · 情景实况',
      subtitle: '点击地图任意站点可切至单站枪位与负荷实况',
      badge,
      activeHour: safeHour,
      warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
      currentLabel: baseForecast?.currentLabel || '09:00',
      nextLabel: baseForecast?.nextLabel || '10:00',
      currentLoadPct,
      nextLoadPct,
      currentLoadPill: resolveLoadPill(currentLoadPct),
      nextLoadPill: { label: '大数据', tone: 'forecast' },
      dcRow,
      acRow,
      chargingSummary: {
        totalGuns,
        chargingGuns,
        idleGuns,
        currentChargingVehicles,
        nextChargingVehicles,
        hourlyStartVehicles,
        nextHourlyStartVehicles,
        headlineText: hourlyStartVehicles > 0
          ? `约 ${currentChargingVehicles} 车在充 · 占 ${chargingGuns}/${totalGuns} 枪 · 本时启动 ${hourlyStartVehicles} 车次`
          : `约 ${currentChargingVehicles} 车在充 · 占 ${chargingGuns}/${totalGuns} 枪`,
        streamTag: liveMode ? '实时时钟驱动' : '待接实时流',
      },
      openingHoursLabel: openingMask.displayLabel,
      openingMask,
      entryText: `全区在服 ${districtGuns.inServiceStations} 站 · 均价 ${districtGuns.avgPrice != null ? `${districtGuns.avgPrice.toFixed(2)} 元/度` : '未知'}`,
      note: '按 S02 分时需求与 S04 枪位估算，非实时桩端遥测。',
    }
  }

  // 已选中具体站点：基于该站真实 S04 交直流枪数、额定功率、营业时段与分时电价生成单站实况
  const openingMask = parseOpeningHoursMask({
    openingHours: selectedStation.openingHours,
    dailyOpenHours: selectedStation.dailyOpenHours ?? null,
    publicAccess: selectedStation.publicAccess,
  })
  const currentOpen = openingMask.known ? openingMask.hours[safeHour] : true
  const nextHourIndex = safeHour === 23 ? 0 : safeHour + 1
  const nextOpen = openingMask.known ? openingMask.hours[nextHourIndex] : true

  const isUnavailable = selectedStation.statusKey === 'unavailable' || selectedStation.publicAccess === false
  const isCurrentlyOpen = !isUnavailable && currentOpen !== false
  const isNextOpen = !isUnavailable && nextOpen !== false

  const currentLoadPct = isCurrentlyOpen && baseForecast
    ? estimateStationLoadPct(baseForecast.currentLoadPct, selectedStation.availabilityRate)
    : null
  const nextLoadPct = isNextOpen && baseForecast
    ? estimateStationLoadPct(baseForecast.nextLoadPct, selectedStation.availabilityRate)
    : null

  const badge = resolveLiveStatusBadge({
    station: selectedStation,
    currentOpen,
    currentLoadPct,
  })

  const dcRatedKw = selectedStation.dcGunRatedKw
    || (selectedStation.dcGuns > 0 ? selectedStation.maxGunPowerKw : null)
  const acRatedKw = selectedStation.acGunRatedKw
    || (selectedStation.acGuns > 0 && !selectedStation.dcGuns ? selectedStation.maxGunPowerKw : (selectedStation.acGuns > 0 ? 7 : null))

  const dcRow = buildVisualGunRow({
    gunCount: selectedStation.dcGuns,
    ratedKw: dcRatedKw,
    slotCapacity: DC_VISUAL_SLOT_COUNT,
    currentLoadPct,
    isOpen: isCurrentlyOpen,
  })
  const acRow = buildVisualGunRow({
    gunCount: selectedStation.acGuns,
    ratedKw: acRatedKw,
    slotCapacity: AC_VISUAL_SLOT_COUNT,
    currentLoadPct,
    isOpen: isCurrentlyOpen,
  })

  const totalGuns = dcRow.gunCount + acRow.gunCount
  const chargingGuns = dcRow.chargingGuns + acRow.chargingGuns
  const idleGuns = Math.max(0, totalGuns - chargingGuns)
  const nextChargingGuns = nextLoadPct != null && totalGuns > 0
    ? Math.min(totalGuns, Math.max(0, Math.round((nextLoadPct / 100) * totalGuns)))
    : 0

  const addressLabel = selectedStation.address || '未登记道路入口'
  const priceLabel = selectedStation.currentPeriodPrice != null
    ? `${selectedStation.currentPeriodPrice.toFixed(2)} 元/度`
    : '电价未知'
  const queue = estimateStationQueueMetrics({
    isOpen: isCurrentlyOpen,
    statusKey: selectedStation.statusKey,
    accessPolicy: selectedStation.accessPolicy,
    currentLoadPct,
    dcGuns: selectedStation.dcGuns,
    acGuns: selectedStation.acGuns,
    effectiveGuns: selectedStation.effectiveGuns,
  })

  return {
    scope: 'station',
    stationId: selectedStation.id,
    title: `${formatStationShortTitle(selectedStation.name)} · 实时实况`,
    subtitle: selectedStation.name,
    badge,
    queue,
    activeHour: safeHour,
    warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
    currentLabel: baseForecast?.currentLabel || '09:00',
    nextLabel: baseForecast?.nextLabel || '10:00',
    currentLoadPct,
    nextLoadPct,
    currentLoadPill: resolveLoadPill(currentLoadPct),
    nextLoadPill: { label: '大数据', tone: 'forecast' },
    dcRow,
    acRow,
    chargingSummary: {
      totalGuns,
      chargingGuns,
      idleGuns,
      currentChargingVehicles: chargingGuns,
      nextChargingVehicles: nextChargingGuns,
      headlineText: isCurrentlyOpen
        ? `约 ${chargingGuns} 车在充 · 空闲 ${idleGuns} 枪`
        : '当前闭站 · 0 车在充',
      streamTag: '待接实时流',
    },
    openingHoursLabel: openingMask.displayLabel,
    openingMask,
    entryText: `${addressLabel} · ${priceLabel}`,
    note: isUnavailable
      ? `该站点当前标记为「${selectedStation.statusReason}」，不计入有效供给。`
      : '基于 S02 全区曲线与 S04 站点可用率/营业时段估算，非实时遥测。',
  }
}

function classifyRoadTtiStatus(tti) {
  if (typeof tti !== 'number' || !Number.isFinite(tti)) {
    return { key: 'unknown', label: '未知', color: '#cbd5e1' }
  }
  if (tti > 3.9) return ROAD_CONGESTION_STATUS.severe
  if (tti > 1.9) return ROAD_CONGESTION_STATUS.congested
  if (tti > 1.4) return ROAD_CONGESTION_STATUS.slow
  return ROAD_CONGESTION_STATUS.smooth
}

function computeDistrictAveragePriceByPeriod(stations) {
  const periods = ['early_morning', 'morning', 'afternoon', 'night']
  const result = {}
  const list = Array.isArray(stations) ? stations : []
  for (const period of periods) {
    let sum = 0
    let count = 0
    for (const st of list) {
      if (st?.statusKey === 'unavailable') continue
      const price = st?.totalPriceByPeriod?.[period]
      if (typeof price === 'number' && Number.isFinite(price) && price >= 0) {
        sum += price
        count += 1
      }
    }
    result[period] = count > 0 ? Number((sum / count).toFixed(2)) : null
  }
  return result
}

function computeDistrictAverageGunProfile(stations) {
  const list = Array.isArray(stations) ? stations : []
  let dcSum = 0
  let acSum = 0
  let effSum = 0
  let count = 0
  for (const st of list) {
    if (st?.statusKey !== 'available') continue
    const dc = typeof st.dcGuns === 'number' && Number.isFinite(st.dcGuns) ? st.dcGuns : 0
    const ac = typeof st.acGuns === 'number' && Number.isFinite(st.acGuns) ? st.acGuns : 0
    if (dc + ac <= 0) continue
    dcSum += dc
    acSum += ac
    effSum += typeof st.effectiveGuns === 'number' && Number.isFinite(st.effectiveGuns) && st.effectiveGuns > 0
      ? st.effectiveGuns
      : (dc + ac)
    count += 1
  }
  if (count === 0) {
    return { dcGuns: 6, acGuns: 3, effectiveGuns: 8 }
  }
  return {
    dcGuns: Math.max(1, Math.round(dcSum / count)),
    acGuns: Math.max(0, Math.round(acSum / count)),
    effectiveGuns: Math.max(1, Number((effSum / count).toFixed(1))),
  }
}

function formatHourRangeLabel(startHour, endHour) {
  const startStr = `${String(startHour).padStart(2, '0')}:00`
  const endDisplay = (endHour + 1) % 24
  const endStr = `${String(endDisplay).padStart(2, '0')}:00`
  return `${startStr}–${endStr}`
}

// 构造 24 小时服务监控多维决策分析数据（支撑「单站/全区」对比、负荷/排队/电价三态切换、错峰窗口与路网 TTI 色带）：
// - 全部复用 S02 分时负荷、S04 站点枪位/电价/开闭时段与 S06 路网 TTI 真实数据，不编造独立曲线；
// - 单站非营业/暂停时段保持 loadPct = null 与 queueMinutes = null，严格区分闭站与 0 值。
export function buildService24hAnalytics({
  dayType = 'weekday',
  scope = 'district',
  selectedStation = null,
  stations = [],
  stationRoadAnnotations = null,
} = {}) {
  const safeDayType = dayType === 'weekend' ? 'weekend' : 'weekday'
  const compareDayType = safeDayType === 'weekday' ? 'weekend' : 'weekday'
  const districtSeries = buildServiceHourlySeries(safeDayType)
  const compareSeries = buildServiceHourlySeries(compareDayType)
  const effectiveScope = scope === 'station' && selectedStation ? 'station' : 'district'

  const districtPrices = computeDistrictAveragePriceByPeriod(stations)
  const districtGunProfile = computeDistrictAverageGunProfile(stations)

  // 预计算四个时段的 S06 路网 TTI 状态，避免 24 小时循环内重复汇总
  const roadByPeriod = {}
  for (const periodId of ['early_morning', 'morning', 'afternoon', 'night']) {
    const summary = buildDistrictRoadCapabilitySummary(stationRoadAnnotations, safeDayType, periodId)
    const tti = summary.loaded ? summary.avgTti : null
    const status = classifyRoadTtiStatus(tti)
    roadByPeriod[periodId] = {
      tti,
      speedKmh: summary.loaded ? summary.avgSpeedKmh : null,
      statusKey: status.key,
      statusLabel: status.label,
      color: status.color,
    }
  }

  const openingMask = effectiveScope === 'station'
    ? parseOpeningHoursMask({
      openingHours: selectedStation.openingHours,
      dailyOpenHours: selectedStation.dailyOpenHours,
      publicAccess: selectedStation.publicAccess,
    })
    : null
  const isStationUnavailable = effectiveScope === 'station' && selectedStation.statusKey === 'unavailable'

  const hours = districtSeries.hours.map((baseItem, idx) => {
    const compareItem = compareSeries.hours[idx] || baseItem
    const roadInfo = roadByPeriod[baseItem.periodId] || { tti: null, speedKmh: null, statusKey: 'unknown', statusLabel: '未知', color: '#cbd5e1' }

    let isOpen = true
    let loadPct = baseItem.loadPct
    let loadLevel = baseItem.loadLevel
    let queueMinutes = null
    let queueLevel = 'unknown'
    let priceYuan = districtPrices[baseItem.periodId] ?? null

    if (effectiveScope === 'station') {
      const hourOpenState = openingMask.hours[idx]
      isOpen = !isStationUnavailable && hourOpenState !== false
      if (!isOpen) {
        loadPct = null
        loadLevel = 'closed'
        queueMinutes = null
        queueLevel = 'closed'
      } else {
        loadPct = estimateStationLoadPct(baseItem.loadPct, selectedStation.availabilityRate)
        loadLevel = loadPct != null ? classifyServiceLoadLevel(loadPct).level : 'normal'
        const q = estimateStationQueueMetrics({
          isOpen: true,
          statusKey: selectedStation.statusKey,
          accessPolicy: selectedStation.accessPolicy,
          currentLoadPct: loadPct,
          dcGuns: selectedStation.dcGuns,
          acGuns: selectedStation.acGuns,
          effectiveGuns: selectedStation.effectiveGuns,
        })
        queueMinutes = q.estimatedMinutes
        queueLevel = q.level
      }
      const stationPrice = selectedStation.totalPriceByPeriod?.[baseItem.periodId]
      priceYuan = typeof stationPrice === 'number' && Number.isFinite(stationPrice)
        ? Number(stationPrice.toFixed(2))
        : null
    } else {
      const q = estimateStationQueueMetrics({
        isOpen: true,
        statusKey: 'available',
        currentLoadPct: baseItem.loadPct,
        dcGuns: districtGunProfile.dcGuns,
        acGuns: districtGunProfile.acGuns,
        effectiveGuns: districtGunProfile.effectiveGuns,
      })
      queueMinutes = q.estimatedMinutes
      queueLevel = q.level
    }

    return {
      hour: baseItem.hour,
      label: baseItem.label,
      periodId: baseItem.periodId,
      periodLabel: baseItem.periodLabel,
      totalHundreds: baseItem.totalHundreds,
      totalVehicles: baseItem.totalVehicles,
      isOpen,
      loadPct,
      loadLevel,
      districtLoadPct: baseItem.loadPct,
      compareLoadPct: compareItem.loadPct,
      queueMinutes,
      queueLevel,
      priceYuan,
      tti: roadInfo.tti,
      roadSpeedKmh: roadInfo.speedKmh,
      roadStatusKey: roadInfo.statusKey,
      roadStatusLabel: roadInfo.statusLabel,
      roadColor: roadInfo.color,
    }
  })

  // 识别「最佳错峰充电窗口」：优先在营业且负荷 < 60% 的连续时段内选电价最低（电价相同时选平均负荷最低）的窗口
  const offPeakSegments = []
  let segStart = -1
  for (let i = 0; i <= 24; i += 1) {
    const item = hours[i]
    const qualifies = Boolean(item && item.isOpen && item.loadPct != null && item.loadPct < 60)
    if (qualifies && segStart === -1) {
      segStart = i
    } else if (!qualifies && segStart !== -1) {
      offPeakSegments.push([segStart, i - 1])
      segStart = -1
    }
  }

  let recommendedWindow = null
  if (offPeakSegments.length > 0) {
    const scored = offPeakSegments.map(([start, end]) => {
      const slice = hours.slice(start, end + 1)
      const avgLoad = slice.reduce((acc, h) => acc + h.loadPct, 0) / slice.length
      const priced = slice.filter(h => h.priceYuan != null)
      const minPrice = priced.length > 0 ? Math.min(...priced.map(h => h.priceYuan)) : null
      const bestHourItem = slice.reduce((best, h) => {
        if (!best) return h
        const bPrice = best.priceYuan ?? 99
        const hPrice = h.priceYuan ?? 99
        if (hPrice !== bPrice) return hPrice < bPrice ? h : best
        return h.loadPct < best.loadPct ? h : best
      }, null)
      return {
        startHour: start,
        endHour: end,
        label: formatHourRangeLabel(start, end),
        jumpHour: bestHourItem ? bestHourItem.hour : start,
        avgLoadPct: Number(avgLoad.toFixed(1)),
        minPriceYuan: minPrice,
        length: slice.length,
      }
    })
    scored.sort((a, b) => {
      const ap = a.minPriceYuan ?? 99
      const bp = b.minPriceYuan ?? 99
      if (ap !== bp) return ap - bp
      return a.avgLoadPct - b.avgLoadPct
    })
    recommendedWindow = scored[0]
  }

  // 识别「高峰预警时段」：优先取负荷 ≥ 85% 的连续段；若无超阈值段，则取负荷最高的单小时峰段
  const openHours = hours.filter(h => h.isOpen && h.loadPct != null)
  let peakWarningWindow = null
  const exceedSegments = []
  let exStart = -1
  for (let i = 0; i <= 24; i += 1) {
    const item = hours[i]
    const isExceed = Boolean(item && item.isOpen && item.loadPct != null && item.loadPct >= SERVICE_LOAD_WARNING_PCT)
    if (isExceed && exStart === -1) {
      exStart = i
    } else if (!isExceed && exStart !== -1) {
      exceedSegments.push([exStart, i - 1])
      exStart = -1
    }
  }

  if (exceedSegments.length > 0) {
    const best = exceedSegments
      .map(([start, end]) => {
        const slice = hours.slice(start, end + 1)
        const peak = slice.reduce((a, b) => (b.loadPct > a.loadPct ? b : a), slice[0])
        return {
          startHour: start,
          endHour: end,
          label: formatHourRangeLabel(start, end),
          jumpHour: peak.hour,
          maxLoadPct: peak.loadPct,
          maxQueueMin: Math.max(0, ...slice.map(h => h.queueMinutes ?? 0)),
          isExceed: true,
        }
      })
      .sort((a, b) => b.maxLoadPct - a.maxLoadPct)[0]
    peakWarningWindow = best
  } else if (openHours.length > 0) {
    const peak = openHours.reduce((a, b) => (b.loadPct > a.loadPct ? b : a), openHours[0])
    peakWarningWindow = {
      startHour: peak.hour,
      endHour: peak.hour,
      label: formatHourRangeLabel(peak.hour, peak.hour),
      jumpHour: peak.hour,
      maxLoadPct: peak.loadPct,
      maxQueueMin: peak.queueMinutes ?? 0,
      isExceed: false,
    }
  }

  const validQueues = hours.map(h => h.queueMinutes).filter(v => typeof v === 'number' && Number.isFinite(v))
  const validPrices = hours.map(h => h.priceYuan).filter(v => typeof v === 'number' && Number.isFinite(v))
  const rawMaxQueue = validQueues.length > 0 ? Math.max(...validQueues) : 15
  const rawMaxPrice = validPrices.length > 0 ? Math.max(...validPrices) : 2.0

  return {
    effectiveScope,
    dayType: safeDayType,
    dayTypeLabel: districtSeries.dayTypeLabel,
    compareDayType,
    compareDayTypeLabel: compareSeries.dayTypeLabel,
    warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
    stationName: effectiveScope === 'station' ? selectedStation.name : null,
    hours,
    recommendedWindow,
    peakWarningWindow,
    hasPriceData: validPrices.length > 0,
    hasRoadTti: hours.some(h => h.tti != null),
    maxQueueMinutes: Math.max(15, Math.ceil(rawMaxQueue / 5) * 5),
    maxPriceYuan: Number(Math.max(2.0, Math.ceil(rawMaxPrice * 2) / 2).toFixed(1)),
  }
}
