<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  classifyGapZoneAction,
  deriveSiteActionVerdict,
  formatSiteGapPinsSummary,
  formatSitePinCode,
  resolveGapGridCoveringCandidates,
} from '../models/siteActionVerdict.js'
import { NATIONAL_SITE_MANDATORY_RULES } from '../models/siteSelection.js'
import { useRetrofitReviewList } from '../../inbox/composables/useRetrofitReviewList.js'

// 仿参考图风格「新增选址」左侧候选站点工作台：
// 1. 顶部轻量范围/筛选条（当前片区 + 类型筛选 + 缓冲半径）；
// 2. 主白色圆角卡片容器（全部候选站点 / 圈内可建区），每页展示 4 张干净子卡：
//    - 左侧：站点名称 + 定位图标与位置/网格摘要
//    - 右侧：高辨识度圆角胶囊评级徽章（强烈推荐 / 优先推荐 / 备选）
// 3. 底部左右圆角胶囊翻页按钮（< Back / Next >）。

const props = defineProps({
  open: { type: Boolean, default: true },
  planStatus: { type: Object, required: true },
  boundaryGeojson: { type: Object, default: null },
  hexGridGeojson: { type: Object, default: null },
  stations: { type: Array, default: () => [] },
  bufferCandidate: { type: Object, default: null },
  impactSourceCoords: { type: Array, default: null },
  bufferScanning: { type: Boolean, default: false },
  bufferError: { type: String, default: '' },
  bufferHint: { type: String, default: '' },
  bufferRadiusM: { type: Number, default: 1000 },
  maxLandPricePerM2: { type: Number, default: null },
  selectedContourRegionId: { type: String, default: '' },
  candidates: { type: Array, default: () => [] },
  gapAnalysis: { type: Object, default: null },
  twoStepAccess: { type: Object, default: null },
  candidateTravelMinutes: { type: Object, default: () => ({}) },
  selectedCandidateId: { type: String, default: '' },
  activeBlankSpotGridId: { type: String, default: '' },
  stagedCandidateIds: { type: Array, default: () => [] },
  bestCandidateId: { type: String, default: '' },
  postImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  reliabilityNotice: { type: String, default: '' },
  epcQuickSurveys: { type: Array, default: () => [] },
  hasLongDiscount: Boolean,
  loading: { type: Boolean, default: false },
  regionLabel: { type: String, default: '许昌 · 魏都区' },
})

const emit = defineEmits([
  'close',
  'scan-point',
  'clear-buffer',
  'select-contour-region',
  'place-in-region',
  'select-candidate',
  'focus-gap-grid',
  'toggle-stage-candidate',
  'clear-staged-plan',
  'open-site-plans',
  'open-params-tab',
  'promote-epc-survey',
])

const PAGE_SIZE = 4
const FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'high_demand', label: '高需优先' },
  { value: 'high_value', label: '高性价比' },
]

const islandWidth = ref(332)
const standardsModalOpen = ref(false)
const filterMode = ref('all') // 'all' | 'high_demand' | 'high_value'
const actionTypeFilter = ref('all') // 'all' | 'new_site' | 'upgrade'
const ACTION_FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'new_site', label: '推荐新增站点' },
  { value: 'upgrade', label: '改造升级' },
]
const filterMenuOpen = ref(false)
const filterMenuRef = ref(null)
const currentPage = ref(1)
// 默认收起长期替代候选清单。
const opsPanelOpen = ref(false)
// EPC 速勘待审列表默认折叠，仅在存在速勘记录时显示胶囊
const epcPanelOpen = ref(false)
// 运维协同台转入的「改造 / 扩容复核名单」默认收起，仅名单非空时展示
const retrofitReview = useRetrofitReviewList()
const retrofitListOpen = ref(false)
const retrofitReviewItems = computed(() => retrofitReview.reviewList.value)

function handleFocusRetrofitStation(item) {
  if (!item) return
  if (Array.isArray(item.coordinates) && item.coordinates.length >= 2) {
    emit('scan-point', item.coordinates)
  }
}

function formatEpcSurveyPoint(survey) {
  const name = String(survey?.station_name || survey?.survey_id || '速勘点').trim()
  const lng = Number(survey?.lng)
  const lat = Number(survey?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) {
    return `${name} · ${lng.toFixed(4)}, ${lat.toFixed(4)}`
  }
  return name
}

const activeFilterLabel = computed(() => (
  FILTER_OPTIONS.find(opt => opt.value === filterMode.value)?.label || '全部'
))

function handleGlobalKeydown(event) {
  if (event.key === 'Escape') {
    if (standardsModalOpen.value) standardsModalOpen.value = false
    if (filterMenuOpen.value) filterMenuOpen.value = false
  }
}

function handleGlobalClick(event) {
  if (filterMenuOpen.value && filterMenuRef.value && !filterMenuRef.value.contains(event.target)) {
    filterMenuOpen.value = false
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
  document.addEventListener('click', handleGlobalClick)
})

onBeforeUnmount(() => {
  activeResizeCleanup?.()
  activeResizeCleanup = null
  window.removeEventListener('keydown', handleGlobalKeydown)
  document.removeEventListener('click', handleGlobalClick)
})

const hasActiveBuffer = computed(() => Boolean(props.bufferCandidate))

const rawBufferRegions = computed(() => (
  Array.isArray(props.bufferCandidate?.contourRegions)
    ? props.bufferCandidate.contourRegions
    : []
))

const stagedIdSet = computed(() => new Set(Array.isArray(props.stagedCandidateIds) ? props.stagedCandidateIds : []))

const stagedCandidates = computed(() => {
  const byId = new Map((props.candidates || []).map(c => [c.id, c]))
  return (props.stagedCandidateIds || []).map(id => byId.get(id)).filter(Boolean)
})

const buildableCandidates = computed(() => (
  (props.candidates || []).filter(c => c.feasible !== false)
))

const filteredCandidates = computed(() => {
  const list = buildableCandidates.value.filter((cand) => {
    if (props.maxLandPricePerM2 != null) {
      const price = cand.estimatedLandPricePerM2
      if (typeof price === 'number' && price > props.maxLandPricePerM2) return false
    }
    if (filterMode.value === 'high_demand') {
      return Boolean(cand.isHighDemandLowSupply || cand.id === props.bestCandidateId)
    }
    if (filterMode.value === 'high_value') {
      return Boolean(cand.isHighValueLandPrice || cand.id === props.bestCandidateId)
    }
    return true
  })

  return list.sort((a, b) => {
    if (a.id === props.bestCandidateId) return -1
    if (b.id === props.bestCandidateId) return 1
    const gainA = a.gains ? a.gains.blindGain + (a.gains.capacityGapGain || 0) + a.gains.replacementGain : 0
    const gainB = b.gains ? b.gains.blindGain + (b.gains.capacityGapGain || 0) + b.gains.replacementGain : 0
    return gainB - gainA || (b.score ?? b.compositeScore ?? 0) - (a.score ?? a.compositeScore ?? 0)
  })
})

const replacementCandidates = computed(() => filteredCandidates.value.filter(c => c.gains?.replacementGain > 0))

function gainTitle(gains) {
  if (!gains) return ''
  if (gains.mode === 'capacity_gap') {
    return `纯盲区 +${gains.blindGain.toFixed(1)} · 能力缺口 +${(gains.capacityGapGain || 0).toFixed(1)}（${gains.unit}）`
  }
  return `纯盲区 +${gains.blindGain.toFixed(2)} · 长期替代 +${gains.replacementGain.toFixed(2)}（${gains.unit}）`
}

