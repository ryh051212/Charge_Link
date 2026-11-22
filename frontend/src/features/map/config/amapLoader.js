import AMapLoader from '@amap/amap-jsapi-loader'

// 缓存高德 JS API 2.0 单例加载 Promise，避免开发热更新或重新挂载时重复注入脚本
let amapLoadPromise = null

export function loadAMapSDK() {
  const key = import.meta.env.VITE_AMAP_KEY?.trim()
  const securityJsCode = import.meta.env.VITE_AMAP_SECURITY_CODE?.trim()

  if (!key) {
    return Promise.reject(
      new Error('未配置高德地图 Key：请在 frontend/.env.local 中填写 VITE_AMAP_KEY 与 VITE_AMAP_SECURITY_CODE'),
    )
  }

  if (typeof window !== 'undefined' && securityJsCode) {
    window._AMapSecurityConfig = {
      securityJsCode,
    }
  }

  if (!amapLoadPromise) {
    amapLoadPromise = AMapLoader.load({
      key,
      version: '2.0',
      plugins: ['AMap.Scale'],
    }).catch(error => {
      amapLoadPromise = null
      throw error
    })
  }

  return amapLoadPromise
}
