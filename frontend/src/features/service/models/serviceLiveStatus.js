import {
  buildNextHourForecast,
  buildServiceHourlySeries,
  classifyServiceLoadLevel,
  normalizeHourIndex,
} from './serviceHourlyCurve.js'

// 左上角「情景实况」卡片纯数据模型：
// 1. 复用 serviceHourlyCurve.js 的 S02 分时负荷基准与 +1h 推演，不另起平行随机曲线；
// 2. 选中具体站点时，按站点真实 S04 字段（开放状态、营业时间掩码、availabilityRate）生成可追溯的单站情景实况；
// 3. 严格区分「暂停/闭站（不可用）」「负荷（%）」与「未知（null）」。

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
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

  // 未提供具体营业时间但已明确公开可用（例如全区基线汇总）
  if (publicAccess === true) {
    return {
      known: true,
      isClosedAllDay: false,
      displayLabel: '00:00–24:00（全天汇总）',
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

// 简化站点显示标题（去掉过长括号前后缀前缀仍保留辨识度，供紧凑左卡标题使用）
export function formatStationShortTitle(name) {
  const safe = String(name || '').trim()
  if (!safe) return '未命名充电站'
  const parenMatch = safe.match(/\(([^()]{2,20})\)$/)
  if (parenMatch) return parenMatch[1]
  return safe.length > 14 ? `${safe.slice(0, 14)}…` : safe
}

// 生成右上角状态徽标（高负荷 / 接近警戒 / 负荷平稳 / 非营业闭站 / 暂停开放）
function resolveLiveStatusBadge({ station, currentOpen, currentLoadPct }) {
  if (station && station.statusKey === 'unavailable') {
    return {
      label: station.accessPolicy || '暂停开放',
      tone: 'closed',
    }
  }
  if (currentOpen === false) {
    return {
      label: '非营业时段',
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
    return { label: '高于警戒', tone: 'exceed' }
  }
  if (level.level === 'caution') {
    return { label: '高负荷', tone: 'caution' }
  }
  return { label: '负荷平稳', tone: 'normal' }
}

// 构造左上角「情景实况」卡片所需的完整数据结构（支持全区默认汇总与单站点击联动）
export function buildServiceLiveStatusSnapshot({
  dayType = 'weekday',
  activeHour = 9,
  selectedStation = null,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const baseSeries = buildServiceHourlySeries(dayType)
  const baseForecast = buildNextHourForecast(baseSeries.hours, safeHour)

  // 未选中站点时：展示魏都区全区公共充电情景实况
  if (!selectedStation) {
    const openingMask = parseOpeningHoursMask({ publicAccess: true })
    const badge = resolveLiveStatusBadge({
      station: null,
      currentOpen: true,
      currentLoadPct: baseForecast?.currentLoadPct ?? null,
    })
    return {
      scope: 'district',
      title: '魏都全区 · 情景实况',
      subtitle: '点击地图任意站点可切至单站实况',
      badge,
      activeHour: safeHour,
      currentLabel: baseForecast?.currentLabel || '09:00',
      nextLabel: baseForecast?.nextLabel || '10:00',
      currentLoadPct: baseForecast?.currentLoadPct ?? null,
      nextLoadPct: baseForecast?.nextLoadPct ?? null,
      openingHoursLabel: openingMask.displayLabel,
      openingMask,
      note: '按 S02 分时需求与共享峰值基准估算，非实时枪端遥测。',
    }
  }

  // 已选中站点：解析该站真实营业时段与可用率，给出可解释的单站情景实况
  const openingMask = parseOpeningHoursMask({
    openingHours: selectedStation.openingHours,
    dailyOpenHours: selectedStation.dailyOpenHours ?? null,
    publicAccess: selectedStation.publicAccess,
  })
  const currentOpen = openingMask.known ? openingMask.hours[safeHour] : true
  const nextHourIndex = safeHour === 23 ? 0 : safeHour + 1
  const nextOpen = openingMask.known ? openingMask.hours[nextHourIndex] : true

  // 站点可用率修正系数：可用率偏低时等价可用枪更少，负荷压力相对偏高（限定在 0.85~1.15 倍内保持合理边界）
  const avail = selectedStation.availabilityRate
  const availabilityFactor = typeof avail === 'number' && Number.isFinite(avail) && avail > 0
    ? clampNumber(0.92 / Math.max(avail, 0.5), 0.85, 1.15)
    : 1

  const isUnavailable = selectedStation.statusKey === 'unavailable'
  const currentLoadPct = !isUnavailable && currentOpen !== false && baseForecast
    ? Number(clampNumber(baseForecast.currentLoadPct * availabilityFactor, 0, 100).toFixed(1))
    : null
  const nextLoadPct = !isUnavailable && nextOpen !== false && baseForecast
    ? Number(clampNumber(baseForecast.nextLoadPct * availabilityFactor, 0, 100).toFixed(1))
    : null

  const badge = resolveLiveStatusBadge({
    station: selectedStation,
    currentOpen,
    currentLoadPct,
  })

  return {
    scope: 'station',
    stationId: selectedStation.id,
    title: `${formatStationShortTitle(selectedStation.name)} · 情景实况`,
    subtitle: selectedStation.name,
    badge,
    activeHour: safeHour,
    currentLabel: baseForecast?.currentLabel || '09:00',
    nextLabel: baseForecast?.nextLabel || '10:00',
    currentLoadPct,
    nextLoadPct,
    openingHoursLabel: openingMask.displayLabel,
    openingMask,
    note: isUnavailable
      ? `该站点当前标记为「${selectedStation.statusReason}」，不计入有效供给。`
      : '基于 S02 全区曲线与 S04 站点可用率/营业时段估算，非实时遥测。',
  }
}