function formatCandidateCode(cand, index) {
  const code = String(cand.code || '').trim()
  if (cand.sourceType === 'custom_map_pick') {
    return code ? `自选 ${code}` : `自选 P${index + 1}`
  }
  return code || `S${String(index + 1).padStart(2, '0')}`
}

// 左栏站点列表：突出编号与站点名称、去掉矛盾推荐与过程噪声标签，
// 仅保留需要新建或补充（原地加枪 / 补盲新建 / 新建分流）的点位。

function cleanCandidateName(cand) {
  const raw = String(cand?.shortName || cand?.name || cand?.label || cand?.id || '').trim()
  return raw.replace(/^候选\s*[A-Za-z0-9]+\s*[·•\-]\s*/, '') || raw
}

function mapCandidateDisplayItem(cand, index) {
  const verdict = deriveSiteActionVerdict(cand)
  const code = formatCandidateCode(cand, index)
  const cleanName = cleanCandidateName(cand)
  const nearestDistM = cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM
  const gLabel = cand.gMeta?.shortLabel || ''
  const reliefGain = cand.gains?.mode === 'capacity_gap'
    ? (Number(cand.gains.blindGain) || 0) + (Number(cand.gains.capacityGapGain) || 0)
    : (Number(cand.gains?.blindGain) || 0) + (Number(cand.gains?.replacementGain) || 0)
  const gapText = reliefGain > 0
    ? `可补 ${reliefGain.toFixed(1)} 辆`
    : (typeof cand.gapVehicles === 'number' && Number.isFinite(cand.gapVehicles)
        ? `缺口 ${cand.gapVehicles.toFixed(1)} 辆`
        : '')
  const metricLeft = [gLabel, gapText].filter(Boolean).join(' · ') || '缺口待核'
  const metricRight = typeof cand.estimatedLandPricePerM2 === 'number' && Number.isFinite(cand.estimatedLandPricePerM2)
    ? `¥${cand.estimatedLandPricePerM2.toLocaleString()}/㎡`
    : ''
  const subLeft = cand.gridId ? `网格 ${cand.gridId}` : '魏都区候选'
  const subRight = typeof nearestDistM === 'number' && Number.isFinite(nearestDistM)
    ? `距老站 ${Math.round(nearestDistM)}m`
    : ''

  return {
    kind: 'candidate',
    id: cand.id,
    code,
    title: cleanName || code,
    fullName: cand.name || cand.label || cand.id,
    address: [subLeft, subRight].filter(Boolean).join(' · '),
    metricLeft,
    metricRight,
    subLeft,
    subRight,
    badgeText: verdict.text,
    badgeTone: verdict.tone,
    isSkip: !verdict.actionable,
    isSelected: props.selectedCandidateId === cand.id,
    isInPlan: stagedIdSet.value.has(cand.id),
    raw: cand,
  }
}

// 按「G1 高需盲区 + G2 高需低供」缺口片区驱动左栏（零「保障率」，只写需求/现有/缺口辆数）。
const gapZoneItems = computed(() => {
  const accessMap = props.twoStepAccess?.gridById instanceof Map
    ? props.twoStepAccess.gridById
    : null
  const gapById = props.gapAnalysis?.gridGapById || null
  if (!accessMap && !gapById) return []

  const travelMap = props.candidateTravelMinutes || {}
  const eligibleCandidates = buildableCandidates.value
  const items = []

  const entries = accessMap
    ? [...accessMap.entries()].map(([gridId, acc]) => ({
        gridId,
        acc,
        gapRec: gapById?.[gridId] || null,
      }))
    : Object.entries(gapById || {}).map(([gridId, gapRec]) => ({
        gridId,
        acc: null,
        gapRec,
      }))

  for (const { gridId, acc, gapRec } of entries) {
    const gClass = acc?.gClass || gapRec?.gClass
    if (gClass !== 'G1' && gClass !== 'G2') continue

    const demand = typeof (acc?.demandVehicles ?? gapRec?.demandVehicles) === 'number'
      ? (acc?.demandVehicles ?? gapRec?.demandVehicles)
      : null
    const supply = typeof (acc?.servedVehicles ?? gapRec?.servedVehicles) === 'number'
      ? (acc?.servedVehicles ?? gapRec?.servedVehicles)
      : null
    const gap = typeof (acc?.gapVehicles ?? gapRec?.gapVehicles) === 'number'
      ? (acc?.gapVehicles ?? gapRec?.gapVehicles)
      : null

    // 匹配 10 分钟内实际可达该缺口格且与地图圆点一致的可建候选落点（含系统推荐 + 用户自选）
    const covering = resolveGapGridCoveringCandidates(gridId, {
      candidates: eligibleCandidates,
      travelMinutesMap: travelMap,
      actionableOnly: false,
    })

    const actionMeta = classifyGapZoneAction({
      gClass,
      reachableStations: acc?.reachableStations || [],
    })

    const zoneName = gapRec?.dominantZone && gapRec.dominantZone !== '综合片区'
      ? `${gapRec.dominantZone}片区`
      : `网格 ${gridId}`
    const shortTag = acc?.shortfallTag || (gClass === 'G1' ? '10分钟无可达站' : '高需低供')
    const metricLeft = [
      demand != null ? `需求 ${demand.toFixed(1)}` : '需求待核',
      supply != null ? `现有 ${supply.toFixed(1)}` : null,
      gap != null ? `缺 ${gap.toFixed(1)} 辆` : null,
    ].filter(Boolean).join(' · ')
    const gapShortText = gap != null ? `缺 ${gap.toFixed(1)} 辆` : '缺口待核'
    const supplyDemandText = demand != null && supply != null
      ? `供 ${supply.toFixed(1)}/${demand.toFixed(1)}`
      : (demand != null ? `需 ${demand.toFixed(1)}` : '需求待核')
    const pinButtons = covering.map(item => ({
      id: item.cand.id,
      code: item.code,
      isCustom: item.cand?.sourceType === 'custom_map_pick',
      minutes: item.minutes,
      cand: item.cand,
    }))
    const subLeft = `${gClass === 'G1' ? 'G1 高需盲区' : 'G2 高需低供'} · ${shortTag}`
    const subRight = formatSiteGapPinsSummary(covering)
    const pinDetail = covering.length > 0
      ? ` · ${covering.map(item => `${item.cand?.sourceType === 'custom_map_pick' ? '自选' : '推荐'}${item.code}(${item.minutes.toFixed(1)}分)`).join(' / ')}`
      : ''
    const isActiveGrid = Boolean(props.activeBlankSpotGridId && props.activeBlankSpotGridId === gridId)
    const isSelected = isActiveGrid || Boolean(
      !props.activeBlankSpotGridId
      && props.selectedCandidateId
      && covering.some(item => item.cand.id === props.selectedCandidateId),
    )
    const isInPlan = covering.some(item => stagedIdSet.value.has(item.cand.id))

    items.push({
      kind: 'gap_zone',
      id: `gap_${gridId}`,
      gridId,
      code: gridId,
      gClass,
      actionType: actionMeta.type,
      title: zoneName,
      fullName: `${zoneName}（${gridId}）${pinDetail}`,
      metricLeft,
      metricRight: '',
      gapShortText,
      supplyDemandText,
      pinButtons,
      subLeft,
      subRight,
      badgeText: actionMeta.label,
      badgeTone: actionMeta.tone,
      isSkip: false,
      isSelected,
      isInPlan,
      gapSort: gap ?? -1,
      coveringCandidates: covering.map(item => item.cand),
      centerWgs84: gapRec?.centerWgs84 || null,
      raw: covering[0]?.cand || null,
    })
  }

  return items.sort((a, b) => (
    (a.gClass === 'G1' ? 0 : 1) - (b.gClass === 'G1' ? 0 : 1)
    || b.gapSort - a.gapSort
    || a.gridId.localeCompare(b.gridId)
  ))
})

