import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 项目代码根目录：scripts/lib/source-paths.mjs 向上退两级即为 ChargeLink 根目录
export const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const SITE_SELECTION_ASSET_DIR = '99_新数据待整理/魏都区新增选址候选与10分钟耗时_L01_20261204_v3'
export const DEMAND_MCS_ASSET_DIR = '99_新数据待整理/魏都区需求GFA蒙特卡洛_D01_20261228'

// 整理后的资产根目录：优先使用环境变量 CHARGELINK_ASSET_ROOT，其次使用同级 Cl资产整理；
// 若当前运行在独立 Git worktree 中导致同级目录不存在，则安全兜底至主学习目录的 Cl资产整理。
export function assetRoot() {
  const configured = process.env.CHARGELINK_ASSET_ROOT?.trim()
  if (configured) {
    return path.resolve(configured)
  }
  const siblingRoot = path.resolve(PROJECT_ROOT, '..', 'Cl资产整理')
  if (fs.existsSync(siblingRoot)) {
    return siblingRoot
  }
  const fallbackRoot = path.resolve('D:/jstrae/项目学习/Cl资产整理')
  if (fs.existsSync(fallbackRoot)) {
    return fallbackRoot
  }
  return siblingRoot
}

// 受控资产白名单映射表：
// 只允许读取在此显式登记过的数据文件，禁止把浏览器请求直接拼接成任意磁盘路径。
export const ASSET_FILES = {
  // 许昌市魏都区研究边界（坐标系：EPSG:4326 / WGS84，1 个 Polygon 要素）
  boundary: '02_研究区基础数据/boundary/weidu_boundary.geojson',
  // 许昌市魏都区五类高德 POI 点位（坐标系：EPSG:4326 / WGS84，共 1,993 条记录）
  pois: '02_研究区基础数据/pois/pois.geojson',
  // 许昌市魏都区既有 247 座充电站 S04 情景补全集（沿用原 247 座高德站点，匹配 S04 并对无对应站点做情景模拟补全）
  stations: '99_新数据待整理/魏都区充电站247情景补全_S04_20261122/charging_stations_247_s04_enriched.geojson',
  // S08 物理去重与楼内/地库识别充电站集（剔除 2 换电站、合并 22 组 <=45m 同址重复/同场站点，保留原始 247 不覆盖）
  stationsDedup: '99_新数据待整理/魏都区充电站物理去重_S08_20261129/charging_stations_physical_dedup_s08.geojson',
  substationsPoints: '99_新数据待整理/魏都区变电站数据_20261203/weidu_substations_osm_points_20261203_v01.geojson',
  substationsPolygons: '99_新数据待整理/魏都区变电站数据_20261203/weidu_substations_osm_polygons_20261203_v01.geojson',
  // 原始 247 座高德充电地点底表（只读保留）
  stationsRaw247: '02_研究区基础数据/charging/charging_stations.geojson',
  // S04 情景配套参数与原始 276 站点参考表（按白名单只读访问）
  s04Stations276: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/04_充电站供给与成本缺失属性情景_276站点.csv',
  s04Parameters: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/01_情景参数与模拟方法总表.csv',
  s04ActivityWeights: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/01b_四时段活动强度权重表.csv',
  s04ParcelDemand: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/02_功能地块缺失属性与2026四时段需求_1260地块.csv',
  s04HexDemand: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/03_六边形网格缺失属性与2026四时段需求_168网格.csv',
  s04Validation: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/校验结果.json',
  // S05 遥感提取与补全魏都区建筑轮廓与真实河湖水体（EPSG:4326 / WGS84，用于选址扣除建筑物与水体）
  buildings3d: '99_新数据待整理/魏都区三维地形与建筑_S05_20261123/weidu_3d_buildings.geojson',
  waterPolygons: '99_新数据待整理/魏都区三维地形与建筑_S05_20261123/weidu_water_polygons.geojson',
  // OSM 真实用地、居住区、加油站安全红线与停车载体（EPSG:4326 / WGS84，460 要素）
  sitingContext: '01_业务数据/processed/weidu-siting-context.geojson',
  // S06 多源融合路网速度规划与拥堵情景 GeoJSON + 247 座充电站路网服务能力标注（只读访问）
  roadNetwork: '02_研究区基础数据/roads/road_network.json',
  roadSpeeds: '99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/weidu_roads_speed_scenarios.geojson',
  stationRoadAnnotations: '99_新数据待整理/魏都区路网速度与拥堵情景_S06_20261124/station_service_road_annotations.json',
  // S07 纯道路耗时（不计排队）10 分钟路网时间泰森分区与可重叠影响范围（8 情景白名单）
  serviceVoronoiIndex: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/index.json',
  serviceVoronoi_weekday_early_morning: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekday_early_morning.json',
  serviceVoronoi_weekday_morning: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekday_morning.json',
  serviceVoronoi_weekday_afternoon: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekday_afternoon.json',
  serviceVoronoi_weekday_night: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekday_night.json',
  serviceVoronoi_weekend_early_morning: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekend_early_morning.json',
  serviceVoronoi_weekend_morning: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekend_morning.json',
  serviceVoronoi_weekend_afternoon: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekend_afternoon.json',
  serviceVoronoi_weekend_night: '99_新数据待整理/魏都区路网泰森分区与10分钟范围_S07_20261124/service_voronoi_10min_weekend_night.json',
  // L01 固定 10 分钟纯道路耗时新增选址候选与片区耗时矩阵（8 情景白名单）
  siteSelectionIndex: `${SITE_SELECTION_ASSET_DIR}/index.json`,
  siteSelection_weekday_early_morning: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekday_early_morning.json`,
  siteSelection_weekday_morning: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekday_morning.json`,
  siteSelection_weekday_afternoon: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekday_afternoon.json`,
  siteSelection_weekday_night: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekday_night.json`,
  siteSelection_weekend_early_morning: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekend_early_morning.json`,
  siteSelection_weekend_morning: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekend_morning.json`,
  siteSelection_weekend_afternoon: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekend_afternoon.json`,
  siteSelection_weekend_night: `${SITE_SELECTION_ASSET_DIR}/site_selection_10min_weekend_night.json`,
  // D01 纯潜在需求（建筑 GFA 精确相交 + 200m 平滑 + 重力马尔可夫 + 固定种子 SOC 蒙特卡洛）
  demandMcsIndex: `${DEMAND_MCS_ASSET_DIR}/index.json`,
  demandMcsMaup: `${DEMAND_MCS_ASSET_DIR}/maup_report.json`,
  demandMcsTraces: `${DEMAND_MCS_ASSET_DIR}/sample_traces.json`,
  demandMcsGfaWeights: `${DEMAND_MCS_ASSET_DIR}/hex_gfa_weights_500m.json`,
  demandMcs_weekday_early_morning: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekday_early_morning.json`,
  demandMcs_weekday_morning: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekday_morning.json`,
  demandMcs_weekday_afternoon: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekday_afternoon.json`,
  demandMcs_weekday_night: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekday_night.json`,
  demandMcs_weekend_early_morning: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekend_early_morning.json`,
  demandMcs_weekend_morning: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekend_morning.json`,
  demandMcs_weekend_afternoon: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekend_afternoon.json`,
  demandMcs_weekend_night: `${DEMAND_MCS_ASSET_DIR}/demand_gfa_mcs_weekend_night.json`,
  // 08 许昌市魏都区 3D 城市建模归档资产（37,071 栋实测建筑 + 14 座分层精模地标 + 路网水系用地与注记，WGS84）
  city3dBuildings: '08_魏都区3D城市建模/buildings_all.geojson',
  city3dLandmarks: '08_魏都区3D城市建模/hero_landmarks_3d.geojson',
  city3dRoads: '08_魏都区3D城市建模/roads.geojson',
  city3dRoadLabels: '08_魏都区3D城市建模/road_labels.geojson',
  city3dWater: '08_魏都区3D城市建模/water.geojson',
  city3dWaterLabels: '08_魏都区3D城市建模/water_labels.geojson',
  city3dLanduse: '08_魏都区3D城市建模/landuse.geojson',
  city3dBoundary: '08_魏都区3D城市建模/boundary.geojson',
  city3dMask: '08_魏都区3D城市建模/weidu_mask.geojson',
}

