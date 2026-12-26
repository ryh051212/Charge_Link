import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { generateWeiduHexGrid } from '../../frontend/src/features/map/models/hexGrid.js'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import {
  buildGridDemandSnapshot,
  buildSearchSuggestions,
  buildTopDemandGrids,
  computeGridDynamicWeights,
  getDistrictChargingDemandRadarData,
  getDistrictHourlyDemandCurve,
  getDistrictOwnerScaleBreakdown,
  getGridChargingDemandRadarData,
  getGridDemandDetail,
  getGridHourlyDemandCurve,
  HOURLY_CHARGING_SHARE,
  hourToTimePeriod,
  PERIOD_CHARGING_DEMAND_VEHICLES,
  PERIOD_EV_OWNER_SCALE,
  PUBLIC_CHARGING_FACTOR,
  SCENARIO_VERSION,
  spatialIndexPointsToHexGrid,
} from '../../frontend/src/features/map/models/gridDemand.js'

const SYNTHETIC_HEX_GRID = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { gridId: 'G_WORK' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
      },
    },
    {
      type: 'Feature',
      properties: { gridId: 'G_HOME' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[2, 0], [3, 0], [3, 1], [2, 1], [2, 0]]],
      },
    },
    {
      type: 'Feature',
      properties: { gridId: 'G_EMPTY' },
      geometry: {
        type: 'Polygon',
        coordinates: [[[4, 0], [5, 0], [5, 1], [4, 1], [4, 0]]],
      },
    },
  ],
}

test('spatialIndexPointsToHexGrid preserves null when POIs or stations are not loaded', () => {
  const index = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, null, null)
  const snapshot = buildGridDemandSnapshot(index, 'weekday', 'morning')
  const detail = getGridDemandDetail(snapshot, 'G_WORK')

  assert.equal(snapshot.poisLoaded, false)
  assert.equal(snapshot.stationsLoaded, false)
  assert.equal(detail.demandIndex, null)
  assert.equal(detail.estimatedChargingVehicles, null)
  assert.equal(detail.demandDecomposition, null)
  assert.equal(detail.poiCount, null)
  assert.equal(detail.stations, null)
})

test('buildGridDemandSnapshot distinguishes known zero from missing and keeps fixed scale across periods', () => {
  const pois = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'p1', name: 'Office 1', category: 'work' }, geometry: { type: 'Point', coordinates: [0.5, 0.5] } },
      { type: 'Feature', properties: { id: 'p2', name: 'Office 2', category: 'work' }, geometry: { type: 'Point', coordinates: [0.6, 0.5] } },
      { type: 'Feature', properties: { id: 'p3', name: 'Home 1', category: 'residential' }, geometry: { type: 'Point', coordinates: [2.5, 0.5] } },
    ],
  }
  const stations = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 's1', name: 'Station A', address: 'Road 1', public_access: null, gun_count: null },
        geometry: { type: 'Point', coordinates: [0.4, 0.4] },
      },
    ],
  }

  const index = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, pois, stations)
  const morningSnap = buildGridDemandSnapshot(index, 'weekday', 'morning')
  const earlySnap = buildGridDemandSnapshot(index, 'weekday', 'early_morning')
  const nightSnap = buildGridDemandSnapshot(index, 'weekday', 'night')

  assert.equal(morningSnap.globalPeak, earlySnap.globalPeak)
  assert.equal(morningSnap.globalPeak, nightSnap.globalPeak)

  const workMorning = getGridDemandDetail(morningSnap, 'G_WORK')
  const workEarly = getGridDemandDetail(earlySnap, 'G_WORK')
  const homeNight = getGridDemandDetail(nightSnap, 'G_HOME')
  const homeMorning = getGridDemandDetail(morningSnap, 'G_HOME')
  const emptyMorning = getGridDemandDetail(morningSnap, 'G_EMPTY')

  assert.equal(workMorning.poiCount, 2)
  assert.equal(workMorning.stations.length, 1)
  assert.equal(workMorning.stations[0].gunCount, null)
  assert.equal(workMorning.demandRank, 1)
  assert.equal(workMorning.totalGridCount, 3)
  assert.ok(typeof morningSnap.districtMeanIndex === 'number' && workMorning.districtMeanIndex === morningSnap.districtMeanIndex)
  assert.ok(workMorning.demandIndex > workEarly.demandIndex, 'work grid is higher in morning than early morning')
  assert.ok(homeNight.demandIndex > homeMorning.demandIndex, 'residential grid is higher at night than morning')
  assert.equal(emptyMorning.poiCount, 0)
  assert.equal(emptyMorning.demandIndex, 0)
  assert.equal(emptyMorning.estimatedChargingVehicles, 0)
  assert.equal(emptyMorning.demandDecomposition.length, 5)
  assert.ok(emptyMorning.demandDecomposition.every(row => row.vehicles === 0 && row.sharePercent === 0))
  assert.equal(workMorning.estimatedChargingVehicles, 226.59)
  assert.equal(homeNight.estimatedChargingVehicles, 346.58)
  assert.equal(emptyMorning.stations.length, 0)
})

