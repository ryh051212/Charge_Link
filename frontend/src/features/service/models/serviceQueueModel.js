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

// 三档调控策略阈值（Sun 确认：偏忙调控 90% 触发 / 85% 滞回恢复；触顶保护以真实上限 100% 触发 / 95% 恢复）
export const POLICY_THRESHOLDS = Object.freeze({
  manageEnterPlanPct: 90,
  manageExitPlanPct: 85,
  protectEnterPhysPct: 100,
  protectExitPhysPct: 95,
})

function erlangBInteger(channels, offered) {
  if (channels <= 0) return 1
  if (offered <= 0) return 0
  let invB = 1
  for (let k = 1; k <= channels; k += 1) {
    invB = 1 + (k / offered) * invB
  }
  return 1 / invB
}

// 慢充阻塞概率估算（无阶乘溢出；非整数有效枪数在相邻整数间线性插值，严守 null ≠ 0）
export function computeBlockingProbability(channels, offeredLoad) {
  if (typeof channels !== 'number' || !Number.isFinite(channels) || channels <= 0) return null
  if (typeof offeredLoad !== 'number' || !Number.isFinite(offeredLoad) || offeredLoad < 0) return null
  if (offeredLoad === 0) return 0
  const lo = Math.floor(channels)
  const hi = Math.ceil(channels)
  if (lo === hi) return erlangBInteger(lo, offeredLoad)
  const frac = channels - lo
  return erlangBInteger(lo, offeredLoad) * (1 - frac) + erlangBInteger(hi, offeredLoad) * frac
}

// 纯慢充站点满位风险估算：按真实上限口径下的运行占用率计算，避免 2.9 小时占桩时长被线性放大为虚假长排队
export function estimateAcBlockingRisk({
  isOpen = true,
  statusKey = 'available',
  physLoadPct = null,
  effectiveGuns = null,
  acGuns = null,
} = {}) {
  if (statusKey === 'unavailable' || !isOpen) {
    return {
      metricKind: 'blocking',
      blockingPct: null,
      level: 'closed',
      label: statusKey === 'unavailable' ? '暂停开放' : '非营业时段',
      displayValue: statusKey === 'unavailable' ? '暂不开放' : '当前闭站',
      shortDisplayValue: statusKey === 'unavailable' ? '暂不开放' : '当前闭站',
      detail: statusKey === 'unavailable' ? '当前站点未对外开放' : '当前时刻不在营业时段内',
    }
  }
  const channels = (typeof effectiveGuns === 'number' && Number.isFinite(effectiveGuns) && effectiveGuns > 0)
    ? effectiveGuns
    : (typeof acGuns === 'number' && Number.isFinite(acGuns) && acGuns > 0 ? acGuns : null)
  if (typeof physLoadPct !== 'number' || !Number.isFinite(physLoadPct) || physLoadPct < 0 || channels === null) {
    return {
      metricKind: 'blocking',
      blockingPct: null,
      level: 'unknown',
      label: '数据待补',
      displayValue: '未知',
      shortDisplayValue: '未知',
      detail: '缺少枪数或运行占用参数',
    }
  }
  const offered = channels * (physLoadPct / 100)
  const prob = computeBlockingProbability(channels, offered)
  const blockingPct = prob !== null ? Number((prob * 100).toFixed(1)) : null
  let level = 'smooth'
  let label = '空位充足'
  if (blockingPct >= 30 || physLoadPct >= 100) {
    level = 'congested'
    label = '满位风险高'
  } else if (blockingPct >= 15 || physLoadPct >= 75) {
    level = 'busy'
    label = '空位偏紧'
  } else if (blockingPct >= 5) {
    level = 'mild'
    label = '轻微紧张'
  }
  const rounded = blockingPct !== null ? Math.round(blockingPct) : null
  return {
    metricKind: 'blocking',
    blockingPct,
    level,
    label,
    displayValue: blockingPct !== null ? `满位风险 ${blockingPct.toFixed(1)}%` : '未知',
    shortDisplayValue: rounded !== null ? `满位 ${rounded}%` : '未知',
    detail: physLoadPct >= 100
      ? '已触及真实上限，建议直接分流至周边空余站'
      : (blockingPct >= 15 ? '慢充周转较慢，建议错峰或优先参考邻站空位' : '当前慢充空位相对充裕'),
  }
}

