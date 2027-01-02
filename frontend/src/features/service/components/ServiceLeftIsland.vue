<script setup>
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import { usePanelWidthResize } from '../../../shared/composables/usePanelWidthResize.js'
import {
  buildMonitoringAlerts,
  buildStationOverviewSummary,
  classifyStationMonitoringBucket,
} from '../models/serviceMonitoringSummary.js'
import {
  buildServiceLiveStatusSnapshot,
  formatStationShortTitle,
  parseOpeningHoursMask,
} from '../models/serviceLiveStatus.js'
import {
  buildDistrictRoadCapabilitySummary,
  ROAD_CONGESTION_STATUS,
} from '../models/serviceRoadNetwork.js'
import { SERVICE_STATION_STATUS } from '../models/serviceMap.js'
import { applyServiceRestrictions } from '../models/serviceCapacity.js'
import { stationLoadAtHour } from '../models/serviceStationLoad.js'
import { SCORE_CHANNELS, scoreStations } from '../models/stationScoreModel.js'
import { DEFAULT_TRAVEL_TIME_MIN } from '../models/serviceNav.js'

// Atlas × Felt 风格「服务监控」左侧悬浮岛（316px，全通透雾化玻璃画布）：
// 1. 顶部三分段按「全区总览 / 站点清单 / 图层视图」排序，默认首屏展示「全区总览」；
// 2. 「全区总览」与「图层视图」采用随内容自适应高度（不强行拉满底部），释放更多地图呼吸感；
//    「站点清单」自动展开为定高可滚动清单，保留完整检索、筛选与单站联动能力；
// 3. 视觉呼应需求分析的简洁大气编辑流，但采用运维专属的 210° 半圆分段仪表弧、发丝线态势摘要条与左侧色条告警列表，避免套娃框与样式照搬。

const props = defineProps({
  evTotalVehicles: Number,
  stationLoads: Object,
  stations: {
    type: Array,
    default: () => [],
  },
  selectedStationId: {
    type: String,
    default: '',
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
  loading: {
    type: Boolean,
    default: false,
  },
  error: {
    type: String,
    default: '',
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
  serviceMapMode: {
    type: String,
    default: 'partition',
  },
  roadLayerVisible: {
    type: Boolean,
    default: false,
  },
  serviceGridMetric: {
    type: String,
    default: 'sat',
  },
  voronoiBasis: {
    type: String,
    default: 'travel_time',
  },
  capabilityVoronoiAvailable: {
    type: Boolean,
    default: false,
  },
  voronoiMeta: {
    type: Object,
    default: null,
  },
  visibleStatusKeys: {
    type: Array,
    default: () => ['available', 'unavailable', 'review'],
  },
  basemapStyle: {
    type: String,
    default: 'whitesmoke',
  },
  is3dMode: {
    type: Boolean,
    default: false,
  },
  regionName: {
    type: String,
    default: '魏都区',
  },
  liveMode: {
    type: Boolean,
    default: false,
  },
  liveMinute: {
    type: Number,
    default: null,
  },
  liveTrafficFactor: {
    type: Number,
    default: 1,
  },
  operationalImpact: {
    type: Object,
    default: null,
  },
  autoCollapsed3d: {
    type: Boolean,
    default: false,
  },
  focusedStation3d: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'select-station',
  'focus-road',
  'retry',
  'change-map-mode',
  'toggle-road-layer',
  'change-grid-metric',
  'change-voronoi-basis',
  'toggle-status-visibility',
  'filter-gauge-bucket',
  'select-basemap',
  'toggle-3d',
  'open-inbox',
  'expand-3d-left',
  'jump-to-siting',
])

// 默认停留在「全区总览」，与「站点清单」互换位置
const panelTabs = [
  { value: 'overview', label: '全区总览' },
  { value: 'sites', label: '站点清单' },
  { value: 'layers', label: '图层视图' },
]
const activeTab = ref('overview')
const collapsed = ref(false)
const isCollapsed = computed(() => collapsed.value || Boolean(props.autoCollapsed3d))

function handleExpandIsland() {
  collapsed.value = false
  if (props.autoCollapsed3d) emit('expand-3d-left')
}
const searchQuery = ref('')
const siteFilter = ref('all') // 'all' | 'high_load' | 'closed' | 'congested'
const hoveredGaugeKey = ref(null)
const lockedGaugeKey = ref(null)
const activeGaugeKey = computed(() => hoveredGaugeKey.value || lockedGaugeKey.value || null)
const hoveredRoadKey = ref(null)
// 监控告警默认折叠（顶部态势条已展示告警数量，点击可展开明细）；开启道路图层时自动展开「当前路网态势」
const alertsCollapsed = ref(true)
const roadCollapsed = ref(!props.roadLayerVisible)
// 运营封锁覆盖联动详情、单站评分榜单与离线能力泰森学术对照：默认收起，按需点击展开
const opsPanelOpen = ref(false)
const scoreRankOpen = ref(false)
const scoreRankTab = ref('top')
const scoreRankChannel = ref('all')
const advancedBasisOpen = ref(false)
const reliability = inject('stationReliability', null)

watch(
  () => props.roadLayerVisible,
  (visible) => {
    if (visible) alertsCollapsed.value = true
    roadCollapsed.value = !visible
  },
)

// 站点供给 4 分类调色板：严格以地图站点标点（SERVICE_STATION_STATUS / useServiceMapLayers.js）为准
const SUPPLY_GAUGE_PALETTE = {
  in_service: 'var(--map-station-available, #2563eb)',
  closed: SERVICE_STATION_STATUS.unavailable.color,
  private: SERVICE_STATION_STATUS.unavailable.color,
  review: SERVICE_STATION_STATUS.review.color,
}

// 左侧悬浮岛右边缘调宽（与需求分析统一范围 296–440px，双击复位）
const {
  isResizing,
  panelStyle: islandStyle,
  startWidthResize,
  resetWidth,
} = usePanelWidthResize({
  defaultWidth: 316,
  minWidth: 296,
  maxWidth: 440,
  edge: 'right',
  disabled: collapsed,
})

// ==================== 全区汇总模型（融合 CL-OPS-STD v2.0 实时封锁联动，同步修改自身供给/告警/清单指标） ====================
const effectiveStationsForService = computed(() => applyServiceRestrictions(props.stations, props.operationalImpact))

const districtSnapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: null,
  stations: effectiveStationsForService.value,
  evTotalVehicles: props.evTotalVehicles,
  stationLoads: props.stationLoads,
  liveMode: props.liveMode,
  liveMinute: props.liveMinute,
  liveTrafficFactor: props.liveTrafficFactor,
}))

// 单站综合服务能力 Top 10 / 末 10 简要榜单（只读评价层；使用原始站表 + operationalImpact 避免封枪与可靠度重复扣减）
const serviceScoreBoard = computed(() => scoreStations(props.stations, {
  channel: scoreRankChannel.value,
  stationLoads: props.stationLoads,
  operationalImpact: props.operationalImpact,
  reliabilityScores: reliability?.scores?.value || null,
  reliabilityById: reliability?.longReliabilityFactors?.value?.factorsById || null,
  activeHour: props.activeHour,
  dayType: props.dayType,
  timePeriod: props.timePeriod,
  topN: 10,
}))

const displayedScoreRankList = computed(() => (
  scoreRankTab.value === 'bottom'
    ? serviceScoreBoard.value.bottomStations
    : serviceScoreBoard.value.topStations
))

const overview = computed(() => buildStationOverviewSummary(effectiveStationsForService.value, props.activeHour))

const alertSummary = computed(() => buildMonitoringAlerts({
  stations: effectiveStationsForService.value,
  evTotalVehicles: props.evTotalVehicles,
  stationLoads: props.stationLoads,
  dayType: props.dayType,
  activeHour: props.activeHour,
  travelTimeMinutes: DEFAULT_TRAVEL_TIME_MIN,
  stationRoadAnnotations: props.stationRoadAnnotations,
}))

// 将告警原始文案拆分为「对象主名 / 状态副标 / 右侧核心读数」，避免硬拼接前缀导致标题截断
function formatEditorialAlert(item) {
  const rawTitle = String(item?.title || '')
  const rawStatus = String(item?.statusText || '')
  const [prefix, ...restTitle] = rawTitle.split(' · ')
  const targetName = restTitle.join(' · ').trim()

  if (item.kind === 'load') {
    const pctMatch = rawStatus.match(/(\d+(?:\.\d+)?%)/)
    const metricValue = pctMatch ? pctMatch[1] : (rawStatus || '—')
    const statusHint = rawStatus.replace(/(\d+(?:\.\d+)?%)/, '').trim()
    const subTag = statusHint === '最高' ? '全区最高' : statusHint
    return {
      ...item,
      subject: targetName || prefix || '全区负荷监测',
      subtitle: [prefix, subTag].filter(Boolean).join(' · '),
      metricValue,
    }
  }

  if (item.kind === 'closed') {
    const countMatch = rawStatus.match(/共\s*(\d+)\s*站/)
    const metricValue = countMatch ? `${countMatch[1]} 站` : '0 站'
    const cleanHint = rawStatus
      .replace(/·?\s*共\s*\d+\s*站/, '')
      .replace(/^·\s*|\s*·$/g, '')
      .trim()
    return {
      ...item,
      subject: targetName && targetName !== '暂无异常' ? targetName : '区内无闭站',
      subtitle: targetName === '暂无异常'
        ? '闭站监测 · 运行正常'
        : [prefix, cleanHint].filter(Boolean).join(' · '),
      metricValue,
    }
  }

  const ttiMatch = rawStatus.match(/(TTI\s*\d+(?:\.\d+)?)/i)
  if (ttiMatch) {
    const blindHint = rawStatus
      .replace(ttiMatch[0], '')
      .replace(/^[\s·]+|[\s·]+$/g, '')
      .replace(/盲区(\d+)格/, '盲区 $1 格')
    return {
      ...item,
      subject: targetName || prefix || '路网瓶颈',
      subtitle: [prefix, blindHint].filter(Boolean).join(' · '),
      metricValue: ttiMatch[1].toUpperCase(),
    }
  }

  const blindMatch = rawStatus.match(/盲区\s*(\d+)\s*格/)
  if (blindMatch) {
    const speedHint = rawStatus
      .replace(/·?\s*盲区\s*\d+\s*格/, '')
      .replace(/^[\s·]+|[\s·]+$/g, '')
    return {
      ...item,
      subject: targetName || prefix || '边缘盲区',
      subtitle: [prefix, speedHint].filter(Boolean).join(' · '),
      metricValue: `${blindMatch[1]} 格`,
    }
  }

  return {
    ...item,
    subject: targetName || prefix || '路网盲区',
    subtitle: '10 分钟路网可达性',
    metricValue: rawStatus || '待接入',
  }
}

