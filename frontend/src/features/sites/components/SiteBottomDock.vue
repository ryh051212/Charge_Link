<script setup>
import ReliabilitySensitivity from './ReliabilitySensitivity.vue'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { DAY_TYPE_LABELS } from '../../map/models/gridDemand.js'
import {
  buildBudgetSensitivity,
  buildStationCountSensitivity,
  buildThresholdSensitivity,
} from '../models/siteSensitivity.js'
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
// - 提供「片区提效 / 成本回本 / L5 敏感性」三页，L5 锚定当前所选站点或组合方案实时重算。

const props = defineProps({
  planStatus: { type: Object, required: true },
  plans: { type: Array, default: () => [] },
  activePlan: { type: Object, default: null },
  localImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  stationRelief: { type: Object, default: null },
  investment: { type: Object, default: null },
  decisionImpact: { type: Object, default: null },
  curtainOpen: { type: Boolean, default: false },
  curtainEnabled: { type: Boolean, default: false },
  dayType: { type: String, default: 'weekday' },
  boundaryGeojson: { type: Object, default: null },
  hexGridGeojson: { type: Object, default: null },
  stations: { type: Array, default: () => [] },
  candidates: { type: Array, default: () => [] },
  maxStations: { type: Number, default: 2 },
  hasRightDrawer: { type: Boolean, default: false },
  inspectedImpact: { type: Object, default: null },
  solverComparison: { type: Object, default: null },
  exactResult: { type: Object, default: null },
  rejectedCandidates: { type: Array, default: () => [] },
  sensitivityInput: { type: Object, default: null },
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
  'toggle-curtain',
  'update-finance-assumptions',
  'reset-finance-assumptions',
])

const cardRef = ref(null)
const expanded = ref(false)
const financeTuneOpen = ref(false)
const financeTuneBtnRef = ref(null)
const financeTunePanelRef = ref(null)
const financeTuneStyle = ref({})
const activeViewTab = ref('area')
const sensitivityDimension = ref('stations') // 'stations' | 'threshold' | 'budget'
const hoveredSensitivityIdx = ref(null)

// 锚定当前所选站点或方案：点击不同候选站/方案时，L5 三个维度立即围绕该目标重算
const sensitivityAnchor = computed(() => {
  const planIds = Array.isArray(props.activePlan?.selectedIds)
    ? props.activePlan.selectedIds.filter(Boolean)
    : []
  const fallbackId = props.selectedCandidate?.id && props.selectedCandidate?.feasible !== false
    ? String(props.selectedCandidate.id)
    : ''
  const ids = planIds.length > 0 ? planIds : (fallbackId ? [fallbackId] : [])

  const candById = new Map((props.candidates || []).map(c => [String(c.id), c]))
  const names = ids
    .map(id => {
      const c = candById.get(String(id))
      return c?.shortName || c?.name || String(id)
    })
    .filter(Boolean)
  const shortCodes = ids
    .map(id => {
      const c = candById.get(String(id))
      return c?.code || c?.shortName || String(id)
    })
    .filter(Boolean)

  let label = '全区寻优'
  let compactLabel = '全区'
  if (names.length === 1) {
    label = names[0]
    compactLabel = shortCodes[0]
  } else if (names.length > 1) {
    label = `${names.slice(0, 2).join(' + ')}${names.length > 2 ? ` 等${names.length}站` : ''}`
    compactLabel = `${shortCodes.slice(0, 2).join('+')}${shortCodes.length > 2 ? `等${shortCodes.length}站` : ''}`
  }

  return {
    ids,
    label,
    compactLabel,
    isAnchored: ids.length > 0,
  }
})

// L5 敏感性三维度实时计算（锚定当前选中站点/方案）
const stationSensitivity = computed(() => {
  if (!props.sensitivityInput) return null
  return buildStationCountSensitivity({
    ...props.sensitivityInput,
    maxK: 5,
    thresholdMinutes: props.sensitivityInput.thresholdMinutes ?? 10,
    anchoredCandidateIds: sensitivityAnchor.value.ids,
    anchoredLabel: sensitivityAnchor.value.label,
  })
})

const thresholdSensitivity = computed(() => {
  if (!props.sensitivityInput) return null
  return buildThresholdSensitivity({
    ...props.sensitivityInput,
    maxStations: Math.max(1, Math.min(5, props.maxStations || 3)),
    anchoredCandidateIds: sensitivityAnchor.value.ids,
    anchoredLabel: sensitivityAnchor.value.label,
  })
})