const hasGapZoneMode = computed(() => !hasActiveBuffer.value && gapZoneItems.value.length > 0)

// 若处于圈选缓冲态且存在圈内空白蓝区，优先列出蓝区供落点；否则优先按 G1/G2 缺口片区展示
const displayItems = computed(() => {
  if (hasActiveBuffer.value && rawBufferRegions.value.length > 0) {
    return rawBufferRegions.value.map((region, idx) => {
      const areaWan = ((region.areaM2 || 0) / 10000).toFixed(2)
      const centerText = Array.isArray(region.centerWgs84)
        ? `${region.centerWgs84[0].toFixed(4)}, ${region.centerWgs84[1].toFixed(4)}`
        : '圈内可建地块'
      return {
        kind: 'region',
        id: region.regionId || `region-${idx}`,
        code: `R${idx + 1}`,
        title: region.label || `可建蓝区 ${idx + 1}`,
        fullName: `可建蓝区 ${region.label || `R${idx + 1}`}（面积约 ${areaWan} 万㎡）`,
        address: `面积约 ${areaWan} 万㎡ · ${centerText}`,
        metricLeft: `面积约 ${areaWan} 万㎡`,
        metricRight: '',
        subLeft: centerText,
        subRight: '',
        badgeText: '可落位',
        badgeTone: 'is-blind',
        isSkip: false,
        isSelected: props.selectedContourRegionId === region.regionId,
        raw: region,
      }
    })
  }

  if (gapZoneItems.value.length > 0) {
    return gapZoneItems.value
  }

  return filteredCandidates.value.map((cand, index) => mapCandidateDisplayItem(cand, index))
})

// 仅展示真正需要新建或补充（推荐新增站点 / 改造升级）的点位；在 G1/G2 模式下支持按动作标签筛选。
const priorityItems = computed(() => {
  if (hasActiveBuffer.value) return displayItems.value
  return displayItems.value.filter((item) => {
    if (item.isSkip) return false
    if (item.kind === 'gap_zone' && actionTypeFilter.value !== 'all') {
      return item.actionType === actionTypeFilter.value
    }
    return true
  })
})

// 方案 C 分组：拆分为「已有推荐/自选落点」与「需手动圈选」两组
const gapItemsWithPins = computed(() => (
  priorityItems.value.filter(item => item.kind === 'gap_zone' && item.pinButtons?.length > 0)
))
const gapItemsNeedPick = computed(() => (
  priorityItems.value.filter(item => item.kind === 'gap_zone' && (!item.pinButtons || item.pinButtons.length === 0))
))

const formattedPlanStatusLabel = computed(() => {
  const raw = String(props.planStatus?.label || '')
  return raw.replace(/预设\s*S(\d+)/i, '推荐 $1')
})

function handlePinBadgeClick(item, pin) {
  if (!item || !pin?.cand) return
  emit('focus-gap-grid', {
    gridId: item.gridId,
    candidate: pin.cand,
    centerWgs84: item.centerWgs84 || null,
  })
}

function handleScanGapGrid(item) {
  if (!item) return
  emit('focus-gap-grid', {
    gridId: item.gridId,
    candidate: null,
    centerWgs84: item.centerWgs84 || null,
  })
  if (Array.isArray(item.centerWgs84) && item.centerWgs84.length >= 2) {
    emit('scan-point', { lng: item.centerWgs84[0], lat: item.centerWgs84[1] })
  }
}

const totalPages = computed(() => Math.max(1, Math.ceil(priorityItems.value.length / PAGE_SIZE)))

const pagedItems = computed(() => {
  const safePage = Math.min(currentPage.value, totalPages.value)
  const start = (safePage - 1) * PAGE_SIZE
  return priorityItems.value.slice(start, start + PAGE_SIZE)
})

watch(
  [filterMode, actionTypeFilter, hasActiveBuffer, () => priorityItems.value.length],
  () => {
    if (currentPage.value > totalPages.value) {
      currentPage.value = 1
    }
  },
)

function formatRadiusLabel(r) {
  return r >= 1000 ? `${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)}km` : `${r}m`
}

function handleCardClick(item) {
  if (!item) return
  if (item.kind === 'region') {
    emit('select-contour-region', { region: item.raw })
    emit('place-in-region', { region: item.raw })
    return
  }
  if (item.kind === 'gap_zone') {
    emit('focus-gap-grid', {
      gridId: item.gridId,
      candidate: item.raw || null,
      centerWgs84: item.centerWgs84 || null,
    })
    if (!item.raw && Array.isArray(item.centerWgs84) && item.centerWgs84.length >= 2) {
      emit('scan-point', { lng: item.centerWgs84[0], lat: item.centerWgs84[1] })
    }
    return
  }
  emit('select-candidate', item.raw)
}

function scanFirstRecommendedSpace() {
  const target = filteredCandidates.value[0] || buildableCandidates.value[0]
  if (target && Array.isArray(target.coordinates) && target.coordinates.length >= 2) {
    emit('scan-point', { lng: target.coordinates[0], lat: target.coordinates[1] })
  }
}

function goPrevPage() {
  if (currentPage.value > 1) {
    currentPage.value -= 1
  }
}

function goNextPage() {
  if (currentPage.value < totalPages.value) {
    currentPage.value += 1
  }
}
</script>

