// 固定种子、可追踪虚拟代表车 SOC 蒙特卡洛正向模拟引擎（P3，纯 JS 零依赖）
// 职责与严格边界：
// 1. 纯潜在需求引擎：完全不读取 stations / 枪数 / 容量 / 排队等供给侧字段；
// 2. Top-Down 守恒车辆池（默认锚定 2026 魏都区私人纯电 12,906.96 辆），类内按 GFA 占比分配；
// 3. 结合 P2 路网距离、双约束重力转移概率与非齐次马尔可夫 5×5 转移推进虚拟车；
// 4. 每辆虚拟车维护精确 SOC 能量账本（保命底线 + 平滑 (s,S) 触发 + 伯努利抽样 + AC/DC 停留可行性）；
// 5. 跨 M 轮聚合输出 4 本纯需求账（车数/电量/快慢充/枪·分钟）及 P10/P50/P90，单独导出第 1 轮代表车行程卡。

import { DEMAND_ZONE_IDS } from './hex-gfa-dasymetric.mjs'
import { buildNonHomogeneousMarkovMatrix, solveDoublyConstrainedGravity } from './demand-gravity-markov.mjs'
import { PERIOD_EV_OWNER_SCALE } from '../../frontend/src/features/map/models/gridDemand.js'

const PERIODS = ['early_morning', 'morning', 'afternoon', 'night']
const DAY_TYPES = ['weekday', 'weekend']

const TRANSITION_KEY_BY_STEP = [
  'night_to_early_morning',
  'early_morning_to_morning',
  'morning_to_afternoon',
  'afternoon_to_night',
]

// 默认情景假设参数（来源：S04 01表 / EVCIPA 典型区间，显式标明为可辨识性中/低的情景参数）
export const DEFAULT_MC_PARAMS = Object.freeze({
  seed: 20261228,
  replications: 120,
  sampleVehicleScale: 1, // 1 = 每 1 辆真实 EV 对应 1 辆虚拟车；大城市可设 >1 做缩放权重
  basePrivateEvCount: 12906.96, // S04 D01-2026 魏都区私人纯电预测基数
  batteryMeanKwh: 55,
  batteryMinKwh: 38,
  batteryMaxKwh: 75,
  energyKwhPerKmMean: 0.142,
  // 是否启用 S06 分时路速动态能耗修正（true：按 OD 通行速度做物理限幅 U 型修正；false：回退固定 0.142 kWh/km）
  useSpeedAdjustedEnergy: true,
  // 单个 6h 时段内只计一次格间 OD 跳转会低估实际多段往返里程（如市内通勤+接送+办事约 35–42 km/日）
  // 设为情景倍增系数 + 空调/辅机能耗，按典型城市私家 EV 日均里程 35–40 km 锚定并输出实测均值供核验
  intraPeriodMileageScale: 2.6,
  burnInDays: 3, // 预热天数，确保初始 SOC 分布收敛至平稳周期
  socHardFloor: 0.20, // 硬安全底线：SOC ≤ 20% 强制触发充电
  socTriggerCenter: 0.35, // 平滑触发中心（SOC=30% 时约 69% 触发，SOC=35% 时 50%）
  socTriggerSlope: 16,
  socTargetMean: 0.82,
  nonDcVehicleShare: 0.15, // 无直流快充口的微电刚性慢充占比
  acPowerKw: 7,
  acEfficiency: 0.92,
  dcPowerKw: 90,
  dcEfficiency: 0.78,
  handoverMinutes: 5,
  gravityBeta: 0.14,
  traceCount: 60,
})

// S06 分时路速 → 单位里程能耗（kWh/km）U 型物理修正参数（带严格上下限 clamp，防止异常低速或高速发散）：
// - 35 km/h（城区平峰参考车速）对应倍率 1.00（基准 0.142 kWh/km）；
// - <35 km/h 拥堵低速：启停制动与空调/辅机按小时折算抬升单耗（1/v 项），车速钳制不低于 8 km/h；
// - 35–55 km/h 经济巡航窗：平滑小幅回落至 0.96（45 km/h）；
// - >55 km/h 快速路/高速：气动阻力随 (v - 55)² 温和上升，整体倍率严格钳制在 [0.92, 1.25]。
export const SPEED_ENERGY_PARAMS = Object.freeze({
  referenceSpeedKmh: 35,
  cruiseEndSpeedKmh: 55,
  cruiseMinDip: 0.04,
  minSpeedKmh: 8,
  maxSpeedKmh: 110,
  lowSpeedAuxCoeff: 2.2,
  highSpeedAeroCoeff: 0.00009,
  minMultiplier: 0.92,
  maxMultiplier: 1.25,
})