const budgetSensitivity = computed(() => {
  if (!props.sensitivityInput) return null
  return buildBudgetSensitivity({
    ...props.sensitivityInput,
    maxStations: 5,
    thresholdMinutes: props.sensitivityInput.thresholdMinutes ?? 10,
    anchoredCandidateIds: sensitivityAnchor.value.ids,
    anchoredLabel: sensitivityAnchor.value.label,
  })
})

const activeSensitivity = computed(() => {
  if (sensitivityDimension.value === 'threshold') return thresholdSensitivity.value
  if (sensitivityDimension.value === 'budget') return budgetSensitivity.value
  return stationSensitivity.value
})

const sensitivityTargetMeta = computed(() => {
  const shortTag = sensitivityAnchor.value.compactLabel
  const fullLabel = sensitivityAnchor.value.label
  if (sensitivityDimension.value === 'threshold') {
    return {
      title: sensitivityAnchor.value.isAnchored ? `${shortTag} · 车程敏感性` : '车程敏感性',
      fullTitle: sensitivityAnchor.value.isAnchored ? `当前所选：${fullLabel}` : '全区寻优',
    }
  }
  if (sensitivityDimension.value === 'budget') {
    return {
      title: sensitivityAnchor.value.isAnchored ? `${shortTag} · 预算敏感性` : '预算敏感性',
      fullTitle: sensitivityAnchor.value.isAnchored ? `锚定：${fullLabel}` : '全区寻优',
    }
  }
  return {
    title: sensitivityAnchor.value.isAnchored ? `${shortTag} · 站数敏感性` : '站数敏感性',
    fullTitle: sensitivityAnchor.value.isAnchored ? `锚定：${fullLabel}` : '全区寻优',
  }
})

// L5 右侧只呈现 3 项最关键的决策读数（克制信息密度、留白清晰）
const sensitivitySummaryRows = computed(() => {
  const model = activeSensitivity.value
  if (!model) return []

  if (model.dimension === 'stations') {
    const cur = model.currentPoint || model.points?.[1] || null
    const knee = model.kneePoint || null
    return [
      {
        label: '当前覆盖',
        value: cur?.coveragePct != null ? `${cur.coveragePct}%` : '—',
        delta: cur?.cumulativeGainPct > 0 ? `+${cur.cumulativeGainPct} 百分点` : '无净增',
        accent: true,
      },
      {
        label: '建议建站',
        value: model.kneeK != null ? `${model.kneeK} 站` : '—',
        delta: knee?.coveragePct != null ? `可达 ${knee.coveragePct}%` : '已饱和',
        accent: false,
      },
      {
        label: '预计投入',
        value: knee?.cumulativeCapexWan != null ? `${knee.cumulativeCapexWan} 万` : '—',
        delta: knee?.blindClearedCount != null ? `清盲 ${knee.blindClearedCount} 格` : '—',
        accent: false,
      },
    ]
  }

  if (model.dimension === 'threshold') {
    const t10 = model.defaultPoint
    const peak = model.peakPoint
    return [
      {
        label: '10 分覆盖',
        value: t10?.coveragePct != null ? `${t10.coveragePct}%` : '—',
        delta: t10?.marginalGainPct > 0 ? `+${t10.marginalGainPct} 百分点` : '无净增',
        accent: true,
      },
      {
        label: '最敏感标准',
        value: peak ? `${peak.thresholdMinutes} 分钟` : '—',
        delta: peak?.marginalGainPct > 0 ? `净增 +${peak.marginalGainPct} 百分点` : '增益平稳',
        accent: false,
      },
      {
        label: '峰值清盲',
        value: peak ? `${peak.blindClearedCount} 格` : '—',
        delta: peak?.baselineCoveragePct != null ? `建前 ${peak.baselineCoveragePct}%` : '—',
        accent: false,
      },
    ]
  }

  const best = model.bestEffPoint
  return [
    {
      label: '推荐预算',
      value: best ? `${best.budgetWan} 万` : '—',
      delta: best ? `可建 ${best.selectedCount} 站` : '—',
      accent: true,
    },
    {
      label: '建后覆盖',
      value: best?.coveragePct != null ? `${best.coveragePct}%` : '—',
      delta: best ? `清盲 ${best.blindClearedCount} 格` : '—',
      accent: false,
    },
    {
      label: '资金效率',
      value: best?.gainPer100Wan != null ? `+${best.gainPer100Wan} pp` : '—',
      delta: '每百万元百分点',
      accent: false,
    },
  ]
})

