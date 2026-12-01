import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGroundSectorRing,
  buildHexZoneSectorsGeoJSON,
  buildMapLibreBuildingColorExpression,
  computeDemandFusedBuildingColor,
  createDefault3DConfig,
  enrichHexGridFor3D,
  hexToRgb,
  tagBuildingsWithHexGridId,
} from '../../frontend/src/features/map/models/map3dStyle.js'

const SAMPLE_BREAKDOWN = [
  { id: 'residential', label: '居住', color: '#7c6bd6', count: 10, sharePercent: 50 },
  { id: 'work', label: '工作', color: '#377bc1', count: 6, sharePercent: 30 },
  { id: 'commercial', label: '购物', color: '#e48a32', count: 4, sharePercent: 20 },
  { id: 'leisure', label: '休闲', color: '#209c83', count: 0, sharePercent: 0 },
  { id: 'public_service', label: '公共服务', color: '#cf6388', count: 0, sharePercent: 0 },
]

test('computeDemandFusedBuildingColor shifts smoothly from neutral clay to vivid zone hue as demand rises', () => {
  const missing = computeDemandFusedBuildingColor(null)
  const zero = computeDemandFusedBuildingColor({ demandIndex: 0, dominantZone: { id: 'commercial', color: '#e48a32' } })
  const low = computeDemandFusedBuildingColor({ demandIndex: 15, dominantZone: { id: 'commercial', color: '#e48a32' } })
  const high = computeDemandFusedBuildingColor({ demandIndex: 90, dominantZone: { id: 'commercial', color: '#e48a32' } })

  assert.equal(missing, '#dce3ed')
  assert.equal(zero, '#dce3ed')

  // 购物区主色为橙色 (#e48a32)，R-B 通道差值应随需求升高而增大
  const lowRgb = hexToRgb(low)
  const highRgb = hexToRgb(high)
  assert.ok((highRgb[0] - highRgb[2]) > (lowRgb[0] - lowRgb[2]))

  // 暗黑模式缺失保持暗炭灰
  assert.equal(computeDemandFusedBuildingColor(null, { darkMode: true }), '#252832')
})

test('buildGroundSectorRing builds valid closed polygon rings for both partial and full sectors', () => {
  const halfSector = buildGroundSectorRing(113.85, 34.04, 200, 0, Math.PI)
  assert.ok(halfSector.length >= 10)
  assert.deepEqual(halfSector[0], halfSector[halfSector.length - 1])

  const fullCircle = buildGroundSectorRing(113.85, 34.04, 200, 0, Math.PI * 2)
  assert.ok(fullCircle.length >= 20)
  assert.deepEqual(fullCircle[0], fullCircle[fullCircle.length - 1])
})

test('buildHexZoneSectorsGeoJSON creates proportional ground pie sectors and skips null or zero demand', () => {
  const makeHex = (gridId, centerLng, centerLat) => ({
    type: 'Feature',
    properties: { gridId, centerLng, centerLat },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [centerLng - 0.005, centerLat - 0.005],
        [centerLng + 0.005, centerLat - 0.005],
        [centerLng + 0.005, centerLat + 0.005],
        [centerLng - 0.005, centerLat + 0.005],
        [centerLng - 0.005, centerLat - 0.005],
      ]],
    },
  })

  const hexGrid = {
    type: 'FeatureCollection',
    metadata: { sideLengthM: 600 },
    features: [
      makeHex('H_MISSING', 113.83, 34.03),
      makeHex('H_ZERO', 113.84, 34.03),
      makeHex('H_HIGH', 113.85, 34.04),
    ],
  }

  const snapshot = {
    detailsByGridId: new Map([
      ['H_MISSING', { gridId: 'H_MISSING', demandIndex: null, categoryBreakdown: [] }],
      ['H_ZERO', { gridId: 'H_ZERO', demandIndex: 0, categoryBreakdown: [] }],
      ['H_HIGH', { gridId: 'H_HIGH', demandIndex: 82, categoryBreakdown: SAMPLE_BREAKDOWN }],
    ]),
  }

  const result = buildHexZoneSectorsGeoJSON(hexGrid, snapshot)
  assert.equal(result.features.filter(f => f.properties.gridId === 'H_MISSING').length, 0)
  assert.equal(result.features.filter(f => f.properties.gridId === 'H_ZERO').length, 0)

  const highSectors = result.features.filter(f => f.properties.gridId === 'H_HIGH')
  assert.equal(highSectors.length, 3)
  assert.deepEqual(
    highSectors.map(f => f.properties.categoryId),
    ['residential', 'work', 'commercial'],
  )
  const shareSum = highSectors.reduce((acc, f) => acc + f.properties.sharePercent, 0)
  assert.ok(Math.abs(shareSum - 100) < 0.2)
})

test('enrichHexGridFor3D, buildMapLibreBuildingColorExpression, and tagBuildingsWithHexGridId work seamlessly', () => {
  const ring = [
    [113.84, 34.03],
    [113.85, 34.03],
    [113.85, 34.04],
    [113.84, 34.04],
    [113.84, 34.03],
  ]
  const hexGrid = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { gridId: 'H100' },
        geometry: { type: 'Polygon', coordinates: [ring] },
      },
    ],
  }
  const snapshot = {
    detailsByGridId: new Map([
      [
        'H100',
        {
          gridId: 'H100',
          demandIndex: 64,
          dominantZone: { id: 'commercial', label: '购物', color: '#e48a32' },
          categoryBreakdown: SAMPLE_BREAKDOWN,
        },
      ],
    ]),
  }

  const enriched = enrichHexGridFor3D(hexGrid, snapshot, createDefault3DConfig())
  assert.equal(enriched.features[0].properties.demandIndex, 64)
  assert.match(enriched.features[0].properties.buildingColor, /^#[0-9a-f]{6}$/)

  const exprDefault = buildMapLibreBuildingColorExpression(enriched, 'default')
  assert.equal(exprDefault[0], 'interpolate')

  const exprZone = buildMapLibreBuildingColorExpression(enriched, 'dominant_zone')
  assert.equal(exprZone[0], 'match')
  assert.ok(exprZone.includes('H100'))

  const buildings = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { h: 18 },
        geometry: {
          type: 'Polygon',
          coordinates: [[[113.845, 34.035], [113.846, 34.035], [113.846, 34.036], [113.845, 34.035]]],
        },
      },
    ],
  }
  const tagged = tagBuildingsWithHexGridId(buildings, hexGrid)
  assert.equal(tagged.features[0].properties.gridId, 'H100')
})
