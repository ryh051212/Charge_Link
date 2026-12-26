import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createRenderer, h, nextTick, ref } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { summarizeDemandServiceGaps } from '../../frontend/src/features/map/models/gridDemand.js'
import {
  resolve3DLeftIslandState,
  resolve3DStationFocusView,
  STATION_3D_FOCUS_ENTER_ZOOM,
  STATION_3D_FOCUS_EXIT_ZOOM,
} from '../../frontend/src/features/map/models/scene3dWorkspaceState.js'

function readSrc(rel) {
  return readFileSync(new URL(`../../frontend/src/${rel}`, import.meta.url), 'utf8')
}

async function compileAndLoadSfc(relPath, id) {
  const fileUrl = new URL(`../../frontend/src/${relPath}`, import.meta.url)
  const source = readFileSync(fileUrl, 'utf8')
  const { descriptor, errors } = parse(source, { filename: relPath })
  assert.deepEqual(errors, [])
  const { content } = compileScript(descriptor, { id, inlineTemplate: true, sourceMap: false })
  const code = content.replace(/from ['"]([^'"]+)['"]/g, (_, spec) => {
    const resolved = spec.startsWith('.') ? new URL(spec, fileUrl).href : import.meta.resolve(spec)
    return `from '${resolved}'`
  })
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  return { Component: mod.default, source, descriptor }
}

function createVirtualDom() {
  const node = tag => ({ tag, props: {}, children: [], text: '' })
  const root = node('root')
  const body = node('body')
  const renderer = createRenderer({
    createElement: node,
    createText: text => ({ tag: '#text', props: {}, children: [], text }),
    createComment: () => node('#comment'),
    querySelector: sel => (sel === 'body' ? body : null),
    patchProp(el, key, _prev, value) { el.props[key] = value },
    insert(el, parent, anchor) {
      el.parent = parent
      const idx = parent.children.indexOf(anchor)
      parent.children.splice(idx < 0 ? parent.children.length : idx, 0, el)
    },
    remove(el) {
      if (!el.parent) return
      el.parent.children = el.parent.children.filter(c => c !== el)
    },
    setText(el, val) { el.text = val },
    setElementText(el, val) { el.text = val },
    parentNode: el => el.parent,
    nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1] ?? null,
    insertStaticContent(content, parent, anchor) {
      const el = { tag: '#static', props: {}, children: [], text: content }
      el.parent = parent
      const idx = parent.children.indexOf(anchor)
      parent.children.splice(idx < 0 ? parent.children.length : idx, 0, el)
      return [el, el]
    },
    setScopeId() {},
  })
  const flatten = el => [el, ...el.children.flatMap(flatten)]
  const allText = el => flatten(el).map(n => n.text || '').join(' ')
  return { root, body, renderer, flatten, allText }
}

test('summarizeDemandServiceGaps 覆盖 5 类供需分类并严守 null ≠ 0 与 0 站空态', () => {
  // 未就绪态不伪造统计
  const notReady = summarizeDemandServiceGaps({ poisLoaded: false, stationsLoaded: true, detailsByGridId: new Map() })
  assert.equal(notReady.ready, false)
  assert.equal(notReady.counts.underserved, 0)

  const snap = {
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId: new Map([
      ['H01', { gridId: 'H01', estimatedChargingVehicles: 40, stations: [{ id: 's1', effectiveGuns: 4 }] }], // underserved
      ['H02', { gridId: 'H02', estimatedChargingVehicles: 35, stations: [] }], // blind (0 stations)
      ['H03', { gridId: 'H03', estimatedChargingVehicles: 38, stations: [{ id: 's2', effectiveGuns: 20 }] }], // balanced
      ['H04', { gridId: 'H04', estimatedChargingVehicles: 30, stations: [{ id: 's3', effectiveGuns: null, gunCount: null, dcGuns: null, acGuns: null }] }], // missing_guns
      ['H05', { gridId: 'H05', estimatedChargingVehicles: 4, stations: [] }], // low_demand
    ]),
  }

  const summary = summarizeDemandServiceGaps(snap)
  assert.equal(summary.ready, true)
  assert.equal(summary.totalGridCount, 5)
  assert.deepEqual(summary.counts, {
    underserved: 1,
    blind: 1,
    balanced: 1,
    missing_guns: 1,
    low_demand: 1,
  })
  assert.equal(summary.byGridId.get('H02').guns, 0)
  assert.equal(summary.byGridId.get('H04').guns, null)
  assert.equal(summary.tiers.find(t => t.id === 'underserved').firstGridId, 'H01')
  assert.equal(summary.tiers.find(t => t.id === 'blind').firstGridId, 'H02')
  assert.equal(summary.tiers.find(t => t.id === 'missing_guns').firstGridId, 'H04')
})

