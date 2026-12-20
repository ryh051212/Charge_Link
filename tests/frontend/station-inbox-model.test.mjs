import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildBayConditionMeta,
  buildBayOverridesFor3D,
  buildDonutSegments,
  buildInboxPlots,
  buildInboxRecords,
  buildInboxStations,
  buildInboxTasks,
  buildShiftSummaryText,
  buildStationMicroBar,
  classifyInboxTriageBucket,
  collectInboxRecordsForCleanup,
  computeFiveHourArrivals,
  computeInboxStationSnapshot,
  computeRoundedPercents,
  DEFAULT_FENCE_MAX_OFFSET,
  filterAndSortInboxSnapshots,
  findNearestIdleReliefStation,
  getSenderInitial,
  getUrgentNoChargeRecords,
  INBOX_BAY_ACTIONS,
  INBOX_BRIDGE_MODULE,
  INBOX_NAV_CHANNELS,
  INBOX_RAIL_MODULES,
  isActiveBackendErrorReport,
  OWNER_REPORT_GATE,
  resolveBayNoInBays,
} from '../../frontend/src/features/inbox/models/stationInboxModel.js'
import {
  classifyStationVisualScene,
  computeStationSatelliteTile,
  resolveStationVisualCover,
} from '../../frontend/src/features/inbox/models/stationCoverMatcher.js'
import { buildLiveChargingStations3D } from '../../frontend/src/features/map/models/city3dStations.js'

const SAMPLE_STATIONS = [
  {
    id: 'st_heneng',
    name: '玖行能源汽车充电站(何能超充)',
    address: '魏都区七一路时代广场',
    lng: 113.8244,
    lat: 34.0219,
    dcGuns: 12,
    acGuns: 0,
    gunCount: 12,
    dcGunRatedKw: 120,
    maxGunPowerKw: 240,
    installedPowerKw: 480,
    publicAccess: true,
    openingHours: '00:00-24:00',
    availabilityRate: 0.92,
    statusKey: 'available',
  },
  {
    id: 'st_xpeng',
    name: '小鹏超充(亨源通世纪广场站)',
    address: '魏都区建安大道',
    lng: 113.8478,
    lat: 34.0297,
    dcGuns: 8,
    acGuns: 2,
    gunCount: 10,
    dcGunRatedKw: 180,
    acGunRatedKw: 7,
    maxGunPowerKw: 360,
    installedPowerKw: 600,
    publicAccess: true,
    openingHours: '00:00-24:00',
    availabilityRate: 0.95,
    statusKey: 'available',
  },
]

test('buildInboxStations 与 buildInboxRecords 融合真实站点与后端报错单/锁桩/勘察', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  assert.equal(stations.length, 2)
  assert.equal(stations[0].kindLabel, '超充')
  assert.equal(stations[0].totalGuns, 12)

  const records = buildInboxRecords({
    stations,
    errorReports: [
      {
        id: 101,
        ticket_code: 'CL-1209-001',
        station_id: 'st_heneng',
        station_name: '玖行能源汽车充电站(何能超充)',
        bay_id: 'D03',
        category: 'device_fault',
        severity: 'high',
        status: 'pending',
        dispatch_stage: 'OPEN',
        is_read: false,
        fault_labels: ['枪头线缆破损'],
        photo_urls: ['/before.jpg'],
        after_photo_urls: ['/after.jpg'],
        created_at: '2026-12-09T02:15:00Z',
      },
    ],
    bayLocks: [
      {
        id: 21,
        lock_code: 'LK-1209-001',
        station_id: 'st_xpeng',
        bay_id: 'D02',
        plate: '豫K·D81203',
        remain_min: 15,
        status: 'ACTIVE',
      },
    ],
    fieldSurveys: [
      {
        id: 7,
        survey_id: 'SV-1209-001',
        station_id: 'st_heneng',
        status: 'APPROVED',
        dc_count: 12,
        ac_count: 0,
        s08_dc: 12,
        s08_ac: 0,
        photo_urls: ['/api/v1/surveys/SV-1209-001/photos/0'],
      },
    ],
  })

  assert.equal(records.length, 3)
  const fault = records.find(record => record.sourceKind === 'backend_fault')
  assert.deepEqual(fault.shots.map(shot => [shot.label, shot.src]), [
    ['现场实拍 1', '/before.jpg'],
    ['修后实拍 1', '/after.jpg'],
  ])

  const snapHeneng = computeInboxStationSnapshot(stations[0], {
    dayType: 'weekday',
    activeHour: 10,
    records,
    fieldSurveys: [
      {
        id: 7,
        survey_id: 'SV-1209-001',
        station_id: 'st_heneng',
        status: 'APPROVED',
        photo_urls: ['/api/v1/surveys/SV-1209-001/photos/0'],
      },
    ],
  })

  assert.equal(snapHeneng.bays.length, 12)
  const bay03 = snapHeneng.bays.find(b => b.no === '03')
  const baseline = computeInboxStationSnapshot(stations[0], { dayType: 'weekday', activeHour: 10 })
  assert.equal(bay03?.st, baseline.bays.find(b => b.no === '03')?.st)
  assert.equal(bay03?.rec, 'CL-1209-001')
  const confirmed = records.map(record => record.id === 'CL-1209-001'
    ? { ...record, raw: { ...record.raw, backend: { ...record.raw.backend, bay_sealed: true } } }
    : record)
  const snapConfirmed = computeInboxStationSnapshot(stations[0], { dayType: 'weekday', activeHour: 10, records: confirmed })
  assert.equal(snapConfirmed.bays.find(b => b.no === '03')?.st, 'fault')
  assert.equal(snapHeneng.cover?.src, '/api/v1/surveys/SV-1209-001/photos/0')

  const snapXpeng = computeInboxStationSnapshot(stations[1], {
    dayType: 'weekday',
    activeHour: 10,
    records,
  })
  const bay02 = snapXpeng.bays.find(b => b.no === '02')
  assert.equal(bay02?.st, 'locked')

  // 排序与筛选：故障站排首位
  const sorted = filterAndSortInboxSnapshots([snapXpeng, snapConfirmed], { channel: 'all', sort: 'fault' })
  assert.equal(sorted[0].station.id, 'st_heneng')
})

