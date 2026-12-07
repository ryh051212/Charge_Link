<script setup>
import { computed, ref, watch } from 'vue'
import {
  LAND_ACQUISITION_MODES,
  SITE_SEARCH_RADIUS_OPTIONS,
  SITE_STATION_CLEARANCE_OPTIONS,
  STATION_POWER_OPTIONS,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'

// 图形化选址与建站参数面板（支持同时嵌入 3D 实地勘验左侧悬浮栏与 2D 抽屉「可建与参数」页）：
// 1. 拟建充电站配置（站型/枪数/功率，3D 模式下额外提供站棚朝向与主减压提示）；
// 2. 用地合作模式（3 图标卡 + 100% 成本构成堆栈条 + 回本周期徽章）；
// 3. 空间筛选条件（实时联动 SVG 空间图解 + 3 滑块 + 4 剔除图例芯片）；
// 4. 求解硬约束（情景预设 + 3 项实时余量仪表条 + 求解一致性状态条）。

const props = defineProps({
  candidate: { type: Object, default: null },
  stationConfig: { type: Object, default: null },
  landMode: { type: String, default: 'coop' },
  bufferRadiusM: { type: Number, default: 1000 },
  bufferStationClearanceM: { type: Number, default: 200 },
  maxLandPricePerM2: { type: Number, default: null },
  maxBudgetWan: { type: Number, default: null },
  maxTransformerKva: { type: Number, default: null },
  maxQueueMinutes: { type: Number, default: null },
  rejectedCandidates: { type: Array, default: () => [] },
  solverComparison: { type: Object, default: null },
  decisionImpact: { type: Object, default: null },
  postImpact: { type: Object, default: null },
  localImpact: { type: Object, default: null },
  show3dHeading: { type: Boolean, default: false },
  stationHeadingDeg: { type: Number, default: 12 },
  showContourView: { type: Boolean, default: false },
  contourViewMode: { type: String, default: 'vector' },
  contourViewModes: { type: Array, default: () => [] },
  compact: { type: Boolean, default: false },
})

const emit = defineEmits([
  'select-station-tier',
  'change-station-config',
  'update:station-heading-deg',
  'change-land-mode',
  'change-buffer-radius',
  'change-station-clearance',
  'change-max-land-price',
  'reset-spatial-filters',
  'change-max-budget-wan',
  'change-max-transformer-kva',
  'change-max-queue-minutes',
  'reset-solver-constraints',
  'change-contour-view-mode',
])

const TIER_SUB_LABELS = {
  micro: '社区补盲',
  standard: '标准主力',
  hub: '商圈超充',
}

const COOP_SUB_LABELS = {
  coop: '零地租 · 抽成',
  lease: '固定年付 · 稳健',
  buy: '重资产 · 零分成',
}

const COOP_FALLBACK_SPLIT = {
  coop: { equip: 62, land: 10, opex: 28, payback: '2.8 年' },
  lease: { equip: 52, land: 31, opex: 17, payback: '3.4 年' },
  buy: { equip: 38, land: 50, opex: 12, payback: '5.1 年' },
}

const SPATIAL_PRICE_TICKS = [1800, 2200, 2600, 3000]
const PARCEL_SAMPLES = [
  { x: 102, y: 26, w: 42, h: 22, price: 1650, fill: '#bbf7d0', stroke: '#4ade80' },
  { x: 194, y: 20, w: 46, h: 24, price: 2150, fill: '#bae6fd', stroke: '#38bdf8' },
  { x: 188, y: 74, w: 48, h: 24, price: 2850, fill: '#fde68a', stroke: '#f59e0b' },
  { x: 96, y: 72, w: 44, h: 22, price: 1900, fill: '#bbf7d0', stroke: '#4ade80' },
]

// 折叠控制：3D 面板下空间/约束默认展开，支持用户按需收起某一区块聚焦画布
const collapsed = ref({
  station: false,
  coop: false,
  spatial: false,
  constraints: false,
})

function toggleSection(key) {
  collapsed.value[key] = !collapsed.value[key]
}

const activeStationConfig = computed(() => (
  props.stationConfig || props.postImpact?.stationConfig || props.candidate?.stationConfig || {
    tier: 'standard',
    tierLabel: '标准中型站',
    gunCount: 10,
    gunPowerKw: 120,
    totalPowerKw: 1200,
    transformerKva: 800,
    requiredAreaM2: 380,
  }
))

function stepGunCount(delta) {
  const current = Number(activeStationConfig.value?.gunCount) || 10
  const next = Math.max(2, Math.min(32, current + delta))
  if (next !== current) emit('change-station-config', { gunCount: next })
}

function selectGunPower(kw) {
  if (activeStationConfig.value?.gunPowerKw !== kw) {
    emit('change-station-config', { gunPowerKw: kw })
  }
}

// 本地草稿用于拖动滑块时保持 60fps 图形流畅刷新，松手（change）再触发重算
const bufferDraftM = ref(props.bufferRadiusM)
const clearanceDraftM = ref(props.bufferStationClearanceM)
const priceDraft = ref(props.maxLandPricePerM2 ?? 2400)
const budgetDraft = ref(props.maxBudgetWan ?? 300)
const kvaDraft = ref(props.maxTransformerKva ?? 1600)
const queueDraft = ref(props.maxQueueMinutes ?? 8)

watch(() => props.bufferRadiusM, v => { bufferDraftM.value = v })
watch(() => props.bufferStationClearanceM, v => { clearanceDraftM.value = v })
watch(() => props.maxLandPricePerM2, v => { if (v != null) priceDraft.value = v })
watch(() => props.maxBudgetWan, v => { if (v != null) budgetDraft.value = v })
watch(() => props.maxTransformerKva, v => { if (v != null) kvaDraft.value = v })
watch(() => props.maxQueueMinutes, v => { if (v != null) queueDraft.value = v })

function clampInt(raw, min, max, step = 1) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return min
  const snapped = step > 1 ? Math.round(n / step) * step : Math.round(n)
  return Math.max(min, Math.min(max, snapped))
}

