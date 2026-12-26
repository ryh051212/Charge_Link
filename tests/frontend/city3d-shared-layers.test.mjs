import test from 'node:test'
import assert from 'node:assert/strict'

import {
  applyCity3DEnvironmentPalette,
  applyCity3DSatelliteBlending,
  buildCity3DLightConfig,
  buildCityArchitectureLayers,
  buildCityClayBuildingColorExpression,
  buildCityLandmarkColorExpression,
  buildCityRoadLayers,
  buildCityStationExtrusionLayers,
  buildCityWaterAndLanduseLayers,
  syncCity3DVehicleCloseupFilter,
} from '../../frontend/src/features/map/models/city3dSharedLayers.js'

function createMockMap(layerIds = []) {
  const existing = new Set(layerIds)
  const paintCalls = []
  const layoutCalls = []
  const filterCalls = []
  let light = null
  return {
    paintCalls,
    layoutCalls,
    filterCalls,
    getLight: () => light,
    getLayer: id => (existing.has(id) ? { id } : undefined),
    setPaintProperty: (id, prop, val) => paintCalls.push({ id, prop, val }),
    setLayoutProperty: (id, prop, val) => layoutCalls.push({ id, prop, val }),
    setFilter: (id, filter) => filterCalls.push({ id, filter }),
    setLight: cfg => { light = cfg },
  }
}

test('buildCity3DLightConfig 限制方位角范围并区分浅暗主题色温', () => {
  const lightDay = buildCity3DLightConfig({ dark: false, sunAzimuth: 210 })
  assert.equal(lightDay.color, '#fffdf7')
  assert.deepEqual(lightDay.position, [1.35, 210, 38])

  const lightNight = buildCity3DLightConfig({ dark: true, sunAzimuth: 999 })
  assert.equal(lightNight.color, '#dce8ff')
  assert.deepEqual(lightNight.position, [1.35, 360, 38])
})

test('共享 3D 图层构造器输出完整的用地水系、道路、建筑细节与充电站图层', () => {
  const waterLanduse = buildCityWaterAndLanduseLayers({ dark: false, satellite: true })
  assert.deepEqual(waterLanduse.map(l => l.id), ['landuse-fill', 'water-fill', 'water-bank', 'water-line'])
  assert.equal(waterLanduse[0].paint['fill-opacity'], 0.14)

  const roads = buildCityRoadLayers({ dark: true, satellite: false })
  assert.deepEqual(roads.map(l => l.id), ['roads-casing', 'roads-main', 'road-centerlines', 'road-markings', 'rail-line'])
  assert.equal(roads[0].paint['line-color'], '#0a0a0c')

  const arch = buildCityArchitectureLayers({
    dark: false,
    heightFactor: 1.5,
    buildingOpacity: 0.85,
    landmarkOriginalColor: true,
    buildingsLayerId: 'buildings-3d',
    landmarksLayerId: 'landmarks-3d',
    landmarksSourceId: 'landmarks',
  })
  assert.deepEqual(
    arch.map(l => l.id),
    ['building-footing', 'buildings-3d', 'landmarks-3d', 'xudu-theater', 'city-facades', 'street-trees'],
  )
  assert.equal(arch[1].paint['fill-extrusion-opacity'], 0.85)
  assert.deepEqual(arch[1].paint['fill-extrusion-color'], buildCityClayBuildingColorExpression(false))
  assert.deepEqual(arch[2].paint['fill-extrusion-color'], buildCityLandmarkColorExpression(false, true))

  const stations = buildCityStationExtrusionLayers()
  assert.deepEqual(
    stations.map(l => l.id),
    ['stations-structures-3d', 'stations-vehicles-3d', 'station-vehicle-hit', 'station-hardware-hit', 'station-bay-numbers'],
  )
})

test('applyCity3DEnvironmentPalette 与卫星叠底/近景车辆过滤按真实图层安全同步', () => {
  const map = createMockMap([
    'bg-canvas', 'satellite-imagery', 'landuse-fill', 'water-fill', 'water-bank', 'water-line',
    'roads-casing', 'roads-main', 'road-centerlines', 'road-markings', 'rail-line',
    'building-footing', 'buildings-3d', 'landmarks-3d', 'xudu-theater', 'city-facades', 'street-trees',
    'stations-structures-3d', 'stations-vehicles-3d', 'station-vehicle-hit', 'station-hardware-hit', 'station-bay-numbers',
  ])

  applyCity3DEnvironmentPalette(map, {
    dark: true,
    heightFactor: 1.2,
    buildingOpacity: 0.8,
    landmarkOriginalColor: false,
    sunAzimuth: 145,
    modelLayers: {
      buildings: true,
      landmarks: false,
      roads: true,
      roadLabels: false,
      water: true,
      landuse: true,
      maskBoundary: false,
      stations3D: true,
    },
    bgLayerId: 'bg-canvas',
    buildingsLayerId: 'buildings-3d',
    landmarksLayerId: 'landmarks-3d',
    stationLayerIds: ['stations-structures-3d', 'stations-vehicles-3d'],
  })

  assert.equal(map.getLight().color, '#dce8ff')
  assert.equal(map.getLight().position[1], 145)
  assert.ok(map.layoutCalls.some(c => c.id === 'landmarks-3d' && c.val === 'none'))
  assert.ok(map.layoutCalls.some(c => c.id === 'buildings-3d' && c.val === 'visible'))
  assert.ok(map.paintCalls.some(c => c.id === 'bg-canvas' && c.val === '#0c0c0e'))

  applyCity3DSatelliteBlending(map, true)
  assert.ok(map.layoutCalls.some(c => c.id === 'satellite-imagery' && c.val === 'visible'))
  assert.ok(map.paintCalls.some(c => c.id === 'landuse-fill' && c.prop === 'fill-opacity' && c.val === 0.14))

  syncCity3DVehicleCloseupFilter(map, 'st-100')
  assert.equal(map.filterCalls.length, 4)
  assert.equal(map.filterCalls[0].id, 'stations-vehicles-3d')
  assert.equal(map.filterCalls[0].filter[0], '!')
  assert.equal(map.filterCalls[1].id, 'station-vehicle-hit')

  assert.deepEqual(map.filterCalls[1].filter[2][2][1], ['ev_body', 'ev_cabin'])
  assert.deepEqual(map.filterCalls[2], { id: 'stations-structures-3d', filter: null })
  assert.deepEqual(map.filterCalls[3], { id: 'station-hardware-hit', filter: ['literal', false] })

  map.filterCalls.length = 0
  syncCity3DVehicleCloseupFilter(map, 'st-100', true)
  const [vehicles, carHits, structures, chargerHits] = map.filterCalls
  assert.deepEqual(vehicles.filter, ['!', carHits.filter])
  assert.deepEqual(structures.filter, ['!', chargerHits.filter])
  assert.deepEqual(carHits.filter[1], ['==', ['get', 'stationId'], 'st-100'])
  assert.deepEqual(chargerHits.filter[1], carHits.filter[1])
  assert.deepEqual(carHits.filter[2][2][1], ['ev_body', 'ev_cabin', 'headlamp', 'tail_lamp', 'ev_charge_glow'])
  assert.ok(chargerHits.filter[2][2][1].includes('charger_body'))
  assert.ok(!chargerHits.filter[2][2][1].includes('pad'))

  map.filterCalls.length = 0
  syncCity3DVehicleCloseupFilter(map, null)
  assert.deepEqual(map.filterCalls.map(call => call.filter), [null, ['literal', false], null, ['literal', false]])
})
