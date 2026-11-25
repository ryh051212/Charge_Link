import crypto from 'node:crypto'

// 魏都区多源融合路网速度规划与拥堵情景纯计算模型：
// 1. 以 OSM 道路等级、实采限速 maxspeed、车道数 lanes 与匝道标签为基础；
// 2. 结合国家规范（CJJ 37-2012《城市道路工程设计规范》、《道路交通安全法实施条例》第45条）
//    与许昌市政府/交管公开资料（天宝路/文峰路/魏文路绿波带、七一路/老城区/商圈堵点、医院学校节点）；
// 3. 结合高德《中国主要城市交通分析报告》TTI 拥堵延时指数分级标准及本地高德 POI/公交站/停车场空间密度，
//    生成覆盖 8 个「日型 × 时段」情景的路网速度与拥堵标注（显式标明为多源标定情景，非实时遥测）。

export const ROAD_SPEED_SCENARIO_VERSION = 'S06_road_speed_20261124'

export const SCENARIO_DEFINITIONS = [
  { key: 'weekday_early_morning', dayType: 'weekday', timePeriod: 'early_morning', label: '工作日凌晨 · 02:00' },
  { key: 'weekday_morning', dayType: 'weekday', timePeriod: 'morning', label: '工作日早高峰 · 09:00' },
  { key: 'weekday_afternoon', dayType: 'weekday', timePeriod: 'afternoon', label: '工作日午后平峰 · 15:00' },
  { key: 'weekday_night', dayType: 'weekday', timePeriod: 'night', label: '工作日晚高峰 · 20:00' },
  { key: 'weekend_early_morning', dayType: 'weekend', timePeriod: 'early_morning', label: '周末凌晨 · 02:00' },
  { key: 'weekend_morning', dayType: 'weekend', timePeriod: 'morning', label: '周末早间平峰 · 09:00' },
  { key: 'weekend_afternoon', dayType: 'weekend', timePeriod: 'afternoon', label: '周末出行高峰 · 15:00' },
  { key: 'weekend_night', dayType: 'weekend', timePeriod: 'night', label: '周末晚间平峰 · 20:00' },
]

// 道路等级规划参数表（参考 CJJ 37-2012 设计速度与《道路交通安全法实施条例》第45条）
export const ROAD_CLASS_PLANNING_SPECS = {
  motorway: {
    labelZh: '高速公路',
    cjj37DesignKmh: '80–120',
    legalCapKmh: 100,
    baseFreeFlowKmh: 80,
    tier: 'express',
  },
  trunk: {
    labelZh: '城市快速路 / 国省干线',
    cjj37DesignKmh: '60–80',
    legalCapKmh: 70,
    baseFreeFlowKmh: 58,
    tier: 'express',
  },
  primary: {
    labelZh: '城市主干路',
    cjj37DesignKmh: '40–60',
    legalCapKmh: 60,
    baseFreeFlowKmh: 46,
    tier: 'arterial',
  },
  secondary: {
    labelZh: '城市次干路',
    cjj37DesignKmh: '30–50',
    legalCapKmh: 50,
    baseFreeFlowKmh: 38,
    tier: 'secondary',
  },
  tertiary: {
    labelZh: '支路 / 集散道路',
    cjj37DesignKmh: '20–40',
    legalCapKmh: 35,
    baseFreeFlowKmh: 30,
    tier: 'local',
  },
  unclassified: {
    labelZh: '一般城镇道路',
    cjj37DesignKmh: '20–30',
    legalCapKmh: 30,
    baseFreeFlowKmh: 24,
    tier: 'local',
  },
  residential: {
    labelZh: '居住区内部道路',
    cjj37DesignKmh: '15–20',
    legalCapKmh: 30,
    baseFreeFlowKmh: 20,
    tier: 'local',
  },
  service: {
    labelZh: '场站 / 街坊通道',
    cjj37DesignKmh: '10–20',
    legalCapKmh: 20,
    baseFreeFlowKmh: 15,
    tier: 'local',
  },
  living_street: {
    labelZh: '生活慢行街',
    cjj37DesignKmh: '10–15',
    legalCapKmh: 20,
    baseFreeFlowKmh: 12,
    tier: 'local',
  },
  road: {
    labelZh: '未定级可通行道路',
    cjj37DesignKmh: '20–30',
    legalCapKmh: 30,
    baseFreeFlowKmh: 22,
    tier: 'local',
  },
}

