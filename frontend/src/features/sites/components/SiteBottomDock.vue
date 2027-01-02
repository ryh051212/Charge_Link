<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { DAY_TYPE_LABELS } from '../../map/models/gridDemand.js'
import { DEFAULT_FINANCE_ASSUMPTIONS } from '../models/sitePostImpact.js'

const FINANCE_UTILIZATION_OPTIONS = [
  { key: 'conservative', label: '保守' },
  { key: 'base', label: '基准' },
  { key: 'optimistic', label: '乐观' },
]

// 五项投资报价（万元）：输入留空恢复 null = 沿用算法估算，填 0 为显式零报价。
const FINANCE_CAPEX_FIELDS = [
  { key: 'equipCostWan', estimateKey: 'equip', label: '充电设备' },
  { key: 'transformerCostWan', estimateKey: 'transformer', label: '箱变配电' },
  { key: 'gridLineCostWan', estimateKey: 'gridLine', label: '10kV外线' },
  { key: 'civilCostWan', estimateKey: 'civil', label: '土建消防' },
  { key: 'landCapexWan', estimateKey: 'land', label: '用地' },
]

const FINANCE_TUNE_PANEL_WIDTH = 388
const FINANCE_TUNE_GAP = 12
const FINANCE_TUNE_MARGIN = 12
const FINANCE_TUNE_FALLBACK_HEIGHT = 352

// 极简浅灰蓝（Minimalism & Swiss Style）底部建后对比看板：
// - 默认紧凑居中窄版，支持顶边、左右边及左上/右上对角自由调节整个面板宽高（双击恢复默认），内部微型图随之自适应放大；
// - 统一使用浅冷灰（建前/基线/容器）+ 清透浅蓝（建后/强调/当前态）双色阶；
// - 提供「片区提效 / 成本回本 / 8 情景」三页。

const props = defineProps({
  planStatus: { type: Object, required: true },
  plans: { type: Array, default: () => [] },
  activePlan: { type: Object, default: null },
  localImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  stationRelief: { type: Object, default: null },
  investment: { type: Object, default: null },
  decisionImpact: { type: Object, default: null },
  preview3dOpen: { type: Boolean, default: false },
  preview3dEnabled: { type: Boolean, default: false },
  dayType: { type: String, default: 'weekday' },
  boundaryGeojson: { type: Object, default: null },
  hexGridGeojson: { type: Object, default: null },
  stations: { type: Array, default: () => [] },
  candidates: { type: Array, default: () => [] },
  maxStations: { type: Number, default: 2 },
  hasRightDrawer: { type: Boolean, default: false },
  inspectedImpact: { type: Object, default: null },
  solverComparison: { type: Object, default: null },
  constraintComparison: { type: Object, default: null },
  annualizedSocialCostCurve: { type: Object, default: null },
  includeOptionalGridLoss: { type: Boolean, default: false },
  exactResult: { type: Object, default: null },
  rejectedCandidates: { type: Array, default: () => [] },
  selectedCandidate: { type: Object, default: null },
  financeAssumptions: { type: Object, default: null },
  eightScenarioCheck: { type: Object, default: null },
  eightScenarioLoading: { type: Boolean, default: false },
  eightScenarioError: { type: String, default: '' },
})

const emit = defineEmits([
  'select-plan',
  'generate-plan',
  'retry-finance',
  'run-eight-scenario-check',
  'change-max-stations',
  'focus-location',
  'open-3d-preview',
  'inspect-impact',
  'update-finance-assumptions',
  'reset-finance-assumptions',
  'toggle-optional-grid-loss',
])

const cardRef = ref(null)
const expanded = ref(false)
const financeTuneOpen = ref(false)
const solverCompareOpen = ref(false)
const capexDetailOpen = ref(false)
const socialCostOpen = ref(false)
const financeTuneBtnRef = ref(null)
const financeTunePanelRef = ref(null)
const financeTuneStyle = ref({})
const activeViewTab = ref('area')

// 整个面板自由调节宽与高（支持顶边调高、左右边调宽、左上/右上角对角同步调宽高，双击还原默认）
const customWidth = ref(null)
const customHeight = ref(null)
const isResizing = ref(false)
let activeResizeCleanup = null

const panelResizeStyle = computed(() => {
  const style = {}
  if (customWidth.value != null) style.width = `${customWidth.value}px`
  if (customHeight.value != null) style.height = `${customHeight.value}px`
  return style
})

function computeSafeDockBounds() {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  // 留出左侧工具栏/右抽屉及安全边距，避免在 1024-1280px 屏宽下越界出屏
  const reservedX = props.hasRightDrawer ? 430 : 120
  const maxW = Math.max(460, Math.min(1080, vw - reservedX))
  const minW = Math.min(480, maxW)
  const maxH = Math.max(280, Math.min(560, vh - 140))
  return { minW, maxW, maxH }
}

function clampCustomSizeToViewport() {
  const { minW, maxW, maxH } = computeSafeDockBounds()
  if (customWidth.value != null) {
    customWidth.value = Math.max(minW, Math.min(maxW, customWidth.value))
  }
  if (customHeight.value != null) {
    customHeight.value = Math.max(224, Math.min(maxH, customHeight.value))
  }
}

function startPanelResize(event, mode = 'n') {
  if (event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  activeResizeCleanup?.()

  const el = cardRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const startX = event.clientX
  const startY = event.clientY
  const startW = customWidth.value ?? Math.round(rect.width)
  const startH = customHeight.value ?? Math.round(rect.height)
  const { minW, maxW, maxH } = computeSafeDockBounds()
  const prevUserSelect = typeof document !== 'undefined' ? document.body.style.userSelect : ''
  if (typeof document !== 'undefined') {
    document.body.style.userSelect = 'none'
  }

  isResizing.value = true

  function onMove(moveEvent) {
    const dx = moveEvent.clientX - startX
    const dy = moveEvent.clientY - startY

    if (mode.includes('n')) {
      customHeight.value = Math.max(224, Math.min(maxH, Math.round(startH - dy)))
    }
    if (mode.includes('e')) {
      // 面板居中定位，横向拖动按 2x 映射让右边缘准确跟随鼠标指针
      customWidth.value = Math.max(minW, Math.min(maxW, Math.round(startW + dx * 2)))
    } else if (mode.includes('w')) {
      customWidth.value = Math.max(minW, Math.min(maxW, Math.round(startW - dx * 2)))
    }
  }

  function onStop() {
    isResizing.value = false
    if (typeof document !== 'undefined') {
      document.body.style.userSelect = prevUserSelect
    }
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onStop)
    window.removeEventListener('pointercancel', onStop)
    window.removeEventListener('blur', onStop)
    activeResizeCleanup = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onStop)
  window.addEventListener('pointercancel', onStop)
  window.addEventListener('blur', onStop)
  activeResizeCleanup = onStop
}

function resetPanelSize() {
  customWidth.value = null
  customHeight.value = null
}

watch(expanded, (isOpen) => {
  if (!isOpen) financeTuneOpen.value = false
  if (!isOpen && props.inspectedImpact) {
    emit('inspect-impact', null)
  }
})

watch(() => props.hasRightDrawer, () => {
  clampCustomSizeToViewport()
})

if (typeof window !== 'undefined') {
  window.addEventListener('resize', clampCustomSizeToViewport)
}

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', clampCustomSizeToViewport)
  }
  detachFinanceTuneListeners()
  activeResizeCleanup?.()
  activeResizeCleanup = null
})

const localSummary = computed(() => props.localImpact?.summary || null)
const hasAddedStations = computed(() => Boolean(props.localImpact?.hasAddedPlan && props.decisionImpact))
const exactComparisonPlan = computed(() => (
  (props.plans || []).find(p => p.isExactMatch) || null
))

const decision = computed(() => props.decisionImpact || null)
const financeDayLabel = computed(() => DAY_TYPE_LABELS[props.dayType] || DAY_TYPE_LABELS.weekday)
const isMultiSitePlan = computed(() => (props.investment?.sites?.length || 0) > 1)
const hasCombinationReturn = computed(() => props.investment?.financeStatus === 'ready')

const stationRows = computed(() => {
  if (decision.value?.neighbors?.list?.length) return decision.value.neighbors.list
  return props.stationRelief?.relievedStations || []
})

// D3-A 财务调参：受控于父级 financeAssumptions，缺省时回落到默认假设。
const financeModel = computed(() => {
  const raw = props.financeAssumptions && typeof props.financeAssumptions === 'object'
    ? props.financeAssumptions
    : {}
  const model = { ...DEFAULT_FINANCE_ASSUMPTIONS }
  for (const key of Object.keys(DEFAULT_FINANCE_ASSUMPTIONS)) {
    if (raw[key] !== undefined) model[key] = raw[key]
  }
  return model
})

const financeAssumptionsCustom = computed(() => {
  const model = financeModel.value
  return Number(model.netServiceMarginYuanPerKwh) !== DEFAULT_FINANCE_ASSUMPTIONS.netServiceMarginYuanPerKwh
    || Number(model.opexRetentionRatio) !== DEFAULT_FINANCE_ASSUMPTIONS.opexRetentionRatio
    || Number(model.discountRatePct) !== DEFAULT_FINANCE_ASSUMPTIONS.discountRatePct
    || (model.utilizationScenario || 'base') !== DEFAULT_FINANCE_ASSUMPTIONS.utilizationScenario
    || model.gridUpgradeExtraWan !== null
    || model.annualRentPerGunWan !== null
    || model.revSharePct !== null
    || FINANCE_CAPEX_FIELDS.some(field => model[field.key] !== null && model[field.key] !== undefined)
})

// 算法原始五项投资估算值，仅用于调参输入框 placeholder 提示。
const financeEstimatedCapex = computed(() => decision.value?.finance?.estimatedCapex || null)

