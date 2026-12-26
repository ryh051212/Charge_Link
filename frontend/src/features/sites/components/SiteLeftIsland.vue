<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NATIONAL_SITE_MANDATORY_RULES } from '../models/siteSelection.js'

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
  selectedCandidateId: { type: String, default: '' },
  stagedCandidateIds: { type: Array, default: () => [] },
  bestCandidateId: { type: String, default: '' },
  postImpact: { type: Object, default: null },
  spatialImpact: { type: Object, default: null },
  reliabilityNotice: { type: String, default: '' },
  allPeriodJensen: { type: Object, default: null },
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
const filterMenuOpen = ref(false)
const filterMenuRef = ref(null)
const currentPage = ref(1)
// 默认收起长期替代候选清单。
const opsPanelOpen = ref(false)
// EPC 速勘待审列表默认折叠，仅在存在速勘记录时显示胶囊
const epcPanelOpen = ref(false)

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

// 若处于圈选缓冲态且存在圈内空白蓝区，优先列出蓝区供落点；否则列出候选站点卡片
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
        title: `蓝区 R${idx + 1}`,
        fullName: `可建蓝区 ${region.label || `R${idx + 1}`}（面积约 ${areaWan} 万㎡）`,
        address: `面积约 ${areaWan} 万㎡ · ${centerText}`,
        badgeText: '可落位',
        badgeTone: 'is-very-high',
        isSelected: props.selectedContourRegionId === region.regionId,
        raw: region,
      }
    })
  }

  return filteredCandidates.value.map((cand, index) => {
    const badge = resolveCandidateBadge(cand)
    const parts = []
    const nearestDistM = cand.nearestExistingStation?.distM ?? cand.nearestStationDistM ?? cand.nearestStationDistanceM
    if (cand.gridId) parts.push(`网格 ${cand.gridId}`)
    if (typeof nearestDistM === 'number' && Number.isFinite(nearestDistM)) {
      parts.push(`距既有站 ${Math.round(nearestDistM)}m`)
    }
    if (typeof cand.estimatedLandPricePerM2 === 'number') {
      parts.push(`¥${cand.estimatedLandPricePerM2}/㎡`)
    }
    const hasNativeScore = typeof cand.baseScore === 'number'
      ? cand.baseScore > 0
      : (typeof cand.score === 'number' && cand.score > 0)
    if (hasNativeScore && typeof cand.score === 'number' && Number.isFinite(cand.score)) {
      parts.push(`综合 ${cand.score.toFixed(1)}`)
    }
    const fullName = cand.name || cand.label || cand.id
    return {
      kind: 'candidate',
      id: cand.id,
      title: formatCandidateCode(cand, index),
      fullName,
      address: parts.join(' · ') || '魏都区候选点位',
      badgeText: badge.text,
      badgeTone: badge.tone,
      gTag: cand.gMeta
        ? (cand.shortfallTag ? `${cand.gMeta.shortLabel}·${cand.shortfallTag}` : cand.gMeta.shortLabel)
        : '',
      gTagTone: cand.gMeta?.tone || 'neutral',
      opsTag: cand.gains?.mode === 'capacity_gap'
        ? (cand.gains.capacityGapGain > 0 ? '补能扩容' : '')
        : (cand.gains?.replacementGain > 0 ? '长期替代' : ''),
      opsReason: gainTitle(cand.gains),
      robustnessStatus: cand.robustnessStatus || null,
      robustnessLabel: cand.robustnessLabel || '',
      maxRegretPeakPct: cand.maxRegretPeakPct ?? null,
      pRobustPass: cand.pRobustPass ?? null,
      isSelected: props.selectedCandidateId === cand.id,
      isInPlan: stagedIdSet.value.has(cand.id),
      raw: cand,
    }
  })
})

const totalPages = computed(() => Math.max(1, Math.ceil(displayItems.value.length / PAGE_SIZE)))

const pagedItems = computed(() => {
  const safePage = Math.min(currentPage.value, totalPages.value)
  const start = (safePage - 1) * PAGE_SIZE
  return displayItems.value.slice(start, start + PAGE_SIZE)
})

watch(
  [filterMode, hasActiveBuffer, () => displayItems.value.length],
  () => {
    if (currentPage.value > totalPages.value) {
      currentPage.value = 1
    }
  },
)

