import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  buildSite3dDispatchPayload,
  buildSite3dExplorationCopyText,
  SITE_3D_SURVEY_CHECKLIST_OPTIONS,
} from '../../frontend/src/features/sites/models/site3dDispatch.js'

const readFrontend = rel => readFileSync(new URL(`../../frontend/src/${rel}`, import.meta.url), 'utf8')

test('3D 派单拒绝仅姓名、空 ID、跨角色和未启用人员', () => {
  const active = { staff_id: 'stf_1', display_name: '测试员', role: 'survey', status: 'active' }
  for (const staff of [
    null, '测试员', { name: '测试员' }, { ...active, staff_id: '  ' }, { ...active, role: 'ops' },
    ...['pending', 'rejected', 'disabled'].map(status => ({ ...active, status })),
  ]) {
    assert.throws(() => buildSite3dDispatchPayload({ staff }), /已启用的勘探人员/)
  }
})

test('buildSite3dDispatchPayload 准确组装 3D 勘探派单与机位快照', () => {
  const payload = buildSite3dDispatchPayload({
    candidate: {
      id: 'cand_weidu_01',
      code: 'P1',
      shortName: '万达东侧空地',
      gridId: 'H-042',
      coordinates: [113.8471234, 34.0324567],
    },
    stationConfig: {
      gunCount: 12,
      gunPowerKw: 120,
      acDcType: 'DC',
    },
    cameraState: {
      lng: 113.8472,
      lat: 34.0325,
      zoom: 17.64,
      pitch: 58.2,
      bearing: -24.4,
    },
    radiusM: 1000,
    headingDeg: 18,
    symbologyMode: 'fzone',
    staff: { staff_id: 'stf_1', role: 'survey', status: 'active', display_name: '周工', team: '勘察核验组' },
    checklist: ['场地尺寸与车位实测', '配电箱变与接入容量'],
    dueMin: 30,
    note: '重点拍清东侧变电箱距离',
    drawSummaries: ['折线 48.2m'],
    regionId: 'weidu',
  })

  assert.equal(payload.station_id, 'cand_weidu_01')
  assert.equal(payload.station_name, 'P1 · 万达东侧空地')
  assert.equal(payload.lng, 113.847123)
  assert.equal(payload.lat, 34.032457)
  assert.equal(payload.planned_dc, 12)
  assert.equal(payload.planned_ac, 0)
  assert.equal(payload.assignee_staff_id, 'stf_1')
  assert.equal(payload.surveyor_id, '周工')
  assert.deepEqual(payload.checklist, ['场地尺寸与车位实测', '配电箱变与接入容量'])
  assert.match(payload.pc_note, /30 分钟内到场/)
  assert.match(payload.pc_note, /12枪×120kW/)
  assert.match(payload.pc_note, /重点拍清东侧变电箱距离/)
  assert.match(payload.pc_note, /折线 48\.2m/)
  assert.equal(payload.spatial_snapshot.source, 'site_local_3d')
  assert.equal(payload.spatial_snapshot.zoom, 17.64)
  assert.equal(payload.spatial_snapshot.pitch, 58)
  assert.equal(payload.spatial_snapshot.bearing, -24)
  assert.equal(payload.spatial_snapshot.headingDeg, 18)
  assert.equal(payload.spatial_snapshot.drawCount, 1)
})

test('buildSite3dDispatchPayload 兼容交流慢充配置与相机回退坐标', () => {
  const payload = buildSite3dDispatchPayload({
    candidate: { code: 'P2', name: 'P2 · 社区便民点' },
    stationConfig: { gunCount: 6, gunPowerKw: 7, acDcType: 'AC' },
    cameraState: { lng: 113.83, lat: 34.04 },
    staff: { staff_id: 'stf_2', role: 'survey', status: 'active', display_name: '李工' },
    checklist: [],
  })

  assert.equal(payload.station_name, 'P2 · 社区便民点')
  assert.equal(payload.planned_dc, 0)
  assert.equal(payload.planned_ac, 6)
  assert.equal(payload.lng, 113.83)
  assert.equal(payload.lat, 34.04)
  assert.equal(payload.surveyor_id, '李工')
  assert.ok(payload.checklist.length >= 2)
})

