<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { NATIONAL_SITE_MANDATORY_RULES } from '../models/siteSelection.js'

// Atlas × Felt 风格「新增选址」极简左侧工作台（316px）：
// 1. 头部右侧「?」按钮弹出国家充电站建设硬性条件（GB/T 50966-2024 等）；
// 2. 上半区：单行指标条 + 「圈选缓冲 / 参数」操作条 + 魏都区交互式微缩导览图；
// 3. 下半区：全新编辑风「24h 负荷与配电/投资」图表（悬停查看逐小时负荷与变载、发丝线三项指标、纤细投资构成条）；
//    空间筛选与站型精细参数统一收敛至右侧抽屉 Tab 2「可建与参数」，点击负荷卡规格胶囊或顶部「参数」可一键直达。

const props = defineProps({
  boundaryGeojson: { type: Object, default: null },
  hexGridGeojson: { type: Object, default: null },
  stations: { type: Array, default: () => [] },
  bufferCandidate: { type: Object, default: null },
  hasPlacedSite: { type: Boolean, default: false },
  placedSiteCoords: { type: Array, default: null },
  bufferScanning: { type: Boolean, default: false },
  bufferError: { type: String, default: '' },
  bufferHint: { type: String, default: '' },
  bufferRadiusM: { type: Number, default: 1000 },
  maxLandPricePerM2: { type: Number, default: null },
  selectedContourRegionId: { type: String, default: '' },
  candidates: { type: Array, default: () => [] },
  selectedCandidateId: { type: String, default: '' },
  bestCandidateId: { type: String, default: '' },
  postImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  loading: { type: Boolean, default: false },
})

const emit = defineEmits([
  'scan-point',
  'clear-buffer',
  'select-contour-region',
  'place-in-region',
  'select-candidate',
  'open-params-tab',
])

const collapsed = ref(false)
const islandWidth = ref(332)
const standardsModalOpen = ref(false)
const hoveredPin = ref(null)
const hoveredHour = ref(null)
const demandCompareMode = ref('after') // 'before' | 'after'

function handleGlobalKeydown(event) {
  if (event.key === 'Escape' && standardsModalOpen.value) {
    standardsModalOpen.value = false
  }
}

let activeResizeCleanup = null

function startResizeWidth(event) {
  event.preventDefault()
  activeResizeCleanup?.()
  const startX = event.clientX
  const startW = islandWidth.value
  const onMove = (e) => {
    islandWidth.value = Math.max(296, Math.min(410, startW + (e.clientX - startX)))
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    activeResizeCleanup = null
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  activeResizeCleanup = onUp
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
})

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
  window.removeEventListener('keydown', handleGlobalKeydown)
})

const hasActiveBuffer = computed(() => Boolean(props.bufferCandidate))
const bufferFeasible = computed(() => Boolean(props.bufferCandidate && props.bufferCandidate.feasible !== false))

const buildableCandidates = computed(() => (
  (props.candidates || []).filter(c => c.sourceType !== 'custom_map_pick' && c.feasible !== false)
))

const filteredCandidateIdSet = computed(() => {
  const ids = new Set()
  for (const cand of buildableCandidates.value) {
    if (props.maxLandPricePerM2 != null) {
      const price = cand.estimatedLandPricePerM2
      if (typeof price === 'number' && price > props.maxLandPricePerM2) continue
    }
    ids.add(cand.id)
  }
  return ids
})

const rawBufferRegions = computed(() => (
  Array.isArray(props.bufferCandidate?.contourRegions)
    ? props.bufferCandidate.contourRegions
    : []
))

const inlineSummary = computed(() => {
  if (hasActiveBuffer.value) {
    return [
      {
        value: `${rawBufferRegions.value.length}`,
        label: '空白蓝区',
        tone: bufferFeasible.value ? 'is-indigo' : 'is-danger',
      },
      {
        value: `${((props.bufferCandidate?.buildableAreaKm2 || 0) * 100).toFixed(1)}万㎡`,
        label: '可建净面积',
        tone: 'is-blue',
      },
      {
        value: formatRadiusLabel(props.bufferRadiusM),
        label: props.maxLandPricePerM2 ? `≤¥${props.maxLandPricePerM2}` : '缓冲半径',
        tone: 'is-muted',
      },
    ]
  }
  const all = buildableCandidates.value
  const matchedCount = filteredCandidateIdSet.value.size
  const highDemandCount = all.filter(c => filteredCandidateIdSet.value.has(c.id) && c.isHighDemandLowSupply).length
  const highValueCount = all.filter(c => filteredCandidateIdSet.value.has(c.id) && c.isHighValueLandPrice).length
  return [
    { value: `${matchedCount}`, label: matchedCount < all.length ? `/${all.length} 可建` : '处可建', tone: 'is-blue' },
    { value: `${highDemandCount}`, label: '高需提示', tone: 'is-indigo' },
    { value: `${highValueCount}`, label: '高性价比', tone: 'is-emerald' },
  ]
})

// ==================== 交互式魏都区微缩空间导览图（SVG 实时投影） ====================
const MINI_W = 296
const MINI_H = 198
const MINI_PAD = 12
const COS_WEIDU_LAT = Math.cos((34.035 * Math.PI) / 180)

function collectRingsFromGeojson(geojson) {
  const rings = []
  const features = geojson?.type === 'FeatureCollection'
    ? (geojson.features || [])
    : (geojson?.type === 'Feature' ? [geojson] : [])
  for (const feat of features) {
    const geom = feat?.geometry
    if (!geom) continue
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates?.[0])) {
      rings.push(geom.coordinates[0])
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (Array.isArray(poly?.[0])) rings.push(poly[0])
      }
    }
  }
  return rings
}

const miniProjection = computed(() => {
  const rings = collectRingsFromGeojson(props.boundaryGeojson)
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity

  for (const ring of rings) {
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      if (pt[0] < minLng) minLng = pt[0]
      if (pt[0] > maxLng) maxLng = pt[0]
      if (pt[1] < minLat) minLat = pt[1]
      if (pt[1] > maxLat) maxLat = pt[1]
    }
  }

  if (!Number.isFinite(minLng) || maxLng <= minLng || maxLat <= minLat) {
    minLng = 113.756
    maxLng = 113.888
    minLat = 33.982
    maxLat = 34.089
  }

  const spanX = (maxLng - minLng) * COS_WEIDU_LAT
  const spanY = maxLat - minLat
  const innerW = MINI_W - MINI_PAD * 2
  const innerH = MINI_H - MINI_PAD * 2
  const scale = Math.min(innerW / Math.max(1e-6, spanX), innerH / Math.max(1e-6, spanY))
  const offsetX = MINI_PAD + (innerW - spanX * scale) / 2
  const offsetY = MINI_PAD + (innerH - spanY * scale) / 2

  function project(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return null
    const x = offsetX + (coords[0] - minLng) * COS_WEIDU_LAT * scale
    const y = offsetY + (maxLat - coords[1]) * scale
    return { x, y }
  }

  const metersPerPx = 111200 / scale
  return { rings, project, metersPerPx }
})