function resolveCandidateBadge(cand) {
  if (cand.id === props.bestCandidateId || cand.tier === 'very_high' || (cand.score ?? 0) >= 85) {
    return { text: '强烈推荐', tone: 'is-very-high' }
  }
  if (cand.isHighDemandLowSupply || cand.isHighValueLandPrice || (cand.score ?? 0) >= 72) {
    return { text: '优先推荐', tone: 'is-high' }
  }
  return { text: '备选', tone: 'is-medium' }
}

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
          <h2 class="lh-title">{{ hasActiveBuffer ? '圈内可建位置' : '全部候选站点' }}</h2>
          <span class="lh-count">{{ displayItems.length }}</span>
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
        <span class="subbar-status">{{ props.planStatus.label }}</span>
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
              ✓ {{ cand.code || cand.id }}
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

      <!-- 方案 1C：全时段综合 · 琴生偏差 / VSS 敏感性对照卡（路径 B 默认真源，路径 A 降格为敏感性对照） -->
      <section v-if="props.allPeriodJensen?.jensenBias" class="jensen-card" aria-label="琴生偏差与 VSS 敏感性对照卡">
        <div class="jc-head">
          <span class="jc-title">全时段路径 B 真源 · 琴生/VSS 对照</span>
          <span class="jc-count">
            {{ props.allPeriodJensen.validScenarioCount }}/{{ props.allPeriodJensen.totalScenarioCount }} 情景
          </span>
        </div>
        <div class="jc-metrics">
          <span>路径 B 缺口 <strong>{{ props.allPeriodJensen.jensenBias.totalGapB }} 辆</strong></span>
          <span>路径 A <strong>{{ props.allPeriodJensen.jensenBias.totalGapA }} 辆</strong></span>
          <span class="jc-delta">
            偏差 {{ props.allPeriodJensen.jensenBias.deltaGapBMinusA >= 0 ? '+' : '' }}{{ props.allPeriodJensen.jensenBias.deltaGapBMinusA }} 辆
            ({{ props.allPeriodJensen.jensenBias.deltaPctOfGapB }}%)
          </span>
        </div>
        <div v-if="props.allPeriodJensen.candidateRobustness" class="jc-sub">
          <span>Top-5 Jaccard {{ props.allPeriodJensen.candidateRobustness.top5_jaccard }}</span>
          <span v-if="props.allPeriodJensen.candidateRobustness.vss_summary?.k3">
            · K=3 VSS {{ props.allPeriodJensen.candidateRobustness.vss_summary.k3.vssVehicles }} 辆
          </span>
          <span v-if="props.allPeriodJensen.candidateRobustness.p_robustness?.by_k?.k3">
            · 高峰遗憾 {{ props.allPeriodJensen.candidateRobustness.p_robustness.by_k.k3.maxRegretPeakPct }}%
            ({{ props.allPeriodJensen.candidateRobustness.p_robustness.by_k.k3.pRobustPass ? '≤10% 达标' : '>10% 超限' }})
          </span>
        </div>
      </section>

      <!-- 候选站点卡片列表 -->
      <div v-if="props.loading" class="empty-stage">正在加载候选站点…</div>
      <div v-else-if="pagedItems.length === 0" class="empty-stage">
        当前筛选条件下暂无候选站点，可切换筛选或直接在地图空白处点击圈选。
      </div>
      <ul v-else class="site-card-list" role="list">
        <li v-for="item in pagedItems" :key="item.id" class="site-card-row">
          <button
            type="button"
            class="site-item-card"
            :class="{ 'is-selected': item.isSelected, 'is-in-plan': item.isInPlan }"
            :title="item.fullName"
            @click="handleCardClick(item)"
          >
            <div class="sic-left">
              <div class="sic-title-row">
                <span class="sic-title">{{ item.title }}</span>
                <span v-if="item.gTag" class="sic-ops-tag" :title="item.opsReason || item.gTag">
                  {{ item.gTag }}
                </span>
                <span v-if="item.isInPlan" class="sic-staged-tag">✓ 已入方案</span>
                <span
                  v-if="item.robustnessLabel"
                  class="sic-rob-tag"
                  :class="item.robustnessStatus === 'robust' ? 'is-robust' : 'is-sensitive'"
                  :title="item.maxRegretPeakPct != null ? `高峰最大相对遗憾 ${item.maxRegretPeakPct}%` : item.robustnessLabel"
                >
                  {{ item.robustnessLabel }}
                </span>
                <span
                  v-if="item.opsTag"
                  class="sic-ops-tag is-single"
                  :title="item.opsReason"
                >
                  {{ item.opsTag }}
                </span>
              </div>
              <div class="sic-address">
                <svg class="sic-pin" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
                  <path d="M7 1.2a4.1 4.1 0 0 0-4.1 4.1c0 3 4.1 7.5 4.1 7.5s4.1-4.5 4.1-7.5A4.1 4.1 0 0 0 7 1.2Zm0 5.6a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z" />
                </svg>
                <span>{{ item.address }}</span>
              </div>
            </div>

            <span class="sic-badge" :class="item.badgeTone">
              <i class="sic-badge-dot" aria-hidden="true"></i>
              <span>{{ item.badgeText }}</span>
            </span>
          </button>

          <!-- Hover 浮现具体站点全称 -->
          <div class="sic-hover-tip" role="tooltip">
            <strong>{{ item.title }}</strong>
            <span>{{ item.fullName }}</span>
          </div>
        </li>
      </ul>

      <!-- 底部左右胶囊翻页按钮（严格仿照参考图 < Back / Next >） -->
      <footer class="locations-footer">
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

