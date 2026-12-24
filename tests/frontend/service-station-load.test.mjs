import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, effectScope, h, markRaw, nextTick, ref } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { computeStationServiceLoads } from '../../frontend/src/features/service/models/serviceStationLoad.js'
import { buildService24hAnalytics, buildServiceLiveStatusSnapshot } from '../../frontend/src/features/service/models/serviceLiveStatus.js'
import { buildMonitoringAlerts } from '../../frontend/src/features/service/models/serviceMonitoringSummary.js'
import { useServiceStationLoads } from '../../frontend/src/features/service/composables/useServiceStationLoads.js'

const small = {
  id: 'A', name: '小站', publicAccess: true, openingHours: '24h', dcGuns: 4, acGuns: 0,
  effectiveGuns: 4, simultaneousFactor: 1, installedPowerKw: 400, siteCapacityLimitKw: 400,
}
const large = { ...small, id: 'B', name: '大站', dcGuns: 20, effectiveGuns: 20 }
const closed = { ...small, id: 'C', openingHours: '18:00-22:00' }
const missing = { ...small, id: 'D', effectiveGuns: null }
const options = {
  stations: [small, large, closed, missing], utilizationFactor: 35 / 60,
  demandSnapshot: {
    dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
    detailsByGridId: new Map([
      ['H1', { estimatedChargingVehicles: 60, dcDemandVehicles: 60, acDemandVehicles: 0 }],
      ['H2', { estimatedChargingVehicles: 12, dcDemandVehicles: 12, acDemandVehicles: 0 }],
    ]),
  },
  stationMinutesByGrid: { H1: { A: 2, B: 3, C: 2, D: 0 }, H2: { A: 10.01, B: null, C: -1 } },
}

test('同档 0–3 分等权分配不重算（4/20 枪各分 30 辆，负荷 125%/25%），跨档按 E2SFCA 距离衰减并输出 Sat/Gap', () => {
  const stationLoads = computeStationServiceLoads(options)
  assert.equal(stationLoads.source, 'network')
  assert.equal(stationLoads.unassignedVehicles, 12)
  assert.equal(stationLoads.twoStepAccess.summary.conserved, true)
  const [a, b, c, d] = stationLoads.byId.values()
  assert.deepEqual([a.allocatedVehicles, b.allocatedVehicles], [30, 30])
  assert.deepEqual([a.capacityVehicles, b.capacityVehicles], [24, 120])
  assert.deepEqual([a.loadPct, b.loadPct], [125, 25])
  assert.deepEqual([c.capacityVehicles, d.capacityVehicles], [0, null])
  for (const selectedStation of options.stations) {
    const snapshot = buildServiceLiveStatusSnapshot({ ...options, stationLoads, selectedStation })
    const curve = buildService24hAnalytics({ ...options, stationLoads, selectedStation, scope: 'station' })
    assert.equal(snapshot.currentLoadPct, stationLoads.byId.get(selectedStation.id).loadPct)
    assert.equal(curve.hours[9].loadPct, snapshot.currentLoadPct)
    if (selectedStation === small) assert.ok(curve.yMax >= 125)
  }
  const alert = buildMonitoringAlerts({ ...options, stationLoads }).items[0]
  assert.equal(alert.station.id, 'A')
  assert.match(alert.statusText, /125%/)

  // 跨档验证（E-4）：A 距 10 分（G=0.35）vs B 距 3 分（G=1.00），总权重 1.35，近站 B 分担更多且总量守恒 = 60
  const decayed = computeStationServiceLoads({
    ...options,
    stationMinutesByGrid: { H1: { A: 10, B: 3, C: 2, D: 0 }, H2: { A: 10.01 } },
  })
  const dA = decayed.byId.get('A')
  const dB = decayed.byId.get('B')
  assert.ok(Math.abs(dA.allocatedVehicles - (60 * 0.35) / 1.35) < 1e-6)
  assert.ok(Math.abs(dB.allocatedVehicles - (60 * 1.0) / 1.35) < 1e-6)
  assert.ok(Math.abs(dA.allocatedVehicles + dB.allocatedVehicles - 60) < 1e-6)
  assert.equal(decayed.twoStepAccess.gridById.get('H2').isBlind, true)
  assert.equal(decayed.twoStepAccess.summary.conserved, true)

  // 双通道验证：纯快充站仅承接 DC 需求，不虚抵慢充缺口
  const dualMix = computeStationServiceLoads({
    ...options,
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 60, dcDemandVehicles: 40, acDemandVehicles: 20 }],
      ]),
    },
    stationMinutesByGrid: { H1: { A: 2, B: 2 } },
  })
  assert.equal(dualMix.byId.get('A').dcAllocatedVehicles, 20)
  assert.equal(dualMix.byId.get('A').acAllocatedVehicles, null)
  assert.equal(dualMix.twoStepAccess.gridById.get('H1').gapAc, 20)
})