// 默认研究区与区域注册表路径（与 backend/paths.py 保持同口径）
export const DEFAULT_REGION_ID = 'weidu'
export const REGIONS_MANIFEST_REL_PATH = '01_业务数据/managed/regions.json'
const REGION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

// 根据白名单键名解析对应的绝对文件路径；未登记的键名直接返回 null
export function resolveAssetFile(assetKey) {
  const relativePath = ASSET_FILES[assetKey]
  if (!relativePath) return null
  return path.join(assetRoot(), relativePath)
}

function isWithinRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath)
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function isValidRegionId(regionId) {
  return typeof regionId === 'string' && REGION_ID_RE.test(regionId.trim())
}

// 读取多区域注册表；缺失时回退内置 weidu 配置
export function loadRegionsRegistry() {
  const rootDir = path.resolve(assetRoot())
  const registry = {
    [DEFAULT_REGION_ID]: {
      id: DEFAULT_REGION_ID,
      name: '魏都区',
      city: '许昌市',
      district: '魏都区',
      center_wgs84: [113.85, 34.04],
      default_zoom: 12,
      ev_total_vehicles: 13311.1,
      is_simulated: false,
      assets: { ...ASSET_FILES },
    },
  }
  let defaultRegion = DEFAULT_REGION_ID

  const manifestPath = path.resolve(rootDir, REGIONS_MANIFEST_REL_PATH)
  if (!isWithinRoot(rootDir, manifestPath) || !fs.existsSync(manifestPath)) {
    return { defaultRegion, regions: registry }
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (parsed && typeof parsed.regions === 'object' && parsed.regions !== null) {
      for (const [key, item] of Object.entries(parsed.regions)) {
        if (!isValidRegionId(key) || !item || typeof item !== 'object') continue
        const regionId = key.trim()
        registry[regionId] = {
          ...item,
          id: regionId,
          assets: item.assets && typeof item.assets === 'object' ? { ...item.assets } : {},
        }
      }
    }
    if (typeof parsed?.default_region === 'string' && registry[parsed.default_region.trim()]) {
      defaultRegion = parsed.default_region.trim()
    }
  } catch {
    // 注册表 JSON 解析失败时保留内置默认配置
  }

  return { defaultRegion, regions: registry }
}