function rangePctStyle(val, min, max, color = '#0284c7') {
  const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100))
  return { '--pct': `${pct.toFixed(1)}%`, '--range-color': color }
}

function commitBufferRadius(val = bufferDraftM.value) {
  const next = clampInt(val, 250, 2500)
  bufferDraftM.value = next
  if (next !== props.bufferRadiusM) emit('change-buffer-radius', next)
}

function commitClearance(val = clearanceDraftM.value) {
  const next = clampInt(val, 150, 500)
  clearanceDraftM.value = next
  if (next !== props.bufferStationClearanceM) emit('change-station-clearance', next)
}

function commitLandPrice(val = priceDraft.value) {
  const next = clampInt(val, 1000, 6000)
  priceDraft.value = next
  if (next !== props.maxLandPricePerM2) emit('change-max-land-price', next)
}

function toggleLandPriceUnlimited() {
  if (props.maxLandPricePerM2 == null) {
    commitLandPrice(priceDraft.value)
  } else {
    emit('change-max-land-price', null)
  }
}

function formatRadiusLabel(r) {
  return r >= 1000 ? `${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)}km` : `${r}m`
}

// 100% 成本构成堆栈条（优先绑定真实测算，兜底按合作模式展示典型比例）
const costBreakdown = computed(() => {
  const fin = props.decisionImpact?.finance
  const capexItems = fin?.capexItems || []
  const equipWan = capexItems.find(i => i.key === 'equip')?.valueWan ?? props.postImpact?.loadEcon?.equipmentCostWan
  const landWan = capexItems.find(i => i.key === 'land')?.valueWan ?? props.postImpact?.loadEcon?.landCostWan
  const totalWan = fin?.totalCapexWan ?? props.postImpact?.loadEcon?.totalInvestWan
  const paybackY = fin?.dynamicPaybackYears ?? fin?.staticPaybackYears ?? props.postImpact?.loadEcon?.paybackYears

  if (typeof totalWan === 'number' && totalWan > 0 && typeof equipWan === 'number') {
    const equipPct = Math.max(15, Math.min(88, Math.round((equipWan / totalWan) * 100)))
    const landPct = typeof landWan === 'number'
      ? Math.max(0, Math.min(95 - equipPct, Math.round((landWan / totalWan) * 100)))
      : 10
    const otherPct = Math.max(0, 100 - equipPct - landPct)
    return {
      equip: equipPct,
      land: landPct,
      opex: otherPct,
      paybackLabel: typeof paybackY === 'number' && Number.isFinite(paybackY) ? `${paybackY.toFixed(1)} 年` : '>10 年',
      totalCapexLabel: `${Math.round(totalWan)} 万`,
    }
  }
  const fb = COOP_FALLBACK_SPLIT[props.landMode] || COOP_FALLBACK_SPLIT.coop
  return {
    ...fb,
    paybackLabel: fb.payback,
    totalCapexLabel: props.candidate?.estimatedTotalCostWan ? `${props.candidate.estimatedTotalCostWan} 万` : '待测算',
  }
})

// 实时 SVG 空间雷达图参数
const spatialRadar = computed(() => {
  const bufR = Math.round(20 + ((bufferDraftM.value - 250) / 2250) * 32)
  const clearR = Math.round(9 + ((clearanceDraftM.value - 150) / 350) * 15)
  const priceCap = props.maxLandPricePerM2
  const parcels = PARCEL_SAMPLES.map(p => ({
    ...p,
    passed: priceCap == null || p.price <= priceCap,
  }))
  const passedCount = parcels.filter(p => p.passed).length
  return {
    bufR,
    clearR,
    parcels,
    passedCount,
    radiusText: formatRadiusLabel(bufferDraftM.value),
    warnText: clearanceDraftM.value >= 350 ? '避让圈偏大' : '避让正常',
  }
})

// 4 剔除图例提示文案
const exclusionTooltip = computed(() => {
  const s = props.candidate?.remoteSensingStats
  if (s) {
    const res = s.excludeResidentialZones ? `、${s.excludedResidentialCount} 处居住区` : ''
    return `默认已剔除 ${s.excludedBuildingCount} 栋建筑、${s.excludedWaterCount} 处水体${res}与加油站 50m 红线`
  }
  return activeStationConfig.value.tier === 'micro'
    ? '默认已剔除建筑、水体与加油站（微型站允许社区边缘补盲）'
    : '默认已剔除建筑、水体、加油站与居住区内部（标准/超充）'
})

// 硬约束情景预设判定与切换
const activeConstraintPreset = computed(() => {
  if (props.maxBudgetWan == null && props.maxTransformerKva == null && props.maxQueueMinutes == null) {
    return 'free'
  }
  if (props.maxBudgetWan === 300 && props.maxTransformerKva === 1600 && props.maxQueueMinutes === 8) {
    return 'balanced'
  }
  if (props.maxBudgetWan === 180 && props.maxTransformerKva === 1000 && props.maxQueueMinutes === 5) {
    return 'strict'
  }
  return ''
})