// 当存在真实待关注告警时，仅列告警项，避免“2 项待关注”下混入“负荷平稳”导致计数与条数矛盾
const editorialAlerts = computed(() => {
  const all = (alertSummary.value.items || []).map(formatEditorialAlert)
  if ((alertSummary.value.activeAlertCount || 0) > 0) {
    const activeOnly = all.filter(item => item.tone !== 'calm' && item.tone !== 'accent' && item.tone !== 'ok')
    if (activeOnly.length > 0) return activeOnly
  }
  return all
})

const roadSummary = computed(() => buildDistrictRoadCapabilitySummary(
  props.stationRoadAnnotations,
  props.dayType,
  props.timePeriod,
))

const districtLoadTone = computed(() => {
  const pct = districtSnapshot.value.currentLoadPct
  if (pct == null) return 'muted'
  if (pct >= 85) return 'danger'
  if (pct >= 75) return 'warn'
  return 'accent'
})

// 路网拥堵等级分布条
const roadCongestionBars = computed(() => {
  const counts = roadSummary.value.statusCounts || {}
  const total = (counts.smooth || 0) + (counts.slow || 0) + (counts.congested || 0) + (counts.severe || 0)
  if (!total) return []
  return ['smooth', 'slow', 'congested', 'severe']
    .map(key => {
      const meta = ROAD_CONGESTION_STATUS[key]
      const count = counts[key] || 0
      return {
        key,
        label: meta.label,
        color: meta.color,
        count,
        pct: Number(((count / total) * 100).toFixed(1)),
      }
    })
    .filter(item => item.count > 0)
})

// ==================== 210° 敞口半圆分段仪表弧（服务供给专属视觉） ====================
// viewBox 0 0 232 128：圆心 (116, 108)，主半径 84，起止角度 -195° → +15°（共 210°）
const GAUGE_CX = 116
const GAUGE_CY = 108
const GAUGE_R = 84
const GAUGE_START_DEG = -195
const GAUGE_SWEEP_DEG = 210

function polarToCartesian(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  }
}

function buildArcPath(cx, cy, r, startDeg, endDeg) {
  const start = polarToCartesian(cx, cy, r, startDeg)
  const end = polarToCartesian(cx, cy, r, endDeg)
  const sweep = endDeg - startDeg
  const largeArc = sweep > 180 ? 1 : 0
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}

const gaugeTrackPath = buildArcPath(
  GAUGE_CX,
  GAUGE_CY,
  GAUGE_R,
  GAUGE_START_DEG,
  GAUGE_START_DEG + GAUGE_SWEEP_DEG,
)

const gaugeOuterTickPath = buildArcPath(
  GAUGE_CX,
  GAUGE_CY,
  GAUGE_R + 13,
  GAUGE_START_DEG,
  GAUGE_START_DEG + GAUGE_SWEEP_DEG,
)

const gaugeSegments = computed(() => (
  overview.value.segments.map(seg => ({
    ...seg,
    color: SUPPLY_GAUGE_PALETTE[seg.key] || seg.color,
  }))
))

const gaugeArcs = computed(() => {
  const total = overview.value.total
  if (!total) return []
  const active = gaugeSegments.value.filter(seg => seg.count > 0)
  if (!active.length) return []

  // stroke-width=11 在 r=84 上双圆帽约占 7.5°，预留 10° 中心间隙可得约 3.5px 净呼吸缝且零粘连
  const gapDeg = active.length > 1 ? 10 : 0
  const usableSweep = Math.max(20, GAUGE_SWEEP_DEG - gapDeg * (active.length - 1))
  let cursor = GAUGE_START_DEG

  return active.map(seg => {
    const segSweep = Math.max(1.5, (seg.count / total) * usableSweep)
    const startDeg = cursor
    const endDeg = startDeg + segSweep
    cursor = endDeg + gapDeg
    return {
      ...seg,
      path: buildArcPath(GAUGE_CX, GAUGE_CY, GAUGE_R, startDeg, endDeg),
    }
  })
})

const hoveredGaugeSegment = computed(() => (
  activeGaugeKey.value
    ? gaugeSegments.value.find(seg => seg.key === activeGaugeKey.value) || null
    : null
))

// 与半圆环四分类完全同源的站点 ID 桶，供悬停/点击实时过滤地图点位
const stationIdsByGaugeBucket = computed(() => {
  const buckets = {
    in_service: new Set(),
    closed: new Set(),
    private: new Set(),
    review: new Set(),
  }
  const hour = Math.max(0, Math.min(23, Math.floor(Number(props.activeHour) || 0)))
  for (const st of Array.isArray(props.stations) ? props.stations : []) {
    if (!st || st.id == null) continue
    const { bucket } = classifyStationMonitoringBucket(st, hour)
    if (buckets[bucket]) buckets[bucket].add(String(st.id))
  }
  return buckets
})

function toggleGaugeLock(key) {
  lockedGaugeKey.value = lockedGaugeKey.value === key ? null : key
}

watch(
  [activeGaugeKey, stationIdsByGaugeBucket],
  ([key, buckets]) => {
    if (!key || !buckets[key]) {
      emit('filter-gauge-bucket', null)
      return
    }
    emit('filter-gauge-bucket', { key, stationIds: buckets[key] })
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  emit('filter-gauge-bucket', null)
})

// ==================== 站点清单数据预计算 ====================
const enrichedStations = computed(() => {
  const baseLoad = districtSnapshot.value.currentLoadPct
  const hour = Math.max(0, Math.min(23, Math.floor(Number(props.activeHour) || 0)))
  const list = Array.isArray(props.stations) ? props.stations : []
  const opsById = props.operationalImpact?.stationImpactsById || {}

  return list.map(st => {
    const ops = opsById[String(st.id)] || opsById[st.id] || null
    const mask = parseOpeningHoursMask({
      openingHours: st.openingHours,
      dailyOpenHours: st.dailyOpenHours,
      publicAccess: st.publicAccess,
    })
    const isFullSealed = Boolean(ops?.fullStationSealed)
    const isUnavailable = st.statusKey === 'unavailable' || isFullSealed
    const isOpen = !isUnavailable && mask.hours[hour] !== false
    const { loadPct, sourceLabel } = stationLoadAtHour(props.stationLoads, st.id, hour, baseLoad)
    const isHighLoad = loadPct != null && loadPct >= 75
    const isCongestedRoad = st.roadAnnotation?.nearbyStatusKey === 'congested'
      || st.roadAnnotation?.nearbyStatusKey === 'severe'

    let loadTone = 'normal'
    if (!isOpen) loadTone = 'closed'
    else if (loadPct != null && loadPct >= 85) loadTone = 'danger'
    else if (loadPct != null && loadPct >= 75) loadTone = 'warn'

    let tagLabel = '平稳'
    let tagTone = 'normal'
    if (isFullSealed) {
      tagLabel = '全站封锁'
      tagTone = 'danger'
    } else if (ops?.serviceLevel === 'outage') {
      tagLabel = `重度封锁 ${ops.sealedGuns}/${ops.totalGuns}`
      tagTone = 'danger'
    } else if (ops?.serviceAffected) {
      tagLabel = `能力 ${ops.capacityLabel}`
      tagTone = 'warn'
    } else if (isUnavailable) {
      tagLabel = st.accessPolicy || '暂停'
      tagTone = 'closed'
    } else if (!isOpen) {
      tagLabel = '当前闭站'
      tagTone = 'closed'
    } else if (loadPct != null && loadPct >= 85) {
      tagLabel = '高负荷'
      tagTone = 'danger'
    } else if (isHighLoad) {
      tagLabel = '负荷偏高'
      tagTone = 'warn'
    } else if (st.statusKey === 'review') {
      tagLabel = st.insideBoundary === false ? '区外缓冲' : '待核'
      tagTone = 'muted'
    } else if (loadPct == null) {
      tagLabel = '待核'
      tagTone = 'muted'
    }

    const hasKnownGuns = st.dcGuns != null || st.acGuns != null || st.gunCount != null
    const totalGuns = st.dcGuns != null || st.acGuns != null
      ? (st.dcGuns ?? 0) + (st.acGuns ?? 0)
      : (st.gunCount ?? 0)
    const priority = (st.id === props.selectedStationId ? 1000 : 0)
      + (isFullSealed ? 160 : (ops?.serviceAffected ? 90 : 0))
      + (st.insideBoundary ? 50 : 0)
      + (isOpen && loadPct != null && loadPct >= 85 ? 40 : 0)
      + (isOpen ? 15 : 0)
      + ((st.installedPowerKw || 0) / 1000)

    return {
      station: st,
      id: st.id,
      shortName: formatStationShortTitle(st.name),
      fullName: st.name,
      address: st.address || '道路信息待补充',
      isOpen,
      isHighLoad,
      isCongestedRoad,
      loadPct,
      sourceLabel,
      loadWidthPct: loadPct != null ? Math.max(0, Math.min(100, loadPct)) : 0,
      loadTone,
      tagLabel,
      tagTone,
      totalGuns,
      powerText: st.installedPowerKw != null ? `${Math.round(st.installedPowerKw)} kW` : '功率待补',
      gunText: hasKnownGuns ? `${totalGuns} 枪` : '枪数待补',
      priority,
    }
  })
})

const filterCounts = computed(() => {
  let highLoad = 0
  let closed = 0
  let congested = 0
  for (const item of enrichedStations.value) {
    if (item.isHighLoad) highLoad += 1
    if (!item.isOpen) closed += 1
    if (item.isCongestedRoad) congested += 1
  }
  return {
    all: enrichedStations.value.length,
    highLoad,
    closed,
    congested,
  }
})

