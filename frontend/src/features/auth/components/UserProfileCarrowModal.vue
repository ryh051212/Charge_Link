<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { deletePlan, fetchPlans, patchPlan } from '../../sites/api/plansApi.js'
import { downloadPlanReport } from '../../sites/models/planExport.js'
import { fetchErrorReports } from '../api/errorReportsApi.js'
import ErrorReportsPanel from './ErrorReportsPanel.vue'

// 个人选址工作台大面板（Carrow 冰蓝视觉风格）：
// 从 TopNavBar 右上角头像弹窗点击「查看更多」打开，聚焦 3 个真实视图：
// 1. 选址总览：10 格覆盖率柱状图、选址与完成明细表及右侧最终选址定稿单；
// 2. 选址对比：不对称 Bento 多维图表（空间增量覆盖、洛伦兹曲线、分片区耗时、边际递增）；
// 3. 方案库：直连 FastAPI + PostgreSQL `/api/plans`（查询、情景筛选、关键词搜索、分页、备注编辑、导出与删除）。

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  authUser: {
    type: Object,
    default: null,
  },
  sessionExpiryLabel: {
    type: String,
    default: '会话有效至 23:30',
  },
  workspace: {
    type: Object,
    default: null,
  },
  initialNav: {
    type: String,
    default: 'overview',
  },
  unreadReportCount: {
    type: Number,
    default: 0,
  },
  sseConnected: {
    type: Boolean,
    default: false,
  },
  liveReportEvent: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['close', 'unread-count-change', 'focus-report-location', 'collab-event'])

const activeNav = ref('overview')
const tableFilter = ref('all') // 'all' | 'proposed'
const searchQuery = ref('')
const selectedGridKey = ref('')
const hoveredGridBarKey = ref('')
const selectedRowId = ref('')
const detailTab = ref('summary') // 'summary' | 'params'
const signedOff = ref(false)
const hoveredSpatialTip = ref(null) // { title, subtitle, meta, tone, xPct, yPct }

const NAV_TITLE_MAP = {
  overview: '选址总览',
  compare: '选址对比',
  plans: '方案库',
  reports: '双端协同',
}

const PLAN_SCENARIO_OPTIONS = [
  { key: 'weekday_early_morning', label: '工作日 · 凌晨' },
  { key: 'weekday_morning', label: '工作日 · 上午' },
  { key: 'weekday_afternoon', label: '工作日 · 下午' },
  { key: 'weekday_night', label: '工作日 · 夜间' },
  { key: 'weekend_early_morning', label: '周末 · 凌晨' },
  { key: 'weekend_morning', label: '周末 · 上午' },
  { key: 'weekend_afternoon', label: '周末 · 下午' },
  { key: 'weekend_night', label: '周末 · 夜间' },
]

const PLAN_SCENARIO_LABEL_MAP = Object.fromEntries(PLAN_SCENARIO_OPTIONS.map(item => [item.key, item.label]))
const PLAN_PAGE_SIZE = 6

// 「方案库」PostgreSQL 实时状态
const plansItems = ref([])
const plansTotal = ref(0)
const plansOffset = ref(0)
const plansScenarioFilter = ref('')
const plansLoading = ref(false)
const plansError = ref('')
const plansNotice = ref('')
const selectedPlanId = ref(null)
const editingPlanNote = ref('')
const savingPlanNote = ref(false)
const busyPlanId = ref(null)

let plansAbortController = null
let plansSearchTimer = null

// 「报错单」侧边栏计数状态（列表与 CL-PROTO/1.0 交互收拢在 ErrorReportsPanel.vue）
const reportsTotal = ref(0)
const reportsUnreadCount = ref(props.unreadReportCount || 0)

watch(() => props.unreadReportCount, (val) => {
  if (typeof val === 'number' && Number.isFinite(val)) {
    reportsUnreadCount.value = val
  }
})

async function refreshReportsBadgeCounts() {
  try {
    const data = await fetchErrorReports({ limit: 1, offset: 0 })
    reportsTotal.value = Number(data?.total) || 0
    reportsUnreadCount.value = Number(data?.unread_count) || 0
    emit('unread-count-change', reportsUnreadCount.value)
  } catch {
    // 静默容错，不影响主工作台打开
  }
}

function handleFocusReportFromPanel(payload) {
  emit('focus-report-location', payload)
  emit('close')
}

const navItems = computed(() => [
  { key: 'overview', label: '选址总览', badge: hasAddedStations.value ? String(liveAddedStations.value.length) : '', hasDot: false },
  { key: 'compare', label: '选址对比', badge: '4', hasDot: false },
  { key: 'plans', label: '方案库', badge: plansTotal.value > 0 ? String(plansTotal.value) : '', hasDot: false },
  {
    key: 'reports',
    label: '双端协同',
    badge: reportsUnreadCount.value > 0 ? String(reportsUnreadCount.value) : (reportsTotal.value > 0 ? String(reportsTotal.value) : ''),
    hasDot: reportsUnreadCount.value > 0,
  },
])

const selectedPlan = computed(() => (
  plansItems.value.find(item => item.id === selectedPlanId.value) || plansItems.value[0] || null
))

const plansCurrentPage = computed(() => Math.floor(plansOffset.value / PLAN_PAGE_SIZE) + 1)
const plansTotalPages = computed(() => Math.max(1, Math.ceil(plansTotal.value / PLAN_PAGE_SIZE)))

const plansBestCoverageText = computed(() => {
  const rates = plansItems.value
    .filter(item => item?.coverage_rate != null)
    .map(item => Number(item.coverage_rate))
    .filter(val => Number.isFinite(val))
  if (rates.length === 0) return '—'
  return `${(Math.max(...rates) * 100).toFixed(1)}%`
})

const plansLatestTimeText = computed(() => {
  const first = plansItems.value[0]
  return first?.created_at ? formatPlanTime(first.created_at) : '暂无记录'
})

function formatPlanScenario(key) {
  return PLAN_SCENARIO_LABEL_MAP[key] || key || '默认情景'
}

function formatPlanCoverage(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return '未计算'
  return `${(Number(rate) * 100).toFixed(1)}%`
}

function formatPlanTime(iso) {
  if (!iso) return '—'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 16)
  const pad = n => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}

function syncSelectedPlan(plan) {
  selectedPlanId.value = plan?.id ?? null
  editingPlanNote.value = plan?.note || ''
}

