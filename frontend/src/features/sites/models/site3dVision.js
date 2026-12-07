// 3D 踏勘「上帝视角」光学滤镜配置与 HUD 遥测格式化纯函数（无 DOM 依赖）

export const VISION_FILTER_OPTIONS = [
  { key: 'normal', label: '常规', hudTag: 'OPTICAL' },
  { key: 'noir', label: '暗夜', hudTag: 'NOIR' },
  { key: 'flir', label: '热成像', hudTag: 'FLIR' },
  { key: 'nvg', label: '夜视', hudTag: 'NVG' },
]

export function getVisionFilterMeta(modeKey) {
  return VISION_FILTER_OPTIONS.find(item => item.key === modeKey) || VISION_FILTER_OPTIONS[0]
}

// 将方位角归一化到 [0, 360) 整数度，便于战术 HUD 显示 000° ~ 359°
export function normalizeHeadingDeg(bearing) {
  const num = Number(bearing)
  if (!Number.isFinite(num)) return 0
  const mod = ((Math.round(num) % 360) + 360) % 360
  return mod
}

// 将 MapLibre 相机状态格式化为极简 HUD 遥测字符串
export function formatTelemetryHud(camera) {
  if (!camera || typeof camera.lng !== 'number' || typeof camera.lat !== 'number') {
    return null
  }
  const latAbs = Math.abs(camera.lat).toFixed(4)
  const lngAbs = Math.abs(camera.lng).toFixed(4)
  const latDir = camera.lat >= 0 ? 'N' : 'S'
  const lngDir = camera.lng >= 0 ? 'E' : 'W'
  const hdg = normalizeHeadingDeg(camera.bearing)
  const pitch = Number.isFinite(Number(camera.pitch)) ? Math.round(Number(camera.pitch)) : 0
  const zoom = Number.isFinite(Number(camera.zoom)) ? Number(camera.zoom).toFixed(1) : '17.0'

  return {
    coordsText: `${latAbs}°${latDir}  ${lngAbs}°${lngDir}`,
    hdgText: `${String(hdg).padStart(3, '0')}°`,
    pitchText: `${pitch}°`,
    zoomText: `Z${zoom}`,
  }
}