<template>
  <aside
    v-if="props.open"
    class="left-island"
    :style="{ width: `${islandWidth}px` }"
    aria-label="候选站点列表面板"
  >
    <!-- 顶部轻量范围与筛选胶囊条（仿参考图顶部条） -->
    <div class="top-location-bar">
      <div class="loc-name-wrap">
        <span class="loc-dot" aria-hidden="true"></span>
        <span class="loc-name">{{ hasActiveBuffer ? '缓冲圈选区' : props.regionLabel }}</span>
      </div>

      <div ref="filterMenuRef" class="loc-filter-wrap">
        <button
          type="button"
          class="loc-filter-trigger"
          :class="{ 'is-open': filterMenuOpen }"
          aria-haspopup="listbox"
          :aria-expanded="filterMenuOpen"
          @click="filterMenuOpen = !filterMenuOpen"
        >
          <span>{{ activeFilterLabel }}</span>
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true">
            <path d="M3 4.5 6 7.5l3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div v-if="filterMenuOpen" class="loc-filter-menu" role="listbox" aria-label="候选筛选条件">
          <button
            v-for="opt in FILTER_OPTIONS"
            :key="opt.value"
            type="button"
            role="option"
            class="loc-filter-option"
            :class="{ 'is-selected': filterMode === opt.value }"
            :aria-selected="filterMode === opt.value"
            @click="filterMode = opt.value; filterMenuOpen = false"
          >
            <span>{{ opt.label }}</span>
            <svg v-if="filterMode === opt.value" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
              <path d="M3 7.5 5.8 10.2 11 4.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      <span class="loc-range-tag">{{ formatRadiusLabel(props.bufferRadiusM) }} 范围</span>
    </div>

    <!-- 主白色圆角候选列表卡片（仿参考图 All Locations 容器） -->
    <section class="locations-card">
      <header class="locations-head">
        <div class="lh-left">
          <h2 class="lh-title">{{ hasActiveBuffer ? '圈内可建位置' : (hasGapZoneMode ? '待补缺口片区' : '需新建 / 补充') }}</h2>
          <span class="lh-count">{{ priorityItems.length }}</span>
        </div>

        <div class="lh-actions">
          <button
            type="button"
            class="lh-icon-btn"
            title="国家充电站建设硬性条件（GB/T 50966-2024）"
            aria-label="查看国家建设规范"
            @click="standardsModalOpen = true"
          >
            ?
          </button>
          <button
            type="button"
            class="lh-icon-btn"
            title="打开建站与空间筛选参数"
            aria-label="建站参数设置"
            @click="emit('open-params-tab')"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
              <circle cx="8" cy="3.2" r="1.2" />
              <circle cx="8" cy="8" r="1.2" />
              <circle cx="8" cy="12.8" r="1.2" />
            </svg>
          </button>
          <button
            type="button"
            class="lh-icon-btn"
            title="收起面板"
            aria-label="收起候选站点面板"
            @click="emit('close')"
          >
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" aria-hidden="true">
              <path d="M10 3.5 5.5 8 10 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
        </div>
      </header>

      <!-- 轻量操作提示行（圈选缓冲 / 清除缓冲 / 进度状态） -->
      <div class="locations-subbar">
        <span class="subbar-status">{{ formattedPlanStatusLabel }}</span>
        <div class="subbar-btns">
          <button
            v-if="hasActiveBuffer"
            type="button"
            class="subbar-pill is-danger"
            @click="emit('clear-buffer')"
          >
            清除缓冲
          </button>
          <button
            v-else
            type="button"
            class="subbar-pill is-primary"
            :disabled="props.bufferScanning"
            @click="scanFirstRecommendedSpace"
          >
            {{ props.bufferScanning ? '扫描中…' : '圈选缓冲' }}
          </button>
        </div>
      </div>

      <!-- EPC 速勘待审（N7）：仅存在记录时显示 1 行默认折叠胶囊，无记录不占位 -->
      <section
        v-if="props.epcQuickSurveys.length > 0"
        class="epc-quick-fold"
        :class="{ 'is-open': epcPanelOpen }"
        aria-label="EPC 速勘待审"
      >
        <button
          type="button"
          class="epc-quick-toggle"
          :aria-expanded="epcPanelOpen"
          @click="epcPanelOpen = !epcPanelOpen"
        >
          <span class="epc-quick-title">EPC 速勘待审（{{ props.epcQuickSurveys.length }}）</span>
          <svg class="epc-quick-chevron" :class="{ 'is-open': epcPanelOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div v-if="epcPanelOpen" class="epc-quick-body">
          <div
            v-for="survey in props.epcQuickSurveys"
            :key="survey.survey_id || survey.id"
            class="epc-quick-row"
          >
            <span class="epc-quick-point" :title="formatEpcSurveyPoint(survey)">{{ formatEpcSurveyPoint(survey) }}</span>
            <button
              type="button"
              class="epc-promote-btn"
              @click="emit('promote-epc-survey', survey)"
            >
              转候选点
            </button>
          </div>
        </div>
      </section>

      <!-- 当前方案已选站点高亮暂存条（可继续多选其他站点，主动点击「保存方案」才打开方案库保存） -->
      <div v-if="stagedCandidates.length > 0" class="staged-plan-tray" role="region" aria-label="当前方案已选站点">
        <div class="spt-head">
          <span class="spt-title">
            <span class="spt-dot" aria-hidden="true"></span>
            <span>当前方案已选 {{ stagedCandidates.length }} 站</span>
          </span>
          <div class="spt-actions">
            <button
              type="button"
              class="spt-save-btn"
              title="打开方案库保存当前方案"
              @click="emit('open-site-plans')"
            >
              保存方案
            </button>
            <button
              type="button"
              class="spt-clear-btn"
              title="清空当前已选站点"
              @click="emit('clear-staged-plan')"
            >
              清空
            </button>
          </div>
        </div>
        <div class="spt-chips">
          <span
            v-for="cand in stagedCandidates"
            :key="cand.id"
            class="spt-chip"
            :class="{ 'is-active': props.selectedCandidateId === cand.id }"
          >
            <button
              type="button"
              class="spt-chip-focus"
              :title="`查看 ${cand.name || cand.code}`"
              @click="emit('select-candidate', cand)"
            >
              {{ cand.sourceType === 'custom_map_pick' ? '自选' : '推荐' }} {{ formatSitePinCode(cand) }}
            </button>
            <button
              type="button"
              class="spt-chip-remove"
              :aria-label="`从当前方案移除 ${cand.code || cand.id}`"
              title="移出当前方案"
              @click="emit('toggle-stage-candidate', cand.id)"
            >
              ×
            </button>
          </span>
        </div>
      </div>

      <p v-if="props.bufferError" class="inline-error">{{ props.bufferError }}</p>

      <!-- 运维 → 选址轻量联动：改造 / 扩容复核名单（仅名单非空时出现） -->
      <section
        v-if="retrofitReviewItems.length > 0"
        class="site-ops-fold is-retrofit-fold"
        :class="{ 'is-open': retrofitListOpen }"
        aria-label="运维改造与扩容复核名单"
      >
        <button
          type="button"
          class="sob-toggle"
          :aria-expanded="retrofitListOpen"
          :title="retrofitListOpen ? '收起改造复核名单' : '点击查看运维标记的改造 / 扩容复核站点'"
          @click="retrofitListOpen = !retrofitListOpen"
        >
          <span class="sob-left">
            <span class="sob-dot is-retrofit" aria-hidden="true"></span>
            <span class="sob-title">改造复核</span>
          </span>
          <span class="sob-right">
            <span class="sob-summary">{{ retrofitReviewItems.length }} 座运维标记站</span>
            <svg class="sob-chevron" :class="{ 'is-open': retrofitListOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <div v-if="retrofitListOpen" class="sob-body">
          <div
            v-for="item in retrofitReviewItems"
            :key="item.stationId"
            class="sob-retrofit-row"
          >
            <button
              type="button"
              class="sob-retrofit-main"
              :title="`${item.stationName} · ${item.reason}`"
              @click="handleFocusRetrofitStation(item)"
            >
              <strong>{{ item.stationName }}</strong>
              <span>{{ item.reason }}</span>
            </button>
            <button
              type="button"
              class="sob-retrofit-rm"
              aria-label="移出改造复核名单"
              title="移出复核名单"
              @click="retrofitReview.removeReview(item.stationId)"
            >
              ×
            </button>
          </div>
        </div>
      </section>

      <section
        v-if="props.reliabilityNotice || (!hasActiveBuffer && props.hasLongDiscount)"
        class="site-ops-fold"
        :class="{ 'is-open': opsPanelOpen }"
        aria-label="长期可靠供给缺口"
      >
        <button
          type="button"
          class="sob-toggle"
          :aria-expanded="opsPanelOpen"
          :title="opsPanelOpen ? '收起选址联动明细' : '点击查看既有站可靠性与替代缺口'"
          @click="opsPanelOpen = !opsPanelOpen"
        >
          <span class="sob-left">
            <span class="sob-dot" aria-hidden="true"></span>
            <span class="sob-title">可靠供给</span>
          </span>
          <span class="sob-right">
            <span class="sob-summary">
              {{ props.reliabilityNotice || `${replacementCandidates.length} 个候选点可补长期缺口` }}
            </span>
            <svg class="sob-chevron" :class="{ 'is-open': opsPanelOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <div v-if="opsPanelOpen" class="sob-body">
          <p class="sob-desc">
            区域需求固定。按 10 分钟内最可靠的既有站计算缺口，有替代收益时请先比较旧站整改或换桩与新建站成本。
          </p>
          <div v-if="replacementCandidates.length" class="sob-cand-list">
            <button
              v-for="cand in replacementCandidates.slice(0, 4)"
              :key="cand.id"
              type="button"
              class="sob-cand-btn"
              :title="gainTitle(cand.gains)"
              @click="emit('select-candidate', cand)"
            >
              <span class="sob-cand-code">{{ cand.code || cand.id }}</span>
              <span class="sob-cand-tag">替代 +{{ cand.gains.replacementGain.toFixed(2) }}</span>
            </button>
          </div>
        </div>
      </section>

      <!-- G1/G2 建议类型筛选胶囊（仅看 G1/G2 时展示：推荐新增站点 / 改造升级） -->
      <div v-if="hasGapZoneMode" class="action-filter-row" role="group" aria-label="按建议类型筛选">
        <button
          v-for="opt in ACTION_FILTER_OPTIONS"
          :key="opt.value"
          type="button"
          class="action-filter-chip"
          :class="{ 'is-active': actionTypeFilter === opt.value }"
          @click="actionTypeFilter = opt.value"
        >
          {{ opt.label }}
        </button>
      </div>

      <!-- 候选站点卡片列表（方案 C：G1/G2 模式下按「已有推荐落点 / 需手动圈选」分组直达） -->
      <div v-if="props.loading" class="empty-stage">正在加载候选站点…</div>
      <div v-else-if="priorityItems.length === 0" class="empty-stage">
        当前时段暂无符合筛选条件的缺口点位。
      </div>
      <div v-else-if="hasGapZoneMode" class="opt-c-groups">
        <!-- 组 1：已有推荐/自选落点 -->
        <div v-if="gapItemsWithPins.length > 0" class="opt-c-group">
          <div class="opt-c-group-head">
            <span class="opt-c-group-title">已有推荐落点（{{ gapItemsWithPins.length }}）</span>
            <span class="opt-c-group-hint">点卡直达</span>
          </div>
          <ul class="site-card-list" role="list">
            <li v-for="item in gapItemsWithPins" :key="item.id" class="site-card-row">
              <div
                role="button"
                tabindex="0"
                class="opt-c-card"
                :class="{ 'is-selected': item.isSelected, 'is-in-plan': item.isInPlan }"
                :title="item.fullName"
                @click="handleCardClick(item)"
                @keydown.enter.prevent="handleCardClick(item)"
                @keydown.space.prevent="handleCardClick(item)"
              >
                <div class="opt-c-main">
                  <div class="opt-c-top">
                    <span class="sic-code" :class="{ 'is-g1': item.gClass === 'G1', 'is-g2': item.gClass === 'G2' }">{{ item.code }}</span>
                    <strong class="opt-c-gap">{{ item.gapShortText }}</strong>
                    <span v-if="item.isInPlan" class="opt-c-plan-dot" title="已选入当前方案">已选</span>
                  </div>
                  <div class="opt-c-sub">{{ item.badgeText }} · {{ item.supplyDemandText }}</div>
                </div>
                <div class="opt-c-pins">
                  <button
                    v-for="pin in item.pinButtons.slice(0, 3)"
                    :key="pin.id"
                    type="button"
                    class="opt-c-pin-btn"
                    :class="{ 'is-custom': pin.isCustom, 'is-active': props.selectedCandidateId === pin.id }"
                    :title="`${pin.isCustom ? '自选' : '推荐'} ${pin.code}（${pin.minutes.toFixed(1)} 分可达 ${item.code}）`"
                    @click.stop="handlePinBadgeClick(item, pin)"
                  >
                    {{ pin.code }}
                  </button>
                  <span v-if="item.pinButtons.length > 3" class="opt-c-pin-more">+{{ item.pinButtons.length - 3 }}</span>
                </div>
              </div>
            </li>
          </ul>
        </div>

        <!-- 组 2：需手动圈选 -->
        <div v-if="gapItemsNeedPick.length > 0" class="opt-c-group">
          <div class="opt-c-group-head">
            <span class="opt-c-group-title is-warn">需手动圈选（{{ gapItemsNeedPick.length }}）</span>
            <span class="opt-c-group-hint">无预设推荐</span>
          </div>
          <ul class="site-card-list" role="list">
            <li v-for="item in gapItemsNeedPick" :key="item.id" class="site-card-row">
              <div
                role="button"
                tabindex="0"
                class="opt-c-card is-need-pick"
                :class="{ 'is-selected': item.isSelected }"
                :title="item.fullName"
                @click="handleScanGapGrid(item)"
                @keydown.enter.prevent="handleScanGapGrid(item)"
                @keydown.space.prevent="handleScanGapGrid(item)"
              >
                <div class="opt-c-main">
                  <div class="opt-c-top">
                    <span class="sic-code" :class="{ 'is-g1': item.gClass === 'G1', 'is-g2': item.gClass === 'G2' }">{{ item.code }}</span>
                    <strong class="opt-c-gap">{{ item.gapShortText }}</strong>
                  </div>
                  <div class="opt-c-sub">{{ item.supplyDemandText }} · 暂无预设点</div>
                </div>
                <button
                  type="button"
                  class="opt-c-scan-btn"
                  @click.stop="handleScanGapGrid(item)"
                >
                  按格圈选
                </button>
              </div>
            </li>
          </ul>
        </div>
      </div>
      <ul v-else class="site-card-list" role="list">
        <li v-for="item in pagedItems" :key="item.id" class="site-card-row">
          <button
            type="button"
            class="site-item-card"
            :class="{
              'is-selected': item.isSelected,
              'is-in-plan': item.isInPlan,
            }"
            :title="item.fullName"
            @click="handleCardClick(item)"
          >
            <div class="sic-name-row">
              <span class="sic-title-group">
                <span class="sic-code" :class="{ 'is-g1': item.gClass === 'G1', 'is-g2': item.gClass === 'G2' }">{{ item.code }}</span>
                <span class="sic-title">{{ item.title }}</span>
              </span>
              <span v-if="item.isInPlan" class="sic-staged-tag">已入方案</span>
              <span v-else class="sic-badge" :class="item.badgeTone">{{ item.badgeText }}</span>
            </div>
            <div class="sic-metric-row">
              <span>{{ item.metricLeft }}</span>
              <span v-if="item.metricRight">{{ item.metricRight }}</span>
            </div>
            <div class="sic-sub-row">
              <span>{{ item.subLeft }}</span>
              <span v-if="item.subRight">{{ item.subRight }}</span>
            </div>
          </button>

          <!-- Hover 浮现完整名称 -->
          <div class="sic-hover-tip" role="tooltip">
            <strong>{{ item.code }}</strong>
            <span>{{ item.fullName }}</span>
          </div>
        </li>
      </ul>

      <!-- 仅多页且非分组模式下显示底部分页栏，避免单页无效占高 -->
      <footer v-if="!hasGapZoneMode && totalPages > 1" class="locations-footer">
        <button
          type="button"
          class="pager-pill-btn"
          :disabled="currentPage <= 1"
          @click="goPrevPage"
        >
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true">
            <path d="M7.5 2.5 4 6l3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>上一页</span>
        </button>

        <span class="pager-meta">{{ currentPage }} / {{ totalPages }}</span>

        <button
          type="button"
          class="pager-pill-btn"
          :disabled="currentPage >= totalPages"
          @click="goNextPage"
        >
          <span>下一页</span>
          <svg viewBox="0 0 12 12" width="11" height="11" fill="none" aria-hidden="true">
            <path d="M4.5 2.5 8 6l-3.5 3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </footer>
    </section>

    <div
      class="resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左侧面板宽度"
      @pointerdown="startResizeWidth"
    ></div>

    <!-- 国家充电站建设硬性条件规范弹窗 -->
    <Teleport to="body">
      <div
        v-if="standardsModalOpen"
        class="std-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="国家充电站建设硬性条件"
        @click.self="standardsModalOpen = false"
      >
        <section class="std-modal-card">
          <header class="std-modal-head">
            <div>
              <h3>国家充电站建设硬性条件</h3>
              <p>所有预设与地图圈选点位均须满足下列国家标准边界，仅作初步筛选参考</p>
            </div>
            <button
              type="button"
              class="std-close-btn"
              aria-label="关闭规范弹窗"
              @click="standardsModalOpen = false"
            >
              ×
            </button>
          </header>

          <ul class="std-rule-list">
            <li v-for="rule in NATIONAL_SITE_MANDATORY_RULES" :key="rule.code || rule.title" class="std-rule-item">
              <div class="std-rule-top">
                <span class="std-rule-title">{{ rule.title }}</span>
                <span class="std-rule-code">{{ rule.code }}</span>
              </div>
              <p v-for="(pt, ptIdx) in (rule.points || [])" :key="ptIdx" class="std-rule-desc">{{ pt }}</p>
            </li>
          </ul>
        </section>
      </div>
    </Teleport>
  </aside>
