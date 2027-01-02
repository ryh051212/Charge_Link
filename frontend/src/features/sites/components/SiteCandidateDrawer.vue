<script setup>
import { computed, ref, watch } from 'vue'
import { usePanelWidthResize } from '../../../shared/composables/usePanelWidthResize.js'
import {
  evaluateCandidateVerification,
  getNextChecklistStatus,
  SITE_CONTOUR_VIEW_MODES,
} from '../models/siteSelection.js'
import { evaluateTargetGapSatisfaction } from '../models/siteActionVerdict.js'
import SiteParamsPanel from './SiteParamsPanel.vue'
import { buildFinancePatchFromSurvey, evaluateGeofence } from '../models/fieldSurveyReflow.js'

// Atlas × Felt 风格「新增选址」右侧极简双页抽屉（336px，top: 72px; right: 58px;）：
// - Tab 1「地区情况」：聚焦当前选中区域实况（片区/地价/面积概览 + 整合式悬停显详情的空间核验条 + 450m 地上/地下可用载体 + 4 芯片踏勘核验）；
// - Tab 2「可建与参数」：集中设置充电站参数（站型等级/枪数/单枪功率）与空间筛选条件（缓冲半径/参考地价上限/既有站避让半径）。
// （24h 负荷与配电/投资图已优化迁至左侧面板微缩图下方；交通微循环与双碳卡片已按要求移除。）

const SHORT_CHECK_LABELS = {
  parking: '停车',
  land: '用地',
  roadAccess: '道路',
  power: '配电',
}

const CHECK_SHORT_TITLES = {
  boundary: '边界',
  remote_sensing_clear: '建筑水体',
  residential_zone: '居住区',
  buildable_contour: '空白轮廓',
  spacing: '既有站距',
  parking_ref: '停车载体',
}

const props = defineProps({
  impact: { type: Object, default: null },
  postImpact: { type: Object, default: null },
  decisionImpact: { type: Object, default: null },
  landMode: { type: String, default: 'coop' },
  checklistOverride: { type: Object, default: null },
  contourRegion: { type: Object, default: null },
  contourViewMode: { type: String, default: 'vector' },
  stationConfig: { type: Object, default: null },
  nearbyCarriers: { type: Object, default: null },
  bufferRadiusM: { type: Number, default: 1000 },
  bufferStationClearanceM: { type: Number, default: 200 },
  maxLandPricePerM2: { type: Number, default: null },
  maxBudgetWan: { type: Number, default: null },
  maxTransformerKva: { type: Number, default: null },
  maxQueueMinutes: { type: Number, default: null },
  sitingMode: { type: String, default: 'capacity_gap' },
  highDemandPercentile: { type: Number, default: 0.75 },
  accessChannel: { type: String, default: 'combined' },
  rejectedCandidates: { type: Array, default: () => [] },
  solverComparison: { type: Object, default: null },
  constraintComparison: { type: Object, default: null },
  isBest: { type: Boolean, default: false },
  stagedCandidateIds: { type: Array, default: () => [] },
  inspectedImpact: { type: Object, default: null },
  plotSurvey: { type: Object, default: null },
  twoStepAccess: { type: Object, default: null },
  activeBlankSpotGridId: { type: String, default: '' },
  candidates: { type: Array, default: () => [] },
  candidateTravelMinutes: { type: Object, default: () => ({}) },
})

const emit = defineEmits([
  'close',
  'clear-inspected-impact',
  'clear-contour-region',
  'change-contour-view-mode',
  'toggle-stage-candidate',
  'remove-custom-candidate',
  'update-checklist',
  'select-station-tier',
  'change-station-config',
  'change-land-mode',
  'change-buffer-radius',
  'change-station-clearance',
  'change-max-land-price',
  'reset-spatial-filters',
  'change-max-budget-wan',
  'change-max-transformer-kva',
  'change-max-queue-minutes',
  'reset-solver-constraints',
  'change-siting-mode',
  'change-high-demand-percentile',
  'change-access-channel',
  'open-3d-preview',
  'focus-location',
  'focus-nearest-substation',
  'apply-plot-survey',
  'select-candidate',
])

const drawerTab = ref('area') // 'area' | 'params'
const hoveredCheckKey = ref('')

const {
  isResizing,
  panelStyle: drawerStyle,
  startWidthResize,
  resetWidth,
} = usePanelWidthResize({
  defaultWidth: 336,
  minWidth: 308,
  maxWidth: 448,
  edge: 'left',
})

function openTab(tabKey) {
  if (tabKey === 'area' || tabKey === 'params') {
    drawerTab.value = tabKey
  }
}

defineExpose({ openTab })

const candidate = computed(() => props.impact?.candidate || null)
const targetGap = computed(() => {
  const cur = candidate.value
  if (!cur) return null
  return evaluateTargetGapSatisfaction({
    candidate: cur,
    activeGridId: props.activeBlankSpotGridId,
    twoStepAccess: props.twoStepAccess,
    travelMinutesByGrid: props.candidateTravelMinutes?.[cur.id] || null,
    stationConfig: props.stationConfig,
  })
})
// 可覆盖目标缺口格的其他落点（按 10 分钟车程排序）
const matchingSpots = computed(() => {
  const cur = candidate.value
  const gid = targetGap.value?.targetGridId || cur?.gridId
  if (!gid || !Array.isArray(props.candidates) || props.candidates.length === 0) return []
  const travel = props.candidateTravelMinutes || {}
  return props.candidates
    .filter(c => c && c.feasible !== false)
    .map(c => {
      const mins = travel?.[c.id]?.[gid]
      const validMin = typeof mins === 'number' && Number.isFinite(mins) && mins >= 0 && mins <= 10
      const direct = c.gridId === gid
      if (!validMin && !direct) return null
      return { cand: c, mins: validMin ? mins : 0 }
    })
    .filter(Boolean)
    .sort((a, b) => a.mins - b.mins || a.cand.id.localeCompare(b.cand.id))
    .slice(0, 5)
})
const cleanCandidateTitle = computed(() => {
  const raw = String(candidate.value?.shortName || candidate.value?.name || '').trim()
  return raw.replace(/^候选\s*[A-Za-z0-9]+\s*[·•\-]\s*/, '') || raw
})
const isCustom = computed(() => candidate.value?.sourceType === 'custom_map_pick')
const isBlocked = computed(() => candidate.value?.feasible === false)
const isInStagedPlan = computed(() => Boolean(
  candidate.value && Array.isArray(props.stagedCandidateIds) && props.stagedCandidateIds.includes(candidate.value.id),
))
const showingRegion = computed(() => Boolean(props.contourRegion))
const loadEcon = computed(() => props.postImpact?.loadEcon || null)
// 方案 A · 均衡折叠型：三条标准详述、投资地价、变电站配电默认折叠，切换候选点时自动收起。
const checksDetailOpen = ref(false)
const costCardOpen = ref(false)
const powerCardOpen = ref(false)
watch(() => candidate.value?.id || '', () => {
  checksDetailOpen.value = false
  costCardOpen.value = false
  powerCardOpen.value = false
})

// N6 外业踏勘栏：默认折叠，仅当存在匹配踏勘记录时渲染，无匹配不占版面
const plotSurveyOpen = ref(false)
watch(() => candidate.value?.id || '', () => {
  plotSurveyOpen.value = false
})
const plotSurveyData = computed(() => props.plotSurvey?.plot_survey || {})
const plotGeofence = computed(() => evaluateGeofence(props.plotSurvey?.gps_offset_m))
const plotGeofenceBadge = computed(() => {
  const geo = plotGeofence.value
  if (geo.exceeded) return '超 25m'
  return geo.label === '围栏内' ? '围栏内' : geo.label
})
const plotDifficultyLabels = { low: '低', medium: '中', high: '高' }

function formatPlotMeasure(value, unit = '') {
  if (value === null || value === undefined || value === '') return '—'
  return unit ? `${value}${unit}` : String(value)
}

const plotUpgradeText = computed(() => {
  const plot = plotSurveyData.value || {}
  const parts = []
  const difficulty = plot.grid_upgrade_difficulty
  if (difficulty !== null && difficulty !== undefined && String(difficulty).trim()) {
    const raw = String(difficulty).trim()
    parts.push(plotDifficultyLabels[raw.toLowerCase()] || raw)
  }
  const extraWan = plot.grid_upgrade_extra_wan
  if (extraWan !== null && extraWan !== undefined && extraWan !== '') {
    parts.push(`${extraWan} 万元`)
  }
  return parts.join(' · ') || '—'
})

const plotBaysText = computed(() => {
  const plot = plotSurveyData.value || {}
  const dc = formatPlotMeasure(plot.est_dc_bays)
  const ac = formatPlotMeasure(plot.est_ac_bays)
  if (dc === '—' && ac === '—') return '—'
  return `快 ${dc} · 慢 ${ac}`
})

const plotPropertyText = computed(() => {
  const plot = plotSurveyData.value || {}
  const parts = []
  for (const raw of [plot.property_type, plot.property_coop]) {
    if (raw !== null && raw !== undefined && String(raw).trim()) {
      parts.push(String(raw).trim())
    }
  }
  return parts.join(' · ') || '—'
})

const plotRisksText = computed(() => {
  const risks = plotSurveyData.value?.site_risks
  if (Array.isArray(risks)) {
    const list = risks.map(item => String(item ?? '').trim()).filter(Boolean)
    return list.join('、') || '—'
  }
  if (typeof risks === 'string' && risks.trim()) return risks.trim()
  return '—'
})

function applyPlotSurvey() {
  if (!props.plotSurvey) return
  emit('apply-plot-survey', {
    survey: props.plotSurvey,
    patch: buildFinancePatchFromSurvey(props.plotSurvey),
  })
}

