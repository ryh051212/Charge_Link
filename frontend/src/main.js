// 从 vue 包导入 createApp 工厂函数，用于创建独立的 Vue 应用实例
import { createApp } from 'vue'
// 引入全局基础样式，在根组件渲染前生效（保证字号、底色、盒模型统一）
import './style.css'
// 引入整个前端应用的顶层根组件 App.vue
import App from './App.vue'

// 1. createApp(App) 以 App 为根组件创建应用实例
// 2. .mount('#app') 查找 index.html 中的 <div id="app"></div>，执行 setup 并把真实 DOM 挂载进去
createApp(App).mount('#app')