// 精炼的一句话结论（避免过长折行堆砌）
const sensitivityShortConclusion = computed(() => {
  const model = activeSensitivity.value
  if (!model) return ''
  if (model.dimension === 'stations') {
    const cur = model.currentPoint || model.points?.[1]
    const knee = model.kneePoint
    if (!cur || !knee) return '当前片区覆盖已基本饱和。'
    if (knee.k > cur.k) {
      return `继续补建至 ${knee.k} 站可达拐点 ${knee.coveragePct}%，后续收益趋缓`
    }
    return `当前所选已达性价比拐点（${cur.coveragePct}%），无需盲目加站`
  }
  if (model.dimension === 'threshold') {
    const peak = model.peakPoint
    return peak
      ? `${peak.thresholdMinutes} 分钟标准下补盲拉动最大（+${peak.marginalGainPct} 个百分点）`
      : '不同车程标准下覆盖变化平稳'
  }
  const best = model.bestEffPoint
  return best
    ? `预算 ${best.budgetWan} 万时投入产出比最高（可建 ${best.selectedCount} 站）`
    : '当前预算区间暂无更优增补方案'
})

const sensitivityChart = computed(() => {
  const model = activeSensitivity.value
  const pts = model?.points || []
  if (pts.length < 2) return null
  const W = 280
  const H = 116
  const padL = 32
  const padR = 14
  const padT = 18
  const padB = 22
  const plotW = W - padL - padR
  const plotH = H - padT - padB

  const covVals = pts
    .flatMap(p => [p.coveragePct, p.baselineCoveragePct])
    .filter(v => typeof v === 'number' && Number.isFinite(v))
  const rawMin = covVals.length ? Math.min(...covVals) : 0
  const rawMax = covVals.length ? Math.max(...covVals) : 100
  const minCov = Math.max(0, Math.floor((rawMin - 4) / 5) * 5)
  const maxCov = Math.min(100, Math.max(minCov + 10, Math.ceil((rawMax + 4) / 5) * 5))
  const midCov = Math.round((minCov + maxCov) / 2)

  const xAt = idx => padL + (pts.length === 1 ? plotW / 2 : (idx / (pts.length - 1)) * plotW)
  const yCov = val => padT + plotH - ((val - minCov) / (maxCov - minCov)) * plotH

  const nodes = pts.map((p, idx) => {
    const covVal = typeof p.coveragePct === 'number' ? p.coveragePct : minCov
    const baseVal = typeof p.baselineCoveragePct === 'number' ? p.baselineCoveragePct : null
    const cx = Number(xAt(idx).toFixed(1))
    const cy = Number(yCov(covVal).toFixed(1))
    const baseCy = baseVal !== null ? Number(yCov(baseVal).toFixed(1)) : null
    return {
      ...p,
      idx,
      cx,
      cy,
      baseCy,
    }
  })

  const linePath = nodes.map((n, idx) => `${idx === 0 ? 'M' : 'L'}${n.cx} ${n.cy}`).join(' ')
  const bottomY = Number((padT + plotH).toFixed(1))
  const areaPath = `${linePath} L${nodes[nodes.length - 1].cx} ${bottomY} L${nodes[0].cx} ${bottomY} Z`
  const hasBaselineLine = model.dimension === 'threshold' && nodes.every(n => n.baseCy !== null)
  const baselinePath = hasBaselineLine
    ? nodes.map((n, idx) => `${idx === 0 ? 'M' : 'L'}${n.cx} ${n.baseCy}`).join(' ')
    : ''

  return {
    W,
    H,
    padL,
    padT,
    plotW,
    plotH,
    bottomY,
    midY: Number(yCov(midCov).toFixed(1)),
    minCov,
    midCov,
    maxCov,
    linePath,
    areaPath,
    baselinePath,
    hasBaselineLine,
    nodes,
  }
})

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

