<script setup>
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { usePanelWidthResize } from '../../../shared/composables/usePanelWidthResize.js'
import {
  buildServiceLiveStatusSnapshot,
} from '../models/serviceLiveStatus.js'
import { DEFAULT_TRAVEL_TIME_MIN } from '../models/serviceNav.js'
import { resolveStationRoadAnnotation } from '../models/serviceRoadNetwork.js'
import { buildServiceStageQueueSummary } from '../models/serviceStageQueue.js'
import {
  SCORE_CHANNELS,
  classifyStationChannel,
  scoreStations,
} from '../models/stationScoreModel.js'
import { applyOperationalImpactToQueue, formatQueueShortText, POLICY_THRESHOLDS, QUEUE_LOAD_THRESHOLD_PCT } from '../models/serviceQueueModel.js'
import { SERVICE_LOAD_WARNING_PCT } from '../models/serviceHourlyCurve.js'
import { hourToTimePeriod } from '../../map/models/gridDemand.js'
import { estimateAcServiceMinutes, estimateDcServiceMinutes } from '../models/serviceStationProfile.js'
import { modulateStationHourlyLoadPct } from '../models/serviceStationLoad.js'
import { normalizeBayCode } from '../models/bayCode.js'
import { fetchServiceStationRings } from '../../map/api/mapData.js'
import { simulateStationOutageBackup } from '../../inbox/models/arrivalDecision.js'
import {
  fetchStationEntranceMeta,
  updateStationEntranceMeta,
} from '../../sites/api/publicReflowApi.js'
import stationEntranceGuideImg from '../../../assets/station-entrance-guide.jpg'

// Atlas × Felt 右侧按需滑出「单站详情抽屉」：
// 1. 仅在选中充电站时出现，集中呈现单站核心维度（排队 Hero、2×2 基础参数、交直流枪位、泰森服务区与入口导视），彻底零重复；
// 2. 停靠于右侧工具条内侧，不遮挡右上/右下地图控件与底部悬浮时间轴；
// 3. 支持拖拽左边缘自定义抽屉宽度（双击复位）。

const PERIOD_LABELS = {
  early_morning: '凌晨',
  morning: '上午',
  afternoon: '下午',
  night: '夜间',
}

