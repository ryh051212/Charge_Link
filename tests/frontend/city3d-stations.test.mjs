import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { buildStationModelPlacements } from '../../frontend/src/features/map/models/city3dPlacement.js'
import {
  buildLiveChargingStations3D,
  buildSiteBuffer3DGeoJSON,
  deduplicateNearbyStationsFor3D,
  evaluateStationLiveChargingState,
} from '../../frontend/src/features/map/models/city3dStations.js'

test('evaluateStationLiveChargingState 严格区分闭站、平稳、繁忙与满载排队', () => {
  const closed = evaluateStationLiveChargingState(
    { id: 's1', dcGuns: 8, acGuns: 0, publicAccess: false, statusKey: 'unavailable' },
    { baseLoadPct: 80, hourIndex: 18 },
  )
  assert.equal(closed.isOpen, false)
  assert.equal(closed.stateKey, 'closed')
  assert.equal(closed.occupiedGuns, 0)

  const smooth = evaluateStationLiveChargingState(
    { id: 's2', dcGuns: 10, acGuns: 0, publicAccess: true, openingHours: '00:00-24:00', availabilityRate: 0.92 },
    { baseLoadPct: 50, hourIndex: 9 },
  )
  assert.equal(smooth.isOpen, true)
  assert.equal(smooth.stateKey, 'smooth')
  assert.equal(smooth.occupiedGuns, 5)
  assert.equal(smooth.freeGuns, 5)

  const congested = evaluateStationLiveChargingState(
    { id: 's3', dcGuns: 10, acGuns: 0, publicAccess: true, openingHours: '00:00-24:00', availabilityRate: 0.8 },
    { baseLoadPct: 88, hourIndex: 18 },
  )
  assert.equal(congested.stateKey, 'congested')
  assert.ok(congested.occupiedGuns >= 9)
})

test('deduplicateNearbyStationsFor3D 自动剔除换电站并合并 <=38m 同址重复挂牌防止 3D 雨棚穿模', () => {
  const merged = deduplicateNearbyStationsFor3D([
    { id: 'a1', name: '许由路充电站', coordinates: [113.84000, 34.03000], dcGuns: 10, publicAccess: true },
    { id: 'a2', name: '中国石化汽车充电站(许由路充电站)', coordinates: [113.84002, 34.03001], dcGuns: 12, publicAccess: true },
    { id: 'swap1', name: '蔚来换电站(许昌万达广场)', coordinates: [113.86000, 34.03500], dcGuns: 1, publicAccess: true },
    { id: 'b1', name: '远处独立站', coordinates: [113.85000, 34.04000], dcGuns: 8, publicAccess: true },
  ], 38)

  assert.equal(merged.length, 2)
  const xuyou = merged.find(s => s.name.includes('许由路'))
  assert.ok(xuyou)
  assert.equal(xuyou.mergedPoiCount, 2)
  assert.equal(xuyou.gunCount, 12) // 取同站最大值，不翻倍成 22
})

