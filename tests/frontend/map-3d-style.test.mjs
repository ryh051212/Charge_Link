import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGroundSectorRing,
  buildHexZoneSectorsGeoJSON,
  buildMapLibreBuildingColorExpression,
  CITY3D_MODEL_LAYER_ITEMS,
  clamp3DViewportBounds,
  computeDemandFusedBuildingColor,
  createDefault3DConfig,
  enrichHexGridFor3D,
  filterStationsInViewport,
  hexToRgb,
  merge3DConfig,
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

  const lowRgb = hexToRgb(low)
  const highRgb = hexToRgb(high)
  assert.ok((highRgb[0] - highRgb[2]) > (lowRgb[0] - lowRgb[2]))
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

test('buildHexZoneSectorsGeoJSON creates sectors, selected halo, and zone highlight flags cleanly', () => {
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

  const result = buildHexZoneSectorsGeoJSON(hexGrid, snapshot, 'H_HIGH', {
    scale: 1.1,
    highlightedZoneId: 'work',
  })

  assert.equal(result.selectedHalo.features.length, 1)
  assert.equal(result.selectedHalo.features[0].properties.gridId, 'H_HIGH')

  assert.equal(result.sectors.features.filter(f => f.properties.gridId === 'H_MISSING').length, 0)
  assert.equal(result.sectors.features.filter(f => f.properties.gridId === 'H_ZERO').length, 0)

  const highSectors = result.sectors.features.filter(f => f.properties.gridId === 'H_HIGH')
  assert.equal(highSectors.length, 3)
  assert.equal(highSectors.every(f => f.properties.isSelected === true), true)

  const workSeg = highSectors.find(f => f.properties.categoryId === 'work')
  const resSeg = highSectors.find(f => f.properties.categoryId === 'residential')
  assert.equal(workSeg.properties.isZoneHit, true)
  assert.equal(workSeg.properties.isZoneDimmed, false)
  assert.equal(resSeg.properties.isZoneHit, false)
  assert.equal(resSeg.properties.isZoneDimmed, true)
})

test('building_fz expression, merge3DConfig, and tagBuildingsWithHexGridId work seamlessly', () => {
  const merged = merge3DConfig({ modelLayers: { landmarks: false } })
  assert.equal(merged.modelLayers.landmarks, false)
  assert.equal(merged.modelLayers.buildings, true)
  assert.equal(CITY3D_MODEL_LAYER_ITEMS.length, 8)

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

  const exprFz = buildMapLibreBuildingColorExpression(enriched, 'building_fz', '#94a3b8', {
    highlightedZoneId: 'commercial',
  })
  assert.equal(exprFz[0], 'match')
  assert.deepEqual(exprFz[1], ['coalesce', ['get', 'fz'], ''])
  assert.ok(exprFz.includes('commercial'))

  const buildings = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { h: 18, fz: 'commercial' },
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

test('clamp3DViewportBounds and filterStationsInViewport isolate visible 3D stations while preserving selected station', () => {
  const clamped = clamp3DViewportBounds([113.0, 33.0, 115.0, 35.0], [113.85, 34.04], 15.5)
  assert.equal(clamped.length, 4)
  assert.ok((clamped[2] - clamped[0]) < 0.05)
  assert.ok((clamped[3] - clamped[1]) < 0.04)

  const stations = [
    { id: 'S1', name: '视野内站A', lng: 113.851, lat: 34.041 },
    { id: 'S2', name: '视野外选中站B', lng: 113.95, lat: 34.15 },
  ]
  const res = filterStationsInViewport(stations, clamped, 'S2')
  assert.equal(res.inViewStations.length, 1)
  assert.equal(res.inViewStations[0].id, 'S1')
  assert.equal(res.selectedStation?.id, 'S2')
})