test('无矩阵回落全区真实均值，未知与闭站不分配；真零、缺失需求与过期情景严格区分', () => {
  const fallback = buildServiceLiveStatusSnapshot({
    selectedStation: small, stations: [small, large], hourlyCapacityVehicles: Array(24).fill(200),
  })
  assert.equal(fallback.loadSourceLabel, '全区均值估算（待加载路网矩阵）')
  const district = buildServiceLiveStatusSnapshot({ hourlyCapacityVehicles: Array(24).fill(200) })
  assert.equal(fallback.currentLoadPct, district.currentLoadPct)
  assert.equal(fallback.capacity.allocatedVehicles, null)
  for (const selectedStation of [closed, missing]) {
    const row = buildServiceLiveStatusSnapshot({ selectedStation, hourlyCapacityVehicles: Array(24).fill(200) })
    assert.equal(row.currentLoadPct, null)
  }
  const demandSnapshot = { detailsByGridId: new Map([['H1', { estimatedChargingVehicles: null }]]) }
  const loads = computeStationServiceLoads({ ...options, demandSnapshot, stationMinutesByGrid: { H1: { A: 0 } } })
  assert.equal(loads.byId.get('A').loadPct, null)
  assert.equal(loads.byId.get('B').loadPct, 0)
  const stale = computeStationServiceLoads({ ...options, dayType: 'weekend' })
  assert.equal(stale.source, 'district')
  assert.equal(stale.byId.get('A').allocatedVehicles, null)
})

