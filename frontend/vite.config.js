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

export default defineConfig({
  root: configDir,
  plugins: [vue(), tailwindcss()],
  server: { proxy: FASTAPI_PROXY_ROUTES },
  preview: { proxy: FASTAPI_PROXY_ROUTES },
})
