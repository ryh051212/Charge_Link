import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, effectScope, h, markRaw, nextTick, ref } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import {
  computeStationServiceLoads,
  modulateStationHourlyLoadPct,
  stationLoadAtHour,
} from '../../frontend/src/features/service/models/serviceStationLoad.js'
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

test('同档 0–3 分按容量加权分流（旧三档对照：4/20 枪分别承接 10/50 辆，同负荷 41.7%），跨档按容量×距离衰减并保持守恒', () => {
  const stationLoads = computeStationServiceLoads({ ...options, decayMode: 'step' })
  assert.equal(stationLoads.source, 'network')
  assert.equal(stationLoads.unassignedVehicles, 12)
  assert.equal(stationLoads.twoStepAccess.summary.conserved, true)
  const [a, b, c, d] = stationLoads.byId.values()
  assert.ok(Math.abs(a.allocatedVehicles - 10) < 1e-6)
  assert.ok(Math.abs(b.allocatedVehicles - 50) < 1e-6)
  assert.deepEqual([a.capacityVehicles, b.capacityVehicles], [24, 120])
  assert.ok(Math.abs(a.loadPct - (10 / 24) * 100) < 1e-6)
  assert.ok(Math.abs(b.loadPct - (50 / 120) * 100) < 1e-6)
  assert.deepEqual([c.capacityVehicles, d.capacityVehicles], [0, null])
  for (const selectedStation of options.stations) {
    const snapshot = buildServiceLiveStatusSnapshot({ ...options, stationLoads, selectedStation })
    const curve = buildService24hAnalytics({ ...options, stationLoads, selectedStation, scope: 'station' })
    assert.equal(snapshot.currentLoadPct, stationLoads.byId.get(selectedStation.id).loadPct)
    assert.equal(curve.hours[9].loadPct, snapshot.currentLoadPct)
  }

  // 真实超载样例（H1=180 超过两站合计容量 144 → 125%）：验证预警榜单与曲线 yMax 上限
  const overloadedOptions = {
    ...options,
    decayMode: 'step',
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 180, dcDemandVehicles: 180, acDemandVehicles: 0 }],
        ['H2', { estimatedChargingVehicles: 12, dcDemandVehicles: 12, acDemandVehicles: 0 }],
      ]),
    },
  }
  const overloadedLoads = computeStationServiceLoads(overloadedOptions)
  assert.ok(Math.abs(overloadedLoads.byId.get('A').allocatedVehicles - 30) < 1e-6)
  assert.ok(Math.abs(overloadedLoads.byId.get('A').loadPct - 125) < 1e-6)
  const curveOver = buildService24hAnalytics({ ...overloadedOptions, stationLoads: overloadedLoads, selectedStation: small, scope: 'station' })
  assert.ok(curveOver.yMax >= 125)
  const alert = buildMonitoringAlerts({ ...overloadedOptions, stationLoads: overloadedLoads }).items[0]
  assert.equal(alert.station.id, 'A')
  assert.match(alert.statusText, /125%/)

  // 审计双站反例：100 辆快充到两站均 2 分，大站 100 辆 vs 小站 10 辆 → 负荷均 90.9%（不放大小站到 500%），网格已服务 100 辆
  const bigStation = { ...small, id: 'BIG', name: '百辆大站', dcGuns: 100, effectiveGuns: 100, installedPowerKw: 10000, siteCapacityLimitKw: 10000 }
  const tinyStation = { ...small, id: 'TINY', name: '十辆小站', dcGuns: 10, effectiveGuns: 10, installedPowerKw: 1000, siteCapacityLimitKw: 1000 }
  const auditPair = computeStationServiceLoads({
    stations: [bigStation, tinyStation],
    utilizationFactor: 35 / 360, // 使每枪单时段容量 = 1 辆，BIG=100, TINY=10
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([['H1', { estimatedChargingVehicles: 100, dcDemandVehicles: 100, acDemandVehicles: 0 }]]),
    },
    stationMinutesByGrid: { H1: { BIG: 2, TINY: 2 } },
  })
  const bigLoad = auditPair.byId.get('BIG')
  const tinyLoad = auditPair.byId.get('TINY')
  assert.ok(Math.abs(bigLoad.loadPct - (100 / 110) * 100) < 1e-4)
  assert.ok(Math.abs(tinyLoad.loadPct - (100 / 110) * 100) < 1e-4)
  assert.ok(tinyLoad.loadPct < 100, '小站不应被放大为 500% 极端过载')
  assert.ok(Math.abs(auditPair.twoStepAccess.gridById.get('H1').servedVehicles - 100) < 1e-6)

  // 跨档验证（E-4）：A 距 10 分（G=0.35, S=24）vs B 距 3 分（G=1.00, S=120），按 S×G 分流且总量守恒 = 60
  const decayed = computeStationServiceLoads({
    ...options,
    decayMode: 'step',
    stationMinutesByGrid: { H1: { A: 10, B: 3, C: 2, D: 0 }, H2: { A: 10.01 } },
  })
  const dA = decayed.byId.get('A')
  const dB = decayed.byId.get('B')
  const totalAttr = 24 * 0.35 + 120 * 1.0
  assert.ok(Math.abs(dA.allocatedVehicles - (60 * 24 * 0.35) / totalAttr) < 1e-6)
  assert.ok(Math.abs(dB.allocatedVehicles - (60 * 120 * 1.0) / totalAttr) < 1e-6)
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
  assert.ok(Math.abs(dualMix.byId.get('A').dcAllocatedVehicles - (40 * 24) / 144) < 1e-6)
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
  // 高斯衰减下近站 A（2 min，G≈0.950）比远站 B（3 min，G≈0.888）承接略多：60*(0.950*12)/(0.950*12+0.888*120)
  const wA = (Math.exp(-0.5 * 0.2 * 0.2) - Math.exp(-0.5)) / (1 - Math.exp(-0.5))
  const wB = (Math.exp(-0.5 * 0.3 * 0.3) - Math.exp(-0.5)) / (1 - Math.exp(-0.5))
  const expectedA = (60 * wA * 12) / (wA * 12 + wB * 120)
  assert.ok(Math.abs(loads.value.byId.get('A').allocatedVehicles - expectedA) < 1e-6)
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
      return "from 'data:text/javascript,export const fetchStationEntranceMeta=null,updateStationEntranceMeta=null'"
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
    insertStaticContent(content, parent, anchor) {
      const el = { ...node('#static'), text: content }
      el.parent = parent
      const i = parent.children.indexOf(anchor)
      parent.children.splice(i < 0 ? parent.children.length : i, 0, el)
      return [el, el]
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
  assert.match(text(find('capacity-summary')), /估算 · 稳妥 18 辆/)
  assert.match(text(find('queue-hero')), /全区均值估算（待加载路网矩阵）/)
  current.value = closed
  await nextTick()
  assert.match(text(find('capacity-summary')), /稳妥 0 辆/)
  assert.match(text(find('queue-load-text')), /负荷 —/)
  assert.equal(find('load-track'), undefined)
})