test('gridDemand computes valid 0-100 demand indices and S04-enriched 247 station matches on real Weidu data', () => {
  const boundary = JSON.parse(fs.readFileSync(resolveAssetFile('boundary'), 'utf8'))
  const pois = JSON.parse(fs.readFileSync(resolveAssetFile('pois'), 'utf8'))
  const stations = JSON.parse(fs.readFileSync(resolveAssetFile('stations'), 'utf8'))

  assert.equal(SCENARIO_VERSION, 'S04_20261122')
  assert.equal(stations.features.length, 247)
  assert.equal(PUBLIC_CHARGING_FACTOR.residential, 0.42)
  assert.equal(PUBLIC_CHARGING_FACTOR.commercial, 0.88)

  const hexGrid = generateWeiduHexGrid(boundary, 500)
  const index = spatialIndexPointsToHexGrid(hexGrid, pois, stations)
  const snapshot = buildGridDemandSnapshot(index, 'weekday', 'morning')

  assert.equal(snapshot.poisLoaded, true)
  assert.equal(snapshot.stationsLoaded, true)
  assert.ok(snapshot.globalPeak > 0)

  let matchedPoiTotal = 0
  let matchedStationTotal = 0
  let maxDemand = -Infinity
  let minDemand = Infinity
  let sampleStation = null

  for (const detail of snapshot.detailsByGridId.values()) {
    matchedPoiTotal += detail.poiCount
    matchedStationTotal += detail.stations.length
    if (!sampleStation && detail.stations.length) sampleStation = detail.stations[0]
    if (detail.demandIndex > maxDemand) maxDemand = detail.demandIndex
    if (detail.demandIndex < minDemand) minDemand = detail.demandIndex
  }

  assert.ok(matchedPoiTotal > 1800 && matchedPoiTotal <= pois.features.length)
  assert.ok(matchedStationTotal >= 195 && matchedStationTotal <= stations.features.length)
  assert.ok(minDemand >= 0 && maxDemand <= 100 && maxDemand > 0)
  assert.ok(sampleStation && typeof sampleStation.gunCount === 'number' && sampleStation.gunCount > 0)
  assert.ok(typeof sampleStation.maxGunPowerKw === 'number' && sampleStation.maxGunPowerKw > 0)
  assert.ok(typeof sampleStation.totalPriceByPeriod?.morning === 'number')
  assert.equal(sampleStation.simulationVersion, 'S04_20261122')

  // 验证 Top 5 高需求网格均落在高密度核心区且包含站点（无单类低密度边缘格反超现象）
  const topFive = buildTopDemandGrids(hexGrid, snapshot, { limit: 5 })
  assert.equal(topFive.length, 5)
  assert.ok(topFive[0].poiCount >= 40, `Top 1 grid should be dense core (${topFive[0].gridId}, pois=${topFive[0].poiCount})`)
  assert.ok(topFive[0].stationCount >= 1, `Top 1 grid should contain stations (${topFive[0].gridId})`)

  // 验证 S04 六边形内部动态权重在非空网格上严格守恒为 1，并随早晚时段变化
  const mixedCounts = { residential: 5, work: 5, commercial: 2, leisure: 1, public_service: 1 }
  const wMorning = computeGridDynamicWeights(mixedCounts, 'weekday', 'morning')
  const wNight = computeGridDynamicWeights(mixedCounts, 'weekday', 'night')
  const sumMorning = Object.values(wMorning).reduce((s, v) => s + v, 0)
  assert.ok(Math.abs(sumMorning - 1) < 1e-6)
  assert.ok(wNight.residential > wMorning.residential)
  assert.ok(wMorning.work > wNight.work)
})