test('2D 方案 2A 双变量卷帘：右侧按同网格 Sat_i/Gap_i 着色，选格画 10 分钟可达站 OD 连线且真盲区诚实标注', async () => {
  const { Component: Curtain } = await compileAndLoadSfc(
    'features/map/components/DemandServiceCurtainOverlay.vue',
    'rfc19-curtain',
  )
  const hexGridGeojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { gridId: 'H01', centerLng: 113.805, centerLat: 34.005 },
        geometry: { type: 'Polygon', coordinates: [[[113.8, 34.0], [113.81, 34.0], [113.81, 34.01], [113.8, 34.0]]] },
      },
      {
        type: 'Feature',
        properties: { gridId: 'H02', centerLng: 113.825, centerLat: 34.005 },
        geometry: { type: 'Polygon', coordinates: [[[113.82, 34.0], [113.83, 34.0], [113.83, 34.01], [113.82, 34.0]]] },
      },
      {
        type: 'Feature',
        properties: { gridId: 'H03', centerLng: 113.845, centerLat: 34.005 },
        geometry: { type: 'Polygon', coordinates: [[[113.84, 34.0], [113.85, 34.0], [113.85, 34.01], [113.84, 34.0]]] },
      },
    ],
  }
  const twoStepAccess = {
    gridById: new Map([
      ['H01', {
        gridId: 'H01',
        gClass: 'G2',
        demandVehicles: 20,
        satisfaction: 0.45,
        gapVehicles: 11,
        isBlind: false,
        reachableStations: [{ stationId: 'st-1', travelMinutes: 4.2, supplyRatio: 0.6 }],
      }],
      ['H02', {
        gridId: 'H02',
        gClass: 'G1',
        demandVehicles: 18,
        satisfaction: 0,
        gapVehicles: 18,
        isBlind: true,
        reachableStations: [],
      }],
      ['H03', {
        gridId: 'H03',
        gClass: 'G0',
        demandVehicles: null,
        satisfaction: null,
        gapVehicles: null,
        missingRoute: true,
        reachableStations: [],
      }],
    ]),
    stationById: new Map([['st-1', { loadPct: 78 }]]),
  }
  const stationsList = [{ id: 'st-1', name: '站1', lng: 113.812, lat: 34.008 }]
  const selectedGrid = ref(null)
  const gridDetail = ref(null)
  const { root, renderer, flatten, allText } = createVirtualDom()
  const app = renderer.createApp(() => h(Curtain, {
    active: true,
    projectPoint: ([lng, lat]) => ({ x: (lng - 113.79) * 10000, y: (34.02 - lat) * 10000 }),
    hexGridGeojson,
    twoStepAccess,
    stationsList,
    selectedGrid: selectedGrid.value,
    gridDetail: gridDetail.value,
  }))
  app.mount(root)
  await nextTick()

  // 1. 未选格：渲染同网格六边形，无 OD 连线
  const hexPaths = flatten(root).filter(n => n.tag === 'path' && String(n.props.class).includes('curtain-hex-cell'))
  assert.equal(hexPaths.length, 3)
  assert.match(allText(root), /同网格 E2SFCA 保障率 Sat_i/)

  // 2. 选中 G1 真盲区格：0 条 OD 连线 + 明确标注 10 分钟内无可达在服站
  selectedGrid.value = { gridId: 'H02', centerLng: 113.825, centerLat: 34.005 }
  await nextTick()
  assert.match(allText(root), /10 分钟内无可达在服站/)
  assert.equal(flatten(root).filter(n => n.tag === 'line' && String(n.props.class).includes('curtain-od-line')).length, 0)

  // 3. 选中 G2 格（即便格内 0 站，但 4.2 分钟内有 1 座可达站）：画出 1 条 OD 期望连线并标车程/负荷
  selectedGrid.value = { gridId: 'H01', centerLng: 113.805, centerLat: 34.005 }
  await nextTick()
  assert.equal(flatten(root).filter(n => n.tag === 'line' && String(n.props.class).includes('curtain-od-line')).length, 1)
  assert.match(allText(root), /4\.2分 · 78%/)

  // 4. 选中 G0 缺失格：诚实标注数据待核（null ≠ 0）
  selectedGrid.value = { gridId: 'H03', centerLng: 113.845, centerLat: 34.005 }
  await nextTick()
  assert.match(allText(root), /G0 数据待核/)

  app.unmount()
})

