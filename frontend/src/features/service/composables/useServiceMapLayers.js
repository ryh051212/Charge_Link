import { computed, ref, shallowRef, watch } from 'vue'
import {
  fetchServiceVoronoi,
  fetchStationRoadAnnotations,
  fetchWeiduDedupStations,
  fetchWeiduRoadSpeeds,
  fetchWeiduStations,
} from '../../map/api/mapData.js'
import { DEFAULT_3D_MIN_ZOOM, toMapCoordinate, toMapGeoJSON } from '../../map/config/basemaps.js'
import {
  classifyServiceStation,
  extractGeoJSONPolygonPaths,
  SERVICE_MAP_MODES,
  summarizeServiceStations,
} from '../models/serviceMap.js'
import {
  buildRoadScenarioKey,
  buildStationVoronoiAnalysis,
  extractRoadFeatureScenarioView,
  extractStationVoronoiMetrics,
  isServiceStationMarkerVisible,
  resolveVoronoiLoadStyle,
} from '../models/serviceRoadNetwork.js'

/**
 * 服务监控图层管理（方案 3C）：
 * - 247 站供给分类点位、单站 10 分钟/15 分钟路网服务区、独立叠加的 S06 分时道路耗时图层，
 *   以及与单站服务区并列的「网格保障」视图状态。
 */