function openFinanceTune() {
  financeTuneOpen.value = true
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
  activeViewTab.value = ['area', 'econ', 'sensitivity', 'reliability', 'scenarios'].includes(tab) ? tab : 'area'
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
      <span class="ds-item is-accent">省 -{{ decision.journey.savedTotalMin }}分</span>
      <span class="ds-sep" aria-hidden="true">·</span>
      <span class="ds-item">
        <template v-if="decision.neighbors.cannibalCount > 0">存量分流 {{ decision.flows.cannibalPct }}%</template>
        <template v-else-if="decision.neighbors.revivedCount > 0">解压 {{ decision.neighbors.revivedCount }} 过载站</template>
        <template v-else>健康占比 {{ decision.flows.healthyTotalPct }}%</template>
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
        class="dock-btn is-curtain"
        :class="{ 'is-active': props.curtainOpen }"
        :disabled="!props.curtainEnabled"
        :title="props.curtainEnabled ? '开启或关闭主地图建前/建后卷帘对比' : '请先选择新增建设方案'"
        @click="emit('toggle-curtain')"
      >
        <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
          <path d="M7 2v10M4.5 5 2.5 7l2 2M9.5 5l2 2-2 2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>{{ props.curtainOpen ? '退卷帘' : '卷帘' }}</span>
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
          片区提效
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
        <button
          type="button"
          role="tab"
          class="view-tab-btn"
          :class="{ 'is-active': activeViewTab === 'sensitivity' }"
          :aria-selected="activeViewTab === 'sensitivity'"
          @click="activeViewTab = 'sensitivity'"
        >
          L5 敏感性
        </button>
        <button type="button" role="tab" class="view-tab-btn"
          :class="{ 'is-active': activeViewTab === 'reliability' }"
          :aria-selected="activeViewTab === 'reliability'"
          @click="activeViewTab = 'reliability'">
          L5 可靠度
        </button>
        <button type="button" role="tab" class="view-tab-btn"
          :class="{ 'is-active': activeViewTab === 'scenarios' }"
          :aria-selected="activeViewTab === 'scenarios'"
          @click="activeViewTab = 'scenarios'; if (!props.eightScenarioCheck?.isComplete && !props.eightScenarioLoading) emit('run-eight-scenario-check')">
          8 情景
        </button>
      </div>

      <div class="head-right">
        <button
          type="button"
          class="mini-action is-curtain"
          :class="{ 'is-active': props.curtainOpen }"
          :disabled="!props.curtainEnabled"
          @click="emit('toggle-curtain')"
        >
          {{ props.curtainOpen ? '退卷帘' : '主图卷帘' }}
        </button>
        <button
          type="button"
          class="mini-action"
          :disabled="!props.localImpact?.anchorCoords"
          @click="emit('open-3d-preview')"
        >
          3D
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
      <span v-if="props.rejectedCandidates.length > 0" class="exact-gap-pill is-filtered">
        约束筛 {{ props.rejectedCandidates.length }} 站
      </span>
      <span
        v-if="hasAddedStations"
        class="exact-gap-pill"
        title="辅助指标：每万元估算投资可消减的需求缺口量（辆/时段·万）；缺成本时标「待核」"
      >
        每万减缺 {{ activePlanGapPer10kWan != null ? `${activePlanGapPer10kWan.toFixed(2)} 辆` : '待核' }}
      </span>
    </div>

    <!-- Tab 1：片区提效（行车+排队耗时对比 + 2项核心指标 + 具体老站/网格来源明细） -->
    <div v-if="activeViewTab === 'area'" class="dock-tab-body">
      <div v-if="hasAddedStations && decision && journeyBars" class="two-col-grid">
        <div class="col-main">
          <div class="surface-box">
            <div class="box-head">
              <span>寻桩与等待耗时</span>
              <strong class="accent-val">省 -{{ decision.journey.savedTotalMin }} 分</strong>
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

          <div class="kpi-strip is-2">
            <div class="kpi-cell">
              <span class="kc-label">局域服务/日</span>
              <strong class="kc-val">{{ localSummary?.servedVehiclesBefore ?? '—' }}→<em>{{ localSummary?.servedVehiclesAfter ?? '—' }}辆</em></strong>
            </div>
            <div class="kpi-cell">
              <span class="kc-label">空间公平 Gini</span>
              <strong class="kc-val">{{ props.spatialImpact?.beforeGini ?? '—' }}→<em>{{ props.spatialImpact?.afterGini ?? '—' }}</em></strong>
            </div>
          </div>
        </div>

        <div class="col-side surface-box">
          <div class="box-head">
            <span>周边站点分流影响</span>
            <span class="box-meta">
              <template v-if="hoveredMiniStation">
                {{ hoveredMiniStation.name }} · {{ hoveredMiniStation.beforeLoadPct?.toFixed(0) }}→{{ hoveredMiniStation.afterLoadPct?.toFixed(0) }}%
              </template>
              <template v-else-if="reliefMiniMap?.relievedNodes?.length">
                分流 {{ reliefMiniMap.relievedNodes.length }} 站 · 点击定位
              </template>
              <template v-else>
                以本区补盲提速为主
              </template>
            </span>
          </div>

          <div class="mini-map-wrap" @mouseleave="hoveredMiniStation = null">
            <svg
              v-if="reliefMiniMap"
              class="mini-map-svg"
              :viewBox="`0 0 ${MINI_W} ${MINI_H}`"
              preserveAspectRatio="xMidYMid meet"
              role="img"
              aria-label="新增站点对周边既有站分流影响微型图"
            >
              <!-- 局域六边形底格（浅冷灰 + 淡蓝提速格，点击 flyTo 该网格） -->
              <path
                v-for="cell in reliefMiniMap.cells"
                :key="`mc-${cell.gridId}`"
                :d="cell.d"
                :fill="cell.fill"
                :stroke="cell.isAnchor ? '#3b82f6' : '#e2e8f0'"
                :stroke-width="cell.isAnchor ? 1.3 : 0.7"
                class="mm-hex"
                @click.stop="flyToCoords(cell.centroid, 15.8)"
              >
                <title>网格 {{ cell.gridId }}（点击定位）</title>
              </path>

              <!-- 未受分流既有站极淡灰点（点击也可直接 flyTo 定位） -->
              <circle
                v-for="bs in reliefMiniMap.bgStations"
                :key="`mb-${bs.id}`"
                :cx="bs.x"
                :cy="bs.y"
                r="2.1"
                fill="#cbd5e1"
                class="mm-station-node"
                @click.stop="flyToCoords(bs.coordinates, 16.5)"
              >
                <title>{{ bs.name }}（点击飞往定位）</title>
              </circle>

              <!-- 拟建站 → 受分流老站连线与节点（点击直接 flyTo 并联动右抽屉） -->
              <g
                v-for="node in reliefMiniMap.relievedNodes"
                :key="`mn-${node.id}`"
                class="mm-station-node"
                @mouseenter="hoveredMiniStation = node.station"
                @click.stop="focusRelievedStation(node.station)"
              >
                <line
                  v-if="node.fromX !== null && node.fromY !== null"
                  :x1="node.fromX"
                  :y1="node.fromY"
                  :x2="node.x"
                  :y2="node.y"
                  :stroke="node.isWarn ? '#64748b' : '#60a5fa'"
                  stroke-width="1.35"
                  stroke-dasharray="3 2.5"
                  stroke-linecap="round"
                />
                <circle
                  :cx="node.x"
                  :cy="node.y"
                  :r="node.r + 2.6"
                  :fill="node.isWarn ? 'rgba(100,116,139,0.16)' : 'rgba(59,130,246,0.16)'"
                />
                <circle
                  :cx="node.x"
                  :cy="node.y"
                  :r="node.r"
                  :fill="node.isWarn ? '#64748b' : '#3b82f6'"
                  stroke="#ffffff"
                  stroke-width="1.2"
                >
                  <title>{{ node.name }}（负荷 {{ node.station.beforeLoadPct }}% → {{ node.station.afterLoadPct }}%，点击飞往定位）</title>
                </circle>
                <text
                  :x="node.x"
                  :y="node.y - node.r - 3"
                  text-anchor="middle"
                  class="mm-drop-label"
                  :class="{ 'is-warn': node.isWarn }"
                >
                  {{ node.dropLabel }}
                </text>
              </g>

              <!-- 拟建新站脉冲中心点（点击直接 flyTo 定位拟建站） -->
              <g
                v-for="pin in reliefMiniMap.pins"
                :key="`mp-${pin.id}`"
                class="mm-station-node"
                @click.stop="flyToCoords(pin.coordinates, 16.6)"
              >
                <circle :cx="pin.x" :cy="pin.y" r="14" fill="none" stroke="rgba(37,99,235,0.28)" stroke-width="0.9" stroke-dasharray="2.5 2.5" />
                <circle :cx="pin.x" :cy="pin.y" r="4.8" fill="#1d4ed8" stroke="#ffffff" stroke-width="1.4" />
                <title>拟建新站 {{ pin.code }} · {{ pin.name }}（点击飞往定位）</title>
                <text :x="pin.x" :y="pin.y + 12" text-anchor="middle" class="mm-pin-label">{{ pin.code }}</text>
              </g>
            </svg>
          </div>

          <div class="subtle-legend">
            <span><i class="dot is-b1"></i>拟建新站</span>
            <span><i class="dot is-b2"></i>受分流站 (-%)</span>
            <span><i class="dot is-hex-gain"></i>减压格 ({{ localSummary?.affectedGridCount ?? 0 }})</span>
          </div>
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
            <div class="box-head">
              <span>五项投资构成 ({{ decision.landModeLabel }})</span>
              <span class="econ-head-tools">
                <span class="box-meta">{{ decision.nearestSubstation ? `外线 ${decision.nearestSubstation.distKm}km` : '参考外线' }}</span>
                <button
                  type="button"
                  class="finance-tune-btn"
                  :class="{ 'is-open': financeTuneOpen, 'is-custom': financeAssumptionsCustom }"
                  data-finance-tune-trigger
                  :aria-expanded="financeTuneOpen"
                  @click="openFinanceTune"
                >
                  调价
                </button>
              </span>
            </div>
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
      </template>
      <p v-else class="dock-empty-state" role="status">选择新增方案后查看投资构成与 10 年折现回本测算。</p>
    </div>

    <ReliabilitySensitivity v-else-if="activeViewTab === 'reliability'" />

    <!-- Tab 4：8 情景全时段校验（同组合在工作日/周末 × 4 时段的覆盖与最薄弱时段提示） -->
    <div v-else-if="activeViewTab === 'scenarios'" class="dock-tab-body">
      <div v-if="hasAddedStations" class="scenarios-check-wrap">
        <div class="scenarios-check-head">
          <span class="scenarios-check-summary">
            <template v-if="props.eightScenarioCheck?.weakestScenario">
              最薄弱时段：<strong>{{ props.eightScenarioCheck.weakestScenario.label }}</strong>
              （建后 {{ props.eightScenarioCheck.weakestScenario.afterCoveragePct }}%，余缺 {{ props.eightScenarioCheck.weakestScenario.remainingGapDemand }}）
            </template>
            <template v-else>
              同组合 8 情景校验（工作日/周末 × 4 时段）
            </template>
          </span>
          <button
            type="button"
            class="mini-action"
            :disabled="props.eightScenarioLoading"
            @click="emit('run-eight-scenario-check')"
          >
            {{ props.eightScenarioLoading ? '校验中…' : (props.eightScenarioCheck?.isComplete ? '重新校验' : '拉取全 8 情景') }}
          </button>
        </div>
        <p v-if="props.eightScenarioError" class="dock-empty-state" role="alert">{{ props.eightScenarioError }}</p>
        <div v-else-if="props.eightScenarioCheck?.scenarios?.length" class="scenarios-grid">
          <div
            v-for="row in props.eightScenarioCheck.scenarios"
            :key="row.key"
            class="scenario-cell"
            :class="{ 'is-weakest': row.isWeakest, 'is-pending': !row.ready }"
          >
            <div class="sc-top">
              <span class="sc-label">{{ row.label }}</span>
              <span v-if="row.isWeakest" class="sc-weak-tag">最弱</span>
            </div>
            <div v-if="row.ready" class="sc-metrics">
              <strong>{{ row.afterCoveragePct }}%</strong>
              <span class="sc-gain">+{{ row.gainPctPoints }}pp</span>
              <span class="sc-gap">余缺 {{ row.remainingGapDemand }}</span>
            </div>
            <div v-else class="sc-metrics is-muted">待拉取</div>
          </div>
        </div>
        <p v-else class="dock-empty-state">点击「拉取全 8 情景」核验当前组合在工作日/周末全时段表现。</p>
      </div>
      <p v-else class="dock-empty-state" role="status">请先选择新增建设方案后再执行 8 情景校验。</p>
    </div>

    <!-- Tab 3：L5 参数敏感性分析（极简左图 + 右三项核心决策数，随选站实时变化） -->
    <div v-else-if="activeViewTab === 'sensitivity'" class="dock-tab-body">
      <div v-if="activeSensitivity && sensitivityChart" class="l5-clean-grid">
        <div class="surface-box l5-chart-card">
          <div class="box-head">
            <span class="l5-target-title" :title="sensitivityTargetMeta.fullTitle">{{ sensitivityTargetMeta.title }}</span>
            <div class="l5-seg" role="tablist" aria-label="L5 敏感性维度">
              <button
                type="button"
                role="tab"
                class="l5-seg-btn"
                :class="{ 'is-active': sensitivityDimension === 'stations' }"
                :aria-selected="sensitivityDimension === 'stations'"
                @click="sensitivityDimension = 'stations'"
              >
                站数
              </button>
              <button
                type="button"
                role="tab"
                class="l5-seg-btn"
                :class="{ 'is-active': sensitivityDimension === 'threshold' }"
                :aria-selected="sensitivityDimension === 'threshold'"
                @click="sensitivityDimension = 'threshold'"
              >
                车程
              </button>
              <button
                type="button"
                role="tab"
                class="l5-seg-btn"
                :class="{ 'is-active': sensitivityDimension === 'budget' }"
                :aria-selected="sensitivityDimension === 'budget'"
                @click="sensitivityDimension = 'budget'"
              >
                预算
              </button>
            </div>
          </div>

          <svg
            class="l5-svg"
            :viewBox="`0 0 ${sensitivityChart.W} ${sensitivityChart.H}`"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            :aria-label="`${sensitivityTargetMeta.title}曲线`"
          >
            <defs>
              <linearGradient id="l5-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.18" />
                <stop offset="100%" stop-color="#3b82f6" stop-opacity="0.01" />
              </linearGradient>
            </defs>

            <line
              :x1="sensitivityChart.padL"
              :y1="sensitivityChart.bottomY"
              :x2="sensitivityChart.padL + sensitivityChart.plotW"
              :y2="sensitivityChart.bottomY"
              stroke="rgba(148,163,184,0.35)"
              stroke-width="1"
            />
            <text :x="sensitivityChart.padL - 5" :y="sensitivityChart.padT + 4" text-anchor="end" class="l5-axis-txt">{{ sensitivityChart.maxCov }}%</text>
            <text :x="sensitivityChart.padL - 5" :y="sensitivityChart.bottomY + 3" text-anchor="end" class="l5-axis-txt">{{ sensitivityChart.minCov }}%</text>

            <path :d="sensitivityChart.areaPath" fill="url(#l5-area-grad)" />
            <path
              v-if="sensitivityChart.hasBaselineLine"
              :d="sensitivityChart.baselinePath"
              fill="none"
              stroke="#94a3b8"
              stroke-width="1.2"
              stroke-dasharray="3 2.5"
            />
            <path :d="sensitivityChart.linePath" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />

            <g
              v-for="node in sensitivityChart.nodes"
              :key="`pt-${node.idx}-${node.label}`"
              :class="{ 'is-node-click': sensitivityDimension === 'stations' && node.k >= 1 }"
              @mouseenter="hoveredSensitivityIdx = node.idx"
              @mouseleave="hoveredSensitivityIdx = null"
              @click="sensitivityDimension === 'stations' && node.k >= 1 && emit('change-max-stations', node.k)"
            >
              <circle
                :cx="node.cx"
                :cy="node.cy"
                :r="node.isKnee || hoveredSensitivityIdx === node.idx ? 4.2 : 3"
                :fill="node.isKnee ? '#2563eb' : '#ffffff'"
                stroke="#2563eb"
                stroke-width="1.7"
              />
              <text
                v-if="node.isKnee || hoveredSensitivityIdx === node.idx"
                :x="node.cx"
                :y="Math.max(11, node.cy - 8)"
                text-anchor="middle"
                class="l5-val-tag"
              >
                {{ node.coveragePct != null ? `${node.coveragePct}%` : '' }}
              </text>
              <text :x="node.cx" :y="sensitivityChart.H - 5" text-anchor="middle" class="l5-axis-txt">
                {{ node.label }}
              </text>
            </g>
          </svg>

          <div class="box-foot" :title="activeSensitivity.insightText">
            {{ sensitivityShortConclusion }}
          </div>
        </div>

        <div class="surface-box l5-summary-card">
          <div
            v-for="row in sensitivitySummaryRows"
            :key="row.label"
            class="l5-metric-row"
          >
            <span class="l5-metric-label">{{ row.label }}</span>
            <span class="l5-metric-right">
              <strong class="l5-metric-val" :class="{ 'is-accent': row.accent }">{{ row.value }}</strong>
              <small class="l5-metric-sub">{{ row.delta }}</small>
            </span>
          </div>

          <button
            v-if="sensitivityDimension === 'stations' && activeSensitivity.kneeK && activeSensitivity.kneeK !== props.maxStations"
            type="button"
            class="l5-apply-btn"
            @click="emit('change-max-stations', activeSensitivity.kneeK)"
          >
            设为拐点规模（{{ activeSensitivity.kneeK }} 站）
          </button>
          <span v-else class="l5-status-note">
            {{ sensitivityDimension === 'stations' ? '点击图中圆点可切站数' : '点击地图站点实时联动' }}
          </span>
        </div>
      </div>
      <p v-else class="dock-empty-state" role="status">等待 L01 路网与需求快照就绪后自动计算 L5 敏感性。</p>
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
  width: min(616px, calc(100% - 410px));
  height: 256px;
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
  gap: 7px;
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
}

