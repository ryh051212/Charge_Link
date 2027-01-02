import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { resolveAssetFile } from '../../scripts/lib/source-paths.mjs'
import { SERVICE_STATION_STATUS, summarizeServiceStations } from '../../frontend/src/features/service/models/serviceMap.js'
import {
  buildMonitoringAlerts,
  buildPeriodEfficiencySummary,
  buildStationOverviewSummary,
  classifyStationMonitoringBucket,
  computeCardResponsiveScale,
  OVERVIEW_SEGMENT_META,
} from '../../frontend/src/features/service/models/serviceMonitoringSummary.js'

const SAMPLE_S04_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.81, 34.04] },
      properties: {
        id: 'st-24h-low-avail',
        name: '城发新能源火车站充电站',
        inside_boundary: true,
        public_access: true,
        access_policy: '模拟公开可用',
        gun_count: 12,
        effective_guns: 10.33,
        installed_power_kw: 1440,
        opening_hours: '00:00-24:00',
        daily_open_hours: 24,
        availability_rate: 0.86,
        scope_review_flags: [],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.82, 34.03] },
      properties: {
        id: 'st-daytime',
        name: '比亚迪闪充汽车充电站(比亚迪许昌嘉信4S店)',
        inside_boundary: true,
        public_access: true,
        access_policy: '模拟公开可用',
        gun_count: 4,
        effective_guns: 3.6,
        installed_power_kw: 480,
        opening_hours: '08:30-18:30',
        daily_open_hours: 10,
        availability_rate: 0.92,
        scope_review_flags: [],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.83, 34.02] },
      properties: {
        id: 'st-paused',
        name: '中国石化汽车充电站(许由路充电站)',
        inside_boundary: true,
        public_access: false,
        access_policy: '暂停开放',
        gun_count: 12,
        effective_guns: 0,
        installed_power_kw: 1920,
        opening_hours: '暂停开放',
        daily_open_hours: 0,
        availability_rate: 0,
        scope_review_flags: [],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.84, 34.03] },
      properties: {
        id: 'st-private-0h',
        name: '特来电充电站(许昌市豪华汽车站)',
        inside_boundary: true,
        public_access: false,
        access_policy: '不对外开放',
        gun_count: 18,
        effective_guns: 0,
        installed_power_kw: 1080,
        opening_hours: '00:00-24:00',
        daily_open_hours: 0,
        availability_rate: 0,
        scope_review_flags: [],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.85, 34.03] },
      properties: {
        id: 'st-flagged',
        name: '腾付充汽车充电站(邦博重卡超充站)',
        inside_boundary: true,
        public_access: true,
        access_policy: '模拟公开可用',
        gun_count: 8,
        effective_guns: 7.2,
        installed_power_kw: 1200,
        opening_hours: '00:00-24:00',
        daily_open_hours: 24,
        availability_rate: 0.9,
        scope_review_flags: ['重卡'],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [113.92, 34.01] },
      properties: {
        id: 'st-outside',
        name: '区外缓冲快充站',
        inside_boundary: false,
        public_access: true,
        access_policy: '模拟公开可用',
        gun_count: 10,
        effective_guns: 9.1,
        installed_power_kw: 1200,
        opening_hours: '00:00-24:00',
        daily_open_hours: 24,
        availability_rate: 0.91,
        scope_review_flags: [],
      },
    },
  ],
}

