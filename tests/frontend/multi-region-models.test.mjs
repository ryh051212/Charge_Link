import test from 'node:test'
import assert from 'node:assert/strict'

import { computeGeoJsonBoundsWgs84 } from '../../frontend/src/features/map/config/basemaps.js'
import { appendRegionQuery, fetchRegions, fetchWeiduBoundary } from '../../frontend/src/features/map/api/mapData.js'
import { generateWeiduHexGrid } from '../../frontend/src/features/map/models/hexGrid.js'
import {
  DEFAULT_EV_TOTAL_VEHICLES,
  buildGridDemandSnapshot,
  getDistrictChargingDemandRadarData,
  getDistrictHourlyDemandCurve,
  getDistrictOwnerScaleBreakdown,
  resolveRegionVehicleScaleFactor,
  spatialIndexPointsToHexGrid,
} from '../../frontend/src/features/map/models/gridDemand.js'
import {
  classifyRegionInternalZone,
  createRegionRouterContext,
  fromMeters,
  getActiveRegionRouterContext,
  setActiveRegionRouterContext,
  toMeters,
} from '../../scripts/lib/site-selection-router.mjs'

test('computeGeoJsonBoundsWgs84 computes bbox and center for arbitrary city polygon', () => {
  const chengduDemo = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [[[104.04, 30.65], [104.08, 30.65], [104.08, 30.69], [104.04, 30.69], [104.04, 30.65]]],
        },
      },
    ],
  }
  const result = computeGeoJsonBoundsWgs84(chengduDemo)
  assert.deepEqual(result.bbox, [104.04, 30.65, 104.08, 30.69])
  assert.deepEqual(result.center, [104.06, 30.67])
  assert.equal(computeGeoJsonBoundsWgs84({ type: 'FeatureCollection', features: [] }), null)
})

test('gridDemand scales owner scale and 24h curve proportionally by region evTotalVehicles', () => {
  assert.equal(resolveRegionVehicleScaleFactor(null), 1)
  assert.equal(resolveRegionVehicleScaleFactor(DEFAULT_EV_TOTAL_VEHICLES), 1)
  assert.equal(resolveRegionVehicleScaleFactor(DEFAULT_EV_TOTAL_VEHICLES * 0.5), 0.5)

  const baseBreakdown = getDistrictOwnerScaleBreakdown('weekday', 'morning')
  const scaledBreakdown = getDistrictOwnerScaleBreakdown('weekday', 'morning', {
    evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 0.5,
  })
  assert.ok(Math.abs(scaledBreakdown.totalVehicles - baseBreakdown.totalVehicles * 0.5) < 0.05)

  const baseCurve = getDistrictHourlyDemandCurve('weekday')
  const scaledCurve = getDistrictHourlyDemandCurve('weekday', {
    evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 0.5,
  })
  const baseDailySum = baseCurve.hours.reduce((sum, item) => sum + item.totalVehicles, 0)
  const scaledDailySum = scaledCurve.hours.reduce((sum, item) => sum + item.totalVehicles, 0)
  assert.ok(baseDailySum > 0)
  assert.ok(Math.abs(scaledDailySum - baseDailySum * 0.5) < 2)
  assert.ok(Math.abs(scaledCurve.peakHour.totalVehicles - baseCurve.peakHour.totalVehicles * 0.5) < 0.5)

  const boundary = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[104.05, 30.66], [104.07, 30.66], [104.07, 30.68], [104.05, 30.68], [104.05, 30.66]]],
      },
    }],
  }
  const pois = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      properties: { id: 'p1', name: '演示写字楼', category: 'work' },
      geometry: { type: 'Point', coordinates: [104.06, 30.67] },
    }],
  }
  const hex = generateWeiduHexGrid(boundary, 500)
  const idx = spatialIndexPointsToHexGrid(hex, pois, null)
  const snapFull = buildGridDemandSnapshot(idx, 'weekday', 'morning')
  const snapQuarter = buildGridDemandSnapshot(idx, 'weekday', 'morning', {
    evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 0.25,
  })
  assert.ok(Math.abs(snapQuarter.districtOwnerScale.totalVehicles - snapFull.districtOwnerScale.totalVehicles * 0.25) < 0.05)

  const baseRadar = getDistrictChargingDemandRadarData('weekday')
  const scaledRadar = getDistrictChargingDemandRadarData('weekday', {
    evTotalVehicles: DEFAULT_EV_TOTAL_VEHICLES * 0.5,
  })
  assert.equal(baseRadar.series.length, scaledRadar.series.length)
  assert.ok(baseRadar.series.length > 0)
  for (let i = 0; i < baseRadar.series.length; i += 1) {
    assert.ok(Math.abs(scaledRadar.series[i].totalHundreds - baseRadar.series[i].totalHundreds * 0.5) < 0.1)
  }
})

test('mapData appends ?region= only when specified and fetches /api/regions', async () => {
  assert.equal(appendRegionQuery('/api/boundary'), '/api/boundary')
  assert.equal(appendRegionQuery('/api/boundary', '  '), '/api/boundary')
  assert.equal(appendRegionQuery('/api/boundary', 'demo_zone'), '/api/boundary?region=demo_zone')
  assert.equal(
    appendRegionQuery('/api/service-voronoi?scenario=weekday_morning', 'demo_zone'),
    '/api/service-voronoi?scenario=weekday_morning&region=demo_zone',
  )

  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(url)
    if (url === '/api/regions') {
      return new Response(JSON.stringify({ default_region: 'weidu', regions: [{ id: 'weidu' }] }), { status: 200 })
    }
    return new Response(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature' }] }), { status: 200 })
  }

  try {
    const regionsPayload = await fetchRegions()
    assert.equal(regionsPayload.default_region, 'weidu')
    await fetchWeiduBoundary()
    await fetchWeiduBoundary({ region: 'demo_zone' })
    assert.deepEqual(calls, ['/api/regions', '/api/boundary', '/api/boundary?region=demo_zone'])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('site-selection-router supports dynamic projection & generic zones for non-Weidu regions', () => {
  const prevContext = getActiveRegionRouterContext()
  const beijingBoundary = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[116.38, 39.88], [116.42, 39.88], [116.42, 39.92], [116.38, 39.92], [116.38, 39.88]]],
      },
    }],
  }

  try {
    const ctx = createRegionRouterContext({
      regionId: 'beijing_demo',
      regionName: '北京示例区',
      boundaryGeoJSON: beijingBoundary,
    })
    setActiveRegionRouterContext(ctx)

    assert.equal(ctx.useWeiduThresholds, false)
    assert.ok(Math.abs(ctx.refLng - 116.40) < 1e-6)
    assert.ok(Math.abs(ctx.refLat - 39.90) < 1e-6)

    const [mx, my] = toMeters([116.41, 39.91])
    const [rtLng, rtLat] = fromMeters([mx, my])
    assert.ok(Math.abs(rtLng - 116.41) < 1e-6)
    assert.ok(Math.abs(rtLat - 39.91) < 1e-6)

    assert.equal(classifyRegionInternalZone(116.40, 39.90, ctx), 'zone_center')
    assert.equal(classifyRegionInternalZone(116.40, 39.918, ctx), 'zone_north')
    assert.equal(classifyRegionInternalZone(116.40, 39.882, ctx), 'zone_south')
    assert.equal(classifyRegionInternalZone(116.418, 39.90, ctx), 'zone_east')
    assert.equal(classifyRegionInternalZone(116.382, 39.90, ctx), 'zone_west')
  } finally {
    setActiveRegionRouterContext(prevContext)
  }
})