const econIrrLabel = computed(() => {
  const irr = decision.value?.finance?.irrPct
  if (typeof irr !== 'number' || !Number.isFinite(irr)) return '无解'
  return `${irr.toFixed(1)}%`
})

const econBreakEvenLabel = computed(() => {
  const value = decision.value?.finance?.breakEvenDailyKwhPerGun
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1)
  return `${text} 度/枪·天`
})

const financePaybackRangeText = computed(() => {
  const range = decision.value?.finance?.paybackRangeYears
  if (!range || typeof range !== 'object') return '—'
  const fmt = value => (typeof value === 'number' && Number.isFinite(value) ? `${value} 年` : '>10年')
  return `保守 ${fmt(range.conservative)} · 基准 ${fmt(range.base)} · 乐观 ${fmt(range.optimistic)}`
})

function patchFinanceAssumptions(patch) {
  emit('update-finance-assumptions', { ...financeModel.value, ...patch })
}

function updateFinanceNumber(key, event, { scale = 1, allowNull = false } = {}) {
  const raw = String(event?.target?.value ?? '').trim()
  if (allowNull && raw === '') {
    patchFinanceAssumptions({ [key]: null })
    return
  }
  const num = Number(raw)
  if (raw === '' || !Number.isFinite(num)) return
  patchFinanceAssumptions({ [key]: num * scale })
}

function setUtilizationScenario(key) {
  patchFinanceAssumptions({ utilizationScenario: key })
}

function handleResetFinanceAssumptions() {
  emit('reset-finance-assumptions')
}

// 财务调参浮卡锚定在「财务调参」按钮右侧；右侧不足 400px 时贴视口右侧并移到底栏上方，避免遮挡底栏与 KPI 卡片。
function updateFinanceTunePosition() {
  if (typeof window === 'undefined') return
  const btn = financeTuneBtnRef.value
  if (!btn) return
  const rect = btn.getBoundingClientRect()
  const dockRect = cardRef.value?.getBoundingClientRect?.()
  const hasDockRect = dockRect && dockRect.height > 0
  const dockBottom = hasDockRect ? dockRect.bottom : rect.bottom
  const dockTop = hasDockRect ? dockRect.top : rect.top
  const dockRight = hasDockRect ? dockRect.right : rect.right
  const panelHeight = financeTunePanelRef.value?.offsetHeight || FINANCE_TUNE_FALLBACK_HEIGHT
  const vw = window.innerWidth
  const vh = window.innerHeight
  const maxBottom = Math.max(FINANCE_TUNE_MARGIN, vh - panelHeight - FINANCE_TUNE_MARGIN)
  const hasRightSpace = vw - rect.right >= FINANCE_TUNE_PANEL_WIDTH + FINANCE_TUNE_GAP

  if (hasRightSpace) {
    financeTuneStyle.value = {
      width: `${FINANCE_TUNE_PANEL_WIDTH}px`,
      left: `${Math.round(Math.max(rect.right + FINANCE_TUNE_GAP, dockRight + FINANCE_TUNE_GAP))}px`,
      bottom: `${Math.min(Math.max(Math.round(vh - dockBottom), FINANCE_TUNE_MARGIN), maxBottom)}px`,
    }
    return
  }
  financeTuneStyle.value = {
    width: `${FINANCE_TUNE_PANEL_WIDTH}px`,
    right: `${FINANCE_TUNE_MARGIN}px`,
    bottom: `${Math.min(Math.max(Math.round(vh - dockTop + 10), FINANCE_TUNE_MARGIN), maxBottom)}px`,
  }
}

function isFinanceTuneTrigger(target) {
  return Boolean(target?.closest?.('[data-finance-tune-trigger]'))
}

function handleFinanceTunePointerDown(event) {
  const target = event.target
  if (!target || typeof target !== 'object') return
  if (financeTunePanelRef.value?.contains(target)) return
  if (isFinanceTuneTrigger(target)) return
  financeTuneOpen.value = false
}

function handleFinanceTuneKeydown(event) {
  if (event.key !== 'Escape') return
  financeTuneOpen.value = false
  financeTuneBtnRef.value?.focus?.()
}

let financeTuneListenersAttached = false
function attachFinanceTuneListeners() {
  if (typeof document === 'undefined' || financeTuneListenersAttached) return
  document.addEventListener('pointerdown', handleFinanceTunePointerDown, true)
  document.addEventListener('keydown', handleFinanceTuneKeydown)
  window.addEventListener('resize', updateFinanceTunePosition)
  financeTuneListenersAttached = true
}

function detachFinanceTuneListeners() {
  if (typeof document === 'undefined' || !financeTuneListenersAttached) return
  document.removeEventListener('pointerdown', handleFinanceTunePointerDown, true)
  document.removeEventListener('keydown', handleFinanceTuneKeydown)
  window.removeEventListener('resize', updateFinanceTunePosition)
  financeTuneListenersAttached = false
}

function toggleFinanceTune() {
  financeTuneOpen.value = !financeTuneOpen.value
}

watch(financeTuneOpen, async isOpen => {
  if (!isOpen) {
    detachFinanceTuneListeners()
    return
  }
  await nextTick()
  updateFinanceTunePosition()
  attachFinanceTuneListeners()
})

watch(activeViewTab, () => {
  financeTuneOpen.value = false
})

function expandDock(tab = 'area') {
  activeViewTab.value = ['area', 'econ'].includes(tab) ? tab : 'area'
  expanded.value = true
}

const activePlanGapPer10kWan = computed(() => {
  const gained = props.activePlan?.evaluation?.gainedDemand
  const capex = props.investment?.totalCapexWan ?? props.decisionImpact?.finance?.totalCapexWan ?? null
  if (typeof gained !== 'number' || !Number.isFinite(gained) || gained < 0) return null
  if (typeof capex !== 'number' || !Number.isFinite(capex) || capex <= 0) return null
  return Number((gained / capex).toFixed(2))
})

function formatShiftedOwners(owners) {
  if (!Number.isFinite(owners)) return '0.0'
  if (owners > 0 && owners < 0.05) return '<0.1'
  return owners.toFixed(1)
}

function formatNum(value, digits = 1) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return value.toLocaleString('zh-CN', { maximumFractionDigits: digits })
}

function flyToCoords(coordinates, zoom = 16.5) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return
  emit('focus-location', { coordinates, zoom })
}

function focusRelievedStation(station) {
  if (!station) return
  flyToCoords(station.coordinates, 16.6)
  emit('inspect-impact', {
    type: 'station',
    id: station.id,
    title: station.name,
    subtitle: `${station.outcome?.label || '受分流既有站'} · 估算分流 ${formatShiftedOwners(station.shiftedOwners)} 人`,
    coordinates: station.coordinates,
    beforeLoadPct: station.beforeLoadPct ?? 0,
    afterLoadPct: station.afterLoadPct ?? 0,
    loadDropPct: station.loadDropPct ?? 0,
    beforeLoadState: (station.beforeLoadPct ?? 0) >= 80 ? '高负荷/排队' : '常规运行',
    afterLoadState: (station.afterLoadPct ?? 0) >= 80 ? '高负荷' : '负荷平稳',
    beforeQueueMin: station.beforeQueueMin,
    afterQueueMin: station.afterQueueMin,
    queueDropMin: station.queueDropMin,
    overloadRelieved: Boolean(station.overloadRelieved || (station.beforeLoadPct >= 80 && station.afterLoadPct < 80)),
  })
}

// 寻桩与等待两段耗时宽度比例（仅含路网行车 + 站内排队，不假定单车补能时长）
const journeyBars = computed(() => {
  const j = decision.value?.journey
  if (!j) return null
  const scale = Math.max(8, j.beforeTotalMin, j.afterTotalMin)
  const pct = v => `${Math.max(0, Math.min(100, (v / scale) * 100)).toFixed(1)}%`
  return {
    beforeDriveW: pct(j.beforeDrive),
    beforeQueueW: pct(j.beforeQueue),
    afterDriveW: pct(j.afterDrive),
    afterQueueW: pct(j.afterQueue),
  }
})

const MINI_W = 236
const MINI_H = 110
const MINI_PAD = 12
const hoveredMiniStation = ref(null)

