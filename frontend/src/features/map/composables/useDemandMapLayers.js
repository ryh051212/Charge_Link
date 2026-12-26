import { computed, ref, shallowRef, toRaw, watch } from 'vue'
import { fetchWeiduBoundary, fetchWeiduPois } from '../api/mapData.js'
import {
  computeGeoJSONBounds,
  getDemandHeatLegendGradient,
  getHexDemandFillStyle,
  toMapCoordinate,
  toMapGeoJSON,
} from '../config/basemaps.js'
import {
  clampHexSideLength,
  extractGridFeatureSummary,
  findHexGridSummaryAtLngLat,
  HEX_SIDE_DEFAULT_M,
} from '../models/hexGrid.js'
import { countPoiCategories, POI_CATEGORIES } from '../models/poiLayers.js'
import {
  buildTopDemandGrids,
  DAY_TYPE_LABELS,
  getGridDemandDetail,
  resolveDemandHexFillStyle,
  TIME_PERIOD_LABELS,
} from '../models/gridDemand.js'
import { buildHexZoneSectorsGeoJSON, enrichHexGridFor3D } from '../models/map3dStyle.js'
import { resolveServiceGridCoverageStyle } from '../../service/models/serviceGridCoverage.js'
import { useDemandGrids } from './useDemandGrids.js'

const POI_COLOR_BY_CATEGORY = Object.fromEntries(POI_CATEGORIES.map(cat => [cat.id, cat.color]))

function extractPolygonPaths(geojson) {
  const paths = []
  const features = geojson?.type === 'FeatureCollection' ? geojson.features : [geojson]
  for (const feature of features) {
    const geom = feature?.geometry || feature
    if (!geom) continue
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      paths.push(geom.coordinates)
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const polyCoords of geom.coordinates) {
        paths.push(polyCoords)
      }
    }
  }
  return paths
}

/**
 * 需求分析模块图层管理（魏都区行政边界、500–800m 六边形热力网格、五类 POI 懒加载图层与 3D 底面衍生数据）。
 */
export function findSharedEdgeMidpoint(ringA, ringB) {
  if (!Array.isArray(ringA) || !Array.isArray(ringB)) return null
  const eps = 5e-5
  const shared = []
  for (const a of ringA) {
    if (!Array.isArray(a) || a.length < 2) continue
    const match = ringB.find(b => Array.isArray(b) && b.length >= 2 && Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps)
    if (!match) continue
    const exists = shared.some(s => Math.abs(s[0] - a[0]) < eps && Math.abs(s[1] - a[1]) < eps)
    if (!exists) shared.push([a[0], a[1]])
    if (shared.length >= 2) {
      return [(shared[0][0] + shared[1][0]) / 2, (shared[0][1] + shared[1][1]) / 2]
    }
  }
  return null
}

