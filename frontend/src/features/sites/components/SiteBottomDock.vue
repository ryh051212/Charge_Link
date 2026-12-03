<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useResizableCard } from '../../service/composables/useResizableCard.js'

// Atlas × Felt 风格「新增选址」底部双形态悬浮看板（聚焦建设所在六边形及可影响局域，不按全区稀释）：
// 1. 形态 A（默认）：48px 居中悬浮摘要胶囊（所在六边形编号 + 方案切换 + 局部减压幅度与受惠格数 + 一键展开）；
// 2. 形态 B（展开）：顶部提供「空间对比 / 数据变化」双 Tab 切换：
//    - Tab 1「空间对比」（默认）：左右双联局域放大同步 SVG 地图——
//      · 左图聚焦「建设所在六边形 + 周边影响圈」，可一键切换「需求分布（本区充电压力热力）」与「服务分布（本区现状车程与既有在服站）」；
//      · 右图同比例放大展示「建后减压影响与主减压方向」：按真实压力减轻百分比分级着色（深翠绿强减压 / 电光蓝中减压 / 天蓝轻缓解），
//        格内标注减压幅度，并从新增站绘出指向真正减压方向的箭头向量与方向减压标签；
//      · 点击左右地图任意六边形、空白位置或新增站标点，同步锁定高亮并驱动主地图平滑飞至该位置且放大比例尺至 16.2 级近景。
//    - Tab 2「数据变化」：四张聚焦当前六边形与影响圈的定量变化卡（所在格充电压力 / 局域供给扩容 / 影响圈平均车程 / 主减压方向与老站分流）。

const props = defineProps({
  planStatus: {
    type: Object,
    required: true,
  },
  plans: {
    type: Array,
    default: () => [],
  },
  activePlan: {
    type: Object,
    default: null,
  },
  localImpact: {
    type: Object,
    default: null,
  },
  postImpact: {
    type: Object,
    default: null,
  },
  boundaryGeojson: {
    type: Object,
    default: null,
  },
  hexGridGeojson: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  candidates: {
    type: Array,
    default: () => [],
  },
  maxStations: {
    type: Number,
    default: 2,
  },
  hasRightDrawer: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-plan',
  'generate-plan',
  'change-max-stations',
  'focus-location',
  'open-3d-preview',
])

const cardRef = ref(null)
const expanded = ref(false)
const activeViewTab = ref('maps') // 'maps' | 'data' | 'econ'
const leftMapLayer = ref('demand') // 'demand' | 'service'
const hoveredGridId = ref('')
const selectedGridId = ref('')

const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 760,
  baseHeight: 304,
  minHeight: 240,
  maxHeight: 430,
  invertY: true,
})

const local = computed(() => props.localImpact || null)
const localSummary = computed(() => local.value?.summary || null)
const hasAddedStations = computed(() => Boolean(local.value?.hasAddedPlan))
const loadEcon = computed(() => props.postImpact?.loadEcon || null)

const econSummary = computed(() => {
  const econ = loadEcon.value
  if (!econ) return null
  const total = econ.totalInvestWan ?? 0
  const equip = econ.equipmentCostWan ?? 0
  const land = econ.landCostWan ?? 0
  const equipShare = total > 0 ? Math.round((equip / total) * 100) : 70
  const landShare = Math.max(0, 100 - equipShare)
  const payback = econ.paybackYears
  const annualNet = payback && payback > 0 ? Math.round((total / payback) * 10) / 10 : null
  let roiLabel = '待测算'
  let roiTone = 'is-flat'
  if (typeof payback === 'number') {
    if (payback <= 4.2) {
      roiLabel = '回本较快'
      roiTone = 'is-gain'
    } else if (payback <= 6.5) {
      roiLabel = '稳健回本'
      roiTone = 'is-blue'
    } else {
      roiLabel = '长周期'
      roiTone = 'is-amber'
    }
  }
  return {
    total,
    equip,
    land,
    equipShare,
    landShare,
    dailyKwh: econ.dailyEnergyKwh ?? 0,
    utilPct: econ.avgUtilizationPct ?? 0,
    payback,
    annualNet,
    roiLabel,
    roiTone,
  }
})

// Tab 3「成本与回本」交互折线图状态与数据模型（第 0~8 年累计净现金流与累计净收益）
const hoveredEconYear = ref(null)
const econSvgWrapRef = ref(null)
const econChartSize = ref({ w: 780, h: 112 })
let econResizeObserver = null

function updateEconChartSize(el) {
  if (!el) return
  const rect = el.getBoundingClientRect()
  const nextW = Math.max(320, Math.round(rect.width))
  const nextH = Math.max(92, Math.round(rect.height))
  if (nextW !== econChartSize.value.w || nextH !== econChartSize.value.h) {
    econChartSize.value = { w: nextW, h: nextH }
  }
}

watch(econSvgWrapRef, (el) => {
  if (econResizeObserver) {
    econResizeObserver.disconnect()
    econResizeObserver = null
  }
  if (!el) return
  updateEconChartSize(el)
  if (typeof ResizeObserver !== 'undefined') {
    econResizeObserver = new ResizeObserver(() => updateEconChartSize(el))
    econResizeObserver.observe(el)
  }
})

onBeforeUnmount(() => {
  if (econResizeObserver) {
    econResizeObserver.disconnect()
    econResizeObserver = null
  }
})

const econChartModel = computed(() => {
  const s = econSummary.value
  if (!s) return null

  const years = 8
  const annualNet = typeof s.annualNet === 'number' && Number.isFinite(s.annualNet) ? s.annualNet : 0
  const total = typeof s.total === 'number' && Number.isFinite(s.total) ? s.total : 0

  const W = econChartSize.value.w
  const H = econChartSize.value.h
  const padL = 48
  const padR = 20
  const padT = 14
  const padB = 22
  const plotW = Math.max(120, W - padL - padR)
  const plotH = Math.max(48, H - padT - padB)

  const rawPoints = []
  for (let yr = 0; yr <= years; yr += 1) {
    const cumRevenue = Math.round(yr * annualNet * 10) / 10
    const cumNet = Math.round((cumRevenue - total) * 10) / 10
    const roiPct = total > 0 ? Math.round((cumNet / total) * 1000) / 10 : 0
    rawPoints.push({
      year: yr,
      label: yr === 0 ? '投运初' : `第${yr}年`,
      cumRevenue,
      cumNet,
      roiPct,
      recovered: cumNet >= 0,
    })
  }

  const allVals = [0, -total, ...rawPoints.map(p => p.cumNet), ...rawPoints.map(p => p.cumRevenue)]
  const rawMin = Math.min(...allVals)
  const rawMax = Math.max(...allVals)
  const span = Math.max(10, rawMax - rawMin)
  const yMin = rawMin - span * 0.1
  const yMax = rawMax + span * 0.12

  const xOf = (yr) => padL + (yr / years) * plotW
  const yOf = (val) => padT + ((yMax - val) / (yMax - yMin)) * plotH

  const points = rawPoints.map((p) => {
    const x = Math.round(xOf(p.year) * 10) / 10
    const yNet = Math.round(yOf(p.cumNet) * 10) / 10
    const yRev = Math.round(yOf(p.cumRevenue) * 10) / 10
    return {
      ...p,
      x,
      xPct: (x / W) * 100,
      yNet,
      yRev,
    }
  })

  const netLinePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.yNet}`).join(' ')
  const revLinePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x} ${p.yRev}`).join(' ')
  const zeroY = Math.round(yOf(0) * 10) / 10
  const netAreaPath = `${netLinePath} L${points[points.length - 1].x} ${zeroY} L${points[0].x} ${zeroY} Z`

  // 生成 4 条参考刻度线（含 0 线）
  const tickStep = (yMax - yMin) / 3
  const yTicks = [0, 1, 2, 3].map((idx) => {
    const val = Math.round(yMin + tickStep * idx)
    return {
      val,
      label: `${val}`,
      y: Math.round(yOf(val) * 10) / 10,
    }
  })

  let paybackMarker = null
  if (typeof s.payback === 'number' && s.payback > 0 && s.payback <= years) {
    paybackMarker = {
      x: Math.round(xOf(s.payback) * 10) / 10,
      y: zeroY,
      label: `回本 ${s.payback}年`,
    }
  }

  return {
    W,
    H,
    padL,
    padR,
    padT,
    padB,
    plotW,
    plotH,
    zeroY,
    points,
    netLinePath,
    revLinePath,
    netAreaPath,
    yTicks,
    paybackMarker,
    colWidth: plotW / years,
  }
})

const hoveredEconPoint = computed(() => {
  const model = econChartModel.value
  if (!model || hoveredEconYear.value === null) return null
  return model.points.find(p => p.year === hoveredEconYear.value) || null
})

// ==================== Tab 2：局域定量变化派生指标 ====================
const anchorPressureBars = computed(() => {
  const s = localSummary.value
  if (!s) return { afterPct: 0, dropPct: 0 }
  const before = Math.max(0, Math.min(100, s.anchorBeforePressure || 0))
  const after = Math.max(0, Math.min(before, s.anchorAfterPressure || 0))
  return {
    afterPct: after,
    dropPct: Math.max(0, before - after),
  }
})