.dock-tab-body.is-scroll {
  overflow-y: auto;
}

.two-col-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
  gap: 8px;
  height: 100%;
  min-height: 0;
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

/* L5 参数敏感性视图（极简两栏：左宽松折线图 + 右 3 项核心读数） */
.l5-clean-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.48fr) minmax(0, 1fr);
  gap: 8px;
  height: 100%;
  min-height: 0;
}

.l5-chart-card {
  min-height: 0;
  overflow: hidden;
  justify-content: space-between;
  gap: 4px;
}

.l5-target-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #1e293b;
  font-weight: 700;
}

.l5-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(226, 232, 240, 0.72);
  flex-shrink: 0;
}

.l5-seg-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.l5-seg-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.l5-svg {
  width: 100%;
  flex: 1;
  min-height: 82px;
  display: block;
}

.l5-svg .is-node-click {
  cursor: pointer;
}

.l5-axis-txt {
  fill: #64748b;
  font-size: 8.5px;
  font-variant-numeric: tabular-nums;
}

.l5-val-tag {
  fill: #1d4ed8;
  font-size: 8.8px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.l5-summary-card {
  min-height: 0;
  justify-content: space-between;
  padding: 10px 12px;
  gap: 0;
}

.l5-metric-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
}

.l5-metric-row:last-of-type {
  border-bottom: none;
}