// 高德《中国主要城市交通分析报告》四级拥堵延时指数（TTI）标准
export const AMAP_TTI_LEVELS = {
  smooth: { key: 'smooth', label: '畅通', maxTti: 1.4, color: '#10b981' },
  slow: { key: 'slow', label: '缓行', maxTti: 1.9, color: '#f59e0b' },
  congested: { key: 'congested', label: '拥堵', maxTti: 3.9, color: '#ef4444' },
  severe: { key: 'severe', label: '严重拥堵', maxTti: Infinity, color: '#991b1b' },
}

// 许昌市政府/交管公开资料整理的路网治理特征（与真实道路名匹配）
const GOV_GREEN_WAVE_PATTERNS = [/天宝/, /文峰(?!.*地下通道)/, /魏文/]
const GOV_COMMERCIAL_BOTTLENECK_PATTERNS = [/七一/, /建设路/, /东大街/, /西大街/, /南大街/, /北大街/, /春秋/, /察院/]
const GOV_COMMUTER_ARTERIAL_PATTERNS = [/许继大道/, /八一/, /莲城大道/, /建安大道/, /颍昌/, /五一/, /前进路/, /劳动路/, /解放路/, /新兴/]
const GOV_HOSPITAL_SCHOOL_PATTERNS = [/华佗路/, /学院北路/, /学院路/, /鹿鸣/]

// 基础分时拥堵延时基线（按道路层级 × 8 个情景），再叠加政府规则与高德空间摩擦
const BASE_TTI_BY_SCENARIO_AND_TIER = {
  weekday_early_morning: { express: 1.0, arterial: 1.02, secondary: 1.03, local: 1.02 },
  weekday_morning: { express: 1.18, arterial: 1.42, secondary: 1.38, local: 1.24 },
  weekday_afternoon: { express: 1.08, arterial: 1.22, secondary: 1.20, local: 1.12 },
  weekday_night: { express: 1.16, arterial: 1.40, secondary: 1.35, local: 1.22 },
  weekend_early_morning: { express: 1.0, arterial: 1.01, secondary: 1.02, local: 1.01 },
  weekend_morning: { express: 1.06, arterial: 1.16, secondary: 1.15, local: 1.10 },
  weekend_afternoon: { express: 1.12, arterial: 1.34, secondary: 1.30, local: 1.20 },
  weekend_night: { express: 1.08, arterial: 1.24, secondary: 1.22, local: 1.14 },
}

export function roundTo(value, digits = 2) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

// 基于 SHA-256 的 [-1, 1] 确定性微扰，保证同一路网重复运行完全可复现
function deterministicSignedUnit(seedKey) {
  const hash = crypto.createHash('sha256').update(String(seedKey)).digest()
  return (hash.readUInt32BE(0) / 0xffffffff) * 2 - 1
}

export function normalizeBaseHighway(highway) {
  if (typeof highway !== 'string') return ''
  return highway.replace(/_link$/, '')
}

export function isRoutableHighway(highway) {
  const base = normalizeBaseHighway(highway)
  return Boolean(ROAD_CLASS_PLANNING_SPECS[base])
}

export function parseOsmMaxspeedKmh(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null
  const text = String(rawValue).trim()
  const firstSegment = text.split(/[;|]/)[0].trim()
  const match = firstSegment.match(/(\d+(?:\.\d+)?)/)
  if (!match) return null
  const num = Number(match[1])
  return Number.isFinite(num) && num > 0 && num <= 140 ? num : null
}

export function parseOsmLanes(rawValue) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null
  const text = String(rawValue).trim().split(/[;|]/)[0]
  const num = Number(text)
  return Number.isInteger(num) && num > 0 && num <= 12 ? num : null
}

// 依据 CJJ 37-2012、《道路交通安全法实施条例》第45条及 OSM 实采标签确定自由流基准速度（km/h）
export function computeFreeFlowSpeedKmh({ highway, maxspeed = null, lanes = null } = {}) {
  const rawHighway = String(highway || '')
  const baseHighway = normalizeBaseHighway(rawHighway)
  const spec = ROAD_CLASS_PLANNING_SPECS[baseHighway]
  if (!spec) {
    return null
  }

  let speed = spec.baseFreeFlowKmh
  const laneCount = parseOsmLanes(lanes)
  const parsedMaxspeedKmh = parseOsmMaxspeedKmh(maxspeed)
  const isLink = rawHighway.endsWith('_link')

  // 车道数修正：三车道及以上干道略快，单车道受对向/非机动车干扰略降且受法定 50 km/h 约束
  if (laneCount !== null) {
    if (laneCount >= 3 && (baseHighway === 'trunk' || baseHighway === 'primary' || baseHighway === 'secondary')) {
      speed += 2
    } else if (laneCount === 1 && (baseHighway === 'primary' || baseHighway === 'secondary')) {
      speed = Math.min(speed - 4, 42)
    }
  }

  if (isLink) {
    speed = Math.min(speed, 30)
  }

  speed = Math.min(speed, spec.legalCapKmh)
  let basis = `CJJ37(${spec.cjj37DesignKmh})与道交法兜底(${spec.legalCapKmh}km/h)`
  if (parsedMaxspeedKmh !== null) {
    speed = Math.min(speed, parsedMaxspeedKmh)
    basis = `OSM实采限速(${parsedMaxspeedKmh}km/h)+${basis}`
  }

  return {
    baseHighway,
    tier: spec.tier,
    labelZh: spec.labelZh,
    isLink,
    laneCount,
    parsedMaxspeedKmh,
    freeFlowKmh: roundTo(Math.max(8, speed), 1),
    speedBasis: basis,
  }
}