test('基准分析网格与分区路网同情景；切区取消旧请求，迟到响应及切页不复用旧矩阵', async t => {
  const requests = []
  const original = globalThis.fetch
  globalThis.fetch = (url, { signal }) => new Promise(resolve => {
    requests.push({ url, signal, send: data => resolve({ ok: true, json: async () => ({ stationMinutesByGrid: data }) }) })
  })
  const scope = effectScope()
  t.after(() => { scope.stop(); globalThis.fetch = original })
  const activeTab = ref('monitoring')
  const activeRegionId = ref('weidu')
  const loads = scope.run(() => useServiceStationLoads({
    authState: ref('authenticated'), activeTab, activeRegionId, regionEpoch: ref(0),
    dayType: ref('weekday'), timePeriod: ref('morning'), networkStations: ref([small, large]),
    operationalImpact: ref(null), reliability: { longReliabilityFactors: ref({ factorsById: { A: 0.5 } }) },
    gridPanelContext: ref({ siteAnalysis: { demandSnapshot: options.demandSnapshot } }),
  }))
  activeRegionId.value = 'other'
  await nextTick()
  assert.equal(requests[0].signal.aborted, true)
  assert.match(requests[1].url, /region=other&scenario=weekday_morning/)
  requests[1].send(options.stationMinutesByGrid)
  await new Promise(resolve => setImmediate(resolve))
  requests[0].send({ H1: { B: 1 } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loads.value.byId.get('A').allocatedVehicles, 30)
  assert.equal(loads.value.byId.get('A').capacityBreakdown.reliabilityFactor, 0.5)
  activeTab.value = 'demand'
  await nextTick()
  assert.equal(loads.value.source, 'district')
})

// 编译并挂载真实抽屉；仅替换外部接口、图片和默认收起的孪生子组件。
async function mountDrawer(t, current, data = options) {
  const file = new URL('../../frontend/src/features/service/components/ServiceStationDrawer.vue', import.meta.url)
  const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file.pathname })
  const { content } = compileScript(descriptor, { id: 'station-load', inlineTemplate: true, sourceMap: false })
  const code = content.replace(/from ['"]([^'"]+)['"]/g, (_, path) => {
    if (/\.(vue|jpg)$/.test(path)) return "from 'data:text/javascript,export default null'"
    if (path.endsWith('/publicReflowApi.js')) {
      return "from 'data:text/javascript,export const fetchStationCrowdSummary=async()=>null,fetchStationEntranceMeta=null,updateStationEntranceMeta=null'"
    }
    return `from '${path.startsWith('.') ? new URL(path, file).href : import.meta.resolve(path)}'`
  })
  const { default: Drawer } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const node = tag => markRaw({ tag, props: {}, children: [], close() {} })
  const root = node('root')
  const body = node('body')
  const renderer = createRenderer({
    createElement: node, createComment: node, createText: text => ({ ...node('#text'), text }),
    querySelector: () => body, setScopeId() {},
    patchProp(el, key, prev, value) { el.props[key] = value },
    insert(el, parent, anchor) {
      el.parent = parent
      const i = parent.children.indexOf(anchor)
      parent.children.splice(i < 0 ? parent.children.length : i, 0, el)
    },
    remove(el) { el.parent.children = el.parent.children.filter(child => child !== el) },
    setText(el, value) { el.text = value }, setElementText(el, value) { el.text = value },
    parentNode: el => el.parent, nextSibling: el => el.parent.children[el.parent.children.indexOf(el) + 1],
  })
  const stationLoads = computeStationServiceLoads(data)
  const app = renderer.createApp(() => h(Drawer, { station: current.value, stations: data.stations, stationLoads }))
  app.mount(root)
  t.after(() => app.unmount())
  const flatten = el => [el, ...el.children.flatMap(flatten)]
  return className => flatten(root).find(n => n.props.class?.split(' ').includes(className))
}

const text = el => [el.text, ...el.children.map(text)].join('')

test('抽屉标注全区降级来源和估算枪数，已知闭站显示零能力而非零负荷', async t => {
  const estimated = { ...small, effectiveGuns: null, gunCount: 4, availabilityRate: 0.75 }
  const current = ref(estimated)
  const find = await mountDrawer(t, current, { stations: [estimated, closed], utilizationFactor: 35 / 60 })
  assert.match(text(find('capacity-summary')), /估算 · 可承接 18 辆/)
  assert.match(text(find('queue-hero')), /全区均值估算（待加载路网矩阵）/)
  current.value = closed
  await nextTick()
  assert.match(text(find('capacity-summary')), /可承接 0 辆/)
  assert.match(text(find('queue-load-text')), /负荷 —/)
  assert.equal(find('load-track'), undefined)
})

test('有效服务能力明细默认单行，展开/折叠、超载数值与进度条、切站复位和缺失降级', async t => {
  const current = ref(small)
  const find = await mountDrawer(t, current)
  const summary = () => find('capacity-summary')
  const toggle = async () => { summary().props.onClick(); await nextTick() }
  assert.equal(summary().props['aria-expanded'], false)
  assert.equal(find('capacity-details'), undefined)
  assert.match(text(summary()), /可承接 24 辆\/时段/)
  assert.match(text(find('queue-load-text')), /125.0%/)
  assert.equal(find('load-fill').props.style.width, '100%')
  await toggle()
  assert.equal(summary().props['aria-expanded'], true)
  assert.match(text(find('capacity-details')), /有效枪数4 把.*配变封顶后保留100%.*可靠度折减后保留100%.*分配需求30 辆/)
  await toggle()
  assert.equal(find('capacity-details'), undefined)
  await toggle()
  current.value = missing
  await nextTick()
  assert.equal(summary().props['aria-expanded'], false)
  assert.match(text(summary()), /可承接 —/)
  assert.match(text(find('queue-load-text')), /负荷 —/)
  await toggle()
  assert.match(text(find('capacity-details')), /缺失字段有效枪数、总枪数/)
})