function applyConstraintPreset(presetKey) {
  if (presetKey === 'free') {
    emit('reset-solver-constraints')
    return
  }
  if (presetKey === 'balanced') {
    emit('change-max-budget-wan', 300)
    emit('change-max-transformer-kva', 1600)
    emit('change-max-queue-minutes', 8)
    return
  }
  if (presetKey === 'strict') {
    emit('change-max-budget-wan', 180)
    emit('change-max-transformer-kva', 1000)
    emit('change-max-queue-minutes', 5)
  }
}

function buildConstraintMeter(cap, est, maxScale, unit) {
  if (cap == null) {
    const pct = Math.min(100, Math.round((est / maxScale) * 100))
    return { pct, color: '#0284c7', tone: '', statusText: '不限 · 余量充裕' }
  }
  const ratio = est / Math.max(1, cap)
  const pct = Math.min(100, Math.round(ratio * 100))
  if (ratio > 1) {
    return { pct: 100, color: '#dc2626', tone: 'is-danger', statusText: `超出上限 (${Math.round((ratio - 1) * 100)}%)` }
  }
  if (ratio >= 0.85) {
    return { pct, color: '#d97706', tone: 'is-warn', statusText: `余量紧张 (${Math.round((1 - ratio) * 100)}%)` }
  }
  return { pct, color: '#16a34a', tone: 'is-ok', statusText: `余量 ${Math.round((1 - ratio) * 100)}%` }
}

const constraintRows = computed(() => {
  const estBudget = Number(props.decisionImpact?.finance?.totalCapexWan ?? props.postImpact?.loadEcon?.totalInvestWan ?? props.candidate?.estimatedTotalCostWan ?? 220)
  const estKva = Number(props.postImpact?.loadEcon?.transformerKva ?? activeStationConfig.value.transformerKva ?? 800)
  const estQueue = Number(props.postImpact?.queueSummary?.afterAvgQueueMin ?? 4.5)

  return [
    {
      key: 'budget',
      label: '总预算上限',
      unit: '万',
      min: 60,
      max: 600,
      step: 10,
      cap: props.maxBudgetWan,
      draft: budgetDraft.value,
      estLabel: `当前估投 ${Math.round(estBudget)} 万`,
      meter: buildConstraintMeter(props.maxBudgetWan, estBudget, 600, '万'),
      onInput: val => { budgetDraft.value = Number(val) },
      onCommit: val => {
        const next = clampInt(val, 10, 5000)
        budgetDraft.value = next
        emit('change-max-budget-wan', next)
      },
      onToggleUnlimited: () => {
        if (props.maxBudgetWan == null) {
          emit('change-max-budget-wan', clampInt(budgetDraft.value, 10, 5000))
        } else {
          emit('change-max-budget-wan', null)
        }
      },
    },
    {
      key: 'kva',
      label: '配变负荷上限',
      unit: 'kVA',
      min: 400,
      max: 3200,
      step: 100,
      cap: props.maxTransformerKva,
      draft: kvaDraft.value,
      estLabel: `拟配容量 ${Math.round(estKva)} kVA`,
      meter: buildConstraintMeter(props.maxTransformerKva, estKva, 3200, 'kVA'),
      onInput: val => { kvaDraft.value = Number(val) },
      onCommit: val => {
        const next = clampInt(val, 100, 20000)
        kvaDraft.value = next
        emit('change-max-transformer-kva', next)
      },
      onToggleUnlimited: () => {
        if (props.maxTransformerKva == null) {
          emit('change-max-transformer-kva', clampInt(kvaDraft.value, 100, 20000))
        } else {
          emit('change-max-transformer-kva', null)
        }
      },
    },
    {
      key: 'queue',
      label: '高峰排队上限',
      unit: '分',
      min: 2,
      max: 20,
      step: 1,
      cap: props.maxQueueMinutes,
      draft: queueDraft.value,
      estLabel: `预计等待 ${estQueue.toFixed(1)} 分`,
      meter: buildConstraintMeter(props.maxQueueMinutes, estQueue, 20, '分'),
      onInput: val => { queueDraft.value = Number(val) },
      onCommit: val => {
        const n = Number(val)
        const next = Math.max(1, Math.min(60, Math.round((Number.isFinite(n) ? n : 8) * 10) / 10))
        queueDraft.value = next
        emit('change-max-queue-minutes', next)
      },
      onToggleUnlimited: () => {
        if (props.maxQueueMinutes == null) {
          emit('change-max-queue-minutes', Math.max(1, Math.min(60, Math.round(queueDraft.value * 10) / 10)))
        } else {
          emit('change-max-queue-minutes', null)
        }
      },
    },
  ]
})

const solverSummary = computed(() => {
  const rejected = props.rejectedCandidates?.length || 0
  const comp = props.solverComparison
  if (comp?.isGreedyOptimal) {
    return {
      tone: 'is-optimal',
      text: rejected > 0 ? `已拦截 ${rejected} 处 · 贪心与分支定界同解` : '贪心求解与全局分支定界同解',
      badge: 'GAP 0.0%',
    }
  }
  if (comp) {
    return {
      tone: 'is-gap',
      text: rejected > 0 ? `已拦截 ${rejected} 处 · 全局精确可再提效` : '全局精确求解较贪心更优',
      badge: `+${comp.optimalityGapRatePct ?? 0}%`,
    }
  }
  return {
    tone: 'is-optimal',
    text: rejected > 0 ? `当前约束已拦截 ${rejected} 处超限候选点` : '调整约束后自动重算全局最优对比',
    badge: '实时约束',
  }
})
</script>