test('buildBayOverridesFor3D 将回传台人工修正同步至真实 3D 沙盘逐枪状态', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const snap = computeInboxStationSnapshot(stations[0], {
    dayType: 'weekday',
    activeHour: 10,
    bayOverridesByStation: {
      st_heneng: {
        '05': { st: 'fault', err: '人工封枪核验', rec: 'SIM-01' },
      },
    },
  })

  const overrides3D = buildBayOverridesFor3D({ st_heneng: snap })
  assert.equal(overrides3D.st_heneng['DC-05'].state, 'fault')

  const result3D = buildLiveChargingStations3D({
    stations,
    dayType: 'weekday',
    activeHour: 10,
    selectedStationId: 'st_heneng',
    bayOverridesByStation: overrides3D,
  })
  const bay5 = result3D.details.find(d => d.stationId === 'st_heneng' && d.bayCode === 'DC-05')
  assert.ok(bay5)
  assert.equal(bay5.bayState, 'locked')
})

test('buildBayConditionMeta 与 buildInboxTasks 正确处理门槛与后端任务聚合', () => {
  const condBelow = buildBayConditionMeta({ st: 'blocked' }, 0)
  assert.equal(condBelow.tone, 'warn')
  assert.ok(condBelow.badge.includes(`0/${OWNER_REPORT_GATE}`))

  const condReady = buildBayConditionMeta({ st: 'blocked' }, 3)
  assert.equal(condReady.tone, 'ready')

  const stations = buildInboxStations(SAMPLE_STATIONS)
  const tasks = buildInboxTasks({
    stations,
    dispatchHistory: [{ id: 1, ticket_ref: 'DS-01', active: true, from_station: '何能超充', to_station: '小鹏超充', save_min: 12 }],
    fieldSurveys: [{ id: 2, survey_id: 'SV-02', station_id: 'st_xpeng', status: 'SUBMITTED', dc_count: 8, ac_count: 2 }],
    localTasks: [{ id: 'WO-01', to: 'ops', stationId: 'st_heneng', stationName: '何能超充', bay: '03', title: '检修', source: 'CL-1', who: '李工', due: '16:30', status: '待接单' }],
  })
  assert.equal(tasks.length, 3)
  assert.equal(tasks[0].id, 'WO-01')
  assert.equal(tasks[1].id, 'DS-01')
  assert.equal(tasks[2].id, 'SV-02')
})

