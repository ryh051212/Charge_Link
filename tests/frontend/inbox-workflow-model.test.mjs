import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  buildOpsToSitingJumpPayload,
  classifyThreeStageStatus,
  computeOverdueState,
  computeStationExceptionPriority,
  DEMO_GUIDED_STEPS,
  parseRetrofitReviewList,
  removeRetrofitReviewItem,
  resolveExplicitTimestampMs,
  shouldRecommendRetrofitReview,
  summarizeThreeStageCounts,
  toggleRetrofitReviewItem,
} from '../../frontend/src/features/inbox/models/inboxWorkflowModel.js'
import {
  buildInboxStations,
  computeInboxStationSnapshot,
  filterAndSortInboxSnapshots,
} from '../../frontend/src/features/inbox/models/stationInboxModel.js'

test('异常置顶排序：全站封停 > 单枪故障 > 高频报错 > 占位 > 正常站，并输出准确状态色标', () => {
  const mkSnap = (id, patch = {}) => ({
    station: { id, name: `站-${id}`, address: '魏都区', kindLabel: '快充', totalGuns: 10 },
    bays: Array.from({ length: 10 }, (_, i) => ({ no: String(i + 1).padStart(2, '0'), bayCode: `DC-${i + 1}`, st: 'idle', plate: '', err: '', note: '' })),
    reps: [],
    fault: 0,
    unverifiedFaults: 0,
    uploadIssues: 0,
    blocked: 0,
    queue: 0,
    idle: 10,
    unread: 0,
    fullStationSealed: false,
    stationClosed: false,
    ...patch,
  })

  const normal = mkSnap('normal')
  const blocked = mkSnap('blocked', { blocked: 1 })
  const highFreq = mkSnap('high_freq', {
    reps: [
      { id: 'R1', status: 'unread' },
      { id: 'R2', status: 'pending' },
    ],
  })
  const fault = mkSnap('fault', {
    fault: 2,
    reps: [{ id: 'R3', status: 'pending' }],
  })
  const fullSealed = mkSnap('full_sealed', {
    fullStationSealed: true,
    fault: 10,
    idle: 0,
    reps: [{ id: 'R4', status: 'unread' }],
  })

  const sorted = filterAndSortInboxSnapshots(
    [normal, blocked, highFreq, fault, fullSealed],
    { channel: 'all', sort: 'fault' },
  )
  assert.deepEqual(
    sorted.map(s => s.station.id),
    ['full_sealed', 'fault', 'high_freq', 'blocked', 'normal'],
  )

  assert.equal(computeStationExceptionPriority(fullSealed).badgeTone, 'danger')
  assert.equal(computeStationExceptionPriority(highFreq).isHighFreqReport, true)
  assert.equal(computeStationExceptionPriority(highFreq).badgeTone, 'danger')
  assert.equal(computeStationExceptionPriority(blocked).badgeTone, 'warn')
  assert.equal(computeStationExceptionPriority(normal).badgeTone, 'ok')
})

