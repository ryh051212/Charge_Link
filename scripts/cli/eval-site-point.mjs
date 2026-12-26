// 常驻 JSONL 计算工作进程：复用经过全量单测验证的 site-selection-router.mjs，
// 避免每次 HTTP 请求都重复加载 OSM 路网与 S05 建筑索引。
import readline from 'node:readline'
import { SCENARIO_DEFINITIONS } from '../lib/road-speed-model.mjs'
import {
  computeTravelSecondsFromSnap,
  evaluateCustomSitePoint,
  evaluateDistrictBuildableOverview,
  evaluateStationIsochroneRings,
  getSiteSelectionRouter,
  isStationAvailableAtScenario,
  MAX_EXPLORE_SEC,
  runReverseNodeCosts,
} from '../lib/site-selection-router.mjs'
import { buildRegionAllPeriodBaseline } from '../lib/all-period-baseline.mjs'

const stationTravelCache = new Map()

// L01 仅存最近站。按同一情景重算各营业站的有向车程，显式为全部已吸附网格输出行（无可达站为空对象 {}），
// 未吸附网格列入 unsnappedGridIds，供前端区分「真实不可达盲区」与「未吸附/版本不匹配」。
function stationTravel({ scenario, region }) {
  const slot = SCENARIO_DEFINITIONS.find(item => item.key === scenario)
  if (!slot) throw new Error('选址情景无效')
  const router = getSiteSelectionRouter(region)
  const cacheKey = `${region || ''}:${scenario}`
  const cached = stationTravelCache.get(cacheKey)
  if (cached && cached.router === router) {
    return cached.result
  }

  const stationMinutesByGrid = {}
  const knownGridIds = []
  const unsnappedGridIds = []
  for (const grid of router.hexItems) {
    knownGridIds.push(grid.gridId)
    if (grid.isStrictSnapped && grid.extendedSnap) {
      stationMinutesByGrid[grid.gridId] = {}
    } else {
      unsnappedGridIds.push(grid.gridId)
    }
  }

  for (const station of router.availableBaseStations) {
    if (!station.snap || !isStationAvailableAtScenario(station.props, slot.timePeriod)) continue
    const costs = runReverseNodeCosts(station.snap, router, scenario)
    if (!costs) continue
    for (const grid of router.hexItems) {
      if (!grid.isStrictSnapped || !grid.extendedSnap) continue
      const seconds = computeTravelSecondsFromSnap(grid.extendedSnap, station.snap, costs, router.routableEdges, scenario)
      if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_EXPLORE_SEC) continue
      const minutes = stationMinutesByGrid[grid.gridId] ??= {}
      minutes[station.id] = seconds / 60
    }
  }
  const result = { stationMinutesByGrid, knownGridIds, unsnappedGridIds }
  stationTravelCache.set(cacheKey, { router, result })
  return result
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
})

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return

  let reqId = null
  try {
    const msg = JSON.parse(trimmed)
    reqId = msg.id ?? null
    let result
    if (msg.action === 'district_buildable') {
      result = evaluateDistrictBuildableOverview(msg.params || {})
    } else if (msg.action === 'station_travel') {
      result = stationTravel(msg.params || {})
    } else if (msg.action === 'station_isochrone_rings') {
      result = evaluateStationIsochroneRings(msg.params || {})
    } else if (msg.action === 'all_period_baseline') {
      result = buildRegionAllPeriodBaseline(msg.params || {})
    } else {
      result = evaluateCustomSitePoint(msg.params || {})
    }
    process.stdout.write(`${JSON.stringify({ id: reqId, ok: true, result })}\n`)
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({ id: reqId, ok: false, error: error?.message || '选点实时判别失败' })}\n`,
    )
  }
})
