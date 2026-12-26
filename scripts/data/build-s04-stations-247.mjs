import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assetRoot } from '../lib/source-paths.mjs'
import { parseCsvRecords } from '../lib/s04-stations.mjs'

// 整理旧版 247 座高德充电站资产并按 S04_20261122 口径补全缺失情景参数：
// 1. 以 02_研究区基础数据/charging/charging_stations.geojson（247 处原站点）为唯一空间与名称主表；
// 2. 优先与 S04 站点表（04_充电站供给与成本缺失属性情景_276站点.csv）执行 1 对 1 名称+空间近邻匹配；
// 3. 无对应 S04 记录的站点，保留原始已观测字段，其余缺失供给与成本指标按 S04_20261122 单一基准口径做确定性情景模拟；
// 4. 输出至 Cl资产整理/99_新数据待整理/魏都区充电站247情景补全_S04_20261122/，不覆盖任何原始文件。

const SIMULATION_VERSION = 'S04_20261122'
const SIMULTANEOUS_FACTOR = 0.6
const POWER_FACTOR = 0.9
const TRANSFORMER_STEPS_KVA = [160, 250, 400, 630, 800, 1000, 1250, 1600, 2000, 2500, 3000]
// 国网河南 2025-11 四时段分时电价系数（与 S04 01b_四时段活动强度权重表.csv 保持一致）
const TOU_MULTIPLIERS = {
  early_morning: 0.45,
  morning: 0.9083,
  afternoon: 1.0567,
  night: 1.72,
}

function roundTo(val, digits = 2) {
  const factor = 10 ** digits
  return Math.round(val * factor) / factor
}