test('有效服务能力明细默认单行，展开/折叠、超载数值与进度条、切站复位和缺失降级', async t => {
  const overloadData = {
    ...options,
    decayMode: 'step',
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 180, dcDemandVehicles: 180, acDemandVehicles: 0 }],
        ['H2', { estimatedChargingVehicles: 12, dcDemandVehicles: 12, acDemandVehicles: 0 }],
      ]),
    },
  }
  const current = ref(small)
  const find = await mountDrawer(t, current, overloadData)
  const summary = () => find('capacity-summary')
  const toggle = async () => { summary().props.onClick(); await nextTick() }
  assert.equal(summary().props['aria-expanded'], false)
  assert.equal(find('capacity-details'), undefined)
  assert.match(text(summary()), /稳妥 24 辆\/时段/)
  assert.match(text(find('queue-load-text')), /125.0%/)
  assert.equal(find('load-fill').props.style.width, '100%')
  await toggle()
  assert.equal(summary().props['aria-expanded'], true)
  assert.match(text(find('capacity-details')), /分摊需求30 辆.*有效枪数4 把.*配变封顶后保留100%.*可靠度折减后保留100%/)
  await toggle()
  assert.equal(find('capacity-details'), undefined)
  await toggle()
  current.value = missing
  await nextTick()
  assert.equal(summary().props['aria-expanded'], false)
  assert.match(text(summary()), /稳妥 —/)
  assert.match(text(find('queue-load-text')), /负荷 —/)
  await toggle()
  assert.match(text(find('capacity-details')), /缺失字段有效枪数、总枪数/)
})