test('buildStationOverviewSummary partitions stations mutually exclusively and updates with opening hours', () => {
  const { stations } = summarizeServiceStations(SAMPLE_S04_GEOJSON, 'morning')

  // 09:00：2 站公开在服、1 站暂停闭站、1 站不对外开放(非公开)、2 站待核(重卡待核+区外缓冲)
  const morning = buildStationOverviewSummary(stations, 9)
  assert.equal(morning.total, 6)
  assert.equal(morning.clockLabel, '09:00')
  assert.equal(morning.inServiceCount, 2)
  assert.equal(morning.closedCount, 1)
  assert.equal(morning.privateCount, 1)
  assert.equal(morning.reviewCount, 2)
  assert.equal(
    morning.inServiceCount + morning.closedCount + morning.privateCount + morning.reviewCount,
    morning.total,
  )
  assert.equal(morning.inServiceSharePct, 33.3)
  assert.equal(morning.breakdown.pausedCount, 1)
  assert.equal(morning.breakdown.offHoursCount, 0)
  assert.equal(morning.breakdown.nonPublicCount, 1)
  assert.equal(morning.breakdown.outsideBoundaryCount, 1)
  assert.equal(morning.breakdown.scopeReviewCount, 1)

  // 20:00：08:30-18:30 的 4S 店站转入非营业闭站，在服 2→1、闭站 1→2
  const night = buildStationOverviewSummary(stations, 20)
  assert.equal(night.clockLabel, '20:00')
  assert.equal(night.inServiceCount, 1)
  assert.equal(night.closedCount, 2)
  assert.equal(night.breakdown.offHoursCount, 1)
  assert.equal(night.inServiceSharePct, 16.7)

  // 空数组边界：总数为 0 时在服占比返回 null 而非 NaN 或伪造 0
  const empty = buildStationOverviewSummary([], 9)
  assert.equal(empty.total, 0)
  assert.equal(empty.inServiceSharePct, null)
  assert.equal(classifyStationMonitoringBucket(null, 9).bucket, 'review')
})

test('buildPeriodEfficiencySummary computes inside-boundary supply and never fabricates S2 travel time', () => {
  const { stations } = summarizeServiceStations(SAMPLE_S04_GEOJSON, 'morning')

  // 09:00：研究边界内共 5 站（54 枪），当前在服 2 站（16 枪，有效 13.9 枪，装机 1920 kW）
  const morningEff = buildPeriodEfficiencySummary(stations, 9, { travelTimeMinutes: 10 })
  assert.equal(morningEff.insideTotalStations, 5)
  assert.equal(morningEff.inServiceStations, 2)
  assert.equal(morningEff.stationRatioPct, 40)
  assert.equal(morningEff.insideTotalGuns, 54)
  assert.equal(morningEff.inServiceGuns, 16)
  assert.equal(morningEff.inServiceEffectiveGuns, 13.9)
  assert.equal(morningEff.inServicePowerKw, 1920)
  assert.equal(morningEff.gunRatioPct, 29.6)

  // 路网标注未就绪时，必须明确标注暂无路网矩阵且数值为 null（不再残留「待接 S2」）
  assert.equal(morningEff.voronoiStatus.ready, false)
  assert.equal(morningEff.voronoiStatus.label, '10 分钟路网覆盖')
  assert.equal(morningEff.voronoiStatus.statusText, '暂无路网矩阵')
  assert.equal(morningEff.avgTravelMinutes, null)
  assert.equal(morningEff.avgTravelStatus.ready, false)
  assert.equal(morningEff.avgTravelStatus.displayValue, '暂无路网矩阵')

  // 20:00：4S 店闭站后在服站 2→1、在服枪数 16→12
  const nightEff = buildPeriodEfficiencySummary(stations, 20)
  assert.equal(nightEff.inServiceStations, 1)
  assert.equal(nightEff.inServiceGuns, 12)
})