const supplyRatioBars = computed(() => {
  const s = localSummary.value
  if (!s || !s.localAfterGuns) return { basePct: 0, addPct: 0 }
  const total = Math.max(1, s.localAfterGuns)
  const basePct = Math.min(100, (s.localBeforeGuns / total) * 100)
  return {
    basePct,
    addPct: Math.max(0, 100 - basePct),
  }
})

const demandBars = computed(() => {
  const s = localSummary.value
  if (!s || !s.localDemandBefore) return { afterPct: 100, reducedPct: 0 }
  const afterPct = Math.max(0, Math.min(100, (s.localDemandAfter / s.localDemandBefore) * 100))
  return {
    afterPct,
    reducedPct: Math.max(0, 100 - afterPct),
  }
})

const travelBars = computed(() => {
  const s = localSummary.value
  if (!s || s.beforeAvgMin === null) return { beforePct: 0, afterPct: 0 }
  const beforePct = Math.max(8, Math.min(100, (s.beforeAvgMin / 10) * 100))
  const afterPct = Math.max(6, Math.min(beforePct, ((s.afterAvgMin ?? s.beforeAvgMin) / 10) * 100))
  return { beforePct, afterPct }
})

// ==================== Tab 1：局域放大双联对比 SVG 地图投影 ====================
const MAP_W = 280
const MAP_H = 186
const MAP_PAD = 10
const COS_WEIDU_LAT = Math.cos((34.035 * Math.PI) / 180)

// 基于当前建设六边形影响圈（localGrids）自动计算局域放大包围盒，让目标六边形及周边 2 环清晰饱满呈现
const localProjection = computed(() => {
  const grids = local.value?.localGrids || []
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity

  for (const g of grids) {
    for (const pt of g.ring || []) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      if (pt[0] < minLng) minLng = pt[0]
      if (pt[0] > maxLng) maxLng = pt[0]
      if (pt[1] < minLat) minLat = pt[1]
      if (pt[1] > maxLat) maxLat = pt[1]
    }
  }

  if (!Number.isFinite(minLng) || maxLng <= minLng || maxLat <= minLat) {
    const anchor = local.value?.anchorCoords || [113.828, 34.035]
    minLng = anchor[0] - 0.022
    maxLng = anchor[0] + 0.022
    minLat = anchor[1] - 0.018
    maxLat = anchor[1] + 0.018
  }

  const spanX = (maxLng - minLng) * COS_WEIDU_LAT
  const spanY = maxLat - minLat
  const innerW = MAP_W - MAP_PAD * 2
  const innerH = MAP_H - MAP_PAD * 2
  const scale = Math.min(innerW / Math.max(1e-6, spanX), innerH / Math.max(1e-6, spanY))
  const offsetX = MAP_PAD + (innerW - spanX * scale) / 2
  const offsetY = MAP_PAD + (innerH - spanY * scale) / 2

  function project(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return null
    return {
      x: offsetX + (coords[0] - minLng) * COS_WEIDU_LAT * scale,
      y: offsetY + (maxLat - coords[1]) * scale,
    }
  }

  function unproject(x, y) {
    const lng = minLng + (x - offsetX) / (COS_WEIDU_LAT * scale)
    const lat = maxLat - (y - offsetY) / scale
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
    return [lng, lat]
  }

  const pxPerKm = (1000 / 111200) * scale
  return { project, unproject, pxPerKm }
})

// 左图「需求分布」：按局部充电需求压力（0..100）暖意分层，直观指出周边哪个方向压力最紧绷
function resolveLeftDemandStyle(g) {
  const score = g.beforePressureScore || 0
  if (score >= 65) {
    return { fill: 'rgba(239, 68, 68, 0.72)', stroke: 'rgba(185, 28, 28, 0.52)' }
  }
  if (score >= 45) {
    return { fill: 'rgba(249, 115, 22, 0.66)', stroke: 'rgba(194, 65, 12, 0.42)' }
  }
  if (score >= 25) {
    return { fill: 'rgba(251, 191, 36, 0.62)', stroke: 'rgba(180, 83, 9, 0.32)' }
  }
  if (score > 0) {
    return { fill: 'rgba(110, 231, 183, 0.56)', stroke: 'rgba(16, 185, 129, 0.34)' }
  }
  return { fill: 'rgba(226, 232, 240, 0.45)', stroke: 'rgba(148, 163, 184, 0.28)' }
}

// 左图「服务分布」：按现状 10 分钟车程与盲区展示本区既有服务快慢
function resolveLeftServiceStyle(g) {
  if (!g.baselineCovered || g.beforeMinutes === null) {
    return { fill: 'rgba(239, 68, 68, 0.58)', stroke: 'rgba(220, 38, 38, 0.48)' }
  }
  if (g.beforeMinutes <= 3) {
    return { fill: 'rgba(13, 148, 136, 0.64)', stroke: 'rgba(15, 118, 110, 0.38)' }
  }
  if (g.beforeMinutes <= 6) {
    return { fill: 'rgba(56, 189, 248, 0.56)', stroke: 'rgba(2, 132, 199, 0.34)' }
  }
  return { fill: 'rgba(191, 219, 254, 0.68)', stroke: 'rgba(96, 165, 250, 0.36)' }
}

// 右图「建后减压结果」：高对比度突出真正减轻充电压力的六边形梯度
function resolveRightReliefStyle(g, showDelta) {
  if (!showDelta) {
    return { fill: 'rgba(226, 232, 240, 0.48)', stroke: 'rgba(148, 163, 184, 0.28)' }
  }
  if (g.newlyCovered || g.reliefTier === 'strong') {
    return { fill: 'rgba(5, 150, 105, 0.78)', stroke: 'rgba(4, 120, 87, 0.72)' }
  }
  if (g.reliefTier === 'medium') {
    return { fill: 'rgba(2, 132, 199, 0.62)', stroke: 'rgba(3, 105, 161, 0.58)' }
  }
  if (g.reliefTier === 'mild') {
    return { fill: 'rgba(56, 189, 248, 0.42)', stroke: 'rgba(14, 165, 233, 0.42)' }
  }
  if (!g.coveredAfter) {
    return { fill: 'rgba(248, 113, 113, 0.32)', stroke: 'rgba(220, 38, 38, 0.3)' }
  }
  return { fill: 'rgba(226, 232, 240, 0.44)', stroke: 'rgba(148, 163, 184, 0.24)' }
}

