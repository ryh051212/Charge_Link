import {
  buildServiceHourlySeries,
  serviceLoadAxis,
  hourToTimePeriod,
  classifyServiceLoadLevel,
  normalizeHourIndex,
  SERVICE_LOAD_WARNING_PCT,
} from './serviceHourlyCurve.js'
import {
  buildDistrictRoadCapabilitySummary,
  ROAD_CONGESTION_STATUS,
} from './serviceRoadNetwork.js'

import { computeStationServiceLoads, stationLoadAtHour } from './serviceStationLoad.js'
import { DC_AVG_SERVICE_MINUTES, AC_AVG_SERVICE_MINUTES, parseOpeningHoursMask } from './serviceStationProfile.js'
import {
  classifyStationPolicyState,
  estimateAcBlockingRisk,
  estimateStationQueueMetrics,
} from './serviceQueueModel.js'
export { DC_AVG_SERVICE_MINUTES, AC_AVG_SERVICE_MINUTES, openingMinuteRange, parseOpeningHoursMask } from './serviceStationProfile.js'
export {
  classifyStationPolicyState,
  estimateAcBlockingRisk,
  estimateQueueWaitMinutes,
  estimateStationQueueMetrics,
} from './serviceQueueModel.js'

// 左上角「实时实况 / 情景实况」卡片纯数据模型（对齐参考图「枪位状态 + 车辆充电情况 + 阈值刻度负荷条 + 开闭条 + 入口电价」）：
// 1. 与时间轴共用 S04 分小时需求和有效供给；
// 2. 结合真实 S04 交直流枪数（dcGuns / acGuns）、单枪功率与当前负荷率，折算在充车辆/枪位占用格（快充 6 格、慢充 4 格）与空闲枪数；
// 3. 严格区分「暂停/闭站（不可用）」「负荷（%）」与「未知（null）」，并显式标注「待接实时流」。

const DC_VISUAL_SLOT_COUNT = 6
const AC_VISUAL_SLOT_COUNT = 4

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