/**
 * 基于 OD 平均通行速度计算速度修正后的单位里程能耗（kWh/km）。
 * 速度缺失或非正时安全回退至 baseEnergyKwhPerKm（倍率 1.0），杜绝 NaN 与发散。
 */
export function computeSpeedAdjustedEnergyKwhPerKm(
  speedKmh,
  baseEnergyKwhPerKm = DEFAULT_MC_PARAMS.energyKwhPerKmMean,
  customParams = null,
) {
  const base = Number(baseEnergyKwhPerKm)
  if (!Number.isFinite(base) || base <= 0) return DEFAULT_MC_PARAMS.energyKwhPerKmMean
  if (typeof speedKmh !== 'number' || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    return base
  }
  const p = customParams ? { ...SPEED_ENERGY_PARAMS, ...customParams } : SPEED_ENERGY_PARAMS
  const v = clamp(speedKmh, p.minSpeedKmh, p.maxSpeedKmh)
  let multiplier = 1
  if (v < p.referenceSpeedKmh) {
    multiplier = 1 + p.lowSpeedAuxCoeff * (1 / v - 1 / p.referenceSpeedKmh)
  } else if (v <= p.cruiseEndSpeedKmh) {
    const span = Math.max(1, p.cruiseEndSpeedKmh - p.referenceSpeedKmh)
    multiplier = 1 - p.cruiseMinDip * Math.sin((Math.PI * (v - p.referenceSpeedKmh)) / span)
  } else {
    const excess = v - p.cruiseEndSpeedKmh
    multiplier = 1 + p.highSpeedAeroCoeff * excess * excess
  }
  return base * clamp(multiplier, p.minMultiplier, p.maxMultiplier)
}

// 不同功能区的私桩拥有/替代能力（仅影响「是否使用公共桩」，与周围有没有公共站无关）
const ZONE_HOME_CHARGER_ELIGIBILITY = Object.freeze({
  residential: 0.58, // 居住区约 58% 私人纯电可走私桩替代（其余约 42% 公共倾向，对齐 S04 q_pub=0.42）
  work: 0.22, // 部分单位内部慢充/专用桩
  commercial: 0.04,
  leisure: 0.05,
  public_service: 0.10,
})

// 不同功能区 × 时段的典型停留时长区间（小时）[min, max]
const DWELL_HOURS_RANGE = Object.freeze({
  residential: {
    early_morning: [4.5, 6.0],
    morning: [1.5, 4.0],
    afternoon: [1.0, 3.0],
    night: [3.5, 6.0],
  },
  work: {
    early_morning: [2.0, 4.5],
    morning: [3.5, 5.5],
    afternoon: [3.0, 5.5],
    night: [1.0, 2.5],
  },
  commercial: {
    early_morning: [0.5, 1.5],
    morning: [0.8, 2.0],
    afternoon: [0.8, 2.2],
    night: [0.8, 2.5],
  },
  leisure: {
    early_morning: [0.5, 1.5],
    morning: [1.0, 2.5],
    afternoon: [1.2, 3.0],
    night: [1.0, 2.8],
  },
  public_service: {
    early_morning: [0.5, 1.5],
    morning: [0.7, 2.0],
    afternoon: [0.7, 2.0],
    night: [0.6, 1.8],
  },
})

// 确定性 PRNG（Mulberry32）：同 seed 保证跨平台、跨运行逐位复现
function createRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v))
}

function buildCdf(probs) {
  const cdf = new Float64Array(probs.length)
  let acc = 0
  for (let i = 0; i < probs.length; i += 1) {
    acc += Math.max(0, probs[i])
    cdf[i] = acc
  }
  if (acc > 0) {
    for (let i = 0; i < cdf.length; i += 1) cdf[i] /= acc
  }
  return cdf
}

function sampleCdfIndex(cdf, u) {
  let lo = 0
  let hi = cdf.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cdf[mid] < u) lo = mid + 1
    else hi = mid
  }
  return lo
}

