import { computed, ref, shallowRef, watch } from 'vue'
import { fetchWeiduSubstations } from '../../map/api/mapData.js'
import { fromMapCoordinate, toMapCoordinate, toMapGeoJSON } from '../../map/config/basemaps.js'
import { evaluateCandidateVerification, SITE_HEX_COLORS } from '../models/siteSelection.js'
import {
  buildSitePinLabel,
  extractPriorityGapGridIds,
  formatSitePinCode,
  isCandidateRelevantToPriorityGaps,
  resolveCandidateGapTargets,
  resolveGapGridCoveringCandidates,
} from '../models/siteActionVerdict.js'
import { FIVE_G_META } from '../../service/models/twoStepAccess.js'

const SITE_GAP_PALETTE = {
  critical_blank: { fill: FIVE_G_META.G1.fill, fillOpacity: FIVE_G_META.G1.fillOpacity, stroke: FIVE_G_META.G1.stroke, strokeWidth: FIVE_G_META.G1.strokeWidth },
  underserved: { fill: FIVE_G_META.G2.fill, fillOpacity: FIVE_G_META.G2.fillOpacity, stroke: FIVE_G_META.G2.stroke, strokeWidth: FIVE_G_META.G2.strokeWidth },
  low_demand_blank: { fill: FIVE_G_META.G3.fill, fillOpacity: FIVE_G_META.G3.fillOpacity, stroke: FIVE_G_META.G3.stroke, strokeWidth: FIVE_G_META.G3.strokeWidth },
  served: { fill: FIVE_G_META.G5.fill, fillOpacity: FIVE_G_META.G5.fillOpacity, stroke: FIVE_G_META.G5.stroke, strokeWidth: FIVE_G_META.G5.strokeWidth },
  missing: { fill: FIVE_G_META.G0.fill, fillOpacity: FIVE_G_META.G0.fillOpacity, stroke: FIVE_G_META.G0.stroke, strokeWidth: FIVE_G_META.G0.strokeWidth, strokeStyle: 'dashed' },
  dimmed: { fill: '#f1f5f9', fillOpacity: 0.04, stroke: '#cbd5e1', strokeWidth: 0.45 },
}