// 将建设所在六边形局域网格、拟建新站与受分流周边老站等比例投影到微型 SVG 图
const reliefMiniMap = computed(() => {
  const local = props.localImpact
  if (!local || !Array.isArray(local.localGrids) || local.localGrids.length === 0) return null

  const relievedList = stationRows.value
  const newSites = local.siteSpecs || []
  const points = []

  for (const g of local.localGrids) {
    for (const pt of g.ring || []) {
      if (Array.isArray(pt) && pt.length >= 2) points.push(pt)
    }
  }
  for (const st of relievedList) {
    if (Array.isArray(st.coordinates) && st.coordinates.length >= 2) points.push(st.coordinates)
  }
  for (const s of newSites) {
    if (Array.isArray(s.coordinates) && s.coordinates.length >= 2) points.push(s.coordinates)
  }
  if (points.length === 0) return null

  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const [lng, lat] of points) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
  }
  if (!Number.isFinite(minLng)) return null

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180
  const cosLat = Math.max(0.4, Math.cos(midLatRad))
  const spanX = Math.max(0.004, (maxLng - minLng) * cosLat)
  const spanY = Math.max(0.004, maxLat - minLat)
  const scale = Math.min((MINI_W - MINI_PAD * 2) / spanX, (MINI_H - MINI_PAD * 2) / spanY)
  const offsetX = (MINI_W - spanX * scale) / 2
  const offsetY = (MINI_H - spanY * scale) / 2

  const project = ([lng, lat]) => ({
    x: Number((offsetX + (lng - minLng) * cosLat * scale).toFixed(1)),
    y: Number((offsetY + (maxLat - lat) * scale).toFixed(1)),
  })

  const cells = local.localGrids
    .map(g => {
      if (!Array.isArray(g.ring) || g.ring.length < 3) return null
      const d = g.ring
        .map((pt, i) => {
          const p = project(pt)
          return `${i === 0 ? 'M' : 'L'}${p.x} ${p.y}`
        })
        .join(' ') + ' Z'
      let fill = '#f1f5f9'
      if (g.newlyCovered || (g.reliefPct ?? 0) >= 22) fill = '#bfdbfe'
      else if ((g.reliefPct ?? 0) >= 8) fill = '#dbeafe'
      return {
        gridId: g.gridId,
        d,
        fill,
        isAnchor: Boolean(g.isAnchor),
        centroid: g.centroid,
      }
    })
    .filter(Boolean)

  const pins = newSites
    .map(s => {
      if (!Array.isArray(s.coordinates) || s.coordinates.length < 2) return null
      const p = project(s.coordinates)
      return { id: s.id, code: s.code || '新', name: s.name || s.id, coordinates: s.coordinates, x: p.x, y: p.y }
    })
    .filter(Boolean)

  const primaryPin = pins[0] || null
  const relievedIds = new Set(relievedList.map(s => String(s.id)))
  const bgStations = (props.stations || [])
    .filter(s => {
      if (!s || relievedIds.has(String(s.id)) || s.insideBoundary === false) return false
      const c = s.coordinates || [s.lng, s.lat]
      return Array.isArray(c) && c[0] >= minLng && c[0] <= maxLng && c[1] >= minLat && c[1] <= maxLat
    })
    .slice(0, 32)
    .map(s => {
      const coords = s.coordinates || [s.lng, s.lat]
      const p = project(coords)
      return { id: s.id, name: s.name || '既有充电站', coordinates: coords, x: p.x, y: p.y }
    })

  const relievedNodes = relievedList
    .slice(0, 8)
    .map(st => {
      if (!Array.isArray(st.coordinates) || st.coordinates.length < 2) return null
      const p = project(st.coordinates)
      const destId = st.destinations?.[0]?.id
      const fromPin = (destId && pins.find(pin => pin.id === destId)) || primaryPin
      const dropVal = Math.round(st.loadDropPct ?? 0)
      const isWarn = st.outcome?.key === 'cannibal'
      return {
        station: st,
        id: st.id,
        name: st.name,
        x: p.x,
        y: p.y,
        fromX: fromPin?.x ?? null,
        fromY: fromPin?.y ?? null,
        dropLabel: dropVal > 0 ? `-${dropVal}%` : `${Math.round(st.offloadPct ?? 0)}%`,
        isWarn,
        r: dropVal >= 12 ? 4.4 : 3.5,
      }
    })
    .filter(Boolean)

  return { cells, pins, bgStations, relievedNodes }
})

// 10 年静态与折现 NPV 双线图（紧凑尺寸，单蓝灰阶）
const npvChart = computed(() => {
  const fin = decision.value?.finance
  const series = fin?.npvSeries
  if (!Array.isArray(series) || series.length < 2) return null

  const W = 280
  const H = 114
  const pL = 38
  const pR = 12
  const pT = 14
  const pB = 20
  const plotW = W - pL - pR
  const plotH = H - pT - pB

  const vals = [0, ...series.map(s => s.npvWan), ...series.map(s => s.staticWan)]
  const rawMin = Math.min(...vals)
  const rawMax = Math.max(...vals)
  const span = Math.max(20, rawMax - rawMin)
  const yMin = rawMin - span * 0.12
  const yMax = rawMax + span * 0.14

  const xOf = yr => pL + (yr / 10) * plotW
  const yOf = val => pT + ((yMax - val) / (yMax - yMin)) * plotH

  const npvPath = series.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(pt.year).toFixed(1)} ${yOf(pt.npvWan).toFixed(1)}`).join(' ')
  const staticPath = series.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(pt.year).toFixed(1)} ${yOf(pt.staticWan).toFixed(1)}`).join(' ')
  const zeroY = Number(yOf(0).toFixed(1))
  const pbYear = fin.dynamicPaybackYears
  const pbX = (typeof pbYear === 'number' && pbYear <= 10) ? Number(xOf(pbYear).toFixed(1)) : null

  return {
    W,
    H,
    pL,
    pT,
    plotW,
    plotH,
    zeroY,
    yMaxLabel: `${Math.round(rawMax)}`,
    yMinLabel: `${Math.round(rawMin)}`,
    npvPath,
    staticPath,
    pbX,
    pbYear,
    ticks: [0, 2, 4, 6, 8, 10].map(yr => ({ yr, x: Number(xOf(yr).toFixed(1)) })),
  }
})

// CAPEX 五项统一采用柔和浅蓝—冷灰单色阶（无彩虹色）
const CAPEX_TONES = {
  equip: '#3b82f6',
  transformer: '#60a5fa',
  gridLine: '#93c5fd',
  civil: '#cbd5e1',
  land: '#e2e8f0',
  gridUpgrade: '#bfdbfe',
}

// 按推荐站数 N 变化的「年化综合社会成本（万元/年）」堆叠柱 + 总额折线图 SVG 数据
const socialCostChart = computed(() => {
  const curve = props.annualizedSocialCostCurve
  const pts = Array.isArray(curve?.points) ? curve.points : []
  if (pts.length === 0) return null

  const validTotals = pts
    .map(p => (typeof p.totalAnnualCostWan === 'number' && Number.isFinite(p.totalAnnualCostWan) ? p.totalAnnualCostWan : null))
    .filter(v => v !== null)
  const maxVal = validTotals.length > 0 ? Math.max(...validTotals, 10) * 1.12 : 100

  const W = 320
  const H = 124
  const pL = 36
  const pR = 12
  const pT = 14
  const pB = 22
  const plotW = W - pL - pR
  const plotH = H - pT - pB
  const stepW = plotW / pts.length
  const barW = Math.min(26, stepW * 0.5)
  const yOf = val => pT + plotH - (Math.max(0, val) / maxVal) * plotH

  const columns = []
  const lineNodes = []

  pts.forEach((pt, idx) => {
    const cx = pL + stepW * (idx + 0.5)
    const x = cx - barW / 2
    const items = [
      { key: 'capex', label: '年化固投', val: pt.annualizedCapexWan ?? 0, color: '#2563eb' },
      { key: 'om', label: '年化运维', val: pt.annualOmWan ?? 0, color: '#60a5fa' },
      { key: 'detour', label: '转移耗电', val: pt.annualDetourEnergyWan ?? 0, color: '#f59e0b' },
      { key: 'queue', label: '排队时间', val: pt.annualQueueTimeWan ?? 0, color: '#ef4444' },
    ]
    if (curve.includeOptionalGridLoss) {
      items.push({ key: 'loss', label: '网损粗估', val: pt.annualGridLossWan ?? 0, color: '#94a3b8' })
    }
    let acc = 0
    const segments = []
    for (const seg of items) {
      if (!(seg.val > 0)) continue
      const yTop = yOf(acc + seg.val)
      const yBot = yOf(acc)
      acc += seg.val
      segments.push({
        key: `${pt.n}-${seg.key}`,
        x: Number(x.toFixed(1)),
        y: Number(yTop.toFixed(1)),
        w: Number(barW.toFixed(1)),
        h: Number(Math.max(1, yBot - yTop).toFixed(1)),
        color: seg.color,
        title: `${pt.label} · ${seg.label} ${seg.val.toFixed(1)} 万/年`,
      })
    }

    const total = typeof pt.totalAnnualCostWan === 'number' && Number.isFinite(pt.totalAnnualCostWan)
      ? pt.totalAnnualCostWan
      : null
    if (total !== null) {
      lineNodes.push({
        n: pt.n,
        x: Number(cx.toFixed(1)),
        y: Number(yOf(total).toFixed(1)),
        total,
        isOptimal: Boolean(pt.isOptimal),
        label: pt.label,
      })
    }

    columns.push({
      n: pt.n,
      label: pt.n === 0 ? '0站' : `${pt.n}站`,
      cx: Number(cx.toFixed(1)),
      total,
      isOptimal: Boolean(pt.isOptimal),
      segments,
    })
  })

  const linePath = lineNodes.length >= 2
    ? lineNodes.map((node, i) => `${i === 0 ? 'M' : 'L'}${node.x} ${node.y}`).join(' ')
    : ''

  return {
    W,
    H,
    pL,
    pR,
    pT,
    plotW,
    plotH,
    yMaxLabel: `${Math.round(maxVal)}`,
    yMidLabel: `${Math.round(maxVal / 2)}`,
    yMid: Number((pT + plotH / 2).toFixed(1)),
    yBase: Number((pT + plotH).toFixed(1)),
    columns,
    lineNodes,
    linePath,
    optimalN: curve.optimalN,
    optimalTotalCostWan: curve.optimalTotalCostWan,
    gridLossNote: curve.gridLossNote || '未含真实配网潮流 / 暂不计入',
    includeOptionalGridLoss: Boolean(curve.includeOptionalGridLoss),
  }
})

const constraintCompareSummaryText = computed(() => {
  const cc = props.constraintComparison
  if (!cc) return ''
  const bN = cc.before?.stationCount ?? '—'
  const bCov = cc.before?.coveragePct != null ? `${cc.before.coveragePct}%` : '—'
  const aN = cc.after?.stationCount ?? '—'
  const aCov = cc.after?.coveragePct != null ? `${cc.after.coveragePct}%` : '—'
  const reasonPart = cc.rejectedTotalCount > 0
    ? ` · 淘汰 ${cc.rejectedTotalCount} 处（${cc.reasonCounts.slice(0, 2).map(r => `${r.label}${r.count}`).join('/')}）`
    : ''
  return `约束前 ${bN}站 ${bCov} → 约束后 ${aN}站 ${aCov}${reasonPart}`
})
</script>