test('工单精确追踪枪位，交直流编号不混用，异常编号不猜测', () => {
  const bays = [{ no: '01', bayCode: 'DC-01' }, { no: '02', bayCode: 'AC-01' }]
  const strict = { exactOnly: true }
  assert.equal(resolveBayNoInBays(bays, 'A1', strict), '02')
  assert.equal(resolveBayNoInBays(bays, 'DC-01', strict), '01')
  assert.equal(resolveBayNoInBays(bays, '2', strict), '02')
  for (const raw of ['AC-02', '全站', '现场', '无效-01', null]) {
    assert.equal(resolveBayNoInBays(bays, raw, strict), '')
  }
  assert.equal(resolveBayNoInBays(bays, '枪位2'), '02')
})

test('同编号通知独立追踪，区分推送与截止、结束与车主选择', () => {
  const stations = [
    { id: 'east', name: '文峰广场东区' },
    { id: 'west', name: '文峰广场西区' },
    { id: 'main', name: '文峰广场' },
  ]
  const base = {
    ticket_ref: 'SSE-5856', from_station: '文峰广场', to_station: '文峰广场东区',
    active: false, pushed_at: '19:58', reason: '通知原文', bay_id: 'AC-01',
  }
  const [first, second, decision, survey] = buildInboxTasks({
    stations,
    dispatchHistory: [
      { ...base, id: 11 },
      { ...base, id: 12, from_station: '文峰', active: true, to_station: '文峰' },
      { ...base, id: 13, dispatch_kind: 'ARRIVAL_DECISION', linked_task_id: 'ER-1',
        chosen_option: 'transfer', driver_ack: { acked_at: '20:10' }, decision_payload: { notice: '到站说明' } },
    ],
    fieldSurveys: [{ id: 1, dc_count: 0, ac_count: null, updated_at: '20:01' }],
  })
  assert.notEqual(first.key, second.key)
  assert.equal(first.stationId, 'main')
  assert.equal(first.destinationId, 'east')
  assert.equal(first.title, '通知原文')
  assert.equal(first.pushedAt, '19:58')
  assert.equal(first.due, undefined)
  assert.equal(first.who, '未收到回执')
  assert.equal(second.who, '待车主确认')
  assert.equal(second.stationId, '')
  assert.equal(second.destination, '')
  assert.equal(decision.source, 'ER-1')
  assert.equal(decision.who, '前往邻站')
  assert.equal(decision.ackedAt, '20:10')
  assert.match(decision.title, /到站说明/)
  assert.equal(survey.source, 'SV-1')
  assert.equal(survey.updatedAt, '20:01')
  assert.match(survey.title, /DC 0 .*AC —/)
})

test('v12 双图表计算（5小时柱状图、空心环形图）、9 频道筛选与最近空闲站分流推荐', () => {
  assert.equal(INBOX_NAV_CHANNELS.length, 9)
  assert.ok(INBOX_NAV_CHANNELS.some(ch => ch.id === 'abnormal'))
  assert.ok(INBOX_NAV_CHANNELS.some(ch => ch.id === 'needmore'))
  assert.equal(getSenderInitial('车主 豫K·A90331', 'owner'), '车')
  assert.equal(getSenderInitial('移动端模拟 · 王工', 'ops'), '王')

  const stations = buildInboxStations(SAMPLE_STATIONS)
  const snapHeneng = computeInboxStationSnapshot(stations[0], { dayType: 'weekday', activeHour: 14 })
  const snapXpeng = computeInboxStationSnapshot(stations[1], { dayType: 'weekday', activeHour: 14 })

  const arrivals = computeFiveHourArrivals(snapHeneng, { dayType: 'weekday', baseHour: 14, hourOffset: 1 })
  assert.equal(arrivals.slots.length, 5)
  assert.equal(arrivals.slots[4].hour, 15)
  assert.equal(arrivals.slots[4].isNow, true)
  assert.ok(arrivals.totalCars >= 5)

  const donut = buildDonutSegments(snapHeneng.bays)
  assert.equal(donut.total, 12)
  assert.equal(donut.segments.reduce((acc, s) => acc + s.count, 0), 12)
  assert.ok(donut.segments.every(s => s.arcLen >= 2 && s.pct >= 0))

  // 若何能站存在排队，且小鹏站健康空闲，则应推荐小鹏站作为 2D 分流飞线目标
  const relief = findNearestIdleReliefStation(
    snapHeneng.station,
    [
      { ...snapHeneng, fault: 1, queue: 2 },
      { ...snapXpeng, fault: 0, queue: 0, idle: 5 },
    ],
  )
  assert.equal(relief?.station.id, 'st_xpeng')
  assert.ok(relief.distanceM > 100)
})