test('buildSite3dExplorationCopyText 输出完整可转发勘探核验文案', () => {
  const text = buildSite3dExplorationCopyText({
    candidate: {
      code: 'P1',
      shortName: '许都公园北侧',
      gridId: 'H-018',
      coordinates: [113.851, 34.036],
    },
    stationConfig: { gunCount: 10, gunPowerKw: 120 },
    cameraState: { lng: 113.851, lat: 34.036, zoom: 17.6, pitch: 58, bearing: -24 },
    radiusM: 800,
    staff: { name: '陈工', team: '勘察核验组' },
    checklist: SITE_3D_SURVEY_CHECKLIST_OPTIONS.slice(0, 2),
    dueMin: 60,
    note: '核实北侧入口宽度',
    surveyId: 'SV-20261216-01',
  })

  assert.match(text, /ChargeLink 3D 勘探核验单/)
  assert.match(text, /P1 · 许都公园北侧（网格 H-018 · 800m 实景圈）/)
  assert.match(text, /113\.851000, 34\.036000/)
  assert.match(text, /HDG 336° · PITCH 58° · ZOOM 17\.6x/)
  assert.match(text, /10 枪 × 120kW 直流快充（总功率 1200kW）/)
  assert.match(text, /陈工（勘察核验组）/)
  assert.match(text, /SV-20261216-01/)

  // 姓名已带括号补充说明时，与班组拼接不出现双括号重复
  const leeText = buildSite3dExplorationCopyText({
    candidate: { code: 'P2', shortName: '南门空地', coordinates: [113.84, 34.03] },
    staff: { name: '李工（运维兼核查）', team: '运维协同' },
  })
  assert.match(leeText, /派驻人员：李工（运维协同）/)
  assert.doesNotMatch(leeText, /）（/)
})

test('buildSite3dDispatchPayload 兼容 chargeMode 交直流/混合站型与约束参数透传（null ≠ 0）', () => {
  const staff = { staff_id: 'stf_3', role: 'survey', status: 'active', display_name: '赵工' }

  const acPayload = buildSite3dDispatchPayload({
    candidate: { id: 'c_ac', code: 'P3', shortName: '老旧小区慢充点', coordinates: [113.84, 34.03] },
    stationConfig: { tier: 'ac_community', tierLabel: '社区慢充站', chargeMode: 'ac', gunCount: 8, gunPowerKw: 7 },
    landMode: 'coop',
    maxBudgetWan: 120,
    maxTransformerKva: null,
    maxQueueMinutes: 0,
    staff,
  })
  assert.equal(acPayload.planned_dc, 0)
  assert.equal(acPayload.planned_ac, 8)
  assert.equal(acPayload.spatial_snapshot.stationTier, 'ac_community')
  assert.equal(acPayload.spatial_snapshot.landMode, 'coop')
  assert.equal(acPayload.spatial_snapshot.maxBudgetWan, 120)
  assert.equal(acPayload.spatial_snapshot.maxTransformerKva, null)
  assert.equal(acPayload.spatial_snapshot.maxQueueMinutes, 0)
  assert.match(acPayload.pc_note, /社区慢充站/)
  assert.match(acPayload.pc_note, /预算≤120万/)

  const mixedPayload = buildSite3dDispatchPayload({
    candidate: { id: 'c_mix', code: 'P4', shortName: '综合站', coordinates: [113.85, 34.04] },
    stationConfig: { tier: 'mixed_standard', chargeMode: 'mixed', gunCount: 10, dcGuns: 6, acGuns: 4, gunPowerKw: 120 },
    staff,
  })
  assert.equal(mixedPayload.planned_dc, 6)
  assert.equal(mixedPayload.planned_ac, 4)
})

