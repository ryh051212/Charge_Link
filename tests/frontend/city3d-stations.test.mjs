import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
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

test('buildLiveChargingStations3D 区分露天光伏雨棚与楼内地库屋顶灯塔（不穿墙）', () => {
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
  })

  assert.equal(result.summary.physicalStationCount, 2)
  assert.equal(result.summary.indoorStationCount, 1)
  assert.ok(result.summary.totalChargingVehicles > 0)
  // 露天站具有后置悬臂雨棚、按负荷升降的能量塔、精细 3D 车、前灯带、发光充电枪线与车顶 SOC 电量条
  assert.ok(result.stationStructures.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'canopy_roof'))
  assert.ok(result.stationStructures.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'totem_gauge_fill'))
  assert.ok(result.liveVehicles.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'ev_body'))
  assert.ok(result.liveVehicles.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'ev_headlight'))
  assert.ok(result.liveVehicles.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'ev_soc_track'))
  assert.ok(result.chargePulse.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'ev_soc_fill'))
  assert.ok(result.chargePulse.features.some(f => f.properties.stationId === 'st_outdoor' && f.properties.part === 'charge_beam'))
  // 楼内地库站全部构件均在所属建筑屋顶（>= 27.9m）以上，严防穿墙
  const indoorStructs = result.stationStructures.features.filter(f => f.properties.stationId === 'st_indoor')
  assert.ok(indoorStructs.length >= 4)
  assert.ok(indoorStructs.some(f => f.properties.part === 'indoor_gauge_fill'))
  assert.ok(indoorStructs.every(f => f.properties.base >= 27.9))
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
})
