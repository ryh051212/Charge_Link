import { computed, toValue } from 'vue'
import { mergeMcsDemandIntoSnapshot } from '../models/demandMcsAdapter.js'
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
  mcsPayload = null,
  demandMethod = 'poi_s04',
  demandQuantile = 'p50',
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

  const resolvedDisplaySideM = computed(() => {
    const baseSide = resolvedAnalysisSideM.value
    const allowLarge = baseSide > HEX_SIDE_DEFAULT_M
    const requestedSide = clampHexSideLength(toValue(displaySideM), { allowLargeScale: allowLarge })
    return allowLarge ? Math.max(baseSide, requestedSide) : requestedSide
  })

  const displayGrid = computed(() => {
    const geometry = toValue(boundary)
    if (!geometry) return null
    const baseSide = resolvedAnalysisSideM.value
    const allowLarge = baseSide > HEX_SIDE_DEFAULT_M
    const effectiveSide = resolvedDisplaySideM.value
    if (effectiveSide === baseSide) return siteGrid.value
    return generateWeiduHexGrid(geometry, effectiveSide, { allowLargeScale: allowLarge })
  })

  const isBaselineScale = computed(() => resolvedDisplaySideM.value === resolvedAnalysisSideM.value)

  // 生成基准分析网格版本签名（边长 + 网格数 + 首尾网格 ID），用于跨页与路网矩阵配对核验。
  const gridVersion = computed(() => {
    const features = siteGrid.value?.features
    if (!Array.isArray(features) || !features.length) return ''
    const firstId = features[0]?.properties?.gridId || ''
    const lastId = features[features.length - 1]?.properties?.gridId || ''
    return `hex_${resolvedAnalysisSideM.value}m_${features.length}_${firstId}_${lastId}`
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
  const siteDemand = computed(() => {
    const base = calculateDemand(siteIndex.value)
    if (!base) return null
    if (toValue(demandMethod) !== 'gfa_mcs') return base
    const payload = toValue(mcsPayload)
    if (!payload) return base
    // 版本或情景不匹配时返回 null，由此处显式保留 base（POI/S04），绝不混用不同边长编号
    return mergeMcsDemandIntoSnapshot(base, payload, {
      quantile: toValue(demandQuantile) === 'p90' ? 'p90' : 'p50',
      gridVersion: gridVersion.value,
    }) || base
  })
  const siteAnalysis = computed(() => ({
    hexGrid: siteGrid.value,
    spatialIndex: siteIndex.value,
    demandSnapshot: siteDemand.value,
    analysisSideM: resolvedAnalysisSideM.value,
    gridVersion: gridVersion.value,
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

  return {
    displayGrid,
    displayIndex,
    displayDemand,
    siteGrid,
    siteAnalysis,
    analysisSideM: resolvedAnalysisSideM,
    displaySideM: resolvedDisplaySideM,
    isBaselineScale,
    gridVersion,
  }
}
