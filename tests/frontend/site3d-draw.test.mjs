import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildCircleRingWgs84,
  buildDrawFeaturesGeoJSON,
  calcDistanceMeters,
  calcPolygonAreaM2,
  calcPolylineMeters,
  formatAreaLabel,
  formatDistanceLabel,
  summarizeDrawItem,
} from '../../frontend/src/features/sites/models/site3dDraw.js'

test('site3dDraw: 测距、多边形面积与圆环计算正确', () => {
  const p1 = [113.82, 34.03]
  const p2 = [113.82, 34.031] // 纬度差 0.001° ≈ 111.2m
  const dist = calcDistanceMeters(p1, p2)
  assert.ok(dist > 108 && dist < 114, `距离应在 111m 附近，实际 ${dist}`)

  const lineLen = calcPolylineMeters([p1, p2, [113.821, 34.031]])
  assert.ok(lineLen > 195 && lineLen < 210)

  // 约 111m × 92m ≈ 10,200 ㎡ 矩形
  const rect = [
    [113.82, 34.03],
    [113.821, 34.03],
    [113.821, 34.031],
    [113.82, 34.031],
  ]
  const area = calcPolygonAreaM2(rect)
  assert.ok(area > 9500 && area < 10800, `矩形面积应在 10200 ㎡ 附近，实际 ${area}`)

  const ring = buildCircleRingWgs84(p1, 150, 32)
  assert.equal(ring.length, 33)
  assert.deepEqual(ring[0], ring[32])
})

test('site3dDraw: GeoJSON 样式属性与读数格式化正确', () => {
  assert.equal(formatDistanceLabel(245.6), '246 m')
  assert.equal(formatDistanceLabel(1350), '1.35 km')
  assert.equal(formatAreaLabel(12500), '1.25 公顷')

  const fc = buildDrawFeaturesGeoJSON([
    {
      id: 'd1',
      tool: 'line',
      points: [[113.82, 34.03], [113.82, 34.031]],
      style: { color: '#f97316', strokeWidth: 5, pointSize: 9, fillOpacity: 0.3 },
    },
  ])
  const lineFeat = fc.features.find(f => f.properties.kind === 'line')
  assert.equal(lineFeat.properties.color, '#f97316')
  assert.equal(lineFeat.properties.strokeWidth, 5)

  const summary = summarizeDrawItem({
    tool: 'circle',
    points: [[113.82, 34.03], [113.82, 34.031]],
  })
  assert.ok(summary.label.startsWith('R '))
})