function parseNum(raw) {
  if (raw === '' || raw == null) return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

// 球面 Haversine 距离（米）
function haversineMeters(lon1, lat1, lon2, lat2) {
  const R = 6371000
  const toRad = deg => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a = (
    Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  )
  return 2 * R * Math.asin(Math.sqrt(a))
}

function normalizeStationName(name) {
  return String(name || '')
    .replace(/[\s()（）\-·•,，.。]/g, '')
    .replace(/(汽车|电动)?充电站$/g, '')
    .toLowerCase()
}

// 字符二元组 Dice 相似度（适合中文站点名称模糊匹配）
function diceSimilarity(a, b) {
  const sa = normalizeStationName(a)
  const sb = normalizeStationName(b)
  if (!sa || !sb) return 0
  if (sa === sb) return 1
  if (sa.includes(sb) || sb.includes(sa)) return 0.86
  const toBigrams = str => {
    const set = new Set()
    for (let i = 0; i < str.length - 1; i += 1) {
      set.add(str.slice(i, i + 2))
    }
    return set
  }
  const ba = toBigrams(sa)
  const bb = toBigrams(sb)
  if (!ba.size || !bb.size) return 0
  let intersection = 0
  for (const gram of ba) {
    if (bb.has(gram)) intersection += 1
  }
  return (2 * intersection) / (ba.size + bb.size)
}

// 基于 SHA-256 的确定性伪随机数（0 ~ 1），保证每次重跑结果完全一致、可复现
function deterministicUnit(seedKey) {
  const hash = crypto.createHash('sha256').update(String(seedKey)).digest()
  return hash.readUInt32BE(0) / 0xffffffff
}

function pickFrom(list, unit) {
  return list[Math.min(list.length - 1, Math.floor(unit * list.length))]
}

function selectTransformerKva(capacityLimitKw) {
  const requiredKva = capacityLimitKw / POWER_FACTOR
  for (const step of TRANSFORMER_STEPS_KVA) {
    if (step >= requiredKva) return step
  }
  return TRANSFORMER_STEPS_KVA[TRANSFORMER_STEPS_KVA.length - 1]
}

// 为无 S04 对应记录的站点按 S04_20261122 单一基准口径生成确定性情景供给与成本参数
function simulateS04AttributesForStation(feature) {
  const props = feature.properties || {}
  const seedBase = props.source_id || props.id || props.name || 'unknown'
  const fullText = `${props.name || ''} ${props.address || ''} ${props.equipment_note || ''}`

  const uType = deterministicUnit(`${seedBase}:type`)
  const uGuns = deterministicUnit(`${seedBase}:guns`)
  const uPower = deterministicUnit(`${seedBase}:power`)
  const uAvail = deterministicUnit(`${seedBase}:avail`)
  const uService = deterministicUnit(`${seedBase}:service`)
  const uOpen = deterministicUnit(`${seedBase}:open`)

  const isSuper = /超充|超快充|重卡/.test(fullText)
  const isSlowHint = /慢充|交流|小区|物业|家属院/.test(fullText) && !/快充|超充/.test(fullText)
  const isInternal = /内部|专用|公交|大巴|环卫|客运|车队|单位|机关|学校内/.test(fullText)
    || (Array.isArray(props.scope_review_flags) && props.scope_review_flags.length > 0 && /公交|重卡|专用|内部/.test(fullText))
  const isHospital = /医院|卫生院|诊所/.test(fullText)
  const isHotelOrMall = /酒店|宾馆|饭店|广场|商场|购物|万达|胖东来|大厦|中心/.test(fullText)

  // 1. 交/直流类型与枪数（优先尊重原始 GeoJSON 中已有观测字段）
  let acDcType
  let dcGuns = 0
  let acGuns = 0
  let dcRatedKw = 0
  let acRatedKw = 0

  const observedChargeType = props.charge_type
  const observedPowerKw = typeof props.max_gun_power_kw === 'number' && props.max_gun_power_kw > 0
    ? props.max_gun_power_kw
    : null
  const observedUnits = typeof props.charger_unit_count === 'number' && props.charger_unit_count > 0
    ? props.charger_unit_count
    : null

  if (observedChargeType === 'fast' || isSuper) {
    acDcType = 'DC直流'
    dcGuns = observedUnits ? Math.max(2, observedUnits * 2) : pickFrom([6, 8, 10, 12, 16], uGuns)
    dcRatedKw = observedPowerKw || (isSuper ? pickFrom([160, 180, 240], uPower) : pickFrom([120, 120, 160], uPower))
  } else if (observedChargeType === 'regular' || isSlowHint) {
    acDcType = 'AC交流'
    acGuns = observedUnits ? Math.max(2, observedUnits) : pickFrom([4, 6, 8, 10, 12], uGuns)
    acRatedKw = observedPowerKw || 7
  } else if (uType < 0.50) {
    acDcType = 'DC直流'
    dcGuns = observedUnits ? Math.max(2, observedUnits * 2) : pickFrom([4, 6, 8, 10, 12, 16], uGuns)
    dcRatedKw = observedPowerKw || pickFrom([60, 120, 120, 160], uPower)
  } else if (uType < 0.80) {
    acDcType = 'AC+DC混合'
    dcGuns = observedUnits ? Math.max(2, observedUnits) : pickFrom([4, 6, 8, 12], uGuns)
    acGuns = pickFrom([2, 4, 6], deterministicUnit(`${seedBase}:acguns`))
    dcRatedKw = observedPowerKw || pickFrom([60, 120, 120], uPower)
    acRatedKw = 7
  } else {
    acDcType = 'AC交流'
    acGuns = observedUnits ? Math.max(2, observedUnits) : pickFrom([4, 6, 8, 10], uGuns)
    acRatedKw = observedPowerKw || 7
  }

  const totalGuns = dcGuns + acGuns
  const maxGunPowerKw = Math.max(dcRatedKw, acRatedKw)
  const chargeType = dcGuns > 0 ? 'fast' : 'regular'
  const nominalTotalKw = roundTo(dcGuns * dcRatedKw + acGuns * acRatedKw, 1)
  // 场地配电上限保持独立装机上限，不预乘同时系数（避免下游服务能力公式二次连乘）；箱变仍按同时系数选型。
  const capacityLimitKw = nominalTotalKw
  const transformerKva = selectTransformerKva(roundTo(nominalTotalKw * SIMULTANEOUS_FACTOR, 1))

  // 2. 开放状态与营业时间（尊重已有 access_policy 与 opening_hours）
  let openStatus
  if (props.access_policy) {
    openStatus = props.access_policy
  } else if (isInternal) {
    openStatus = '内部使用(非公共)'
  } else if (uOpen < 0.08) {
    openStatus = '暂停开放'
  } else {
    openStatus = '模拟公开可用'
  }
  const publicAccess = openStatus
    ? (/可用|开放/.test(openStatus) && !/不对外|暂停|内部|非公共/.test(openStatus))
    : null
  const dailyOpenHours = publicAccess ? 24 : (openStatus === '内部使用(非公共)' ? 12 : 0)
  const openingHours = props.opening_hours || (dailyOpenHours === 24 ? '00:00-24:00' : (dailyOpenHours > 0 ? `约 ${dailyOpenHours}h/日` : '暂停开放'))

  // 3. 在线可用率（河南奖补 90% 基准附近确定性扰动：0.86 ~ 0.95）与有效枪数
  const availabilityRate = roundTo(0.86 + uAvail * 0.09, 3)
  const effectiveGuns = publicAccess ? roundTo(totalGuns * availabilityRate, 2) : 0

  // 4. 国网河南 2025-11 四时段分时电价 + 服务费
  const elecFeeFlat = transformerKva >= 400 ? 0.6418 : 0.6693
  const serviceFee = roundTo(0.36 + uService * 0.18, 2)
  const totalPriceByPeriod = {
    early_morning: roundTo(elecFeeFlat * TOU_MULTIPLIERS.early_morning + serviceFee, 4),
    morning: roundTo(elecFeeFlat * TOU_MULTIPLIERS.morning + serviceFee, 4),
    afternoon: roundTo(elecFeeFlat * TOU_MULTIPLIERS.afternoon + serviceFee, 4),
    night: roundTo(elecFeeFlat * TOU_MULTIPLIERS.night + serviceFee, 4),
  }

  // 5. 许昌市停车费情景
  let parkingFee = 0
  let freeParkingMinutes = 120
  let parkingDailyCap = 0
  let parkingBasis = '独立快充/公共场站情景'
  if (isHospital) {
    parkingFee = 1
    freeParkingMinutes = 120
    parkingDailyCap = 13
    parkingBasis = '医院政府定价参考'
  } else if (isHotelOrMall) {
    parkingFee = 2
    freeParkingMinutes = 60
    parkingDailyCap = 20
    parkingBasis = '商圈/酒店市场调节价情景'
  }

  return {
    public_access: publicAccess,
    access_policy: openStatus,
    charge_type: chargeType,
    ac_dc_type: acDcType,
    gun_count: totalGuns,
    dc_guns: dcGuns,
    ac_guns: acGuns,
    effective_guns: effectiveGuns,
    max_gun_power_kw: maxGunPowerKw,
    dc_gun_rated_kw: dcRatedKw,
    ac_gun_rated_kw: acRatedKw,
    installed_power_kw: nominalTotalKw,
    simultaneous_factor: SIMULTANEOUS_FACTOR,
    site_capacity_limit_kw: capacityLimitKw,
    transformer_kva: transformerKva,
    opening_hours: openingHours,
    daily_open_hours: dailyOpenHours,
    availability_rate: availabilityRate,
    elec_fee_flat_cny_kwh: elecFeeFlat,
    service_fee_cny_kwh: serviceFee,
    total_price_by_period: totalPriceByPeriod,
    parking_fee_cny_per_hour: parkingFee,
    free_parking_minutes: freeParkingMinutes,
    parking_daily_cap_cny: parkingDailyCap,
    parking_basis: parkingBasis,
    s04_matched_station_id: null,
    s04_matched_station_name: null,
    s04_match_distance_m: null,
    s04_match_similarity: null,
    s04_match_basis: '无S04对应记录→按S04口径情景模拟补全',
    data_nature: '保留高德247原站点坐标与已观测属性 + 缺失字段按S04口径情景模拟补全',
    simulation_version: SIMULATION_VERSION,
    is_simulated: true,
    simulated_fields: [
      'ac_dc_type', 'gun_count', 'dc_guns', 'ac_guns', 'effective_guns',
      'max_gun_power_kw', 'installed_power_kw', 'site_capacity_limit_kw',
      'transformer_kva', 'access_policy', 'availability_rate',
      'total_price_by_period', 'parking_fee_cny_per_hour',
    ],
  }
}

// 从匹配到的 S04 站点表行构造补全字段（保留原 247 站点的真实坐标、名称与已观测字段）
function mapMatchedS04Attributes(feature, s04Row, distM, simScore) {
  const props = feature.properties || {}
  const dcGuns = parseNum(s04Row.sim_dc_guns) ?? 0
  const acGuns = parseNum(s04Row.sim_ac_guns) ?? 0
  const totalGuns = parseNum(s04Row.sim_total_guns) ?? (dcGuns + acGuns)
  const dcRatedKw = parseNum(s04Row.sim_dc_gun_rated_kw) ?? 0
  const acRatedKw = parseNum(s04Row.sim_ac_gun_rated_kw) ?? 0
  const powerCandidates = [dcRatedKw, acRatedKw].filter(v => v > 0)
  const maxGunPowerKw = (typeof props.max_gun_power_kw === 'number' && props.max_gun_power_kw > 0)
    ? props.max_gun_power_kw
    : (powerCandidates.length ? Math.max(...powerCandidates) : null)

  const acDcType = s04Row.sim_ac_dc_type || (dcGuns > 0 && acGuns > 0 ? 'AC+DC混合' : (dcGuns > 0 ? 'DC直流' : 'AC交流'))
  const chargeType = props.charge_type || (dcGuns > 0 ? 'fast' : (acGuns > 0 ? 'regular' : null))
  const openStatus = props.access_policy || s04Row.sim_open_status || null
  const publicAccess = openStatus
    ? (/可用|开放/.test(openStatus) && !/不对外|暂停|内部|非公共/.test(openStatus))
    : null
  const dailyOpenHours = parseNum(s04Row.sim_daily_open_hours)
  const rawHours = s04Row.raw_hours && s04Row.raw_hours !== '未提供' ? s04Row.raw_hours : null
  const openingHours = props.opening_hours || rawHours || (dailyOpenHours != null && dailyOpenHours > 0 ? `约 ${dailyOpenHours}h/日` : openStatus)

  return {
    public_access: publicAccess,
    access_policy: openStatus,
    charge_type: chargeType,
    ac_dc_type: acDcType,
    gun_count: totalGuns,
    dc_guns: dcGuns,
    ac_guns: acGuns,
    effective_guns: parseNum(s04Row.sim_effective_guns),
    max_gun_power_kw: maxGunPowerKw,
    dc_gun_rated_kw: dcRatedKw,
    ac_gun_rated_kw: acRatedKw,
    installed_power_kw: parseNum(s04Row.sim_nominal_total_kw),
    simultaneous_factor: parseNum(s04Row.sim_simultaneous_factor) ?? SIMULTANEOUS_FACTOR,
    site_capacity_limit_kw: (() => {
      const installedKw = parseNum(s04Row.sim_nominal_total_kw)
      const simFactor = parseNum(s04Row.sim_simultaneous_factor) ?? SIMULTANEOUS_FACTOR
      const rawLimitKw = parseNum(s04Row.sim_site_capacity_limit_kw)
      // S04 源 CSV 的 sim_site_capacity_limit_kw 已预乘同时系数（用于箱变选型），
      // 还原为独立配电上限，避免下游 computeStationServiceCapacity 重复连乘 simultaneousFactor。
      const preMultipliedBySim = (
        installedKw != null
        && installedKw > 0
        && rawLimitKw != null
        && Math.abs(rawLimitKw / installedKw - simFactor) < 0.005
      )
      return preMultipliedBySim ? installedKw : rawLimitKw
    })(),
    transformer_kva: parseNum(s04Row.sim_transformer_kva),
    opening_hours: openingHours,
    daily_open_hours: dailyOpenHours,
    availability_rate: parseNum(s04Row.sim_availability_rate),
    elec_fee_flat_cny_kwh: parseNum(s04Row.elec_fee_flat_cny_kwh),
    service_fee_cny_kwh: parseNum(s04Row.sim_service_fee_cny_kwh),
    total_price_by_period: {
      early_morning: parseNum(s04Row.sim_total_price_dawn_cny_kwh),
      morning: parseNum(s04Row.sim_total_price_morning_cny_kwh),
      afternoon: parseNum(s04Row.sim_total_price_afternoon_cny_kwh),
      night: parseNum(s04Row.sim_total_price_evening_cny_kwh),
    },
    parking_fee_cny_per_hour: parseNum(s04Row.sim_parking_fee_cny_per_hour),
    free_parking_minutes: parseNum(s04Row.sim_free_parking_minutes),
    parking_daily_cap_cny: parseNum(s04Row.sim_parking_daily_cap_cny),
    parking_basis: s04Row.parking_basis || null,
    s04_matched_station_id: s04Row.station_id,
    s04_matched_station_name: s04Row.station_name,
    s04_match_distance_m: roundTo(distM, 1),
    s04_match_similarity: roundTo(simScore, 3),
    s04_match_basis: simScore >= 0.85
      ? 'S04站点表名称精确/高相似匹配'
      : (simScore >= 0.45 ? 'S04站点表名称+近邻匹配' : 'S04站点表近距(≤50m)匹配'),
    data_nature: '保留高德247原站点坐标与已观测属性 + 关联S04站点表供给与成本情景字段',
    simulation_version: SIMULATION_VERSION,
    is_simulated: true,
    simulated_fields: [
      's04_linked_supply_and_cost',
    ],
  }
}

function escapeCsvCell(val) {
  if (val == null) return ''
  const str = String(val)
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`
  }
  return str
}

function main() {
  const root = assetRoot()
  const rawGeoPath = path.join(root, '02_研究区基础数据/charging/charging_stations.geojson')
  const s04CsvPath = path.join(root, '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/04_充电站供给与成本缺失属性情景_276站点.csv')
  const outDir = path.join(root, '99_新数据待整理/魏都区充电站247情景补全_S04_20261122')
  const regPath = path.join(root, '00_清单与使用说明/新增数据登记_20261122_充电站247情景补全S04.txt')

  const rawGeo = JSON.parse(fs.readFileSync(rawGeoPath, 'utf8'))
  const s04Rows = parseCsvRecords(fs.readFileSync(s04CsvPath, 'utf8'))

  // 1. 生成全部候选配对并按综合得分降序做 1 对 1 贪心匹配，防止多个旧站误挂到同一座 S04 站点
  const candidatePairs = []
  rawGeo.features.forEach((feature, geoIdx) => {
    const [lng, lat] = feature.geometry.coordinates
    s04Rows.forEach((row, s04Idx) => {
      const sLng = parseNum(row.lon_wgs84)
      const sLat = parseNum(row.lat_wgs84)
      if (sLng == null || sLat == null) return
      const dist = haversineMeters(lng, lat, sLng, sLat)
      if (dist > 300) return
      const sim = diceSimilarity(feature.properties.name, row.station_name)
      const qualified = (sim >= 0.85 && dist <= 300)
        || (sim >= 0.45 && dist <= 220)
        || (dist <= 50 && sim >= 0.15)
      if (!qualified) return
      const score = sim * 100 - dist * 0.15
      candidatePairs.push({ geoIdx, s04Idx, dist, sim, score })
    })
  })
  candidatePairs.sort((a, b) => b.score - a.score)

  const matchedByGeoIdx = new Map()
  const usedS04Idx = new Set()
  for (const pair of candidatePairs) {
    if (matchedByGeoIdx.has(pair.geoIdx) || usedS04Idx.has(pair.s04Idx)) continue
    matchedByGeoIdx.set(pair.geoIdx, pair)
    usedS04Idx.add(pair.s04Idx)
  }

  // 2. 组装 247 座补全后的 GeoJSON 要素与统计摘要
  let matchedCount = 0
  let simulatedOnlyCount = 0
  let insideBoundaryCount = 0
  let activePublicCount = 0
  let totalNominalGuns = 0
  let totalEffectiveGuns = 0
  let totalCapacityLimitKw = 0
  const openStatusCounts = {}
  const acDcCounts = {}

  const enrichedFeatures = rawGeo.features.map((feature, idx) => {
    const match = matchedByGeoIdx.get(idx)
    const enrichedAttrs = match
      ? mapMatchedS04Attributes(feature, s04Rows[match.s04Idx], match.dist, match.sim)
      : simulateS04AttributesForStation(feature)

    if (match) matchedCount += 1
    else simulatedOnlyCount += 1

    const mergedProps = {
      ...feature.properties,
      ...enrichedAttrs,
    }

    if (mergedProps.inside_boundary) insideBoundaryCount += 1
    if (mergedProps.public_access) activePublicCount += 1
    totalNominalGuns += mergedProps.gun_count || 0
    totalEffectiveGuns += mergedProps.effective_guns || 0
    totalCapacityLimitKw += mergedProps.site_capacity_limit_kw || 0
    openStatusCounts[mergedProps.access_policy || '未标注'] = (openStatusCounts[mergedProps.access_policy || '未标注'] || 0) + 1
    acDcCounts[mergedProps.ac_dc_type || '未标注'] = (acDcCounts[mergedProps.ac_dc_type || '未标注'] || 0) + 1

    return {
      type: 'Feature',
      geometry: feature.geometry,
      properties: mergedProps,
    }
  })

  const outputGeoJSON = {
    type: 'FeatureCollection',
    metadata: {
      dataset_name: '魏都区既有247座充电站 S04 情景属性补全集',
      simulation_version: SIMULATION_VERSION,
      generated_at: new Date().toISOString(),
      base_geometry_source: '02_研究区基础数据/charging/charging_stations.geojson',
      s04_reference_source: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/04_充电站供给与成本缺失属性情景_276站点.csv',
      station_count: enrichedFeatures.length,
      matched_from_s04_count: matchedCount,
      simulated_unmatched_count: simulatedOnlyCount,
      crs: 'EPSG:4326',
    },
    features: enrichedFeatures,
  }

  fs.mkdirSync(outDir, { recursive: true })

  const outGeoPath = path.join(outDir, 'charging_stations_247_s04_enriched.geojson')
  fs.writeFileSync(outGeoPath, `${JSON.stringify(outputGeoJSON, null, 2)}\n`, 'utf8')

  // 3. 同步导出 UTF-8 BOM CSV 便于 Excel / ArcGIS 查看核对
  const csvHeaders = [
    'id', 'source_id', 'name', 'address', 'lon_wgs84', 'lat_wgs84', 'inside_boundary',
    's04_match_basis', 's04_matched_station_id', 's04_match_distance_m', 's04_match_similarity',
    'ac_dc_type', 'charge_type', 'dc_guns', 'ac_guns', 'gun_count', 'effective_guns',
    'dc_gun_rated_kw', 'ac_gun_rated_kw', 'max_gun_power_kw', 'installed_power_kw',
    'simultaneous_factor', 'site_capacity_limit_kw', 'transformer_kva',
    'access_policy', 'public_access', 'opening_hours', 'daily_open_hours', 'availability_rate',
    'elec_fee_flat_cny_kwh', 'service_fee_cny_kwh',
    'total_price_dawn_cny_kwh', 'total_price_morning_cny_kwh', 'total_price_afternoon_cny_kwh', 'total_price_evening_cny_kwh',
    'parking_fee_cny_per_hour', 'free_parking_minutes', 'parking_daily_cap_cny',
    'data_nature', 'simulation_version',
  ]
  const csvLines = [csvHeaders.join(',')]
  for (const f of enrichedFeatures) {
    const p = f.properties
    const [lng, lat] = f.geometry.coordinates
    const tp = p.total_price_by_period || {}
    const row = [
      p.id, p.source_id, p.name, p.address, lng, lat, p.inside_boundary,
      p.s04_match_basis, p.s04_matched_station_id, p.s04_match_distance_m, p.s04_match_similarity,
      p.ac_dc_type, p.charge_type, p.dc_guns, p.ac_guns, p.gun_count, p.effective_guns,
      p.dc_gun_rated_kw, p.ac_gun_rated_kw, p.max_gun_power_kw, p.installed_power_kw,
      p.simultaneous_factor, p.site_capacity_limit_kw, p.transformer_kva,
      p.access_policy, p.public_access, p.opening_hours, p.daily_open_hours, p.availability_rate,
      p.elec_fee_flat_cny_kwh, p.service_fee_cny_kwh,
      tp.early_morning, tp.morning, tp.afternoon, tp.night,
      p.parking_fee_cny_per_hour, p.free_parking_minutes, p.parking_daily_cap_cny,
      p.data_nature, p.simulation_version,
    ]
    csvLines.push(row.map(escapeCsvCell).join(','))
  }
  const outCsvPath = path.join(outDir, 'charging_stations_247_s04_enriched.csv')
  fs.writeFileSync(outCsvPath, `\uFEFF${csvLines.join('\r\n')}\r\n`, 'utf8')

  // 4. 写出校验报告与整理说明，并登记至 00_清单与使用说明
  const validationReport = {
    simulation_version: SIMULATION_VERSION,
    base_station_count: enrichedFeatures.length,
    inside_boundary_count: insideBoundaryCount,
    matched_from_s04_276_count: matchedCount,
    simulated_unmatched_count: simulatedOnlyCount,
    active_public_station_count: activePublicCount,
    open_status_distribution: openStatusCounts,
    ac_dc_type_distribution: acDcCounts,
    total_nominal_guns: totalNominalGuns,
    total_effective_guns: roundTo(totalEffectiveGuns, 2),
    total_site_capacity_limit_kw: roundTo(totalCapacityLimitKw, 1),
  }
  fs.writeFileSync(
    path.join(outDir, '校验结果.json'),
    `${JSON.stringify(validationReport, null, 2)}\n`,
    'utf8',
  )

  const readmeTxt = [
    '魏都区既有 247 座充电站 S04 情景属性补全说明（S04_20261122）',
    '整理日期：2026-11-22',
    '坐标系：EPSG:4326（WGS84）',
    '',
    '一、资产来源与整理原则',
    '1. 空间主表严格沿用项目此前使用的 247 座高德充电站（02_研究区基础数据/charging/charging_stations.geojson），原始文件保持只读不覆盖。',
    '2. 优先与 S04 站点表（99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/04_充电站供给与成本缺失属性情景_276站点.csv）执行 1 对 1 名称相似度 + 空间近邻匹配：',
    `   - 匹配成功并继承 S04 供给与成本字段：${matchedCount} 座`,
    `   - 无 S04 对应记录、按 S04 口径确定性情景模拟补全：${simulatedOnlyCount} 座`,
    '3. 所有模拟与补全字段均保留 simulation_version = "S04_20261122"、is_simulated = true 与 s04_match_basis 溯源标记，不把情景模拟值混淆为实测值。',
    '',
    '二、无对应记录站点的 S04 口径模拟规则',
    '- 确定性哈希（SHA-256，按站点 source_id 播种）结合站点名称语义（超充/快充/重卡/小区/医院/商圈/内部专用）分配交直流类型、枪数、单枪功率与开放属性；',
    '- 原始 GeoJSON 中已有观测字段（如 charge_type / max_gun_power_kw / opening_hours / access_policy）优先保留不被覆盖；',
    '- 配电上限保留为独立装机上限（不预乘同时系数，避免服务能力公式二次连乘）；箱变按同时系数 0.60、功率因数 0.90 映射至国标标准序列（160 ~ 3000 kVA）；',
    '- 可用率围绕河南奖补 90% 基准（0.86 ~ 0.95）生成，有效枪数 = 总枪数 × 可用率（非公开可用站点有效枪数计 0）；',
    '- 四时段电价按国网河南 2025-11 分时倍率（凌晨 0.45 / 上午 0.9083 / 下午 1.0567 / 傍晚夜间 1.72）叠加服务费生成。',
    '',
    '三、输出文件清单',
    '1. charging_stations_247_s04_enriched.geojson（供 ChargeLink 前端 /api/stations 读取）',
    '2. charging_stations_247_s04_enriched.csv（UTF-8 BOM 表格，便于 Excel / ArcGIS 核查）',
    '3. 校验结果.json',
    '4. 整理与情景模拟说明.txt',
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(path.join(outDir, '整理与情景模拟说明.txt'), readmeTxt, 'utf8')

  const regTxt = [
    '新增数据：魏都区既有 247 座充电站 S04 情景属性补全集',
    '登记日期：2026-11-22',
    '目录：99_新数据待整理/魏都区充电站247情景补全_S04_20261122',
    '坐标系：EPSG:4326（WGS84）',
    '',
    '用途：沿用项目既有 247 座高德充电站空间底表，先与 S04 276 站点表 1 对 1 匹配继承属性，再对无对应记录站点按 S04_20261122 单一基准口径模拟缺失供给与成本参数，供 ChargeLink 网页端统一读取。',
    '',
    '主要文件：',
    '1. charging_stations_247_s04_enriched.geojson（247 要素）',
    '2. charging_stations_247_s04_enriched.csv（247 行）',
    '3. 校验结果.json、整理与情景模拟说明.txt',
    '',
    `汇总核对：总站点 ${enrichedFeatures.length} 座（研究区边界内 ${insideBoundaryCount} 座），S04 匹配继承 ${matchedCount} 座，无对应记录情景模拟补全 ${simulatedOnlyCount} 座，模拟公开可用 ${activePublicCount} 座，名义总枪数 ${totalNominalGuns} 枪，有效总枪数 ${roundTo(totalEffectiveGuns, 2)} 枪，配电上限合计 ${roundTo(totalCapacityLimitKw, 1)} kW。`,
  ].join('\r\n') + '\r\n'
  fs.writeFileSync(regPath, regTxt, 'utf8')

  console.log(JSON.stringify(validationReport, null, 2))
}

main()