test('buildSearchSuggestions returns top-demand grids when empty and matches grids/stations/POIs by query', () => {
  const pois = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'p1', name: '胖东来购物中心', category: 'commercial' }, geometry: { type: 'Point', coordinates: [2.5, 0.5] } },
    ],
  }
  const stations = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 's1', name: '特来电工作站', address: '建安大道' }, geometry: { type: 'Point', coordinates: [0.5, 0.5] } },
      { type: 'Feature', properties: { id: 's2', name: '外围高速充电站', address: '高速口' }, geometry: { type: 'Point', coordinates: [10.0, 10.0] } },
    ],
  }

  const index = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, pois, stations)
  const snapshot = buildGridDemandSnapshot(index, 'weekday', 'afternoon')

  const recommended = buildSearchSuggestions('', {
    hexGridWgs84: SYNTHETIC_HEX_GRID,
    spatialIndex: index,
    demandSnapshot: snapshot,
  })
  assert.equal(recommended.length, 3)
  assert.equal(recommended[0].kind, 'grid')
  assert.equal(recommended[0].iconKey, 'grid')
  assert.equal(recommended[0].gridSummary.gridId, 'G_HOME')

  const gridHits = buildSearchSuggestions('G_WORK', {
    hexGridWgs84: SYNTHETIC_HEX_GRID,
    spatialIndex: index,
    demandSnapshot: snapshot,
  })
  assert.equal(gridHits[0].kind, 'grid')
  assert.equal(gridHits[0].iconKey, 'grid')
  assert.equal(gridHits[0].gridSummary.gridId, 'G_WORK')

  const poiHits = buildSearchSuggestions('胖东来', {
    hexGridWgs84: SYNTHETIC_HEX_GRID,
    spatialIndex: index,
    demandSnapshot: snapshot,
  })
  assert.equal(poiHits[0].kind, 'poi')
  assert.equal(poiHits[0].iconKey, 'commercial')
  assert.equal(poiHits[0].gridSummary.gridId, 'G_HOME')

  const stationHits = buildSearchSuggestions('建安大道', {
    hexGridWgs84: SYNTHETIC_HEX_GRID,
    spatialIndex: index,
    demandSnapshot: snapshot,
  })
  assert.equal(stationHits[0].kind, 'station')
  assert.equal(stationHits[0].iconKey, 'station')
  assert.equal(stationHits[0].gridSummary.gridId, 'G_WORK')

  const outsideHits = buildSearchSuggestions('外围高速', {
    hexGridWgs84: SYNTHETIC_HEX_GRID,
    spatialIndex: index,
    demandSnapshot: snapshot,
  })
  assert.equal(outsideHits[0].kind, 'station')
  assert.equal(outsideHits[0].gridSummary, null)
  assert.ok(outsideHits[0].subtitle.includes('研究区网格外'))

  const boundary = JSON.parse(fs.readFileSync('D:/jstrae/项目学习/Cl资产整理/02_研究区基础数据/boundary/weidu_boundary.geojson', 'utf8'))
  const realGrid = generateWeiduHexGrid(boundary, 500)
  const realTopFive = buildSearchSuggestions('', { hexGridWgs84: realGrid })
  assert.equal(realTopFive.length, 5)
})