<template>
  <div class="params-stack" :class="{ 'is-compact': props.compact }">
    <!-- 1. 拟建充电站 3D 模型与功率配置 -->
    <section class="pg-card" aria-label="充电站建设参数设置">
      <button type="button" class="pg-head-btn" @click="toggleSection('station')">
        <span class="pg-head-left">
          <span class="pg-ico is-blue" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
              <path d="M9 1.8 4.2 8.6h3.8L7 14.2l4.8-6.8H8L9 1.8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
            </svg>
          </span>
          <strong class="pg-title">{{ props.show3dHeading ? '拟建充电站 3D 模型' : '充电站参数设置' }}</strong>
        </span>
        <span class="pg-head-right">
          <span class="pg-badge-val">{{ activeStationConfig.gunCount }}枪 · {{ activeStationConfig.totalPowerKw }}kW</span>
          <svg class="pg-chevron" :class="{ 'is-folded': collapsed.station }" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
            <path d="m3.5 5.2 3.5 3.6 3.5-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>

      <div v-show="!collapsed.station" class="pg-body">
        <div class="tier-cards" role="group" aria-label="站型规模">
          <button
            v-for="t in STATION_TIER_OPTIONS"
            :key="t.key"
            type="button"
            class="tier-card"
            :class="{ 'is-active': activeStationConfig.tier === t.key }"
            @click="emit('select-station-tier', t.key)"
          >
            <strong>{{ t.label.replace('站', '') }}</strong>
            <span>{{ TIER_SUB_LABELS[t.key] }}</span>
          </button>
        </div>

        <div class="spec-bar">
          <div class="gun-stepper" title="调整直流充电枪数量（2–32 枪）">
            <button type="button" class="step-btn" :disabled="activeStationConfig.gunCount <= 2" @click="stepGunCount(-2)">−</button>
            <span>{{ activeStationConfig.gunCount }} 枪</span>
            <button type="button" class="step-btn" :disabled="activeStationConfig.gunCount >= 32" @click="stepGunCount(2)">+</button>
          </div>
          <div class="kw-pills" role="group" aria-label="单枪功率">
            <button
              v-for="kw in STATION_POWER_OPTIONS"
              :key="kw"
              type="button"
              class="kw-pill"
              :class="{ 'is-active': activeStationConfig.gunPowerKw === kw }"
              @click="selectGunPower(kw)"
            >
              {{ kw }}kW
            </button>
          </div>
        </div>

        <div v-if="props.show3dHeading" class="heading-control">
          <div class="slider-head">
            <label for="station-heading-slider" class="sl-name">站棚朝向</label>
            <span class="val-chip">{{ props.stationHeadingDeg }}°</span>
          </div>
          <input
            id="station-heading-slider"
            class="pro-range"
            type="range"
            min="-90"
            max="90"
            step="5"
            :value="props.stationHeadingDeg"
            :style="rangePctStyle(props.stationHeadingDeg, -90, 90, '#2563eb')"
            aria-label="旋转拟建充电站雨棚朝向"
            @input="emit('update:station-heading-deg', Number($event.target.value))"
          />
          <p v-if="props.localImpact?.summary" class="relief-hint">
            主减压：<strong>{{ props.localImpact.summary.primaryDirectionText }}</strong>
            · 所在格减压 <strong>-{{ props.localImpact.summary.anchorReliefPct.toFixed(0) }}%</strong>
          </p>
        </div>

        <p class="spec-meta">
          配变 <strong>{{ activeStationConfig.transformerKva }} kVA</strong>
          · 净用地 <strong>≥{{ activeStationConfig.requiredAreaM2 }} ㎡</strong>
          · 估投 <strong>{{ costBreakdown.totalCapexLabel }}</strong>
        </p>
      </div>
    </section>

    <!-- 2. 用地合作模式（图形化卡片 + 成本比例堆栈条） -->
    <section class="pg-card" aria-label="用地合作模式">
      <button type="button" class="pg-head-btn" @click="toggleSection('coop')">
        <span class="pg-head-left">
          <span class="pg-ico is-amber" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
              <path d="M8 2v12M11 4.2H6.5a2 2 0 0 0 0 4h3a2 2 0 0 1 0 4H5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
            </svg>
          </span>
          <strong class="pg-title">用地合作模式</strong>
        </span>
        <span class="pg-head-right">
          <span class="pg-payback-chip">回本 {{ costBreakdown.paybackLabel }}</span>
          <svg class="pg-chevron" :class="{ 'is-folded': collapsed.coop }" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
            <path d="m3.5 5.2 3.5 3.6 3.5-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>

      <div v-show="!collapsed.coop" class="pg-body">
        <div class="coop-cards" role="radiogroup" aria-label="用地合作模式选择">
          <button
            v-for="mode in LAND_ACQUISITION_MODES"
            :key="mode.key"
            type="button"
            class="coop-card"
            :class="{ 'is-active': props.landMode === mode.key }"
            role="radio"
            :aria-checked="props.landMode === mode.key"
            @click="emit('change-land-mode', mode.key)"
          >
            <div class="coop-top">
              <strong>{{ mode.label }}</strong>
              <svg v-if="mode.key === 'coop'" viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true">
                <circle cx="4.5" cy="4.5" r="1.4" stroke="currentColor" stroke-width="1.2" />
                <circle cx="9.5" cy="9.5" r="1.4" stroke="currentColor" stroke-width="1.2" />
                <path d="M10.2 3.8 3.8 10.2" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
              <svg v-else-if="mode.key === 'lease'" viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true">
                <rect x="2" y="3" width="10" height="9" rx="1.5" stroke="currentColor" stroke-width="1.2" />
                <path d="M4.5 1.8v2.2M9.5 1.8v2.2M2 6h10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
              </svg>
              <svg v-else viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true">
                <path d="M2 12h10M3.2 12V5.5L7 2.8l3.8 2.7V12" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
              </svg>
            </div>
            <span>{{ COOP_SUB_LABELS[mode.key] }}</span>
          </button>
        </div>

        <div class="cost-split-box">
          <div class="stacked-bar" aria-label="成本结构比例">
            <span class="seg-equip" :style="{ width: `${costBreakdown.equip}%` }"></span>
            <span class="seg-land" :style="{ width: `${costBreakdown.land}%` }"></span>
            <span class="seg-opex" :style="{ width: `${costBreakdown.opex}%` }"></span>
          </div>
          <div class="stacked-legend">
            <span><i class="lg-dot is-equip"></i>设备 {{ costBreakdown.equip }}%</span>
            <span><i class="lg-dot is-land"></i>用地 {{ costBreakdown.land }}%</span>
            <span><i class="lg-dot is-opex"></i>配套/分成 {{ costBreakdown.opex }}%</span>
          </div>
        </div>
      </div>
    </section>

    <!-- 3. 空间筛选条件（实时 SVG 空间图解 + 3 紧凑滑块 + 4 剔除图例） -->
    <section class="pg-card" aria-label="空间筛选条件设置">
      <button type="button" class="pg-head-btn" @click="toggleSection('spatial')">
        <span class="pg-head-left">
          <span class="pg-ico is-cyan" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
              <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-width="1.35" />
              <circle cx="8" cy="8" r="2" fill="currentColor" />
            </svg>
          </span>
          <strong class="pg-title">空间筛选条件</strong>
        </span>
        <span class="pg-head-right">
          <span class="pg-badge-val">{{ spatialRadar.radiusText }} · 避{{ clearanceDraftM }}m</span>
          <svg class="pg-chevron" :class="{ 'is-folded': collapsed.spatial }" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
            <path d="m3.5 5.2 3.5 3.6 3.5-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>

      <div v-show="!collapsed.spatial" class="pg-body">
        <div class="spatial-radar-box">
          <svg class="spatial-svg" viewBox="0 0 320 108" role="img" aria-label="缓冲区与既有站避让图解">
            <defs>
              <pattern id="sp-mini-grid" width="20" height="20" patternUnits="userSpaceOnUse">
                <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#dbeafe" stroke-width="0.7" />
              </pattern>
              <radialGradient id="sp-buf-grad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stop-color="#0284c7" stop-opacity="0.24" />
                <stop offset="100%" stop-color="#0284c7" stop-opacity="0.05" />
              </radialGradient>
            </defs>
            <rect width="320" height="108" fill="url(#sp-mini-grid)" />
            <rect
              v-for="(p, idx) in spatialRadar.parcels"
              :key="idx"
              :x="p.x"
              :y="p.y"
              :width="p.w"
              :height="p.h"
              rx="4"
              :fill="p.fill"
              :stroke="p.stroke"
              stroke-width="1"
              :opacity="p.passed ? 1 : 0.25"
            />
            <circle
              cx="160"
              cy="54"
              :r="spatialRadar.bufR"
              fill="url(#sp-buf-grad)"
              stroke="#0284c7"
              stroke-width="1.5"
              stroke-dasharray="4 3"
            />
            <line x1="160" y1="54" :x2="160 + spatialRadar.bufR" y2="54" stroke="#0369a1" stroke-width="1.1" />
            <text :x="160 + spatialRadar.bufR / 2" y="49" font-size="9" font-weight="700" fill="#0369a1" text-anchor="middle">
              {{ spatialRadar.radiusText }}
            </text>
            <g transform="translate(216, 42)">
              <circle :r="spatialRadar.clearR" fill="rgba(220, 38, 38, 0.14)" stroke="#dc2626" stroke-width="1.2" stroke-dasharray="3 2" />
              <circle r="3.8" fill="#dc2626" stroke="#ffffff" stroke-width="1.3" />
              <text x="6" y="-6" font-size="8.5" font-weight="700" fill="#b91c1c">既有站</text>
            </g>
            <circle cx="160" cy="54" r="5" fill="#0f172a" stroke="#ffffff" stroke-width="1.8" />
          </svg>
          <span class="radar-pill">地块 {{ spatialRadar.passedCount }}/4 · {{ spatialRadar.warnText }}</span>
          <button type="button" class="radar-reset-btn" @click.stop="emit('reset-spatial-filters')">恢复默认</button>
        </div>

        <!-- 缓冲区半径滑块 -->
        <div class="slider-block">
          <div class="slider-head">
            <label for="sp-buffer-range" class="sl-name">缓冲区半径</label>
            <span class="val-chip is-input">
              <input
                type="number"
                min="250"
                max="2500"
                step="50"
                :value="bufferDraftM"
                aria-label="缓冲区半径数值"
                @input="bufferDraftM = Number($event.target.value)"
                @blur="commitBufferRadius($event.target.value)"
                @keydown.enter.prevent="commitBufferRadius($event.target.value)"
              />
              <span>m</span>
            </span>
          </div>
          <input
            id="sp-buffer-range"
            class="pro-range"
            type="range"
            min="250"
            max="2500"
            step="50"
            :value="bufferDraftM"
            :style="rangePctStyle(bufferDraftM, 250, 2500)"
            @input="bufferDraftM = Number($event.target.value)"
            @change="commitBufferRadius($event.target.value)"
          />
          <div class="tick-row">
            <button v-for="r in SITE_SEARCH_RADIUS_OPTIONS" :key="r" type="button" class="tick-btn" @click="commitBufferRadius(r)">
              {{ formatRadiusLabel(r) }}
            </button>
          </div>
        </div>

        <!-- 参考地价上限滑块 -->
        <div class="slider-block">
          <div class="slider-head">
            <label for="sp-price-range" class="sl-name">参考地价上限</label>
            <span class="sl-right">
              <button
                type="button"
                class="unlimit-btn"
                :class="{ 'is-active': props.maxLandPricePerM2 == null }"
                @click="toggleLandPriceUnlimited"
              >
                不限
              </button>
              <span class="val-chip" :class="{ 'is-muted': props.maxLandPricePerM2 == null }">
                {{ props.maxLandPricePerM2 != null ? `≤¥${props.maxLandPricePerM2}/㎡` : '不限' }}
              </span>
            </span>
          </div>
          <input
            id="sp-price-range"
            class="pro-range is-price-heat"
            :class="{ 'is-disabled': props.maxLandPricePerM2 == null }"
            type="range"
            min="1500"
            max="3200"
            step="100"
            :value="priceDraft"
            :style="rangePctStyle(priceDraft, 1500, 3200)"
            @input="priceDraft = Number($event.target.value)"
            @change="commitLandPrice($event.target.value)"
          />
          <div class="tick-row">
            <button v-for="p in SPATIAL_PRICE_TICKS" :key="p" type="button" class="tick-btn" @click="commitLandPrice(p)">
              ≤{{ p }}
            </button>
          </div>
        </div>

        <!-- 既有站避让半径滑块 -->
        <div class="slider-block is-last">
          <div class="slider-head">
            <label for="sp-clearance-range" class="sl-name">既有站避让半径</label>
            <span class="val-chip is-input">
              <input
                type="number"
                min="150"
                max="500"
                step="10"
                :value="clearanceDraftM"
                aria-label="既有站避让半径数值"
                @input="clearanceDraftM = Number($event.target.value)"
                @blur="commitClearance($event.target.value)"
                @keydown.enter.prevent="commitClearance($event.target.value)"
              />
              <span>m</span>
            </span>
          </div>
          <input
            id="sp-clearance-range"
            class="pro-range"
            type="range"
            min="150"
            max="500"
            step="10"
            :value="clearanceDraftM"
            :style="rangePctStyle(clearanceDraftM, 150, 500, '#dc2626')"
            @input="clearanceDraftM = Number($event.target.value)"
            @change="commitClearance($event.target.value)"
          />
          <div class="tick-row">
            <button v-for="c in SITE_STATION_CLEARANCE_OPTIONS" :key="c" type="button" class="tick-btn" @click="commitClearance(c)">
              {{ c }}m
            </button>
          </div>
        </div>

        <!-- 4 图形化剔除图例芯片 -->
        <div class="excl-strip" :title="exclusionTooltip">
          <span class="excl-chip">
            <svg viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true"><rect x="2.5" y="2" width="9" height="10" rx="1" stroke="currentColor" stroke-width="1.2" /><path d="M5 4.8h1M8 4.8h1M5 7.4h1M8 7.4h1" stroke="currentColor" stroke-width="1.2" /></svg>
            剔建筑
          </span>
          <span class="excl-chip">
            <svg viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true"><path d="M1.5 7.5c1.3-1.2 2.5-1.2 3.7 0s2.4 1.2 3.6 0 2.4-1.2 3.7 0" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" /></svg>
            剔水体
          </span>
          <span class="excl-chip">
            <svg viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true"><path d="M2.5 12V3.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5V12" stroke="currentColor" stroke-width="1.2" /><path d="M9.5 6h1.5a1 1 0 0 1 1 1v3.5" stroke="currentColor" stroke-width="1.2" /></svg>
            避加油站
          </span>
          <span class="excl-chip">
            <svg viewBox="0 0 14 14" width="11" height="11" fill="none" aria-hidden="true"><path d="M2 6.5 7 2.5l5 4V12H2V6.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" /></svg>
            {{ activeStationConfig.tier === 'micro' ? '社区边缘' : '避居住内' }}
          </span>
        </div>
      </div>
    </section>

    <!-- 4. 求解硬约束 · 精确对照（情景预设 + 实时余量仪表） -->
    <section class="pg-card" aria-label="选址求解硬约束设置">
      <button type="button" class="pg-head-btn" @click="toggleSection('constraints')">
        <span class="pg-head-left">
          <span class="pg-ico is-emerald" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none">
              <path d="M8 1.8 13 3.8v4.1c0 3.2-2.1 5.4-5 6.3-2.9-.9-5-3.1-5-6.3V3.8l5-2Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" />
            </svg>
          </span>
          <strong class="pg-title">求解硬约束 · 负荷余量</strong>
        </span>
        <span class="pg-head-right">
          <span class="pg-badge-val">{{ solverSummary.badge }}</span>
          <svg class="pg-chevron" :class="{ 'is-folded': collapsed.constraints }" viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
            <path d="m3.5 5.2 3.5 3.6 3.5-3.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </button>

      <div v-show="!collapsed.constraints" class="pg-body">
        <div class="preset-bar" role="group" aria-label="约束情景预设">
          <button type="button" class="preset-btn" :class="{ 'is-active': activeConstraintPreset === 'free' }" @click="applyConstraintPreset('free')">全部不限</button>
          <button type="button" class="preset-btn" :class="{ 'is-active': activeConstraintPreset === 'balanced' }" @click="applyConstraintPreset('balanced')">常规控制</button>
          <button type="button" class="preset-btn" :class="{ 'is-active': activeConstraintPreset === 'strict' }" @click="applyConstraintPreset('strict')">严格控本</button>
        </div>

        <div v-for="row in constraintRows" :key="row.key" class="slider-block">
          <div class="slider-head">
            <label :for="`sp-c-${row.key}`" class="sl-name">{{ row.label }}</label>
            <span class="sl-right">
              <button
                type="button"
                class="unlimit-btn"
                :class="{ 'is-active': row.cap == null }"
                @click="row.onToggleUnlimited"
              >
                不限
              </button>
              <span class="val-chip" :class="{ 'is-muted': row.cap == null, 'is-warn': row.meter.tone === 'is-warn' || row.meter.tone === 'is-danger' }">
                {{ row.cap != null ? `≤${row.cap}${row.unit}` : '不限' }}
              </span>
            </span>
          </div>
          <input
            :id="`sp-c-${row.key}`"
            class="pro-range"
            :class="{ 'is-disabled': row.cap == null }"
            type="range"
            :min="row.min"
            :max="row.max"
            :step="row.step"
            :value="row.draft"
            :style="rangePctStyle(row.draft, row.min, row.max, row.meter.color)"
            @input="row.onInput($event.target.value)"
            @change="row.onCommit($event.target.value)"
          />
          <div class="gauge-bar">
            <span class="gauge-fill" :style="{ width: `${row.meter.pct}%`, background: row.meter.color }"></span>
          </div>
          <div class="gauge-meta">
            <span>{{ row.estLabel }}</span>
            <span :class="row.meter.tone">{{ row.meter.statusText }}</span>
          </div>
        </div>

        <div class="solver-pill" :class="solverSummary.tone">
          <span class="solver-left">
            <svg viewBox="0 0 14 14" width="12" height="12" fill="none" aria-hidden="true">
              <path d="M11.5 3.8 5.6 9.8 2.6 6.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            {{ solverSummary.text }}
          </span>
          <span class="solver-tag">{{ solverSummary.badge }}</span>
        </div>
      </div>
    </section>

    <!-- 5. 遥感对照底图（仅 2D 自定义缓冲区抽屉场景按需显示） -->
    <section v-if="props.showContourView && props.contourViewModes.length" class="pg-card">
      <div class="pg-head-static">
        <strong class="pg-title">遥感对照底图</strong>
        <span class="pg-badge-val">{{ ((props.candidate?.buildableAreaKm2 || 0) * 100).toFixed(1) }} 万㎡</span>
      </div>
      <div class="contour-switch" role="tablist" aria-label="缓冲区底图形态">
        <button
          v-for="m in props.contourViewModes"
          :key="m.key"
          type="button"
          role="tab"
          class="contour-btn"
          :class="{ 'is-active': props.contourViewMode === m.key }"
          :aria-selected="props.contourViewMode === m.key"
          @click="emit('change-contour-view-mode', m.key)"
        >
          {{ m.label }}
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.params-stack {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.pg-card {
  border-radius: 12px;
  border: 1px solid rgba(15, 23, 42, 0.085);
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}

.params-stack.is-compact .pg-card {
  border-radius: 11px;
  background: rgba(255, 255, 255, 0.94);
}

.pg-head-btn {
  width: 100%;
  border: none;
  background: transparent;
  padding: 9px 11px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}

.pg-head-btn:hover {
  background: rgba(241, 245, 249, 0.72);
}

.pg-head-static {
  padding: 9px 11px 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.pg-head-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.pg-ico {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.pg-ico.is-blue { background: #dbeafe; color: #1d4ed8; }
.pg-ico.is-amber { background: #fef3c7; color: #b45309; }
.pg-ico.is-cyan { background: #cffafe; color: #0e7490; }
.pg-ico.is-emerald { background: #dcfce7; color: #15803d; }

.pg-title {
  font-size: 12px;
  font-weight: 700;
  color: #0f172a;
}

.pg-head-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.pg-badge-val {
  font-size: 10.5px;
  font-weight: 700;
  color: #2563eb;
  font-variant-numeric: tabular-nums;
}

.pg-payback-chip {
  font-size: 10.5px;
  font-weight: 700;
  color: #15803d;
  background: #dcfce7;
  padding: 1px 6px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
}

.pg-chevron {
  color: #64748b;
  transition: transform 160ms ease;
}

.pg-chevron.is-folded {
  transform: rotate(-90deg);
}

.pg-body {
  padding: 0 11px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tier-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.tier-card {
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 8px;
  padding: 6px 5px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  cursor: pointer;
  transition: all 150ms ease;
}

.tier-card strong {
  font-size: 11px;
  color: #0f172a;
}

.tier-card span {
  font-size: 9.5px;
  color: #64748b;
}

.tier-card.is-active {
  background: #eff6ff;
  border-color: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.12);
}

.tier-card.is-active strong {
  color: #1d4ed8;
}

.spec-bar {
  display: flex;
  align-items: center;
  gap: 6px;
}

.gun-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border-radius: 8px;
  border: 1px solid #dbe3ee;
  background: #f8fafc;
  font-size: 11px;
  font-weight: 700;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.step-btn {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}

.step-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.kw-pills {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
}

.kw-pill {
  height: 24px;
  border-radius: 7px;
  border: 1px solid #dbe3ee;
  background: #ffffff;
  font-size: 10px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.kw-pill.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.heading-control {
  padding-top: 4px;
  border-top: 1px dashed #e2e8f0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.relief-hint {
  margin: 2px 0 0;
  font-size: 10px;
  color: #475569;
}

.relief-hint strong {
  color: #047857;
}

.spec-meta {
  margin: 0;
  font-size: 10.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.spec-meta strong {
  color: #0f172a;
}

.coop-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.coop-card {
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 8px;
  padding: 6px 7px;
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
  cursor: pointer;
  transition: all 150ms ease;
}

.coop-card.is-active {
  border-color: #0284c7;
  background: #f0f9ff;
  box-shadow: 0 0 0 2px rgba(2, 132, 199, 0.12);
}

.coop-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #334155;
}

.coop-card.is-active .coop-top {
  color: #0369a1;
}

.coop-card strong {
  font-size: 11px;
}

.coop-card span {
  font-size: 9.5px;
  color: #64748b;
  line-height: 1.2;
}

.cost-split-box {
  padding: 7px 8px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}

.stacked-bar {
  height: 7px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  gap: 2px;
  background: #e2e8f0;
}

.stacked-bar span {
  height: 100%;
  transition: width 260ms ease;
}
.seg-equip { background: #0284c7; }
.seg-land { background: #22d3ee; }
.seg-opex { background: #f59e0b; }

.stacked-legend {
  display: flex;
  justify-content: space-between;
  margin-top: 5px;
  font-size: 10px;
  color: #475569;
  font-variant-numeric: tabular-nums;
}

.lg-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 2px;
  margin-right: 3px;
}
.lg-dot.is-equip { background: #0284c7; }
.lg-dot.is-land { background: #22d3ee; }
.lg-dot.is-opex { background: #f59e0b; }

.spatial-radar-box {
  position: relative;
  border-radius: 8px;
  border: 1px solid #dbeafe;
  background: linear-gradient(180deg, #f0f9ff 0%, #f8fafc 100%);
  overflow: hidden;
}

.spatial-svg {
  width: 100%;
  height: 104px;
  display: block;
}

.radar-pill {
  position: absolute;
  left: 6px;
  bottom: 6px;
  background: rgba(15, 23, 42, 0.8);
  color: #ffffff;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  font-variant-numeric: tabular-nums;
}

.radar-reset-btn {
  position: absolute;
  right: 6px;
  top: 6px;
  border: 1px solid #cbd5e1;
  background: rgba(255, 255, 255, 0.92);
  color: #1d4ed8;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
}

.slider-block {
  padding-bottom: 6px;
  border-bottom: 1px dashed #e2e8f0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.slider-block.is-last {
  border-bottom: none;
  padding-bottom: 0;
}

.slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.sl-name {
  font-size: 11px;
  font-weight: 600;
  color: #334155;
}

.sl-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.unlimit-btn {
  border: 1px solid #dbe3ee;
  background: #ffffff;
  color: #64748b;
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  cursor: pointer;
}

.unlimit-btn.is-active {
  background: #0f172a;
  border-color: #0f172a;
  color: #ffffff;
}

.val-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 6px;
  background: #e0f2fe;
  border: 1px solid #bae6fd;
  color: #0369a1;
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.val-chip.is-muted {
  background: #f1f5f9;
  border-color: #e2e8f0;
  color: #64748b;
}

.val-chip.is-warn {
  background: #fef3c7;
  border-color: #fde68a;
  color: #b45309;
}

.val-chip.is-input input {
  width: 46px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: right;
  padding: 0;
}

.val-chip.is-input input:focus {
  outline: none;
}

input[type="range"].pro-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--range-color, #0284c7) 0%,
    var(--range-color, #0284c7) var(--pct, 50%),
    #e2e8f0 var(--pct, 50%),
    #e2e8f0 100%
  );
  cursor: pointer;
  margin: 2px 0;
}

input[type="range"].pro-range.is-disabled {
  opacity: 0.45;
  --range-color: #94a3b8;
}

input[type="range"].pro-range.is-price-heat {
  background: linear-gradient(
    to right,
    #10b981 0%,
    #0284c7 var(--pct, 50%),
    #e2e8f0 var(--pct, 50%),
    #e2e8f0 100%
  );
}

input[type="range"].pro-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--range-color, #0284c7);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.22);
}

.tick-row {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.tick-btn {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0 3px;
  border-radius: 4px;
  cursor: pointer;
}

.tick-btn:hover {
  background: #e0f2fe;
  color: #0369a1;
}

.excl-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding-top: 4px;
}

.excl-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px 3px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 10px;
  font-weight: 600;
  color: #334155;
  white-space: nowrap;
}

.excl-chip svg {
  color: #dc2626;
  flex-shrink: 0;
}

.preset-bar {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  background: #f1f5f9;
  padding: 3px;
  border-radius: 8px;
}

.preset-btn {
  border: none;
  background: transparent;
  border-radius: 6px;
  padding: 4px 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.preset-btn.is-active {
  background: #ffffff;
  color: #1d4ed8;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.gauge-bar {
  height: 4px;
  background: #e2e8f0;
  border-radius: 999px;
  overflow: hidden;
}

.gauge-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  transition: width 220ms ease, background 220ms ease;
}

.gauge-meta {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #64748b;
  font-variant-numeric: tabular-nums;
}

.gauge-meta .is-ok { color: #15803d; font-weight: 600; }
.gauge-meta .is-warn { color: #b45309; font-weight: 600; }
.gauge-meta .is-danger { color: #dc2626; font-weight: 600; }

.solver-pill {
  padding: 6px 8px;
  border-radius: 8px;
  background: #ecfdf5;
  border: 1px solid #bbf7d0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.solver-pill.is-gap {
  background: #fffbeb;
  border-color: #fde68a;
}

.solver-left {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 600;
  color: #166534;
}

.solver-pill.is-gap .solver-left {
  color: #b45309;
}

.solver-tag {
  font-size: 10px;
  font-weight: 700;
  color: #0369a1;
  background: #ffffff;
  border: 1px solid #bae6fd;
  padding: 1px 6px;
  border-radius: 999px;
  white-space: nowrap;
}

.contour-switch {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 0 11px 10px;
}

.contour-btn {
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 7px;
  padding: 5px 4px;
  font-size: 11px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
}

.contour-btn.is-active {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
</style>