const filteredStations = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const matched = enrichedStations.value.filter(item => {
    if (siteFilter.value === 'high_load' && !item.isHighLoad) return false
    if (siteFilter.value === 'closed' && item.isOpen) return false
    if (siteFilter.value === 'congested' && !item.isCongestedRoad) return false
    if (!q) return true
    return item.fullName.toLowerCase().includes(q) || item.address.toLowerCase().includes(q)
  })
  matched.sort((a, b) => b.priority - a.priority || a.fullName.localeCompare(b.fullName, 'zh-CN'))
  return matched
})

const displayedStations = computed(() => filteredStations.value.slice(0, 48))

const statusToggleItems = computed(() => ([
  {
    key: 'available',
    label: '公开可用',
    color: 'var(--map-station-available, #2563eb)',
    count: props.stations.filter(s => s.statusKey === 'available').length,
  },
  {
    key: 'unavailable',
    label: '停运 / 非公开',
    color: SERVICE_STATION_STATUS.unavailable.color,
    count: props.stations.filter(s => s.statusKey === 'unavailable').length,
  },
  {
    key: 'review',
    label: '区外 / 待核',
    color: SERVICE_STATION_STATUS.review.color,
    count: props.stations.filter(s => s.statusKey === 'review').length,
  },
]))

function handleAlertClick(item) {
  if (!item) return
  if (item.actionType === 'focus_station' && item.station) {
    emit('select-station', item.station)
    return
  }
  if (item.actionType === 'focus_road' && item.roadSummary) {
    emit('focus-road', item.roadSummary)
    return
  }
  if (item.actionType === 'open_travel_mode') {
    emit('toggle-road-layer', true)
  }
}

function handleJumpAlertToSiting(item) {
  const st = item?.station
  if (!st) return
  const row = props.stationLoads?.byId?.get(String(st.id ?? ''))
  const dcHigh = typeof row?.dcLoadPct === 'number' && row.dcLoadPct >= 85
  const acHigh = typeof row?.acLoadPct === 'number' && row.acLoadPct >= 85
  let recommendedChannel = 'dc_fast'
  if (dcHigh && acHigh) recommendedChannel = 'mixed'
  else if (acHigh && !dcHigh) recommendedChannel = 'ac_slow'
  else if ((Number(st.acGuns) || 0) > 0 && (Number(st.dcGuns) || 0) === 0) recommendedChannel = 'ac_slow'
  else if ((Number(st.dcGuns) || 0) > 0 && (Number(st.acGuns) || 0) > 0) recommendedChannel = 'mixed'
  const coords = Array.isArray(st.coordinates) && st.coordinates.length >= 2
    ? st.coordinates
    : (Number.isFinite(st.lng) && Number.isFinite(st.lat) ? [st.lng, st.lat] : null)
  emit('jump-to-siting', {
    focusStationId: st.id,
    focusStationName: st.name || st.id,
    coordinates: coords,
    recommendedChannel,
    dayType: props.dayType,
    timePeriod: props.timePeriod,
  })
}

function openFilteredSites(filterKey) {
  siteFilter.value = filterKey
  activeTab.value = 'sites'
}
</script>