test('buildMonitoringAlerts reflects real load thresholds, prioritizes off-hours closure, and keeps blind spot pending S2', () => {
  const { stations } = summarizeServiceStations(SAMPLE_S04_GEOJSON, 'morning')

  const hourlyCapacityVehicles = Array(24).fill(300)
  const missing = buildMonitoringAlerts({ stations, activeHour: 9 })
  assert.match(missing.items[0].title, /供给能力待补/)
  assert.equal(missing.items[0].isActiveAlert, false)

  Object.assign(stations[0], { dcGuns: 12, acGuns: 0, simultaneousFactor: 0.6, siteCapacityLimitKw: 864 })
  Object.assign(stations[1], { dcGuns: 4, acGuns: 0, simultaneousFactor: 0.6, siteCapacityLimitKw: 288 })
  // 工作日 09:00：负荷未超 75%（不伪造高负荷告警），仅触发闭站退出 1 项；路网盲区标注待接 S2
  const morningAlerts = buildMonitoringAlerts({ stations, hourlyCapacityVehicles, dayType: 'weekday', activeHour: 9 })
  assert.equal(morningAlerts.totalRows, 3)
  assert.equal(morningAlerts.activeAlertCount, 1)
  assert.equal(morningAlerts.items[0].kind, 'load')
  assert.equal(morningAlerts.items[0].isActiveAlert, false)
  assert.equal(morningAlerts.items[0].tone, 'calm')
  assert.equal(morningAlerts.items[0].station, null)
  assert.match(morningAlerts.items[0].detail, /全区均值估算（待加载路网矩阵）/)
  assert.equal(morningAlerts.items[1].kind, 'closed')
  assert.equal(morningAlerts.items[1].isActiveAlert, true)
  assert.equal(morningAlerts.items[1].station.id, 'st-paused')
  assert.match(morningAlerts.items[1].title, /闭站退出/)
  assert.equal(morningAlerts.items[2].kind, 'blind_spot')
  assert.equal(morningAlerts.items[2].pendingS2, true)
  assert.equal(morningAlerts.items[2].isActiveAlert, false)
  assert.equal(morningAlerts.items[2].statusText, '暂无路网矩阵')

  // 工作日 18:00 高峰：全区均值越过 85% 警戒线，触发高负荷 + 闭站退出共 2 项
  const peakAlerts = buildMonitoringAlerts({ stations, hourlyCapacityVehicles, dayType: 'weekday', activeHour: 18 })
  assert.equal(peakAlerts.activeAlertCount, 2)
  assert.equal(peakAlerts.items[0].isActiveAlert, true)
  assert.equal(peakAlerts.items[0].tone, 'warning')
  assert.match(peakAlerts.items[0].title, /高负荷/)
  assert.match(peakAlerts.items[0].statusText, /超警戒/)

  // 工作日 20:00：非营业闭站优先于全天暂停站出现在闭站冲突首位
  const nightAlerts = buildMonitoringAlerts({ stations, hourlyCapacityVehicles, dayType: 'weekday', activeHour: 20 })
  assert.equal(nightAlerts.items[1].station.id, 'st-daytime')
  assert.match(nightAlerts.items[1].title, /闭站冲突/)
  assert.match(nightAlerts.items[1].statusText, /非营业/)
})

test('real S04 247-station GeoJSON matches exact expected counts when asset directory is available', t => {
  const stationsPath = resolveAssetFile('stations')
  if (!stationsPath || !fs.existsSync(stationsPath)) {
    t.skip('本地未配置受控 S04 资产目录，跳过实数核对')
    return
  }

  const geojson = JSON.parse(fs.readFileSync(stationsPath, 'utf8'))
  const { stations } = summarizeServiceStations(geojson, 'morning')
  const overview9 = buildStationOverviewSummary(stations, 9)
  const overview20 = buildStationOverviewSummary(stations, 20)
  const eff9 = buildPeriodEfficiencySummary(stations, 9)

  assert.equal(overview9.total, 247)
  assert.equal(overview9.inServiceCount, 168)
  assert.equal(overview9.closedCount, 21)
  assert.equal(overview9.privateCount, 9)
  assert.equal(overview9.reviewCount, 49)
  assert.equal(overview20.inServiceCount, 167)
  assert.equal(overview20.closedCount, 22)
  assert.equal(eff9.insideTotalStations, 201)
  assert.equal(eff9.inServiceStations, 168)
  assert.equal(eff9.inServiceGuns, 1553)
  assert.equal(eff9.avgTravelMinutes, null)

  const annPath = resolveAssetFile('stationRoadAnnotations')
  if (annPath && fs.existsSync(annPath)) {
    const stationRoadAnnotations = JSON.parse(fs.readFileSync(annPath, 'utf8'))
    const effWithRoad = buildPeriodEfficiencySummary(stations, 9, {
      dayType: 'weekday',
      stationRoadAnnotations,
    })
    assert.equal(effWithRoad.voronoiStatus.ready, true)
    assert.ok(typeof effWithRoad.avgTravelMinutes === 'number' && effWithRoad.avgTravelMinutes > 0)

    const alertsWithRoad = buildMonitoringAlerts({
      stations,
      dayType: 'weekday',
      activeHour: 9,
      stationRoadAnnotations,
    })
    assert.equal(alertsWithRoad.items[2].pendingS2, false)
    assert.equal(alertsWithRoad.items[2].actionType, 'focus_road')
  }
})