<template>
  <!-- 待就绪态 -->
  <section
    v-if="!props.planStatus.hasResult"
    class="floating-site-dock is-pending"
    aria-label="新增选址评估状态"
  >
    <span class="dock-tag">{{ props.planStatus.label }}</span>
    <span class="dock-pending">{{ props.planStatus.message || props.planStatus.detail || '选择候选站点查看建后对比' }}</span>
  </section>

  <!-- 形态 A（默认收起）：紧凑窄版 44px 居中胶囊 -->
  <section
    v-else-if="!expanded"
    class="floating-site-dock"
    aria-label="新增选址建后对比摘要"
  >
    <span class="dock-tag">{{ props.activePlan?.shortLabel || props.planStatus.label }}</span>

    <div v-if="decision" class="dock-summary-strip">
      <span class="ds-item is-accent">缩短 {{ decision.journey.savedTotalMin }}分</span>
      <span class="ds-sep" aria-hidden="true">·</span>
      <span class="ds-item">
        <template v-if="decision.neighbors.cannibalCount > 0">存量分流 {{ decision.flows.cannibalPct }}%</template>
        <template v-else-if="decision.neighbors.revivedCount > 0">减压 {{ decision.neighbors.revivedCount }} 过载站</template>
        <template v-else-if="stationRows.length > 0">影响 {{ stationRows.length }} 邻站</template>
        <template v-else>补盲为主</template>
      </span>
      <span class="ds-sep" aria-hidden="true">·</span>
      <span class="ds-item">
        {{ decision.finance.totalCapexWan }}万 / {{ decision.finance.dynamicPaybackYears != null ? `${decision.finance.dynamicPaybackYears}年` : '>10年' }}
      </span>
    </div>
    <span v-else class="dock-pending">现状基线 · 选站查看对比</span>

    <div class="dock-actions">
      <button
        type="button"
        class="dock-btn is-3d"
        :class="{ 'is-active': props.preview3dOpen }"
        :aria-pressed="props.preview3dOpen"
        :disabled="!props.preview3dEnabled"
        :title="props.preview3dEnabled ? (props.preview3dOpen ? '关闭 3D 局部勘探' : '打开 3D 局部勘探小界面') : '请先选择候选位置'"
        @click="emit('open-3d-preview')"
      >
        <span>{{ props.preview3dOpen ? '关 3D' : '3D 勘探' }}</span>
      </button>

      <button
        type="button"
        class="dock-btn is-expand"
        @click="expandDock('area')"
      >
        <span>详情</span>
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </button>
    </div>
  </section>

  <!-- 形态 B（展开）：支持全方向自由调节大小的居中窄版两页对比面板 -->
  <section
    v-else
    ref="cardRef"
    class="site-dock-card"
    :class="{
      'is-resizing': isResizing,
      'has-right-drawer': props.hasRightDrawer,
    }"
    :style="panelResizeStyle"
    aria-label="新增选址建后对比面板"
  >
    <!-- 顶部、左侧、右侧及左上/右上角全方向调大小热区（双击恢复默认尺寸） -->
    <div
      class="top-resize-strip"
      role="separator"
      aria-orientation="horizontal"
      aria-label="拖动调整底部对比面板高度，双击恢复默认"
      title="拖动调整面板高度（双击恢复默认）"
      @pointerdown="startPanelResize($event, 'n')"
      @dblclick="resetPanelSize"
    >
      <span class="top-resize-pill"></span>
    </div>
    <div
      class="edge-resize-handle is-left"
      title="拖动调整面板宽度（双击恢复默认）"
      @pointerdown="startPanelResize($event, 'w')"
      @dblclick="resetPanelSize"
    ></div>
    <div
      class="edge-resize-handle is-right"
      title="拖动调整面板宽度（双击恢复默认）"
      @pointerdown="startPanelResize($event, 'e')"
      @dblclick="resetPanelSize"
    ></div>
    <div
      class="corner-resize-handle is-nw"
      title="拖动同时调整面板宽高（双击恢复默认）"
      @pointerdown="startPanelResize($event, 'nw')"
      @dblclick="resetPanelSize"
    ></div>
    <div
      class="corner-resize-handle is-ne"
      title="拖动同时调整面板宽高（双击恢复默认）"
      @pointerdown="startPanelResize($event, 'ne')"
      @dblclick="resetPanelSize"
    ></div>

    <header class="dock-head">
      <div class="view-tab-seg" role="tablist" aria-label="对比维度切换">
        <button
          type="button"
          role="tab"
          class="view-tab-btn"
          :class="{ 'is-active': activeViewTab === 'area' }"
          :aria-selected="activeViewTab === 'area'"
          @click="activeViewTab = 'area'"
        >
          建后与分流
        </button>
        <button
          type="button"
          role="tab"
          class="view-tab-btn"
          :class="{ 'is-active': activeViewTab === 'econ' }"
          :aria-selected="activeViewTab === 'econ'"
          @click="activeViewTab = 'econ'"
        >
          成本回本
        </button>
      </div>

      <div class="head-right">
        <button
          type="button"
          class="mini-action is-3d"
          :class="{ 'is-active': props.preview3dOpen }"
          :aria-pressed="props.preview3dOpen"
          :disabled="!props.preview3dEnabled && !props.localImpact?.anchorCoords"
          @click="emit('open-3d-preview')"
        >
          {{ props.preview3dOpen ? '关 3D' : '3D 勘探' }}
        </button>
        <button type="button" class="mini-action" @click="emit('generate-plan')">
          寻优
        </button>
        <button
          type="button"
          class="mini-action is-collapse"
          title="收起面板"
          @click="expanded = false"
        >
          <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>
    </header>

    <div class="dock-context-line">
      <label class="dock-plan-control">
        <span class="sr-only">选择建设方案</span>
        <select :value="props.activePlan?.key" @change="emit('select-plan', $event.target.value)">
          <option v-for="plan in props.plans" :key="plan.key" :value="plan.key">
            {{ plan.selectedIds.length > 1 ? `组合 ${plan.shortLabel}` : plan.shortLabel }}{{ plan.hasExcluded ? ' · 待调整' : '' }}
          </option>
        </select>
      </label>
      <span v-if="decision?.verdict" class="verdict-badge" :class="{ 'is-warn': decision.verdict.tone === 'danger' }">
        {{ decision.verdict.grade }} · {{ decision.verdict.label }}
      </span>
      <span
        v-if="props.constraintComparison && constraintCompareSummaryText"
        class="exact-gap-pill is-constraint-diff"
        :class="{ 'is-filtered': props.constraintComparison.rejectedTotalCount > 0 }"
        :title="`生效约束：${props.constraintComparison.constraintLabels.join(' / ')}`"
      >
        {{ constraintCompareSummaryText }}
      </span>
      <span v-else-if="props.rejectedCandidates.length > 0" class="exact-gap-pill is-filtered">
        约束淘汰 {{ props.rejectedCandidates.length }} 站
      </span>
      <button
        v-if="hasAddedStations || props.solverComparison"
        type="button"
        class="exact-gap-pill is-fold-toggle"
        :class="{ 'is-open': solverCompareOpen }"
        :aria-expanded="solverCompareOpen"
        @click="solverCompareOpen = !solverCompareOpen"
      >
        算法对照 {{ solverCompareOpen ? '▴' : '▾' }}
      </button>
    </div>

    <!-- 折叠态求解算法与扩展学术指标对照（默认收起，避免主视图堆叠） -->
    <div v-if="solverCompareOpen" class="dock-solver-drawer" aria-label="求解算法对比与扩展指标">
      <button
        v-if="exactComparisonPlan && props.solverComparison && props.solverComparison.exactProvenOptimal && !props.solverComparison.isGreedyOptimal && exactComparisonPlan.key !== props.activePlan?.key"
        type="button"
        class="exact-gap-pill is-better"
        title="点击切换至分支定界全局精确最优方案对比"
        @click="emit('select-plan', exactComparisonPlan.key)"
      >
        精确最优 +{{ props.solverComparison.optimalityGapRatePct }}% · 切换
      </button>
      <span
        v-else-if="props.solverComparison?.boundedCapacity || props.solverComparison?.exactProvenOptimal === false"
        class="exact-gap-pill"
        title="有限容量模式当前返回贪心可行解，未进行分支定界全局最优证明"
      >
        有限容量 · 贪心可行解
      </span>
      <span
        v-else-if="props.solverComparison?.isGreedyOptimal"
        class="exact-gap-pill is-optimal"
        title="当前约束下贪心结果已达分支定界全局最优"
      >
        ✓ 全局最优
      </span>
      <span
        v-if="hasAddedStations"
        class="exact-gap-pill"
        title="辅助指标：每万元估算投资可消减的需求缺口量（辆/时段·万）；缺成本时标「待核」"
      >
        每万减缺 {{ activePlanGapPer10kWan != null ? `${activePlanGapPer10kWan.toFixed(2)} 辆` : '待核' }}
      </span>
      <span v-if="props.spatialImpact" class="exact-gap-pill">
        空间公平 Gini {{ props.spatialImpact.beforeGini ?? '—' }}→{{ props.spatialImpact.afterGini ?? '—' }}
      </span>
    </div>

    <!-- Tab 1：片区提效（行车+排队耗时对比 + 2项核心指标 + 具体老站/网格来源明细） -->
    <div v-if="activeViewTab === 'area'" class="dock-tab-body">
      <div v-if="hasAddedStations && decision && journeyBars" class="two-col-grid">
        <div class="col-main">
          <div class="surface-box">
            <div class="box-head">
              <span>寻桩与等待耗时</span>
              <strong class="accent-val">缩短 {{ decision.journey.savedTotalMin }} 分</strong>
            </div>

            <div class="journey-line">
              <span class="jl-tag">建前</span>
              <div class="jl-track">
                <span class="jl-seg is-s1" :style="{ width: journeyBars.beforeDriveW }" :title="`路网行车 ${decision.journey.beforeDrive}分`"></span>
                <span class="jl-seg is-s2" :style="{ width: journeyBars.beforeQueueW }" :title="`站内排队 ${decision.journey.beforeQueue}分`"></span>
              </div>
              <span class="jl-val">{{ decision.journey.beforeTotalMin }}分</span>
            </div>

            <div class="journey-line">
              <span class="jl-tag is-after">建后</span>
              <div class="jl-track">
                <span class="jl-seg is-b1" :style="{ width: journeyBars.afterDriveW }" :title="`路网行车 ${decision.journey.afterDrive}分`"></span>
                <span class="jl-seg is-b2" :style="{ width: journeyBars.afterQueueW }" :title="`站内排队 ${decision.journey.afterQueue}分`"></span>
              </div>
              <strong class="jl-val is-after">{{ decision.journey.afterTotalMin }}分</strong>
            </div>

            <div class="subtle-legend">
              <span><i class="dot is-b1"></i>行车 {{ decision.journey.beforeDrive }}→{{ decision.journey.afterDrive }}分</span>
              <span><i class="dot is-b2"></i>排队 {{ decision.journey.beforeQueue }}→{{ decision.journey.afterQueue }}分</span>
            </div>
          </div>

          <div class="kpi-strip is-1">
            <div class="kpi-cell">
              <span class="kc-label">局域服务/日</span>
              <strong class="kc-val">{{ localSummary?.servedVehiclesBefore ?? '—' }}→<em>{{ localSummary?.servedVehiclesAfter ?? '—' }}辆</em></strong>
            </div>
          </div>
        </div>

        <div class="col-side surface-box">
          <div class="box-head">
            <span>对其他站的影响</span>
            <span class="box-meta">
              <template v-if="stationRows.length > 0">
                {{ stationRows.length }} 座 · 点击定位
              </template>
              <template v-else>
                无显著老站分流
              </template>
            </span>
          </div>

          <div v-if="stationRows.length > 0" class="relief-impact-list">
            <button
              v-for="st in stationRows.slice(0, 4)"
              :key="`ri-${st.id}`"
              type="button"
              class="relief-impact-row"
              :class="{ 'is-cannibal': st.outcome?.key === 'cannibal' }"
              @mouseenter="hoveredMiniStation = st"
              @mouseleave="hoveredMiniStation = null"
              @click="focusRelievedStation(st)"
            >
              <span class="ri-main">
                <span class="ri-name">{{ st.name }}</span>
                <span class="ri-sub">
                  负荷 {{ st.beforeLoadPct != null ? `${Math.round(st.beforeLoadPct)}%` : '—' }} → {{ st.afterLoadPct != null ? `${Math.round(st.afterLoadPct)}%` : '—' }}
                </span>
              </span>
              <span class="ri-delta">
                <strong class="ri-drop" :class="{ 'is-warn': st.outcome?.key === 'cannibal' }">
                  {{ st.loadDropPct != null ? `-${Math.round(st.loadDropPct)}%` : '—' }}
                </strong>
                <span class="ri-queue">
                  {{ st.queueDropMin > 0 ? `排队 -${st.queueDropMin}分` : (st.outcome?.key === 'cannibal' ? '低负荷分流' : '免排队') }}
                </span>
              </span>
            </button>
          </div>
          <p v-else class="relief-impact-empty">
            以本区补盲提速为主，无直接 10 分钟共享需求格的老站分流。
          </p>
        </div>
      </div>
      <p v-else class="dock-empty-state" role="status">当前为现状基线，请在上方下拉或左侧选站查看建后对比。</p>
    </div>

    <!-- Tab 2：成本回本（单蓝灰阶 CAPEX 条 + 自适应 10 年折现 NPV 线） -->
    <div v-else-if="activeViewTab === 'econ'" class="dock-tab-body econ-tab-body">
      <template v-if="hasAddedStations && decision">
      <div class="two-col-grid">
        <div class="col-main">
          <div class="kpi-strip is-5">
            <div class="kpi-cell">
              <span class="kc-label">CAPEX 总投</span>
              <strong class="kc-val"><em>{{ decision.finance.totalCapexWan }}万</em></strong>
            </div>
            <div class="kpi-cell">
              <span class="kc-label">动态回本</span>
              <strong class="kc-val">{{ decision.finance.dynamicPaybackYears != null ? `${decision.finance.dynamicPaybackYears}年` : '>10年' }}</strong>
            </div>
            <div class="kpi-cell">
              <span class="kc-label">10年 NPV</span>
              <strong class="kc-val" :class="{ 'is-warn-txt': decision.finance.npv10Wan < 0 }">
                {{ decision.finance.npv10Wan >= 0 ? '+' : '' }}{{ decision.finance.npv10Wan }}万
              </strong>
            </div>
            <div class="kpi-cell is-half">
              <span class="kc-label">10年 IRR</span>
              <strong class="kc-val" :class="{ 'is-warn-txt': decision.finance.irrPct == null }">{{ econIrrLabel }}</strong>
            </div>
            <div class="kpi-cell is-half">
              <span class="kc-label">盈亏平衡</span>
              <strong class="kc-val">{{ econBreakEvenLabel }}</strong>
            </div>
          </div>

          <div class="surface-box capex-box">
            <button
              type="button"
              class="box-head capex-fold-head"
              :aria-expanded="capexDetailOpen"
              @click="capexDetailOpen = !capexDetailOpen"
            >
              <span>五项投资细目 ({{ decision.landModeLabel }})</span>
              <span class="box-meta">{{ decision.nearestSubstation ? `外线 ${decision.nearestSubstation.distKm}km` : '参考外线' }} · {{ capexDetailOpen ? '收起' : '展开' }}</span>
            </button>
            <template v-if="capexDetailOpen">
              <div class="capex-bar" aria-hidden="true">
                <span
                  v-for="item in decision.finance.capexItems"
                  :key="item.key"
                  :style="{
                    width: `${decision.finance.totalCapexWan > 0 ? (item.valueWan / decision.finance.totalCapexWan) * 100 : 0}%`,
                    background: CAPEX_TONES[item.key],
                  }"
                  :title="`${item.label} ${item.valueWan} 万元`"
                ></span>
              </div>
              <div class="subtle-legend">
                <span v-for="item in decision.finance.capexItems" :key="`lg-${item.key}`">
                  <i class="dot" :style="{ background: CAPEX_TONES[item.key] }"></i>{{ item.label.replace(/\(.+\)/, '') }} {{ item.valueWan }}万
                </span>
              </div>
            </template>
            <div v-if="isMultiSitePlan" class="box-foot">
              <template v-if="hasCombinationReturn">
                {{ financeDayLabel }}组合：补盲 {{ formatNum(props.investment.infillStarts) }} 次 · 分流 {{ formatNum(props.investment.divertedStarts) }} 次
              </template>
              <template v-else-if="props.investment?.financeStatus === 'failed'">
                全天路网读取失败，<button type="button" class="retry-link" @click="emit('retry-finance')">重试</button>
              </template>
              <template v-else-if="props.investment?.financeStatus === 'loading'">
                正在同步全天路网与网格需求…
              </template>
            </div>
          </div>
        </div>

        <div class="col-side surface-box">
          <div class="box-head">
            <span>10 年累计现金流</span>
            <span class="econ-head-tools">
              <span class="box-meta">{{ decision.finance.sessionKwhBasis }}kWh/次</span>
              <button
                ref="financeTuneBtnRef"
                type="button"
                class="finance-tune-btn"
                :class="{ 'is-open': financeTuneOpen, 'is-custom': financeAssumptionsCustom }"
                data-finance-tune-trigger
                :aria-expanded="financeTuneOpen"
                @click="toggleFinanceTune"
              >
                财务调参
                <i v-if="financeAssumptionsCustom" class="tune-dot" aria-hidden="true"></i>
              </button>
            </span>
          </div>
          <svg
            v-if="npvChart"
            class="npv-svg"
            :viewBox="`0 0 ${npvChart.W} ${npvChart.H}`"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label="10年静态与折现净现金流曲线"
          >
            <line
              :x1="npvChart.pL"
              :y1="npvChart.zeroY"
              :x2="npvChart.pL + npvChart.plotW"
              :y2="npvChart.zeroY"
              stroke="#cbd5e1"
              stroke-dasharray="3 3"
            />
            <text :x="npvChart.pL - 5" :y="npvChart.zeroY + 3.5" text-anchor="end" class="npv-axis">0</text>
            <text :x="npvChart.pL - 5" :y="npvChart.pT + 5" text-anchor="end" class="npv-axis">{{ npvChart.yMaxLabel }}</text>
            <text :x="npvChart.pL - 5" :y="npvChart.pT + npvChart.plotH" text-anchor="end" class="npv-axis">{{ npvChart.yMinLabel }}</text>

            <path :d="npvChart.staticPath" fill="none" stroke="#94a3b8" stroke-width="1.4" stroke-dasharray="4 3" />
            <path :d="npvChart.npvPath" fill="none" stroke="#2563eb" stroke-width="2.2" />

            <g v-if="npvChart.pbX !== null">
              <circle :cx="npvChart.pbX" :cy="npvChart.zeroY" r="3.8" fill="#2563eb" stroke="#ffffff" stroke-width="1.5" />
              <text :x="npvChart.pbX" :y="npvChart.zeroY - 7" text-anchor="middle" class="npv-pb">Y{{ npvChart.pbYear }}</text>
            </g>

            <text
              v-for="tk in npvChart.ticks"
              :key="`tk-${tk.yr}`"
              :x="tk.x"
              :y="npvChart.H - 4"
              text-anchor="middle"
              class="npv-axis"
            >
              Y{{ tk.yr }}
            </text>
          </svg>
          <div class="box-foot">实线折现 NPV · 虚线静态 · 首年净收 {{ decision.finance.annualNetY1Wan }}万</div>
        </div>
      </div>

      <!-- 可折叠：按推荐站数 N 变化的「年化综合社会成本（万元/年）」权衡曲线（默认收起，保持主界面清爽） -->
      <div v-if="socialCostChart" class="surface-box social-cost-fold">
        <button
          type="button"
          class="box-head capex-fold-head"
          :aria-expanded="socialCostOpen"
          @click="socialCostOpen = !socialCostOpen"
        >
          <span>年化综合社会成本权衡（按站数 N · 万元/年）</span>
          <span class="box-meta">
            <template v-if="socialCostChart.optimalN != null">
              最优建 {{ socialCostChart.optimalN }} 站 · {{ socialCostChart.optimalTotalCostWan }}万/年 ·
            </template>
            {{ socialCostOpen ? '收起' : '展开' }}
          </span>
        </button>

        <div v-if="socialCostOpen" class="social-cost-body">
          <div class="social-cost-chart-row">
            <svg
              class="social-cost-svg"
              :viewBox="`0 0 ${socialCostChart.W} ${socialCostChart.H}`"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label="按推荐站数 N 变化的年化综合社会成本堆叠与总额折线图"
            >
              <line
                :x1="socialCostChart.pL"
                :y1="socialCostChart.yMid"
                :x2="socialCostChart.pL + socialCostChart.plotW"
                :y2="socialCostChart.yMid"
                stroke="#e2e8f0"
                stroke-dasharray="3 3"
              />
              <line
                :x1="socialCostChart.pL"
                :y1="socialCostChart.yBase"
                :x2="socialCostChart.pL + socialCostChart.plotW"
                :y2="socialCostChart.yBase"
                stroke="#cbd5e1"
              />
              <text :x="socialCostChart.pL - 5" :y="socialCostChart.pT + 4" text-anchor="end" class="npv-axis">{{ socialCostChart.yMaxLabel }}</text>
              <text :x="socialCostChart.pL - 5" :y="socialCostChart.yMid + 3" text-anchor="end" class="npv-axis">{{ socialCostChart.yMidLabel }}</text>
              <text :x="socialCostChart.pL - 5" :y="socialCostChart.yBase + 3" text-anchor="end" class="npv-axis">0</text>

              <g v-for="col in socialCostChart.columns" :key="`sc-col-${col.n}`">
                <rect
                  v-for="seg in col.segments"
                  :key="seg.key"
                  :x="seg.x"
                  :y="seg.y"
                  :width="seg.w"
                  :height="seg.h"
                  :fill="seg.color"
                  opacity="0.86"
                  rx="1"
                >
                  <title>{{ seg.title }}</title>
                </rect>
                <text
                  :x="col.cx"
                  :y="socialCostChart.H - 5"
                  text-anchor="middle"
                  class="npv-axis"
                  :class="{ 'is-opt-axis': col.isOptimal }"
                >
                  {{ col.label }}
                </text>
              </g>

              <path
                v-if="socialCostChart.linePath"
                :d="socialCostChart.linePath"
                fill="none"
                stroke="#0f172a"
                stroke-width="1.8"
                class="social-total-line"
              />
              <g v-for="node in socialCostChart.lineNodes" :key="`sc-dot-${node.n}`">
                <circle
                  :cx="node.x"
                  :cy="node.y"
                  :r="node.isOptimal ? 4 : 2.8"
                  :fill="node.isOptimal ? '#16a34a' : '#0f172a'"
                  stroke="#ffffff"
                  stroke-width="1.2"
                >
                  <title>{{ node.label }}：综合总成本 {{ node.total.toFixed(1) }} 万元/年</title>
                </circle>
              </g>
            </svg>

            <div class="social-cost-side">
              <div class="subtle-legend is-stack">
                <span><i class="dot" style="background:#2563eb"></i>年化固定投资</span>
                <span><i class="dot" style="background:#60a5fa"></i>年化运维</span>
                <span><i class="dot" style="background:#f59e0b"></i>用户转移耗电</span>
                <span><i class="dot" style="background:#ef4444"></i>排队时间成本</span>
                <span v-if="socialCostChart.includeOptionalGridLoss"><i class="dot" style="background:#94a3b8"></i>网损粗估</span>
              </div>

              <label class="grid-loss-toggle">
                <input
                  type="checkbox"
                  :checked="props.includeOptionalGridLoss"
                  @change="emit('toggle-optional-grid-loss', $event.target.checked)"
                />
                <span>含网损粗估（可选）</span>
              </label>
              <p class="grid-loss-note">{{ socialCostChart.gridLossNote }}</p>
            </div>
          </div>
        </div>
      </div>
      </template>
      <p v-else class="dock-empty-state" role="status">选择新增方案后查看投资构成与 10 年折现回本测算。</p>
    </div>
  </section>

  <!-- 财务与投资调参：Teleport 到 body 的宽方形浮卡，锚定在「财务调参」按钮右侧不遮挡底栏 -->
  <Teleport to="body">
    <div
      v-if="expanded && financeTuneOpen && hasAddedStations && decision"
      ref="financeTunePanelRef"
      class="finance-tune-panel"
      :style="financeTuneStyle"
      role="dialog"
      aria-label="财务与投资调参"
    >
      <header class="ftp-head">
        <span class="ftp-title">财务与投资调参</span>
        <span class="ftp-head-actions">
          <button
            type="button"
            class="ft-reset-btn"
            :disabled="!financeAssumptionsCustom"
            @click="handleResetFinanceAssumptions"
          >
            恢复默认
          </button>
          <button
            type="button"
            class="ftp-close-btn"
            aria-label="关闭财务与投资调参"
            @click="financeTuneOpen = false"
          >
            ×
          </button>
        </span>
      </header>

      <section class="ftp-section">
        <div class="ftp-section-head">五项投资（万，留空用估算）</div>
        <div class="ftp-grid ftp-capex-grid">
          <label v-for="field in FINANCE_CAPEX_FIELDS" :key="field.key" class="ft-item">
            <span class="ft-label">{{ field.label }}</span>
            <input
              type="number"
              class="ft-input"
              step="1"
              min="0"
              :placeholder="financeEstimatedCapex && financeEstimatedCapex[field.estimateKey] != null ? String(financeEstimatedCapex[field.estimateKey]) : '估算'"
              :value="financeModel[field.key] ?? ''"
              @change="updateFinanceNumber(field.key, $event, { allowNull: true })"
            />
          </label>
        </div>
      </section>

      <section class="ftp-section">
        <div class="ftp-section-head">收益与折现</div>
        <div class="ftp-grid ftp-revenue-grid">
          <div class="ft-item ft-seg">
            <span class="ft-label">利用率</span>
            <div class="ft-seg-group" role="group" aria-label="利用率情景">
              <button
                v-for="opt in FINANCE_UTILIZATION_OPTIONS"
                :key="opt.key"
                type="button"
                class="ft-seg-btn"
                :class="{ 'is-active': financeModel.utilizationScenario === opt.key }"
                :aria-pressed="financeModel.utilizationScenario === opt.key"
                @click="setUtilizationScenario(opt.key)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
          <label class="ft-item">
            <span class="ft-label">净服务费(元/度)</span>
            <input
              type="number"
              class="ft-input"
              step="0.01"
              min="0"
              :value="financeModel.netServiceMarginYuanPerKwh"
              @change="updateFinanceNumber('netServiceMarginYuanPerKwh', $event)"
            />
          </label>
          <label class="ft-item">
            <span class="ft-label">折现率(%)</span>
            <input
              type="number"
              class="ft-input"
              step="0.5"
              min="0"
              :value="financeModel.discountRatePct"
              @change="updateFinanceNumber('discountRatePct', $event)"
            />
          </label>
          <label class="ft-item">
            <span class="ft-label">运维留存(%)</span>
            <input
              type="number"
              class="ft-input"
              step="5"
              min="10"
              :value="Math.round(Number(financeModel.opexRetentionRatio) * 100)"
              @change="updateFinanceNumber('opexRetentionRatio', $event, { scale: 0.01 })"
            />
          </label>
          <label class="ft-item">
            <span class="ft-label">增容附加(万)</span>
            <input
              type="number"
              class="ft-input"
              step="1"
              min="0"
              placeholder="未附加"
              :value="financeModel.gridUpgradeExtraWan ?? ''"
              @change="updateFinanceNumber('gridUpgradeExtraWan', $event, { allowNull: true })"
            />
          </label>
        </div>
      </section>

      <div class="ft-range">{{ financePaybackRangeText }}</div>
    </div>
  </Teleport>
