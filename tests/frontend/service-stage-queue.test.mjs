import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { buildServiceStageQueueSummary } from '../../frontend/src/features/service/models/serviceStageQueue.js'

function makeStation(id, name, { lng = 113.82, lat = 34.03, dcGuns = 8, acGuns = 4, statusKey = 'available', publicAccess = true } = {}) {
  return {
    id,
    name,
    lng,
    lat,
    dcGuns,
    acGuns,
    gunCount: dcGuns + acGuns,
    effectiveGuns: dcGuns + acGuns,
    statusKey,
    publicAccess,
    openingHours: '00:00-24:00',
    dailyOpenHours: 24,
  }
}

function makeLoads(loadById) {
  const byId = new Map()
  for (const [id, loadPct] of Object.entries(loadById)) {
    byId.set(id, {
      stationId: id,
      loadPct,
      hourlyCapacityVehicles: Array(24).fill(10),
    })
  }
  return {
    byId,
    dayType: 'weekday',
    timePeriod: 'morning',
    source: 'network',
    sourceLabel: '10 分钟 E2SFCA 路网分配 · 时段负荷',
    hourlyCapacityVehicles: Array(24).fill(100),
  }
}

test('buildServiceStageQueueSummary 采用 3/6/9 累计圈、包含本站并准确选出最短排队站与其余站点清单', () => {
  const stSelf = makeStation('st-self', '本站(拥堵)')
  const stNearBusy = makeStation('st-3m', '3分邻站(较忙)', { lng: 113.825, lat: 34.032 })
  const stMidSmooth = makeStation('st-6m', '6分邻站(免排队)', { lng: 113.835, lat: 34.036 })
  const stClosed = makeStation('st-closed', '2分闭站', { lng: 113.822, lat: 34.031, statusKey: 'unavailable' })
  const stSealed = makeStation('st-sealed', '2分全站封锁', { lng: 113.823, lat: 34.031 })
  const stNoGuns = makeStation('st-noguns', '2分缺枪数', { lng: 113.824, lat: 34.031, dcGuns: null, acGuns: null })
  const stations = [stSelf, stNearBusy, stMidSmooth, stClosed, stSealed, stNoGuns]

  const ringsPayload = {
    stationId: 'st-self',
    source: 'road_network',
    thresholds: [3, 6, 9],
    rings: {
      3: { type: 'Polygon', coordinates: [[[113.81, 34.02], [113.83, 34.02], [113.83, 34.04], [113.81, 34.02]]] },
      6: { type: 'Polygon', coordinates: [[[113.80, 34.01], [113.84, 34.01], [113.84, 34.05], [113.80, 34.01]]] },
      9: { type: 'Polygon', coordinates: [[[113.79, 34.00], [113.85, 34.00], [113.85, 34.06], [113.79, 34.00]]] },
    },
    stations: [
      { stationId: 'st-self', driveMinutes: 0 },
      { stationId: 'st-closed', driveMinutes: 1.5 },
      { stationId: 'st-sealed', driveMinutes: 1.8 },
      { stationId: 'st-noguns', driveMinutes: 2.0 },
      { stationId: 'st-3m', driveMinutes: 2.6 },
      { stationId: 'st-6m', driveMinutes: 5.4 },
    ],
  }

  const summary = buildServiceStageQueueSummary({
    station: stSelf,
    stations,
    ringsPayload,
    stationLoads: makeLoads({
      'st-self': 95,
      'st-3m': 78,
      'st-6m': 35,
      'st-sealed': 10,
      'st-noguns': 10,
    }),
    operationalImpact: {
      stationImpactsById: {
        'st-sealed': { fullStationSealed: true, totalGuns: 12, sealedGuns: 12, serviceAffected: true, serviceCapacityFactor: 0 },
      },
    },
    activeHour: 9,
  })

  assert.equal(summary.source, 'road_network')
  assert.equal(summary.stages.length, 3)

  // 3 分钟圈：闭站/封锁/缺枪数（null ≠ 0）严禁当 0 分钟参选，应在 st-self(95%) 与 st-3m(78%) 中选出 st-3m
  const s3 = summary.stagesByMinute[3]
  assert.equal(s3.totalCount, 5)
  assert.equal(s3.eligibleCount, 2)
  assert.equal(s3.bestStation.id, 'st-3m')
  assert.equal(s3.isSelfBest, false)
  assert.equal(s3.otherCount, 4)
  assert.ok(s3.otherStations.some(item => item.id === 'st-self'))

  // 6 分钟累计圈：包含 3 分钟站并纳入 5.4 分钟处的免排队站 st-6m → st-6m 成为最优
  const s6 = summary.stagesByMinute[6]
  assert.equal(s6.totalCount, 6)
  assert.equal(s6.bestStation.id, 'st-6m')
  assert.equal(s6.bestStation.estimatedMinutes, 0)
  assert.equal(s6.shortWaitText, '免排队')
  assert.equal(s6.tone, 'smooth')
})

test('buildServiceStageQueueSummary 本站免排队且负荷最低时标记「本站最优」，无路网时诚实降级均速估算', () => {
  const stSelf = makeStation('st-self', '本站(宽松)', { lng: 113.82, lat: 34.03 })
  const stOther = makeStation('st-near', '周边站(偏高)', { lng: 113.823, lat: 34.031 })
  const summary = buildServiceStageQueueSummary({
    station: stSelf,
    stations: [stSelf, stOther],
    ringsPayload: null,
    stationLoads: makeLoads({ 'st-self': 20, 'st-near': 55 }),
    activeHour: 9,
  })

  assert.equal(summary.source, 'speed_estimate')
  assert.equal(summary.sourceLabel, '道路均速估算')
  const s3 = summary.stagesByMinute[3]
  assert.equal(s3.bestStation.id, 'st-self')
  assert.equal(s3.isSelfBest, true)
  assert.equal(s3.shortWaitText, '免排队')
  assert.equal(s3.ringGeojson?.type, 'Polygon')
})

test('界面契约守护：服务抽屉 3/6/9 符号条与清单、需求卷帘三入口完整接线', () => {
  const serviceDrawer = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceStationDrawer.vue', import.meta.url),
    'utf8',
  )
  assert.match(serviceDrawer, /class="stage-queue-strip"/)
  assert.match(serviceDrawer, /class="stage-list-btn"/)
  assert.match(serviceDrawer, /emit\('select-stage-ring'/)
  assert.match(serviceDrawer, /emit\('select-station'/)
  // 图四与图三 UI 精简守护：阶段按钮仅靠色点+下方图例示意，不渲染重复 stage-wait 文本；阶段模式不重复等时圈底部长句
  assert.doesNotMatch(serviceDrawer, /class="stage-wait"/)
  assert.doesNotMatch(serviceDrawer, /从本站出发.*分钟内最短等候/)

  const toolRail = readFileSync(
    new URL('../../frontend/src/features/sites/components/SiteLeftToolRail.vue', import.meta.url),
    'utf8',
  )
  assert.match(toolRail, /isCurtainTab/)
  assert.match(toolRail, /泰森卷帘/)

  const demandDrawer = readFileSync(
    new URL('../../frontend/src/features/map/components/DemandGridDrawer.vue', import.meta.url),
    'utf8',
  )
  assert.match(demandDrawer, /class="balance-sub-tag"/)
  assert.doesNotMatch(demandDrawer, /class="balance-curtain-btn"/)
})