test('全时段综合基线（无逐小时容量数组）下 stationLoadAtHour 正常读取聚合负荷且严守 null ≠ 0', () => {
  const allPeriodLoads = {
    isAllPeriodLocked: true,
    timePeriod: 'all',
    source: 'network',
    sourceLabel: '全时段 8 情景综合 · 路径 B 真源',
    hourlyCapacityVehicles: null,
    byId: new Map([
      ['S_POS', { stationId: 'S_POS', capacityVehicles: 12.5, loadPct: 68.4 }],
      ['S_ZERO', { stationId: 'S_ZERO', capacityVehicles: 10, loadPct: 0 }],
      ['S_NULL_LOAD', { stationId: 'S_NULL_LOAD', capacityVehicles: 8, loadPct: null }],
      ['S_CLOSED', { stationId: 'S_CLOSED', capacityVehicles: 0, loadPct: 0 }],
    ]),
  }
  assert.deepEqual(
    stationLoadAtHour(allPeriodLoads, 'S_POS', 9, 45),
    { loadPct: 68.4, sourceLabel: '全时段 8 情景综合 · 路径 B 真源' },
  )
  assert.deepEqual(
    stationLoadAtHour(allPeriodLoads, 'S_ZERO', 9, 45),
    { loadPct: 0, sourceLabel: '全时段 8 情景综合 · 路径 B 真源' },
  )
  assert.deepEqual(
    stationLoadAtHour(allPeriodLoads, 'S_NULL_LOAD', 9, 45),
    { loadPct: null, sourceLabel: '全时段 8 情景综合 · 路径 B 真源' },
  )
  assert.deepEqual(
    stationLoadAtHour(allPeriodLoads, 'S_CLOSED', 9, 45),
    { loadPct: null, sourceLabel: '' },
  )
  assert.deepEqual(
    stationLoadAtHour(allPeriodLoads, 'UNKNOWN', 9, 45),
    { loadPct: null, sourceLabel: '' },
  )
})