async function loadPlansList({ resetOffset = false } = {}) {
  if (resetOffset) plansOffset.value = 0
  plansAbortController?.abort()
  const controller = new AbortController()
  plansAbortController = controller
  plansLoading.value = true
  plansError.value = ''

  try {
    const data = await fetchPlans({
      scenario: plansScenarioFilter.value,
      keyword: activeNav.value === 'plans' ? searchQuery.value.trim() : '',
      limit: PLAN_PAGE_SIZE,
      offset: plansOffset.value,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    plansItems.value = data.items
    plansTotal.value = data.total
    const matched = data.items.find(item => item.id === selectedPlanId.value) || data.items[0] || null
    syncSelectedPlan(matched)
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) return
    plansError.value = err?.message || '加载方案列表失败'
  } finally {
    if (plansAbortController === controller) {
      plansLoading.value = false
    }
  }
}

async function handleSavePlanNote() {
  const target = selectedPlan.value
  if (!target || savingPlanNote.value) return
  savingPlanNote.value = true
  plansError.value = ''
  plansNotice.value = ''
  const draftNote = editingPlanNote.value.trim()
  try {
    const updated = await patchPlan(target.id, { note: draftNote })
    plansItems.value = plansItems.value.map(item => (item.id === target.id ? { ...item, ...updated } : item))
    if (selectedPlanId.value === target.id) {
      editingPlanNote.value = updated?.note ?? draftNote
    }
    plansNotice.value = `已保存「${target.name}」的备注`
  } catch (err) {
    plansError.value = err?.message || '保存备注失败'
  } finally {
    savingPlanNote.value = false
  }
}

async function handleDeletePlan(plan) {
  if (!plan || busyPlanId.value !== null) return
  busyPlanId.value = plan.id
  plansError.value = ''
  plansNotice.value = ''
  try {
    await deletePlan(plan.id)
    plansNotice.value = `已删除方案「${plan.name}」`
    const nextOffset = plansItems.value.length <= 1 && plansOffset.value > 0
      ? Math.max(0, plansOffset.value - PLAN_PAGE_SIZE)
      : plansOffset.value
    plansOffset.value = nextOffset
    await loadPlansList()
  } catch (err) {
    plansError.value = err?.message || '删除方案失败'
  } finally {
    busyPlanId.value = null
  }
}

function handleExportPlan(plan, format) {
  if (!plan) return
  downloadPlanReport(plan, format)
  plansNotice.value = `已导出「${plan.name}」(${format.toUpperCase()})`
}

function goPlansPage(delta) {
  const next = plansOffset.value + delta * PLAN_PAGE_SIZE
  if (next < 0 || next >= plansTotal.value) return
  plansOffset.value = next
  loadPlansList()
}

// ==================== 主工作区真实实时数据绑定（绝不独立造假） ====================
const lockedCompareStep = ref(null) // null | 1..K，点击或顶部 Tab 锁定
const hoveredCompareStep = ref(null) // null | 1..K，悬停临时预览
const activeCompareStep = computed(() => hoveredCompareStep.value ?? lockedCompareStep.value)
const searchInputRef = ref(null)

function toggleLockedCompareStep(step) {
  lockedCompareStep.value = lockedCompareStep.value === step ? null : step
}

function formatSafePct(val, fallback = '—') {
  return Number.isFinite(val) ? `${Number(val).toFixed(1)}%` : fallback
}

function formatSafeSignedPct(val) {
  if (!Number.isFinite(val)) return '—'
  const sign = val > 0 ? '+' : ''
  return `${sign}${Number(val).toFixed(1)}%`
}

const searchPlaceholder = computed(() => {
  if (activeNav.value === 'plans') return '搜索方案名称、备注...'
  if (activeNav.value === 'reports') return '搜索站点、故障或工单号...'
  return '搜索站位、网格...'
})

const liveScenarioLabel = computed(() => props.workspace?.scenarioLabel || '工作日 · 上午')
const livePlanTitle = computed(() => props.workspace?.planTitle || '现状基线（未新增站点）')
const hasAddedStations = computed(() => Boolean(props.workspace?.hasAddedStations))
const liveSpatialImpact = computed(() => props.workspace?.spatialImpact || null)
const liveAddedStations = computed(() => (
  Array.isArray(props.workspace?.addedStations) ? props.workspace.addedStations : []
))
const liveRelievedStations = computed(() => (
  Array.isArray(props.workspace?.relievedStations) ? props.workspace.relievedStations : []
))
const liveExistingStations = computed(() => (
  Array.isArray(props.workspace?.existingStations) ? props.workspace.existingStations : []
))
const liveInvestment = computed(() => props.workspace?.investment || null)
const liveHexFeatures = computed(() => (
  Array.isArray(props.workspace?.hexGridGeojson?.features)
    ? props.workspace.hexGridGeojson.features
    : []
))

function getGridDetail(gridId) {
  const map = props.workspace?.demandDetailsByGridId
  if (!gridId || !(map instanceof Map)) return null
  return map.get(gridId) || null
}

function extractReadableLabel(raw, fallback = '') {
  if (!raw) return fallback
  if (typeof raw === 'object') {
    const picked = raw.label || raw.name || raw.title || raw.text || ''
    return extractReadableLabel(picked, fallback)
  }
  const text = String(raw).trim()
  if (!text || text === '[object Object]' || text.includes('[object ') || text.startsWith('{') || text.startsWith('[')) {
    return fallback
  }
  return text
}

function truncateText(text, maxLen = 10) {
  const clean = String(text || '').trim()
  if (!clean) return ''
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
}

function formatGridLocationText(gridId) {
  const detail = getGridDetail(gridId)
  if (!detail) return `片区 ${gridId}`
  const poiNames = Array.isArray(detail.pois)
    ? detail.pois.map(p => extractReadableLabel(typeof p === 'object' ? p?.name : p)).filter(Boolean)
    : []
  if (poiNames.length > 0) {
    return truncateText(poiNames[0], 10)
  }
  const zoneLabel = extractReadableLabel(detail.dominantZone)
  return zoneLabel ? truncateText(zoneLabel, 10) : `片区 ${gridId}`
}

function extractStationLngLat(station) {
  if (Array.isArray(station?.coordinates) && station.coordinates.length >= 2) {
    const lng = Number(station.coordinates[0])
    const lat = Number(station.coordinates[1])
    if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  }
  const lng = Number(station?.lng ?? station?.lon)
  const lat = Number(station?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  return null
}

const liveQueueItems = computed(() => {
  const sp = liveSpatialImpact.value
  return [
    { key: 'added', label: '当前新增站位', count: liveAddedStations.value.length, tone: 'is-blue' },
    { key: 'relieved', label: '受分流既有站', count: liveRelievedStations.value.length, tone: 'is-ok' },
    { key: 'blind', label: '10分钟盲区格', count: sp?.afterBlindCount != null ? sp.afterBlindCount : '—', tone: 'is-red' },
  ]
})

const sidebarProgressPct = computed(() => {
  const cov = liveSpatialImpact.value?.afterCoveragePct ?? liveSpatialImpact.value?.beforeCoveragePct
  if (!Number.isFinite(cov)) return 0
  return Math.max(0, Math.min(100, Number(cov.toFixed(1))))
})

// 「选址对比」顶部不对称 KPI 条（全量取自真实 spatialImpact；未新增时只展示现状基线）
const compareKpis = computed(() => {
  const sp = liveSpatialImpact.value
  const added = hasAddedStations.value
  const baseCov = sp?.beforeCoveragePct
  const afterCov = added ? sp?.afterCoveragePct : baseCov
  const gainPts = added && Number.isFinite(sp?.gainPctPoints) ? sp.gainPctPoints : 0

  const baseMin = sp?.beforeAvgMinutes
  const afterMin = added ? sp?.afterAvgMinutes : baseMin
  const dropMin = added && Number.isFinite(sp?.avgMinutesDrop) ? sp.avgMinutesDrop : 0

  const baseGini = sp?.beforeGini
  const afterGini = added ? sp?.afterGini : baseGini
  const giniDelta = added && Number.isFinite(sp?.giniDelta) ? sp.giniDelta : 0

  const baseBlind = sp?.baselineBlindCount
  const afterBlind = added ? sp?.afterBlindCount : baseBlind
  const clearedBlind = added && Number.isFinite(sp?.newlyCoveredGridCount) ? sp.newlyCoveredGridCount : 0

  return [
    {
      key: 'coverage',
      label: '10 分钟需求覆盖率',
      value: Number.isFinite(afterCov) ? `${afterCov.toFixed(1)}%` : '—',
      delta: added ? (gainPts > 0 ? `+${gainPts.toFixed(1)}%` : '持平') : '现状基线',
      deltaTone: added && gainPts > 0 ? 'is-blue' : 'is-flat',
      sub: Number.isFinite(baseCov)
        ? (added ? `现状基线 ${baseCov.toFixed(1)}% · 实时测算` : `当前未新增站点 · 全区现状基线`)
        : '等待主地图情景数据加载',
      featured: true,
      basePct: Number.isFinite(baseCov) ? baseCov : 0,
      afterPct: Number.isFinite(afterCov) ? afterCov : 0,
    },
    {
      key: 'travel',
      label: '平均寻桩出行时间',
      value: Number.isFinite(afterMin) ? `${afterMin.toFixed(1)} min` : '—',
      delta: added ? (dropMin > 0 ? `-${dropMin.toFixed(2)} 分` : '持平') : '现状',
      deltaTone: added && dropMin > 0 ? 'is-ok' : 'is-flat',
      sub: Number.isFinite(baseMin) ? `现状基线 ${baseMin.toFixed(1)} min` : '基于 L01 纯道路耗时',
      featured: false,
    },
    {
      key: 'gini',
      label: '空间公平基尼系数',
      value: Number.isFinite(afterGini) ? afterGini.toFixed(2) : '—',
      delta: added ? (giniDelta < 0 ? giniDelta.toFixed(2) : '持平') : '现状',
      deltaTone: added && giniDelta < 0 ? 'is-ok' : 'is-flat',
      sub: Number.isFinite(baseGini) ? `越低越公平（现状 ${baseGini.toFixed(2)}）` : '可达性空间均衡度',
      featured: false,
    },
    {
      key: 'blind',
      label: '10 分钟服务盲区网格',
      value: Number.isFinite(afterBlind) ? `${afterBlind} 格` : '—',
      delta: added ? (clearedBlind > 0 ? `-${clearedBlind} 格` : '持平') : '现状',
      deltaTone: added && clearedBlind > 0 ? 'is-blue' : 'is-flat',
      sub: Number.isFinite(baseBlind) ? `现状盲区 ${baseBlind} 格` : '超 10 分钟车程区域',
      featured: false,
    },
  ]
})

// 1. 真实魏都区六边形空间投影 + 既有站 +（仅新增时）新增站与增量圈
const SPATIAL_SVG_W = 460
const SPATIAL_SVG_H = 224
const COS_LAT = Math.cos((34.035 * Math.PI) / 180)

const realSpatialMapModel = computed(() => {
  const features = liveHexFeatures.value
  const gridChanges = liveSpatialImpact.value?.gridDemandChanges || []
  const changeById = new Map(gridChanges.map(item => [item.gridId, item]))
  const relievedMap = new Map(liveRelievedStations.value.map(st => [String(st.id), st]))

  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity

  for (const feat of features) {
    const ring = feat?.geometry?.coordinates?.[0]
    if (!Array.isArray(ring)) continue
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) continue
      if (pt[0] < minLng) minLng = pt[0]
      if (pt[0] > maxLng) maxLng = pt[0]
      if (pt[1] < minLat) minLat = pt[1]
      if (pt[1] > maxLat) maxLat = pt[1]
    }
  }

  if (!Number.isFinite(minLng) || maxLng <= minLng || maxLat <= minLat) {
    return { ready: false, hexes: [], existingDots: [], addedPins: [] }
  }

  const pad = 16
  const spanX = (maxLng - minLng) * COS_LAT
  const spanY = maxLat - minLat
  const scale = Math.min((SPATIAL_SVG_W - pad * 2) / spanX, (SPATIAL_SVG_H - pad * 2) / spanY)
  const usedW = spanX * scale
  const usedH = spanY * scale
  const offsetX = (SPATIAL_SVG_W - usedW) / 2
  const offsetY = (SPATIAL_SVG_H - usedH) / 2

  const project = (lng, lat) => [
    offsetX + (lng - minLng) * COS_LAT * scale,
    offsetY + (maxLat - lat) * scale,
  ]

  const hexes = features.map((feat) => {
    const gridId = String(feat?.properties?.gridId || feat?.properties?.id || '')
    const ring = feat?.geometry?.coordinates?.[0] || []
    let sumX = 0
    let sumY = 0
    const pts = ring.map((pt) => {
      const [x, y] = project(pt[0], pt[1])
      sumX += x
      sumY += y
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    const cx = ring.length > 0 ? sumX / ring.length : SPATIAL_SVG_W / 2
    const cy = ring.length > 0 ? sumY / ring.length : SPATIAL_SVG_H / 2
    const change = changeById.get(gridId) || null
    const norm = change?.demandNorm ?? 0.25
    let level = 0
    if (norm >= 0.65) level = 2
    else if (norm >= 0.35) level = 1
    const improved = hasAddedStations.value && Boolean(change && (change.newlyCovered || change.dropMin >= 0.6))
    const blind = change ? !(hasAddedStations.value ? change.coveredAfter : change.baselineCovered) : false
    return {
      gridId,
      points: pts.join(' '),
      cx,
      cy,
      level,
      improved,
      blind,
      demand: change?.demand ?? null,
      beforeMin: change?.beforeMinutes ?? null,
      afterMin: change?.afterMinutes ?? null,
      dropMin: change?.dropMin ?? 0,
      locationText: formatGridLocationText(gridId),
    }
  })

  const existingDots = liveExistingStations.value
    .map((st) => {
      const coords = extractStationLngLat(st)
      if (!coords) return null
      const [cx, cy] = project(coords[0], coords[1])
      if (cx < 4 || cx > SPATIAL_SVG_W - 4 || cy < 4 || cy > SPATIAL_SVG_H - 4) return null
      const relief = relievedMap.get(String(st.id)) || null
      return {
        id: String(st.id),
        name: st.name || '既有充电站',
        address: st.address || '魏都区既有站',
        guns: st.totalGuns ?? st.gunCount ?? null,
        powerKw: st.installedPowerKw ?? null,
        cx,
        cy,
        relieved: Boolean(relief),
        reliefText: relief && Number.isFinite(relief.beforeLoadPct) && Number.isFinite(relief.afterLoadPct)
          ? `高峰负荷 ${relief.beforeLoadPct.toFixed(0)}% → ${relief.afterLoadPct.toFixed(0)}%`
          : '',
      }
    })
    .filter(Boolean)

  // 未新增站点时默认不生成任何新增点位和橙色覆盖圈
  const marginalSeries = liveSpatialImpact.value?.marginalCoverageSeries || []
  const addedPins = hasAddedStations.value
    ? liveAddedStations.value
      .map((cand, idx) => {
        const coords = extractStationLngLat(cand)
        if (!coords) return null
        const [cx, cy] = project(coords[0], coords[1])
        const step = idx + 1
        const gainItem = marginalSeries.find(m => m.step === step)
        const gainPct = gainItem?.marginalGainPct ?? null
        const cfg = cand.stationConfig || {}
        const gunText = cfg.gunCount ? `${cfg.gunCount}枪×${cfg.gunPowerKw || 120}kW` : '标准配置'
        return {
          step,
          id: cand.id,
          code: cand.code || cand.shortCode || `+${step}`,
          name: cand.name || cand.shortName || `新增站 ${step}`,
          gridId: cand.gridId || '',
          address: cand.address || (cand.gridId ? formatGridLocationText(cand.gridId) : '拟建选址点'),
          gunText,
          gainText: gainPct != null && gainPct > 0 ? `+${gainPct.toFixed(1)}%` : '分流增容',
          cx,
          cy,
          r: Math.max(22, Math.min(34, 0.011 * scale)),
        }
      })
      .filter(Boolean)
    : []

  return { ready: true, hexes, existingDots, addedPins }
})

function showSpatialTip(payload, svgX, svgY) {
  const xPct = Math.max(14, Math.min(86, (svgX / SPATIAL_SVG_W) * 100))
  const yPct = Math.max(18, Math.min(82, (svgY / SPATIAL_SVG_H) * 100))
  hoveredSpatialTip.value = { ...payload, xPct, yPct }
}

function clearSpatialTip() {
  hoveredSpatialTip.value = null
}

// 2. 真实边际收益递增曲线（取自 spatialImpact.marginalCoverageSeries）
const marginalCompareChart = computed(() => {
  const rawSeries = liveSpatialImpact.value?.marginalCoverageSeries || []
  const series = hasAddedStations.value
    ? rawSeries
    : rawSeries.slice(0, 1)
  if (series.length === 0) return null

  const padL = 38, padR = 24, padT = 22, padB = 28
  const w = 460 - padL - padR
  const h = 196 - padT - padB
  const maxGain = Math.max(5, ...series.map(item => Number(item.marginalGainPct) || 0))
  const denom = Math.max(1, series.length - 1)
  const points = series.map((item, idx) => {
    const x = series.length === 1 ? padL + w / 2 : padL + (idx / denom) * w
    const cov = Number(item.coveragePct) || 0
    const gain = Number(item.marginalGainPct) || 0
    const y = padT + h - (Math.max(0, Math.min(100, cov)) / 100) * h
    const barH = item.step > 0 && gain > 0 ? (gain / maxGain) * (h * 0.42) : 0
    const matchedPin = realSpatialMapModel.value.addedPins.find(p => p.step === item.step)
    return {
      step: item.step,
      label: `K=${item.step}`,
      cov: Number(cov.toFixed(1)),
      gain: Number(gain.toFixed(1)),
      stationName: matchedPin?.name || '',
      x,
      y,
      barH,
      barY: padT + h - barH,
    }
  })
  const polyline = points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const areaPoints = points.length > 1
    ? `${points[0].x.toFixed(1)},${(padT + h).toFixed(1)} ${polyline} ${points[points.length - 1].x.toFixed(1)},${(padT + h).toFixed(1)}`
    : ''
  return {
    points,
    polyline,
    areaPoints,
    padL,
    rightX: padL + w,
    baseY: padT + h,
    ticks: [0, 25, 50, 75, 100].map(v => ({
      v,
      y: padT + h - (v / 100) * h,
    })),
  }
})

// 3. 真实分圈层平均寻桩时间对比（取自 spatialImpact.zoneAccessibilityBars）
const zoneCompareChart = computed(() => {
  const bars = liveSpatialImpact.value?.zoneAccessibilityBars || []
  if (bars.length === 0) return null
  const padL = 34, padR = 14, padT = 20, padB = 28
  const w = 310 - padL - padR
  const h = 196 - padT - padB
  const maxVal = Math.max(15, ...bars.flatMap(b => [b.beforeAvgMin ?? 0, b.afterAvgMin ?? 0]))
  const ceilMax = Math.ceil(maxVal / 5) * 5
  const groupW = w / bars.length
  const items = bars.map((b, idx) => {
    const cx = padL + idx * groupW + groupW / 2
    const before = b.beforeAvgMin != null ? Number(b.beforeAvgMin.toFixed(1)) : null
    const after = b.afterAvgMin != null ? Number(b.afterAvgMin.toFixed(1)) : null
    const h0 = before != null ? (before / ceilMax) * h : 0
    const h1 = after != null ? (after / ceilMax) * h : 0
    return {
      key: b.key,
      label: String(b.label || '').replace(/\s*\(.*?\)/, ''),
      before,
      after,
      cx,
      h0,
      y0: padT + h - h0,
      h1,
      y1: padT + h - h1,
    }
  })
  const stepTick = ceilMax / 4
  return {
    items,
    padL,
    rightX: padL + w,
    baseY: padT + h,
    ticks: [0, 1, 2, 3, 4].map(i => {
      const v = Math.round(i * stepTick)
      return { v, y: padT + h - (v / ceilMax) * h }
    }),
  }
})

// 4. 真实空间公平性洛伦兹曲线（取自 spatialImpact.lorenzCurve）
const lorenzCompareChart = computed(() => {
  const sp = liveSpatialImpact.value
  const before = sp?.lorenzCurve?.before
  const after = sp?.lorenzCurve?.after
  if (!Array.isArray(before) || before.length < 2) return null
  const padL = 36, padR = 18, padT = 18, padB = 30
  const w = 290 - padL - padR
  const h = 202 - padT - padB
  const toPts = arr => arr.map(p => `${(padL + p.x * w).toFixed(1)},${(padT + h - p.y * h).toFixed(1)}`).join(' ')
  const beforePts = toPts(before)
  const showAfter = hasAddedStations.value && Array.isArray(after) && after.length >= 2
  const afterPts = showAfter ? toPts(after) : ''
  const bandPts = showAfter ? `${afterPts} ${toPts([...before].reverse())}` : ''
  return {
    x0: padL,
    y0: padT + h,
    x1: padL + w,
    y1: padT,
    beforePts,
    afterPts,
    bandPts,
    showAfter,
    beforeGini: sp.beforeGini ?? 0,
    afterGini: sp.afterGini ?? sp.beforeGini ?? 0,
    yTicks: [0, 25, 50, 75, 100].map(v => ({ v, y: padT + h - (v / 100) * h })),
    xTicks: [0, 25, 50, 75, 100].map(v => ({ v, x: padL + (v / 100) * w })),
  }
})

// ==================== 「选址总览」真实 10 格柱状图 & 关联站点明细 ====================
const overviewGridBars = computed(() => {
  const changes = liveSpatialImpact.value?.gridDemandChanges || []
  if (changes.length === 0) return []
  const addedByGrid = new Map(
    liveAddedStations.value
      .filter(st => st.gridId)
      .map(st => [st.gridId, st]),
  )

  const sorted = [...changes].sort((a, b) => {
    if (hasAddedStations.value) {
      const aScore = (addedByGrid.has(a.gridId) ? 1000 : 0) + (a.newlyCovered ? 300 : 0) + (a.dropMin || 0) * 20 + (a.demand || 0) * 0.1
      const bScore = (addedByGrid.has(b.gridId) ? 1000 : 0) + (b.newlyCovered ? 300 : 0) + (b.dropMin || 0) * 20 + (b.demand || 0) * 0.1
      return bScore - aScore
    }
    return (b.demand || 0) - (a.demand || 0)
  })

  return sorted.slice(0, 10).map((item) => {
    const added = addedByGrid.get(item.gridId) || null
    const baseAccess = item.beforeMinutes != null
      ? Math.max(12, Math.min(96, Math.round((1 - Math.min(item.beforeMinutes, 12) / 13) * 100)))
      : 14
    const afterAccess = hasAddedStations.value && item.afterMinutes != null
      ? Math.max(baseAccess, Math.min(98, Math.round((1 - Math.min(item.afterMinutes, 12) / 13) * 100)))
      : baseAccess
    const gain = Math.max(0, afterAccess - baseAccess)
    return {
      key: item.gridId,
      label: added ? `${item.gridId} · ${added.code || added.shortCode || '新'}` : item.gridId,
      base: baseAccess,
      gain,
      demand: item.demand,
      beforeMin: item.beforeMinutes,
      afterMin: item.afterMinutes,
      dropMin: item.dropMin,
      locationText: formatGridLocationText(item.gridId),
      rowId: added?.id || '',
    }
  })
})

const latestSavedPlan = computed(() => plansItems.value[0] || null)
const overviewSourceMode = ref('saved') // 'saved' | 'live'
const overviewUsingSavedPlan = computed(() => (
  Boolean(latestSavedPlan.value) && (overviewSourceMode.value === 'saved' || !hasAddedStations.value)
))

const overviewDisplayCoveragePct = computed(() => {
  if (overviewUsingSavedPlan.value && latestSavedPlan.value?.coverage_rate != null) {
    const pct = Number(latestSavedPlan.value.coverage_rate) * 100
    if (Number.isFinite(pct)) return pct
  }
  return hasAddedStations.value
    ? liveSpatialImpact.value?.afterCoveragePct
    : liveSpatialImpact.value?.beforeCoveragePct
})

const overviewSavedSiteRows = computed(() => {
  const plan = latestSavedPlan.value
  if (!plan) return []
  const snapCandidates = Array.isArray(plan.snapshot?.candidates) ? plan.snapshot.candidates : []
  const stationCfg = plan.snapshot?.stationConfig || {}
  const covText = formatPlanCoverage(plan.coverage_rate)
  const scenText = formatPlanScenario(plan.scenario)
  const savedAt = formatPlanTime(plan.created_at)

  if (snapCandidates.length > 0) {
    return snapCandidates.map((cand, idx) => {
      const cfg = cand.stationConfig || stationCfg || {}
      const guns = cfg.gunCount ?? 10
      const powerKw = cfg.gunPowerKw ?? 120
      const cleanName = extractReadableLabel(cand.name, `已保存站位 P${idx + 1}`)
      return {
        id: `saved-${plan.id}-${cand.id || idx}`,
        code: `P${idx + 1}`,
        isExisting: false,
        name: cleanName,
        address: cleanName,
        grid: cand.gridId || `方案 #${plan.id}`,
        investOrLoad: `${guns}枪`,
        effect: `${guns}枪×${powerKw}kW`,
        effectTone: 'is-normal',
        status: '已保存方案',
        statusTone: 'is-ok',
        spec: `${scenText} · ${guns}枪×${powerKw}kW`,
        redline: `覆盖 ${covText}`,
        redlineTone: 'is-ok',
        summary: plan.note
          ? `保存方案「${plan.name}」备注：${plan.note}`
          : `已归档方案「${plan.name}」（${scenText}），建后 10 分钟覆盖率达 ${covText}，配置 ${guns} 枪 × ${powerKw} kW。`,
        paramsText: `归档编号 #${plan.id} · 保存于 ${savedAt} · 装机 ${guns} 枪 × ${powerKw} kW · 目标覆盖 ${covText}`,
      }
    })
  }

  const ids = Array.isArray(plan.selected_candidate_ids) ? plan.selected_candidate_ids : []
  const list = ids.length > 0 ? ids : ['P1']
  return list.map((cid, idx) => ({
    id: `saved-${plan.id}-${cid}`,
    code: `P${idx + 1}`,
    isExisting: false,
    name: `${plan.name} · 站位 ${idx + 1}`,
    address: plan.name,
    grid: `方案 #${plan.id}`,
    investOrLoad: `${stationCfg.gunCount ?? 10}枪`,
    effect: `覆盖 ${covText}`,
    effectTone: 'is-normal',
    status: '已保存方案',
    statusTone: 'is-ok',
    spec: `${scenText} · 归档于 ${savedAt}`,
    redline: `覆盖 ${covText}`,
    redlineTone: 'is-ok',
    summary: plan.note
      ? `保存方案「${plan.name}」备注：${plan.note}`
      : `最新保存方案「${plan.name}」（${scenText}），建后 10 分钟覆盖率 ${covText}，共包含 ${list.length} 座规划站点。`,
    paramsText: `归档编号 #${plan.id} · 保存于 ${savedAt} · 车程阈值 ${plan.threshold_minutes ?? 10} 分 · 覆盖率 ${covText}`,
  }))
})

const overviewSiteRows = computed(() => {
  if (overviewUsingSavedPlan.value) {
    return overviewSavedSiteRows.value
  }
  const rows = []
  if (hasAddedStations.value) {
    const costById = new Map(
      (liveInvestment.value?.stationCosts || []).map(c => [String(c.id), c]),
    )
    for (const cand of liveAddedStations.value) {
      const cost = costById.get(String(cand.id))
      const cfg = cand.stationConfig || {}
      const invWan = cost?.investmentWan ?? cand.investmentWan ?? null
      const guns = cfg.gunCount ?? cand.gunCount ?? 10
      const powerKw = cfg.gunPowerKw ?? 120
      const loc = cand.address || (cand.gridId ? formatGridLocationText(cand.gridId) : '魏都区拟建点')
      rows.push({
        id: String(cand.id),
        code: cand.code || cand.shortCode || '新',
        isExisting: false,
        name: cand.name || cand.shortName || '新增候选站',
        address: loc,
        grid: cand.gridId || '—',
        investOrLoad: invWan != null ? `¥${Number(invWan).toFixed(1)}万` : `${guns}枪`,
        effect: `${guns}枪×${powerKw}kW`,
        effectTone: 'is-normal',
        status: '拟建方案',
        statusTone: 'is-blue',
        spec: `${cand.gridId || '魏都区'} · ${guns}枪×${powerKw}kW${invWan != null ? ` · ¥${Number(invWan).toFixed(1)}万` : ''}`,
        redline: '已纳入当前方案',
        redlineTone: 'is-blue',
        summary: `位于 ${loc}，已纳入当前「${livePlanTitle.value}」（${liveScenarioLabel.value}），配置 ${guns} 枪 × ${powerKw} kW 补强区域供给能力。`,
        paramsText: `地点：${loc} · 网格 ${cand.gridId || '—'} · 装机 ${guns} 枪 × ${powerKw} kW${invWan != null ? ` · 静态投资 ¥${Number(invWan).toFixed(1)}万` : ''}`,
      })
    }

    for (const st of liveRelievedStations.value.slice(0, 8)) {
      const beforeL = Number.isFinite(st.beforeLoadPct) ? `${st.beforeLoadPct.toFixed(0)}%` : '—'
      const afterL = Number.isFinite(st.afterLoadPct) ? `${st.afterLoadPct.toFixed(0)}%` : '—'
      const dropQ = Number.isFinite(st.beforeQueueMin) && Number.isFinite(st.afterQueueMin)
        ? Math.max(0, st.beforeQueueMin - st.afterQueueMin)
        : 0
      rows.push({
        id: `rel-${st.id}`,
        code: '既',
        isExisting: true,
        name: st.name || '既有充电站',
        address: st.address || '魏都区既有站',
        grid: st.gridId || '—',
        investOrLoad: `${beforeL} → ${afterL}`,
        effect: dropQ > 0 ? `排队 -${dropQ.toFixed(1)} 分` : `分流 ${Math.round(st.shiftedOwners || 0)} 车`,
        effectTone: 'is-normal',
        status: '受分流',
        statusTone: 'is-ok',
        spec: `${st.address || '魏都区'} · 既有站分流`,
        redline: '负荷回落',
        redlineTone: 'is-ok',
        summary: `新建站点分流后，${st.name} 高峰负荷由 ${beforeL} 降至 ${afterL}${dropQ > 0 ? `，预估排队缩短 ${dropQ.toFixed(1)} 分钟` : ''}（既有站物理枪数保持不变）。`,
        paramsText: `既有站物理枪数不变 · 负荷 ${beforeL} → ${afterL} · 估算分流 ${Math.round(st.shiftedOwners || 0)} 人`,
      })
    }
    return rows
  }

  // 未新增站点时：展示全区真实主力既有站基线（绝不虚构新增站）
  const topExisting = [...liveExistingStations.value]
    .sort((a, b) => (Number(b.totalGuns || b.gunCount || 0) - Number(a.totalGuns || a.gunCount || 0)))
    .slice(0, 8)
  return topExisting.map((st) => {
    const guns = st.totalGuns ?? st.gunCount ?? null
    const kw = st.installedPowerKw != null ? `${Math.round(st.installedPowerKw)} kW` : '功率待补'
    const addr = st.address || '魏都区既有充电站'
    return {
      id: `ex-${st.id}`,
      code: '既',
      isExisting: true,
      name: st.name || '既有充电站',
      address: addr,
      grid: st.gridId || '—',
      investOrLoad: guns != null ? `${guns} 枪` : '枪数待补',
      effect: kw,
      effectTone: 'is-normal',
      status: st.statusLabel || '在运',
      statusTone: 'is-ok',
      spec: `${addr} · ${guns != null ? `${guns}枪` : '枪数待补'} · ${kw}`,
      redline: '现状基线站',
      redlineTone: 'is-ok',
      summary: `当前尚未在地图新增站点，展示魏都区真实在运既有站：${st.name}（${addr}），装机 ${kw}。在「新增选址」地图落点或生成方案后，此处将实时同步拟建站与分流影响。`,
      paramsText: `地址：${addr} · 枪数 ${guns ?? '未知'} · 装机功率 ${kw}`,
    }
  })
})

const plannerName = computed(() => props.authUser?.username || '林致远')

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return overviewSiteRows.value.filter((row) => {
    if (tableFilter.value === 'proposed' && row.isExisting) return false
    if (!q) return true
    return (
      row.name.toLowerCase().includes(q)
      || row.grid.toLowerCase().includes(q)
      || row.address.toLowerCase().includes(q)
      || row.code.toLowerCase().includes(q)
    )
  })
})

