import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { effectScope, nextTick, ref, shallowRef } from 'vue'

import {
  classifyGridTemporalArchetype,
  compareWhatIfAgainstBaseline,
  DEFAULT_WHAT_IF_PARAMS,
  deriveScenarioDemandSnapshot,
  isWhatIfActive,
} from '../../frontend/src/features/map/models/demandScenario.js'
import {
  DEFAULT_MIN_AC_FLOOR_RATIO,
  resolveDemandHexFillStyle,
  summarizeDemandServiceGaps,
} from '../../frontend/src/features/map/models/gridDemand.js'
import { computeDemandTwoStepAccess } from '../../frontend/src/features/map/composables/useDemandTwoStepAccess.js'
import { createServiceMapContext, useMap3DAndView } from '../../frontend/src/features/map/composables/useMap3DAndView.js'

const readFrontend = rel => readFileSync(new URL(`../../frontend/src/${rel}`, import.meta.url), 'utf8')

test('第五批：24h 四类潮汐节律分型确定性识别且严格处理缺失值', () => {
  assert.equal(classifyGridTemporalArchetype(null), null)
  assert.equal(classifyGridTemporalArchetype({ poisLoaded: false }), null)

  // 1. 全天高需型（昼夜均衡且低谷不低）
  const allDay = classifyGridTemporalArchetype(null, {
    curve: { hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, totalVehicles: 20 + (h % 3) })) },
  })
  assert.equal(allDay.key, 'all_day_high')

  // 2. 白昼通勤型（07..18 明显高于夜间）
  const dayPeak = classifyGridTemporalArchetype(null, {
    curve: { hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, totalVehicles: h >= 8 && h <= 17 ? 45 : 5 })) },
  })
  assert.equal(dayPeak.key, 'day_work_peak')
  assert.ok(dayPeak.daySharePct > 55)

  // 3. 夜间归家型（19..06 明显高于白昼）
  const nightPeak = classifyGridTemporalArchetype(null, {
    curve: { hours: Array.from({ length: 24 }, (_, h) => ({ hour: h, totalVehicles: h >= 19 || h <= 5 ? 40 : 6 })) },
  })
  assert.equal(nightPeak.key, 'night_home_peak')
  assert.ok(nightPeak.nightSharePct > 55)

  // 4. 潮汐波动型（峰谷悬殊且昼夜均无单侧主导）
  const tidal = classifyGridTemporalArchetype(null, {
    curve: {
      hours: Array.from({ length: 24 }, (_, h) => ({
        hour: h,
        totalVehicles: h === 12 || h === 20 ? 80 : 1,
      })),
    },
  })
  assert.equal(tidal.key, 'tidal_idle')
})