test('buildLiveChargingStations3D 近景采用无棚顶车位建模并展示逐车位 5 态与实况封枪，地库剖视前只保留站点标记', () => {
  const result = buildLiveChargingStations3D({
    stations: [
      {
        id: 'st_outdoor',
        name: '胖东来露天快充站',
        coordinates: [113.845, 34.035],
        dcGuns: 12,
        acGuns: 0,
        publicAccess: true,
        openingHours: '00:00-24:00',
        availabilityRate: 0.92,
        placementType: 'outdoor_canopy',
      },
      {
        id: 'st_indoor',
        name: '云快充汽车充电站(金汇广场负一层快充站)',
        coordinates: [113.831, 34.028],
        dcGuns: 10,
        acGuns: 0,
        publicAccess: true,
        openingHours: '00:00-24:00',
        availabilityRate: 0.92,
        placementType: 'underground_or_indoor',
        hostBuildingName: '金汇广场',
        hostBuildingHeightM: 27.9,
      },
    ],
    dayType: 'weekday',
    activeHour: 18,
    selectedStationId: 'st_outdoor',
    proposedStation: { id: 'custom_1', code: 'P1', name: '拟建新站', coordinates: [113.841, 34.038] },
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    openFaultReports: [
      {
        id: 77,
        ticket_code: 'CL-1208-077',
        station_id: 'st_outdoor',
        station_name: '胖东来露天快充站',
        bay_id: 'D04',
        bay_sealed: true,
        status: 'pending',
        dispatch_stage: 'OPEN',
        fault_labels: ['无法启动'],
      },
    ],
  })

  assert.equal(result.summary.physicalStationCount, 2)
  assert.equal(result.summary.indoorStationCount, 1)
  assert.ok(result.summary.totalChargingVehicles > 0)
  const structures = result.stationStructures.features.filter(f => f.properties.stationId === 'st_outdoor')
  // 已移除雨棚顶板与立柱，确保车位与枪位状态无遮挡
  assert.equal(structures.filter(f => f.properties.part === 'canopy_roof').length, 0)
  assert.equal(structures.filter(f => f.properties.part === 'solar_panel').length, 0)
  assert.equal(structures.filter(f => f.properties.part === 'column').length, 0)
  assert.equal(structures.filter(f => f.properties.part === 'charger_body').length, 12)
  assert.equal(structures.filter(f => f.properties.part === 'wheel_stop').length, 12)
  // D04 被移动端实况封锁时，3D 车位与顶灯信标同步标红封锁
  const lockedBay = result.details.find(item => item.stationId === 'st_outdoor' && item.bayCode === 'DC-04')
  assert.ok(lockedBay)
  assert.equal(lockedBay.bayState, 'locked')
  assert.equal(lockedBay.liveLocked, true)
  assert.equal(lockedBay.ticketCode, 'CL-1208-077')
  const lockedLabel = result.bayLabels.features.find(f => f.properties.stationId === 'st_outdoor' && f.properties.shortCode === 'D04')
  assert.equal(lockedLabel?.properties.shortStatus, '封锁')

  const car = result.liveVehicles.features.find(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'ev_body')
  const ring = car.geometry.coordinates[0]
  assert.equal(ring.length, 9)
  assert.deepEqual(ring[0], ring.at(-1))
  assert.ok(result.details.some(item => item.stationId === 'st_outdoor' && item.itemId === car.properties.itemId && ['charging', 'occupied'].includes(item.bayState)))
  assert.ok(result.stationPoints.features.some(f => f.properties.stationId === 'st_indoor'))
  assert.ok(result.stationStructures.features.every(f => f.properties.stationId !== 'st_indoor'))
  assert.ok(result.liveVehicles.features.every(f => f.properties.stationId !== 'st_indoor'))
})

test('街区只显示站点，缩小场地时水平与高度按同一比例变化', () => {
  const center = [113.83, 34.03]
  const station = { id: 'small', coordinates: center, dcGuns: 5, publicAccess: true }
  const overview = buildLiveChargingStations3D({ stations: [station], detailBounds: [] })
  assert.equal(overview.stationPoints.features.length, 1)
  assert.equal(overview.stationStructures.features.length, 0)
  assert.equal(overview.liveVehicles.features.length, 0)
  const padAt = scale => {
    const placements = new Map([[station.id, { center, headingRad: 0, scale }]])
    const scene = buildLiveChargingStations3D({ stations: [station], placements })
    return scene.stationStructures.features.find(f => f.properties.part === 'pad')
  }
  const full = padAt(1)
  const small = padAt(0.4)
  const width = feature => feature.geometry.coordinates[0][1][0] - feature.geometry.coordinates[0][0][0]
  assert.ok(Math.abs(width(small) / width(full) - 0.4) < 0.002)
  assert.equal(small.properties.height, full.properties.height * 0.4)
})

test('按道路轴线排布露天站并自动避让机动车道，室内站绑定实际建筑轮廓和地标组', () => {
  const outdoor = { id: 'outdoor', coordinates: [113.83, 34.03], dcGuns: 5 }
  const onRoad = { id: 'on_road', coordinates: [113.83, 34.0295], dcGuns: 6 }
  const indoor = { id: 'indoor', coordinates: [113.832, 34.03], dcGuns: 8 }
  const ring = [[113.8318, 34.0297], [113.8322, 34.0297], [113.8322, 34.0303], [113.8318, 34.0303], [113.8318, 34.0297]]
  const polygon = { type: 'Polygon', coordinates: [ring] }
  const { placements, indoorHits } = buildStationModelPlacements({
    stations: [outdoor, onRoad, indoor],
    buildings: { features: [{ properties: { id: 0, h: 21, n: '测试车库' }, geometry: polygon }] },
    landmarks: { features: [{ properties: { key: 'test', base: 20, height: 28 }, geometry: polygon }] },
    roads: { features: [{ properties: { cls: 'primary' }, geometry: { type: 'LineString', coordinates: [[113.829, 34.0295], [113.831, 34.0295]] } }] },
  })
  assert.equal(placements.get('outdoor').headingRad, 0)
  assert.deepEqual(placements.get('outdoor').center, outdoor.coordinates)
  // 原坐标压在主干道中线上的露天站，应自动垂直移出车道进入侧翼空地
  const movedLat = placements.get('on_road').center[1]
  assert.ok(Math.abs(movedLat - 34.0295) * 111200 >= 14, '露天站必须完全退让出主干道车道')
  assert.equal(placements.get('indoor').indoor, true)
  assert.deepEqual(placements.get('indoor').hostIds, [0])
  assert.equal(placements.get('indoor').landmarkKey, 'test')
  assert.equal(placements.get('indoor').roofHeight, 28)
  assert.deepEqual(indoorHits.features.map(feature => feature.properties.stationId), ['indoor', 'indoor'])
})