// 匹配许昌市政府/交管公开的道路运行治理台账
export function matchGovernmentCorridorRule(roadName = '') {
  const safeName = String(roadName || '').trim()
  const tags = []
  if (!safeName) {
    return {
      isGreenWave: false,
      isCommercialBottleneck: false,
      isCommuterArterial: false,
      isHospitalSchoolNode: false,
      govTags: tags,
    }
  }

  const isGreenWave = GOV_GREEN_WAVE_PATTERNS.some(re => re.test(safeName))
  const isCommercialBottleneck = GOV_COMMERCIAL_BOTTLENECK_PATTERNS.some(re => re.test(safeName))
  const isCommuterArterial = GOV_COMMUTER_ARTERIAL_PATTERNS.some(re => re.test(safeName))
  const isHospitalSchoolNode = GOV_HOSPITAL_SCHOOL_PATTERNS.some(re => re.test(safeName))

  if (isGreenWave) tags.push('政府绿波带协调')
  if (isCommercialBottleneck) tags.push('老城/商圈治堵节点')
  if (isCommuterArterial) tags.push('中心城区通勤主干道')
  if (isHospitalSchoolNode) tags.push('医院/学校一校一策节点')

  return {
    isGreenWave,
    isCommercialBottleneck,
    isCommuterArterial,
    isHospitalSchoolNode,
    govTags: tags,
  }
}

// 将道路 250m 缓冲内高德 POI 与公交/停车场计数归一化为 [0, 1] 空间摩擦指标
export function computeAmapFrictionProfile(counts = {}) {
  const commercial = Number(counts.commercial || 0)
  const work = Number(counts.work || 0)
  const residential = Number(counts.residential || 0)
  const publicService = Number(counts.public_service || 0)
  const leisure = Number(counts.leisure || 0)
  const busStops = Number(counts.busStops || 0)
  const parkingLots = Number(counts.parkingLots || 0)
  const govOrPolice = Number(counts.govOrPolice || 0)

  // 采用饱和函数 1 - exp(-x / scale) 避免极值个别节点把指数推爆
  const commercialFriction = roundTo(1 - Math.exp(-(commercial * 0.8 + leisure * 0.4 + parkingLots * 1.1) / 8), 3)
  const commuteFriction = roundTo(1 - Math.exp(-(work * 0.7 + govOrPolice * 1.0 + publicService * 0.6 + busStops * 1.2) / 10), 3)
  const curbFriction = roundTo(1 - Math.exp(-(busStops * 1.3 + parkingLots * 1.2 + residential * 0.35) / 8), 3)

  return {
    commercialFriction,
    commuteFriction,
    curbFriction,
    rawCounts: {
      commercial,
      work,
      residential,
      publicService,
      leisure,
      busStops,
      parkingLots,
      govOrPolice,
    },
  }
}

export function classifyAmapTti(tti) {
  const val = Number(tti)
  if (!Number.isFinite(val) || val <= AMAP_TTI_LEVELS.smooth.maxTti) return AMAP_TTI_LEVELS.smooth
  if (val <= AMAP_TTI_LEVELS.slow.maxTti) return AMAP_TTI_LEVELS.slow
  if (val <= AMAP_TTI_LEVELS.congested.maxTti) return AMAP_TTI_LEVELS.congested
  return AMAP_TTI_LEVELS.severe
}

