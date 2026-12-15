import { computed, toValue } from 'vue'
import { buildGridDemandSnapshot, spatialIndexPointsToHexGrid } from '../models/gridDemand.js'
import { clampHexSideLength, generateWeiduHexGrid, HEX_SIDE_DEFAULT_M } from '../models/hexGrid.js'

export function useDemandGrids({
  boundary,
  displaySideM,
  analysisSideM = HEX_SIDE_DEFAULT_M,
  pois,
  stations,
  dayType,
  timePeriod,
  evTotalVehicles = null,
}) {
  // 解析研究区基准分析边长：默认 500m，大城市按 region.analysis_grid_side_m 自动对齐（500~2000m）
  const resolvedAnalysisSideM = computed(() => {
    const raw = Number(toValue(analysisSideM))
    if (!Number.isFinite(raw) || raw < HEX_SIDE_DEFAULT_M) return HEX_SIDE_DEFAULT_M
    return clampHexSideLength(raw, { allowLargeScale: true })
  })

  // L01 的路网耗时使用研究区基准分析网格，其编号只在同一套网格内有意义。
  const siteGrid = computed(() => {
    const geometry = toValue(boundary)
    return geometry
      ? generateWeiduHexGrid(geometry, resolvedAnalysisSideM.value, { allowLargeScale: true })
      : null
  })

  const displayGrid = computed(() => {
    const geometry = toValue(boundary)
    if (!geometry) return null
    const baseSide = resolvedAnalysisSideM.value
    const allowLarge = baseSide > HEX_SIDE_DEFAULT_M
    const requestedSide = clampHexSideLength(toValue(displaySideM), { allowLargeScale: allowLarge })
    const effectiveSide = allowLarge ? Math.max(baseSide, requestedSide) : requestedSide
    if (effectiveSide === baseSide) return siteGrid.value
    return generateWeiduHexGrid(geometry, effectiveSide, { allowLargeScale: allowLarge })
  })

  function indexGrid(grid) {
    if (!grid) return null
    return spatialIndexPointsToHexGrid(grid, toValue(pois), toValue(stations))
  }

  function calculateDemand(index) {
    if (!index) return null
    return buildGridDemandSnapshot(index, toValue(dayType), toValue(timePeriod), {
      evTotalVehicles: toValue(evTotalVehicles),
    })
  }

  const siteIndex = computed(() => indexGrid(siteGrid.value))
  const siteDemand = computed(() => calculateDemand(siteIndex.value))
  const siteAnalysis = computed(() => ({
    hexGrid: siteGrid.value,
    demandSnapshot: siteDemand.value,
  }))

  // 展示尺度与基准尺度一致时复用索引和需求，避免重复分配 POI 和站点。
  const displayIndex = computed(() => {
    if (displayGrid.value === siteGrid.value) return siteIndex.value
    return indexGrid(displayGrid.value)
  })
  const displayDemand = computed(() => {
    if (displayGrid.value === siteGrid.value) return siteDemand.value
    return calculateDemand(displayIndex.value)
  })

  return { displayGrid, displayIndex, displayDemand, siteGrid, siteAnalysis }
}
