import { evaluateSiteSelectionPoint, fetchSiteSelectionScenario } from '../../map/api/mapData.js'
import {
  computeStationConfigMetrics, DEFAULT_SITE_STATION_CLEARANCE_M, DISTRICT_ALL_ZONE_ID,
  LAND_ACQUISITION_MODES, STATION_POWER_OPTIONS, STATION_TIER_OPTIONS,
} from './siteSelection.js'

function stationConfig(raw) {
  if (raw == null) return computeStationConfigMetrics({ tier: 'standard' })
  if (!STATION_TIER_OPTIONS.some(t => t.key === raw.tier)
    || (raw.gunCount != null && (!Number.isInteger(raw.gunCount) || raw.gunCount < 2 || raw.gunCount > 32))
    || (raw.gunPowerKw != null && !STATION_POWER_OPTIONS.includes(raw.gunPowerKw))) {
    throw new Error('方案站型、枪数或功率无效')
  }
  return computeStationConfigMetrics(raw)
}

function constraint(value, label, min, max) {
  if (value == null) return null
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`方案${label}无效`)
  return value
}

// 所有网络请求与校验都在临时对象上进行；调用方只提交完整结果。
export async function prepareSavedPlan(plan, regions, signal) {
  const { region, scenario, max_stations: maxStations, selected_candidate_ids: ids } = plan
  const target = regions.find(item => item.id === region)
  if (!target) throw new Error(`方案所属研究区「${region}」未注册`)
  if (!/^(weekday|weekend)_(early_morning|morning|afternoon|night)$/.test(scenario)
    || !Number.isFinite(plan.threshold_minutes) || plan.threshold_minutes <= 0
    || !Number.isInteger(maxStations) || maxStations < 1 || maxStations > 20
    || !Array.isArray(ids) || new Set(ids).size !== ids.length || ids.length > maxStations
    || ids.some(id => typeof id !== 'string' || !id.trim())) throw new Error('方案时段、阈值、站数或站点编号无效')
  const snap = plan.snapshot ?? {}
  const c = snap.constraints ?? {}
  const candidates = snap.candidates ?? []
  if (typeof snap !== 'object' || Array.isArray(snap) || typeof c !== 'object' || Array.isArray(c)
    || !Array.isArray(candidates) || new Set(candidates.map(s => s?.id)).size !== candidates.length) {
    throw new Error('方案快照、站点或约束格式无效')
  }
  const mode = LAND_ACQUISITION_MODES.find(m => c.landMode ? m.key === c.landMode : m.label === c.landModeLabel)
  if (c.landMode && !mode) throw new Error('方案用地模式无效')
  const constraints = {
    budget: constraint(c.maxBudgetWan, '预算', 0, 5000),
    transformer: constraint(c.maxTotalTransformerKva, '配变容量', 0, 20000),
    queue: constraint(c.maxQueueMinutes, '排队上限', 0, 60),
    clearance: constraint(c.stationClearanceM, '站点间距', 150, 500) ?? DEFAULT_SITE_STATION_CLEARANCE_M,
    landPrice: constraint(c.maxLandPricePerM2, '地价上限', 1000, 6000),
    landMode: mode?.key ?? 'coop',
  }
  const config = stationConfig(snap.stationConfig)
  const data = await fetchSiteSelectionScenario(scenario, { region, signal })
  signal.throwIfAborted()
  const presets = new Map(data.candidates.map(s => [s.id, s]))
  const custom = []
  const travel = {}
  const missing = []
  const configs = new Map()
  const customSites = []
  for (const id of ids) {
    const saved = candidates.find(s => s?.id === id)
    const cfg = saved?.stationConfig ? stationConfig(saved.stationConfig) : config
    if (saved?.isCustom) {
      customSites.push({ id, saved, cfg })
      continue
    }
    const preset = presets.get(id)
    if (!preset || preset.feasible === false || !Object.keys(data.candidateTravelMinutes[id] ?? {}).length) {
      missing.push(id)
    } else if (saved?.stationConfig) {
      configs.set(id, cfg)
    }
  }
  if (missing.length) {
    throw new Error(`仅匹配 ${ids.length - missing.length} / ${ids.length}，缺失或不可用：${missing.join('、')}。原工作台未改变。`)
  }
  for (const { id, saved, cfg } of customSites) {
    const [lng, lat] = Array.isArray(saved.coordinates) ? saved.coordinates : []
    if (presets.has(id) || !Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) {
      throw new Error(`自定义站点 ${id} 坐标或编号无效`)
    }
    const radiusM = constraint(saved.searchRadiusM, '搜索半径', 1, 10000) ?? 1000
    const result = await evaluateSiteSelectionPoint({
      lng, lat, radiusM, stationClearanceM: constraints.clearance, maxLandPricePerM2: constraints.landPrice,
      stationConfig: cfg, pinExact: true, scenarioKey: scenario, region, signal,
    })
    signal.throwIfAborted()
    if (!result.feasible || !result.travelMinutes) throw new Error(`自定义站点 ${id} 评估未通过`)
    custom.push({
      ...result, id, rawId: id, code: 'P' + (custom.length + 1),
      zoneId: result.zoneId || DISTRICT_ALL_ZONE_ID, zoneCode: target.name + '全区',
      name: saved.name || id, shortName: saved.name || id, address: result.snappedRoadName || '',
      coordinates: result.coordinates || [lng, lat], searchRadiusM: radiusM,
      stationClearanceM: constraints.clearance, stationConfig: result.stationConfig || cfg,
      sourceType: 'custom_map_pick', sourceLabel: '方案回显站点', feasibilityChecks: result.checks,
      defaultChecklist: { parking: result.nearbyParking ? 'passed' : 'pending', land: 'pending', roadAccess: 'passed', power: 'pending' },
    })
    travel[id] = { scenarioKey: scenario, minutes: result.travelMinutes }
  }
  return { data, configs, constraints, config, custom, travel, ids: [...ids], maxStations }
}