</template>

<style scoped>
.left-island {
  position: absolute;
  top: var(--nav-float-offset, 70px);
  left: 68px;
  max-height: calc(100% - 128px);
  width: 332px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: auto;
}

/* 顶部轻量筛选范围条 */
.top-location-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.08));
  background: var(--felt-surface, rgba(255, 255, 255, 0.92));
  backdrop-filter: var(--felt-blur, blur(18px) saturate(160%));
  -webkit-backdrop-filter: var(--felt-blur, blur(18px) saturate(160%));
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.06);
}

.loc-name-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.loc-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
}

.loc-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.loc-filter-wrap {
  position: relative;
}

.loc-filter-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: none;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.045);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-secondary, #475569);
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.loc-filter-trigger:hover,
.loc-filter-trigger.is-open {
  background: rgba(15, 23, 42, 0.085);
  color: var(--text-primary, #111827);
}

.loc-filter-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  min-width: 116px;
  padding: 4px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  box-shadow: 0 10px 26px rgba(15, 23, 42, 0.13);
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.loc-filter-option {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  color: var(--text-secondary, #475569);
  text-align: left;
  cursor: pointer;
}

.loc-filter-option:hover {
  background: rgba(15, 23, 42, 0.05);
  color: var(--text-primary, #111827);
}

.loc-filter-option.is-selected {
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-weight: 600;
}

.loc-range-tag {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
}

/* 主白色圆角卡片容器 */
.locations-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 18px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.08));
  background: var(--felt-surface, rgba(255, 255, 255, 0.94));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow, 0 12px 32px rgba(15, 23, 42, 0.09));
  overflow: visible;
}