// 统一三档策略状态（纯中文文案，严禁展示公式字母；支持滞回防抖 previousTier）
export function classifyStationPolicyState({
  planLoadPct = null,
  physLoadPct = null,
  powerLimitFactor = null,
  fullStationSealed = false,
  isOpen = true,
  previousTier = null,
} = {}) {
  if (fullStationSealed) {
    return {
      tier: 'protect',
      label: '满了',
      tone: 'exceed',
      bottleneckLabel: '全站封锁',
      actionText: '全站暂停服务，直接去附近站充',
    }
  }
  if (!isOpen) {
    return {
      tier: 'closed',
      label: '闭站中',
      tone: 'closed',
      bottleneckLabel: '非营业时段',
      actionText: '当前不在营业时间',
    }
  }
  const isPowerLimited = typeof powerLimitFactor === 'number' && Number.isFinite(powerLimitFactor) && powerLimitFactor < 0.999
  if (typeof planLoadPct !== 'number' || !Number.isFinite(planLoadPct)) {
    return {
      tier: 'unknown',
      label: '待补充',
      tone: 'closed',
      bottleneckLabel: '资料不足',
      actionText: '补齐枪数或配电资料后再看',
    }
  }
  const safePhys = typeof physLoadPct === 'number' && Number.isFinite(physLoadPct) ? physLoadPct : null
  const enterProtect = safePhys !== null && safePhys >= POLICY_THRESHOLDS.protectEnterPhysPct
  const stayProtect = previousTier === 'protect' && safePhys !== null && safePhys >= POLICY_THRESHOLDS.protectExitPhysPct
  if (enterProtect || stayProtect) {
    return {
      tier: 'protect',
      label: '满了',
      tone: 'exceed',
      bottleneckLabel: isPowerLimited ? `配电先卡住了（保留 ${Math.round(powerLimitFactor * 100)}%）` : '枪位已顶满',
      actionText: isPowerLimited
        ? '先限流，别再往这导新车，直接推附近还有电的站'
        : '别再往这导新车，直接推附近还有空位的站',
    }
  }
  const enterManage = planLoadPct >= POLICY_THRESHOLDS.manageEnterPlanPct
  const stayManage = previousTier === 'manage' && planLoadPct >= POLICY_THRESHOLDS.manageExitPlanPct
  if (enterManage || stayManage || isPowerLimited) {
    return {
      tier: 'manage',
      label: '有点挤',
      tone: 'caution',
      bottleneckLabel: isPowerLimited ? `配电偏紧（保留 ${Math.round(powerLimitFactor * 100)}%）` : '比平时稳妥线高一点',
      actionText: isPowerLimited
        ? '可以继续充，顺便调峰时电价引导错峰，留意配电上限'
        : '不用停站，可以调价引导错峰，或顺手推荐旁边更空的站',
    }
  }
  return {
    tier: 'normal',
    label: '挺空',
    tone: 'normal',
    bottleneckLabel: '枪位和电都富余',
    actionText: '直接来充就行，不用调控',
  }
}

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
    const stillSmooth = effectiveLoadPct < QUEUE_LOAD_THRESHOLD_PCT && (baseRaw === null || baseRaw <= 0)
    if (stillSmooth) {
      return {
        estimatedMinutes: 0,
        rawEstimatedMinutes: 0,
        queueVehicles: 0,
        isCapped: false,
        isOverloaded: false,
        level: 'smooth',
        label: '降容 · 仍免排队',
        displayValue: '无需排队',
        shortDisplayValue: '免排队',
        detail: `封锁 ${ops.sealedGuns}/${ops.totalGuns} 枪（余 ${availGuns} 枪），有效负荷 ${effectiveLoadPct.toFixed(1)}%，仍可随到随充`,
        eligible: true,
      }
    }
    const baseForScale = baseRaw != null && baseRaw > 0
      ? baseRaw
      : (estimateQueueWaitMinutes({
          isOpen: true,
          statusKey: 'available',
          currentLoadPct: effectiveLoadPct,
          dcGuns: availGuns,
          effectiveGuns: availGuns,
        }).rawEstimatedMinutes ?? 0)
    const rawMinutes = baseForScale > 0
      ? Math.max(baseForScale, baseForScale * factor)
      : Math.max(1, 3 * factor)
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
