<script setup>
import { coverageComparisonNote, coverageLabel, formatGain } from '../../sites/models/planCoverage.js'
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { fetchPlans } from '../../sites/api/plansApi.js'
import {
  downloadMarkdownAssessmentReport,
  openPrintablePdfAssessmentReport,
} from '../../sites/models/siteReportBuilder.js'
import { fetchErrorReports } from '../api/errorReportsApi.js'
import StaffReviewPanel from './StaffReviewPanel.vue'
import ErrorReportsPanel from './ErrorReportsPanel.vue'

// 个人选址工作台大面板（Carrow 冰蓝视觉风格）：
// 从 TopNavBar 右上角头像弹窗打开，聚焦 3 个真实视图：
// 1. 选址分析：不对称 Bento 多维图表（空间增量覆盖、洛伦兹曲线、分圈层耗时、边际递增），默认视图；
// 2. 方案对比：勾选 2–3 套已归档方案与当前草稿并排比较；
// 3. 双端协同：移动端报错单接收与工单处理。
// 方案的新增、导入、备注、导出与删除统一在「新增选址」的方案库弹窗完成，这里只提供跳转。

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
    default: 'analysis',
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
  // 已注册研究区列表（{ id, name }）与当前研究区：方案库默认只看当前地区，并显示归属标签
  regions: {
    type: Array,
    default: () => [],
  },
  activeRegionId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['close', 'unread-count-change', 'focus-report-location', 'collab-event', 'open-plans-library'])

const roster = inject('collabStaff')
const activeNav = ref('analysis')
const searchQuery = ref('')
const hoveredSpatialTip = ref(null) // { title, subtitle, meta, tone, xPct, yPct }

const NAV_TITLE_MAP = {
  analysis: '选址分析',
  plans: '方案对比',
  reports: '双端协同',
  staff: '外业人员',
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
const PLAN_FETCH_LIMIT = 50
const MAX_COMPARE_PLANS = 3

// 「方案对比」用到的 PostgreSQL 方案列表（只读：新增、导入、备注、导出、删除都在方案库弹窗）
const plansItems = ref([])
const plansTotal = ref(0)
const plansRegionFilter = ref('')
const plansScenarioFilter = ref('')
const plansLoading = ref(false)
const plansError = ref('')
const comparePlanIds = ref([])
let compareSeeded = false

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
  { key: 'analysis', label: '选址分析', badge: '4', hasDot: false },
  { key: 'plans', label: '方案对比', badge: plansTotal.value > 0 ? String(plansTotal.value) : '', hasDot: false },
  {
    key: 'reports',
    label: '双端协同',
    badge: reportsUnreadCount.value > 0 ? String(reportsUnreadCount.value) : (reportsTotal.value > 0 ? String(reportsTotal.value) : ''),
    hasDot: reportsUnreadCount.value > 0,
  },
  { key: 'staff', label: '外业人员', badge: roster.pendingStaffCount || '', hasDot: false },
])

function formatPlanScenario(key) {
  return PLAN_SCENARIO_LABEL_MAP[key] || key || '默认情景'
}

const planRegionLabelMap = computed(() => Object.fromEntries(
  props.regions.map(item => [item.id, item.name || item.id]),
))