const selectedRow = computed(() => (
  filteredRows.value.find(r => r.id === selectedRowId.value) || filteredRows.value[0] || null
))

function selectRow(row) {
  selectedRowId.value = row.id
  if (overviewGridBars.value.some(b => b.key === row.grid)) {
    selectedGridKey.value = row.grid
  }
}

function selectBar(bar) {
  selectedGridKey.value = bar.key
  if (bar.rowId) {
    selectedRowId.value = bar.rowId
  }
}

function handleKeydown(event) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if ((event.metaKey || event.ctrlKey) && String(event.key || '').toLowerCase() === 'k') {
    if (activeNav.value !== 'compare') {
      event.preventDefault()
      event.stopPropagation()
      searchInputRef.value?.focus?.()
    }
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      window.addEventListener('keydown', handleKeydown, true)
      plansNotice.value = ''
      plansError.value = ''
      lockedCompareStep.value = null
      hoveredCompareStep.value = null
      const targetNav = props.initialNav && NAV_TITLE_MAP[props.initialNav] ? props.initialNav : activeNav.value
      const navWillChangeToPlans = targetNav === 'plans' && activeNav.value !== 'plans'
      if (targetNav !== activeNav.value) {
        activeNav.value = targetNav
      }
      if (!navWillChangeToPlans) {
        loadPlansList()
      }
      refreshReportsBadgeCounts()
    } else {
      window.removeEventListener('keydown', handleKeydown, true)
      plansAbortController?.abort()
      if (plansSearchTimer) {
        window.clearTimeout(plansSearchTimer)
        plansSearchTimer = null
      }
    }
  },
  { immediate: true },
)

watch(activeNav, (nav) => {
  searchQuery.value = ''
  if (nav === 'plans' && props.open) {
    plansNotice.value = ''
    loadPlansList({ resetOffset: true })
  }
})

watch(plansScenarioFilter, () => {
  if (activeNav.value === 'plans' && props.open) {
    loadPlansList({ resetOffset: true })
  }
})