test('新增选址流程与 3D 入口收口：删顶栏 3D、留底栏 3D、点位直达 3D 勘探→选参数→派发且低频项默认折叠', () => {
  const topNav = readFrontend('shared/layout/TopNavBar.vue')
  const appVue = readFrontend('App.vue')
  const mapCard = readFrontend('features/map/components/DemandMapCard.vue')
  const overlays = readFrontend('features/sites/components/SiteWorkspaceOverlays.vue')
  const dock = readFrontend('features/sites/components/SiteBottomDock.vue')
  const workspace = readFrontend('features/sites/composables/useSiteWorkspace.js')
  const local3d = readFrontend('features/sites/components/SiteLocal3DModal.vue')
  const params3d = readFrontend('features/sites/components/Site3dParamsPanel.vue')
  const dispatchPop = readFrontend('features/sites/components/Site3dSurveyDispatchPopover.vue')

  // 1. 顶部栏已删除 3D 切换入口，底部（地图右下角 + 选址底栏）保留 3D 入口与状态联动
  assert.doesNotMatch(topNav, /emit\('toggle-3d'\)/)
  assert.doesNotMatch(topNav, /切换 3D 城市实景模型/)
  const topNavTag = appVue.match(/<TopNavBar\b[\s\S]*?\/>/)?.[0] || ''
  assert.ok(topNavTag.length > 0, 'App.vue 应挂载 TopNavBar')
  assert.doesNotMatch(topNavTag, /@toggle-3d=/)
  assert.doesNotMatch(topNavTag, /:is3d-mode=/)
  assert.match(mapCard, /class="felt-bottom-right-bar"[\s\S]*?@click="toggle3DMode"/)
  assert.match(overlays, /:preview3d-open="state\.site3dPreviewOpen"/)
  assert.match(overlays, /@open-3d-preview="state\.handleToggleSite3DPreview"/)
  assert.match(dock, /class="dock-btn is-3d"[\s\S]*?:class="\{ 'is-active': props\.preview3dOpen \}"/)
  assert.match(dock, /class="mini-action is-3d"[\s\S]*?:class="\{ 'is-active': props\.preview3dOpen \}"/)

  // 2. 点击选址点位优先打开 3D 局部勘探，缓冲重扫保留 open3d: false 防误弹窗
  const extractFn = (src, name) => src.match(new RegExp(`function ${name}\\b[\\s\\S]*?\\r?\\n  \\}`))?.[0] || ''
  assert.match(extractFn(workspace, 'handleSelectSiteCandidate'), /site3dPreviewOpen\.value = true/)
  assert.match(extractFn(workspace, 'handleFocusSiteCandidate'), /site3dPreviewOpen\.value = true/)
  assert.match(extractFn(workspace, 'handleSelectContourRegion'), /site3dPreviewOpen\.value = true/)
  const placeFn = workspace.match(/async function handlePlaceSiteInBuffer\b[\s\S]*?\r?\n  \}/)?.[0] || ''
  assert.match(placeFn, /open3d = true/)
  assert.match(placeFn, /site3dPreviewOpen\.value = true/)
  assert.match(workspace, /open3d:\s*false/)

  // 3. 3D 局部勘探默认展开核心参数与突出「派发踏勘任务」主按钮，并完整透传约束与资源清理
  assert.match(local3d, /const leftParamsOpen = ref\(true\)/)
  assert.match(local3d, /<span>派发踏勘任务<\/span>/)
  assert.match(local3d, /@open-dispatch="openDispatchModal"/)
  assert.match(local3d, /:max-budget-wan="props\.maxBudgetWan"[\s\S]*?@dispatched="handleSurveyDispatched"/)
  assert.match(local3d, /onBeforeUnmount\([\s\S]*?disposeMap\(\)/)
  assert.match(params3d, /@click="emit\('open-dispatch'\)"/)
  assert.match(dispatchPop, /sd-param-strip/)

  // 4. 底部看板算法对照与 5 项 CAPEX 细目默认收起
  assert.match(dock, /const solverCompareOpen = ref\(false\)/)
  assert.match(dock, /const capexDetailOpen = ref\(false\)/)
})