test('v13 六模块常量、最大余数法环形图 100% 精确合计与 5 小时中值刻度', () => {
  assert.equal(INBOX_RAIL_MODULES.length, 5)
  assert.deepEqual(INBOX_RAIL_MODULES.map(m => m.id), ['stations', 'triage', 'tasks', 'plots', 'review'])
  assert.equal(INBOX_BRIDGE_MODULE.id, 'bridge')

  const p1 = computeRoundedPercents([1, 1, 1])
  assert.equal(p1.reduce((a, b) => a + b, 0), 100)
  assert.deepEqual(p1, [34, 33, 33])

  const p2 = computeRoundedPercents([7, 3, 2, 1])
  assert.equal(p2.reduce((a, b) => a + b, 0), 100)

  assert.deepEqual(computeRoundedPercents([0, 0]), [0, 0])

  const stations = buildInboxStations(SAMPLE_STATIONS)
  const snapHeneng = computeInboxStationSnapshot(stations[0], { dayType: 'weekday', activeHour: 14 })
  const donut = buildDonutSegments(snapHeneng.bays)
  assert.equal(donut.segments.reduce((acc, s) => acc + s.pct, 0), 100)

  const arrivals = computeFiveHourArrivals(snapHeneng, { dayType: 'weekday', baseHour: 14, hourOffset: 0 })
  assert.equal(arrivals.midVal, Math.round(arrivals.domainMax / 2))
})

test('v13 单色微缩枪位条、不能充电紧急列表、候选地块围栏核验、交接摘要与正交阶段筛选', () => {
  const smallBays = [
    { no: '01', st: 'idle' },
    { no: '02', st: 'charging' },
    { no: '03', st: 'fault', err: '枪头故障' },
  ]
  const smallCells = buildStationMicroBar(smallBays, 16)
  assert.equal(smallCells.length, 3)
  assert.deepEqual(smallCells.map(c => c.kind), ['idle', 'busy', 'err'])

  // 超过 16 枪的大站自动等比压缩至 16 槽且完整保留报错枪位
  const largeBays = Array.from({ length: 24 }, (_, idx) => ({
    no: String(idx + 1).padStart(2, '0'),
    st: idx < 2 ? 'fault' : (idx < 12 ? 'idle' : 'charging'),
    err: idx < 2 ? '急停触发' : '',
  }))
  const largeCells = buildStationMicroBar(largeBays, 16)
  assert.equal(largeCells.length, 16)
  assert.equal(largeCells.filter(c => c.kind === 'err').length, 2)

  // 不能充电紧急列表：按站:枪去重并过滤已闭环与锁桩/修好单
  const urgent = getUrgentNoChargeRecords([
    { id: 'R1', stationId: 'st_heneng', bayNo: '03', status: 'pending', prio: 'high', recvAt: '10:02', raw: { event: 'fault.reported' }, title: '枪头线缆破损' },
    { id: 'R2', stationId: 'st_heneng', bayNo: '03', status: 'pending', prio: 'normal', recvAt: '10:01', raw: { event: 'fault.reported' }, title: '重复报错' },
    { id: 'R3', stationId: 'st_xpeng', bayNo: '01', status: 'pending', prio: 'normal', recvAt: '10:00', raw: { event: 'bay_lock.created' }, title: '预约锁桩' },
    { id: 'R4', stationId: 'st_xpeng', bayNo: '02', status: 'closed', prio: 'high', recvAt: '10:03', raw: { event: 'fault.reported' }, title: '已关闭故障' },
  ])
  assert.equal(urgent.length, 1)
  assert.equal(urgent[0].id, 'R1')

  // 候选地块围栏漂移阈值动态判定
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const plots = buildInboxPlots({
    stations,
    fenceMaxOffset: DEFAULT_FENCE_MAX_OFFSET,
    fieldSurveys: [
      { survey_id: 'SV-OK', station_id: 'st_heneng', status: 'SUBMITTED', spatial_snapshot: { gps_offset_m: 12 }, dc_count: 10, ac_count: 2 },
      { survey_id: 'SV-DRIFT', station_id: 'st_xpeng', status: 'SUBMITTED', spatial_snapshot: { gps_offset_m: 42 }, dc_count: 8, ac_count: 0 },
      { survey_id: 'SV-APPROVED', station_id: 'st_heneng', status: 'APPROVED', spatial_snapshot: { gps_offset_m: 6 }, dc_count: 12, ac_count: 0 },
    ],
  })
  assert.equal(plots.find(p => p.id === 'SV-OK')?.fenceStatus, 'in_fence')
  assert.equal(plots.find(p => p.id === 'SV-DRIFT')?.fenceStatus, 'drift_out')
  assert.equal(plots.find(p => p.id === 'SV-APPROVED')?.fenceStatus, 'adopted')

  // 交接班摘要使用真实站点数量而非硬编码 6 站
  const summary = buildShiftSummaryText({
    stationCount: 171,
    records: [{ id: 'R1', status: 'closed' }, { id: 'R2', status: 'pending', uploadIssue: { code: 'wrong_bay' }, title: '错报枪号' }],
    tasks: [{ id: 'T1', status: '待接单' }],
    lastSyncAt: '21:30',
  })
  assert.ok(summary.includes('全网 171 座实测站'))
  assert.ok(summary.includes('待纠错拦截 1 条'))
  assert.ok(summary.includes('未闭环协同工单 1 张'))

  // 自定义车主上报门槛与正交阶段筛选
  const customGate = buildBayConditionMeta({ st: 'blocked' }, 2, 2)
  assert.equal(customGate.tone, 'ready')
  assert.ok(customGate.badge.includes('2/2'))

  const snapA = computeInboxStationSnapshot(stations[0], {
    dayType: 'weekday',
    activeHour: 10,
    records: [{ id: 'R-NM', stationId: 'st_heneng', bayNo: '01', status: 'needmore', unread: false, raw: { event: 'owner.feedback' }, title: '缺清晰照片' }],
  })
  const snapB = computeInboxStationSnapshot(stations[1], { dayType: 'weekday', activeHour: 10 })
  const stageOnly = filterAndSortInboxSnapshots([snapA, snapB], { channel: 'all', stageFilter: 'needmore' })
  assert.equal(stageOnly.length, 1)
  assert.equal(stageOnly[0].station.id, 'st_heneng')
})