watch(searchQuery, () => {
  if (!props.open) return
  if (activeNav.value === 'plans') {
    if (plansSearchTimer) window.clearTimeout(plansSearchTimer)
    plansSearchTimer = window.setTimeout(() => {
      plansSearchTimer = null
      loadPlansList({ resetOffset: true })
    }, 240)
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown, true)
  plansAbortController?.abort()
  if (plansSearchTimer) {
    window.clearTimeout(plansSearchTimer)
    plansSearchTimer = null
  }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="carrow-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="个人选址总览面板"
      @click.self="emit('close')"
    >
      <div class="carrow-window">
        <!-- 左侧冰蓝规划侧栏 -->
        <aside class="carrow-sidebar" aria-label="个人工作台导航">
          <div class="cs-brand">
            <span class="cs-bolt" aria-hidden="true">
              <svg viewBox="0 0 16 18" width="12" height="12" fill="none">
                <path d="M9.6 1.2 2.8 10h4.6L6.2 16.8 13 8H8.4L9.6 1.2Z" fill="currentColor" />
              </svg>
            </span>
            <strong>ChargeLink</strong>
          </div>

          <div class="cs-workspace">
            <strong>{{ props.workspace?.regionName || '许昌 · 魏都区' }}</strong>
            <span>{{ liveHexFeatures.length || 182 }} 网格 · {{ liveExistingStations.length || 247 }} 既有站</span>
          </div>

          <div class="cs-section-label">模块视图</div>
          <nav class="cs-nav">
            <button
              v-for="item in navItems"
              :key="item.key"
              type="button"
              class="cs-nav-item"
              :class="{ 'is-active': activeNav === item.key }"
              @click="activeNav = item.key"
            >
              <span>{{ item.label }}</span>
              <span v-if="item.badge || item.hasDot" class="cs-nav-badge-wrap">
                <i v-if="item.hasDot" class="cs-nav-red-dot" aria-label="有未读移动端报错提醒"></i>
                <em v-if="item.badge">{{ item.badge }}</em>
              </span>
            </button>
          </nav>

          <div class="cs-section-label">当前工作区态势</div>
          <div class="cs-queue">
            <div v-for="q in liveQueueItems" :key="q.key" class="cs-queue-row">
              <span class="cs-q-left">
                <i class="cs-q-dot" :class="q.tone"></i>
                {{ q.label }}
              </span>
              <strong class="tnum">{{ q.count }}</strong>
            </div>
          </div>

          <div class="cs-footer">
            <div class="cs-progress-card">
              <div class="cs-pc-head">
                <span>10 分钟需求覆盖率</span>
                <strong class="tnum">{{ sidebarProgressPct }}%</strong>
              </div>
              <div class="cs-pc-sub">
                <template v-if="hasAddedStations">
                  <strong>{{ liveAddedStations.length }} 站</strong> 已纳入当前方案
                </template>
                <template v-else>
                  <strong>现状基线</strong> · 尚未新增站点
                </template>
              </div>
              <div class="cs-pc-track"><i :style="{ width: `${sidebarProgressPct}%` }"></i></div>
            </div>

            <div class="cs-user-row">
              <span class="cs-user-ico" aria-hidden="true">{{ plannerName.slice(0, 1).toUpperCase() }}</span>
              <div class="cs-user-meta">
                <strong>{{ plannerName }}</strong>
                <span>高级规划师 · CL-0418</span>
              </div>
            </div>
          </div>
        </aside>

        <!-- 右侧白色主面板 -->
        <main class="carrow-main">
          <!-- 顶栏 -->
          <header class="cm-topbar">
            <div class="cm-crumb">
              <span>{{ plannerName }} · 魏都规划组</span>
              <i>/</i>
              <strong>{{ NAV_TITLE_MAP[activeNav] || '选址总览' }}</strong>
            </div>
            <div class="cm-utils">
              <label v-if="activeNav !== 'compare'" class="cm-search">
                <input
                  ref="searchInputRef"
                  v-model="searchQuery"
                  type="text"
                  :placeholder="searchPlaceholder"
                  :aria-label="searchPlaceholder"
                />
                <kbd>⌘K</kbd>
              </label>
              <span class="cm-session"><i class="cm-online-dot"></i>{{ props.sessionExpiryLabel }}</span>
              <button
                type="button"
                class="cm-close-btn"
                title="关闭面板"
                aria-label="关闭个人选址总览面板"
                @click="emit('close')"
              >
                ×
              </button>
            </div>
          </header>

          <div class="cm-scroll-body">
            <!-- 「选址对比」真实数据不对称 Bento 多维图表视图 -->
            <template v-if="activeNav === 'compare'">
              <div class="cm-page-head">
                <div class="cm-title-wrap">
                  <h2>选址对比</h2>
                  <span>{{ liveScenarioLabel }} · {{ livePlanTitle }} · 实时同步主地图数据</span>
                </div>
                <div class="cm-filters">
                  <div
                    v-if="hasAddedStations && realSpatialMapModel.addedPins.length > 0"
                    class="cm-seg"
                    role="tablist"
                    aria-label="按新增站序号联动高亮"
                  >
                    <button type="button" :class="{ 'is-active': lockedCompareStep === null }" @click="lockedCompareStep = null">
                      全部 ({{ realSpatialMapModel.addedPins.length }} 站)
                    </button>
                    <button
                      v-for="pin in realSpatialMapModel.addedPins"
                      :key="pin.step"
                      type="button"
                      :class="{ 'is-active': activeCompareStep === pin.step }"
                      @click="toggleLockedCompareStep(pin.step)"
                    >
                      {{ pin.code }}
                    </button>
                  </div>
                  <span v-else class="cm-pill-tag">现状基线 · 未新增站点</span>
                </div>
              </div>

              <!-- 不对称 KPI 条：左侧覆盖率主卡加宽 + 右侧 3 指标紧凑卡 -->
              <div class="cmp-kpi-strip">
                <article
                  v-for="kpi in compareKpis"
                  :key="kpi.key"
                  class="cmp-kpi-card"
                  :class="{ 'is-featured': kpi.featured }"
                >
                  <div class="cmp-kpi-top">
                    <span class="cmp-kpi-label">{{ kpi.label }}</span>
                    <span class="cmp-kpi-delta tnum" :class="kpi.deltaTone">{{ kpi.delta }}</span>
                  </div>
                  <strong class="cmp-kpi-val tnum">{{ kpi.value }}</strong>
                  <div v-if="kpi.featured" class="cmp-kpi-track" aria-hidden="true">
                    <span class="cmp-kpi-base" :style="{ width: `${kpi.basePct}%` }"></span>
                    <span v-if="hasAddedStations && kpi.afterPct > kpi.basePct" class="cmp-kpi-gain" :style="{ width: `${kpi.afterPct - kpi.basePct}%` }"></span>
                  </div>
                  <span class="cmp-kpi-sub">{{ kpi.sub }}</span>
                </article>
              </div>

              <!-- 第一行不对称 Bento（1.42fr : 1fr）：真实魏都六边形空间分布（宽） + 洛伦兹曲线（方） -->
              <div class="cmp-bento-row is-row-top">
                <section class="cmp-card">
                  <div class="cmp-card-head">
                    <div>
                      <h3>空间布局与增量覆盖图</h3>
                      <p>
                        {{ hasAddedStations
                          ? '真实魏都六边形网格 + 既有站 + 当前新增站点（鼠标悬停任意网格或站点查看具体地点）'
                          : '当前未新增站点，默认展示真实魏都需求网格与既有站点（鼠标悬停查看具体地点）' }}
                      </p>
                    </div>
                    <span class="cmp-card-tag tnum" :class="{ 'is-blue': hasAddedStations }">
                      {{ hasAddedStations ? `新增 ${realSpatialMapModel.addedPins.length} 站` : '仅现状基线' }}
                    </span>
                  </div>

                  <div class="cmp-svg-frame is-spatial" @mouseleave="clearSpatialTip">
                    <svg
                      v-if="realSpatialMapModel.ready"
                      :viewBox="`0 0 ${SPATIAL_SVG_W} ${SPATIAL_SVG_H}`"
                      class="cmp-svg"
                      role="img"
                      aria-label="魏都区真实六边形空间布局与增量覆盖图"
                    >
                      <!-- 真实 182 块魏都区六边形网格 -->
                      <polygon
                        v-for="hex in realSpatialMapModel.hexes"
                        :key="hex.gridId"
                        :points="hex.points"
                        class="cmp-hex-poly"
                        :class="[
                          `is-lvl-${hex.level}`,
                          {
                            'is-improved': hex.improved,
                            'is-blind': hex.blind,
                          },
                        ]"
                        @mouseenter="showSpatialTip({
                          title: `网格 ${hex.gridId}`,
                          subtitle: hex.locationText,
                          meta: hex.beforeMin != null
                            ? (hasAddedStations && hex.afterMin != null && hex.dropMin > 0
                              ? `车程 ${hex.beforeMin} → ${hex.afterMin} 分 · 缩短 ${hex.dropMin} 分`
                              : `现状最近车程 ${hex.beforeMin} 分${hex.demand != null ? ` · 需求指数 ${hex.demand}` : ''}`)
                            : `10 分钟车程盲区${hex.demand != null ? ` · 需求指数 ${hex.demand}` : ''}`,
                          tone: hex.improved ? 'is-ok' : (hex.blind ? 'is-danger' : 'is-blue'),
                        }, hex.cx, hex.cy)"
                      />

                      <!-- 真实既有充电站圆点 -->
                      <circle
                        v-for="ex in realSpatialMapModel.existingDots"
                        :key="ex.id"
                        :cx="ex.cx"
                        :cy="ex.cy"
                        :r="ex.relieved ? 3.2 : 2.1"
                        class="cmp-ex-dot"
                        :class="{ 'is-relieved': ex.relieved }"
                        @mouseenter="showSpatialTip({
                          title: ex.name,
                          subtitle: ex.address,
                          meta: ex.reliefText || `${ex.guns != null ? `${ex.guns} 枪` : '既有站'}${ex.powerKw != null ? ` · ${Math.round(ex.powerKw)} kW` : ''}`,
                          tone: ex.relieved ? 'is-ok' : 'is-blue',
                        }, ex.cx, ex.cy)"
                      />

                      <!-- 仅在存在新增站点时绘制新增点位与增量服务圈（未新增默认不显示） -->
                      <g
                        v-for="pin in realSpatialMapModel.addedPins"
                        :key="pin.id"
                        class="cmp-new-group"
                        :class="{
                          'is-highlighted': activeCompareStep === pin.step,
                          'is-dimmed': activeCompareStep !== null && activeCompareStep !== pin.step,
                        }"
                        @mouseenter="hoveredCompareStep = pin.step; showSpatialTip({
                          title: `${pin.code} · ${pin.name}`,
                          subtitle: pin.address,
                          meta: `${pin.gunText} · 边际 ${pin.gainText}`,
                          tone: 'is-new',
                        }, pin.cx, pin.cy)"
                        @mouseleave="hoveredCompareStep = null"
                        @click="toggleLockedCompareStep(pin.step)"
                      >
                        <circle :cx="pin.cx" :cy="pin.cy" :r="pin.r" class="cmp-new-ring" />
                        <circle :cx="pin.cx" :cy="pin.cy" r="4.8" class="cmp-new-dot" />
                        <text :x="pin.cx" :y="pin.cy - 9" text-anchor="middle" class="cmp-new-tag tnum">{{ pin.code }}</text>
                      </g>
                    </svg>
                    <div v-else class="cmp-empty-chart">等待主地图加载魏都区六边形网格…</div>

                    <!-- 悬停具体地点悬浮提示卡 -->
                    <div
                      v-if="hoveredSpatialTip"
                      class="cmp-hover-tooltip"
                      :style="{ left: `${hoveredSpatialTip.xPct}%`, top: `${hoveredSpatialTip.yPct}%` }"
                    >
                      <div class="cmp-ht-head">
                        <span class="cmp-ht-dot" :class="hoveredSpatialTip.tone"></span>
                        <strong>{{ hoveredSpatialTip.title }}</strong>
                      </div>
                      <p class="cmp-ht-loc">{{ hoveredSpatialTip.subtitle }}</p>
                      <span class="cmp-ht-meta tnum">{{ hoveredSpatialTip.meta }}</span>
                    </div>
                  </div>

                  <div class="cmp-legend">
                    <span><i class="cmp-dot is-ex"></i>既有充电站 ({{ realSpatialMapModel.existingDots.length }})</span>
                    <span v-if="hasAddedStations"><i class="cmp-dot is-new"></i>新增站点 &amp; 服务圈 ({{ realSpatialMapModel.addedPins.length }})</span>
                    <span><i class="cmp-box is-hot"></i>高需求六边形网格</span>
                    <span><i class="cmp-box is-blind"></i>10 分钟盲区格</span>
                  </div>
                </section>

                <section class="cmp-card">
                  <div class="cmp-card-head">
                    <div>
                      <h3>空间公平性洛伦兹曲线</h3>
                      <p>曲线越贴近 45° 对角线，充电资源分配越均衡</p>
                    </div>
                    <span v-if="lorenzCompareChart" class="cmp-card-tag is-ok tnum">
                      Gini {{ (lorenzCompareChart.showAfter ? lorenzCompareChart.afterGini : lorenzCompareChart.beforeGini).toFixed(2) }}
                    </span>
                  </div>

                  <div class="cmp-svg-frame">
                    <svg v-if="lorenzCompareChart" viewBox="0 0 290 202" class="cmp-svg" role="img" aria-label="空间公平性洛伦兹曲线">
                      <line
                        v-for="tk in lorenzCompareChart.yTicks"
                        :key="`ly-${tk.v}`"
                        :x1="lorenzCompareChart.x0"
                        :y1="tk.y"
                        :x2="lorenzCompareChart.x1"
                        :y2="tk.y"
                        class="cmp-grid-line"
                      />
                      <text
                        v-for="tk in lorenzCompareChart.yTicks"
                        :key="`lyt-${tk.v}`"
                        :x="lorenzCompareChart.x0 - 6"
                        :y="tk.y + 3"
                        text-anchor="end"
                        class="cmp-axis-tick tnum"
                      >
                        {{ tk.v }}%
                      </text>
                      <text
                        v-for="tk in lorenzCompareChart.xTicks"
                        :key="`lxt-${tk.v}`"
                        :x="tk.x"
                        :y="lorenzCompareChart.y0 + 14"
                        text-anchor="middle"
                        class="cmp-axis-tick tnum"
                      >
                        {{ tk.v }}%
                      </text>
                      <line :x1="lorenzCompareChart.x0" :y1="lorenzCompareChart.y0" :x2="lorenzCompareChart.x1" :y2="lorenzCompareChart.y0" class="cmp-axis-line" />
                      <line :x1="lorenzCompareChart.x0" :y1="lorenzCompareChart.y0" :x2="lorenzCompareChart.x0" :y2="lorenzCompareChart.y1" class="cmp-axis-line" />
                      <line :x1="lorenzCompareChart.x0" :y1="lorenzCompareChart.y0" :x2="lorenzCompareChart.x1" :y2="lorenzCompareChart.y1" class="cmp-eq-line" />
                      <polygon v-if="lorenzCompareChart.showAfter" :points="lorenzCompareChart.bandPts" class="cmp-lorenz-band" />
                      <polyline :points="lorenzCompareChart.beforePts" class="cmp-lorenz-before" />
                      <polyline v-if="lorenzCompareChart.showAfter" :points="lorenzCompareChart.afterPts" class="cmp-lorenz-after" />
                      <text :x="lorenzCompareChart.x0 + 8" :y="lorenzCompareChart.y1 + 14" class="cmp-inline-callout tnum">
                        {{ lorenzCompareChart.showAfter
                          ? `Gini ${lorenzCompareChart.beforeGini.toFixed(2)} → ${lorenzCompareChart.afterGini.toFixed(2)}`
                          : `现状 Gini = ${lorenzCompareChart.beforeGini.toFixed(2)}` }}
                      </text>
                      <text :x="(lorenzCompareChart.x0 + lorenzCompareChart.x1) / 2" :y="lorenzCompareChart.y0 + 27" text-anchor="middle" class="cmp-axis-title">累计需求网格比例 (%)</text>
                    </svg>
                    <div v-else class="cmp-empty-chart">暂无当前情景公平性曲线数据</div>
                  </div>

                  <div class="cmp-legend">
                    <span><i class="cmp-line is-eq"></i>绝对公平线</span>
                    <span v-if="lorenzCompareChart"><i class="cmp-line is-base"></i>现状 ({{ lorenzCompareChart.beforeGini.toFixed(2) }})</span>
                    <span v-if="lorenzCompareChart?.showAfter"><i class="cmp-line is-after"></i>新增后 ({{ lorenzCompareChart.afterGini.toFixed(2) }})</span>
                  </div>
                </section>
              </div>

              <!-- 第二行反向不对称 Bento（1fr : 1.42fr）：分圈层寻桩时间（紧凑） + 边际收益递增（宽） -->
              <div class="cmp-bento-row is-row-bottom">
                <section class="cmp-card">
                  <div class="cmp-card-head">
                    <div>
                      <h3>分圈层平均寻桩时间对比</h3>
                      <p>{{ hasAddedStations ? '对比建前/建后各圈层平均车程，聚焦边缘与盲区改善' : '展示当前情景各圈层现状平均到站车程' }}</p>
                    </div>
                    <span class="cmp-card-tag tnum">
                      {{ hasAddedStations && liveSpatialImpact?.avgMinutesDrop > 0 ? `-${liveSpatialImpact.avgMinutesDrop.toFixed(2)} 分` : '现状耗时' }}
                    </span>
                  </div>

                  <div class="cmp-svg-frame">
                    <svg v-if="zoneCompareChart" viewBox="0 0 310 196" class="cmp-svg" role="img" aria-label="分圈层平均寻桩时间对比图">
                      <line
                        v-for="tk in zoneCompareChart.ticks"
                        :key="`zy-${tk.v}`"
                        :x1="zoneCompareChart.padL"
                        :y1="tk.y"
                        :x2="zoneCompareChart.rightX"
                        :y2="tk.y"
                        class="cmp-grid-line"
                      />
                      <text
                        v-for="tk in zoneCompareChart.ticks"
                        :key="`zyt-${tk.v}`"
                        :x="zoneCompareChart.padL - 6"
                        :y="tk.y + 3"
                        text-anchor="end"
                        class="cmp-axis-tick tnum"
                      >
                        {{ tk.v }}m
                      </text>
                      <line :x1="zoneCompareChart.padL" :y1="zoneCompareChart.baseY" :x2="zoneCompareChart.rightX" :y2="zoneCompareChart.baseY" class="cmp-axis-line" />
                      <g v-for="item in zoneCompareChart.items" :key="item.key">
                        <template v-if="item.before != null">
                          <rect
                            :x="hasAddedStations ? item.cx - 16 : item.cx - 9"
                            :y="item.y0"
                            :width="hasAddedStations ? 14 : 18"
                            :height="item.h0"
                            rx="4"
                            class="cmp-bar-before"
                          />
                          <text
                            :x="hasAddedStations ? item.cx - 9 : item.cx"
                            :y="item.y0 - 4"
                            text-anchor="middle"
                            class="cmp-bar-val is-muted tnum"
                          >
                            {{ item.before }}
                          </text>
                          <template v-if="hasAddedStations && item.after != null">
                            <rect :x="item.cx + 2" :y="item.y1" width="14" :height="item.h1" rx="4" class="cmp-bar-after" />
                            <text :x="item.cx + 9" :y="item.y1 - 4" text-anchor="middle" class="cmp-bar-val is-strong tnum">{{ item.after }}</text>
                          </template>
                        </template>
                        <text v-else :x="item.cx" :y="zoneCompareChart.baseY - 8" text-anchor="middle" class="cmp-axis-tick">—</text>
                        <text :x="item.cx" :y="zoneCompareChart.baseY + 15" text-anchor="middle" class="cmp-axis-tick">{{ item.label }}</text>
                      </g>
                    </svg>
                    <div v-else class="cmp-empty-chart">暂无当前情景圈层车程数据</div>
                  </div>

                  <div class="cmp-legend">
                    <span><i class="cmp-box is-base"></i>优化前（现状）</span>
                    <span v-if="hasAddedStations"><i class="cmp-box is-after"></i>新增后（当前方案）</span>
                  </div>
                </section>

                <section class="cmp-card">
                  <div class="cmp-card-head">
                    <div>
                      <h3>边际收益递增曲线 (K)</h3>
                      <p>{{ hasAddedStations ? '柱状为单站净增覆盖贡献，折线为累计覆盖率，悬停可联动定位' : '当前仅展示 K=0 现状基线，在主地图新增站点后自动绘制 K=1…N 递增曲线' }}</p>
                    </div>
                    <span class="cmp-card-tag is-blue tnum">
                      {{ hasAddedStations
                        ? `K=${liveAddedStations.length} 达 ${formatSafePct(liveSpatialImpact?.afterCoveragePct)}`
                        : `K=0 基准 ${formatSafePct(liveSpatialImpact?.beforeCoveragePct)}` }}
                    </span>
                  </div>

                  <div class="cmp-svg-frame">
                    <svg v-if="marginalCompareChart" viewBox="0 0 460 196" class="cmp-svg" role="img" aria-label="边际收益递增曲线图">
                      <line
                        v-for="tk in marginalCompareChart.ticks"
                        :key="`my-${tk.v}`"
                        :x1="marginalCompareChart.padL"
                        :y1="tk.y"
                        :x2="marginalCompareChart.rightX"
                        :y2="tk.y"
                        class="cmp-grid-line"
                      />
                      <text
                        v-for="tk in marginalCompareChart.ticks"
                        :key="`myt-${tk.v}`"
                        :x="marginalCompareChart.padL - 6"
                        :y="tk.y + 3"
                        text-anchor="end"
                        class="cmp-axis-tick tnum"
                      >
                        {{ tk.v }}%
                      </text>
                      <line :x1="marginalCompareChart.padL" :y1="marginalCompareChart.baseY" :x2="marginalCompareChart.rightX" :y2="marginalCompareChart.baseY" class="cmp-axis-line" />
                      <polygon v-if="marginalCompareChart.areaPoints" :points="marginalCompareChart.areaPoints" class="cmp-cov-area" />

                      <g
                        v-for="pt in marginalCompareChart.points"
                        :key="`ms-${pt.step}`"
                        class="cmp-step-group"
                        :class="{ 'is-active': activeCompareStep === pt.step }"
                        @mouseenter="pt.step > 0 && (hoveredCompareStep = pt.step)"
                        @mouseleave="hoveredCompareStep = null"
                        @click="pt.step > 0 && toggleLockedCompareStep(pt.step)"
                      >
                        <rect
                          v-if="pt.step > 0 && pt.barH > 0"
                          :x="pt.x - 12"
                          :y="pt.barY"
                          width="24"
                          :height="pt.barH"
                          rx="5"
                          class="cmp-gain-bar"
                        />
                        <text
                          v-if="pt.step > 0 && pt.gain > 0"
                          :x="pt.x"
                          :y="pt.barY - 5"
                          text-anchor="middle"
                          class="cmp-gain-label tnum"
                        >
                          +{{ pt.gain }}%
                        </text>
                        <text
                          :x="pt.x"
                          :y="marginalCompareChart.baseY + 16"
                          text-anchor="middle"
                          class="cmp-axis-tick tnum"
                          :class="{ 'is-bold': activeCompareStep === pt.step || pt.step === marginalCompareChart.points.length - 1 }"
                        >
                          {{ pt.label }}
                        </text>
                      </g>

                      <polyline v-if="marginalCompareChart.points.length > 1" :points="marginalCompareChart.polyline" class="cmp-cov-line" />
                      <g v-for="pt in marginalCompareChart.points" :key="`md-${pt.step}`">
                        <circle
                          :cx="pt.x"
                          :cy="pt.y"
                          :r="activeCompareStep === pt.step ? 5.5 : 4"
                          class="cmp-cov-dot"
                        />
                        <text
                          :x="pt.x"
                          :y="pt.y - 9"
                          text-anchor="middle"
                          class="cmp-cov-label tnum"
                        >
                          {{ pt.cov }}%
                        </text>
                      </g>
                    </svg>
                    <div v-else class="cmp-empty-chart">暂无当前情景边际递增数据</div>
                  </div>

                  <div class="cmp-legend">
                    <span v-if="hasAddedStations"><i class="cmp-box is-gain"></i>单站净增覆盖 (+Δ%)</span>
                    <span><i class="cmp-line is-after"></i>累计需求覆盖率 (%)</span>
                  </div>
                </section>
              </div>
            </template>

            <!-- 「方案库」PostgreSQL 实时归档管理视图 -->
            <template v-else-if="activeNav === 'plans'">
              <div class="cm-page-head">
                <div class="cm-title-wrap">
                  <h2>方案库</h2>
                  <span>PostgreSQL 持久化档案 · 共 {{ plansTotal }} 套已保存选址方案</span>
                </div>
                <div class="cm-filters">
                  <select
                    v-model="plansScenarioFilter"
                    class="cp-select"
                    aria-label="按情景筛选方案"
                  >
                    <option value="">全部情景</option>
                    <option v-for="opt in PLAN_SCENARIO_OPTIONS" :key="opt.key" :value="opt.key">
                      {{ opt.label }}
                    </option>
                  </select>
                  <button
                    type="button"
                    class="cp-refresh-btn"
                    :disabled="plansLoading"
                    @click="loadPlansList()"
                  >
                    {{ plansLoading ? '加载中…' : '刷新' }}
                  </button>
                </div>
              </div>

              <!-- 顶部 3 列摘要卡 -->
              <div class="cp-summary-row">
                <article class="cmp-kpi-card is-featured">
                  <div class="cmp-kpi-top">
                    <span class="cmp-kpi-label">已归档方案</span>
                    <span class="cmp-kpi-delta is-blue tnum">PostgreSQL</span>
                  </div>
                  <strong class="cmp-kpi-val tnum">{{ plansTotal }} 套</strong>
                  <span class="cmp-kpi-sub">支持跨时段检索、备注编辑与 JSON / CSV 导出</span>
                </article>
                <article class="cmp-kpi-card">
                  <div class="cmp-kpi-top">
                    <span class="cmp-kpi-label">当前页最高覆盖</span>
                    <span class="cmp-kpi-delta is-ok tnum">10 分钟</span>
                  </div>
                  <strong class="cmp-kpi-val tnum">{{ plansBestCoverageText }}</strong>
                  <span class="cmp-kpi-sub">按当前筛选结果实时统计</span>
                </article>
                <article class="cmp-kpi-card">
                  <div class="cmp-kpi-top">
                    <span class="cmp-kpi-label">最近归档时间</span>
                  </div>
                  <strong class="cmp-kpi-val cp-time-val tnum">{{ plansLatestTimeText }}</strong>
                  <span class="cmp-kpi-sub">点击下方任意方案查看明细与编辑备注</span>
                </article>
              </div>

              <div v-if="plansError" class="cp-banner is-error" role="alert">
                <span>{{ plansError }}</span>
                <button type="button" class="cp-inline-btn" @click="loadPlansList()">重试</button>
              </div>
              <div v-else-if="plansNotice" class="cp-banner is-ok" role="status">
                <span>{{ plansNotice }}</span>
              </div>

              <!-- 不对称双栏：左侧方案清单（1.52fr） + 右侧选中方案详情与备注编辑（1fr） -->
              <div class="cp-main-grid">
                <section class="cp-list-card">
                  <div class="cm-tp-head">
                    <div class="cm-tp-title">
                      <strong>方案档案清单</strong>
                      <span>第 {{ plansCurrentPage }} / {{ plansTotalPages }} 页 · 本页 {{ plansItems.length }} 套</span>
                    </div>
                  </div>

                  <div v-if="plansLoading && plansItems.length === 0" class="cp-empty">
                    正在从数据库加载方案列表…
                  </div>
                  <div v-else-if="plansItems.length === 0" class="cp-empty">
                    暂无匹配的选址方案；可在「新增选址」地图工具栏保存当前方案到此档案库。
                  </div>
                  <div v-else class="cp-table">
                    <div class="cp-tr is-head">
                      <span>方案名称</span>
                      <span>情景</span>
                      <span>站点</span>
                      <span>覆盖率</span>
                      <span>操作</span>
                    </div>
                    <div
                      v-for="plan in plansItems"
                      :key="plan.id"
                      class="cp-tr is-body"
                      :class="{ 'is-selected': selectedPlan?.id === plan.id }"
                      role="button"
                      tabindex="0"
                      @click="syncSelectedPlan(plan)"
                      @keydown.enter="syncSelectedPlan(plan)"
                    >
                      <span class="cp-name-cell">
                        <em class="cp-id-pill tnum">#{{ plan.id }}</em>
                        <strong :title="plan.name">{{ plan.name }}</strong>
                      </span>
                      <span class="cp-scen-cell">{{ formatPlanScenario(plan.scenario) }}</span>
                      <span class="tnum">{{ (plan.selected_candidate_ids || []).length }} / {{ plan.max_stations ?? 5 }} 站</span>
                      <strong class="cp-cov-cell tnum">{{ formatPlanCoverage(plan.coverage_rate) }}</strong>
                      <span class="cp-row-acts" @click.stop>
                        <button type="button" class="cp-mini-btn" title="导出 JSON" @click="handleExportPlan(plan, 'json')">JSON</button>
                        <button type="button" class="cp-mini-btn" title="导出 CSV" @click="handleExportPlan(plan, 'csv')">CSV</button>
                        <button
                          type="button"
                          class="cp-mini-btn is-danger"
                          :disabled="busyPlanId === plan.id"
                          @click="handleDeletePlan(plan)"
                        >
                          {{ busyPlanId === plan.id ? '…' : '删除' }}
                        </button>
                      </span>
                    </div>
                  </div>

                  <div v-if="plansTotal > PLAN_PAGE_SIZE" class="cp-pager">
                    <button
                      type="button"
                      class="cp-mini-btn"
                      :disabled="plansOffset === 0 || plansLoading"
                      @click="goPlansPage(-1)"
                    >
                      上一页
                    </button>
                    <span class="tnum">{{ plansCurrentPage }} / {{ plansTotalPages }}</span>
                    <button
                      type="button"
                      class="cp-mini-btn"
                      :disabled="plansOffset + PLAN_PAGE_SIZE >= plansTotal || plansLoading"
                      @click="goPlansPage(1)"
                    >
                      下一页
                    </button>
                  </div>
                </section>

                <aside class="cp-detail-card">
                  <template v-if="selectedPlan">
                    <div class="cm-fc-head">
                      <strong>✦ 方案详情 #{{ selectedPlan.id }}</strong>
                      <span class="tnum">{{ formatPlanTime(selectedPlan.created_at) }}</span>
                    </div>

                    <div class="cp-detail-title">
                      <h4>{{ selectedPlan.name }}</h4>
                      <span class="cm-fc-pill is-blue">{{ formatPlanScenario(selectedPlan.scenario) }}</span>
                    </div>

                    <dl class="cp-detail-dl">
                      <div>
                        <dt>10 分钟覆盖率</dt>
                        <dd class="tnum">{{ formatPlanCoverage(selectedPlan.coverage_rate) }}</dd>
                      </div>
                      <div>
                        <dt>车程 / 预算上限</dt>
                        <dd class="tnum">{{ selectedPlan.threshold_minutes ?? 10 }} 分 · 最多 {{ selectedPlan.max_stations ?? 5 }} 站</dd>
                      </div>
                      <div>
                        <dt>包含站位</dt>
                        <dd class="tnum">
                          {{ (selectedPlan.selected_candidate_ids || []).length > 0 ? selectedPlan.selected_candidate_ids.join(' / ') : '未记录站号' }}
                        </dd>
                      </div>
                    </dl>

                    <label class="cp-note-box">
                      <span>方案备注（实时同步 PostgreSQL）</span>
                      <textarea
                        v-model="editingPlanNote"
                        rows="3"
                        placeholder="补充配电复核意见、建设优先级或评审结论…"
                      ></textarea>
                    </label>

                    <div class="cp-detail-foot">
                      <div class="cp-export-group">
                        <button type="button" class="cp-mini-btn" @click="handleExportPlan(selectedPlan, 'json')">导出 JSON</button>
                        <button type="button" class="cp-mini-btn" @click="handleExportPlan(selectedPlan, 'csv')">导出 CSV</button>
                      </div>
                      <button
                        type="button"
                        class="cm-sign-btn"
                        :disabled="savingPlanNote"
                        @click="handleSavePlanNote"
                      >
                        {{ savingPlanNote ? '保存中…' : '保存备注' }}
                      </button>
                    </div>
                  </template>
                  <div v-else class="cp-empty">
                    选择左侧任一方案查看详情与编辑备注。
                  </div>
                </aside>
              </div>
            </template>

            <!-- 「报错单」移动端错误提醒接收与工单处理视图（含 CL-PROTO/1.0 配对与 SSE 实时推送） -->
            <template v-else-if="activeNav === 'reports'">
              <ErrorReportsPanel
                :active="props.open && activeNav === 'reports'"
                :search-query="searchQuery"
                :unread-count="reportsUnreadCount"
                :existing-stations="liveExistingStations"
                :sse-connected="props.sseConnected"
                :live-report-event="props.liveReportEvent"
                @unread-count-change="cnt => { reportsUnreadCount = cnt; emit('unread-count-change', cnt) }"
                @total-count-change="cnt => { reportsTotal = cnt }"
                @focus-report-location="handleFocusReportFromPanel"
                @collab-event="evt => emit('collab-event', evt)"
              />
            </template>

            <!-- 默认：个人选址总览视图（实时同步主工作区，未新增不虚构增量） -->
            <template v-else>
            <!-- 标题与情景 -->
            <div class="cm-page-head">
              <div class="cm-title-wrap">
                <h2>选址总览</h2>
                <span>
                  {{ overviewUsingSavedPlan
                    ? `最新保存方案：${latestSavedPlan.name} · 保存于 ${formatPlanTime(latestSavedPlan.created_at)}`
                    : `${livePlanTitle} · 与当前地图情景实时联动` }}
                </span>
              </div>
              <div class="cm-filters">
                <div v-if="latestSavedPlan && hasAddedStations" class="cm-seg is-sm" role="tablist" aria-label="总览数据来源">
                  <button type="button" :class="{ 'is-active': overviewSourceMode === 'saved' }" @click="overviewSourceMode = 'saved'">最新保存方案</button>
                  <button type="button" :class="{ 'is-active': overviewSourceMode === 'live' }" @click="overviewSourceMode = 'live'">当前新增草稿</button>
                </div>
                <span class="cm-pill-tag">{{ overviewUsingSavedPlan ? formatPlanScenario(latestSavedPlan.scenario) : liveScenarioLabel }}</span>
              </div>
            </div>

            <!-- Hero KPI + 3 列摘要条 -->
            <div class="cm-hero-row">
              <div class="cm-hero-kpi">
                <span class="cm-hk-label">
                  {{ overviewUsingSavedPlan
                    ? '最新保存方案 · 10 分钟需求覆盖率'
                    : (hasAddedStations ? '建后 10 分钟需求覆盖率（当前草稿）' : '现状 10 分钟需求覆盖率（基线）') }}
                </span>
                <div class="cm-hk-val-line">
                  <strong class="tnum">
                    {{ formatSafePct(overviewDisplayCoveragePct) }}
                  </strong>
                  <span v-if="overviewUsingSavedPlan">
                    方案 #{{ latestSavedPlan.id }} · 共 {{ (latestSavedPlan.selected_candidate_ids || []).length || overviewSavedSiteRows.length }} 站 · 已归档
                  </span>
                  <span v-else-if="liveSpatialImpact">
                    {{ hasAddedStations
                      ? `基线 ${formatSafePct(liveSpatialImpact.beforeCoveragePct)} · 净增 ${formatSafeSignedPct(liveSpatialImpact.gainPctPoints ?? 0)}`
                      : `当前未新增站点 · 全区 ${liveHexFeatures.length || 182} 格实测基线` }}
                  </span>
                </div>
                <div class="cm-hk-legend">
                  <span v-if="hasAddedStations || overviewUsingSavedPlan"><i style="background: #2563eb"></i>新增可达性提升</span>
                  <span><i style="background: #93c5fd"></i>当前选中片区</span>
                  <span><i style="background: #cbd5e1"></i>重点片区现状可达性</span>
                </div>
              </div>

              <div class="cm-summary-strip">
                <div class="cm-ss-cell">
                  <span>{{ overviewUsingSavedPlan ? '已归档方案数' : (hasAddedStations ? '盲区清零' : '现状盲区') }}</span>
                  <strong class="tnum">
                    {{ overviewUsingSavedPlan
                      ? `${plansTotal} 套`
                      : (liveSpatialImpact
                        ? (hasAddedStations
                          ? `${liveSpatialImpact.newlyCoveredGridCount} / ${liveSpatialImpact.baselineBlindCount} 格`
                          : `${liveSpatialImpact.baselineBlindCount} 格`)
                        : '—') }}
                  </strong>
                  <em class="is-blue">
                    {{ overviewUsingSavedPlan
                      ? `最新 #${latestSavedPlan.id} · ${formatPlanScenario(latestSavedPlan.scenario)}`
                      : (hasAddedStations ? `剩余盲区 ${liveSpatialImpact?.afterBlindCount ?? 0} 格` : '超 10 分钟车程区域') }}
                  </em>
                </div>
                <div class="cm-ss-cell">
                  <span>{{ overviewUsingSavedPlan ? '保存方案站数' : '新增与分流' }}</span>
                  <strong class="tnum">
                    {{ overviewUsingSavedPlan
                      ? `${(latestSavedPlan.selected_candidate_ids || []).length || overviewSavedSiteRows.length} / ${latestSavedPlan.max_stations ?? 5} 站`
                      : `${liveAddedStations.length} / ${liveRelievedStations.length} 站` }}
                  </strong>
                  <em :class="(overviewUsingSavedPlan || hasAddedStations) ? 'is-ok' : 'is-blue'">
                    {{ overviewUsingSavedPlan
                      ? `车程阈值 ${latestSavedPlan.threshold_minutes ?? 10} 分钟`
                      : (hasAddedStations ? `分流 ${liveRelievedStations.length} 座既有站` : '尚未新增候选站') }}
                  </em>
                </div>
                <div class="cm-ss-cell">
                  <span>{{ overviewUsingSavedPlan ? '方案目标覆盖' : '静态投资估算' }}</span>
                  <strong class="tnum">
                    {{ overviewUsingSavedPlan
                      ? formatPlanCoverage(latestSavedPlan.coverage_rate)
                      : (hasAddedStations && liveInvestment?.totalInvestmentWan != null
                        ? `¥${Number(liveInvestment.totalInvestmentWan).toFixed(1)}万`
                        : '—') }}
                  </strong>
                  <em class="is-ok">
                    {{ overviewUsingSavedPlan
                      ? '已同步至方案档案库'
                      : (hasAddedStations && liveInvestment?.paybackYears != null
                        ? `静态回本约 ${Number(liveInvestment.paybackYears).toFixed(1)} 年`
                        : (hasAddedStations ? '按当前站型实时测算' : '未新增暂不计投资')) }}
                  </em>
                </div>
              </div>
            </div>

            <!-- 真实前 10 重点网格可达性柱状图（悬停显示简洁地名与耗时，不暴露程序对象） -->
            <div v-if="overviewGridBars.length > 0" class="cm-chart-box">
              <div class="cm-y-axis tnum">
                <span>100</span>
                <span>60</span>
                <span>30</span>
                <span>0</span>
              </div>
              <div class="cm-bars">
                <button
                  v-for="bar in overviewGridBars"
                  :key="bar.key"
                  type="button"
                  class="cm-bar-col"
                  :class="{ 'is-selected': selectedGridKey === bar.key || hoveredGridBarKey === bar.key }"
                  @mouseenter="hoveredGridBarKey = bar.key"
                  @mouseleave="hoveredGridBarKey = ''"
                  @click="selectBar(bar)"
                >
                  <span
                    v-if="hoveredGridBarKey === bar.key || selectedGridKey === bar.key"
                    class="cm-bar-float-pill tnum"
                  >
                    {{ bar.locationText }} · {{ bar.beforeMin != null ? `${bar.beforeMin}分` : '盲区' }}{{ hasAddedStations && bar.dropMin > 0 ? `→${bar.afterMin}分` : '' }}
                  </span>
                  <div class="cm-bar-track">
                    <div
                      class="cm-bar-stack"
                      :style="{ height: `${Math.min(100, bar.base + bar.gain)}%` }"
                    >
                      <span
                        v-if="bar.gain > 0"
                        class="cm-bar-gain"
                        :style="{ height: `${(bar.gain / (bar.base + bar.gain)) * 100}%` }"
                      ></span>
                      <span class="cm-bar-base"></span>
                    </div>
                  </div>
                  <span class="cm-bar-label tnum">{{ bar.label }}</span>
                </button>
              </div>
            </div>

            <!-- 下半双栏：左侧保存方案/站点明细表 + 右侧保存方案成效卡 -->
            <div class="cm-bottom-grid">
              <section class="cm-table-panel">
                <div class="cm-tp-head">
                  <div class="cm-tp-title">
                    <strong>{{ overviewUsingSavedPlan ? '最新保存方案站点明细' : (hasAddedStations ? '当前选址与受分流站点明细' : '魏都区主力既有站基线') }}</strong>
                    <span>
                      {{ overviewUsingSavedPlan
                        ? `方案 #${latestSavedPlan.id} · 共 ${filteredRows.length} 座规划站`
                        : (hasAddedStations
                          ? `共 ${filteredRows.length} 项 · ${liveAddedStations.length} 座拟建`
                          : `暂无已保存方案 · 共 ${liveExistingStations.length} 座既有站`) }}
                    </span>
                  </div>
                  <div v-if="!overviewUsingSavedPlan && hasAddedStations" class="cm-seg is-sm" role="tablist">
                    <button type="button" :class="{ 'is-active': tableFilter === 'all' }" @click="tableFilter = 'all'">全部关联</button>
                    <button type="button" :class="{ 'is-active': tableFilter === 'proposed' }" @click="tableFilter = 'proposed'">仅拟建站</button>
                  </div>
                </div>

                <div class="cm-table-wrap">
                  <div class="cm-tr is-head">
                    <span>站点名称</span>
                    <span>网格</span>
                    <span>{{ hasAddedStations ? '投资 / 峰荷' : '规模' }}</span>
                    <span>{{ hasAddedStations ? '配置 / 成效' : '装机功率' }}</span>
                    <span>状态</span>
                  </div>
                  <button
                    v-for="row in filteredRows"
                    :key="row.id"
                    type="button"
                    class="cm-tr is-body"
                    :class="{ 'is-selected': selectedRow?.id === row.id }"
                    :title="row.address"
                    @click="selectRow(row)"
                  >
                    <span class="cm-cell-site">
                      <i class="cm-code-badge" :class="{ 'is-existing': row.isExisting }">{{ row.code }}</i>
                      <strong>{{ row.name }}</strong>
                    </span>
                    <span class="tnum">{{ row.grid }}</span>
                    <span class="tnum">{{ row.investOrLoad }}</span>
                    <span :class="row.effectTone">{{ row.effect }}</span>
                    <span class="cm-status-pill" :class="row.statusTone">• {{ row.status }}</span>
                  </button>
                </div>
              </section>

              <aside class="cm-final-card">
                <template v-if="selectedRow">
                  <div class="cm-fc-head">
                    <strong>{{ overviewUsingSavedPlan ? `最新保存方案成效 · #${latestSavedPlan.id}` : (hasAddedStations ? '当前新增草稿站卡' : '既有站基线卡') }}</strong>
                    <span class="tnum">{{ overviewUsingSavedPlan ? formatPlanScenario(latestSavedPlan.scenario) : liveScenarioLabel }}</span>
                  </div>

                  <div class="cm-fc-site">
                    <span class="cm-fc-badge">{{ selectedRow.code }}</span>
                    <div class="cm-fc-title">
                      <strong>{{ selectedRow.name }}</strong>
                      <span>{{ selectedRow.spec }}</span>
                    </div>
                    <span class="cm-fc-pill" :class="selectedRow.redlineTone">• {{ selectedRow.redline }}</span>
                  </div>

                  <div class="cm-fc-box">
                    {{ detailTab === 'summary' ? selectedRow.summary : selectedRow.paramsText }}
                  </div>

                  <div class="cm-fc-meta">
                    <div><span>负责规划师</span><strong>{{ plannerName }} · CL-0418</strong></div>
                    <div>
                      <span>{{ overviewUsingSavedPlan ? '归档方案名称' : '当前同步方案' }}</span>
                      <strong>{{ overviewUsingSavedPlan ? latestSavedPlan.name : livePlanTitle }}</strong>
                    </div>
                  </div>

                  <div class="cm-fc-foot">
                    <div class="cm-seg is-sm">
                      <button type="button" :class="{ 'is-active': detailTab === 'summary' }" @click="detailTab = 'summary'">摘要</button>
                      <button type="button" :class="{ 'is-active': detailTab === 'params' }" @click="detailTab = 'params'">参数</button>
                    </div>
                    <button
                      v-if="overviewUsingSavedPlan"
                      type="button"
                      class="cm-sign-btn"
                      @click="activeNav = 'plans'"
                    >
                      去方案库管理
                    </button>
                    <button
                      v-else-if="hasAddedStations"
                      type="button"
                      class="cm-sign-btn"
                      :class="{ 'is-done': signedOff }"
                      @click="signedOff = !signedOff"
                    >
                      {{ signedOff ? '✓ 已标记复核' : '✓ 标记方案复核' }}
                    </button>
                  </div>
                </template>
                <div v-else class="cp-empty">暂无可展示的方案明细。</div>
              </aside>
            </div>
            </template>
          </div>
        </main>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.carrow-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: radial-gradient(circle at 20% 10%, rgba(84, 135, 242, 0.42), rgba(15, 23, 42, 0.56));
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.carrow-window {
  --cw-ink-1: #0f172a;
  --cw-ink-2: #334155;
  --cw-ink-3: #475569;
  --cw-blue: #2563eb;
  --cw-blue-deep: #1d4ed8;
  --cw-ok: #047857;
  --cw-danger: #dc2626;
  --cw-glass-bg: rgba(255, 255, 255, 0.8);
  --cw-glass-border: rgba(100, 116, 139, 0.28);
  --cw-glass-shadow: 0 10px 28px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.94);

  width: min(1160px, 95vw);
  height: min(748px, 92vh);
  border-radius: 26px;
  background: linear-gradient(145deg, rgba(216, 232, 252, 0.94) 0%, rgba(226, 236, 249, 0.92) 52%, rgba(206, 224, 250, 0.95) 100%);
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  border: 1.5px solid rgba(255, 255, 255, 0.86);
  box-shadow: 0 30px 84px rgba(15, 23, 42, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.96);
  display: grid;
  grid-template-columns: 216px minmax(0, 1fr);
  overflow: hidden;
  color: var(--cw-ink-1);
}