// 仅保留给独立孪生演练和选址预测。服务监控使用路网分配，禁止重复折减可用率。
export function estimateStationLoadPct(baseLoadPct, availabilityRate = null) {
  if (typeof baseLoadPct !== 'number' || !Number.isFinite(baseLoadPct)) return null
  const availabilityFactor = typeof availabilityRate === 'number' && Number.isFinite(availabilityRate) && availabilityRate > 0
    ? clampNumber(0.92 / Math.max(availabilityRate, 0.5), 0.85, 1.15)
    : 1
  return Number(Math.max(0, baseLoadPct * availabilityFactor).toFixed(1))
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
function resolveLoadPill(loadPct, isOpen = true) {
  if (loadPct == null) {
    return { label: isOpen ? '供给能力待补' : '闭站', tone: 'closed' }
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
  evTotalVehicles, reliabilityById, hourlyCapacityVehicles, totalCapacityVehicles,
  stationLoads, timePeriod, demandSnapshot, stationMinutesByGrid, utilizationFactor,
} = {}) {
  const safeHour = normalizeHourIndex(activeHour)
  const { hours } = buildServiceHourlySeries(dayType, {
    stations, evTotalVehicles, reliabilityById, totalCapacityVehicles, utilizationFactor,
    hourlyCapacityVehicles: stationLoads?.hourlyCapacityVehicles ?? hourlyCapacityVehicles,
  })
  // 当前值不依赖下一小时是否有供给，跨闭站边界时禁止用 null 插值。
  const current = hours[safeHour]
  const next = hours[(safeHour + 1) % 24]
  const rawForecast = {
    currentLabel: current.label, nextLabel: safeHour === 23 ? `次日 ${next.label}` : next.label,
    currentLoadPct: current.loadPct, nextLoadPct: next.loadPct,
    currentVehicles: current.totalVehicles, nextVehicles: next.totalVehicles,
  }
  const hasLiveMinute = Boolean(liveMode) && typeof liveMinute === 'number' && Number.isFinite(liveMinute)
  const clampedMinute = hasLiveMinute ? Math.max(0, Math.min(59, Math.floor(liveMinute))) : null
  const trafficLoadScale = Number.isFinite(liveTrafficFactor) && Math.abs(liveTrafficFactor - 1) >= 0.005
    ? Math.max(0.88, Math.min(1.22, 1 + (liveTrafficFactor - 1) * 0.45))
    : 1

  let baseForecast = rawForecast
  if (hasLiveMinute || (liveMode && trafficLoadScale !== 1)) {
    const frac = hasLiveMinute ? clampedMinute / 60 : 0
    const interpLoad = rawForecast.currentLoadPct != null && rawForecast.nextLoadPct != null
      ? rawForecast.currentLoadPct + (rawForecast.nextLoadPct - rawForecast.currentLoadPct) * frac
      : rawForecast.currentLoadPct
    const adjustedLoad = interpLoad != null
      ? Number(Math.max(0, interpLoad * trafficLoadScale).toFixed(1))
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
    const { currentLoadPct, nextLoadPct } = baseForecast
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
    // 物理上 1 把在充枪对应 1 辆瞬时在充车，分时启动车次单独记录。
    const currentChargingVehicles = chargingGuns
    const nextChargingVehicles = nextLoadPct != null && totalGuns > 0
      ? Math.min(totalGuns, Math.max(0, Math.round((nextLoadPct / 100) * totalGuns)))
      : chargingGuns
    const hourlyStartVehicles = Math.round(baseForecast.currentVehicles)
    const nextHourlyStartVehicles = Math.round(baseForecast.nextVehicles)

    return {
      scope: 'district',
      title: '魏都全区 · 情景实况',
      subtitle: '点击地图任意站点可切至单站枪位与负荷实况',
      badge,
      activeHour: safeHour,
      warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
      currentLabel: baseForecast.currentLabel,
      nextLabel: baseForecast.nextLabel,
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
        headlineText: currentLoadPct === null
          ? current.loadStatusLabel
          : `约 ${currentChargingVehicles} 车在充 · 占 ${chargingGuns}/${totalGuns} 枪 · 本时启动 ${hourlyStartVehicles} 车次`,
        streamTag: liveMode ? '实时时钟驱动' : '待接实时流',
      },
      openingHoursLabel: openingMask.displayLabel,
      openingMask,
      entryText: `全区在服 ${districtGuns.inServiceStations} 站 · 均价 ${districtGuns.avgPrice != null ? `${districtGuns.avgPrice.toFixed(2)} 元/度` : '未知'}`,
      note: currentLoadPct == null ? current.loadStatusLabel : '按 S04 分时需求与有效供给估算，非实时桩端遥测。',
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

  const loads = stationLoads ?? computeStationServiceLoads({
    stations: stations.length ? stations : [selectedStation], dayType,
    timePeriod: timePeriod ?? hourToTimePeriod(safeHour), demandSnapshot,
    stationMinutesByGrid, reliabilityById, utilizationFactor,
  })
  const activePeriod = hourToTimePeriod(safeHour)
  const activePeriodLoads = loads?.timePeriod === activePeriod
    ? loads
    : (loads?.periodLoadsByPeriod?.[activePeriod] || loads)
  const capacity = activePeriodLoads?.byId?.get(String(selectedStation.id)) ?? loads.byId.get(String(selectedStation.id))
  const currentLoad = stationLoadAtHour(loads, selectedStation.id, safeHour, baseForecast.currentLoadPct)
  const currentLoadPct = isCurrentlyOpen ? currentLoad.loadPct : null
  const nextLoadPct = isNextOpen
    ? stationLoadAtHour(loads, selectedStation.id, nextHourIndex, baseForecast.nextLoadPct).loadPct : null
  // 运行占用率仅用于枪位占用格、满位风险与触顶保护；主指标仍保持规划负荷，严格对齐需求缺口。
  const currentPhysLoadPct = isCurrentlyOpen && currentLoadPct != null
    ? (capacity?.physLoadPct != null && loads?.isAllPeriodLocked
      ? (capacity?.periodSummary?.[activePeriod]?.physLoadPct ?? capacity.physLoadPct)
      : (capacity?.capacityVehicles > 0 && capacity?.maxCapacityVehicles > 0
        ? currentLoadPct * (capacity.capacityVehicles / capacity.maxCapacityVehicles)
        : currentLoadPct * 0.65))
    : null
  const gunDisplayLoadPct = currentPhysLoadPct ?? currentLoadPct
  const isAcOnly = (selectedStation.acGuns ?? 0) > 0 && !(selectedStation.dcGuns > 0)
  const blockingRisk = isAcOnly
    ? estimateAcBlockingRisk({
      isOpen: isCurrentlyOpen,
      statusKey: selectedStation.statusKey,
      physLoadPct: currentPhysLoadPct,
      effectiveGuns: selectedStation.effectiveGuns,
      acGuns: selectedStation.acGuns,
    })
    : null
  const policyState = classifyStationPolicyState({
    planLoadPct: currentLoadPct,
    physLoadPct: currentPhysLoadPct,
    powerLimitFactor: capacity?.capacityBreakdown?.powerLimitFactor ?? null,
    fullStationSealed: isUnavailable,
    isOpen: isCurrentlyOpen,
  })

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
    currentLoadPct: gunDisplayLoadPct,
    isOpen: isCurrentlyOpen,
  })
  const acRow = buildVisualGunRow({
    gunCount: selectedStation.acGuns,
    ratedKw: acRatedKw,
    slotCapacity: AC_VISUAL_SLOT_COUNT,
    currentLoadPct: gunDisplayLoadPct,
    isOpen: isCurrentlyOpen,
  })

  const nextPeriod = hourToTimePeriod(nextHourIndex)
  const nextPeriodLoads = loads?.timePeriod === nextPeriod
    ? loads
    : (loads?.periodLoadsByPeriod?.[nextPeriod] || loads)
  const nextCapacity = nextPeriodLoads?.byId?.get(String(selectedStation.id)) ?? capacity
  const nextPhysLoadPct = isNextOpen && nextLoadPct != null
    ? (nextCapacity?.physLoadPct != null && loads?.isAllPeriodLocked
      ? (nextCapacity?.periodSummary?.[nextPeriod]?.physLoadPct ?? nextCapacity.physLoadPct)
      : (nextCapacity?.capacityVehicles > 0 && nextCapacity?.maxCapacityVehicles > 0
        ? nextLoadPct * (nextCapacity.capacityVehicles / nextCapacity.maxCapacityVehicles)
        : nextLoadPct * 0.65))
    : null
  const totalGuns = dcRow.gunCount + acRow.gunCount
  const chargingGuns = dcRow.chargingGuns + acRow.chargingGuns
  const idleGuns = Math.max(0, totalGuns - chargingGuns)
  // 下一小时在充枪数与当前口径严格对齐（优先使用物理占用率，缺失时不混用规划负荷）
  const nextEffectiveLoad = nextPhysLoadPct ?? nextLoadPct
  const nextChargingGuns = nextEffectiveLoad != null && totalGuns > 0
    ? Math.min(totalGuns, Math.max(0, Math.round((Math.min(100, nextEffectiveLoad) / 100) * totalGuns)))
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
    dcGunRatedKw: selectedStation.dcGunRatedKw,
    acGunRatedKw: selectedStation.acGunRatedKw,
    allocatedVehicles: activePeriodLoads?.source === 'network' ? (capacity?.allocatedVehicles ?? null) : null,
    capacityVehicles: capacity?.capacityVehicles ?? null,
  })

  return {
    scope: 'station',
    stationId: selectedStation.id,
    capacity,
    loadSource: loads.source,
    loadSourceLabel: currentLoad.sourceLabel,
    title: `${formatStationShortTitle(selectedStation.name)} · 实时实况`,
    subtitle: selectedStation.name,
    badge,
    queue,
    blockingRisk,
    isAcOnly,
    policyState,
    currentPhysLoadPct,
    activeHour: safeHour,
    warningThresholdPct: SERVICE_LOAD_WARNING_PCT,
    currentLabel: baseForecast.currentLabel,
    nextLabel: baseForecast.nextLabel,
    currentLoadPct,
    nextLoadPct,
    currentLoadPill: resolveLoadPill(currentLoadPct, isCurrentlyOpen),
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
      : currentLoad.sourceLabel,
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

export function formatHourRangeLabel(startHour, endHour) {
  const startStr = `${String(startHour).padStart(2, '0')}:00`
  const endDisplay = endHour === 23 ? 24 : (endHour + 1) % 24
  const endStr = `${String(endDisplay).padStart(2, '0')}:00`
  return `${startStr}–${endStr}`
}

const FOUR_PERIOD_META = [
  { key: 'early_morning', label: '凌晨', rangeLabel: '00–06时', defaultHour: 3 },
  { key: 'morning', label: '上午', rangeLabel: '06–12时', defaultHour: 9 },
  { key: 'afternoon', label: '下午', rangeLabel: '12–18时', defaultHour: 15 },
  { key: 'night', label: '夜间', rangeLabel: '18–24时', defaultHour: 21 },
]

// 构造 24 小时服务监控多维决策分析数据（支撑「单站/全区」对比、负荷/排队/电价三态切换、错峰窗口与路网 TTI 色带）：
// - 复用 S04 供需、电价和营业时段与 S06 路网 TTI；
// - 单站非营业/暂停时段保持 loadPct = null 与 queueMinutes = null，严格区分闭站与 0 值。
export function buildService24hAnalytics({
  dayType = 'weekday',
  scope = 'district',
  selectedStation = null,
  stations = [],
  stationRoadAnnotations = null,
  evTotalVehicles, reliabilityById, hourlyCapacityVehicles, totalCapacityVehicles,
  showCompareDay = false, stationLoads, demandSnapshot, stationMinutesByGrid, timePeriod = 'morning',
} = {}) {
  const safeDayType = dayType === 'weekend' ? 'weekend' : 'weekday'
  const compareDayType = safeDayType === 'weekday' ? 'weekend' : 'weekday'
  const districtSeries = buildServiceHourlySeries(safeDayType, {
    stations, evTotalVehicles, reliabilityById, totalCapacityVehicles,
    hourlyCapacityVehicles: stationLoads?.hourlyCapacityVehicles ?? hourlyCapacityVehicles,
  })
  // 当前 S04 站表未区分日型营业窗口，两条需求曲线使用同一组小时供给。
  const compareSeries = buildServiceHourlySeries(compareDayType, {
    evTotalVehicles, hourlyCapacityVehicles: districtSeries.hours.map(h => h.capacityVehicles),
  })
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
  const loads = stationLoads ?? (effectiveScope === 'station' ? computeStationServiceLoads({
    stations, dayType: safeDayType, timePeriod, demandSnapshot, stationMinutesByGrid, reliabilityById,
  }) : null)

  const isAllPeriodLocked = Boolean(loads?.isAllPeriodLocked || loads?.timePeriod === 'all')
  const isStationAcOnly = effectiveScope === 'station' && (selectedStation.acGuns ?? 0) > 0 && !(selectedStation.dcGuns > 0)
  const hours = districtSeries.hours.map((baseItem, idx) => {
    const compareItem = compareSeries.hours[idx] || baseItem
    const roadInfo = roadByPeriod[baseItem.periodId] || { tti: null, speedKmh: null, statusKey: 'unknown', statusLabel: '未知', color: '#cbd5e1' }

    let isOpen = true
    let loadPct = baseItem.loadPct
    let physLoadPct = baseItem.loadPct != null ? baseItem.loadPct * 0.65 : null
    let loadLevel = baseItem.loadLevel
    let loadSourceLabel = ''
    let queueMinutes = null
    let rawQueueMinutes = null
    let queueIsCapped = false
    let blockingPct = null
    let queueLevel = 'unknown'
    let priceYuan = districtPrices[baseItem.periodId] ?? null

    if (effectiveScope === 'station') {
      const hourOpenState = openingMask.hours[idx]
      isOpen = !isStationUnavailable && hourOpenState !== false
      if (!isOpen) {
        loadPct = null
        physLoadPct = null
        loadLevel = 'closed'
        queueMinutes = null
        rawQueueMinutes = null
        queueIsCapped = false
        blockingPct = null
        queueLevel = 'closed'
      } else {
        const load = stationLoadAtHour(loads, selectedStation.id, idx, baseItem.loadPct)
        loadPct = load.loadPct
        loadSourceLabel = load.sourceLabel
        loadLevel = classifyServiceLoadLevel(loadPct).level
        const hourPeriodLoads = loads?.timePeriod === baseItem.periodId
          ? loads
          : (loads?.periodLoadsByPeriod?.[baseItem.periodId] || (isAllPeriodLocked ? loads : null))
        const hourCapRow = hourPeriodLoads?.byId?.get(String(selectedStation.id)) || null
        const periodSummaryRow = isAllPeriodLocked ? hourCapRow?.periodSummary?.[baseItem.periodId] : null
        physLoadPct = typeof periodSummaryRow?.physLoadPct === 'number' && Number.isFinite(periodSummaryRow.physLoadPct)
          ? periodSummaryRow.physLoadPct
          : (loadPct != null && hourCapRow?.capacityVehicles > 0 && hourCapRow?.maxCapacityVehicles > 0
            ? Number((loadPct * (hourCapRow.capacityVehicles / hourCapRow.maxCapacityVehicles)).toFixed(1))
            : (loadPct != null ? Number((loadPct * 0.65).toFixed(1)) : null))
        if (isStationAcOnly) {
          const blk = estimateAcBlockingRisk({
            isOpen: true,
            statusKey: selectedStation.statusKey,
            physLoadPct,
            effectiveGuns: selectedStation.effectiveGuns,
            acGuns: selectedStation.acGuns,
          })
          blockingPct = blk.blockingPct
          queueMinutes = blk.blockingPct
          rawQueueMinutes = blk.blockingPct
          queueIsCapped = false
          queueLevel = blk.level
        } else {
          const q = estimateStationQueueMetrics({
            isOpen: true,
            statusKey: selectedStation.statusKey,
            accessPolicy: selectedStation.accessPolicy,
            currentLoadPct: loadPct,
            dcGuns: selectedStation.dcGuns,
            acGuns: selectedStation.acGuns,
            effectiveGuns: selectedStation.effectiveGuns,
            dcGunRatedKw: selectedStation.dcGunRatedKw,
            acGunRatedKw: selectedStation.acGunRatedKw,
            allocatedVehicles: !isAllPeriodLocked && hourPeriodLoads?.source === 'network' ? (hourCapRow?.allocatedVehicles ?? null) : null,
            capacityVehicles: !isAllPeriodLocked ? (hourCapRow?.capacityVehicles ?? null) : null,
          })
          queueMinutes = q.estimatedMinutes
          rawQueueMinutes = q.rawEstimatedMinutes
          queueIsCapped = Boolean(q.isCapped)
          queueLevel = q.level
        }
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
      rawQueueMinutes = q.rawEstimatedMinutes
      queueIsCapped = Boolean(q.isCapped)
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
      physLoadPct,
      loadLevel,
      capacityVehicles: baseItem.capacityVehicles,
      loadSourceLabel,
      loadStatusLabel: effectiveScope === 'station' ? classifyServiceLoadLevel(loadPct).label : baseItem.loadStatusLabel,
      districtLoadPct: baseItem.loadPct,
      compareLoadPct: compareItem.loadPct,
      queueMinutes,
      rawQueueMinutes,
      queueIsCapped,
      blockingPct,
      isBlockingMetric: isStationAcOnly,
      queueLevel,
      priceYuan,
      tti: roadInfo.tti,
      roadSpeedKmh: roadInfo.speedKmh,
      roadStatusKey: roadInfo.statusKey,
      roadStatusLabel: roadInfo.statusLabel,
      roadColor: roadInfo.color,
    }
  })

  // 全时段综合锁定态：提炼 4 代表时段聚合柱（凌晨/上午/下午/夜间），绝不把单一均值抄 24 遍
  const periodSummaryBars = FOUR_PERIOD_META.map(meta => {
    const slice = hours.filter(h => h.periodId === meta.key && h.isOpen)
    const stRow = effectiveScope === 'station' ? loads?.byId?.get(String(selectedStation.id)) : null
    const pRow = stRow?.periodSummary?.[meta.key] || null
    const avgOf = field => {
      const vals = slice.map(h => h[field]).filter(v => typeof v === 'number' && Number.isFinite(v))
      return vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)) : null
    }
    const loadPct = pRow?.loadPct != null ? pRow.loadPct : avgOf('loadPct')
    const physLoadPct = pRow?.physLoadPct != null ? pRow.physLoadPct : avgOf('physLoadPct')
    const priceYuan = avgOf('priceYuan')
    const queueMinutes = avgOf('queueMinutes')
    const blockingPct = avgOf('blockingPct')
    const roadInfo = roadByPeriod[meta.key] || { tti: null, speedKmh: null, statusLabel: '未知', color: '#cbd5e1' }
    const repHour = slice[0] || hours[meta.defaultHour]
    return {
      ...meta,
      isOpen: slice.length > 0,
      loadPct,
      physLoadPct,
      queueMinutes,
      blockingPct,
      isBlockingMetric: isStationAcOnly,
      queueLevel: repHour?.queueLevel || 'unknown',
      priceYuan,
      roadColor: roadInfo.color,
      tti: roadInfo.tti,
      roadStatusLabel: roadInfo.statusLabel,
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
    isAllPeriodLocked,
    isBlockingMetric: isStationAcOnly,
    periodSummaryBars,
    ...serviceLoadAxis(Math.max(
      districtSeries.yMax, showCompareDay ? compareSeries.yMax : 0,
      peakWarningWindow?.maxLoadPct ?? 0,
    )),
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
    maxQueueMinutes: isStationAcOnly
      ? Math.max(40, Math.ceil(rawMaxQueue / 10) * 10)
      : Math.max(15, Math.ceil(rawMaxQueue / 5) * 5),
    maxPriceYuan: Number(Math.max(2.0, Math.ceil(rawMaxPrice * 2) / 2).toFixed(1)),
  }
}