test('单站详情抽屉以真实负荷驱动分段圆环：排队态绝不显示空闲枪，免排队态保留空闲枪且无模拟明细', async t => {
  const drawerSource = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceStationDrawer.vue', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(drawerSource, /StationGunTwinPanel|单站高峰容量推演|模拟推演中/)

  // 1) 满载排队态（≥85%）：14 枪慢充全满载、0 空闲，且支持超 12 枪按需展开
  const crowdedStation = {
    ...small,
    id: 'AC_CROWDED',
    dcGuns: 0,
    acGuns: 14,
    acGunRatedKw: 7,
    effectiveGuns: 14,
  }
  const crowdedData = {
    stations: [crowdedStation],
    dayType: 'weekday',
    timePeriod: 'morning',
    utilizationFactor: 0.65,
    decayMode: 'step',
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 20, dcDemandVehicles: 0, acDemandVehicles: 20 }],
      ]),
    },
    stationMinutesByGrid: { H1: { AC_CROWDED: 5 } },
  }
  const current = ref(crowdedStation)
  const find = await mountDrawer(t, current, crowdedData)
  const crowdedText = text(find('gun-status-section'))
  assert.match(crowdedText, /充电站枪位情况/)
  assert.match(crowdedText, /7 kW · 约 2\.9 小时/)
  // 运行占用率处于繁忙区间（未触及物理满载）：诚实呈现在充 10 · 繁忙 4 / 14，绝不误标全站满载或绿色空闲
  assert.match(crowdedText, /在充 10 · 繁忙 4 \/ 14/)
  assert.match(crowdedText, /展开全部 14 枪/)
  assert.match(drawerSource, /full:\s*'#dc2626'/)
  assert.doesNotMatch(crowdedText, /单车|剩 \d+ 分|SOC|占位|失联/)
  assert.doesNotMatch(text(find('gun-ring-grid')), /空闲/)

  // 2) 排队临界态（65%–85%）：仅呈现在充与繁忙，绝不出现绿色空闲枪
  const busyStation = {
    ...small,
    id: 'AC_BUSY',
    dcGuns: 0,
    acGuns: 4,
    acGunRatedKw: 7,
    effectiveGuns: 4,
  }
  const busyData = {
    ...crowdedData,
    stations: [busyStation],
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 4, dcDemandVehicles: 0, acDemandVehicles: 4 }],
      ]),
    },
    stationMinutesByGrid: { H1: { AC_BUSY: 5 } },
  }
  // 2) 运行占用处于顺畅区间（需求 4 辆 → 物理占用约 48% < 65%）：诚实显示在充 2 + 空闲 2
  const findBusyLight = await mountDrawer(t, ref(busyStation), busyData)
  const busyLightText = text(findBusyLight('gun-ring-grid'))
  assert.match(busyLightText, /在充/)
  assert.match(busyLightText, /空闲/)

  // 2b) 运行占用处于临界繁忙区间（需求 6 辆 → 物理占用 65%–85%）：仅呈现在充与繁忙，绝不出现绿色空闲枪
  const findBusy = await mountDrawer(t, ref(busyStation), {
    ...busyData,
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 6, dcDemandVehicles: 0, acDemandVehicles: 6 }],
      ]),
    },
  })
  const busyGridText = text(findBusy('gun-ring-grid'))
  assert.match(busyGridText, /在充/)
  assert.match(busyGridText, /繁忙/)
  assert.doesNotMatch(busyGridText, /空闲/)

  // 3) 顺畅免排队态（<65%）：呈现真实比例的在充与空闲圆环
  const smoothData = {
    ...busyData,
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'morning', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 1.5, dcDemandVehicles: 0, acDemandVehicles: 1.5 }],
      ]),
    },
  }
  const findSmooth = await mountDrawer(t, ref(busyStation), smoothData)
  assert.match(text(findSmooth('gun-ring-grid')), /空闲/)
})

test('24h 单站曲线统一口径：小时内守恒调制不齐平、全四时段读取真实路网且封顶标 ≥ 45分', () => {
  // 1) 手算守恒验证：下午 12..17 权重 [100,120,140,160,130,70]，均值 120，时段负荷 140%
  const hourlyCap = Array(24).fill(10)
  const hourlyDemand = Array(24).fill(100)
  const afternoonWeights = [100, 120, 140, 160, 130, 70]
  afternoonWeights.forEach((w, idx) => { hourlyDemand[12 + idx] = w })
  const modulated = afternoonWeights.map((_, idx) => modulateStationHourlyLoadPct(140, hourlyCap, 12 + idx, hourlyDemand))
  assert.equal(modulated[0], 116.7)
  assert.equal(modulated[3], 186.7)
  assert.equal(modulated[5], 81.7)
  const avg = modulated.reduce((s, v) => s + v, 0) / modulated.length
  assert.ok(Math.abs(avg - 140) < 0.15, `小时内调制均值应守恒于 140%，实际 ${avg}`)
  assert.equal(modulateStationHourlyLoadPct(0, hourlyCap, 12, hourlyDemand), 0)
  assert.equal(modulateStationHourlyLoadPct(null, hourlyCap, 12, hourlyDemand), null)

  // 2) 全四时段真实路网负荷：当前选上午（41.7% 免排队），但夜间真实路网为 140% 超载，24h 曲线不得吞掉夜间排队
  const morningLoads = computeStationServiceLoads({ ...options, decayMode: 'step' })
  const nightLoads = computeStationServiceLoads({
    ...options,
    timePeriod: 'night',
    decayMode: 'step',
    demandSnapshot: {
      dayType: 'weekday', timePeriod: 'night', poisLoaded: true,
      detailsByGridId: new Map([
        ['H1', { estimatedChargingVehicles: 220, dcDemandVehicles: 220, acDemandVehicles: 0 }],
      ]),
    },
  })
  const mergedLoads = {
    ...morningLoads,
    periodLoadsByPeriod: { morning: morningLoads, night: nightLoads },
    hourlyDemandVehicles: hourlyDemand,
  }
  // 夜间权重：18..23 差异化分布，确保夜间 6 小时不齐平
  ;[120, 150, 180, 140, 80, 50].forEach((w, idx) => { hourlyDemand[18 + idx] = w })

  const curve = buildService24hAnalytics({
    ...options,
    stationLoads: mergedLoads,
    selectedStation: small,
    scope: 'station',
  })
  const snap20 = buildServiceLiveStatusSnapshot({
    ...options,
    activeHour: 20,
    stationLoads: mergedLoads,
    selectedStation: small,
  })
  assert.equal(curve.hours[20].loadPct, snap20.currentLoadPct, '单站抽屉与 24h 曲线同小时负荷必须 100% 一致')
  assert.equal(curve.hours[20].queueMinutes, snap20.queue.estimatedMinutes, '单站抽屉与 24h 曲线同小时排队必须 100% 一致')
  assert.ok(curve.hours[20].loadPct > curve.hours[23].loadPct, '同 6 小时时段内负荷应随小时曲线起伏而非齐平')
  assert.ok(curve.hours[20].queueMinutes > 0, '非当前时段的夜间高负荷不得因回退全区均值而归零')

  // 3) 封顶诚实标注：ServiceHourlyCurveCard.vue 必须区分 queueIsCapped 输出「排队 ≥ 」
  const curveCardSource = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceHourlyCurveCard.vue', import.meta.url),
    'utf8',
  )
  assert.match(curveCardSource, /queueIsCapped[\s\S]{0,80}排队 ≥/)
})

