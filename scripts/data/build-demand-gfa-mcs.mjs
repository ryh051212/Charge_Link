#!/usr/bin/env node
// 魏都区需求分析升级离线流水线（P1 + P2 + P3 一体化，纯潜在需求，零站点依赖）
// 输出至 Cl资产整理/99_新数据待整理/魏都区需求GFA蒙特卡洛_D01_20261228/：
// - index.json：版本元数据、参数可辨识性说明、5 条硬守恒断言结果
// - maup_report.json：500 / 650 / 800 m 三尺度 MAUP 稳健性与 POI vs GFA 对比
// - hex_gfa_weights_500m.json：500 m 基准网格五类体量与邻接信息
// - sample_traces.json：第 1 轮典型虚拟代表车完整「电子行程卡」（便于核验与答辩展示）
// - demand_gfa_mcs_{scenario}.json（8 个情景）：可直接接入 twoStepAccess.js 的纯需求快照

import fs from 'node:fs'
import path from 'node:path'
import { assetRoot, resolveRegionAssetFile } from '../lib/source-paths.mjs'
import {
  buildHexGfaWeights,
  compareAllocationMethods,
  computeMaupSummary,
  DEMAND_ZONE_IDS,
} from '../lib/hex-gfa-dasymetric.mjs'
import { buildScenarioRoadGraph, computeHexTravelMatrices } from '../lib/demand-gravity-markov.mjs'
import { DEFAULT_MC_PARAMS, runDemandSocMonteCarlo } from '../lib/demand-soc-mc.mjs'
import {
  PERIOD_CHARGING_DEMAND_VEHICLES,
  spatialIndexPointsToHexGrid,
} from '../../frontend/src/features/map/models/gridDemand.js'
import { SCENARIO_DEFINITIONS } from '../lib/road-speed-model.mjs'

export const DEMAND_MCS_VERSION = 'D01_gfa_mcs_20261228'
export const DEMAND_MCS_REL_DIR = '99_新数据待整理/魏都区需求GFA蒙特卡洛_D01_20261228'

function parseArgs(argv) {
  const opts = {
    region: 'weidu',
    sigmaM: 200,
    spillEdgeMarginM: 250,
    replications: DEFAULT_MC_PARAMS.replications,
    sampleVehicleScale: 1,
    seed: DEFAULT_MC_PARAMS.seed,
    traceCount: 60,
    socTriggerCenter: DEFAULT_MC_PARAMS.socTriggerCenter,
    useSpeedAdjustedEnergy: DEFAULT_MC_PARAMS.useSpeedAdjustedEnergy,
    dryRun: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') opts.dryRun = true
    else if (arg === '--fixed-energy') opts.useSpeedAdjustedEnergy = false
    else if (arg === '--dynamic-energy') opts.useSpeedAdjustedEnergy = true
    else if (arg === '--region' && argv[i + 1]) opts.region = argv[++i]
    else if (arg === '--sigma' && argv[i + 1]) opts.sigmaM = Number(argv[++i])
    else if (arg === '--margin' && argv[i + 1]) opts.spillEdgeMarginM = Number(argv[++i])
    else if (arg === '--replications' && argv[i + 1]) opts.replications = Number(argv[++i])
    else if (arg === '--scale' && argv[i + 1]) opts.sampleVehicleScale = Number(argv[++i])
    else if (arg === '--seed' && argv[i + 1]) opts.seed = Number(argv[++i])
    else if (arg === '--traces' && argv[i + 1]) opts.traceCount = Number(argv[++i])
    else if (arg === '--soc-center' && argv[i + 1]) opts.socTriggerCenter = Number(argv[++i])
  }
  return opts
}

function readJson(region, key) {
  const filePath = resolveRegionAssetFile(region, key)
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`未找到受控资产文件：region=${region}, key=${key}, path=${filePath}`)
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function buildPoiSharesMap(hexGrid, poisGeoJSON) {
  const idx = spatialIndexPointsToHexGrid(hexGrid, poisGeoJSON, null)
  const out = new Map()
  for (const gid of idx.gridIds) {
    const counts = idx.gridMap.get(gid).counts
    const shares = {}
    for (const id of DEMAND_ZONE_IDS) {
      const total = idx.totalCountsByCategory[id] || 0
      shares[id] = total > 0 ? (counts[id] || 0) / total : 0
    }
    out.set(gid, shares)
  }
  return out
}

