import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatTelemetryHud,
  getVisionFilterMeta,
  normalizeHeadingDeg,
  VISION_FILTER_OPTIONS,
} from '../../frontend/src/features/sites/models/site3dVision.js'

test('site3dVision: 光学滤镜配置与默认回退正确', () => {
  assert.equal(VISION_FILTER_OPTIONS.length, 4)
  assert.equal(getVisionFilterMeta('flir').hudTag, 'FLIR')
  assert.equal(getVisionFilterMeta('unknown').key, 'normal')
})

test('site3dVision: 方位角归一化与 HUD 遥测格式化正确', () => {
  assert.equal(normalizeHeadingDeg(-24), 336)
  assert.equal(normalizeHeadingDeg(360), 0)
  assert.equal(normalizeHeadingDeg(725), 5)

  const hud = formatTelemetryHud({
    lng: 113.824179,
    lat: 34.03474,
    zoom: 17.24,
    pitch: 58.2,
    bearing: -24,
  })
  assert.deepEqual(hud, {
    coordsText: '34.0347°N  113.8242°E',
    hdgText: '336°',
    pitchText: '58°',
    zoomText: 'Z17.2',
  })
  assert.equal(formatTelemetryHud(null), null)
})