/** 将变电站原始名称拆分为主标题与位置副标，避免括号套括号在窄抽屉内挤压排版。 */
function formatSubstationDisplay(nearestSub, gridId) {
  if (!nearestSub?.name) {
    return {
      feedTitle: `${gridId} 10kV`,
      feedLocation: '片区配网参考接入',
      feedTooltip: '点击飞至周边 10kV 变电站位置',
    }
  }
  const rawName = String(nearestSub.name).trim()
  const parenMatch = rawName.match(/^(.+?)\s*[（(](.+)[）)]$/)
  if (parenMatch) {
    const baseTitle = parenMatch[1].trim()
    const rawRoad = parenMatch[2].trim()
    // 把 "镜水路(82m)" 格式化为 "近镜水路 · 82m"，消除嵌套括号
    const roadDistMatch = rawRoad.match(/^(.+?)\(([^)]+)\)$/)
    const cleanLocation = roadDistMatch
      ? `近${roadDistMatch[1].trim()} · ${roadDistMatch[2].trim()}`
      : `近${rawRoad}`
    return {
      feedTitle: baseTitle,
      feedLocation: cleanLocation,
      feedTooltip: `${rawName}（直线约 ${nearestSub.distKm}km），点击飞至变电站位置`,
    }
  }
  const kvHint = nearestSub.voltageKv ? `${nearestSub.voltageKv}kV 上级变电站` : '10kV 接入变电站'
  return {
    feedTitle: rawName,
    feedLocation: kvHint,
    feedTooltip: `${rawName}（直线约 ${nearestSub.distKm}km），点击飞至变电站位置`,
  }
}

const substationSummary = computed(() => {
  const kva = loadEcon.value?.transformerKva || props.stationConfig?.transformerKva || 800
  const peakPct = typeof loadEcon.value?.peakTransformerLoadPct === 'number'
    ? loadEcon.value.peakTransformerLoadPct
    : null
  const gridId = candidate.value?.gridId || '魏都片区'
  let marginText = '裕度充足，可常规报装'
  let marginTone = 'is-emerald'
  if (peakPct !== null) {
    if (peakPct >= 85) {
      marginText = '高峰超 85% 警戒线，建议专线增容'
      marginTone = 'is-amber'
    } else if (peakPct >= 70) {
      marginText = '负荷适中，接近警戒需核查余量'
      marginTone = 'is-blue'
    }
  }
  const nearestSub = props.decisionImpact?.nearestSubstation || null
  const { feedTitle, feedLocation, feedTooltip } = formatSubstationDisplay(nearestSub, gridId)
  return {
    kva,
    peakPctValue: peakPct ?? 0,
    peakPct: peakPct !== null ? `${peakPct}%` : '待测算',
    feedTitle,
    feedLocation,
    feedTooltip,
    distLabel: nearestSub ? `${nearestSub.distKm} km` : (candidate.value?.snapDistM != null ? `${candidate.value.snapDistM} m` : '近接'),
    marginText,
    marginTone,
  }
})

const costVisual = computed(() => {
  const equip = loadEcon.value?.equipmentCostWan ?? 0
  const land = loadEcon.value?.landCostWan ?? 0
  const total = loadEcon.value?.totalInvestWan ?? 0
  const equipPct = total > 0 ? Math.round((equip / total) * 100) : 75
  const landPct = Math.max(0, 100 - equipPct)
  const price = candidate.value?.estimatedLandPricePerM2
  // 魏都区常见参考地价区间 1200 ~ 3600 元/㎡ 映射标尺位置
  const priceMarkerPct = typeof price === 'number'
    ? Math.max(6, Math.min(94, Math.round(((price - 1200) / 2400) * 100)))
    : 45
  return {
    equip,
    land,
    total,
    equipPct,
    landPct,
    price,
    priceMarkerPct,
  }
})

// 整合空间核验条目（优先使用实时缓冲判别 checks；预设候选自动汇总关键空间事实，供 hover 查看完整说明）
const consolidatedChecks = computed(() => {
  const raw = candidate.value?.feasibilityChecks || []
  if (raw.length > 0) {
    return raw.map(ck => ({
      key: ck.key,
      shortLabel: CHECK_SHORT_TITLES[ck.key] || ck.label,
      label: ck.label,
      passed: ck.passed,
      isSoft: Boolean(ck.isSoft),
      detail: ck.detail,
    }))
  }
  const cand = candidate.value
  if (!cand) return []
  return [
    {
      key: 'boundary',
      shortLabel: '研究区内',
      label: '行政区划核验',
      passed: true,
      isSoft: false,
      detail: `位于许昌市魏都区 ${cand.zoneCode || '研究区'}（网格 ${cand.gridId || '—'}），在有效规划范围内。`,
    },
    {
      key: 'road',
      shortLabel: '道路接入',
      label: '道路开口可达',
      passed: true,
      isSoft: false,
      detail: cand.snappedRoadName
        ? `邻近普通道路「${cand.snappedRoadName}」，接入距离约 ${cand.snapDistM ?? 0} m（避开高速主线）。`
        : `距可接入普通道路约 ${cand.snapDistM ?? 0} m，具备进出站通道条件。`,
    },
    {
      key: 'spacing',
      shortLabel: '既有站距',
      label: '既有站防重避让',
      passed: true,
      isSoft: false,
      detail: cand.nearestExistingStation
        ? `距最近既有公开充电站「${cand.nearestExistingStation.name}」约 ${cand.nearestExistingStation.distM} m。`
        : '周边无紧邻既有公开充电站冲突。',
    },
  ]
})

const checkPassStats = computed(() => {
  const list = consolidatedChecks.value
  const passed = list.filter(c => c.passed).length
  const hasHardFail = list.some(c => !c.isSoft && !c.passed)
  return {
    total: list.length,
    passed,
    hasHardFail,
    summaryText: hasHardFail ? `${passed}/${list.length} 项通过` : `${passed}/${list.length} 全部通过`,
  }
})

const hoveredCheckItem = computed(() => (
  consolidatedChecks.value.find(c => c.key === hoveredCheckKey.value) || null
))

const verification = computed(() => (
  candidate.value
    ? evaluateCandidateVerification(candidate.value, props.checklistOverride)
    : null
))

function cycleDimension(dimKey) {
  if (!candidate.value || !verification.value) return
  const current = verification.value.checklist?.[dimKey] || 'pending'
  emit('update-checklist', {
    candidateId: candidate.value.id,
    dimensionKey: dimKey,
    nextStatus: getNextChecklistStatus(current),
  })
}

function formatLandUseLabel(raw) {
  if (!raw) return '综合用地'
  if (typeof raw === 'object') {
    return raw.label || raw.name || '综合用地'
  }
  const text = String(raw).trim()
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      return parsed?.label || parsed?.name || '综合用地'
    } catch {
      return '综合用地'
    }
  }
  return text || '综合用地'
}

const regionLandUseLabel = computed(() => formatLandUseLabel(props.contourRegion?.landUseContext))
const candidateLandUseLabel = computed(() => formatLandUseLabel(candidate.value?.landUseContext))

const candidateNearestStation = computed(() => {
  const c = candidate.value
  if (!c) return { name: '', distM: null }
  const name = c.nearestExistingStation?.name || c.nearestStationName || ''
  const distM = c.nearestExistingStation?.distM ?? c.nearestStationDistM ?? null
  return { name, distM }
})

function formatImpactNumber(val, digits = 1, fallback = '—') {
  return typeof val === 'number' && Number.isFinite(val) ? val.toFixed(digits) : fallback
}

watch(
  () => candidate.value?.id || '',
  () => {
    hoveredCheckKey.value = ''
  },
)

const regionCoordText = computed(() => {
  const c = props.contourRegion?.centerWgs84
  if (!Array.isArray(c) || c.length < 2) return '—'
  return `${Number(c[0]).toFixed(5)}°E, ${Number(c[1]).toFixed(5)}°N`
})
</script>

