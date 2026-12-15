import { computed, ref, watch } from 'vue'
import { fetchNearbyStations } from '../api/mapData.js'
import { fromMapCoordinate, toMapCoordinate } from '../config/basemaps.js'
import {
  computeCircleMetrics,
  computePolygonMetrics,
  computePolylineMetrics,
  findNearestStationFromCoord,
  formatCoordPair,
  formatMeasureDistance,
  MEASURE_TOOL_OPTIONS,
} from '../models/mapMeasure.js'

/**
 * 仿 Felt 风格空间测量引擎与 PostGIS 附近充电站检索组合式函数（Pin / Line / Polygon / Circle）。
 */
export function useMapMeasureLayers({
  getMap,
  getAMap,
  isUnmounted,
  activeMeasureTool,
  is3DMode,
  toggle3DMode,
  stationsList,
  regionId = () => '',
  emitMeasureStateChange,
  onMeasureToolChange,
}) {
  const completedMeasurements = ref([])
  const draftMeasurePoints = ref([])
  const measureCursorWgs84 = ref(null)
  let measureOverlays = []
  let measureIdSeed = 0
  let measureMoveRafId = null
  let postgisNearbyController = null

  const postgisNearbyState = ref({
    open: false,
    loading: false,
    error: '',
    radiusM: 1500,
    items: [],
  })

  const activeMeasureOption = computed(() => (
    MEASURE_TOOL_OPTIONS.find(item => item.id === activeMeasureTool()) || null
  ))

  const measureStationsList = computed(() => stationsList.value || [])

  const liveMeasureSummary = computed(() => {
    const tool = activeMeasureTool()
    const draft = draftMeasurePoints.value
    const cursor = measureCursorWgs84.value

    if (tool === 'pin') {
      const lastPin = [...completedMeasurements.value].reverse().find(m => m.tool === 'pin')
      return lastPin ? lastPin.summaryText : '点击地图任意位置标记坐标并测距最近充电站'
    }
    if (tool === 'line') {
      const preview = cursor && draft.length > 0 ? [...draft, cursor] : draft
      if (preview.length < 2) {
        return draft.length === 1 ? '移动并点击下一点继续测距，双击或按 Enter 完成' : '点击地图起点开始直线测距'
      }
      const m = computePolylineMetrics(preview)
      return `总长 ${m.formattedTotal}（${draft.length} 点 · 双击或按 Enter 完成）`
    }
    if (tool === 'polygon') {
      const preview = cursor && draft.length > 0 ? [...draft, cursor] : draft
      if (preview.length < 3) {
        return draft.length === 0 ? '依次点击地图至少 3 个顶点圈出区域' : `已点 ${draft.length} 顶，继续点击形成闭合多边形`
      }
      const m = computePolygonMetrics(preview, measureStationsList.value)
      return `面积 ${m.formattedArea} · 周长 ${m.formattedPerimeter} · 圈内 ${m.stationsInsideCount} 站`
    }
    if (tool === 'circle') {
      if (draft.length === 0) return '第 1 步：点击地图定圆心'
      if (cursor) {
        const m = computeCircleMetrics(draft[0], cursor, measureStationsList.value)
        return `半径 ${m.formattedRadius} · 面积 ${m.formattedArea} · 圈内 ${m.stationsInsideCount} 站（点击定圈）`
      }
      return '第 2 步：移动鼠标并点击确定半径'
    }
    if (completedMeasurements.value.length > 0) {
      const latest = completedMeasurements.value[completedMeasurements.value.length - 1]
      return `已保留 ${completedMeasurements.value.length} 项测量 · 最近：${latest.summaryText}`
    }
    return ''
  })

  const canFinishMeasureDraft = computed(() => (
    (activeMeasureTool() === 'line' && draftMeasurePoints.value.length >= 2)
    || (activeMeasureTool() === 'polygon' && draftMeasurePoints.value.length >= 3)
  ))

  function emitMeasureCount() {
    emitMeasureStateChange({
      count: completedMeasurements.value.length,
    })
  }

  function clearMeasureOverlaysOnly() {
    const map = getMap()
    if (map && measureOverlays.length > 0) {
      map.remove(measureOverlays)
    }
    measureOverlays = []
  }

  function resetPostgisNearbyState() {
    postgisNearbyController?.abort()
    postgisNearbyController = null
    postgisNearbyState.value = {
      open: false,
      loading: false,
      error: '',
      radiusM: 1500,
      items: [],
    }
  }

  async function queryPostgisNearbyStations(wgsCoord, radiusM = 1500) {
    if (!Array.isArray(wgsCoord) || wgsCoord.length < 2) return
    postgisNearbyController?.abort()
    const controller = new AbortController()
    postgisNearbyController = controller

    const safeRadius = Math.max(50, Math.min(20000, Math.round(Number(radiusM) || 1500)))
    postgisNearbyState.value = {
      open: true,
      loading: true,
      error: '',
      radiusM: safeRadius,
      items: [],
    }

    try {
      const res = await fetchNearbyStations({
        lng: wgsCoord[0],
        lat: wgsCoord[1],
        radiusM: safeRadius,
        limit: 5,
        region: regionId(),
        signal: controller.signal,
      })
      if (controller.signal.aborted || isUnmounted()) return
      postgisNearbyState.value = {
        open: true,
        loading: false,
        error: '',
        radiusM: res.radius_m || safeRadius,
        items: res.items || [],
      }
    } catch (error) {
      if (error?.name === 'AbortError' || isUnmounted()) return
      postgisNearbyState.value = {
        open: true,
        loading: false,
        error: error?.message || 'PostGIS 空间检索失败',
        radiusM: safeRadius,
        items: [],
      }
    }
  }

  function focusPostgisStation(item) {
    const map = getMap()
    if (!map || !item || !Number.isFinite(item.lng) || !Number.isFinite(item.lat)) return
    const gcj = toMapCoordinate([item.lng, item.lat], 'street')
    map.setZoomAndCenter(16.2, gcj, false, 360)
  }

  function escapeMeasureHtml(text) {
    return String(text || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
  }

  function createMeasurePillMarker(wgsCoord, labelText, variant = 'pill') {
    const AMapRef = getAMap()
    if (!AMapRef || !Array.isArray(wgsCoord)) return null
    const gcj = toMapCoordinate(wgsCoord, 'street')
    const html = variant === 'pin'
      ? `<div class="felt-measure-pin-wrap"><span class="felt-measure-pin-dot"></span><span class="felt-measure-pill is-pin">${escapeMeasureHtml(labelText)}</span></div>`
      : `<div class="felt-measure-pill${variant === 'draft' ? ' is-draft' : ''}">${escapeMeasureHtml(labelText)}</div>`
    return new AMapRef.Marker({
      position: gcj,
      content: html,
      anchor: variant === 'pin' ? 'bottom-center' : 'center',
      offset: variant === 'pin' ? new AMapRef.Pixel(0, -6) : new AMapRef.Pixel(0, -16),
      zIndex: 145,
      bubble: true,
    })
  }

  function createMeasureVertexDot(wgsCoord, isDraft = false) {
    const AMapRef = getAMap()
    if (!AMapRef || !Array.isArray(wgsCoord)) return null
    const gcj = toMapCoordinate(wgsCoord, 'street')
    return new AMapRef.CircleMarker({
      center: gcj,
      radius: isDraft ? 4.5 : 4,
      fillColor: '#ffffff',
      fillOpacity: 1,
      strokeColor: '#e11d48',
      strokeWeight: 2.2,
      zIndex: 140,
      bubble: true,
    })
  }

  function renderSingleMeasurement(item, isDraft = false) {
    const AMapRef = getAMap()
    if (!AMapRef || !item) return []
    const overlays = []
    const strokeColor = '#e11d48'
    const fillColor = '#fb7185'
    const pts = item.pointsWgs84 || []

    if (item.tool === 'pin' && pts.length >= 1) {
      const marker = createMeasurePillMarker(pts[0], item.summaryText, 'pin')
      if (marker) overlays.push(marker)
      return overlays
    }

    if (item.tool === 'line' && pts.length >= 1) {
      for (const p of pts) {
        const dot = createMeasureVertexDot(p, isDraft)
        if (dot) overlays.push(dot)
      }
      if (pts.length >= 2) {
        const gcjPath = pts.map(p => toMapCoordinate(p, 'street'))
        overlays.push(new AMapRef.Polyline({
          path: gcjPath,
          strokeColor,
          strokeWeight: isDraft ? 2.6 : 3,
          strokeOpacity: isDraft ? 0.86 : 0.96,
          strokeStyle: isDraft ? 'dashed' : 'solid',
          lineJoin: 'round',
          lineCap: 'round',
          zIndex: 135,
          bubble: true,
        }))
        const m = computePolylineMetrics(pts)
        if (pts.length >= 3) {
          for (let i = 1; i < pts.length; i += 1) {
            const mid = [(pts[i - 1][0] + pts[i][0]) / 2, (pts[i - 1][1] + pts[i][1]) / 2]
            const segLabel = createMeasurePillMarker(mid, formatMeasureDistance(m.segmentLengthsM[i - 1]), 'draft')
            if (segLabel) overlays.push(segLabel)
          }
        }
        const endPill = createMeasurePillMarker(pts[pts.length - 1], m.formattedTotal, isDraft ? 'draft' : 'pill')
        if (endPill) overlays.push(endPill)
      }
      return overlays
    }

    if (item.tool === 'polygon' && pts.length >= 1) {
      for (const p of pts) {
        const dot = createMeasureVertexDot(p, isDraft)
        if (dot) overlays.push(dot)
      }
      if (pts.length === 2) {
        overlays.push(new AMapRef.Polyline({
          path: pts.map(p => toMapCoordinate(p, 'street')),
          strokeColor,
          strokeWeight: 2.4,
          strokeStyle: 'dashed',
          zIndex: 135,
          bubble: true,
        }))
      } else if (pts.length >= 3) {
        const gcjPath = pts.map(p => toMapCoordinate(p, 'street'))
        overlays.push(new AMapRef.Polygon({
          path: gcjPath,
          fillColor,
          fillOpacity: isDraft ? 0.14 : 0.2,
          strokeColor,
          strokeWeight: 2.4,
          strokeStyle: isDraft ? 'dashed' : 'solid',
          zIndex: 134,
          bubble: true,
        }))
        const m = computePolygonMetrics(pts, measureStationsList.value)
        const cx = pts.reduce((acc, p) => acc + p[0], 0) / pts.length
        const cy = pts.reduce((acc, p) => acc + p[1], 0) / pts.length
        const pill = createMeasurePillMarker(
          [cx, cy],
          `${m.formattedArea} · ${m.stationsInsideCount}站`,
          isDraft ? 'draft' : 'pill',
        )
        if (pill) overlays.push(pill)
      }
      return overlays
    }

    if (item.tool === 'circle' && pts.length >= 2) {
      const center = pts[0]
      const edge = pts[1]
      const m = computeCircleMetrics(center, edge, measureStationsList.value)
      const gcjCenter = toMapCoordinate(center, 'street')
      const gcjEdge = toMapCoordinate(edge, 'street')
      overlays.push(new AMapRef.Circle({
        center: gcjCenter,
        radius: Math.max(5, m.radiusM),
        fillColor,
        fillOpacity: isDraft ? 0.13 : 0.18,
        strokeColor,
        strokeWeight: 2.4,
        strokeStyle: isDraft ? 'dashed' : 'solid',
        zIndex: 134,
        bubble: true,
      }))
      overlays.push(new AMapRef.Polyline({
        path: [gcjCenter, gcjEdge],
        strokeColor,
        strokeWeight: 1.8,
        strokeStyle: 'dashed',
        zIndex: 136,
        bubble: true,
      }))
      const cDot = createMeasureVertexDot(center, isDraft)
      if (cDot) overlays.push(cDot)
      const labelCoord = [(center[0] + edge[0]) / 2, (center[1] + edge[1]) / 2]
      const pill = createMeasurePillMarker(
        labelCoord,
        `R=${m.formattedRadius} · ${m.formattedArea} · ${m.stationsInsideCount}站`,
        isDraft ? 'draft' : 'pill',
      )
      if (pill) overlays.push(pill)
    }

    return overlays
  }

  function rebuildMeasureOverlays() {
    clearMeasureOverlaysOnly()
    const map = getMap()
    const AMapRef = getAMap()
    if (!map || !AMapRef) return
    const next = []
    for (const item of completedMeasurements.value) {
      next.push(...renderSingleMeasurement(item, false))
    }
    const tool = activeMeasureTool()
    if (tool && draftMeasurePoints.value.length > 0) {
      const previewPts = measureCursorWgs84.value
        ? [...draftMeasurePoints.value, measureCursorWgs84.value]
        : [...draftMeasurePoints.value]
      next.push(...renderSingleMeasurement({
        tool,
        pointsWgs84: previewPts,
        summaryText: '',
      }, true))
    }
    if (next.length > 0) {
      map.add(next)
      measureOverlays = next
    }
  }

  function exitMeasureMode() {
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    rebuildMeasureOverlays()
    emitMeasureStateChange({
      activeTool: '',
      count: completedMeasurements.value.length,
    })
  }

  function clearMeasurements() {
    completedMeasurements.value = []
    draftMeasurePoints.value = []
    measureCursorWgs84.value = null
    resetPostgisNearbyState()
    clearMeasureOverlaysOnly()
    emitMeasureCount()
  }

  function undoMeasurePoint() {
    if (draftMeasurePoints.value.length === 0) return
    draftMeasurePoints.value = draftMeasurePoints.value.slice(0, -1)
    rebuildMeasureOverlays()
  }

  function finishCurrentMeasure() {
    const tool = activeMeasureTool()
    const pts = draftMeasurePoints.value
    if (tool === 'line' && pts.length >= 2) {
      const m = computePolylineMetrics(pts)
      completedMeasurements.value = [
        ...completedMeasurements.value,
        {
          id: `m-${++measureIdSeed}`,
          tool: 'line',
          pointsWgs84: [...pts],
          summaryText: `直线总长 ${m.formattedTotal}`,
        },
      ]
      draftMeasurePoints.value = []
      measureCursorWgs84.value = null
      rebuildMeasureOverlays()
      emitMeasureCount()
      return
    }
    if (tool === 'polygon' && pts.length >= 3) {
      const m = computePolygonMetrics(pts, measureStationsList.value)
      completedMeasurements.value = [
        ...completedMeasurements.value,
        {
          id: `m-${++measureIdSeed}`,
          tool: 'polygon',
          pointsWgs84: [...pts],
          summaryText: `面积 ${m.formattedArea} · 周长 ${m.formattedPerimeter} · 圈内 ${m.stationsInsideCount} 站`,
        },
      ]
      draftMeasurePoints.value = []
      measureCursorWgs84.value = null
      rebuildMeasureOverlays()
      emitMeasureCount()
    }
  }

  function handleMeasureClick(wgsCoord) {
    const tool = activeMeasureTool()
    if (!tool || !Array.isArray(wgsCoord)) return

    if (tool === 'pin') {
      const nearest = findNearestStationFromCoord(wgsCoord, measureStationsList.value)
      const coordStr = formatCoordPair(wgsCoord)
      const summaryText = nearest
        ? `${coordStr} · 最近 ${nearest.formattedDistance}`
        : coordStr
      completedMeasurements.value = [
        ...completedMeasurements.value,
        {
          id: `m-${++measureIdSeed}`,
          tool: 'pin',
          pointsWgs84: [wgsCoord],
          summaryText,
        },
      ]
      rebuildMeasureOverlays()
      emitMeasureCount()
      void queryPostgisNearbyStations(wgsCoord, 1500)
      return
    }

    if (tool === 'circle') {
      if (draftMeasurePoints.value.length === 0) {
        draftMeasurePoints.value = [wgsCoord]
        measureCursorWgs84.value = wgsCoord
        rebuildMeasureOverlays()
        return
      }
      const center = draftMeasurePoints.value[0]
      const m = computeCircleMetrics(center, wgsCoord, measureStationsList.value)
      completedMeasurements.value = [
        ...completedMeasurements.value,
        {
          id: `m-${++measureIdSeed}`,
          tool: 'circle',
          pointsWgs84: [center, wgsCoord],
          summaryText: `半径 ${m.formattedRadius} · 面积 ${m.formattedArea} · 圈内 ${m.stationsInsideCount} 站`,
        },
      ]
      draftMeasurePoints.value = []
      measureCursorWgs84.value = null
      rebuildMeasureOverlays()
      emitMeasureCount()
      void queryPostgisNearbyStations(center, m.radiusM)
      return
    }

    if (tool === 'line' || tool === 'polygon') {
      draftMeasurePoints.value = [...draftMeasurePoints.value, wgsCoord]
      measureCursorWgs84.value = wgsCoord
      rebuildMeasureOverlays()
    }
  }

  function handleMeasureMouseMove(event) {
    if (!activeMeasureTool() || draftMeasurePoints.value.length === 0 || !event?.lnglat) return
    const lng = typeof event.lnglat.getLng === 'function' ? event.lnglat.getLng() : event.lnglat.lng
    const lat = typeof event.lnglat.getLat === 'function' ? event.lnglat.getLat() : event.lnglat.lat
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
    measureCursorWgs84.value = fromMapCoordinate([lng, lat], 'street')
    if (measureMoveRafId !== null) return
    measureMoveRafId = requestAnimationFrame(() => {
      measureMoveRafId = null
      if (activeMeasureTool() && draftMeasurePoints.value.length > 0) {
        rebuildMeasureOverlays()
      }
    })
  }

  function handleMeasureDblClick() {
    const tool = activeMeasureTool()
    if (!tool) return
    if (tool === 'line' || tool === 'polygon') {
      // 双击往往会在前两次 click 末尾多追加一个重复点，去重后再收口
      if (draftMeasurePoints.value.length >= 2) {
        const len = draftMeasurePoints.value.length
        const a = draftMeasurePoints.value[len - 2]
        const b = draftMeasurePoints.value[len - 1]
        if (Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6) {
          draftMeasurePoints.value = draftMeasurePoints.value.slice(0, -1)
        }
      }
      finishCurrentMeasure()
    }
  }

  function handleMeasureKeydown(event) {
    if (event.key === 'Escape') {
      if (draftMeasurePoints.value.length > 0) {
        event.preventDefault()
        draftMeasurePoints.value = []
        measureCursorWgs84.value = null
        rebuildMeasureOverlays()
        return true
      }
      if (activeMeasureTool()) {
        event.preventDefault()
        exitMeasureMode()
        return true
      }
      return false
    }
    const tag = event.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false
    if (event.key === 'Enter' && activeMeasureTool()) {
      finishCurrentMeasure()
      return true
    }
    if (event.key === 'Delete' && (completedMeasurements.value.length > 0 || draftMeasurePoints.value.length > 0)) {
      clearMeasurements()
      return true
    }
    if (event.key === 'Backspace' && draftMeasurePoints.value.length > 0) {
      undoMeasurePoint()
      return true
    }
    return false
  }

  watch(
    activeMeasureTool,
    (nextTool) => {
      draftMeasurePoints.value = []
      measureCursorWgs84.value = null
      if (measureMoveRafId !== null) {
        cancelAnimationFrame(measureMoveRafId)
        measureMoveRafId = null
      }
      if (nextTool && is3DMode.value) {
        // 测量需要精确平面交互，若当前在 3D 模式则平滑切回 2D 平面进行标绘
        toggle3DMode()
      }
      getMap()?.setStatus?.({ doubleClickZoom: !nextTool })
      onMeasureToolChange?.()
      rebuildMeasureOverlays()
    },
  )

  function dispose() {
    postgisNearbyController?.abort()
    postgisNearbyController = null
    if (measureMoveRafId !== null) {
      cancelAnimationFrame(measureMoveRafId)
      measureMoveRafId = null
    }
    clearMeasureOverlaysOnly()
  }

  return {
    completedMeasurements,
    draftMeasurePoints,
    activeMeasureOption,
    liveMeasureSummary,
    canFinishMeasureDraft,
    postgisNearbyState,
    resetPostgisNearbyState,
    focusPostgisStation,
    exitMeasureMode,
    clearMeasurements,
    clearMeasureOverlaysOnly,
    undoMeasurePoint,
    finishCurrentMeasure,
    handleMeasureClick,
    handleMeasureMouseMove,
    handleMeasureDblClick,
    handleMeasureKeydown,
    dispose,
  }
}