</template>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  border: 0;
}

/* ===== 形态 A：窄版 44px 居中极简悬浮条 ===== */
.floating-site-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 22;
  height: 44px;
  max-width: min(560px, calc(100% - 400px));
  padding: 5px 8px 5px 10px;
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  gap: 8px;
}

.dock-tag {
  padding: 3px 8px;
  border-radius: 6px;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.dock-pending {
  color: #64748b;
  font-size: 11.5px;
  white-space: nowrap;
}

.dock-summary-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ds-item.is-accent {
  color: #1d4ed8;
  font-weight: 700;
}

.ds-sep {
  color: #cbd5e1;
}

.dock-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-left: 8px;
  padding-left: 10px;
  border-left: 1px solid rgba(148, 163, 184, 0.24);
  flex-shrink: 0;
}

.dock-btn {
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid rgba(24, 24, 27, 0.11);
  background: rgba(255, 255, 255, 0.78);
  color: #334155;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 150ms var(--ease-out), border-color 150ms var(--ease-out), color 150ms var(--ease-out), transform 140ms var(--ease-out);
}

.dock-btn svg {
  width: 12px;
  height: 12px;
}

.dock-btn:hover:not(:disabled) {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.dock-btn.is-curtain.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.dock-btn.is-expand {
  background: #eff6ff;
  border-color: #dbeafe;
  color: #1d4ed8;
}

.dock-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dock-btn:focus-visible,
.view-tab-btn:focus-visible,
.mini-action:focus-visible {
  outline: 2px solid #3b82f6;
  outline-offset: 1px;
}

/* ===== 形态 B：收窄居中精炼评估卡（不再拉通屏） ===== */
.site-dock-card {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  width: min(628px, calc(100% - 400px));
  height: 304px;
  z-index: 23;
  border-radius: 14px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  box-shadow: 0 10px 30px rgba(15, 23, 42, 0.1);
  padding: 4px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  overflow: hidden;
  transition: left 0.18s ease, width 0.18s ease, height 0.16s ease;
}

.site-dock-card.has-right-drawer {
  left: calc(50% - 62px);
  width: min(588px, calc(100% - 710px));
}

.site-dock-card.is-resizing {
  user-select: none;
  border-color: #93c5fd;
  transition: none;
}

.top-resize-strip {
  height: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: ns-resize;
  flex-shrink: 0;
}

.top-resize-pill {
  width: 30px;
  height: 3px;
  border-radius: 999px;
  background: #cbd5e1;
}

.top-resize-strip:hover .top-resize-pill {
  background: #60a5fa;
}

.edge-resize-handle {
  position: absolute;
  top: 14px;
  bottom: 14px;
  width: 6px;
  cursor: ew-resize;
  z-index: 6;
}
.edge-resize-handle.is-left { left: 0; }
.edge-resize-handle.is-right { right: 0; }

.corner-resize-handle {
  position: absolute;
  top: 0;
  width: 14px;
  height: 14px;
  z-index: 7;
}
.corner-resize-handle.is-nw {
  left: 0;
  cursor: nwse-resize;
}
.corner-resize-handle.is-ne {
  right: 0;
  cursor: nesw-resize;
}
.corner-resize-handle::after {
  content: '';
  position: absolute;
  top: 4px;
  width: 6px;
  height: 6px;
  border-top: 1.5px solid #cbd5e1;
  transition: border-color 0.15s ease;
}
.corner-resize-handle.is-nw::after {
  left: 4px;
  border-left: 1.5px solid #cbd5e1;
  border-top-left-radius: 2px;
}
.corner-resize-handle.is-ne::after {
  right: 4px;
  border-right: 1.5px solid #cbd5e1;
  border-top-right-radius: 2px;
}
.corner-resize-handle:hover::after {
  border-color: #3b82f6;
}

.dock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.view-tab-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: #f1f5f9;
}

