import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { roundTo, SCENARIO_DEFINITIONS } from '../lib/road-speed-model.mjs'
import { SITE_SELECTION_ASSET_DIR } from '../lib/source-paths.mjs'
import {
  CANDIDATE_SNAP_MAX_M,
  computeTravelSecondsFromSnap,
  FIXED_TRAVEL_LIMIT_MIN,
  getSiteSelectionRouter,
  HEX_EXTENDED_SNAP_MAX_M,
  isStationAvailableAtScenario,
  L01_SITE_SELECTION_VERSION,
  MAX_EXPLORE_SEC,
  metricDistance,
  MIN_EXISTING_STATION_CLEARANCE_M,
  runReverseNodeCosts,
  snapMetricPoint,
  toMeters,
  TRAVEL_LIMIT_SEC,
  WEIDU_INTERNAL_ZONES,
} from '../lib/site-selection-router.mjs'
import { HEX_SIDE_DEFAULT_M } from '../../frontend/src/features/map/models/hexGrid.js'

// 魏都区「新增选址分析」固定 10 分钟纯道路耗时情景包生成脚本（L01 v3）：
// 直接复用 site-selection-router.mjs，将魏都区全部 182 个六边形按内部地理板块互斥划分为 5 个片区，
// 为每个片区筛选代表性高德公共停车场 POI 与深盲区非高速道路节点教学候选，并计算 8 情景单向耗时矩阵。

const MIN_CANDIDATE_SEPARATION_M = 550
const CANDIDATE_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']

function buildDefaultChecklist() {
  return {
    parking: 'pending',
    land: 'pending',
    roadAccess: 'pending',
    power: 'pending',
  }
}