test('第五批：What-If 沙盘严守隔离、慢充下限≥15%、固定基线 P75 门槛与由达标转红追踪', () => {
  assert.equal(isWhatIfActive(DEFAULT_WHAT_IF_PARAMS), false)
  assert.equal(isWhatIfActive({ evMultiplier: 1.5, publicChargeFactor: 1, dcShareDeltaPct: 0 }), true)

  const baselineDetails = new Map([
    ['H1', { gridId: 'H1', estimatedChargingVehicles: 30, estimatedOwnerScale: 60, dcDemandVehicles: 27, acDemandVehicles: 3 }],
    ['H2', { gridId: 'H2', estimatedChargingVehicles: 25, estimatedOwnerScale: 50, dcDemandVehicles: 15, acDemandVehicles: 10 }],
    ['H3', { gridId: 'H3', estimatedChargingVehicles: 10, estimatedOwnerScale: 20, dcDemandVehicles: 6, acDemandVehicles: 4 }],
    ['H_NULL', { gridId: 'H_NULL', estimatedChargingVehicles: null, estimatedOwnerScale: null, dcDemandVehicles: null, acDemandVehicles: null }],
  ])
  const baselineSnapshot = {
    dayType: 'weekday',
    timePeriod: 'morning',
    poisLoaded: true,
    stationsLoaded: true,
    detailsByGridId: baselineDetails,
  }

  // 1) 派生快照绝不修改基线，严格保留 null ≠ 0，且 DC 占比偏移 +20% 仍守住 AC >= 15% 下限
  const derived = deriveScenarioDemandSnapshot(baselineSnapshot, {
    evMultiplier: 2.0,
    publicChargeFactor: 1.1,
    dcShareDeltaPct: 20,
  })
  assert.ok(derived)
  assert.equal(baselineSnapshot.detailsByGridId.get('H1').estimatedChargingVehicles, 30)
  assert.equal(derived.detailsByGridId.get('H_NULL').estimatedChargingVehicles, null)
  const h1Derived = derived.detailsByGridId.get('H1')
  assert.ok(Math.abs(h1Derived.estimatedChargingVehicles - 66) < 1e-4)
  assert.ok(h1Derived.acDemandShare >= DEFAULT_MIN_AC_FLOOR_RATIO - 1e-6)
  assert.ok(Math.abs(h1Derived.dcDemandVehicles + h1Derived.acDemandVehicles - h1Derived.estimatedChargingVehicles) < 1e-3)

  // 2) 固定基线 P75 门槛对照：建前 H1/H2 被单站勉强达标（G4/G5），放大 2.2× 后转红（G2）
  const stations = [
    {
      id: 'st_1',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 4,
      acGuns: 6,
      effectiveGuns: 10,
      gunCount: 10,
      dcGunRatedKw: 60,
      acGunRatedKw: 7,
      simultaneousFactor: 0.6,
      installedPowerKw: 282,
      siteCapacityLimitKw: 260,
    },
  ]
  const stationMinutesByGrid = {
    H1: { st_1: 2 },
    H2: { st_1: 2 },
    H3: { st_1: 3 },
    H_NULL: { st_1: 3 },
  }
  const baseAccess = computeDemandTwoStepAccess({
    demandSnapshot: baselineSnapshot,
    stations,
    stationMinutesByGrid,
    dayType: 'weekday',
    timePeriod: 'morning',
  })
  const baseGapSummary = summarizeDemandServiceGaps(baselineSnapshot, { twoStepAccessResult: baseAccess })

  const cmp = compareWhatIfAgainstBaseline({
    baselineSnapshot,
    baselineGapSummary: baseGapSummary,
    baselineTwoStepAccess: baseAccess.twoStepAccess,
    whatIfParams: { evMultiplier: 2.5, publicChargeFactor: 1.3, dcShareDeltaPct: 0 },
    stations,
    stationMinutesByGrid,
    dayType: 'weekday',
    timePeriod: 'morning',
    isBaselineScale: true,
  })
  assert.ok(cmp)
  assert.equal(cmp.fixedHighDemandThreshold, baseAccess.twoStepAccess.highDemandThreshold)
  assert.equal(cmp.fixedDcHighDemandThreshold, baseAccess.twoStepAccess.dcHighDemandThreshold)
  assert.equal(cmp.fixedAcHighDemandThreshold, baseAccess.twoStepAccess.acHighDemandThreshold)
  assert.equal(cmp.whatIfTwoStepAccess.highDemandThreshold, baseAccess.twoStepAccess.highDemandThreshold)
  assert.equal(cmp.whatIfTwoStepAccess.dcHighDemandThreshold, baseAccess.twoStepAccess.dcHighDemandThreshold)
  assert.equal(cmp.whatIfTwoStepAccess.acHighDemandThreshold, baseAccess.twoStepAccess.acHighDemandThreshold)
  assert.ok(cmp.addedGapVehicles > 0)
  assert.ok(cmp.degradedGridIds.length > 0)

  // 2b) 审计回归 I.5：EV 倍率=1.0、公共桩依赖系数=1.3 时，公共充电需求放大 1.3×，但估算车主规模保持不变
  const pubOnly = deriveScenarioDemandSnapshot(baselineSnapshot, {
    evMultiplier: 1.0,
    publicChargeFactor: 1.3,
    dcShareDeltaPct: 0,
  })
  assert.ok(Math.abs(pubOnly.detailsByGridId.get('H1').estimatedChargingVehicles - 39) < 1e-4)
  assert.equal(pubOnly.detailsByGridId.get('H1').estimatedOwnerScale, 60)

  // 3) 地图转红网格采用虚线告警描边
  const degradedStyle = resolveDemandHexFillStyle({
    metric: 'gap',
    balance: cmp.whatIfGapSummary.byGridId.get(cmp.degradedGridIds[0]),
    isWhatIfDegraded: true,
  })
  assert.equal(degradedStyle.strokeColor, '#dc2626')
  assert.equal(degradedStyle.strokeStyle, 'dashed')
  assert.deepEqual(degradedStyle.strokeDasharray, [6, 4])
  assert.equal(degradedStyle.strokeWeight, 2.2)
})