const props = defineProps({
  stationLoads: Object,
  evTotalVehicles: Number,
  station: {
    type: Object,
    required: true,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  timePeriod: {
    type: String,
    default: 'morning',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  serviceMapMode: {
    type: String,
    default: 'partition',
  },
  voronoiAnalysis: {
    type: Object,
    default: null,
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
  lockedBays: {
    type: Array,
    default: () => [],
  },
  stationSurvey: {
    type: Object,
    default: null,
  },
  operationalImpact: {
    type: Object,
    default: null,
  },
  liveMode: {
    type: Boolean,
    default: false,
  },
  liveTick: {
    type: Number,
    default: 0,
  },
  liveMinute: {
    type: Number,
    default: null,
  },
  liveTrafficFactor: {
    type: Number,
    default: 1,
  },
  activeRegionId: {
    type: String,
    default: 'weidu',
  },
})

const emit = defineEmits(['close', 'change-hour', 'open-full-24h', 'open-report', 'select-stage-ring', 'select-station', 'jump-to-siting'])

const stationOpsImpact = computed(() => (
  props.operationalImpact?.stationImpactsById?.[props.station?.id] || null
))
// 单站封锁联动详情、有效服务能力明细、周边替补站、3/6/9 分钟比选与泰森服务区默认折叠；枪位圆环默认展开（超 12 枪支持按需展开全部）
const opsDetailOpen = ref(false)
const capacityOpen = ref(false)
const backupPanelOpen = ref(false)
const placesOpen = ref(false)
const gunRingsExpanded = ref(false)
const stageStripOpen = ref(false)
const scoreOpen = ref(false)
const scoreChannel = ref('all')
const hoveredGun = ref(null)
const gunTooltipStyle = ref(null)
watch(() => props.station?.id, () => {
  opsDetailOpen.value = false
  capacityOpen.value = false
  backupPanelOpen.value = false
  placesOpen.value = false
  gunRingsExpanded.value = false
  stageStripOpen.value = false
  scoreOpen.value = false
  scoreChannel.value = 'all'
  hoveredGun.value = null
  gunTooltipStyle.value = null
  activeStageMin.value = null
  stageListOpen.value = false
  closeEntryPreview()
  entryMeta.value = null
})

// 3 / 6 / 9 分钟分阶段排队时长与范围内站点清单（累计圈，含本站，优先真路网等时圈并透明降级）
const stageRingsPayload = shallowRef(null)
const stageRingsLoading = ref(false)
const activeStageMin = ref(null)
const stageListOpen = ref(false)

watch(
  [() => props.station?.id, () => props.dayType, () => props.timePeriod, () => props.activeRegionId],
  async ([id, day, period, region], _, onCleanup) => {
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    stageRingsPayload.value = null
    if (!id) {
      stageRingsLoading.value = false
      return
    }
    stageRingsLoading.value = true
    try {
      const payload = await fetchServiceStationRings(id, `${day}_${period}`, {
        region,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) {
        stageRingsPayload.value = payload
      }
    } catch {
      if (!controller.signal.aborted) {
        stageRingsPayload.value = null
      }
    } finally {
      if (!controller.signal.aborted) {
        stageRingsLoading.value = false
      }
    }
  },
  { immediate: true },
)

function toggleStageMin(minutes) {
  activeStageMin.value = activeStageMin.value === minutes ? null : minutes
}

function toggleStageList() {
  stageListOpen.value = !stageListOpen.value
}

function handleStageListKeydown(event) {
  if (!stageListOpen.value || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
  if (entryPreviewOpen.value || (typeof document !== 'undefined' && document.querySelector('[role="dialog"][aria-modal="true"]'))) return
  stageListOpen.value = false
  event.preventDefault()
}

function handleSelectNearbyStation(entry) {
  if (!entry?.station) return
  stageListOpen.value = false
  emit('select-station', entry.station)
}

function clearHoveredGun() {
  hoveredGun.value = null
  gunTooltipStyle.value = null
}

function handleEnterGun(gun, event) {
  hoveredGun.value = gun
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  if (!rect) return
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const rawLeft = rect.left + rect.width / 2
  const clampedLeft = Math.max(136, Math.min(vw - 136, rawLeft))
  const clampedTop = Math.max(44, rect.top - 8)
  gunTooltipStyle.value = {
    left: `${Math.round(clampedLeft)}px`,
    top: `${Math.round(clampedTop)}px`,
  }
}

onMounted(() => {
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', handleStageListKeydown)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('scroll', clearHoveredGun, true)
    window.addEventListener('resize', clearHoveredGun)
  }
})

// 抽屉左边缘调宽
const {
  isResizing,
  panelStyle: drawerStyle,
  startWidthResize,
  resetWidth,
} = usePanelWidthResize({
  defaultWidth: 336,
  minWidth: 304,
  maxWidth: 448,
  edge: 'left',
})

// 入口位置导视弹窗
const entryDialog = ref(null)
const entryMeta = ref(null)
const entryReady = ref(false)
const entryPreviewOpen = ref(false)
const entryDraft = ref(null)
const entrySaving = ref(false)
const entryMessage = ref('')
const copyMessage = ref('')
let entryController

function closeEntryPreview() {
  entryController?.abort()
  entryDialog.value?.close()
  entryPreviewOpen.value = false
  entryDraft.value = null
}

async function openEntryPreview() {
  if (entryPreviewOpen.value) return
  entryController = new AbortController()
  const { signal } = entryController
  entryPreviewOpen.value = true
  entryReady.value = false
  entrySaving.value = false
  entryMessage.value = '正在读取导视资料…'
  copyMessage.value = ''
  await nextTick()
  if (signal.aborted) return
  entryDialog.value.showModal()
  try {
    const meta = await fetchStationEntranceMeta(props.station.id, { signal })
    if (signal.aborted) return
    entryMeta.value = meta
    entryReady.value = true
    entryMessage.value = ''
  } catch {
    if (!signal.aborted) entryMessage.value = '无法读取导视资料，请检查管理员登录状态后重试。'
  }
}

async function saveEntryMeta() {
  const draft = entryDraft.value
  if (entrySaving.value || !draft) return
  const { signal } = entryController
  const numberOrNull = raw => hasArchiveValue(raw) ? Number(raw) : null
  const payload = {
    height_limit_m: numberOrNull(draft.height_limit_m),
    free_parking_min: numberOrNull(draft.free_parking_min),
    parking_fee_per_hour: numberOrNull(draft.parking_fee_per_hour),
    gate_note: draft.gate_note?.trim() || null,
    wechat_short_link: draft.wechat_short_link ?? null,
  }
  entrySaving.value = true
  entryMessage.value = ''
  try {
    const saved = await updateStationEntranceMeta(props.station.id, payload, { signal })
    if (signal.aborted) return
    entryMeta.value = { ...entryMeta.value, ...payload, ...saved }
    entryDraft.value = null
    entryMessage.value = '导视资料已保存'
  } catch {
    if (!signal.aborted) entryMessage.value = '保存失败，请检查输入和管理员权限后重试。'
  } finally {
    if (!signal.aborted) entrySaving.value = false
  }
}

const effectiveEntryImageSrc = computed(() => (
  props.stationSurvey?.photoUrl || stationEntranceGuideImg
))

const hasRealSurveyPhoto = computed(() => Boolean(props.stationSurvey?.photoUrl))

// 出入口踏勘档案：null / undefined / '' 视为待补录，数值 0 属于有效值必须原样展示
function hasArchiveValue(value) {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim() !== ''
  if (typeof value === 'number') return Number.isFinite(value)
  return true
}

function pickArchiveValue(keys) {
  const sources = [props.stationSurvey?.survey, props.stationSurvey, props.station]
  for (const source of sources) {
    if (!source) continue
    for (const key of keys) {
      if (hasArchiveValue(source[key])) return source[key]
    }
  }
  return null
}

const archiveHeightLimitText = computed(() => {
  const value = entryMeta.value ? entryMeta.value.height_limit_m : pickArchiveValue([
    'entranceHeightLimit', 'entrance_height_limit', 'heightLimit', 'height_limit', 'clearanceHeight', 'clearance_height',
  ])
  if (!hasArchiveValue(value)) return null
  if (typeof value === 'number') return `${value} 米`
  const text = String(value).trim()
  return /^\d+(\.\d+)?$/.test(text) ? `${text} 米` : text
})

const archiveAccessGuideText = computed(() => {
  const value = entryMeta.value ? entryMeta.value.gate_note : pickArchiveValue([
    'accessGuidance', 'access_guidance', 'entranceGuide', 'entrance_guide', 'entryGuide', 'entry_guide', 'gateAccess', 'gate_access',
  ])
  if (!hasArchiveValue(value)) return null
  return String(value).trim()
})

const archiveParkingText = computed(() => {
  const fee = entryMeta.value ? entryMeta.value.parking_fee_per_hour : pickArchiveValue(['parkingFeePerHour', 'parking_fee_per_hour', 'parkingFee', 'parking_fee'])
  const freeMinutes = entryMeta.value ? entryMeta.value.free_parking_min : pickArchiveValue(['freeParkingMinutes', 'free_parking_minutes', 'freeParkingMin', 'free_parking_min', 'freeMinutes', 'free_minutes'])
  const hasFee = hasArchiveValue(fee)
  const hasFree = hasArchiveValue(freeMinutes)
  if (!hasFee && !hasFree) return null
  const parts = []
  if (hasFee) parts.push(Number(fee) === 0 ? '免费停车（0 元）' : `${fee} 元/时`)
  if (hasFree) parts.push(`免费时长 ${freeMinutes} 分钟`)
  return parts.join(' · ')
})

const wechatShortLink = computed(() => {
  if (entryMeta.value) return entryMeta.value.wechat_short_link?.trim() || entryMeta.value.default_guide_url
  const value = pickArchiveValue(['wechatShortLink', 'wechat_short_link', 'navShortLink', 'nav_short_link', 'shortLink', 'short_link'])
  if (!hasArchiveValue(value)) return null
  return String(value).trim()
})

async function copyWechatShortLink() {
  const { signal } = entryController
  const link = wechatShortLink.value
  try {
    await navigator.clipboard.writeText(link)
    if (!signal.aborted && link === wechatShortLink.value) copyMessage.value = '已复制'
  } catch {
    if (!signal.aborted) copyMessage.value = '请手动复制链接'
  }
}

// N-1 单站失效应急承接推演：只读估算，复用邻站真实路网负荷、历史可靠度与路网车速，不触发任何调度或推送
const reliability = inject('stationReliability', null)

// 单站服务能力综合打分（熵权法 + TOPSIS 只读评价层，使用原始站表 + operationalImpact，避免封枪与可靠度重复扣减）
const stationChannelType = computed(() => classifyStationChannel(props.station))
const availableScoreChannels = computed(() => SCORE_CHANNELS.map(ch => ({
  ...ch,
  disabled: (ch.key === 'dc' && stationChannelType.value !== 'dc' && stationChannelType.value !== 'mixed')
    || (ch.key === 'ac' && stationChannelType.value !== 'ac' && stationChannelType.value !== 'mixed'),
})))
const scoreBoard = computed(() => scoreStations(props.stations, {
  channel: scoreChannel.value,
  stationLoads: props.stationLoads,
  operationalImpact: props.operationalImpact,
  reliabilityScores: reliability?.scores?.value || null,
  reliabilityById: reliability?.longReliabilityFactors?.value?.factorsById || null,
  activeHour: props.activeHour,
  dayType: props.dayType,
  timePeriod: props.timePeriod,
}))
const stationScoreEntry = computed(() => (
  scoreBoard.value.byId.get(String(props.station?.id ?? '')) || null
))
const outageBackupCandidates = computed(() => simulateStationOutageBackup(props.station, props.stations, {
  dayType: props.dayType,
  activeHour: props.activeHour,
  stationLoads: props.stationLoads,
  traffic: { factor: props.liveTrafficFactor },
  scores: reliability?.scores?.value || {},
  speedFor: id => resolveStationRoadAnnotation(id, props.stationRoadAnnotations, props.dayType, props.timePeriod)?.nearbyAvgSpeedKmh,
}))

function formatBackupMinutes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '待评估'
  return `${value} 分`
}

// null/undefined 为待评估，数值 0 表示免排队，两者不可混淆
function formatBackupWait(candidate) {
  if (typeof candidate.wait !== 'number' || !Number.isFinite(candidate.wait)) return '排队待评估'
  if (candidate.wait === 0) return '免排队'
  return `排队约 ${candidate.wait} 分`
}

function formatBackupDistance(meters) {
  if (typeof meters !== 'number' || !Number.isFinite(meters)) return '距离未知'
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`
  return `${Math.round(meters)} m`
}

// 单站服务区默认折叠，支持手动点击展开查看
const voronoiCollapsed = ref(true)

onBeforeUnmount(() => {
  closeEntryPreview()
  clearHoveredGun()
  if (typeof document !== 'undefined') {
    document.removeEventListener('keydown', handleStageListKeydown)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('scroll', clearHoveredGun, true)
    window.removeEventListener('resize', clearHoveredGun)
  }
  emit('select-stage-ring', null)
})

// 复用现有单站实况快照与排队估算模型
const snapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: props.station,
  stations: props.stations,
  stationLoads: props.stationLoads,
  timePeriod: props.timePeriod,
  evTotalVehicles: props.evTotalVehicles,
  liveMode: props.liveMode,
  liveMinute: props.liveMinute,
  liveTrafficFactor: props.liveTrafficFactor,
}))

const effectiveBadge = computed(() => {
  const ops = stationOpsImpact.value
  if (ops?.fullStationSealed) return { label: '全站封锁', tone: 'danger' }
  if (ops?.serviceLevel === 'outage') return { label: `封锁 ${ops.sealedGuns}/${ops.totalGuns}枪`, tone: 'danger' }
  if (ops?.serviceAffected) return { label: `能力 ${ops.capacityLabel}`, tone: 'warn' }
  return snapshot.value.badge
})

// 共享供给已折算封枪和可靠度，展示层不能二次折减。
const effectiveLoadPct = computed(() => snapshot.value.currentLoadPct)
const effectivePhysLoadPct = computed(() => snapshot.value.currentPhysLoadPct ?? null)
const policyState = computed(() => snapshot.value.policyState || null)
const isStationAcOnly = computed(() => Boolean(snapshot.value.isAcOnly))
const blockingRisk = computed(() => snapshot.value.blockingRisk || null)
const capacity = computed(() => snapshot.value.capacity)
const capacityFields = {
  effectiveGuns: '有效枪数', gunCount: '总枪数', availabilityRate: '可用率',
  publicAccess: '开放状态', openingHours: '营业时间', dcGuns: '直流枪数', acGuns: '交流枪数',
  simultaneousFactor: '同时使用系数', installedPowerKw: '装机功率', siteCapacityLimitKw: '配变上限',
  reliabilityFactor: '可靠度', utilizationFactor: '利用率', gunMix: '交直流构成', timePeriod: '时段',
}
function capacityValue(value, unit = '') {
  return Number.isFinite(value) ? `${Number(value.toFixed(2))}${unit}` : '—'
}
const capacityRows = computed(() => {
  const row = capacity.value
  if (!row) return []
  const b = row.capacityBreakdown
  const percent = value => Number.isFinite(value) ? capacityValue(value * 100, '%') : '—'
  const rows = [
    ['规划稳妥能力', capacityValue(row.capacityVehicles, ' 辆/时段')],
    ['真实上限（含配变）', capacityValue(row.maxCapacityVehicles, ' 辆/时段')],
  ]
  if (snapshot.value.loadSource === 'network') {
    rows.push(['分摊需求', capacityValue(row.allocatedVehicles, ' 辆/时段')])
    rows.push(['规划负荷', capacityValue(effectiveLoadPct.value, '%')])
    rows.push(['运行占用', capacityValue(effectivePhysLoadPct.value, '%')])
  }
  rows.push(
    ['有效枪数', capacityValue(b?.effectiveGuns, ' 把')],
    ['直流 / 交流占比', `${percent(b?.dcShare)} / ${percent(b?.acShare)}`],
    ['单车时长（直 / 交）', `${b?.dcServiceMinutes ?? '—'} / ${b?.acServiceMinutes ?? '—'} 分钟`],
    ['利用率 / 同时使用', `${percent(b?.utilizationFactor)} / ${percent(b?.simultaneousFactor)}`],
    ['配变封顶后保留', percent(b?.powerLimitFactor)],
    ['单枪折算', capacityValue(b?.vehiclesPerGun, ' 辆/时段')],
    [b?.isWindowInferred ? '营业时长（推断）' : '营业时长', capacityValue(b?.openHours, ' 小时')],
    ['可靠度折减后保留', percent(b?.reliabilityFactor)],
    ['数据来源', props.station?.isSimulated ? '情景补全 · 待接实时流' : '基础资料 · 待接实时流'],
  )
  if (row.missingFields?.length) rows.push(['缺失字段', row.missingFields.map(key => capacityFields[key]).join('、')])
  return rows
})

const queueInfo = computed(() => {
  const base = snapshot.value.queue || {
    estimatedMinutes: null,
    rawEstimatedMinutes: null,
    isCapped: false,
    level: 'unknown',
    label: '数据待补',
    displayValue: '未知',
    shortDisplayValue: '未知',
    detail: '缺少枪数或负荷参数',
  }
  const ops = stationOpsImpact.value
  return applyOperationalImpactToQueue(base, {
    ops,
    effectiveLoadPct: effectiveLoadPct.value,
    sealedDetail: ops?.fullStationSealed
      ? `全站 ${ops.totalGuns} 枪已封锁，10 分钟有效服务覆盖归零，请分流至周边可用站`
      : null,
  })
})

// 规划负荷超调控线（≥90%）或配变功率受限或全站封锁时，提供带参数直达新增选址的缓解入口
const needsSitingRelief = computed(() => Boolean(
  (typeof effectiveLoadPct.value === 'number' && Number.isFinite(effectiveLoadPct.value) && effectiveLoadPct.value >= 90)
  || (typeof capacity.value?.capacityBreakdown?.powerLimitFactor === 'number' && capacity.value.capacityBreakdown.powerLimitFactor < 0.999)
  || stationOpsImpact.value?.fullStationSealed,
))

const recommendedSitingChannel = computed(() => {
  const row = props.stationLoads?.byId?.get(String(props.station?.id ?? ''))
  const dcHigh = typeof row?.dcLoadPct === 'number' && row.dcLoadPct >= 85
  const acHigh = typeof row?.acLoadPct === 'number' && row.acLoadPct >= 85
  if (dcHigh && acHigh) return 'mixed'
  if (acHigh && !dcHigh) return 'ac_slow'
  if (dcHigh && !acHigh) return 'dc_fast'
  const dcGuns = Number(props.station?.dcGuns) || 0
  const acGuns = Number(props.station?.acGuns) || 0
  if (acGuns > 0 && dcGuns === 0) return 'ac_slow'
  if (dcGuns > 0 && acGuns > 0) return 'mixed'
  return 'dc_fast'
})

function handleJumpStationToSiting() {
  const st = props.station
  if (!st) return
  const coords = Array.isArray(st.coordinates) && st.coordinates.length >= 2
    ? st.coordinates
    : (Number.isFinite(st.lng) && Number.isFinite(st.lat) ? [st.lng, st.lat] : null)
  emit('jump-to-siting', {
    focusStationId: st.id,
    focusStationName: st.name || st.id,
    coordinates: coords,
    recommendedChannel: recommendedSitingChannel.value,
    dayType: props.dayType,
    timePeriod: props.timePeriod,
  })
}

// 真实负荷驱动的单站枪位分段圆环（无伪随机模拟、无虚构 SOC/功率/剩余时长，严守排队与空闲状态一致）
const RING_SEGMENTS = 5
const RING_RADIUS = 12.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const RING_GAP = 3.8
const RING_SEG_LEN = RING_CIRCUMFERENCE / RING_SEGMENTS - RING_GAP
const GUN_RING_COLLAPSE_LIMIT = 12

const GUN_RING_COLORS = {
  full: '#dc2626',
  charging: '#2563eb',
  busy: '#d97706',
  idle: '#16a34a',
  locked: '#991b1b',
  closed: '#9ca3af',
  unknown: '#94a3b8',
}

const GUN_RING_LABELS = {
  full: '满载',
  charging: '在充',
  busy: '繁忙',
  idle: '空闲',
  locked: '实况封锁',
  closed: '已闭站',
  unknown: '待评估',
}

function formatApproxDuration(minutes) {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return ''
  if (minutes < 60) return `约 ${Math.round(minutes)} 分`
  const hours = Number((minutes / 60).toFixed(1))
  return `约 ${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`
}

function toNonNegativeGunInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function toPositiveKw(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null
}

function buildGunRingSegments(gun) {
  const color = GUN_RING_COLORS[gun.state] || '#94a3b8'
  const lit = gun.litSegments ?? 0
  const segments = []
  for (let i = 0; i < RING_SEGMENTS; i += 1) {
    const angle = -90 + i * (360 / RING_SEGMENTS) + 8
    segments.push({
      index: i,
      stroke: i < lit ? color : 'var(--gun-ring-track, #e5e7eb)',
      transform: `rotate(${angle} 16 16)`,
      dasharray: `${RING_SEG_LEN.toFixed(2)} ${(RING_CIRCUMFERENCE - RING_SEG_LEN).toFixed(2)}`,
    })
  }
  return segments
}

function buildChannelGuns({
  prefix, count, ratedKw, durationLabel,
  isOpen, fullStationSealed, loadPct, lockedMap,
}) {
  const guns = []
  const operableIndices = []
  const specSuffix = [ratedKw != null ? `${ratedKw} kW` : '', durationLabel].filter(Boolean).join(' · ')
  const specPart = specSuffix ? ` · ${specSuffix}` : ''
  const ratedPart = ratedKw != null ? ` · ${ratedKw} kW` : ''
  for (let i = 0; i < count; i += 1) {
    const num = i + 1
    const code = `${prefix}-${String(num).padStart(2, '0')}`
    const lock = lockedMap.get(code) || null
    if (fullStationSealed || lock) {
      guns.push({
        id: code,
        num: String(num),
        code,
        state: 'locked',
        litSegments: 1,
        liveLocked: true,
        tooltipText: lock
          ? `[${lock.ticketCode || '实况工单'}] ${code} · ${(lock.faultLabels || []).join('、') || '移动端实况封锁'}`
          : `${code} · 全站封锁停服`,
      })
    } else if (!isOpen) {
      guns.push({
        id: code,
        num: String(num),
        code,
        state: 'closed',
        litSegments: 0,
        liveLocked: false,
        tooltipText: `${code} · 当前闭站`,
      })
    } else {
      operableIndices.push(guns.length)
      guns.push({
        id: code,
        num: String(num),
        code,
        state: 'unknown',
        litSegments: 0,
        liveLocked: false,
        tooltipText: `${code} · 负荷待评估${ratedPart}`,
      })
    }
  }

  const operableCount = operableIndices.length
  if (operableCount === 0 || typeof loadPct !== 'number' || !Number.isFinite(loadPct)) {
    return guns
  }

  if (loadPct >= SERVICE_LOAD_WARNING_PCT) {
    // 高峰拥堵（≥85%）：全部可用枪位呈红色满载，不画绿色空闲枪以免与排队结论冲突
    for (const idx of operableIndices) {
      const gun = guns[idx]
      gun.state = 'full'
      gun.litSegments = RING_SEGMENTS
      gun.tooltipText = `${gun.code} · 满载${specPart}`
    }
    return guns
  }

  if (loadPct >= QUEUE_LOAD_THRESHOLD_PCT) {
    // 排队临界（65%–85%）：按负荷比例标记在充，余下可用枪标为繁忙而非绿色空闲
    const chargingCount = Math.min(operableCount, Math.max(1, Math.round((loadPct / 100) * operableCount)))
    const litByLoad = Math.max(3, Math.min(RING_SEGMENTS, Math.round((loadPct / 100) * RING_SEGMENTS)))
    operableIndices.forEach((idx, order) => {
      const gun = guns[idx]
      const isCharging = order < chargingCount
      gun.state = isCharging ? 'charging' : 'busy'
      gun.litSegments = isCharging ? litByLoad : 4
      gun.tooltipText = `${gun.code} · ${isCharging ? '在充' : '繁忙'}${specPart}`
    })
    return guns
  }

  // 顺畅免排队（<65%）：按真实负荷比例分配在充与空闲，且在有可用枪时至少保留 1 把空闲枪
  const maxBusy = Math.max(0, operableCount - 1)
  const chargingCount = loadPct <= 0
    ? 0
    : Math.min(maxBusy, Math.max(0, Math.round((loadPct / 100) * operableCount)))
  const litByLoad = Math.max(2, Math.min(RING_SEGMENTS - 1, Math.round((loadPct / 100) * RING_SEGMENTS)))
  operableIndices.forEach((idx, order) => {
    const gun = guns[idx]
    const isCharging = order < chargingCount
    if (isCharging) {
      gun.state = 'charging'
      gun.litSegments = litByLoad
      gun.tooltipText = `${gun.code} · 在充${specPart}`
    } else {
      gun.state = 'idle'
      gun.litSegments = RING_SEGMENTS
      gun.tooltipText = `${gun.code} · 空闲${ratedPart}`
    }
  })
  return guns
}

function summarizeGroupGuns(guns, { isOpen, fullStationSealed }) {
  if (fullStationSealed) return `全站封锁 · ${guns.length} 枪`
  if (!isOpen) return `已闭站 · ${guns.length} 枪`
  const full = guns.filter(g => g.state === 'full').length
  const charging = guns.filter(g => g.state === 'charging').length
  const busy = guns.filter(g => g.state === 'busy').length
  const idle = guns.filter(g => g.state === 'idle').length
  const locked = guns.filter(g => g.state === 'locked').length
  const unknown = guns.filter(g => g.state === 'unknown').length
  const lockedSuffix = locked > 0 ? ` · 封锁 ${locked}` : ''
  if (unknown === guns.length - locked && unknown > 0) return `待评估 ${unknown} / ${guns.length}${lockedSuffix}`
  if (full > 0) return `满载 ${full} / ${guns.length}${lockedSuffix}`
  if (busy > 0) return `在充 ${charging} · 繁忙 ${busy} / ${guns.length}${lockedSuffix}`
  return `在充 ${charging} · 空闲 ${idle} / ${guns.length}${lockedSuffix}`
}

const gunStatusOverview = computed(() => {
  const st = props.station
  const dcGuns = toNonNegativeGunInt(st?.dcGuns)
  const acGuns = toNonNegativeGunInt(st?.acGuns)
  const fallbackTotal = toNonNegativeGunInt(st?.gunCount)
  const hasSplit = dcGuns !== null || acGuns !== null
  const totalGuns = hasSplit ? (dcGuns ?? 0) + (acGuns ?? 0) : fallbackTotal

  const lockedMap = new Map()
  for (const item of (props.lockedBays || [])) {
    const code = normalizeBayCode(item?.bayCode || item?.rawBayId || '')
    if (code) lockedMap.set(code, item)
  }

  const fullStationSealed = Boolean(stationOpsImpact.value?.fullStationSealed)
  const isOpen = !fullStationSealed && queueInfo.value.level !== 'closed'
  const isAllPeriodLocked = Boolean(props.stationLoads?.isAllPeriodLocked || props.stationLoads?.timePeriod === 'all')
  const activePeriod = hourToTimePeriod(props.activeHour)
  const activePeriodLoads = props.stationLoads?.timePeriod === activePeriod
    ? props.stationLoads
    : (props.stationLoads?.periodLoadsByPeriod?.[activePeriod] || props.stationLoads)
  const loadRow = activePeriodLoads?.byId?.get(String(st?.id ?? '')) || null
  const hourlyDemandVehicles = props.stationLoads?.hourlyDemandVehicles || activePeriodLoads?.hourlyDemandVehicles || null
  // 枪位圆环展示物理运行占用率（剥离 0.65 规划缓冲，保留配变限容、同时系数、可靠度与封枪折减）
  const stationLoadPct = isOpen && typeof effectivePhysLoadPct.value === 'number' && Number.isFinite(effectivePhysLoadPct.value)
    ? effectivePhysLoadPct.value
    : (isOpen && typeof effectiveLoadPct.value === 'number' && Number.isFinite(effectiveLoadPct.value)
      ? effectiveLoadPct.value
      : null)
  const toPhysChannelLoad = (rawPlanLoad, planCap, maxCap) => {
    if (typeof rawPlanLoad !== 'number' || !Number.isFinite(rawPlanLoad)) return null
    if (typeof planCap === 'number' && planCap > 0 && typeof maxCap === 'number' && maxCap > 0) {
      return rawPlanLoad * (planCap / maxCap)
    }
    return rawPlanLoad * 0.65
  }
  const resolveChannelHourLoad = (rawChannelLoad, planCap, maxCap, periodField) => {
    if (snapshot.value.loadSource !== 'network') return stationLoadPct
    if (isAllPeriodLocked) {
      const pRow = loadRow?.periodSummary?.[activePeriod]
      if (typeof pRow?.physLoadPct === 'number' && Number.isFinite(pRow.physLoadPct)) {
        return pRow.physLoadPct
      }
      const pPlan = pRow?.[periodField] ?? rawChannelLoad
      return toPhysChannelLoad(pPlan, planCap, maxCap)
    }
    if (typeof rawChannelLoad !== 'number' || !Number.isFinite(rawChannelLoad)) {
      return stationLoadPct
    }
    if (Array.isArray(hourlyDemandVehicles) && hourlyDemandVehicles.length >= 24 && Array.isArray(loadRow?.hourlyCapacityVehicles)) {
      const mod = modulateStationHourlyLoadPct(rawChannelLoad, loadRow.hourlyCapacityVehicles, props.activeHour, hourlyDemandVehicles)
      return toPhysChannelLoad(mod, planCap, maxCap)
    }
    return toPhysChannelLoad(rawChannelLoad, planCap, maxCap)
  }
  const dcLoadPct = resolveChannelHourLoad(loadRow?.dcLoadPct, loadRow?.dcCapacityVehicles, loadRow?.dcMaxCapacityVehicles, 'dcLoadPct')
  const acLoadPct = resolveChannelHourLoad(loadRow?.acLoadPct, loadRow?.acCapacityVehicles, loadRow?.acMaxCapacityVehicles, 'acLoadPct')

  const groups = []
  if (hasSplit) {
    if ((dcGuns ?? 0) > 0) {
      const ratedKw = toPositiveKw(st?.dcGunRatedKw) ?? toPositiveKw(st?.maxGunPowerKw)
      const durationLabel = formatApproxDuration(estimateDcServiceMinutes(ratedKw))
      const guns = buildChannelGuns({
        prefix: 'DC',
        count: dcGuns,
        ratedKw,
        durationLabel,
        isOpen,
        fullStationSealed,
        loadPct: dcLoadPct,
        lockedMap,
      })
      groups.push({
        key: 'dc',
        title: '快充 DC',
        spec: [ratedKw != null ? `${ratedKw} kW` : '', durationLabel].filter(Boolean).join(' · '),
        guns,
        summaryText: summarizeGroupGuns(guns, { isOpen, fullStationSealed }),
        lockedCount: guns.filter(g => g.liveLocked).length,
      })
    }
    if ((acGuns ?? 0) > 0) {
      const ratedKw = toPositiveKw(st?.acGunRatedKw) ?? (!(dcGuns > 0) ? toPositiveKw(st?.maxGunPowerKw) : null)
      const durationLabel = formatApproxDuration(estimateAcServiceMinutes(ratedKw))
      const guns = buildChannelGuns({
        prefix: 'AC',
        count: acGuns,
        ratedKw,
        durationLabel,
        isOpen,
        fullStationSealed,
        loadPct: acLoadPct,
        lockedMap,
      })
      groups.push({
        key: 'ac',
        title: '慢充 AC',
        spec: [ratedKw != null ? `${ratedKw} kW` : '', durationLabel].filter(Boolean).join(' · '),
        guns,
        summaryText: summarizeGroupGuns(guns, { isOpen, fullStationSealed }),
        lockedCount: guns.filter(g => g.liveLocked).length,
      })
    }
  } else if (totalGuns != null && totalGuns > 0) {
    const ratedKw = toPositiveKw(st?.maxGunPowerKw)
    const durationLabel = formatApproxDuration(estimateDcServiceMinutes(ratedKw))
    const guns = buildChannelGuns({
      prefix: 'G',
      count: totalGuns,
      ratedKw,
      durationLabel,
      isOpen,
      fullStationSealed,
      loadPct: stationLoadPct,
      lockedMap,
    })
    groups.push({
      key: 'all',
      title: '充电枪位',
      spec: [ratedKw != null ? `${ratedKw} kW` : '', durationLabel].filter(Boolean).join(' · '),
      guns,
      summaryText: summarizeGroupGuns(guns, { isOpen, fullStationSealed }),
      lockedCount: guns.filter(g => g.liveLocked).length,
    })
  }

  const allGuns = groups.flatMap(g => g.guns)
  let headerMeta = '枪数待补'
  if (totalGuns != null && totalGuns > 0) {
    if (fullStationSealed) headerMeta = `全站封锁 · ${totalGuns} 枪`
    else if (!isOpen) headerMeta = `已闭站 · ${totalGuns} 枪`
    else {
      const idleCount = allGuns.filter(g => g.state === 'idle').length
      const fullCount = allGuns.filter(g => g.state === 'full').length
      const busyCount = allGuns.filter(g => g.state === 'busy').length
      if (idleCount > 0) headerMeta = `共 ${totalGuns} 枪 · 空闲 ${idleCount}`
      else if (fullCount > 0) headerMeta = `共 ${totalGuns} 枪 · 满载`
      else if (busyCount > 0) headerMeta = `共 ${totalGuns} 枪 · 高峰繁忙`
      else headerMeta = `共 ${totalGuns} 枪`
    }
  }

  const physOccupancyNote = isOpen && !fullStationSealed && typeof effectivePhysLoadPct.value === 'number' && Number.isFinite(effectivePhysLoadPct.value)
    ? `物理占用约 ${Math.round(effectivePhysLoadPct.value)}%`
    : ''

  return {
    hasKnownGuns: totalGuns !== null && totalGuns > 0,
    totalGuns,
    groups,
    headerMeta,
    physOccupancyNote,
    hasOverflow: groups.some(g => g.guns.length > GUN_RING_COLLAPSE_LIMIT),
  }
})

function visibleGroupGuns(group) {
  if (gunRingsExpanded.value || group.guns.length <= GUN_RING_COLLAPSE_LIMIT) return group.guns
  return group.guns.slice(0, GUN_RING_COLLAPSE_LIMIT)
}

// 仅当本站需要排队或受异常影响时才展示周边替补站
const showBackupSection = computed(() => Boolean(
  stationOpsImpact.value?.serviceAffected
  || props.lockedBays?.length
  || props.station?.statusKey === 'unavailable'
  || queueInfo.value.level === 'busy'
  || queueInfo.value.level === 'congested'
  || (typeof queueInfo.value.estimatedMinutes === 'number' && queueInfo.value.estimatedMinutes > 0)
))

const effectiveAvailabilityRate = computed(() => {
  const base = props.station.availabilityRate
  const ops = stationOpsImpact.value
  if (ops?.fullStationSealed) return 0
  if (ops?.serviceAffected && typeof base === 'number' && Number.isFinite(base)) {
    return Number(Math.max(0, base * ops.serviceCapacityFactor).toFixed(3))
  }
  return base
})

const accentColor = computed(() => {
  const level = queueInfo.value.level
  if (level === 'smooth') return '#2563eb'
  if (level === 'mild' || level === 'busy') return '#d97706'
  if (level === 'congested') return '#dc2626'
  return '#64748b'
})

const loadBarWidth = computed(() => {
  const pct = effectiveLoadPct.value
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '0%'
  return `${Math.max(0, Math.min(100, pct))}%`
})

const stageQueueSummary = computed(() => buildServiceStageQueueSummary({
  station: props.station,
  stations: props.stations,
  ringsPayload: stageRingsPayload.value,
  stationLoads: props.stationLoads,
  operationalImpact: props.operationalImpact,
  stationRoadAnnotations: props.stationRoadAnnotations,
  dayType: props.dayType,
  timePeriod: props.timePeriod,
  activeHour: props.activeHour,
  evTotalVehicles: props.evTotalVehicles,
  liveTrafficFactor: props.liveTrafficFactor,
}))

const activeStageData = computed(() => (
  activeStageMin.value != null ? (stageQueueSummary.value.stagesByMinute[activeStageMin.value] || null) : null
))

const listStageData = computed(() => (
  activeStageData.value || stageQueueSummary.value.stagesByMinute[9] || null
))

function resolveLevelAccent(level) {
  if (level === 'smooth') return '#2563eb'
  if (level === 'mild' || level === 'busy') return '#d97706'
  if (level === 'congested') return '#dc2626'
  return '#64748b'
}

function formatPlainSourceLabel(rawLabel) {
  const text = String(rawLabel || '').trim()
  if (!text) return ''
  if (text.includes('全时段')) return '全时段推算'
  return text
}

function formatGunsInUseShort(physPct, isPowerLimited) {
  if (isPowerLimited && typeof physPct === 'number' && physPct >= 100) return '电已顶满'
  if (typeof physPct !== 'number' || !Number.isFinite(physPct)) return '枪位待估'
  if (physPct >= 98) return '枪位快满'
  const cheng = Math.max(0, Math.min(10, Math.round(physPct / 10)))
  return cheng === 0 ? '基本全空' : `枪位约占 ${cheng} 成`
}

const heroQueueView = computed(() => {
  const stage = activeStageData.value
  if (!stage) {
    const rawSource = String(snapshot.value.loadSourceLabel || '')
    const isAllPeriod = rawSource.includes('全时段')
    const isDegraded = snapshot.value.loadSource !== 'network'
    const plainSource = formatPlainSourceLabel(rawSource)
    const capVal = capacity.value?.capacityVehicles
    const allocVal = capacity.value?.allocatedVehicles
    const maxCapVal = capacity.value?.maxCapacityVehicles
    const pf = capacity.value?.capacityBreakdown?.powerLimitFactor
    const isPowerLimited = typeof pf === 'number' && Number.isFinite(pf) && pf < 0.999
    if (isStationAcOnly.value && blockingRisk.value && !stationOpsImpact.value?.fullStationSealed && queueInfo.value.level !== 'closed') {
      const blk = blockingRisk.value
      const policy = policyState.value
      const toneLevel = policy?.tier === 'protect' ? 'congested' : (policy?.tier === 'manage' ? 'busy' : 'smooth')
      const planPct = effectiveLoadPct.value
      const physPct = effectivePhysLoadPct.value
      const outOf10 = Number.isFinite(blk.blockingPct) ? Math.max(0, Math.min(10, Math.round(blk.blockingPct / 10))) : null
      const diff = Number.isFinite(allocVal) && Number.isFinite(capVal) ? allocVal - capVal : null
      return {
        isStageMode: false,
        level: toneLevel,
        accentColor: resolveLevelAccent(toneLevel),
        caption: `${snapshot.value.currentLabel} · ${isAllPeriod ? '全时段推算' : (isDegraded ? '全区均值' : '路网推算')}`,
        captionTitle: isAllPeriod
          ? '根据历史和周边需求算出来的平均情况，还没接实时桩数据。'
          : (isDegraded ? rawSource : '按 10 分钟路网分摊估算，还没接实时桩数据。'),
        pillLabel: policy?.label || blk.label,
        pillTitle: `${policy?.bottleneckLabel || ''}${policy?.actionText ? `；${policy.actionText}` : ''}`,
        displayValue: planPct != null ? `${Math.round(planPct)}%` : '—',
        mainPrefix: '规划负荷',
        mainTitle: diff != null && diff > 0
          ? `分摊了约 ${allocVal.toFixed(2)} 辆车，平时稳妥能接 ${capVal.toFixed(2)} 辆，多出约 ${diff.toFixed(2)} 辆。`
          : (Number.isFinite(allocVal) && Number.isFinite(capVal)
            ? `分摊了约 ${allocVal.toFixed(2)} 辆车，平时稳妥能接 ${capVal.toFixed(2)} 辆。`
            : '暂无分摊需求数据'),
        rightMetaText: formatGunsInUseShort(physPct, isPowerLimited),
        rightMetaTitle: isPowerLimited && physPct >= 100
          ? `配电上限先卡住了（保留 ${Math.round(pf * 100)}%），再加枪也没用，建议限流或分流到邻站。`
          : (physPct != null
            ? `实际大约用了 ${Math.round(physPct)}% 的枪位${Number.isFinite(blk.blockingPct) ? `；慢充 10 辆里差不多 ${outOf10} 辆会碰上没空位` : ''}。`
            : '缺少枪位占用数据'),
        barTitle: physPct != null
          ? (physPct >= 100 ? '已经顶到真实上限（100%）。' : `按实际枪位占比画：还有约 ${Math.max(0, 100 - Math.round(physPct))}% 空余，没完全满。`)
          : '',
        loadPct: planPct,
        isPhysBar: physPct != null,
        loadBarWidth: physPct != null ? `${Math.max(0, Math.min(100, physPct)).toFixed(1)}%` : loadBarWidth.value,
        detail: isDegraded ? rawSource : '',
        subline: '',
        bestStation: null,
        isSelfBest: false,
      }
    }
    return {
      isStageMode: false,
      level: queueInfo.value.level,
      accentColor: accentColor.value,
      caption: `${snapshot.value.currentLabel} · ${plainSource || '情景推算'}`,
      captionTitle: isAllPeriod ? '根据历史和周边需求算出来的平均情况，还没接实时桩数据。' : rawSource,
      pillLabel: queueInfo.value.estimatedMinutes === 0 ? '挺空' : queueInfo.value.label,
      pillTitle: queueInfo.value.detail,
      displayValue: queueInfo.value.estimatedMinutes === 0 ? '免排队' : queueInfo.value.displayValue,
      mainPrefix: '',
      mainTitle: queueInfo.value.detail,
      rightMetaText: effectiveLoadPct.value == null ? '负荷 —' : `规划负荷 ${effectiveLoadPct.value.toFixed(1)}%`,
      rightMetaTitle: Number.isFinite(allocVal) && Number.isFinite(capVal)
        ? `分摊了约 ${allocVal.toFixed(2)} 辆车，平时稳妥能接 ${capVal.toFixed(2)} 辆${Number.isFinite(maxCapVal) ? `，最多能撑到 ${maxCapVal.toFixed(2)} 辆` : ''}。`
        : '按当前时段需求与能力估算。',
      barTitle: effectiveLoadPct.value != null ? `规划负荷 ${effectiveLoadPct.value.toFixed(1)}%，虚线为 90% 偏忙提醒线。` : '',
      loadPct: effectiveLoadPct.value,
      loadBarWidth: loadBarWidth.value,
      detail: isDegraded ? rawSource : '',
      subline: '',
      bestStation: null,
      isSelfBest: false,
    }
  }
  const best = stage.bestStation
  if (!best) {
    return {
      isStageMode: true,
      level: 'unknown',
      accentColor: '#64748b',
      caption: `${stage.minutes} 分钟内最短等候`,
      pillLabel: '暂无可用',
      displayValue: '暂无可用站',
      loadPct: null,
      loadBarWidth: '0%',
      detail: `${stage.minutes} 分钟范围内暂无可用充电站`,
      detailTitle: `${stage.minutes} 分钟累计范围内暂无营业且可用的充电站`,
      subline: '',
      bestStation: null,
      isSelfBest: false,
    }
  }
  const loadPct = typeof best.effectiveLoadPct === 'number' && Number.isFinite(best.effectiveLoadPct)
    ? best.effectiveLoadPct
    : null
  return {
    isStageMode: true,
    level: best.level,
    accentColor: resolveLevelAccent(best.level),
    caption: stage.isSelfBest
      ? `${stage.minutes} 分钟内最优 · 本站`
      : `${stage.minutes} 分钟内最优 · 车程 ${best.driveMinutes.toFixed(1)} 分`,
    pillLabel: stage.isSelfBest ? '本站最优' : best.label,
    displayValue: best.displayValue,
    loadPct,
    loadBarWidth: loadPct != null ? `${Math.max(0, Math.min(100, loadPct))}%` : '0%',
    detail: stage.isSelfBest ? `${best.name}（本站）` : best.name,
    detailTitle: stage.isSelfBest
      ? `${best.name}（本站）· 等候 ${best.displayValue}`
      : `推荐站：${best.name} · 车程 ${best.driveMinutes.toFixed(1)} 分 · 等候 ${best.displayValue}（${stageQueueSummary.value.sourceLabel}，${stage.minutes} 分钟内共 ${stage.totalCount} 站，可参选 ${stage.eligibleCount} 站）`,
    subline: '',
    bestStation: best,
    isSelfBest: stage.isSelfBest,
  }
})

watch(
  [activeStageData, () => props.station?.id, () => stageQueueSummary.value.source],
  ([stage, sid, source]) => {
    if (!stage || !sid) {
      emit('select-stage-ring', null)
      return
    }
    emit('select-stage-ring', {
      stationId: String(sid),
      minutes: stage.minutes,
      source,
      ringGeojson: stage.ringGeojson,
      bestStation: stage.bestStation,
      stations: stage.stations,
    })
  },
  { flush: 'post' },
)

const effectiveVoronoiAreaKm2 = computed(() => {
  const raw = props.voronoiAnalysis?.voronoiAreaKm2
  if (raw == null || !Number.isFinite(Number(raw))) return null
  const ops = stationOpsImpact.value
  if (!ops?.serviceAffected) return raw
  return Number((Number(raw) * ops.coverageRetention).toFixed(2))
})

const effectiveServiceAreaKm2 = computed(() => {
  const raw = props.voronoiAnalysis?.serviceAreaKm2
  if (raw == null || !Number.isFinite(Number(raw))) return null
  const ops = stationOpsImpact.value
  if (!ops?.serviceAffected) return raw
  return Number((Number(raw) * ops.coverageRetention).toFixed(2))
})

const effectiveVoronoiSharePct = computed(() => {
  const raw = props.voronoiAnalysis?.voronoiSharePct
  if (raw == null || !Number.isFinite(Number(raw))) return null
  const ops = stationOpsImpact.value
  if (!ops?.serviceAffected) return raw
  return Number((Number(raw) * ops.coverageRetention).toFixed(1))
})

const effectiveCoveragePct = computed(() => {
  const raw = props.voronoiAnalysis?.serviceCoveragePct
  if (raw == null || !Number.isFinite(Number(raw))) return null
  const ops = stationOpsImpact.value
  if (!ops?.serviceAffected) return raw
  return Number((Number(raw) * ops.coverageRetention).toFixed(1))
})

const parkingSummaryText = computed(() => {
  const fee = entryMeta.value ? entryMeta.value.parking_fee_per_hour : props.station.parkingFeePerHour
  const freeMin = entryMeta.value ? entryMeta.value.free_parking_min : props.station.freeParkingMinutes
  if (fee === 0) return '免费停车'
  const parts = []
  if (fee !== null && fee !== undefined) parts.push(`${fee}元/时`)
  if (freeMin !== null && freeMin !== undefined && freeMin >= 0) parts.push(`免 ${Math.round(freeMin)} 分`)
  return parts.length > 0 ? parts.join(' · ') : (props.station.statusLabel || '情景站点')
})

function formatPowerKw(value) {
  if (value === null || value === undefined) return '未知'
  return `${Math.round(value)} kW`
}

function formatPrice(value) {
  if (value === null || value === undefined) return '未知'
  return `${value.toFixed(2)} 元/度`
}

function formatAvailability(rate) {
  if (rate === null || rate === undefined) return '未知'
  return `${(rate * 100).toFixed(1)}%`
}

// 泰森服务区指标
const displayedPlaces = computed(() => (
  Array.isArray(props.voronoiAnalysis?.samplePlaces)
    ? props.voronoiAnalysis.samplePlaces.slice(0, 4)
    : []
))

const voronoiBarWidth = computed(() => {
  const pct = effectiveVoronoiSharePct.value
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct * 8)).toFixed(1)}%`
})

const coverageBarWidth = computed(() => {
  const pct = effectiveCoveragePct.value
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0) return '0%'
  return `${Math.min(100, Math.max(8, pct)).toFixed(1)}%`
})

const travelBarWidth = computed(() => {
  const mins = props.voronoiAnalysis?.avgTravelMin
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return '0%'
  return `${Math.min(100, Math.max(10, (mins / DEFAULT_TRAVEL_TIME_MIN) * 100)).toFixed(1)}%`
})

const entryPreviewRoadLabel = computed(() => (
  props.station.address ? String(props.station.address).trim() : '文峰中路 / 建安大道辅路南侧'
))
</script>

<template>
  <aside
    class="station-drawer"
    :class="{ 'is-resizing': isResizing }"
    :style="drawerStyle"
    aria-label="充电站综合监控详情抽屉"
  >
    <!-- 左边缘调宽手柄 -->
    <div
      class="drawer-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整右侧抽屉宽度，双击恢复默认"
      title="拖动调整抽屉宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>

    <!-- 顶部站名、地址与状态徽标 -->
    <header class="drawer-head">
      <div class="drawer-identity">
        <div class="drawer-title-row">
          <h2 class="drawer-title" :title="props.station.name">{{ props.station.name }}</h2>
          <span class="status-badge" :class="`is-${effectiveBadge.tone}`">
            {{ effectiveBadge.label }}
          </span>
        </div>
        <p class="drawer-address" :title="props.station.address || ''">
          <svg class="addr-icon" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 1.4a4.1 4.1 0 0 0-4.1 4.1c0 2.9 4.1 7.1 4.1 7.1s4.1-4.2 4.1-7.1A4.1 4.1 0 0 0 7 1.4Z" stroke="currentColor" stroke-width="1.25" />
            <circle cx="7" cy="5.5" r="1.35" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <span>{{ props.station.address || '道路地址待补充' }}</span>
        </p>
      </div>
      <button
        type="button"
        class="drawer-close-btn"
        aria-label="关闭单站详情抽屉"
        title="关闭详情 (回到全区视图)"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div class="drawer-scroll">
      <!-- 单站可靠度与有效服务能力 -->
      <section
        v-if="stationOpsImpact"
        class="ops-station-fold"
        :class="{ 'is-open': opsDetailOpen }"
        aria-label="单站封锁联动影响"
      >
        <button
          type="button"
          class="ops-st-toggle"
          :aria-expanded="opsDetailOpen"
          @click="opsDetailOpen = !opsDetailOpen"
        >
          <span class="ops-st-left">
            <span class="ops-st-dot" aria-hidden="true"></span>
            <span>设备 {{ stationOpsImpact.reliability.equipment.toFixed(1) }} · 秩序 {{ stationOpsImpact.reliability.order.toFixed(1) }}</span>
          </span>
          <span class="ops-st-right">
            <span class="ops-st-pill">
              有效能力 {{ stationOpsImpact.capacityLabel }}
            </span>
            <svg class="ops-st-chevron" :class="{ 'is-open': opsDetailOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>
        <div v-if="opsDetailOpen" class="ops-st-body">
          <p class="ops-st-desc">
            停用 {{ stationOpsImpact.sealedGuns }}/{{ stationOpsImpact.totalGuns }} 枪 · 设备系数 {{ stationOpsImpact.reliability.factor.toFixed(3) }}
            · 覆盖保留 {{ Math.round(stationOpsImpact.coverageRetention * 100) }}%
          </p>
          <p class="ops-st-desc">设备事件 {{ stationOpsImpact.reliability.eventCount }} 起 · 潜在需求不变</p>
          <p v-if="operationalImpact.historyStatus !== 'ready'" class="ops-st-desc">历史暂不可用，按先验估算</p>
          <p v-else-if="stationOpsImpact.reliability.insufficient" class="ops-st-desc">设备样本不足，按中性先验估算</p>
          <p v-if="stationOpsImpact.reliability.order < 75" class="ops-st-desc">占位风险偏高，请联系物业核查。</p>
          <p v-if="stationOpsImpact.reliefStation?.station" class="ops-st-desc">
            建议溢出接管站：<strong>{{ stationOpsImpact.reliefStation.station.name }}</strong><template v-if="Number.isFinite(stationOpsImpact.reliefStation.distanceM)">（距约 {{ stationOpsImpact.reliefStation.distanceM }}m）</template>
          </p>
        </div>
      </section>

      <!-- 3 / 6 / 9 分钟不同阶段排队时长符号条（默认折叠为单行胶囊，点击展开 3/6/9 分阶段圈对照） -->
      <section class="stage-queue-strip" :class="{ 'is-collapsed': !stageStripOpen }" aria-label="3、6、9 分钟阶段排队时长对照">
        <button
          type="button"
          class="section-head section-head-toggle"
          :aria-expanded="stageStripOpen"
          @click="stageStripOpen = !stageStripOpen"
        >
          <span class="section-title">周边 3 / 6 / 9 分钟比选</span>
          <span class="section-head-right">
            <span class="section-meta">{{ activeStageMin ? `已选 ${activeStageMin} 分钟` : `${stageQueueSummary.stages[2]?.totalCount ?? 0} 站可达` }}</span>
            <svg class="section-chevron" :class="{ 'is-open': stageStripOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>
        <template v-if="stageStripOpen">
          <div class="stage-strip-row" role="group" aria-label="选择车程阶段范围">
            <button
              v-for="stage in stageQueueSummary.stages"
              :key="stage.minutes"
              type="button"
              class="stage-chip"
              :class="[`is-${stage.tone}`, { 'is-active': activeStageMin === stage.minutes }]"
              :aria-pressed="activeStageMin === stage.minutes"
              :title="`${stage.label}累计圈内共 ${stage.totalCount} 站，最短排队：${stage.shortWaitText}（点击高亮地图范围，再点取消）`"
              @click="toggleStageMin(stage.minutes)"
            >
              <span class="stage-chip-top">
                <i class="stage-dot" :class="`is-${stage.tone}`" aria-hidden="true"></i>
                <strong>{{ stage.shortLabel }}</strong>
                <span class="stage-count">{{ stage.totalCount }}站</span>
              </span>
            </button>
          </div>
          <div class="stage-legend-line">
            <span class="stage-legend-syms" aria-label="排队状态符号说明">
              <span><i class="stage-dot is-smooth" aria-hidden="true"></i>免排队</span>
              <span><i class="stage-dot is-mild" aria-hidden="true"></i>短时</span>
              <span><i class="stage-dot is-congested" aria-hidden="true"></i>较长</span>
            </span>
            <span class="stage-legend-src">
              {{ stageRingsLoading ? '路网计算中…' : stageQueueSummary.sourceLabel }}
            </span>
          </div>
        </template>
      </section>

      <!-- 排队时长与负荷：默认展示本站，选中 3/6/9 后联动展示范围内最短排队站；右上角清单查看范围内其余站点 -->
      <section class="queue-hero" :class="`is-${heroQueueView.level}`" :style="{ '--hero-accent': heroQueueView.accentColor }">
        <div class="queue-top-row">
          <span class="queue-caption" :class="{ 'has-hover-tip': Boolean(heroQueueView.captionTitle) }" :title="heroQueueView.captionTitle || undefined">
            <span>{{ heroQueueView.caption }}</span>
          </span>
          <div class="queue-top-right">
            <span class="queue-pill" :class="`is-${heroQueueView.level}`" :title="heroQueueView.pillTitle || undefined">{{ heroQueueView.pillLabel }}</span>
            <button
              type="button"
              class="stage-list-btn"
              :class="{ 'is-open': stageListOpen }"
              :aria-expanded="stageListOpen"
              :title="`查看 ${listStageData?.minutes ?? 9} 分钟范围内其他站点清单（${listStageData?.otherCount ?? 0} 站）`"
              :aria-label="`查看 ${listStageData?.minutes ?? 9} 分钟范围内其他站点清单`"
              @click="toggleStageList"
            >
              <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M2.5 3.6h9M2.5 7h9M2.5 10.4h6.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
              </svg>
              <span>{{ listStageData?.otherCount ?? 0 }}</span>
            </button>
          </div>
        </div>

        <div class="queue-main-row">
          <div class="queue-main-primary" :class="{ 'has-hover-tip': Boolean(heroQueueView.mainTitle) }" :title="heroQueueView.mainTitle || undefined">
            <span v-if="heroQueueView.mainPrefix" class="queue-main-prefix">{{ heroQueueView.mainPrefix }}</span>
            <strong class="queue-duration">{{ heroQueueView.displayValue }}</strong>
          </div>
          <span class="queue-load-text" :class="{ 'has-hover-tip': Boolean(heroQueueView.rightMetaTitle) }" :title="heroQueueView.rightMetaTitle || undefined">
            <span>{{ heroQueueView.rightMetaText || (heroQueueView.loadPct == null ? '负荷 —' : `估算负荷 ${heroQueueView.loadPct.toFixed(1)}%`) }}</span>
          </span>
        </div>

        <div v-if="heroQueueView.loadPct !== null" class="load-track" :title="heroQueueView.barTitle || undefined" aria-hidden="true">
          <div class="load-fill" :style="{ width: heroQueueView.loadBarWidth }"></div>
          <span
            v-if="!heroQueueView.isPhysBar"
            class="load-warn-mark"
            :style="{ left: `${POLICY_THRESHOLDS.manageEnterPlanPct}%` }"
            :title="`${POLICY_THRESHOLDS.manageEnterPlanPct}% 开始有点挤的提醒线`"
          ></span>
        </div>

        <div v-if="heroQueueView.detail || (heroQueueView.isStageMode && heroQueueView.bestStation && !heroQueueView.isSelfBest)" class="queue-sub-row">
          <p v-if="heroQueueView.detail" class="queue-subline" :class="{ 'is-single-line': heroQueueView.isStageMode }" :title="heroQueueView.detailTitle || heroQueueView.detail">{{ heroQueueView.detail }}</p>
          <button
            v-if="heroQueueView.isStageMode && heroQueueView.bestStation && !heroQueueView.isSelfBest"
            type="button"
            class="stage-jump-btn"
            @click="handleSelectNearbyStation(heroQueueView.bestStation)"
          >
            切至该站
          </button>
        </div>

        <!-- 右上角清单展开面板：展示当前对应范围内的其余站点 -->
        <div v-if="stageListOpen && listStageData" class="stage-stations-panel" role="region" :aria-label="`${listStageData.minutes} 分钟范围内其他站点清单`">
          <div class="stage-stations-head">
            <strong>{{ listStageData.minutes }} 分钟内其他站点（{{ listStageData.otherCount }}）</strong>
            <button type="button" class="stage-stations-close" @click="stageListOpen = false">收起</button>
          </div>
          <p v-if="listStageData.otherStations.length === 0" class="stage-stations-empty">
            当前 {{ listStageData.minutes }} 分钟累计范围内暂无其他可展示站点。
          </p>
          <ul v-else class="stage-stations-list" role="list">
            <li v-for="entry in listStageData.otherStations" :key="entry.id">
              <button
                type="button"
                class="stage-station-item"
                :class="{ 'is-ineligible': !entry.eligible }"
                @click="handleSelectNearbyStation(entry)"
              >
                <span class="stage-st-main">
                  <span class="stage-st-name" :title="entry.name">
                    <i class="stage-dot" :class="`is-${entry.level}`" aria-hidden="true"></i>
                    <span>{{ entry.name }}</span>
                    <em v-if="entry.isCurrentStation" class="stage-self-tag">本站</em>
                  </span>
                  <span class="stage-st-meta">
                    出发车程 {{ entry.driveMinutes.toFixed(1) }} 分
                    <template v-if="entry.effectiveLoadPct != null"> · 负荷 {{ entry.effectiveLoadPct.toFixed(0) }}%</template>
                    <template v-if="entry.gunCount != null"> · {{ entry.gunCount }} 枪</template>
                  </span>
                </span>
                <span class="stage-st-wait" :class="`is-${entry.level}`">
                  {{ entry.estimatedMinutes != null ? `等候 ${formatQueueShortText(entry)}` : entry.displayValue }}
                </span>
              </button>
            </li>
          </ul>
        </div>
      </section>

      <!-- 单站服务能力综合打分（熵权法 + TOPSIS 只读胶囊：默认单行收起，点击展开 6 指标条形图、客观权重与模拟轻注） -->
      <section
        v-if="stationScoreEntry"
        class="station-score-fold"
        :class="[
          stationScoreEntry.grade ? `is-${stationScoreEntry.grade.tone}` : 'is-muted',
          { 'is-open': scoreOpen },
        ]"
        aria-label="单站服务能力综合评分"
      >
        <button
          type="button"
          class="score-capsule-trigger"
          :aria-expanded="scoreOpen"
          :title="scoreOpen ? '收起综合评分明细' : '点击查看 6 项指标得分、客观熵权与口径说明'"
          @click="scoreOpen = !scoreOpen"
        >
          <span class="score-capsule-main">
            <span
              class="score-capsule-dot"
              :class="stationScoreEntry.grade ? `is-${stationScoreEntry.grade.tone}` : 'is-muted'"
              aria-hidden="true"
            ></span>
            <template v-if="stationScoreEntry.status === 'scored'">
              <span class="score-capsule-primary">
                综合服务分 <strong>{{ stationScoreEntry.score.toFixed(1) }}</strong> · {{ stationScoreEntry.grade.label }}
              </span>
              <span class="score-capsule-sep" aria-hidden="true">｜</span>
              <span class="score-capsule-bottleneck">
                {{ stationScoreEntry.mainBottleneck ? stationScoreEntry.mainBottleneck.text : '无明显短板' }}
              </span>
            </template>
            <template v-else>
              <span class="score-capsule-primary">综合服务分 待评估</span>
              <span class="score-capsule-sep" aria-hidden="true">｜</span>
              <span class="score-capsule-bottleneck">{{ stationScoreEntry.excludeReason || '缺少核心指标' }}</span>
            </template>
          </span>
          <svg class="section-chevron" :class="{ 'is-open': scoreOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div v-if="scoreOpen" class="score-detail-body">
          <div class="score-detail-head">
            <div class="score-channel-group" role="group" aria-label="评分通道口径">
              <button
                v-for="ch in availableScoreChannels"
                :key="ch.key"
                type="button"
                class="score-ch-btn"
                :class="{ 'is-active': scoreChannel === ch.key }"
                :disabled="ch.disabled"
                :aria-pressed="scoreChannel === ch.key"
                @click="scoreChannel = ch.key"
              >
                {{ ch.key === 'all' ? '全部' : (ch.key === 'dc' ? '快充' : '慢充') }}
              </button>
            </div>
            <span v-if="stationScoreEntry.status === 'scored'" class="score-rank-meta">
              {{ stationScoreEntry.grade.code }} 级 · 第 {{ stationScoreEntry.rank }} / {{ stationScoreEntry.totalRanked }} 站
            </span>
            <span v-else class="score-rank-meta">不参与权重与排名</span>
          </div>

          <ul v-if="stationScoreEntry.status === 'scored'" class="score-metric-list" role="list">
            <li
              v-for="item in stationScoreEntry.displayMetrics"
              :key="item.key"
              class="score-metric-row"
              :class="{ 'is-bottleneck': item.isBottleneck, 'is-constant': item.isConstant }"
            >
              <div class="score-metric-top">
                <span class="score-metric-name">
                  <span>{{ item.shortLabel }}</span>
                  <span class="score-dir-arrow" :title="item.direction === 'positive' ? '正向指标（越高越好）' : '反向指标（越低越好）'">
                    {{ item.direction === 'positive' ? '↑' : '↓' }}
                  </span>
                  <span v-if="item.isBottleneck" class="score-bottleneck-tag">短板</span>
                </span>
                <span class="score-metric-nums">
                  <strong class="score-raw-val">{{ item.displayValue }}</strong>
                  <span class="score-weight-tag" :title="item.isConstant ? '当前通道内无差异，熵权自动置 0' : `客观熵权 ${item.weightPct}%`">
                    {{ item.isConstant ? '无差异 0%' : `权 ${item.weightPct}%` }}
                  </span>
                </span>
              </div>
              <div class="score-bar-track" aria-hidden="true">
                <div
                  class="score-bar-fill"
                  :class="{ 'is-bottleneck': item.isBottleneck, 'is-constant': item.isConstant }"
                  :style="{ width: `${Math.round((item.normalized ?? 0) * 100)}%` }"
                ></div>
              </div>
            </li>
          </ul>
          <p v-else class="score-empty-note">
            当前站点因「{{ stationScoreEntry.excludeReason || '缺少核心指标' }}」未纳入本轮熵权法 + TOPSIS 评分。
          </p>

          <div class="score-footnotes">
            <span v-if="stationScoreEntry.loadBasisLabel">负荷口径：{{ stationScoreEntry.loadBasisLabel }}</span>
            <span v-if="stationScoreEntry.hasSimulatedField" class="score-sim-note">
              含情景模拟参数（S04 供给/服务费补全字段），仅作只读对比
            </span>
          </div>
        </div>
      </section>

      <section class="drawer-section" :class="{ 'is-section-collapsed': !capacityOpen }">
        <button type="button" class="section-head section-head-toggle capacity-summary"
          :aria-expanded="capacityOpen" @click="capacityOpen = !capacityOpen">
          <span class="section-title">明细</span>
          <span class="section-head-right">
            <span class="section-meta">
              {{ capacity?.estimated ? '估算 · ' : '' }}稳妥 {{ capacityValue(capacity?.capacityVehicles, ' 辆/时段') }}<template v-if="snapshot.loadSource === 'network' && capacity?.allocatedVehicles != null"> · 分摊 {{ capacityValue(capacity.allocatedVehicles, ' 辆') }}</template>
            </span>
            <svg class="section-chevron" :class="{ 'is-open': capacityOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 4l4 4 4-4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
          </span>
        </button>
        <dl v-if="capacityOpen" class="capacity-details">
          <template v-for="[label, value] in capacityRows" :key="label">
            <dt>{{ label }}</dt><dd>{{ value }}</dd>
          </template>
        </dl>
        <div v-if="needsSitingRelief" class="siting-relief-bar">
          <span class="has-hover-tip" :title="policyState?.actionText || '可以看看旁边还有余量的站点，或去选址模块评估补站'">
            {{ policyState?.tier === 'protect'
              ? '先限流 · 导去邻站'
              : (stationOpsImpact?.fullStationSealed ? '全站已封 · 导去邻站' : '不停站 · 可错峰或分流') }}
          </span>
          <button type="button" class="siting-relief-btn" @click="handleJumpStationToSiting">
            去选址补站 →
          </button>
        </div>
      </section>

      <!-- 1.5. 充电站枪位情况（真实负荷与实况封枪驱动的分段圆环，不展示模拟 SOC/功率明细） -->
      <div v-if="props.lockedBays?.length" class="live-fault-banner">
        <div class="live-fault-left">
          <span class="live-fault-dot" aria-hidden="true"></span>
          <span>
            移动端实况封锁 <strong>{{ props.lockedBays.map(b => b.bayCode).join(' / ') }}</strong>
            · 工单 {{ props.lockedBays[0].ticketCode }}
          </span>
        </div>
        <div class="live-fault-actions">
          <button
            type="button"
            class="live-fault-review-btn"
            @click="emit('open-report', props.lockedBays[0].ticketCode)"
          >
            {{ props.lockedBays[0].repairReady ? '查看验收单' : '查看工单' }}
          </button>
        </div>
      </div>

      <section class="drawer-section gun-status-section" aria-label="充电站枪位情况">
        <div class="section-head">
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2.2 10.5V5.2M5.4 10.5V3.2M8.6 10.5V6.4M11.8 10.5V2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>充电站枪位情况</span>
            <span
              v-if="gunStatusOverview.physOccupancyNote"
              class="gun-phys-note has-hover-tip"
              title="枪位圆环按物理运行占用率绘制（已剥离 35% 规划缓冲，保留配变限容、同时系数、可靠度与封枪折减），与上方规划负荷属不同口径。"
            >
              {{ gunStatusOverview.physOccupancyNote }}
            </span>
          </h3>
          <span class="section-meta">{{ gunStatusOverview.headerMeta }}</span>
        </div>

        <div v-if="!gunStatusOverview.hasKnownGuns" class="empty-note">
          当前站点缺少交直流枪数资料
        </div>
        <template v-else>
          <div class="gun-groups-stack">
            <div v-for="group in gunStatusOverview.groups" :key="group.key" class="gun-ring-group">
              <div class="gun-ring-group-head">
                <span class="gun-ring-group-title">
                  <span>{{ group.title }}</span>
                  <span v-if="group.spec" class="gun-ring-group-kw">{{ group.spec }}</span>
                </span>
                <span class="gun-ring-group-meta">{{ group.summaryText }}</span>
              </div>
              <div class="gun-ring-grid" role="list" :aria-label="group.title">
                <button
                  v-for="gun in visibleGroupGuns(group)"
                  :key="gun.id"
                  type="button"
                  role="listitem"
                  class="gun-ring-cell"
                  :class="{ 'is-live-locked': gun.liveLocked }"
                  @mouseenter="handleEnterGun(gun, $event)"
                  @mouseleave="clearHoveredGun"
                  @focus="handleEnterGun(gun, $event)"
                  @blur="clearHoveredGun"
                >
                  <div class="seg-ring-wrap">
                    <svg class="seg-ring-svg" viewBox="0 0 32 32" aria-hidden="true">
                      <circle
                        v-for="seg in buildGunRingSegments(gun)"
                        :key="seg.index"
                        cx="16"
                        cy="16"
                        :r="RING_RADIUS"
                        fill="none"
                        :stroke="seg.stroke"
                        stroke-width="3"
                        stroke-linecap="round"
                        :stroke-dasharray="seg.dasharray"
                        :transform="seg.transform"
                      />
                    </svg>
                    <span class="seg-ring-num">{{ gun.num }}</span>
                  </div>
                  <div class="gun-ring-text">
                    <span class="gun-ring-code">{{ gun.code }}</span>
                    <span class="gun-ring-state" :class="`is-${gun.state}`">{{ GUN_RING_LABELS[gun.state] }}</span>
                  </div>
                </button>
              </div>
            </div>
          </div>

          <button
            v-if="gunStatusOverview.hasOverflow"
            type="button"
            class="gun-ring-expand-btn"
            :aria-expanded="gunRingsExpanded"
            @click="gunRingsExpanded = !gunRingsExpanded"
          >
            {{ gunRingsExpanded ? '收起部分枪位' : `展开全部 ${gunStatusOverview.totalGuns} 枪` }}
          </button>

          <div class="gun-ring-legend" aria-hidden="true">
            <span class="gun-legend-item"><span class="gun-dot is-full"></span>满载</span>
            <span class="gun-legend-item"><span class="gun-dot is-charging"></span>在充</span>
            <span class="gun-legend-item"><span class="gun-dot is-busy"></span>繁忙</span>
            <span class="gun-legend-item"><span class="gun-dot is-idle"></span>空闲</span>
            <span class="gun-legend-item"><span class="gun-dot is-locked"></span>封锁</span>
          </div>

          <Teleport to="body">
            <div
              v-if="hoveredGun && gunTooltipStyle"
              class="gun-ring-tooltip"
              :style="gunTooltipStyle"
              role="tooltip"
            >
              {{ hoveredGun.tooltipText }}
            </div>
          </Teleport>
        </template>
      </section>

      <!-- 周边替补站：仅在本站需要排队或受异常影响时显示，默认折叠 -->
      <section
        v-if="showBackupSection"
        class="drawer-section outage-backup-section"
        :class="{ 'is-section-collapsed': !backupPanelOpen }"
        aria-label="周边替补站"
      >
        <button
          type="button"
          class="section-head section-head-toggle"
          :aria-expanded="backupPanelOpen"
          :title="backupPanelOpen ? '折叠周边替补站' : '展开周边替补站'"
          @click="backupPanelOpen = !backupPanelOpen"
        >
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.8 12 4.6v4.8L7 12.2 2 9.4V4.6L7 1.8Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
              <path d="M7 5.2v2.4M7 9.5v.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            </svg>
            <span>周边替补站</span>
          </h3>
          <span class="section-head-right">
            <span class="section-meta">
              {{ outageBackupCandidates.length > 0 ? `${outageBackupCandidates.length} 站可分流` : '暂无邻站' }}
            </span>
            <svg class="section-chevron" :class="{ 'is-open': backupPanelOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>
        <template v-if="backupPanelOpen">
          <ul v-if="outageBackupCandidates.length > 0" class="outage-backup-list" role="list">
            <li v-for="candidate in outageBackupCandidates" :key="candidate.id" class="outage-backup-item">
              <div class="outage-backup-top">
                <span class="outage-backup-name" :title="candidate.name">{{ candidate.name }}</span>
                <span class="outage-backup-total">{{ formatBackupMinutes(candidate.total) }}</span>
              </div>
              <div class="outage-backup-meta">
                {{ formatBackupDistance(candidate.distance) }} · 车程 {{ formatBackupMinutes(candidate.drive) }} · {{ formatBackupWait(candidate) }}<template v-if="typeof candidate.riskMinutes === 'number' && candidate.riskMinutes > 0"> · 风险 {{ formatBackupMinutes(candidate.riskMinutes) }}</template>
              </div>
            </li>
          </ul>
          <div v-else class="empty-note">周边暂无可用替补站</div>
        </template>
      </section>

      <!-- 2. 2×2 符号化基础参数 + 停车与入口导视 -->
      <section class="drawer-section">
        <dl class="station-metrics">
          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M5 3.5 8 7.5 11 3.5M4.8 8.2h6.4M4.8 10.6h6.4M8 7.5v5.2" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>{{ PERIOD_LABELS[props.timePeriod] || '当前' }}电价</dt>
              <dd>{{ formatPrice(props.station.currentPeriodPrice) }}</dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M9.1 2.2 4.2 9h3.5l-.8 4.8L11.8 7H8.3l.8-4.8Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>装机功率</dt>
              <dd>{{ formatPowerKw(props.station.installedPowerKw) }}</dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.3" />
                <path d="M8 4.8V8l2.2 1.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt>营业时间</dt>
              <dd>{{ props.station.openingHours || '未知' }}<small v-if="snapshot.openingMask?.isWindowInferred" class="opening-inferred-tag">（推断窗口）</small></dd>
            </div>
          </div>

          <div class="metric-item">
            <span class="metric-sym" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="none">
                <path d="M8 2.2 12.8 4v3.7c0 2.9-2 5.2-4.8 6.1-2.8-.9-4.8-3.2-4.8-6.1V4L8 2.2Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                <path d="m5.8 8 1.5 1.5 3-3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <div class="metric-content">
              <dt title="站点实时可用率（叠加封锁枪位折算）">{{ stationOpsImpact?.serviceAffected ? '实时可用率' : '资料可用率' }}</dt>
              <dd>{{ formatAvailability(effectiveAvailabilityRate) }}</dd>
            </div>
          </div>
        </dl>

        <div class="parking-action-row">
          <span class="footer-parking">
            <span class="parking-badge" aria-hidden="true">P</span>
            <span>{{ parkingSummaryText }}</span>
          </span>
          <div class="drawer-action-btns">
            <button
              type="button"
              class="entry-preview-btn"
              :class="{ 'has-real-photo': hasRealSurveyPhoto }"
              aria-haspopup="dialog"
              @click="openEntryPreview"
            >
              <i v-if="hasRealSurveyPhoto" class="survey-verified-dot" title="已接入勘察端实景水印照"></i>
              <svg v-else class="btn-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path d="M7 1.6a3.8 3.8 0 0 0-3.8 3.8c0 2.7 3.8 6.8 3.8 6.8s3.8-4.1 3.8-6.8A3.8 3.8 0 0 0 7 1.6Z" stroke="currentColor" stroke-width="1.25" />
                <circle cx="7" cy="5.4" r="1.25" stroke="currentColor" stroke-width="1.2" />
              </svg>
              <span>出入口实景与踏勘档案</span>
            </button>
          </div>
        </div>
      </section>

      <!-- 3. 单站 10 分钟车程服务区（默认折叠，点击展开查看分区与可达面积） -->
      <section class="drawer-section" :class="{ 'is-section-collapsed': voronoiCollapsed }">
        <button
          type="button"
          class="section-head section-head-toggle"
          :aria-expanded="!voronoiCollapsed"
          :title="voronoiCollapsed ? '展开车程服务区详情' : '折叠车程服务区详情'"
          @click="voronoiCollapsed = !voronoiCollapsed"
        >
          <h3 class="section-title">
            <svg class="sec-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M7 1.6 12 4.5v5L7 12.4 2 9.5v-5L7 1.6Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
              <circle cx="7" cy="7" r="1.4" fill="currentColor" />
            </svg>
            <span>{{ DEFAULT_TRAVEL_TIME_MIN }} 分钟车程服务区</span>
          </h3>
          <span class="section-head-right">
            <span v-if="!voronoiCollapsed && props.voronoiAnalysis?.poiTotalCount != null" class="section-meta">
              涵盖 {{ props.voronoiAnalysis.poiTotalCount }} 处地标
            </span>
            <span v-else-if="voronoiCollapsed" class="section-meta is-collapsed-tag">
              已折叠
            </span>
            <svg
              class="section-chevron"
              :class="{ 'is-open': !voronoiCollapsed }"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-if="!voronoiCollapsed">
          <div v-if="!props.voronoiAnalysis" class="empty-note">
            当前情景服务区暂未就绪。
          </div>
          <div v-else-if="props.voronoiAnalysis.scope === 'none'" class="empty-note">
            本情景下该站暂无车程服务区（{{ props.voronoiAnalysis.statusReason || props.voronoiAnalysis.statusLabel }}）。
          </div>
          <template v-else>
          <div class="voronoi-tiles">
            <div class="v-tile is-primary">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M7 1.8 11.8 4.6v4.8L7 12.2 2.2 9.4V4.6L7 1.8Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
                </svg>
                <span title="路网泰森分区中分配给本站的面积">分区面积</span>
              </span>
              <div class="v-val-line">
                <strong>{{ effectiveVoronoiAreaKm2 ?? '—' }}</strong>
                <span v-if="effectiveVoronoiAreaKm2 != null">km²</span>
              </div>
              <span class="v-sub">
                <template v-if="stationOpsImpact?.serviceAffected && props.voronoiAnalysis.voronoiAreaKm2 != null">
                  原 {{ props.voronoiAnalysis.voronoiAreaKm2 }} km² · {{ stationOpsImpact.fullStationSealed ? '封锁归零' : `-${stationOpsImpact.coverageLossPct}%` }}
                </template>
                <template v-else>
                  {{ effectiveVoronoiSharePct != null ? `占全区 ${effectiveVoronoiSharePct}%` : '紧邻更近站' }}
                </template>
              </span>
            </div>

            <div class="v-tile is-neutral">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2.4 1.6" />
                  <circle cx="7" cy="7" r="2" stroke="currentColor" stroke-width="1.2" />
                </svg>
                <span title="能在车程阈值内抵达本站的面积，可与其他站重叠">可达面积</span>
              </span>
              <div class="v-val-line">
                <strong>{{ effectiveServiceAreaKm2 ?? '—' }}</strong>
                <span v-if="effectiveServiceAreaKm2 != null">km²</span>
              </div>
              <span class="v-sub">
                <template v-if="stationOpsImpact?.serviceAffected && props.voronoiAnalysis.serviceAreaKm2 != null">
                  原 {{ props.voronoiAnalysis.serviceAreaKm2 }} km² · {{ stationOpsImpact.fullStationSealed ? '封锁归零' : `-${stationOpsImpact.coverageLossPct}%` }}
                </template>
                <template v-else>
                  {{ effectiveCoveragePct != null ? `占全区 ${effectiveCoveragePct}%` : '暂无可达面积' }}
                </template>
              </span>
            </div>

            <div class="v-tile is-neutral">
              <span class="v-kicker">
                <svg class="v-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" stroke="currentColor" stroke-width="1.2" />
                  <path d="M7 4.4V7l1.9 1.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
                <span>估算均程</span>
              </span>
              <div class="v-val-line">
                <strong>{{ props.voronoiAnalysis.avgTravelMin ?? '—' }}</strong>
                <span v-if="props.voronoiAnalysis.avgTravelMin != null">分</span>
              </div>
              <span class="v-sub">仅计车程</span>
            </div>
          </div>

          <div v-if="displayedPlaces.length > 0" class="places-fold-wrap">
            <button
              type="button"
              class="places-fold-btn"
              :aria-expanded="placesOpen"
              @click="placesOpen = !placesOpen"
            >
              <span>{{ placesOpen ? '收起代表地标' : `查看代表地标（${displayedPlaces.length} 处）` }}</span>
              <svg class="section-chevron" :class="{ 'is-open': placesOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <ul v-if="placesOpen" class="place-grid" role="list">
              <li
                v-for="place in displayedPlaces"
                :key="place.name"
                class="place-chip"
                :title="`${place.fullName}（${place.categoryLabel}）`"
              >
                <span class="place-pin-badge" aria-hidden="true">
                  <svg viewBox="0 0 14 14" fill="none">
                    <path d="M7 1.7a3.6 3.6 0 0 0-3.6 3.6c0 2.5 3.6 6.4 3.6 6.4s3.6-3.9 3.6-6.4A3.6 3.6 0 0 0 7 1.7Z" stroke="currentColor" stroke-width="1.3" />
                    <circle cx="7" cy="5.3" r="1.15" fill="currentColor" />
                  </svg>
                </span>
                <span class="place-name">{{ place.name }}</span>
              </li>
            </ul>
          </div>
        </template>
        </template>
      </section>
    </div>

    <!-- 站点出入口实景与踏勘档案弹窗（Teleport 到 body） -->
    <Teleport to="body">
      <dialog
        v-if="entryPreviewOpen"
        ref="entryDialog"
        class="entry-modal-card"
        :aria-label="`${props.station.name} 出入口实景与踏勘档案`"
        @keydown.stop
        @click.self="closeEntryPreview"
        @cancel.prevent="closeEntryPreview"
      >
        <div>
          <header class="entry-modal-head">
            <div>
              <h3 class="entry-modal-title">出入口实景与踏勘档案 · {{ props.station.name }}</h3>
              <p class="entry-modal-subtitle">
                入口道路：{{ entryPreviewRoadLabel }} · 营业时间：{{ snapshot.openingHoursLabel }}<template v-if="snapshot.openingMask?.isWindowInferred">（推断窗口）</template>
              </p>
            </div>
            <button
              type="button"
              class="entry-modal-close"
              aria-label="关闭出入口实景与踏勘档案弹窗"
              @click="closeEntryPreview"
            >
              ×
            </button>
          </header>

          <div class="entry-image-stage">
            <img
              class="entry-photo-img"
              :src="effectiveEntryImageSrc"
              :alt="`${props.station.name} 充电站入口实景导视`"
            />
            <span class="entry-photo-badge" :class="{ 'is-verified': hasRealSurveyPhoto }">
              <template v-if="hasRealSurveyPhoto">
                {{ props.stationSurvey.isApproved ? '外业实勘水印图 · 已审核入库' : '外业实勘水印图 · 待审核' }}
                · {{ props.stationSurvey.survey.survey_id }}
              </template>
              <template v-else>
                示意入口导视 · {{ entryPreviewRoadLabel }}（等待勘察端实拍替换）
              </template>
            </span>
          </div>

          <div v-if="props.stationSurvey?.survey" class="entry-survey-meta">
            <span>
              实勘核验：直流 <strong>{{ props.stationSurvey.survey.dc_count }}</strong> 枪（S08 原 {{ props.stationSurvey.survey.s08_dc }}）·
              交流 <strong>{{ props.stationSurvey.survey.ac_count }}</strong> 枪
            </span>
            <span>勘察员 {{ props.stationSurvey.survey.surveyor_id }}</span>
          </div>

          <div class="entry-archive-panel">
            <div class="entry-archive-head">
              <span class="entry-archive-title">踏勘档案</span>
              <button v-if="entryReady && entryMeta && !entryDraft" type="button" class="entry-shortlink-copy"
                @click="entryDraft = { ...entryMeta }; entryMessage = ''">编辑导视资料</button>
            </div>
            <form v-if="entryDraft" class="entry-archive-grid" @submit.prevent="saveEntryMeta">
              <label>入口限高（米）
                <input name="height_limit_m" type="number" min="0" step="any" placeholder="待补录"
                  v-model.number="entryDraft.height_limit_m" :disabled="entrySaving">
              </label>
              <label>免费停车（分钟）
                <input name="free_parking_min" type="number" min="0" step="1" placeholder="待补录"
                  v-model.number="entryDraft.free_parking_min" :disabled="entrySaving">
              </label>
              <label>停车费（元/时）
                <input name="parking_fee_per_hour" type="number" min="0" step="any" placeholder="待补录"
                  v-model.number="entryDraft.parking_fee_per_hour" :disabled="entrySaving">
              </label>
              <label class="entry-wide">门禁与出入指引
                <textarea name="gate_note" rows="2" v-model="entryDraft.gate_note" :disabled="entrySaving"></textarea>
              </label>
              <div class="entry-wide entry-archive-head">
                <span>留空表示未知，填写 0 表示实际为零。</span>
                <button type="button" class="entry-shortlink-copy" :disabled="entrySaving"
                  @click="entryDraft = null; entryMessage = ''">取消</button>
                <button class="entry-shortlink-copy" type="submit" :disabled="entrySaving">
                  {{ entrySaving ? '保存中…' : '保存导视资料' }}
                </button>
              </div>
            </form>
            <dl v-else class="entry-archive-grid">
              <div class="entry-archive-item">
                <dt>入口限高</dt>
                <dd :class="{ 'is-pending': archiveHeightLimitText == null }">
                  {{ archiveHeightLimitText ?? '待踏勘补录' }}
                </dd>
              </div>
              <div class="entry-archive-item">
                <dt>门禁与出入指引</dt>
                <dd :class="{ 'is-pending': archiveAccessGuideText == null }">
                  {{ archiveAccessGuideText ?? '待踏勘补录' }}
                </dd>
              </div>
              <div class="entry-archive-item">
                <dt>停车收费与免费时长</dt>
                <dd :class="{ 'is-pending': archiveParkingText == null }">
                  {{ archiveParkingText ?? '待踏勘补录' }}
                </dd>
              </div>
            </dl>
            <span v-if="entryMessage" role="status">{{ entryMessage }}</span>
            <div class="entry-shortlink-row">
              <span class="entry-shortlink-label">微信导视短链</span>
              <template v-if="entryReady && wechatShortLink">
                <input class="entry-shortlink-value" aria-label="微信导视短链" readonly :value="wechatShortLink" @focus="$event.target.select()">
                <button
                  type="button"
                  class="entry-shortlink-copy"
                  @click="copyWechatShortLink"
                >
                  {{ copyMessage || '复制' }}
                </button>
              </template>
              <span v-else class="entry-shortlink-empty">暂无导视链接</span>
            </div>
          </div>
        </div>
      </dialog>
    </Teleport>
  </aside>
</template>

<style scoped>
.station-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  max-height: calc(100% - 286px);
  width: 336px;
  z-index: 21;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow);
  overflow: hidden;
}