/* 去多层厚重白卡嵌套：单层素底 + 轻发丝线，选中态清晰柔和 */
.site-item-card {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  border-bottom-color: rgba(15, 23, 42, 0.06);
  background: transparent;
  box-shadow: none;
  text-align: left;
  cursor: pointer;
  transition: transform 140ms var(--ease-out), border-color 140ms var(--ease-out), background-color 140ms var(--ease-out);
}

.site-item-card:hover {
  background: rgba(15, 23, 42, 0.035);
  border-color: rgba(37, 99, 235, 0.24);
  box-shadow: none;
}

.site-item-card.is-selected {
  background: rgba(37, 99, 235, 0.075);
  border-color: rgba(37, 99, 235, 0.48);
  box-shadow: none;
}

.site-item-card.is-in-plan {
  background: rgba(16, 185, 129, 0.095);
  border-color: rgba(5, 150, 105, 0.56);
  box-shadow: inset 3px 0 0 #059669;
}

.site-item-card.is-in-plan.is-selected {
  background: rgba(16, 185, 129, 0.14);
  border-color: #059669;
  box-shadow: inset 3px 0 0 #059669, 0 0 0 2px rgba(16, 185, 129, 0.18);
}

.sic-left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.sic-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sic-staged-tag {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 999px;
  background: #059669;
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.45;
  white-space: nowrap;
}

.sic-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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

/* 右侧柔和微胶囊徽章（去掉刺眼高饱和色块） */
.sic-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.sic-badge-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.sic-badge.is-very-high {
  background: rgba(16, 185, 129, 0.11);
  border-color: rgba(16, 185, 129, 0.24);
  color: #059669;
}

.sic-badge.is-high {
  background: rgba(37, 99, 235, 0.09);
  border-color: rgba(37, 99, 235, 0.22);
  color: #1d4ed8;
}

.sic-badge.is-medium {
  background: rgba(245, 158, 11, 0.11);
  border-color: rgba(245, 158, 11, 0.26);
  color: #b45309;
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
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}

.sic-ops-tag.is-single {
  background: rgba(217, 119, 6, 0.14);
  color: #b45309;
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

.jensen-card {
  margin: 0 12px 10px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(37, 99, 235, 0.06);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.jc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 700;
  color: #1d4ed8;
}

.jc-count {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.14);
}

.jc-metrics,
.jc-sub {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: #334155;
  font-variant-numeric: tabular-nums;
}

.jc-delta {
  color: #b45309;
  font-weight: 600;
}

:global(:root[data-theme='dark']) .jensen-card {
  background: rgba(59, 130, 246, 0.14);
  border-color: rgba(96, 165, 250, 0.28);
}

:global(:root[data-theme='dark']) .jc-head {
  color: #93c5fd;
}

:global(:root[data-theme='dark']) .jc-metrics,
:global(:root[data-theme='dark']) .jc-sub {
  color: #cbd5e1;
}
</style>