.l5-metric-label {
  font-size: 11px;
  color: #64748b;
  white-space: nowrap;
}

.l5-metric-right {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.l5-metric-val {
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.l5-metric-val.is-accent {
  color: #2563eb;
}

.l5-metric-sub {
  font-size: 10px;
  color: #64748b;
}

.l5-apply-btn {
  margin-top: 4px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.l5-apply-btn:hover {
  background: rgba(37, 99, 235, 0.16);
}

.l5-status-note {
  margin-top: 4px;
  font-size: 10px;
  color: #94a3b8;
  text-align: center;
}

:global(:root[data-theme="dark"]) .l5-target-title,
:global(:root[data-theme="dark"]) .l5-metric-val {
  color: #e2e8f0;
}

:global(:root[data-theme="dark"]) .l5-seg {
  background: rgba(15, 23, 42, 0.56);
}

:global(:root[data-theme="dark"]) .l5-seg-btn {
  color: #94a3b8;
}

:global(:root[data-theme="dark"]) .l5-seg-btn.is-active {
  background: rgba(51, 65, 85, 0.95);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .l5-axis-txt,
:global(:root[data-theme="dark"]) .l5-metric-label,
:global(:root[data-theme="dark"]) .l5-metric-sub {
  color: #94a3b8;
  fill: #94a3b8;
}

:global(:root[data-theme="dark"]) .l5-val-tag,
:global(:root[data-theme="dark"]) .l5-metric-val.is-accent {
  color: #93c5fd;
  fill: #93c5fd;
}

:global(:root[data-theme="dark"]) .l5-apply-btn {
  background: rgba(59, 130, 246, 0.18);
  border-color: rgba(96, 165, 250, 0.34);
  color: #93c5fd;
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
</style>
