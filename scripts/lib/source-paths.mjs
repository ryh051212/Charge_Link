import path from 'node:path'
import { fileURLToPath } from 'node:url'

// 项目代码根目录：scripts/lib/source-paths.mjs 向上退两级即为 ChargeLink 根目录
export const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url))

// 整理后的资产根目录：默认指向同级目录 Cl资产整理，也允许通过环境变量 CHARGELINK_ASSET_ROOT 显式覆盖
export function assetRoot() {
  const configured = process.env.CHARGELINK_ASSET_ROOT?.trim()
  if (configured) {
    return path.resolve(configured)
  }
  return path.resolve(PROJECT_ROOT, '..', 'Cl资产整理')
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
  // 原始 247 座高德充电地点底表（只读保留）
  stationsRaw247: '02_研究区基础数据/charging/charging_stations.geojson',
  // S04 情景配套参数与原始 276 站点参考表（按白名单只读访问）
  s04Stations276: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/04_充电站供给与成本缺失属性情景_276站点.csv',
  s04Parameters: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/01_情景参数与模拟方法总表.csv',
  s04ActivityWeights: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/01b_四时段活动强度权重表.csv',
  s04ParcelDemand: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/02_功能地块缺失属性与2026四时段需求_1260地块.csv',
  s04HexDemand: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/03_六边形网格缺失属性与2026四时段需求_168网格.csv',
  s04Validation: '99_新数据待整理/魏都区缺失数据情景模拟_S04_20261122/校验结果.json',
  // S06 多源融合路网速度规划与拥堵情景 GeoJSON + 247 座充电站路网服务能力标注（只读访问）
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
}

// 根据白名单键名解析对应的绝对文件路径；未登记的键名直接返回 null
export function resolveAssetFile(assetKey) {
  const relativePath = ASSET_FILES[assetKey]
  if (!relativePath) return null
  return path.join(assetRoot(), relativePath)
}