test('stationCoverMatcher 按真实物理属性匹配写实封面并精确计算 Zoom 17 卫星瓦片靶心', () => {
  const undergroundSt = {
    id: 'st_ug',
    name: '世纪广场地库极充站',
    address: '魏都区地下停车场B1',
    placementType: 'underground_or_indoor',
    hostBuildingName: '亨源通世纪广场',
    totalGuns: 12,
    maxKw: 240,
    lng: 113.8478,
    lat: 34.0297,
  }
  const bigHubSt = {
    id: 'st_big',
    name: '京能汽车充电站(得瑞充电站)',
    address: '魏都区主干道旁',
    totalGuns: 82,
    maxKw: 120,
    lng: 113.8244,
    lat: 34.0219,
  }
  const communitySt = {
    id: 'st_comm',
    name: '金石国际花园小区慢充站',
    address: '魏都区金石国际小区',
    dcGuns: 0,
    acGuns: 8,
    totalGuns: 8,
    lng: 113.8312,
    lat: 34.0315,
  }

  assert.equal(classifyStationVisualScene(undergroundSt).key, 'underground')
  assert.equal(classifyStationVisualScene(bigHubSt).key, 'large_hub')
  assert.equal(classifyStationVisualScene(communitySt).key, 'community_topdown')

  const mockImgs = {
    underground: '/img/ug.jpg',
    large_hub: '/img/hub.jpg',
    super_plaza: '/img/super.jpg',
    roadside_canopy: '/img/road.jpg',
    community_topdown: '/img/comm.jpg',
  }

  const b2FloorSt = {
    id: 'ST-B2',
    name: '容新智充汽车充电站(金汇广场负二楼充电站胖东来门口)',
    address: '金汇广场地下车库',
    totalGuns: 6,
    maxKw: 120,
    lng: 113.8262,
    lat: 34.0412,
  }
  assert.equal(classifyStationVisualScene(b2FloorSt).key, 'underground')

  // 夜间时段：室内地库保持 indoor 光照，室外大型枢纽切至 night 光学氛围
  const ugNight = resolveStationVisualCover(undergroundSt, { activeHour: 22, sceneImages: mockImgs })
  assert.equal(ugNight.src, '/img/ug.jpg')
  assert.equal(ugNight.lightingMode, 'indoor')
  assert.ok(ugNight.dataChip.includes('地库'))

  const hubNight = resolveStationVisualCover(bigHubSt, { activeHour: 22, sceneImages: mockImgs })
  assert.equal(hubNight.src, '/img/hub.jpg')
  assert.equal(hubNight.lightingMode, 'night')

  // 真实卫星航拍模式：生成高德 GCJ-02 主瓦片 + Esri WGS84 兜底瓦片 + 合法靶心百分比
  const sat = computeStationSatelliteTile(bigHubSt.lng, bigHubSt.lat, { zoom: 17 })
  assert.ok(sat.primaryUrl.includes('is.autonavi.com/appmaptile?style=6'))
  assert.ok(sat.fallbackUrl.includes('World_Imagery/MapServer/tile/17'))
  assert.ok(sat.pinXPercent >= 16 && sat.pinXPercent <= 84)
  assert.ok(sat.pinYPercent >= 18 && sat.pinYPercent <= 82)

  const satCover = resolveStationVisualCover(bigHubSt, { coverMode: 'satellite', sceneImages: mockImgs })
  assert.equal(satCover.isSatellite, true)
  assert.equal(satCover.localFallbackSrc, '/img/hub.jpg')

  // 移动端实拍直传在 scene 模式下优先于匹配实景
  const uploaded = resolveStationVisualCover(bigHubSt, {
    uploadedCover: { src: '/api/v1/surveys/SV-1/photos/0', who: '周工' },
    sceneImages: mockImgs,
  })
  assert.equal(uploaded.source, 'uploaded')
  assert.equal(uploaded.src, '/api/v1/surveys/SV-1/photos/0')
})