test('回归 · 实时卡下一小时在充车数与当前同口径，抽屉 90% 提醒线位置与纯慢充物理条一致', () => {
  const st = {
    id: 'S-CONSISTENT', name: '一致站', publicAccess: true, statusKey: 'available',
    openingHours: '00:00-24:00', dailyOpenHours: 24, dcGuns: 10, acGuns: 0, gunCount: 10,
    effectiveGuns: 10, availabilityRate: 1, simultaneousFactor: 1, installedPowerKw: 600,
    siteCapacityLimitKw: 600, dcGunRatedKw: 60,
  }
  const loads = {
    dayType: 'weekday', timePeriod: 'morning', source: 'network', sourceLabel: '10 分钟路网分配',
    byId: new Map([
      ['S-CONSISTENT', {
        stationId: 'S-CONSISTENT', capacityVehicles: 10, maxCapacityVehicles: 10 / 0.65,
        loadPct: 90, hourlyCapacityVehicles: Array(24).fill(10 / 6),
      }],
    ]),
    hourlyDemandVehicles: Array(24).fill(10),
  }
  const snap = buildServiceLiveStatusSnapshot({
    selectedStation: st, stations: [st], stationLoads: loads, activeHour: 9, timePeriod: 'morning',
  })
  assert.equal(snap.chargingSummary.currentChargingVehicles, snap.chargingSummary.nextChargingVehicles)

  const drawerSource = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceStationDrawer.vue', import.meta.url),
    'utf8',
  )
  assert.match(drawerSource, /toPhysChannelLoad/)
  assert.match(drawerSource, /physOccupancyNote/)
  assert.match(drawerSource, /\.load-warn-mark\s*\{[\s\S]{0,40}left:\s*90%;/)
  assert.match(drawerSource, /!heroQueueView\.isPhysBar/)

  const curveCardSource = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceHourlyCurveCard.vue', import.meta.url),
    'utf8',
  )
  assert.match(curveCardSource, /POLICY_THRESHOLDS\.manageEnterPlanPct/)
  assert.doesNotMatch(curveCardSource, /警戒 85%|yAtValue\(85\)|loadPct >= 85/)

  const kpiSource = readFileSync(
    new URL('../../frontend/src/features/inbox/components/InboxKpiStrip.vue', import.meta.url),
    'utf8',
  )
  assert.match(kpiSource, /handleOpenPopStation/)
  assert.match(kpiSource, /fraction\(known\(snap\.idle\)/)
})
