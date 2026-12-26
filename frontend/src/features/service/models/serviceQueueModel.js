// 全系统统一排队时长估算纯函数（服务分析 / 3·6·9 分钟分阶段圈 / 新增选址候选站共用）：
// - 零 Vue / DOM 依赖，严守 null ≠ 0（闭站、全站封锁、缺枪数或缺负荷一律返回 null）；
// - 负荷 < 65% 视为随到随充（0 分钟）；65%–100% 按快/慢充单枪服务时长与并行枪数 1/sqrt(max(1, c/4)) 平滑爬升；
// - 废除 >100% 负荷截断盲区：超载区间未截断估算 rawEstimatedMinutes 严格单调递增，供严重超载排序区分轻重；
// - 展示层达到上限（45 分钟）时显式标注「≥ 45 分钟 / ≥ 45 分」，不伪装为固定 45 分钟。

import {
  SERVICE_LOAD_CAUTION_PCT,
  SERVICE_LOAD_WARNING_PCT,
} from './serviceHourlyCurve.js'
import {
  AC_AVG_SERVICE_MINUTES,
  DC_AVG_SERVICE_MINUTES,
  estimateAcServiceMinutes,
  estimateDcServiceMinutes,
} from './serviceStationProfile.js'

export const QUEUE_LOAD_THRESHOLD_PCT = 65
export const MAX_ESTIMATED_QUEUE_MINUTES = 45