test('2D 卷帘开启时 DemandGridDrawer 隐藏五类功能构成并清理 activePoiCategoryId', async () => {
  const { Component: Drawer } = await compileAndLoadSfc(
    'features/map/components/DemandGridDrawer.vue',
    'rfc19-drawer-curtain',
  )
  const curtainOpen = ref(false)
  const emittedPoiCats = []
  const grid = {
    gridId: 'H01',
    estimatedChargingVehicles: 24,
    estimatedOwnerScale: 40,
    poiCount: 3,
    stations: [{ id: 's1', name: '测试站', effectiveGuns: 8 }],
    categoryBreakdown: [
      { id: 'work', label: '办公', color: '#2563eb', count: 3 },
    ],
  }
  const snap = { poisLoaded: true, stationsLoaded: true, detailsByGridId: new Map([['H01', grid]]) }
  const { root, renderer, flatten } = createVirtualDom()
  const app = renderer.createApp(() => h(Drawer, {
    selectedGrid: grid,
    gridDetail: grid,
    demandSnapshot: snap,
    demandCurtainOpen: curtainOpen.value,
    onSelectGridPoiCategory: cat => emittedPoiCats.push(cat),
  }))
  app.mount(root)
  await nextTick()

  // 开启前展开「五类功能构成」并点击功能胶囊激活格内 POI
  const mixFold = flatten(root).find(n => n.tag === 'button' && n.props['data-fold'] === 'mix')
  assert.ok(mixFold)
  mixFold.props.onClick()
  await nextTick()
  const mixChip = flatten(root).find(n => n.tag === 'button' && String(n.props.class).includes('mix-chip'))
  assert.ok(mixChip)
  mixChip.props.onClick()
  await nextTick()
  assert.equal(emittedPoiCats.at(-1), 'work')

  // 开启卷帘：隐藏五类功能构成并立刻发出空字符串清理 POI 高亮
  curtainOpen.value = true
  await nextTick()
  assert.equal(emittedPoiCats.at(-1), '')
  assert.equal(flatten(root).filter(n => n.tag === 'button' && String(n.props.class).includes('mix-chip')).length, 0)

  app.unmount()
})