// 计算单条道路在 8 个「日型 × 时段」情景下的运行速度、TTI 延时指数、拥堵等级与致堵/提效依据
export function computeRoadScenarioMetrics({
  osmId,
  roadName = '',
  freeFlowProfile,
  govRule,
  amapFriction,
}) {
  const { freeFlowKmh, tier, parsedMaxspeedKmh } = freeFlowProfile
  const microJitter = deterministicSignedUnit(`road:${osmId}`) * 0.04
  const scenarios = {}

  for (const scenario of SCENARIO_DEFINITIONS) {
    const key = scenario.key
    const baseTti = BASE_TTI_BY_SCENARIO_AND_TIER[key]?.[tier] ?? 1.15
    let tti = baseTti
    const reasons = []

    const { commercialFriction, commuteFriction, curbFriction } = amapFriction

    if (scenario.timePeriod === 'early_morning') {
      tti += curbFriction * 0.04
      if (govRule.isGreenWave) {
        tti -= 0.02
        reasons.push('凌晨自由流+绿波协调')
      } else {
        reasons.push('凌晨自由流低负荷')
      }
    } else if (scenario.dayType === 'weekday' && scenario.timePeriod === 'morning') {
      tti += commuteFriction * 0.42 + curbFriction * 0.18 + commercialFriction * 0.12
      if (govRule.isCommuterArterial) {
        tti += 0.24
        reasons.push('政府识别通勤干道早高峰')
      }
      if (govRule.isCommercialBottleneck) {
        tti += 0.30
        reasons.push('老城/商圈早间交叉瓶颈')
      }
      if (govRule.isHospitalSchoolNode) {
        tti += 0.26
        reasons.push('医院/学校早间就诊通学汇流')
      }
      if (govRule.isGreenWave) {
        tti -= 0.10
        reasons.push('绿波带配时缓解排队')
      }
      if (commuteFriction >= 0.45) {
        reasons.push('高德办公/公交与公服热点集中')
      }
    } else if (scenario.dayType === 'weekday' && scenario.timePeriod === 'afternoon') {
      tti += commercialFriction * 0.24 + curbFriction * 0.12
      if (govRule.isCommercialBottleneck) {
        tti += 0.22
        reasons.push('老城商圈午后车流占道')
      }
      if (govRule.isGreenWave) {
        tti -= 0.12
        reasons.push('政府绿波带平峰稳速通行')
      }
      if (commercialFriction >= 0.45) {
        reasons.push('高德商业POI与停车进出摩擦')
      }
    } else if (scenario.dayType === 'weekday' && scenario.timePeriod === 'night') {
      tti += commuteFriction * 0.26 + commercialFriction * 0.36 + curbFriction * 0.16
      if (govRule.isCommuterArterial) {
        tti += 0.22
        reasons.push('晚高峰下班潮汐干道')
      }
      if (govRule.isCommercialBottleneck) {
        tti += 0.38
        reasons.push('商圈餐饮与晚间集散堵点')
      }
      if (govRule.isGreenWave) {
        tti -= 0.08
        reasons.push('绿波带协调疏导')
      }
      if (commercialFriction >= 0.45) {
        reasons.push('高德夜间商业热点高密度')
      }
    } else if (scenario.dayType === 'weekend' && scenario.timePeriod === 'morning') {
      tti += commercialFriction * 0.16 + curbFriction * 0.10
      if (govRule.isHospitalSchoolNode) {
        tti += 0.12
        reasons.push('周末上午医院周边就诊车流')
      }
      if (govRule.isCommercialBottleneck) {
        tti += 0.18
        reasons.push('老城商贸周末早间升温')
      }
      if (govRule.isGreenWave) {
        tti -= 0.08
        reasons.push('绿波带畅通')
      }
    } else if (scenario.dayType === 'weekend' && scenario.timePeriod === 'afternoon') {
      tti += commercialFriction * 0.56 + curbFriction * 0.22
      if (govRule.isCommercialBottleneck) {
        tti += 0.52
        reasons.push('政府点名商圈/古城节假日大客流堵点')
      }
      if (govRule.isCommuterArterial) {
        tti += 0.12
        reasons.push('连接商圈干道出行承压')
      }
      if (govRule.isGreenWave) {
        tti -= 0.08
        reasons.push('绿波带分流缓解')
      }
      if (commercialFriction >= 0.45) {
        reasons.push('高德商业/停车热点极高饱和')
      }
    } else if (scenario.dayType === 'weekend' && scenario.timePeriod === 'night') {
      tti += commercialFriction * 0.34 + curbFriction * 0.14
      if (govRule.isCommercialBottleneck) {
        tti += 0.30
        reasons.push('商圈与夜经济散场缓行')
      }
      if (govRule.isGreenWave) {
        tti -= 0.09
        reasons.push('绿波带夜间平峰')
      }
    }

    // 叠加微小确定性差异并限定合理物理边界
    const finalTti = roundTo(clamp(tti * (1 + microJitter), 0.96, 4.2), 2)
    let speedKmh = roundTo(clamp(freeFlowKmh / finalTti, 4, freeFlowKmh * 1.04), 1)
    if (parsedMaxspeedKmh !== null) {
      speedKmh = Math.min(speedKmh, parsedMaxspeedKmh)
    }
    const level = classifyAmapTti(finalTti)

    if (reasons.length === 0) {
      reasons.push(level.key === 'smooth' ? '常规路网通行平稳' : '高德POI与路侧停车摩擦')
    }

    scenarios[key] = {
      speedKmh,
      tti: finalTti,
      statusKey: level.key,
      statusLabel: level.label,
      reasons,
    }
  }

  return scenarios
}