test('仿真逻辑边界：暂停开放站车位应为 offline 而非空闲可锁，全站封控标记 fullStationSealed', () => {
  const stations = buildInboxStations([
    {
      id: 'st-paused',
      name: '测试暂停站',
      lng: 113.82,
      lat: 34.03,
      dcGuns: 6,
      acGuns: 0,
      maxGunPowerKw: 120,
      publicAccess: false,
      statusKey: 'unavailable',
      openingHours: '暂停开放',
    },
    {
      id: 'st-open-big',
      name: '测试公开大站',
      lng: 113.83,
      lat: 34.04,
      dcGuns: 12,
      acGuns: 0,
      maxGunPowerKw: 120,
      publicAccess: true,
      statusKey: 'available',
      openingHours: '00:00-24:00',
    },
  ])
  const pausedSnap = computeInboxStationSnapshot(stations[0], { activeHour: 10 })
  assert.equal(pausedSnap.stationClosed, true)
  assert.equal(pausedSnap.idle, 0)
  assert.equal(pausedSnap.offline, 6)

  const overrides = {}
  for (let i = 1; i <= 12; i += 1) {
    overrides[String(i).padStart(2, '0')] = { st: 'fault', err: '全站封停' }
  }
  const sealedSnap = computeInboxStationSnapshot(stations[1], {
    activeHour: 10,
    bayOverridesByStation: { 'st-open-big': overrides },
  })
  assert.equal(sealedSnap.fullStationSealed, true)
  assert.equal(sealedSnap.isOpen, false)
})

test('处理通过或恢复空闲时应收集并删除同枪位关联回传与后端报错记录', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const targetStation = stations[0]
  const records = buildInboxRecords({
    stations,
    errorReports: [
      {
        id: 101,
        ticket_code: 'CL-1211-101',
        station_id: targetStation.id,
        station_name: targetStation.name,
        bay_id: 'D04',
        status: 'pending',
        dispatch_stage: 'OPEN',
        description: '04 枪故障待检修',
      },
      {
        id: 102,
        ticket_code: 'CL-1211-102',
        station_id: targetStation.id,
        station_name: targetStation.name,
        bay_id: 'D02',
        status: 'resolved',
        dispatch_stage: 'RESOLVED',
        description: '已验收通过历史单',
      },
    ],
    bayLocks: [
      {
        id: 501,
        lock_code: 'LK-501',
        station_id: targetStation.id,
        station_name: targetStation.name,
        bay_id: '04',
        status: 'ACTIVE',
      },
    ],
    fieldSurveys: [
      {
        id: 88,
        survey_id: 'SV-88',
        station_id: targetStation.id,
        station_name: targetStation.name,
        status: 'SUBMITTED',
      },
    ],
  })

  assert.equal(isActiveBackendErrorReport({ status: 'pending', dispatch_stage: 'OPEN' }), true)
  assert.equal(isActiveBackendErrorReport({ status: 'resolved', dispatch_stage: 'RESOLVED' }), false)
  assert.equal(isActiveBackendErrorReport({ status: 'pending', dispatch_stage: 'RESOLVED' }), false)

  const cleanup = collectInboxRecordsForCleanup({
    records,
    stationId: targetStation.id,
    bayNo: '04',
    stations,
    backendReports: [
      { id: 101, station_id: targetStation.id, station_name: targetStation.name, bay_id: 'D04', status: 'pending' },
    ],
  })

  assert.deepEqual(cleanup.recordIds.sort(), ['CL-1211-101', 'LK-501'])
  assert.deepEqual(cleanup.backendFaultIds, ['101'])
  assert.deepEqual(cleanup.backendLockIds, ['LK-501'])
  assert.equal(cleanup.recordIds.includes('SV-88'), false)
})