function main() {
  const startMs = Date.now()
  const router = getSiteSelectionRouter()
  const outDir = path.join(router.root, SITE_SELECTION_ASSET_DIR)
  const regPath = path.join(router.root, '00_清单与使用说明/新增数据登记_20261204_新增选址候选与10分钟耗时L01_v3.txt')

  // 1. 按 5 大魏都区内部片区归组全部 182 格（互斥、无遗漏）
  const zones = WEIDU_INTERNAL_ZONES.map(def => {
    const zoneGrids = router.hexItems.filter(h => h.zoneId === def.id)
    const zoneGridIds = zoneGrids.map(g => g.gridId)
    const zoneGridSet = new Set(zoneGridIds)
    const sumLng = zoneGrids.reduce((acc, g) => acc + g.centerWgs84[0], 0)
    const sumLat = zoneGrids.reduce((acc, g) => acc + g.centerWgs84[1], 0)
    const centerWgs84 = [
      roundTo(sumLng / Math.max(1, zoneGrids.length), 6),
      roundTo(sumLat / Math.max(1, zoneGrids.length), 6),
    ]

    const refStations = router.availableBaseStations
      .filter(st => zoneGridSet.has(st.gridId))
      .slice(0, 3)
      .map((st, idx) => ({
        index: idx + 1,
        stationId: st.id,
        name: st.name,
        gridId: st.gridId,
        coordinates: st.coordsWgs84,
        insideZone: true,
      }))

    return {
      id: def.id,
      code: def.code,
      name: def.name,
      subtitle: def.subtitle,
      gridIds: zoneGridIds,
      gridCount: zoneGridIds.length,
      centerWgs84,
      defaultBudget: def.defaultBudget,
      maxRecommendedBudget: def.maxRecommendedBudget,
      maxZoneCandidates: def.maxZoneCandidates,
      referenceStations: refStations,
    }
  })

  // 2. 筛选有效高德公共停车场候选池（距既有公开站 >= 150 m 且可吸附普通道路）
  const parkingCandidatesPool = []
  for (const park of router.parkingPois) {
    let nearestExistingDist = Infinity
    for (const st of router.availableBaseStations) {
      const d = metricDistance(park.coordinates, st.coordsWgs84)
      if (d < nearestExistingDist) nearestExistingDist = d
    }
    if (nearestExistingDist < MIN_EXISTING_STATION_CLEARANCE_M) continue

    const [mx, my] = toMeters(park.coordinates)
    const snap = snapMetricPoint(mx, my, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
      excludeMotorway: true,
    })
    if (!snap) continue

    const nearestHex = router.hexItems.reduce((best, h) => {
      const d = metricDistance(park.coordinates, h.centerWgs84)
      return !best || d < best.d ? { h, d } : best
    }, null)?.h

    parkingCandidatesPool.push({
      rawId: park.id,
      name: park.name,
      address: park.address,
      rawCategory: park.rawCategory,
      coordinates: park.coordinates,
      gridId: nearestHex?.gridId || null,
      zoneId: nearestHex?.zoneId || null,
      sourceType: 'amap_parking_poi',
      sourceLabel: '高德公共停车场 POI',
      snap,
      nearestExistingStationDistM: Math.round(nearestExistingDist),
    })
  }

  // 3. 用 weekday_morning 作为参考基准，为每个内部片区挑选 2–3 处高价值且空间分散的候选场地
  const refScenarioKey = 'weekday_morning'
  const refBaselineSecByGrid = new Map()
  for (const st of router.stationItems) {
    if (!st.snap || !isStationAvailableAtScenario(st.props, 'morning')) continue
    const nodeCosts = runReverseNodeCosts(st.snap, router, refScenarioKey, MAX_EXPLORE_SEC)
    if (!nodeCosts) continue
    for (const h of router.hexItems) {
      if (!h.extendedSnap) continue
      const sec = computeTravelSecondsFromSnap(h.extendedSnap, st.snap, nodeCosts, router.routableEdges, refScenarioKey)
      if (sec <= MAX_EXPLORE_SEC) {
        const prev = refBaselineSecByGrid.get(h.gridId)
        if (prev === undefined || sec < prev) refBaselineSecByGrid.set(h.gridId, sec)
      }
    }
  }

  const selectedCandidateMap = new Map()
  const usedRawCandidateIds = new Set()
  const zoneCandidateIds = {}

  for (const zone of zones) {
    const zoneGridItems = zone.gridIds.map(id => router.hexById.get(id)).filter(Boolean)
    const zoneBlindItems = zoneGridItems.filter(h => {
      if (!h.isStrictSnapped) return true
      const baseSec = refBaselineSecByGrid.get(h.gridId)
      return baseSec === undefined || baseSec > TRAVEL_LIMIT_SEC
    })

    // 优先考虑归属本片区的高德公共停车场 POI
    const zoneParkings = parkingCandidatesPool.filter(cand => (
      !usedRawCandidateIds.has(cand.rawId) && cand.zoneId === zone.id
    ))

    const scoredParkings = []
    for (const cand of zoneParkings) {
      const nodeCosts = runReverseNodeCosts(cand.snap, router, refScenarioKey, TRAVEL_LIMIT_SEC)
      if (!nodeCosts) continue
      let newlyCoveredCount = 0
      let totalTimeSavedSec = 0
      for (const h of zoneGridItems) {
        if (!h.extendedSnap) continue
        const sec = computeTravelSecondsFromSnap(h.extendedSnap, cand.snap, nodeCosts, router.routableEdges, refScenarioKey)
        if (sec > TRAVEL_LIMIT_SEC) continue
        const baseSec = refBaselineSecByGrid.get(h.gridId)
        const wasBlind = !h.isStrictSnapped || baseSec === undefined || baseSec > TRAVEL_LIMIT_SEC
        if (wasBlind) newlyCoveredCount += 1
        if (baseSec !== undefined && sec < baseSec) {
          totalTimeSavedSec += baseSec - sec
        }
      }
      scoredParkings.push({ cand, newlyCoveredCount, totalTimeSavedSec })
    }

    scoredParkings.sort((a, b) => (
      b.newlyCoveredCount - a.newlyCoveredCount
      || b.totalTimeSavedSec - a.totalTimeSavedSec
      || a.cand.rawId.localeCompare(b.cand.rawId)
    ))

    const pickedForZone = []
    const coveredBlindByPicked = new Set()

    // 若本片区存在盲区，先收入能补盲的高德停车场；若全片区无盲区（如东城片区），收入最能缩短车程的 2 处真实停车场
    const targetParkingLimit = zoneBlindItems.length > 0 ? 2 : 2
    for (const entry of scoredParkings) {
      if (pickedForZone.length >= targetParkingLimit) break
      if (zoneBlindItems.length > 0 && entry.newlyCoveredCount === 0 && pickedForZone.length > 0) continue
      const tooClose = pickedForZone.some(
        existing => metricDistance(existing.coordinates, entry.cand.coordinates) < MIN_CANDIDATE_SEPARATION_M,
      )
      if (tooClose) continue
      pickedForZone.push(entry.cand)
      usedRawCandidateIds.add(entry.cand.rawId)

      const nodeCosts = runReverseNodeCosts(entry.cand.snap, router, refScenarioKey, TRAVEL_LIMIT_SEC)
      for (const h of zoneBlindItems) {
        if (!h.extendedSnap || !nodeCosts) continue
        const sec = computeTravelSecondsFromSnap(h.extendedSnap, entry.cand.snap, nodeCosts, router.routableEdges, refScenarioKey)
        if (sec <= TRAVEL_LIMIT_SEC) coveredBlindByPicked.add(h.gridId)
      }
    }

    // 针对剩余尚未被停车场覆盖的盲区，显式补充排除高速主线的非高速道路节点教学候选
    const remainingBlind = zoneBlindItems
      .filter(h => !coveredBlindByPicked.has(h.gridId))
      .sort((a, b) => {
        const secA = refBaselineSecByGrid.get(a.gridId) ?? 9999
        const secB = refBaselineSecByGrid.get(b.gridId) ?? 9999
        return secB - secA || a.gridId.localeCompare(b.gridId)
      })

    for (const h of remainingBlind) {
      if (pickedForZone.length >= Math.min(3, zone.maxZoneCandidates)) break
      const [hx, hy] = toMeters(h.centerWgs84)
      const localRoadSnap = snapMetricPoint(hx, hy, HEX_EXTENDED_SNAP_MAX_M, router.segGrid, router.routableEdges, {
        excludeMotorway: true,
      })
      if (!localRoadSnap) continue

      const roadCoords = [roundTo(localRoadSnap.projectedWgs84[0], 6), roundTo(localRoadSnap.projectedWgs84[1], 6)]
      const tooClose = pickedForZone.some(
        existing => metricDistance(existing.coordinates, roadCoords) < MIN_CANDIDATE_SEPARATION_M,
      )
      if (tooClose) continue

      const [rx, ry] = toMeters(roadCoords)
      const demoSnap = snapMetricPoint(rx, ry, CANDIDATE_SNAP_MAX_M, router.segGrid, router.routableEdges, {
        excludeMotorway: true,
      })
      if (!demoSnap) continue

      const nodeCosts = runReverseNodeCosts(demoSnap, router, refScenarioKey, TRAVEL_LIMIT_SEC)
      if (!nodeCosts) continue

      const newlyCoveredHere = []
      for (const bh of zoneBlindItems) {
        if (coveredBlindByPicked.has(bh.gridId) || !bh.extendedSnap) continue
        const sec = computeTravelSecondsFromSnap(bh.extendedSnap, demoSnap, nodeCosts, router.routableEdges, refScenarioKey)
        if (sec <= TRAVEL_LIMIT_SEC) newlyCoveredHere.push(bh.gridId)
      }
      if (newlyCoveredHere.length === 0) continue

      const roadLabel = demoSnap.roadName ? `${demoSnap.roadName}沿线` : `${h.gridId} 道路接入点`
      const demoCand = {
        rawId: `demo:${zone.id}:${h.gridId}`,
        name: `${roadLabel}（教学候选）`,
        address: `位于 ${h.gridId} 附近普通机动道路节点（已排除高速主线），待核查真实用地与停车位`,
        rawCategory: '教学候选;道路接入点（非实测场地）',
        coordinates: roadCoords,
        gridId: h.gridId,
        zoneId: zone.id,
        sourceType: 'road_node_demo',
        sourceLabel: '道路节点教学候选（非实测场地）',
        snap: demoSnap,
        nearestExistingStationDistM: null,
      }
      pickedForZone.push(demoCand)
      usedRawCandidateIds.add(demoCand.rawId)
      for (const gid of newlyCoveredHere) coveredBlindByPicked.add(gid)
    }

    zoneCandidateIds[zone.id] = []
    pickedForZone.forEach((cand, idx) => {
      const code = CANDIDATE_LETTERS[idx] || String(idx + 1)
      const candidateId = `${zone.id}_${code}`
      zoneCandidateIds[zone.id].push(candidateId)
      selectedCandidateMap.set(candidateId, {
        id: candidateId,
        code,
        zoneId: zone.id,
        zoneCode: zone.code,
        rawId: cand.rawId,
        name: cand.name,
        shortName: `候选 ${code} · ${cand.name.replace(/（教学候选）$/, '')}`,
        address: cand.address,
        rawCategory: cand.rawCategory,
        sourceType: cand.sourceType,
        sourceLabel: cand.sourceLabel,
        gridId: cand.gridId,
        coordinates: cand.coordinates,
        snapDistM: Math.round(cand.snap.distM),
        snappedRoadName: cand.snap.roadName || null,
        nearestExistingStationDistM: cand.nearestExistingStationDistM,
        feasible: true,
        defaultChecklist: buildDefaultChecklist(),
        snap: cand.snap,
      })
    })
  }

  const allCandidates = [...selectedCandidateMap.values()]

  // 4. 输出全部 8 情景 JSON
  fs.mkdirSync(outDir, { recursive: true })
  const indexScenarios = []

  for (const sc of SCENARIO_DEFINITIONS) {
    const scStart = Date.now()
    const bestBaseline = new Map()
    let availableStationCount = 0

    for (const st of router.stationItems) {
      if (!st.snap || !isStationAvailableAtScenario(st.props, sc.timePeriod)) continue
      availableStationCount += 1
      const nodeCosts = runReverseNodeCosts(st.snap, router, sc.key, MAX_EXPLORE_SEC)
      if (!nodeCosts) continue

      for (const h of router.hexItems) {
        if (!h.extendedSnap) continue
        const sec = computeTravelSecondsFromSnap(h.extendedSnap, st.snap, nodeCosts, router.routableEdges, sc.key)
        if (sec > MAX_EXPLORE_SEC) continue
        const prev = bestBaseline.get(h.gridId)
        if (!prev || sec < prev.sec) {
          bestBaseline.set(h.gridId, { sec, stationId: st.id, stationName: st.name })
        }
      }
    }

    const gridBaselines = {}
    let strictCoveredCount = 0
    let blindCount = 0

    for (const h of router.hexItems) {
      const hit = bestBaseline.get(h.gridId)
      const baselineMinutes = hit ? roundTo(hit.sec / 60, 1) : null
      const routeStatus = !h.extendedSnap
        ? 'unreachable'
        : (!h.isStrictSnapped ? 'distant_snap' : (hit ? 'ok' : 'unreachable'))
      const baselineCovered = Boolean(h.isStrictSnapped && hit && hit.sec <= TRAVEL_LIMIT_SEC)
      if (baselineCovered) strictCoveredCount += 1
      else blindCount += 1

      gridBaselines[h.gridId] = {
        gridId: h.gridId,
        zoneId: h.zoneId,
        centerWgs84: [roundTo(h.centerWgs84[0], 6), roundTo(h.centerWgs84[1], 6)],
        baselineMinutes,
        baselineCovered,
        baselineStationId: hit?.stationId || null,
        baselineStationName: hit?.stationName || null,
        routeStatus,
        snapDistM: h.snapDistM,
      }
    }

    const candidateTravelMinutes = {}
    for (const cand of allCandidates) {
      const nodeCosts = runReverseNodeCosts(cand.snap, router, sc.key, MAX_EXPLORE_SEC)
      const gridMinutes = {}
      if (nodeCosts) {
        for (const h of router.hexItems) {
          if (!h.extendedSnap) continue
          const sec = computeTravelSecondsFromSnap(h.extendedSnap, cand.snap, nodeCosts, router.routableEdges, sc.key)
          if (sec <= MAX_EXPLORE_SEC) {
            gridMinutes[h.gridId] = roundTo(sec / 60, 1)
          }
        }
      }
      candidateTravelMinutes[cand.id] = gridMinutes
    }

    const serializableCandidates = allCandidates.map(({ snap, ...rest }) => rest)
    const serializableZones = zones.map(z => ({
      ...z,
      candidateIds: zoneCandidateIds[z.id] || [],
      baselineCoveredGridCount: z.gridIds.filter(id => gridBaselines[id]?.baselineCovered).length,
      baselineBlindGridCount: z.gridIds.filter(id => !gridBaselines[id]?.baselineCovered).length,
    }))

    const payload = {
      metadata: {
        version: L01_SITE_SELECTION_VERSION,
        generatedAt: new Date().toISOString(),
        scenarioKey: sc.key,
        scenarioLabel: sc.label,
        dayType: sc.dayType,
        timePeriod: sc.timePeriod,
        travelLimitMinutes: FIXED_TRAVEL_LIMIT_MIN,
        maxExploreMinutes: MAX_EXPLORE_SEC / 60,
        hexSideLengthM: HEX_SIDE_DEFAULT_M,
        totalGridCount: router.hexItems.length,
        zoneCount: serializableZones.length,
        availableStationCount,
        baselineCoveredGridCount: strictCoveredCount,
        baselineBlindGridCount: blindCount,
        parkingPoiPoolCount: parkingCandidatesPool.length,
        selectedCandidateCount: serializableCandidates.length,
        dataNature: '魏都区 5 大内部地理片区（182 格全覆盖）+ S06 固定 10 分钟有向分时路网 + 高德停车场 POI 与显式标注教学候选（情景模拟，非实测施工条件）',
        crs: 'EPSG:4326',
      },
      zones: serializableZones,
      candidates: serializableCandidates,
      gridBaselines,
      candidateTravelMinutes,
    }

    const fileName = `site_selection_10min_${sc.key}.json`
    fs.writeFileSync(path.join(outDir, fileName), `${JSON.stringify(payload, null, 2)}\n`, 'utf8')

    indexScenarios.push({
      scenarioKey: sc.key,
      label: sc.label,
      dayType: sc.dayType,
      timePeriod: sc.timePeriod,
      fileName,
      availableStationCount,
      baselineCoveredGridCount: strictCoveredCount,
      baselineBlindGridCount: blindCount,
      durationMs: Date.now() - scStart,
    })

    console.log(
      `[L01 v3] ${sc.key} 完成：5 片区共 ${router.hexItems.length} 格，既有 10 分钟覆盖 ${strictCoveredCount}/${router.hexItems.length}（盲区 ${blindCount}），候选 ${serializableCandidates.length} 处（${Date.now() - scStart} ms）`,
    )
  }

  const indexPayload = {
    version: L01_SITE_SELECTION_VERSION,
    generatedAt: new Date().toISOString(),
    travelLimitMinutes: FIXED_TRAVEL_LIMIT_MIN,
    zoneCount: zones.length,
    totalGridCount: router.hexItems.length,
    candidateCount: allCandidates.length,
    parkingPoiPoolCount: parkingCandidatesPool.length,
    scenarios: indexScenarios,
  }
  fs.writeFileSync(path.join(outDir, 'index.json'), `${JSON.stringify(indexPayload, null, 2)}\n`, 'utf8')

  const regLines = [
    `登记日期：2026-12-04`,
    `数据版本：${L01_SITE_SELECTION_VERSION}`,
    `存放位置：${SITE_SELECTION_ASSET_DIR}/`,
    `生成脚本：scripts/data/build-site-selection-scenarios.mjs（共享路由引擎 scripts/lib/site-selection-router.mjs）`,
    `固定阈值：${FIXED_TRAVEL_LIMIT_MIN} 分钟纯驾车道路耗时（不计排队），与 S06/S07 保持一致`,
    '供给来源：S04 既有站情景补全集，按 opening_hours 与 daily_open_hours 筛选代表时刻的营业站。',
    '版本关系：L01 v2 作为原口径对照保留，L01 v3 为修正营业时段后的现状基线。',
    `内部片区划分（182 格全覆盖、互斥无遗漏）：`,
    ...zones.map(z => `  - ${z.name}：${z.gridCount} 格，默认候选 ${(zoneCandidateIds[z.id] || []).length} 处`),
    `候选构成：共 ${allCandidates.length} 处（高德公共停车场 POI ${allCandidates.filter(c => c.sourceType === 'amap_parking_poi').length} 处，非高速道路节点教学候选 ${allCandidates.filter(c => c.sourceType === 'road_node_demo').length} 处）`,
    `数据性质：情景分析与规划学习数据；真实停车位、产权、道路出入口与配电容量需现场踏勘核实。`,
  ]
  fs.mkdirSync(path.dirname(regPath), { recursive: true })
  fs.writeFileSync(regPath, `${regLines.join('\n')}\n`, 'utf8')

  console.log(`[L01 v3] 全部 8 情景与登记说明生成完毕，总耗时 ${Date.now() - startMs} ms`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
