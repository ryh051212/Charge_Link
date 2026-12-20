import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectArea, uniqueReferences } from './src/lib/suggestionGeometry.js'

const base = { name: '测试位置', lng: 113.84, lat: 34.02, radius: 0 }
const at = (metres, radius = 0, source = 2) => ({
  ...base, lat: base.lat + metres * 180 / (6371000 * Math.PI), radius, source,
})
const checks = [
  ['同一地点', base, [at(0)], 1],
  ['近邻点', base, [at(59)], 1],
  ['排除远点', base, [at(61)], 0],
  ['范围含单点', at(0, 250), [at(249)], 1],
  ['不额外扩张边界', at(0, 250), [at(251)], 0],
  ['点在他人范围内', base, [at(300, 350)], 1],
  ['两圆心均在对方圆外仍相交', at(0, 200), [at(450, 300)], 1],
  ['不同半径内含', at(0, 900), [at(100, 150)], 1],
  ['分离的圆', at(0, 200), [at(501, 300)], 0],
  ['本人不计入他人', base, [{ ...at(0), mine: true }], 0],
  ['同一设备多个地点只计一次', base, [at(7), at(19), at(24, 0, 3)], 2],
]
for (const [name, area, others, count] of checks) {
  test(name, () => assert.equal(inspectArea(area, others).count, count))
}
test('圈内建议中心与交集分开统计', () => {
  const area = inspectArea(at(0, 200), [at(120), at(300, 150, 3)])
  assert.equal(area.included.length, 1)
  assert.equal(area.count, 2)
})
test('相同参考位置按不同设备汇总，忽略失效关联和同设备记录', () => {
  const items = [1, 2, 2, 3].map((source, id) => ({ ...base, id, source }))
  const references = [[0,1], [0,2], [2,3], [1,2], [6,7]].map(([a,b]) => ({ ...base, a, b }))
  const points = uniqueReferences({ items, references })
  assert.equal(points.length, 1)
  assert.equal(points[0].count, 3)
})
