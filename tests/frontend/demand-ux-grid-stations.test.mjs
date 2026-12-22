import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, nextTick, reactive, ref, shallowRef } from 'vue'
import { compileStyle, parse } from 'vue/compiler-sfc'
import { useDemandMapLayers } from '../../frontend/src/features/map/composables/useDemandMapLayers.js'
import { toMapCoordinate } from '../../frontend/src/features/map/config/basemaps.js'

const boundary = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature', properties: {},
    geometry: { type: 'Polygon', coordinates: [[[113.8, 34], [113.84, 34], [113.84, 34.05], [113.8, 34.05], [113.8, 34]]] },
  }],
}
const stationName = '<img src=x onerror=alert(1)> & 充电站'
function station(id, lng, lat) {
  return { type: 'Feature', properties: { id, name: stationName }, geometry: { type: 'Point', coordinates: [lng, lat] } }
}

class Marker {
  events = new Map()
  constructor(options) { Object.assign(this, options) }
  on(type, handler) { this.events.set(type, handler) }
  off(type, handler) {
    assert.equal(this.events.get(type), handler)
    this.events.delete(type)
  }
  setzIndex(z) { this.zIndex = z }
}

// 使用实际网格划分、站点落格及 Vue 监听，仅替换高德覆盖物和 DOM。
function setup(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = {
    createElement: tag => ({
      tag, classList: Object.assign(new Set(), { remove: Set.prototype.delete }), children: [],
      append(child) { this.children.push(child) },
      set innerHTML(_) { assert.fail('站名不得拼接为 HTML') },
    }),
  }
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    if (original) Object.defineProperty(globalThis, 'document', original)
    else delete globalThis.document
  })
  const markers = new Set()
  const removed = []
  const map = {
    add(items) { for (const item of items) markers.add(item) },
    remove(items) {
      for (const item of items) {
        assert.ok(markers.delete(item), '只移除本层已添加的标记，且不重复移除')
        assert.equal(item.events.size, 0)
        removed.push(item)
      }
    },
  }
  const selectedGrid = ref(null)
  const isDemandTab = ref(true)
  const is3DMode = ref(false)
  const mapLoaded = ref(true)
  const rawStationsWgs84 = shallowRef(null)
  const focused = []
  const layers = scope.run(() => useDemandMapLayers({
    getMap: () => map, getAMap: () => ({ Marker }), mapLoaded,
    selectedGrid: () => selectedGrid.value, isDemandTab, is3DMode, rawStationsWgs84,
    isUnmounted: () => false, dayType: () => 'weekday', timePeriod: () => 'morning',
    activeMeasureTool: () => '', focusStation: item => focused.push(item), updateSelectedGridProjection() {},
  }))
  layers.rawBoundaryGeojson.value = boundary
  const data = {
    type: 'FeatureCollection',
    features: [station('A', 113.82, 34.03), station('B', 113.82, 34.03), station('C', 113.81, 34.01)],
  }
  rawStationsWgs84.value = data
  const details = [...layers.demandSnapshot.value.detailsByGridId.values()]
  const pair = details.find(d => d.stations.length === 2)
  const single = details.find(d => d.stations.length === 1)
  const empty = details.find(d => !d.stations.length)
  const select = async detail => {
    selectedGrid.value = detail ? { gridId: detail.gridId } : null
    await nextTick()
  }
  return { layers, markers, removed, focused, select, pair, single, empty, isDemandTab, is3DMode, mapLoaded, rawStationsWgs84, data }
}

test('选格仅显示格内有效站点；同名同址站按对象联动，标签为纯文本，点击不冒泡取消选格', async t => {
  const { layers, markers, focused, pair, select } = setup(t)
  pair.stations.push({ lng: null, lat: 34 }, { lng: 113, lat: NaN }, { lng: 181, lat: 34 }, { lng: 113, lat: -91 })
  await select(pair)
  assert.equal(markers.size, 2)
  const [first, second] = markers
  const base = first.zIndex
  assert.deepEqual(first.position, toMapCoordinate([113.82, 34.03], 'street'))
  assert.equal(first.content.children[0].textContent, stationName)
  assert.equal(first.bubble, false)
  first.events.get('mouseover')()
  assert.ok(first.zIndex > base)
  layers.highlightDemandStation(reactive(pair.stations[1]))
  assert.equal(first.zIndex, base)
  first.events.get('mouseout')()
  assert.ok(second.content.classList.has('is-highlighted'))
  assert.ok(second.zIndex > first.zIndex)
  layers.highlightDemandStation(null)
  assert.equal(second.zIndex, base)
  assert.ok(!second.content.classList.has('is-highlighted'))
  second.events.get('click')()
  assert.equal(focused[0], pair.stations[1])
  assert.equal(layers.selectedGridDetail.value.gridId, pair.gridId)
  layers.dispose()
})

