import test from 'node:test'
import assert from 'node:assert/strict'

import { clipLocalCity3DScene } from '../../scripts/lib/city3d-local-clip.mjs'
import {
  buildDirectionGuides3DGeoJSON,
  buildLocalRadiusCircleGeoJSON,
  buildProposedStation3DGeoJSON,
} from '../../frontend/src/features/sites/models/site3dPreview.js'

test('clipLocalCity3DScene 按 1km 半径毫秒级裁剪魏都区实测 3D 建筑并输出高度与地标统计', () => {
  // 许昌学院 / 东湖片区中心附近实测点
  const scene = clipLocalCity3DScene({
    lng: 113.847,
    lat: 34.032,
    radiusM: 900,
  })

  assert.equal(scene.radiusM, 900)
  assert.equal(scene.buildings.type, 'FeatureCollection')
  assert.ok(scene.stats.buildingCount > 50, '900m 范围内应裁剪出实测 3D 建筑群')
  assert.ok(scene.stats.buildingCount < 10000, '局部裁剪不应把全区 3.7 万栋全量返回')
  assert.ok(scene.stats.avgHeightM > 0)
  assert.ok(scene.stats.maxHeightM >= scene.stats.avgHeightM)
  assert.equal(scene.roads.type, 'FeatureCollection')

  // 非法坐标应明确抛错
  assert.throws(() => clipLocalCity3DScene({ lng: NaN, lat: 34.03 }), /经纬度/)
})

test('buildProposedStation3DGeoJSON 按站型枪数参数化生成多层 3D 充电站体块与导流线', () => {
  const micro = buildProposedStation3DGeoJSON({
    coordinates: [113.828, 34.035],
    stationConfig: { tier: 'micro', gunCount: 4, gunPowerKw: 60 },
    stationLabel: 'P1',
  })
  const hub = buildProposedStation3DGeoJSON({
    coordinates: [113.828, 34.035],
    stationConfig: { tier: 'hub', gunCount: 20, gunPowerKw: 180 },
    stationLabel: 'P2',
  })

  const microChargers = micro.features.filter(f => f.properties.part === 'charger')
  const hubChargers = hub.features.filter(f => f.properties.part === 'charger')
  assert.equal(microChargers.length, 4)
  assert.equal(hubChargers.length, 20)
  assert.ok(hub.features.some(f => f.properties.part === 'canopy' && f.properties.base > 4))
  assert.ok(hub.features.some(f => f.properties.part === 'transformer'))

  const circle = buildLocalRadiusCircleGeoJSON([113.828, 34.035], 1000, 32)
  assert.equal(circle.features.length, 1)
  assert.equal(circle.features[0].geometry.coordinates[0].length, 33)

  const guides = buildDirectionGuides3DGeoJSON({
    anchorCoords: [113.828, 34.035],
    primaryDirections: [
      { key: 'SE', label: '东南', avgReliefPct: 28.4, targetCoords: [113.836, 34.028] },
    ],
  })
  assert.equal(guides.lines.features.length, 1)
  assert.match(guides.labels.features[0].properties.text, /东南 减压 -28%/)
})