<template>
  <aside
    v-if="props.inspectedImpact || showingRegion || candidate"
    class="site-drawer"
    :class="{
      'is-resizing': isResizing,
      'is-region': showingRegion,
      'is-blocked': !showingRegion && isBlocked,
    }"
    :style="drawerStyle"
    :aria-label="showingRegion ? '可建设轮廓地块详情' : '选址地区情况与建站参数'"
  >
    <div
      class="drawer-width-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整右侧抽屉宽度，双击恢复默认"
      title="拖动调整抽屉宽度（双击恢复默认）"
      @pointerdown="startWidthResize"
      @dblclick="resetWidth"
    ></div>

    <!-- 分支 0：点击底部对比图受影响站点/区域时，暂时占用右侧抽屉位置展示建前/建后服务影响（底部面板收起或点 × 时同步关闭） -->
    <template v-if="props.inspectedImpact">
      <header class="drawer-head">
        <div class="drawer-identity">
          <div class="drawer-title-row">
            <span class="badge-chip" :class="props.inspectedImpact.type === 'station' ? 'is-emerald' : 'is-blue'">
              {{ props.inspectedImpact.type === 'station' ? '受分流老站' : '服务区域' }}
            </span>
            <strong class="drawer-name">{{ props.inspectedImpact.title }}</strong>
          </div>
          <p class="drawer-sub">{{ props.inspectedImpact.subtitle }}</p>
        </div>
        <div class="drawer-head-actions">
          <button
            v-if="props.inspectedImpact.coordinates"
            type="button"
            class="drawer-3d-btn"
            title="定位到大地图查看"
            @click="emit('focus-location', { coordinates: props.inspectedImpact.coordinates, zoom: props.inspectedImpact.type === 'station' ? 16.5 : 16.2 })"
          >
            定位
          </button>
          <button
            type="button"
            class="drawer-close-btn"
            title="关闭并返回"
            aria-label="关闭建前建后服务影响面板"
            @click="emit('clear-inspected-impact')"
          >
            ×
          </button>
        </div>
      </header>

      <div class="drawer-scroll">
        <!-- 站点影响：负荷率、排队时间、拥挤状态（不涉及既有站物理枪数变化） -->
        <template v-if="props.inspectedImpact.type === 'station'">
          <section class="compact-card visual-card">
            <div class="card-head-row">
              <span class="card-title">站点负荷率变化</span>
              <span class="load-pill is-emerald">降低 -{{ formatImpactNumber(props.inspectedImpact.loadDropPct) }}%</span>
            </div>
            <div class="imp-compare-row">
              <div class="imp-val-box">
                <small>建前估算负荷</small>
                <span class="imp-before">{{ formatImpactNumber(props.inspectedImpact.beforeLoadPct) }}%</span>
                <em class="imp-state">{{ props.inspectedImpact.beforeLoadState }}</em>
              </div>
              <span class="imp-arrow">→</span>
              <div class="imp-val-box is-after">
                <small>建后估算负荷</small>
                <strong class="imp-after">{{ formatImpactNumber(props.inspectedImpact.afterLoadPct) }}%</strong>
                <em class="imp-state is-after">{{ props.inspectedImpact.afterLoadState }}</em>
              </div>
            </div>
            <div class="imp-bar-stack" aria-hidden="true">
              <div class="imp-bar-line">
                <span>建前</span>
                <div class="imp-track"><i class="imp-fill is-before" :style="{ width: `${Math.min(100, Number(props.inspectedImpact.beforeLoadPct) || 0)}%` }"></i></div>
              </div>
              <div class="imp-bar-line">
                <span>建后</span>
                <div class="imp-track"><i class="imp-fill is-after" :style="{ width: `${Math.min(100, Number(props.inspectedImpact.afterLoadPct) || 0)}%` }"></i></div>
              </div>
            </div>
          </section>

          <section class="compact-card visual-card">
            <div class="card-head-row">
              <span class="card-title">高峰预计排队时长</span>
              <span class="load-pill is-blue">
                {{ typeof props.inspectedImpact.queueDropMin === 'number' && Number.isFinite(props.inspectedImpact.queueDropMin) ? `缩短 -${props.inspectedImpact.queueDropMin.toFixed(1)} 分` : '排队待测算' }}
              </span>
            </div>
            <div class="imp-compare-row">
              <div class="imp-val-box">
                <small>建前排队</small>
                <span class="imp-before">{{ typeof props.inspectedImpact.beforeQueueMin === 'number' && Number.isFinite(props.inspectedImpact.beforeQueueMin) ? `${props.inspectedImpact.beforeQueueMin.toFixed(1)} 分` : '—' }}</span>
              </div>
              <span class="imp-arrow">→</span>
              <div class="imp-val-box is-after">
                <small>建后排队</small>
                <strong class="imp-after">{{ typeof props.inspectedImpact.afterQueueMin === 'number' && Number.isFinite(props.inspectedImpact.afterQueueMin) ? `${props.inspectedImpact.afterQueueMin.toFixed(1)} 分` : '—' }}</strong>
              </div>
            </div>
            <p class="imp-note">
              {{ props.inspectedImpact.overloadRelieved ? '✓ 建后负荷回落至 80% 安全线以下，高峰过载排队明显缓解。' : '新建站分流部分到站车流，缩短该站高峰等待时间（既有站物理枪数不变）。' }}
            </p>
          </section>
        </template>

        <!-- 服务区域影响：10 分钟车程可达性与周边站排队缓解 -->
        <template v-else>
          <section class="compact-card visual-card">
            <div class="card-head-row">
              <span class="card-title">10 分钟车程可达性</span>
              <span class="load-pill" :class="props.inspectedImpact.badgeTone">
                {{ props.inspectedImpact.badge }}
              </span>
            </div>
            <div class="imp-compare-row">
              <div class="imp-val-box">
                <small>建前最近车程</small>
                <span class="imp-before">{{ props.inspectedImpact.beforeMinutes }}</span>
                <em class="imp-state">{{ props.inspectedImpact.beforeState }}</em>
              </div>
              <span class="imp-arrow">→</span>
              <div class="imp-val-box is-after">
                <small>建后最近车程</small>
                <strong class="imp-after">{{ props.inspectedImpact.afterMinutes }}</strong>
                <em class="imp-state" :class="{ 'is-after': props.inspectedImpact.newlyCovered || props.inspectedImpact.timeDrop >= 0.4 }">
                  {{ props.inspectedImpact.afterState }}
                </em>
              </div>
            </div>
          </section>

          <section class="compact-card visual-card">
            <div class="card-head-row">
              <span class="card-title">周边站点排队缓解参考</span>
              <span class="load-pill is-blue">{{ props.inspectedImpact.relievedStationCount }} 座老站受惠</span>
            </div>
            <p class="imp-note">
              <template v-if="props.inspectedImpact.relievedStationCount > 0">
                本方案同步分流周边 {{ props.inspectedImpact.relievedStationCount }} 座既有充电站，高峰排队最多缩短 <strong>{{ props.inspectedImpact.maxQueueDropMin.toFixed(1) }} 分</strong>。
              </template>
              <template v-else>
                该区域周边暂无可分流的高负载老站，主要受益于新建站带来的就近充电车程缩短。
              </template>
            </p>
          </section>
        </template>
      </div>
    </template>

    <!-- 分支 1：点击地图具体蓝色可建地块轮廓详情 -->
    <template v-else-if="showingRegion">
      <header class="drawer-head">
        <div class="drawer-identity">
          <div class="drawer-title-row">
            <span class="badge-chip is-emerald">{{ props.contourRegion.label }}</span>
            <span class="dom-badge">{{ props.contourRegion.gridId || '魏都全区' }}</span>
          </div>
          <p class="drawer-sub">
            {{ props.contourRegion.fitsStationArea ? '满足建设面积' : '面积偏紧' }}
            <template v-if="props.contourRegion.costPerformanceLabel"> · {{ props.contourRegion.costPerformanceLabel }}</template>
          </p>
        </div>
        <div class="drawer-head-actions">
          <button
            v-if="props.contourRegion?.centerWgs84"
            type="button"
            class="drawer-3d-btn"
            title="打开局部 1km 3D 实景踏勘与拟建站预览"
            @click="emit('open-3d-preview')"
          >
            3D 踏勘
          </button>
          <button type="button" class="drawer-close-btn" aria-label="关闭轮廓详情" @click="emit('close')">×</button>
        </div>
      </header>

      <div class="drawer-scroll">
        <div class="area-summary-strip">
          <div class="as-cell">
            <span>参考地价</span>
            <strong class="is-emerald">
              {{ props.contourRegion.estimatedLandPricePerM2 != null ? `¥${props.contourRegion.estimatedLandPricePerM2.toLocaleString()}/㎡` : '—' }}
            </strong>
          </div>
          <div class="as-cell">
            <span>轮廓面积</span>
            <strong class="is-blue">{{ props.contourRegion.areaWanM2 }} 万㎡</strong>
          </div>
          <div class="as-cell">
            <span>周边用地</span>
            <strong>{{ regionLandUseLabel }}</strong>
          </div>
        </div>

        <section class="compact-card">
          <div class="detail-list">
            <div class="detail-row">
              <span class="detail-k">位置 / 网格</span>
              <span class="detail-v">{{ props.contourRegion.zoneCode }} · {{ props.contourRegion.gridId || '—' }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-k">中心坐标</span>
              <span class="detail-v">{{ regionCoordText }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-k">接入道路</span>
              <span class="detail-v">
                {{ props.contourRegion.snappedRoadName || '普通道路' }}
                <template v-if="props.contourRegion.roadDistM != null">（约 {{ props.contourRegion.roadDistM }}m）</template>
              </span>
            </div>
            <div class="detail-row">
              <span class="detail-k">最近既有站</span>
              <span class="detail-v">
                {{ props.contourRegion.nearestStationName || '—' }}
                <template v-if="props.contourRegion.nearestStationDistM != null">（{{ props.contourRegion.nearestStationDistM }}m）</template>
              </span>
            </div>
            <div class="detail-row">
              <span class="detail-k">地块停车</span>
              <span class="detail-v">{{ props.contourRegion.nearbyParkingName || '无现成公共停车场' }}</span>
            </div>
          </div>
        </section>

        <div class="action-row">
          <button type="button" class="primary-cta" @click="emit('clear-contour-region')">返回当前选址地区</button>
        </div>
      </div>
    </template>

    <!-- 分支 2：候选场地 / 缓冲区 P1 双页抽屉 -->
    <template v-else>
      <header class="drawer-head">
        <div class="drawer-identity">
          <div class="drawer-title-row">
            <span class="badge-chip" :class="isBlocked ? 'is-red' : ((isInStagedPlan || isCustom) ? 'is-emerald' : 'is-blue')">
              {{ candidate.code }}
            </span>
            <strong class="drawer-title" :title="candidate.name">
              {{ cleanCandidateTitle }}
            </strong>
            <span v-if="isInStagedPlan" class="staged-header-pill" title="已高亮存入当前方案，可在方案库主动保存">
              ✓ 已入方案
            </span>
          </div>
          <p class="drawer-sub">
            {{ isBlocked ? '暂不可建设' : (isCustom ? `缓冲可建 · ${candidate.searchRadiusM || props.bufferRadiusM}m` : (candidate.sourceType === 'amap_parking_poi' ? '公共停车场候选' : '可建候选场地')) }}
            <template v-if="!isBlocked && Number.isFinite(candidate.score) && candidate.score > 0"> · 综合 {{ candidate.score.toFixed(1) }} 分</template>
            <template v-if="props.isBest && !isBlocked"> · ★ 优选推荐</template>
          </p>
        </div>
        <div class="drawer-head-actions">
          <button type="button" class="drawer-close-btn" aria-label="关闭候选详情抽屉" @click="emit('close')">×</button>
        </div>
      </header>

      <!-- 双页签：地区情况 | 可建与参数 -->
      <div class="drawer-tabs" role="tablist" aria-label="选址抽屉分页">
        <button
          type="button"
          role="tab"
          class="drawer-tab-btn"
          :class="{ 'is-active': drawerTab === 'area' }"
          :aria-selected="drawerTab === 'area'"
          @click="drawerTab = 'area'"
        >
          地区情况
        </button>
        <button
          type="button"
          role="tab"
          class="drawer-tab-btn"
          :class="{ 'is-active': drawerTab === 'params' }"
          :aria-selected="drawerTab === 'params'"
          @click="drawerTab = 'params'"
        >
          可建与参数
        </button>
      </div>

      <!-- Tab 1（方案 A · 均衡折叠型）：1 张紧凑目标缺口主卡 + 2 张默认折叠 1 行摘要卡 + 固定吸底操作栏 -->
      <div v-if="drawerTab === 'area'" class="drawer-scroll">
        <!-- 1. 紧凑目标缺口主卡（常驻展开） -->
        <section
          v-if="targetGap"
          class="compact-card opt-a-gap-card"
          :class="{ 'is-satisfied': targetGap.allSatisfied }"
          aria-label="目标缺口与满足条件"
        >
          <div class="opt-a-head">
            <span class="ops-site-left">
              <span
                class="ops-site-dot"
                :style="{
                  background: targetGap.allSatisfied ? '#10b981' : (targetGap.gClass === 'G1' ? '#ea580c' : (targetGap.gClass === 'G2' ? '#f59e0b' : '#94a3b8')),
                }"
                aria-hidden="true"
              ></span>
              <span class="card-title">
                <template v-if="targetGap.targetGridId">目标 {{ targetGap.targetGridId }} · </template>
                <template v-if="targetGap.gapTotal != null">缺 {{ targetGap.gapTotal.toFixed(1) }} 辆</template>
                <template v-else>缺口待核</template>
              </span>
            </span>
            <span class="load-pill is-ops-boost" :class="{ 'is-ok': targetGap.allSatisfied }">{{ targetGap.gLabel }}</span>
          </div>

          <p v-if="targetGap.isRadiated" class="opt-a-sub">
            落点 {{ targetGap.ownGridId }}<template v-if="targetGap.targetMinutes != null"> · {{ targetGap.targetMinutes.toFixed(1) }} 分辐射</template>
          </p>

          <!-- 紧凑 3 格核心数字 -->
          <div class="opt-a-grid-3">
            <div class="ob-cell is-compact">
              <small>需 / 供</small>
              <strong class="is-neutral">
                {{ targetGap.demandVehicles != null ? targetGap.demandVehicles.toFixed(1) : '—' }}/{{ targetGap.servedVehicles != null ? targetGap.servedVehicles.toFixed(1) : '—' }}
              </strong>
            </div>
            <div class="ob-cell is-compact">
              <small>快充缺</small>
              <strong :class="targetGap.remDc != null ? (targetGap.remDc > 0.05 ? 'is-bad' : 'is-ok') : ''">
                {{ targetGap.gapDc != null ? targetGap.gapDc.toFixed(1) : '—' }}
              </strong>
            </div>
            <div class="ob-cell is-compact">
              <small>慢充缺</small>
              <strong :class="targetGap.remAc != null ? (targetGap.remAc > 0.05 ? 'is-bad' : 'is-ok') : ''">
                {{ targetGap.gapAc != null ? targetGap.gapAc.toFixed(1) : '—' }}
              </strong>
            </div>
          </div>

          <!-- 闭合进度条 + 轻文字调参链接 -->
          <div v-if="targetGap.closurePct != null" class="tg-progress-wrap">
            <div class="tg-progress-meta">
              <span>闭合 {{ targetGap.closurePct }}%<template v-if="targetGap.coverageAfterPct != null"> · 覆盖 {{ targetGap.coverageAfterPct }}%</template></span>
              <button type="button" class="opt-a-link-btn" @click="openTab('params')">调参数 →</button>
            </div>
            <div class="tg-progress-track">
              <div
                class="tg-progress-fill"
                :class="{ 'is-ok': targetGap.allSatisfied }"
                :style="{ width: `${targetGap.closurePct}%` }"
              ></div>
            </div>
          </div>

          <!-- 1 行三标准胶囊（点击展开详述） -->
          <button
            type="button"
            class="opt-a-checks-bar"
            :aria-expanded="checksDetailOpen"
            @click="checksDetailOpen = !checksDetailOpen"
          >
            <span class="opt-a-pills">
              <span
                v-for="chk in targetGap.checks"
                :key="chk.key"
                class="opt-a-pill"
                :class="`is-${chk.status}`"
              >
                {{ chk.status === 'ok' ? '✓' : (chk.status === 'warn' ? '!' : '?') }} {{ chk.key === 'total_gap' ? '总缺口' : (chk.key === 'channel_match' ? '快慢充' : '配变') }}
              </span>
            </span>
            <span class="opt-a-fold-hint">{{ checksDetailOpen ? '收起' : '详述 ▾' }}</span>
          </button>

          <div v-if="checksDetailOpen" class="tg-check-list opt-a-check-detail">
            <div
              v-for="chk in targetGap.checks"
              :key="chk.key"
              class="tg-check-row"
              :class="`is-${chk.status}`"
            >
              <span class="tg-check-icon" aria-hidden="true">{{ chk.status === 'ok' ? '✓' : (chk.status === 'warn' ? '!' : '?') }}</span>
              <span class="tg-check-text"><strong>{{ chk.label }}</strong> · {{ chk.detail }}</span>
            </div>
          </div>

          <!-- 横向可选落点切换（仅 ≥2 处可达落点时显示，并入主卡省空间） -->
          <div v-if="matchingSpots.length > 1" class="opt-a-spot-row" aria-label="同格可选落点">
            <span class="opt-a-spot-label">切换：</span>
            <div class="opt-a-spot-chips">
              <button
                v-for="item in matchingSpots"
                :key="item.cand.id"
                type="button"
                class="opt-a-spot-chip"
                :class="{ 'is-active': candidate?.id === item.cand.id }"
                :title="item.cand.shortName || item.cand.name || item.cand.id"
                @click="emit('select-candidate', item.cand)"
              >
                {{ String(item.cand.code || item.cand.id).replace(/^S/i, '') }} · {{ item.mins > 0 ? `${item.mins.toFixed(1)}分` : '本格' }}
              </button>
            </div>
          </div>
        </section>

        <!-- 2. 投资与地价（默认折叠 1 行摘要卡，点击展开原有比例条与地价标尺） -->
        <section class="compact-card opt-a-fold-card" :class="{ 'is-open': costCardOpen }" aria-label="地价与建站成本">
          <button
            type="button"
            class="opt-a-fold-toggle"
            :aria-expanded="costCardOpen"
            @click="costCardOpen = !costCardOpen"
          >
            <span class="card-title-with-ico">
              <span class="felt-ico-badge is-emerald" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M2.5 13.5h11M4 13.5V5.2l4-2.4 4 2.4v8.3M6.5 8h3M6.5 10.5h3" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="card-title">投资与地价</span>
            </span>
            <span class="opt-a-fold-summary">
              <span>{{ costVisual.total || '—' }}万 · {{ costVisual.price != null ? `¥${costVisual.price.toLocaleString()}/㎡` : '—' }}</span>
              <svg class="ops-site-chevron" :class="{ 'is-open': costCardOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          </button>

          <div v-if="costCardOpen" class="opt-a-fold-body">
            <div class="hero-metric-row">
              <div class="hm-primary">
                <span class="hm-label">静态总投资</span>
                <strong class="hm-value">{{ costVisual.total || '—' }} <em>万</em></strong>
              </div>
              <div class="hm-secondary">
                <span class="hm-label">参考地价</span>
                <strong class="hm-price">
                  {{ costVisual.price != null ? `¥${costVisual.price.toLocaleString()}/㎡` : '—' }}
                </strong>
              </div>
            </div>

            <div class="stacked-cost-block">
              <div class="stacked-bar" aria-hidden="true">
                <span class="sb-equip" :style="{ width: `${costVisual.equipPct}%` }"></span>
                <span class="sb-land" :style="{ width: `${costVisual.landPct}%` }"></span>
              </div>
              <div class="stacked-legend">
                <span><i class="dot is-equip"></i>设备 {{ costVisual.equip }}万 ({{ costVisual.equipPct }}%)</span>
                <span><i class="dot is-land"></i>用地 {{ costVisual.land }}万 ({{ costVisual.landPct }}%)</span>
              </div>
            </div>

            <div class="land-ruler-block">
              <div class="lr-head">
                <span>区域地价分位</span>
                <span class="lr-badge">{{ candidate.costPerformanceLabel || '性价比适中' }}</span>
              </div>
              <div class="lr-track" aria-hidden="true">
                <span class="lr-marker" :style="{ left: `${costVisual.priceMarkerPct}%` }"></span>
              </div>
              <div class="lr-ticks">
                <span>低价 ¥1.2k</span>
                <span>中位 ¥2.4k</span>
                <span>高价 ¥3.6k+</span>
              </div>
            </div>
          </div>
        </section>

        <!-- 3. 变电站与配电（默认折叠 1 行摘要卡，点击展开原有供电拓扑与警戒条） -->
        <section class="compact-card opt-a-fold-card" :class="{ 'is-open': powerCardOpen }" aria-label="周围变电站与配电条件">
          <button
            type="button"
            class="opt-a-fold-toggle"
            :aria-expanded="powerCardOpen"
            @click="powerCardOpen = !powerCardOpen"
          >
            <span class="card-title-with-ico">
              <span class="felt-ico-badge is-blue" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M9 1.8 3.8 9h4l-.8 5.2L12.2 7h-4L9 1.8Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
                </svg>
              </span>
              <span class="card-title">变电站与配电</span>
            </span>
            <span class="opt-a-fold-summary">
              <span>{{ substationSummary.distLabel }} · 峰值 {{ substationSummary.peakPct }}</span>
              <svg class="ops-site-chevron" :class="{ 'is-open': powerCardOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          </button>

          <div v-if="powerCardOpen" class="opt-a-fold-body">
            <div class="power-topo" aria-label="配电接入拓扑">
              <button
                type="button"
                class="pt-source-card is-clickable"
                :title="substationSummary.feedTooltip"
                @click="candidate?.coordinates && emit('focus-nearest-substation', candidate.coordinates)"
              >
                <span class="pt-ico is-slate" aria-hidden="true">
                  <svg viewBox="0 0 14 14" width="12" height="12" fill="none">
                    <path d="M7 1.8v10.4M4 4.5h6M3.2 7.5h7.6M4.8 12.2 7 9.5l2.2 2.7" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
                <span class="pt-source-main">
                  <span class="pt-source-top">
                    <span class="pt-k">10kV 配网</span>
                    <span class="pt-source-sep" aria-hidden="true">·</span>
                    <span class="pt-source-sub">{{ substationSummary.feedLocation }}</span>
                  </span>
                  <strong class="pt-source-title">{{ substationSummary.feedTitle }}</strong>
                </span>
                <span class="pt-dist-chip">
                  <span>{{ substationSummary.distLabel }}</span>
                  <svg viewBox="0 0 12 12" width="10" height="10" fill="none" aria-hidden="true">
                    <path d="M3.5 8.5 8.5 3.5M4.5 3.5h4v4" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                </span>
              </button>

              <div class="pt-feed-row" aria-hidden="true">
                <div class="pt-feed-stem">
                  <i class="pt-v-line"></i>
                  <span class="pt-feed-tag">10kV 专线</span>
                </div>
                <div></div>
                <div></div>
              </div>

              <div class="pt-stage-row">
                <button
                  type="button"
                  class="pt-node is-center is-clickable"
                  title="点击飞至拟建充电站与箱变选址点"
                  @click="candidate?.coordinates && emit('focus-location', { coordinates: candidate.coordinates, zoom: 16.8 })"
                >
                  <span class="pt-node-head">
                    <span class="pt-ico is-blue" aria-hidden="true">
                      <svg viewBox="0 0 14 14" width="11" height="11" fill="none">
                        <rect x="2.2" y="3" width="9.6" height="8" rx="1.8" stroke="currentColor" stroke-width="1.25" />
                        <path d="M7.5 4.8 5.4 7.4h2L6.6 9.6l2.1-2.6h-2l.8-2.2Z" fill="currentColor" />
                      </svg>
                    </span>
                    <span class="pt-k">拟配箱变</span>
                  </span>
                  <strong>{{ substationSummary.kva }} kVA</strong>
                </button>

                <div class="pt-link" aria-hidden="true">
                  <i class="pt-line"></i>
                </div>

                <button
                  type="button"
                  class="pt-node is-clickable"
                  title="点击飞至拟建充电终端位置"
                  @click="candidate?.coordinates && emit('focus-location', { coordinates: candidate.coordinates, zoom: 16.8 })"
                >
                  <span class="pt-node-head">
                    <span class="pt-ico is-emerald" aria-hidden="true">
                      <svg viewBox="0 0 14 14" width="11" height="11" fill="none">
                        <rect x="3.5" y="2.2" width="5.2" height="9.6" rx="1.4" stroke="currentColor" stroke-width="1.25" />
                        <path d="M8.7 5.2h1.3a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H8.7" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
                      </svg>
                    </span>
                    <span class="pt-k">终端配置</span>
                  </span>
                  <strong>{{ props.stationConfig?.gunCount ?? 10 }} 枪</strong>
                </button>
              </div>
            </div>

            <div class="load-gauge-block">
              <div class="lg-track">
                <span
                  class="lg-fill"
                  :class="substationSummary.marginTone"
                  :style="{ width: `${Math.min(100, substationSummary.peakPctValue)}%` }"
                ></span>
                <span class="lg-threshold" title="85% 配变安全警戒线"></span>
              </div>
              <div class="lg-foot">
                <span :class="substationSummary.marginTone">{{ substationSummary.marginText }}</span>
                <span class="lg-station">
                  {{ candidateNearestStation.name ? `邻站 ${candidateNearestStation.distM ?? '—'}m` : '周边无紧邻既有站' }}
                </span>
              </div>
            </div>
          </div>
        </section>

        <!-- 外业硬核踏勘（N6）：默认折叠，无匹配踏勘记录时整栏不渲染 -->
        <section
          v-if="plotSurvey"
          class="compact-card plot-survey-fold"
          :class="{ 'is-open': plotSurveyOpen }"
          aria-label="外业踏勘实测"
        >
          <button
            type="button"
            class="plot-survey-toggle"
            :aria-expanded="plotSurveyOpen"
            @click="plotSurveyOpen = !plotSurveyOpen"
          >
            <span class="plot-survey-title">外业踏勘</span>
            <span class="plot-survey-meta">
              <span class="plot-geo-badge" :class="{ 'is-exceeded': plotGeofence.exceeded }">
                {{ plotGeofenceBadge }}
              </span>
              <svg class="plot-survey-chevron" :class="{ 'is-open': plotSurveyOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
          </button>

          <div v-if="plotSurveyOpen" class="plot-survey-body">
            <div class="detail-list">
              <div class="detail-row">
                <span class="detail-k">箱变距离</span>
                <span class="detail-v">{{ formatPlotMeasure(plotSurveyData.transformer_dist_m, 'm') }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-k">增容难度 / 费用</span>
                <span class="detail-v">{{ plotUpgradeText }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-k">可划快慢车位</span>
                <span class="detail-v">{{ plotBaysText }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-k">物业配合度</span>
                <span class="detail-v">{{ plotPropertyText }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-k">现场风险</span>
                <span class="detail-v">{{ plotRisksText }}</span>
              </div>
            </div>
            <button type="button" class="plot-apply-btn" @click="applyPlotSurvey">回填至财务/配置</button>
          </div>
        </section>
      </div>

      <!-- Tab 1 固定吸底操作栏：无论上面卡片是否展开，随时可点 -->
      <div v-if="drawerTab === 'area'" class="action-row opt-a-sticky-footer">
        <button
          type="button"
          class="secondary-3d-cta"
          title="在 3D 实景中核验周边可用载体、踏勘条件与电网负荷"
          @click="emit('open-3d-preview')"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
            <path d="M8 2 13.5 5v6L8 14 2.5 11V5L8 2Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
            <path d="M8 8v6M8 8l5.5-3M8 8 2.5 5" stroke="currentColor" stroke-width="1.2" />
          </svg>
          <span>3D 勘验</span>
        </button>
        <button
          type="button"
          class="stage-plan-cta"
          :class="{ 'is-staged': isInStagedPlan }"
          :disabled="isBlocked"
          :aria-pressed="isInStagedPlan"
          :title="isInStagedPlan ? '已高亮存入当前方案，点击可从当前方案移出' : '确定选入并高亮存入当前方案（支持继续多选其他站点，需主动点击保存）'"
          @click="emit('toggle-stage-candidate', candidate.id)"
        >
          <svg v-if="isInStagedPlan" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <circle cx="8" cy="8" r="6.2" fill="rgba(255, 255, 255, 0.22)" />
            <path d="M4.8 8.2 7 10.4 11.4 5.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <path d="M3.2 8.4 6.5 11.6 12.8 4.8" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>{{ isInStagedPlan ? `已选入 ${candidate.code}` : `确定选入 ${candidate.code}` }}</span>
        </button>
        <button
          v-if="isCustom"
          type="button"
          class="danger-cta"
          title="删除此自选落点"
          @click="emit('remove-custom-candidate', candidate.id)"
        >
          清除
        </button>
      </div>

      <!-- Tab 2：图形化建站与空间筛选参数（与 3D 勘探左侧面板共享同一组件） -->
      <div v-else class="drawer-scroll">
        <SiteParamsPanel
          :candidate="candidate"
          :station-config="props.stationConfig"
          :land-mode="props.landMode"
          :buffer-radius-m="props.bufferRadiusM"
          :buffer-station-clearance-m="props.bufferStationClearanceM"
          :max-land-price-per-m2="props.maxLandPricePerM2"
          :max-budget-wan="props.maxBudgetWan"
          :max-transformer-kva="props.maxTransformerKva"
          :max-queue-minutes="props.maxQueueMinutes"
          :siting-mode="props.sitingMode"
          :high-demand-percentile="props.highDemandPercentile"
          :access-channel="props.accessChannel"
          :rejected-candidates="props.rejectedCandidates"
          :solver-comparison="props.solverComparison"
          :constraint-comparison="props.constraintComparison"
          :decision-impact="props.decisionImpact"
          :post-impact="props.postImpact"
          :show-contour-view="isCustom && !isBlocked"
          :contour-view-mode="props.contourViewMode"
          :contour-view-modes="SITE_CONTOUR_VIEW_MODES"
          @select-station-tier="emit('select-station-tier', $event)"
          @change-station-config="emit('change-station-config', $event)"
          @change-land-mode="emit('change-land-mode', $event)"
          @change-buffer-radius="emit('change-buffer-radius', $event)"
          @change-station-clearance="emit('change-station-clearance', $event)"
          @change-max-land-price="emit('change-max-land-price', $event)"
          @reset-spatial-filters="emit('reset-spatial-filters')"
          @change-max-budget-wan="emit('change-max-budget-wan', $event)"
          @change-max-transformer-kva="emit('change-max-transformer-kva', $event)"
          @change-max-queue-minutes="emit('change-max-queue-minutes', $event)"
          @reset-solver-constraints="emit('reset-solver-constraints')"
          @change-siting-mode="emit('change-siting-mode', $event)"
          @change-high-demand-percentile="emit('change-high-demand-percentile', $event)"
          @change-access-channel="emit('change-access-channel', $event)"
          @change-contour-view-mode="emit('change-contour-view-mode', $event)"
        />
      </div>
    </template>
  </aside>
</template>

<style scoped>
.site-drawer {
  position: absolute;
  top: var(--nav-float-offset, 60px);
  right: 16px;
  width: 336px;
  max-height: calc(100% - 338px);
  z-index: 22;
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

.site-drawer.is-resizing { user-select: none; }

.drawer-width-handle {
  position: absolute;
  top: 12px;
  left: -3px;
  bottom: 12px;
  width: 6px;
  cursor: ew-resize;
  z-index: 2;
}

.drawer-head {
  padding: 11px 13px 9px;
  border-bottom: 1px solid var(--felt-border-subtle, rgba(15, 23, 42, 0.06));
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.drawer-identity { min-width: 0; flex: 1; }
.drawer-title-row { display: flex; align-items: center; gap: 6px; min-width: 0; }

.badge-chip {
  height: 19px;
  padding: 0 6px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 700;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}
.badge-chip.is-blue { background: #2563eb; }
.badge-chip.is-emerald { background: #059669; }
.badge-chip.is-red { background: #dc2626; }

.dom-badge {
  padding: 1px 6px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.06);
  color: #475569;
  font-size: 10px;
  font-weight: 600;
}

.drawer-title {
  font-size: 12.6px;
  font-weight: 700;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drawer-sub { margin: 3px 0 0; font-size: 10.2px; color: #64748b; }

.drawer-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.drawer-3d-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid rgba(37, 99, 235, 0.24);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.drawer-3d-btn:hover {
  background: rgba(37, 99, 235, 0.16);
  border-color: rgba(37, 99, 235, 0.42);
}

.drawer-close-btn {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.72);
  color: #475569;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}
.drawer-close-btn:hover { background: rgba(15, 23, 42, 0.06); color: #0f172a; }

.drawer-tabs {
  margin: 8px 12px 0;
  padding: 3px;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.055);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  flex-shrink: 0;
}

.drawer-tab-btn {
  height: 26px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.drawer-tab-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.09);
}

.drawer-scroll {
  padding: 9px 12px 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  overscroll-behavior: contain;
  min-height: 0;
}

/* 单行三列地区概览发丝线条 */
.area-summary-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 6px 4px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.07);
  background: rgba(255, 255, 255, 0.72);
}

.as-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  position: relative;
  padding: 0 4px;
  min-width: 0;
}

.as-cell + .as-cell::before {
  content: '';
  position: absolute;
  left: 0;
  top: 20%;
  bottom: 20%;
  width: 1px;
  background: rgba(15, 23, 42, 0.08);
}

.as-cell span { font-size: 9.4px; color: #64748b; }
.as-cell strong {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.as-cell strong.is-blue { color: #2563eb; }
.as-cell strong.is-emerald { color: #047857; }

/* 柔化内层卡片边框，减轻三层嵌套视觉压力 */
.compact-card {
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.055);
  background: rgba(241, 245, 249, 0.52);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

/* 外业踏勘默认折叠栏 */
.plot-survey-fold {
  gap: 0;
  padding: 0;
}

.plot-survey-toggle {
  width: 100%;
  border: none;
  background: transparent;
  padding: 8px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.plot-survey-title {
  font-size: 11.4px;
  font-weight: 700;
}

.plot-survey-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.plot-geo-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(16, 185, 129, 0.12);
  color: #047857;
  font-size: 9.8px;
  font-weight: 700;
  white-space: nowrap;
}

.plot-geo-badge.is-exceeded {
  background: rgba(239, 68, 68, 0.12);
  color: #b91c1c;
}

.plot-survey-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  transition: transform 160ms ease;
}

.plot-survey-chevron.is-open {
  transform: rotate(180deg);
}

.plot-survey-body {
  padding: 0 10px 9px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  border-top: 1px solid rgba(15, 23, 42, 0.055);
  padding-top: 7px;
}

.plot-apply-btn {
  align-self: flex-end;
  height: 25px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(37, 99, 235, 0.24);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}

.plot-apply-btn:hover {
  background: rgba(37, 99, 235, 0.16);
}

:global(:root[data-theme='dark']) .plot-survey-body {
  border-top-color: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .plot-geo-badge {
  background: rgba(16, 185, 129, 0.18);
  color: #6ee7b7;
}

:global(:root[data-theme='dark']) .plot-geo-badge.is-exceeded {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}

:global(:root[data-theme='dark']) .plot-apply-btn {
  background: rgba(59, 130, 246, 0.18);
  border-color: rgba(96, 165, 250, 0.3);
  color: #93c5fd;
}

.card-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.card-title { font-size: 11.4px; font-weight: 700; color: #0f172a; }
.meta-tag { font-size: 9.8px; color: #64748b; font-variant-numeric: tabular-nums; }
.param-val { font-size: 11px; font-weight: 700; color: #2563eb; font-variant-numeric: tabular-nums; }

/* 整合式空间核验（图三精简 hover 展开） */
.verify-summary-pill {
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 9.8px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.verify-summary-pill.is-pass { background: rgba(16, 185, 129, 0.12); color: #047857; }
.verify-summary-pill.is-fail { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }

.verify-pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.verify-pill {
  height: 23px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease;
}

.verify-pill i { font-style: normal; font-weight: 700; font-size: 9.5px; }
.verify-pill.is-pass { background: rgba(236, 253, 245, 0.9); border-color: rgba(16, 185, 129, 0.24); color: #065f46; }
.verify-pill.is-warn { background: rgba(255, 251, 235, 0.92); border-color: rgba(245, 158, 11, 0.3); color: #92400e; }
.verify-pill.is-fail { background: rgba(254, 242, 242, 0.92); border-color: rgba(239, 68, 68, 0.28); color: #991b1b; }
.verify-pill.is-hovered { box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1); border-color: #2563eb; }

.verify-hover-detail {
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.96);
  border: 1px solid rgba(37, 99, 235, 0.2);
  font-size: 10.2px;
  line-height: 1.45;
  color: #334155;
}

.verify-hover-detail strong { display: block; font-size: 10.4px; color: #0f172a; margin-bottom: 2px; }
.verify-hover-detail p { margin: 0; }
.verify-hover-hint { margin: 0; font-size: 9.5px; color: #94a3b8; }

/* 周边可用载体 */
.carrier-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.carrier-col {
  padding: 6px 7px;
  border-radius: 8px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.055);
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.carrier-col-head { display: flex; align-items: baseline; justify-content: space-between; gap: 4px; }
.carrier-k { font-size: 9.6px; color: #64748b; white-space: nowrap; }
.carrier-cnt { font-size: 11px; font-weight: 700; color: #2563eb; font-variant-numeric: tabular-nums; }
.carrier-cnt.is-indigo { color: #4f46e5; }
.carrier-list { margin: 0; display: flex; flex-direction: column; gap: 2px; }
.carrier-item { font-size: 9.5px; color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.carrier-item em { font-style: normal; color: #64748b; font-variant-numeric: tabular-nums; }
.carrier-empty { margin: 0; font-size: 9.5px; color: #94a3b8; }

/* 紧凑键值行 */
.detail-list { display: flex; flex-direction: column; gap: 4px; }
.detail-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 10.2px; }
.detail-k { color: #64748b; flex-shrink: 0; }
.detail-v {
  color: #0f172a;
  font-weight: 500;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

/* 精简 4 芯片踏勘 */
.cc-badge { padding: 1.5px 6px; border-radius: 999px; font-size: 9.6px; font-weight: 700; }
.cc-badge.is-emerald { background: rgba(16, 185, 129, 0.12); color: #047857; }
.cc-badge.is-amber { background: rgba(245, 158, 11, 0.14); color: #b45309; }
.cc-badge.is-red { background: rgba(239, 68, 68, 0.12); color: #b91c1c; }

.compact-check-chips { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; }

.cc-chip {
  height: 25px;
  padding: 0 5px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  font-size: 10px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
}
.cc-dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; }
.cc-chip.is-emerald { color: #047857; border-color: rgba(16, 185, 129, 0.25); background: rgba(236, 253, 245, 0.72); }
.cc-chip.is-emerald .cc-dot { background: #10b981; }
.cc-chip.is-amber { color: #b45309; border-color: rgba(245, 158, 11, 0.28); background: rgba(255, 251, 235, 0.76); }
.cc-chip.is-amber .cc-dot { background: #f59e0b; }
.cc-chip.is-red { color: #b91c1c; border-color: rgba(239, 68, 68, 0.28); background: rgba(254, 242, 242, 0.8); }
.cc-chip.is-red .cc-dot { background: #ef4444; }

.visual-card {
  display: flex;
  flex-direction: column;
  gap: 11px;
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.065);
  box-shadow: 0 2px 10px rgba(15, 23, 42, 0.03);
}

.card-title-with-ico {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.felt-ico-badge {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.felt-ico-badge.is-emerald {
  background: rgba(15, 23, 42, 0.06);
  color: #334155;
}

.felt-ico-badge.is-blue {
  background: rgba(37, 99, 235, 0.1);
  color: #2563eb;
}

.hero-metric-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
}

.hm-primary,
.hm-secondary {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.hm-secondary {
  align-items: flex-end;
}

.hm-label {
  font-size: 10.5px;
  color: #64748b;
}

.hm-value {
  font-size: 20px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.hm-value em {
  font-style: normal;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
}

.hm-price {
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

/* 成本堆叠条 */
.stacked-cost-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stacked-bar {
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  gap: 2px;
  background: rgba(15, 23, 42, 0.06);
}

.sb-equip {
  background: #2563eb;
  border-radius: 999px 0 0 999px;
}

.sb-land {
  background: #94a3b8;
  border-radius: 0 999px 999px 0;
}

.stacked-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.stacked-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot.is-equip { background: #2563eb; }
.dot.is-land { background: #94a3b8; }

/* 地价区间标尺 */
.land-ruler-block {
  padding-top: 6px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  color: #64748b;
}

.lr-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-weight: 600;
}

.lr-track {
  position: relative;
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(90deg, #e2e8f0 0%, #cbd5e1 100%);
}

.lr-marker {
  position: absolute;
  top: 50%;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ffffff;
  border: 2.5px solid #2563eb;
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16), 0 1px 3px rgba(15, 23, 42, 0.22);
}

.lr-ticks {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: #94a3b8;
  font-variant-numeric: tabular-nums;
}

/* 供电拓扑微图 */
.load-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.load-pill.is-emerald { background: rgba(37, 99, 235, 0.09); color: #1d4ed8; }
.load-pill.is-blue { background: rgba(15, 23, 42, 0.06); color: #334155; }
.load-pill.is-amber { background: rgba(180, 83, 9, 0.1); color: #92400e; }

.power-topo {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 8px;
  border-radius: 10px;
  background: rgba(248, 250, 252, 0.92);
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.pt-source-card {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.075);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  text-align: left;
  min-width: 0;
}

.pt-source-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pt-source-top {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.pt-source-sep {
  font-size: 9.5px;
  color: #cbd5e1;
  flex-shrink: 0;
}

.pt-source-sub {
  font-size: 9.5px;
  color: #64748b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pt-source-title {
  font-size: 11.2px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pt-dist-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pt-feed-row,
.pt-stage-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 26px minmax(0, 1fr);
  align-items: center;
}

.pt-feed-row {
  height: 18px;
}

.pt-feed-stem {
  position: relative;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.pt-v-line {
  position: relative;
  width: 0;
  height: 100%;
  border-left: 1.5px dashed rgba(37, 99, 235, 0.48);
}

.pt-v-line::after {
  content: '';
  position: absolute;
  left: -3.5px;
  bottom: 0;
  width: 5px;
  height: 5px;
  border-right: 1.5px solid rgba(37, 99, 235, 0.68);
  border-bottom: 1.5px solid rgba(37, 99, 235, 0.68);
  transform: rotate(45deg);
}

.pt-feed-tag {
  position: absolute;
  left: calc(50% + 7px);
  font-size: 9px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
}

.pt-node {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 7px 8px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid rgba(15, 23, 42, 0.065);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  min-width: 0;
}

.pt-node.is-center {
  border-color: rgba(37, 99, 235, 0.24);
  background: rgba(239, 246, 255, 0.78);
}

.pt-node-head {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.pt-ico {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.pt-node-head .pt-ico {
  width: 17px;
  height: 17px;
  border-radius: 5px;
}

.pt-ico.is-slate { background: rgba(100, 116, 139, 0.1); color: #475569; }
.pt-ico.is-blue { background: rgba(37, 99, 235, 0.12); color: #2563eb; }
.pt-ico.is-emerald { background: rgba(15, 23, 42, 0.07); color: #334155; }

.pt-k {
  font-size: 9.5px;
  color: #64748b;
  white-space: nowrap;
  flex-shrink: 0;
}

.pt-node strong {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pt-link {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 2px;
}

.pt-line {
  width: 100%;
  height: 0;
  border-top: 1.5px dashed rgba(37, 99, 235, 0.48);
  position: relative;
}

.pt-line::after {
  content: '';
  position: absolute;
  right: 0;
  top: -3.5px;
  width: 5px;
  height: 5px;
  border-top: 1.5px solid rgba(37, 99, 235, 0.68);
  border-right: 1.5px solid rgba(37, 99, 235, 0.68);
  transform: rotate(45deg);
}

/* 配变负载警戒条 */
.load-gauge-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lg-track {
  position: relative;
  height: 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  overflow: visible;
}

.lg-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}

.lg-fill.is-emerald { background: #2563eb; }
.lg-fill.is-blue { background: #3b82f6; }
.lg-fill.is-amber { background: #94a3b8; }

.lg-threshold {
  position: absolute;
  left: 85%;
  top: -2px;
  bottom: -2px;
  width: 1.5px;
  background: #64748b;
}

.lg-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
}

.lg-foot .is-emerald { color: #334155; font-weight: 500; }
.lg-foot .is-blue { color: #1d4ed8; font-weight: 500; }
.lg-foot .is-amber { color: #92400e; font-weight: 500; }

.lg-station {
  color: #64748b;
  white-space: nowrap;
}

/* 底部操作栏采用 sticky 固定，保持 3D 勘验 / 确定选入 / 清除 视觉均衡 */
.action-row {
  position: sticky;
  bottom: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px -12px 0;
  padding: 10px 12px 12px;
  background: var(--panel-plain-bg, rgba(250, 251, 253, 0.98));
  border-top: 1px solid rgba(15, 23, 42, 0.08);
}
.secondary-3d-cta {
  appearance: none;
  -webkit-appearance: none;
  font-family: inherit;
  height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: #ffffff;
  color: #0f172a;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, transform 110ms ease;
}
.secondary-3d-cta:hover { background: #f8fafc; border-color: rgba(15, 23, 42, 0.28); }
.secondary-3d-cta:active { transform: scale(0.98); }
.staged-header-pill {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(5, 150, 105, 0.34);
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}
.stage-plan-cta {
  flex: 1;
  min-width: 0;
  appearance: none;
  -webkit-appearance: none;
  font-family: inherit;
  height: 34px;
  padding: 0 12px;
  border-radius: 10px;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.24);
  transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease, transform 110ms ease;
}
.stage-plan-cta:hover:not(:disabled) {
  background: #1d4ed8;
  border-color: #1d4ed8;
  box-shadow: 0 3px 10px rgba(29, 78, 216, 0.3);
}
.stage-plan-cta.is-staged {
  border-color: #059669;
  background: #059669;
  color: #ffffff;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22), 0 2px 8px rgba(5, 150, 105, 0.28);
}
.stage-plan-cta.is-staged:hover:not(:disabled) {
  background: #047857;
  border-color: #047857;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.28), 0 3px 10px rgba(4, 120, 87, 0.34);
}
.stage-plan-cta:active:not(:disabled) { transform: scale(0.98); }
.stage-plan-cta:disabled { opacity: 0.45; cursor: not-allowed; box-shadow: none; }
.danger-cta {
  appearance: none;
  -webkit-appearance: none;
  font-family: inherit;
  height: 34px;
  padding: 0 11px;
  border-radius: 10px;
  border: 1px solid rgba(220, 38, 38, 0.24);
  background: rgba(254, 242, 242, 0.85);
  color: #b91c1c;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, transform 110ms ease;
}
.danger-cta:hover { background: #fee2e2; border-color: rgba(220, 38, 38, 0.36); }
.danger-cta:active { transform: scale(0.98); }
.pt-source-card.is-clickable,
.pt-node.is-clickable {
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.14s ease, background-color 0.14s ease, transform 0.14s ease, box-shadow 0.14s ease;
}

.pt-source-card.is-clickable:hover,
.pt-node.is-clickable:hover {
  border-color: rgba(37, 99, 235, 0.42);
  background: rgba(239, 246, 255, 0.9);
  transform: translateY(-1px);
  box-shadow: 0 3px 10px rgba(37, 99, 235, 0.12);
}

.imp-compare-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px;
  border-radius: 10px;
  background: rgba(248, 250, 252, 0.9);
  border: 1px solid rgba(15, 23, 42, 0.06);
  font-variant-numeric: tabular-nums;
}

.imp-val-box {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.imp-val-box small {
  font-size: 10px;
  color: #64748b;
}

.imp-before {
  font-size: 14px;
  font-weight: 600;
  color: #64748b;
}

.imp-after {
  font-size: 16px;
  font-weight: 800;
  color: #2563eb;
}

.imp-state {
  font-style: normal;
  font-size: 10px;
  color: #94a3b8;
}

.imp-state.is-after {
  color: #059669;
  font-weight: 600;
}

.imp-arrow {
  font-size: 14px;
  font-weight: 700;
  color: #94a3b8;
}

.imp-bar-stack {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 2px;
}

.imp-bar-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  color: #64748b;
}

.imp-track {
  flex: 1;
  height: 6px;
  border-radius: 99px;
  background: rgba(15, 23, 42, 0.08);
  overflow: hidden;
}

.imp-fill {
  display: block;
  height: 100%;
  border-radius: 99px;
}

.imp-fill.is-before { background: #94a3b8; }
.imp-fill.is-after { background: #2563eb; }

.imp-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: #475569;
}

.ops-site-fold {
  flex: none;
  padding: 0 !important;
  overflow: hidden;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.ops-site-fold.is-open {
  border-color: rgba(234, 88, 12, 0.26) !important;
}

.ops-site-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 8px 11px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: inherit;
}

.ops-site-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ops-site-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #ea580c;
  flex: none;
}

.ops-head-meta {
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  white-space: nowrap;
}

.spot-switch-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 6px;
}

.spot-switch-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(248, 250, 252, 0.9);
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.spot-switch-btn:hover {
  border-color: rgba(37, 99, 235, 0.3);
}

.spot-switch-btn.is-active {
  border-color: #2563eb;
  background: #eff6ff;
}

.ssb-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ssb-code {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 5px;
  background: #0f172a;
  color: #fff;
  font-size: 10.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.spot-switch-btn.is-active .ssb-code {
  background: #2563eb;
}

.ssb-name {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ssb-meta {
  flex-shrink: 0;
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

:global(:root[data-theme='dark']) .spot-switch-btn {
  background: rgba(15, 23, 42, 0.5);
  border-color: rgba(148, 163, 184, 0.22);
}

:global(:root[data-theme='dark']) .spot-switch-btn.is-active {
  background: rgba(37, 99, 235, 0.2);
  border-color: #60a5fa;
}

:global(:root[data-theme='dark']) .ssb-name {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .ssb-meta {
  color: #94a3b8;
}

.ops-site-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ops-site-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  flex: none;
  transition: transform 160ms ease;
}

.ops-site-chevron.is-open {
  transform: rotate(90deg);
}

.ops-site-body {
  padding: 2px 11px 10px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.load-pill.is-ops-boost {
  background: rgba(234, 88, 12, 0.12);
  color: #c2410c;
}

.ops-boost-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-top: 6px;
}

.ob-cell {
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.025);
  border: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ob-cell small {
  font-size: 10px;
  color: #64748b;
}

.ob-cell strong {
  font-size: 13px;
  color: #c2410c;
}

.ops-boost-reasons {
  margin: 6px 0 0;
  padding-left: 16px;
  font-size: 11px;
  line-height: 1.45;
  color: #475569;
}

:global(:root[data-theme='dark']) .load-pill.is-ops-boost,
:global(:root[data-theme='dark']) .ob-cell strong {
  color: #fdba74;
}

:global(:root[data-theme='dark']) .ob-cell {
  background: rgba(255, 255, 255, 0.04);
  border-color: rgba(255, 255, 255, 0.08);
}

.target-gap-card.is-satisfied {
  border-color: rgba(16, 185, 129, 0.45);
}

.target-gap-note {
  margin: 6px 0 2px;
  font-size: 11px;
  line-height: 1.45;
  color: #64748b;
}

.load-pill.is-ops-boost.is-ok {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.ob-cell strong.is-neutral {
  color: #0f172a;
}

.ob-cell strong.is-ok {
  color: #059669;
}

.ob-cell strong.is-bad {
  color: #dc2626;
}

.tg-sat-wrap {
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tg-sat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.tg-sat-title {
  font-size: 11.5px;
  font-weight: 600;
  color: #0f172a;
}

.tg-sat-pill {
  padding: 1.5px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid transparent;
  font-variant-numeric: tabular-nums;
}

.tg-sat-pill.is-ok {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.32);
  color: #047857;
}

.tg-sat-pill.is-warn {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.35);
  color: #b45309;
}

.tg-sat-pill.is-pending {
  background: rgba(100, 116, 139, 0.12);
  border-color: rgba(100, 116, 139, 0.28);
  color: #475569;
}

.tg-check-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tg-check-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(248, 250, 252, 0.8);
  font-size: 11px;
  line-height: 1.38;
  color: #475569;
}

.tg-check-row.is-ok {
  border-color: rgba(16, 185, 129, 0.28);
  background: rgba(16, 185, 129, 0.06);
}

.tg-check-row.is-warn {
  border-color: rgba(245, 158, 11, 0.32);
  background: rgba(245, 158, 11, 0.06);
}

.tg-check-icon {
  margin-top: 1px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 800;
  color: #ffffff;
  flex-shrink: 0;
  background: #64748b;
}

.tg-check-row.is-ok .tg-check-icon {
  background: #059669;
}

.tg-check-row.is-warn .tg-check-icon {
  background: #d97706;
}

.tg-check-text strong {
  color: #0f172a;
}

.tg-progress-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 2px;
}

.tg-progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.tg-progress-meta strong {
  color: #0f172a;
}

.tg-progress-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.07);
  overflow: hidden;
}

.tg-progress-fill {
  height: 100%;
  border-radius: 999px;
  background: #f59e0b;
  transition: width 180ms ease;
}

.tg-progress-fill.is-ok {
  background: #10b981;
}

.tg-tune-btn {
  width: 100%;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(37, 99, 235, 0.32);
  background: rgba(37, 99, 235, 0.06);
  color: #1d4ed8;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.tg-tune-btn:hover {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.5);
}

:global(:root[data-theme='dark']) .target-gap-note,
:global(:root[data-theme='dark']) .tg-progress-meta {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .tg-sat-wrap {
  border-top-color: rgba(148, 163, 184, 0.16);
}

:global(:root[data-theme='dark']) .tg-sat-title,
:global(:root[data-theme='dark']) .ob-cell strong.is-neutral,
:global(:root[data-theme='dark']) .tg-check-text strong,
:global(:root[data-theme='dark']) .tg-progress-meta strong {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .tg-check-row {
  border-color: rgba(148, 163, 184, 0.18);
  background: rgba(255, 255, 255, 0.03);
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .tg-check-row.is-ok {
  border-color: rgba(52, 211, 153, 0.32);
  background: rgba(16, 185, 129, 0.1);
}

:global(:root[data-theme='dark']) .tg-check-row.is-warn {
  border-color: rgba(251, 191, 36, 0.35);
  background: rgba(245, 158, 11, 0.1);
}

:global(:root[data-theme='dark']) .tg-progress-track {
  background: rgba(255, 255, 255, 0.08);
}

:global(:root[data-theme='dark']) .tg-tune-btn {
  border-color: rgba(96, 165, 250, 0.4);
  background: rgba(59, 130, 246, 0.14);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .load-pill.is-ops-boost.is-ok {
  background: rgba(16, 185, 129, 0.22);
  color: #6ee7b7;
}

:global(:root[data-theme='dark']) .ob-cell strong.is-ok {
  color: #34d399;
}

:global(:root[data-theme='dark']) .ob-cell strong.is-bad {
  color: #f87171;
}

:global(:root[data-theme='dark']) .tg-sat-pill.is-ok {
  background: rgba(16, 185, 129, 0.2);
  border-color: rgba(52, 211, 153, 0.4);
  color: #6ee7b7;
}

:global(:root[data-theme='dark']) .tg-sat-pill.is-warn {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(251, 191, 36, 0.4);
  color: #fcd34d;
}

/* 方案 A · 均衡折叠型紧凑样式 */
.opt-a-gap-card {
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.opt-a-gap-card.is-satisfied {
  border-color: rgba(16, 185, 129, 0.45);
}

.opt-a-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.opt-a-sub {
  margin: -2px 0 0;
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.opt-a-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.ob-cell.is-compact {
  padding: 5px 7px;
}

.ob-cell.is-compact strong {
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.opt-a-link-btn {
  padding: 0;
  border: none;
  background: transparent;
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.opt-a-link-btn:hover {
  text-decoration: underline;
}

.opt-a-checks-bar {
  width: 100%;
  padding: 6px 0 0;
  border: none;
  border-top: 1px solid rgba(15, 23, 42, 0.07);
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
}

.opt-a-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.opt-a-pill {
  padding: 1.5px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(100, 116, 139, 0.12);
  color: #475569;
}

.opt-a-pill.is-ok {
  background: rgba(16, 185, 129, 0.13);
  color: #047857;
}

.opt-a-pill.is-warn {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.opt-a-fold-hint {
  font-size: 10.5px;
  color: #64748b;
  flex-shrink: 0;
}

.opt-a-check-detail {
  padding-top: 2px;
}

.opt-a-spot-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding-top: 5px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
}

.opt-a-spot-label {
  font-size: 10.5px;
  color: #64748b;
  flex-shrink: 0;
}

.opt-a-spot-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.opt-a-spot-chip {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #ffffff;
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.opt-a-spot-chip.is-active {
  border-color: rgba(37, 99, 235, 0.45);
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
}

.opt-a-fold-card {
  padding: 0;
  overflow: hidden;
}

.opt-a-fold-toggle {
  width: 100%;
  padding: 9px 11px;
  border: none;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
}

.opt-a-fold-toggle:hover {
  background: rgba(15, 23, 42, 0.025);
}

.opt-a-fold-summary {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.opt-a-fold-body {
  padding: 4px 11px 11px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.opt-a-sticky-footer {
  flex-shrink: 0;
  padding: 9px 12px 10px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(12px);
}

:global(:root[data-theme='dark']) .opt-a-sub,
:global(:root[data-theme='dark']) .opt-a-fold-hint,
:global(:root[data-theme='dark']) .opt-a-spot-label,
:global(:root[data-theme='dark']) .opt-a-fold-summary {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .opt-a-checks-bar,
:global(:root[data-theme='dark']) .opt-a-spot-row,
:global(:root[data-theme='dark']) .opt-a-fold-body {
  border-color: rgba(148, 163, 184, 0.16);
}

:global(:root[data-theme='dark']) .opt-a-pill.is-ok {
  background: rgba(16, 185, 129, 0.22);
  color: #6ee7b7;
}

:global(:root[data-theme='dark']) .opt-a-pill.is-warn {
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
}

:global(:root[data-theme='dark']) .opt-a-spot-chip {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(148, 163, 184, 0.22);
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .opt-a-spot-chip.is-active {
  background: rgba(59, 130, 246, 0.2);
  border-color: rgba(96, 165, 250, 0.45);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .opt-a-fold-toggle:hover {
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .opt-a-link-btn {
  color: #60a5fa;
}

:global(:root[data-theme='dark']) .opt-a-sticky-footer {
  border-top-color: rgba(148, 163, 184, 0.16);
  background: rgba(15, 23, 42, 0.82);
}

</style>