function formatPlanRegion(regionId) {
  if (!regionId) return '未标注地区'
  return planRegionLabelMap.value[regionId] || regionId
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

function formatStationConfigText(config) {
  const gunCount = Number(config?.gunCount)
  const gunPowerKw = Number(config?.gunPowerKw)
  if (!Number.isFinite(gunCount) || !Number.isFinite(gunPowerKw)) return '未记录'
  return `${gunCount} 枪 × ${gunPowerKw} kW`
}

function formatPlanSiteNames(plan) {
  const candidates = Array.isArray(plan?.snapshot?.candidates) ? plan.snapshot.candidates : []
  const names = candidates.map((cand, idx) => extractReadableLabel(cand?.name, `站位 P${idx + 1}`))
  if (names.length > 0) return names.join('、')
  const ids = Array.isArray(plan?.selected_candidate_ids) ? plan.selected_candidate_ids : []
  if (ids.length === 0) return '—'
  return `候选点 ${ids.map(id => `#${id}`).join('、')}`
}

async function loadPlansList() {
  plansAbortController?.abort()
  const controller = new AbortController()
  plansAbortController = controller
  plansLoading.value = true
  plansError.value = ''

  try {
    const data = await fetchPlans({
      region: plansRegionFilter.value,
      scenario: plansScenarioFilter.value,
      keyword: activeNav.value === 'plans' ? searchQuery.value.trim() : '',
      limit: PLAN_FETCH_LIMIT,
      offset: 0,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    plansItems.value = data.items
    plansTotal.value = data.total
    syncCompareSelection()
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) return
    plansError.value = err?.message || '加载方案列表失败'
  } finally {
    if (plansAbortController === controller) {
      plansLoading.value = false
    }
  }
}

// 选中项只保留仍在当前列表里的方案；切区/换情景或重开面板时若无勾选则自动补全最新两套
function syncCompareSelection() {
  const present = new Set(plansItems.value.map(item => item.id))
  comparePlanIds.value = comparePlanIds.value.filter(id => present.has(id))
  if (comparePlanIds.value.length > 0 || compareSeeded || plansItems.value.length === 0) return
  compareSeeded = true
  comparePlanIds.value = plansItems.value.slice(0, 2).map(item => item.id)
}

function toggleComparePlan(plan) {
  const id = plan?.id
  if (id == null || id === '') return
  if (comparePlanIds.value.includes(id)) {
    comparePlanIds.value = comparePlanIds.value.filter(item => item !== id)
    return
  }
  if (comparePlanIds.value.length >= MAX_COMPARE_PLANS) return
  comparePlanIds.value = [...comparePlanIds.value, id]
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

const searchPlaceholder = computed(() => {
  if (activeNav.value === 'plans') return '搜索方案名称、备注...'
  if (activeNav.value === 'staff') return '搜索姓名、账号、角色或班组...'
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
      label: '10 分钟' + coverageLabel(sp?.demandBasis),
      value: Number.isFinite(afterCov) ? `${afterCov.toFixed(1)}%` : '—',
      delta: added ? (gainPts > 0 ? formatGain(gainPts) : '持平') : '现状基线',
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

// ==================== 「方案对比」并排表格（极简 6 项核心决策行） ====================
// 列 = 当前草稿（有新增站时）+ 已勾选的归档方案；只保留决策最核心的 6 项指标，
// 旧版未记录字段统一以轻灰「—」呈现，绝不把缺失值写成 0。
const COMPARE_ROWS = [
  { key: 'coverage', label: '建后覆盖率', better: 'high' },
  { key: 'stations', label: '规划站点' },
  { key: 'investment', label: '总投资', better: 'low' },
  { key: 'payback', label: '回本周期', better: 'low' },
  { key: 'blindCleared', label: '盲区清零', better: 'high' },
  { key: 'transformerKva', label: '配变负荷', better: 'low' },
]

const selectedComparePlans = computed(() => (
  plansItems.value.filter(item => comparePlanIds.value.includes(item.id))
))

const compareReportNotice = ref('')

function toFiniteNumber(val) {
  if (val === null || val === undefined || typeof val === 'boolean') return null
  if (typeof val === 'string' && val.trim() === '') return null
  const num = Number(val)
  return Number.isFinite(num) ? num : null
}

function formatCompareCoverage(pct, gain, plan) {
  if (pct == null) return '—'
  return `${coverageLabel(plan?.snapshot?.coverage?.basis)} ${pct.toFixed(1)}%（${formatGain(gain)}）`
}

function buildDraftCompareColumn() {
  const impact = liveSpatialImpact.value
  const investment = liveInvestment.value
  const stations = liveAddedStations.value
  const draftMetrics = props.workspace?.currentDraft?.snapshot?.metrics || {}

  const coveragePct = toFiniteNumber(impact?.afterCoveragePct)
  const addedCoveragePct = toFiniteNumber(impact?.gainPctPoints ?? draftMetrics.addedCoveragePct)
  const blindCleared = toFiniteNumber(impact?.newlyCoveredGridCount ?? draftMetrics.blindClearedCount)
  const investmentWan = toFiniteNumber(
    investment?.totalCapexWan ?? investment?.totalInvestmentWan ?? draftMetrics.totalCapexWan,
  )
  const transformerKva = toFiniteNumber(
    draftMetrics.totalTransformerKva
    ?? (stations.reduce((sum, st) => sum + (toFiniteNumber(st?.stationConfig?.transformerKva) || 0), 0) || null),
  )
  const paybackYears = toFiniteNumber(investment?.paybackYears ?? draftMetrics.paybackYears)
  const siteSummary = stations
    .slice(0, 2)
    .map((st, idx) => extractReadableLabel(st.shortName || st.name, `P${idx + 1}`))
    .join('、')
  const covText = formatCompareCoverage(coveragePct, addedCoveragePct, props.workspace?.currentDraft)

  return {
    key: 'draft',
    title: '当前草稿',
    sub: `${liveScenarioLabel.value} · ${props.workspace?.currentDraft?.thresholdMinutes ?? '—'} 分钟 · ${livePlanTitle.value}`,
    isDraft: true,
    reportSource: props.workspace?.currentDraft || null,
    reportRegionName: props.workspace?.regionName || '',
    values: {
      coverage: { text: covText, num: coveragePct },
      stations: { text: `${stations.length} 站${siteSummary ? ` · ${siteSummary}` : ''}` },
      investment: { text: investmentWan != null ? `¥${investmentWan.toFixed(1)} 万` : '—', num: investmentWan },
      payback: { text: paybackYears != null ? `${paybackYears.toFixed(1)} 年` : '—', num: paybackYears },
      blindCleared: { text: blindCleared != null ? `${Math.round(blindCleared)} 格` : '—', num: blindCleared },
      transformerKva: { text: transformerKva != null ? `${Math.round(transformerKva)} kVA` : '—', num: transformerKva },
    },
  }
}

function buildPlanCompareColumn(plan) {
  const ids = Array.isArray(plan.selected_candidate_ids) ? plan.selected_candidate_ids : []
  const snap = plan.snapshot && typeof plan.snapshot === 'object' ? plan.snapshot : {}
  const metrics = snap.metrics && typeof snap.metrics === 'object' ? snap.metrics : {}
  const snapCandidates = Array.isArray(snap.candidates) ? snap.candidates : []

  const coveragePct = toFiniteNumber(metrics.afterCoveragePct)
    ?? (toFiniteNumber(plan.coverage_rate) != null ? Number(plan.coverage_rate) * 100 : null)
  const baselineCovPct = toFiniteNumber(metrics.baselineCoveragePct)
  const addedCoveragePct = toFiniteNumber(metrics.addedCoveragePct)
    ?? (coveragePct !== null && baselineCovPct !== null ? Number((coveragePct - baselineCovPct).toFixed(1)) : null)
  const blindCleared = toFiniteNumber(metrics.blindClearedCount)
  const investmentWan = toFiniteNumber(metrics.totalCapexWan)
  const transformerKva = toFiniteNumber(metrics.totalTransformerKva)
    ?? (snapCandidates.length > 0
      ? snapCandidates.reduce((sum, c) => sum + (toFiniteNumber(c?.stationConfig?.transformerKva) || 0), 0) || null
      : null)
  const paybackYears = toFiniteNumber(metrics.paybackYears)
  const covText = formatCompareCoverage(coveragePct, addedCoveragePct, plan)

  return {
    key: `plan-${plan.id}`,
    title: plan.name || `方案 #${plan.id}`,
    sub: `#${plan.id} · ${formatPlanRegion(plan.region)} · ${formatPlanScenario(plan.scenario)} · ${plan.threshold_minutes ?? '—'} 分钟`,
    isDraft: false,
    reportSource: plan,
    reportRegionName: formatPlanRegion(plan.region),
    values: {
      coverage: { text: covText, num: coveragePct },
      stations: { text: `${ids.length} 站 · ${formatPlanSiteNames(plan)}` },
      investment: { text: investmentWan != null ? `¥${investmentWan.toFixed(1)} 万` : '—', num: investmentWan },
      payback: { text: paybackYears != null ? `${paybackYears.toFixed(1)} 年` : '—', num: paybackYears },
      blindCleared: { text: blindCleared != null ? `${Math.round(blindCleared)} 格` : '—', num: blindCleared },
      transformerKva: { text: transformerKva != null ? `${Math.round(transformerKva)} kVA` : '—', num: transformerKva },
    },
  }
}

function handleExportCompareColumnReport(col, format) {
  if (!col?.reportSource) return
  compareReportNotice.value = ''
  const opts = {
    regionName: col.reportRegionName || '',
    planTitle: col.title,
  }
  if (format === 'pdf') {
    const res = openPrintablePdfAssessmentReport(col.reportSource, opts)
    if (res.blocked) {
      compareReportNotice.value = '浏览器拦截了 PDF 打印窗口，请允许弹窗后重试。'
    }
    return
  }
  const res = downloadMarkdownAssessmentReport(col.reportSource, opts)
  compareReportNotice.value = `已导出 Markdown 报告：${res.filename}`
}

const compareColumns = computed(() => {
  const cols = []
  if (hasAddedStations.value) cols.push(buildDraftCompareColumn())
  for (const plan of selectedComparePlans.value) cols.push(buildPlanCompareColumn(plan))

  // 只在两列以上都有数值时标出该指标的最优列，避免单列时满屏高亮
  for (const row of COMPARE_ROWS) {
    if (!row.better) continue
    const nums = cols.map(col => col.values[row.key]?.num).filter(val => Number.isFinite(val))
    if (nums.length < 2) continue
    if (row.key === 'coverage' || row.key === 'blindCleared') {
      const valid = cols.filter(col => Number.isFinite(col.values[row.key]?.num))
      const note = coverageComparisonNote(valid.map(col => col.reportSource), row.key === 'blindCleared')
      if (note) {
        for (const col of valid) col.values[row.key].text += ' · ' + note
        continue
      }
    }
    const best = row.better === 'high' ? Math.max(...nums) : Math.min(...nums)
    for (const col of cols) {
      const cell = col.values[row.key]
      if (cell && Number.isFinite(cell.num)) cell.isBest = cell.num === best
    }
  }
  return cols
})

const compareGridStyle = computed(() => ({
  gridTemplateColumns: `168px repeat(${Math.max(1, compareColumns.value.length)}, minmax(0, 1fr))`,
}))

const plannerName = computed(() => props.authUser?.username || '林致远')

function handleKeydown(event) {
  if (!props.open) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if ((event.metaKey || event.ctrlKey) && String(event.key || '').toLowerCase() === 'k') {
    if (activeNav.value !== 'analysis') {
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
      plansError.value = ''
      compareSeeded = false
      plansRegionFilter.value = props.activeRegionId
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
    loadPlansList()
  }
})

watch(plansScenarioFilter, () => {
  compareSeeded = false
  if (activeNav.value === 'plans' && props.open) {
    loadPlansList()
  }
})

watch(plansRegionFilter, () => {
  compareSeeded = false
  if (activeNav.value === 'plans' && props.open) {
    loadPlansList()
  }
})

watch(searchQuery, () => {
  if (!props.open) return
  if (activeNav.value === 'plans') {
    if (plansSearchTimer) window.clearTimeout(plansSearchTimer)
    plansSearchTimer = window.setTimeout(() => {
      plansSearchTimer = null
      loadPlansList()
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
                <span>10 分钟{{ coverageLabel(liveSpatialImpact?.demandBasis) }}</span>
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
              <strong>{{ NAV_TITLE_MAP[activeNav] || '选址分析' }}</strong>
            </div>
            <div class="cm-utils">
              <label v-if="activeNav !== 'analysis'" class="cm-search">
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
            <!-- 「选址分析」真实数据不对称 Bento 多维图表视图 -->
            <template v-if="activeNav === 'analysis'">
              <div class="cm-page-head">
                <div class="cm-title-wrap">
                  <h2>选址分析</h2>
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
                    <span><i class="cmp-line is-after"></i>累计{{ coverageLabel(liveSpatialImpact?.demandBasis) }} (%)</span>
                  </div>
                </section>
              </div>
            </template>

            <!-- 「方案对比」已归档方案并排比较视图（只读；新增、导入、备注、导出与删除都在方案库弹窗） -->
            <template v-else-if="activeNav === 'plans'">
              <div class="cm-page-head">
                <div class="cm-title-wrap">
                  <h2>方案对比</h2>
                  <span>勾选 2–3 套已归档方案，与当前草稿并排比较 · 共 {{ plansTotal }} 套已保存方案</span>
                </div>
                <div class="cm-filters">
                  <select
                    v-model="plansRegionFilter"
                    class="cp-select"
                    aria-label="按地区筛选方案"
                  >
                    <option value="">全部地区</option>
                    <option v-for="reg in props.regions" :key="reg.id" :value="reg.id">
                      {{ reg.name || reg.id }}
                    </option>
                  </select>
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
                  <button type="button" class="cm-sign-btn" @click="emit('open-plans-library')">
                    去方案库管理
                  </button>
                </div>
              </div>

              <div v-if="plansError" class="cp-banner is-error" role="alert">
                <span>{{ plansError }}</span>
                <button type="button" class="cp-inline-btn" @click="loadPlansList()">重试</button>
              </div>

              <section class="cp-list-card">
                <div class="cm-tp-head">
                  <div class="cm-tp-title">
                    <strong>方案档案清单</strong>
                    <span>
                      已选 {{ comparePlanIds.length }} / {{ MAX_COMPARE_PLANS }} 套
                      <template v-if="comparePlanIds.length >= MAX_COMPARE_PLANS">· 已达上限，先取消一套再换</template>
                      <template v-else>· 点击行勾选或取消</template>
                      <template v-if="plansTotal > plansItems.length">· 仅展示最新 {{ plansItems.length }} 套</template>
                    </span>
                  </div>
                </div>

                <div v-if="plansLoading && plansItems.length === 0" class="cp-empty">
                  正在从数据库加载方案列表…
                </div>
                <div v-else-if="plansItems.length === 0" class="cp-empty">
                  暂无匹配的选址方案；可在「新增选址」地图工具栏保存当前方案，或在方案库导入 JSON。
                </div>
                <div v-else class="cp-table">
                  <div class="cp-tr is-head is-compare">
                    <span>对比</span>
                    <span>方案名称</span>
                    <span>情景</span>
                    <span>站点</span>
                    <span>覆盖率</span>
                    <span>归档时间</span>
                  </div>
                  <div
                    v-for="plan in plansItems"
                    :key="plan.id"
                    class="cp-tr is-body is-compare"
                    :class="{ 'is-selected': comparePlanIds.includes(plan.id) }"
                    role="checkbox"
                    :aria-checked="comparePlanIds.includes(plan.id)"
                    tabindex="0"
                    @click="toggleComparePlan(plan)"
                    @keydown.enter="toggleComparePlan(plan)"
                    @keydown.space.prevent="toggleComparePlan(plan)"
                  >
                    <span><i class="pc-check" :class="{ 'is-on': comparePlanIds.includes(plan.id) }"></i></span>
                    <span class="cp-name-cell">
                      <em class="cp-id-pill tnum">#{{ plan.id }}</em>
                      <em class="cp-region-pill">{{ formatPlanRegion(plan.region) }}</em>
                      <strong :title="plan.name">{{ plan.name }}</strong>
                    </span>
                    <span class="cp-scen-cell">{{ formatPlanScenario(plan.scenario) }}</span>
                    <span class="tnum">{{ (plan.selected_candidate_ids || []).length }} / {{ plan.max_stations ?? 5 }} 站</span>
                    <strong class="cp-cov-cell tnum">{{ formatPlanCoverage(plan.coverage_rate) }}</strong>
                    <span class="tnum cp-time-cell">{{ formatPlanTime(plan.created_at) }}</span>
                  </div>
                </div>
              </section>

              <section class="pc-compare-card">
                <div class="cm-tp-head">
                  <div class="cm-tp-title">
                    <strong>并排对比</strong>
                    <span>蓝字为该项最优；— 表示旧方案未记录</span>
                  </div>
                </div>
                <div v-if="compareReportNotice" class="cp-banner is-ok">
                  <span>{{ compareReportNotice }}</span>
                </div>

                <div v-if="compareColumns.length === 0" class="cp-empty">
                  勾选上方至少 1 套方案开始对比。
                </div>
                <div v-else class="pc-grid" :style="compareGridStyle">
                  <div class="pc-cell is-head">指标</div>
                  <div
                    v-for="col in compareColumns"
                    :key="col.key"
                    class="pc-cell is-head"
                    :class="{ 'is-draft': col.isDraft }"
                  >
                    <strong :title="col.title">{{ col.title }}</strong>
                    <span>{{ col.sub }}</span>
                    <div v-if="col.reportSource" class="pc-head-actions">
                      <button
                        type="button"
                        class="pc-head-btn"
                        title="导出 Markdown 选址评估报告"
                        @click="handleExportCompareColumnReport(col, 'md')"
                      >
                        MD报告
                      </button>
                      <button
                        type="button"
                        class="pc-head-btn"
                        title="打开可打印 A4 PDF 评估报告"
                        @click="handleExportCompareColumnReport(col, 'pdf')"
                      >
                        PDF
                      </button>
                    </div>
                  </div>

                  <template v-for="row in COMPARE_ROWS" :key="row.key">
                    <div class="pc-cell is-label">{{ row.label }}</div>
                    <div
                      v-for="col in compareColumns"
                      :key="`${row.key}-${col.key}`"
                      class="pc-cell"
                      :class="{ 'is-best': col.values[row.key]?.isBest }"
                    >
                      {{ col.values[row.key]?.text ?? '—' }}
                    </div>
                  </template>
                </div>
              </section>
            </template>

            <!-- 「报错单」移动端错误提醒接收与工单处理视图（含 CL-PROTO/1.0 配对与 SSE 实时推送） -->
            <StaffReviewPanel v-else-if="activeNav === 'staff'" :search-query="searchQuery" />
            <template v-else-if="activeNav === 'reports'">
              <ErrorReportsPanel
                :active="props.open && activeNav === 'reports'"
                :search-query="searchQuery"
                :unread-count="reportsUnreadCount"
                :existing-stations="liveExistingStations"
                :sse-connected="props.sseConnected"
                :live-report-event="props.liveReportEvent"
                @open-staff="activeNav = 'staff'"
                @unread-count-change="cnt => { reportsUnreadCount = cnt; emit('unread-count-change', cnt) }"
                @total-count-change="cnt => { reportsTotal = cnt }"
                @focus-report-location="handleFocusReportFromPanel"
                @collab-event="evt => emit('collab-event', evt)"
              />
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
.cm-tp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.cm-tp-title { display: flex; align-items: baseline; gap: 8px; }
.cm-tp-title strong { font-size: 13px; }
.cm-tp-title span { font-size: 11px; color: var(--cw-ink-3); }

.is-danger { color: var(--cw-danger); }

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

/* ===== 「选址分析」不对称 Bento 视图（复用 Carrow 冰蓝配色体系） ===== */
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

.cp-list-card,
.pc-compare-card {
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

.cp-region-pill {
  flex-shrink: 0;
  font-style: normal;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 5px;
  background: #e6f6f3;
  color: #0f766e;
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

.cp-tr.is-compare {
  grid-template-columns: 26px minmax(0, 1.7fr) 92px 64px 58px 104px;
}

.cp-time-cell {
  font-size: 11px;
  color: var(--cw-ink-3);
  white-space: nowrap;
}

.pc-check {
  display: inline-block;
  width: 14px;
  height: 14px;
  border-radius: 4px;
  border: 1.5px solid #c3d4ec;
  background: #ffffff;
  vertical-align: middle;
}

.pc-check.is-on {
  border-color: var(--cw-blue);
  background: var(--cw-blue);
  box-shadow: inset 0 0 0 2.5px #ffffff;
}

.pc-grid {
  display: grid;
  gap: 1px;
  background: #e3ebf7;
  border: 1px solid #e3ebf7;
  border-radius: 12px;
  overflow: hidden;
}

.pc-cell {
  padding: 8px 10px;
  background: #ffffff;
  font-size: 11.5px;
  color: var(--cw-ink-2);
  min-width: 0;
  overflow-wrap: anywhere;
}

.pc-cell.is-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: #f4f8ff;
  font-size: 11px;
  color: var(--cw-ink-3);
}

.pc-cell.is-head strong {
  font-size: 12px;
  color: var(--cw-ink-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pc-cell.is-head.is-draft {
  background: #e9f2ff;
}

.pc-cell.is-label {
  background: #f8fafd;
  font-weight: 600;
  color: var(--cw-ink-1);
}

.pc-cell.is-best {
  background: #f3f8ff;
  color: var(--cw-blue-deep);
  font-weight: 700;
}

.pc-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
}

.pc-head-btn {
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.pc-head-btn:hover {
  background: #eff6ff;
  border-color: #93c5fd;
  color: #1d4ed8;
}

.cp-mini-btn.is-danger {
  color: var(--cw-danger);
  border-color: #f6d5d5;
}
.cp-mini-btn.is-danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fca5a5;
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
:global(:root[data-theme="dark"]) .cmp-kpi-card,
:global(:root[data-theme="dark"]) .cmp-card,
:global(:root[data-theme="dark"]) .cp-list-card,
:global(:root[data-theme="dark"]) .pc-compare-card {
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

:global(:root[data-theme="dark"]) .pc-grid {
  background: rgba(148, 163, 184, 0.18);
  border-color: rgba(148, 163, 184, 0.22);
}

:global(:root[data-theme="dark"]) .pc-cell {
  background: #1b1b22;
  color: #d4d4d8;
}

:global(:root[data-theme="dark"]) .pc-cell.is-head,
:global(:root[data-theme="dark"]) .pc-cell.is-label {
  background: #23232c;
  color: #e4e4e7;
}

:global(:root[data-theme="dark"]) .pc-cell.is-head.is-draft {
  background: rgba(37, 99, 235, 0.22);
}

:global(:root[data-theme="dark"]) .pc-cell.is-best {
  background: rgba(59, 130, 246, 0.2);
  color: #93c5fd;
}

:global(:root[data-theme="dark"]) .pc-head-btn {
  background: #2c2c34;
  border-color: rgba(148, 163, 184, 0.28);
  color: #e4e4e7;
}
</style>
