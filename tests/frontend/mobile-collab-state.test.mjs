import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computeSmartStationRecommendations,
  findRecommendedRerouteTarget,
  getStationLatestSurvey,
  getStationLockedBays,
  getStationOwnerLockedBays,
  matchStationToRecord,
  normalizeBayCode,
  useMobileCollabState,
} from '../../frontend/src/features/service/composables/useMobileCollabState.js'

const ST_HENENG = {
  id: 'amap:B0MBTCD0LN',
  name: '玖行能源汽车充电站(何能超充)',
  coordinates: [113.824428, 34.021897],
  dcGuns: 16,
  publicAccess: true,
}

const ST_XPENG = {
  id: 'amap:B0IAFZ7NQR',
  name: '汽车充电站(小鹏超充许昌亨源通世纪广场站)',
  coordinates: [113.847843, 34.029712],
  dcGuns: 8,
  publicAccess: true,
}

const ST_PRIVATE = {
  id: 'st_priv',
  name: '内部专用站',
  coordinates: [113.8250, 34.0220],
  dcGuns: 20,
  publicAccess: false,
}

test('normalizeBayCode 与 matchStationToRecord 兼容移动端缩写与坐标匹配', () => {
  assert.equal(normalizeBayCode('D04'), 'DC-04')
  assert.equal(normalizeBayCode('dc4'), 'DC-04')
  assert.equal(normalizeBayCode('A2'), 'AC-02')
  assert.equal(normalizeBayCode('AC-08'), 'AC-08')

  assert.equal(matchStationToRecord(ST_HENENG, { station_id: 'amap:B0MBTCD0LN' }), true)
  assert.equal(matchStationToRecord(ST_HENENG, { station_id: 'heneng', station_name: '何能超充 · 胖东来时代广场' }), true)
  assert.equal(matchStationToRecord(ST_HENENG, { station_name: '未知站点', lng: 113.8245, lat: 34.0220 }), true)
  assert.equal(matchStationToRecord(ST_HENENG, { station_id: 'xpeng', station_name: '亨源通世纪广场' }), false)
})

test('getStationLockedBays 过滤已解决工单并提取实况封枪状态', () => {
  const reports = [
    { id: 1, bay_sealed: true, ticket_code: 'CL-1208-001', station_id: 'heneng', bay_id: 'D04', status: 'pending', dispatch_stage: 'OPEN', fault_labels: ['无法启动'] },
    { id: 2, ticket_code: 'CL-1208-002', station_id: 'heneng', bay_id: 'D02', status: 'resolved', dispatch_stage: 'RESOLVED', fault_labels: ['地锁失灵'] },
    { id: 3, ticket_code: 'CL-1208-003', station_id: 'xpeng', bay_id: 'D01', status: 'pending', dispatch_stage: 'OPEN', fault_labels: ['离线'] },
  ]
  const locked = getStationLockedBays(ST_HENENG, reports)
  assert.equal(locked.length, 1)
  assert.equal(locked[0].bayCode, 'DC-04')
  assert.equal(locked[0].ticketCode, 'CL-1208-001')
})

test('getStationLatestSurvey 优先审核入库记录并计算 S08 枪数 Diff', () => {
  const surveys = [
    { id: 10, survey_id: 'SV-1', station_id: 'heneng', status: 'REJECTED', dc_count: 20, ac_count: 0, s08_dc: 16, s08_ac: 0, photo_urls: ['/api/v1/surveys/SV-1/photos/0'] },
    { id: 11, survey_id: 'SV-2', station_id: 'heneng', status: 'SUBMITTED', dc_count: 17, ac_count: 2, s08_dc: 16, s08_ac: 2, photo_urls: ['/api/v1/surveys/SV-2/photos/0'] },
    { id: 12, survey_id: 'SV-3', station_id: 'heneng', status: 'APPROVED', dc_count: 18, ac_count: 2, s08_dc: 16, s08_ac: 2, photo_urls: ['/api/v1/surveys/SV-3/photos/0'] },
  ]
  const best = getStationLatestSurvey(ST_HENENG, surveys)
  assert.ok(best)
  assert.equal(best.isApproved, true)
  assert.equal(best.survey.survey_id, 'SV-3')
  assert.equal(best.photoUrl, '/api/v1/surveys/SV-3/photos/0')
  assert.equal(best.dcDiff, 2)
  assert.equal(best.acDiff, 0)
})

test('findRecommendedRerouteTarget 自动跳过本站与非公开站并推荐附近公开站', () => {
  const rec = findRecommendedRerouteTarget(ST_HENENG, [ST_HENENG, ST_PRIVATE, ST_XPENG])
  assert.ok(rec)
  assert.equal(rec.station.id, ST_XPENG.id)
})