<template>
  <!-- 收起态：左上角 Felt 雾化悬浮胶囊，释放 100% 地图视野 -->
  <button
    v-if="isCollapsed"
    type="button"
    class="island-collapsed-pill"
    :aria-label="props.autoCollapsed3d && props.focusedStation3d ? '展开服务监控左栏（单站锁定）' : '展开服务监控面板'"
    @click="handleExpandIsland"
  >
    <span
      class="brand-dot"
      :style="props.autoCollapsed3d && props.focusedStation3d ? { backgroundColor: props.focusedStation3d.color || '#10b981' } : undefined"
      aria-hidden="true"
    ></span>
    <template v-if="props.autoCollapsed3d && props.focusedStation3d">
      <span class="pill-title" :title="props.focusedStation3d.name">{{ props.focusedStation3d.name }}</span>
      <span class="pill-meta">在充 {{ props.focusedStation3d.occupiedGuns }} / 空闲 {{ props.focusedStation3d.freeGuns }}</span>
    </template>
    <template v-else>
      <span class="pill-title">服务监控</span>
      <span class="pill-meta">在服 {{ overview.inServiceCount }}/{{ overview.total }}</span>
    </template>
    <span class="pill-chevron" aria-hidden="true">›</span>
  </button>

  <!-- 展开态：Atlas × Felt 左侧悬浮雾化玻璃面板 -->
  <aside
    v-else
    class="left-island"
    :class="{
      'is-resizing': isResizing,
      'is-list-mode': activeTab === 'sites',
    }"
    :style="islandStyle"
    aria-label="服务监控左侧悬浮面板"
  >
    <!-- 顶部品牌行 + 三分段控制条（全区总览 与 站点清单 已互换位置） -->
    <header class="island-header">
      <div class="brand-row">
        <div class="brand-title-group">
          <span class="brand-dot" aria-hidden="true"></span>
          <h2 class="island-title">服务监控</h2>
          <span class="region-meta">{{ props.regionName }} · {{ overview.total }} 站</span>
        </div>
        <button
          type="button"
          class="collapse-btn"
          title="收起左侧栏，释放全屏地图"
          aria-label="收起左侧栏"
          @click="collapsed = true"
        >
          <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M9 3 5 7l4 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </div>

      <RubberSegment
        v-model="activeTab" :items="panelTabs" equal-slots
        class="segmented-control" role="tablist" aria-label="服务监控面板页签"
      >
        <template #item="{ item }">
          <svg v-if="item.value === 'overview'" class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M2.2 10.2a5.2 5.2 0 1 1 9.6 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
            <path d="M7 9.6 9.5 6.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" />
          </svg>
          <svg v-else-if="item.value === 'sites'" class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M5 3.5h7M5 7h7M5 10.5h7M2.2 3.5h.6M2.2 7h.6M2.2 10.5h.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
          </svg>
          <svg v-else class="tab-sym" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M7 2.2 12 4.9 7 7.6 2 4.9 7 2.2Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
            <path d="M2.2 7.8 7 10.4l4.8-2.6" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ item.label }}</span>
          <span v-if="item.value === 'overview' && alertSummary.activeAlertCount > 0" class="tab-dot" aria-hidden="true"></span>
        </template>
      </RubberSegment>
    </header>

    <!-- 全区总览按当前情景显示估算负荷、供给与告警 -->
    <div v-if="activeTab === 'overview'" class="overview-flow">
      <!-- 顶部单行发丝线态势摘要条 -->
      <div class="telemetry-strip" aria-label="全区情景关键指标">
        <div class="telemetry-cell">
          <span class="telemetry-label">全区估算负荷</span>
          <strong class="telemetry-val" :class="`is-${districtLoadTone}`">
            {{ districtSnapshot.currentLoadPct != null ? `${districtSnapshot.currentLoadPct.toFixed(1)}%` : '—' }}
          </strong>
        </div>
        <span class="telemetry-sep" aria-hidden="true"></span>
        <div class="telemetry-cell">
          <span class="telemetry-label">情景路网均速</span>
          <strong class="telemetry-val">
            {{ roadSummary.loaded && roadSummary.avgSpeedKmh != null ? roadSummary.avgSpeedKmh : '—' }}
            <small v-if="roadSummary.loaded && roadSummary.avgSpeedKmh != null">km/h</small>
          </strong>
        </div>
        <span class="telemetry-sep" aria-hidden="true"></span>
        <button
          type="button"
          class="telemetry-cell is-action"
          :title="alertSummary.activeAlertCount > 0 ? '点击前往站点清单查看闭站、偏忙或拥堵站' : '当前运行平稳，点击查看全部站点'"
          @click="openFilteredSites(filterCounts.closed > 0 ? 'closed' : (filterCounts.highLoad > 0 ? 'high_load' : (filterCounts.congested > 0 ? 'congested' : 'all')))"
        >
          <span class="telemetry-label">告警监测</span>
          <strong
            class="telemetry-val"
            :class="alertSummary.activeAlertCount > 0 ? 'is-warn' : 'is-ok'"
          >
            {{ alertSummary.activeAlertCount > 0 ? `${alertSummary.activeAlertCount} 项` : '平稳' }}
          </strong>
        </button>
      </div>

      <div class="editorial-divider" aria-hidden="true"></div>

      <!-- 运营封锁跨模块联动（融入本界面发丝线风格：默认折叠为单行，点击才展开具体受影响站点与折损明细） -->
      <section
        v-if="props.operationalImpact?.serviceAffectedStations?.length"
        class="ops-fold-section"
        :class="{ 'is-open': opsPanelOpen }"
        aria-label="封锁联动影响 10 分钟服务覆盖"
      >
        <button
          type="button"
          class="ops-fold-trigger"
          :aria-expanded="opsPanelOpen"
          :title="opsPanelOpen ? '收起覆盖联动明细' : '点击查看封锁对 10 分钟服务覆盖的具体影响'"
          @click="opsPanelOpen = !opsPanelOpen"
        >
          <span class="ops-fold-left">
            <span class="ops-fold-dot is-danger" aria-hidden="true"></span>
            <span class="ops-fold-title">覆盖联动</span>
          </span>
          <span class="ops-fold-right">
            <span class="ops-fold-summary">
              {{ props.operationalImpact.serviceAffectedStations.length }} 站受影响 · -{{ props.operationalImpact.totalLostCoverageKm2 }} km²
            </span>
            <svg class="ops-fold-chevron" :class="{ 'is-open': opsPanelOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <div v-if="opsPanelOpen" class="ops-fold-body">
          <div class="ops-link-list">
            <button
              v-for="item in props.operationalImpact.serviceAffectedStations.slice(0, 5)"
              :key="item.stationId"
              type="button"
              class="ops-link-row"
              :title="'有效能力 ' + item.capacityLabel"
              @click="emit('select-station', props.stations.find(s => String(s.id) === String(item.stationId)) || { id: item.stationId, name: item.stationName, lng: item.lng, lat: item.lat })"
            >
              <span class="ops-link-dot" :class="item.serviceLevel === 'outage' ? 'is-danger' : 'is-warn'"></span>
              <span class="ops-link-name">{{ item.shortName }}</span>
              <span class="ops-link-tag">
                {{ item.fullStationSealed ? '全站封锁·归零' : `覆盖-${item.coverageLossPct}%` }}
              </span>
            </button>
          </div>
          <div class="ops-link-foot">
            <span>下方在服站数与清单已同步更新</span>
            <button type="button" class="ops-link-go" @click="emit('open-inbox')">回传台调整 →</button>
          </div>
        </div>
      </section>

      <!-- 板块 1：站点供给总览（210° 敞口半圆分段仪表弧 + 2×2 无框指标格） -->
      <section class="editorial-block" aria-label="站点供给总览">
        <div class="block-head">
          <div class="block-title-group">
            <h3 class="block-title">站点供给总览</h3>
            <span class="context-pill">{{ overview.clockLabel }}</span>
          </div>
          <span class="block-subtle-meta">在服 {{ overview.inServiceCount }} / {{ overview.total }}</span>
        </div>

        <div class="gauge-stage" @mouseleave="hoveredGaugeKey = null">
          <svg
            class="gauge-svg"
            viewBox="0 0 232 128"
            role="img"
            :aria-label="`全区 ${overview.total} 座充电站供给分布，情景在服 ${overview.inServiceCount} 座`"
          >
            <!-- 外圈精密刻度虚线弧 -->
            <path
              :d="gaugeOuterTickPath"
              fill="none"
              stroke="rgba(15, 23, 42, 0.08)"
              stroke-width="1"
              stroke-dasharray="2 5"
            />
            <!-- 柔雾轨道底弧 -->
            <path
              :d="gaugeTrackPath"
              fill="none"
              stroke="rgba(15, 23, 42, 0.06)"
              stroke-width="11"
              stroke-linecap="round"
            />
            <!-- 四分类圆头分段弧 -->
            <path
              v-for="arc in gaugeArcs"
              :key="arc.key"
              :d="arc.path"
              fill="none"
              :stroke="arc.color"
              stroke-linecap="round"
              class="gauge-arc"
              :class="{
                'is-hovered': activeGaugeKey === arc.key,
                'is-dimmed': activeGaugeKey && activeGaugeKey !== arc.key,
              }"
              @mouseenter="hoveredGaugeKey = arc.key"
              @click="toggleGaugeLock(arc.key)"
            >
              <title>{{ arc.label }}：{{ arc.count }} 站（{{ arc.sharePct }}%）· 点击锁定仅看此类</title>
            </path>
          </svg>

          <div class="gauge-center">
            <template v-if="hoveredGaugeSegment">
              <span class="gauge-kicker">
                <i class="kicker-dot" :style="{ backgroundColor: hoveredGaugeSegment.color }"></i>
                <span>{{ hoveredGaugeSegment.label }}</span>
              </span>
              <strong class="gauge-num">
                {{ hoveredGaugeSegment.count }}<small>站</small>
              </strong>
              <span class="gauge-sub">占全区 {{ hoveredGaugeSegment.sharePct }}%</span>
            </template>
            <template v-else>
              <span class="gauge-kicker">情景在服占比</span>
              <strong class="gauge-num">
                {{ overview.inServiceSharePct != null ? overview.inServiceSharePct.toFixed(1) : '—' }}<small v-if="overview.inServiceSharePct != null">%</small>
              </strong>
              <span class="gauge-sub">{{ overview.inServiceCount }} / {{ overview.total }} 座公开可用</span>
            </template>
          </div>
        </div>

        <!-- 2×2 无套娃分类明细格（悬停与上方半圆仪表双向高亮） -->
        <ul class="supply-grid" aria-label="站点供给四分类明细" @mouseleave="hoveredGaugeKey = null">
          <li
            v-for="seg in gaugeSegments"
            :key="seg.key"
            class="supply-cell"
            :class="{
              'is-hovered': activeGaugeKey === seg.key,
              'is-locked': lockedGaugeKey === seg.key,
              'is-dimmed': activeGaugeKey && activeGaugeKey !== seg.key,
            }"
            role="button"
            tabindex="0"
            :aria-pressed="lockedGaugeKey === seg.key"
            :title="lockedGaugeKey === seg.key ? `已锁定「${seg.label}」，再次点击恢复全部` : `${seg.detail}（悬停预览 / 点击锁定地图点位）`"
            @mouseenter="hoveredGaugeKey = seg.key"
            @click="toggleGaugeLock(seg.key)"
            @keydown.enter.prevent="toggleGaugeLock(seg.key)"
            @keydown.space.prevent="toggleGaugeLock(seg.key)"
          >
            <span class="supply-left">
              <span class="supply-swatch" :style="{ backgroundColor: seg.color }"></span>
              <span class="supply-name">{{ seg.label }}</span>
            </span>
            <span class="supply-right">
              <strong class="supply-count">{{ seg.count }}</strong>
              <span class="supply-pct">{{ seg.sharePct }}%</span>
            </span>
          </li>
        </ul>
      </section>

      <div class="editorial-divider" aria-hidden="true"></div>

      <!-- 板块 2：监控告警与瓶颈（道路耗时模式下自动折叠为「!」警示条，非道路耗时自动展开） -->
      <section class="editorial-block" :class="{ 'is-alerts-collapsed': alertsCollapsed }" aria-label="监控告警与瓶颈">
        <button
          v-if="alertsCollapsed"
          type="button"
          class="alert-collapsed-bar"
          :class="alertSummary.activeAlertCount > 0 ? 'is-active' : 'is-calm'"
          :aria-expanded="false"
          title="点击展开监控告警与瓶颈详情"
          @click="alertsCollapsed = false"
        >
          <span class="alert-bang-badge" :class="alertSummary.activeAlertCount > 0 ? 'is-active' : 'is-calm'" aria-hidden="true">!</span>
          <span class="alert-collapsed-title">监控告警与瓶颈</span>
          <span class="alert-collapsed-right">
            <span class="alert-collapsed-count">
              {{ alertSummary.activeAlertCount > 0 ? `${alertSummary.activeAlertCount} 项待关注` : '全区平稳' }}
            </span>
            <svg class="alert-collapse-chevron" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-else>
          <div class="block-head">
            <h3 class="block-title">监控告警与瓶颈</h3>
            <button
              type="button"
              class="alert-meta-tag is-toggleable"
              :class="alertSummary.activeAlertCount > 0 ? 'is-active' : 'is-calm'"
              :aria-expanded="true"
              title="点击折叠监控告警与瓶颈"
              @click="alertsCollapsed = true"
            >
              <i class="meta-dot" aria-hidden="true"></i>
              <span>{{ alertSummary.activeAlertCount > 0 ? `${alertSummary.activeAlertCount} 项待关注` : '全区平稳' }}</span>
              <svg class="alert-collapse-chevron is-open" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
          </div>

          <div class="alert-stream" role="list">
            <button
              v-for="item in editorialAlerts"
              :key="item.id"
              type="button"
              role="listitem"
              class="alert-item"
              :class="`is-${item.tone}`"
              :disabled="item.actionType === 'none'"
              :title="item.detail"
              @click="handleAlertClick(item)"
            >
              <span class="alert-icon-badge" :class="`is-${item.tone}`" aria-hidden="true">
                <svg v-if="item.kind === 'load'" viewBox="0 0 14 14" fill="none">
                  <path d="M7.9 1.6 3.5 7.5h3.1l-.5 4.9 4.4-5.9H7.4l.5-4.9Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" />
                </svg>
                <svg v-else-if="item.kind === 'closed'" viewBox="0 0 14 14" fill="none">
                  <circle cx="7" cy="7" r="4.9" stroke="currentColor" stroke-width="1.25" />
                  <path d="M4.2 9.8 9.8 4.2" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                </svg>
                <svg v-else viewBox="0 0 14 14" fill="none">
                  <path d="M4.6 2 2.9 12M9.4 2l1.7 10M7 3v2M7 6.8v2M7 10.6V12" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                </svg>
              </span>

              <span class="alert-body">
                <span class="alert-title">{{ item.subject }}</span>
                <span class="alert-status">{{ item.subtitle }}</span>
              </span>

              <span class="alert-right">
                <strong class="alert-metric" :class="`is-${item.tone}`">{{ item.metricValue }}</strong>
                <span
                  v-if="item.kind === 'load' && item.station && (item.tone === 'danger' || item.tone === 'warn')"
                  role="button"
                  tabindex="0"
                  class="alert-siting-chip"
                  title="带参数直达新增选址缓解此站负荷"
                  @click.stop="handleJumpAlertToSiting(item)"
                  @keydown.enter.stop.prevent="handleJumpAlertToSiting(item)"
                >
                  去选址
                </span>
                <svg
                  v-if="item.actionType !== 'none'"
                  class="alert-arrow"
                  viewBox="0 0 14 14"
                  fill="none"
                  aria-hidden="true"
                >
                  <path d="M5.2 3.4 8.8 7l-3.6 3.6" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </button>
          </div>
        </template>
      </section>

      <div class="editorial-divider" aria-hidden="true"></div>

      <!-- 板块 2.5：单站综合评分榜（熵权法 + TOPSIS 只读 Top 10 / 末 10，默认折叠） -->
      <section class="editorial-block" :class="{ 'is-road-collapsed': !scoreRankOpen }" aria-label="单站服务能力综合评分榜">
        <button
          v-if="!scoreRankOpen"
          type="button"
          class="road-collapsed-bar"
          :aria-expanded="false"
          title="点击展开单站综合服务评分 Top 10 / 末 10 榜单"
          @click="scoreRankOpen = true"
        >
          <span class="road-collapsed-icon" aria-hidden="true">
            <svg viewBox="0 0 14 14" fill="none">
              <path d="M2.5 10.5V7.2M7 10.5V3.5M11.5 10.5V5.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
          </span>
          <span class="alert-collapsed-title">服务能力综合榜</span>
          <span class="alert-collapsed-right">
            <span class="road-collapsed-tti">
              {{ serviceScoreBoard.validCount > 0 ? `${serviceScoreBoard.validCount} 站 · Top/末10` : '待加载负荷' }}
            </span>
            <svg class="alert-collapse-chevron" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-else>
          <div class="block-head">
            <button
              type="button"
              class="road-head-toggle"
              :aria-expanded="true"
              title="点击折叠服务能力综合榜"
              @click="scoreRankOpen = false"
            >
              <h3 class="block-title">服务能力综合榜</h3>
              <svg class="alert-collapse-chevron is-open" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </button>
            <div class="score-rank-mini-seg" role="group" aria-label="切换 Top 10 或末 10">
              <button
                type="button"
                class="score-rank-seg-btn"
                :class="{ 'is-active': scoreRankTab === 'top' }"
                :aria-pressed="scoreRankTab === 'top'"
                @click="scoreRankTab = 'top'"
              >
                Top 10
              </button>
              <button
                type="button"
                class="score-rank-seg-btn"
                :class="{ 'is-active': scoreRankTab === 'bottom' }"
                :aria-pressed="scoreRankTab === 'bottom'"
                @click="scoreRankTab = 'bottom'"
              >
                末 10
              </button>
            </div>
          </div>

          <div class="score-rank-toolbar">
            <div class="score-rank-mini-seg" role="group" aria-label="按充电通道筛选榜单">
              <button
                v-for="ch in SCORE_CHANNELS"
                :key="ch.key"
                type="button"
                class="score-rank-seg-btn"
                :class="{ 'is-active': scoreRankChannel === ch.key }"
                :aria-pressed="scoreRankChannel === ch.key"
                @click="scoreRankChannel = ch.key"
              >
                {{ ch.key === 'all' ? '全部' : (ch.key === 'dc' ? '快充' : '慢充') }}
              </button>
            </div>
            <span class="score-rank-count">参评 {{ serviceScoreBoard.validCount }} 站</span>
          </div>

          <div v-if="displayedScoreRankList.length === 0" class="score-rank-empty">
            当前通道暂无可参评站点（闭站或缺少核心负荷/指标）。
          </div>
          <ul v-else class="score-rank-list" role="list">
            <li v-for="entry in displayedScoreRankList" :key="entry.stationId">
              <button
                type="button"
                class="score-rank-row"
                :class="{ 'is-selected': entry.stationId === String(props.selectedStationId) }"
                :title="`${entry.stationName} · ${entry.score.toFixed(1)} 分（${entry.grade.label}）${entry.mainBottleneck ? ` · ${entry.mainBottleneck.text}` : ''}`"
                @click="emit('select-station', entry.station)"
              >
                <span class="score-rank-idx">#{{ entry.rank }}</span>
                <span class="score-rank-info">
                  <span class="score-rank-name">{{ formatStationShortTitle(entry.stationName) }}</span>
                  <span class="score-rank-sub">
                    {{ entry.mainBottleneck ? entry.mainBottleneck.text : '各项均衡领先' }}
                  </span>
                </span>
                <span class="score-rank-val" :class="`is-${entry.grade.tone}`">
                  <strong>{{ entry.score.toFixed(1) }}</strong>
                  <small>{{ entry.grade.code }}</small>
                </span>
              </button>
            </li>
          </ul>

          <p class="score-rank-foot">
            熵权法 + TOPSIS 只读评价<template v-if="serviceScoreBoard.hasSimulatedField"> · 含情景模拟参数</template>
          </p>
        </template>
      </section>

      <template v-if="roadSummary.loaded">
        <div class="editorial-divider" aria-hidden="true"></div>

        <!-- 板块 3：当前路网态势（道路耗时模式展开，正常/泰森模式自动折叠为单行摘要） -->
        <section class="editorial-block" :class="{ 'is-road-collapsed': roadCollapsed }" aria-label="当前路网态势">
          <button
            v-if="roadCollapsed"
            type="button"
            class="road-collapsed-bar"
            :aria-expanded="false"
            title="点击展开当前路网态势详情"
            @click="roadCollapsed = false"
          >
            <span class="road-collapsed-icon" aria-hidden="true">
              <svg viewBox="0 0 14 14" fill="none">
                <path d="M4.6 2 2.9 12M9.4 2l1.7 10M7 3v2M7 6.8v2M7 10.6V12" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
              </svg>
            </span>
            <span class="alert-collapsed-title">当前路网态势</span>
            <span class="alert-collapsed-right">
              <span class="road-collapsed-tti">TTI {{ roadSummary.avgTti ?? '—' }}</span>
              <svg class="alert-collapse-chevron" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          </button>

          <template v-else>
            <div class="block-head">
              <button
                type="button"
                class="road-head-toggle"
                :aria-expanded="true"
                title="点击折叠当前路网态势"
                @click="roadCollapsed = true"
              >
                <h3 class="block-title">当前路网态势</h3>
                <svg class="alert-collapse-chevron is-open" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </button>
              <button
                type="button"
                class="road-mode-link"
                :title="props.roadLayerVisible ? '隐藏道路耗时图层' : '叠加道路耗时图层'"
                @click="emit('toggle-road-layer')"
              >
                <span>TTI {{ roadSummary.avgTti ?? '—' }}</span>
                <span class="road-link-sep" aria-hidden="true">·</span>
                <span>{{ props.roadLayerVisible ? '隐藏路网' : '叠路网' }}</span>
                <span aria-hidden="true">↗</span>
              </button>
            </div>

            <div
              class="congestion-track"
              aria-label="全区道路拥堵比例"
              @mouseleave="hoveredRoadKey = null"
            >
              <span
                v-for="seg in roadCongestionBars"
                :key="seg.key"
                class="congestion-seg"
                :class="{
                  'is-hovered': hoveredRoadKey === seg.key,
                  'is-dimmed': hoveredRoadKey && hoveredRoadKey !== seg.key,
                }"
                :style="{ width: `${seg.pct}%`, backgroundColor: seg.color }"
                :title="`${seg.label}：${seg.count} 条路段（${seg.pct}%）`"
                @mouseenter="hoveredRoadKey = seg.key"
              ></span>
            </div>

            <div class="congestion-grid" @mouseleave="hoveredRoadKey = null">
              <div
                v-for="seg in roadCongestionBars"
                :key="seg.key"
                class="congestion-col"
                :class="{
                  'is-hovered': hoveredRoadKey === seg.key,
                  'is-dimmed': hoveredRoadKey && hoveredRoadKey !== seg.key,
                }"
                @mouseenter="hoveredRoadKey = seg.key"
              >
                <span class="congestion-col-head">
                  <i class="congestion-dot" :style="{ backgroundColor: seg.color }"></i>
                  <span class="congestion-label">{{ seg.label }}</span>
                </span>
                <span class="congestion-col-val">
                  <strong class="congestion-pct">{{ seg.pct }}%</strong>
                  <small class="congestion-count">{{ seg.count }}段</small>
                </span>
              </div>
            </div>
          </template>
        </section>
      </template>
    </div>

    <!-- Tab 2: 站点清单（顶部去重，直接呈现检索、状态筛选计数与高密度清单） -->
    <div v-else-if="activeTab === 'sites'" class="sites-panel">
      <div class="search-wrap">
        <svg class="search-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" stroke-width="1.35" />
          <path d="m10.7 10.7 2.8 2.8" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
        <input
          v-model="searchQuery"
          type="text"
          class="search-input"
          placeholder="搜索充电站名或道路..."
          aria-label="搜索充电站名或道路"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="search-clear"
          aria-label="清空搜索"
          @click="searchQuery = ''"
        >
          ×
        </button>
      </div>

      <div class="filter-bar" role="group" aria-label="站点状态筛选">
        <button
          type="button"
          class="filter-btn"
          :class="{ 'is-active': siteFilter === 'all' }"
          @click="siteFilter = 'all'"
        >
          <span>全部</span>
          <small>{{ filterCounts.all }}</small>
        </button>
        <button
          type="button"
          class="filter-btn"
          :class="{ 'is-active': siteFilter === 'high_load' }"
          @click="siteFilter = 'high_load'"
        >
          <span>偏忙</span>
          <small>{{ filterCounts.highLoad }}</small>
        </button>
        <button
          type="button"
          class="filter-btn"
          :class="{ 'is-active': siteFilter === 'congested' }"
          @click="siteFilter = 'congested'"
        >
          <span>拥堵</span>
          <small>{{ filterCounts.congested }}</small>
        </button>
        <button
          type="button"
          class="filter-btn"
          :class="{ 'is-active': siteFilter === 'closed' }"
          @click="siteFilter = 'closed'"
        >
          <span>闭站</span>
          <small>{{ filterCounts.closed }}</small>
        </button>
      </div>

      <div v-if="props.error && props.stations.length === 0" class="state-box is-error">
        <p>{{ props.error }}</p>
        <button type="button" class="retry-btn" @click="emit('retry')">重试</button>
      </div>

      <div v-else-if="props.loading && props.stations.length === 0" class="state-box">
        <p>正在加载{{ props.regionName }}充电站点数据…</p>
      </div>

      <div v-else class="site-list" role="list">
        <button
          v-for="item in displayedStations"
          :key="item.id"
          type="button"
          role="listitem"
          class="site-row"
          :class="{ 'is-selected': item.id === props.selectedStationId }"
          @click="emit('select-station', item.station)"
        >
          <div class="site-row-head">
            <span class="site-title-wrap">
              <span class="site-status-dot" :class="`is-${item.loadTone}`" aria-hidden="true"></span>
              <strong class="site-name" :title="item.fullName">{{ item.shortName }}</strong>
            </span>
            <span class="site-metric" :class="`is-${item.loadTone}`" :title="item.isOpen ? '站点估算负荷' : '情景闭站'">
              <template v-if="!item.isOpen">闭站</template>
              <span v-else :title="item.sourceLabel">{{ item.loadPct != null ? `${item.loadPct.toFixed(0)}%` : '—' }}</span>
            </span>
          </div>

          <div class="site-row-sub">
            <span class="site-address" :title="item.address">{{ item.address }}</span>
            <span class="site-tags-group">
              <span
                v-if="item.isCongestedRoad"
                class="road-warn-dot"
                title="周边道路当前时段拥堵（TTI > 1.9）"
                aria-label="周边道路拥堵"
              >
                <svg viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M4.5 2 2.8 12M9.5 2l1.7 10M7 3v2M7 6.8v2M7 10.6V12" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
                </svg>
              </span>
              <span class="site-tag" :class="`is-${item.tagTone}`">{{ item.tagLabel }}</span>
            </span>
          </div>

          <div class="site-row-foot">
            <span class="site-specs">
              <span>{{ item.powerText }}</span>
              <span class="spec-sep" aria-hidden="true">·</span>
              <span>{{ item.gunText }}</span>
            </span>
            <span v-if="item.loadPct != null" class="load-meter" aria-hidden="true">
              <span
                class="load-meter-fill"
                :class="`is-${item.loadTone}`"
                :style="{ width: `${item.loadWidthPct}%` }"
              ></span>
            </span>
          </div>
        </button>

        <p v-if="filteredStations.length === 0" class="list-empty">
          没有匹配当前筛选条件的充电站。
        </p>
        <p v-else-if="filteredStations.length > displayedStations.length" class="list-more-note">
          已展示前 {{ displayedStations.length }} / {{ filteredStations.length }} 座，可输入站名精准检索
        </p>
      </div>
    </div>

    <!-- Tab 3: 图层视图（主视图与道路叠加由顶部悬浮条控制，此处聚焦站点显隐、路网瓶颈摘要与进阶口径对照） -->
    <div v-else class="tab-panel is-scroll">
      <section class="island-section">
        <div class="section-head">
          <h3 class="section-title">充电站点显隐</h3>
          <span class="section-meta">点击开关</span>
        </div>

        <div class="layer-check-list">
          <button
            v-for="item in statusToggleItems"
            :key="item.key"
            type="button"
            class="layer-check-row"
            :class="{ 'is-off': !props.visibleStatusKeys.includes(item.key) }"
            @click="emit('toggle-status-visibility', item.key)"
          >
            <span class="layer-check-left">
              <span class="layer-dot" :style="{ backgroundColor: item.color }"></span>
              <span>{{ item.label }}</span>
            </span>
            <span class="layer-check-right">
              <span class="layer-count">{{ item.count }}</span>
              <span class="layer-switch" :class="{ 'is-on': props.visibleStatusKeys.includes(item.key) }"></span>
            </span>
          </button>
        </div>
      </section>

      <section v-if="roadSummary.loaded" class="island-section">
        <div class="section-head">
          <h3 class="section-title">路网瓶颈摘要</h3>
          <span class="section-meta">TTI {{ roadSummary.avgTti }} · {{ roadSummary.avgSpeedKmh }} km/h</span>
        </div>
        <div class="layer-inline-box">
          <div class="congestion-track is-compact">
            <span
              v-for="seg in roadCongestionBars"
              :key="seg.key"
              class="congestion-seg"
              :style="{ width: `${seg.pct}%`, backgroundColor: seg.color }"
            ></span>
          </div>
          <div v-if="roadSummary.topBottlenecks.length > 0" class="bottleneck-chips">
            <button
              v-for="(road, idx) in roadSummary.topBottlenecks.slice(0, 3)"
              :key="road.osmId || `${road.name}-${idx}`"
              type="button"
              class="bottleneck-chip"
              @click="emit('focus-road', road)"
            >
              <span>{{ road.name }}</span>
              <strong>TTI {{ Number.isFinite(Number(road.avgTti ?? road.tti)) ? Number(road.avgTti ?? road.tti).toFixed(2) : '—' }}</strong>
            </button>
          </div>
        </div>
      </section>

      <section v-if="props.serviceMapMode === 'partition' && props.capabilityVoronoiAvailable" class="island-section">
        <button
          type="button"
          class="road-collapsed-bar"
          :aria-expanded="advancedBasisOpen"
          @click="advancedBasisOpen = !advancedBasisOpen"
        >
          <span class="alert-collapsed-title">进阶口径对照</span>
          <span class="alert-collapsed-right">
            <span class="road-collapsed-tti">{{ props.voronoiBasis === 'capability' ? '含排队能力' : '纯车程' }}</span>
            <svg class="alert-collapse-chevron" :class="{ 'is-open': advancedBasisOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>
        <div v-if="advancedBasisOpen" class="layer-inline-box">
          <div class="inline-row">
            <span class="inline-label">单站服务口径</span>
            <div class="mini-seg">
              <button
                type="button"
                class="mini-seg-btn"
                :class="{ 'is-active': props.voronoiBasis !== 'capability' }"
                :aria-pressed="props.voronoiBasis !== 'capability'"
                title="10 分钟纯车程路网服务区（不含排队）"
                @click="emit('change-voronoi-basis', 'travel_time')"
              >
                纯车程
              </button>
              <button
                type="button"
                class="mini-seg-btn"
                :class="{ 'is-active': props.voronoiBasis === 'capability' }"
                :aria-pressed="props.voronoiBasis === 'capability'"
                title="15 分钟含排队能力服务区离线对照（非实时）"
                @click="emit('change-voronoi-basis', 'capability')"
              >
                含排队能力
              </button>
            </div>
          </div>
          <p v-if="!props.voronoiMeta" class="inline-note">当前情景单站服务区暂未就绪。</p>
          <p v-else-if="props.voronoiBasis === 'capability'" class="inline-note">
            15 分钟、含排队、离线估算（有效 {{ props.voronoiMeta.effectiveStationCount ?? props.voronoiMeta.availableStationCount }} 站）· 点站查看单站服务区。
          </p>
          <p v-else class="inline-note">默认 {{ DEFAULT_TRAVEL_TIME_MIN }} 分钟纯车程口径，点站查看单站服务区。</p>
        </div>
      </section>
    </div>

    <!-- 右边缘隐形拖拽条：支持平滑调宽，双击复位 -->
    <div
      class="island-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左侧面板宽度，双击恢复默认"
      title="拖动调整面板宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>
  </aside>