.tnum {
  font-variant-numeric: tabular-nums;
}

/* 左侧栏 */
.carrow-sidebar {
  padding: 18px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
}

.cs-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 6px;
  font-size: 14px;
  color: var(--cw-blue-deep);
}

.cs-bolt {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: #ffffff;
  color: var(--cw-blue);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 6px rgba(53, 116, 226, 0.14);
}

.cs-workspace {
  padding: 10px 12px;
  border-radius: 18px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(16px);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cs-workspace strong { font-size: 12.5px; }
.cs-workspace span { font-size: 10.5px; color: var(--cw-ink-3); }

.cs-section-label {
  padding: 2px 8px 0;
  font-size: 10px;
  font-weight: 600;
  color: var(--cw-ink-3);
}

.cs-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cs-nav-item {
  height: 32px;
  padding: 0 10px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: var(--cw-ink-2);
  font-size: 12px;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
}

.cs-nav-item:hover { background: rgba(255, 255, 255, 0.55); }
.cs-nav-item.is-active {
  background: #ffffff;
  color: var(--cw-blue-deep);
  font-weight: 600;
  box-shadow: 0 2px 8px rgba(26, 33, 48, 0.06);
}

.cs-nav-item em {
  font-style: normal;
  font-size: 10.5px;
  color: var(--cw-ink-3);
}

.cs-nav-item.is-active em { color: var(--cw-blue); font-weight: 700; }

.cs-queue {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 8px;
}

.cs-queue-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--cw-ink-2);
}

