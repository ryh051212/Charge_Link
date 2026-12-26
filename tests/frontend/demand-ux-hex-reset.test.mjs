import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { findSharedEdgeMidpoint } from '../../frontend/src/features/map/composables/useDemandMapLayers.js'

const source = readFileSync(
  new URL('../../frontend/src/features/map/composables/useDemandMapLayers.js', import.meta.url),
  'utf8',
)

test('findSharedEdgeMidpoint 返回相邻六边形共享边中点，非相邻返回 null', () => {
  const hexA = [
    [116.400, 39.900],
    [116.402, 39.900],
    [116.403, 39.902],
    [116.402, 39.904],
    [116.400, 39.904],
    [116.399, 39.902],
    [116.400, 39.900],
  ]
  const hexAdjacent = [
    [116.402, 39.900],
    [116.404, 39.900],
    [116.405, 39.902],
    [116.404, 39.904],
    [116.402, 39.904],
    [116.403, 39.902],
    [116.402, 39.900],
  ]
  const hexFar = hexA.map(([lng, lat]) => [lng + 0.02, lat + 0.02])

  const mid = findSharedEdgeMidpoint(hexA, hexAdjacent)
  assert.ok(Array.isArray(mid))
  assert.ok(Math.abs(mid[0] - 116.4025) < 1e-6)
  assert.ok(Math.abs(mid[1] - 39.901) < 1e-6)
  assert.equal(findSharedEdgeMidpoint(hexA, hexFar), null)
  assert.equal(findSharedEdgeMidpoint(null, hexAdjacent), null)
})

test('选中格 mouseout 后 260ms 内进入相邻格可触发复位按钮，关闭显隐时清理残留', () => {
  assert.ok(source.includes('let lastExitedSelectedAt = 0'))
  assert.ok(/polygon\.on\('mouseout',[\s\S]*?lastExitedSelectedAt = Date\.now\(\)/.test(source))
  assert.ok(/lastExitedSelectedAt > 0 && Date\.now\(\) - lastExitedSelectedAt <= 260/.test(source))
  assert.ok(/function setHexGridOverlayVisibility\(visible\)[\s\S]*?if \(!visible\)[\s\S]*?clearHexResetMarker\(\)/.test(source))
  assert.ok(source.includes("btn.setAttribute('aria-label', '复位选中网格')"))
  assert.ok(source.includes('bubble: false'))
})