function toNonNegativeOrNull(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

export function formatQueueShortText(queue) {
  if (!queue || queue.estimatedMinutes === null) return queue?.displayValue || '暂无可用'
  if (queue.estimatedMinutes === 0) return '免排队'
  if (queue.isCapped) return `≥ ${MAX_ESTIMATED_QUEUE_MINUTES} 分`
  return `约 ${queue.estimatedMinutes} 分`
}

/**
 * 统一单站排队时长估算入口（支持传入 currentLoadPct 百分数或 loadRatio 比率）。
 * - 负荷 100% < 120% < 250% 下 rawEstimatedMinutes 严格递增；
 * - 展示值达到 MAX_ESTIMATED_QUEUE_MINUTES（45 分钟）时标记 isCapped=true 并输出「≥ 45 分钟」。
 */
export function estimateQueueWaitMinutes({
  isOpen = true,
  statusKey = 'available',
  accessPolicy = null,
  currentLoadPct = null,
  loadRatio = null,
  dcGuns = null,
  acGuns = null,
  effectiveGuns = null,
  dcGunRatedKw = null,
  acGunRatedKw = null,
  allocatedVehicles = null,
  capacityVehicles = null,
} = {}) {
  if (statusKey === 'unavailable') {
    return {
      estimatedMinutes: null,
      rawEstimatedMinutes: null,
      queueVehicles: 0,
      isCapped: false,
      isOverloaded: false,
      level: 'closed',
      label: accessPolicy || '暂停开放',
      displayValue: '暂不开放',
      shortDisplayValue: '暂不开放',
      detail: '当前站点未对外开放',
    }
  }

  if (!isOpen) {
    return {
      estimatedMinutes: null,
      rawEstimatedMinutes: null,
      queueVehicles: 0,
      isCapped: false,
      isOverloaded: false,
      level: 'closed',
      label: '非营业时段',
      displayValue: '当前闭站',
      shortDisplayValue: '当前闭站',
      detail: '当前时刻不在营业时段内',
    }
  }

  const resolvedLoadPct = typeof currentLoadPct === 'number' && Number.isFinite(currentLoadPct)
    ? Math.max(0, currentLoadPct)
    : (typeof loadRatio === 'number' && Number.isFinite(loadRatio) ? Math.max(0, loadRatio * 100) : null)

  const safeDc = toNonNegativeOrNull(dcGuns)
  const safeAc = toNonNegativeOrNull(acGuns)
  const hasKnownGuns = safeDc !== null || safeAc !== null
  const totalGuns = (safeDc ?? 0) + (safeAc ?? 0)

  if (resolvedLoadPct === null || !hasKnownGuns || totalGuns <= 0) {
    return {
      estimatedMinutes: null,
      rawEstimatedMinutes: null,
      queueVehicles: null,
      isCapped: false,
      isOverloaded: false,
      level: 'unknown',
      label: '数据待补',
      displayValue: '未知',
      shortDisplayValue: '未知',
      detail: '缺少枪数或负荷参数',
    }
  }

  if (resolvedLoadPct < QUEUE_LOAD_THRESHOLD_PCT) {
    return {
      estimatedMinutes: 0,
      rawEstimatedMinutes: 0,
      queueVehicles: 0,
      isCapped: false,
      isOverloaded: false,
      level: 'smooth',
      label: '随到随充',
      displayValue: '无需排队',
      shortDisplayValue: '免排队',
      detail: '枪位余量充足',
    }
  }

  const serviceChannels = typeof effectiveGuns === 'number' && Number.isFinite(effectiveGuns) && effectiveGuns > 0
    ? effectiveGuns
    : totalGuns
  const dcShare = (safeDc ?? 0) / totalGuns
  const acShare = (safeAc ?? 0) / totalGuns
  const dcMin = typeof dcGunRatedKw === 'number' && Number.isFinite(dcGunRatedKw) && dcGunRatedKw > 0
    ? estimateDcServiceMinutes(dcGunRatedKw)
    : DC_AVG_SERVICE_MINUTES
  const acMin = typeof acGunRatedKw === 'number' && Number.isFinite(acGunRatedKw) && acGunRatedKw > 0
    ? estimateAcServiceMinutes(acGunRatedKw)
    : AC_AVG_SERVICE_MINUTES
  const avgServiceMin = dcShare * dcMin + acShare * acMin
  const channelScale = Math.sqrt(Math.max(1, serviceChannels / 4))
  const baseAt100 = (avgServiceMin * 0.45) / channelScale

  let rawMinutes
  const isOverloaded = resolvedLoadPct > 100
  if (!isOverloaded) {
    const excessRatio = (resolvedLoadPct - QUEUE_LOAD_THRESHOLD_PCT) / (100 - QUEUE_LOAD_THRESHOLD_PCT)
    rawMinutes = baseAt100 * (excessRatio ** 1.65)
  } else {
    // 解除 100% 负荷截断：超载后连续平滑递增，保证 100% < 120% < 250% 严格区分拥堵梯度
    const overloadExcess = (resolvedLoadPct - 100) / 100
    rawMinutes = baseAt100 + (avgServiceMin * 0.85 * (overloadExcess ** 1.15)) / channelScale
  }

  const rawEstimatedMinutes = Number(rawMinutes.toFixed(2))
  const isCapped = rawMinutes >= MAX_ESTIMATED_QUEUE_MINUTES
  const estimatedMinutes = Math.max(1, Math.min(MAX_ESTIMATED_QUEUE_MINUTES, Math.round(rawMinutes)))

  let queueVehicles = 0
  if (resolvedLoadPct >= SERVICE_LOAD_WARNING_PCT) {
    // 去掉对小站的 Math.max(2, ...) 硬保底，避免 2 枪站被线性放大出高于总需求的虚假排队车数。
    const channelFactor = Math.max(0.5, serviceChannels * 0.35)
    const rawQueueEst = Math.max(1, Math.round(((resolvedLoadPct - 80) / 20) * channelFactor))
    if (typeof allocatedVehicles === 'number' && Number.isFinite(allocatedVehicles) && allocatedVehicles >= 0) {
      const maxByDemand = Math.floor(allocatedVehicles)
      if (maxByDemand <= 0) {
        queueVehicles = 0
      } else {
        const hasCapacity = typeof capacityVehicles === 'number' && Number.isFinite(capacityVehicles) && capacityVehicles >= 0
        const maxByExcess = hasCapacity && allocatedVehicles > capacityVehicles
          ? Math.max(1, Math.ceil(allocatedVehicles - capacityVehicles))
          : maxByDemand
        queueVehicles = Math.min(rawQueueEst, maxByExcess, maxByDemand)
      }
    } else {
      queueVehicles = rawQueueEst
    }
  } else if (resolvedLoadPct >= 72) {
    queueVehicles = (typeof allocatedVehicles === 'number' && Number.isFinite(allocatedVehicles) && allocatedVehicles < 1)
      ? 0
      : 1
  }

  let level = 'mild'
  let label = '轻微排队'
  if (isOverloaded || estimatedMinutes > 12) {
    level = 'congested'
    label = isCapped ? '严重超载' : (isOverloaded ? '超载排队' : '排队较长')
  } else if (estimatedMinutes > 5) {
    level = 'busy'
    label = '短时排队'
  }

  const displayValue = isCapped ? `≥ ${MAX_ESTIMATED_QUEUE_MINUTES} 分钟` : `约 ${estimatedMinutes} 分钟`
  const shortDisplayValue = isCapped ? `≥ ${MAX_ESTIMATED_QUEUE_MINUTES} 分` : `约 ${estimatedMinutes} 分`
  const detail = isCapped
    ? `严重超载（负荷 ${resolvedLoadPct.toFixed(0)}%），预估约 ${queueVehicles} 车排队`
    : (queueVehicles > 0 ? `预估约 ${queueVehicles} 车排队` : '高峰临界，可能需短时等候')

  return {
    estimatedMinutes,
    rawEstimatedMinutes,
    queueVehicles,
    isCapped,
    isOverloaded,
    level,
    label,
    displayValue,
    shortDisplayValue,
    detail,
  }
}

export const estimateStationQueueMetrics = estimateQueueWaitMinutes

/**
 * 统一叠加封枪/全站封锁运营影响，供单站详情抽屉与 3/6/9 分钟分阶段圈共用（复用 SERVICE_LOAD_WARNING_PCT / CAUTION_PCT）。
 */
export function applyOperationalImpactToQueue(
  baseQueue,
  {
    ops = null,
    effectiveLoadPct = null,
    sealedDetail = null,
  } = {},
) {
  if (ops?.fullStationSealed) {
    return {
      estimatedMinutes: null,
      rawEstimatedMinutes: null,
      queueVehicles: 0,
      isCapped: false,
      isOverloaded: false,
      level: 'congested',
      label: '全站封锁停服',
      displayValue: '暂停服务',
      shortDisplayValue: '暂停服务',
      detail: sealedDetail || `全站 ${ops.totalGuns} 枪已封锁，暂无法服务`,
      eligible: false,
    }
  }

  if (baseQueue?.level === 'closed' || baseQueue?.level === 'unknown') {
    return baseQueue
  }

  if (ops?.serviceAffected && effectiveLoadPct != null) {
    const availGuns = Math.max(1, ops.totalGuns - ops.sealedGuns)
    const factor = 1 / Math.max(0.4, ops.serviceCapacityFactor)
    const baseRaw = baseQueue?.rawEstimatedMinutes ?? baseQueue?.estimatedMinutes ?? null
    const rawMinutes = baseRaw != null
      ? Math.max(baseRaw, (baseRaw + 3) * factor)
      : 4 * factor
    const rawEstimatedMinutes = Number(rawMinutes.toFixed(2))
    const isCapped = rawMinutes >= MAX_ESTIMATED_QUEUE_MINUTES
    const estimatedMinutes = Math.max(1, Math.min(MAX_ESTIMATED_QUEUE_MINUTES, Math.round(rawMinutes)))
    const level = effectiveLoadPct >= SERVICE_LOAD_WARNING_PCT
      ? 'congested'
      : (effectiveLoadPct >= SERVICE_LOAD_CAUTION_PCT ? 'busy' : 'mild')
    return {
      estimatedMinutes,
      rawEstimatedMinutes,
      queueVehicles: baseQueue?.queueVehicles ?? null,
      isCapped,
      isOverloaded: effectiveLoadPct > 100,
      level,
      label: isCapped ? '降容严重超载' : (level === 'congested' ? '降容拥堵' : '服务降容'),
      displayValue: isCapped ? `≥ ${MAX_ESTIMATED_QUEUE_MINUTES} 分钟` : `约 ${estimatedMinutes} 分钟`,
      shortDisplayValue: isCapped ? `≥ ${MAX_ESTIMATED_QUEUE_MINUTES} 分` : `约 ${estimatedMinutes} 分`,
      detail: `封锁 ${ops.sealedGuns}/${ops.totalGuns} 枪（余 ${availGuns} 枪），有效负荷 ${effectiveLoadPct.toFixed(1)}%`,
      eligible: true,
    }
  }

  return baseQueue
}