test('三段式状态归类：待派单 → 处理中 → 待核验 / 已闭环，同时兼容工单与回传记录', () => {
  const cases = [
    // 协同工单
    [{ id: 'T1', status: '待接单' }, 'to_dispatch', 'to_dispatch'],
    [{ id: 'T2', status: '已接单' }, 'in_progress', 'in_progress'],
    [{ id: 'T3', status: '待验收' }, 'review_or_closed', 'awaiting_verify'],
    [{ id: 'T4', status: '已完成' }, 'review_or_closed', 'closed'],
    // 移动端报错单
    [{ id: 'R1', status: 'unread', raw: { backend: { dispatch_stage: 'OPEN' } } }, 'to_dispatch', 'to_dispatch'],
    [{ id: 'R2', status: 'pending', raw: { backend: { dispatch_stage: 'ACKED' } } }, 'to_dispatch', 'to_dispatch'],
    [{ id: 'R3', status: 'awaiting', raw: { backend: { dispatch_stage: 'DISPATCHED' } } }, 'in_progress', 'in_progress'],
    [
      {
        id: 'R4',
        status: 'pending',
        flags: ['待验收'],
        raw: { backend: { dispatch_stage: 'DISPATCHED', repair_submitted_at: '2026-12-20T09:00:00Z' } },
      },
      'review_or_closed',
      'awaiting_verify',
    ],
    [{ id: 'R5', status: 'closed', raw: { backend: { dispatch_stage: 'RESOLVED' } } }, 'review_or_closed', 'closed'],
  ]

  for (const [item, expectedStage, expectedSub] of cases) {
    const res = classifyThreeStageStatus(item)
    assert.equal(res.stage, expectedStage, `${item.id} stage mismatch`)
    assert.equal(res.subStage, expectedSub, `${item.id} subStage mismatch`)
  }

  const summary = summarizeThreeStageCounts(cases.map(c => c[0]))
  assert.equal(summary.all, 9)
  assert.equal(summary.to_dispatch, 3)
  assert.equal(summary.in_progress, 2)
  assert.equal(summary.review_or_closed, 4)
  assert.equal(summary.awaiting_verify, 2)
  assert.equal(summary.closed, 2)
})

test('超时未处理空值保护：缺时间戳或模糊时钟严格保留 null 并跳过，不编造时间', () => {
  const nowMs = Date.parse('2026-12-20T10:00:00Z')

  // 缺失时间戳或仅 HH:MM 模糊时钟
  const missing = computeOverdueState({ id: 'R-NO-TS', status: 'unread', recvAt: '09:10' }, { nowMs })
  assert.equal(missing.hasTimestamp, false)
  assert.equal(missing.elapsedMinutes, null)
  assert.equal(missing.overdueMinutes, null)
  assert.equal(missing.isOverdue, false)
  assert.equal(resolveExplicitTimestampMs({ recvAt: '09:10' }), null)

  // 高危 / 封枪：20 分钟即触发超时
  const highOverdue = computeOverdueState(
    { id: 'R-HIGH', status: 'unread', prio: 'high', createdAt: '2026-12-20T09:25:00Z' },
    { nowMs },
  )
  assert.equal(highOverdue.hasTimestamp, true)
  assert.equal(highOverdue.elapsedMinutes, 35)
  assert.equal(highOverdue.isOverdue, true)
  assert.equal(highOverdue.overdueMinutes, 15)
  assert.equal(highOverdue.tone, 'danger')
  assert.match(highOverdue.label, /超时未处理/)

  // 常规单 35 分钟未超 60 分钟阈值
  const normalWithin = computeOverdueState(
    { id: 'R-NORM', status: 'pending', prio: 'mid', createdAt: '2026-12-20T09:25:00Z' },
    { nowMs },
  )
  assert.equal(normalWithin.isOverdue, false)
  assert.equal(normalWithin.overdueMinutes, null)

  // 已闭环单即使时间很久也不计超时
  const closedOld = computeOverdueState(
    { id: 'R-CLOSED', status: 'closed', prio: 'high', createdAt: '2026-12-19T01:00:00Z' },
    { nowMs },
  )
  assert.equal(closedOld.isOverdue, false)
  assert.equal(closedOld.elapsedMinutes, null)
})