function escapeTooltipText(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 新增选址模块图层管理（21 座变电站、供需缺口/可建轮廓、缓冲区蓝区落点、既有站分流虚线及建前建后卷帘投影）。
 */
export function useSiteMapLayers({
  getMap,
  getAMap,
  getMapStageEl,
  isUnmounted,
  mapLoaded,
  isSitesTab,
  is3DMode,
  getWeidu3DRef,
  regionId = () => '',
  siteSelectionContext,
  siteGrid,
  getActiveGridOrigin,
  basemapStyle,
  roadNetVisible,
  syncAmapDisplayLayers,
  stationsVisible,
  poiVisible,
  enabledPoiCategories,
  setHexGridOverlayVisibility,
  flyToCoordinates,
  emitSelectSiteCandidate,
  emitPlaceSiteInBuffer,
  emitScanBlankSpot,
  emitPickSitePoint,
}) {
  const siteActiveMode = ref(siteSelectionContext()?.mapMode || 'demand_gap')
  const siteShowDemandHex = ref(false)
  const siteShowSubstations = ref(true)

  watch(
    () => siteSelectionContext()?.mapMode,
    nextMode => {
      if (nextMode && nextMode !== siteActiveMode.value) {
        siteActiveMode.value = nextMode
      }
    },
    { immediate: true },
  )

  const siteDisplayedMode = computed(() => {
    if (siteActiveMode.value === 'coverage_gain' && !siteSelectionContext()?.activePlan) return 'demand_gap'
    return siteActiveMode.value
  })

  const substationsPointsGeojson = shallowRef(null)
  const curtainProjectionTick = ref(0)
  const curtainStageSize = ref({ w: 1200, h: 720 })

  let substationsAbortController = null
  let substationsLoaded = false
  let substationOverlayGroup = null
  const substationMarkers = []
  let substationPointsWgs84 = []

  let siteInactivePolygons = []
  let siteInactiveZoneLabels = []
  let siteZonePolygons = []
  let siteGridLabels = []
  let siteCandidateMarkers = []
  let siteRefStationMarkers = []
  let siteBuildableOverlays = []
  let siteReliefOverlays = []
  let siteReliefHoverMarker = null
  let lastFittedSiteZoneId = ''
  let lastFittedCustomId = ''
  let savedSiteBasemapState = null
  let siteCompareFocusMarker = null
  let siteCompareFocusTimer = null
  let curtainCenterTimer = null

  const siteHexFeaturesById = computed(() => {
    const byId = new Map()
    for (const feat of siteGrid.value?.features || []) {
      const gid = feat?.properties?.gridId
      if (gid) byId.set(String(gid), feat)
    }
    return byId
  })

  function syncCurtainStageSize() {
    const el = getMapStageEl()
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      curtainStageSize.value = { w: Math.round(rect.width), h: Math.round(rect.height) }
    }
  }

  function projectWgs84ToContainer(wgs84Coords) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef || !Array.isArray(wgs84Coords) || wgs84Coords.length < 2) return null
    const gcj = toMapCoordinate(wgs84Coords)
    if (!Array.isArray(gcj) || gcj.length < 2) return null
    const pixel = map.lngLatToContainer(new AMapRef.LngLat(gcj[0], gcj[1]))
    if (!pixel || !Number.isFinite(pixel.x) || !Number.isFinite(pixel.y)) return null
    return { x: pixel.x, y: pixel.y }
  }

  function toggleSiteDemandHex() {
    siteShowDemandHex.value = !siteShowDemandHex.value
    setHexGridOverlayVisibility(siteShowDemandHex.value)
  }

  function syncSubstationsVisibility() {
    if (!substationOverlayGroup) return
    const curtainOn = Boolean(siteSelectionContext()?.curtainOpen)
    const shouldShow = isSitesTab.value && siteShowSubstations.value && !curtainOn
    if (shouldShow) substationOverlayGroup.show()
    else substationOverlayGroup.hide()
  }

  async function loadWeiduSubstations() {
    const map = getMap()
    const AMapRef = getAMap()
    if (substationsLoaded || !map || !AMapRef) return
    substationsAbortController?.abort()
    const controller = new AbortController()
    substationsAbortController = controller
    const requestedRegion = regionId()

    try {
      const [pointsGeo, polygonsGeo] = await Promise.all([
        fetchWeiduSubstations({ shape: 'points', region: requestedRegion, signal: controller.signal }),
        fetchWeiduSubstations({ shape: 'polygons', region: requestedRegion, signal: controller.signal }),
      ])
      if (controller.signal.aborted || requestedRegion !== regionId() || isUnmounted() || !getMap() || !getAMap()) return

      if (substationOverlayGroup) {
        map.remove(substationOverlayGroup)
        substationOverlayGroup = null
      }
      substationMarkers.length = 0
      substationsPointsGeojson.value = pointsGeo || null
      substationPointsWgs84 = (pointsGeo?.features || [])
        .map(f => f?.geometry?.coordinates)
        .filter(c => Array.isArray(c) && c.length >= 2)

      const gcjPolys = toMapGeoJSON(polygonsGeo)
      const gcjPoints = toMapGeoJSON(pointsGeo)
      const overlays = []

      for (const feat of gcjPolys.features || []) {
        const ring = feat?.geometry?.coordinates?.[0]
        if (!Array.isArray(ring) || ring.length < 3) continue
        const kv = feat?.properties?.voltage_kv_max
        const strokeColor = kv >= 220 ? '#9333ea' : (kv >= 110 ? '#d97706' : '#0284c7')
        overlays.push(new AMapRef.Polygon({
          path: ring,
          fillColor: strokeColor,
          fillOpacity: 0.16,
          strokeColor,
          strokeWeight: 1.4,
          strokeOpacity: 0.78,
          zIndex: 28,
          bubble: true,
        }))
      }

      for (const feat of gcjPoints.features || []) {
        const coords = feat?.geometry?.coordinates
        if (!Array.isArray(coords) || coords.length < 2) continue
        const p = feat.properties || {}
        const kv = p.voltage_kv_max
        const kvLabel = kv ? `${kv}kV` : '变电站'
        const badgeColor = kv >= 220 ? '#9333ea' : (kv >= 110 ? '#d97706' : '#0284c7')
        const title = p.name || (p.nearest_roads_hint ? `${kvLabel}（${p.nearest_roads_hint.split('、')[0]}）` : kvLabel)
        const areaText = p.area_m2 ? ` · 约 ${Math.round(p.area_m2)}㎡` : ''
        const scopeText = p.inside_weidu ? '魏都区内' : `距边界 ${p.dist_to_weidu_m ?? '—'}m`

        const el = document.createElement('div')
        el.className = 'amap-substation-pin'
        el.title = `${title} · ${kvLabel} · ${scopeText}${areaText}`
        el.innerHTML = `<span class="sub-pin-diamond" style="background:${badgeColor};" aria-hidden="true">⚡</span>`

        const marker = new AMapRef.Marker({
          position: coords,
          content: el,
          offset: new AMapRef.Pixel(-9, -9),
          zIndex: 48,
          bubble: true,
        })
        substationMarkers.push(marker)
        overlays.push(marker)
      }

      if (overlays.length > 0) {
        substationOverlayGroup = new AMapRef.OverlayGroup(overlays)
        map.add(substationOverlayGroup)
        syncSubstationsVisibility()
      }
      substationsLoaded = true
    } catch (error) {
      if (error?.name !== 'AbortError') {
        console.warn('加载魏都区变电站数据失败：', error)
      }
    }
  }

  function toggleSiteSubstations() {
    siteShowSubstations.value = !siteShowSubstations.value
    if (siteShowSubstations.value && !substationsLoaded) {
      void loadWeiduSubstations()
    }
    syncSubstationsVisibility()
  }

  function clearSiteCompareFocusMarker() {
    if (siteCompareFocusTimer !== null) {
      window.clearTimeout(siteCompareFocusTimer)
      siteCompareFocusTimer = null
    }
    const map = getMap()
    if (siteCompareFocusMarker && map) {
      map.remove(siteCompareFocusMarker)
    }
    siteCompareFocusMarker = null
  }

  function focusSiteCandidate(candidate) {
    if (!candidate?.coordinates) return
    if (is3DMode.value) {
      getWeidu3DRef()?.flyToLocation?.({
        lng: Number(candidate.coordinates[0]),
        lat: Number(candidate.coordinates[1]),
        zoom: 16.8,
        pitch: 60,
      })
    }
    const map = getMap()
    if (!map) return
    const gcj = toMapCoordinate(candidate.coordinates, 'street')
    map.setZoomAndCenter(15.6, gcj, false, 420)
  }

  function focusSiteLocation(coordinates, { zoom = 16.2 } = {}) {
    if (!Array.isArray(coordinates) || coordinates.length < 2) return
    const lng = Number(coordinates[0])
    const lat = Number(coordinates[1])
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return

    if (is3DMode.value) {
      getWeidu3DRef()?.flyToLocation?.({ lng, lat, zoom: Math.max(16.2, zoom), pitch: 58 })
    }
    const map = getMap()
    const AMapRef = getAMap()
    if (!map) return

    const gcj = toMapCoordinate([lng, lat], 'street')
    const currentZoom = typeof map.getZoom === 'function' ? map.getZoom() : 12
    const targetZoom = Math.max(currentZoom, zoom)
    map.setZoomAndCenter(targetZoom, gcj, false, 480)

    if (AMapRef) {
      clearSiteCompareFocusMarker()
      siteCompareFocusMarker = new AMapRef.CircleMarker({
        center: gcj,
        radius: 13,
        strokeColor: '#2563eb',
        strokeWeight: 2.5,
        strokeOpacity: 0.92,
        fillColor: '#3b82f6',
        fillOpacity: 0.22,
        zIndex: 135,
        bubble: true,
      })
      map.add(siteCompareFocusMarker)
      siteCompareFocusTimer = window.setTimeout(() => {
        clearSiteCompareFocusMarker()
      }, 2400)
    }
  }

  async function focusNearestSubstation(coordinates) {
    if (!Array.isArray(coordinates) || coordinates.length < 2) return
    if (!siteShowSubstations.value) {
      siteShowSubstations.value = true
    }
    if (!substationsLoaded) {
      await loadWeiduSubstations()
    }
    syncSubstationsVisibility()
    if (substationPointsWgs84.length === 0) {
      focusSiteLocation(coordinates, { zoom: 16.0 })
      return
    }
    const [lng0, lat0] = coordinates
    let best = substationPointsWgs84[0]
    let bestDist = Infinity
    for (const pt of substationPointsWgs84) {
      const d = (pt[0] - lng0) ** 2 + (pt[1] - lat0) ** 2
      if (d < bestDist) {
        bestDist = d
        best = pt
      }
    }
    focusSiteLocation(best, { zoom: 16.0 })
  }

  function getSiteLayerState() {
    return {
      showDemandHex: siteShowDemandHex.value,
      showSubstations: siteShowSubstations.value,
      stationsVisible: stationsVisible.value,
      poiVisible: poiVisible.value,
      enabledPoiCategories: [...enabledPoiCategories.value],
    }
  }

  function clearSiteSelectionOverlays() {
    const map = getMap()
    if (map) {
      if (siteInactivePolygons.length) map.remove(siteInactivePolygons)
      if (siteInactiveZoneLabels.length) map.remove(siteInactiveZoneLabels)
      if (siteZonePolygons.length) map.remove(siteZonePolygons)
      if (siteGridLabels.length) map.remove(siteGridLabels)
      if (siteCandidateMarkers.length) map.remove(siteCandidateMarkers)
      if (siteRefStationMarkers.length) map.remove(siteRefStationMarkers)
      if (siteBuildableOverlays.length) map.remove(siteBuildableOverlays)
      if (siteReliefOverlays.length) map.remove(siteReliefOverlays)
      if (siteReliefHoverMarker) map.remove(siteReliefHoverMarker)
    }
    siteInactivePolygons = []
    siteInactiveZoneLabels = []
    siteZonePolygons = []
    siteGridLabels = []
    siteCandidateMarkers = []
    siteRefStationMarkers = []
    siteBuildableOverlays = []
    siteReliefOverlays = []
    siteReliefHoverMarker = null
  }

  function showReliefTooltip(rel, targetGcj) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return
    if (siteReliefHoverMarker) {
      map.remove(siteReliefHoverMarker)
      siteReliefHoverMarker = null
    }
    const accent = rel.impactColor || '#059669'
    const tierLabel = rel.impactLabel || '分流减压'
    const queueLine = rel.queueDropMin > 0
      ? `排队 ${rel.beforeQueueMin} → ${rel.afterQueueMin} 分（省 ${rel.queueDropMin} 分）`
      : `排队 ${escapeTooltipText(rel.afterQueueLabel || '无需排队')}`
    const tooltipHtml = `<div style="transform:translate(-50%,calc(-100% - 14px));min-width:200px;max-width:260px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.95);backdrop-filter:blur(16px);border:1px solid ${accent}55;box-shadow:0 8px 22px rgba(15,23,42,0.14);font-family:var(--font-sans);pointer-events:none;font-variant-numeric:tabular-nums;"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;"><strong style="font-size:11.4px;font-weight:700;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeTooltipText(rel.name)}</strong><span style="padding:1px 6px;border-radius:999px;background:${accent}1a;color:${accent};font-size:9.5px;font-weight:700;flex-shrink:0;">${escapeTooltipText(tierLabel)}</span></div><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10.4px;color:#334155;margin-bottom:2px;"><span>负荷 ${rel.beforeLoadPct.toFixed(0)}% → <b style="color:#0f172a;">${rel.afterLoadPct.toFixed(0)}%</b> <b style="color:${accent};">(−${rel.loadDropPct.toFixed(1)} 个百分点)</b></span><span style="font-size:9.8px;color:#64748b;">分流 ${rel.shiftedOwners.toFixed(1)} 人</span></div><div style="font-size:10px;color:${accent};font-weight:600;">${queueLine} · 共 ${rel.totalGuns} 枪</div></div>`

    siteReliefHoverMarker = new AMapRef.Marker({
      position: targetGcj,
      content: tooltipHtml,
      offset: new AMapRef.Pixel(0, 0),
      zIndex: 92,
      bubble: true,
    })
    map.add(siteReliefHoverMarker)
  }

  function hideReliefTooltip() {
    const map = getMap()
    if (map && siteReliefHoverMarker) {
      map.remove(siteReliefHoverMarker)
      siteReliefHoverMarker = null
    }
  }

  function syncSiteSelectionOverlays() {
    clearSiteSelectionOverlays()
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef || !isSitesTab.value) return

    const ctx = siteSelectionContext()
    // 卷帘开启时仅由 SiteCurtainOverlay 展示相关线路与端点，取消底图上全部彩色六边形、候选针、建区与分流叠加层
    if (ctx?.curtainOpen) return
    const zone = ctx?.zone
    const activePlan = ctx?.activePlan
    const gapAnalysis = ctx?.gapAnalysis || null
    if (!zone) return

    const hexById = siteHexFeaturesById.value
    if (hexById.size === 0) return

    const gridStates = activePlan?.evaluation?.gridStates || {}
    const gridGapById = gapAnalysis?.gridGapById || {}
    const mode = siteDisplayedMode.value
    const gapTierFilter = ctx.activeGapTierFilter || 'all'
    const contourViewMode = ctx.contourViewMode || 'vector'
    const isRealView = contourViewMode === 'satellite' || contourViewMode === 'terrain3d'
    const hasBuffer = Boolean(ctx.hasSavedRange)
    const hasDistrictBuildable = mode === 'blank_spots' && Boolean(ctx.districtBuildable?.buildableGeometry)
    const bufferKey = ctx.bufferFitKey || ''

    const allGridIds = zone.gridIds || []
    const hideHex = hasBuffer && isRealView
    for (const gid of hideHex ? [] : allGridIds) {
      const feat = hexById.get(gid)
      if (!feat) continue
      const gcjRing = toMapGeoJSON(feat, 'street')?.geometry?.coordinates?.[0]
      if (!Array.isArray(gcjRing) || gcjRing.length < 3) continue

      const state = gridStates[gid]
      const gapRec = gridGapById[gid]
      const gapTier = gapRec?.gapTier || 'served'
      let palette = SITE_GAP_PALETTE.served

      if (mode === 'coverage_gain') {
        if (state?.status === 'newly_covered') {
          palette = SITE_HEX_COLORS.newly_covered
        } else if (state?.status === 'uncovered') {
          palette = SITE_HEX_COLORS.uncovered
        } else {
          palette = SITE_HEX_COLORS.existing_covered
        }
      } else if (mode === 'blank_spots') {
        if (hasDistrictBuildable) {
          palette = { fill: '#e2e8f0', fillOpacity: 0.05, stroke: '#94a3b8', strokeWidth: 0.7 }
        } else if (gapTier === 'critical_blank') {
          palette = SITE_GAP_PALETTE.critical_blank
        } else if (gapTier === 'underserved') {
          palette = SITE_GAP_PALETTE.underserved
        } else if (gapTier === 'low_demand_blank') {
          palette = SITE_GAP_PALETTE.low_demand_blank
        } else {
          palette = SITE_GAP_PALETTE.dimmed
        }
      } else {
        const gMeta = gapRec?.gClass ? FIVE_G_META[gapRec.gClass] : null
        palette = gMeta
          ? {
              fill: gMeta.fill,
              fillOpacity: gMeta.fillOpacity,
              stroke: gMeta.stroke,
              strokeWidth: gMeta.strokeWidth,
              strokeStyle: gapRec.gClass === 'G0' ? 'dashed' : 'solid',
            }
          : (SITE_GAP_PALETTE[gapTier] || SITE_GAP_PALETTE.served)
      }

      if (mode !== 'coverage_gain' && gapTierFilter !== 'all' && gapTier !== gapTierFilter) {
        palette = SITE_GAP_PALETTE.dimmed
      }

      const isFocusedSpot = !hasBuffer && ctx.activeBlankSpotGridId && ctx.activeBlankSpotGridId === gid
      const effectiveFillOpacity = hasBuffer
        ? Math.min(palette.fillOpacity, mode === 'coverage_gain' ? 0.22 : 0.05)
        : palette.fillOpacity
      const effectiveStrokeOpacity = hasBuffer || hasDistrictBuildable ? 0.24 : 0.88

      const polygon = new AMapRef.Polygon({
        path: gcjRing,
        fillColor: palette.fill,
        fillOpacity: isFocusedSpot ? Math.min(0.62, palette.fillOpacity + 0.16) : effectiveFillOpacity,
        strokeColor: isFocusedSpot ? '#2563eb' : palette.stroke,
        strokeWeight: isFocusedSpot ? 2.4 : palette.strokeWidth,
        strokeStyle: isFocusedSpot ? 'solid' : (palette.strokeStyle || 'solid'),
        strokeOpacity: isFocusedSpot ? 0.96 : effectiveStrokeOpacity,
        zIndex: isFocusedSpot ? 40 : (gapTier === 'critical_blank' ? 37 : 35),
        cursor: 'crosshair',
        bubble: true,
      })
      siteZonePolygons.push(polygon)
    }

    const travelMinutesMap = ctx.candidateTravelMinutes || {}
    const priorityGapGridIds = extractPriorityGapGridIds(ctx.twoStepAccess, gapAnalysis)
    const allCandidatesList = Array.isArray(ctx.candidates) ? ctx.candidates : []
    const blankSpots = Array.isArray(gapAnalysis?.blankSpots) ? gapAnalysis.blankSpots : []
    const showBlankPins = !hasBuffer && mode !== 'coverage_gain'
    if (showBlankPins) {
      let filteredSpots = blankSpots.filter(s => gapTierFilter === 'all' || s.gapTier === gapTierFilter)
      // 默认供需缺口视图与左栏保持一致：优先仅显示 G1/G2 缺口格，不混入 G3 参考格
      if (mode === 'demand_gap' && gapTierFilter === 'all') {
        const prioritySpots = filteredSpots.filter(s => s.gClass === 'G1' || s.gClass === 'G2')
        if (prioritySpots.length > 0) filteredSpots = prioritySpots
      }
      const visibleSpots = filteredSpots.slice(0, mode === 'blank_spots' ? 10 : 6)
      const candCoordList = allCandidatesList
        .map(c => c?.coordinates)
        .filter(c => Array.isArray(c) && c.length >= 2)
      for (const spot of visibleSpots) {
        if (!Array.isArray(spot.centerWgs84) || spot.centerWgs84.length < 2) continue
        const pos = toMapCoordinate(spot.centerWgs84, 'street')
        const isFocused = ctx.activeBlankSpotGridId === spot.gridId
        const [sx, sy] = spot.centerWgs84
        // 检测是否有候选点圆标落在网格中心附近（约 450m 内），有则将网格标签向下错位避让，防止 10 号点压盖 G2 H118
        const nearCandidate = candCoordList.some(([cx, cy]) => (
          Math.abs(cx - sx) < 0.0055 && Math.abs(cy - sy) < 0.0045
        ))
        const coveringPins = resolveGapGridCoveringCandidates(spot.gridId, {
          candidates: allCandidatesList,
          travelMinutesMap,
          actionableOnly: false,
        })
        const pinCodes = coveringPins.map(item => (
          item.cand?.sourceType === 'custom_map_pick' ? `自选${item.code}` : item.code
        )).filter(Boolean)
        const pinsBadgeText = pinCodes.length > 2
          ? `${pinCodes.slice(0, 2).join('/')}+`
          : pinCodes.join('/')
        const pinsBadgeHtml = pinsBadgeText
          ? `<em class="sbp-pins">${escapeTooltipText(pinsBadgeText)}</em>`
          : ''
        const pinsTooltip = coveringPins.length > 0
          ? `对应 ${coveringPins.map(item => `${item.cand?.sourceType === 'custom_map_pick' ? '自选' : '推荐'}${item.code}(${item.minutes.toFixed(1)}分)`).join('、')}`
          : '暂无预设推荐（点击按格中心圈选）'
        const classes = [
          'site-blank-pin',
          `is-${spot.gapTier}`,
          isFocused ? 'is-focused' : '',
        ].filter(Boolean).join(' ')
        const pin = new AMapRef.Marker({
          position: pos,
          content: `<div class="${classes}" title="${escapeTooltipText(`${spot.title}：${spot.reason}｜${pinsTooltip}`)}"><strong>${escapeTooltipText(spot.code)}</strong><span>${escapeTooltipText(spot.gridId)}</span>${pinsBadgeHtml}</div>`,
          offset: new AMapRef.Pixel(-24, nearCandidate ? 16 : -12),
          zIndex: isFocused ? 68 : 60,
          cursor: 'pointer',
          bubble: false,
        })
        pin.on('click', () => {
          emitScanBlankSpot(spot)
        })
        siteGridLabels.push(pin)
      }
    }

    // 只展示 G1/G2 相关的推荐落点 + 始终保留用户自选/已入方案/当前聚焦点
    const selectedIdsSet = new Set(activePlan?.selectedIds || [])
    const stagedIdsSet = new Set(Array.isArray(ctx.stagedCandidateIds) ? ctx.stagedCandidateIds : [])
    const focusedGapGridId = !hasBuffer && ctx.activeBlankSpotGridId && priorityGapGridIds.has(ctx.activeBlankSpotGridId)
      ? ctx.activeBlankSpotGridId
      : ''
    if (focusedGapGridId && mode === 'demand_gap') {
      const targetSpot = gridGapById[focusedGapGridId] || blankSpots.find(s => s.gridId === focusedGapGridId)
      const targetCenter = targetSpot?.centerWgs84
      if (Array.isArray(targetCenter) && targetCenter.length >= 2) {
        const targetGcj = toMapCoordinate(targetCenter, 'street')
        const linkedPins = resolveGapGridCoveringCandidates(focusedGapGridId, {
          candidates: allCandidatesList,
          travelMinutesMap,
          actionableOnly: false,
        })
        for (const item of linkedPins) {
          const coords = item.cand?.coordinates
          if (!Array.isArray(coords) || coords.length < 2) continue
          const isCustomPin = item.cand?.sourceType === 'custom_map_pick'
          const fromGcj = toMapCoordinate(coords, 'street')
          const strokeColor = isCustomPin ? '#2563eb' : '#ea580c'
          const linkLine = new AMapRef.Polyline({
            path: [fromGcj, targetGcj],
            strokeColor,
            strokeWeight: 2.2,
            strokeOpacity: 0.85,
            strokeStyle: 'dashed',
            strokeDasharray: [6, 5],
            lineCap: 'round',
            zIndex: 62,
            bubble: true,
          })
          const midGcj = [(fromGcj[0] + targetGcj[0]) * 0.5, (fromGcj[1] + targetGcj[1]) * 0.5]
          const linkBadge = new AMapRef.Marker({
            position: midGcj,
            content: `<div class="site-gap-link-label${isCustomPin ? ' is-custom' : ''}">${escapeTooltipText(`${item.minutes.toFixed(1)}分`)}</div>`,
            offset: new AMapRef.Pixel(-20, -10),
            zIndex: 64,
            bubble: true,
          })
          siteGridLabels.push(linkLine, linkBadge)
        }
      }
    }

    for (const cand of allCandidatesList) {
      if (!Array.isArray(cand.coordinates) || cand.coordinates.length < 2) continue
      const isCustom = cand.sourceType === 'custom_map_pick'
      const isInPlan = selectedIdsSet.has(cand.id)
      const isStaged = stagedIdsSet.has(cand.id)
      const isFocused = cand.id === ctx.selectedCandidateId

      const ver = evaluateCandidateVerification(cand, ctx.checklistByCandidateId?.[cand.id])
      const isInfeasible = cand.feasible === false
      const isExcluded = !ver.eligible
      // 仅看 G1/G2：隐藏无关的 G3 远郊点（02 H068）与仅服务达标区的点（11 H162）
      const shouldShow = isCandidateRelevantToPriorityGaps(cand, {
        priorityGapGridIds,
        travelMinutesByGrid: travelMinutesMap[cand.id],
        isStaged,
        isInPlan,
        isFocused,
      })
      if (!shouldShow) {
        continue
      }
      const isBest = Boolean(ctx.bestCandidateId && cand.id === ctx.bestCandidateId && !isExcluded)
      const pos = toMapCoordinate(cand.coordinates, 'street')

      if (isCustom && !isInfeasible && !isStaged) {
        const centerDot = new AMapRef.CircleMarker({
          center: pos,
          radius: 4.5,
          fillColor: '#ffffff',
          fillOpacity: 1,
          strokeColor: '#4338ca',
          strokeWeight: 2,
          zIndex: 65,
          cursor: 'pointer',
          bubble: false,
        })
        centerDot.on('click', () => {
          focusSiteCandidate(cand)
          emitSelectSiteCandidate(cand.id)
        })
        siteCandidateMarkers.push(centerDot)
        continue
      }

      const isExpand = cand.gains?.mode === 'capacity_gap' && cand.gains.capacityGapGain > 0
      const classes = [
        'site-cand-pin-wrap',
        isFocused ? 'is-focused' : '',
        isInPlan ? 'is-in-plan' : '',
        isStaged ? 'is-staged' : '',
        isCustom ? 'is-custom' : '',
        isExpand ? 'is-expand' : 'is-new',
        isBest ? 'is-best' : '',
        isExcluded ? 'is-excluded' : '',
        isInfeasible ? 'is-infeasible' : '',
      ].filter(Boolean).join(' ')

      const pinCode = formatSitePinCode(cand)
      const circleText = isInfeasible ? '✕' : pinCode
      const stagedBadge = isStaged ? '<span class="site-cand-check" aria-hidden="true">✓</span>' : ''
      const gapTargets = resolveCandidateGapTargets(cand, {
        priorityGapGridIds,
        travelMinutesByGrid: travelMinutesMap[cand.id],
      })
      const pinGridLabel = !isInfeasible ? buildSitePinLabel(cand, gapTargets) : ''
      const pinTagHtml = pinGridLabel
        ? `<span class="site-cand-tag">${escapeTooltipText(pinGridLabel)}</span>`
        : ''
      const kindLabel = isExpand ? '补能扩容' : '新建站点'
      const targetTooltip = gapTargets.length > 0
        ? `辐射 ${gapTargets.map(t => `${t.gridId}(${t.minutes.toFixed(1)}分)`).join('、')}`
        : `位于 ${cand.gridId || '—'}`
      const markerTitle = isStaged
        ? `${pinCode} · ${cand.name}（${kindLabel} · ${targetTooltip} · 已加入当前方案）`
        : `${pinCode} · ${cand.name}（${kindLabel} · ${targetTooltip} · ${cand.sourceLabel}）`

      const marker = new AMapRef.Marker({
        position: pos,
        content: `
        <div class="${classes}" title="${escapeTooltipText(markerTitle)}">
          <span class="site-cand-circle">${escapeTooltipText(circleText)}</span>${stagedBadge}${pinTagHtml}
        </div>
      `,
        offset: new AMapRef.Pixel(-13, -13),
        zIndex: isStaged ? (isFocused ? 86 : 82) : (isFocused ? 76 : (isBest ? 72 : 66)),
        cursor: 'pointer',
        bubble: false,
      })
      marker.on('click', () => {
        focusSiteCandidate(cand)
        emitSelectSiteCandidate(cand.id)
      })
      siteCandidateMarkers.push(marker)
    }

    if (hasDistrictBuildable) {
      const gcjDistrictGeom = toMapGeoJSON(
        { type: 'Feature', properties: {}, geometry: ctx.districtBuildable.buildableGeometry },
        'street',
      )?.geometry
      const districtPolyGroups = gcjDistrictGeom?.type === 'MultiPolygon'
        ? gcjDistrictGeom.coordinates
        : (gcjDistrictGeom?.type === 'Polygon' ? [gcjDistrictGeom.coordinates] : [])

      const fillAlpha = hasBuffer ? 0.14 : 0.36
      const strokeAlpha = hasBuffer ? 0.35 : 0.88
      for (const rings of districtPolyGroups) {
        if (!Array.isArray(rings) || rings.length === 0) continue
        const districtPoly = new AMapRef.Polygon({
          path: rings,
          fillColor: '#60a5fa',
          fillOpacity: fillAlpha,
          strokeColor: '#2563eb',
          strokeWeight: hasBuffer ? 1.0 : 1.5,
          strokeOpacity: strokeAlpha,
          zIndex: hasBuffer ? 42 : 46,
          cursor: 'crosshair',
          bubble: true,
        })
        districtPoly.on('mouseover', () => {
          districtPoly.setOptions({
            fillColor: '#3b82f6',
            fillOpacity: Math.min(0.62, fillAlpha + 0.14),
            strokeColor: '#1d4ed8',
          })
        })
        districtPoly.on('mouseout', () => {
          districtPoly.setOptions({
            fillColor: '#60a5fa',
            fillOpacity: fillAlpha,
            strokeColor: '#2563eb',
          })
        })
        districtPoly.on('click', (event) => {
          const lng = event?.lnglat?.getLng?.() ?? event?.lnglat?.lng
          const lat = event?.lnglat?.getLat?.() ?? event?.lnglat?.lat
          if (Number.isFinite(lng) && Number.isFinite(lat)) {
            const [wgsLng, wgsLat] = fromMapCoordinate([lng, lat], 'street')
            emitPickSitePoint({ lng: wgsLng, lat: wgsLat })
          }
        })
        siteBuildableOverlays.push(districtPoly)
      }
    }

    const activeBuffers = []
    if (ctx.bufferZone && Array.isArray(ctx.bufferZone.clickCoordinates)) {
      activeBuffers.push(ctx.bufferZone)
    } else {
      for (const c of ctx.candidates || []) {
        if (c.sourceType === 'custom_map_pick' && Array.isArray(c.clickCoordinates)) {
          activeBuffers.push(c)
        }
      }
    }
    let primarySearchCircle = null
    let primaryCustomFitKey = ''
    for (const buf of activeBuffers) {
      const clickGcj = toMapCoordinate(buf.clickCoordinates, 'street')
      const radiusM = buf.searchRadiusM || 1000

      const searchCircle = new AMapRef.Circle({
        center: clickGcj,
        radius: radiusM,
        fillColor: buf.feasible ? '#fb923c' : '#ef4444',
        fillOpacity: isRealView ? 0.08 : (buf.feasible ? 0.16 : 0.12),
        strokeColor: buf.feasible ? '#ea580c' : '#dc2626',
        strokeWeight: 1.9,
        strokeOpacity: 0.94,
        strokeStyle: 'solid',
        zIndex: 46,
        cursor: 'crosshair',
        bubble: true,
      })
      siteBuildableOverlays.push(searchCircle)
      if (!primarySearchCircle) {
        primarySearchCircle = searchCircle
        primaryCustomFitKey = bufferKey || `${buf.id || 'buf'}_${radiusM}`
      }

      let regionItems = Array.isArray(buf.contourRegions) ? buf.contourRegions : []
      if (regionItems.length === 0 && buf.buildableGeometry) {
        const polyGroups = buf.buildableGeometry.type === 'MultiPolygon'
          ? buf.buildableGeometry.coordinates
          : (buf.buildableGeometry.type === 'Polygon' ? [buf.buildableGeometry.coordinates] : [])
        regionItems = polyGroups.map((rings, idx) => ({
          regionId: `R${idx + 1}`,
          regionIndex: idx + 1,
          label: `可建空地 #${idx + 1}`,
          centerWgs84: buf.coordinates || buf.clickCoordinates,
          areaM2: null,
          areaWanM2: null,
          zoneCode: buf.zoneCode,
          gridId: buf.gridId,
          snappedRoadName: buf.snappedRoadName || null,
          roadDistM: buf.snapDistM ?? null,
          landUseContext: buf.landUseContext || null,
          estimatedLandPricePerM2: buf.estimatedLandPricePerM2 ?? null,
          stationConfig: buf.stationConfig || null,
          fitsStationArea: true,
          ringsWgs84: rings,
        }))
      }

      const activeRegionId = ctx.selectedContourRegion?.regionId || ''
      for (const region of regionItems) {
        const gcjRings = (region.ringsWgs84 || [])
          .map(ring => ring.map(pt => toMapCoordinate(pt, 'street')))
          .filter(r => r.length >= 3)
        if (gcjRings.length === 0) continue

        const isRegionSelected = Boolean(activeRegionId && activeRegionId === region.regionId)
        const baseFillOpacity = isRegionSelected ? 0.8 : (isRealView ? 0.44 : 0.64)
        const baseStrokeColor = isRegionSelected ? '#1d4ed8' : '#4338ca'
        const baseStrokeWeight = isRegionSelected ? 2.2 : 1.25

        const contourPoly = new AMapRef.Polygon({
          path: gcjRings,
          fillColor: isRegionSelected ? '#6366f1' : '#818cf8',
          fillOpacity: baseFillOpacity,
          strokeColor: baseStrokeColor,
          strokeWeight: baseStrokeWeight,
          strokeOpacity: 0.94,
          zIndex: isRegionSelected ? 56 : 52,
          cursor: 'crosshair',
          bubble: false,
        })

        contourPoly.on('mouseover', () => {
          contourPoly.setOptions({
            fillColor: '#6366f1',
            fillOpacity: Math.min(0.84, baseFillOpacity + 0.14),
            strokeColor: '#1d4ed8',
            strokeWeight: baseStrokeWeight + 0.6,
          })
        })
        contourPoly.on('mouseout', () => {
          contourPoly.setOptions({
            fillColor: isRegionSelected ? '#6366f1' : '#818cf8',
            fillOpacity: baseFillOpacity,
            strokeColor: baseStrokeColor,
            strokeWeight: baseStrokeWeight,
          })
        })
        contourPoly.on('click', (event) => {
          const lng = event?.lnglat?.getLng?.() ?? event?.lnglat?.lng
          const lat = event?.lnglat?.getLat?.() ?? event?.lnglat?.lat
          if (Number.isFinite(lng) && Number.isFinite(lat)) {
            const [wgsLng, wgsLat] = fromMapCoordinate([lng, lat], 'street')
            emitPlaceSiteInBuffer({ lng: wgsLng, lat: wgsLat, region })
          } else if (Array.isArray(region.centerWgs84) && region.centerWgs84.length >= 2) {
            emitPlaceSiteInBuffer({ lng: region.centerWgs84[0], lat: region.centerWgs84[1], region })
          }
        })
        siteBuildableOverlays.push(contourPoly)
      }
    }

    const relievedList = Array.isArray(ctx.relievedStations) ? ctx.relievedStations : []
    if (relievedList.length > 0) {
      for (const rel of relievedList) {
        if (!Array.isArray(rel?.coordinates) || rel.coordinates.length < 2) continue
        const targetGcj = toMapCoordinate(rel.coordinates, 'street')
        const style = rel.impactStyle || {
          strokeColor: '#059669',
          fillColor: '#10b981',
          strokeWeight: 2.2,
          strokeOpacity: 0.8,
          dashArray: [6, 5],
          ringRadius: 10,
          ringStrokeWeight: 2,
          ringFillOpacity: 0.22,
        }

        const offloadLines = []
        for (const destination of rel.destinations) {
          if (!Array.isArray(destination.coordinates) || destination.coordinates.length < 2) continue
          offloadLines.push(new AMapRef.Polyline({
            path: [targetGcj, toMapCoordinate(destination.coordinates, 'street')],
            strokeColor: style.strokeColor,
            strokeWeight: style.strokeWeight,
            strokeOpacity: style.strokeOpacity,
            strokeStyle: 'dashed',
            strokeDasharray: style.dashArray,
            lineCap: 'round',
            zIndex: rel.impactTier === 'strong' ? 60 : (rel.impactTier === 'medium' ? 58 : 56),
            cursor: 'pointer',
            bubble: true,
          }))
        }

        const haloRing = new AMapRef.CircleMarker({
          center: targetGcj,
          radius: style.ringRadius,
          strokeColor: style.strokeColor,
          strokeWeight: style.ringStrokeWeight,
          strokeOpacity: 0.94,
          fillColor: style.fillColor,
          fillOpacity: style.ringFillOpacity,
          zIndex: rel.impactTier === 'strong' ? 68 : 66,
          cursor: 'pointer',
          bubble: false,
        })
        const handleEnter = () => {
          haloRing.setOptions({
            radius: style.ringRadius + 2.5,
            fillOpacity: Math.min(0.42, style.ringFillOpacity + 0.14),
            strokeWeight: style.ringStrokeWeight + 0.6,
          })
          for (const line of offloadLines) {
            line.setOptions({ strokeWeight: style.strokeWeight + 1, strokeOpacity: 1 })
          }
          showReliefTooltip(rel, targetGcj)
        }
        const handleLeave = () => {
          haloRing.setOptions({
            radius: style.ringRadius,
            fillOpacity: style.ringFillOpacity,
            strokeWeight: style.ringStrokeWeight,
          })
          for (const line of offloadLines) {
            line.setOptions({ strokeWeight: style.strokeWeight, strokeOpacity: style.strokeOpacity })
          }
          hideReliefTooltip()
        }
        haloRing.on('mouseover', handleEnter)
        haloRing.on('mouseout', handleLeave)
        for (const line of offloadLines) {
          line.on('mouseover', handleEnter)
          line.on('mouseout', handleLeave)
        }
        siteReliefOverlays.push(...offloadLines, haloRing)
      }
    }

    if (siteZonePolygons.length) map.add(siteZonePolygons)
    if (siteBuildableOverlays.length) map.add(siteBuildableOverlays)
    if (siteReliefOverlays.length) map.add(siteReliefOverlays)
    if (siteGridLabels.length) map.add(siteGridLabels)
    if (siteCandidateMarkers.length) map.add(siteCandidateMarkers)

    if (!primaryCustomFitKey) {
      lastFittedCustomId = ''
    } else if (primaryCustomFitKey !== lastFittedCustomId) {
      lastFittedCustomId = primaryCustomFitKey
      map.setFitView([primarySearchCircle], false, [76, 96, 356, 408], 15.2)
      return
    }

    if (lastFittedSiteZoneId !== 'weidu_all' && siteZonePolygons.length) {
      lastFittedSiteZoneId = 'weidu_all'
      if (!getActiveGridOrigin()) map.setFitView(siteZonePolygons, false, [60, 76, 344, 96], 13.0)
    }
  }

  function applySiteContourViewMode(mode) {
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return
    const isReal = mode === 'satellite' || mode === 'terrain3d'
    if (isReal) {
      if (!savedSiteBasemapState) {
        savedSiteBasemapState = {
          basemapStyle: basemapStyle.value,
          roadNetVisible: roadNetVisible.value,
          is3DMode: is3DMode.value,
          pitch: typeof map.getPitch === 'function' ? map.getPitch() : 0,
        }
      }
      basemapStyle.value = 'satellite'
      roadNetVisible.value = true
      syncAmapDisplayLayers()
      map.setPitch(mode === 'terrain3d' ? 45 : 0, false, 380)
      return
    }
    if (!savedSiteBasemapState) return
    const saved = savedSiteBasemapState
    savedSiteBasemapState = null
    basemapStyle.value = saved.basemapStyle
    roadNetVisible.value = saved.roadNetVisible
    syncAmapDisplayLayers()
    map.setPitch(saved.pitch, false, 320)
  }

  function resetLastFittedSiteZoneId() {
    lastFittedSiteZoneId = ''
  }

  watch(
    [() => siteSelectionContext()?.contourViewMode || 'vector', isSitesTab, mapLoaded],
    ([mode, sitesTab, loaded]) => {
      if (!loaded) return
      applySiteContourViewMode(sitesTab ? mode : 'vector')
    },
  )

  watch(
    [siteSelectionContext, siteActiveMode, isSitesTab, siteGrid, mapLoaded],
    ([, , sitesTab]) => {
      if (!sitesTab) {
        clearSiteSelectionOverlays()
        lastFittedSiteZoneId = ''
        return
      }
      syncSiteSelectionOverlays()
    },
  )

  watch(
    () => [
      isSitesTab.value,
      Boolean(siteSelectionContext()?.curtainOpen),
      siteSelectionContext()?.localImpact?.anchorGridId || '',
      siteSelectionContext()?.activePlan?.key || '',
    ],
    ([inSites, curtainOn]) => {
      if (curtainCenterTimer !== null) {
        window.clearTimeout(curtainCenterTimer)
        curtainCenterTimer = null
      }
      if (inSites) {
        syncSubstationsVisibility()
        setHexGridOverlayVisibility(!curtainOn && siteShowDemandHex.value)
        syncSiteSelectionOverlays()
      }
      if (!inSites || !curtainOn) return
      syncCurtainStageSize()
      curtainProjectionTick.value += 1
      const anchor = siteSelectionContext()?.localImpact?.anchorCoords
      if (Array.isArray(anchor) && anchor.length >= 2 && getMap()) {
        flyToCoordinates({ lng: anchor[0], lat: anchor[1], zoom: 14.3 })
        curtainCenterTimer = window.setTimeout(() => {
          curtainCenterTimer = null
          syncCurtainStageSize()
          curtainProjectionTick.value += 1
        }, 420)
      }
    },
  )

  function resetSubstationsForRegionChange() {
    substationsAbortController?.abort()
    substationsAbortController = null
    substationsLoaded = false
    substationsPointsGeojson.value = null
    substationPointsWgs84 = []
    substationMarkers.length = 0
    const map = getMap()
    if (map && substationOverlayGroup) {
      map.remove(substationOverlayGroup)
      substationOverlayGroup = null
    }
  }

  function dispose() {
    if (curtainCenterTimer !== null) {
      window.clearTimeout(curtainCenterTimer)
      curtainCenterTimer = null
    }
    substationsAbortController?.abort()
    substationsAbortController = null
    clearSiteCompareFocusMarker()
    clearSiteSelectionOverlays()
    const map = getMap()
    if (map && substationOverlayGroup) {
      map.remove(substationOverlayGroup)
      substationOverlayGroup = null
    }
  }

  return {
    siteActiveMode,
    siteShowDemandHex,
    siteShowSubstations,
    siteDisplayedMode,
    substationsPointsGeojson,
    curtainProjectionTick,
    curtainStageSize,
    syncCurtainStageSize,
    projectWgs84ToContainer,
    toggleSiteDemandHex,
    syncSubstationsVisibility,
    loadWeiduSubstations,
    toggleSiteSubstations,
    focusNearestSubstation,
    getSiteLayerState,
    clearSiteSelectionOverlays,
    clearSiteCompareFocusMarker,
    focusSiteCandidate,
    focusSiteLocation,
    resetLastFittedSiteZoneId,
    resetSubstationsForRegionChange,
    dispose,
  }
}
