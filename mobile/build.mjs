import { build } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

// 复用主仓库的 Vite 和移动工程的依赖、环境变量，不复制配置或密钥。
const root = resolve('.tmp/cl-apk')
await build({
  configFile: false,
  root,
  envDir: resolve('../ChargeLink_AI/mobile-liquid-glass'),
  base: './',
  resolve: { alias: { '@': resolve(root, 'src') } },
  plugins: [tailwindcss()],
  build: { outDir: process.argv[2] || 'dist', target: 'es2020' },
})