.cs-q-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cs-q-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.cs-q-dot.is-blue { background: var(--cw-blue); }
.cs-q-dot.is-red { background: var(--cw-danger); }
.cs-q-dot.is-ok { background: var(--cw-ok); }

.cs-footer {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cs-progress-card {
  padding: 11px 12px;
  border-radius: 18px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(16px);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cs-pc-head {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--cw-ink-2);
}

.cs-pc-head strong { color: var(--cw-blue-deep); }
.cs-pc-sub { font-size: 11px; color: var(--cw-ink-2); }
.cs-pc-track { height: 4px; border-radius: 99px; background: #dbe6f8; overflow: hidden; }
.cs-pc-track i { display: block; height: 100%; background: var(--cw-blue); border-radius: 99px; }

.cs-user-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
}

.cs-user-ico {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: linear-gradient(135deg, #4c8bf5, #2563eb);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.cs-user-meta { display: flex; flex-direction: column; }
.cs-user-meta strong { font-size: 12px; }
.cs-user-meta span { font-size: 10px; color: var(--cw-ink-3); }

/* 右侧主区 */
.carrow-main {
  background: rgba(244, 248, 255, 0.72);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  border: 1.5px solid rgba(255, 255, 255, 0.84);
  border-radius: 22px;
  margin: 10px 10px 10px 0;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.92);
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.cm-topbar {
  height: 48px;
  padding: 0 18px;
  border-bottom: 1px solid #eef2f7;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}

.cm-crumb {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--cw-ink-3);
}
.cm-crumb i { font-style: normal; opacity: 0.5; }
.cm-crumb strong { color: var(--cw-ink-1); }

.cm-utils {
  display: flex;
  align-items: center;
  gap: 10px;
}

.cm-search {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px;
  border-radius: 8px;
  background: #f4f7fb;
  border: 1px solid #e7edf5;
}

.cm-search input {
  width: 132px;
  border: none;
  background: transparent;
  outline: none;
  font-size: 11.5px;
  color: var(--cw-ink-1);
}

.cm-search kbd {
  font-size: 9.5px;
  color: var(--cw-ink-3);
  background: #ffffff;
  padding: 1px 4px;
  border-radius: 4px;
  border: 1px solid #e2e8f0;
}

.cm-session {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--cw-ink-2);
}

.cm-online-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cw-ok);
}

