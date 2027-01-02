import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildMainMapOperationalImpact,
  buildVirtualCollabScenario,
  mergeCollabOverlayPayload,
} from '../../frontend/src/features/map/models/mainMapCollab.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
const readSource = relative => fs.readFileSync(path.join(root, relative), 'utf8')

const STATIONS = [
  { id: 'st-a', name: '甲充电站', lng: 113.8244, lat: 34.0219, dcGuns: 8, acGuns: 2, publicAccess: true, availableGuns: 6 },
  { id: 'st-b', name: '乙充电站', lng: 113.8350, lat: 34.0260, dcGuns: 6, acGuns: 0, publicAccess: true, availableGuns: 4 },
  { id: 'st-c', name: '丙充电站', lng: 113.8450, lat: 34.0310, dcGuns: 4, acGuns: 2, publicAccess: true, availableGuns: 5 },
  { id: 'st-d', name: '丁充电站', lng: 113.8520, lat: 34.0180, dcGuns: 4, acGuns: 0, publicAccess: true, availableGuns: 3 },
]

test('buildVirtualCollabScenario 生成带 is_virtual 标记的全场景虚拟上报且覆盖已封枪与待确认', () => {
  const empty = buildVirtualCollabScenario([])
  assert.deepEqual(empty.openFaultReports, [])
  assert.equal(empty.activeDispatch, null)

  const scenario = buildVirtualCollabScenario(STATIONS, 2)
  assert.equal(scenario.openFaultReports.length, 2)
  assert.equal(scenario.openFaultReports.filter(r => r.bay_sealed === true).length, 1)
  assert.equal(scenario.openFaultReports.filter(r => r.bay_sealed === false).length, 1)
  assert.equal(scenario.bayLocks.length, 1)
  assert.equal(scenario.fieldSurveys.length, 1)
  assert.equal(scenario.activeDispatch?.dispatch_kind, 'ARRIVAL_DECISION')
  assert.ok(scenario.openFaultReports.every(r => r.is_virtual === true))
  assert.equal(scenario.bayLocks[0].is_virtual, true)
  assert.equal(scenario.fieldSurveys[0].is_virtual, true)
  assert.equal(scenario.activeDispatch.is_virtual, true)
})

test('mergeCollabOverlayPayload 不改写原数组且优先保留真实活跃派单', () => {
  const realDispatch = { id: 'real-d', active: true, dispatch_kind: 'ARRIVAL_DECISION' }
  const virtual = buildVirtualCollabScenario(STATIONS, 1)
  const real = {
    openFaultReports: [{ id: 'real-1', bay_sealed: true }],
    bayLocks: [],
    fieldSurveys: [],
    activeDispatch: realDispatch,
  }
  const merged = mergeCollabOverlayPayload(real, virtual)
  assert.equal(merged.openFaultReports.length, 3)
  assert.equal(real.openFaultReports.length, 1)
  assert.equal(merged.activeDispatch, realDispatch)
})

test('buildMainMapOperationalImpact 仅让已确认封枪影响有效能力，待确认上报不误降容', () => {
  const pendingOnly = [
    { id: 'p1', bay_sealed: false, status: 'pending', dispatch_stage: 'OPEN', station_id: 'st-a', bay_id: 'DC-01' },
  ]
  const impactPending = buildMainMapOperationalImpact({ stations: STATIONS, openFaultReports: pendingOnly })
  assert.equal(impactPending.serviceAffectedStations.length, 0)

  const withSealed = [
    ...pendingOnly,
    { id: 's1', bay_sealed: true, status: 'pending', dispatch_stage: 'OPEN', station_id: 'st-a', bay_id: 'DC-02' },
  ]
  const impactSealed = buildMainMapOperationalImpact({ stations: STATIONS, openFaultReports: withSealed })
  assert.equal(impactSealed.serviceAffectedStations.length, 1)
  assert.equal(impactSealed.serviceAffectedStations[0].stationId, 'st-a')
  assert.equal(impactSealed.serviceAffectedStations[0].sealedGuns, 1)
})

test('useCollabMapOverlay 在主地图页签渲染红色 ! 圆标、hover 浮层与虚拟标记，且 App.vue 保持懒加载解耦', () => {
  const overlaySrc = readSource('frontend/src/features/map/composables/useCollabMapOverlay.js')
  assert.match(overlaySrc, /isSitesTab\?\.value/)
  assert.match(overlaySrc, /isDemandTab\?\.value/)
  assert.match(overlaySrc, /cl-map-alert-pin/)
  assert.match(overlaySrc, /cl-map-alert-tip/)
  assert.match(overlaySrc, /is_virtual/)

  const mapCardSrc = readSource('frontend/src/features/map/components/DemandMapCard.vue')
  assert.match(mapCardSrc, /virtual-collab-pill/)
  assert.match(mapCardSrc, /trigger-virtual-collab/)

  const syncSrc = readSource('frontend/src/features/map/composables/useMainMapCollabSync.js')
  assert.match(syncSrc, /import\(['"][^'"]*useMobileCollabState\.js['"]\)/)
  assert.match(syncSrc, /openErrorReportEventStream/)
})