test('充电枪锁止或维修完成后，处置台和三维详情不再沿用原来的电量和功率', () => {
  const [station] = buildInboxStations(SAMPLE_STATIONS)
  const baseline = computeInboxStationSnapshot(station, { activeHour: 10 })
  const charging = baseline.bays.find(bay => bay.st === 'charging' && bay.kw > 0)
  assert.ok(charging)
  for (const [event, state] of [['bay_lock.created', 'locked'], ['fault.repaired', 'fault']]) {
    const snapshot = computeInboxStationSnapshot(station, {
      activeHour: 10,
      records: [{ id: 'test', stationId: station.id, bayNo: charging.no, title: '现场回传', raw: { event } }],
    })
    const bay = snapshot.bays.find(item => item.no === charging.no)
    assert.equal(bay.st, state)
    assert.equal(bay.soc, null)
    assert.equal(bay.kw, 0)
  }
})

test('占位无需复核，预约释放独立于故障验收', () => {
  assert.deepEqual(INBOX_BAY_ACTIONS.blocked.map(a => a.key), ['dispatchClear', 'pushMoveOwner'])
  assert.deepEqual(INBOX_BAY_ACTIONS.fault.map(a => a.key), ['dispatchRepair'])
  assert.ok(INBOX_BAY_ACTIONS.locked.some(a => a.key === 'releaseLock'))
})

test('封枪仅凭现场照片不可解封，有修后实拍仍待人工验收', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const station = stations[0]
  for (const urls of [undefined, [], [' ', null], ['/after/1']]) {
    const records = buildInboxRecords({
      stations,
      errorReports: [{
        id: 1, station_id: station.id, station_name: station.name, bay_id: 'D01',
        status: 'processing', dispatch_stage: 'DISPATCHED', bay_sealed: true,
        photo_urls: ['/before/1'], after_photo_urls: urls, repair_note: '复测', repair_submitted_at: '2026-12-17',
      }],
    })
    const snap = computeInboxStationSnapshot(station, {
      records,
      bayOverridesByStation: { [station.id]: { '01': { st: 'idle', kw: 32 } } },
    })
    assert.equal(snap.bays[0].st, 'fault')
    assert.equal(snap.bays[0].kw, 0)
    assert.equal(records[0].actions.some(a => a.key === 'unseal'), urls?.[0] === '/after/1')
  }
})


test('D03 桩体故障先进入异常站点，确认封枪才影响可用枪位，闭环后移出', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const station = stations[0]
  const report = {
    id: 66, station_id: station.id, bay_id: 'D03', category: 'device_fault',
    reporter_role: 'owner', is_read: false, dispatch_stage: 'OPEN', bay_sealed: false,
  }
  const snapshot = (patch) => {
    const records = buildInboxRecords({ stations, errorReports: [{ ...report, ...patch }] })
    return computeInboxStationSnapshot(station, { records, activeHour: 10 })
  }
  const baseline = computeInboxStationSnapshot(station, { activeHour: 10 })
  const inChannel = (snap, channel) => filterAndSortInboxSnapshots([snap], { channel }).length
  assert.equal(inChannel(baseline, 'abnormal'), 0)
  for (const patch of [{}, { is_read: true, dispatch_stage: 'ACKED' }, { category: 'offline', dispatch_stage: 'DISPATCHED' }]) {
    const snap = snapshot(patch)
    assert.equal(snap.unverifiedFaults, 1)
    assert.equal(inChannel(snap, 'abnormal'), 1)
    assert.equal(inChannel(snap, 'fault'), 0)
    assert.equal(snap.bays[2].st, baseline.bays[2].st)
    assert.equal(snap.idle, baseline.idle)
  }
  const confirmed = snapshot({ bay_sealed: true })
  assert.equal(confirmed.unverifiedFaults, 0)
  assert.equal(inChannel(confirmed, 'abnormal'), 1)
  assert.equal(inChannel(confirmed, 'fault'), 1)
  assert.equal(confirmed.bays[2].st, 'fault')
  const feedback = snapshot({ category: 'price_issue' })
  assert.equal(feedback.unverifiedFaults, 0)
  assert.equal(inChannel(feedback, 'abnormal'), 1)
  assert.equal(inChannel(feedback, 'fault'), 0)
  for (const patch of [{ dispatch_stage: 'RESOLVED' }, { status: 'resolved' }]) {
    const snap = snapshot(patch)
    assert.equal(snap.unverifiedFaults, 0)
    assert.equal(inChannel(snap, 'abnormal'), 0)
  }
})