test('切格、空格、取消、切页、进 3D、切区和卸载移除所有覆盖物、事件及高亮', async t => {
  const { layers, markers, removed, focused, select, pair, single, empty, isDemandTab, is3DMode } = setup(t)
  await select(pair)
  const previous = [...markers][0]
  const lateClick = previous.events.get('click')
  layers.highlightDemandStation(pair.stations[0])
  await select(single)
  assert.equal(removed.length, 2)
  assert.ok(!previous.content.classList.has('is-highlighted'))
  lateClick()
  assert.equal(focused.length, 0)
  assert.equal(markers.size, 1)
  await select(empty)
  assert.equal(markers.size, 0)
  await select(single)
  for (const [mode, away] of [[isDemandTab, false], [is3DMode, true]]) {
    layers.highlightDemandStation(single.stations[0])
    mode.value = away
    await nextTick()
    assert.equal(markers.size, 0)
    mode.value = !away
    await nextTick()
    assert.equal(markers.size, 1)
    assert.ok(![...markers][0].content.classList.has('is-highlighted'))
  }
  await select(null)
  assert.equal(markers.size, 0)
  await select(pair)
  layers.resetDemandOverlaysForRegionChange()
  await nextTick()
  assert.equal(markers.size, 0)
  layers.rawBoundaryGeojson.value = boundary
  await select(single)
  assert.equal(markers.size, 1)
  layers.dispose()
  await nextTick()
  assert.equal(markers.size, 0)
  layers.rawBoundaryGeojson.value = boundary
  await select(pair)
  assert.equal(markers.size, 0)
})

test('先选格后就绪、站表重载与离场后迟到数据不产生重复或越界站点', async t => {
  const { layers, markers, pair, select, rawStationsWgs84, mapLoaded, data, isDemandTab } = setup(t)
  rawStationsWgs84.value = null
  await select(pair)
  assert.equal(markers.size, 0)
  mapLoaded.value = false
  rawStationsWgs84.value = data
  await nextTick()
  assert.equal(markers.size, 0)
  mapLoaded.value = true
  await nextTick()
  assert.equal(markers.size, 2)
  rawStationsWgs84.value = { ...data, features: data.features.slice(0, 1) }
  await nextTick()
  assert.equal(markers.size, 1)
  isDemandTab.value = false
  rawStationsWgs84.value = data
  await nextTick()
  assert.equal(markers.size, 0)
  layers.dispose()
})

test('右侧事件经 App 和地图视图透传，聚焦层独立于全局开关，深色与减弱动态效果样式生效', () => {
  const read = name => readFileSync(new URL(`../../frontend/src/${name}`, import.meta.url), 'utf8')
  const drawer = read('features/map/components/DemandGridDrawer.vue')
  const app = read('App.vue')
  const card = read('features/map/components/DemandMapCard.vue')
  const view = read('features/map/composables/useMap3DAndView.js')
  for (const event of ['mouseenter', 'focusin']) assert.ok(drawer.includes(`@${event}="emit('hover-station', st)"`))
  for (const event of ['mouseleave', 'focusout']) assert.ok(drawer.includes(`@${event}="clearStationHover"`))
  assert.ok(drawer.includes('onBeforeUnmount(clearStationHover)'))
  assert.ok(app.trimEnd().split('\n').length <= 700)
  assert.ok(app.includes('@hover-station="handleHoverStation"'))
  assert.ok(view.includes('demandMapRef.value?.highlightDemandStation(station)'))
  assert.ok(card.includes('highlightDemandStation: demandLayers.highlightDemandStation'))
  assert.doesNotMatch(read('features/map/composables/useDemandMapLayers.js'), /stationsVisible/)
  const { descriptor } = parse(card)
  const { code, errors } = compileStyle({ filename: 'DemandMapCard.vue', source: descriptor.styles[0].content, scoped: true, id: 'data-v-pins' })
  assert.deepEqual(errors, [])
  assert.match(code, /\[data-theme="dark"\] .map-canvas\[data-v-pins\] .demand-station-pin/)
  assert.match(code, /\.demand-station-pin\.is-highlighted::after\s*\{[^}]*animation: amap2dPulse-pins/)
  assert.match(code, /prefers-reduced-motion: reduce\)\s*\{[^}]*demand-station-pin[^}]*animation: none/)
})