export function useDemandMapLayers({
  getMap,
  getAMap,
  mapLoaded,
  focusStation,
  isUnmounted,
  dayType,
  timePeriod,
  selectedGrid,
  activeMeasureTool,
  isDemandTab,
  isMonitoringTab,
  isSitesTab,
  is3DMode,
  darkTheme,
  getIsDarkBasemapActive,
  map3dConfig,
  rawPoisWgs84: externalRawPoisWgs84 = null,
  rawStationsWgs84,
  regionId = () => '',
  evTotalVehicles = () => null,
  analysisGridSideM = () => HEX_SIDE_DEFAULT_M,
  getActiveGridOrigin,
  getSiteShowDemandHex,
  getLocating,
  userLocationWgs84,
  demandMapMetric = () => 'index',
  demandActiveGapTier = () => '',
  demandGapSummary = () => null,
  demandWhatIfDegradedIds = () => [],
  isServiceGridCoverageActive = () => false,
  getServiceGridCoverageAccess = () => null,
  getServiceGridAvgQueueById = () => null,
  getServiceGridMetric = () => 'sat',
  getSelectedServiceGridId = () => '',
  onSelectServiceGrid = null,
  fitDistrictBounds,
  emitSelectGrid,
  updateSelectedGridProjection,
}) {
  const boundaryLoading = ref(false)
  const boundaryLoaded = ref(false)
  const boundaryError = ref('')
  const boundaryVisible = ref(true)

  const hexSideLengthM = ref(HEX_SIDE_DEFAULT_M)
  const hexGridVisible = ref(true)
  const hexGridStats = ref(null)
  const calloutOpen = ref(false)

  const poiLoading = ref(false)
  const poiLoaded = ref(false)
  const poiError = ref('')
  const poiVisible = ref(false)
  const poiCounts = ref({})
  const poiTotalCount = ref(0)
  const enabledPoiCategories = ref([])

  const rawPoisWgs84 = externalRawPoisWgs84 || shallowRef(null)
  const rawBoundaryGeojson = shallowRef(null)

  let boundaryBoundsGcj02 = null
  let boundaryPolygons = []
  let hexPolygonsById = new Map()
  let hexSummariesById = new Map()
  let hexRingsById = new Map()
  let hoverGridId = ''
  let hoveredFromSelected = false
  let lastExitedSelectedAt = 0
  let hexResetMarker = null
  let hexResetHideTimer = null
  let hexResetCleanup = null
  let poiOverlayGroupsByCategory = new Map()
  let poiGcj02FeaturesByCategory = new Map()
  let boundaryAbortController = null
  let poiAbortController = null
  let autoSelectionMode = ''
  let userHasManuallyChangedGrid = false
  let lastHexClickTimestamp = 0

  const {
    displayGrid: rawHexGridWgs84,
    displayIndex: spatialGridIndex,
    displayDemand: demandSnapshot,
    siteGrid,
    siteAnalysis,
    analysisSideM,
    isBaselineScale,
    gridVersion,
  } = useDemandGrids({
    boundary: rawBoundaryGeojson,
    displaySideM: hexSideLengthM,
    analysisSideM: analysisGridSideM,
    pois: rawPoisWgs84,
    stations: rawStationsWgs84,
    dayType,
    timePeriod,
    evTotalVehicles,
  })

  // 大城市模式（基准边长 > 500m）放宽滑块与程序设置上限至 HEX_SIDE_LARGE_MAX_M（2000m）
  const allowLargeScale = computed(() => {
    const raw = Number(analysisGridSideM?.())
    const safeBase = Number.isFinite(raw) && raw >= HEX_SIDE_DEFAULT_M
      ? clampHexSideLength(raw, { allowLargeScale: true })
      : HEX_SIDE_DEFAULT_M
    return safeBase > HEX_SIDE_DEFAULT_M
  })

  // 切换研究区时，大城市默认对齐至 region.analysis_grid_side_m，小区域恢复 500m
  watch(
    () => Number(analysisGridSideM?.()) || HEX_SIDE_DEFAULT_M,
    (nextBaseSide) => {
      const safeSide = clampHexSideLength(nextBaseSide, { allowLargeScale: true })
      if (hexSideLengthM.value !== safeSide) {
        hexSideLengthM.value = safeSide
      }
    },
    { immediate: true },
  )

  const selectedGridDetail = computed(() => {
    const sel = selectedGrid()
    if (!sel?.gridId) return null
    if (sel.sideLengthM != null && sel.sideLengthM !== hexSideLengthM.value) return null
    return getGridDemandDetail(demandSnapshot.value, sel.gridId)
  })

  // 格内站点独立叠放在全局站网之上。抽屉和地图共用详情对象，按原始对象定位，避免同名站串亮。
  const gridStationPins = new Map()
  const gridStationZ = 200
  let highlightedPin = null

  function highlightDemandStation(station) {
    const pin = gridStationPins.get(toRaw(station)) ?? null
    if (pin === highlightedPin) return
    if (highlightedPin) {
      highlightedPin.content.classList.remove('is-highlighted')
      highlightedPin.marker.setzIndex(gridStationZ)
    }
    highlightedPin = pin
    if (pin) {
      pin.content.classList.add('is-highlighted')
      pin.marker.setzIndex(gridStationZ + 100)
    }
  }

  function clearGridStationPins() {
    highlightDemandStation(null)
    const markers = []
    for (const { marker, enter, leave, click } of gridStationPins.values()) {
      marker.off('mouseover', enter)
      marker.off('mouseout', leave)
      marker.off('click', click)
      markers.push(marker)
    }
    if (markers.length) getMap()?.remove(markers)
    gridStationPins.clear()
  }

  const visibleGridStations = computed(() => {
    // 离线计算只需要网格数据，不依赖底图和页面状态。
    if (!mapLoaded?.value || !isDemandTab.value || is3DMode.value) return null
    const detail = selectedGridDetail.value
    if (detail?.stationsLoaded === false || !Array.isArray(detail?.stations)) return null
    return detail.stations
  })

  function syncGridStationPins(stations) {
    clearGridStationPins()
    if (!stations?.length || isUnmounted()) return
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return

    const markers = []
    for (const station of stations) {
      const { lng, lat } = station ?? {}
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) continue
      const key = toRaw(station)
      if (gridStationPins.has(key)) continue
      const content = document.createElement('div')
      content.className = 'demand-station-pin'
      const label = document.createElement('span')
      label.textContent = station.name || '充电站'
      content.append(label)
      const marker = new AMapRef.Marker({
        position: toMapCoordinate([lng, lat], 'street'),
        content,
        anchor: 'center',
        zIndex: gridStationZ,
        bubble: false,
      })
      const enter = () => {
        if (gridStationPins.get(key)?.marker === marker) highlightDemandStation(station)
      }
      const leave = () => {
        if (highlightedPin?.marker === marker) highlightDemandStation(null)
      }
      const click = () => {
        if (!activeMeasureTool() && gridStationPins.get(key)?.marker === marker) focusStation(station)
      }
      marker.on('mouseover', enter)
      marker.on('mouseout', leave)
      marker.on('click', click)
      gridStationPins.set(key, { marker, content, enter, leave, click })
      markers.push(marker)
    }
    if (markers.length) map.add(markers)
  }

  const stopGridStationPins = watch(visibleGridStations, syncGridStationPins, { immediate: true })

  // 格内详情只保留 id、名称和类别；坐标从同一空间索引按格取回，不能仅凭名称或 id 跨格匹配。
  const gridPoiPoints = computed(() => {
    const gridId = selectedGridDetail.value?.gridId
    const points = spatialGridIndex.value?.searchablePoints
    if (!gridId || !Array.isArray(points)) return []
    return points.filter(point => point.kind === 'poi' && point.gridId === gridId)
  })

  let gridPoiPins = []
  function clearGridPoiPins() {
    if (!gridPoiPins.length) return
    getMap()?.remove(gridPoiPins)
    gridPoiPins = []
  }

  function setDemandGridPoiCategory(categoryId) {
    clearGridPoiPins()
    if (!Object.hasOwn(POI_COLOR_BY_CATEGORY, categoryId) || !mapLoaded?.value || isUnmounted()) return
    if (!isDemandTab.value || is3DMode.value) return
    const map = getMap()
    const AMapRef = getAMap()
    const detail = selectedGridDetail.value
    if (!map || !AMapRef || !detail?.poisLoaded || !Array.isArray(detail.pois)) return

    const ids = new Set(detail.pois.filter(poi => poi.category === categoryId).map(poi => poi.id))
    if (!ids.size) return
    for (const point of gridPoiPoints.value) {
      if (point.category !== categoryId || !ids.has(point.id)) continue
      const { lng, lat } = point
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) continue
      const content = document.createElement('div')
      content.className = 'demand-grid-poi-pin'
      content.style.backgroundColor = POI_COLOR_BY_CATEGORY[categoryId]
      const label = document.createElement('span')
      label.textContent = point.name || point.categoryLabel || '兴趣点'
      content.append(label)
      // 标签仅由 CSS 悬停控制，不在标点上注册额外的 SDK 事件。
      gridPoiPins.push(new AMapRef.Marker({
        position: toMapCoordinate([lng, lat], 'street'),
        content,
        anchor: 'center',
        zIndex: 180,
        bubble: false,
      }))
    }
    if (gridPoiPins.length) map.add(gridPoiPins)
  }

  const stopGridPoiPins = watch([
    () => selectedGrid()?.gridId, () => selectedGridDetail.value?.pois,
    () => mapLoaded?.value, () => isDemandTab?.value, () => is3DMode?.value, regionId,
  ], clearGridPoiPins)

  const topDemandGrids = computed(() => (
    buildTopDemandGrids(rawHexGridWgs84.value, demandSnapshot.value, { limit: 20 })
  ))

  const showDemandScale = computed(() => isDemandTab.value && hexGridVisible.value && !is3DMode.value)
  const demandScaleGradient = computed(() => getDemandHeatLegendGradient({ darkTheme: darkTheme() }))
  const demandScaleScenario = computed(() => `${DAY_TYPE_LABELS[dayType()]} · ${TIME_PERIOD_LABELS[timePeriod()]}`)

  const enrichedHexGridFor3D = computed(() => (
    enrichHexGridFor3D(
      rawHexGridWgs84.value,
      demandSnapshot.value,
      map3dConfig(),
      { darkMode: Boolean(darkTheme()) },
    )
  ))

  const hexZoneSectorsFor3D = computed(() => (
    buildHexZoneSectorsGeoJSON(
      rawHexGridWgs84.value,
      demandSnapshot.value,
      selectedGrid()?.gridId || '',
      {
        scale: map3dConfig()?.groundSectorsScale ?? 1.0,
        highlightedZoneId: map3dConfig()?.highlightedZoneId || '',
      },
    )
  ))

  const poiCategoryItems = computed(() => (
    POI_CATEGORIES.map(category => ({
      ...category,
      count: poiLoaded.value ? (poiCounts.value[category.id] ?? 0) : null,
      visible: enabledPoiCategories.value.includes(category.id),
    }))
  ))

  const activePoiLegendCategories = computed(() => {
    if (!poiVisible.value) return []
    return POI_CATEGORIES.filter(category => enabledPoiCategories.value.includes(category.id))
  })

  function computeHexPolygonOptions(gridId) {
    const snapshot = demandSnapshot.value
    const poisReady = Boolean(snapshot?.poisLoaded && snapshot?.detailsByGridId instanceof Map)
    const detail = poisReady && gridId ? snapshot.detailsByGridId.get(gridId) : null
    const demandIndex = typeof detail?.demandIndex === 'number' && Number.isFinite(detail.demandIndex)
      ? detail.demandIndex
      : null

    const isDark = Boolean(darkTheme())
    const isDarkBasemap = getIsDarkBasemapActive()
    if (isServiceGridCoverageActive?.()) {
      const access = getServiceGridCoverageAccess?.() || null
      const entry = access?.gridById instanceof Map && gridId ? access.gridById.get(gridId) || null : null
      const queueMap = getServiceGridAvgQueueById?.() || null
      const avgQueue = queueMap instanceof Map && gridId ? (queueMap.get(gridId) ?? null) : null
      const selected = Boolean(gridId && getSelectedServiceGridId?.() === gridId)
      const hovered = hoverGridId === gridId
      const style = resolveServiceGridCoverageStyle({
        gridEntry: entry,
        metric: getServiceGridMetric?.() || 'sat',
        avgQueueMinutes: avgQueue,
        darkTheme: isDark,
        selected,
        hovered,
      })
      return {
        fillColor: style.fillColor,
        fillOpacity: style.fillOpacity,
        strokeColor: style.strokeColor,
        strokeWeight: style.strokeWeight,
        strokeOpacity: selected ? 0.98 : (hovered ? 0.92 : 0.78),
        strokeStyle: style.strokeStyle,
        zIndex: selected ? 35 : (hovered ? 30 : 22),
      }
    }
    const indexFill = getHexDemandFillStyle(demandIndex, { darkTheme: isDark })
    const metric = isDemandTab.value ? (demandMapMetric?.() || 'index') : 'index'
    const activeTier = isDemandTab.value ? (demandActiveGapTier?.() || '') : ''
    const gapSummary = demandGapSummary?.() || null
    const balance = gapSummary?.byGridId instanceof Map && gridId ? gapSummary.byGridId.get(gridId) : null
    const degradedList = isDemandTab.value ? (demandWhatIfDegradedIds?.() || []) : []
    const isWhatIfDegraded = Boolean(gridId && Array.isArray(degradedList) && degradedList.includes(gridId))
    const resolvedFill = resolveDemandHexFillStyle({
      indexFill,
      balance,
      metric,
      activeGapTier: activeTier,
      darkTheme: isDark,
      isWhatIfDegraded,
    })
    const isSelected = selectedGrid()?.gridId === gridId
    const isHovered = hoverGridId === gridId

    if (isSelected) {
      return {
        fillColor: resolvedFill.fillColor,
        fillOpacity: is3DMode.value ? 0.26 : Math.max(resolvedFill.fillOpacity, 0.48),
        strokeColor: (isDark ? '#10e8a0' : '#4f46e5'),
        strokeWeight: 2.8,
        strokeOpacity: 0.98,
        strokeStyle: 'solid',
        zIndex: 35,
      }
    }

    if (isHovered) {
      return {
        fillColor: resolvedFill.fillColor,
        fillOpacity: Math.max(resolvedFill.fillOpacity, 0.38),
        strokeColor: (isDark ? '#34f5b5' : (isDarkBasemap ? '#a5b4fc' : '#4f46e5')),
        strokeWeight: 1.8,
        strokeOpacity: 0.92,
        strokeStyle: resolvedFill.strokeStyle,
        zIndex: 30,
      }
    }

    const defaultStroke = isDark ? 'rgba(255, 255, 255, 0.16)' : (isDarkBasemap ? '#cbd5e1' : '#64748b')
    return {
      fillColor: resolvedFill.fillColor,
      fillOpacity: resolvedFill.fillOpacity,
      strokeColor: resolvedFill.isDimmed && !resolvedFill.isWhatIfDegraded ? defaultStroke : (resolvedFill.strokeColor || defaultStroke),
      strokeWeight: resolvedFill.strokeWeight ?? (resolvedFill.isHighlighted ? 1.55 : 1),
      strokeOpacity: resolvedFill.isWhatIfDegraded
        ? 0.95
        : (resolvedFill.isDimmed
            ? 0.18
            : (resolvedFill.isHighlighted ? 0.88 : (isDark ? 0.52 : (isDarkBasemap ? 0.45 : 0.28)))),
      strokeStyle: resolvedFill.strokeStyle,
      ...(resolvedFill.strokeDasharray ? { strokeDasharray: resolvedFill.strokeDasharray } : {}),
      zIndex: resolvedFill.isWhatIfDegraded ? 28 : (resolvedFill.isHighlighted ? 26 : 20),
    }
  }

  function updateSingleHexVisual(gridId) {
    if (!gridId) return
    const polygon = hexPolygonsById.get(gridId)
    if (!polygon) return
    polygon.setOptions(computeHexPolygonOptions(gridId))
  }

  function syncHexDemandColors() {
    if (hexPolygonsById.size === 0) return
    for (const [gridId, polygon] of hexPolygonsById.entries()) {
      polygon.setOptions(computeHexPolygonOptions(gridId))
    }
  }

  function syncBoundaryStrokeColor(strokeColor) {
    for (const polygon of boundaryPolygons) {
      polygon.setOptions({ strokeColor })
    }
  }

  function toggleBoundaryVisibility() {
    boundaryVisible.value = !boundaryVisible.value
    for (const polygon of boundaryPolygons) {
      if (boundaryVisible.value) polygon.show()
      else polygon.hide()
    }
  }

  function setHexGridOverlayVisibility(visible) {
    if (!visible) {
      hoveredFromSelected = false
      lastExitedSelectedAt = 0
      clearHexResetMarker()
    }
    for (const polygon of hexPolygonsById.values()) {
      if (visible) polygon.show()
      else polygon.hide()
    }
  }

  function toggleHexGridVisibility() {
    hexGridVisible.value = !hexGridVisible.value
    setHexGridOverlayVisibility(hexGridVisible.value)
  }

  function cancelHexResetHide() {
    if (hexResetHideTimer != null) {
      clearTimeout(hexResetHideTimer)
      hexResetHideTimer = null
    }
  }

  function clearHexResetMarker() {
    cancelHexResetHide()
    hexResetCleanup?.()
    hexResetCleanup = null
    if (hexResetMarker) {
      getMap()?.remove(hexResetMarker)
      hexResetMarker = null
    }
  }

  function scheduleHexResetHide() {
    cancelHexResetHide()
    hexResetHideTimer = setTimeout(() => {
      hexResetHideTimer = null
      clearHexResetMarker()
    }, 180)
  }

  function showHexResetMarker(position) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef || !Array.isArray(position) || isUnmounted()) return
    cancelHexResetHide()
    if (hexResetMarker) {
      hexResetMarker.setPosition(position)
      return
    }
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'demand-hex-reset-btn'
    btn.setAttribute('aria-label', '复位选中网格')
    btn.title = '复位'
    btn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 1 1 1.4 3.4M3.2 4.4V8h3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>'
    const onEnter = () => cancelHexResetHide()
    const onLeave = () => scheduleHexResetHide()
    const onClick = (event) => {
      event.stopPropagation()
      userHasManuallyChangedGrid = true
      hoveredFromSelected = false
      lastExitedSelectedAt = 0
      calloutOpen.value = false
      clearHexResetMarker()
      emitSelectGrid(null)
    }
    btn.addEventListener('mouseenter', onEnter)
    btn.addEventListener('mouseleave', onLeave)
    btn.addEventListener('click', onClick)
    hexResetCleanup = () => {
      btn.removeEventListener('mouseenter', onEnter)
      btn.removeEventListener('mouseleave', onLeave)
      btn.removeEventListener('click', onClick)
    }
    hexResetMarker = new AMapRef.Marker({
      position,
      content: btn,
      anchor: 'center',
      zIndex: gridStationZ + 5,
      bubble: false,
    })
    map.add(hexResetMarker)
  }

  function clearHexGridOverlays() {
    clearHexResetMarker()
    const map = getMap()
    if (map && hexPolygonsById.size > 0) {
      map.remove(Array.from(hexPolygonsById.values()))
    }
    hexPolygonsById.clear()
    hexSummariesById.clear()
    hexRingsById.clear()
    hoverGridId = ''
    hoveredFromSelected = false
    lastExitedSelectedAt = 0
  }

  function handleHexPolygonClick(gridId) {
    if (activeMeasureTool()) return
    if (isServiceGridCoverageActive?.()) {
      const summary = hexSummariesById.get(gridId)
      if (!summary) return
      lastHexClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
      onSelectServiceGrid?.(summary.gridId === getSelectedServiceGridId?.() ? '' : summary.gridId)
      return
    }
    if (!isDemandTab.value) return
    const summary = hexSummariesById.get(gridId)
    if (!summary) return
    lastHexClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
    userHasManuallyChangedGrid = true
    if (selectedGrid()?.gridId === summary.gridId) {
      calloutOpen.value = false
      emitSelectGrid(null)
      return
    }
    calloutOpen.value = true
    emitSelectGrid(summary)
  }

  function rebuildHexGrid() {
    const map = getMap()
    const AMapRef = getAMap()
    const hexGridWgs84 = rawHexGridWgs84.value
    if (!hexGridWgs84) return
    hexGridStats.value = {
      sideLengthM: hexGridWgs84.metadata.sideLengthM,
      cellCount: hexGridWgs84.metadata.cellCount,
      areaKm2PerCell: hexGridWgs84.metadata.areaKm2PerCell,
    }

    const currentSel = selectedGrid()
    if (currentSel && currentSel.sideLengthM !== hexGridStats.value.sideLengthM) {
      emitSelectGrid(null)
    }

    if (!map || !AMapRef) return

    clearHexGridOverlays()

    const hexGridGcj02 = toMapGeoJSON(hexGridWgs84, 'street')
    const polygonsToAdd = []
    const shouldShowHex = isSitesTab.value
      ? getSiteShowDemandHex()
      : (isServiceGridCoverageActive?.() ? true : (isDemandTab.value && hexGridVisible.value))

    for (const feature of hexGridGcj02.features) {
      const summary = extractGridFeatureSummary(feature)
      if (!summary || feature?.geometry?.type !== 'Polygon') continue
      const ring = feature.geometry.coordinates?.[0]
      if (!Array.isArray(ring) || ring.length < 4) continue

      hexSummariesById.set(summary.gridId, summary)
      hexRingsById.set(summary.gridId, ring)
      const polygon = new AMapRef.Polygon({
        path: ring,
        cursor: 'pointer',
        bubble: true,
        visible: shouldShowHex,
        ...computeHexPolygonOptions(summary.gridId),
      })

      polygon.on('mouseover', () => {
        if (hoverGridId === summary.gridId) return
        const prevHover = hoverGridId
        hoverGridId = summary.gridId
        if (prevHover) updateSingleHexVisual(prevHover)
        updateSingleHexVisual(summary.gridId)

        const selectedId = selectedGrid()?.gridId || ''
        if (!selectedId || !isDemandTab.value || is3DMode.value || activeMeasureTool()) {
          hoveredFromSelected = false
          lastExitedSelectedAt = 0
          clearHexResetMarker()
          return
        }
        if (summary.gridId === selectedId) {
          hoveredFromSelected = false
          lastExitedSelectedAt = 0
          clearHexResetMarker()
          return
        }
        const crossedFromSelected = prevHover === selectedId
          || (lastExitedSelectedAt > 0 && Date.now() - lastExitedSelectedAt <= 260)
        if (crossedFromSelected) {
          hoveredFromSelected = true
          lastExitedSelectedAt = 0
        }
        if (hoveredFromSelected) {
          const midpoint = findSharedEdgeMidpoint(hexRingsById.get(selectedId), hexRingsById.get(summary.gridId))
          if (midpoint) {
            showHexResetMarker(midpoint)
            return
          }
          hoveredFromSelected = false
        }
        scheduleHexResetHide()
      })

      polygon.on('mouseout', () => {
        if (hoverGridId !== summary.gridId) return
        if (summary.gridId === (selectedGrid()?.gridId || '')) {
          lastExitedSelectedAt = Date.now()
        }
        hoverGridId = ''
        updateSingleHexVisual(summary.gridId)
        if (hexResetMarker) scheduleHexResetHide()
      })

      polygon.on('click', () => {
        handleHexPolygonClick(summary.gridId)
      })

      hexPolygonsById.set(summary.gridId, polygon)
      polygonsToAdd.push(polygon)
    }

    if (polygonsToAdd.length > 0) {
      map.add(polygonsToAdd)
      if (!shouldShowHex) {
        for (const polygon of polygonsToAdd) {
          polygon.hide()
        }
      }
    }

    if (!autoSelectionMode && !userHasManuallyChangedGrid && !selectedGrid() && userLocationWgs84.value) {
      const locatedGrid = findHexGridSummaryAtLngLat(hexGridWgs84, userLocationWgs84.value)
      if (locatedGrid) {
        autoSelectionMode = 'location'
        emitSelectGrid(locatedGrid)
      }
    }
  }

  function setHexSideLength(nextSide) {
    hexSideLengthM.value = clampHexSideLength(nextSide, { allowLargeScale: allowLargeScale.value })
    rebuildHexGrid()
  }

  function handleHexSideInput(event) {
    const clamped = clampHexSideLength(event.target.value, { allowLargeScale: allowLargeScale.value })
    hexSideLengthM.value = clamped
    if (String(event.target.value) !== String(clamped)) {
      event.target.value = String(clamped)
    }
    rebuildHexGrid()
  }

  async function loadWeiduBoundary({ forceFit = false } = {}) {
    boundaryAbortController?.abort()
    const controller = new AbortController()
    boundaryAbortController = controller

    boundaryLoading.value = true
    boundaryError.value = ''

    const requestedRegion = regionId()
    try {
      const rawWgs84GeoJSON = await fetchWeiduBoundary({
        region: requestedRegion,
        signal: controller.signal,
      })
      if (controller.signal.aborted || requestedRegion !== regionId() || isUnmounted()) return

      // 本地网格与需求权重独立于底图，SDK 离线时仍能按相同口径选址。
      rawBoundaryGeojson.value = rawWgs84GeoJSON
      boundaryLoaded.value = true
      const map = getMap()
      const AMapRef = getAMap()
      if (!map || !AMapRef) {
        rebuildHexGrid()
        return
      }
      const displayGcj02GeoJSON = toMapGeoJSON(rawWgs84GeoJSON, 'street')

      if (boundaryPolygons.length > 0) {
        map.remove(boundaryPolygons)
        boundaryPolygons = []
      }

      const polygonPaths = extractPolygonPaths(displayGcj02GeoJSON)
      const boundaryStrokeColor = getIsDarkBasemapActive() ? '#cbd5e1' : '#334155'
      boundaryPolygons = []
      for (const polyRings of polygonPaths) {
        boundaryPolygons.push(new AMapRef.Polygon({
          path: polyRings,
          fillColor: '#64748b',
          fillOpacity: 0.025,
          strokeColor: boundaryStrokeColor,
          strokeWeight: 0,
          strokeOpacity: 0,
          zIndex: 10,
          bubble: true,
          visible: boundaryVisible.value,
        }))
        for (const ring of polyRings) {
          if (!Array.isArray(ring) || ring.length < 2) continue
          boundaryPolygons.push(new AMapRef.Polyline({
            path: ring,
            strokeColor: boundaryStrokeColor,
            strokeWeight:5,
            strokeOpacity: 0.95,
            lineJoin: 'round',
            zIndex: 40,
            bubble: true,
            visible: boundaryVisible.value,
          }))
        }
      }

      if (boundaryPolygons.length > 0) {
        map.add(boundaryPolygons)
      }

      boundaryBoundsGcj02 = computeGeoJSONBounds(displayGcj02GeoJSON)
      if (boundaryBoundsGcj02 && (forceFit || (!getActiveGridOrigin() && !getLocating() && !userLocationWgs84.value))) {
        fitDistrictBounds({ immediate: false })
      }

      rebuildHexGrid()
      const currentSel = selectedGrid()
      if (currentSel?.gridId) {
        updateSingleHexVisual(currentSel.gridId)
      }
    } catch (error) {
      if (error?.name === 'AbortError') return
      boundaryError.value = error?.message || '读取魏都区边界 GeoJSON 失败'
    } finally {
      if (!controller.signal.aborted) {
        boundaryLoading.value = false
      }
    }
  }

  const POI_MASS_MARKS_THRESHOLD = 800

  function createPoiDotIconDataUrl(fillColor) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.6" fill="${fillColor}" stroke="#ffffff" stroke-width="1.2"/></svg>`
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  }

  function ensurePoiCategoryGroup(categoryId) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return null
    if (poiOverlayGroupsByCategory.has(categoryId)) {
      return poiOverlayGroupsByCategory.get(categoryId)
    }
    const features = poiGcj02FeaturesByCategory.get(categoryId) || []
    const color = POI_COLOR_BY_CATEGORY[categoryId] || '#64748b'

    // 大城市海量 POI（单类 > 800 点）优先使用高德原生 WebGL MassMarks，避免数万个 CircleMarker 卡死浏览器
    if (features.length > POI_MASS_MARKS_THRESHOLD && typeof AMapRef.MassMarks === 'function') {
      const data = []
      for (const feature of features) {
        const coords = feature?.geometry?.coordinates
        if (!Array.isArray(coords) || coords.length < 2) continue
        data.push({ lnglat: [coords[0], coords[1]], name: feature?.properties?.name || '' })
      }
      const massLayer = new AMapRef.MassMarks(data, {
        opacity: 0.9,
        zIndex: 50,
        cursor: 'pointer',
        style: {
          url: createPoiDotIconDataUrl(color),
          anchor: new AMapRef.Pixel(5, 5),
          size: new AMapRef.Size(10, 10),
        },
      })
      massLayer.setMap(map)
      massLayer.hide()
      poiOverlayGroupsByCategory.set(categoryId, massLayer)
      return massLayer
    }

    const markers = []
    for (const feature of features) {
      const coords = feature?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      markers.push(new AMapRef.CircleMarker({
        center: [coords[0], coords[1]],
        radius: 4,
        fillColor: color,
        fillOpacity: 0.9,
        strokeColor: '#ffffff',
        strokeWeight: 1,
        zIndex: 50,
        bubble: true,
      }))
    }
    const group = new AMapRef.OverlayGroup(markers)
    map.add(group)
    group.hide()
    poiOverlayGroupsByCategory.set(categoryId, group)
    return group
  }

  function syncPoiLayerVisibility() {
    for (const cat of POI_CATEGORIES) {
      const shouldShow = poiVisible.value && enabledPoiCategories.value.includes(cat.id)
      if (shouldShow) {
        const group = ensurePoiCategoryGroup(cat.id)
        group?.show()
      } else if (poiOverlayGroupsByCategory.has(cat.id)) {
        poiOverlayGroupsByCategory.get(cat.id)?.hide()
      }
    }
  }

  function togglePoiVisibility() {
    const nextVisible = !poiVisible.value
    poiVisible.value = nextVisible
    if (nextVisible && enabledPoiCategories.value.length === 0) {
      enabledPoiCategories.value = POI_CATEGORIES.map(cat => cat.id)
    }
    syncPoiLayerVisibility()
  }

  function togglePoiCategory(categoryId) {
    const exists = enabledPoiCategories.value.includes(categoryId)
    enabledPoiCategories.value = exists
      ? enabledPoiCategories.value.filter(id => id !== categoryId)
      : [...enabledPoiCategories.value, categoryId]

    if (enabledPoiCategories.value.length > 0 && !poiVisible.value) {
      poiVisible.value = true
    } else if (enabledPoiCategories.value.length === 0 && poiVisible.value) {
      poiVisible.value = false
    }
    syncPoiLayerVisibility()
  }

  function resetPoiFilters() {
    poiVisible.value = false
    enabledPoiCategories.value = POI_CATEGORIES.map(cat => cat.id)
    syncPoiLayerVisibility()
  }

  function clearPoiOverlays() {
    const map = getMap()
    if (map) {
      for (const group of poiOverlayGroupsByCategory.values()) {
        if (typeof group?.setMap === 'function') group.setMap(null)
        else map.remove(group)
      }
    }
    poiOverlayGroupsByCategory.clear()
    poiGcj02FeaturesByCategory.clear()
  }

  async function loadWeiduPois() {
    poiAbortController?.abort()
    const controller = new AbortController()
    poiAbortController = controller

    poiLoading.value = true
    poiError.value = ''

    const requestedRegion = regionId()
    try {
      const rawWgs84Pois = await fetchWeiduPois({
        region: requestedRegion,
        signal: controller.signal,
      })
      if (controller.signal.aborted || requestedRegion !== regionId() || isUnmounted()) return

      rawPoisWgs84.value = rawWgs84Pois
      const stats = countPoiCategories(rawWgs84Pois)
      poiCounts.value = stats.counts
      poiTotalCount.value = stats.total
      poiLoaded.value = true
      if (!getMap() || !getAMap()) return

      clearPoiOverlays()
      const displayGcj02Pois = toMapGeoJSON(rawWgs84Pois, 'street')
      for (const feature of displayGcj02Pois.features) {
        const cat = feature?.properties?.category
        if (!cat) continue
        if (!poiGcj02FeaturesByCategory.has(cat)) {
          poiGcj02FeaturesByCategory.set(cat, [])
        }
        poiGcj02FeaturesByCategory.get(cat).push(feature)
      }

      syncPoiLayerVisibility()
    } catch (error) {
      if (error?.name === 'AbortError') return
      poiError.value = error?.message || '读取 POI 点位 GeoJSON 失败'
    } finally {
      if (!controller.signal.aborted) {
        poiLoading.value = false
      }
    }
  }

  function closeCalloutPopup() {
    calloutOpen.value = false
  }

  watch([demandSnapshot, () => demandMapMetric?.(), () => demandActiveGapTier?.(), () => demandGapSummary?.(), () => demandWhatIfDegradedIds?.()], () => {
    syncHexDemandColors()
  })

  watch(
    () => selectedGrid()?.gridId || '',
    (nextId, prevId) => {
      hoveredFromSelected = false
      lastExitedSelectedAt = 0
      clearHexResetMarker()
      if (!nextId) {
        calloutOpen.value = false
      }
      if (prevId) updateSingleHexVisual(prevId)
      if (nextId) updateSingleHexVisual(nextId)
      updateSelectedGridProjection()
    },
  )

  watch([isDemandTab, is3DMode], ([demand, is3d]) => {
    if (!demand || is3d) {
      hoveredFromSelected = false
      lastExitedSelectedAt = 0
      clearHexResetMarker()
    }
  })

  function resetDemandOverlaysForRegionChange() {
    clearGridPoiPins()
    clearGridStationPins()
    boundaryAbortController?.abort()
    boundaryAbortController = null
    poiAbortController?.abort()
    poiAbortController = null
    autoSelectionMode = ''
    userHasManuallyChangedGrid = false
    calloutOpen.value = false
    boundaryLoaded.value = false
    boundaryError.value = ''
    poiLoaded.value = false
    poiError.value = ''
    poiCounts.value = {}
    poiTotalCount.value = 0
    hexGridStats.value = null
    rawBoundaryGeojson.value = null
    rawPoisWgs84.value = null
    boundaryBoundsGcj02 = null
    clearHexGridOverlays()
    clearPoiOverlays()
    const map = getMap()
    if (map && boundaryPolygons.length > 0) {
      map.remove(boundaryPolygons)
      boundaryPolygons = []
    }
  }

  function dispose() {
    hoveredFromSelected = false
    lastExitedSelectedAt = 0
    clearHexResetMarker()
    stopGridPoiPins()
    clearGridPoiPins()
    stopGridStationPins()
    clearGridStationPins()
    boundaryAbortController?.abort()
    boundaryAbortController = null
    poiAbortController?.abort()
    poiAbortController = null
    const map = getMap()
    if (map) {
      clearHexGridOverlays()
      clearPoiOverlays()
      if (boundaryPolygons.length > 0) {
        map.remove(boundaryPolygons)
        boundaryPolygons = []
      }
    }
    rawBoundaryGeojson.value = null
    rawPoisWgs84.value = null
  }

  return {
    boundaryLoading,
    boundaryLoaded,
    boundaryError,
    boundaryVisible,
    hexSideLengthM,
    allowLargeScale,
    hexGridVisible,
    hexGridStats,
    calloutOpen,
    poiLoading,
    poiLoaded,
    poiError,
    poiVisible,
    poiCounts,
    poiTotalCount,
    enabledPoiCategories,
    rawPoisWgs84,
    rawBoundaryGeojson,
    rawHexGridWgs84,
    spatialGridIndex,
    demandSnapshot,
    siteGrid,
    siteAnalysis,
    analysisSideM,
    isBaselineScale,
    gridVersion,
    selectedGridDetail,
    highlightDemandStation,
    setDemandGridPoiCategory,
    topDemandGrids,
    showDemandScale,
    demandScaleGradient,
    demandScaleScenario,
    enrichedHexGridFor3D,
    hexZoneSectorsFor3D,
    poiCategoryItems,
    activePoiLegendCategories,
    getRawBoundaryWgs84: () => rawBoundaryGeojson.value,
    getBoundaryPolygons: () => boundaryPolygons,
    getAutoSelectionMode: () => autoSelectionMode,
    setAutoSelectionMode: mode => { autoSelectionMode = mode },
    getUserHasManuallyChangedGrid: () => userHasManuallyChangedGrid,
    setUserHasManuallyChangedGrid: val => { userHasManuallyChangedGrid = Boolean(val) },
    getLastHexClickTimestamp: () => lastHexClickTimestamp,
    syncHexDemandColors,
    syncBoundaryStrokeColor,
    toggleBoundaryVisibility,
    setHexGridOverlayVisibility,
    toggleHexGridVisibility,
    handleHexPolygonClick,
    rebuildHexGrid,
    setHexSideLength,
    handleHexSideInput,
    loadWeiduBoundary,
    togglePoiVisibility,
    togglePoiCategory,
    resetPoiFilters,
    loadWeiduPois,
    closeCalloutPopup,
    clearHexGridOverlays,
    clearPoiOverlays,
    resetDemandOverlaysForRegionChange,
    dispose,
  }
}
