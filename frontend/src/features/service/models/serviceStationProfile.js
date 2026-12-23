// 营业窗口与单车服务时长由容量、实况和排队共用，底层不反向依赖负荷曲线。
export const DC_AVG_SERVICE_MINUTES = 35
export const AC_AVG_SERVICE_MINUTES = 90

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
