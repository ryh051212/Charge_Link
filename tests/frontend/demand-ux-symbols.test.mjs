import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, h, markRaw, nextTick, ref } from 'vue'
import { compileScript, compileStyle, parse } from 'vue/compiler-sfc'
import { evaluateGridDistrictRelativeMetrics as evaluate } from '../../frontend/src/features/map/models/gridDemand.js'

function grid(gridId, estimatedOwnerScale, count = 1) {
  const stations = count == null ? null : Array.from({ length: count }, (_, id) => ({ id, name: `站${id}` }))
  return { gridId, estimatedOwnerScale, stations, poiCount: 0 }
}

function snapshot(...grids) {
  return { detailsByGridId: new Map(grids.map(item => [item.gridId, item])) }
}

test('车主按有效格平均，站均压力按有站格等权，零站和未知站表不进入压力分母', () => {
  const current = grid('A', 60, 3)
  const data = snapshot(current, grid('B', 40), grid('C', 0, 0), grid('D', 100, null), grid('E', null))
  const { owners, pressure } = evaluate(current, data)
  assert.deepEqual(owners, {
    status: 'ok', value: 60, ratio: 1.2, level: 3, label: '偏高', districtTotalOwners: 200,
    validGridCount: 4, districtMeanOwners: 50, sharePct: 30, rank: 2,
  })
  assert.deepEqual(pressure, {
    status: 'ok', value: 20, ratio: 2 / 3, level: 1, label: '宽松',
    districtMeanPressure: 30, stationedGridCount: 2, stationCount: 3,
  })
})

test('两种指标共用未舍入的 0.7、1.2、1.8 倍边界，真零与并列排位不丢失', () => {
  for (const [value, level] of [[0, 1], [69.99, 1], [70, 2], [119.99, 2], [120, 3], [179.99, 3], [180, 4]]) {
    const current = grid('A', value)
    const { owners, pressure } = evaluate(current, snapshot(current, grid('B', 200 - value)))
    assert.equal(owners.level, level)
    assert.equal(pressure.level, level)
    assert.equal(owners.label, ['偏低', '全区均衡', '偏高', '全区高聚集'][level - 1])
    assert.equal(pressure.label, ['宽松', '全区均衡', '偏紧', '高负荷'][level - 1])
  }
  const tied = grid('A', 10)
  assert.equal(evaluate(tied, snapshot(tied, grid('B', 10))).owners.rank, 1)
})

test('无站空白格不是零压力；缺失车主、未加载站表和无可比基准分别保留语义', () => {
  for (const value of [0, 42]) {
    const empty = grid('A', value, 0)
    const { pressure } = evaluate(empty, snapshot(empty, grid('B', 20)))
    assert.equal(pressure.status, 'zero_station')
    assert.equal(pressure.label, '0 站空白格')
    assert.equal(pressure.districtMeanPressure, 20)
    for (const field of ['value', 'level', 'ratio']) assert.equal(pressure[field], null)
  }
  for (const value of [null, undefined, NaN, Infinity, '0', -1]) {
    const invalid = grid('A', value, 0)
    const result = evaluate(invalid, snapshot(invalid))
    assert.equal(result.owners.districtTotalOwners, null)
    for (const metric of Object.values(result)) {
      assert.equal(metric.status, 'missing')
      assert.equal(metric.level, null)
      assert.equal(metric.value, null)
    }
  }
  const zero = grid('Z', 0)
  const data = snapshot(zero)
  const { owners, pressure } = evaluate(zero, data)
  assert.equal(owners.sharePct, null)
  assert.equal(owners.districtTotalOwners, 0)
  assert.equal(pressure.value, 0)
  assert.equal(pressure.ratio, null)
  assert.equal(pressure.level, null)
  assert.equal(evaluate(grid('A', 4, null), data).pressure.status, 'missing')
  assert.equal(evaluate(grid('A', 4, 0), { ...data, stationsLoaded: false }).pressure.status, 'missing')
  assert.equal(evaluate(zero, { ...data, poisLoaded: false }).owners.value, null)
  assert.equal(evaluate(null, null).pressure.districtMeanPressure, null)
})

const file = new URL('../../frontend/src/features/map/components/DemandGridDrawer.vue', import.meta.url)
const options = { filename: 'DemandGridDrawer.vue', id: 'data-v-demand-symbols' }
const { descriptor } = parse(readFileSync(file, 'utf8'), options)

test('图例单行、亮暗配色与浮层固定定位均保留组件作用域', () => {
  const { code, errors } = compileStyle({ ...options, source: descriptor.styles[0].content, scoped: true })
  assert.deepEqual(errors, [])
  assert.match(code, /\.scale-legend\[data-v-demand-symbols\]\s*\{[^}]*white-space: nowrap/)
  assert.match(code, /\[data-theme="dark"\] .metric-tip\[data-v-demand-symbols\]/)
  assert.match(code, /\.metric-tip\[data-v-demand-symbols\]\s*\{[^}]*position: fixed/)
})

