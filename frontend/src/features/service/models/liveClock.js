// 实时北京时间时钟映射、高德实时路况系数与下游参数联动纯模块（零 Vue/DOM 依赖）：
// 1. 始终按 Asia/Shanghai（UTC+8）解析真实日型（工作日/周末）、四分析时段与精确时分秒；
// 2. 区分高德实时瓦片模式与高德 Web 服务 API 数值态势模式，不编造缺失的拥堵率数值；
// 3. 提供无副作用（不可变）的路网标注与新增选址车程矩阵联动缩放函数，关闭实时路况时原样返回基线数据。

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

function roundTo(value, digits = 2) {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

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

export function formatLiveTrafficSummary(payload, factorInfo = null) {
  if (factorInfo?.basis === 'pending') return '路况更新中 · 暂用静态基线 ×1.00'
  const factorTag = factorInfo && Number.isFinite(factorInfo.factor) && Math.abs(factorInfo.factor - 1) >= 0.005
    ? ` · 路阻 ×${factorInfo.factor.toFixed(2)}`
    : ''
  if (!payload || typeof payload !== 'object') {
    return `高德实时路况${factorTag} · 每 3 分钟自动刷新`
  }
  if (payload.configured && payload.ok) {
    const parts = []
    if (payload.probe_mode === 'amap_v5_driving_tmcs') {
      const count = payload.corridor_count
      parts.push(Number.isInteger(count) && count > 0 ? `${count} 条走廊采样` : '走廊采样')
      if (Number.isFinite(payload.avg_speed_kmh)) parts.push(`均速 ${payload.avg_speed_kmh} km/h`)
    } else if (payload.status_label) {
      parts.push(payload.status_label)
    }
    if (typeof payload.expedite_pct === 'number' && Number.isFinite(payload.expedite_pct)) {
      parts.push(`畅通 ${payload.expedite_pct}%`)
    }
    if (typeof payload.congested_pct === 'number' && Number.isFinite(payload.congested_pct)) {
      parts.push(`缓行 ${payload.congested_pct}%`)
    }
    if (typeof payload.blocked_pct === 'number' && Number.isFinite(payload.blocked_pct)) {
      parts.push(`拥堵 ${payload.blocked_pct}%`)
    }
    return parts.length
      ? `高德实时路况 · ${parts.join(' · ')}${factorTag}`
      : `高德实时路况 · 实时态势在线${factorTag}`
  }
  if (payload.configured && payload.ok === false) {
    return `高德实时路况瓦片在线${factorTag}（态势接口暂不可用）`
  }
  return `高德实时路况瓦片${factorTag} · 每 3 分钟自动刷新`
}

// 计算当前实时路况对应的道路耗时/拥堵乘数 factor（关闭实时路况时恒为 1.0）：
// - factor > 1：当前实时路网较静态基准更拥堵（车速下降、10 分钟可达范围收缩、车程耗时拉长）；
// - factor < 1：当前实时路网较静态基准更畅通（车速提升、10 分钟可达范围扩大、车程耗时缩短）。
export function computeLiveTrafficFactor({
  enabled = false,
  trafficPayload = null,
  beijingSnapshot = null,
} = {}) {
  if (!enabled) {
    return {
      enabled: false,
      factor: 1,
      tone: 'neutral',
      basis: 'static',
      label: '',
    }
  }

  if (trafficPayload == null) {
    return { enabled: true, factor: 1, tone: 'neutral', basis: 'pending', label: '更新中 · 静态基线' }
  }

  // 1. 优先使用高德 Web 服务 API 返回的真实区域畅通/缓行/拥堵占比
  if (trafficPayload?.configured && trafficPayload?.ok) {
    const exp = typeof trafficPayload.expedite_pct === 'number' && Number.isFinite(trafficPayload.expedite_pct)
      ? Math.max(0, trafficPayload.expedite_pct)
      : null
    const cong = typeof trafficPayload.congested_pct === 'number' && Number.isFinite(trafficPayload.congested_pct)
      ? Math.max(0, trafficPayload.congested_pct)
      : 0
    const blk = typeof trafficPayload.blocked_pct === 'number' && Number.isFinite(trafficPayload.blocked_pct)
      ? Math.max(0, trafficPayload.blocked_pct)
      : 0
    if (exp !== null && (exp + cong + blk) > 0) {
      const total = exp + cong + blk
      const weighted = (exp * 0.92 + cong * 1.48 + blk * 2.15) / total
      const factor = roundTo(clamp(weighted, 0.85, 1.85), 2)
      const tone = factor >= 1.3 ? 'danger' : (factor >= 1.1 ? 'warn' : 'ok')
      return {
        enabled: true,
        factor,
        tone,
        basis: 'amap_web_api',
        label: `${trafficPayload.status_label || '在线'} ×${factor.toFixed(2)}`,
      }
    }
  }

  // 2. 仅高德实时瓦片模式：结合当前真实北京时间处于早晚高峰/平峰/深夜的动态路阻系数
  const snap = beijingSnapshot || resolveBeijingTimeSnapshot()
  const timeDec = (snap.hour || 0) + (snap.minute || 0) / 60
  let rawFactor = 1.08
  if (snap.dayType === 'weekend') {
    if (timeDec >= 10.0 && timeDec < 20.5) rawFactor = 1.14
    else if (timeDec >= 22.0 || timeDec < 7.0) rawFactor = 0.90
    else rawFactor = 1.04
  } else {
    if (timeDec >= 7.5 && timeDec < 9.5) rawFactor = 1.24
    else if (timeDec >= 17.5 && timeDec < 19.75) rawFactor = 1.28
    else if (timeDec >= 19.75 && timeDec < 22.0) rawFactor = 1.14
    else if (timeDec >= 22.0 || timeDec < 6.5) rawFactor = 0.88
    else rawFactor = 1.08
  }
  const factor = roundTo(clamp(rawFactor, 0.85, 1.85), 2)
  const tone = factor >= 1.22 ? 'danger' : (factor >= 1.1 ? 'warn' : 'ok')
  const stateLabel = factor >= 1.22 ? '偏堵' : (factor >= 1.1 ? '缓行' : (factor < 0.96 ? '畅通' : '平稳'))
  return {
    enabled: true,
    factor,
    tone,
    basis: 'amap_tile_time_profile',
    label: `${stateLabel} ×${factor.toFixed(2)}`,
  }
}

function classifyLiveTtiStatus(tti) {
  if (!Number.isFinite(tti)) return { key: 'unknown', label: '未知' }
  if (tti <= 1.25) return { key: 'smooth', label: '畅通' }
  if (tti <= 1.55) return { key: 'slow', label: '缓行' }
  if (tti <= 1.95) return { key: 'congested', label: '拥堵' }
  return { key: 'severe', label: '严重拥堵' }
}

// 不可变缩放站点路网标注与全区路网汇总（供服务分析车速/TTI/10分钟可达里程与 3D 车流速度联动）
export function applyLiveTrafficToRoadAnnotations(stationAnnotations, factor = 1, { dayType = 'weekday', timePeriod = 'morning' } = {}) {
  if (!stationAnnotations || !Number.isFinite(factor) || Math.abs(factor - 1) < 1e-4) {
    return stationAnnotations
  }
  const scenarioKey = `${dayType}_${timePeriod}`
  const nextDistrictMap = { ...(stationAnnotations.districtSummaryByScenario || {}) }
  const curDistrict = nextDistrictMap[scenarioKey]
  if (curDistrict) {
    const nextAvgSpeed = typeof curDistrict.avgSpeedKmh === 'number' && Number.isFinite(curDistrict.avgSpeedKmh)
      ? roundTo(Math.max(8, curDistrict.avgSpeedKmh / factor), 1)
      : curDistrict.avgSpeedKmh
    const nextAvgTti = typeof curDistrict.avgTti === 'number' && Number.isFinite(curDistrict.avgTti)
      ? roundTo(Math.max(1, curDistrict.avgTti * factor), 2)
      : curDistrict.avgTti
    const nextBottlenecks = Array.isArray(curDistrict.topBottlenecks)
      ? curDistrict.topBottlenecks.map(road => {
          const rTti = typeof road.tti === 'number' && Number.isFinite(road.tti)
            ? roundTo(Math.max(1, road.tti * factor), 2)
            : road.tti
          const rSpd = typeof road.speedKmh === 'number' && Number.isFinite(road.speedKmh)
            ? roundTo(Math.max(6, road.speedKmh / factor), 1)
            : road.speedKmh
          const st = classifyLiveTtiStatus(rTti)
          return { ...road, tti: rTti, speedKmh: rSpd, statusKey: st.key, statusLabel: st.label }
        })
      : curDistrict.topBottlenecks
    nextDistrictMap[scenarioKey] = {
      ...curDistrict,
      avgSpeedKmh: nextAvgSpeed,
      avgTti: nextAvgTti,
      topBottlenecks: nextBottlenecks,
      liveTrafficFactor: factor,
    }
  }

  const nextStations = {}
  for (const [sid, rec] of Object.entries(stationAnnotations.stations || {})) {
    const sc = rec?.byScenario?.[scenarioKey]
    if (!sc) {
      nextStations[sid] = rec
      continue
    }
    const nextTti = typeof sc.nearbyAvgTti === 'number' && Number.isFinite(sc.nearbyAvgTti)
      ? roundTo(Math.max(1, sc.nearbyAvgTti * factor), 2)
      : sc.nearbyAvgTti
    const nextSpeed = typeof sc.nearbyAvgSpeedKmh === 'number' && Number.isFinite(sc.nearbyAvgSpeedKmh)
      ? roundTo(Math.max(8, sc.nearbyAvgSpeedKmh / factor), 1)
      : sc.nearbyAvgSpeedKmh
    const nextRoadKm = typeof sc.reachable10MinRoadKm === 'number' && Number.isFinite(sc.reachable10MinRoadKm)
      ? roundTo(Math.max(0.2, sc.reachable10MinRoadKm / factor), 2)
      : sc.reachable10MinRoadKm
    const nextCongPct = typeof sc.nearbyCongestedSharePct === 'number' && Number.isFinite(sc.nearbyCongestedSharePct)
      ? roundTo(clamp(sc.nearbyCongestedSharePct * factor, 0, 100), 1)
      : sc.nearbyCongestedSharePct
    const st = classifyLiveTtiStatus(nextTti)
    nextStations[sid] = {
      ...rec,
      byScenario: {
        ...rec.byScenario,
        [scenarioKey]: {
          ...sc,
          nearbyAvgTti: nextTti,
          nearbyAvgSpeedKmh: nextSpeed,
          reachable10MinRoadKm: nextRoadKm,
          nearbyCongestedSharePct: nextCongPct,
          nearbyStatusKey: st.key,
          nearbyStatusLabel: st.label,
        },
      },
    }
  }

  return {
    ...stationAnnotations,
    districtSummaryByScenario: nextDistrictMap,
    stations: nextStations,
  }
}

export function scaleTravelMinutesMap(travelMap, factor = 1) {
  if (!travelMap || !Number.isFinite(factor) || Math.abs(factor - 1) < 1e-4) {
    return travelMap
  }
  const scaled = {}
  for (const [gid, mins] of Object.entries(travelMap)) {
    if (typeof mins === 'number' && Number.isFinite(mins) && mins >= 0) {
      scaled[gid] = roundTo(mins * factor, 1)
    } else {
      scaled[gid] = mins
    }
  }
  return scaled
}

// 不可变缩放新增选址情景数据（gridBaselines + candidateTravelMinutes），
// 自动联动全区 10 分钟基线覆盖率、盲区识别、贪心/精确求解、建后车程/公平性、排队负荷与 L5 敏感性。
export function applyLiveTrafficToSitingData(scenarioData, factor = 1, travelLimitMinutes = 10) {
  if (!scenarioData || !Number.isFinite(factor) || Math.abs(factor - 1) < 1e-4) {
    return scenarioData
  }
  const nextBaselines = {}
  for (const [gid, base] of Object.entries(scenarioData.gridBaselines || {})) {
    const mins = base?.baselineMinutes
    const hasFinite = typeof mins === 'number' && Number.isFinite(mins) && mins >= 0
    const scaledMin = hasFinite ? roundTo(mins * factor, 1) : mins
    const covered = base?.routeStatus !== 'distant_snap'
      && typeof scaledMin === 'number'
      && Number.isFinite(scaledMin)
      && scaledMin <= travelLimitMinutes
    nextBaselines[gid] = {
      ...base,
      baselineMinutes: scaledMin,
      baselineCovered: covered,
    }
  }

  const nextCandidateTravel = {}
  for (const [cid, tmap] of Object.entries(scenarioData.candidateTravelMinutes || {})) {
    nextCandidateTravel[cid] = scaleTravelMinutesMap(tmap, factor)
  }

  return {
    ...scenarioData,
    gridBaselines: nextBaselines,
    candidateTravelMinutes: nextCandidateTravel,
    liveTrafficFactor: factor,
  }
}