test('第五批：S08 离线能力加权泰森接口与前端标签接线完整', () => {
  const mapData = readFrontend('features/map/api/mapData.js')
  assert.ok(mapData.includes('mode=capability'))
  assert.ok(mapData.includes('err.status = response.status'))

  const serviceLayers = readFrontend('features/service/composables/useServiceMapLayers.js')
  assert.ok(serviceLayers.includes('capabilityVoronoiAvailable'))
  assert.ok(serviceLayers.includes('error?.status === 404'))

  const serviceIsland = readFrontend('features/service/components/ServiceLeftIsland.vue')
  assert.ok(serviceIsland.includes('15 分钟、含排队、离线估算'))
  assert.ok(serviceIsland.includes('change-voronoi-basis'))

  const demandDrawer = readFrontend('features/map/components/DemandGridDrawer.vue')
  assert.ok(demandDrawer.includes('classifyGridTemporalArchetype'))

  const demandIsland = readFrontend('features/map/components/DemandLeftIsland.vue')
  assert.ok(demandIsland.includes('What-If 情景推演'))
  assert.ok(demandIsland.includes('不影响服务监控与新增选址基线'))
})

test('需求分析左栏对齐图二同款视觉（三列急需补强榜 + 196px 大圆环 + 单行折叠 What-If）与右栏去重减法守护', () => {
  const demandIsland = readFrontend('features/map/components/DemandLeftIsland.vue')
  // 左栏供需对照：横向三列急需补强榜 + 196px 圆头大圆环 + 单行折叠 What-If 推演入口，移除重复卷帘按钮与可见黑话
  assert.ok(demandIsland.includes('priority-grid-summary'))
  assert.ok(demandIsland.includes('id="priority-grid-drawer"'))
  assert.ok(demandIsland.includes('class="whatif-fold-btn"'))
  assert.ok(!demandIsland.includes('class="balance-tool-bar"'))
  assert.ok(!demandIsland.includes('class="gap-curtain-card"'))
  assert.ok(!demandIsland.includes('S07 卷帘'), '左栏不应再存在重复的 S07 卷帘按钮')
  assert.ok(!demandIsland.includes('toggle-curtain'), '左栏不应再透传重复的 toggle-curtain 事件')
  assert.ok(!demandIsland.includes('Δα_DC（慢充兜底'), '左栏正文不应直接暴露 Δα_DC 符号')
  assert.ok(
    demandIsland.indexOf('id="priority-grid-heading"') < demandIsland.indexOf('供需平衡分类'),
    '急需补强榜（横向三列摘要）应按图二布局排在供需平衡分类 196px 大圆环之前',
  )

  const demandDrawer = readFrontend('features/map/components/DemandGridDrawer.vue')
  // 右栏方案 C：双数字对比卡 + 符号化三格摘要 + 口径脚注（移除建议块） + 相对全区与格内充电站默认展开，且去重选址按钮与重复卷帘按钮
  assert.ok(demandDrawer.includes('class="kpi-compare-grid"'))
  assert.ok(demandDrawer.includes('class="summary-trio"'))
  assert.ok(!demandDrawer.includes('<strong>建议：</strong>'), '右栏不应再渲染冗余建议块')
  assert.ok(demandDrawer.includes('relative: false, stations: false'), '右栏相对全区与格内充电站应默认折叠')
  assert.ok(demandDrawer.includes('data-fold="mix"'))
  assert.ok(demandDrawer.includes('data-fold="relative"'))
  assert.ok(demandDrawer.includes('data-fold="stations"'))
  assert.ok(!demandDrawer.includes('balance-siting-btn'), '右栏不应再存在重复的第二处选址按钮')
  assert.ok(!demandDrawer.includes('balance-curtain-btn'), '右栏不应再存在重复的卷帘按钮')
  assert.ok(!demandDrawer.includes('toggle-curtain'), '右栏不应再透传重复的 toggle-curtain 事件')
  assert.ok(demandDrawer.includes("'10 分钟供需匹配'"), '右栏可见文案应使用直白的 10 分钟供需匹配')
  assert.ok(!demandDrawer.includes("? '10 分钟双通道 E2SFCA'"), '右栏可见分支不应直接暴露 E2SFCA')

  const serviceIsland = readFrontend('features/service/components/ServiceLeftIsland.vue')
  assert.ok(!serviceIsland.includes('S07 纯车程'), '服务左栏按钮不应直接暴露 S07 资产编号')
  assert.ok(!serviceIsland.includes('S08 能力对照'), '服务左栏按钮不应直接暴露 S08 资产编号')

  const toolRail = readFrontend('features/sites/components/SiteLeftToolRail.vue')
  assert.ok(toolRail.includes('toggle-curtain'), '左侧工具轨应保留全局唯一的卷帘入口')
})