test('useMobileCollabState 实时响应 SSE 封枪、解封、改道回执与外业勘察事件', () => {
  const collab = useMobileCollabState()
  collab.applyLiveCollabEvent({
    name: 'fault.created',
    payload: {
      report: { id: 50, ticket_code: 'CL-1208-050', station_id: 'heneng', bay_id: 'D04', status: 'pending', dispatch_stage: 'OPEN' },
    },
  })
  assert.equal(collab.openFaultReports.value.length, 1)

  collab.applyLiveCollabEvent({
    name: 'fault.updated',
    payload: {
      report: { id: 50, ticket_code: 'CL-1208-050', station_id: 'heneng', bay_id: 'D04', status: 'resolved', dispatch_stage: 'RESOLVED' },
    },
  })
  assert.equal(collab.openFaultReports.value.length, 0)

  collab.applyLiveCollabEvent({
    name: 'dispatch.pushed',
    payload: {
      dispatch: { id: 3, active: true, from_station: '何能超充', to_station: '亨源通', voucher_yuan: 8 },
    },
  })
  assert.equal(collab.activeDispatch.value.active, true)

  collab.applyLiveCollabEvent({
    name: 'survey.created',
    payload: {
      survey: { id: 7, survey_id: 'SV-1208-007', station_id: 'heneng', status: 'SUBMITTED', photo_urls: ['/api/v1/surveys/SV-1208-007/photos/0'] },
    },
  })
  assert.equal(collab.fieldSurveys.value.length, 1)

  collab.applyLiveCollabEvent({
    name: 'bay_lock.created',
    payload: {
      bay_lock: { id: 19, lock_code: 'LK-1208-019', station_id: 'heneng', bay_id: 'D02', plate: '豫K·D89201', status: 'ACTIVE' },
    },
  })
  assert.equal(collab.bayLocks.value.length, 1)
  assert.equal(getStationOwnerLockedBays(ST_HENENG, collab.bayLocks.value)[0].bayCode, 'DC-02')

  collab.applyLiveCollabEvent({
    name: 'bay_lock.updated',
    payload: {
      bay_lock: { id: 19, lock_code: 'LK-1208-019', station_id: 'heneng', bay_id: 'D02', plate: '豫K·D89201', status: 'RELEASED' },
    },
  })
  assert.equal(getStationOwnerLockedBays(ST_HENENG, collab.bayLocks.value).length, 0)
})

test('重复进入工作台保留空列表引用，服务端清空时仍移除旧记录', async (t) => {
  let items = []
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items, history: [] }))
  const collab = useMobileCollabState()
  const lists = [collab.openFaultReports, collab.fieldSurveys, collab.bayLocks]
  const initial = lists.map(list => list.value)
  await collab.refreshCollabState()
  lists.forEach((list, index) => assert.equal(list.value, initial[index]))

  items = [{ id: 1, status: 'ACTIVE' }]
  await collab.refreshCollabState()
  for (const list of lists) assert.equal(list.value.length, 1)
  items = []
  await collab.refreshCollabState()
  for (const list of lists) assert.deepEqual(list.value, [])
})

test('刷新期间保留新收到的报错和勘察，并防止旧快照恢复已删除或释放的记录', async (t) => {
  const responses = new Map()
  t.mock.method(globalThis, 'fetch', url => new Promise(resolve => {
    responses.set(String(url).split('?')[0], body => resolve(Response.json(body)))
  }))
  const collab = useMobileCollabState()
  const refresh = collab.refreshCollabState()
  const newReport = { id: 3, severity: 'high', status: 'pending' }
  const survey = { id: 4, status: 'SUBMITTED', photo_urls: ['/after.jpg'] }
  const releasedLock = { id: 5, status: 'RELEASED' }
  collab.applyLiveCollabEvent({ name: 'fault.created', payload: { report: newReport } })
  collab.applyLiveCollabEvent({ name: 'fault.deleted', payload: { id: '2' } })
  collab.applyLiveCollabEvent({ name: 'survey.returned', payload: { survey } })
  collab.applyLiveCollabEvent({ name: 'bay_lock.updated', payload: { bay_lock: releasedLock } })
  assert.deepEqual(collab.openFaultReports.value, [newReport])

  responses.get('/api/error-reports')({ items: [{ id: 2 }, { id: 1 }] })
  responses.get('/api/collab/dispatch')({ active: null })
  responses.get('/api/collab/surveys')({ items: [{ id: 4, status: 'DISPATCHED' }] })
  responses.get('/api/collab/bay-locks')({ items: [{ id: 5, status: 'ACTIVE' }] })
  await refresh

  assert.deepEqual(collab.openFaultReports.value, [newReport, { id: 1 }])
  assert.deepEqual(collab.fieldSurveys.value, [survey])
  assert.deepEqual(collab.bayLocks.value, [releasedLock])
})

test('computeSmartStationRecommendations 按策略对真实公开站点评分并避开来源站与非公开站', () => {
  const ranked = computeSmartStationRecommendations([ST_HENENG, ST_PRIVATE, ST_XPENG], {
    strategy: 'fastest',
    fromStation: ST_HENENG,
    limit: 3,
  })
  assert.equal(ranked.length, 1)
  assert.equal(ranked[0].station.id, ST_XPENG.id)
  assert.ok(ranked[0].score >= 42 && ranked[0].score <= 99)
})