.locations-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lh-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.lh-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
}

.lh-count {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
}

.lh-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.lh-icon-btn {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary, #64748b);
  font-size: 12px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.lh-icon-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: var(--text-primary, #111827);
}

.locations-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.subbar-status {
  font-size: 11.5px;
  color: var(--text-muted, #64748b);
}

.subbar-pill {
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.24);
  background: rgba(37, 99, 235, 0.08);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.subbar-pill.is-danger {
  border-color: rgba(220, 38, 38, 0.24);
  background: rgba(220, 38, 38, 0.08);
  color: #dc2626;
}

/* EPC 速勘待审紧凑折叠胶囊 */
.epc-quick-fold {
  border-radius: 10px;
  border: 1px solid rgba(37, 99, 235, 0.18);
  background: rgba(37, 99, 235, 0.045);
  overflow: hidden;
}

.epc-quick-fold.is-open {
  border-color: rgba(37, 99, 235, 0.36);
}

.epc-quick-toggle {
  width: 100%;
  border: none;
  background: transparent;
  padding: 6px 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #1d4ed8);
}

.epc-quick-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #1d4ed8;
}

.epc-quick-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  transition: transform 160ms ease;
}

.epc-quick-chevron.is-open {
  transform: rotate(180deg);
}

.epc-quick-body {
  padding: 4px 9px 8px;
  border-top: 1px solid rgba(37, 99, 235, 0.14);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.epc-quick-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.epc-quick-point {
  min-width: 0;
  font-size: 11px;
  color: var(--text-secondary, #475569);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.epc-promote-btn {
  flex: none;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.32);
  background: #2563eb;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}

.epc-promote-btn:hover {
  background: #1d4ed8;
}

:global(:root[data-theme='dark']) .epc-quick-fold {
  border-color: rgba(96, 165, 250, 0.24);
  background: rgba(59, 130, 246, 0.1);
}

:global(:root[data-theme='dark']) .epc-quick-title {
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .epc-quick-body {
  border-top-color: rgba(96, 165, 250, 0.16);
}

/* 当前方案多站高亮暂存条 */
.staged-plan-tray {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 11px;
  border: 1px solid rgba(5, 150, 105, 0.34);
  background: linear-gradient(180deg, rgba(16, 185, 129, 0.1), rgba(16, 185, 129, 0.05));
}

.spt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.spt-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  font-weight: 700;
  color: #047857;
}

.spt-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #059669;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.24);
  flex-shrink: 0;
}

.spt-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.spt-save-btn {
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid rgba(5, 150, 105, 0.42);
  background: #059669;
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.spt-save-btn:hover {
  background: #047857;
}

.spt-clear-btn {
  border: none;
  background: transparent;
  padding: 0 2px;
  font-size: 11px;
  font-weight: 500;
  color: #64748b;
  cursor: pointer;
}

.spt-clear-btn:hover {
  color: #dc2626;
}

.spt-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.spt-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  border: 1px solid rgba(5, 150, 105, 0.34);
  background: rgba(255, 255, 255, 0.92);
  color: #065f46;
  overflow: hidden;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

.spt-chip.is-active {
  border-color: #059669;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.22);
}

.spt-chip-focus {
  border: none;
  background: transparent;
  padding: 2px 6px 2px 8px;
  font-size: 11px;
  font-weight: 700;
  color: inherit;
  cursor: pointer;
}

.spt-chip-remove {
  border: none;
  border-left: 1px solid rgba(5, 150, 105, 0.16);
  background: transparent;
  padding: 2px 6px 2px 5px;
  font-size: 12px;
  line-height: 1;
  color: #64748b;
  cursor: pointer;
}

.spt-chip-remove:hover {
  background: rgba(220, 38, 38, 0.1);
  color: #dc2626;
}

.inline-error {
  margin: 0;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(220, 38, 38, 0.08);
  color: #dc2626;
  font-size: 11.5px;
}

.empty-stage {
  padding: 26px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--text-muted, #64748b);
  line-height: 1.5;
}

/* 候选站点卡片列表 */
.site-card-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* 简洁 3 行站点卡：醒目编号 + 加粗站名 + 单一诚实结论胶囊 */
.site-item-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  box-shadow: none;
  text-align: left;
  cursor: pointer;
  transition: border-color 140ms var(--ease-out), background-color 140ms var(--ease-out), box-shadow 140ms var(--ease-out);
}

.site-item-card:hover {
  background: #f8fafc;
  border-color: rgba(15, 23, 42, 0.16);
}

.site-item-card.is-selected {
  background: #eff6ff;
  border-color: #2563eb;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.14);
}

.site-item-card.is-muted {
  background: rgba(248, 250, 252, 0.9);
}

.site-item-card.is-muted.is-selected {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.24);
  box-shadow: none;
}