test('getDistrictOwnerScaleBreakdown and grid owner scale allocation preserve totals with fixed defaults', () => {
  const unindexed = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, null, null)
  const unloadedSnap = buildGridDemandSnapshot(unindexed, 'weekday', 'morning')
  assert.equal(getGridDemandDetail(unloadedSnap, 'G_WORK').estimatedOwnerScale, null)
  assert.ok(
    unloadedSnap.districtOwnerScale.totalVehicles > 12900
    && unloadedSnap.districtOwnerScale.totalVehicles < 12910,
  )

  const breakdown = getDistrictOwnerScaleBreakdown('weekday', 'morning')
  const workEntry = breakdown.items.find(item => item.id === 'work')
  assert.equal(workEntry.scaleVehicles, PERIOD_EV_OWNER_SCALE.work.weekday.morning)
  assert.equal(workEntry.defaultVehicles, PERIOD_EV_OWNER_SCALE.work.weekday.morning)

  const pois = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { id: 'p1', name: 'Office 1', category: 'work' }, geometry: { type: 'Point', coordinates: [0.5, 0.5] } },
      { type: 'Feature', properties: { id: 'p2', name: 'Office 2', category: 'work' }, geometry: { type: 'Point', coordinates: [0.6, 0.5] } },
      { type: 'Feature', properties: { id: 'p3', name: 'Home 1', category: 'residential' }, geometry: { type: 'Point', coordinates: [2.5, 0.5] } },
    ],
  }
  const stations = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 's1', name: 'Fast Station', charge_type: 'fast', max_gun_power_kw: 120, opening_hours: '00:00-24:00' },
        geometry: { type: 'Point', coordinates: [0.4, 0.4] },
      },
    ],
  }

  const index = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, pois, stations)
  const morningSnap = buildGridDemandSnapshot(index, 'weekday', 'morning')
  const nightSnap = buildGridDemandSnapshot(index, 'weekday', 'night')

  const workMorning = getGridDemandDetail(morningSnap, 'G_WORK')
  const homeMorning = getGridDemandDetail(morningSnap, 'G_HOME')
  const emptyMorning = getGridDemandDetail(morningSnap, 'G_EMPTY')

  assert.equal(workMorning.estimatedOwnerScale, PERIOD_EV_OWNER_SCALE.work.weekday.morning)
  assert.equal(homeMorning.estimatedOwnerScale, PERIOD_EV_OWNER_SCALE.residential.weekday.morning)
  assert.equal(emptyMorning.estimatedOwnerScale, 0)
  assert.equal(workMorning.dominantZone.id, 'work')
  assert.equal(emptyMorning.dominantZone.id, 'empty')
  assert.equal(workMorning.stations[0].chargeType, 'fast')
  assert.equal(workMorning.stations[0].maxGunPowerKw, 120)
  assert.equal(workMorning.stations[0].lng, 0.4)

  const homeNight = getGridDemandDetail(nightSnap, 'G_HOME')
  assert.ok(homeNight.estimatedOwnerScale > homeMorning.estimatedOwnerScale, 'residential grid owner scale increases at night')

  const boundary = JSON.parse(fs.readFileSync(resolveAssetFile('boundary'), 'utf8'))
  const realPois = JSON.parse(fs.readFileSync(resolveAssetFile('pois'), 'utf8'))
  const realStations = JSON.parse(fs.readFileSync(resolveAssetFile('stations'), 'utf8'))
  const realIndex = spatialIndexPointsToHexGrid(generateWeiduHexGrid(boundary, 500), realPois, realStations)
  const realSnap = buildGridDemandSnapshot(realIndex, 'weekday', 'afternoon')

  let allocatedSum = 0
  for (const detail of realSnap.detailsByGridId.values()) {
    allocatedSum += detail.estimatedOwnerScale
  }
  assert.ok(
    Math.abs(allocatedSum - realSnap.districtOwnerScale.totalVehicles) < 2.0,
    `allocated grid owner scale sum (${allocatedSum}) should conserve district total (${realSnap.districtOwnerScale.totalVehicles})`,
  )

  const topFiveReal = buildTopDemandGrids(generateWeiduHexGrid(boundary, 500), realSnap, { limit: 5 })
  assert.equal(topFiveReal.length, 5)
  assert.ok(topFiveReal[0].demandIndex >= topFiveReal[1].demandIndex)
  assert.ok(topFiveReal[0].gridSummary.centerLng != null && topFiveReal[0].gridSummary.centerLat != null)
  assert.deepEqual(buildTopDemandGrids(SYNTHETIC_HEX_GRID, unloadedSnap), [])
})

test('getDistrictChargingDemandRadarData returns 4 periods across 5 functional axes in 100-vehicle units', () => {
  const weekday = getDistrictChargingDemandRadarData('weekday')
  const weekend = getDistrictChargingDemandRadarData('weekend')

  assert.equal(weekday.unitLabel, '百辆')
  assert.equal(weekday.unitScale, 100)
  assert.equal(weekday.maxValueHundreds, 6)
  assert.equal(weekday.axes.length, 5)
  assert.equal(weekday.series.length, 4)

  const weekdayAfternoon = weekday.series.find(s => s.id === 'afternoon')
  const workPt = weekdayAfternoon.points.find(p => p.categoryId === 'work')
  assert.equal(
    workPt.valueHundreds,
    PERIOD_CHARGING_DEMAND_VEHICLES.work.weekday.afternoon / 100,
  )

  const weekendAfternoon = weekend.series.find(s => s.id === 'afternoon')
  const resWeekendPt = weekendAfternoon.points.find(p => p.categoryId === 'residential')
  assert.equal(resWeekendPt.valueHundreds, 450.93 / 100)
  assert.ok(resWeekendPt.valueHundreds <= weekend.maxValueHundreds)
})

