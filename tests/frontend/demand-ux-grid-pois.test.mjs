import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, effectScope, h, nextTick, ref, shallowRef } from 'vue'
import { compileScript, compileStyle, parse } from 'vue/compiler-sfc'
import { useDemandMapLayers } from '../../frontend/src/features/map/composables/useDemandMapLayers.js'
import { toMapCoordinate } from '../../frontend/src/features/map/config/basemaps.js'

const drawerFile = new URL('../../frontend/src/features/map/components/DemandGridDrawer.vue', import.meta.url)
const options = { filename: 'DemandGridDrawer.vue', id: 'data-v-grid-pois' }
const { descriptor } = parse(readFileSync(drawerFile, 'utf8'), options)
const unsafeName = '<img src=x onerror=alert(1)> & 地点'
const collection = (...features) => ({ type: 'FeatureCollection', features })
function poi(category, lng, lat) {
  return {
    type: 'Feature', properties: { id: '重复编号', name: unsafeName, category },
    geometry: { type: 'Point', coordinates: [lng, lat] },
  }
}

function setup(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  globalThis.document = {
    createElement: () => ({
      style: {}, append(child) { this.label = child },
      set innerHTML(_) { assert.fail('名称不能拼接为 HTML') },
    }),
  }
  const scope = effectScope()
  t.after(() => {
    scope.stop()
    if (original) Object.defineProperty(globalThis, 'document', original)
    else delete globalThis.document
  })
  const pins = new Set()
  const map = {
    add(items) { for (const pin of items) pins.add(pin) },
    remove(items) { for (const pin of items) assert.ok(pins.delete(pin), '只移除已添加的格内点') },
  }
  const selected = ref(null)
  const is3DMode = ref(false)
  const isDemandTab = ref(true)
  const region = ref('one')
  const layers = scope.run(() => useDemandMapLayers({
    getMap: () => map, getAMap: () => ({ Marker: class { constructor(config) { Object.assign(this, config) } } }),
    selectedGrid: () => selected.value, updateSelectedGridProjection() {},
    regionId: () => region.value, dayType: () => 'weekday', timePeriod: () => 'morning',
    mapLoaded: ref(true), isDemandTab, is3DMode, isUnmounted: () => false,
    rawStationsWgs84: shallowRef(null),
    rawPoisWgs84: shallowRef(collection(poi('work', 113.82, 34.03), poi('leisure', 113.82, 34.03), poi('work', 113.81, 34.01))),
  }))
  layers.rawBoundaryGeojson.value = collection({
    type: 'Feature', properties: {},
    geometry: { type: 'Polygon', coordinates: [[[113.8, 34], [113.84, 34], [113.84, 34.05], [113.8, 34.05], [113.8, 34]]] },
  })
  const grids = [...layers.demandSnapshot.value.detailsByGridId.values()]
  const pair = grids.find(grid => grid.poiCount === 2)
  const single = grids.find(grid => grid.poiCount === 1)
  selected.value = pair
  return { layers, pins, selected, pair, single, is3DMode, isDemandTab, region, show: layers.setDemandGridPoiCategory }
}

test('按格、类型和真实索引坐标过滤同名同编号 POI；不改写全局筛选，非法坐标跳过', async t => {
  const { layers, pins, pair, show } = setup(t)
  await nextTick()
  const points = layers.spatialGridIndex.value.searchablePoints
  const source = points.find(p => p.gridId === pair.gridId && p.category === 'work')
  points.push({ ...source, lng: null }, { ...source, lat: Infinity }, { ...source, lng: 181 }, { ...source, kind: 'station' })
  show('work')
  assert.equal(pins.size, 1)
  const [pin] = pins
  assert.equal(pin.anchor, 'center')
  assert.equal(pin.bubble, false)
  assert.equal(pin.zIndex, 180)
  assert.equal(pin.content.label.textContent, unsafeName)
  assert.equal(pin.content.style.backgroundColor, source.categoryColor)
  assert.deepEqual(pin.position, toMapCoordinate([113.82, 34.03], 'street'))
  assert.equal(layers.poiVisible.value, false)
  assert.deepEqual(layers.enabledPoiCategories.value, [])
  layers.poiVisible.value = true
  layers.enabledPoiCategories.value = ['commercial']
  show('leisure')
  assert.equal(pins.size, 1)
  assert.ok(!pins.has(pin))
  show('commercial')
  assert.equal(pins.size, 0)
  show('work')
  show('')
  assert.equal(pins.size, 0)
  assert.equal(layers.poiVisible.value, true)
  assert.deepEqual(layers.enabledPoiCategories.value, ['commercial'])
  layers.dispose()
})