test('computeCardResponsiveScale responds to vertical, horizontal, and diagonal card resizing within safe bounds', () => {
  assert.equal(computeCardResponsiveScale({ width: 348, height: 200, baseWidth: 348, baseHeight: 200 }), 1)
  // 单向纵向拉高时缩放系数上升，驱动内部内容放大
  assert.ok(computeCardResponsiveScale({ width: 348, height: 260, baseWidth: 348, baseHeight: 200 }) > 1.1)
  // 双向缩小或拉大时严格钳制在 [minScale, maxScale] 安全范围内
  assert.equal(computeCardResponsiveScale({ width: 180, height: 90, baseWidth: 348, baseHeight: 200 }), 0.78)
  assert.equal(computeCardResponsiveScale({ width: 640, height: 420, baseWidth: 348, baseHeight: 200 }), 1.38)
})

test('S-3: buildPeriodEfficiencySummary keeps effectiveGuns null when missing even if gunCount is known', () => {
  const onlyGunCount = buildPeriodEfficiencySummary([
    {
      id: 'st-no-eff',
      name: '缺有效枪测试站',
      insideBoundary: true,
      publicAccess: true,
      gunCount: 10,
      effectiveGuns: null,
      openingHours: '00:00-24:00',
      dailyOpenHours: 24,
    },
  ], 9)
  assert.equal(onlyGunCount.inServiceGuns, 10)
  assert.equal(onlyGunCount.inServiceEffectiveGuns, null)
  assert.equal(onlyGunCount.inServiceEffectiveGunKnownCount, 0)

  const mixed = buildPeriodEfficiencySummary([
    {
      id: 'st-a',
      name: '已知有效枪站',
      insideBoundary: true,
      publicAccess: true,
      gunCount: 10,
      effectiveGuns: 8.5,
      openingHours: '00:00-24:00',
      dailyOpenHours: 24,
    },
    {
      id: 'st-b',
      name: '缺失有效枪站',
      insideBoundary: true,
      publicAccess: true,
      gunCount: 6,
      effectiveGuns: null,
      openingHours: '00:00-24:00',
      dailyOpenHours: 24,
    },
  ], 9)
  assert.equal(mixed.inServiceGuns, 16)
  assert.equal(mixed.inServiceEffectiveGuns, 8.5)
  assert.equal(mixed.inServiceEffectiveGunKnownCount, 1)
})

test('站点供给总览四分类配色严格以地图点位 SERVICE_STATION_STATUS 为准', () => {
  const byKey = Object.fromEntries(OVERVIEW_SEGMENT_META.map(item => [item.key, item.color]))
  assert.equal(byKey.in_service, SERVICE_STATION_STATUS.available.color)
  assert.equal(byKey.closed, SERVICE_STATION_STATUS.unavailable.color)
  assert.equal(byKey.private, SERVICE_STATION_STATUS.unavailable.color)
  assert.equal(byKey.review, SERVICE_STATION_STATUS.review.color)

  const islandSrc = fs.readFileSync(
    new URL('../../frontend/src/features/service/components/ServiceLeftIsland.vue', import.meta.url),
    'utf8',
  )
  assert.doesNotMatch(islandSrc, /--chart-c2|--chart-c3|--chart-c5/)
  assert.match(islandSrc, /closed:\s*SERVICE_STATION_STATUS\.unavailable\.color/)
  assert.match(islandSrc, /review:\s*SERVICE_STATION_STATUS\.review\.color/)
})