.site-item-card.is-in-plan {
  background: rgba(16, 185, 129, 0.08);
  border-color: rgba(5, 150, 105, 0.56);
  box-shadow: inset 3px 0 0 #059669;
}

.site-item-card.is-in-plan.is-selected {
  background: rgba(16, 185, 129, 0.13);
  border-color: #059669;
  box-shadow: inset 3px 0 0 #059669, 0 0 0 2px rgba(16, 185, 129, 0.16);
}

.sic-name-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.sic-title-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.sic-code {
  flex-shrink: 0;
  min-width: 28px;
  height: 20px;
  padding: 0 6px;
  border-radius: 6px;
  background: #0f172a;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.site-item-card.is-selected .sic-code {
  background: #2563eb;
}

.sic-code.is-g1 {
  background: #ea580c;
}

.sic-code.is-g2 {
  background: #d97706;
}

.site-item-card.is-muted .sic-code {
  background: #64748b;
}

.sic-staged-tag {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: #059669;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.sic-title {
  font-size: 14px;
  font-weight: 700;
  color: #0f172a;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.site-item-card.is-muted .sic-title {
  color: #475569;
}

.sic-metric-row,
.sic-sub-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.35;
}

.sic-metric-row {
  color: #475569;
}

.sic-sub-row {
  color: #64748b;
}

.sic-sub-row > span:first-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sic-sub-row > span:last-child {
  flex-shrink: 0;
  white-space: nowrap;
  color: #1d4ed8;
  font-weight: 600;
}

.skip-fold-wrap {
  margin-top: 2px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.skip-fold-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-radius: 9px;
  border: 1px dashed rgba(15, 23, 42, 0.16);
  background: transparent;
  color: #64748b;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.skip-fold-toggle:hover {
  background: rgba(15, 23, 42, 0.03);
  color: #334155;
}

.skip-fold-caret {
  display: inline-block;
  transition: transform 0.15s ease;
}

.skip-fold-caret.is-open {
  transform: rotate(90deg);
}

.site-card-list.is-skip-list {
  gap: 6px;
}

.sic-address {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  color: var(--text-muted, #6b7280);
  min-width: 0;
}

.sic-address span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sic-pin {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  color: #9ca3af;
}

.site-card-row {
  position: relative;
}

.sic-hover-tip {
  position: absolute;
  left: calc(100% + 10px);
  top: 50%;
  transform: translateY(-50%) translateX(-4px);
  width: max-content;
  min-width: 140px;
  max-width: 240px;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(16px);
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.12);
  display: flex;
  flex-direction: column;
  gap: 2px;
  pointer-events: none;
  opacity: 0;
  z-index: 45;
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.site-card-row:hover .sic-hover-tip {
  opacity: 1;
  transform: translateY(-50%) translateX(0);
}

.sic-hover-tip strong {
  font-size: 11px;
  font-weight: 600;
  color: #2563eb;
}

.sic-hover-tip span {
  font-size: 12px;
  font-weight: 500;
  color: #111827;
  line-height: 1.35;
}

/* 右侧单一诚实结论徽章 */
.sic-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.action-filter-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.action-filter-chip {
  padding: 2.5px 9px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(248, 250, 252, 0.9);
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.action-filter-chip:hover {
  border-color: rgba(37, 99, 235, 0.35);
  color: #1e293b;
}

.action-filter-chip.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.sic-badge.is-new-site {
  background: #fff7ed;
  border-color: rgba(234, 88, 12, 0.3);
  color: #c2410c;
}

.sic-badge.is-upgrade {
  background: #ecfdf5;
  border-color: rgba(5, 150, 105, 0.28);
  color: #047857;
}

.sic-badge.is-new {
  background: #fff7ed;
  border-color: rgba(234, 88, 12, 0.2);
  color: #c2410c;
}

.sic-badge.is-expand {
  background: #fffbeb;
  border-color: rgba(245, 158, 11, 0.25);
  color: #b45309;
}

.sic-badge.is-blind {
  background: #eff6ff;
  border-color: rgba(37, 99, 235, 0.22);
  color: #1d4ed8;
}

.sic-badge.is-skip {
  background: #f1f5f9;
  border-color: rgba(100, 116, 139, 0.16);
  color: #64748b;
}

:global(:root[data-theme='dark']) .site-item-card {
  background: rgba(30, 41, 59, 0.65);
  border-color: rgba(148, 163, 184, 0.18);
}

:global(:root[data-theme='dark']) .site-item-card.is-selected {
  background: rgba(37, 99, 235, 0.2);
  border-color: #60a5fa;
}

:global(:root[data-theme='dark']) .site-item-card.is-muted {
  background: rgba(15, 23, 42, 0.45);
}

:global(:root[data-theme='dark']) .sic-title {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .sic-metric-row {
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .action-filter-chip {
  background: rgba(30, 41, 59, 0.72);
  border-color: rgba(148, 163, 184, 0.25);
  color: #cbd5e1;
}

:global(:root[data-theme='dark']) .action-filter-chip.is-active {
  background: #3b82f6;
  border-color: #3b82f6;
  color: #ffffff;
}

:global(:root[data-theme='dark']) .sic-badge.is-new-site {
  background: rgba(234, 88, 12, 0.2);
  border-color: rgba(251, 146, 60, 0.4);
  color: #fdba74;
}

:global(:root[data-theme='dark']) .sic-badge.is-upgrade {
  background: rgba(5, 150, 105, 0.2);
  border-color: rgba(52, 211, 153, 0.4);
  color: #6ee7b7;
}

/* 方案 C · 推荐 / 圈选分组型样式 */
.opt-c-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 430px;
  overflow-y: auto;
  padding-right: 2px;
}

.opt-c-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.opt-c-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
}

.opt-c-group-title {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f172a;
}

.opt-c-group-title.is-warn {
  color: #b45309;
}

.opt-c-group-hint {
  font-size: 10.5px;
  color: #64748b;
}

.opt-c-card {
  width: 100%;
  padding: 9px 10px;
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}

.opt-c-card:hover {
  background: #f8fafc;
  border-color: rgba(15, 23, 42, 0.16);
}

.opt-c-card.is-selected {
  background: #eff6ff;
  border-color: #2563eb;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.14);
}

.opt-c-card.is-in-plan {
  border-color: rgba(5, 150, 105, 0.56);
  box-shadow: inset 3px 0 0 #059669;
}

.opt-c-card.is-need-pick {
  border-style: dashed;
  border-color: rgba(217, 119, 6, 0.58);
  background: rgba(254, 243, 199, 0.28);
}

.opt-c-card.is-need-pick:hover {
  background: rgba(254, 243, 199, 0.52);
}

.opt-c-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.opt-c-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.opt-c-gap {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.opt-c-plan-dot {
  padding: 1px 6px;
  border-radius: 999px;
  background: #059669;
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}

.opt-c-sub {
  font-size: 11px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.opt-c-pins {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.opt-c-pin-btn {
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.24);
  background: rgba(37, 99, 235, 0.1);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease, transform 140ms ease;
}

.opt-c-pin-btn:hover,
.opt-c-pin-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.opt-c-pin-btn.is-custom {
  background: rgba(5, 150, 105, 0.12);
  border-color: rgba(5, 150, 105, 0.34);
  color: #047857;
}

.opt-c-pin-btn.is-custom:hover,
.opt-c-pin-btn.is-custom.is-active {
  background: #059669;
  border-color: #059669;
  color: #ffffff;
}

.opt-c-pin-more {
  font-size: 10.5px;
  font-weight: 700;
  color: #64748b;
}

.opt-c-scan-btn {
  flex-shrink: 0;
  padding: 5px 10px;
  border-radius: 999px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease;
}

.opt-c-scan-btn:hover {
  background: #1d4ed8;
}

:global(:root[data-theme='dark']) .opt-c-group-title,
:global(:root[data-theme='dark']) .opt-c-gap {
  color: #f1f5f9;
}

:global(:root[data-theme='dark']) .opt-c-group-title.is-warn {
  color: #fcd34d;
}

:global(:root[data-theme='dark']) .opt-c-group-hint,
:global(:root[data-theme='dark']) .opt-c-sub,
:global(:root[data-theme='dark']) .opt-c-pin-more {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .opt-c-card {
  background: rgba(30, 41, 59, 0.65);
  border-color: rgba(148, 163, 184, 0.18);
}

:global(:root[data-theme='dark']) .opt-c-card.is-selected {
  background: rgba(37, 99, 235, 0.22);
  border-color: #60a5fa;
}

:global(:root[data-theme='dark']) .opt-c-card.is-need-pick {
  background: rgba(217, 119, 6, 0.14);
  border-color: rgba(251, 191, 36, 0.45);
}

:global(:root[data-theme='dark']) .opt-c-pin-btn {
  background: rgba(59, 130, 246, 0.2);
  border-color: rgba(96, 165, 250, 0.35);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .opt-c-pin-btn.is-active {
  background: #3b82f6;
  border-color: #3b82f6;
  color: #ffffff;
}

:global(:root[data-theme='dark']) .sic-sub-row,
:global(:root[data-theme='dark']) .skip-fold-toggle {
  color: #94a3b8;
}

:global(:root[data-theme='dark']) .sic-code {
  background: #334155;
}

:global(:root[data-theme='dark']) .action-filter-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.action-filter-chip {
  padding: 2.5px 9px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.1);
  background: rgba(248, 250, 252, 0.9);
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}

.action-filter-chip:hover {
  border-color: rgba(37, 99, 235, 0.35);
  color: #1e293b;
}

.action-filter-chip.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
  font-weight: 600;
}

.sic-badge.is-new-site {
  background: #fff7ed;
  border-color: rgba(234, 88, 12, 0.3);
  color: #c2410c;
}

.sic-badge.is-upgrade {
  background: #ecfdf5;
  border-color: rgba(5, 150, 105, 0.28);
  color: #047857;
}

.sic-badge.is-new {
  background: rgba(234, 88, 12, 0.2);
  color: #fdba74;
}

:global(:root[data-theme='dark']) .sic-badge.is-expand {
  background: rgba(245, 158, 11, 0.2);
  color: #fcd34d;
}

:global(:root[data-theme='dark']) .sic-badge.is-blind {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .sic-badge.is-skip {
  background: rgba(100, 116, 139, 0.2);
  color: #cbd5e1;
}

/* 底部 < Back / Next > 翻页栏 */
.locations-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 4px;
}

.pager-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.16);
  background: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  color: #111827;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.pager-pill-btn:hover:not(:disabled) {
  background: #f8fafc;
  border-color: rgba(15, 23, 42, 0.3);
}

.pager-pill-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.pager-meta {
  font-size: 11px;
  color: var(--text-muted, #64748b);
  font-variant-numeric: tabular-nums;
}

.resize-handle {
  position: absolute;
  top: 48px;
  right: -4px;
  bottom: 16px;
  width: 8px;
  cursor: col-resize;
}

/* 规范弹窗 */
.std-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(15, 23, 42, 0.36);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.std-modal-card {
  width: min(520px, 100%);
  max-height: 82vh;
  overflow-y: auto;
  padding: 18px 20px;
  border-radius: 16px;
  background: #ffffff;
  box-shadow: 0 20px 50px rgba(15, 23, 42, 0.22);
}

.std-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.std-modal-head h3 {
  margin: 0 0 4px;
  font-size: 15px;
  color: #0f172a;
}

.std-modal-head p {
  margin: 0;
  font-size: 12px;
  color: #64748b;
}

.std-close-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.06);
  font-size: 16px;
  color: #475569;
  cursor: pointer;
}

.std-rule-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.std-rule-item {
  padding: 10px 12px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid rgba(15, 23, 42, 0.06);
}

.std-rule-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.std-rule-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #0f172a;
}