.station-drawer.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.drawer-width-handle {
  position: absolute;
  top: 24px;
  left: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
  transition: background-color 0.14s ease;
}

.drawer-width-handle:hover {
  background: rgba(37, 99, 235, 0.18);
}

.drawer-head {
  padding: 12px 13px 10px 15px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.drawer-identity {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}

.drawer-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.drawer-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.status-badge.is-normal {
  background: #eff6ff;
  color: #2563eb;
  border: 1px solid rgba(37, 99, 235, 0.22);
}

.status-badge.is-caution {
  background: #fffbeb;
  color: #b45309;
  border: 1px solid rgba(217, 119, 6, 0.24);
}

.status-badge.is-exceed {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid rgba(220, 38, 38, 0.24);
}

.status-badge.is-closed {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.drawer-address {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.addr-icon {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  color: #2563eb;
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #94a3b8;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.drawer-close-btn:hover {
  background: #f1f5f9;
  color: #111827;
}

.drawer-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 11px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

/* 防止 overflow: hidden 的折叠卡片（如综合服务分）在 flex 滚动容器中被纵向压扁裁切 */
.drawer-scroll > * {
  flex-shrink: 0;
}

/* 1. 排队 Hero */
.queue-hero {
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.queue-hero.is-smooth {
  background: #eff6ff;
  border-color: #dbeafe;
}

.queue-hero.is-mild,
.queue-hero.is-busy {
  background: #fffbeb;
  border-color: #fde68a;
}

.queue-hero.is-congested {
  background: #fef2f2;
  border-color: #fecaca;
}

.queue-top-row,
.queue-main-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.queue-caption {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.mini-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
  opacity: 0.85;
}

.queue-pill {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
}

.queue-pill.is-smooth {
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}

.queue-pill.is-mild,
.queue-pill.is-busy {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

.queue-pill.is-congested {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

.queue-pill.is-closed,
.queue-pill.is-unknown {
  background: rgba(100, 116, 139, 0.14);
  color: #475569;
}

.queue-duration {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--hero-accent, #2563eb);
  font-variant-numeric: tabular-nums;
}

.queue-load-text {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #4b5565);
  font-variant-numeric: tabular-nums;
}

.load-track {
  position: relative;
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
}

.load-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--hero-accent, #2563eb);
  transition: width 0.2s ease;
}

.load-warn-mark {
  position: absolute;
  left: 90%;
  top: -2px;
  width: 1.5px;
  height: 8px;
  background: rgba(15, 23, 42, 0.34);
}

.queue-subline,
.queue-source {
  margin: 0;
  font-size: 10px;
  color: var(--text-muted, #6b7487);
}
.queue-source {
  opacity: 0.88;
}

.capacity-summary { white-space: nowrap; }
.capacity-details {
  margin: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 5px 10px;
  color: var(--text-muted, #6b7487);
  font-size: 11px;
}
.capacity-details dd {
  margin: 0;
  color: var(--text-primary, #111827);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .capacity-summary .section-chevron { transition: none; }
}

/* 通用分节 */
.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 9px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.drawer-section.is-section-collapsed {
  gap: 0;
}

.section-head-toggle {
  width: 100%;
  padding: 2px 4px;
  margin: -2px -4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease;
}

.section-head-toggle:hover {
  background: rgba(15, 23, 42, 0.045);
}

.section-head-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.section-meta.is-collapsed-tag {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.055);
  color: #64748b;
  font-size: 9.8px;
}

.section-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  transition: transform 0.16s ease;
}

.section-chevron.is-open {
  transform: rotate(180deg);
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
}

.sec-sym {
  width: 13px;
  height: 13px;
  color: #2563eb;
  flex-shrink: 0;
}

.section-meta {
  font-size: 10px;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.section-accent {
  font-size: 10px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

/* 2. 2×2 基础参数 */
.station-metrics {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}

.metric-item {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
}

.metric-sym {
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 6px;
  background: #f1f5f9;
  color: #475569;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.metric-sym svg {
  width: 13px;
  height: 13px;
}

.metric-content {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.metric-content dt {
  font-size: 9.5px;
  color: var(--text-muted, #6b7487);
}

.metric-content dd {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.parking-action-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}

.footer-parking {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.parking-badge {
  width: 15px;
  height: 15px;
  border-radius: 4px;
  background: #e2e8f0;
  color: #334155;
  font-size: 9.5px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.entry-preview-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(37, 99, 235, 0.25);
  background: rgba(37, 99, 235, 0.06);
  color: #2563eb;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.btn-sym {
  width: 11px;
  height: 11px;
  flex-shrink: 0;
}

.entry-preview-btn:hover {
  background: rgba(37, 99, 235, 0.12);
}

/* 4. 泰森服务区 */
.empty-note {
  font-size: 10.5px;
  color: var(--text-muted, #6b7487);
}

.places-fold-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.places-fold-btn {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 5px 2px 2px;
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.14s ease;
}

.places-fold-btn:hover {
  color: #2563eb;
}

:global(:root[data-theme='dark']) .places-fold-btn {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .places-fold-btn:hover {
  color: #93c5fd;
}

/* 去掉嵌套三列杂色小卡与地标重框，改素净发丝线网格直读数据 */
.voronoi-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  border-bottom: 1px solid rgba(15, 23, 42, 0.07);
}

.v-tile {
  padding: 7px 6px;
  border-radius: 0;
  border: none;
  border-right: 1px solid rgba(15, 23, 42, 0.06);
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.v-tile:last-child {
  border-right: none;
}

.v-tile.is-primary {
  background: transparent;
  --v-accent: var(--accent, #2563eb);
  --v-track: rgba(37, 99, 235, 0.14);
}

.v-tile.is-neutral {
  background: transparent;
  --v-accent: #475569;
  --v-track: rgba(71, 85, 105, 0.14);
}

.v-kicker {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 9.5px;
  font-weight: 600;
  color: var(--v-accent);
}

.v-sym {
  width: 10.5px;
  height: 10.5px;
  flex-shrink: 0;
}

.v-val-line {
  display: flex;
  align-items: baseline;
  gap: 2px;
}

.v-val-line strong {
  font-size: 13.5px;
  font-weight: 600;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.v-val-line span {
  font-size: 9.5px;
  color: #64748b;
}

.v-bar {
  height: 3px;
  border-radius: 999px;
  background: var(--v-track);
  overflow: hidden;
}

.v-bar span {
  display: block;
  height: 100%;
  background: var(--v-accent);
  border-radius: 999px;
}

.v-sub {
  font-size: 9.2px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.place-grid {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px 6px;
}

.place-chip {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 4px;
  border-radius: 6px;
  border: none;
  background: transparent;
  font-size: 10.5px;
  font-weight: 500;
  color: #334155;
}

.place-pin-badge {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.place-pin-badge svg {
  width: 9.5px;
  height: 9.5px;
}

.place-name {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.entry-modal-card::backdrop {
  background: rgba(15, 23, 42, 0.48);
}

.entry-modal-card {
  width: min(620px, 92vw);
  max-height: calc(100vh - 48px);
  margin: auto;
  padding: 0;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12px;
  box-shadow: 0 20px 48px rgba(15, 23, 42, 0.22);
  overflow: auto;
  overscroll-behavior: contain;
}

.entry-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-hairline);
}

.entry-modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.entry-modal-subtitle {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.entry-modal-close {
  width: 26px;
  height: 26px;
  border: 1px solid var(--border-hairline);
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--text-secondary);
  font-size: 16px;
  cursor: pointer;
}

.entry-image-stage {
  position: relative;
  padding: 12px 16px 14px;
  background: var(--surface-subtle);
}

.entry-photo-img {
  display: block;
  width: 100%;
  max-height: min(360px, 36vh);
  object-fit: contain;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.1);
}

.entry-photo-badge {
  position: absolute;
  right: 24px;
  bottom: 22px;
  padding: 4px 10px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.76);
  backdrop-filter: blur(6px);
  color: #f8fafc;
  font-size: 11px;
  font-weight: 500;
  pointer-events: none;
}

.entry-photo-badge.is-verified {
  background: rgba(5, 150, 105, 0.88);
}

.entry-survey-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 16px 12px;
  background: var(--surface-subtle);
  border-top: 1px solid var(--border-hairline);
  font-size: 12px;
  color: var(--text-secondary);
}

.entry-archive-panel {
  padding: 11px 16px 13px;
  border-top: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.entry-archive-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.entry-archive-title {
  font-size: 13px;
  font-weight: 600;
}

.entry-wide { grid-column: 1 / -1; }
.entry-wide span { margin-right: auto; }

.entry-archive-grid :is(input, textarea) {
  box-sizing: border-box;
  display: block;
  margin-top: 4px;
  padding: 7px;
  width: 100%;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  background: var(--surface-subtle);
  color: var(--text-primary);
  font: inherit;
  resize: vertical;
}

.entry-archive-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
}

.entry-archive-item {
  min-width: 0;
  padding: 7px 8px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.entry-archive-item dt {
  color: var(--text-secondary);
}

.entry-archive-item dd {
  margin: 0;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  word-break: break-word;
}

.entry-archive-item dd.is-pending {
  color: var(--text-secondary);
  font-weight: 500;
}

.entry-shortlink-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px dashed var(--border-strong);
  background: var(--surface-subtle);
  min-width: 0;
}

.entry-shortlink-label {
  flex-shrink: 0;
  color: var(--text-secondary);
}

.entry-shortlink-value {
  flex: 1;
  min-width: 0;
  font: inherit;
  border: none;
  background: transparent;
  color: var(--text-primary);
  text-overflow: ellipsis;
}

.entry-shortlink-copy {
  flex-shrink: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--surface-card);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.entry-shortlink-empty { color: var(--text-secondary); }
.entry-modal-card button:hover:not(:disabled) { border-color: currentColor; }
.entry-modal-card button:disabled { opacity: 0.6; cursor: wait; }

.outage-backup-section {
  gap: 6px;
}

.outage-backup-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.outage-backup-item {
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(15, 23, 42, 0.02);
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.outage-backup-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.outage-backup-name {
  min-width: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.outage-backup-total {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.outage-backup-meta {
  font-size: 9.8px;
  line-height: 1.45;
  color: var(--text-muted, #6b7487);
  font-variant-numeric: tabular-nums;
}

.live-fault-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  background: #fef2f2;
  border: 1px solid rgba(220, 38, 38, 0.25);
  font-size: 11px;
  color: #991b1b;
}

.live-fault-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.live-fault-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #ef4444;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.22);
  flex-shrink: 0;
}

.live-fault-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.live-fault-review-btn {
  flex-shrink: 0;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(5, 150, 105, 0.35);
  background: #ecfdf5;
  color: #047857;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.drawer-action-btns {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.entry-preview-btn.has-real-photo {
  border-color: rgba(16, 185, 129, 0.35);
  color: #047857;
}

.survey-verified-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #10b981;
}

.ops-station-fold {
  margin-bottom: 10px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(15, 23, 42, 0.025);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ops-station-fold.is-open {
  border-color: rgba(220, 38, 38, 0.24);
  background: rgba(239, 68, 68, 0.04);
}

.ops-st-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.ops-st-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
}

.ops-st-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #dc2626;
  flex: none;
}

.ops-st-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ops-st-pill {
  font-size: 10.5px;
  font-weight: 700;
  color: #b91c1c;
}

.ops-st-chevron {
  width: 12px;
  height: 12px;
  color: var(--text-muted, #64748b);
  transition: transform 160ms ease;
}

.ops-st-chevron.is-open {
  transform: rotate(180deg);
}

.ops-st-body {
  padding: 6px 10px 8px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ops-st-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-secondary, #475569);
}

:global(:root[data-theme='dark']) .ops-station-fold {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .ops-station-fold.is-open {
  border-color: rgba(248, 113, 113, 0.30);
  background: rgba(239, 68, 68, 0.08);
}

:global(:root[data-theme='dark']) .ops-st-pill {
  color: #fca5a5;
}

:global(:root[data-theme='dark']) .outage-backup-item {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .outage-backup-total {
  color: #93c5fd;
}

/* 3 / 6 / 9 分钟阶段排队符号条与周边站点清单 */
.stage-queue-strip {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stage-strip-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.stage-chip {
  display: flex;
  align-items: center;
  padding: 6px 8px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(248, 250, 252, 0.85);
  color: var(--text-primary, #0f172a);
  cursor: pointer;
  text-align: left;
  transition: border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease;
}

.stage-chip:hover {
  border-color: rgba(37, 99, 235, 0.45);
}

.stage-chip.is-active {
  border-color: #2563eb;
  background: rgba(239, 246, 255, 0.96);
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.25);
}

.stage-chip-top {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.stage-count {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-muted, #64748b);
}

.stage-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: #94a3b8;
}
.stage-dot.is-smooth { background: #10b981; }
.stage-dot.is-mild,
.stage-dot.is-busy { background: #f59e0b; }
.stage-dot.is-congested { background: #ef4444; }
.stage-dot.is-closed,
.stage-dot.is-unknown { background: #94a3b8; }

.stage-legend-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}

.stage-legend-syms {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.stage-legend-syms > span {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.stage-legend-src {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
}

.queue-top-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.stage-list-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.28);
  background: rgba(255, 255, 255, 0.85);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}

.stage-list-btn svg {
  width: 11px;
  height: 11px;
}

.stage-list-btn:hover,
.stage-list-btn.is-open {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.queue-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.queue-subline.is-single-line {
  min-width: 0;
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stage-jump-btn {
  border: 1px solid rgba(37, 99, 235, 0.35);
  background: rgba(255, 255, 255, 0.9);
  color: #1d4ed8;
  border-radius: 6px;
  padding: 2px 7px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.stage-jump-btn:hover { background: #dbeafe; }

.stage-stations-panel {
  margin-top: 6px;
  padding-top: 7px;
  border-top: 1px dashed rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.stage-stations-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-primary, #0f172a);
}

.stage-stations-close {
  border: 0;
  background: transparent;
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  padding: 0 2px;
}

.stage-stations-empty {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted, #64748b);
}

.stage-stations-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 186px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.stage-station-item {
  width: 100%;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.78);
  padding: 5px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.stage-station-item:hover {
  border-color: rgba(37, 99, 235, 0.4);
  background: rgba(255, 255, 255, 0.98);
}

.stage-station-item.is-ineligible {
  opacity: 0.68;
}

.stage-st-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stage-st-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.stage-st-name > span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.stage-self-tag {
  font-style: normal;
  font-size: 10px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.14);
  color: #1d4ed8;
  flex-shrink: 0;
}

.stage-st-meta {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.stage-st-wait {
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: #475569;
}
.stage-st-wait.is-smooth { color: #047857; }
.stage-st-wait.is-mild,
.stage-st-wait.is-busy { color: #b45309; }
.stage-st-wait.is-congested { color: #dc2626; }

:global(:root[data-theme='dark']) .stage-chip {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(30, 41, 59, 0.68);
  color: #e2e8f0;
}
:global(:root[data-theme='dark']) .stage-chip.is-active {
  border-color: #60a5fa;
  background: rgba(37, 99, 235, 0.24);
}
:global(:root[data-theme='dark']) .stage-st-wait.is-smooth { color: #34d399; }
:global(:root[data-theme='dark']) .stage-st-wait.is-mild,
:global(:root[data-theme='dark']) .stage-st-wait.is-busy { color: #fbbf24; }
:global(:root[data-theme='dark']) .stage-st-wait.is-congested { color: #f87171; }
:global(:root[data-theme='dark']) .stage-list-btn,
:global(:root[data-theme='dark']) .stage-jump-btn {
  background: rgba(30, 41, 59, 0.85);
  border-color: rgba(96, 165, 250, 0.36);
  color: #93c5fd;
}
:global(:root[data-theme='dark']) .stage-list-btn.is-open {
  background: #2563eb;
  border-color: #60a5fa;
  color: #ffffff;
}
:global(:root[data-theme='dark']) .stage-stations-panel {
  border-top-color: rgba(255, 255, 255, 0.12);
}
:global(:root[data-theme='dark']) .stage-station-item {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(15, 23, 42, 0.65);
}
:global(:root[data-theme='dark']) .stage-station-item:hover {
  border-color: rgba(96, 165, 250, 0.45);
  background: rgba(30, 41, 59, 0.9);
}

.siting-relief-bar {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid rgba(217, 119, 6, 0.28);
  background: rgba(254, 243, 199, 0.45);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #92400e;
}

.gun-groups-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gun-ring-group {
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #ffffff;
}

.gun-ring-group-head {
  padding: 7px 10px;
  border-bottom: 1px solid #f3f4f6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
}

.gun-ring-group-title {
  font-weight: 600;
  color: #111827;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.gun-ring-group-kw {
  font-size: 9.5px;
  font-weight: 500;
  color: #6b7280;
}

.gun-ring-group-meta {
  font-size: 10px;
  color: #6b7280;
  font-variant-numeric: tabular-nums;
}

.gun-ring-grid {
  padding: 8px 9px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
}

.gun-ring-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 5px;
  border-radius: 8px;
  background: transparent;
  border: none;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.gun-ring-cell:hover,
.gun-ring-cell:focus-visible {
  background: #f9fafb;
  outline: none;
}

.gun-ring-cell.is-live-locked {
  background: #fef2f2;
  border: 1px solid rgba(220, 38, 38, 0.34);
}

.seg-ring-wrap {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.seg-ring-svg {
  width: 32px;
  height: 32px;
  display: block;
}

.seg-ring-num {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  color: #111827;
  font-variant-numeric: tabular-nums;
}

.gun-ring-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.gun-ring-code {
  font-size: 11px;
  font-weight: 600;
  color: #111827;
  line-height: 1.25;
}

.gun-ring-state {
  font-size: 10px;
  color: #6b7280;
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.gun-ring-state.is-full { color: #dc2626; font-weight: 600; }
.gun-ring-state.is-idle { color: #15803d; }
.gun-ring-state.is-busy { color: #b45309; }
.gun-ring-state.is-locked { color: #991b1b; font-weight: 700; }

.gun-ring-expand-btn {
  width: 100%;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px dashed rgba(15, 23, 42, 0.16);
  background: rgba(248, 250, 252, 0.72);
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.gun-ring-expand-btn:hover {
  border-color: rgba(37, 99, 235, 0.45);
  color: #2563eb;
}

.gun-ring-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  color: #6b7280;
  padding: 0 2px;
}

.gun-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.gun-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.gun-dot.is-full { background: #dc2626; }
.gun-dot.is-charging { background: #2563eb; }
.gun-dot.is-busy { background: #d97706; }
.gun-dot.is-idle { background: #16a34a; }
.gun-dot.is-locked { background: #991b1b; }

:global(:root[data-theme='dark']) .gun-status-section {
  --gun-ring-track: rgba(255, 255, 255, 0.14);
}
.gun-phys-note {
  margin-left: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
  background: rgba(15, 23, 42, 0.05);
  white-space: nowrap;
}
:global(:root[data-theme='dark']) .gun-phys-note {
  color: #94a3b8;
  background: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .gun-ring-group {
  background: rgba(32, 32, 38, 0.88);
  border-color: rgba(255, 255, 255, 0.09);
}

:global(:root[data-theme='dark']) .gun-ring-group-head {
  border-bottom-color: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme='dark']) .gun-ring-group-title,
:global(:root[data-theme='dark']) .seg-ring-num,
:global(:root[data-theme='dark']) .gun-ring-code {
  color: #f4f4f5;
}

:global(:root[data-theme='dark']) .gun-ring-group-kw,
:global(:root[data-theme='dark']) .gun-ring-group-meta,
:global(:root[data-theme='dark']) .gun-ring-state,
:global(:root[data-theme='dark']) .gun-ring-legend {
  color: #a1a1aa;
}

:global(:root[data-theme='dark']) .gun-ring-cell:hover,
:global(:root[data-theme='dark']) .gun-ring-cell:focus-visible {
  background: rgba(255, 255, 255, 0.06);
}

:global(:root[data-theme='dark']) .gun-ring-state.is-full { color: #f87171; }
:global(:root[data-theme='dark']) .gun-ring-state.is-idle { color: #4ade80; }
:global(:root[data-theme='dark']) .gun-ring-state.is-busy { color: #fbbf24; }
:global(:root[data-theme='dark']) .gun-ring-cell.is-live-locked {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(248, 113, 113, 0.45);
}
:global(:root[data-theme='dark']) .gun-ring-state.is-locked { color: #fca5a5; }

:global(:root[data-theme='dark']) .gun-ring-expand-btn {
  border-color: rgba(255, 255, 255, 0.14);
  background: rgba(30, 41, 59, 0.6);
  color: #cbd5e1;
}

:global(.gun-ring-tooltip) {
  position: fixed;
  transform: translate(-50%, -100%);
  z-index: 1400;
  padding: 6px 9px;
  border-radius: 7px;
  background: #111827;
  color: #f9fafb;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.35;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.22);
}

:global(.gun-ring-tooltip)::after {
  content: '';
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-top-color: #111827;
}

.siting-relief-btn {
  border: none;
  background: #d97706;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}

.siting-relief-btn:hover {
  background: #b45309;
}

:global(:root[data-theme='dark']) .siting-relief-bar {
  background: rgba(180, 83, 9, 0.2);
  border-color: rgba(245, 158, 11, 0.35);
  color: #fcd34d;
}

.queue-main-primary {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.queue-main-prefix {
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
}

.has-hover-tip {
  cursor: help;
  border-bottom: 1px dashed currentColor;
  text-underline-offset: 2px;
}

:global(:root[data-theme='dark']) .queue-main-prefix {
  color: #94a3b8;
}

/* ==================== 单站服务能力综合打分胶囊（默认单行收起） ==================== */
.station-score-fold {
  flex: 0 0 auto;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(248, 250, 252, 0.78);
  overflow: hidden;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.station-score-fold.is-open {
  border-color: rgba(37, 99, 235, 0.24);
  background: rgba(255, 255, 255, 0.88);
}

.score-capsule-trigger {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border: 0;
  background: transparent;
  color: var(--text-primary, #0f172a);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.score-capsule-trigger:hover {
  background: rgba(37, 99, 235, 0.04);
}

.score-capsule-main {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
}

.score-capsule-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
}

.score-capsule-dot.is-good { background: #16a34a; }
.score-capsule-dot.is-normal { background: #2563eb; }
.score-capsule-dot.is-warn { background: #d97706; }
.score-capsule-dot.is-danger { background: #dc2626; }
.score-capsule-dot.is-muted { background: #94a3b8; }

.score-capsule-primary {
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.score-capsule-primary strong {
  font-weight: 700;
  color: var(--text-primary, #0f172a);
}

.score-capsule-sep {
  color: rgba(15, 23, 42, 0.24);
  flex: none;
}

.score-capsule-bottleneck {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-muted, #64748b);
}

.score-detail-body {
  padding: 8px 10px 10px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.score-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.score-channel-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.05);
}

.score-ch-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted, #64748b);
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  cursor: pointer;
}

.score-ch-btn.is-active {
  background: #ffffff;
  color: var(--accent, #2563eb);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.score-ch-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.score-rank-meta {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.score-metric-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.score-metric-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.score-metric-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}

.score-metric-name {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--text-primary, #1e293b);
  font-weight: 500;
}

.score-dir-arrow {
  font-size: 10px;
  color: #64748b;
}

.score-bottleneck-tag {
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
}

.score-metric-nums {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}

.score-raw-val {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #0f172a);
}

.score-weight-tag {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  min-width: 48px;
  text-align: right;
}

.score-bar-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.score-bar-fill {
  height: 100%;
  border-radius: 999px;
  background: #2563eb;
  transition: width 0.2s ease;
}

.score-bar-fill.is-bottleneck {
  background: #dc2626;
}

.score-bar-fill.is-constant {
  background: #94a3b8;
}

.score-empty-note {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted, #64748b);
  line-height: 1.45;
}

.score-footnotes {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 4px;
  border-top: 1px dashed rgba(15, 23, 42, 0.08);
  font-size: 10px;
  color: var(--text-muted, #64748b);
  line-height: 1.4;
}

.score-sim-note {
  color: #b45309;
}

:global(:root[data-theme='dark']) .station-score-fold {
  border-color: rgba(255, 255, 255, 0.09);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .station-score-fold.is-open {
  border-color: rgba(96, 165, 250, 0.3);
  background: rgba(30, 41, 59, 0.56);
}

:global(:root[data-theme='dark']) .score-capsule-trigger,
:global(:root[data-theme='dark']) .score-capsule-primary strong,
:global(:root[data-theme='dark']) .score-metric-name,
:global(:root[data-theme='dark']) .score-raw-val {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .score-capsule-sep {
  color: rgba(255, 255, 255, 0.22);
}

:global(:root[data-theme='dark']) .score-capsule-bottleneck,
:global(:root[data-theme='dark']) .score-rank-meta,
:global(:root[data-theme='dark']) .score-weight-tag,
:global(:root[data-theme='dark']) .score-footnotes {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .score-detail-body {
  border-top-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .score-channel-group {
  background: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme='dark']) .score-ch-btn.is-active {
  background: rgba(59, 130, 246, 0.24);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .score-bar-track {
  background: rgba(255, 255, 255, 0.1);
}

:global(:root[data-theme='dark']) .score-bottleneck-tag {
  background: rgba(239, 68, 68, 0.22);
  color: #fca5a5;
}

:global(:root[data-theme='dark']) .score-sim-note {
  color: #fbbf24;
}

</style>
