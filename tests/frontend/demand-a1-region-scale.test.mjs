import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, ref, shallowRef } from 'vue'
import { useDemandMapLayers } from '../../frontend/src/features/map/composables/useDemandMapLayers.js'
import { getDistrictHourlyDemandCurve, getGridHourlyDemandCurve } from '../../frontend/src/features/map/models/gridDemand.js'
import { HEX_SIDE_LARGE_MAX_M, HEX_SIDE_MAX_M } from '../../frontend/src/features/map/models/hexGrid.js'

const read = rel => readFileSync(new URL(`../../frontend/src/${rel}`, import.meta.url), 'utf8')

test('D-6: 非魏都区 evTotalVehicles 等比缩放 24h 曲线，左岛与 App 完整透传且无硬编码魏都全区 aria-label', () => {
  const base = getDistrictHourlyDemandCurve('weekday')
  const scaled = getDistrictHourlyDemandCurve('weekday', { evTotalVehicles: 26622.2 })
  assert.ok(scaled.hours[18].totalHundreds > base.hours[18].totalHundreds * 1.9)
  assert.ok(scaled.hours[18].totalHundreds < base.hours[18].totalHundreds * 2.1)

  const gridDetail = {
    poisLoaded: true,
    ownerScaleBreakdown: [
      { id: 'residential', poiCount: 10, totalCategoryPois: 100 },
      { id: 'work', poiCount: 5, totalCategoryPois: 50 },
      { id: 'commercial', poiCount: 2, totalCategoryPois: 20 },
      { id: 'public_service', poiCount: 1, totalCategoryPois: 10 },
      { id: 'leisure', poiCount: 2, totalCategoryPois: 20 },
    ],
  }
  const gridBase = getGridHourlyDemandCurve(gridDetail, 'weekday')
  const gridScaled = getGridHourlyDemandCurve(gridDetail, 'weekday', { evTotalVehicles: 26622.2 })
  assert.ok(gridBase.hours[18].totalVehicles > 0)
  assert.ok(gridScaled.hours[18].totalVehicles > gridBase.hours[18].totalVehicles * 1.9)
  assert.ok(gridScaled.hours[18].totalVehicles < gridBase.hours[18].totalVehicles * 2.1)

  const app = read('App.vue')
  assert.ok(app.includes(':ev-total-vehicles="activeRegionEvTotal"'))
  const curveCard = read('features/map/components/HourlyDemandCurveCard.vue')
  assert.match(curveCard, /evTotalVehicles:\s*\{\s*type:\s*Number,\s*default:\s*null,?\s*\}/)
  assert.ok(curveCard.includes('getGridHourlyDemandCurve(props.gridDetail, props.dayType, { evTotalVehicles: props.evTotalVehicles })'))
  assert.ok(curveCard.includes('getDistrictHourlyDemandCurve(props.dayType, { evTotalVehicles: props.evTotalVehicles })'))
  const island = read('features/map/components/DemandLeftIsland.vue')
  assert.match(island, /evTotalVehicles:\s*\{\s*type:\s*Number,\s*default:\s*null,?\s*\}/)
  assert.ok(island.includes('`${props.regionName}全区五类功能区车主分布圆环`'))
  assert.ok(!island.includes("'魏都全区五类功能区车主分布圆环'"))
})

test('D-7: useDemandMapLayers 按 allowLargeScale 动态放宽 setHexSideLength 与 handleHexSideInput 上限', t => {
  const scope = effectScope()
  t.after(() => scope.stop())

  const analysisSide = ref(500)
  const layers = scope.run(() => useDemandMapLayers({
    getMap: () => null,
    getAMap: () => null,
    mapLoaded: ref(false),
    selectedGrid: () => null,
    isDemandTab: ref(true),
    is3DMode: ref(false),
    rawStationsWgs84: shallowRef(null),
    isUnmounted: () => false,
    dayType: () => 'weekday',
    timePeriod: () => 'morning',
    activeMeasureTool: () => '',
    analysisGridSideM: () => analysisSide.value,
    focusStation() {},
    updateSelectedGridProjection() {},
  }))

  // 小城市（500m 基准）：上限保持 800m
  assert.equal(layers.allowLargeScale.value, false)
  layers.setHexSideLength(1200)
  assert.equal(layers.hexSideLengthM.value, HEX_SIDE_MAX_M)
  const smallEvent = { target: { value: '1400' } }
  layers.handleHexSideInput(smallEvent)
  assert.equal(layers.hexSideLengthM.value, HEX_SIDE_MAX_M)
  assert.equal(smallEvent.target.value, String(HEX_SIDE_MAX_M))

  // 大城市（1000m 基准）：上限放宽至 2000m
  analysisSide.value = 1000
  assert.equal(layers.allowLargeScale.value, true)
  layers.setHexSideLength(1200)
  assert.equal(layers.hexSideLengthM.value, 1200)
  const largeEvent = { target: { value: '1500' } }
  layers.handleHexSideInput(largeEvent)
  assert.equal(layers.hexSideLengthM.value, 1500)
  assert.equal(largeEvent.target.value, '1500')
  layers.setHexSideLength(2500)
  assert.equal(layers.hexSideLengthM.value, HEX_SIDE_LARGE_MAX_M)

  const island = read('features/map/components/DemandLeftIsland.vue')
  assert.ok(island.includes(':max="hexSideMaxM"'))
  assert.ok(island.includes('ctx.value.allowLargeScale ? HEX_SIDE_LARGE_MAX_M : HEX_SIDE_MAX_M'))
  const card = read('features/map/components/DemandMapCard.vue')
  assert.ok(card.includes('allowLargeScale: allowLargeScale.value'))
  layers.dispose()
})
