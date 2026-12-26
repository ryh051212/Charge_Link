import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { SERVICE_MAP_MODES } from '../../frontend/src/features/service/models/serviceMap.js'
import { SERVICE_VORONOI_MODES } from '../../frontend/src/features/service/models/serviceRoadNetwork.js'
import {
  buildServiceGridCoverageDetail,
  resolveServiceGridCoverageStyle,
  SERVICE_GRID_COVERAGE_METRICS,
} from '../../frontend/src/features/service/models/serviceGridCoverage.js'

test('方案 3C：服务分析主视图仅保留单站服务区与网格保障，彻底移除全区服务分区与选址泰森开关', () => {
  assert.deepEqual(
    SERVICE_MAP_MODES.map(m => m.key),
    ['partition', 'grid_coverage'],
  )
  assert.equal(SERVICE_VORONOI_MODES.some(m => m.key === 'voronoi'), false)
  assert.deepEqual(
    SERVICE_GRID_COVERAGE_METRICS.map(m => m.key),
    ['sat', 'reachable', 'queue'],
  )
  for (const m of SERVICE_GRID_COVERAGE_METRICS) {
    assert.equal(typeof m.description === 'string' && m.description.trim().length >= 10, true, `${m.key} 须提供悬停解释文案`)
  }

  const filesToAudit = [
    'frontend/src/App.vue',
    'frontend/src/features/map/components/DemandMapCard.vue',
    'frontend/src/features/map/composables/useMap3DAndView.js',
    'frontend/src/features/service/composables/useServiceMapLayers.js',
    'frontend/src/features/service/components/ServiceLeftIsland.vue',
    'frontend/src/features/sites/composables/useSiteMapLayers.js',
    'frontend/src/features/sites/components/SiteLeftToolRail.vue',
    'frontend/src/features/sites/composables/useSiteWorkspace.js',
  ]
  const banned = /全区服务分区|voronoiMode|setVoronoiMode|voronoiOverlayGroup|siteShowServiceVoronoi|toggleSiteServiceVoronoi|showServiceVoronoi|handleToggleSiteServiceVoronoi/
  for (const rel of filesToAudit) {
    const content = readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')
    assert.equal(banned.test(content), false, `${rel} 不得残留已废弃全区泰森符号`)
  }
})

test('方案 3C：网格保障着色严守 null ≠ 0，区分 G0 待核灰态与真实 0 站盲区/高保障翠绿', () => {
  const missingStyle = resolveServiceGridCoverageStyle({ gridEntry: null, metric: 'sat' })
  assert.equal(missingStyle.tier, 'missing')
  assert.equal(missingStyle.strokeStyle, 'dashed')

  const g0Style = resolveServiceGridCoverageStyle({ gridEntry: { gClass: 'G0', satisfaction: 0 }, metric: 'sat' })
  assert.equal(g0Style.tier, 'missing')

  const healthy = resolveServiceGridCoverageStyle({
    gridEntry: { gClass: 'G4', satisfaction: 0.92, reachableStationCount: 6, isBlind: false },
    metric: 'sat',
  })
  assert.equal(healthy.tier, 'healthy')

  const zeroReach = resolveServiceGridCoverageStyle({
    gridEntry: { gClass: 'G1', satisfaction: 0, reachableStationCount: 0, isBlind: true },
    metric: 'reachable',
  })
  assert.equal(zeroReach.tier, 'blind')

  const zeroQueue = resolveServiceGridCoverageStyle({
    gridEntry: { gClass: 'G4', satisfaction: 0.9 },
    metric: 'queue',
    avgQueueMinutes: 0,
  })
  assert.equal(zeroQueue.tier, 'free')

  const missingQueue = resolveServiceGridCoverageStyle({
    gridEntry: { gClass: 'G4', satisfaction: 0.9 },
    metric: 'queue',
    avgQueueMinutes: null,
  })
  assert.equal(missingQueue.tier, 'missing')
})

test('方案 3C：网格保障详情准确输出 10 分钟实际可达站清单并按车程排序，矩阵未就绪不伪造盲区', () => {
  const pending = buildServiceGridCoverageDetail({ gridId: 'H010', twoStepAccess: null })
  assert.equal(pending.matrixReady, false)
  assert.equal(pending.isMissing, true)
  assert.equal(pending.satisfaction, null)

  const twoStepAccess = {
    gridById: new Map([
      ['H010', {
        gridId: 'H010',
        gClass: 'G2',
        gClassDc: 'G4',
        gClassAc: 'G2',
        shortfallTag: '慢充不足',
        gSubLabel: '高需低供（慢充不足）',
        demandVehicles: 25,
        satisfaction: 0.72,
        satDc: 1.0,
        satAc: 0.42,
        gapVehicles: 7,
        gapDc: 0,
        gapAc: 7,
        isBlind: false,
        minTravelMinutes: 4.2,
        reachableStations: [
          { stationId: 'S2', travelMinutes: 7.5, weight: 0.35, supplyRatio: 0.6 },
          { stationId: 'S1', travelMinutes: 4.2, weight: 0.7, supplyRatio: 0.8 },
        ],
      }],
    ]),
    stationById: new Map([
      ['S1', { loadPct: 92 }],
      ['S2', { loadPct: 45 }],
    ]),
  }
  const detail = buildServiceGridCoverageDetail({
    gridId: 'H010',
    twoStepAccess,
    stations: [
      { id: 'S1', name: '第一快充站', lng: 113.82, lat: 34.03, dcGuns: 8, effectiveGuns: 8 },
      { id: 'S2', name: '第二混合站', lng: 113.83, lat: 34.04, dcGuns: 4, acGuns: 4, effectiveGuns: 8 },
    ],
    hexSummary: { centerLng: 113.825, centerLat: 34.035 },
  })
  assert.equal(detail.matrixReady, true)
  assert.equal(detail.isMissing, false)
  assert.equal(detail.satisfactionPct, 72)
  assert.equal(detail.satDcPct, 100)
  assert.equal(detail.satAcPct, 42)
  assert.equal(detail.shortfallTag, '慢充不足')
  assert.equal(detail.gClassDc, 'G4')
  assert.equal(detail.gClassAc, 'G2')
  assert.deepEqual(detail.reachableStations.map(s => s.stationId), ['S1', 'S2'])
  assert.equal(detail.reachableStations[0].travelMinutes, 4.2)
})