async function main() {
  const startedAt = Date.now()
  const opts = parseArgs(process.argv.slice(2))
  console.log(`[D01] 开始构建需求分析 GFA + 跨边平滑 + 重力马尔可夫 + SOC 蒙特卡洛资产 (region=${opts.region}, seed=${opts.seed}, reps=${opts.replications}, σ=${opts.sigmaM}m)`)

  const boundary = readJson(opts.region, 'boundary')
  const pois = readJson(opts.region, 'pois')
  const buildings = readJson(opts.region, 'city3dBuildings')
  const roadNetwork = readJson(opts.region, 'roadNetwork')
  const roadSpeeds = readJson(opts.region, 'roadSpeeds')

  // P1：三尺度 MAUP 校验（500 / 650 / 800 m）
  const gfaBySide = {}
  for (const side of [500, 650, 800]) {
    const t0 = Date.now()
    const res = buildHexGfaWeights({
      boundaryGeoJSON: boundary,
      buildingsGeoJSON: buildings,
      sideLengthM: side,
      sigmaM: opts.sigmaM,
      spillEdgeMarginM: opts.spillEdgeMarginM,
      parkingHubMode: 'blend',
    })
    gfaBySide[side] = res
    console.log(
      `  [P1] ${side}m: ${res.gridCount} 格 | 压边建筑 ${res.straddlingBuildings}/${res.clippedBuildingCount}`
      + ` | 守恒误差 exact=${res.conservation.exactRelError.toExponential(2)} smooth=${res.conservation.smoothedRelError.toExponential(2)}`
      + ` | ${Date.now() - t0}ms`,
    )
    if (!res.conservation.passed) {
      throw new Error(`P1 体量守恒失败（${side}m）`)
    }
  }

  const baseGfa = gfaBySide[500]
  const wdMorningTotals = Object.fromEntries(
    DEMAND_ZONE_IDS.map(id => [id, PERIOD_CHARGING_DEMAND_VEHICLES[id].weekday.morning]),
  )
  const poiShares500 = buildPoiSharesMap(baseGfa.hexGrid, pois)
  const methodComparison = compareAllocationMethods(baseGfa, poiShares500, wdMorningTotals)
  const maupScales = computeMaupSummary(gfaBySide, 500, wdMorningTotals)
  console.log(
    `  [P1 对照] 工作日上午 Top-10 Jaccard: POI vs GFA精确=${methodComparison.jaccardPoiVsExact},`
    + ` POI vs GFA平滑=${methodComparison.jaccardPoiVsSmoothed},`
    + ` Spearman(POI vs GFA平滑)=${methodComparison.spearmanPoiVsSmoothed}`,
  )

  // P2：8 情景有向路网最短耗时与距离矩阵（182 × 182）
  const travelMatricesByScenario = {}
  for (const sc of SCENARIO_DEFINITIONS) {
    const t0 = Date.now()
    const graph = buildScenarioRoadGraph(roadNetwork, roadSpeeds, sc.key)
    const mat = computeHexTravelMatrices({
      grids: baseGfa.grids,
      roadGraph: graph,
      sideLengthM: 500,
      maxSnapM: 1200,
    })
    travelMatricesByScenario[sc.key] = mat
    console.log(
      `  [P2] ${sc.key}: 吸附 ${mat.snappedCount}/${mat.totalGrids} 格`
      + ` | S06 命中边 ${mat.s06MatchedEdges}/${mat.totalUsableEdges}`
      + ` | 回退点对 ${mat.fallbackPairs}`
      + ` | ${Date.now() - t0}ms`,
    )
  }

  // P3：固定种子可追踪 SOC 蒙特卡洛正向模拟（纯潜在需求，完全不读充电站）
  const tMc = Date.now()
  const mc = runDemandSocMonteCarlo({
    grids: baseGfa.grids,
    travelMatricesByScenario,
    params: {
      seed: opts.seed,
      replications: opts.replications,
      sampleVehicleScale: opts.sampleVehicleScale,
      traceCount: opts.traceCount,
      socTriggerCenter: opts.socTriggerCenter,
      useSpeedAdjustedEnergy: opts.useSpeedAdjustedEnergy,
    },
  })
  console.log(
    `  [P3] MC 完成 (${Date.now() - tMc}ms): agents=${mc.numAgents} (weight=${mc.agentWeight})`
    + ` | energyMode=${mc.diagnostics.useSpeedAdjustedEnergy ? 'S06动态单耗' : '固定单耗'}`
    + ` (${mc.diagnostics.actualAvgEnergyKwhPerKm} kWh/km, 基准 ${mc.diagnostics.baseEnergyKwhPerKm})`
    + ` | globalPeakP50=${mc.globalPeakP50}`
    + ` | diagnostics=${JSON.stringify(mc.diagnostics)}`
    + ` | assertions=${JSON.stringify(mc.assertions)}`,
  )
  if (!mc.assertions.passed) {
    throw new Error(`P3 守恒断言未通过：${JSON.stringify(mc.assertions)}`)
  }

  for (const sc of Object.values(mc.scenarios)) {
    console.log(
      `    ${sc.scenarioKey}: P50=${sc.totals.chargingVehiclesP50} 辆`
      + ` (DC=${sc.totals.dcVehiclesP50} / AC=${sc.totals.acVehiclesP50})`
      + ` | ${sc.totals.energyKwhP50} kWh | ${sc.totals.gunMinutesP50} 枪·分`
      + ` | 单耗=${sc.totals.avgEnergyKwhPerKm} kWh/km`
      + ` | 均速=${sc.totals.avgSpeedKmh ?? '—'} km/h`
      + ` | 均分=${sc.districtMeanIndex}`,
    )
  }

  if (opts.dryRun) {
    console.log(`[D01] dry-run 模式结束，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s，未写入磁盘。`)
    return
  }

  const outDir = path.join(assetRoot(), DEMAND_MCS_REL_DIR)
  fs.mkdirSync(outDir, { recursive: true })

  // 写出 500 m 基准网格体量资产
  const gfaPayload = {
    version: DEMAND_MCS_VERSION,
    region: opts.region,
    sideLengthM: baseGfa.sideLengthM,
    gridVersion: baseGfa.gridVersion,
    sigmaM: baseGfa.sigmaM,
    spillEdgeMarginM: baseGfa.spillEdgeMarginM,
    maxCenterDistM: baseGfa.maxCenterDistM,
    parkingHubMode: baseGfa.parkingHubMode,
    totalBuildings: baseGfa.totalBuildings,
    clippedBuildingCount: baseGfa.clippedBuildingCount,
    straddlingBuildings: baseGfa.straddlingBuildings,
    buildingSourceCounts: baseGfa.buildingSourceCounts,
    totalInputGfa: baseGfa.totalInputGfa,
    outOfBoundaryGfa: baseGfa.outOfBoundaryGfa,
    inBoundaryTotalsExact: baseGfa.inBoundaryTotalsExact,
    inBoundaryTotalsSmoothed: baseGfa.inBoundaryTotalsSmoothed,
    conservation: baseGfa.conservation,
    grids: baseGfa.grids.map(g => ({
      gridId: g.gridId,
      col: g.col,
      row: g.row,
      centerLng: g.centerLng,
      centerLat: g.centerLat,
      buildingCount: g.buildingCount,
      parkingHubGfaSmoothed: Number(g.parkingHubGfaSmoothed.toFixed(1)),
      gfaSmoothed: Object.fromEntries(DEMAND_ZONE_IDS.map(id => [id, Number(g.gfaSmoothed[id].toFixed(1))])),
      sharesSmoothed: Object.fromEntries(DEMAND_ZONE_IDS.map(id => [id, Number(g.sharesSmoothed[id].toFixed(6))])),
      totalGfaSmoothed: Number(g.totalGfaSmoothed.toFixed(1)),
      neighborGridIds: g.neighborGridIds,
    })),
  }
  fs.writeFileSync(path.join(outDir, 'hex_gfa_weights_500m.json'), JSON.stringify(gfaPayload, null, 2), 'utf8')

  // 写出 MAUP 与方法对比报告
  const maupPayload = {
    version: DEMAND_MCS_VERSION,
    region: opts.region,
    sigmaM: opts.sigmaM,
    spillEdgeMarginM: opts.spillEdgeMarginM,
    scales: maupScales,
    poiVsGfaMorningComparison: methodComparison,
  }
  fs.writeFileSync(path.join(outDir, 'maup_report.json'), JSON.stringify(maupPayload, null, 2), 'utf8')

  // 写出第 1 轮典型车完整电子行程卡
  fs.writeFileSync(
    path.join(outDir, 'sample_traces.json'),
    JSON.stringify({
      version: DEMAND_MCS_VERSION,
      seed: opts.seed,
      note: '虚拟代表车仿真行程卡（用于核查 SOC 守恒与答辩展示，非真实车牌轨迹）',
      vehicles: mc.sampleTraces,
    }, null, 2),
    'utf8',
  )

  // 写出 8 个情景的纯需求快照（字段直连 twoStepAccess.js / gridDemand.js）
  for (const [key, sc] of Object.entries(mc.scenarios)) {
    const payload = {
      version: DEMAND_MCS_VERSION,
      method: 'gfa_mcs',
      isPureLatentDemand: true,
      dataNature: '情景式合成出行链 + 固定种子 Monte Carlo 正向模拟（非实测订单，不读取任何充电站供给）',
      region: opts.region,
      sideLengthM: 500,
      gridVersion: baseGfa.gridVersion,
      sigmaM: opts.sigmaM,
      seed: opts.seed,
      replications: opts.replications,
      totalRealVehicles: mc.totalRealVehicles,
      ...sc,
    }
    fs.writeFileSync(path.join(outDir, `demand_gfa_mcs_${key}.json`), JSON.stringify(payload), 'utf8')
  }

  // 写出总索引
  const indexPayload = {
    version: DEMAND_MCS_VERSION,
    generatedAt: new Date().toISOString(),
    region: opts.region,
    sideLengthM: 500,
    gridCount: baseGfa.gridCount,
    gridVersion: baseGfa.gridVersion,
    sigmaM: opts.sigmaM,
    spillEdgeMarginM: opts.spillEdgeMarginM,
    params: mc.params,
    energyConsumptionMeta: {
      mode: mc.diagnostics.useSpeedAdjustedEnergy ? 's06_speed_adjusted' : 'fixed_mean',
      baseEnergyKwhPerKm: mc.diagnostics.baseEnergyKwhPerKm,
      actualAvgEnergyKwhPerKm: mc.diagnostics.actualAvgEnergyKwhPerKm,
      weekdayAvgEnergyKwhPerKm: mc.diagnostics.weekdayAvgEnergyKwhPerKm,
      weekendAvgEnergyKwhPerKm: mc.diagnostics.weekendAvgEnergyKwhPerKm,
    },
    identifiability: {
      high: ['totalRealVehicles(许昌年鉴+公安部)', 'buildings_all.geojson GFA', 'road_network.json + S06速度'],
      medium: [
        'batteryKwh(38–75)',
        `energyKwhPerKm(base=${mc.diagnostics.baseEnergyKwhPerKm}, actual=${mc.diagnostics.actualAvgEnergyKwhPerKm})`,
        'socTargetMean(0.82)',
      ],
      low_scenario_only: ['socTriggerCenter(0.35)/HardFloor(0.20)', 'homeChargerEligibility', 'markovTransitionPrior', 'gravityBeta(0.14)'],
    },
    gfaConservation: baseGfa.conservation,
    mcDiagnostics: mc.diagnostics,
    mcAssertions: mc.assertions,
    globalPeakP50: mc.globalPeakP50,
    scenarios: Object.fromEntries(
      Object.entries(mc.scenarios).map(([key, sc]) => [key, {
        file: `demand_gfa_mcs_${key}.json`,
        districtMeanIndex: sc.districtMeanIndex,
        totals: sc.totals,
      }]),
    ),
    maupSummary: maupScales,
    poiVsGfaMorningComparison: methodComparison,
  }
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(indexPayload, null, 2), 'utf8')

  console.log(`[D01] 全部产物已写入 ${outDir}，总耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s。`)
}

main().catch(err => {
  console.error('[D01] 失败：', err)
  process.exit(1)
})
