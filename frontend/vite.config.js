import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
// 导入官方 Vue 插件，用于把 .vue 单文件组件编译成浏览器可执行的 JS/CSS
import vue from '@vitejs/plugin-vue'
// 导入 Vite 配置辅助函数
import { defineConfig } from 'vite'
// 导入受控资产路径映射函数，避免把大数据直接散落复制进前端源码目录
import { ASSET_FILES, resolveAssetFile } from '../scripts/lib/source-paths.mjs'
// 导入 S04 充电站 CSV → GeoJSON 转换器，使 /api/stations 直接输出 276 座情景站点
import { loadS04StationsGeoJSON } from '../scripts/lib/s04-stations.mjs'

// 根据当前配置文件所在位置计算 frontend 目录的绝对路径
const configDir = fileURLToPath(new URL('.', import.meta.url))

// 受控只读资产路由映射表：路径 -> 白名单资产键名
const CONTROLLED_ASSET_ROUTES = {
  '/api/boundary': 'boundary',
  '/api/pois': 'pois',
  '/api/stations': 'stations',
  '/api/road-speeds': 'roadSpeeds',
  '/api/station-service-annotations': 'stationRoadAnnotations',
}

function resolveControlledRouteAssetKey(reqUrl) {
  const [pathname, queryStr = ''] = String(reqUrl || '').split('?')
  if (pathname === '/api/service-voronoi') {
    const params = new URLSearchParams(queryStr)
    const rawScenario = params.get('scenario') || 'weekday_morning'
    const candidateKey = `serviceVoronoi_${rawScenario}`
    return ASSET_FILES[candidateKey] ? candidateKey : 'serviceVoronoi_weekday_morning'
  }
  return CONTROLLED_ASSET_ROUTES[pathname] || null
}

// 受控本地数据接口中间件：
// 在尚未引入独立 Python 后端阶段，为前端提供与正式后端同路径的只读 /api/* 接口；
// 后续切换到 FastAPI 时，前端请求代码无需改动。
function attachControlledAssetApi(middlewares) {
  middlewares.use((req, res, next) => {
    const assetKey = req.method === 'GET' ? resolveControlledRouteAssetKey(req.url) : null
    if (!assetKey) {
      next()
      return
    }

    const filePath = resolveAssetFile(assetKey)
    if (!filePath || !fs.existsSync(filePath)) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({
        error: `未找到受控资产文件：${ASSET_FILES[assetKey]}`,
      }))
      return
    }

    try {
      // S04 充电站资产为 CSV 表格，按需实时转换为标准 GeoJSON 响应；其余资产直接透传文本
      const content = assetKey === 'stations' && filePath.toLowerCase().endsWith('.csv')
        ? JSON.stringify(loadS04StationsGeoJSON(filePath))
        : fs.readFileSync(filePath, 'utf8')
      res.statusCode = 200
      const isJsonOnly = assetKey === 'stationRoadAnnotations' || assetKey.startsWith('serviceVoronoi_')
      const contentType = isJsonOnly
        ? 'application/json; charset=utf-8'
        : 'application/geo+json; charset=utf-8'
      res.setHeader('Content-Type', contentType)
      res.end(content)
    } catch (error) {
      res.statusCode = 500
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({
        error: `读取受控资产失败：${error.message}`,
      }))
    }
  })
}

// 封装成标准 Vite 插件，同时支持开发模式（dev）与构建预览模式（preview）
function chargelinkAssetApiPlugin() {
  return {
    name: 'chargelink-controlled-asset-api',
    configureServer(server) {
      attachControlledAssetApi(server.middlewares)
    },
    configurePreviewServer(server) {
      attachControlledAssetApi(server.middlewares)
    },
  }
}

// 导出 Vite 构建与开发服务器配置
export default defineConfig({
  root: configDir,
  plugins: [vue(), chargelinkAssetApiPlugin()],
})
