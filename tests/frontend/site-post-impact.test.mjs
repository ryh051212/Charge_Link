import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSitePostConstructionImpact,
  classifyReliefImpactTier,
  computeGiniCoefficient,
} from '../../frontend/src/features/sites/models/sitePostImpact.js'

test('computeGiniCoefficient 对极小样例满足手算解析值', () => {
  assert.equal(computeGiniCoefficient([5, 5, 5, 5]), 0)
  // [0, 0, 10]：sum=10, n=3, weighted=(-2*0 + 0*0 + 2*10)=20 -> 20 / 30 = 0.667
  assert.equal(computeGiniCoefficient([0, 0, 10]), 0.667)
  assert.equal(computeGiniCoefficient([]), 0)
})

test('buildSitePostConstructionImpact 完整输出四维建后影响评估且严格处理不可建候选', () => {
  // 1. 不可建候选返回 null
  assert.equal(
    buildSitePostConstructionImpact({
      candidate: { id: 'bad', code: 'P0', feasible: false },
    }),
    null,
  )

  // 2. 构造可控教学样例：3 个网格（H1 盲区高需 0 站、H2 已覆盖、H3 盲区 0 站）+ 2 座既有高负荷老站 + 1 条 S06 拥堵道路
  const zoneGridIds = ['H1', 'H2', 'H3']
  const gridBaselines = {
    H1: { gridId: 'H1', baselineMinutes: 14.0, baselineCovered: false },
    H2: { gridId: 'H2', baselineMinutes: 3.5, baselineCovered: true },
    H3: { gridId: 'H3', baselineMinutes: 12.5, baselineCovered: false },
  }
  const candidateTravelMinutes = {
    cand_p1: { H1: 2.5, H2: 3.2, H3: 6.0 },
  }
  const demandByGridId = { H1: 30, H2: 20, H3: 10 }
  const demandSnapshot = {
    districtMeanIndex: 15,
    detailsByGridId: new Map([
      ['H1', { demandIndex: 24, stations: [] }],
      ['H2', { demandIndex: 18, stations: [{ id: 's1' }] }],
      ['H3', { demandIndex: 10, stations: [] }],
    ]),
  }

  const stations = [
    {
      id: 'st_near_busy',
      name: '近邻高负荷既有站',
      coordinates: [113.822, 34.036],
      insideBoundary: true,
      statusKey: 'available',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 6,
      acGuns: 0,
      availabilityRate: 0.85,
    },
    {
      id: 'st_mid',
      name: '中距既有站',
      coordinates: [113.83, 34.041],
      insideBoundary: true,
      statusKey: 'available',
      publicAccess: true,
      openingHours: '00:00-24:00',
      dcGuns: 12,
      acGuns: 4,
      availabilityRate: 0.94,
    },
    {
      id: 'st_closed',
      name: '停运站（应被过滤）',
      coordinates: [113.821, 34.035],
      insideBoundary: true,
      statusKey: 'unavailable',
      publicAccess: false,
      dcGuns: 8,
      acGuns: 0,
    },
  ]

  const roadSpeedsGeojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          osmId: '1001',
          name: '七一路',
          highway: 'primary',
          freeflowSpeedKmh: 50,
          scenarios: {
            weekday_morning: {
              speedKmh: 22.5,
              tti: 2.22,
              statusKey: 'congested',
            },
          },
        },
        geometry: {
          type: 'LineString',
          coordinates: [[113.819, 34.034], [113.824, 34.034]],
        },
      },
    ],
  }

  const impact = buildSitePostConstructionImpact({
    candidate: {
      id: 'cand_p1',
      code: 'P1',
      gridId: 'H1',
      coordinates: [113.82, 34.034],
      snappedRoadName: '七一路',
      estimatedLandPricePerM2: 2400,
      feasible: true,
    },
    stationConfig: { tier: 'standard', gunCount: 10, gunPowerKw: 120 },
    zoneGridIds,
    gridBaselines,
    candidateTravelMinutes,
    demandByGridId,
    demandSnapshot,
    stations,
    roadSpeedsGeojson,
    dayType: 'weekday',
    timePeriod: 'morning',
  })

  assert.ok(impact, '可建候选应返回完整四维评估对象')

  // 维度 1：空间覆盖与公平性
  assert.equal(impact.spatial.newlyCoveredGridCount, 2)
  assert.equal(impact.spatial.afterBlindCount, 0)
  assert.ok(impact.spatial.afterCoveragePct > impact.spatial.beforeCoveragePct)
  assert.ok(impact.spatial.avgMinutesDrop > 0)
  assert.ok(impact.spatial.afterGini < impact.spatial.beforeGini, '补盲后空间可达性基尼系数应下降')
  assert.equal(impact.spatial.highDemandZeroImproved, 1)
  assert.equal(impact.spatial.gridDemandChanges.length, 3)
  assert.equal(impact.spatial.gridDemandChanges.filter(g => g.newlyCovered).length, 2)
  assert.ok(impact.spatial.gridDemandChanges.some(g => g.pressureDrop > 0), '补盲/提速网格应产生正向需求减压')

  // 维度 2：周边老站减压与排队改善（自动过滤停运站，仅保留 2 座在服站且按距离排序，并按影响强度分级着色）
  assert.equal(impact.relief.relievedStations.length, 2)
  assert.equal(impact.relief.relievedStations[0].id, 'st_near_busy')
  assert.ok(impact.relief.relievedStations[0].loadDropPct > 0)
  assert.ok(impact.relief.relievedStations[0].afterLoadPct < impact.relief.relievedStations[0].beforeLoadPct)
  assert.ok(['strong', 'medium', 'mild'].includes(impact.relief.relievedStations[0].impactTier))
  assert.ok(impact.relief.relievedStations[0].impactStyle.strokeWeight > 0)
  assert.ok(impact.relief.avgLoadDropPct > 0)

  const strongTier = classifyReliefImpactTier({ loadDropPct: 16, queueDropMin: 4 })
  const mediumTier = classifyReliefImpactTier({ loadDropPct: 10, queueDropMin: 1 })
  const mildTier = classifyReliefImpactTier({ loadDropPct: 4, queueDropMin: 0 })
  assert.equal(strongTier.key, 'strong')
  assert.equal(mediumTier.key, 'medium')
  assert.equal(mildTier.key, 'mild')
  assert.ok(strongTier.strokeWeight > mediumTier.strokeWeight && mediumTier.strokeWeight > mildTier.strokeWeight)
  assert.notEqual(strongTier.strokeColor, mediumTier.strokeColor)
  assert.notEqual(mediumTier.strokeColor, mildTier.strokeColor)

  // 维度 3：24h 负荷曲线 + 配电容量 + 静态投资构成
  assert.equal(impact.loadEcon.hourlyCurve.length, 24)
  assert.ok(impact.loadEcon.dailyEnergyKwh > 0)
  assert.ok(impact.loadEcon.transformerKva >= 800)
  assert.equal(
    Number((impact.loadEcon.equipmentCostWan + impact.loadEcon.landCostWan).toFixed(1)),
    impact.loadEcon.totalInvestWan,
  )
  assert.ok(impact.loadEcon.paybackYears > 0)

  // 维度 4：S06 真实路网 TTI + 拥堵缓冲建议 + 双碳估算
  assert.equal(impact.trafficCarbon.accessRoad.roadName, '七一路')
  assert.equal(impact.trafficCarbon.accessRoad.fromRealS06, true)
  assert.ok(impact.trafficCarbon.accessRoad.tti > 1.9)
  assert.equal(impact.trafficCarbon.adviceTone, 'congested')
  assert.match(impact.trafficCarbon.bufferAdvice, /缓冲段/)
  assert.ok(impact.trafficCarbon.dailySavedDetourKm > 0)
  assert.ok(impact.trafficCarbon.annualCo2ReductionTons > 0)
  assert.match(impact.trafficCarbon.scenarioFootnote, /情景估算/)
})
