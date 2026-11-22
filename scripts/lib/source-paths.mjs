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
  // 许昌市魏都区充电地点（坐标系：EPSG:4326 / WGS84，共 247 条记录；含边界外备选与待核验开放属性）
  stations: '02_研究区基础数据/charging/charging_stations.geojson',
}

// 根据白名单键名解析对应的绝对文件路径；未登记的键名直接返回 null
export function resolveAssetFile(assetKey) {
  const relativePath = ASSET_FILES[assetKey]
  if (!relativePath) return null
  return path.join(assetRoot(), relativePath)
}
