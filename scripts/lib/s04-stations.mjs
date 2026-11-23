import fs from 'node:fs'

// S04 充电站情景表（04_充电站供给与成本缺失属性情景_276站点.csv）解析模块：
// 将受控 CSV 表转为标准 WGS84 GeoJSON FeatureCollection，兼容前端既有 /api/stations 结构，
// 同时透传 S04 补全的交直流类型、枪数/有效枪数、单枪额定功率、配电上限、可用率与四时段电价/停车费字段。

// 解析单行 RFC-4180 CSV（支持双引号包裹、转义双引号与字段内逗号）
function parseCsvLine(line) {
  const fields = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"'
        i += 1
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current)
      current = ''
    } else {
      current += ch
    }
  }

  fields.push(current)
  return fields
}

// 将完整 CSV 文本解析为以表头为键的对象数组（自动去除 UTF-8 BOM 与空行）
export function parseCsvRecords(csvText) {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '')
  const lines = cleanText.split(/\r?\n/).filter(line => line.trim().length > 0)
  if (lines.length < 2) return []

  const headers = parseCsvLine(lines[0]).map(h => h.trim())
  const records = []

  for (let i = 1; i < lines.length; i += 1) {
    const values = parseCsvLine(lines[i])
    const row = {}
    for (let col = 0; col < headers.length; col += 1) {
      row[headers[col]] = values[col] != null ? values[col].trim() : ''
    }
    records.push(row)
  }

  return records
}

// 安全解析有限数值：空串、NaN 或非有限数统一返回 null，不把缺失值静默填成 0
function parseFiniteNumber(raw) {
  if (raw === '' || raw == null) return null
  const num = Number(raw)
  return Number.isFinite(num) ? num : null
}

// 将 S04 站点 CSV 文本转换为标准 WGS84 GeoJSON FeatureCollection
export function parseS04StationsCsvToGeoJSON(csvText) {
  const rows = parseCsvRecords(csvText)
  const features = []

  for (const row of rows) {
    const lng = parseFiniteNumber(row.lon_wgs84)
    const lat = parseFiniteNumber(row.lat_wgs84)
    if (lng == null || lat == null) continue

    const dcGuns = parseFiniteNumber(row.sim_dc_guns)
    const acGuns = parseFiniteNumber(row.sim_ac_guns)
    const totalGuns = parseFiniteNumber(row.sim_total_guns)
    const dcRatedKw = parseFiniteNumber(row.sim_dc_gun_rated_kw)
    const acRatedKw = parseFiniteNumber(row.sim_ac_gun_rated_kw)
    const nominalTotalKw = parseFiniteNumber(row.sim_nominal_total_kw)
    const capacityLimitKw = parseFiniteNumber(row.sim_site_capacity_limit_kw)
    const transformerKva = parseFiniteNumber(row.sim_transformer_kva)
    const dailyOpenHours = parseFiniteNumber(row.sim_daily_open_hours)
    const availabilityRate = parseFiniteNumber(row.sim_availability_rate)
    const effectiveGuns = parseFiniteNumber(row.sim_effective_guns)

    // 计算单枪最大额定功率（优先取非零直流/交流额定功率较大值）
    const powerCandidates = [dcRatedKw, acRatedKw].filter(v => v != null && v > 0)
    const maxGunPowerKw = powerCandidates.length ? Math.max(...powerCandidates) : null

    // 兼容既有 fast / regular 类型色标：含直流枪归为快充(fast)，纯交流归为普通充电(regular)
    let chargeType = null
    if ((dcGuns != null && dcGuns > 0) || (row.sim_ac_dc_type && row.sim_ac_dc_type.includes('DC'))) {
      chargeType = 'fast'
    } else if ((acGuns != null && acGuns > 0) || (row.sim_ac_dc_type && row.sim_ac_dc_type.includes('AC'))) {
      chargeType = 'regular'
    }

    // 开放状态：仅「模拟公开可用」视为对外可用，其余（暂停开放/不对外开放/内部使用）标记为 false
    const openStatus = row.sim_open_status || null
    const publicAccess = openStatus ? openStatus === '模拟公开可用' : null

    // 开放时间：优先保留原始营业时间；缺失或「未提供」时用 S04 模拟日开放时长表达
    const rawHours = row.raw_hours && row.raw_hours !== '未提供' ? row.raw_hours : null
    const openingHours = rawHours || (dailyOpenHours != null && dailyOpenHours > 0 ? `约 ${dailyOpenHours}h/日` : null)

    const id = row.station_id || `s04-station-${features.length + 1}`

    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [lng, lat],
      },
      properties: {
        id,
        source_id: id,
        name: row.station_name || '未命名充电站',
        address: row.address || null,
        operator: null,
        public_access: publicAccess,
        access_policy: openStatus,
        charge_type: chargeType,
        ac_dc_type: row.sim_ac_dc_type || null,
        gun_count: totalGuns,
        dc_guns: dcGuns,
        ac_guns: acGuns,
        effective_guns: effectiveGuns,
        charger_unit_count: null,
        max_gun_power_kw: maxGunPowerKw,
        dc_gun_rated_kw: dcRatedKw,
        ac_gun_rated_kw: acRatedKw,
        installed_power_kw: nominalTotalKw,
        site_capacity_limit_kw: capacityLimitKw,
        transformer_kva: transformerKva,
        opening_hours: openingHours,
        daily_open_hours: dailyOpenHours,
        availability_rate: availabilityRate,
        elec_fee_flat_cny_kwh: parseFiniteNumber(row.elec_fee_flat_cny_kwh),
        service_fee_cny_kwh: parseFiniteNumber(row.sim_service_fee_cny_kwh),
        total_price_by_period: {
          early_morning: parseFiniteNumber(row.sim_total_price_dawn_cny_kwh),
          morning: parseFiniteNumber(row.sim_total_price_morning_cny_kwh),
          afternoon: parseFiniteNumber(row.sim_total_price_afternoon_cny_kwh),
          night: parseFiniteNumber(row.sim_total_price_evening_cny_kwh),
        },
        parking_fee_cny_per_hour: parseFiniteNumber(row.sim_parking_fee_cny_per_hour),
        free_parking_minutes: parseFiniteNumber(row.sim_free_parking_minutes),
        parking_daily_cap_cny: parseFiniteNumber(row.sim_parking_daily_cap_cny),
        data_nature: row.data_nature || null,
        simulation_version: row.simulation_version || 'S04_20261122',
        crs: 'EPSG:4326',
        is_simulated: true,
      },
    })
  }

  return {
    type: 'FeatureCollection',
    metadata: {
      simulation_version: 'S04_20261122',
      station_count: features.length,
    },
    features,
  }
}

// 从磁盘受控路径读取 S04 站点 CSV 并返回 GeoJSON FeatureCollection
export function loadS04StationsGeoJSON(filePath) {
  const csvText = fs.readFileSync(filePath, 'utf8')
  return parseS04StationsCsvToGeoJSON(csvText)
}
