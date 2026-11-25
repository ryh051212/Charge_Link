import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  classifyServiceLoadLevel,
  normalizeHourIndex,
  SERVICE_LOAD_WARNING_PCT,
} from './serviceHourlyCurve.js'

// 左上角「实时实况 / 情景实况」卡片纯数据模型（对齐参考图「枪位状态 + 车辆充电情况 + 阈值刻度负荷条 + 开闭条 + 入口电价」）：
// 1. 复用 serviceHourlyCurve.js 的 S02 分时负荷基准与 +1h 推演，不另起平行随机曲线；
// 2. 结合真实 S04 交直流枪数（dcGuns / acGuns）、单枪功率与当前负荷率，折算在充车辆/枪位占用格（快充 6 格、慢充 4 格）与空闲枪数；
// 3. 严格区分「暂停/闭站（不可用）」「负荷（%）」与「未知（null）」，并显式标注「待接实时流」。

const DC_VISUAL_SLOT_COUNT = 6
const AC_VISUAL_SLOT_COUNT = 4

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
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
      displayLabel: rawText || '暂停开放',
      hours: Array(24).fill(false),
    }
  }

  // 匹配 '00:00-24:00' 或 '08:30–18:30'
  const rangeMatch = rawText.match(/(\d{1,2}:\d{2})\s*[-–~至]\s*(\d{1,2}:\d{2})/)
  if (rangeMatch) {
    const startMin = parseClockMinutes(rangeMatch[1])
    const endMin = parseClockMinutes(rangeMatch[2])
    if (startMin !== null && endMin !== null) {
      const hours = Array.from({ length: 24 }, (_, hour) => {
        const slotStart = hour * 60
        const slotEnd = (hour + 1) * 60
        if (startMin === endMin) return true
        if (endMin > startMin) {
          return slotStart < endMin && slotEnd > startMin
        }
        // 跨午夜时段（如 22:00-06:00）
        return slotStart < endMin || slotEnd > startMin
      })
      return {
        known: true,
        isClosedAllDay: hours.every(open => !open),
        displayLabel: `${rangeMatch[1]}–${rangeMatch[2]}`,
        hours,
      }
    }
  }

  // 匹配 '约 24h/日' 或日开放时长 24h
  if (rawText.includes('24h') || dailyOpenHours === 24) {
    return {
      known: true,
      isClosedAllDay: false,
      displayLabel: rawText || '00:00–24:00',
      hours: Array(24).fill(true),
    }
  }

  // 匹配 '约 12h/日' 等按日开放小时数（按白天 08:00 起算的估算窗口）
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
      displayLabel: rawText || `约 ${effectiveDailyHours}h/日`,
      hours,
    }
  }

  if (publicAccess === true) {
    return {
      known: true,
      isClosedAllDay: false,
      displayLabel: '00:00–24:00',
      hours: Array(24).fill(true),
    }
  }

  return {
    known: false,
    isClosedAllDay: false,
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
  if (station && station.statusKey === 'unavailable') {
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
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const baseSeries = buildServiceHourlySeries(dayType)
  const baseForecast = buildNextHourForecast(baseSeries.hours, safeHour)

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
    const currentChargingVehicles = Math.round(baseForecast?.currentVehicles ?? chargingGuns)
    const nextChargingVehicles = Math.round(baseForecast?.nextVehicles ?? chargingGuns)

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
        headlineText: `约 ${currentChargingVehicles} 车在充 · 占 ${chargingGuns}/${totalGuns} 枪`,
        streamTag: '待接实时流',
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

  const isUnavailable = selectedStation.statusKey === 'unavailable'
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

  return {
    scope: 'station',
    stationId: selectedStation.id,
    title: `${formatStationShortTitle(selectedStation.name)} · 实时实况`,
    subtitle: selectedStation.name,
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