test('3D 迟滞防抖状态机（17.0 / 15.8）与左栏手动展开一次保护', () => {
  assert.equal(STATION_3D_FOCUS_ENTER_ZOOM, 17.0)
  assert.equal(STATION_3D_FOCUS_EXIT_ZOOM, 15.8)

  // 16.9z 不进入单站
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 16.9, hasFocusedStation: true, prevFocusView: false }), false)
  // 17.0z + focusedStation 进入单站
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 17.0, hasFocusedStation: true, prevFocusView: false }), true)
  // 16.5z 迟滞带保持原态，不抖动
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 16.5, hasFocusedStation: true, prevFocusView: true }), true)
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 16.5, hasFocusedStation: true, prevFocusView: false }), false)
  // 15.8z 自动退出还原
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 15.8, hasFocusedStation: true, prevFocusView: true }), false)
  // 退出 3D 或无聚焦站必为 false
  assert.equal(resolve3DStationFocusView({ is3DMode: false, zoom: 19.2, hasFocusedStation: true, prevFocusView: true }), false)
  assert.equal(resolve3DStationFocusView({ is3DMode: true, zoom: 19.2, hasFocusedStation: false, prevFocusView: true }), false)

  // 左栏自动收起与用户手动展开一次保护
  const s1Enter = resolve3DLeftIslandState({
    is3DMode: true, isStationFocusView: true, focusedStationId: 'st-A', prevStationId: '', userPinnedLeftInStation: false,
  })
  assert.equal(s1Enter.autoCollapsed, true)
  assert.equal(s1Enter.nextPinned, false)

  // 用户在 st-A 手动展开一次后，同站缩放保持打开
  const s1Pinned = resolve3DLeftIslandState({
    is3DMode: true, isStationFocusView: true, focusedStationId: 'st-A', prevStationId: 'st-A', userPinnedLeftInStation: true,
  })
  assert.equal(s1Pinned.autoCollapsed, false)
  assert.equal(s1Pinned.nextPinned, true)

  // 换站 st-B 后重置保护，重新自动收起
  const s2Switch = resolve3DLeftIslandState({
    is3DMode: true, isStationFocusView: true, focusedStationId: 'st-B', prevStationId: 'st-A', userPinnedLeftInStation: true,
  })
  assert.equal(s2Switch.autoCollapsed, true)
  assert.equal(s2Switch.nextPinned, false)

  // 拉远 <= 15.8z 退出单站，恢复展开并重置保护
  const zoomOut = resolve3DLeftIslandState({
    is3DMode: true, isStationFocusView: false, focusedStationId: 'st-B', prevStationId: 'st-B', userPinnedLeftInStation: true,
  })
  assert.equal(zoomOut.autoCollapsed, false)
  assert.equal(zoomOut.nextPinned, false)
})

test('Station3DDetailPanel：默认 16 圆环 + 更多展开全部、soc==null 不画假进度弧、去重站头、waitMinutes==null 显式提示', async () => {
  const { Component: Panel, source } = await compileAndLoadSfc(
    'features/map/components/Station3DDetailPanel.vue',
    'rfc19-station3d-panel',
  )
  const bays = Array.from({ length: 23 }, (_, i) => ({
    itemId: `bay-${i + 1}`,
    bayNumber: i + 1,
    bayCode: `DC-${String(i + 1).padStart(2, '0')}`,
    shortCode: `D${String(i + 1).padStart(2, '0')}`,
    bayState: i === 0 ? 'charging' : (i === 1 ? 'charging' : 'idle'),
    socPercent: i === 0 ? 68 : (i === 1 ? null : null),
    ratedPowerKw: 120,
    gunType: '直流',
  }))
  const station = {
    stationId: 'st-23',
    name: '许都大剧院充电站',
    statusLabel: '平稳在充',
    totalGuns: 23,
    occupiedGuns: 2,
    freeGuns: 21,
    loadPct: 12,
    queueVehicles: 0,
    waitMinutes: null,
    isProposed: false,
  }
  const { root, renderer, flatten, allText } = createVirtualDom()
  const app = renderer.createApp(() => h(Panel, {
    station,
    bays,
    simulationActive: true,
    hourLabel: '13:00',
  }))
  app.mount(root)
  await nextTick()

  // 1. 默认只渲染前 16 个圆环
  const ringBtns = () => flatten(root).filter(n => n.tag === 'button' && String(n.props.class).includes('s3d-ring-btn'))
  assert.equal(ringBtns().length, 16)

  // 2. 超过 16 枪显示「更多（展开全部 23 个，+7）」，点击展开至 23 个，再点收起至 16 个
  const moreBtn = flatten(root).find(n => n.tag === 'button' && String(n.props.class).includes('s3d-more-btn'))
  assert.ok(moreBtn)
  assert.match(allText(moreBtn), /更多（展开全部 23 个，\+7）/)
  moreBtn.props.onClick()
  await nextTick()
  assert.equal(ringBtns().length, 23)
  moreBtn.props.onClick()
  await nextTick()
  assert.equal(ringBtns().length, 16)

  // 3. bay-1 (soc=68) 有确定型进度弧；bay-2 (charging, soc=null) 不画假进度弧而是虚线占位
  const bay1Circles = flatten(ringBtns()[0]).filter(n => n.tag === 'circle')
  const bay2Circles = flatten(ringBtns()[1]).filter(n => n.tag === 'circle')
  assert.ok(bay1Circles.some(c => String(c.props.class).includes('s3d-ring-arc')))
  assert.ok(!bay2Circles.some(c => String(c.props.class).includes('s3d-ring-arc')))
  assert.ok(bay2Circles.some(c => String(c.props.class).includes('s3d-ring-no-soc')))

  // 4. 去重校验：不包含重复的「平稳在充 / 室内剖视示意 / 情景仿真」标签行
  const text = allText(root)
  assert.ok(!text.includes('平稳在充'))
  assert.ok(!text.includes('室内剖视示意'))
  assert.ok(!text.includes('情景仿真'))

  // 5. waitMinutes == null 显式提示「当前无法安排新车」
  assert.match(text, /当前无法安排新车/)
  assert.ok(!source.includes('buildQueueDay'))

  app.unmount()
})