// 用 Vue 自定义渲染器运行真实 SFC 和 Teleport，不为单个组件引入浏览器模拟依赖。
async function mountDrawer(t, current, data) {
  const { content } = compileScript(descriptor, { ...options, inlineTemplate: true, sourceMap: false })
  const code = content.replace(/from ['"]([^'"]+)['"]/g, (_, id) => {
    const url = id.startsWith('.') ? new URL(id, file).href : import.meta.resolve(id)
    return `from '${url}'`
  })
  const { default: Drawer } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const listeners = new Map()
  const events = {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
  }
  const globals = {
    document: { ...events, documentElement: { clientWidth: 500, clientHeight: 300 }, querySelector: () => null },
    window: events,
    ResizeObserver: class { observe() {} disconnect() {} },
  }
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key)
    globalThis[key] = value
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key] })
  }
  const node = tag => markRaw({
    tag, children: [], props: {}, style: {},
    get dataset() { return { tip: this.props['data-tip'] } },
    contains(target) { return this === target || this.children.some(child => child.contains(target)) },
    closest() { return { getBoundingClientRect: () => ({ top: 20, bottom: 290, left: 180 }) } },
    getBoundingClientRect() { return { top: 220, bottom: 280, left: 360, width: 300, height: 140 } },
    matches() { return false },
  })
  const root = node('root')
  const body = node('body')
  const renderer = createRenderer({
    createElement: node, createText: node, createComment: node,
    querySelector: selector => selector === 'body' ? body : null,
    patchProp(el, key, prev, value) { el.props[key] = value },
    insert(el, parent, anchor) {
      el.parent = parent
      const index = parent.children.indexOf(anchor)
      parent.children.splice(index < 0 ? parent.children.length : index, 0, el)
    },
    remove(el) { el.parent.children = el.parent.children.filter(child => child !== el) },
    setText(el, value) { el.text = value },
    setElementText(el, value) { el.text = value },
    parentNode: el => el.parent,
    nextSibling: el => el.parent.children[el.parent.children.indexOf(el) + 1],
    setScopeId() {},
  })
  const app = renderer.createApp(() => h(Drawer, {
    selectedGrid: current.value, gridDetail: current.value, demandSnapshot: data,
  }))
  app.mount(root)
  const flatten = el => [el, ...el.children.flatMap(flatten)]
  const trigger = key => flatten(root).find(el => el.props['data-tip'] === key)
  const tip = () => flatten(body).find(el => el.props.role === 'tooltip')
  const fire = async (key, type) => {
    const el = trigger(key)
    el.props[`on${type}`]({ currentTarget: el, type: type.toLowerCase() })
    await nextTick()
  }
  return { app, root, listeners, trigger, tip, fire, flatten }
}

test('单格需求拆解默认折叠，按功能展示时段车辆数与占比，缺失不冒充零', async t => {
  const current = ref({
    ...grid('A', 120), estimatedChargingVehicles: 10,
    demandDecomposition: ['residential', 'work', 'commercial', 'leisure', 'public_service'].map((id, i) => ({
      id, vehicles: i, sharePercent: i * 10,
    })).reverse(),
  })
  const { app, root, flatten } = await mountDrawer(t, current, snapshot(current.value))
  const summary = () => flatten(root).find(el => el.props.class?.includes('demand-summary'))
  const cells = () => flatten(root).filter(el => el.tag === 'td').map(el => el.text)
  const toggle = async () => {
    summary().props.onClick()
    await nextTick()
  }
  assert.equal(summary().props['aria-expanded'], false)
  assert.ok(flatten(summary()).some(el => el.text === '10.00 辆/时段'))
  assert.deepEqual(cells(), [])
  await toggle()
  assert.equal(summary().props['aria-expanded'], true)
  assert.deepEqual(cells(), ['0.00 辆', '0.0%', '1.00 辆', '10.0%', '2.00 辆', '20.0%', '3.00 辆', '30.0%', '4.00 辆', '40.0%'])
  await toggle()
  assert.deepEqual(cells(), [])
  await toggle()
  current.value = { ...grid('B', 0), estimatedChargingVehicles: null, demandDecomposition: null }
  await nextTick()
  assert.equal(summary().props['aria-expanded'], false)
  assert.ok(flatten(summary()).some(el => el.text === '—'))
  await toggle()
  assert.deepEqual(cells(), Array(10).fill('—'))
  app.unmount()
})

test('浮层挂到 body，翻转限位，悬停、聚焦、固定、Esc、外点、切格和卸载均生效', async t => {
  const current = ref(grid('A', 120))
  const empty = grid('B', 80, 0)
  const { app, listeners, trigger, tip, fire, flatten } = await mountDrawer(t, current, snapshot(current.value, empty))
  assert.equal(tip(), undefined)
  assert.equal(flatten(trigger('owners')).filter(n => n.props.class?.includes('is-on')).length, 3)
  await fire('legend', 'Mouseenter')
  assert.equal(tip().parent.tag, 'body')
  assert.equal(tip().style.left, '192px')
  assert.equal(tip().style.top, '72px')
  await fire('owners', 'Focus')
  assert.ok(flatten(tip()).some(n => n.text === '120.0 辆'))
  await fire('owners', 'Click')
  await fire('pressure', 'Mouseenter')
  assert.equal(trigger('owners').props['aria-pressed'], true)
  listeners.get('keydown')({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
  await nextTick()
  assert.equal(tip(), undefined)
  assert.equal(listeners.size, 0)
  await fire('pressure', 'Click')
  listeners.get('click')({ target: {} })
  await nextTick()
  assert.equal(tip(), undefined)
  await fire('owners', 'Click')
  current.value = empty
  await nextTick()
  assert.equal(tip(), undefined)
  assert.ok(flatten(trigger('pressure')).some(n => n.text === '无站空白'))
  await fire('pressure', 'Click')
  assert.ok(flatten(tip()).some(n => n.text === '0 站空白格'))
  app.unmount()
  assert.equal(tip(), undefined)
  assert.equal(listeners.size, 0)
})