test('getDistrictHourlyDemandCurve produces 24h S04-consistent curves and hour-to-period mapping', () => {
  assert.equal(hourToTimePeriod(0), 'early_morning')
  assert.equal(hourToTimePeriod(5), 'early_morning')
  assert.equal(hourToTimePeriod(6), 'morning')
  assert.equal(hourToTimePeriod(11), 'morning')
  assert.equal(hourToTimePeriod(12), 'afternoon')
  assert.equal(hourToTimePeriod(17), 'afternoon')
  assert.equal(hourToTimePeriod(18), 'night')
  assert.equal(hourToTimePeriod(23), 'night')

  for (const catMap of Object.values(HOURLY_CHARGING_SHARE)) {
    for (const arr of [catMap.weekday, catMap.weekend]) {
      assert.equal(arr.length, 24)
      const weightSum = arr.reduce((sum, w) => sum + w, 0)
      assert.ok(Math.abs(weightSum - 1) < 1e-4, `hourly weights sum (${weightSum}) should be 1`)
    }
  }

  for (const dayType of ['weekday', 'weekend']) {
    const curve = getDistrictHourlyDemandCurve(dayType)
    const radar = getDistrictChargingDemandRadarData(dayType)
    assert.equal(curve.unitLabel, '百辆/时')
    assert.equal(curve.hours.length, 24)
    assert.ok(curve.peakHour.totalHundreds <= curve.yMaxHundreds)

    const sliceRanges = [
      ['early_morning', 0, 6],
      ['morning', 6, 12],
      ['afternoon', 12, 18],
      ['night', 18, 24],
    ]
    for (const [periodId, start, end] of sliceRanges) {
      const hourPeriodSum = curve.hours
        .slice(start, end)
        .reduce((sum, item) => sum + item.totalHundreds, 0)
      const radarPeriodTotal = radar.series.find(s => s.id === periodId).totalHundreds
      assert.ok(
        Math.abs(hourPeriodSum - radarPeriodTotal) * curve.unitScale < 1e-8,
        `${dayType}/${periodId} hourly sum (${hourPeriodSum}) should match radar period total (${radarPeriodTotal})`,
      )
    }
  }

  const wdCurve = getDistrictHourlyDemandCurve('weekday')
  const weCurve = getDistrictHourlyDemandCurve('weekend')
  assert.equal(wdCurve.peakHour.hour, 18)
  assert.equal(weCurve.peakHour.hour, 15)
})

test('S04 八情景的车辆数、分解、线性指数、排名与六小时曲线、雷达图一致', () => {
  const load = key => JSON.parse(fs.readFileSync(resolveAssetFile(key), 'utf8'))
  const index = spatialIndexPointsToHexGrid(generateWeiduHexGrid(load('boundary'), 500), load('pois'), null)
  for (const scale of [1, 2.35]) {
    const options = { vehicleScaleFactor: scale }
    let peak = 0
    const peaks = new Set()
    for (const day of ['weekday', 'weekend']) {
      const curve = getDistrictHourlyDemandCurve(day, options)
      const radar = getDistrictChargingDemandRadarData(day, options)
      for (const period of radar.series) {
        const snapshot = buildGridDemandSnapshot(index, day, period.id, options)
        peaks.add(snapshot.globalPeak)
        const details = [...snapshot.detailsByGridId.values()].sort((a, b) => b.demandIndex - a.demandIndex)
        const hours = curve.hours.filter(h => h.periodId === period.id)
        const sum = details.reduce((total, d) => total + d.estimatedChargingVehicles, 0)
        assert.ok(Math.abs(sum - period.totalHundreds * radar.unitScale) < 1e-8)
        assert.ok(Math.abs(sum - hours.reduce((total, h) => total + h.totalVehicles, 0)) < 1e-8)
        for (const point of period.points) {
          const vehicles = details.reduce((n, d) => n + d.demandDecomposition.find(c => c.id === point.categoryId).vehicles, 0)
          const hourly = hours.reduce((n, h) => n + h.layers.find(c => c.categoryId === point.categoryId).vehicles, 0)
          assert.ok(Math.abs(vehicles - point.vehicles) < 1e-8)
          assert.ok(Math.abs(vehicles - hourly) < 1e-8)
        }
        for (const [i, detail] of details.entries()) {
          const value = detail.estimatedChargingVehicles
          peak = Math.max(peak, value)
          assert.equal(detail.demandIndex, value / snapshot.globalPeak * 100)
          assert.equal(detail.demandRank, 1 + details.filter(d => d.estimatedChargingVehicles > value).length)
          if (i > 0) assert.ok(details[i - 1].estimatedChargingVehicles >= value)
          assert.equal(detail.demandDecomposition.reduce((n, c) => n + c.vehicles, 0), value)
          const percent = detail.demandDecomposition.reduce((n, c) => n + c.sharePercent, 0)
          assert.ok(Math.abs(percent - (value > 0 ? 100 : 0)) < 1e-9)
        }
      }
    }
    assert.deepEqual([...peaks], [peak])
  }
})