test('非回归守护：协同台嵌入式 3D 零副作用、Queue3DBottomBar 单仿真真源、选址与服务 2D 契约不变', () => {
  const inboxStage = readSrc('features/inbox/components/InboxSpatialStage.vue')
  assert.ok(inboxStage.includes(':embedded="true"'))
  assert.ok(inboxStage.includes('@camera-change="handle3DCameraChange"'))
  assert.ok(inboxStage.includes('@select-station="handle3DSelectStation"'))
  assert.ok(inboxStage.includes('@select-bay="handle3DSelectBay"'))
  assert.ok(inboxStage.includes(':bay-overrides-by-station="props.bayOverridesFor3D"'))

  const canvas3d = readSrc('features/map/components/Weidu3DCityCanvas.vue')
  assert.ok(canvas3d.includes('if (props.embedded) return null'))
  assert.ok(canvas3d.includes('if (props.embedded || !snapshot) return'))
  assert.ok(canvas3d.includes('v-if="props.active && ready && !props.embedded"'))
  assert.ok(!canvas3d.includes('class="queue-strip"'))
  assert.ok(!canvas3d.includes('class="city3d-hover-card"'))
  assert.ok(canvas3d.includes('zoom <= STATION_3D_FOCUS_EXIT_ZOOM'), '3D 迟滞带内（15.8–17.0）不得提前关闭单站近景')

  const overlays = readSrc('features/sites/components/SiteWorkspaceOverlays.vue')
  assert.ok(overlays.includes('v-if="state.siteShowRightDrawer && !hideCandidateDrawer"'), '3D 单站态不得与选址候选抽屉重叠')

  const mapCard = readSrc('features/map/components/DemandMapCard.vue')
  assert.ok(mapCard.includes('v-else-if="showDemandScale && !props.demandCurtainOpen"'), '2D 卷帘态顶部不得与需求读图条双层叠加')
  assert.ok(!mapCard.includes('.card-toolbar {'), '应清理已废弃的旧版工具栏死样式')

  const queueBar = readSrc('features/map/components/Queue3DBottomBar.vue')
  assert.ok(!/\bbuildQueueDay\s*\(/.test(queueBar) && !/import[^\n]*\bbuildQueueDay\b/.test(queueBar), 'Queue3DBottomBar 不得再生成第二份 buildQueueDay')

  const useView = readSrc('features/map/composables/useMap3DAndView.js')
  assert.ok(useView.includes('demandCurtainOpen.value = false'), '进 3D 必须自动关闭 2D 卷帘')
  assert.ok(useView.includes('summarizeDemandServiceGaps('), '必须通过单一 computed 调用 summarizeDemandServiceGaps')

  const app = readSrc('App.vue')
  assert.ok(/const Queue3DBottomBar = defineAsyncComponent\(/.test(app))
  assert.ok(app.includes('v-if="serviceMapContext.selectedStation && !serviceMapContext.is3DMode"'))
  assert.ok(app.includes('<ServiceHourlyCurveCard'))
  assert.ok(app.includes('<HourlyDemandCurveCard'))
})