test('远景保留站点概况，剖视分页保留真实枪数、车位编号与可点选车辆状态', () => {
  const station = {
    id: 'garage',
    name: '测试地库',
    coordinates: [113.83, 34.03],
    dcGuns: 12,
    acGuns: 7,
    dcGunRatedKw: 120,
    acGunRatedKw: 7,
    placementType: 'underground_or_indoor',
    hostBuildingHeightM: 26,
    publicAccess: true,
    openingHours: '00:00-24:00',
  }
  const parameters = { stations: [station], detailBounds: [], activeHour: 18 }
  const overview = buildLiveChargingStations3D(parameters)
  assert.equal(overview.stationPoints.features[0].properties.totalGuns, 19)
  assert.equal(overview.details.length, 0)
  assert.equal(overview.bayLabels.features.length, 0)

  const viewed = { ...parameters, cutawayStationId: 'garage' }
  const first = buildLiveChargingStations3D(viewed)
  const second = buildLiveChargingStations3D({ ...viewed, focusedDetail: { stationId: 'garage', page: 1 } })
  assert.equal(second.bayLabels.features[0].properties.label, '17')
  const bays = [...first.details, ...second.details].filter(item => item.bayNumber)
  assert.deepEqual(bays.map(bay => bay.bayNumber), Array.from({ length: 19 }, (_, i) => i + 1))
  assert.ok(bays.some(item => item.bayState === 'charging'))
  assert.ok(bays.slice(0, 12).every(item => item.ratedPowerKw === 120))
  assert.ok(bays.slice(12).every(item => item.ratedPowerKw === 7))
  assert.ok(first.stationStructures.features.every(feature => !feature.properties.part.startsWith('indoor_')))
  for (const feature of first.liveVehicles.features.filter(feature => feature.properties.part === 'ev_body')) {
    const item = first.details.find(detail => detail.itemId === feature.properties.itemId)
    assert.ok(['charging', 'occupied'].includes(item.bayState))
  }

  const closed = buildLiveChargingStations3D({ ...viewed, stations: [{ ...station, publicAccess: false }] })
  assert.ok(closed.details.length > 0)
  assert.ok(closed.details.every(item => item.bayState === 'closed' && item.socPercent === null))
})

test('S08 物理去重归档资产满足无近距重复且完整区分露天与地库', () => {
  const dedupPath = resolveAssetFile('stationsDedup')
  if (!dedupPath || !fs.existsSync(dedupPath)) return
  const geo = JSON.parse(fs.readFileSync(dedupPath, 'utf8'))
  assert.equal(geo.metadata.rawCount, 247)
  assert.equal(geo.metadata.removedSwapCount, 2)
  assert.equal(geo.metadata.dedupInsideCount, 170)
  assert.equal(geo.metadata.insideIndoorOrUndergroundCount, 27)
  assert.equal(geo.metadata.insideOutdoorCanopyCount, 143)
  assert.equal(geo.features.length, 216)
})

test('buildSiteBuffer3DGeoJSON 准确构建暖橙 3D 缓冲光幕与矢车菊蓝待建设台地（兼容 ringsWgs84）', () => {
  const res = buildSiteBuffer3DGeoJSON({
    bufferZone: {
      clickCoordinates: [113.845, 34.035],
      searchRadiusM: 1000,
      contourRegions: [
        {
          regionId: 'R1',
          label: '可建轮廓 #1',
          areaWanM2: 12.5,
          ringsWgs84: [[[113.844, 34.034], [113.846, 34.034], [113.846, 34.036], [113.844, 34.036], [113.844, 34.034]]],
        },
      ],
    },
    selectedContourRegionId: 'R1',
  })

  assert.equal(res.bufferFill.features.length, 1)
  assert.equal(res.bufferWall.features.length, 1)
  assert.equal(res.bufferWall.features[0].geometry.coordinates.length, 2)
  assert.equal(res.buildableZones.features.length, 1)
  assert.equal(res.buildableZones.features[0].properties.isSelected, true)
  assert.equal(res.buildableZones.features[0].properties.height, 4.2)

  const districtRes = buildSiteBuffer3DGeoJSON({
    districtBuildable: {
      buildableGeometry: {
        type: 'Polygon',
        coordinates: [[[113.84, 34.03], [113.85, 34.03], [113.85, 34.04], [113.84, 34.04], [113.84, 34.03]]],
      },
    },
  })
  assert.equal(districtRes.bufferFill.features.length, 0)
  assert.equal(districtRes.buildableZones.features.length, 1)
  assert.equal(districtRes.buildableZones.features[0].properties.label, '全区可建区 1')
})