.cm-close-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: #f1f5f9;
  color: #475569;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.cm-close-btn:hover { background: #e2e8f0; color: #0f172a; }

.cm-scroll-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 20px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.cm-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.cm-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.cm-title-wrap h2 { margin: 0; font-size: 19px; font-weight: 700; }
.cm-title-wrap span { font-size: 11.5px; color: var(--cw-ink-3); }

.cm-filters {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cm-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 9px;
  background: #f1f5f9;
  gap: 2px;
}
.cm-seg button {
  height: 24px;
  padding: 0 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 11px;
  color: var(--cw-ink-2);
  cursor: pointer;
}
.cm-seg button.is-active {
  background: #ffffff;
  color: var(--cw-ink-1);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.cm-pill-tag {
  padding: 4px 10px;
  border-radius: 9px;
  background: #f4f7fb;
  border: 1px solid #e7edf5;
  font-size: 11px;
  color: var(--cw-ink-2);
}

.cm-hero-row {
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 16px;
  border-radius: 20px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
}

.cm-hero-kpi {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.cm-hk-label { font-size: 11px; color: var(--cw-ink-3); }
.cm-hk-val-line { display: flex; align-items: baseline; gap: 10px; }
.cm-hk-val-line strong { font-size: 32px; font-weight: 800; letter-spacing: -0.02em; }
.cm-hk-val-line span { font-size: 11.5px; color: var(--cw-ink-3); }
.cm-hk-legend { display: flex; gap: 12px; font-size: 10.5px; color: var(--cw-ink-3); margin-top: 2px; }
.cm-hk-legend span { display: inline-flex; align-items: center; gap: 4px; }
.cm-hk-legend i { width: 6px; height: 6px; border-radius: 50%; }

.cm-summary-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(112px, 1fr));
  gap: 10px;
  padding: 10px 14px;
  border-radius: 18px;
  background: rgba(241, 246, 255, 0.82);
  border: 1.5px solid rgba(37, 99, 235, 0.18);
}

.cm-ss-cell { display: flex; flex-direction: column; gap: 2px; }
.cm-ss-cell span { font-size: 10.5px; color: var(--cw-ink-3); }
.cm-ss-cell strong { font-size: 16px; font-weight: 700; }
.cm-ss-cell em { font-style: normal; font-size: 10px; font-weight: 600; }
.cm-ss-cell em.is-blue { color: var(--cw-blue-deep); }
.cm-ss-cell em.is-danger { color: var(--cw-danger); }
.cm-ss-cell em.is-ok { color: var(--cw-ok); }

/* 柱状图（大圆角玻璃拟态模块） */
.cm-chart-box {
  display: grid;
  grid-template-columns: 34px minmax(0, 1fr);
  gap: 8px;
  height: 176px;
  padding: 28px 16px 12px 12px;
  border-radius: 20px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
}

.cm-y-axis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding-bottom: 22px;
  font-size: 10px;
  color: var(--cw-ink-3);
  text-align: right;
}

.cm-bars {
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
}

.cm-bar-col {
  position: relative;
  height: 100%;
  border: none;
  background: transparent;
  padding: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.cm-bar-float-pill {
  position: absolute;
  top: -24px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 172px;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 3px 9px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.96);
  border: 1.5px solid rgba(37, 99, 235, 0.34);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.12);
  font-size: 10.5px;
  font-weight: 700;
  color: var(--cw-blue-deep);
  white-space: nowrap;
  z-index: 4;
}

.cm-bar-track {
  flex: 1;
  width: 100%;
  max-width: 38px;
  display: flex;
  align-items: flex-end;
}

.cm-bar-stack {
  width: 100%;
  border-radius: 8px 8px 4px 4px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #b8c8df 0%, #d9e3f0 100%);
  border: 1px solid rgba(100, 116, 139, 0.25);
  transition: transform 0.14s ease;
}

.cm-bar-col.is-selected .cm-bar-stack {
  background: linear-gradient(180deg, #93c5fd 0%, #cfe3fe 100%);
  border-color: rgba(37, 99, 235, 0.45);
}

.cm-bar-gain {
  width: 100%;
  background: linear-gradient(180deg, #4c8bf5, #3574e2);
  flex-shrink: 0;
}

.cm-bar-base {
  flex: 1;
  width: 100%;
}

.cm-bar-label {
  font-size: 10px;
  color: var(--cw-ink-3);
  white-space: nowrap;
}
.cm-bar-col.is-selected .cm-bar-label {
  color: var(--cw-blue-deep);
  font-weight: 700;
}

/* 底部双栏 */
.cm-bottom-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.38fr) minmax(260px, 0.92fr);
  gap: 14px;
  flex: 1;
  min-height: 0;
}

.cm-table-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 15px;
  border-radius: 20px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
}

.cm-tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.cm-tp-title { display: flex; align-items: baseline; gap: 8px; }
.cm-tp-title strong { font-size: 13px; }
.cm-tp-title span { font-size: 11px; color: var(--cw-ink-3); }

.cm-table-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cm-tr {
  display: grid;
  grid-template-columns: 1.55fr 0.65fr 0.85fr 1.25fr 0.8fr;
  align-items: center;
  gap: 6px;
  padding: 7px 9px;
  border-radius: 9px;
  font-size: 11.5px;
  text-align: left;
}

.cm-tr.is-head {
  font-size: 10.5px;
  color: var(--cw-ink-3);
  padding-bottom: 4px;
  border-bottom: 1px solid #eef2f7;
}

