import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  buildPoiCategoryFilter,
  countPoiCategories,
  POI_CATEGORIES,
} from '../../frontend/src/features/map/models/poiLayers.js'

test('countPoiCategories counts real 5 categories accurately without hiding unknown', () => {
  const poisPath = 'D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/pois/pois.geojson'
  const poiGeoJSON = JSON.parse(fs.readFileSync(poisPath, 'utf8'))

  const result = countPoiCategories(poiGeoJSON)
  assert.equal(result.total, 1993)
  assert.equal(result.unknown, 0)
  assert.equal(result.counts.residential, 224)
  assert.equal(result.counts.work, 379)
  assert.equal(result.counts.commercial, 406)
  assert.equal(result.counts.leisure, 222)
  assert.equal(result.counts.public_service, 762)
  assert.equal(POI_CATEGORIES.length, 5)

  const unknownSample = countPoiCategories({
    type: 'FeatureCollection',
    features: [{ properties: { category: 'mystery' } }, { properties: {} }],
  })
  assert.equal(unknownSample.total, 2)
  assert.equal(unknownSample.unknown, 2)
})

test('buildPoiCategoryFilter builds valid MapLibre literal filter expression', () => {
  assert.deepEqual(buildPoiCategoryFilter(['work', 'leisure']), [
    'in',
    ['get', 'category'],
    ['literal', ['work', 'leisure']],
  ])
  assert.deepEqual(buildPoiCategoryFilter([]), [
    'in',
    ['get', 'category'],
    ['literal', []],
  ])
})
