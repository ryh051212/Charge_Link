import { computed, toValue } from 'vue'
import { buildGridDemandSnapshot, spatialIndexPointsToHexGrid } from '../models/gridDemand.js'
import { clampHexSideLength, generateWeiduHexGrid, HEX_SIDE_DEFAULT_M } from '../models/hexGrid.js'

export function useDemandGrids({ boundary, displaySideM, pois, stations, dayType, timePeriod }) {
  // L01 的路网耗时使用标准 500 米网格，其编号只在同一套网格内有意义。
  const siteGrid = computed(() => {
    const geometry = toValue(boundary)
    return geometry ? generateWeiduHexGrid(geometry, HEX_SIDE_DEFAULT_M) : null
  })

  const displayGrid = computed(() => {
    const geometry = toValue(boundary)
    if (!geometry) return null
    const sideM = clampHexSideLength(toValue(displaySideM))
    if (sideM === HEX_SIDE_DEFAULT_M) return siteGrid.value
    return generateWeiduHexGrid(geometry, sideM)
  })

  function indexGrid(grid) {
    if (!grid) return null
    return spatialIndexPointsToHexGrid(grid, toValue(pois), toValue(stations))
  }

  function calculateDemand(index) {
    if (!index) return null
    return buildGridDemandSnapshot(index, toValue(dayType), toValue(timePeriod))
  }

  const siteIndex = computed(() => indexGrid(siteGrid.value))
  const siteDemand = computed(() => calculateDemand(siteIndex.value))
  const siteAnalysis = computed(() => ({
    hexGrid: siteGrid.value,
    demandSnapshot: siteDemand.value,
  }))

  // 展示尺度也为 500 米时复用索引和需求，避免重复分配 POI 和站点。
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
