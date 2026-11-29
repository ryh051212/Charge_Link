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
// 导入新增选址实时路网可建性判别引擎，供地图点击选址接口实时计算
import { evaluateCustomSitePoint } from '../scripts/lib/site-selection-router.mjs'
// 导入魏都区 3D 城市建模 1km 局部裁剪模块，供新增选址局部 3D 实景踏勘按需调用
import { clipLocalCity3DScene } from '../scripts/lib/city3d-local-clip.mjs'

// 根据当前配置文件所在位置计算 frontend 目录的绝对路径
const configDir = fileURLToPath(new URL('.', import.meta.url))

// 受控只读资产路由映射表：路径 -> 白名单资产键名
const CONTROLLED_ASSET_ROUTES = {
  '/api/boundary': 'boundary',
  '/api/pois': 'pois',
  '/api/stations': 'stations',
  '/api/stations-dedup': 'stationsDedup',
  '/api/road-speeds': 'roadSpeeds',
  '/api/station-service-annotations': 'stationRoadAnnotations',
}

// 全城 3D 城市模型受控静态图层映射（仅允许按白名单键读取 08_魏都区3D城市建模）
const CITY3D_LAYER_KEYS = {
  buildings: 'city3dBuildings',
  landmarks: 'city3dLandmarks',
  roads: 'city3dRoads',
  road_labels: 'city3dRoadLabels',
  water: 'city3dWater',
  water_labels: 'city3dWaterLabels',
  landuse: 'city3dLanduse',
  boundary: 'city3dBoundary',
  mask: 'city3dMask',
}

function resolveControlledRouteAssetKey(reqUrl) {
  const [pathname, queryStr = ''] = String(reqUrl || '').split('?')
  if (pathname === '/api/city3d/layer') {
    const params = new URLSearchParams(queryStr)
    const name = params.get('name') || ''
    return CITY3D_LAYER_KEYS[name] || null
  }
  if (pathname === '/api/service-voronoi') {
    const params = new URLSearchParams(queryStr)
    const rawScenario = params.get('scenario') || 'weekday_morning'
    const candidateKey = `serviceVoronoi_${rawScenario}`
    return ASSET_FILES[candidateKey] ? candidateKey : 'serviceVoronoi_weekday_morning'
  }
  if (pathname === '/api/site-selection') {
    const params = new URLSearchParams(queryStr)
    const rawScenario = params.get('scenario') || 'weekday_night'
    const candidateKey = `siteSelection_${rawScenario}`
    return ASSET_FILES[candidateKey] ? candidateKey : 'siteSelection_weekday_night'
  }
  return CONTROLLED_ASSET_ROUTES[pathname] || null
}

// 受控本地数据接口中间件：
// 在尚未引入独立 Python 后端阶段，为前端提供与正式后端同路径的只读 /api/* 接口；
// 后续切换到 FastAPI 时，前端请求代码无需改动。
function attachControlledAssetApi(middlewares) {
  middlewares.use((req, res, next) => {
    const [pathname, queryStr = ''] = String(req.url || '').split('?')
    if (req.method === 'GET' && pathname === '/api/site-selection/evaluate-point') {
      try {
        const params = new URLSearchParams(queryStr)
        const stationConfig = (params.has('tier') || params.has('gunCount') || params.has('gunPowerKw'))
          ? {
            tier: params.get('tier') || undefined,
            gunCount: params.has('gunCount') ? Number(params.get('gunCount')) : undefined,
            gunPowerKw: params.has('gunPowerKw') ? Number(params.get('gunPowerKw')) : undefined,
          }
          : null
        const parseBoolParam = (key, fallback) => {
          if (!params.has(key)) return fallback
          const raw = String(params.get(key) || '').trim().toLowerCase()
          if (raw === '1' || raw === 'true') return true
          if (raw === '0' || raw === 'false') return false
          return fallback
        }
        const result = evaluateCustomSitePoint({
          lng: Number(params.get('lng')),
          lat: Number(params.get('lat')),
          scenarioKey: params.get('scenario') || 'weekday_morning',
          radiusM: params.has('radiusM') ? Number(params.get('radiusM')) : undefined,
          roadCorridorM: params.has('roadCorridorM') ? Number(params.get('roadCorridorM')) : undefined,
          stationClearanceM: params.has('stationClearanceM') ? Number(params.get('stationClearanceM')) : undefined,
          maxLandPricePerM2: params.has('maxLandPricePerM2') ? Number(params.get('maxLandPricePerM2')) : null,
          excludeBuildings: parseBoolParam('excludeBuildings', true),
          onlyFitArea: parseBoolParam('onlyFitArea', true),
          requireParkingOnly: parseBoolParam('requireParkingOnly', false),
          avoidCongestedRoads: parseBoolParam('avoidCongestedRoads', false),
          pinExact: parseBoolParam('pinExact', false),
          stationConfig,
        })
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(result))
      } catch (error) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ error: error?.message || '选点实时判别失败' }))
      }
      return
    }

    if (req.method === 'GET' && pathname.startsWith('/api/city3d/glyphs/')) {
      // MapLibre 中文注记由 localIdeographFontFamily 本地栅格化，仅需合法空 PBF 响应兜底零星 ASCII 字符以避免 404
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/x-protobuf')
      res.setHeader('Cache-Control', 'public, max-age=86400')
      res.end(Buffer.alloc(0))
      return
    }

    if (req.method === 'GET' && pathname === '/api/city3d/local-scene') {
      const params = new URLSearchParams(queryStr)
      try {
        const scene = clipLocalCity3DScene({
          lng: Number(params.get('lng')),
          lat: Number(params.get('lat')),
          radiusM: params.has('radiusM') ? Number(params.get('radiusM')) : 1000,
        })
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(scene))
      } catch (error) {
        res.statusCode = 400
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ error: error?.message || '局部 3D 场景裁剪失败' }))
      }
      return
    }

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
      const isJsonOnly = (
        assetKey === 'stationRoadAnnotations'
        || assetKey.startsWith('serviceVoronoi_')
        || assetKey.startsWith('siteSelection_')
      )
      const contentType = isJsonOnly
        ? 'application/json; charset=utf-8'
        : 'application/geo+json; charset=utf-8'
      res.setHeader('Content-Type', contentType)
      if (assetKey.startsWith('city3d')) {
        res.setHeader('Cache-Control', 'public, max-age=3600')
      }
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
