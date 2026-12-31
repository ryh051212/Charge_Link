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
    ['sat', 'reachable'],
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
})

test('方案 3C：网格保障详情准确输出 10 分钟实际可达站清单并按车程排序，矩阵未就绪不伪造盲区', () => {
  const pending = buildServiceGridCoverageDetail({ gridId: 'H010', twoStepAccess: null })
  assert.equal(pending.matrixReady, false)
  assert.equal(pending.isMissing, true)
  assert.equal(pending.gSubLabel, '矩阵加载中')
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

test('网格保障检视器：全区相对排名剔除 G0、支持同分并列，关联格内充电站/画像且站格互斥', () => {
  const twoStepAccess = {
    gridById: new Map([
      ['H001', { gridId: 'H001', gClass: 'G4', satisfaction: 1.0, gapVehicles: 0, reachableStations: [{ stationId: 'S1', travelMinutes: 2 }, { stationId: 'S2', travelMinutes: 4 }, { stationId: 'S3', travelMinutes: 6 }] }],
      ['H002', { gridId: 'H002', gClass: 'G2', satisfaction: 0.72, gapVehicles: 7, minTravelMinutes: 3.1, reachableStations: [{ stationId: 'S1', travelMinutes: 3.1 }, { stationId: 'S2', travelMinutes: 6.4 }] }],
      ['H003', { gridId: 'H003', gClass: 'G2', satisfaction: 0.72, gapVehicles: 12, reachableStations: [{ stationId: 'S1', travelMinutes: 5 }] }],
      ['H004', { gridId: 'H004', gClass: 'G1', satisfaction: 0.20, gapVehicles: 18, reachableStations: [] }],
      ['H005', { gridId: 'H005', gClass: 'G0', missingRoute: true, satisfaction: 0, gapVehicles: 0, reachableStations: [] }],
    ]),
    stationById: new Map([
      ['S1', { loadPct: 88 }],
      ['S2', { loadPct: 42 }],
    ]),
  }
  const demandSnapshot = {
    detailsByGridId: new Map([
      ['H002', {
        gridId: 'H002',
        poisLoaded: true,
        stationsLoaded: true,
        poiCount: 38,
        dominantZone: { id: 'residential', label: '居住主导' },
        demandIndex: 66.5,
        demandRank: 14,
        totalGridCount: 180,
        estimatedOwnerScale: 142.4,
        dcDemandVehicles: 15.2,
        acDemandVehicles: 9.8,
        stations: [{ id: 'S1', name: '格内超充站', dcGuns: 8, acGuns: 2, installedPowerKw: 960 }],
      }],
    ]),
  }
  const detail = buildServiceGridCoverageDetail({
    gridId: 'H002',
    twoStepAccess,
    demandSnapshot,
    stationLoads: {
      source: 'network',
      timePeriod: 'morning',
      byId: new Map([
        ['S1', { loadPct: 88, capacityVehicles: 42.5, dcCapacityVehicles: 36.0, acCapacityVehicles: 6.5 }],
        ['S2', { loadPct: 42, capacityVehicles: 20.0, dcCapacityVehicles: 12.0, acCapacityVehicles: 8.0 }],
      ]),
    },
    stations: [
      { id: 'S1', name: '格内超充站', dcGuns: 8, acGuns: 2, installedPowerKw: 960, effectiveGuns: 10 },
      { id: 'S2', name: '邻格站', dcGuns: 4, acGuns: 4, installedPowerKw: 480, effectiveGuns: 8 },
    ],
    hexSummary: { centerLng: 113.83, centerLat: 34.04, areaKm2: 0.65 },
  })

  // 4 个有效格（H005 G0 排除）：[0.20, 0.72, 0.72, 1.0]，中位数 72.0%，均值 66.0%
  assert.equal(detail.ranking.validGridCount, 4)
  assert.equal(detail.ranking.satRank, 2)
  assert.equal(detail.ranking.satTiedCount, 2)
  assert.equal(detail.ranking.districtMedianSatPct, 72)
  assert.equal(detail.ranking.districtMeanSatPct, 66)
  assert.equal(detail.ranking.deltaVsMedianPct, 0)
  assert.equal(detail.ranking.gapRank, 3)
  assert.equal(detail.ranking.districtGapGridCount, 3)
  assert.equal(detail.ranking.reachableRank, 2)

  // 格内充电站服务能力汇总、本地自给率、格内运行状态与核心可达圈
  assert.equal(detail.inCell.inCellStationCount, 1)
  assert.equal(detail.inCell.inCellDcGuns, 8)
  assert.equal(detail.inCell.inCellAcGuns, 2)
  assert.equal(detail.inCell.inCellInstalledPowerKw, 960)
  assert.equal(detail.inCell.inCellCapacityVehicles, 42.5)
  assert.equal(detail.inCell.inCellDcCapacityVehicles, 36.0)
  assert.equal(detail.inCell.inCellAcCapacityVehicles, 6.5)
  assert.equal(detail.inCell.inCellAvgLoadPct, 88)
  assert.equal(detail.inCell.inCellOverWarnCount, 1)
  assert.equal(detail.inCell.inCellBusyCount, 0)
  assert.equal(detail.inCell.inCellSmoothCount, 0)
  assert.equal(detail.reachable3MinCount, 0)
  assert.equal(detail.reachable5MinCount, 1)
  assert.equal(detail.reachableStations[0].isInCell, true)
  assert.equal(detail.reachableStations[1].isInCell, false)
  // H002 未提供 demandVehicles 时，本地自给率必须为 null（严守 null ≠ 0）
  assert.equal(detail.localSelfSufficiencyPct, null)

  // 有需求且格内有供给时，准确计算本地自给率与快慢充承接账本
  const twoStepWithDemand = {
    ...twoStepAccess,
    gridById: new Map([
      ...twoStepAccess.gridById,
      ['H002', {
        ...twoStepAccess.gridById.get('H002'),
        demandVehicles: 25,
        dcDemandVehicles: 15.2,
        acDemandVehicles: 9.8,
        servedVehicles: 18,
        servedDc: 15.2,
        servedAc: 2.8,
        gapDc: 0,
        gapAc: 7,
      }],
    ]),
  }
  const detailWithDemand = buildServiceGridCoverageDetail({
    gridId: 'H002',
    twoStepAccess: twoStepWithDemand,
    demandSnapshot,
    stationLoads: {
      source: 'network',
      timePeriod: 'morning',
      byId: new Map([
        ['S1', { loadPct: 88, capacityVehicles: 42.5, dcCapacityVehicles: 36.0, acCapacityVehicles: 6.5 }],
        ['S2', { loadPct: 42, capacityVehicles: 20.0, dcCapacityVehicles: 12.0, acCapacityVehicles: 8.0 }],
      ]),
    },
    stations: [
      { id: 'S1', name: '格内超充站', dcGuns: 8, acGuns: 2, installedPowerKw: 960, effectiveGuns: 10 },
      { id: 'S2', name: '邻格站', dcGuns: 4, acGuns: 4, installedPowerKw: 480, effectiveGuns: 8 },
    ],
  })
  assert.equal(detailWithDemand.localSelfSufficiencyPct, 170)
  assert.equal(detailWithDemand.servedDc, 15.2)
  assert.equal(detailWithDemand.servedAc, 2.8)

  // G0 缺失格不生成排名
  const g0Detail = buildServiceGridCoverageDetail({ gridId: 'H005', twoStepAccess, demandSnapshot })
  assert.equal(g0Detail.ranking, null)

  // 源码守护：站与格严格互斥、防穿透，方案 A 展示保障率+格内服务能力+本地自给+快慢账本+格内运行状态，
  // 移除 10 分钟可达站清单与失真均排队，且不重复需求分析已研究内容
  const layersSource = readFileSync(
    new URL('../../frontend/src/features/service/composables/useServiceMapLayers.js', import.meta.url),
    'utf8',
  )
  assert.match(layersSource, /function selectServiceGrid[\s\S]{0,180}clearSelectedServiceStation\(\)/)
  const mapCardSource = readFileSync(
    new URL('../../frontend/src/features/map/components/DemandMapCard.vue', import.meta.url),
    'utf8',
  )
  assert.match(mapCardSource, /onSelectServiceGrid:[\s\S]{0,200}getLastStationClickTimestamp/)
  const drawerSource = readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceGridCoverageDrawer.vue', import.meta.url),
    'utf8',
  )
  assert.match(drawerSource, /sgc-compare-grid/)
  assert.match(drawerSource, /sgc-summary-trio/)
  assert.match(drawerSource, /格内服务能力/)
  assert.match(drawerSource, /保障率 Sat_i/)
  assert.match(drawerSource, /本地自给率/)
  assert.match(drawerSource, /格内运行状态/)
  assert.match(drawerSource, /核心可达圈/)
  assert.doesNotMatch(drawerSource, /格内 POI|需求排位|需求指数|估算车主|格内充电站（|10 分钟可达站（|均排队/)
})

test('回归 · 网格保障视图闭站时段的可达站不回退时段负荷虚构排队时长', () => {
  const closedHourDetail = buildServiceGridCoverageDetail({
    gridId: 'H002',
    twoStepAccess: {
      gridById: new Map([
        ['H002', { gridId: 'H002', gClass: 'G2', demandVehicles: 20, satisfaction: 0.5, gapVehicles: 10, reachableStations: [{ stationId: 'S-NIGHT', travelMinutes: 3 }] }],
      ]),
      stationById: new Map([
        ['S-NIGHT', { stationId: 'S-NIGHT', loadPct: 120, capacityVehicles: 10 }],
      ]),
    },
    stations: [
      { id: 'S-NIGHT', name: '日间站', statusKey: 'available', publicAccess: true, openingHours: '08:00-18:00', dailyOpenHours: 10, dcGuns: 4, acGuns: 0, gunCount: 4 },
    ],
    activeHour: 2,
  })
  assert.equal(closedHourDetail.reachableStations[0].loadPct, null)
  assert.equal(closedHourDetail.reachableStations[0].waitMinutes, null)
})