test('运维 → 选址改造/扩容复核名单：推荐判定、增删持久化解析与跳转载荷', () => {
  const adviceLow = shouldRecommendRetrofitReview({
    faultCount: 1,
    openReportCount: 2,
    reliabilityEquipment: 72.4,
    reliabilityLongFactor: 0.85,
  })
  assert.equal(adviceLow.recommended, true)
  assert.equal(adviceLow.reasons.length, 4)

  const adviceHealthy = shouldRecommendRetrofitReview({
    faultCount: 0,
    openReportCount: 0,
    reliabilityEquipment: 95,
    reliabilityLongFactor: 1,
  })
  assert.equal(adviceHealthy.recommended, false)

  // 切换加入与移出
  const addRes = toggleRetrofitReviewItem([], {
    stationId: 'st_01',
    stationName: '何能超充站',
    coordinates: [113.8244, 34.0219],
    reason: adviceLow.summary,
    reliabilityEquipment: 72.4,
  }, { nowIso: '2026-12-20T10:00:00Z' })
  assert.equal(addRes.added, true)
  assert.equal(addRes.list.length, 1)
  assert.equal(addRes.list[0].stationId, 'st_01')

  // JSON 往返与脏数据容错
  const restored = parseRetrofitReviewList(JSON.stringify(addRes.list))
  assert.equal(restored.length, 1)
  assert.deepEqual(restored[0].coordinates, [113.8244, 34.0219])
  assert.deepEqual(parseRetrofitReviewList('{broken json'), [])

  // 再次切换移出 + removeRetrofitReviewItem
  const toggleOff = toggleRetrofitReviewItem(restored, { stationId: 'st_01' })
  assert.equal(toggleOff.added, false)
  assert.equal(toggleOff.list.length, 0)
  assert.equal(removeRetrofitReviewItem(restored, 'st_01').length, 0)

  // 跳转载荷符合 useSiteWorkspace.handleJumpToSitingWithParams 契约
  const payload = buildOpsToSitingJumpPayload(
    { id: 'st_01', name: '何能超充站', lng: 113.8244, lat: 34.0219 },
    { reason: '高频报错' },
  )
  assert.equal(payload.source, 'ops_retrofit')
  assert.equal(payload.focusStationId, 'st_01')
  assert.deepEqual(payload.coordinates, [113.8244, 34.0219])
})

test('演练模式 3 步演示流程与视图瘦身静态契约核验', () => {
  assert.equal(DEMO_GUIDED_STEPS.length, 3)
  assert.deepEqual(DEMO_GUIDED_STEPS.map(s => s.step), [1, 2, 3])

  const stateSrc = readFileSync(
    new URL('../../frontend/src/features/inbox/composables/useStationInboxState.js', import.meta.url),
    'utf8',
  )
  assert.match(stateSrc, /const gridMode = ref\('split'\)/)
  assert.match(stateSrc, /function runDemoStep1FaultSeal/)
  assert.match(stateSrc, /function runDemoStep2InspectService/)
  assert.match(stateSrc, /function runDemoStep3ReceiptRestore/)

  const kpiSrc = readFileSync(
    new URL('../../frontend/src/features/inbox/components/InboxKpiStrip.vue', import.meta.url),
    'utf8',
  )
  assert.match(kpiSrc, /演练模式/)
  assert.match(kpiSrc, /DEMO_GUIDED_STEPS/)

  const siteLeftSrc = readFileSync(
    new URL('../../frontend/src/features/sites/components/SiteLeftIsland.vue', import.meta.url),
    'utf8',
  )
  assert.match(siteLeftSrc, /useRetrofitReviewList/)
  assert.match(siteLeftSrc, /改造复核/)

  // 确认真实站点快照在经 buildInboxStations + computeInboxStationSnapshot 后仍可正常被异常优先排序
  const stations = buildInboxStations([
    { id: 's1', name: 'A站', lng: 113.82, lat: 34.02, dcGuns: 6, gunCount: 6, publicAccess: true },
    { id: 's2', name: 'B站', lng: 113.83, lat: 34.03, dcGuns: 6, gunCount: 6, publicAccess: true },
  ])
  const snap1 = computeInboxStationSnapshot(stations[0], { dayType: 'weekday', activeHour: 10 })
  const snap2 = computeInboxStationSnapshot(stations[1], {
    dayType: 'weekday',
    activeHour: 10,
    bayOverridesByStation: { s2: { '01': { st: 'fault', err: '演练封枪', rec: 'DEMO-1' } } },
  })
  const ranked = filterAndSortInboxSnapshots([snap1, snap2], { channel: 'all', sort: 'fault' })
  assert.equal(ranked[0].station.id, 's2')
})
