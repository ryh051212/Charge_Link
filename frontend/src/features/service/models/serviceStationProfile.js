// 营业窗口与单车服务时长由容量、实况和排队共用，底层不反向依赖负荷曲线。
export const DC_AVG_SERVICE_MINUTES = 35
export const AC_AVG_SERVICE_MINUTES = 90

// 按单枪额定功率折算单车平均占桩时长（情景假设：单次公共补电 DC 30 kWh / AC 18 kWh + 5 分钟换车；受车端最大接收功率封顶）。
// 未提供额定功率时回退静态基准（DC 35 分 / AC 90 分），确保旧样例与缺功率站点可平稳核算。
export const DC_SESSION_KWH = 30
export const AC_SESSION_KWH = 18
export const TURNOVER_HANDOVER_MINUTES = 5

export function estimateDcServiceMinutes(dcGunRatedKw) {
  if (typeof dcGunRatedKw !== 'number' || !Number.isFinite(dcGunRatedKw) || dcGunRatedKw <= 0) {
    return DC_AVG_SERVICE_MINUTES
  }
  const effectiveKw = Math.min(140, dcGunRatedKw) * 0.75
  const raw = (DC_SESSION_KWH / effectiveKw) * 60 + TURNOVER_HANDOVER_MINUTES
  return Math.max(18, Math.min(60, raw))
}

export function estimateAcServiceMinutes(acGunRatedKw) {
  if (typeof acGunRatedKw !== 'number' || !Number.isFinite(acGunRatedKw) || acGunRatedKw <= 0) {
    return AC_AVG_SERVICE_MINUTES
  }
  const effectiveKw = Math.min(11, acGunRatedKw) * 0.92
  const raw = (AC_SESSION_KWH / effectiveKw) * 60 + TURNOVER_HANDOVER_MINUTES
  return Math.max(60, Math.min(240, raw))
}

function parseClockMinutes(clockText) {
  const [hour, minute] = clockText.split(':').map(Number)
  if (hour === 24 && minute === 0) return 1440
  if (hour > 23 || minute > 59) return null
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

// 24 项开闭掩码：true=营业，false=闭站，null=未知。
export function parseOpeningHoursMask({ openingHours, dailyOpenHours, publicAccess } = {}) {
  const rawText = typeof openingHours === 'string' ? openingHours.trim() : ''
  function buildMask(hours, displayLabel, isWindowInferred = false) {
    return {
      known: hours[0] !== null,
      isClosedAllDay: hours.every(open => open === false),
      isWindowInferred, displayLabel, hours,
    }
  }
  if (publicAccess === false || rawText === '暂停开放' || dailyOpenHours === 0) {
    return buildMask(Array(24).fill(false), rawText || '暂停开放')
  }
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
    return buildMask(hours, range.label)
  }
  if (rawText.includes('24h') || dailyOpenHours === 24) {
    return buildMask(Array(24).fill(true), rawText || '00:00–24:00')
  }
  // 只有日开放时长时沿用 08:00 起算的推断窗口，不能当成明确营业表。
  const approxHoursMatch = rawText.match(/(\d{1,2})\s*h/i)
  const duration = Number.isFinite(dailyOpenHours) && dailyOpenHours > 0
    ? Math.round(dailyOpenHours)
    : (approxHoursMatch ? Number(approxHoursMatch[1]) : null)
  if (duration > 0 && duration < 24) {
    const hours = Array.from({ length: 24 }, (_, hour) => hour >= 8 && hour < 8 + duration)
    return buildMask(hours, rawText || `约 ${duration}h/日`, true)
  }
  if (publicAccess === true) return buildMask(Array(24).fill(true), '00:00–24:00', true)
  return buildMask(Array(24).fill(null), '未知')
}
