import test from 'node:test'
import assert from 'node:assert/strict'
import { campusBuildingIds, campusInView, XCU_VIEWS } from '../../frontend/src/features/map/models/xcuCampus.js'

test('校园替换仅匹配许昌学院保留楼栋，保留编号 0，排除校外同名楼', () => {
  const features = [
    { id: 0, cl: '许昌学院', cat: 'xcu_preserved' },
    { id: 8, cl: '许昌学院', cat: 'xcu_preserved' },
    { id: 60, cl: '许昌学院', cat: 'residential' },
    { id: 61, cl: '其他', cat: 'xcu_preserved' },
  ].map(properties => ({ properties }))
  assert.deepEqual(campusBuildingIds({ features }), [0, 8])
})

test('近景在校园边缘仍显示，全区远景与校外关闭模型', () => {
  const bounds = (x,y) => ({
    getWest: () => x - .0001, getEast: () => x + .0001,
    getNorth: () => y + .0001, getSouth: () => y - .0001,
  })
  for (const { lng, lat, zoom } of XCU_VIEWS) {
    assert.ok(campusInView(bounds(lng, lat), zoom))
  }
  assert.ok(campusInView(bounds(113.86918, 34.045), 18))
  assert.equal(campusInView(bounds(113.863, 34.045), 13.8), false)
  assert.equal(campusInView(bounds(113.82, 34.03), 19), false)
})