test('体验串联回归：切离需求页自动清空 What-If 推演、服务跳选址清空残留需求格来源、供需对照往返图层保留快慢充错配', async () => {
  const scope = effectScope()
  const activeTab = ref('demand')
  const activeRegionId = ref('weidu')
  const regionEpoch = ref(1)
  const authUser = ref(null)
  const opsActive = ref(false)
  const opsShell = shallowRef(null)
  const dayType = ref('weekday')
  const timePeriod = ref('morning')
  const analysisHour = ref(8)
  const activeMeasureTool = ref('')
  const demandMapRef = ref(null)
  const serviceMapContext = shallowRef(createServiceMapContext())
  const gridPanelContext = ref({})
  const jumpedCalls = []

  const vm = scope.run(() => useMap3DAndView({
    activeTab,
    selectTab: (tab) => { activeTab.value = tab },
    activeRegionId,
    regionEpoch,
    authUser,
    opsActive,
    opsShell,
    dayType,
    timePeriod,
    analysisHour,
    defaults: { dayType: 'weekday', timePeriod: 'morning' },
    activeMeasureTool,
    demandMapRef,
    serviceMapContext,
    gridPanelContext,
    siteWorkspace: {
      siteDrawerOpen: ref(false),
      siteInspectedImpact: ref(null),
      siteShowRightDrawer: ref(false),
      siteLayerState: ref({}),
      runAtlasBufferScan: () => {},
      handleJumpToSitingWithParams: (params) => { jumpedCalls.push(params) },
    },
  }))

  // 1) 在需求页开启 What-If 后切换至服务监控，再切回需求页，What-If 应已归零而不隐身生效
  vm.workbench.handleUpdateWhatIfParams({ evMultiplier: 2.0, dcShareDeltaPct: 10 })
  assert.equal(vm.workbench.whatIfActive.value, true)
  assert.equal(vm.workbench.demandMapMetric.value, 'gap')

  activeTab.value = 'monitoring'
  await nextTick()
  assert.deepEqual(vm.workbench.whatIfParams.value, DEFAULT_WHAT_IF_PARAMS)
  assert.equal(vm.workbench.whatIfActive.value, false)
  assert.equal(vm.workbench.demandMapMetric.value, 'index')

  activeTab.value = 'demand'
  await nextTick()
  assert.equal(vm.workbench.whatIfActive.value, false)

  // 2) 服务监控跳转新增选址时，应先清理此前残留的需求网格来源条，避免跨源串上下文
  vm.demandGridOrigin.value = { gridId: 'H149', centerLng: 113.85, centerLat: 34.03 }
  const payload = { focusStationId: 'st-9', focusStationName: '许昌测试站', coordinates: [113.86, 34.04] }
  vm.workbench.handleJumpServiceToSiting(payload)
  assert.equal(vm.demandGridOrigin.value, null)
  assert.deepEqual(jumpedCalls, [payload])

  scope.stop()

  // 3) DemandLeftIsland 往返「供需对照 ↔ 图层参数」时不得把 charge_mix 冲回 gap
  const demandIsland = readFrontend('features/map/components/DemandLeftIsland.vue')
  assert.ok(
    demandIsland.includes("props.mapMetric !== 'gap' && props.mapMetric !== 'charge_mix'"),
    '切回供需对照时仅在非供需指标态补切 gap，保留已选快慢充错配视图',
  )
})