// 综合 S04 站点供给与 10 分钟路网可达特征，生成充电服务能力标注
export function classifyStationServiceCapability({
  insideBoundary,
  publicAccess,
  effectiveGuns,
  installedPowerKw,
  nearbyAvgTti,
  nearbyStatusKey,
  reachable10MinRoadKm,
  peakShrinkPct,
}) {
  if (!insideBoundary) {
    return {
      tierKey: 'outside_boundary',
      tierLabel: '区外备选（待核）',
      tone: 'review',
      summary: '位于魏都区研究边界外，仅作周边缓冲参考。',
    }
  }
  if (publicAccess === false) {
    return {
      tierKey: 'unavailable',
      tierLabel: '暂停 / 非公开',
      tone: 'unavailable',
      summary: '非公开或暂停营业，不计入公共充电服务能力。',
    }
  }
  if (publicAccess !== true) {
    return {
      tierKey: 'review_required',
      tierLabel: '开放待核查',
      tone: 'review',
      summary: '开放政策未知，暂不认定为稳定公共服务能力。',
    }
  }

  const guns = Number(effectiveGuns || 0)
  const power = Number(installedPowerKw || 0)
  const tti = Number(nearbyAvgTti || 1)
  const roadKm = Number(reachable10MinRoadKm || 0)
  const isStrongSupply = guns >= 8 || power >= 480
  const isWeakSupply = guns < 4 && power < 120
  // 依据高德 TTI 标准与 10 分钟路网收缩幅度区分「畅通/平稳」与「缓行/拥堵受限」
  const isSeverelyCongested = nearbyStatusKey === 'congested' || nearbyStatusKey === 'severe' || tti >= 1.85
  const isTrafficConstrained = isSeverelyCongested || (nearbyStatusKey === 'slow' && tti >= 1.50) || (tti >= 1.48 && peakShrinkPct != null && peakShrinkPct >= 52)

  if (isStrongSupply && !isTrafficConstrained && roadKm >= 25) {
    return {
      tierKey: 'strong_smooth',
      tierLabel: '强供给 · 路网畅通',
      tone: 'strong',
      summary: `有效枪数充足且周边路况${nearbyStatusKey === 'smooth' ? '畅通' : '平稳'}，10分钟路网覆盖半径广。`,
    }
  }
  if (isStrongSupply && isTrafficConstrained) {
    return {
      tierKey: 'strong_congested',
      tierLabel: isSeverelyCongested ? '强供给 · 易堵受限' : '强供给 · 缓行承压',
      tone: 'caution',
      summary: '场站自身枪数与功率较高，但周边路段高峰缓行或拥堵，10分钟可达范围明显收缩。',
    }
  }
  if (isWeakSupply) {
    return {
      tierKey: 'constrained_supply',
      tierLabel: isTrafficConstrained ? '弱供给 · 拥堵承压' : '畅通 · 供给偏少',
      tone: isTrafficConstrained ? 'caution' : 'limited',
      summary: isTrafficConstrained
        ? '周边路网承压且站内有效枪/功率偏低，高峰服务冗余不足。'
        : '周边路网通行顺畅，但站内有效充电枪或功率配置偏小。',
    }
  }
  if (isTrafficConstrained) {
    return {
      tierKey: 'moderate_congested',
      tierLabel: isSeverelyCongested ? '常规供给 · 拥堵承压' : '常规供给 · 缓行受限',
      tone: 'caution',
      summary: '具备常规充电供给能力，受周边高峰缓行/拥堵影响进站耗时增加。',
    }
  }
  return {
    tierKey: 'moderate_accessible',
    tierLabel: '常规供给 · 可达平稳',
    tone: 'steady',
    summary: '站内供给与周边路网通行处于均衡水平，10分钟车程可达稳定。',
  }
}