// 按研究区与资产键名解析绝对文件路径；防路径穿越越权读取
export function resolveRegionAssetFile(regionId, assetKey) {
  const { defaultRegion, regions } = loadRegionsRegistry()
  const targetId = typeof regionId === 'string' && regionId.trim() ? regionId.trim() : defaultRegion
  if (!isValidRegionId(targetId) || !regions[targetId]) return null

  const entry = regions[targetId]
  const assets = entry.assets || {}
  let relPath = typeof assets[assetKey] === 'string' ? assets[assetKey].trim() : ''

  if (!relPath && assetKey.startsWith('serviceVoronoi_') && typeof assets.serviceVoronoiPattern === 'string') {
    const scenario = assetKey.slice('serviceVoronoi_'.length)
    relPath = assets.serviceVoronoiPattern.replace('{scenario}', scenario).trim()
  }
  if (!relPath && assetKey.startsWith('siteSelection_') && typeof assets.siteSelectionPattern === 'string') {
    const scenario = assetKey.slice('siteSelection_'.length)
    relPath = assets.siteSelectionPattern.replace('{scenario}', scenario).trim()
  }
  if (!relPath && targetId === DEFAULT_REGION_ID) {
    relPath = ASSET_FILES[assetKey] || ''
  }
  if (!relPath) return null

  const rootDir = path.resolve(assetRoot())
  const resolved = path.resolve(rootDir, relPath)
  if (!isWithinRoot(rootDir, resolved)) return null
  return resolved
}

export function listRegisteredRegions() {
  const { defaultRegion, regions } = loadRegionsRegistry()
  return {
    defaultRegion,
    regions: Object.values(regions),
  }
}