</template>

<style scoped>
/* ==================== 收起态悬浮胶囊 ==================== */
.island-collapsed-pill {
  position: absolute;
  top: var(--nav-float-offset, 72px);
  left: 68px;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 13px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.085));
  background: var(--felt-surface, rgba(252, 253, 255, 0.72));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow-sm);
  color: var(--text-primary, #111827);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.14s ease, transform 0.14s ease;
}

.island-collapsed-pill:hover {
  border-color: rgba(37, 99, 235, 0.35);
  transform: translateY(-1px);
}

.pill-meta {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent, #2563eb);
  font-variant-numeric: tabular-nums;
}

.pill-chevron {
  font-size: 15px;
  color: #64748b;
}

/* ==================== 展开态主悬浮岛 ==================== */
.left-island {
  --map-station-available: #2563eb;
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 68px;
  height: auto;
  max-height: calc(100% - 128px);
  width: 316px;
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

/* 站点清单页签需要稳定的内部滚动高度，避免列表长短跳动 */
.left-island.is-list-mode {
  height: calc(100% - 128px);
}

.left-island.is-resizing {
  user-select: none;
  border-color: rgba(37, 99, 235, 0.35);
}

.island-header {
  padding: 13px 15px 10px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  background: transparent;
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex-shrink: 0;
}

.brand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.brand-title-group {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.brand-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.15);
  flex-shrink: 0;
}

