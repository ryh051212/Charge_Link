import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  clampHexSideLength,
  computeHexPoiWeightedCentroid,
  extractGridFeatureSummary,
  findHexGridSummaryAtLngLat,
  generateWeiduHexGrid,
  HEX_SIDE_DEFAULT_M,
  HEX_SIDE_MAX_M,
  HEX_SIDE_MIN_M,
  hexAreaKm2,
  isPointInsideBoundaryGeoJSON,
} from '../../frontend/src/features/map/models/hexGrid.js'

test('clampHexSideLength constrains values inside 500-800m bounds', () => {
  assert.equal(HEX_SIDE_MIN_M, 500)
  assert.equal(HEX_SIDE_MAX_M, 800)
  assert.equal(clampHexSideLength(50), 500)
  assert.equal(clampHexSideLength(499), 500)
  assert.equal(clampHexSideLength(801), 800)
  assert.equal(clampHexSideLength(5000), 800)
  assert.equal(clampHexSideLength('invalid'), HEX_SIDE_DEFAULT_M)
  assert.equal(clampHexSideLength(650.4), 650)
})

test('generateWeiduHexGrid clamps side length and scales cell count inversely', () => {
  const boundaryPath = 'D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson'
  const boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))

  const grid500 = generateWeiduHexGrid(boundary, 500)
  const grid650 = generateWeiduHexGrid(boundary, 650)
  const grid800 = generateWeiduHexGrid(boundary, 800)
  const clampedLow = generateWeiduHexGrid(boundary, 200)
  const clampedHigh = generateWeiduHexGrid(boundary, 1500)

  assert.equal(clampedLow.metadata.sideLengthM, 500)
  assert.equal(clampedHigh.metadata.sideLengthM, 800)
  assert.equal(clampedLow.features.length, grid500.features.length)
  assert.equal(clampedHigh.features.length, grid800.features.length)
  assert.ok(grid500.features.length > grid650.features.length, '500m yields more cells than 650m')
  assert.ok(grid650.features.length > grid800.features.length, '650m yields more cells than 800m')

  const first = grid500.features[0]
  assert.equal(first.geometry.type, 'Polygon')
  assert.equal(first.geometry.coordinates[0].length, 7)
  assert.deepEqual(first.geometry.coordinates[0][0], first.geometry.coordinates[0][6])
  assert.equal(first.properties.gridId, 'H001')
  assert.equal(first.properties.sideLengthM, 500)
  assert.ok(Math.abs(hexAreaKm2(500) - 0.6495) < 0.001)
})

test('extractGridFeatureSummary parses valid properties and preserves unknown nulls', () => {
  assert.equal(extractGridFeatureSummary(null), null)
  assert.equal(extractGridFeatureSummary({ properties: {} }), null)

  const summary = extractGridFeatureSummary({
    properties: {
      gridId: ' H083 ',
      sideLengthM: '500',
      areaKm2: 0.6495,
      centerLng: undefined,
      centerLat: '',
    },
  })
  assert.deepEqual(summary, {
    gridId: 'H083',
    sideLengthM: 500,
    areaKm2: 0.6495,
    centerLng: null,
    centerLat: null,
  })
})

test('findHexGridSummaryAtLngLat locates containing hex cell and returns null outside study area', () => {
  const boundaryPath = 'D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson'
  const boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const grid500 = generateWeiduHexGrid(boundary, 500)

  const matched = findHexGridSummaryAtLngLat(grid500, [113.852, 34.035])
  assert.ok(matched && matched.gridId === 'H150')
  assert.equal(matched.sideLengthM, 500)

  assert.equal(findHexGridSummaryAtLngLat(grid500, [116.4, 39.9]), null)
  assert.equal(findHexGridSummaryAtLngLat(grid500, null), null)
  assert.equal(findHexGridSummaryAtLngLat(null, [113.852, 34.035]), null)
})

test('isPointInsideBoundaryGeoJSON distinguishes inside study area from outside points', () => {
  const boundaryPath = 'D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson'
  const boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))

  assert.equal(isPointInsideBoundaryGeoJSON(boundary, [113.852, 34.035]), true)
  assert.equal(isPointInsideBoundaryGeoJSON(boundary, [116.4, 39.9]), false)
  assert.equal(isPointInsideBoundaryGeoJSON(boundary, null), false)
  assert.equal(isPointInsideBoundaryGeoJSON(null, [113.852, 34.035]), false)
})

test('computeHexPoiWeightedCentroid shifts toward higher-weight POI inside hex and falls back when empty', () => {
  const boundaryPath = 'D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson'
  const boundary = JSON.parse(fs.readFileSync(boundaryPath, 'utf8'))
  const grid500 = generateWeiduHexGrid(boundary, 500)
  const hex = grid500.features.find(f => f.properties.gridId === 'H150')
  const { centerLng, centerLat } = hex.properties

  // 无 POI 时诚实回退几何中心
  const emptyRes = computeHexPoiWeightedCentroid(hex, [], { weightByCategory: { commercial: 0.88, residential: 0.42 } })
  assert.equal(emptyRes.originMethod, 'geometric_centroid')
  assert.equal(emptyRes.originLng, centerLng)
  assert.equal(emptyRes.originLat, centerLat)
  assert.equal(emptyRes.originShiftM, 0)

  // 有 POI 时加权质心偏向权重更高的商业点且严格位于六边形内部
  const weightedRes = computeHexPoiWeightedCentroid(
    hex,
    [
      { geometry: { coordinates: [centerLng + 0.001, centerLat] }, properties: { category: 'commercial' } },
      { geometry: { coordinates: [centerLng - 0.001, centerLat] }, properties: { category: 'residential' } },
    ],
    { weightByCategory: { commercial: 0.88, residential: 0.42 } },
  )
  assert.equal(weightedRes.originMethod, 'poi_weighted_centroid')
  assert.equal(weightedRes.originPoiCount, 2)
  assert.ok(weightedRes.originLng > centerLng, '质心应偏向高权重商业 POI 一侧')
  assert.ok(weightedRes.originShiftM > 0 && weightedRes.originShiftM < 500)
})