const projectedLocalCells = computed(() => {
  const grids = local.value?.localGrids || []
  if (grids.length === 0) return []
  const { project } = localProjection.value
  const showDelta = hasAddedStations.value

  const out = []
  for (const g of grids) {
    const pts = []
    for (const pt of g.ring || []) {
      const p = project(pt)
      if (p) pts.push(`${pts.length === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    }
    const center = project(g.centroid)
    if (pts.length < 3 || !center) continue

    const leftStyle = leftMapLayer.value === 'demand'
      ? resolveLeftDemandStyle(g)
      : resolveLeftServiceStyle(g)
    const rightStyle = resolveRightReliefStyle(g, showDelta)

    const cellLabel = g.isAnchor
      ? g.gridId
      : (showDelta && g.reliefPct >= 8 ? `-${Math.round(g.reliefPct)}%` : '')

    out.push({
      ...g,
      path: `${pts.join(' ')} Z`,
      cx: center.x,
      cy: center.y,
      leftFill: leftStyle.fill,
      leftStroke: leftStyle.stroke,
      rightFill: rightStyle.fill,
      rightStroke: rightStyle.stroke,
      cellLabel,
      isDarkText: !(showDelta && (g.newlyCovered || g.reliefTier === 'strong' || g.reliefTier === 'medium')),
    })
  }
  return out
})

// 局域范围内的既有充电站投影点（仅显示落入当前局域视窗内的既有站，按枪数微调半径）
const projectedLocalStations = computed(() => {
  const { project } = localProjection.value
  const out = []
  for (const st of props.stations || []) {
    if (!st || st.insideBoundary === false) continue
    const coords = Array.isArray(st.coordinates)
      ? st.coordinates
      : (typeof st.lng === 'number' && typeof st.lat === 'number' ? [st.lng, st.lat] : null)
    const pt = project(coords)
    if (!pt || pt.x < 4 || pt.x > MAP_W - 4 || pt.y < 4 || pt.y > MAP_H - 4) continue
    const isUnavailable = st.statusKey === 'unavailable' || st.publicAccess === false
    const guns = Number(st.gunCount || (st.dcGuns || 0) + (st.acGuns || 0)) || 4
    out.push({
      id: st.id,
      name: st.name || '',
      x: pt.x,
      y: pt.y,
      r: Math.max(2.1, Math.min(4.2, 1.7 + Math.sqrt(guns) * 0.35)),
      isUnavailable,
    })
  }
  return out
})

// 局域新增站点标点（带 1km 柔和影响圈）
const localAddedPins = computed(() => {
  if (!hasAddedStations.value) return []
  const { project, pxPerKm } = localProjection.value
  const ringR = Math.max(22, Math.min(54, pxPerKm * 0.95))
  return (local.value?.siteSpecs || [])
    .map(spec => {
      const pt = project(spec.coordinates)
      if (!pt) return null
      return {
        id: spec.id,
        code: spec.code,
        name: spec.name,
        coordinates: spec.coordinates,
        x: pt.x,
        y: pt.y,
        ringR,
      }
    })
    .filter(Boolean)
})

// 核心视觉：从建设所在六边形新增站指向「真正减轻充电压力方向」的方向向量箭头
const reliefDirectionVectors = computed(() => {
  if (!hasAddedStations.value || !local.value?.anchorCoords) return []
  const dirs = local.value.primaryDirections || []
  if (dirs.length === 0) return []
  const { project } = localProjection.value
  const origin = project(local.value.anchorCoords)
  if (!origin) return []

  return dirs
    .map((dir, idx) => {
      const target = project(dir.targetCoords)
      if (!target) return null
      const dx = target.x - origin.x
      const dy = target.y - origin.y
      const dist = Math.hypot(dx, dy)
      if (dist < 10) return null

      // 起点从新站圆外缘略退 8px，终点落在受惠热区质心方向（保证落在画布安全区内）
      const ux = dx / dist
      const uy = dy / dist
      const startX = origin.x + ux * 9
      const startY = origin.y + uy * 9
      const clampedLen = Math.max(28, Math.min(64, dist * (0.82 + dir.strengthNorm * 0.22)))
      const endX = Math.max(18, Math.min(MAP_W - 18, origin.x + ux * clampedLen))
      const endY = Math.max(16, Math.min(MAP_H - 24, origin.y + uy * clampedLen))
      const labelX = Math.max(26, Math.min(MAP_W - 26, endX + ux * 10))
      const labelY = Math.max(14, Math.min(MAP_H - 22, endY + uy * 8))

      return {
        key: dir.key,
        label: dir.shortLabel,
        avgReliefPct: dir.avgReliefPct,
        gridCount: dir.gridCount,
        isTop: idx === 0,
        x1: startX,
        y1: startY,
        x2: endX,
        y2: endY,
        labelX,
        labelY,
        strokeWidth: idx === 0 ? 2.8 : 2.1,
        badgeText: `${dir.shortLabel} -${Math.round(dir.avgReliefPct)}%`,
      }
    })
    .filter(Boolean)
})

const localCellById = computed(() => {
  const map = new Map()
  for (const g of local.value?.localGrids || []) {
    map.set(g.gridId, g)
  }
  return map
})

const activeInspectGridId = computed(() => hoveredGridId.value || selectedGridId.value)

const inspectReadout = computed(() => {
  const gid = activeInspectGridId.value
  if (!gid) return null
  const g = localCellById.value.get(gid)
  if (!g) return null

  const leftText = leftMapLayer.value === 'demand'
    ? `压力 ${g.beforePressureScore.toFixed(0)} · 需求 ${g.demand}`
    : (g.baselineCovered && g.beforeMinutes !== null
      ? `现状 ${g.beforeMinutes} 分 · 周边 ${g.beforeSupplyGuns} 枪`
      : '现状 >10 分盲区')

  let rightText = `压力 ${g.beforePressureScore.toFixed(0)}`
  if (hasAddedStations.value) {
    if (g.newlyCovered) {
      rightText = `补盲清零 · 减压 -${g.reliefPct.toFixed(0)}%`
    } else if (g.reliefPct >= 3) {
      rightText = `压力 ${g.beforePressureScore.toFixed(0)}→${g.afterPressureScore.toFixed(0)}（-${g.reliefPct.toFixed(0)}%）`
    } else {
      rightText = `距站 ${g.distKm}km · 变化微弱`
    }
  }

  return {
    gridId: gid,
    isAnchor: g.isAnchor,
    leftText,
    rightText,
  }
})

// 点击局域六边形：双图同步锁定并驱动主地图平滑飞往该六边形、放大比例尺
function handleClickHexCell(cell) {
  if (!cell?.centroid) return
  selectedGridId.value = cell.gridId
  emit('focus-location', {
    coordinates: cell.centroid,
    gridId: cell.gridId,
    zoom: 16.2,
  })
}

function handleClickAddedPin(pin) {
  if (!pin?.coordinates) return
  selectedGridId.value = local.value?.anchorGridId || ''
  emit('focus-location', {
    coordinates: pin.coordinates,
    gridId: local.value?.anchorGridId || '',
    zoom: 16.2,
  })
}

// 点击地图空白区域：通过逆投影还原真实经纬度并驱动主地图飞行放大
function handleClickMapBlank(event) {
  const svg = event.currentTarget
  if (!svg || typeof svg.getBoundingClientRect !== 'function') return
  const rect = svg.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  const scale = Math.min(rect.width / MAP_W, rect.height / MAP_H)
  const drawW = MAP_W * scale
  const drawH = MAP_H * scale
  const padX = (rect.width - drawW) / 2
  const padY = (rect.height - drawH) / 2
  const svgX = (event.clientX - rect.left - padX) / scale
  const svgY = (event.clientY - rect.top - padY) / scale
  if (svgX < 0 || svgX > MAP_W || svgY < 0 || svgY > MAP_H) return
  const coords = localProjection.value.unproject(svgX, svgY)
  if (!coords) return
  selectedGridId.value = ''
  emit('focus-location', {
    coordinates: coords,
    gridId: '',
    zoom: 16.2,
  })
}
</script>

<template>
  <section v-if="!props.planStatus.hasResult" class="floating-site-dock is-pending" aria-label="选址局域影响进度">
    <div class="dock-pending" role="status">
      <strong class="dock-plan-context">{{ props.planStatus.label }}</strong>
      <span v-if="props.planStatus.message">{{ props.planStatus.message }}</span>
    </div>
  </section>

  <!-- 形态 A（默认）：48px 居中 Felt 雾化悬浮局部影响胶囊（常驻态隐藏方案切换按钮并保留呼吸空间） -->
  <section
    v-else-if="!expanded"
    class="floating-site-dock"
    aria-label="新增选址局域影响摘要悬浮条"
  >
    <strong class="dock-plan-context" :title="props.planStatus.label">{{ props.planStatus.label }}</strong>

    <div class="dock-plan-spacer" aria-hidden="true"></div>

    <div v-if="localSummary" class="dock-metrics">
      <span class="dock-cov">
        压力 {{ localSummary.anchorBeforePressure.toFixed(0) }} →
        <strong>{{ localSummary.anchorAfterPressure.toFixed(0) }}</strong>
      </span>
      <span class="dock-gain" :class="{ 'is-zero': localSummary.anchorReliefPct <= 0 }">
        {{ localSummary.anchorReliefPct > 0 ? `减压 -${localSummary.anchorReliefPct.toFixed(0)}% · 惠${localSummary.affectedGridCount}格` : '现状基线' }}
      </span>
      <span v-if="econSummary" class="dock-econ-pill">
        投资 {{ econSummary.total }}万 · 回本 {{ econSummary.payback != null ? `${econSummary.payback}年` : '—' }}
      </span>
    </div>

    <button
      v-if="local?.anchorCoords"
      type="button"
      class="dock-3d-pill-btn"
      title="打开局部 1km 3D 实景踏勘与拟建站模型"
      @click="emit('open-3d-preview')"
    >
      3D 踏勘
    </button>

    <button
      type="button"
      class="dock-expand-btn"
      @click="expanded = true"
    >
      <span>局域影响</span>
      <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
  </section>

  <!-- 形态 B（展开）：建设所在六边形局域双联对比图 + 局部数据变化 Tab 看板 -->
  <section
    v-else
    ref="cardRef"
    class="site-dock-card"
    :class="{
      'is-resizing': isResizing,
      'has-right-drawer': props.hasRightDrawer,
      'is-data-tab': activeViewTab === 'data',
    }"
    :style="resizableStyle"
    aria-label="建设所在六边形局域影响与减压方向对比面板"
  >
    <div
      class="top-resize-strip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整底部看板高度，双击恢复默认"
      title="拖动调整面板高度（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize"
    >
      <span class="top-resize-pill"></span>
    </div>

    <header class="dock-head">
      <div class="head-left">
        <div class="view-tab-seg" role="tablist" aria-label="局域对比视图切换">
          <button
            type="button"
            role="tab"
            class="view-tab-btn"
            :class="{ 'is-active': activeViewTab === 'maps' }"
            :aria-selected="activeViewTab === 'maps'"
            @click="activeViewTab = 'maps'"
          >
            局域方向图
          </button>
          <button
            type="button"
            role="tab"
            class="view-tab-btn"
            :class="{ 'is-active': activeViewTab === 'data' }"
            :aria-selected="activeViewTab === 'data'"
            @click="activeViewTab = 'data'"
          >
            数据变化
          </button>
          <button
            type="button"
            role="tab"
            class="view-tab-btn"
            :class="{ 'is-active': activeViewTab === 'econ' }"
            :aria-selected="activeViewTab === 'econ'"
            @click="activeViewTab = 'econ'"
          >
            成本与回本
          </button>
        </div>

        <div class="head-plan-pills" role="tablist" aria-label="切换对比建设方案">
          <button
            v-for="plan in props.plans.slice(0, 5)"
            :key="`exp-${plan.key}`"
            type="button"
            role="tab"
            class="head-plan-btn"
            :class="{ 'is-active': props.activePlan?.key === plan.key }"
            :aria-selected="props.activePlan?.key === plan.key"
            @click="emit('select-plan', plan.key)"
          >
            <span>{{ plan.shortLabel }}</span>
            <em v-if="plan.isGreedyMatch" class="greedy-dot" title="贪心最优">★</em>
          </button>
        </div>
      </div>

      <div class="head-right">
        <button
          type="button"
          class="dock-3d-mini-btn"
          :disabled="!local?.anchorCoords"
          title="打开局部 1km 3D 实景踏勘与拟建站模型"
          @click="emit('open-3d-preview')"
        >
          3D 踏勘
        </button>
        <button type="button" class="opt-mini-btn" @click="emit('generate-plan')">
          自动寻优
        </button>
        <button
          type="button"
          class="collapse-dock-btn"
          title="收起为底部悬浮条"
          @click="expanded = false"
        >
          <span>收起</span>
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <div class="dock-context-line">
      <strong class="dock-plan-context">{{ props.planStatus.label }}</strong>
      <span v-if="local">{{ local.radiusKm }} km 影响圈</span>
    </div>

    <!-- Tab 1：局域放大双联对比地图（左：本区需求/服务分布，右：减压热区与主减压方向向量） -->
    <div v-if="activeViewTab === 'maps'" class="dual-maps-grid">
      <!-- 左图：所在六边形周边现状（需求分布 ⇄ 服务分布） -->
      <article class="compare-map-pane" aria-label="建设六边形周边现状图">
        <div class="pane-head">
          <div class="pane-title-group">
            <span class="pane-kicker">{{ local?.anchorGridId || '本区' }} 现状</span>
            <div class="layer-switch-seg" role="tablist" aria-label="切换本区现状维度">
              <button
                type="button"
                role="tab"
                class="layer-seg-btn"
                :class="{ 'is-active': leftMapLayer === 'demand' }"
                :aria-selected="leftMapLayer === 'demand'"
                @click="leftMapLayer = 'demand'"
              >
                需求分布
              </button>
              <button
                type="button"
                role="tab"
                class="layer-seg-btn"
                :class="{ 'is-active': leftMapLayer === 'service' }"
                :aria-selected="leftMapLayer === 'service'"
                @click="leftMapLayer = 'service'"
              >
                服务分布
              </button>
            </div>
          </div>

          <span class="pane-readout">
            <template v-if="inspectReadout">
              <strong>{{ inspectReadout.gridId }}</strong> · {{ inspectReadout.leftText }}
            </template>
            <template v-else-if="localSummary">
              影响圈 {{ local.localGridCount }} 格 · 既有 {{ localSummary.localBeforeGuns }} 枪
            </template>
          </span>
        </div>

        <div class="map-canvas-wrap" @mouseleave="hoveredGridId = ''">
          <svg
            v-if="projectedLocalCells.length > 0"
            class="compare-map-svg"
            :viewBox="`0 0 ${MAP_W} ${MAP_H}`"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            :aria-label="leftMapLayer === 'demand' ? '建设所在六边形及周边充电压力分布' : '建设所在六边形及周边既有服务分布'"
            @click="handleClickMapBlank"
          >
            <path
              v-for="cell in projectedLocalCells"
              :key="`lh-${cell.gridId}`"
              :d="cell.path"
              :fill="cell.leftFill"
              :stroke="selectedGridId === cell.gridId ? '#4f46e5' : (cell.isAnchor ? '#1d4ed8' : (hoveredGridId === cell.gridId ? '#0f172a' : cell.leftStroke))"
              :stroke-width="selectedGridId === cell.gridId ? 2.4 : (cell.isAnchor ? 2.1 : (hoveredGridId === cell.gridId ? 1.6 : 0.85))"
              :stroke-dasharray="cell.isAnchor && selectedGridId !== cell.gridId ? '3 2' : undefined"
              class="hex-cell"
              @mouseenter="hoveredGridId = cell.gridId"
              @click.stop="handleClickHexCell(cell)"
            />
            <!-- 锚点六边形编号标识 -->
            <text
              v-for="cell in projectedLocalCells.filter(c => c.isAnchor)"
              :key="`la-${cell.gridId}`"
              :x="cell.cx"
              :y="cell.cy + 3"
              text-anchor="middle"
              class="hex-anchor-label"
            >
              {{ cell.gridId }}
            </text>
            <!-- 局域既有充电站 -->
            <circle
              v-for="st in projectedLocalStations"
              :key="`ls-${st.id}`"
              :cx="st.x"
              :cy="st.y"
              :r="leftMapLayer === 'service' ? st.r : 2.1"
              :fill="leftMapLayer === 'service' ? (st.isUnavailable ? '#dc2626' : '#2563eb') : 'rgba(15, 23, 42, 0.45)'"
              stroke="rgba(255, 255, 255, 0.85)"
              stroke-width="0.7"
              class="station-dot"
            >
              <title>{{ st.name }}</title>
            </circle>
          </svg>
          <div v-else class="map-empty-state">请在地图选择或点击建设六边形…</div>

          <div class="map-legend-overlay">
            <template v-if="leftMapLayer === 'demand'">
              <span class="leg-item"><i class="leg-box" style="background: #6ee7b7"></i>低压</span>
              <span class="leg-item"><i class="leg-box" style="background: #fbbf24"></i>中压</span>
              <span class="leg-item"><i class="leg-box" style="background: #f97316"></i>高压</span>
              <span class="leg-item"><i class="leg-box" style="background: #ef4444"></i>紧缺</span>
            </template>
            <template v-else>
              <span class="leg-item"><i class="leg-box" style="background: #0d9488"></i>≤3分</span>
              <span class="leg-item"><i class="leg-box" style="background: #38bdf8"></i>3–6分</span>
              <span class="leg-item"><i class="leg-box" style="background: #bfdbfe"></i>6–10分</span>
              <span class="leg-item"><i class="leg-box" style="background: #ef4444"></i>盲区</span>
            </template>
          </div>
        </div>
      </article>

      <!-- 右图：建后减压结果与真正减轻充电压力的方向向量 -->
      <article class="compare-map-pane is-result" aria-label="新增站点局域减压方向可视化图">
        <div class="pane-head">
          <div class="pane-title-group">
            <span class="pane-kicker is-accent">减压方向</span>
            <span class="pane-plan-tag">{{ props.activePlan?.shortLabel || '现状' }}</span>
          </div>

          <span class="pane-readout">
            <template v-if="inspectReadout">
              <strong>{{ inspectReadout.gridId }}</strong> · {{ inspectReadout.rightText }}
            </template>
            <template v-else-if="hasAddedStations && localSummary">
              主方向 <strong class="is-emerald">{{ localSummary.primaryDirectionText }}</strong> · 惠 <strong class="is-blue">{{ localSummary.affectedGridCount }}</strong> 格
            </template>
            <template v-else>
              当前为现状 · 请选择新建方案查看减压方向
            </template>
          </span>
        </div>

        <div class="map-canvas-wrap" @mouseleave="hoveredGridId = ''">
          <svg
            v-if="projectedLocalCells.length > 0"
            class="compare-map-svg"
            :viewBox="`0 0 ${MAP_W} ${MAP_H}`"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="建设所在六边形建后压力减轻与主减压方向向量图"
            @click="handleClickMapBlank"
          >
            <defs>
              <marker
                id="relief-arrow-primary"
                viewBox="0 0 10 10"
                refX="7.5"
                refY="5"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#047857" />
              </marker>
              <marker
                id="relief-arrow-secondary"
                viewBox="0 0 10 10"
                refX="7.5"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#1d4ed8" />
              </marker>
            </defs>

            <path
              v-for="cell in projectedLocalCells"
              :key="`rh-${cell.gridId}`"
              :d="cell.path"
              :fill="cell.rightFill"
              :stroke="selectedGridId === cell.gridId ? '#4f46e5' : (cell.isAnchor ? '#1d4ed8' : (hoveredGridId === cell.gridId ? '#0f172a' : cell.rightStroke))"
              :stroke-width="selectedGridId === cell.gridId ? 2.4 : (cell.isAnchor ? 2.1 : (hoveredGridId === cell.gridId ? 1.6 : 0.85))"
              class="hex-cell"
              @mouseenter="hoveredGridId = cell.gridId"
              @click.stop="handleClickHexCell(cell)"
            />

            <!-- 显著减压网格内直接标注减压幅度（如 -34%） -->
            <text
              v-for="cell in projectedLocalCells.filter(c => c.cellLabel && !c.isAnchor)"
              :key="`rl-${cell.gridId}`"
              :x="cell.cx"
              :y="cell.cy + 2.8"
              text-anchor="middle"
              class="hex-relief-label"
              :class="{ 'is-dark': cell.isDarkText }"
            >
              {{ cell.cellLabel }}
            </text>

            <!-- 既有老站淡色底点 -->
            <circle
              v-for="st in projectedLocalStations"
              :key="`rs-${st.id}`"
              :cx="st.x"
              :cy="st.y"
              r="1.9"
              fill="rgba(30, 41, 59, 0.34)"
              stroke="rgba(255, 255, 255, 0.68)"
              stroke-width="0.5"
              class="station-dot"
            />

            <!-- 主减压方向向量箭头（明确指出新站真正减轻充电压力的方位） -->
            <g
              v-for="vec in reliefDirectionVectors"
              :key="`dv-${vec.key}`"
              class="direction-vector"
            >
              <!-- 外层白边晕线保证在彩色六边形上清晰锐利 -->
              <line
                :x1="vec.x1"
                :y1="vec.y1"
                :x2="vec.x2"
                :y2="vec.y2"
                stroke="rgba(255, 255, 255, 0.88)"
                :stroke-width="vec.strokeWidth + 2"
                stroke-linecap="round"
              />
              <line
                :x1="vec.x1"
                :y1="vec.y1"
                :x2="vec.x2"
                :y2="vec.y2"
                :stroke="vec.isTop ? '#047857' : '#1d4ed8'"
                :stroke-width="vec.strokeWidth"
                stroke-linecap="round"
                :marker-end="vec.isTop ? 'url(#relief-arrow-primary)' : 'url(#relief-arrow-secondary)'"
              />
              <text
                :x="vec.labelX"
                :y="vec.labelY"
                text-anchor="middle"
                class="dir-badge-text"
                :class="{ 'is-top': vec.isTop }"
              >
                {{ vec.badgeText }}
              </text>
            </g>

            <!-- 新增站 1km 柔和辐射环与可点击脉冲标点 -->
            <g
              v-for="pin in localAddedPins"
              :key="`ap-${pin.id}`"
              class="added-pin"
              @click.stop="handleClickAddedPin(pin)"
            >
              <circle
                :cx="pin.x"
                :cy="pin.y"
                :r="pin.ringR"
                fill="none"
                stroke="rgba(37, 99, 235, 0.36)"
                stroke-width="1"
                stroke-dasharray="3 2.5"
              />
              <circle
                :cx="pin.x"
                :cy="pin.y"
                r="9.5"
                fill="rgba(37, 99, 235, 0.22)"
                stroke="rgba(37, 99, 235, 0.68)"
                stroke-width="1.1"
              />
              <circle
                :cx="pin.x"
                :cy="pin.y"
                r="5"
                fill="#2563eb"
                stroke="#ffffff"
                stroke-width="1.6"
              >
                <title>点击定位新增站 {{ pin.code }} · {{ pin.name }}</title>
              </circle>
              <text
                :x="pin.x"
                :y="pin.y - 8"
                text-anchor="middle"
                class="added-pin-label"
              >
                {{ pin.code }}
              </text>
            </g>
          </svg>
          <div v-else class="map-empty-state">请在地图选择或点击建设六边形…</div>

          <div class="map-legend-overlay">
            <span class="leg-item"><i class="leg-box" style="background: #059669"></i>强减压 ≥22%</span>
            <span class="leg-item"><i class="leg-box" style="background: #0284c7"></i>中减压 10–22%</span>
            <span class="leg-item"><i class="leg-box" style="background: #38bdf8"></i>轻缓解</span>
            <span class="leg-item"><i class="leg-arrow"></i>主减压方向</span>
          </div>
        </div>
      </article>
    </div>

    <!-- Tab 2：建设所在六边形及影响圈定量数据变化 -->
    <div v-else-if="activeViewTab === 'data' && localSummary" class="spatial-grid">
      <!-- 1. 影响圈需求压力减少 -->
      <article class="sp-card is-primary">
        <div class="sp-head">
          <span class="sp-k">影响圈需求减少</span>
          <span class="sp-badge" :class="localSummary.localDemandReliefPct > 0 ? 'is-blue' : 'is-flat'">
            {{ localSummary.localDemandReliefPct > 0 ? `-${localSummary.localDemandReliefPct.toFixed(1)}%` : '现状' }}
          </span>
        </div>
        <div class="sp-val-line">
          <span class="sp-before">{{ localSummary.localDemandBefore }}</span>
          <span class="sp-arrow">→</span>
          <strong class="sp-after is-blue">{{ localSummary.localDemandAfter }}</strong>
          <span class="sp-delta-tag" v-if="localSummary.localDemandReduced > 0">减 {{ localSummary.localDemandReduced }}</span>
        </div>
        <div class="sp-mini-bars" aria-hidden="true">
          <div class="sp-mb-row">
            <span>建前</span>
            <div class="sp-mb-track"><i class="sp-mb-fill is-muted" style="width: 100%"></i></div>
          </div>
          <div class="sp-mb-row">
            <span>建后</span>
            <div class="sp-mb-track">
              <i class="sp-mb-fill is-accent" :style="{ width: `${demandBars.afterPct}%` }"></i>
            </div>
          </div>
        </div>
        <span class="sp-sub">
          锚点 {{ local.anchorGridId }} 压力 {{ localSummary.anchorBeforePressure.toFixed(1) }} → {{ localSummary.anchorAfterPressure.toFixed(1) }}（-{{ localSummary.anchorReliefPct.toFixed(0) }}%）
        </span>
      </article>

      <!-- 2. 现在服务的车辆数变化 -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">服务车辆数变化</span>
          <span class="sp-badge" :class="localSummary.servedVehiclesAdded > 0 ? 'is-blue' : 'is-flat'">
            {{ localSummary.servedVehiclesAdded > 0 ? `+${localSummary.servedVehiclesAdded} 辆/日` : '持平' }}
          </span>
        </div>
        <div class="sp-val-line">
          <span class="sp-before">{{ localSummary.servedVehiclesBefore }}</span>
          <span class="sp-arrow">→</span>
          <strong class="sp-after">{{ localSummary.servedVehiclesAfter }}<small>辆/日</small></strong>
        </div>
        <div class="sp-bar" aria-hidden="true">
          <span class="sp-seg is-base" :style="{ width: `${supplyRatioBars.basePct}%` }"></span>
          <span class="sp-seg is-gain" :style="{ width: `${supplyRatioBars.addPct}%` }"></span>
        </div>
        <div class="sp-kv-pair">
          <span>等效枪 {{ localSummary.localBeforeGuns }} → <b>{{ localSummary.localAfterGuns }}</b></span>
          <span>惠及 <b>{{ localSummary.affectedGridCount }}/{{ local.localGridCount }}</b> 格</span>
        </div>
      </article>

      <!-- 3. 影响圈平均车程与覆盖 -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">平均车程与覆盖</span>
          <span class="sp-badge" :class="localSummary.avgMinDrop > 0 ? 'is-blue' : 'is-flat'">
            {{ localSummary.avgMinDrop > 0 ? `-${localSummary.avgMinDrop.toFixed(2)} 分` : '—' }}
          </span>
        </div>
        <div class="sp-val-line">
          <template v-if="localSummary.beforeAvgMin !== null">
            <span class="sp-before">{{ localSummary.beforeAvgMin.toFixed(2) }}</span>
            <span class="sp-arrow">→</span>
            <strong class="sp-after">{{ localSummary.afterAvgMin.toFixed(2) }}<small>分</small></strong>
          </template>
          <strong v-else class="sp-after">—</strong>
        </div>
        <div v-if="localSummary.beforeAvgMin !== null" class="sp-mini-bars" aria-hidden="true">
          <div class="sp-mb-row">
            <span>建前</span>
            <div class="sp-mb-track"><i class="sp-mb-fill is-muted" :style="{ width: `${travelBars.beforePct}%` }"></i></div>
          </div>
          <div class="sp-mb-row">
            <span>建后</span>
            <div class="sp-mb-track"><i class="sp-mb-fill is-accent" :style="{ width: `${travelBars.afterPct}%` }"></i></div>
          </div>
        </div>
        <span class="sp-sub">
          {{ localSummary.newlyCoveredCount > 0 ? `顺带清零 ${localSummary.newlyCoveredCount} 格盲区` : `聚焦 ${local.anchorGridId} 周边 ${local.radiusKm}km 圈` }}
        </span>
      </article>

      <!-- 4. 老站分流与服务区新状态 -->
      <article class="sp-card">
        <div class="sp-head">
          <span class="sp-k">分流 {{ localSummary.primaryDirectionText }}</span>
          <span class="sp-badge" :class="localSummary.maxStationLoadDropPct > 0 ? 'is-blue' : 'is-flat'">
            {{ localSummary.maxStationLoadDropPct > 0 ? `负载 -${localSummary.maxStationLoadDropPct.toFixed(0)}%` : '新建分流' }}
          </span>
        </div>
        <div v-if="localSummary.relievedStationsTop?.length" class="sp-station-rows">
          <button
            v-for="st in localSummary.relievedStationsTop"
            :key="st.id || st.name"
            type="button"
            class="sp-st-item is-clickable"
            :disabled="!st.coordinates"
            :title="st.coordinates ? `点击定位飞至：${st.name}` : st.name"
            @click="st.coordinates && emit('focus-location', { coordinates: st.coordinates, zoom: 16.5 })"
          >
            <div class="sp-st-meta">
              <span class="sp-st-name">{{ st.name }}</span>
              <span class="sp-st-val">{{ st.beforeLoadPct.toFixed(0) }}% → <b>{{ st.afterLoadPct.toFixed(0) }}%</b></span>
            </div>
            <div class="sp-st-bar" aria-hidden="true">
              <i class="sp-st-after" :style="{ width: `${Math.min(100, st.afterLoadPct)}%` }"></i>
              <i class="sp-st-drop" :style="{ width: `${Math.max(0, Math.min(100 - st.afterLoadPct, st.loadDropPct))}%` }"></i>
            </div>
          </button>
        </div>
        <div v-else class="sp-val-line">
          <strong class="sp-after is-dir">{{ localSummary.primaryDirectionText }}</strong>
        </div>
        <span class="sp-sub">
          <template v-if="localSummary.relievedStationCount > 0">
            分流 {{ localSummary.relievedStationCount }} 座老站 · 排队最多降 {{ localSummary.maxQueueDropMin.toFixed(1) }} 分
          </template>
          <template v-else>
            按高需求加权识别真实减轻充电压力方位
          </template>
        </span>
      </article>
    </div>

    <!-- Tab 3：商业化成本、收益与回本周期交互折线图 -->
    <div v-else-if="activeViewTab === 'econ' && econSummary && econChartModel" class="econ-chart-panel">
      <div class="econ-kpi-strip">
        <div class="econ-kpi-item">
          <div class="econ-kpi-head">
            <span class="econ-kpi-label">静态总投资</span>
            <span class="econ-kpi-chip is-blue">设备 {{ econSummary.equipShare }}%</span>
          </div>
          <div class="econ-kpi-val-row">
            <strong class="econ-kpi-val is-blue">{{ econSummary.total }}<small>万元</small></strong>
            <span class="econ-kpi-sub">用地 {{ econSummary.land }}万</span>
          </div>
        </div>
        <div class="econ-kpi-item">
          <div class="econ-kpi-head">
            <span class="econ-kpi-label">日均电量与利用</span>
            <span class="econ-kpi-chip is-gain">利用 {{ econSummary.utilPct }}%</span>
          </div>
          <div class="econ-kpi-val-row">
            <strong class="econ-kpi-val">{{ econSummary.dailyKwh.toLocaleString() }}<small>kWh/日</small></strong>
          </div>
        </div>
        <div class="econ-kpi-item">
          <div class="econ-kpi-head">
            <span class="econ-kpi-label">预期年净收益</span>
            <span class="econ-kpi-chip">服务费+电差</span>
          </div>
          <div class="econ-kpi-val-row">
            <strong class="econ-kpi-val is-gain">{{ econSummary.annualNet != null ? econSummary.annualNet : '—' }}<small>万/年</small></strong>
          </div>
        </div>
        <div class="econ-kpi-item">
          <div class="econ-kpi-head">
            <span class="econ-kpi-label">静态回本周期</span>
            <span class="econ-kpi-chip" :class="econSummary.roiTone">{{ econSummary.roiLabel }}</span>
          </div>
          <div class="econ-kpi-val-row">
            <strong class="econ-kpi-val is-blue">{{ econSummary.payback != null ? econSummary.payback : '—' }}<small>年</small></strong>
          </div>
        </div>
      </div>

      <div class="econ-chart-stage" @mouseleave="hoveredEconYear = null">
        <div class="econ-chart-legend">
          <span class="econ-leg-item">
            <i class="econ-leg-line is-net"></i>累计净现金流（万元）
          </span>
          <span class="econ-leg-item">
            <i class="econ-leg-line is-rev"></i>累计净收益（万元）
          </span>
          <span class="econ-leg-hint">悬停节点查看各年明细</span>
        </div>

        <div ref="econSvgWrapRef" class="econ-svg-wrap">
          <svg
            class="econ-line-svg"
            :width="econChartModel.W"
            :height="econChartModel.H"
            :viewBox="`0 0 ${econChartModel.W} ${econChartModel.H}`"
            role="img"
            aria-label="8年期投资回收与累计净现金流折线图"
          >
            <defs>
              <linearGradient id="econ-net-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#2563eb" stop-opacity="0.2" />
                <stop offset="100%" stop-color="#2563eb" stop-opacity="0.02" />
              </linearGradient>
            </defs>

            <!-- 水平网格线与 Y 轴刻度 -->
            <g v-for="tick in econChartModel.yTicks" :key="`yt-${tick.val}`">
              <line
                :x1="econChartModel.padL"
                :y1="tick.y"
                :x2="econChartModel.W - econChartModel.padR"
                :y2="tick.y"
                class="econ-grid-line"
              />
              <text
                :x="econChartModel.padL - 8"
                :y="tick.y + 3.5"
                text-anchor="end"
                class="econ-axis-label"
              >
                {{ tick.label }}万
              </text>
            </g>

            <!-- 0 万元盈亏平衡基线 -->
            <line
              :x1="econChartModel.padL"
              :y1="econChartModel.zeroY"
              :x2="econChartModel.W - econChartModel.padR"
              :y2="econChartModel.zeroY"
              class="econ-zero-line"
            />

            <!-- 累计净现金流面积填充 -->
            <path :d="econChartModel.netAreaPath" fill="url(#econ-net-area-grad)" />

            <!-- 累计净收益辅助折线 -->
            <path :d="econChartModel.revLinePath" fill="none" class="econ-rev-path" />

            <!-- 累计净现金流主折线 -->
            <path :d="econChartModel.netLinePath" fill="none" class="econ-net-path" />

            <!-- Hover 垂直准星线 -->
            <line
              v-if="hoveredEconPoint"
              :x1="hoveredEconPoint.x"
              :y1="econChartModel.padT"
              :x2="hoveredEconPoint.x"
              :y2="econChartModel.H - econChartModel.padB"
              class="econ-hover-guide"
            />

            <!-- 回本拐点标记（文字放在拐点下方空区，避免压到折线） -->
            <g v-if="econChartModel.paybackMarker" class="econ-payback-marker">
              <circle
                :cx="econChartModel.paybackMarker.x"
                :cy="econChartModel.paybackMarker.y"
                r="4.5"
                fill="#ffffff"
                stroke="#059669"
                stroke-width="2"
              />
              <text
                :x="econChartModel.paybackMarker.x + 8"
                :y="Math.min(econChartModel.H - econChartModel.padB - 4, econChartModel.paybackMarker.y + 13)"
                class="econ-payback-label"
              >
                {{ econChartModel.paybackMarker.label }}
              </text>
            </g>

            <!-- 各年数据节点与 X 轴刻度 -->
            <g v-for="pt in econChartModel.points" :key="`pt-${pt.year}`">
              <circle
                :cx="pt.x"
                :cy="pt.yRev"
                :r="hoveredEconYear === pt.year ? 4 : 2.5"
                class="econ-dot-rev"
              />
              <circle
                :cx="pt.x"
                :cy="pt.yNet"
                :r="hoveredEconYear === pt.year ? 5 : 3"
                class="econ-dot-net"
                :class="{ 'is-hovered': hoveredEconYear === pt.year }"
              />
              <text
                :x="pt.x"
                :y="econChartModel.H - 6"
                text-anchor="middle"
                class="econ-axis-label"
                :class="{ 'is-hovered': hoveredEconYear === pt.year }"
              >
                {{ pt.label }}
              </text>
              <!-- 宽热区便于平滑 Hover -->
              <rect
                :x="Math.max(econChartModel.padL, pt.x - econChartModel.colWidth / 2)"
                :y="econChartModel.padT"
                :width="econChartModel.colWidth"
                :height="econChartModel.plotH"
                fill="transparent"
                class="econ-hit-col"
                @mouseenter="hoveredEconYear = pt.year"
              />
            </g>
          </svg>

          <!-- Hover 悬浮数值详情卡片（紧凑 2 列网格，绝不被容器裁切） -->
          <div
            v-if="hoveredEconPoint"
            class="econ-tooltip"
            :class="{ 'is-flip-left': hoveredEconPoint.xPct > 58 }"
            :style="{ left: `${hoveredEconPoint.xPct}%` }"
          >
            <div class="econ-tt-head">
              <strong>{{ hoveredEconPoint.label }}</strong>
              <span class="econ-tt-tag" :class="hoveredEconPoint.recovered ? 'is-gain' : 'is-pending'">
                {{ hoveredEconPoint.recovered ? '已回本' : '回收期' }}
              </span>
            </div>
            <div class="econ-tt-grid">
              <div class="econ-tt-cell">
                <span>净现金流</span>
                <strong :class="hoveredEconPoint.cumNet >= 0 ? 'is-gain' : 'is-neg'">
                  {{ hoveredEconPoint.cumNet >= 0 ? '+' : '' }}{{ hoveredEconPoint.cumNet }}万
                </strong>
              </div>
              <div class="econ-tt-cell">
                <span>累计收益</span>
                <strong>{{ hoveredEconPoint.cumRevenue }}万</strong>
              </div>
              <div class="econ-tt-cell">
                <span>总投资</span>
                <strong>{{ econSummary.total }}万</strong>
              </div>
              <div class="econ-tt-cell">
                <span>累计 ROI</span>
                <strong :class="hoveredEconPoint.roiPct >= 0 ? 'is-blue' : 'is-neg'">
                  {{ hoveredEconPoint.roiPct >= 0 ? '+' : '' }}{{ hoveredEconPoint.roiPct }}%
                </strong>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <footer class="dock-foot">
      <span class="foot-plan">
        聚焦 <strong>{{ local?.anchorGridId || '—' }}</strong>
        <template v-if="localSummary && hasAddedStations">
          · 减压 <strong>-{{ localSummary.anchorReliefPct.toFixed(0) }}%</strong> · 主方向 {{ localSummary.primaryDirectionText }}
        </template>
      </span>
      <span class="foot-note">
        {{ activeViewTab === 'maps' ? '点击任意六边形或空白区可联动大地图飞跃放大 · 悬停同步对照' : '仅统计所在六边形及 2km 影响圈，不被全区均值稀释' }}
      </span>
    </footer>
  </section>
</template>

<style scoped>
/* ===== 形态 A：底部悬浮摘要胶囊（高 48px） ===== */
.floating-site-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  height: 48px;
  max-width: min(760px, calc(100% - 410px));
  min-width: 472px;
  padding: 5px 9px;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  display: flex;
  align-items: center;
  gap: 9px;
}

.dock-plan-context {
  padding: 3px 8px;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}

.floating-site-dock.is-pending { min-width: 0; }

.dock-pending,
.dock-context-line {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted, #475569);
  font-size: 11px;
  flex-shrink: 0;
}

:global(body.theme-dark) .dock-plan-context {
  background: rgba(96, 165, 250, 0.13);
  color: #bfdbfe;
}

.dock-plan-spacer {
  flex: 1 1 28px;
  min-width: 16px;
}

.dock-metrics {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  margin-left: auto;
}

.dock-cov { color: #475569; }
.dock-cov strong { color: #0f172a; }

.dock-gain {
  padding: 1.5px 6px;
  border-radius: 5px;
  background: rgba(5, 150, 105, 0.12);
  color: #047857;
  font-size: 10px;
  font-weight: 600;
}

.dock-gain.is-zero {
  background: rgba(15, 23, 42, 0.055);
  color: #64748b;
}

.dock-econ-pill {
  padding: 1.5px 7px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dock-expand-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.2);
  background: rgba(37, 99, 235, 0.08);
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.dock-expand-btn:hover { background: rgba(37, 99, 235, 0.15); }
.dock-expand-btn svg { width: 11px; height: 11px; }

/* ===== 形态 B：展开态双联局域对比地图 + 数据变化看板 ===== */
.site-dock-card {
  position: absolute;
  left: 356px;
  right: 196px;
  bottom: 14px;
  height: 304px;
  z-index: 23;
  container-type: inline-size;
  container-name: sitedock;
  border-radius: 16px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface-strong, rgba(252, 253, 255, 0.86));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  padding: 5px 14px 9px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
  transition: right 0.16s ease, height 0.16s ease;
}

.site-dock-card.is-data-tab {
  height: 224px;
}

.site-dock-card.has-right-drawer {
  right: 398px;
}

.site-dock-card.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.38);
  transition: none;
}

.top-resize-strip {
  height: 7px;
  margin-top: -2px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  flex-shrink: 0;
}

.top-resize-pill {
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: rgba(100, 116, 139, 0.32);
}

.top-resize-strip:hover .top-resize-pill { background: #2563eb; }

.dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-shrink: 0;
}

.head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}

.head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.view-tab-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.06);
  gap: 2px;
  flex-shrink: 0;
}

.view-tab-btn {
  height: 22px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.view-tab-btn.is-active {
  background: rgba(255, 255, 255, 0.95);
  color: #2563eb;
  font-weight: 700;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.09);
}

.head-plan-pills {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.045);
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
}

.head-plan-btn {
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  cursor: pointer;
}

.head-plan-btn.is-active {
  background: rgba(255, 255, 255, 0.94);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.greedy-dot {
  font-style: normal;
  font-size: 9px;
  color: #2563eb;
}

.dock-3d-pill-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.dock-3d-pill-btn:hover {
  background: rgba(37, 99, 235, 0.17);
  border-color: rgba(37, 99, 235, 0.45);
}

.dock-3d-mini-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.dock-3d-mini-btn:hover:not(:disabled) {
  background: rgba(37, 99, 235, 0.17);
  border-color: rgba(37, 99, 235, 0.45);
}

.dock-3d-mini-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.opt-mini-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 7px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.opt-mini-btn:hover { background: #1d4ed8; }

.collapse-dock-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: var(--felt-card, rgba(255, 255, 255, 0.56));
  font-size: 10.5px;
  font-weight: 500;
  color: #475569;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
}

.collapse-dock-btn:hover {
  background: rgba(255, 255, 255, 0.9);
  color: #0f172a;
}

.collapse-dock-btn svg { width: 11px; height: 11px; }

/* ===== Tab 1：左右双联局域放大对比地图 ===== */
.dual-maps-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.compare-map-pane {
  min-width: 0;
  min-height: 0;
  padding: 7px 9px 6px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: rgba(255, 255, 255, 0.6);
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: hidden;
}

.compare-map-pane.is-result {
  background: rgba(248, 250, 255, 0.76);
  border-color: rgba(37, 99, 235, 0.16);
}

.pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
  flex-shrink: 0;
}

.pane-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-shrink: 0;
}

.pane-kicker {
  font-size: 11px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.pane-kicker.is-accent {
  color: #1d4ed8;
}

.pane-plan-tag {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.1);
  font-size: 10px;
  font-weight: 600;
  color: #1d4ed8;
  white-space: nowrap;
}

.layer-switch-seg {
  display: inline-flex;
  padding: 1.5px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.055);
  gap: 1.5px;
}

.layer-seg-btn {
  height: 19px;
  padding: 0 6px;
  border: none;
  border-radius: 4.5px;
  background: transparent;
  font-size: 9.5px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
  cursor: pointer;
}

.layer-seg-btn.is-active {
  background: rgba(255, 255, 255, 0.95);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.pane-readout {
  font-size: 10px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pane-readout strong { color: #0f172a; }
.pane-readout strong.is-emerald { color: #059669; }
.pane-readout strong.is-blue { color: #2563eb; }

.map-canvas-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  border-radius: 9px;
  background: rgba(241, 245, 249, 0.56);
  border: 1px solid rgba(15, 23, 42, 0.05);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.compare-map-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: pointer;
}

.hex-cell {
  cursor: pointer;
  transition: fill 0.14s ease, stroke-width 0.1s ease;
}

.hex-anchor-label {
  font-size: 8.5px;
  font-weight: 700;
  fill: #1e3a8a;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 2.4px;
  stroke-linejoin: round;
  pointer-events: none;
}

.hex-relief-label {
  font-size: 7.8px;
  font-weight: 700;
  fill: #ffffff;
  paint-order: stroke;
  stroke: rgba(15, 23, 42, 0.42);
  stroke-width: 1.6px;
  stroke-linejoin: round;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}

.hex-relief-label.is-dark {
  fill: #0f172a;
  stroke: rgba(255, 255, 255, 0.85);
}

.station-dot {
  pointer-events: none;
}

.direction-vector {
  pointer-events: none;
}

.dir-badge-text {
  font-size: 8.5px;
  font-weight: 700;
  fill: #1d4ed8;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.96);
  stroke-width: 3px;
  stroke-linejoin: round;
  font-variant-numeric: tabular-nums;
}

.dir-badge-text.is-top {
  fill: #047857;
  font-size: 9px;
}

.added-pin {
  cursor: pointer;
}

.added-pin-label {
  font-size: 9px;
  font-weight: 700;
  fill: #1d4ed8;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.94);
  stroke-width: 2.6px;
  stroke-linejoin: round;
}

.map-empty-state {
  font-size: 10.5px;
  color: #64748b;
}

.map-legend-overlay {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 5px;
  width: fit-content;
  max-width: calc(100% - 12px);
  padding: 2px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.88);
  border: 1px solid rgba(15, 23, 42, 0.06);
  backdrop-filter: blur(8px);
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 7px;
  font-size: 9px;
  font-weight: 500;
  color: #475569;
  pointer-events: none;
}

.leg-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
}

.leg-box {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  display: inline-block;
}

.leg-arrow {
  width: 11px;
  height: 2.5px;
  border-radius: 999px;
  background: #047857;
  display: inline-block;
  position: relative;
}

.leg-arrow::after {
  content: '';
  position: absolute;
  right: -1px;
  top: -2px;
  border-left: 4px solid #047857;
  border-top: 3px solid transparent;
  border-bottom: 3px solid transparent;
}

/* ===== Tab 2：四列局部定量变化卡 ===== */
.spatial-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.sp-card {
  padding: 9px 10px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.6));
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 5px;
  min-width: 0;
}

.sp-card.is-primary {
  background: rgba(239, 246, 255, 0.72);
  border-color: rgba(37, 99, 235, 0.18);
}

.sp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.sp-k {
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sp-badge {
  padding: 1px 5.5px;
  border-radius: 999px;
  font-size: 9.2px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
}

.sp-badge.is-gain {
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
}

.sp-badge.is-blue {
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
}

.sp-badge.is-flat {
  background: rgba(15, 23, 42, 0.06);
  color: #64748b;
}

.sp-val-line {
  display: flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sp-delta-tag {
  margin-left: auto;
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  background: rgba(15, 23, 42, 0.05);
  padding: 1px 5px;
  border-radius: 4px;
}

.sp-before {
  font-size: 12px;
  font-weight: 500;
  color: #64748b;
}

.sp-arrow {
  font-size: 11px;
  color: #94a3b8;
}

.sp-after {
  font-size: 16.5px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: #0f172a;
  line-height: 1.1;
}

.sp-after.is-blue { color: #2563eb; }
.sp-after.is-dir { font-size: 14.5px; color: #0f172a; }

.sp-after small {
  margin-left: 2px;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
}

.sp-bar {
  display: flex;
  height: 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  overflow: hidden;
  gap: 1.5px;
}

.sp-seg {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.22s ease;
}

.sp-seg.is-base { background: #94a3b8; }
.sp-seg.is-gain { background: #2563eb; }
.sp-seg.is-emerald { background: #cbd5e1; }

.sp-mini-bars {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.sp-mb-row {
  display: grid;
  grid-template-columns: 24px 1fr;
  align-items: center;
  gap: 5px;
  font-size: 9.5px;
  color: #64748b;
}

.sp-mb-track {
  height: 5px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  overflow: hidden;
}

.sp-mb-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
}

.sp-mb-fill.is-muted { background: #cbd5e1; }
.sp-mb-fill.is-accent { background: #2563eb; }

.sp-kv-pair {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.sp-kv-pair b {
  color: #0f172a;
  font-weight: 600;
}

.sp-station-rows {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sp-st-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sp-st-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.sp-st-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sp-st-val {
  flex-shrink: 0;
  color: #64748b;
}

.sp-st-val b {
  color: #2563eb;
  font-weight: 700;
}

.sp-st-bar {
  display: flex;
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  overflow: hidden;
  gap: 1px;
}

.sp-st-after {
  display: block;
  height: 100%;
  background: #2563eb;
  border-radius: 999px;
}

.sp-st-drop {
  display: block;
  height: 100%;
  background: #cbd5e1;
  border-radius: 999px;
}

.sp-sub {
  font-size: 9.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.dock-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 5px;
  border-top: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  font-size: 10px;
  color: #64748b;
  flex-shrink: 0;
}

.foot-plan {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.foot-plan strong { color: #0f172a; }

.foot-note {
  color: #94a3b8;
  white-space: nowrap;
  flex-shrink: 0;
}

/* 容器自适应：较窄窗口或同时开启右抽屉时自动收敛排版，彻底杜绝溢出碰撞 */
@container sitedock (max-width: 660px) {
  .spatial-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }

  .sp-card {
    padding: 7px 9px;
    gap: 3px;
  }

  .sp-after {
    font-size: 14.5px;
  }

  .sp-after.is-dir {
    font-size: 13.5px;
  }

  .pane-readout {
    display: none;
  }

  .foot-note {
    display: none;
  }
}

@container sitedock (max-width: 480px) {
  .head-plan-pills {
    display: none;
  }

  .compare-map-pane {
    padding: 6px 6px 5px;
  }

  .map-legend-overlay {
    gap: 2px 5px;
    font-size: 8.5px;
  }
}

/* ===== Tab 3：成本与回本交互折线图 ===== */
.econ-chart-panel {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 2px 0;
}

.econ-kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  flex-shrink: 0;
}

.econ-kpi-item {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 4px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: rgba(248, 250, 252, 0.72);
  min-width: 0;
  overflow: hidden;
}

.econ-kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.econ-kpi-label {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.econ-kpi-chip {
  padding: 1px 6px;
  border-radius: 99px;
  background: rgba(15, 23, 42, 0.06);
  color: #475569;
  font-size: 9.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.econ-kpi-chip.is-blue {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}

.econ-kpi-chip.is-gain {
  background: rgba(5, 150, 105, 0.11);
  color: #059669;
}

.econ-kpi-chip.is-amber {
  background: rgba(217, 119, 6, 0.12);
  color: #b45309;
}

.econ-kpi-val-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}

.econ-kpi-val {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
  white-space: nowrap;
}

.econ-kpi-val small {
  margin-left: 2px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
}

.econ-kpi-val.is-blue { color: #2563eb; }
.econ-kpi-val.is-gain { color: #059669; }

.econ-kpi-sub {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.econ-chart-stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 118px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.075);
  background: rgba(255, 255, 255, 0.72);
  padding: 6px 10px 4px;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.econ-svg-wrap {
  position: relative;
  width: 100%;
  flex: 1 1 auto;
  min-height: 92px;
  min-width: 0;
}

.econ-chart-legend {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 10px;
  color: var(--text-muted, #64748b);
  margin-bottom: 2px;
  flex-shrink: 0;
}

.econ-leg-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.econ-leg-line {
  display: inline-block;
  width: 12px;
  height: 2px;
  border-radius: 99px;
}

.econ-leg-line.is-net { background: #2563eb; }
.econ-leg-line.is-rev {
  background: repeating-linear-gradient(90deg, #10b981 0 4px, transparent 4px 7px);
}

.econ-leg-hint {
  margin-left: auto;
  font-size: 10px;
  opacity: 0.78;
}

.econ-line-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.econ-grid-line {
  stroke: rgba(15, 23, 42, 0.07);
  stroke-width: 1;
}

.econ-zero-line {
  stroke: rgba(15, 23, 42, 0.24);
  stroke-width: 1.1;
  stroke-dasharray: 4 3;
}

.econ-axis-label {
  fill: #64748b;
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

.econ-axis-label.is-hovered {
  fill: #2563eb;
  font-weight: 700;
}

.econ-net-path {
  stroke: #2563eb;
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.econ-rev-path {
  stroke: #10b981;
  stroke-width: 1.6;
  stroke-dasharray: 4 3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.econ-hover-guide {
  stroke: rgba(37, 99, 235, 0.35);
  stroke-width: 1.2;
  stroke-dasharray: 3 3;
}

.econ-dot-net {
  fill: #ffffff;
  stroke: #2563eb;
  stroke-width: 2;
  transition: r 0.12s ease;
}

.econ-dot-net.is-hovered {
  fill: #2563eb;
  stroke: #ffffff;
  stroke-width: 2;
}

.econ-dot-rev {
  fill: #10b981;
  stroke: #ffffff;
  stroke-width: 1.2;
  transition: r 0.12s ease;
}

.econ-payback-label {
  fill: #059669;
  font-size: 10px;
  font-weight: 700;
}

.econ-hit-col {
  cursor: crosshair;
}

.econ-tooltip {
  position: absolute;
  top: 4px;
  transform: translateX(10px);
  z-index: 12;
  min-width: 178px;
  padding: 6px 9px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12);
  pointer-events: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 10.5px;
}

.econ-tooltip.is-flip-left {
  transform: translateX(calc(-100% - 10px));
}

.econ-tt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 3px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
  color: #0f172a;
}

.econ-tt-tag {
  padding: 1px 6px;
  border-radius: 99px;
  font-size: 9.5px;
  font-weight: 600;
}

.econ-tt-tag.is-gain {
  background: rgba(5, 150, 105, 0.12);
  color: #059669;
}

.econ-tt-tag.is-pending {
  background: rgba(217, 119, 6, 0.12);
  color: #b45309;
}

.econ-tt-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}

.econ-tt-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  color: #64748b;
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

.econ-tt-cell strong {
  font-size: 11px;
  color: #0f172a;
  font-weight: 700;
}

.econ-tt-cell strong.is-gain { color: #059669; }
.econ-tt-cell strong.is-blue { color: #2563eb; }
.econ-tt-cell strong.is-neg { color: #dc2626; }

:global(:root[data-theme="dark"]) .econ-kpi-item,
:global(:root[data-theme="dark"]) .econ-chart-stage {
  background: rgba(30, 32, 38, 0.72);
  border-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme="dark"]) .econ-grid-line {
  stroke: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme="dark"]) .econ-zero-line {
  stroke: rgba(255, 255, 255, 0.24);
}

:global(:root[data-theme="dark"]) .econ-tooltip {
  background: rgba(24, 26, 31, 0.96);
  border-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
}

:global(:root[data-theme="dark"]) .econ-tt-head,
:global(:root[data-theme="dark"]) .econ-tt-cell strong {
  color: #f4f4f5;
}

:global(:root[data-theme="dark"]) .econ-tt-cell {
  color: #a1a1aa;
}

:global(:root[data-theme="dark"]) .econ-kpi-chip {
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.sp-st-item.is-clickable {
  width: 100%;
  border: none;
  background: transparent;
  padding: 3px 5px;
  margin: -3px -5px;
  border-radius: 7px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.sp-st-item.is-clickable:hover:not(:disabled) {
  background: rgba(37, 99, 235, 0.08);
}

.sp-st-item.is-clickable:hover:not(:disabled) .sp-st-name {
  color: #2563eb;
}

.sp-st-item.is-clickable:disabled {
  cursor: default;
}

@media (max-height: 840px) {
  .site-dock-card {
    height: 262px;
  }

  .site-dock-card.is-data-tab {
    height: 212px;
  }
}
</style>
