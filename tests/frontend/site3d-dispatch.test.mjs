import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSite3dDispatchPayload,
  buildSite3dExplorationCopyText,
  SITE_3D_SURVEY_CHECKLIST_OPTIONS,
} from '../../frontend/src/features/sites/models/site3dDispatch.js'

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
