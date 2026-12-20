import { fileURLToPath } from 'node:url'
// 导入官方 Vue 插件，用于把 .vue 单文件组件编译成浏览器可执行的 JS/CSS
import vue from '@vitejs/plugin-vue'
// 导入 Tailwind CSS v4 Vite 插件，供站点回传工作台等模块使用原子化工具类
import tailwindcss from '@tailwindcss/vite'
// 导入 Vite 配置辅助函数
import { defineConfig } from 'vite'

// 根据当前配置文件所在位置计算 frontend 目录的绝对路径
const configDir = fileURLToPath(new URL('.', import.meta.url))

// 全部 /api/* 接口已完整迁移至 Python FastAPI（127.0.0.1:8000）；
// Vite 在开发与预览模式下仅负责前端资源编译与统一代理转发。
const FASTAPI_ORIGIN = 'http://127.0.0.1:8000'
const FASTAPI_PROXY_ROUTES = {
  '/api': FASTAPI_ORIGIN,
}

// 拆分第三方重型依赖（MapLibre / Three.js / Vue 运行时 / 地图定位工具），
// 配合业务组件 defineAsyncComponent 懒加载，让登录页与 2D 首屏无需下载 3D 渲染引擎。
function resolveVendorChunk(id) {
  if (!id.includes('node_modules')) return undefined
  if (id.includes('maplibre-gl')) return 'vendor-maplibre'
  if (id.includes('/three/') || id.includes('\\three\\')) return 'vendor-three'
  if (id.includes('@amap/') || id.includes('coordtransform')) return 'vendor-geo'
  if (id.includes('/vue/') || id.includes('\\vue\\') || id.includes('@vue/')) return 'vendor-vue'
  return undefined
}

export default defineConfig({
  root: configDir,
  plugins: [vue(), tailwindcss()],
  build: {
    rolldownOptions: {
      output: {
        manualChunks: resolveVendorChunk,
      },
    },
  },
  server: { proxy: FASTAPI_PROXY_ROUTES },
  preview: { proxy: FASTAPI_PROXY_ROUTES },
})