.std-rule-code {
  font-size: 11px;
  color: #2563eb;
  font-weight: 500;
}

.std-rule-desc {
  margin: 0;
  font-size: 11.5px;
  color: #475569;
  line-height: 1.5;
}

.site-ops-fold {
  margin: 0 12px 8px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(15, 23, 42, 0.025);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.site-ops-fold.is-open {
  border-color: rgba(234, 88, 12, 0.24);
  background: rgba(234, 88, 12, 0.04);
}

.sob-toggle {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 6px 9px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: var(--text-primary, #0f172a);
}

.sob-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sob-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #ea580c;
  flex: none;
}

.sob-title {
  font-size: 11.5px;
  font-weight: 700;
  white-space: nowrap;
}

.sob-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.sob-summary {
  font-size: 11px;
  font-weight: 600;
  color: #c2410c;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sob-chevron {
  width: 12px;
  height: 12px;
  color: #64748b;
  flex: none;
  transition: transform 160ms ease;
}

.sob-chevron.is-open {
  transform: rotate(180deg);
}

.sob-body {
  padding: 6px 9px 8px;
  border-top: 1px solid rgba(15, 23, 42, 0.06);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sob-desc {
  margin: 0;
  font-size: 11px;
  color: #475569;
  line-height: 1.45;
}

.sob-desc strong {
  color: #c2410c;
}

.sob-cand-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.sob-cand-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.78);
  color: #0f172a;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.sob-cand-btn:hover {
  border-color: rgba(234, 88, 12, 0.42);
}

.sob-cand-tag {
  color: #c2410c;
  font-weight: 700;
}

:global(:root[data-theme='dark']) .site-ops-fold {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}

:global(:root[data-theme='dark']) .sob-summary,
:global(:root[data-theme='dark']) .sob-desc strong,
:global(:root[data-theme='dark']) .sob-cand-tag {
  color: #fdba74;
}

:global(:root[data-theme='dark']) .sob-cand-btn {
  background: rgba(255, 255, 255, 0.05);
  border-color: rgba(255, 255, 255, 0.10);
  color: #f1f5f9;
}

.sic-ops-tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}

.sic-tag-ico {
  width: 10px;
  height: 10px;
  flex-shrink: 0;
}

.sic-ops-tag.is-single {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
}

.sic-ops-tag.is-new {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
}

:global(:root[data-theme='dark']) .sic-ops-tag.is-new {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .sic-ops-tag.is-single {
  background: rgba(245, 158, 11, 0.22);
  color: #fcd34d;
}

.sic-rob-tag {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}

.sic-rob-tag.is-robust {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}

.sic-rob-tag.is-sensitive {
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
}

.sob-dot.is-retrofit {
  background: #d97706;
}

.sob-retrofit-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.03);
}

.sob-retrofit-main {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sob-retrofit-main strong {
  font-size: 11px;
  color: var(--text-primary, #0f172a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sob-retrofit-main span {
  font-size: 10px;
  color: var(--text-muted, #64748b);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sob-retrofit-rm {
  border: 0;
  background: transparent;
  color: #94a3b8;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 4px;
}

.sob-retrofit-rm:hover {
  color: #dc2626;
}
</style>
