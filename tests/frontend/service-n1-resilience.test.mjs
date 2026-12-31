import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { simulateStationOutageBackup } from '../../frontend/src/features/inbox/models/arrivalDecision.js'
import { normalizeBayCode } from '../../frontend/src/features/service/models/bayCode.js'

const sourceStation = {
  id: 'src', name: '本站', lat: 34, lng: 113,
  dcGuns: 4, acGuns: 0, availabilityRate: 1, statusKey: 'available',
  publicAccess: true, openingHours: '00:00-24:00',
}

function northStation(id, name, meters, extra = {}) {
  return {
    id, name, lat: 34 + meters / 111320, lng: 113,
    dcGuns: 4, acGuns: 0, availabilityRate: 1, statusKey: 'available',
    publicAccess: true, openingHours: '00:00-24:00',
    ...extra,
  }
}

function buildSnapshot(station, {
  idle = 0, charging = 0, queue = 0, loadPct = 0, isOpen = true,
  fullStationSealed = false, releases = [],
} = {}) {
  const bays = []
  for (let i = 0; i < idle; i += 1) {
    bays.push({ bayCode: `DC-I${i}`, kind: 'dc', st: 'idle' })
  }
  for (let i = 0; i < charging; i += 1) {
    bays.push({ bayCode: `DC-C${i}`, kind: 'dc', st: 'charging', remainingMinutes: releases[i] ?? 12 })
  }
  return { station, isOpen, fullStationSealed, loadPct, queue, bays }
}

test('N-1 承接邻站按广义耗时排序且最多返回 3 座', () => {
  const distances = [2500, 500, 2000, 1000, 1500]
  const stations = distances.map((meters, index) => northStation(`c${index + 1}`, `邻站${index + 1}`, meters))
  const snapshotsById = {}
  for (const st of stations) snapshotsById[st.id] = buildSnapshot(st, { idle: 1 })

  const result = simulateStationOutageBackup(sourceStation, stations, { snapshotsById, now: 0 })

  assert.equal(result.length, 3)
  assert.deepEqual(result.map(c => c.id), ['c2', 'c4', 'c5'])
  for (let i = 1; i < result.length; i += 1) {
    assert.ok(result[i - 1].total <= result[i].total)
  }
  for (const c of result) {
    assert.equal(c.total, Number((c.drive + c.wait + c.riskMinutes).toFixed(1)))
  }
})

test('N-1 推演排除本站、关停站、全站封锁与超距站点', () => {
  const self = northStation('src', '本站', 300)
  const open = northStation('open', '可承接站', 1200)
  const closed = northStation('closed', '非公开站', 400, { publicAccess: false })
  const unavailable = northStation('unavailable', '暂停站', 600, { statusKey: 'unavailable' })
  const sealed = northStation('sealed', '封锁站', 800)
  const tooClose = northStation('tooClose', '过近站', 40)
  const tooFar = northStation('tooFar', '过远站', 5200)
  const stations = [self, open, closed, unavailable, sealed, tooClose, tooFar]
  const snapshotsById = {
    src: buildSnapshot(self, { idle: 1 }),
    open: buildSnapshot(open, { idle: 2 }),
    closed: buildSnapshot(closed, { idle: 2 }),
    unavailable: { ...buildSnapshot(unavailable, { idle: 2 }), isOpen: false },
    sealed: buildSnapshot(sealed, { idle: 2, fullStationSealed: true }),
    tooClose: buildSnapshot(tooClose, { idle: 2 }),
    tooFar: buildSnapshot(tooFar, { idle: 2 }),
  }

  const result = simulateStationOutageBackup(sourceStation, stations, { snapshotsById, now: 0 })

  assert.deepEqual(result.map(c => c.id), ['open'])
})

test('N-1 推演保留 0 分钟排队与 0 风险分钟语义，缺失候选返回空列表', () => {
  const near = northStation('near', '空闲站', 1000)
  const snapshotsById = {
    near: buildSnapshot(near, { idle: 2, queue: 0, loadPct: 0 }),
  }

  const result = simulateStationOutageBackup(sourceStation, [near], { snapshotsById, now: 0 })

  assert.equal(result.length, 1)
  const [candidate] = result
  assert.equal(candidate.wait, 0)
  assert.notEqual(candidate.wait, null)
  assert.equal(candidate.riskMinutes, 0)
  assert.equal(candidate.total, candidate.drive)
  assert.equal(candidate.total, Number((candidate.drive + candidate.wait + candidate.riskMinutes).toFixed(1)))

  assert.deepEqual(simulateStationOutageBackup(sourceStation, [], { now: 0 }), [])
})

test('N-1 推演纯只读无推送副作用且支持原始站点估算', () => {
  const rawNear = northStation('raw-near', '原始邻站', 1200)
  const rawClosed = northStation('raw-closed', '原始关停站', 900, { publicAccess: false })
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = () => {
    fetchCalls += 1
    throw new Error('N-1 推演不应发起网络请求')
  }
  try {
    const result = simulateStationOutageBackup(sourceStation, [rawNear, rawClosed], { dayType: 'weekday', activeHour: 3, now: 0 })
    assert.ok(result.length >= 1)
    assert.equal(result[0].id, 'raw-near')
    assert.ok(result.every(c => c.id !== 'raw-closed'))
    assert.equal(fetchCalls, 0)
  } finally {
    if (originalFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = originalFetch
  }

  const modelSource = readFileSync(
    new URL('../../frontend/src/features/inbox/models/arrivalDecision.js', import.meta.url),
    'utf8',
  )
  assert.equal(modelSource.includes('useMobileCollabState'), false)
  assert.equal(/pushCollabDispatch|fetchCollabDispatch|errorReportsApi/.test(modelSource), false)
  assert.equal(normalizeBayCode('dc4'), 'DC-04')
  assert.equal(normalizeBayCode('A-7'), 'AC-07')
})

test('N-1 推演接入 stationLoads 真实路网负荷后，高负荷邻站不再因 50% 模拟兜底误报免排队', () => {
  const crowdedNear = northStation('crowded-near', '高负荷近站', 600, { dcGuns: 6, acGuns: 0 })
  const smoothFar = northStation('smooth-far', '低负荷远站', 1200, { dcGuns: 6, acGuns: 0 })
  const hourly = Array(24).fill(10)
  const stationLoads = {
    source: 'network',
    sourceLabel: '10 分钟路网分配 · 时段负荷',
    timePeriod: 'morning',
    byId: new Map([
      ['crowded-near', { stationId: 'crowded-near', loadPct: 98, capacityVehicles: 12, allocatedVehicles: 11.76, hourlyCapacityVehicles: hourly }],
      ['smooth-far', { stationId: 'smooth-far', loadPct: 20, capacityVehicles: 12, allocatedVehicles: 2.4, hourlyCapacityVehicles: hourly }],
    ]),
  }

  const result = simulateStationOutageBackup(sourceStation, [crowdedNear, smoothFar], {
    dayType: 'weekday',
    activeHour: 9,
    stationLoads,
    now: 0,
  })

  const crowded = result.find(c => c.id === 'crowded-near')
  const smooth = result.find(c => c.id === 'smooth-far')
  assert.ok(crowded && smooth)
  assert.ok(crowded.wait > 0, `高负荷邻站应需排队，实际 wait=${crowded.wait}`)
  assert.equal(smooth.wait, 0, '低负荷邻站应保持免排队')
  assert.equal(result[0].id, 'smooth-far', '低负荷邻站广义耗时应优于高负荷近站')
})