function quantile(sortedValues, q) {
  const n = sortedValues.length
  if (!n) return 0
  const idx = clamp(q, 0, 1) * (n - 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sortedValues[lo]
  return sortedValues[lo] + (sortedValues[hi] - sortedValues[lo]) * (idx - lo)
}

function computeChargingProbability(soc, dwellHours, nextLegSocNeed, params) {
  // 保命硬底线：若低于硬底线或不足以支撑下一程+安全余量，强制 100% 触发
  if (soc <= params.socHardFloor || soc < nextLegSocNeed + 0.12) {
    return 1.0
  }
  if (soc >= 0.80) return 0.0
  const logistic = 1 / (1 + Math.exp(params.socTriggerSlope * (soc - params.socTriggerCenter)))
  // 长停低谷机会充电轻微增益（不超过 1）
  const dwellBonus = (dwellHours >= 4 && soc <= 0.55) ? 0.08 : 0
  return clamp(logistic + dwellBonus, 0, 1)
}

function getZonePeriodPool(dayType, period, scaleFactor) {
  return DEMAND_ZONE_IDS.map(id => (PERIOD_EV_OWNER_SCALE[id]?.[dayType]?.[period] ?? 0) * scaleFactor)
}

/**
 * 预计算 8 个情景对应的：
 * - 非齐次马尔可夫 5×5 功能区转移概率；
 * - 按 (dayType, period, zone) 的双约束重力跨六边形 destination CDF。
 */
export function buildSpatiotemporalTransitionPlan({
  grids,
  travelMatricesByScenario,
  scaleFactor = 1,
  gravityBeta = DEFAULT_MC_PARAMS.gravityBeta,
}) {
  const n = grids.length
  const plan = {}
  const maxIpfs = { gravityMaxRelError: 0, markovMaxColRelError: 0 }

  for (const dayType of DAY_TYPES) {
    plan[dayType] = {}
    for (let pIdx = 0; pIdx < PERIODS.length; pIdx += 1) {
      const period = PERIODS[pIdx]
      const prevPeriod = PERIODS[(pIdx + PERIODS.length - 1) % PERIODS.length]
      const scenarioKey = `${dayType}_${period}`
      const prevPool = getZonePeriodPool(dayType, prevPeriod, scaleFactor)
      const currPool = getZonePeriodPool(dayType, period, scaleFactor)
      const markov = buildNonHomogeneousMarkovMatrix(prevPool, currPool, TRANSITION_KEY_BY_STEP[pIdx])
      maxIpfs.markovMaxColRelError = Math.max(maxIpfs.markovMaxColRelError, markov.maxColRelError)

      const travel = travelMatricesByScenario[scenarioKey]
      const gravityCdfByZone = []
      for (let z = 0; z < DEMAND_ZONE_IDS.length; z += 1) {
        const zId = DEMAND_ZONE_IDS[z]
        const prevShares = grids.map(g => g.sharesSmoothed[zId] || 0)
        // 为避免目标格与出发格类别不同导致零支撑，按目标类 GFA 份额作吸引 D_j，按上一时段全格加权作 O_i
        const origins = grids.map((g, i) => {
          let sum = 0
          for (let pz = 0; pz < DEMAND_ZONE_IDS.length; pz += 1) {
            const pId = DEMAND_ZONE_IDS[pz]
            sum += prevPool[pz] * (g.sharesSmoothed[pId] || 0) * markov.probs[pz][z]
          }
          return Math.max(0, sum || (prevShares[i] * currPool[z]))
        })
        const destinations = grids.map(g => g.sharesSmoothed[zId] || 0)
        const grav = solveDoublyConstrainedGravity({
          origins,
          destinations,
          costMinutes: travel.minutes,
          beta: gravityBeta,
        })
        maxIpfs.gravityMaxRelError = Math.max(maxIpfs.gravityMaxRelError, grav.maxRelError)
        gravityCdfByZone.push(grav.probs.map(row => buildCdf(row)))
      }

      plan[dayType][period] = {
        scenarioKey,
        currPool,
        markovCdfByZone: markov.probs.map(row => buildCdf(row)),
        markovProbs: markov.probs,
        gravityCdfByZone,
        destInitCdfByZone: DEMAND_ZONE_IDS.map(id => buildCdf(grids.map(g => g.sharesSmoothed[id] || 0))),
      }
    }
  }

  return { plan, maxIpfs }
}

function createEmptyGridAccumulators(numReplications, numGrids) {
  const mk = () => Array.from({ length: numGrids }, () => new Float32Array(numReplications))
  return {
    totalVehicles: mk(),
    dcVehicles: mk(),
    acVehicles: mk(),
    privateVehicles: mk(),
    totalKwh: mk(),
    dcKwh: mk(),
    acKwh: mk(),
    gunMinutes: mk(),
    dcGunMinutes: mk(),
    acGunMinutes: mk(),
    stayVehicles: mk(),
  }
}

/**
 * 运行固定种子、可追踪虚拟代表车 SOC 蒙特卡洛正向模拟（纯潜在需求，零站点依赖）。
 */
export function runDemandSocMonteCarlo({
  grids,
  travelMatricesByScenario,
  evTotalVehicles = null,
  params: userParams = {},
}) {
  const params = { ...DEFAULT_MC_PARAMS, ...userParams }
  const scaleFactor = (typeof evTotalVehicles === 'number' && Number.isFinite(evTotalVehicles) && evTotalVehicles > 0)
    ? evTotalVehicles / 13311.1
    : 1
  const totalRealVehicles = Math.round(params.basePrivateEvCount * scaleFactor)
  const agentWeight = Math.max(1, Number(params.sampleVehicleScale) || 1)
  const numAgents = Math.max(1, Math.round(totalRealVehicles / agentWeight))
  const numReplications = Math.max(10, Math.round(params.replications))
  const numGrids = grids.length

  const { plan, maxIpfs } = buildSpatiotemporalTransitionPlan({
    grids,
    travelMatricesByScenario,
    scaleFactor,
    gravityBeta: params.gravityBeta,
  })

  // 预分配 8 情景的跨轮聚合矩阵
  const accByScenario = {}
  for (const d of DAY_TYPES) {
    for (const p of PERIODS) {
      accByScenario[`${d}_${p}`] = createEmptyGridAccumulators(numReplications, numGrids)
    }
  }

  // 能量、车辆与物理诊断统计
  let worstEnergyRelError = 0
  let worstVehicleDiff = 0
  let socBoundsViolations = 0
  let diagWdDriveKmSum = 0
  let diagWdDriveKwhSum = 0
  let diagWdChargesSum = 0
  let diagWeDriveKmSum = 0
  let diagWeDriveKwhSum = 0
  let diagWeChargesSum = 0
  let diagStartSocSum = 0
  let diagStartSocCnt = 0
  const diagScenarioDrive = Object.fromEntries(
    DAY_TYPES.flatMap(d => PERIODS.map(p => [`${d}_${p}`, { kmSum: 0, kwhSum: 0, speedKmSum: 0 }])),
  )
  let sampleTraces = []

  // 单轮模拟使用独立派生种子，保证整体严格可复现
  const acEffKw = params.acPowerKw * params.acEfficiency
  const dcEffKw = params.dcPowerKw * params.dcEfficiency
  const mileageScale = Math.max(1, Number(params.intraPeriodMileageScale) || 1)
  const burnInDays = Math.max(1, Math.round(Number(params.burnInDays) || 3))
  const useSpeedAdjustedEnergy = params.useSpeedAdjustedEnergy !== false

  for (let rep = 0; rep < numReplications; rep += 1) {
    const rng = createRng((params.seed + rep * 2654435761) >>> 0)
    const captureTraces = rep === 0 && params.traceCount > 0

    // 初始化虚拟车队（以工作日前一晚作为起点，使首步 night→early_morning 严格衔接；随后跑 1 天 burn-in）
    const initPlan = plan.weekday.night
    const initZoneCdf = buildCdf(initPlan.currPool)

    const agentHex = new Int32Array(numAgents)
    const agentHomeHex = new Int32Array(numAgents)
    const agentWorkHex = new Int32Array(numAgents)
    const agentZone = new Uint8Array(numAgents)
    const agentBattery = new Float64Array(numAgents)
    const agentSoc = new Float64Array(numAgents)
    const agentDcCapable = new Uint8Array(numAgents)
    const agentHasHomeCharger = new Uint8Array(numAgents)

    // 每轮独立为每辆代表车锁定家庭六边形与工作六边形，避免同车跨时段回家换小区、上班换写字楼
    const homeInitCdf = initPlan.destInitCdfByZone[0]
    const workGravityCdfByHome = plan.weekday.morning.gravityCdfByZone[1]

    let repInitEnergy = 0
    for (let a = 0; a < numAgents; a += 1) {
      const z = sampleCdfIndex(initZoneCdf, rng())
      const homeH = sampleCdfIndex(homeInitCdf, rng())
      const workH = sampleCdfIndex(workGravityCdfByHome[homeH], rng())
      let h
      if (z === 0) {
        h = homeH
      } else if (z === 1) {
        h = workH
      } else {
        h = sampleCdfIndex(initPlan.destInitCdfByZone[z], rng())
      }
      const bat = params.batteryMinKwh + rng() * (params.batteryMaxKwh - params.batteryMinKwh)
      const soc = clamp(0.32 + rng() * 0.50, 0.15, 0.90)
      agentZone[a] = z
      agentHex[a] = h
      agentHomeHex[a] = homeH
      agentWorkHex[a] = workH
      agentBattery[a] = bat
      agentSoc[a] = soc
      agentDcCapable[a] = rng() >= params.nonDcVehicleShare ? 1 : 0
      agentHasHomeCharger[a] = rng() < ZONE_HOME_CHARGER_ELIGIBILITY.residential ? 1 : 0
      repInitEnergy += bat * soc
    }

    // 抽样追踪第 1 轮典型车行程卡（分散下标保证覆盖不同初始功能区）
    const traceIndexSet = new Set()
    const traceMap = new Map()
    if (captureTraces) {
      const step = Math.max(1, Math.floor(numAgents / params.traceCount))
      for (let idx = 0; idx < numAgents && traceIndexSet.size < params.traceCount; idx += step) {
        traceIndexSet.add(idx)
        traceMap.set(idx, {
          vehicleId: `V${String(idx + 1).padStart(5, '0')}`,
          homeHex: grids[agentHomeHex[idx]].gridId,
          workHex: grids[agentWorkHex[idx]].gridId,
          batteryKwh: Number(agentBattery[idx].toFixed(1)),
          dcCapable: Boolean(agentDcCapable[idx]),
          hasHomeCharger: Boolean(agentHasHomeCharger[idx]),
          steps: [],
        })
      }
    }

    let totalDriveKwh = 0
    let totalChargeKwh = 0

    // 运行序列：分别为工作日与周末独立做 burnInDays 天预热，确保两者都处于稳态周期
    const runDays = []
    for (let b = 0; b < burnInDays; b += 1) runDays.push({ dayType: 'weekday', record: false })
    runDays.push({ dayType: 'weekday', record: true })
    for (let b = 0; b < burnInDays; b += 1) runDays.push({ dayType: 'weekend', record: false })
    runDays.push({ dayType: 'weekend', record: true })

    for (const { dayType, record } of runDays) {
      for (let pIdx = 0; pIdx < PERIODS.length; pIdx += 1) {
        const period = PERIODS[pIdx]
        const scenarioKey = `${dayType}_${period}`
        const stepPlan = plan[dayType][period]
        const travelMat = travelMatricesByScenario[scenarioKey]
        const kmMat = travelMat.km
        const minMat = travelMat.minutes
        const speedMat = travelMat.speedKmh || null
        const scenarioFallbackSpeed = Number.isFinite(travelMat.avgRoadSpeedKmh) && travelMat.avgRoadSpeedKmh > 0
          ? travelMat.avgRoadSpeedKmh
          : SPEED_ENERGY_PARAMS.referenceSpeedKmh
        const acc = record ? accByScenario[scenarioKey] : null
        const scDiag = record ? diagScenarioDrive[scenarioKey] : null

        for (let a = 0; a < numAgents; a += 1) {
          const prevZ = agentZone[a]
          const prevH = agentHex[a]
          const nextZ = sampleCdfIndex(stepPlan.markovCdfByZone[prevZ], rng())
          let nextH
          if (nextZ === 0) {
            nextH = agentHomeHex[a]
          } else if (nextZ === 1) {
            nextH = agentWorkHex[a]
          } else {
            nextH = sampleCdfIndex(stepPlan.gravityCdfByZone[nextZ][prevH], rng())
          }
          const rawOdKm = kmMat[prevH][nextH]
          // 解析该 OD 对在 S06 当前情景下的平均通行速度（km/h）；缺 speedKmh 矩阵时由距离/耗时推算，同格短途使用情景均速
          let odSpeedKmh = speedMat ? Number(speedMat[prevH]?.[nextH]) : NaN
          if (!Number.isFinite(odSpeedKmh) || odSpeedKmh <= 0) {
            const rawOdMin = minMat?.[prevH]?.[nextH]
            odSpeedKmh = (prevH !== nextH && rawOdKm > 0 && rawOdMin > 0)
              ? (rawOdKm / (rawOdMin / 60))
              : scenarioFallbackSpeed
          }
          // 周末出行略高于工作日（参考 S04 f_we/f_wd = 1.08）
          const dayMileageFactor = dayType === 'weekend' ? 1.08 : 1.0
          const driveKm = rawOdKm * mileageScale * dayMileageFactor
          const bat = agentBattery[a]
          const unitEnergyKwhPerKm = useSpeedAdjustedEnergy
            ? computeSpeedAdjustedEnergyKwhPerKm(odSpeedKmh, params.energyKwhPerKmMean)
            : params.energyKwhPerKmMean
          // 严格按「实际驱动 + 充电能量」更新，避免 Float32 截断或误差
          const energyUsed = driveKm * unitEnergyKwhPerKm
          if (record) {
            if (dayType === 'weekday') {
              diagWdDriveKmSum += driveKm
              diagWdDriveKwhSum += energyUsed
            } else {
              diagWeDriveKmSum += driveKm
              diagWeDriveKwhSum += energyUsed
            }
            scDiag.kmSum += driveKm
            scDiag.kwhSum += energyUsed
            scDiag.speedKmSum += odSpeedKmh * driveKm
          }
          const socBeforeDrive = agentSoc[a]
          const socAfterDrive = socBeforeDrive - energyUsed / bat
          // 物理下界保护：记录实际消耗（若已触及 0 电量则只记到实际耗完）
          const actualDriveKwh = socAfterDrive >= 0 ? energyUsed : socBeforeDrive * bat
          let soc = Math.max(0, socAfterDrive)
          totalDriveKwh += actualDriveKwh

          const zId = DEMAND_ZONE_IDS[nextZ]
          const [dMin, dMax] = DWELL_HOURS_RANGE[zId][period]
          const dwellHours = dMin + rng() * (dMax - dMin)

          // 下一程预留电量估算（典型市内 8km 折算，跟随当前单耗口径）
          const nextLegSocNeed = (8 * unitEnergyKwhPerKm) / bat
          const pCharge = computeChargingProbability(soc, dwellHours, nextLegSocNeed, params)
          const roll = rng()
          const willCharge = roll < pCharge

          let action = 'skip'
          let channel = null
          let chargeKwh = 0
          let gunMin = 0

          if (willCharge) {
            const targetSoc = clamp(params.socTargetMean + (rng() - 0.5) * 0.08, 0.72, 0.92)
            const needKwh = Math.max(0, (targetSoc - soc) * bat)
            if (needKwh > 0.5) {
              if (record) {
                if (dayType === 'weekday') diagWdChargesSum += 1
                else diagWeChargesSum += 1
                diagStartSocSum += soc
                diagStartSocCnt += 1
              }
              // 区分私桩与公共桩：不看周围有没有公共充电站
              const privateEligible = (
                (nextZ === 0 && agentHasHomeCharger[a] === 1 && dwellHours >= 3.0)
                || (nextZ !== 0 && rng() < ZONE_HOME_CHARGER_ELIGIBILITY[zId])
              )
              if (privateEligible) {
                action = 'private_charge'
                channel = 'private'
                chargeKwh = needKwh
                gunMin = (chargeKwh / acEffKw) * 60 + params.handoverMinutes
                if (acc) acc.privateVehicles[nextH][rep] += agentWeight
              } else {
                action = 'public_charge'
                // 快慢充选择：硬件兜底(无快充口微电) + 停留时长物理可行性 + 地点与时段
                const acRequiredHours = needKwh / acEffKw
                const acFavorableLocation = nextZ === 0 || (nextZ === 1 && dwellHours >= 3.5)
                const chooseAc = agentDcCapable[a] === 0 || (acFavorableLocation && acRequiredHours <= dwellHours * 0.92)
                channel = chooseAc ? 'ac' : 'dc'
                chargeKwh = needKwh
                const effKw = chooseAc ? acEffKw : dcEffKw
                gunMin = (chargeKwh / effKw) * 60 + params.handoverMinutes

                if (acc) {
                  acc.totalVehicles[nextH][rep] += agentWeight
                  acc.totalKwh[nextH][rep] += chargeKwh * agentWeight
                  acc.gunMinutes[nextH][rep] += gunMin * agentWeight
                  if (chooseAc) {
                    acc.acVehicles[nextH][rep] += agentWeight
                    acc.acKwh[nextH][rep] += chargeKwh * agentWeight
                    acc.acGunMinutes[nextH][rep] += gunMin * agentWeight
                  } else {
                    acc.dcVehicles[nextH][rep] += agentWeight
                    acc.dcKwh[nextH][rep] += chargeKwh * agentWeight
                    acc.dcGunMinutes[nextH][rep] += gunMin * agentWeight
                  }
                }
              }
              soc = Math.min(1, soc + chargeKwh / bat)
              totalChargeKwh += chargeKwh
            }
          }

          if (soc < -1e-9 || soc > 1 + 1e-9) socBoundsViolations += 1
          agentZone[a] = nextZ
          agentHex[a] = nextH
          agentSoc[a] = soc

          if (acc) acc.stayVehicles[nextH][rep] += agentWeight

          if (captureTraces && record && traceIndexSet.has(a)) {
            traceMap.get(a).steps.push({
              scenario: scenarioKey,
              fromHex: grids[prevH].gridId,
              toHex: grids[nextH].gridId,
              zone: zId,
              driveKm: Number(driveKm.toFixed(2)),
              avgSpeedKmh: Number(odSpeedKmh.toFixed(1)),
              unitEnergyKwhPerKm: Number(unitEnergyKwhPerKm.toFixed(4)),
              socBeforePct: Number((socBeforeDrive * 100).toFixed(1)),
              socAfterDrivePct: Number(Math.max(0, socAfterDrive * 100).toFixed(1)),
              dwellHours: Number(dwellHours.toFixed(2)),
              triggerProb: Number(pCharge.toFixed(3)),
              roll: Number(roll.toFixed(3)),
              action,
              channel,
              chargeKwh: Number(chargeKwh.toFixed(2)),
              socEndPct: Number((soc * 100).toFixed(1)),
            })
          }
        }

        if (acc) {
          let staySum = 0
          for (let h = 0; h < numGrids; h += 1) staySum += acc.stayVehicles[h][rep]
          worstVehicleDiff = Math.max(worstVehicleDiff, Math.abs(staySum - numAgents * agentWeight))
        }
      }
    }

    let repFinalEnergy = 0
    for (let a = 0; a < numAgents; a += 1) repFinalEnergy += agentBattery[a] * agentSoc[a]
    const lhs = totalChargeKwh
    const rhs = totalDriveKwh + (repFinalEnergy - repInitEnergy)
    const eRelErr = Math.abs(lhs - rhs) / Math.max(1, totalDriveKwh, totalChargeKwh)
    worstEnergyRelError = Math.max(worstEnergyRelError, eRelErr)

    if (captureTraces) {
      sampleTraces = [...traceMap.values()]
    }
  }

  // 跨 8 情景计算每个网格的 P10/P50/P90 与均值，并求共同峰值用于 0~100 相对热度指数
  let globalPeakP50 = 0
  const scenarios = {}
  const summarize = arr => {
    const sorted = Float32Array.from(arr).sort()
    let sum = 0
    for (let i = 0; i < sorted.length; i += 1) sum += sorted[i]
    return {
      mean: sum / sorted.length,
      p10: quantile(sorted, 0.1),
      p50: quantile(sorted, 0.5),
      p90: quantile(sorted, 0.9),
    }
  }

  for (const dayType of DAY_TYPES) {
    for (const period of PERIODS) {
      const key = `${dayType}_${period}`
      const acc = accByScenario[key]
      const rows = []
      let sumTotalP50 = 0
      let sumDcP50 = 0
      let sumAcP50 = 0
      let sumKwhP50 = 0
      let sumGunMinP50 = 0

      for (let h = 0; h < numGrids; h += 1) {
        const g = grids[h]
        const totS = summarize(acc.totalVehicles[h])
        const dcS = summarize(acc.dcVehicles[h])
        const acS = summarize(acc.acVehicles[h])
        const kwhS = summarize(acc.totalKwh[h])
        const dcKwhS = summarize(acc.dcKwh[h])
        const acKwhS = summarize(acc.acKwh[h])
        const gmS = summarize(acc.gunMinutes[h])
        const stayS = summarize(acc.stayVehicles[h])
        const privS = summarize(acc.privateVehicles[h])

        // 严格守恒拆分：按 mean 比例拆 P50 总量，保证 dcDemandVehicles + acDemandVehicles === estimatedChargingVehicles
        const meanSum = dcS.mean + acS.mean
        const dcShare = meanSum > 0 ? dcS.mean / meanSum : 0
        const estTotal = Number(totS.p50.toFixed(4))
        const estDc = Number((estTotal * dcShare).toFixed(4))
        const estAc = Number((estTotal - estDc).toFixed(4))

        // P90 保守档同步守恒拆分
        const p90Total = Number(totS.p90.toFixed(4))
        const p90Dc = Number((p90Total * dcShare).toFixed(4))
        const p90Ac = Number((p90Total - p90Dc).toFixed(4))

        globalPeakP50 = Math.max(globalPeakP50, estTotal)
        sumTotalP50 += estTotal
        sumDcP50 += estDc
        sumAcP50 += estAc
        sumKwhP50 += kwhS.p50
        sumGunMinP50 += gmS.p50

        rows.push({
          gridId: g.gridId,
          centerLng: g.centerLng,
          centerLat: g.centerLat,
          estimatedChargingVehicles: estTotal,
          dcDemandVehicles: estDc,
          acDemandVehicles: estAc,
          dcDemandSharePct: estTotal > 0 ? Number(((estDc / estTotal) * 100).toFixed(1)) : null,
          acDemandSharePct: estTotal > 0 ? Number(((estAc / estTotal) * 100).toFixed(1)) : null,
          meanVehicles: Number(totS.mean.toFixed(4)),
          p10Vehicles: Number(totS.p10.toFixed(4)),
          p50Vehicles: estTotal,
          p90Vehicles: p90Total,
          p90DcVehicles: p90Dc,
          p90AcVehicles: p90Ac,
          privateChargingVehiclesP50: Number(privS.p50.toFixed(4)),
          stayVehiclesP50: Number(stayS.p50.toFixed(2)),
          energyKwhP50: Number(kwhS.p50.toFixed(2)),
          energyKwhP90: Number(kwhS.p90.toFixed(2)),
          dcEnergyKwhP50: Number(dcKwhS.p50.toFixed(2)),
          acEnergyKwhP50: Number(acKwhS.p50.toFixed(2)),
          gunMinutesP50: Number(gmS.p50.toFixed(1)),
          gunMinutesP90: Number(gmS.p90.toFixed(1)),
          gfaShares: g.sharesSmoothed,
          totalGfa: Number(g.totalGfaSmoothed.toFixed(1)),
        })
      }

      const scDrive = diagScenarioDrive[key]
      const scAvgEnergy = scDrive && scDrive.kmSum > 0
        ? Number((scDrive.kwhSum / scDrive.kmSum).toFixed(4))
        : params.energyKwhPerKmMean
      const scAvgSpeed = scDrive && scDrive.kmSum > 0
        ? Number((scDrive.speedKmSum / scDrive.kmSum).toFixed(2))
        : null

      scenarios[key] = {
        scenarioKey: key,
        dayType,
        timePeriod: period,
        totals: {
          chargingVehiclesP50: Number(sumTotalP50.toFixed(2)),
          dcVehiclesP50: Number(sumDcP50.toFixed(2)),
          acVehiclesP50: Number(sumAcP50.toFixed(2)),
          energyKwhP50: Number(sumKwhP50.toFixed(1)),
          gunMinutesP50: Number(sumGunMinP50.toFixed(0)),
          avgEnergyKwhPerKm: scAvgEnergy,
          avgSpeedKmh: scAvgSpeed,
        },
        grids: rows,
      }
    }
  }

  // 统一写入跨 8 情景共同峰值归一化的 demandIndex 与 demandRank（与 gridDemand.js 完全同口径）
  for (const sc of Object.values(scenarios)) {
    const ranked = [...sc.grids].sort((a, b) => b.estimatedChargingVehicles - a.estimatedChargingVehicles)
    let rank = 0
    let prev = null
    for (let i = 0; i < ranked.length; i += 1) {
      if (ranked[i].estimatedChargingVehicles !== prev) {
        rank = i + 1
        prev = ranked[i].estimatedChargingVehicles
      }
      ranked[i].demandRank = rank
      ranked[i].demandIndex = globalPeakP50 > 0
        ? Number(((ranked[i].estimatedChargingVehicles / globalPeakP50) * 100).toFixed(2))
        : 0
    }
    const meanIdx = ranked.reduce((s, r) => s + r.demandIndex, 0) / Math.max(1, ranked.length)
    sc.districtMeanIndex = Number(meanIdx.toFixed(1))
    sc.globalPeakP50 = Number(globalPeakP50.toFixed(4))
  }

  const maxDcAcDiff = Math.max(
    ...Object.values(scenarios).flatMap(sc => sc.grids.map(
      g => Math.abs((g.dcDemandVehicles + g.acDemandVehicles) - g.estimatedChargingVehicles),
    )),
  )

  const denomAgents = numReplications * numAgents
  const totalDiagKm = diagWdDriveKmSum + diagWeDriveKmSum
  const totalDiagKwh = diagWdDriveKwhSum + diagWeDriveKwhSum
  const diagnostics = {
    useSpeedAdjustedEnergy,
    baseEnergyKwhPerKm: params.energyKwhPerKmMean,
    actualAvgEnergyKwhPerKm: totalDiagKm > 0 ? Number((totalDiagKwh / totalDiagKm).toFixed(4)) : params.energyKwhPerKmMean,
    weekdayAvgEnergyKwhPerKm: diagWdDriveKmSum > 0 ? Number((diagWdDriveKwhSum / diagWdDriveKmSum).toFixed(4)) : params.energyKwhPerKmMean,
    weekendAvgEnergyKwhPerKm: diagWeDriveKmSum > 0 ? Number((diagWeDriveKwhSum / diagWeDriveKmSum).toFixed(4)) : params.energyKwhPerKmMean,
    weekdayAvgDailyDriveKm: Number((diagWdDriveKmSum / denomAgents).toFixed(2)),
    weekendAvgDailyDriveKm: Number((diagWeDriveKmSum / denomAgents).toFixed(2)),
    weekdayChargesPerCarDay: Number((diagWdChargesSum / denomAgents).toFixed(4)),
    weekendChargesPerCarDay: Number((diagWeChargesSum / denomAgents).toFixed(4)),
    avgChargeStartSocPct: diagStartSocCnt > 0 ? Number(((diagStartSocSum / diagStartSocCnt) * 100).toFixed(1)) : null,
  }

  return {
    params,
    numAgents,
    agentWeight,
    totalRealVehicles,
    globalPeakP50: Number(globalPeakP50.toFixed(4)),
    diagnostics,
    assertions: {
      vehicleConservationDiff: worstVehicleDiff,
      energyMaxRelError: worstEnergyRelError,
      socBoundsViolations,
      maxDcAcDiff,
      gravityMaxRelError: maxIpfs.gravityMaxRelError,
      markovMaxColRelError: maxIpfs.markovMaxColRelError,
      passed: (
        worstVehicleDiff === 0
        && worstEnergyRelError < 1e-6
        && socBoundsViolations === 0
        && maxDcAcDiff < 1e-3
        && maxIpfs.gravityMaxRelError < 1e-6
        && maxIpfs.markovMaxColRelError < 1e-6
      ),
    },
    scenarios,
    sampleTraces,
  }
}