.view-tab-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.view-tab-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.head-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.mini-action {
  height: 25px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.mini-action:hover:not(:disabled) {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.mini-action.is-curtain.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.mini-action.is-collapse svg {
  width: 11px;
  height: 11px;
}

.mini-action:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dock-context-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 7px;
  font-size: 11px;
  color: #64748b;
  min-width: 0;
  flex-shrink: 0;
}

.dock-plan-control select {
  max-width: 158px;
  height: 24px;
  padding: 0 6px;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  background: #f8fafc;
  color: #0f172a;
  font-size: 11px;
  font-weight: 600;
}

.verdict-badge {
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(37, 99, 235, 0.09);
  color: #1d4ed8;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.verdict-badge.is-warn {
  background: #f1f5f9;
  color: #334155;
  border: 1px solid #cbd5e1;
}

.exact-gap-pill {
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  border: 1px solid transparent;
}

.exact-gap-pill.is-optimal {
  background: rgba(16, 185, 129, 0.1);
  color: #047857;
  border-color: rgba(16, 185, 129, 0.24);
}

.exact-gap-pill.is-better {
  background: rgba(59, 130, 246, 0.12);
  color: #1d4ed8;
  border-color: rgba(59, 130, 246, 0.28);
  cursor: pointer;
}

.exact-gap-pill.is-better:hover {
  background: rgba(59, 130, 246, 0.2);
}

.exact-gap-pill.is-filtered {
  background: rgba(245, 158, 11, 0.12);
  color: #b45309;
  border-color: rgba(245, 158, 11, 0.26);
}

.dock-tab-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  padding-right: 2px;
}