.cm-tr.is-body {
  border: none;
  background: transparent;
  color: var(--cw-ink-2);
  cursor: pointer;
}
.cm-tr.is-body:hover { background: #f6f9fe; }
.cm-tr.is-body.is-selected { background: #eef5ff; }

.cm-cell-site {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--cw-ink-1);
  min-width: 0;
}
.cm-cell-site strong { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.cm-code-badge {
  font-style: normal;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: #e8f1fe;
  color: var(--cw-blue-deep);
  font-size: 10px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.cm-code-badge.is-existing { background: #f1f5f9; color: var(--cw-ink-2); }

.is-danger { color: var(--cw-danger); }
.cm-status-pill { font-size: 11px; font-weight: 600; }
.cm-status-pill.is-blue { color: var(--cw-blue-deep); }
.cm-status-pill.is-danger { color: var(--cw-danger); }
.cm-status-pill.is-ok { color: var(--cw-ok); }

/* 右侧保存方案成效卡（大圆角玻璃拟态） */
.cm-final-card {
  padding: 14px 15px;
  border-radius: 20px;
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  border: 1.5px solid var(--cw-glass-border);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cm-fc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
}
.cm-fc-head strong { color: var(--cw-blue-deep); }
.cm-fc-head span { font-size: 10.5px; color: var(--cw-ink-3); }

.cm-fc-site {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cm-fc-badge {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #e8f1fe;
  color: var(--cw-blue-deep);
  font-weight: 800;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cm-fc-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.cm-fc-title strong { font-size: 13px; }
.cm-fc-title span { font-size: 10px; color: var(--cw-ink-3); }

.cm-fc-pill {
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.cm-fc-pill.is-blue { background: #e8f1fe; color: var(--cw-blue-deep); }
.cm-fc-pill.is-danger { background: #fdecec; color: var(--cw-danger); }
.cm-fc-pill.is-ok { background: #e6f7f0; color: var(--cw-ok); }

.cm-fc-box {
  padding: 10px 11px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid #edf2f8;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--cw-ink-2);
}

.cm-fc-meta {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
}
.cm-fc-meta > div {
  display: flex;
  justify-content: space-between;
  color: var(--cw-ink-3);
}
.cm-fc-meta strong { color: var(--cw-ink-1); font-weight: 600; }

.cm-fc-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cm-sign-btn {
  height: 30px;
  padding: 0 13px;
  border-radius: 9px;
  border: 1px solid #c7dcfa;
  background: #eef5ff;
  color: var(--cw-blue-deep);
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}
.cm-sign-btn:hover { background: #dfeefe; }
.cm-sign-btn.is-done {
  background: #e6f7f0;
  border-color: #a7e3ca;
  color: var(--cw-ok);
}

/* ===== 「选址对比」不对称 Bento 视图（复用 Carrow 冰蓝配色体系） ===== */
.cmp-kpi-strip {
  display: grid;
  grid-template-columns: 1.48fr 1fr 1fr 1fr;
  gap: 12px;
}

.cmp-kpi-card {
  padding: 13px 15px;
  border-radius: 20px;
  border: 1.5px solid var(--cw-glass-border);
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.cmp-kpi-card.is-featured {
  background: linear-gradient(135deg, rgba(235, 244, 255, 0.9) 0%, rgba(255, 255, 255, 0.85) 100%);
  border-color: rgba(37, 99, 235, 0.34);
}

.cmp-kpi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cmp-kpi-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--cw-ink-3);
}

.cmp-kpi-delta {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
}
.cmp-kpi-delta.is-blue {
  background: #e1edff;
  color: var(--cw-blue-deep);
}
.cmp-kpi-delta.is-ok {
  background: #e6f7f0;
  color: var(--cw-ok);
}
.cmp-kpi-delta.is-flat {
  background: #eef2f8;
  color: var(--cw-ink-3);
}

.cmp-kpi-val {
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.03em;
  color: var(--cw-ink-1);
  line-height: 1.15;
}

.cmp-kpi-card.is-featured .cmp-kpi-val {
  font-size: 27px;
  color: var(--cw-blue-deep);
}

.cmp-kpi-track {
  display: flex;
  height: 5px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.1);
  overflow: hidden;
  margin-top: 2px;
}

.cmp-kpi-base {
  display: block;
  height: 100%;
  background: #b8d3fb;
}

.cmp-kpi-gain {
  display: block;
  height: 100%;
  background: #2563eb;
}

.cmp-kpi-sub {
  font-size: 10.5px;
  color: var(--cw-ink-3);
}

.cmp-bento-row {
  display: grid;
  gap: 14px;
}

.cmp-bento-row.is-row-top {
  grid-template-columns: 1.42fr 1fr;
}

.cmp-bento-row.is-row-bottom {
  grid-template-columns: 1fr 1.42fr;
}

.cmp-card {
  padding: 15px 16px 13px;
  border-radius: 20px;
  border: 1.5px solid var(--cw-glass-border);
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cmp-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.cmp-card-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--cw-ink-1);
}

.cmp-card-head p {
  margin: 2px 0 0;
  font-size: 10.5px;
  color: var(--cw-ink-3);
}

.cmp-card-tag {
  flex-shrink: 0;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  background: #f1f5fb;
  color: var(--cw-ink-2);
}

.cmp-card-tag.is-blue {
  background: #e8f1fe;
  color: var(--cw-blue-deep);
}

.cmp-card-tag.is-ok {
  background: #e6f7f0;
  color: var(--cw-ok);
}

.cmp-svg-frame {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  background: #f9fbff;
  border: 1px solid #edf2fa;
  padding: 6px 8px;
}

.cmp-svg-frame.is-spatial {
  background: linear-gradient(180deg, #f7faff 0%, #f2f7ff 100%);
}

.cmp-empty-chart {
  padding: 46px 12px;
  font-size: 11.5px;
  color: var(--cw-ink-3);
  text-align: center;
}

.cmp-svg {
  width: 100%;
  height: auto;
  display: block;
}

/* 1. 真实魏都区六边形空间分布与悬停地点提示 */
.cmp-hex-poly {
  stroke: rgba(255, 255, 255, 0.88);
  stroke-width: 0.7;
  cursor: pointer;
  transition: fill-opacity 0.14s ease, stroke 0.14s ease;
}
.cmp-hex-poly.is-lvl-0 { fill: rgba(219, 234, 254, 0.56); }
.cmp-hex-poly.is-lvl-1 { fill: rgba(147, 197, 253, 0.62); }
.cmp-hex-poly.is-lvl-2 { fill: rgba(96, 165, 250, 0.72); }
.cmp-hex-poly.is-improved { fill: rgba(16, 185, 129, 0.36); stroke: rgba(5, 150, 105, 0.55); }
.cmp-hex-poly.is-blind { fill: rgba(248, 113, 113, 0.24); stroke: rgba(239, 68, 68, 0.42); }
.cmp-hex-poly:hover {
  stroke: #1d4ed8;
  stroke-width: 1.4;
}

.cmp-ex-dot {
  fill: #2563eb;
  stroke: #ffffff;
  stroke-width: 0.9;
  cursor: pointer;
}
.cmp-ex-dot.is-relieved {
  fill: #059669;
  stroke-width: 1.2;
}

.cmp-hover-tooltip {
  position: absolute;
  transform: translate(-50%, calc(-100% - 10px));
  pointer-events: none;
  z-index: 6;
  min-width: 168px;
  max-width: 240px;
  padding: 7px 10px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.22);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cmp-ht-head {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
}
.cmp-ht-head strong {
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cmp-ht-dot {
  width: 6.5px;
  height: 6.5px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #60a5fa;
}
.cmp-ht-dot.is-ok { background: #34d399; }
.cmp-ht-dot.is-danger { background: #f87171; }
.cmp-ht-dot.is-new { background: #fb923c; }

.cmp-ht-loc {
  margin: 0;
  font-size: 10px;
  color: #cbd5e1;
  line-height: 1.35;
}

.cmp-ht-meta {
  font-size: 10px;
  font-weight: 600;
  color: #93c5fd;
}

.cmp-box.is-blind { background: rgba(248, 113, 113, 0.55); }

.cmp-new-group {
  cursor: pointer;
  transition: opacity 0.16s ease;
}

.cmp-new-group.is-dimmed {
  opacity: 0.32;
}

.cmp-new-ring {
  fill: rgba(245, 158, 11, 0.14);
  stroke: #ea580c;
  stroke-width: 1.3;
  transition: fill 0.16s ease, stroke-width 0.16s ease;
}

.cmp-new-group.is-highlighted .cmp-new-ring {
  fill: rgba(245, 158, 11, 0.26);
  stroke-width: 2;
}

.cmp-new-dot {
  fill: #ea580c;
  stroke: #ffffff;
  stroke-width: 1.6;
}

.cmp-new-tag {
  fill: #9a3412;
  font-size: 10.5px;
  font-weight: 800;
}

.cmp-new-sub {
  fill: #c2410c;
  font-size: 9px;
  font-weight: 700;
}

/* 通用坐标与图例 */
.cmp-grid-line {
  stroke: #e6edf7;
  stroke-width: 1;
}

.cmp-axis-line {
  stroke: #cbd5e1;
  stroke-width: 1.1;
}

.cmp-axis-tick {
  fill: #64748b;
  font-size: 9.5px;
}

.cmp-axis-tick.is-bold {
  fill: var(--cw-blue-deep);
  font-weight: 700;
}

.cmp-axis-title {
  fill: #64748b;
  font-size: 9.5px;
  font-weight: 600;
}

/* 2. 洛伦兹曲线 */
.cmp-eq-line {
  stroke: #94a3b8;
  stroke-width: 1.1;
  stroke-dasharray: 4 3;
}

.cmp-lorenz-band {
  fill: rgba(37, 99, 235, 0.12);
}

.cmp-lorenz-before {
  fill: none;
  stroke: #94a3b8;
  stroke-width: 1.7;
}

.cmp-lorenz-after {
  fill: none;
  stroke: #2563eb;
  stroke-width: 2.2;
}

.cmp-inline-callout {
  fill: var(--cw-blue-deep);
  font-size: 10.5px;
  font-weight: 700;
}

/* 3. 分片区寻桩时间 */
.cmp-bar-before {
  fill: #cbd5e1;
}

.cmp-bar-after {
  fill: #2563eb;
}

.cmp-bar-val {
  font-size: 9.5px;
  font-weight: 700;
}

.cmp-bar-val.is-muted { fill: #64748b; }
.cmp-bar-val.is-strong { fill: var(--cw-blue-deep); }

/* 4. 边际收益递增曲线 */
.cmp-cov-area {
  fill: rgba(37, 99, 235, 0.08);
}

.cmp-step-group {
  cursor: pointer;
}

.cmp-gain-bar {
  fill: rgba(234, 88, 12, 0.72);
  transition: fill 0.16s ease;
}

.cmp-step-group.is-active .cmp-gain-bar,
.cmp-step-group:hover .cmp-gain-bar {
  fill: #ea580c;
}

.cmp-gain-label {
  fill: #c2410c;
  font-size: 9.5px;
  font-weight: 700;
}

.cmp-cov-line {
  fill: none;
  stroke: #2563eb;
  stroke-width: 2.2;
}

.cmp-cov-dot {
  fill: #2563eb;
  stroke: #ffffff;
  stroke-width: 1.8;
  transition: r 0.15s ease;
}

.cmp-cov-label {
  fill: var(--cw-ink-1);
  font-size: 10px;
  font-weight: 700;
}

.cmp-cov-label.is-end {
  fill: var(--cw-blue-deep);
  font-weight: 800;
}

.cmp-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  font-size: 10.5px;
  color: var(--cw-ink-3);
}

.cmp-legend > span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cmp-dot,
.cmp-box,
.cmp-line {
  display: inline-block;
  flex-shrink: 0;
}

.cmp-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.cmp-dot.is-ex { background: #2563eb; }
.cmp-dot.is-new { background: #ea580c; }

.cmp-box {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}
.cmp-box.is-hot { background: #93c5fd; }
.cmp-box.is-base { background: #cbd5e1; }
.cmp-box.is-after { background: #2563eb; }
.cmp-box.is-gain { background: #ea580c; }

.cmp-line {
  width: 14px;
  height: 2px;
  border-radius: 2px;
}
.cmp-line.is-eq {
  background: repeating-linear-gradient(90deg, #94a3b8 0 4px, transparent 4px 7px);
}
.cmp-line.is-base { background: #94a3b8; }
.cmp-line.is-after { background: #2563eb; }

/* ===== 「方案库」PostgreSQL 实时归档视图 ===== */
.cp-select,
.cp-refresh-btn {
  height: 30px;
  border-radius: 9px;
  border: 1px solid #dce6f5;
  background: #ffffff;
  color: var(--cw-ink-1);
  font-size: 11.5px;
  font-weight: 600;
  padding: 0 10px;
}

.cp-refresh-btn {
  cursor: pointer;
  color: var(--cw-blue-deep);
  background: #eef5ff;
  border-color: #c7dcfa;
}
.cp-refresh-btn:hover:not(:disabled) { background: #dfeefe; }
.cp-refresh-btn:disabled { opacity: 0.55; cursor: not-allowed; }

.cp-summary-row {
  display: grid;
  grid-template-columns: 1.35fr 1fr 1.15fr;
  gap: 12px;
}

.cp-time-val {
  font-size: 16px !important;
  padding-top: 4px;
}

.cp-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 11.5px;
  font-weight: 500;
}
.cp-banner.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: var(--cw-danger);
}
.cp-banner.is-ok {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: var(--cw-ok);
}

.cp-inline-btn {
  height: 24px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid currentColor;
  background: #ffffff;
  color: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.cp-main-grid {
  display: grid;
  grid-template-columns: 1.52fr 1fr;
  gap: 14px;
  align-items: start;
}

.cp-list-card,
.cp-detail-card {
  padding: 14px 16px;
  border-radius: 20px;
  border: 1.5px solid var(--cw-glass-border);
  background: var(--cw-glass-bg);
  backdrop-filter: blur(18px) saturate(160%);
  box-shadow: var(--cw-glass-shadow);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cp-detail-card {
  background: rgba(240, 246, 255, 0.86);
}

.cp-empty {
  padding: 28px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--cw-ink-3);
}

.cp-table {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cp-tr {
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) 92px 64px 58px 142px;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  font-size: 11.5px;
}

.cp-tr.is-head {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--cw-ink-3);
  padding: 4px 10px;
}

.cp-tr.is-body {
  border: 1px solid transparent;
  background: #f9fbff;
  color: var(--cw-ink-2);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.cp-tr.is-body:hover {
  background: #f0f6ff;
  border-color: #d6e6fd;
}

.cp-tr.is-body.is-selected {
  background: #eef5ff;
  border-color: #9dc2f9;
}

.cp-name-cell {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cp-name-cell strong {
  color: var(--cw-ink-1);
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-id-pill {
  flex-shrink: 0;
  font-style: normal;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 5px;
  background: #e8f1fe;
  color: var(--cw-blue-deep);
}

.cp-scen-cell {
  font-size: 11px;
  color: var(--cw-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-cov-cell {
  color: var(--cw-blue-deep);
  font-weight: 700;
}

.cp-row-acts {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex-wrap: nowrap;
}

.cp-mini-btn {
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid #dbe5f4;
  background: #ffffff;
  color: var(--cw-ink-2);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.cp-mini-btn:hover:not(:disabled) {
  border-color: #9dc2f9;
  color: var(--cw-blue-deep);
  background: #f0f6ff;
}

.cp-mini-btn.is-danger {
  color: var(--cw-danger);
  border-color: #f6d5d5;
}
.cp-mini-btn.is-danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fca5a5;
}

.cp-mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.cp-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid #edf2fa;
  font-size: 11px;
  color: var(--cw-ink-3);
}

.cp-detail-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cp-detail-title h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--cw-ink-1);
}

.cp-detail-dl {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid #edf2f8;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 11.5px;
}

.cp-detail-dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.cp-detail-dl dt {
  color: var(--cw-ink-3);
  flex-shrink: 0;
}

.cp-detail-dl dd {
  margin: 0;
  font-weight: 600;
  color: var(--cw-ink-1);
  text-align: right;
  word-break: break-all;
}

.cp-note-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--cw-ink-3);
}

.cp-note-box textarea {
  width: 100%;
  resize: vertical;
  min-height: 68px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid #dce6f5;
  background: #ffffff;
  color: var(--cw-ink-1);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  box-sizing: border-box;
}

.cp-note-box textarea:focus {
  outline: none;
  border-color: #60a5fa;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}

.cp-detail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
}

.cp-export-group {
  display: inline-flex;
  gap: 6px;
}

/* 左侧导航报错单未读红点 */
.cs-nav-badge-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.cs-nav-red-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #ef4444;
  box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.18);
  display: inline-block;
}

/* 按钮通用色调扩展（供 ErrorReportsPanel 复用） */
:deep(.cp-mini-btn.is-accent) {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

:deep(.cp-mini-btn.is-danger) {
  color: #dc2626;
  border-color: #fecaca;
}

/* Atlas 暗夜黑主题适配（:root[data-theme="dark"]） */
:global(:root[data-theme="dark"]) .carrow-window {
  --cw-ink-1: #f4f4f5;
  --cw-ink-2: #a1a1aa;
  --cw-ink-3: #71717a;
  --cw-blue: #60a5fa;
  --cw-blue-deep: #93c5fd;
  --cw-ok: #34d399;
  --cw-danger: #f87171;
  background: linear-gradient(180deg, #141418 0%, #101014 100%);
  border-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.68);
}

:global(:root[data-theme="dark"]) .carrow-main {
  background: #18181c;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.42);
}

:global(:root[data-theme="dark"]) .cs-bolt,
:global(:root[data-theme="dark"]) .cs-workspace,
:global(:root[data-theme="dark"]) .cs-progress-card,
:global(:root[data-theme="dark"]) .cs-nav-item.is-active {
  background: rgba(39, 39, 44, 0.92);
  border-color: rgba(255, 255, 255, 0.1);
}

:global(:root[data-theme="dark"]) .cs-nav-item:hover {
  background: rgba(255, 255, 255, 0.06);
}

:global(:root[data-theme="dark"]) .cm-topbar {
  border-bottom-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme="dark"]) .cm-search,
:global(:root[data-theme="dark"]) .cm-close-btn,
:global(:root[data-theme="dark"]) .cm-seg,
:global(:root[data-theme="dark"]) .cm-final-card,
:global(:root[data-theme="dark"]) .cmp-kpi-card,
:global(:root[data-theme="dark"]) .cmp-card,
:global(:root[data-theme="dark"]) .cp-detail-card,
:global(:root[data-theme="dark"]) .cp-list-card,
:global(:root[data-theme="dark"]) .cm-summary-strip,
:global(:root[data-theme="dark"]) .cm-chart-box {
  background: #202026;
  border-color: rgba(255, 255, 255, 0.09);
  color: var(--cw-ink-1);
}

:global(:root[data-theme="dark"]) .cm-search kbd,
:global(:root[data-theme="dark"]) .cm-seg button.is-active {
  background: #2c2c34;
  border-color: rgba(255, 255, 255, 0.14);
  color: #f4f4f5;
}

:global(:root[data-theme="dark"]) .cm-tr.is-head {
  border-bottom-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme="dark"]) .cm-tr.is-body:hover {
  background: rgba(255, 255, 255, 0.05);
}

:global(:root[data-theme="dark"]) .cm-tr.is-body.is-selected {
  background: rgba(59, 130, 246, 0.18);
}

:global(:root[data-theme="dark"]) .cp-note-box textarea,
:global(:root[data-theme="dark"]) .cp-mini-btn {
  background: #27272e;
  border-color: rgba(255, 255, 255, 0.12);
  color: #e4e4e7;
}
</style>