test('未闭环回传所属站必入问题总览，默认排在仅有现场异常的站点之前', () => {
  const [first, second] = buildInboxStations(SAMPLE_STATIONS)
  const base = computeInboxStationSnapshot(first, { activeHour: 10 })
  const faultOnly = { ...base, station: second, fault: 1 }
  const closed = { ...base, reps: [null, { status: 'closed' }] }
  const overview = snapshots => filterAndSortInboxSnapshots(snapshots, { channel: 'abnormal' })
  assert.deepEqual(overview([closed, faultOnly]), [faultOnly])
  for (const patch of [
    { unread: 1 }, { pending: 1 }, { needmore: 1 },
    { reps: [...closed.reps, { status: 'awaiting' }] },
  ]) {
    const open = { ...base, ...patch }
    assert.deepEqual(overview([faultOnly, open]), [open, faultOnly])
  }
})

test('车主故障、占位与普通反馈分开处理，来源不随受派角色改变', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const station = stations[0]
  const baseline = computeInboxStationSnapshot(station)
  for (const category of ['device_fault', 'offline', 'occupied', 'price_issue', 'location_error', 'other']) {
    const records = buildInboxRecords({ stations, errorReports: [{
      id: 42, category, bay_id: 'D01', station_id: station.id, station_name: station.name,
      reporter_role: 'owner', dispatch_stage: 'DISPATCHED', assignee_staff_id: 'ops',
    }] })
    const snap = computeInboxStationSnapshot(station, { records })
    assert.equal(records[0].role, 'owner')
    assert.equal(records[0].actions.some(a => a.key === 'seal'), ['device_fault', 'offline'].includes(category))
    assert.equal(snap.bays[0].st, category === 'occupied' ? 'blocked' : baseline.bays[0].st)
  }
})

test('回传处理单分桶：仅接收情况修复、勘察、其他售后与已解决，未解决现场故障/占位/锁桩归入右侧栏', () => {
  const stations = buildInboxStations(SAMPLE_STATIONS)
  const station = stations[0]
  const openFault = buildInboxRecords({
    stations,
    errorReports: [{ id: 101, category: 'device_fault', bay_id: 'D03', station_id: station.id, station_name: station.name, dispatch_stage: 'ACKED', bay_sealed: true }],
  })[0]
  const openOccupied = buildInboxRecords({
    stations,
    errorReports: [{ id: 102, category: 'occupied', bay_id: 'D02', station_id: station.id, station_name: station.name, dispatch_stage: 'OPEN' }],
  })[0]
  const repairReturn = buildInboxRecords({
    stations,
    errorReports: [{
      id: 103, category: 'device_fault', bay_id: 'D03', station_id: station.id, station_name: station.name,
      bay_sealed: true, repair_submitted_at: '2026-12-18T10:15:00Z', repair_note: '已更换地锁电机',
      after_photo_urls: ['/uploads/after.jpg'],
    }],
  })[0]
  const aftersales = buildInboxRecords({
    stations,
    errorReports: [{ id: 104, category: 'price_issue', bay_id: 'D01', station_id: station.id, station_name: station.name, dispatch_stage: 'OPEN' }],
  })[0]
  const survey = buildInboxRecords({
    stations,
    fieldSurveys: [{ id: 201, station_id: station.id, station_name: station.name, status: 'pending' }],
  })[0]
  const resolved = { ...openFault, id: 'CL-RESOLVED-1', status: 'closed' }

  assert.equal(classifyInboxTriageBucket(openFault), null)
  assert.equal(classifyInboxTriageBucket(openOccupied), null)
  assert.equal(classifyInboxTriageBucket(repairReturn), 'repair')
  assert.equal(classifyInboxTriageBucket(aftersales), 'aftersales')
  assert.equal(classifyInboxTriageBucket(survey), 'survey')
  assert.equal(classifyInboxTriageBucket(resolved), 'resolved')
})