.dock-tab-body.is-scroll {
  overflow-y: auto;
}

.two-col-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
  gap: 8px;
  flex: 0 0 auto;
  min-height: 0;
}

.econ-tab-body .two-col-grid {
  align-items: stretch;
}

.col-main {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-height: 0;
}

.col-side {
  justify-content: space-between;
}

.surface-box {
  border-radius: 10px;
  border: 1px solid rgba(24, 24, 27, 0.06);
  background: rgba(241, 245, 249, 0.56);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.box-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: #334155;
}

.accent-val {
  color: #2563eb;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.box-meta {
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
}

.box-foot {
  font-size: 10.5px;
  color: #64748b;
  padding-top: 4px;
  border-top: 1px dashed #e2e8f0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 旅程单蓝灰阶堆叠条 */
.journey-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}

.jl-tag {
  width: 26px;
  color: #64748b;
  font-weight: 600;
  flex-shrink: 0;
}
.jl-tag.is-after { color: #2563eb; }

.jl-track {
  flex: 1;
  height: 11px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
  display: flex;
}

.jl-seg { height: 100%; }
/* 建前：柔和冷灰两阶（行车 + 排队） */
.jl-seg.is-s1 { background: #64748b; }
.jl-seg.is-s2 { background: #cbd5e1; }
/* 建后：清透浅蓝两阶（行车 + 排队） */
.jl-seg.is-b1 { background: #2563eb; }
.jl-seg.is-b2 { background: #93c5fd; }

.jl-val {
  width: 36px;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: #475569;
}
.jl-val.is-after { color: #1d4ed8; }

.subtle-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 10.5px;
  color: #64748b;
}

.subtle-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  display: inline-block;
}
.dot.is-b1 { background: #2563eb; }
.dot.is-b2 { background: #93c5fd; }

/* 紧凑 KPI（支持 2 列与 3 列） */
.kpi-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.kpi-strip.is-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

/* 成本回本页 5 项核心指标：首行 3 项主指标，次行 2 项财务投决指标（IRR / 盈亏平衡） */
.kpi-strip.is-5 {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

.kpi-strip.is-5 .kpi-cell {
  grid-column: span 2;
}

.kpi-strip.is-5 .kpi-cell.is-half {
  grid-column: span 3;
}

.kpi-cell {
  border-radius: 9px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  padding: 5px 8px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.kc-label {
  font-size: 10.5px;
  color: #64748b;
  white-space: nowrap;
}

.kc-val {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  color: #0f172a;
  white-space: nowrap;
}

.kc-val em {
  font-style: normal;
  color: #2563eb;
}

.is-warn-txt {
  color: #475569;
  text-decoration: underline dotted #94a3b8;
}

/* 对其他站的影响：精简老站负荷与排队前后列表 */
.relief-impact-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow-y: auto;
  min-height: 0;
}

.relief-impact-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 7px;
  border: 1px solid #e2e8f0;
  background: #ffffff;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.relief-impact-row:hover {
  border-color: #10b981;
  background: #ecfdf5;
}

.relief-impact-row.is-cannibal:hover {
  border-color: #94a3b8;
  background: #f8fafc;
}

.ri-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.ri-name {
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ri-sub {
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.ri-delta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  gap: 1px;
}

.ri-drop {
  font-size: 11.5px;
  font-weight: 700;
  color: #047857;
}

.ri-drop.is-warn {
  color: #64748b;
}

.ri-queue {
  font-size: 10px;
  color: #64748b;
  white-space: nowrap;
}

.relief-impact-empty {
  margin: 0;
  padding: 12px 10px;
  border-radius: 7px;
  border: 1px dashed #cbd5e1;
  background: #f8fafc;
  font-size: 11px;
  color: #64748b;
  line-height: 1.5;
}

:global(:root[data-theme="dark"]) .relief-impact-row {
  background: rgba(15, 23, 42, 0.5);
  border-color: rgba(148, 163, 184, 0.22);
}

:global(:root[data-theme="dark"]) .relief-impact-row:hover {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(52, 211, 153, 0.45);
}

:global(:root[data-theme="dark"]) .ri-name {
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .ri-sub,
:global(:root[data-theme="dark"]) .ri-queue,
:global(:root[data-theme="dark"]) .relief-impact-empty {
  color: #94a3b8;
}

:global(:root[data-theme="dark"]) .ri-drop {
  color: #34d399;
}

:global(:root[data-theme="dark"]) .relief-impact-empty {
  background: rgba(15, 23, 42, 0.35);
  border-color: rgba(148, 163, 184, 0.24);
}

/* 周边站点分流微型图（浅灰蓝单色阶，随面板自由调节宽高同步放大） */
.mini-map-wrap {
  flex: 1;
  min-height: 98px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.mini-map-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.mm-hex {
  cursor: pointer;
}

.mm-station-node {
  cursor: pointer;
}

.mm-drop-label {
  font-size: 8.5px;
  font-weight: 700;
  fill: #1d4ed8;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.9);
  stroke-width: 2.2px;
}

.mm-drop-label.is-warn {
  fill: #475569;
}

.mm-pin-label {
  font-size: 8.5px;
  font-weight: 700;
  fill: #0f172a;
  paint-order: stroke;
  stroke: rgba(255, 255, 255, 0.92);
  stroke-width: 2.2px;
}

.dot.is-hex-gain {
  background: #bfdbfe;
  border: 1px solid #93c5fd;
}

/* 成本与回本 */
.capex-box {
  flex: 1;
  justify-content: center;
}

.capex-fold-head {
  width: 100%;
  border: none;
  background: transparent;
  padding: 0;
  cursor: pointer;
  color: inherit;
  text-align: left;
}

.dock-solver-drawer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 12px 2px;
}

.exact-gap-pill.is-fold-toggle {
  cursor: pointer;
  background: rgba(15, 23, 42, 0.04);
}

.exact-gap-pill.is-fold-toggle.is-open {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}

.dock-btn.is-3d.is-active,
.mini-action.is-3d.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.capex-bar {
  height: 9px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  background: #e2e8f0;
}

.retry-link {
  border: none;
  background: transparent;
  color: #2563eb;
  font-weight: 600;
  cursor: pointer;
  padding: 0;
  text-decoration: underline;
}

.npv-svg {
  width: 100%;
  flex: 1;
  min-height: 106px;
  display: block;
}

.npv-axis {
  font-size: 9.5px;
  fill: #64748b;
}

.npv-pb {
  font-size: 10px;
  font-weight: 700;
  fill: #2563eb;
}

.dock-empty-state {
  margin: auto;
  font-size: 11.5px;
  color: #64748b;
}

/* ===== 暗黑模式（统一适配 :root[data-theme="dark"]，保持深灰 + 浅蓝单色克制） ===== */
:global(:root[data-theme="dark"]) .floating-site-dock,
:global(:root[data-theme="dark"]) .site-dock-card {
  background: rgba(15, 23, 42, 0.9);
  border-color: rgba(148, 163, 184, 0.2);
}

:global(:root[data-theme="dark"]) .dock-tag,
:global(:root[data-theme="dark"]) .verdict-badge,
:global(:root[data-theme="dark"]) .dock-btn.is-expand {
  background: rgba(59, 130, 246, 0.18);
  border-color: rgba(96, 165, 250, 0.28);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .surface-box,
:global(:root[data-theme="dark"]) .kpi-cell,
:global(:root[data-theme="dark"]) .dock-btn,
:global(:root[data-theme="dark"]) .mini-action,
:global(:root[data-theme="dark"]) .dock-plan-control select,
:global(:root[data-theme="dark"]) .mini-map-wrap {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(148, 163, 184, 0.18);
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .mm-hex {
  opacity: 0.72;
}

:global(:root[data-theme="dark"]) .mm-drop-label,
:global(:root[data-theme="dark"]) .mm-pin-label {
  fill: #e2e8f0;
  stroke: rgba(15, 23, 42, 0.9);
}

:global(:root[data-theme="dark"]) .view-tab-seg {
  background: rgba(30, 41, 59, 0.9);
}

:global(:root[data-theme="dark"]) .view-tab-btn.is-active {
  background: rgba(51, 65, 85, 0.95);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .kc-val,
:global(:root[data-theme="dark"]) .box-head,
:global(:root[data-theme="dark"]) .dock-summary-strip {
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .accent-val,
:global(:root[data-theme="dark"]) .ds-item.is-accent,
:global(:root[data-theme="dark"]) .kc-val em,
:global(:root[data-theme="dark"]) .jl-tag.is-after,
:global(:root[data-theme="dark"]) .jl-val.is-after {
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .jl-track,
:global(:root[data-theme="dark"]) .capex-bar {
  background: rgba(51, 65, 85, 0.8);
}

:global(:root[data-theme="dark"]) .exact-gap-pill.is-optimal {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
  border-color: rgba(16, 185, 129, 0.32);
}

:global(:root[data-theme="dark"]) .exact-gap-pill.is-better {
  background: rgba(59, 130, 246, 0.2);
  color: #93c5fd;
  border-color: rgba(96, 165, 250, 0.34);
}

:global(:root[data-theme="dark"]) .exact-gap-pill.is-filtered {
  background: rgba(245, 158, 11, 0.18);
  color: #fcd34d;
  border-color: rgba(245, 158, 11, 0.32);
}

/* ===== D3-A 成本回本页财务调参（默认折叠，展开为紧凑浮层） ===== */
.econ-tab-body {
  position: relative;
}

.econ-head-tools {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.finance-tune-btn {
  position: relative;
  height: 21px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
  background: #ffffff;
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.finance-tune-btn:hover {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.finance-tune-btn.is-open,
.finance-tune-btn.is-custom {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
}

.tune-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #2563eb;
  display: inline-block;
  flex-shrink: 0;
}

.finance-tune-panel {
  position: fixed;
  z-index: 1200;
  box-sizing: border-box;
  border-radius: 12px;
  border: 1px solid #dbeafe;
  background: rgba(255, 255, 255, 0.98);
  box-shadow: 0 14px 34px rgba(15, 23, 42, 0.16);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ftp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ftp-title {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
}

.ftp-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ftp-close-btn {
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #64748b;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.ftp-close-btn:hover {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.ftp-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
}

.ftp-section-head {
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
}

.ftp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
  align-items: end;
}

.ftp-grid .ft-item {
  min-width: 0;
}

.ftp-grid .ft-input {
  width: 100%;
  height: 25px;
}

.ftp-revenue-grid .ft-seg {
  grid-column: 1 / -1;
}

.ftp-revenue-grid .ft-seg-group {
  width: fit-content;
}

.ft-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 6px;
}

.ft-item {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
}

.ft-label {
  font-size: 9.5px;
  color: #64748b;
  white-space: nowrap;
}

.ft-input {
  width: 68px;
  height: 22px;
  padding: 0 5px;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #0f172a;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  box-sizing: border-box;
}

.ft-input:focus-visible,
.ft-seg-btn:focus-visible,
.finance-tune-btn:focus-visible,
.ft-reset-btn:focus-visible,
.ftp-close-btn:focus-visible {
  outline: 2px solid #3b82f6;
  outline-offset: 1px;
}

.ft-seg-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: #f1f5f9;
  height: 22px;
  box-sizing: border-box;
}

.ft-seg-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.ft-seg-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.ft-reset-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.ft-reset-btn:hover:not(:disabled) {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.ft-reset-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ft-range {
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

:global(:root[data-theme="dark"]) .finance-tune-panel {
  background: rgba(15, 23, 42, 0.97);
  border-color: rgba(96, 165, 250, 0.3);
}

:global(:root[data-theme="dark"]) .ftp-title {
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .ftp-section {
  border-top-color: rgba(148, 163, 184, 0.2);
}

:global(:root[data-theme="dark"]) .ftp-section-head {
  color: #cbd5e1;
}

:global(:root[data-theme="dark"]) .finance-tune-btn,
:global(:root[data-theme="dark"]) .ft-input,
:global(:root[data-theme="dark"]) .ft-reset-btn,
:global(:root[data-theme="dark"]) .ftp-close-btn {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(148, 163, 184, 0.18);
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .finance-tune-btn:hover,
:global(:root[data-theme="dark"]) .finance-tune-btn.is-open,
:global(:root[data-theme="dark"]) .finance-tune-btn.is-custom {
  background: rgba(59, 130, 246, 0.18);
  border-color: rgba(96, 165, 250, 0.34);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .ft-seg-group {
  background: rgba(15, 23, 42, 0.56);
}

:global(:root[data-theme="dark"]) .ft-seg-btn {
  color: #94a3b8;
}

:global(:root[data-theme="dark"]) .ft-seg-btn.is-active {
  background: rgba(51, 65, 85, 0.95);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .ft-label,
:global(:root[data-theme="dark"]) .ft-range {
  color: #94a3b8;
}

@media (prefers-reduced-motion: reduce) {
  .site-dock-card,
  .dock-btn,
  .mini-action,
  .view-tab-btn {
    transition: none;
  }
}

.scenarios-check-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scenarios-check-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary, #475569);
}

.scenarios-check-summary strong {
  color: #b45309;
  font-weight: 700;
}

.scenarios-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.scenario-cell {
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 8px;
  padding: 6px 8px;
  background: rgba(248, 250, 252, 0.78);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.scenario-cell.is-weakest {
  border-color: rgba(217, 119, 6, 0.55);
  background: rgba(254, 243, 199, 0.52);
}

.scenario-cell.is-pending {
  opacity: 0.65;
}

.sc-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.sc-weak-tag {
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(217, 119, 6, 0.16);
  color: #b45309;
  font-size: 9.5px;
  font-weight: 700;
}

.sc-metrics {
  display: flex;
  align-items: baseline;
  gap: 5px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.sc-metrics strong {
  font-size: 12.5px;
  color: var(--text-primary, #0f172a);
}

.sc-gain {
  color: #059669;
  font-weight: 600;
}

.sc-gap,
.sc-metrics.is-muted {
  color: var(--text-muted, #64748b);
  font-size: 10px;
}

:global(:root[data-theme="dark"]) .scenario-cell {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(148, 163, 184, 0.18);
}

:global(:root[data-theme="dark"]) .scenario-cell.is-weakest {
  background: rgba(180, 83, 9, 0.22);
  border-color: rgba(245, 158, 11, 0.55);
}

:global(:root[data-theme="dark"]) .scenarios-check-summary strong,
:global(:root[data-theme="dark"]) .sc-weak-tag {
  color: #fbbf24;
}

/* 约束前 vs 约束后摘要与可折叠年化综合社会成本曲线 */
.exact-gap-pill.is-constraint-diff {
  max-width: 340px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.social-cost-fold {
  margin-top: 0;
  flex: 0 0 auto;
}

.social-cost-body {
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.social-cost-chart-row {
  display: grid;
  grid-template-columns: minmax(0, 1.55fr) minmax(132px, 0.95fr);
  gap: 10px;
  align-items: center;
}

.social-cost-svg {
  width: 100%;
  height: auto;
  display: block;
}

.social-cost-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.subtle-legend.is-stack {
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.grid-loss-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
  cursor: pointer;
}

.grid-loss-toggle input {
  margin: 0;
  accent-color: #2563eb;
}

.grid-loss-note {
  margin: 0;
  font-size: 10px;
  line-height: 1.35;
  color: var(--text-muted, #64748b);
}

.npv-axis.is-opt-axis {
  fill: #15803d;
  font-weight: 700;
}

:global(:root[data-theme="dark"]) .social-cost-body {
  border-top-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme="dark"]) .social-total-line {
  stroke: #e2e8f0;
}

:global(:root[data-theme="dark"]) .grid-loss-toggle {
  color: #cbd5e1;
}

:global(:root[data-theme="dark"]) .grid-loss-note {
  color: #94a3b8;
}

:global(:root[data-theme="dark"]) .npv-axis.is-opt-axis {
  fill: #4ade80;
}
</style>