const boundaryPaths = computed(() => {
  const { rings, project } = miniProjection.value
  return rings
    .map(ring => {
      const step = ring.length > 260 ? Math.ceil(ring.length / 220) : 1
      const cmds = []
      for (let i = 0; i < ring.length; i += step) {
        const pt = project(ring[i])
        if (pt) cmds.push(`${cmds.length === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      }
      return cmds.length >= 3 ? `${cmds.join(' ')} Z` : ''
    })
    .filter(Boolean)
})

// 微缩地图 182 格实时建前/建后需求变化热力层（直观呈现高压需求区在建站后的补盲与降温改善）
const demandChangeByGridId = computed(() => {
  const map = new Map()
  const list = props.spatialImpact?.gridDemandChanges || []
  for (const item of list) {
    if (item?.gridId) map.set(String(item.gridId), item)
  }
  return map
})

const hasDemandDelta = computed(() => {
  const s = props.spatialImpact
  if (!s) return false
  return (s.improvedGridCount || 0) > 0 || (s.newlyCoveredGridCount || 0) > 0
})

const miniDemandHexes = computed(() => {
  const features = props.hexGridGeojson?.features || []
  if (features.length === 0) return []
  const { project } = miniProjection.value
  const deltaMap = demandChangeByGridId.value
  const showAfter = demandCompareMode.value === 'after' && hasDemandDelta.value

  const out = []
  for (const feat of features) {
    const propsItem = feat?.properties || {}
    const gid = String(propsItem.gridId || '')
    const ring = feat?.geometry?.coordinates?.[0]
    if (!gid || !Array.isArray(ring) || ring.length < 3) continue

    const pts = []
    let sumX = 0
    let sumY = 0
    for (let i = 0; i < ring.length; i += 1) {
      const p = project(ring[i])
      if (!p) continue
      pts.push(`${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      sumX += p.x
      sumY += p.y
    }
    if (pts.length < 3) continue
    const cx = sumX / pts.length
    const cy = sumY / pts.length
    const rec = deltaMap.get(gid) || null

    let fill = 'rgba(219, 234, 254, 0.28)'
    let stroke = 'rgba(148, 163, 184, 0.14)'
    let statusTag = '需求平稳'

    if (rec) {
      if (showAfter && rec.newlyCovered) {
        fill = 'rgba(16, 185, 129, 0.72)'
        stroke = 'rgba(4, 120, 87, 0.75)'
        statusTag = '盲区清零'
      } else if (showAfter && (rec.dropMin >= 0.3 || rec.pressureDrop >= 0.025)) {
        const intensity = Math.min(1, rec.dropMin / 3.2 + rec.demandNorm * 0.35)
        fill = `rgba(14, 165, 233, ${(0.34 + intensity * 0.44).toFixed(2)})`
        stroke = 'rgba(2, 132, 199, 0.5)'
        statusTag = `省 ${rec.dropMin.toFixed(1)} 分`
      } else {
        const pressure = showAfter ? rec.afterPressure : rec.beforePressure
        const isBlind = showAfter ? !rec.coveredAfter : !rec.baselineCovered
        if (isBlind) {
          fill = 'rgba(239, 68, 68, 0.42)'
          stroke = 'rgba(220, 38, 38, 0.36)'
          statusTag = '10分钟盲区'
        } else if (pressure >= 0.42) {
          fill = `rgba(249, 115, 22, ${(0.28 + Math.min(0.42, pressure * 0.48)).toFixed(2)})`
          stroke = 'rgba(234, 88, 12, 0.24)'
          statusTag = '高需求压力'
        } else if (pressure >= 0.2) {
          fill = `rgba(245, 158, 11, ${(0.14 + pressure * 0.32).toFixed(2)})`
          statusTag = '中需求压力'
        }
      }
    }

    const subtitle = rec
      ? (rec.newlyCovered && showAfter
        ? `原 >10 分盲区 → 建后 ${rec.afterMinutes ?? '≤10'} 分`
        : (rec.dropMin > 0.05 && showAfter
          ? `到站 ${rec.beforeMinutes ?? '—'} → ${rec.afterMinutes ?? '—'} 分（省 ${rec.dropMin} 分）`
          : `现状到站 ${rec.beforeMinutes != null ? `${rec.beforeMinutes} 分` : '>10 分盲区'}`))
      : '魏都区分析网格'

    out.push({
      kind: 'hex',
      id: `hex-${gid}`,
      code: gid,
      name: rec ? `潜在需求 ${rec.demand}` : gid,
      subtitle,
      landPrice: null,
      tags: [statusTag],
      path: `${pts.join(' ')} Z`,
      fill,
      stroke,
      x: cx,
      y: cy,
      isImproved: Boolean(rec && showAfter && (rec.newlyCovered || rec.dropMin >= 0.3)),
    })
  }
  return out
})

// 微缩图上的老站分流微连线（颜色与主图 3 级影响强度完全一致）
const miniReliefRays = computed(() => {
  const originCoords = props.placedSiteCoords
  const relieved = props.postImpact?.relief?.relievedStations || []
  if (!Array.isArray(originCoords) || originCoords.length < 2 || relieved.length === 0) return []
  const { project } = miniProjection.value
  const origin = project(originCoords)
  if (!origin) return []
  return relieved
    .map(rel => {
      const target = project(rel.coordinates)
      if (!target) return null
      return {
        id: rel.id,
        x1: origin.x,
        y1: origin.y,
        x2: target.x,
        y2: target.y,
        color: rel.impactColor || '#059669',
        width: rel.impactTier === 'strong' ? 1.8 : (rel.impactTier === 'medium' ? 1.25 : 0.9),
      }
    })
    .filter(Boolean)
})

const miniDemandSummaryText = computed(() => {
  const s = props.spatialImpact
  if (!s || !hasDemandDelta.value) {
    return '橙红=高需求压力 · 点击地图生成缓冲'
  }
  if (demandCompareMode.value === 'before') {
    return `建前现状：盲区 ${s.baselineBlindCount} 格 · 均程 ${s.beforeAvgMinutes ?? '—'} 分`
  }
  const blindPart = s.newlyCoveredGridCount > 0 ? ` · 补盲 ${s.newlyCoveredGridCount} 格` : ''
  return `建后改善：惠及 ${s.improvedGridCount} 格${blindPart}`
})

const contextStationDots = computed(() => {
  const { project } = miniProjection.value
  const result = []
  for (const st of props.stations || []) {
    if (!st || st.insideBoundary === false) continue
    const coords = Array.isArray(st.coordinates)
      ? st.coordinates
      : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
    const pt = project(coords)
    if (pt && pt.x >= 2 && pt.x <= MINI_W - 2 && pt.y >= 2 && pt.y <= MINI_H - 2) {
      result.push({ id: st.id, x: pt.x, y: pt.y })
    }
  }
  return result
})

const candidatePins = computed(() => {
  const { project } = miniProjection.value
  const matchedSet = filteredCandidateIdSet.value
  return buildableCandidates.value
    .map(cand => {
      const pt = project(cand.coordinates)
      if (!pt) return null
      const matched = matchedSet.has(cand.id)
      const isSelected = props.selectedCandidateId === cand.id
      const isBest = props.bestCandidateId === cand.id
      const isParking = cand.sourceType === 'amap_parking_poi' || Boolean(cand.nearbyParking)
      return {
        kind: 'candidate',
        id: cand.id,
        code: cand.code,
        name: cand.shortName || cand.name,
        subtitle: `${isParking ? '邻近公共停车' : '可建空地'}${cand.snapDistM != null ? ` · 距路 ${cand.snapDistM}m` : ''}`,
        landPrice: cand.estimatedLandPricePerM2,
        tags: [
          cand.isHighDemandLowSupply ? '高需推荐' : '',
          cand.isHighValueLandPrice ? '高性价比' : '',
        ].filter(Boolean),
        x: pt.x,
        y: pt.y,
        matched,
        isSelected,
        isBest,
        raw: cand,
      }
    })
    .filter(Boolean)
    .sort((a, b) => Number(a.matched) - Number(b.matched) || Number(a.isSelected) - Number(b.isSelected))
})

const miniBufferOverlay = computed(() => {
  if (!hasActiveBuffer.value) return null
  const { project, metersPerPx } = miniProjection.value
  const center = project(props.bufferCandidate.clickCoordinates || props.bufferCandidate.coordinates)
  if (!center) return null
  const rPx = Math.max(10, Math.min(62, props.bufferRadiusM / Math.max(1, metersPerPx)))

  const regions = rawBufferRegions.value.map(reg => {
    const outer = reg.ringsWgs84?.[0] || []
    const pathCmds = outer
      .map((c, idx) => {
        const p = project(c)
        return p ? `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}` : ''
      })
      .filter(Boolean)
    const centerPt = project(reg.centerWgs84) || center
    return {
      kind: 'region',
      id: reg.regionId,
      code: reg.regionId,
      name: reg.snappedRoadName || reg.label,
      subtitle: `${reg.gridId || '魏都区'} · ${reg.areaWanM2} 万㎡`,
      landPrice: reg.estimatedLandPricePerM2,
      tags: [
        reg.fitsStationArea ? '满足面积' : '面积偏紧',
        reg.nearbyParkingName ? '含地上停车' : '',
      ].filter(Boolean),
      path: pathCmds.length >= 3 ? `${pathCmds.join(' ')} Z` : '',
      x: centerPt.x,
      y: centerPt.y,
      isSelected: props.selectedContourRegionId === reg.regionId,
      raw: reg,
    }
  })

  return { center, rPx, regions }
})

const tooltipStyle = computed(() => {
  const pin = hoveredPin.value
  if (!pin) return undefined
  const leftPct = Math.max(14, Math.min(86, (pin.x / MINI_W) * 100))
  const placeBelow = pin.y < 76
  return {
    left: `${leftPct.toFixed(1)}%`,
    top: `${((pin.y / MINI_H) * 100).toFixed(1)}%`,
    transform: placeBelow ? 'translate(-50%, 14px)' : 'translate(-50%, calc(-100% - 12px))',
  }
})

// ==================== 优化版「24h 负荷与配电/投资」图表（置于微缩图正下方） ====================
const LOAD_W = 288
const LOAD_H = 78
const L_PAD_L = 4
const L_PAD_R = 4
const L_PAD_T = 10
const L_PAD_B = 16
const L_PLOT_W = LOAD_W - L_PAD_L - L_PAD_R
const L_PLOT_H = LOAD_H - L_PAD_T - L_PAD_B

const loadEcon = computed(() => props.postImpact?.loadEcon || null)
const stationSpec = computed(() => props.postImpact?.stationConfig || null)

const loadCurveGeometry = computed(() => {
  const curve = loadEcon.value?.hourlyCurve || []
  if (curve.length === 0) return { linePath: '', areaPath: '', peakDot: null, bars: [], baseY: L_PAD_T + L_PLOT_H }
  const maxKw = Math.max(10, ...curve.map(h => h.powerKw || 0)) * 1.12
  const baseY = L_PAD_T + L_PLOT_H

  const pts = curve.map((h, idx) => {
    const x = L_PAD_L + (idx / Math.max(1, curve.length - 1)) * L_PLOT_W
    const y = L_PAD_T + (1 - Math.min(1, (h.powerKw || 0) / maxKw)) * L_PLOT_H
    return {
      ...h,
      x,
      y,
      barH: Math.max(2, baseY - y),
      hourLabel: `${String(h.hour).padStart(2, '0')}:00`,
    }
  })

  let linePath = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = Math.max(L_PAD_T, Math.min(baseY, p1.y + (p2.y - p0.y) / 6))
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = Math.max(L_PAD_T, Math.min(baseY, p2.y - (p3.y - p1.y) / 6))
    linePath += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }

  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${baseY.toFixed(1)} Z`
  let peakDot = pts[0]
  for (const pt of pts) {
    if (pt.powerKw > peakDot.powerKw) peakDot = pt
  }
  return { linePath, areaPath, peakDot, bars: pts, baseY }
})

const activeHourPoint = computed(() => {
  const bars = loadCurveGeometry.value.bars
  if (bars.length === 0) return null
  if (hoveredHour.value != null) {
    return bars.find(b => b.hour === hoveredHour.value) || loadCurveGeometry.value.peakDot
  }
  return loadCurveGeometry.value.peakDot
})

const activeTransformerLoadPct = computed(() => {
  const pt = activeHourPoint.value
  const kva = loadEcon.value?.transformerKva || 800
  if (!pt) return loadEcon.value?.peakTransformerLoadPct || 0
  return Math.min(130, Math.round((pt.powerKw / Math.max(1, kva * 0.9)) * 1000) / 10)
})

function handleMiniPinClick(pin) {
  if (!pin) return
  if (pin.kind === 'region') {
    emit('place-in-region', { region: pin.raw })
    return
  }
  emit('select-candidate', pin.raw)
}

function formatRadiusLabel(r) {
  return r >= 1000 ? `${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)}km` : `${r}m`
}

function scanFirstRecommendedSpace() {
  const target = buildableCandidates.value.find(c => filteredCandidateIdSet.value.has(c.id))
    || buildableCandidates.value[0]
  if (target && Array.isArray(target.coordinates) && target.coordinates.length >= 2) {
    emit('scan-point', { lng: target.coordinates[0], lat: target.coordinates[1] })
  }
}
</script>

<template>
  <aside
    class="left-island"
    :class="{ 'is-collapsed': collapsed }"
    :style="collapsed ? undefined : { width: `${islandWidth}px` }"
    aria-label="新增选址遥感空白导览与负荷测算工作台"
  >
    <button
      v-if="collapsed"
      type="button"
      class="expand-fab"
      title="展开新增选址面板"
      @click="collapsed = false"
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M6 3.5L10.5 8 6 12.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span>选址</span>
    </button>

    <template v-else>
      <header class="island-head">
        <div class="island-title-wrap">
          <span class="island-dot" aria-hidden="true"></span>
          <h2 class="island-title">新增选址</h2>
          <span class="island-sub-badge">遥感空白筛选</span>
        </div>
        <div class="head-actions">
          <button
            type="button"
            class="icon-help-btn"
            :class="{ 'is-active': standardsModalOpen }"
            title="国家充电站建设硬性条件（GB/T 50966-2024）"
            aria-label="查看国家充电站建设硬性条件"
            @click="standardsModalOpen = true"
          >
            ?
          </button>
          <button
            type="button"
            class="icon-collapse-btn"
            title="收起面板以全屏看图"
            aria-label="收起新增选址面板"
            @click="collapsed = true"
          >
            <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M10 3.5L5.5 8 10 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </header>

      <div class="island-body">
        <!-- 单行极简指标条 -->
        <div class="editorial-stat-strip" aria-label="可建空间概览">
          <div v-for="(item, idx) in inlineSummary" :key="idx" class="es-item">
            <strong class="es-val" :class="item.tone">{{ item.value }}</strong>
            <span class="es-lab">{{ item.label }}</span>
          </div>
        </div>

        <!-- 紧凑操作条：一键打开右抽屉参数页 + 圈选/清除缓冲 -->
        <div class="mini-toolbar">
          <button
            type="button"
            class="tool-pill-btn"
            title="在右侧抽屉设置充电站规格与空间筛选条件"
            @click="emit('open-params-tab')"
          >
            <svg class="tool-ico" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.5 4h9M2.5 7h9M2.5 10h9" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              <circle cx="5" cy="4" r="1.3" fill="#ffffff" stroke="currentColor" stroke-width="1.2" />
              <circle cx="9.2" cy="7" r="1.3" fill="#ffffff" stroke="currentColor" stroke-width="1.2" />
              <circle cx="6" cy="10" r="1.3" fill="#ffffff" stroke="currentColor" stroke-width="1.2" />
            </svg>
            <span>建站参数</span>
          </button>

          <div class="toolbar-right-group">
            <button
              v-if="hasActiveBuffer"
              type="button"
              class="tool-pill-btn is-danger"
              @click="emit('clear-buffer')"
            >
              清除缓冲
            </button>
            <button
              v-else
              type="button"
              class="tool-pill-btn is-primary"
              :disabled="props.bufferScanning"
              title="点击主地图任意处亦可圈选遥感空白缓冲区"
              @click="scanFirstRecommendedSpace"
            >
              <span class="buffer-ring-dot" aria-hidden="true"></span>
              <span>{{ props.bufferScanning ? '扫描中…' : '圈选缓冲' }}</span>
            </button>
          </div>
        </div>

        <p v-if="props.bufferError" class="inline-error">{{ props.bufferError }}</p>
        <p v-else-if="props.bufferHint" class="inline-hint">{{ props.bufferHint }}</p>

        <!-- 缩小版魏都区交互式需求变化与可建空间导览地图 -->
        <div class="minimap-stage" aria-label="魏都区需求变化与可建空间微缩地图">
          <!-- 建前 / 建后需求变化一键对比胶囊（仅在有选点或方案增益时显示，零额外面板高度） -->
          <div
            v-if="hasDemandDelta"
            class="mini-compare-pill"
            role="tablist"
            aria-label="微缩图建前建后需求对比"
          >
            <button
              type="button"
              role="tab"
              class="mc-btn"
              :class="{ 'is-active': demandCompareMode === 'before' }"
              :aria-selected="demandCompareMode === 'before'"
              @click="demandCompareMode = 'before'"
            >
              建前
            </button>
            <button
              type="button"
              role="tab"
              class="mc-btn"
              :class="{ 'is-active': demandCompareMode === 'after' }"
              :aria-selected="demandCompareMode === 'after'"
              @click="demandCompareMode = 'after'"
            >
              建后
            </button>
          </div>

          <svg
            class="minimap-svg"
            :viewBox="`0 0 ${MINI_W} ${MINI_H}`"
            role="img"
            aria-label="魏都区微缩地图，叠加 182 格建前后需求变化热力与可建候选地"
          >
            <defs>
              <linearGradient id="weidu-mini-fill" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#f1f5f9" stop-opacity="0.72" />
                <stop offset="100%" stop-color="#e2e8f0" stop-opacity="0.45" />
              </linearGradient>
              <radialGradient id="weidu-pin-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#2563eb" stop-opacity="0.34" />
                <stop offset="100%" stop-color="#2563eb" stop-opacity="0" />
              </radialGradient>
            </defs>

            <g stroke="rgba(15, 23, 42, 0.04)" stroke-width="0.7">
              <line x1="0" y1="50" :x2="MINI_W" y2="50" />
              <line x1="0" y1="100" :x2="MINI_W" y2="100" />
              <line x1="0" y1="150" :x2="MINI_W" y2="150" />
              <line x1="74" y1="0" x2="74" :y2="MINI_H" />
              <line x1="148" y1="0" x2="148" :y2="MINI_H" />
              <line x1="222" y1="0" x2="222" :y2="MINI_H" />
            </g>

            <!-- 1. 魏都区底盘轮廓 -->
            <g class="mini-boundary-layer">
              <path
                v-for="(d, idx) in boundaryPaths"
                :key="`bd-${idx}`"
                :d="d"
                fill="url(#weidu-mini-fill)"
                stroke="rgba(51, 65, 85, 0.34)"
                stroke-width="1.2"
                stroke-linejoin="round"
              />
            </g>

            <!-- 2. 182 格建前/建后需求压力与改善热力层 -->
            <g v-if="miniDemandHexes.length" class="mini-demand-layer">
              <path
                v-for="hx in miniDemandHexes"
                :key="hx.id"
                :d="hx.path"
                :fill="hx.fill"
                :stroke="hx.stroke"
                :stroke-width="hx.isImproved ? 0.7 : 0.35"
                class="mini-hex-cell"
                @mouseenter="hoveredPin = hx"
                @mouseleave="hoveredPin = null"
              />
            </g>

            <!-- 3. 既有站点极淡方位参考点 -->
            <g class="mini-stations-layer">
              <circle
                v-for="st in contextStationDots"
                :key="`ms-${st.id}`"
                :cx="st.x"
                :cy="st.y"
                r="1.15"
                fill="rgba(71, 85, 105, 0.3)"
              />
            </g>

            <!-- 4. 当前探索缓冲区（橙圈 + 蓝区）与分流影响微连线 -->
            <g v-if="miniBufferOverlay" class="mini-buffer-layer">
              <circle
                :cx="miniBufferOverlay.center.x"
                :cy="miniBufferOverlay.center.y"
                :r="miniBufferOverlay.rPx"
                fill="rgba(251, 146, 60, 0.14)"
                stroke="#ea580c"
                stroke-width="1.25"
              />
              <path
                v-for="reg in miniBufferOverlay.regions"
                :key="`mr-${reg.id}`"
                :d="reg.path"
                :fill="reg.isSelected ? '#4f46e5' : 'rgba(99, 102, 241, 0.56)'"
                stroke="#3730a3"
                stroke-width="0.85"
                class="mini-region-shape"
                @mouseenter="hoveredPin = reg"
                @mouseleave="hoveredPin = null"
                @click="handleMiniPinClick(reg)"
              />
            </g>

            <g v-if="miniReliefRays.length" class="mini-relief-layer">
              <line
                v-for="ray in miniReliefRays"
                :key="`ray-${ray.id}`"
                :x1="ray.x1"
                :y1="ray.y1"
                :x2="ray.x2"
                :y2="ray.y2"
                :stroke="ray.color"
                :stroke-width="ray.width"
                stroke-dasharray="2.5 2"
                stroke-linecap="round"
              />
              <circle
                v-if="miniReliefRays[0]"
                :cx="miniReliefRays[0].x1"
                :cy="miniReliefRays[0].y1"
                r="4"
                fill="#059669"
                stroke="#ffffff"
                stroke-width="1.4"
              />
            </g>

            <!-- 5. 可建候选标点 -->
            <g class="mini-candidates-layer">
              <g
                v-for="pin in candidatePins"
                :key="`pin-${pin.id}`"
                class="mini-pin-group"
                :class="{
                  'is-dimmed': !pin.matched,
                  'is-selected': pin.isSelected,
                  'is-hovered': hoveredPin?.id === pin.id,
                }"
                role="button"
                tabindex="0"
                :aria-label="`${pin.code} ${pin.name}，点击跳转主地图`"
                @mouseenter="hoveredPin = pin"
                @mouseleave="hoveredPin = null"
                @click="handleMiniPinClick(pin)"
                @keydown.enter.prevent="handleMiniPinClick(pin)"
              >
                <circle
                  v-if="pin.matched && (pin.isSelected || pin.isBest || hoveredPin?.id === pin.id)"
                  :cx="pin.x"
                  :cy="pin.y"
                  :r="pin.isSelected ? 10.5 : 8.8"
                  fill="url(#weidu-pin-glow)"
                />
                <circle
                  :cx="pin.x"
                  :cy="pin.y"
                  :r="pin.matched ? (pin.isSelected || hoveredPin?.id === pin.id ? 5.6 : 4.2) : 2.5"
                  :fill="!pin.matched ? '#cbd5e1' : (pin.isSelected ? '#4f46e5' : (pin.isBest ? '#2563eb' : '#0284c7'))"
                  stroke="#ffffff"
                  :stroke-width="pin.matched ? 1.4 : 0.7"
                />
                <text
                  v-if="pin.matched && (pin.isSelected || pin.isBest || hoveredPin?.id === pin.id)"
                  :x="pin.x"
                  :y="pin.y + 2.3"
                  text-anchor="middle"
                  class="mini-pin-code"
                >
                  {{ pin.code }}
                </text>
              </g>
            </g>

            <text :x="MINI_W - 10" y="15" text-anchor="end" class="mini-compass">N ↑</text>
            <text x="10" :y="MINI_H - 7" text-anchor="start" class="mini-watermark">{{ miniDemandSummaryText }}</text>
          </svg>

          <div
            v-if="hoveredPin"
            class="minimap-tooltip"
            :style="tooltipStyle"
            role="tooltip"
          >
            <div class="mt-head">
              <span class="mt-code" :class="hoveredPin.kind === 'region' ? 'is-indigo' : (hoveredPin.kind === 'hex' ? 'is-teal' : 'is-blue')">
                {{ hoveredPin.code }}
              </span>
              <strong class="mt-name">{{ hoveredPin.name }}</strong>
            </div>
            <p class="mt-sub">{{ hoveredPin.subtitle }}</p>
            <div class="mt-foot">
              <span v-if="hoveredPin.landPrice != null" class="mt-price">
                ¥{{ hoveredPin.landPrice.toLocaleString() }}/㎡
              </span>
              <span v-for="t in hoveredPin.tags" :key="t" class="mt-tag">{{ t }}</span>
            </div>
          </div>

          <div v-if="props.loading" class="minimap-loading">加载微缩图…</div>
        </div>

        <div class="minimap-legend" aria-hidden="true">
          <span><i class="ml-dot is-hot"></i>高压需求</span>
          <span><i class="ml-dot is-cool"></i>需求改善</span>
          <span><i class="ml-dot is-blind-clear"></i>盲区清零</span>
          <span><i class="ml-dot is-best"></i>候选点</span>
        </div>

        <!-- 缓冲区已生成但尚未在蓝色空地落点时，显示轻引导；落点或选中候选后展示优化版 24h 负荷与配电图 -->
        <section
          v-if="hasActiveBuffer && !props.hasPlacedSite"
          class="await-place-card"
          aria-label="等待在蓝色可建空地选择落点"
        >
          <div class="ap-head">
            <span class="ap-dot" aria-hidden="true"></span>
            <strong>请在蓝色可建空地内点击选点</strong>
          </div>
          <p class="ap-sub">
            已在地图生成 {{ rawBufferRegions.length }} 处扣除建筑、水体与居住区后的可建空地；点击任意蓝色区域即可自由放置新站并查看 24h 负荷与周边载体。
          </p>
        </section>

        <section
          v-else-if="loadEcon && stationSpec"
          class="load-econ-panel"
          aria-label="新站 24 小时预测负荷与配电投资"
        >
          <div class="le-head">
            <h3 class="le-title">24h 负荷与配电</h3>
            <button
              type="button"
              class="le-spec-pill"
              title="点击调整站型、枪数与单枪功率"
              @click="emit('open-params-tab')"
            >
              {{ stationSpec.gunCount }}枪 × {{ stationSpec.gunPowerKw }}kW
            </button>
          </div>

          <div class="le-readout">
            <span class="le-val-main">
              <strong>{{ activeHourPoint?.powerKw ?? loadEcon.peakPowerKw }}</strong>
              <small>kW</small>
              <em class="le-at">
                {{ hoveredHour != null ? `@ ${activeHourPoint?.hourLabel}` : `峰值 @ ${loadEcon.peakHourLabel}` }}
              </em>
            </span>
            <span class="le-load-pct" :class="{ 'is-warn': activeTransformerLoadPct >= 85 }">
              变载 {{ activeTransformerLoadPct }}%
            </span>
          </div>

          <svg
            class="le-spark-svg"
            :viewBox="`0 0 ${LOAD_W} ${LOAD_H}`"
            role="img"
            aria-label="新站 24 小时预测用电负荷曲线"
            @mouseleave="hoveredHour = null"
          >
            <defs>
              <linearGradient id="left-load-area" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.24" />
                <stop offset="100%" style="stop-color: var(--accent, #2563eb)" stop-opacity="0.01" />
              </linearGradient>
            </defs>

            <rect
              v-for="bar in loadCurveGeometry.bars"
              :key="`lb-${bar.hour}`"
              :x="bar.x - 3.6"
              :y="bar.y"
              width="7.2"
              :height="bar.barH"
              rx="2"
              fill="var(--accent, #2563eb)"
              :fill-opacity="activeHourPoint?.hour === bar.hour ? 0.34 : 0.12"
            />
            <path v-if="loadCurveGeometry.areaPath" :d="loadCurveGeometry.areaPath" fill="url(#left-load-area)" />
            <path
              v-if="loadCurveGeometry.linePath"
              :d="loadCurveGeometry.linePath"
              fill="none"
              stroke="var(--accent, #2563eb)"
              stroke-width="1.85"
              stroke-linecap="round"
            />

            <line
              v-if="activeHourPoint"
              :x1="activeHourPoint.x"
              :y1="L_PAD_T"
              :x2="activeHourPoint.x"
              :y2="loadCurveGeometry.baseY"
              stroke="var(--accent, #2563eb)"
              stroke-opacity="0.4"
              stroke-width="1"
              stroke-dasharray="2 2"
            />
            <circle
              v-if="activeHourPoint"
              :cx="activeHourPoint.x"
              :cy="activeHourPoint.y"
              r="3.4"
              fill="var(--accent, #2563eb)"
              stroke="#ffffff"
              stroke-width="1.5"
            />

            <!-- 逐小时透明悬停热区 -->
            <rect
              v-for="bar in loadCurveGeometry.bars"
              :key="`hit-${bar.hour}`"
              :x="bar.x - 6"
              :y="0"
              width="12"
              :height="LOAD_H - 12"
              fill="transparent"
              class="le-hit"
              @mouseenter="hoveredHour = bar.hour"
            />

            <text x="4" :y="LOAD_H - 3" text-anchor="start" class="le-axis">00:00</text>
            <text :x="LOAD_W * 0.26" :y="LOAD_H - 3" text-anchor="middle" class="le-axis">06:00</text>
            <text :x="LOAD_W * 0.5" :y="LOAD_H - 3" text-anchor="middle" class="le-axis">12:00</text>
            <text :x="LOAD_W * 0.75" :y="LOAD_H - 3" text-anchor="middle" class="le-axis">18:00</text>
            <text :x="LOAD_W - 4" :y="LOAD_H - 3" text-anchor="end" class="le-axis">23:00</text>
          </svg>

          <!-- 极简三列发丝线指标条（去旧三块嵌套盒） -->
          <div class="le-tri-strip">
            <div class="le-tri-cell">
              <span>配变容量</span>
              <strong>{{ loadEcon.transformerKva }} kVA</strong>
            </div>
            <div class="le-tri-cell">
              <span>日充电量</span>
              <strong>{{ loadEcon.dailyEnergyKwh.toLocaleString() }} kWh</strong>
            </div>
            <div class="le-tri-cell">
              <span>枪位利用</span>
              <strong>{{ loadEcon.avgUtilizationPct }}%</strong>
            </div>
          </div>

          <!-- 静态投资与回本纤细条 -->
          <div class="le-invest">
            <div class="le-invest-head">
              <span>静态投资 <strong>{{ loadEcon.totalInvestWan }} 万</strong></span>
              <span class="le-payback">
                回本 {{ loadEcon.paybackYears != null ? `${loadEcon.paybackYears} 年` : '—' }}
              </span>
            </div>
            <div class="le-invest-bar" aria-hidden="true">
              <span class="le-seg is-equip" :style="{ width: `${loadEcon.equipmentSharePct}%` }"></span>
              <span class="le-seg is-land" :style="{ width: `${loadEcon.landSharePct}%` }"></span>
            </div>
            <div class="le-invest-legend">
              <span><i class="le-dot is-equip"></i>设备 {{ loadEcon.equipmentCostWan }}万</span>
              <span><i class="le-dot is-land"></i>情景用地 {{ loadEcon.landCostWan }}万</span>
            </div>
          </div>
        </section>
      </div>

      <div
        class="resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖动调整左侧面板宽度"
        @pointerdown="startResizeWidth"
      ></div>
    </template>

    <!-- 国家充电站建设硬性条件规范弹窗（点击头部右侧 ? 按钮弹出） -->
    <Teleport to="body">
      <div
        v-if="standardsModalOpen"
        class="std-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="国家充电站建设硬性条件"
        @click.self="standardsModalOpen = false"
      >
        <div class="std-modal-card">
          <header class="std-modal-head">
            <div>
              <h3 class="std-modal-title">国家充电站建设硬性条件</h3>
              <p class="std-modal-sub">依据 GB/T 50966-2024、GB 50016、GB 50052 与 CJJ 37 核心底线要求</p>
            </div>
            <button
              type="button"
              class="std-close-btn"
              aria-label="关闭规范说明"
              @click="standardsModalOpen = false"
            >
              ×
            </button>
          </header>

          <div class="std-modal-body">
            <article
              v-for="rule in NATIONAL_SITE_MANDATORY_RULES"
              :key="rule.code"
              class="std-rule-card"
            >
              <div class="std-rule-head">
                <span class="std-rule-code">{{ rule.code }}</span>
                <strong class="std-rule-title">{{ rule.title }}</strong>
                <span class="std-rule-tag" :class="`is-${rule.tone}`">{{ rule.tag }}</span>
              </div>
              <ul class="std-rule-list">
                <li v-for="(pt, pIdx) in rule.points" :key="pIdx">{{ pt }}</li>
              </ul>
            </article>
          </div>

          <footer class="std-modal-foot">
            <span class="std-foot-note">提示：遥感建筑、水体、加油站与居住区内部（中大型站）为系统默认硬剔除；可在右侧抽屉「可建与参数」调整站型规模与空间筛选条件。</span>
            <button type="button" class="std-ok-btn" @click="standardsModalOpen = false">
              我知道了
            </button>
          </footer>
        </div>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.left-island {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 14px;
  height: auto;
  max-height: calc(100% - 128px);
  width: 332px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.left-island.is-collapsed { width: auto; border-radius: 999px; }

.expand-fab {
  height: 36px;
  padding: 0 12px;
  border: none;
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  cursor: pointer;
}

.expand-fab svg { width: 14px; height: 14px; color: #2563eb; }

.island-head {
  padding: 12px 16px 10px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.island-title-wrap { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }

.island-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
  flex-shrink: 0;
}

.island-title { margin: 0; font-size: 13.5px; font-weight: 700; color: #0f172a; }

.island-sub-badge {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-size: 9.8px;
  font-weight: 600;
  white-space: nowrap;
}

.head-actions { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }

.icon-help-btn,
.icon-collapse-btn {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.72);
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.icon-help-btn {
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  color: #2563eb;
  border-color: rgba(37, 99, 235, 0.24);
  background: rgba(239, 246, 255, 0.85);
}

.icon-help-btn:hover,
.icon-help-btn.is-active { background: #2563eb; border-color: #2563eb; color: #ffffff; }
.icon-collapse-btn:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }
.icon-collapse-btn svg { width: 13px; height: 13px; }

.island-body {
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow-y: auto;
  overscroll-behavior: contain;
  min-height: 0;
}

.editorial-stat-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 8px 10px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.065);
  background: rgba(255, 255, 255, 0.64);
}

.es-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  position: relative;
}

.es-item + .es-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 22%;
  bottom: 22%;
  width: 1px;
  background: rgba(15, 23, 42, 0.08);
}

.es-val { font-size: 13.5px; font-weight: 700; line-height: 1.15; font-variant-numeric: tabular-nums; color: #0f172a; }
.es-val.is-blue { color: #2563eb; }
.es-val.is-indigo { color: #4f46e5; }
.es-val.is-emerald { color: #047857; }
.es-val.is-danger { color: #dc2626; }
.es-val.is-muted { color: #334155; }
.es-lab { font-size: 9.6px; color: #64748b; white-space: nowrap; }

.mini-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.toolbar-right-group { display: inline-flex; align-items: center; gap: 6px; }

.tool-pill-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.78);
  color: #334155;
  font-size: 11.2px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}

.tool-pill-btn:hover { background: #ffffff; border-color: rgba(37, 99, 235, 0.3); color: #1d4ed8; }
.tool-pill-btn.is-primary { background: #2563eb; border-color: #2563eb; color: #ffffff; }
.tool-pill-btn.is-primary:hover { background: #1d4ed8; color: #ffffff; }
.tool-pill-btn.is-primary:disabled { opacity: 0.6; cursor: not-allowed; }
.tool-pill-btn.is-danger { background: rgba(254, 242, 242, 0.9); border-color: rgba(220, 38, 38, 0.24); color: #dc2626; }
.tool-pill-btn.is-danger:hover { background: rgba(254, 226, 226, 0.96); }

.tool-ico { width: 12px; height: 12px; flex-shrink: 0; }
.buffer-ring-dot { width: 7px; height: 7px; border-radius: 50%; border: 1.6px solid #ffffff; flex-shrink: 0; }

.inline-error {
  margin: 0;
  padding: 7px 10px;
  border-radius: 9px;
  background: rgba(254, 242, 242, 0.92);
  border: 1px solid rgba(220, 38, 38, 0.22);
  color: #b91c1c;
  font-size: 10.6px;
  line-height: 1.45;
}

.inline-hint {
  margin: 0;
  padding: 7px 10px;
  border-radius: 9px;
  background: rgba(239, 246, 255, 0.88);
  border: 1px solid rgba(37, 99, 235, 0.2);
  color: #1d4ed8;
  font-size: 10.6px;
  line-height: 1.45;
}

.minimap-stage {
  position: relative;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: linear-gradient(180deg, rgba(248, 250, 252, 0.88) 0%, rgba(241, 245, 249, 0.72) 100%);
  overflow: hidden;
  flex-shrink: 0;
}

.minimap-svg { display: block; width: 100%; height: auto; aspect-ratio: 296 / 198; user-select: none; }
.mini-region-shape { cursor: pointer; transition: fill 140ms ease; }
.mini-pin-group { cursor: pointer; outline: none; }
.mini-pin-group.is-dimmed { opacity: 0.42; }
.mini-pin-code { font-size: 6.6px; font-weight: 700; fill: #ffffff; pointer-events: none; }
.mini-compass { font-size: 8.4px; font-weight: 700; fill: #94a3b8; letter-spacing: 0.04em; }
.mini-watermark { font-size: 8px; font-weight: 500; fill: #94a3b8; }

.minimap-tooltip {
  position: absolute;
  z-index: 40;
  width: max-content;
  max-width: 214px;
  padding: 7px 9px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(14px);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.14);
  pointer-events: none;
}

.mt-head { display: flex; align-items: center; gap: 5px; }
.mt-code {
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 5px;
  font-size: 10px;
  font-weight: 700;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.mt-code.is-blue { background: #2563eb; }
.mt-code.is-indigo { background: #4f46e5; }
.mt-code.is-teal { background: #0284c7; }
.mt-name { font-size: 11px; font-weight: 700; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mt-sub { margin: 3px 0 0; font-size: 10px; color: #64748b; }
.mt-foot { margin-top: 4px; display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.mt-price { font-size: 10.5px; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }
.mt-tag { padding: 1px 5px; border-radius: 4px; background: rgba(37, 99, 235, 0.09); color: #1d4ed8; font-size: 9.4px; font-weight: 600; }

.mini-compare-pill {
  position: absolute;
  top: 7px;
  left: 7px;
  z-index: 12;
  padding: 2px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(15, 23, 42, 0.09);
  display: inline-flex;
  gap: 2px;
}

.mc-btn {
  height: 18px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #64748b;
  font-size: 9.6px;
  font-weight: 600;
  cursor: pointer;
}

.mc-btn.is-active {
  background: #2563eb;
  color: #ffffff;
}

.mini-hex-cell {
  transition: fill 180ms ease;
  cursor: pointer;
}

.minimap-loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.68);
  font-size: 11.5px;
  color: #475569;
  font-weight: 600;
}

.minimap-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px;
  font-size: 9.8px;
  color: #64748b;
  flex-shrink: 0;
}

.minimap-legend span { display: inline-flex; align-items: center; gap: 4px; }
.ml-dot { width: 6.5px; height: 6.5px; border-radius: 50%; display: inline-block; }
.ml-dot.is-hot { background: #f97316; }
.ml-dot.is-cool { background: #0ea5e9; }
.ml-dot.is-blind-clear { background: #10b981; }
.ml-dot.is-best { background: #2563eb; }

.await-place-card {
  margin-top: 2px;
  padding: 12px 13px;
  border-radius: 12px;
  border: 1px dashed rgba(37, 99, 235, 0.34);
  background: rgba(239, 246, 255, 0.56);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ap-head {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.6px;
  color: #1e3a8a;
}

.ap-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18);
  flex-shrink: 0;
}

.ap-sub {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: #475569;
}

/* 优化版「24h 负荷与配电/投资」图表区（宽裕留白与发丝线，绝不拥挤） */
.load-econ-panel {
  margin-top: 4px;
  padding-top: 13px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.le-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.le-title { margin: 0; font-size: 11.6px; font-weight: 700; color: #0f172a; }

.le-spec-pill {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(239, 246, 255, 0.85);
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.le-spec-pill:hover { background: #2563eb; border-color: #2563eb; color: #ffffff; }

.le-readout {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.le-val-main { display: inline-flex; align-items: baseline; gap: 3px; color: #0f172a; }
.le-val-main strong { font-size: 16px; font-weight: 700; color: #2563eb; line-height: 1; }
.le-val-main small { font-size: 10px; color: #64748b; font-weight: 600; }
.le-at { font-style: normal; font-size: 10px; color: #64748b; margin-left: 3px; }

.le-load-pct {
  font-size: 10.2px;
  font-weight: 600;
  color: #475569;
}
.le-load-pct.is-warn { color: #d97706; }

.le-spark-svg {
  width: 100%;
  height: auto;
  display: block;
  overflow: visible;
}

.le-hit { cursor: crosshair; }
.le-axis { font-size: 8.6px; fill: #94a3b8; font-variant-numeric: tabular-nums; }

.le-tri-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 8px 0;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
}

.le-tri-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  position: relative;
}

.le-tri-cell + .le-tri-cell::before {
  content: '';
  position: absolute;
  left: 0;
  top: 20%;
  bottom: 20%;
  width: 1px;
  background: rgba(15, 23, 42, 0.07);
}

.le-tri-cell span { font-size: 9.4px; color: #64748b; }
.le-tri-cell strong { font-size: 11.4px; font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums; }

.le-invest { display: flex; flex-direction: column; gap: 6px; padding-top: 2px; }

.le-invest-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.6px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.le-invest-head strong { color: #0f172a; font-weight: 700; }

.le-payback {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-size: 9.8px;
  font-weight: 600;
}

.le-invest-bar {
  height: 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  display: flex;
  overflow: hidden;
  gap: 2px;
}

.le-seg { height: 100%; border-radius: 999px; }
.le-seg.is-equip { background: #2563eb; }
.le-seg.is-land { background: #0ea5e9; }

.le-invest-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 9.6px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.le-invest-legend span { display: inline-flex; align-items: center; gap: 4px; }
.le-dot { width: 6px; height: 6px; border-radius: 2px; display: inline-block; }
.le-dot.is-equip { background: #2563eb; }
.le-dot.is-land { background: #0ea5e9; }

.resize-handle {
  position: absolute;
  top: 12px;
  right: -3px;
  bottom: 12px;
  width: 6px;
  cursor: ew-resize;
}
</style>

<style>
.std-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.34);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.std-modal-card {
  width: min(620px, 100%);
  max-height: min(82vh, 680px);
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(252, 253, 255, 0.96);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22);
  overflow: hidden;
}

.std-modal-head {
  padding: 16px 20px 12px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.std-modal-title { margin: 0; font-size: 16px; font-weight: 700; color: #0f172a; }
.std-modal-sub { margin: 4px 0 0; font-size: 11.8px; color: #64748b; }

.std-close-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  color: #475569;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.std-close-btn:hover { background: #f1f5f9; color: #0f172a; }

.std-modal-body {
  padding: 14px 20px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.std-rule-card {
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: #ffffff;
}

.std-rule-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }

.std-rule-code {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.06);
  color: #334155;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.std-rule-title { font-size: 13px; font-weight: 700; color: #0f172a; flex: 1; }

.std-rule-tag { padding: 1.5px 7px; border-radius: 999px; font-size: 10.2px; font-weight: 700; }
.std-rule-tag.is-danger { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }
.std-rule-tag.is-primary { background: rgba(37, 99, 235, 0.12); color: #1d4ed8; }
.std-rule-tag.is-amber { background: rgba(245, 158, 11, 0.14); color: #b45309; }
.std-rule-tag.is-emerald { background: rgba(16, 185, 129, 0.13); color: #047857; }

.std-rule-list {
  margin: 0;
  padding-left: 16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.5;
  color: #334155;
}

.std-modal-foot {
  padding: 12px 20px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(248, 250, 252, 0.9);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.std-foot-note { font-size: 11px; line-height: 1.4; color: #64748b; }

.std-ok-btn {
  height: 32px;
  padding: 0 16px;
  border-radius: 9px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
}

.std-ok-btn:hover { background: #1d4ed8; }
</style>