test('单类购物凌晨不再归零，密集网格按未截断计数分摊', () => {
  const features = Array.from({ length: 30 }, (_, i) => ({
    type: 'Feature', properties: { category: 'commercial' },
    geometry: { type: 'Point', coordinates: [i < 20 ? 0.5 : 2.5, 0.5] },
  }))
  const index = spatialIndexPointsToHexGrid(SYNTHETIC_HEX_GRID, { type: 'FeatureCollection', features }, null)
  const { detailsByGridId } = buildGridDemandSnapshot(index, 'weekday', 'early_morning')
  const a = detailsByGridId.get('G_WORK')
  const b = detailsByGridId.get('G_HOME')
  assert.ok(Math.abs(a.estimatedChargingVehicles + b.estimatedChargingVehicles - 52.61) < 1e-10)
  assert.equal(a.demandIndex, 2 * b.demandIndex)
})

test('getGridChargingDemandRadarData and getGridHourlyDemandCurve respond per hexagon and conserve district totals', () => {
  const boundary = JSON.parse(fs.readFileSync(resolveAssetFile('boundary'), 'utf8'))
  const pois = JSON.parse(fs.readFileSync(resolveAssetFile('pois'), 'utf8'))
  const stations = JSON.parse(fs.readFileSync(resolveAssetFile('stations'), 'utf8'))
  const hexGrid = generateWeiduHexGrid(boundary, 500)
  const index = spatialIndexPointsToHexGrid(hexGrid, pois, stations)
  const snapshot = buildGridDemandSnapshot(index, 'weekday', 'morning')

  const topTwo = buildTopDemandGrids(hexGrid, snapshot, { limit: 2 })
  const detailA = getGridDemandDetail(snapshot, topTwo[0].gridId)
  const detailB = getGridDemandDetail(snapshot, topTwo[1].gridId)

  const radarA = getGridChargingDemandRadarData(detailA, 'weekday')
  const radarB = getGridChargingDemandRadarData(detailB, 'weekday')
  const curveA = getGridHourlyDemandCurve(detailA, 'weekday')
  const curveB = getGridHourlyDemandCurve(detailB, 'weekday')

  assert.equal(radarA.unitLabel, '辆')
  assert.equal(curveA.unitLabel, '辆/时')
  assert.notEqual(radarA.gridId, radarB.gridId)
  assert.notEqual(curveA.peakHour.totalHundreds, curveB.peakHour.totalHundreds)
  assert.ok(curveA.peakHour.totalHundreds <= curveA.yMaxHundreds)

  // 单网格 6 小时分段累加与同网格雷达图各时段总量严格一致
  const sliceRanges = [
    ['early_morning', 0, 6],
    ['morning', 6, 12],
    ['afternoon', 12, 18],
    ['night', 18, 24],
  ]
  for (const [periodId, start, end] of sliceRanges) {
    const hourSum = curveA.hours.slice(start, end).reduce((s, h) => s + h.totalHundreds, 0)
    const radarTotal = radarA.series.find(s => s.id === periodId).totalHundreds
    assert.ok(Math.abs(hourSum - radarTotal) < 1e-8, `grid ${periodId} curve (${hourSum}) vs radar (${radarTotal})`)
  }
})