.island-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #0f172a;
  white-space: nowrap;
}

.region-meta {
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.collapse-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.collapse-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #0f172a;
}

.collapse-btn svg {
  width: 13px;
  height: 13px;
}

/* 三分段控制条 */
.segmented-control {
  width: 100%;
  --rs-h: 32px;
  --rs-inset: 2.5px;
  --rs-radius: 9px;
  --rs-thumb-radius: 7px;
  --rs-pad: 4px;
  --rs-font: 11.5px;
  --rs-track: rgba(15, 23, 42, 0.05);
  --rs-thumb: rgba(255, 255, 255, 0.88);
  --rs-thumb-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
  --rs-ink: #64748b;
  --rs-ink-active: #2563eb;
}

.tab-sym {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  opacity: 0.82;
}

.tab-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #f59e0b;
  flex-shrink: 0;
}

/* ==================== Tab 1: 全区总览（无套娃 Felt 流体结构） ==================== */
.overview-flow {
  flex: 0 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 16px 15px 18px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 顶部单行发丝线态势摘要条 */
.telemetry-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 2px 2px;
  flex-shrink: 0;
}

.telemetry-cell {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding: 3px 4px;
  border: none;
  border-radius: 7px;
  background: transparent;
  text-align: left;
}

.telemetry-cell.is-action {
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.telemetry-cell.is-action:hover {
  background: rgba(255, 255, 255, 0.52);
}

.telemetry-sep {
  width: 1px;
  height: 24px;
  background: rgba(15, 23, 42, 0.08);
  flex-shrink: 0;
  margin: 0 4px;
}

.telemetry-label {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
}

.telemetry-val {
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.12;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.telemetry-val small {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  margin-left: 1px;
}

.telemetry-val.is-accent { color: #2563eb; }
.telemetry-val.is-ok { color: #059669; }
.telemetry-val.is-warn { color: #d97706; }
.telemetry-val.is-danger { color: #dc2626; }
.telemetry-val.is-muted { color: #94a3b8; }

.editorial-block {
  display: flex;
  flex-direction: column;
  gap: 13px;
  flex-shrink: 0;
}

.editorial-divider {
  height: 1px;
  background: rgba(15, 23, 42, 0.065);
  flex-shrink: 0;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.block-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.block-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #0f172a;
  white-space: nowrap;
}

.context-pill {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(37, 99, 235, 0.1);
  font-size: 10px;
  font-weight: 600;
  color: #1d4ed8;
  font-variant-numeric: tabular-nums;
}

.block-subtle-meta {
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* ===== 210° 半圆分段供给仪表弧 ===== */
.gauge-stage {
  position: relative;
  width: 214px;
  height: 118px;
  margin: 4px auto 2px;
  flex-shrink: 0;
}

.gauge-svg {
  width: 100%;
  height: 100%;
  display: block;
  overflow: visible;
}

.gauge-arc {
  stroke-width: 11;
  cursor: pointer;
  transition: stroke-width 0.18s ease, opacity 0.18s ease, filter 0.18s ease;
}

.gauge-arc.is-hovered {
  stroke-width: 14;
  filter: drop-shadow(0 4px 9px rgba(37, 99, 235, 0.24));
}

.gauge-arc.is-dimmed {
  opacity: 0.25;
}

.gauge-center {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  pointer-events: none;
}

.gauge-kicker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  margin-bottom: 1px;
}

.kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.gauge-num {
  font-size: 27px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.06;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.gauge-num small {
  font-size: 13px;
  font-weight: 600;
  color: #475569;
  margin-left: 1px;
}

.gauge-sub {
  margin-top: 3px;
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

/* 2×2 无套娃分类明细格 */
.supply-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 10px;
}

.supply-cell {
  display: flex;
  align-items: center;
  justify-content: space-evenly;
  padding: 6px 6px;
  border-radius: 7px;
  cursor: pointer;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.supply-cell:hover,
.supply-cell.is-hovered {
  background: rgba(255, 255, 255, 0.62);
}

.supply-cell.is-locked {
  background: rgba(37, 99, 235, 0.1);
  box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.35);
}

.supply-cell.is-dimmed {
  opacity: 0.42;
}

.supply-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.supply-swatch {
  width: 7px;
  height: 7px;
  border-radius: 2.5px;
  flex-shrink: 0;
}

.supply-name {
  font-size: 11px;
  font-weight: 500;
  color: #334155;
  white-space: nowrap;
}

.supply-right {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}

.supply-count {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.supply-pct {
  font-size: 10px;
  color: #64748b;
  min-width: 30px;
  text-align: right;
}

/* ===== 监控告警与瓶颈（无框发丝线三段式编辑列表） ===== */
.alert-meta-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.alert-meta-tag.is-active {
  color: #b45309;
}

.alert-meta-tag.is-calm {
  color: #059669;
}

.meta-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.alert-stream {
  display: flex;
  flex-direction: column;
  margin: -2px -6px 0;
}

.alert-item {
  position: relative;
  width: 100%;
  padding: 9.5px 6px;
  border: none;
  border-radius: 8px;
  background: transparent;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.alert-meta-tag.is-toggleable {
  border: none;
  background: transparent;
  padding: 2px 4px;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.alert-meta-tag.is-toggleable:hover {
  background: rgba(15, 23, 42, 0.055);
}

.alert-collapsed-bar {
  width: 100%;
  padding: 7px 9px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.54);
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.alert-collapsed-bar.is-active {
  border-color: rgba(217, 119, 6, 0.22);
  background: rgba(255, 251, 235, 0.72);
}

.alert-collapsed-bar:hover {
  background: rgba(255, 255, 255, 0.84);
}

.alert-bang-badge {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 800;
  line-height: 1;
  flex-shrink: 0;
}

.alert-bang-badge.is-active {
  background: rgba(245, 158, 11, 0.18);
  color: #b45309;
  box-shadow: inset 0 0 0 1px rgba(217, 119, 6, 0.28);
}

.alert-bang-badge.is-calm {
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
  box-shadow: inset 0 0 0 1px rgba(37, 99, 235, 0.22);
}

.alert-collapsed-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
  flex: 1;
  min-width: 0;
}

.alert-collapsed-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.alert-collapsed-count {
  font-size: 10.5px;
  font-weight: 600;
  color: #b45309;
  font-variant-numeric: tabular-nums;
}

.alert-collapsed-bar.is-calm .alert-collapsed-count {
  color: #64748b;
}

.alert-collapse-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  flex-shrink: 0;
  transition: transform 0.16s ease;
}

.alert-collapse-chevron.is-open {
  transform: rotate(180deg);
}

.road-collapsed-bar {
  width: 100%;
  padding: 7px 9px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.54);
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}

.road-collapsed-bar:hover {
  background: rgba(255, 255, 255, 0.84);
  border-color: rgba(37, 99, 235, 0.22);
}

.road-collapsed-icon {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: rgba(37, 99, 235, 0.09);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.road-collapsed-icon svg {
  width: 12px;
  height: 12px;
}

.road-collapsed-tti {
  font-size: 10.5px;
  font-weight: 700;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.road-head-toggle {
  border: none;
  background: transparent;
  padding: 1px 4px;
  margin: -1px -4px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.road-head-toggle:hover {
  background: rgba(15, 23, 42, 0.055);
}

.alert-item + .alert-item::before {
  content: '';
  position: absolute;
  top: 0;
  left: 41px;
  right: 6px;
  height: 1px;
  background: rgba(15, 23, 42, 0.055);
  pointer-events: none;
}

.alert-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.64);
}

.alert-item:hover:not(:disabled)::before,
.alert-item:hover:not(:disabled) + .alert-item::before {
  opacity: 0;
}

.alert-item:disabled {
  cursor: default;
  opacity: 0.78;
}

.alert-icon-badge {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: rgba(148, 163, 184, 0.12);
  color: #64748b;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.alert-icon-badge svg {
  width: 13px;
  height: 13px;
}

.alert-icon-badge.is-calm {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}

.alert-icon-badge.is-warning {
  background: rgba(245, 158, 11, 0.13);
  color: #d97706;
}

.alert-icon-badge.is-danger {
  background: rgba(239, 68, 68, 0.12);
  color: #dc2626;
}

.alert-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.alert-title {
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alert-status {
  font-size: 10px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alert-right {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}

.alert-metric {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.alert-metric.is-calm { color: #2563eb; }
.alert-metric.is-warning { color: #d97706; }
.alert-metric.is-danger { color: #dc2626; }
.alert-metric.is-muted { color: #64748b; font-weight: 600; font-size: 11px; }

.alert-arrow {
  width: 12px;
  height: 12px;
  color: #94a3b8;
  flex-shrink: 0;
  transition: transform 0.14s ease, color 0.14s ease;
}

.alert-item:hover:not(:disabled) .alert-arrow {
  color: #2563eb;
  transform: translateX(2px);
}

/* ===== 当前路网态势（精致胶囊分段条 + 多列发丝线指标） ===== */
.road-mode-link {
  border: none;
  background: transparent;
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.road-mode-link:hover {
  text-decoration: underline;
}

.road-link-sep {
  opacity: 0.45;
}

.congestion-track {
  display: flex;
  align-items: center;
  width: 100%;
  height: 8px;
  gap: 3px;
}

.congestion-track.is-compact {
  height: 6px;
  gap: 2px;
}

.congestion-seg {
  height: 6px;
  border-radius: 999px;
  min-width: 4px;
  opacity: 0.9;
  transition: width 0.22s ease, height 0.14s ease, opacity 0.14s ease;
}

.congestion-seg.is-hovered {
  height: 8px;
  opacity: 1;
}

.congestion-seg.is-dimmed {
  opacity: 0.26;
}

.congestion-grid {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  margin: 2px -4px 0;
}

.congestion-col {
  position: relative;
  padding: 6px 6px;
  border-radius: 7px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  cursor: default;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.congestion-col + .congestion-col::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 1px;
  background: rgba(15, 23, 42, 0.065);
}

.congestion-col.is-hovered {
  background: rgba(255, 255, 255, 0.58);
}

.congestion-col.is-dimmed {
  opacity: 0.36;
}

.congestion-col-head {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.congestion-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.congestion-label {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
}

.congestion-col-val {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  font-variant-numeric: tabular-nums;
}

.congestion-pct {
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: #0f172a;
  line-height: 1.15;
}

.congestion-count {
  font-size: 9.5px;
  font-weight: 500;
  color: #94a3b8;
  white-space: nowrap;
}

/* ==================== Tab 2: 站点清单（清爽紧凑编辑列表） ==================== */
.sites-panel {
  flex: 1;
  min-height: 0;
  padding: 12px 15px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow: hidden;
}

.sites-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.038);
  flex-shrink: 0;
}

.summary-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}

.summary-label {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
}

.summary-num {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
}

.summary-num.is-accent { color: #2563eb; }
.summary-num.is-warn { color: #d97706; }
.summary-num.is-danger { color: #dc2626; }
.summary-num.is-muted { color: #94a3b8; }

.summary-dot {
  width: 1px;
  height: 12px;
  background: rgba(15, 23, 42, 0.1);
}

/* 搜索框（与需求分析统一质感） */
.search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.search-icon {
  position: absolute;
  left: 10px;
  width: 13px;
  height: 13px;
  color: #94a3b8;
  pointer-events: none;
}

.search-input {
  width: 100%;
  height: 32px;
  padding: 0 26px 0 30px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.56);
  font-size: 11.5px;
  color: #0f172a;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background-color 0.15s ease;
}

.search-input:focus {
  background: rgba(255, 255, 255, 0.92);
  border-color: rgba(37, 99, 235, 0.45);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.1);
}

.search-input::placeholder {
  color: #94a3b8;
}

.search-clear {
  position: absolute;
  right: 7px;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: rgba(15, 23, 42, 0.08);
  color: #475569;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

/* 轻盈分段筛选条 */
.filter-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
  padding: 2.5px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.045);
  flex-shrink: 0;
}

.filter-btn {
  height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 500;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.filter-btn small {
  font-size: 9.5px;
  opacity: 0.78;
}

.filter-btn:hover {
  color: #0f172a;
}

.filter-btn.is-active {
  background: rgba(255, 255, 255, 0.9);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

/* 极简发丝线站点清单 */
.site-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 -4px;
  padding: 0 4px 2px;
}

.site-row {
  position: relative;
  width: 100%;
  text-align: left;
  padding: 9.5px 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.055);
  background: rgba(255, 255, 255, 0.46);
  display: flex;
  flex-direction: column;
  gap: 5px;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.site-row:hover {
  background: rgba(255, 255, 255, 0.84);
  border-color: rgba(37, 99, 235, 0.28);
}

.site-row.is-selected {
  background: rgba(239, 246, 255, 0.82);
  border-color: rgba(37, 99, 235, 0.45);
  box-shadow: inset 3px 0 0 #2563eb;
}

.site-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.site-title-wrap {
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.site-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.site-status-dot.is-warn { background: #f59e0b; }
.site-status-dot.is-danger { background: #ef4444; }
.site-status-dot.is-closed { background: #94a3b8; }

.site-name {
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-metric {
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #2563eb;
  flex-shrink: 0;
}

.site-metric.is-warn { color: #d97706; }
.site-metric.is-danger { color: #dc2626; }
.site-metric.is-closed,
.site-metric.is-muted {
  color: #94a3b8;
  font-weight: 500;
  font-size: 11px;
}

.site-row-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.site-address {
  min-width: 0;
  font-size: 10.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.site-tags-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.road-warn-dot {
  width: 17px;
  height: 17px;
  border-radius: 5px;
  background: rgba(254, 243, 199, 0.85);
  color: #b45309;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.road-warn-dot svg {
  width: 10px;
  height: 10px;
}

.site-tag {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 9.5px;
  font-weight: 600;
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  white-space: nowrap;
}

.site-tag.is-warn {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}

.site-tag.is-danger {
  background: rgba(239, 68, 68, 0.14);
  color: #b91c1c;
}

.site-tag.is-closed,
.site-tag.is-muted {
  background: rgba(148, 163, 184, 0.16);
  color: #64748b;
}

.site-row-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 1px;
}

.site-specs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.spec-sep {
  color: #cbd5e1;
}

.load-meter {
  width: 54px;
  height: 3px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.075);
  overflow: hidden;
  flex-shrink: 0;
}

.load-meter-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: #2563eb;
  transition: width 0.2s ease;
}

.load-meter-fill.is-warn { background: #f59e0b; }
.load-meter-fill.is-danger { background: #ef4444; }

.list-empty,
.list-more-note {
  margin: 6px 0 2px;
  text-align: center;
  font-size: 10.5px;
  color: #64748b;
}

/* ==================== Tab 3: 图层视图（统一雾化质感） ==================== */
.tab-panel {
  flex: 0 1 auto;
  min-height: 0;
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
}

.tab-panel.is-scroll {
  overflow-y: auto;
  scrollbar-width: thin;
}

.island-section {
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: var(--felt-card, rgba(255, 255, 255, 0.54));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.section-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.section-meta {
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.mode-btn {
  height: 27px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.62);
  font-size: 11px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
}

.mode-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.layer-inline-box {
  padding: 8px 9px;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.48);
  border: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.inline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inline-label {
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
}

.inline-note {
  margin: 0;
  font-size: 10px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.mini-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.06);
  gap: 2px;
}

.mini-seg-btn {
  height: 21px;
  padding: 0 7px;
  border: none;
  border-radius: 5px;
  background: transparent;
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
}

.mini-seg-btn.is-active {
  background: rgba(255, 255, 255, 0.92);
  color: #2563eb;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.bottleneck-chips {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bottleneck-chip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 8px;
  border-radius: 6px;
  border: 1px solid rgba(239, 68, 68, 0.18);
  background: rgba(255, 255, 255, 0.72);
  font-size: 10.5px;
  color: #0f172a;
  cursor: pointer;
}

.bottleneck-chip:hover {
  background: rgba(254, 242, 242, 0.9);
}

.bottleneck-chip strong {
  font-size: 10px;
  color: #b91c1c;
  font-variant-numeric: tabular-nums;
}

.layer-check-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.layer-check-row {
  width: 100%;
  padding: 6.5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.62);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: #0f172a;
  cursor: pointer;
}

.layer-check-row.is-off {
  opacity: 0.55;
  background: rgba(248, 250, 252, 0.45);
}

.layer-check-left,
.layer-check-right {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.layer-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.layer-count {
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.layer-switch {
  width: 26px;
  height: 14px;
  border-radius: 999px;
  background: #cbd5e1;
  position: relative;
  transition: background-color 0.14s ease;
}

.layer-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.14s ease;
}

.layer-switch.is-on {
  background: #2563eb;
}

.layer-switch.is-on::after {
  transform: translateX(12px);
}

.mini-3d-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(255, 255, 255, 0.68);
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.mini-3d-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.basemap-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
}

.basemap-pill {
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.56);
  font-size: 11px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
}

.basemap-pill.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.state-box {
  padding: 12px;
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.56);
  font-size: 11px;
  color: #64748b;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.state-box.is-error {
  background: rgba(254, 242, 242, 0.85);
  color: #b91c1c;
}

.retry-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: 6px;
  border: 1px solid #fca5a5;
  background: #ffffff;
  color: #b91c1c;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.island-width-handle {
  position: absolute;
  top: 24px;
  right: 0;
  bottom: 24px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
  transition: background-color 0.14s ease;
}

.island-width-handle:hover {
  background: rgba(37, 99, 235, 0.22);
}

/* 紧凑桌面高度适配（如 1280×800）：保证全区总览一屏完整舒展无裁剪 */
@media (max-height: 840px) {
  .overview-flow {
    gap: 11px;
    padding: 12px 14px 13px;
  }

  .editorial-block {
    gap: 9px;
  }

  .telemetry-val {
    font-size: 14.5px;
  }

  .gauge-stage {
    width: 192px;
    height: 104px;
    margin: 0 auto;
  }

  .gauge-num {
    font-size: 23px;
  }

  .supply-grid {
    gap: 4px 10px;
  }

  .supply-cell {
    padding: 4px 5px;
  }

  .alert-item {
    padding: 6.5px 6px;
  }

  .alert-body {
    gap: 2px;
  }

  .alert-icon-badge {
    width: 24px;
    height: 24px;
  }

  .congestion-col {
    padding: 4px 5px;
    gap: 2px;
  }

  .congestion-pct {
    font-size: 11.5px;
  }
}

.ops-fold-section {
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(15, 23, 42, 0.025);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ops-fold-section.is-open {
  border-color: rgba(220, 38, 38, 0.22);
  background: rgba(239, 68, 68, 0.035);
}

.ops-fold-trigger {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 7px 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.ops-fold-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ops-fold-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
}

.ops-fold-dot.is-danger { background: #dc2626; }

.ops-fold-title {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
}

.ops-fold-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.ops-fold-summary {
  font-size: 11px;
  font-weight: 600;
  color: #b91c1c;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.ops-fold-chevron {
  width: 12px;
  height: 12px;
  color: var(--text-muted, #64748b);
  flex: none;
  transition: transform 160ms ease;
}

.ops-fold-chevron.is-open {
  transform: rotate(180deg);
}

.ops-fold-body {
  padding: 2px 9px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.ops-link-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 5px;
}

.ops-link-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.68);
  color: var(--text-primary, #0f172a);
  font-size: 11px;
  cursor: pointer;
  text-align: left;
}

.ops-link-row:hover {
  border-color: rgba(220, 38, 38, 0.36);
}

.ops-link-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
}

.ops-link-dot.is-danger { background: #dc2626; }
.ops-link-dot.is-warn { background: #d97706; }

.ops-link-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.ops-link-tag {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  color: #b91c1c;
}

.ops-link-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
}

.ops-link-go {
  border: 0;
  background: transparent;
  color: #b91c1c;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  padding: 0;
}

:global(:root[data-theme='dark']) .ops-fold-section {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .ops-fold-section.is-open {
  border-color: rgba(248, 113, 113, 0.30);
  background: rgba(239, 68, 68, 0.08);
}

:global(:root[data-theme='dark']) .ops-fold-summary,
:global(:root[data-theme='dark']) .ops-link-tag,
:global(:root[data-theme='dark']) .ops-link-go {
  color: #fca5a5;
}

:global(:root[data-theme='dark']) .ops-link-row {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.08);
  color: #f1f5f9;
}

.alert-siting-chip {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
  white-space: nowrap;
}

.alert-siting-chip:hover {
  background: #d97706;
  color: #ffffff;
}

:global(:root[data-theme='dark']) .alert-siting-chip {
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
}

/* ==================== 单站服务能力综合评分榜（默认折叠） ==================== */
.score-rank-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.score-rank-mini-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.055);
}

.score-rank-seg-btn {
  border: 0;
  background: transparent;
  color: var(--text-muted, #64748b);
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  cursor: pointer;
}

.score-rank-seg-btn.is-active {
  background: #ffffff;
  color: var(--accent, #2563eb);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.score-rank-count {
  font-size: 10.5px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.score-rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 224px;
  overflow-y: auto;
}

.score-rank-row {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.56);
  color: var(--text-primary, #0f172a);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background-color 0.14s ease;
}

.score-rank-row:hover {
  border-color: rgba(37, 99, 235, 0.25);
  background: rgba(255, 255, 255, 0.88);
}

.score-rank-row.is-selected {
  border-color: rgba(37, 99, 235, 0.45);
  background: rgba(239, 246, 255, 0.86);
}

.score-rank-idx {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--text-muted, #64748b);
  min-width: 24px;
  font-variant-numeric: tabular-nums;
}

.score-rank-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.score-rank-name {
  font-size: 11.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.score-rank-sub {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.score-rank-val {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-variant-numeric: tabular-nums;
  flex: none;
}

.score-rank-val strong {
  font-size: 12px;
  font-weight: 700;
}

.score-rank-val small {
  font-size: 9.5px;
  font-weight: 700;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.06);
}

.score-rank-val.is-good { color: #15803d; }
.score-rank-val.is-normal { color: #1d4ed8; }
.score-rank-val.is-warn { color: #b45309; }
.score-rank-val.is-danger { color: #b91c1c; }

.score-rank-empty {
  font-size: 11px;
  color: var(--text-muted, #64748b);
  padding: 6px 2px;
}

.score-rank-foot {
  margin: 6px 0 0;
  font-size: 10px;
  color: var(--text-muted, #64748b);
}

:global(:root[data-theme='dark']) .score-rank-mini-seg {
  background: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme='dark']) .score-rank-seg-btn.is-active {
  background: rgba(59, 130, 246, 0.24);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .score-rank-row {
  background: rgba(255, 255, 255, 0.04);
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .score-rank-row:hover {
  border-color: rgba(96, 165, 250, 0.32);
  background: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .score-rank-row.is-selected {
  border-color: rgba(96, 165, 250, 0.5);
  background: rgba(37, 99, 235, 0.18);
}

:global(:root[data-theme='dark']) .score-rank-val.is-good { color: #4ade80; }
:global(:root[data-theme='dark']) .score-rank-val.is-normal { color: #60a5fa; }
:global(:root[data-theme='dark']) .score-rank-val.is-warn { color: #fbbf24; }
:global(:root[data-theme='dark']) .score-rank-val.is-danger { color: #f87171; }
:global(:root[data-theme='dark']) .left-island { --map-station-available: #d91b6b; }
</style>