export function useServiceMapLayers({
  getMap,
  getAMap,
  isUnmounted,
  dayType,
  timePeriod,
  darkTheme,
  activeMeasureTool,
  isMonitoringTab,
  isSitesTab,
  isInboxTab = null,
  is3DMode,
  getWeidu3DRef,
  getSiteSelectionContext,
  getSiteShowRoads,
  getOperationalImpact = null,
  getStationLoads = null,
  rawStationsWgs84: externalRawStationsWgs84 = null,
  rawPoisWgs84,
  regionId = () => '',
  focusStation,
  onSelectInboxStation = null,
  updateSelectedServiceStationProjection,
}) {
  const serviceActiveMode = ref('partition') // 'partition'（单站服务区） | 'grid_coverage'（网格保障）
  const roadLayerVisible = ref(false) // S06 道路耗时独立图层开关，默认关闭，可任意叠加
  const serviceGridMetric = ref('sat') // 'sat' | 'reachable'
  const selectedServiceGridId = ref('')
  const voronoiBasis = ref('travel_time') // 'travel_time' (S07 10min 纯车程) | 'capability' (S08 15min 含排队离线对照)
  const capabilityVoronoiAvailable = ref(true)
  const activeSingleVoronoiId = ref('')
  const visibleServiceStatusKeys = ref(['available', 'unavailable', 'review'])
  const gaugeFilterStationIds = shallowRef(null) // 半圆环悬停/点击筛选的站点 ID 集合（null 表示不过滤）
  const hoveredServiceStationId = ref('') // 网格保障抽屉悬停高亮的站点 ID
  const selectedRoadOsmId = ref('')
  const selectedServiceStationId = ref('')

  const stationsLoading = ref(false)
  const stationsLoaded = ref(false)
  const stationsError = ref('')
  const stationsVisible = ref(false)
  const stationTotalCount = ref(0)

  const rawStationsWgs84 = externalRawStationsWgs84 || shallowRef(null)
  const rawDedupStationsWgs84 = shallowRef(null)
  const rawRoadSpeedsWgs84 = shallowRef(null)
  const stationRoadAnnotations = shallowRef(null)
  const serviceVoronoiPayload = shallowRef(null)

  let stationOverlayGroup = null
  let stationMarkerItems = []
  let selectedServiceHaloMarker = null
  let hoveredServiceHaloMarker = null
  let roadOverlayGroup = null
  let roadPolylineItems = []
  let singleVoronoiOverlayGroup = null
  let stageRingOverlayGroup = null
  const voronoiCacheByScenario = new Map()
  let stationAbortController = null
  let roadAbortController = null
  let voronoiAbortController = null
  let lastStationClickTimestamp = 0

  const serviceStationSummary = computed(() => (
    summarizeServiceStations(rawStationsWgs84.value, timePeriod(), {
      dayType: dayType(),
      stationRoadAnnotations: stationRoadAnnotations.value,
    })
  ))

  const dedupStationsFor3D = computed(() => {
    if (!rawDedupStationsWgs84.value) return serviceStationSummary.value.stations
    return summarizeServiceStations(rawDedupStationsWgs84.value, timePeriod(), {
      dayType: dayType(),
      stationRoadAnnotations: stationRoadAnnotations.value,
    }).stations
  })

  const selectedServiceStation = computed(() => (
    serviceStationSummary.value.stations.find(item => item.id === selectedServiceStationId.value) || null
  ))

  const activeSingleVoronoiStationId = computed(() => (
    selectedServiceStationId.value || activeSingleVoronoiId.value || ''
  ))

  const activeStationVoronoiAnalysis = computed(() => {
    const sid = activeSingleVoronoiStationId.value
    if (!sid) return null
    const targetStation = serviceStationSummary.value.stations.find(item => item.id === sid) || null
    if (!targetStation) return null
    return buildStationVoronoiAnalysis({
      voronoiPayload: serviceVoronoiPayload.value,
      poisGeoJSON: rawPoisWgs84.value,
      station: targetStation,
    })
  })

  const voronoiMeta = computed(() => serviceVoronoiPayload.value?.metadata || null)

  const selectedRoadDetail = computed(() => {
    if (!isMonitoringTab.value || !selectedRoadOsmId.value || !rawRoadSpeedsWgs84.value) return null
    const feat = rawRoadSpeedsWgs84.value.features?.find(
      f => String(f?.properties?.osmId) === selectedRoadOsmId.value,
    )
    return feat ? extractRoadFeatureScenarioView(feat, dayType(), timePeriod()) : null
  })

  const activeVoronoiFor3D = computed(() => {
    const payload = serviceVoronoiPayload.value
    if (!payload || serviceActiveMode.value !== 'partition') return null
    const sid = activeSingleVoronoiStationId.value
    if (!sid) return null
    const feat = payload.voronoi?.features?.find(f => String(f?.properties?.stationId) === String(sid))
      || payload.stationServiceAreas?.features?.find(f => String(f?.properties?.stationId) === String(sid))
    if (!feat) return null
    const style = computeVoronoiStationStyle(String(sid), { isSingle: true, hasVoronoi: true })
    return {
      type: 'FeatureCollection',
      features: [{
        ...feat,
        properties: { ...feat.properties, fillColor: style.fillColor, strokeColor: style.strokeColor },
      }],
    }
  })

  function syncSelectedServiceHalo(station) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return
    if (selectedServiceHaloMarker) {
      map.remove(selectedServiceHaloMarker)
      selectedServiceHaloMarker = null
    }
    if ((!isMonitoringTab.value && !isInboxTab?.value) || !station) return
    const statusVisible = isInboxTab?.value || visibleServiceStatusKeys.value.includes(station.statusKey)
    if (!stationsVisible.value || !statusVisible) return
    const gcj02 = toMapCoordinate([station.lng, station.lat], 'street')
    selectedServiceHaloMarker = new AMapRef.CircleMarker({
      center: gcj02,
      radius: 12,
      fillColor: station.statusColor,
      fillOpacity: 0.22,
      strokeColor: station.statusColor,
      strokeWeight: 2,
      strokeOpacity: 0.95,
      zIndex: 65,
      visible: stationsVisible.value && statusVisible,
      bubble: true,
    })
    map.add(selectedServiceHaloMarker)
  }

  function syncHoveredServiceHalo() {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return
    if (hoveredServiceHaloMarker) {
      map.remove(hoveredServiceHaloMarker)
      hoveredServiceHaloMarker = null
    }
    const hid = hoveredServiceStationId.value
    if (!isMonitoringTab.value || !hid || !stationsVisible.value) return
    const station = serviceStationSummary.value.stations.find(item => String(item.id) === hid) || null
    if (!station) return
    const gcj02 = toMapCoordinate([station.lng, station.lat], 'street')
    hoveredServiceHaloMarker = new AMapRef.CircleMarker({
      center: gcj02,
      radius: 15,
      fillColor: '#2563eb',
      fillOpacity: 0.22,
      strokeColor: darkTheme() ? '#60a5fa' : '#1d4ed8',
      strokeWeight: 2.5,
      strokeOpacity: 0.96,
      zIndex: 82,
      bubble: true,
    })
    map.add(hoveredServiceHaloMarker)
  }

  function syncStationMarkerStyles() {
    const monitoring = isMonitoringTab.value
    const inbox = Boolean(isInboxTab?.value)
    const sites = isSitesTab.value
    const sitesHasBuffer = Boolean(getSiteSelectionContext()?.hasSavedRange)
    const visibleStatusKeys = visibleServiceStatusKeys.value
    const gaugeFilter = gaugeFilterStationIds.value
    const hoveredSid = hoveredServiceStationId.value
    const dark = Boolean(darkTheme())
    const primaryStationFill = dark ? '#d91b6b' : '#2563eb'
    const inboxStationFill = dark ? '#5e8cff' : '#2554c7'
    const primaryStationStroke = dark ? '#fce7f3' : '#ffffff'

    for (const item of stationMarkerItems) {
      if (sites) {
        const status = classifyServiceStation(item.feature)
        if (stationsVisible.value && !sitesHasBuffer && status.key === 'available') {
          item.marker.setOptions({
            radius: dark ? 4.2 : 3.4,
            fillColor: primaryStationFill,
            fillOpacity: dark ? 0.92 : 0.68,
            strokeColor: primaryStationStroke,
            strokeWeight: 1.1,
            zIndex: 44,
            cursor: 'crosshair',
            bubble: true,
          })
          item.marker.show()
        } else {
          item.marker.hide()
        }
        continue
      }
      if (inbox) {
        const status = classifyServiceStation(item.feature)
        const isSelected = selectedServiceStationId.value === item.stationId
        const markerFill = status.key === 'unavailable'
          ? '#b9382c'
          : (status.key === 'review' ? '#a86408' : inboxStationFill)
        item.marker.setOptions({
          radius: isSelected ? 7.8 : (status.key === 'available' ? 5.6 : 5.0),
          fillColor: markerFill,
          fillOpacity: isSelected ? 1 : 0.9,
          strokeColor: isSelected ? (dark ? '#ecf1f8' : '#111827') : (dark ? '#e2e8f0' : '#ffffff'),
          strokeWeight: isSelected ? 2.4 : 1.5,
          zIndex: isSelected ? 66 : (status.key === 'unavailable' ? 62 : 58),
          cursor: 'pointer',
          bubble: Boolean(activeMeasureTool()),
        })
        if (stationsVisible.value) item.marker.show()
        else item.marker.hide()
        continue
      }
      if (monitoring) {
        const status = classifyServiceStation(item.feature)
        const isHovered = Boolean(hoveredSid && item.stationId === hoveredSid)
        const isHighlightedSingle = serviceActiveMode.value === 'partition'
          && activeSingleVoronoiStationId.value === item.stationId
        const markerFill = dark && status.key === 'available' ? primaryStationFill : status.color
        item.marker.setOptions({
          radius: isHovered ? 9.2 : (isHighlightedSingle ? 7.5 : (status.key === 'available' ? 6 : 5.5)),
          fillColor: markerFill,
          fillOpacity: isHovered ? 1 : 0.95,
          strokeColor: isHovered
            ? (dark ? '#f8fafc' : '#0f172a')
            : (isHighlightedSingle ? (dark ? '#10e8a0' : '#0f172a') : primaryStationStroke),
          strokeWeight: isHovered ? 2.6 : (isHighlightedSingle ? 2.2 : 1.7),
          zIndex: isHovered ? 84 : (isHighlightedSingle ? 64 : (status.key === 'unavailable' ? 62 : 60)),
          cursor: 'pointer',
          bubble: Boolean(activeMeasureTool()),
        })
        const passesGauge = !(gaugeFilter instanceof Set) || gaugeFilter.has(item.stationId)
        const shouldShow = stationsVisible.value && (isHovered || (passesGauge && isServiceStationMarkerVisible(item.stationId, status.key, {
          visibleStatusKeys,
          hiddenStationIds: [],
        })))
        if (shouldShow) item.marker.show()
        else item.marker.hide()
      } else {
        item.marker.setOptions({
          radius: dark ? 6 : 5.5,
          fillColor: primaryStationFill,
          fillOpacity: 0.96,
          strokeColor: primaryStationStroke,
          strokeWeight: 1.6,
          zIndex: 60,
          cursor: 'default',
          bubble: true,
        })
        if (stationsVisible.value) item.marker.show()
        else item.marker.hide()
      }
    }
    syncSelectedServiceHalo(selectedServiceStation.value)
    syncHoveredServiceHalo()
  }

  function handleStationMarkerClick(stationId) {
    if (activeMeasureTool()) return
    const allowClick = isMonitoringTab.value || Boolean(isInboxTab?.value)
    if (!allowClick || !stationId) return
    lastStationClickTimestamp = typeof performance !== 'undefined' ? performance.now() : Date.now()
    selectedServiceGridId.value = ''
    hoveredServiceStationId.value = ''
    selectedServiceStationId.value = stationId
    if (isMonitoringTab.value) {
      const metrics = extractStationVoronoiMetrics(serviceVoronoiPayload.value, stationId)
      if (metrics?.hasVoronoiRegion || metrics?.hasServiceArea) {
        activeSingleVoronoiId.value = stationId
      }
    }
    const matched = serviceStationSummary.value.stations.find(item => item.id === stationId) || null
    if (isInboxTab?.value && matched) {
      onSelectInboxStation?.(matched)
    }
  }

  function clearSelectedServiceStation() {
    selectedServiceStationId.value = ''
    syncSelectedServiceHalo(null)
    clearServiceStageRing()
  }

  function focusServiceStation(station) {
    if (!station) return
    selectedServiceGridId.value = ''
    hoveredServiceStationId.value = ''
    selectedServiceStationId.value = station.id
    const metrics = extractStationVoronoiMetrics(serviceVoronoiPayload.value, station.id)
    if (metrics?.hasVoronoiRegion || metrics?.hasServiceArea) {
      activeSingleVoronoiId.value = station.id
    }
    syncSelectedServiceHalo(station)
    focusStation(station)
  }

  function toggleStationsVisibility() {
    stationsVisible.value = !stationsVisible.value
    if (!stationOverlayGroup) return
    if (stationsVisible.value) {
      stationOverlayGroup.show()
      selectedServiceHaloMarker?.show()
    } else {
      stationOverlayGroup.hide()
      selectedServiceHaloMarker?.hide()
    }
  }

  function showStationsOverlayGroup() {
    stationOverlayGroup?.show()
  }

  function rebuildStationMarkersIfReady() {
    const rawWgs84Stations = rawStationsWgs84.value
    const map = getMap()
    const AMapRef = getAMap()
    if (!rawWgs84Stations || !Array.isArray(rawWgs84Stations.features) || !map || !AMapRef) return

    if (stationOverlayGroup) {
      map.remove(stationOverlayGroup)
      stationOverlayGroup = null
    }
    stationMarkerItems = []

    const displayGcj02Stations = toMapGeoJSON(rawWgs84Stations, 'street')
    const markers = []
    for (let i = 0; i < displayGcj02Stations.features.length; i += 1) {
      const displayFeature = displayGcj02Stations.features[i]
      const rawFeature = rawWgs84Stations.features[i] || displayFeature
      const coords = displayFeature?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue

      const stationId = String(
        rawFeature?.properties?.id || rawFeature?.properties?.source_id || `station-${i}`,
      )
      const marker = new AMapRef.CircleMarker({
        center: [coords[0], coords[1]],
        radius: 5.5,
        fillColor: '#2563eb',
        fillOpacity: 0.95,
        strokeColor: '#ffffff',
        strokeWeight: 1.8,
        zIndex: 60,
        bubble: true,
      })

      marker.on('click', () => {
        handleStationMarkerClick(stationId)
      })

      stationMarkerItems.push({ marker, stationId, feature: rawFeature })
      markers.push(marker)
    }

    stationOverlayGroup = new AMapRef.OverlayGroup(markers)
    map.add(stationOverlayGroup)
    syncStationMarkerStyles()
    if (!stationsVisible.value) {
      stationOverlayGroup.hide()
    }
  }

  async function loadWeiduStations() {
    stationAbortController?.abort()
    const controller = new AbortController()
    stationAbortController = controller

    const requestedRegion = regionId()
    stationsLoading.value = true
    stationsError.value = ''

    try {
      const [rawStationsResult, dedupStationsResult] = await Promise.allSettled([
        fetchWeiduStations({ region: requestedRegion, signal: controller.signal }),
        fetchWeiduDedupStations({ region: requestedRegion, signal: controller.signal }),
      ])
      if (controller.signal.aborted || requestedRegion !== regionId() || isUnmounted()) return
      if (rawStationsResult.status !== 'fulfilled') {
        throw rawStationsResult.reason
      }
      const rawWgs84Stations = rawStationsResult.value
      if (dedupStationsResult.status === 'fulfilled') {
        rawDedupStationsWgs84.value = dedupStationsResult.value
      }

      rawStationsWgs84.value = rawWgs84Stations
      stationTotalCount.value = rawWgs84Stations.features.length

      rebuildStationMarkersIfReady()

      stationsLoaded.value = true
    } catch (error) {
      if (error?.name === 'AbortError') return
      stationsError.value = error?.message || '读取充电站点 GeoJSON 失败'
    } finally {
      if (!controller.signal.aborted) {
        stationsLoading.value = false
      }
    }
  }

  function clearRoadOverlays() {
    const map = getMap()
    if (map && roadOverlayGroup) {
      map.remove(roadOverlayGroup)
    }
    roadOverlayGroup = null
    roadPolylineItems = []
  }

  function syncRoadNetworkStyles() {
    if (!roadOverlayGroup) return
    const showInMonitoring = isMonitoringTab.value && roadLayerVisible.value
    const showInSites = isSitesTab.value && getSiteShowRoads()
    if (!showInMonitoring && !showInSites) {
      roadOverlayGroup.hide()
      return
    }
    roadOverlayGroup.show()
    const isTravelMode = showInSites || roadLayerVisible.value
    const selectedId = selectedRoadOsmId.value

    for (const item of roadPolylineItems) {
      const view = extractRoadFeatureScenarioView(item.feature, dayType(), timePeriod())
      if (!view) continue
      const isSelected = selectedId && view.osmId === selectedId
      item.polyline.setOptions({
        strokeColor: isSelected ? '#0f172a' : view.statusColor,
        strokeWeight: isSelected ? view.strokeWeight + 2.4 : (isTravelMode ? view.strokeWeight + 0.8 : view.strokeWeight),
        strokeOpacity: isSelected ? 0.98 : (isTravelMode ? Math.min(0.96, view.strokeOpacity + 0.1) : view.strokeOpacity * 0.84),
        zIndex: isSelected ? 48 : (view.statusKey === 'congested' || view.statusKey === 'severe' ? 38 : 30),
      })
    }
  }

  function clearServiceStageRing() {
    const map = getMap()
    if (map && stageRingOverlayGroup) {
      map.remove(stageRingOverlayGroup)
    }
    stageRingOverlayGroup = null
  }

  function setServiceStageRing(payload) {
    clearServiceStageRing()
    const map = getMap()
    const AMapRef = getAMap()
    if (!payload || !map || !AMapRef || !isMonitoringTab.value || is3DMode.value) return

    const stageStyleMap = {
      3: { fill: '#5eead4', stroke: '#0d9488', opacity: 0.22 },
      6: { fill: '#93c5fd', stroke: '#2563eb', opacity: 0.18 },
      9: { fill: '#c4b5fd', stroke: '#7c3aed', opacity: 0.16 },
    }
    const style = stageStyleMap[payload.minutes] || stageStyleMap[6]
    const isEstimated = payload.source !== 'road_network'
    const overlays = []

    if (payload.ringGeojson) {
      const feature = { type: 'Feature', properties: {}, geometry: payload.ringGeojson }
      const polys = buildAmapPolygonsFromFeature(feature, {
        fillColor: style.fill,
        fillOpacity: style.opacity,
        strokeColor: style.stroke,
        strokeWeight: 2.4,
        strokeOpacity: 0.95,
        strokeStyle: isEstimated ? 'dashed' : 'solid',
        lineJoin: 'round',
        zIndex: 27,
        bubble: true,
      })
      overlays.push(...polys)
    }

    const bestId = payload.bestStation?.id ? String(payload.bestStation.id) : ''
    for (const item of payload.stations || []) {
      const lng = Number(item?.lng)
      const lat = Number(item?.lat)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
      const sid = String(item.id || '')
      const isBest = Boolean(bestId && sid === bestId)
      const gcj02 = toMapCoordinate([lng, lat], 'street')
      const marker = new AMapRef.CircleMarker({
        center: gcj02,
        radius: isBest ? 11 : 7,
        fillColor: isBest ? '#10b981' : style.stroke,
        fillOpacity: isBest ? 0.34 : 0.18,
        strokeColor: isBest ? '#059669' : style.stroke,
        strokeWeight: isBest ? 2.6 : 1.6,
        strokeOpacity: 0.95,
        zIndex: isBest ? 69 : 66,
        cursor: 'pointer',
        bubble: false,
      })
      if (sid) {
        marker.on('click', () => handleStationMarkerClick(sid))
      }
      overlays.push(marker)
    }

    if (overlays.length > 0) {
      stageRingOverlayGroup = new AMapRef.OverlayGroup(overlays)
      map.add(stageRingOverlayGroup)
    }
  }

  function clearSingleVoronoiOverlays() {
    const map = getMap()
    if (map && singleVoronoiOverlayGroup) {
      map.remove(singleVoronoiOverlayGroup)
    }
    singleVoronoiOverlayGroup = null
  }

  function computeVoronoiStationStyle(stationId, { isSingle = false, hasVoronoi = true } = {}) {
    const stImpact = getOperationalImpact?.()?.stationImpactsById?.[stationId] || null
    const loads = typeof getStationLoads === 'function' ? getStationLoads() : null
    const hasNetworkSource = loads?.source === 'network'
    const loadRow = hasNetworkSource && loads?.byId instanceof Map
      ? loads.byId.get(String(stationId))
      : null
    const style = resolveVoronoiLoadStyle({
      loadPct: loadRow?.loadPct ?? null,
      serviceLevel: stImpact?.serviceLevel ?? null,
      hasNetworkSource,
      isSingle,
    })
    if (!hasVoronoi) {
      return { ...style, strokeStyle: 'dashed' }
    }
    return style
  }

  function clearVoronoiOverlays() {
    clearSingleVoronoiOverlays()
  }

  function buildAmapPolygonsFromFeature(feature, options, onClick) {
    const AMapRef = getAMap()
    const gcjFeature = toMapGeoJSON(feature, 'street')
    const paths = extractGeoJSONPolygonPaths(gcjFeature)
    const list = []
    for (const ringPath of paths) {
      const poly = new AMapRef.Polygon({
        path: ringPath,
        ...options,
      })
      if (typeof onClick === 'function') {
        poly.on('click', onClick)
      }
      list.push(poly)
    }
    return list
  }

  function syncSingleVoronoiPolygons() {
    clearSingleVoronoiOverlays()
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef || !isMonitoringTab.value || serviceActiveMode.value !== 'partition') return
    const payload = serviceVoronoiPayload.value
    const sid = activeSingleVoronoiStationId.value
    if (!payload || !sid) return

    const vorFeat = payload.voronoi?.features?.find(f => String(f?.properties?.stationId) === sid) || null
    const areaFeat = payload.stationServiceAreas?.features?.find(f => String(f?.properties?.stationId) === sid) || null
    const targetFeat = vorFeat || areaFeat
    if (!targetFeat) return

    const style = computeVoronoiStationStyle(sid, { isSingle: true, hasVoronoi: Boolean(vorFeat) })
    const overlays = buildAmapPolygonsFromFeature(
      targetFeat,
      {
        fillColor: style.fillColor,
        fillOpacity: style.fillOpacity,
        strokeColor: style.strokeColor,
        strokeWeight: style.strokeWeight,
        strokeOpacity: style.strokeOpacity,
        strokeStyle: style.strokeStyle,
        lineJoin: 'round',
        zIndex: style.zIndex,
        cursor: 'pointer',
        bubble: false,
      },
      () => {
        if (!isMonitoringTab.value || !sid) return
        handleStationMarkerClick(sid)
      },
    )

    // 若 S07 等时圈附带 3/6 分钟衰减子圈，则叠加渐变核心层（与截断高斯衰减直觉统一）
    if (!vorFeat && Array.isArray(areaFeat?.properties?.decayBands)) {
      for (const band of areaFeat.properties.decayBands) {
        if (!band?.geometry) continue
        const isCore = band.minutes <= 3
        const bandOverlays = buildAmapPolygonsFromFeature(
          { type: 'Feature', geometry: band.geometry, properties: {} },
          {
            fillColor: style.fillColor,
            fillOpacity: isCore ? Math.min(0.46, (style.fillOpacity ?? 0.16) + 0.22) : Math.min(0.28, (style.fillOpacity ?? 0.16) + 0.1),
            strokeColor: style.strokeColor,
            strokeWeight: isCore ? 1.2 : 0.9,
            strokeOpacity: isCore ? 0.55 : 0.35,
            strokeStyle: 'dashed',
            lineJoin: 'round',
            zIndex: (style.zIndex ?? 6) + (isCore ? 2 : 1),
            cursor: 'pointer',
            bubble: false,
          },
          () => {
            if (!isMonitoringTab.value || !sid) return
            handleStationMarkerClick(sid)
          },
        )
        overlays.push(...bandOverlays)
      }
    }

    if (overlays.length > 0) {
      singleVoronoiOverlayGroup = new AMapRef.OverlayGroup(overlays)
      map.add(singleVoronoiOverlayGroup)
    }
  }

  function syncVoronoiVisibility() {
    syncSingleVoronoiPolygons()
  }

  function refreshSingleVoronoiAfterLoad() {
    if (!serviceVoronoiPayload.value) return
    syncVoronoiVisibility()
  }

  if (typeof getOperationalImpact === 'function') {
    watch(
      // 分区样式只依赖受影响的站点及服务等级，忽略其余运营统计变化；原地换色不重建无关叠加层。
      () => JSON.stringify(getOperationalImpact()?.serviceAffectedStations?.map(s => [s.stationId, s.serviceLevel])),
      () => {
        if (serviceVoronoiPayload.value) {
          syncSingleVoronoiPolygons()
        }
      },
      { deep: false },
    )
  }

  if (typeof getStationLoads === 'function') {
    watch(
      // 仅在路网分配源或各站负荷档位变化时更新单站服务区着色。
      () => {
        const loads = getStationLoads()
        if (!loads || loads.source !== 'network' || !(loads.byId instanceof Map)) {
          return String(loads?.source || 'none')
        }
        const parts = []
        for (const [sid, row] of loads.byId) {
          const tier = resolveVoronoiLoadStyle({
            loadPct: row?.loadPct ?? null,
            hasNetworkSource: true,
          }).tier
          parts.push(`${sid}:${tier}`)
        }
        parts.sort()
        return `network|${parts.join(',')}`
      },
      () => {
        if (serviceVoronoiPayload.value) {
          syncSingleVoronoiPolygons()
        }
      },
    )
  }

  async function loadServiceVoronoiData({ force = false } = {}) {
    const activeRegion = regionId() || 'weidu'
    const scenarioKey = buildRoadScenarioKey(dayType(), timePeriod())
    const basis = voronoiBasis.value === 'capability' ? 'capability' : 'travel_time'
    const cacheKey = `${activeRegion}::${basis}::${scenarioKey}`
    voronoiAbortController?.abort()
    voronoiAbortController = null
    if (force) {
      voronoiCacheByScenario.delete(cacheKey)
    }

    const cached = voronoiCacheByScenario.get(cacheKey)
    if (cached) {
      serviceVoronoiPayload.value = cached
      refreshSingleVoronoiAfterLoad()
      return
    }

    serviceVoronoiPayload.value = null
    clearVoronoiOverlays()
    const controller = new AbortController()
    voronoiAbortController = controller

    try {
      const payload = await fetchServiceVoronoi(scenarioKey, {
        region: activeRegion,
        mode: basis,
        signal: controller.signal,
      })
      if (controller.signal.aborted || activeRegion !== (regionId() || 'weidu') || isUnmounted()) return
      if (basis === 'capability') capabilityVoronoiAvailable.value = true
      voronoiCacheByScenario.set(cacheKey, payload)
      serviceVoronoiPayload.value = payload
      refreshSingleVoronoiAfterLoad()
    } catch (error) {
      if (controller.signal.aborted || error?.name === 'AbortError') return
      if (basis === 'capability' && error?.status === 404) {
        // 研究区无 S08 离线资产时优雅隐藏该选项并静默回退 S07 10 分钟纯车程
        capabilityVoronoiAvailable.value = false
        voronoiBasis.value = 'travel_time'
        void loadServiceVoronoiData()
        return
      }
      console.warn('[ChargeLink] 加载单站路网服务区失败：', error?.message)
    } finally {
      if (voronoiAbortController === controller) voronoiAbortController = null
    }
  }

  function abortVoronoiFetch() {
    voronoiAbortController?.abort()
    voronoiAbortController = null
  }

  function clearVoronoiCache() {
    voronoiCacheByScenario.clear()
  }

  function toggleServiceStatusVisibility(statusKey) {
    if (!statusKey) return
    if (visibleServiceStatusKeys.value.includes(statusKey)) {
      visibleServiceStatusKeys.value = visibleServiceStatusKeys.value.filter(k => k !== statusKey)
    } else {
      visibleServiceStatusKeys.value = [...visibleServiceStatusKeys.value, statusKey]
    }
  }

  function rebuildRoadPolylinesIfReady() {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef || !rawRoadSpeedsWgs84.value) return
    clearRoadOverlays()
    const roadGeo = rawRoadSpeedsWgs84.value
    const displayGcj02Roads = toMapGeoJSON(roadGeo, 'street')
    const polylines = []
    for (let i = 0; i < displayGcj02Roads.features.length; i += 1) {
      const displayFeat = displayGcj02Roads.features[i]
      const rawFeat = roadGeo.features[i] || displayFeat
      const coords = displayFeat?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue

      const osmId = String(rawFeat?.properties?.osmId || '')
      const view = extractRoadFeatureScenarioView(rawFeat, dayType(), timePeriod())
      const polyline = new AMapRef.Polyline({
        path: coords,
        strokeColor: view?.statusColor || '#10b981',
        strokeWeight: view?.strokeWeight || 2,
        strokeOpacity: view?.strokeOpacity || 0.72,
        lineJoin: 'round',
        lineCap: 'round',
        zIndex: 30,
        cursor: 'pointer',
        bubble: false,
      })

      polyline.on('click', () => {
        if (!isMonitoringTab.value || !osmId) return
        selectedRoadOsmId.value = selectedRoadOsmId.value === osmId ? '' : osmId
        syncRoadNetworkStyles()
      })

      roadPolylineItems.push({ polyline, osmId, feature: rawFeat })
      polylines.push(polyline)
    }

    roadOverlayGroup = new AMapRef.OverlayGroup(polylines)
    map.add(roadOverlayGroup)
    syncRoadNetworkStyles()
  }

  async function loadServiceRoadData({ force = false } = {}) {
    if (!force && rawRoadSpeedsWgs84.value && stationRoadAnnotations.value) {
      if (!roadOverlayGroup && getMap() && getAMap()) {
        rebuildRoadPolylinesIfReady()
      } else {
        syncRoadNetworkStyles()
      }
      return
    }

    roadAbortController?.abort()
    const controller = new AbortController()
    roadAbortController = controller

    const requestedRegion = regionId()
    try {
      const [roadGeo, annotations] = await Promise.all([
        fetchWeiduRoadSpeeds({ region: requestedRegion, signal: controller.signal }),
        fetchStationRoadAnnotations({ region: requestedRegion, signal: controller.signal }),
      ])
      if (controller.signal.aborted || requestedRegion !== regionId() || isUnmounted()) return

      rawRoadSpeedsWgs84.value = roadGeo
      stationRoadAnnotations.value = annotations
      rebuildRoadPolylinesIfReady()
    } catch (error) {
      if (error?.name === 'AbortError') return
      console.warn('[ChargeLink] 加载路网速度与服务能力标注失败：', error?.message)
    }
  }

  function closeSelectedRoad() {
    selectedRoadOsmId.value = ''
    syncRoadNetworkStyles()
  }

  function focusRoad(roadSummary) {
    const coords = roadSummary?.centerWgs84
    if (roadSummary?.name && rawRoadSpeedsWgs84.value) {
      const matched = rawRoadSpeedsWgs84.value.features?.find(
        f => f?.properties?.name === roadSummary.name,
      )
      if (matched?.properties?.osmId) {
        selectedRoadOsmId.value = String(matched.properties.osmId)
        syncRoadNetworkStyles()
      }
    }
    if (!Array.isArray(coords) || coords.length < 2) return
    if (is3DMode.value) {
      getWeidu3DRef()?.flyToLocation?.({ lng: coords[0], lat: coords[1], zoom: 16.0, pitch: 58 })
    }
    const map = getMap()
    if (!map) return
    map.setZoomAndCenter(
      Math.max(map.getZoom(), is3DMode.value ? DEFAULT_3D_MIN_ZOOM : 15),
      toMapCoordinate(coords, 'street'),
      false,
      550,
    )
  }

  function setServiceMapMode(modeKey) {
    if (!SERVICE_MAP_MODES.some(mode => mode.key === modeKey)) return
    serviceActiveMode.value = modeKey
    if (modeKey === 'grid_coverage') {
      clearSelectedServiceStation()
    } else {
      selectedServiceGridId.value = ''
      hoveredServiceStationId.value = ''
    }
  }

  function setRoadLayerVisible(nextVisible) {
    roadLayerVisible.value = Boolean(nextVisible)
    if (roadLayerVisible.value && isMonitoringTab.value) {
      void loadServiceRoadData()
    }
    syncRoadNetworkStyles()
  }

  function toggleRoadLayerVisibility() {
    setRoadLayerVisible(!roadLayerVisible.value)
  }

  function setServiceGridMetric(nextMetric) {
    serviceGridMetric.value = nextMetric === 'reachable' ? nextMetric : 'sat'
  }

  function setGaugeFilterStationIds(stationIds) {
    gaugeFilterStationIds.value = stationIds instanceof Set ? stationIds : null
  }

  function setHoveredServiceStationId(stationOrId) {
    const next = typeof stationOrId === 'string'
      ? stationOrId
      : (stationOrId?.stationId ?? stationOrId?.id ?? '')
    hoveredServiceStationId.value = next ? String(next) : ''
  }

  function selectServiceGrid(gridId) {
    const nextId = gridId ? String(gridId) : ''
    if (nextId) {
      clearSelectedServiceStation()
    }
    hoveredServiceStationId.value = ''
    selectedServiceGridId.value = nextId
  }

  function setVoronoiBasis(nextBasis) {
    const normalized = nextBasis === 'capability' && capabilityVoronoiAvailable.value ? 'capability' : 'travel_time'
    if (normalized === voronoiBasis.value) return
    voronoiBasis.value = normalized
    if (isMonitoringTab.value && serviceActiveMode.value === 'partition') {
      void loadServiceVoronoiData()
    }
  }

  watch(
    [dayType, timePeriod],
    () => {
      syncRoadNetworkStyles()
      if (isMonitoringTab.value && serviceActiveMode.value === 'partition') {
        void loadServiceVoronoiData()
      }
    },
  )

  watch([serviceActiveMode, roadLayerVisible], () => {
    if (isMonitoringTab.value && roadLayerVisible.value) {
      void loadServiceRoadData()
    }
    syncRoadNetworkStyles()
  })

  // 等页签、选站和可见性更新完成，同一轮切换只给全站标记写一次样式。
  const layerInputs = [
    isMonitoringTab, isSitesTab, () => Boolean(isInboxTab?.value),
    serviceActiveMode, selectedServiceStationId, activeSingleVoronoiId,
  ]
  watch(layerInputs, syncVoronoiVisibility, { flush: 'post' })
  watch([
    ...layerInputs,
    visibleServiceStatusKeys,
    gaugeFilterStationIds,
    hoveredServiceStationId,
    () => isSitesTab.value && Boolean(getSiteSelectionContext()?.hasSavedRange),
  ], syncStationMarkerStyles, { flush: 'post' })

  watch(
    [() => selectedServiceStation.value?.id || '', () => Boolean(isMonitoringTab?.value), () => Boolean(is3DMode?.value)],
    ([sid, monitoring, in3D]) => {
      if (!monitoring || in3D) hoveredServiceStationId.value = ''
      if (!sid || !monitoring || in3D) clearServiceStageRing()
      updateSelectedServiceStationProjection()
    },
  )

  function resetServiceOverlaysForRegionChange() {
    stationAbortController?.abort()
    stationAbortController = null
    roadAbortController?.abort()
    roadAbortController = null
    voronoiAbortController?.abort()
    voronoiAbortController = null
    voronoiCacheByScenario.clear()
    voronoiBasis.value = 'travel_time'
    capabilityVoronoiAvailable.value = true
    stationsLoaded.value = false
    stationTotalCount.value = 0
    stationsError.value = ''
    selectedRoadOsmId.value = ''
    selectedServiceStationId.value = ''
    selectedServiceGridId.value = ''
    activeSingleVoronoiId.value = ''
    gaugeFilterStationIds.value = null
    hoveredServiceStationId.value = ''
    rawStationsWgs84.value = null
    rawDedupStationsWgs84.value = null
    rawRoadSpeedsWgs84.value = null
    stationRoadAnnotations.value = null
    serviceVoronoiPayload.value = null
    clearRoadOverlays()
    clearVoronoiOverlays()
    clearServiceStageRing()
    const map = getMap()
    if (map) {
      if (selectedServiceHaloMarker) {
        map.remove(selectedServiceHaloMarker)
        selectedServiceHaloMarker = null
      }
      if (hoveredServiceHaloMarker) {
        map.remove(hoveredServiceHaloMarker)
        hoveredServiceHaloMarker = null
      }
      stationMarkerItems = []
      if (stationOverlayGroup) {
        map.remove(stationOverlayGroup)
        stationOverlayGroup = null
      }
    }
  }

  function dispose() {
    stationAbortController?.abort()
    stationAbortController = null
    roadAbortController?.abort()
    roadAbortController = null
    voronoiAbortController?.abort()
    voronoiAbortController = null
    voronoiCacheByScenario.clear()
    rawStationsWgs84.value = null
    rawDedupStationsWgs84.value = null
    rawRoadSpeedsWgs84.value = null
    stationRoadAnnotations.value = null
    serviceVoronoiPayload.value = null

    const map = getMap()
    if (map) {
      clearRoadOverlays()
      clearVoronoiOverlays()
      clearServiceStageRing()
      if (selectedServiceHaloMarker) {
        map.remove(selectedServiceHaloMarker)
        selectedServiceHaloMarker = null
      }
      if (hoveredServiceHaloMarker) {
        map.remove(hoveredServiceHaloMarker)
        hoveredServiceHaloMarker = null
      }
      stationMarkerItems = []
      if (stationOverlayGroup) {
        map.remove(stationOverlayGroup)
        stationOverlayGroup = null
      }
    }
  }

  return {
    serviceActiveMode,
    roadLayerVisible,
    serviceGridMetric,
    selectedServiceGridId,
    voronoiBasis,
    capabilityVoronoiAvailable,
    activeSingleVoronoiId,
    visibleServiceStatusKeys,
    selectedRoadOsmId,
    selectedServiceStationId,
    stationsLoading,
    stationsLoaded,
    stationsError,
    stationsVisible,
    stationTotalCount,
    rawStationsWgs84,
    rawDedupStationsWgs84,
    rawRoadSpeedsWgs84,
    stationRoadAnnotations,
    serviceVoronoiPayload,
    serviceStationSummary,
    dedupStationsFor3D,
    selectedServiceStation,
    activeSingleVoronoiStationId,
    activeStationVoronoiAnalysis,
    voronoiMeta,
    selectedRoadDetail,
    activeVoronoiFor3D,
    getLastStationClickTimestamp: () => lastStationClickTimestamp,
    syncSelectedServiceHalo,
    syncStationMarkerStyles,
    handleStationMarkerClick,
    clearSelectedServiceStation,
    focusServiceStation,
    toggleStationsVisibility,
    showStationsOverlayGroup,
    rebuildStationMarkersIfReady,
    loadWeiduStations,
    clearRoadOverlays,
    syncRoadNetworkStyles,
    clearVoronoiOverlays,
    syncVoronoiVisibility,
    loadServiceVoronoiData,
    abortVoronoiFetch,
    clearVoronoiCache,
    toggleServiceStatusVisibility,
    rebuildRoadPolylinesIfReady,
    loadServiceRoadData,
    closeSelectedRoad,
    focusRoad,
    setServiceMapMode,
    setRoadLayerVisible,
    toggleRoadLayerVisibility,
    setServiceGridMetric,
    setGaugeFilterStationIds,
    setHoveredServiceStationId,
    selectServiceGrid,
    setVoronoiBasis,
    setServiceStageRing,
    clearServiceStageRing,
    resetServiceOverlaysForRegionChange,
    dispose,
  }
}