test('切格、取消、切页、进 3D、切区及销毁清层，回到需求页不自动重开', async t => {
  const { layers, pins, selected, single, pair, is3DMode, isDemandTab, region, show } = setup(t)
  await nextTick()
  for (const [state, away] of [[selected, single], [selected, null], [isDemandTab, false], [is3DMode, true], [region, 'two']]) {
    const previous = state.value
    show('work')
    assert.equal(pins.size, 1)
    state.value = away
    await nextTick()
    assert.equal(pins.size, 0)
    if (!selected.value || !isDemandTab.value || is3DMode.value) {
      show('work')
      assert.equal(pins.size, 0)
    }
    state.value = previous
    await nextTick()
    assert.equal(pins.size, 0)
  }
  assert.equal(selected.value.gridId, pair.gridId)
  show('work')
  layers.dispose()
  assert.equal(pins.size, 0)
})

// 用真实 Vue 组件事件驱动聚焦层，保留按键激活所需的原生 button 语义。
test('图形与胶囊同步选中、切换、反向关闭；空类禁用、切格与卸载复位', async t => {
  const { layers, pins, selected, single, show } = setup(t)
  const { content } = compileScript(descriptor, { ...options, inlineTemplate: true, sourceMap: false })
  const code = content.replace(/from ['"]([^'"]+)['"]/g, (_, id) => {
    const url = id.startsWith('.') ? new URL(id, drawerFile).href : import.meta.resolve(id)
    return `from '${url}'`
  })
  const { default: Drawer } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const node = tag => ({ tag, props: {}, children: [] })
  const root = node('root')
  const renderer = createRenderer({
    createElement: node, createText: node, createComment: node, querySelector: () => node('body'),
    patchProp(el, key, _, value) { el.props[key] = value },
    insert(el, parent, anchor) {
      el.parent = parent
      const index = parent.children.indexOf(anchor)
      parent.children.splice(index < 0 ? parent.children.length : index, 0, el)
    },
    remove(el) { el.parent.children = el.parent.children.filter(child => child !== el) },
    setText() {}, setElementText() {}, setScopeId() {},
    parentNode: el => el.parent, nextSibling: el => el.parent.children[el.parent.children.indexOf(el) + 1],
  })
  const app = renderer.createApp(() => h(Drawer, {
    selectedGrid: selected.value, gridDetail: layers.selectedGridDetail.value, onSelectGridPoiCategory: show,
  }))
  app.mount(root)
  await nextTick()
  const flatten = el => [el, ...el.children.flatMap(flatten)]
  const buttons = name => flatten(root).filter(n => n.tag === 'button' && n.props.class?.split(' ').includes(name))
  const foldBtn = key => flatten(root).find(n => n.tag === 'button' && n.props['data-fold'] === key)
  const segments = () => buttons('mix-stack-seg')
  const chips = () => buttons('mix-chip')
  const pressed = el => el.props['aria-pressed']
  // 方案 C 默认折叠「五类功能构成」，点击展开后再联动格内 POI，收起时自动清空高亮
  assert.equal(segments().length, 0)
  assert.equal(chips().length, 0)
  foldBtn('mix').props.onClick()
  await nextTick()
  assert.equal(segments().length, 2)
  assert.equal(chips().length, 5)
  assert.equal(chips().filter(c => c.props.disabled).length, 3)
  segments()[0].props.onClick()
  await nextTick()
  assert.equal(pins.size, 1)
  assert.equal(chips().filter(pressed).length, 1)
  chips().find(pressed).props.onClick()
  await nextTick()
  assert.equal(pins.size, 0)
  assert.ok(!segments().some(pressed))
  chips().find(c => !c.props.disabled).props.onClick()
  await nextTick()
  assert.ok(pressed(segments()[0]))
  segments()[1].props.onClick()
  await nextTick()
  assert.deepEqual(segments().map(pressed), [false, true])
  selected.value = single
  await nextTick()
  assert.ok(!chips().some(pressed))
  segments()[0].props.onClick()
  assert.equal(pins.size, 1)
  foldBtn('mix').props.onClick()
  await nextTick()
  assert.equal(pins.size, 0)
  assert.equal(segments().length, 0)
  app.unmount()
  assert.equal(pins.size, 0)
  layers.dispose()
})

test('App 薄透传至地图，站点层在上，名称胶囊支持暗色和悬停', () => {
  const read = name => readFileSync(new URL(`../../frontend/src/${name}`, import.meta.url), 'utf8')
  const app = read('App.vue')
  assert.ok(app.trimEnd().split('\n').length <= 700)
  assert.ok(app.includes('@select-grid-poi-category="handleSelectGridPoiCategory"'))
  assert.ok(read('features/map/composables/useMap3DAndView.js').includes('demandMapRef.value?.setDemandGridPoiCategory(categoryId)'))
  const card = read('features/map/components/DemandMapCard.vue')
  assert.ok(card.includes('setDemandGridPoiCategory: demandLayers.setDemandGridPoiCategory'))
  const style = parse(card).descriptor.styles[0].content
  const { code, errors } = compileStyle({ ...options, source: style, scoped: true })
  assert.deepEqual(errors, [])
  assert.match(code, /\.demand-grid-poi-pin:hover span\s*\{\s*display: block/)
  assert.match(code, /\[data-theme="dark"\] .map-canvas\[data-v-grid-pois\] .demand-grid-poi-pin span/)
})
