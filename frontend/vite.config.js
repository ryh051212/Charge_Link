import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
// 导入官方 Vue 插件，用于把 .vue 单文件组件编译成浏览器可执行的 JS/CSS
import vue from '@vitejs/plugin-vue'
// 导入 Vite 配置辅助函数
import { defineConfig } from 'vite'
// 导入受控资产路径映射函数，避免把大数据直接散落复制进前端源码目录
import { ASSET_FILES, resolveAssetFile } from '../scripts/lib/source-paths.mjs'
// 导入新增选址实时路网可建性判别引擎，供地图点击选址接口实时计算
import { evaluateCustomSitePoint } from '../scripts/lib/site-selection-router.mjs'
// 导入魏都区 3D 城市建模 1km 局部裁剪模块，供新增选址局部 3D 实景踏勘按需调用
import { clipLocalCity3DScene } from '../scripts/lib/city3d-local-clip.mjs'

// 根据当前配置文件所在位置计算 frontend 目录的绝对路径
const configDir = fileURLToPath(new URL('.', import.meta.url))

// 全城 3D 城市模型受控静态图层映射（仅允许按白名单键读取 08_魏都区3D城市建模）
// 注：原有 8 个业务只读数据接口已于 B2–B3 全部迁移至 FastAPI，此处仅保留尚未迁移的 3D 图层。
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
  return null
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
      const content = fs.readFileSync(filePath, 'utf8')
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/geo+json; charset=utf-8')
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

// 已迁移到 FastAPI 的接口逐条登记在这里，由 Vite 转发到本机后端（npm run dev:backend）。
// 注意：Vite 代理默认做前缀匹配，/api/site-selection 用 bypass 放行尚未迁移的 /api/site-selection/evaluate-point。
const FASTAPI_ORIGIN = 'http://127.0.0.1:8000'
const FASTAPI_PROXY_ROUTES = {
  '/api/health': FASTAPI_ORIGIN,
  '/api/login': FASTAPI_ORIGIN,
  '/api/check-auth': FASTAPI_ORIGIN,
  '/api/logout': FASTAPI_ORIGIN,
  '/api/boundary': FASTAPI_ORIGIN,
  '/api/pois': FASTAPI_ORIGIN,
  '/api/stations': FASTAPI_ORIGIN,
  '/api/stations-dedup': FASTAPI_ORIGIN,
  '/api/road-speeds': FASTAPI_ORIGIN,
  '/api/station-service-annotations': FASTAPI_ORIGIN,
  '/api/service-voronoi': FASTAPI_ORIGIN,
  '/api/coverage': FASTAPI_ORIGIN,
  '/api/siting': FASTAPI_ORIGIN,
  '/api/plans': FASTAPI_ORIGIN,
  '/api/site-selection': {
    target: FASTAPI_ORIGIN,
    bypass(req) {
      if (req.url && req.url.startsWith('/api/site-selection/evaluate-point')) {
        return req.url
      }
      return undefined
    },
  },
}

// 导出 Vite 构建与开发服务器配置
export default defineConfig({
  root: configDir,
  plugins: [vue(), chargelinkAssetApiPlugin()],
  server: { proxy: FASTAPI_PROXY_ROUTES },
  preview: { proxy: FASTAPI_PROXY_ROUTES },
})
