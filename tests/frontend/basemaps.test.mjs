import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AMAP_BASEMAP_OPTIONS,
  DEFAULT_BASEMAP_STYLE,
  getDemandHeatLegendGradient,
  getHexDemandFillStyle,
  resolveAmapDisplayConfig,
} from '../../frontend/src/features/map/config/basemaps.js'

test('resolveAmapDisplayConfig switches Amap JS API 2.0 styles, features, road-net and 3D building modes cleanly', () => {
  assert.equal(AMAP_BASEMAP_OPTIONS.length, 4)

  const default2D = resolveAmapDisplayConfig(DEFAULT_BASEMAP_STYLE, {
    basemapVisible: true,
    roadNetVisible: true,
    is3DMode: false,
  })
  assert.equal(default2D.mapStyle, 'amap://styles/whitesmoke')
  assert.deepEqual(default2D.features, ['bg', 'road', 'point'])
  assert.equal(default2D.showSatellite, false)
  assert.equal(default2D.showRoadNetTile, false)
  assert.equal(default2D.show3DBuildings, false)
  assert.equal(default2D.isDarkBasemap, false)

  const light3D = resolveAmapDisplayConfig('light', {
    basemapVisible: true,
    roadNetVisible: false,
    is3DMode: true,
  })
  assert.deepEqual(light3D.features, ['bg', 'road', 'point'])
  assert.equal(light3D.show3DBuildings, true)

  const standard3D = resolveAmapDisplayConfig('standard', {
    basemapVisible: true,
    roadNetVisible: false,
    is3DMode: true,
  })
  assert.equal(standard3D.mapStyle, 'amap://styles/normal')
  assert.deepEqual(standard3D.features, ['bg', 'road', 'point'])
  assert.equal(standard3D.show3DBuildings, true)

  const satWithRoad3D = resolveAmapDisplayConfig('satellite', {
    basemapVisible: true,
    roadNetVisible: true,
    is3DMode: true,
  })
  assert.equal(satWithRoad3D.showSatellite, true)
  assert.equal(satWithRoad3D.showRoadNetTile, true)
  assert.equal(satWithRoad3D.show3DBuildings, true)
  assert.equal(satWithRoad3D.isDarkBasemap, true)

  const satPure2D = resolveAmapDisplayConfig('satellite', {
    basemapVisible: true,
    roadNetVisible: false,
    is3DMode: false,
  })
  assert.equal(satPure2D.showSatellite, true)
  assert.equal(satPure2D.showRoadNetTile, false)
  assert.equal(satPure2D.show3DBuildings, false)

  const cleanNoLabels = resolveAmapDisplayConfig('clean', {
    basemapVisible: true,
    roadNetVisible: false,
    is3DMode: false,
  })
  assert.deepEqual(cleanNoLabels.features, ['bg', 'road'])

  const cleanWithLabels3D = resolveAmapDisplayConfig('clean', {
    basemapVisible: true,
    roadNetVisible: true,
    is3DMode: true,
  })
  assert.deepEqual(cleanWithLabels3D.features, ['bg', 'road', 'point'])
  assert.equal(cleanWithLabels3D.show3DBuildings, true)

  const hiddenBasemap = resolveAmapDisplayConfig('satellite', {
    basemapVisible: false,
    roadNetVisible: true,
    is3DMode: true,
  })
  assert.deepEqual(hiddenBasemap.features, [])
  assert.equal(hiddenBasemap.showSatellite, false)
  assert.equal(hiddenBasemap.showRoadNetTile, false)
  assert.equal(hiddenBasemap.show3DBuildings, true)
  assert.equal(hiddenBasemap.isDarkBasemap, false)

  const fallback = resolveAmapDisplayConfig('unknown-style', {
    basemapVisible: true,
    roadNetVisible: true,
    is3DMode: false,
  })
  assert.equal(fallback.option.id, DEFAULT_BASEMAP_STYLE)

  const atlasDark = resolveAmapDisplayConfig('light', {
    basemapVisible: true,
    roadNetVisible: true,
    is3DMode: false,
    darkTheme: true,
  })
  assert.equal(atlasDark.mapStyle, 'amap://styles/dark')
  assert.equal(atlasDark.isDarkBasemap, true)
})

test('getHexDemandFillStyle distinguishes missing null from known zero and interpolates heat ramp', () => {
  const missing = getHexDemandFillStyle(null)
  const missingUndefined = getHexDemandFillStyle(undefined)
  const zero = getHexDemandFillStyle(0)
  const low = getHexDemandFillStyle(10)
  const high = getHexDemandFillStyle(88)

  assert.deepEqual(missing, { fillColor: '#94a3b8', fillOpacity: 0.08 })
  assert.deepEqual(missingUndefined, missing)
  assert.deepEqual(zero, { fillColor: '#cbd5e1', fillOpacity: 0.12 })
  assert.notEqual(missing.fillColor, zero.fillColor)
  assert.match(low.fillColor, /^#[0-9a-f]{6}$/)
  assert.equal(high.fillColor, '#f97316')
  assert.ok(high.fillOpacity > low.fillOpacity)

  const darkHigh = getHexDemandFillStyle(88, { darkTheme: true })
  assert.equal(darkHigh.fillColor, '#10e8a0')
})

test('demand legend uses the map colors at their actual index stops in both themes', () => {
  for (const darkTheme of [false, true]) {
    const gradient = getDemandHeatLegendGradient({ darkTheme })
    for (const index of [0.1, 15, 35, 60, 85]) {
      const { fillColor } = getHexDemandFillStyle(index, { darkTheme })
      assert.ok(gradient.includes(`${fillColor} ${index}%`))
    }
  }
  assert.notEqual(getDemandHeatLegendGradient(), getDemandHeatLegendGradient({ darkTheme: true }))
})
