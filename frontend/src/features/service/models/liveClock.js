// 实时北京时间时钟映射与高德实时路况摘要格式化纯模块（零 Vue/DOM 依赖）：
// 1. 始终按 Asia/Shanghai（UTC+8）解析真实日型（工作日/周末）、四分析时段与精确时分秒；
// 2. 区分高德实时瓦片模式与高德 Web 服务 API 数值态势模式，不编造缺失的拥堵率数值。

const WEEKDAY_SHORT_MAP = {
  Sun: { isWeekend: true, label: '周日' },
  Mon: { isWeekend: false, label: '周一' },
  Tue: { isWeekend: false, label: '周二' },
  Wed: { isWeekend: false, label: '周三' },
  Thu: { isWeekend: false, label: '周四' },
  Fri: { isWeekend: false, label: '周五' },
  Sat: { isWeekend: true, label: '周六' },
}

const beijingFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function hourToTimePeriod(hour) {
  const safe = Number.isFinite(hour) ? Math.max(0, Math.min(23, Math.floor(hour))) : 9
  if (safe < 6) return 'early_morning'
  if (safe < 12) return 'morning'
  if (safe < 18) return 'afternoon'
  return 'night'
}

export function resolveBeijingTimeSnapshot(date = new Date()) {
  const safeDate = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const parts = Object.fromEntries(
    beijingFormatter.formatToParts(safeDate).map(part => [part.type, part.value]),
  )
  const year = parts.year || '2026'
  const month = parts.month || '01'
  const day = parts.day || '01'
  const hour = Number(parts.hour ?? 9) % 24
  const minute = Number(parts.minute ?? 0) % 60
  const second = Number(parts.second ?? 0) % 60
  const wdInfo = WEEKDAY_SHORT_MAP[parts.weekday] || { isWeekend: false, label: '周一' }
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  const ss = String(second).padStart(2, '0')

  return {
    dayType: wdInfo.isWeekend ? 'weekend' : 'weekday',
    weekdayLabel: wdInfo.label,
    timePeriod: hourToTimePeriod(hour),
    hour,
    minute,
    second,
    dateText: `${year}-${month}-${day}`,
    shortClockText: `${hh}:${mm}`,
    clockText: `${hh}:${mm}:${ss}`,
  }
}

export function formatLiveTrafficSummary(payload) {
  if (!payload || typeof payload !== 'object') {
    return '高德实时路况 · 每 3 分钟自动刷新'
  }
  if (payload.configured && payload.ok) {
    const parts = []
    if (payload.status_label) parts.push(payload.status_label)
    if (typeof payload.expedite_pct === 'number' && Number.isFinite(payload.expedite_pct)) {
      parts.push(`畅通 ${payload.expedite_pct}%`)
    }
    if (typeof payload.congested_pct === 'number' && Number.isFinite(payload.congested_pct)) {
      parts.push(`缓行 ${payload.congested_pct}%`)
    }
    if (typeof payload.blocked_pct === 'number' && Number.isFinite(payload.blocked_pct)) {
      parts.push(`拥堵 ${payload.blocked_pct}%`)
    }
    return parts.length ? `高德实时路况 · ${parts.join(' · ')}` : '高德实时路况 · 实时态势在线'
  }
  if (payload.configured && payload.ok === false) {
    return '高德实时路况瓦片在线（态势接口暂不可用）'
  }
  return '高德实时路况瓦片 · 每 3 分钟自动刷新'
}
