<script setup>
import { computed, ref, watch } from 'vue'
import {
  LAND_ACQUISITION_MODES,
  SITE_SEARCH_RADIUS_OPTIONS,
  SITE_STATION_CLEARANCE_OPTIONS,
  SITING_MODE_OPTIONS,
  STATION_POWER_OPTIONS,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'
import { ACCESS_CHANNEL_OPTIONS, HIGH_DEMAND_PERCENTILE_OPTIONS } from '../../service/models/twoStepAccess.js'

// 集成式选址与建站参数面板：
// 将原 4 张分散彩色卡片收敛为两页签统一工作区，保持单一主色与清晰层次：
// 1. 「建站方案」：站型规模、枪数/功率、3D 站棚朝向、用地合作模式与成本构成同屏联动；
// 2. 「筛选与约束」：空间筛选（缓冲/避让/地价/默认红线）与求解硬约束（预算/配变/排队/求解对照）集中配置。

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
  sitingMode: { type: String, default: 'capacity_gap' },
  highDemandPercentile: { type: Number, default: 0.75 },
  accessChannel: { type: String, default: 'combined' },
  rejectedCandidates: { type: Array, default: () => [] },
  solverComparison: { type: Object, default: null },
  constraintComparison: { type: Object, default: null },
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
  'change-siting-mode',
  'change-high-demand-percentile',
  'change-access-channel',
  'change-contour-view-mode',
])

const TIER_SUB_LABELS = {
  micro: '社区补盲',
  standard: '标准主力',
  hub: '商圈超充',
  ac_community: '慢充刚需',
  mixed_standard: '快慢兼顾',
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

// 顶部集成视图切换：station（建站与投资） | filters（空间筛选与求解约束）
const activeGroup = ref('station')
// 模型口径（E2SFCA/车程对照、分位门槛）与自定义求解约束滑块默认折叠，降低首屏参数密度
const modelBasisOpen = ref(false)
const customConstraintsOpen = ref(false)

const activeStationConfig = computed(() => (
  props.stationConfig || props.postImpact?.stationConfig || props.candidate?.stationConfig || {
    tier: 'standard',
    tierLabel: '标准中型站',
    chargeMode: 'dc',
    gunCount: 10,
    gunPowerKw: 120,
    totalPowerKw: 1200,
    transformerKva: 800,
    requiredAreaM2: 380,
  }
))

const activePowerOptions = computed(() => (
  activeStationConfig.value?.chargeMode === 'ac'
    ? [7]
    : STATION_POWER_OPTIONS.filter(kw => kw >= 60)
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

// 本地草稿用于拖动滑块时保持流畅反馈，松手（change）再触发重算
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

function rangePctStyle(val, min, max) {
  const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100))
  return { '--pct': `${pct.toFixed(1)}%` }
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

// 统计当前生效的附加约束数量（地价上限 + 三项求解硬约束），用于页签提示
const activeFilterCount = computed(() => {
  let count = 0
  if (props.maxLandPricePerM2 != null) count += 1
  if (props.maxBudgetWan != null) count += 1
  if (props.maxTransformerKva != null) count += 1
  if (props.maxQueueMinutes != null) count += 1
  return count
})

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

// 默认空间红线说明（简洁单行 + 悬停显示完整统计）
const exclusionSummary = computed(() => (
  activeStationConfig.value.tier === 'micro'
    ? '建筑 · 水体 · 加油站 50m（社区边缘可补盲）'
    : '建筑 · 水体 · 加油站 50m · 居住区内部'
))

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

function buildConstraintMeter(cap, est) {
  if (cap == null) {
    return { tone: '', statusText: '未限制' }
  }
  const ratio = est / Math.max(1, cap)
  if (ratio > 1) {
    return { tone: 'is-danger', statusText: `超出 ${Math.round((ratio - 1) * 100)}%` }
  }
  if (ratio >= 0.85) {
    return { tone: 'is-warn', statusText: `余量紧张 ${Math.round((1 - ratio) * 100)}%` }
  }
  return { tone: 'is-ok', statusText: `余量 ${Math.round((1 - ratio) * 100)}%` }
}

const constraintRows = computed(() => {
  const estBudget = Number(props.decisionImpact?.finance?.totalCapexWan ?? props.postImpact?.loadEcon?.totalInvestWan ?? props.candidate?.estimatedTotalCostWan ?? 220)
  const estKva = Number(props.postImpact?.loadEcon?.transformerKva ?? activeStationConfig.value.transformerKva ?? 800)
  const rawQueue = props.postImpact?.queueSummary?.afterAvgQueueMin ?? props.decisionImpact?.journey?.afterQueue
  const estQueue = typeof rawQueue === 'number' && Number.isFinite(rawQueue) ? rawQueue : 0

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
      meter: buildConstraintMeter(props.maxBudgetWan, estBudget),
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
      meter: buildConstraintMeter(props.maxTransformerKva, estKva),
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
      meter: buildConstraintMeter(props.maxQueueMinutes, estQueue),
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
  if (comp?.boundedCapacity || comp?.exactProvenOptimal === false) {
    return {
      tone: 'is-neutral',
      text: rejected > 0
        ? `已拦截 ${rejected} 处 · 有限容量贪心可行解（未证明全局最优）`
        : '有限容量贪心可行解（受单站能力限额，未证明全局最优）',
      badge: '有限容量·贪心',
    }
  }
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
    tone: 'is-neutral',
    text: rejected > 0 ? `当前约束已拦截 ${rejected} 处超限点` : '调整约束后自动重算全局最优对比',
    badge: '实时求解',
  }
})
</script>

<template>
  <div class="sp-root" :class="{ 'is-compact': props.compact }">
    <!-- 顶部集成切换：把四张零散面板合并为「建站方案」与「筛选与约束」两页签 -->
    <div class="sp-tabs" role="tablist" aria-label="选址参数分组">
      <button
        type="button"
        role="tab"
        class="sp-tab"
        :class="{ 'is-active': activeGroup === 'station' }"
        :aria-selected="activeGroup === 'station'"
        @click="activeGroup = 'station'"
      >
        <span>{{ props.show3dHeading ? '3D 建站方案' : '建站方案' }}</span>
        <span class="sp-tab-meta">{{ activeStationConfig.gunCount }}枪</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sp-tab"
        :class="{ 'is-active': activeGroup === 'filters' }"
        :aria-selected="activeGroup === 'filters'"
        @click="activeGroup = 'filters'"
      >
        <span>筛选与约束</span>
        <span v-if="activeFilterCount > 0" class="sp-tab-dot">{{ activeFilterCount }}</span>
        <span v-else class="sp-tab-meta">{{ formatRadiusLabel(bufferDraftM) }}</span>
      </button>
    </div>

    <!-- 视图 1：建站方案（整合 站型/枪数/功率/朝向 + 用地合作模式 + 实时投资与回本） -->
    <div v-if="activeGroup === 'station'" class="sp-pane" role="tabpanel" aria-label="建站与投资方案">
      <!-- 顶部单行核心汇总（零卡片嵌套，直接反映下方所有参数调整结果） -->
      <div class="sp-kpi-strip" aria-label="建站配置关键指标">
        <div class="sp-kpi">
          <span>装机 / 配变</span>
          <strong>{{ activeStationConfig.totalPowerKw }}kW · {{ activeStationConfig.transformerKva }}kVA</strong>
        </div>
        <div class="sp-kpi is-right">
          <span>估投 / 回本</span>
          <strong>{{ costBreakdown.totalCapexLabel }} · {{ costBreakdown.paybackLabel }}</strong>
        </div>
      </div>

      <!-- 1.1 站型与功率 -->
      <section class="sp-group" aria-label="站型与功率配置">
        <div class="sp-group-head">
          <h4 class="sp-group-title">站型与功率</h4>
          <span class="sp-group-hint">净用地 ≥{{ activeStationConfig.requiredAreaM2 }} ㎡</span>
        </div>

        <div class="sp-seg-3" role="group" aria-label="站型规模">
          <button
            v-for="t in STATION_TIER_OPTIONS"
            :key="t.key"
            type="button"
            class="sp-option"
            :class="{ 'is-active': activeStationConfig.tier === t.key }"
            @click="emit('select-station-tier', t.key)"
          >
            <strong>{{ t.label.replace('站', '') }}</strong>
            <span>{{ TIER_SUB_LABELS[t.key] }}</span>
          </button>
        </div>

        <div class="sp-spec-row">
          <div class="sp-stepper" title="调整直流充电枪数量（2–32 枪）">
            <button type="button" class="sp-step-btn" :disabled="activeStationConfig.gunCount <= 2" @click="stepGunCount(-2)">−</button>
            <span>{{ activeStationConfig.gunCount }} 枪</span>
            <button type="button" class="sp-step-btn" :disabled="activeStationConfig.gunCount >= 32" @click="stepGunCount(2)">+</button>
          </div>
          <div
            class="sp-kw-seg"
            :style="{ gridTemplateColumns: `repeat(${activePowerOptions.length}, minmax(0, 1fr))` }"
            role="group"
            aria-label="单枪功率"
          >
            <button
              v-for="kw in activePowerOptions"
              :key="kw"
              type="button"
              class="sp-kw-btn"
              :class="{ 'is-active': activeStationConfig.gunPowerKw === kw }"
              @click="selectGunPower(kw)"
            >
              {{ kw === 7 ? '7kW 交流慢充' : `${kw}kW` }}
            </button>
          </div>
        </div>

        <div v-if="props.show3dHeading" class="sp-field sp-heading-row">
          <div class="sp-field-head">
            <label for="station-heading-slider" class="sp-label">站棚朝向</label>
            <span class="sp-val-text">{{ props.stationHeadingDeg }}°</span>
          </div>
          <input
            id="station-heading-slider"
            class="sp-range"
            type="range"
            min="-90"
            max="90"
            step="5"
            :value="props.stationHeadingDeg"
            :style="rangePctStyle(props.stationHeadingDeg, -90, 90)"
            aria-label="旋转拟建充电站雨棚朝向"
            @input="emit('update:station-heading-deg', Number($event.target.value))"
          />
          <p v-if="props.localImpact?.summary" class="sp-sub-note">
            主减压方向：<strong>{{ props.localImpact.summary.primaryDirectionText }}</strong>
            · 所在格减压 <strong>-{{ props.localImpact.summary.anchorReliefPct.toFixed(0) }}%</strong>
          </p>
        </div>
      </section>

      <!-- 1.2 用地合作模式与成本结构（同色系中性灰蓝阶，无多色冲撞） -->
      <section class="sp-group" aria-label="用地合作模式">
        <div class="sp-group-head">
          <h4 class="sp-group-title">用地合作模式</h4>
        </div>

        <div class="sp-seg-3" role="radiogroup" aria-label="用地合作模式选择">
          <button
            v-for="mode in LAND_ACQUISITION_MODES"
            :key="mode.key"
            type="button"
            class="sp-option"
            :class="{ 'is-active': props.landMode === mode.key }"
            role="radio"
            :aria-checked="props.landMode === mode.key"
            @click="emit('change-land-mode', mode.key)"
          >
            <strong>{{ mode.label }}</strong>
            <span>{{ COOP_SUB_LABELS[mode.key] }}</span>
          </button>
        </div>

        <div class="sp-cost-wrap">
          <div class="sp-cost-bar" aria-label="成本结构比例">
            <span class="seg-equip" :style="{ width: `${costBreakdown.equip}%` }"></span>
            <span class="seg-land" :style="{ width: `${costBreakdown.land}%` }"></span>
            <span class="seg-opex" :style="{ width: `${costBreakdown.opex}%` }"></span>
          </div>
          <div class="sp-cost-legend">
            <span><i class="sp-dot is-equip"></i>设备 {{ costBreakdown.equip }}%</span>
            <span><i class="sp-dot is-land"></i>用地 {{ costBreakdown.land }}%</span>
            <span><i class="sp-dot is-opex"></i>配套/分成 {{ costBreakdown.opex }}%</span>
          </div>
        </div>
      </section>
    </div>

    <!-- 视图 2：筛选与约束（整合 空间筛选条件 + 求解硬约束 + 遥感底图） -->
    <div v-else class="sp-pane" role="tabpanel" aria-label="空间筛选与求解硬约束">
      <!-- 2.1 空间筛选条件 -->
      <section class="sp-group is-first" aria-label="空间筛选条件设置">
        <div class="sp-group-head">
          <h4 class="sp-group-title">空间筛选</h4>
          <button type="button" class="sp-text-btn" @click="emit('reset-spatial-filters')">恢复默认</button>
        </div>

        <!-- 缓冲区半径 -->
        <div class="sp-field">
          <div class="sp-field-head">
            <label for="sp-buffer-range" class="sp-label">缓冲区半径</label>
            <span class="sp-num-box">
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
            class="sp-range"
            type="range"
            min="250"
            max="2500"
            step="50"
            :value="bufferDraftM"
            :style="rangePctStyle(bufferDraftM, 250, 2500)"
            @input="bufferDraftM = Number($event.target.value)"
            @change="commitBufferRadius($event.target.value)"
          />
          <div class="sp-ticks">
            <button
              v-for="r in SITE_SEARCH_RADIUS_OPTIONS"
              :key="r"
              type="button"
              class="sp-tick"
              :class="{ 'is-hit': bufferDraftM === r }"
              @click="commitBufferRadius(r)"
            >
              {{ formatRadiusLabel(r) }}
            </button>
          </div>
        </div>

        <!-- 既有站避让半径 -->
        <div class="sp-field">
          <div class="sp-field-head">
            <label for="sp-clearance-range" class="sp-label">
              既有站避让
              <em v-if="clearanceDraftM >= 350" class="sp-inline-warn">偏大</em>
            </label>
            <span class="sp-num-box">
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
            class="sp-range"
            type="range"
            min="150"
            max="500"
            step="10"
            :value="clearanceDraftM"
            :style="rangePctStyle(clearanceDraftM, 150, 500)"
            @input="clearanceDraftM = Number($event.target.value)"
            @change="commitClearance($event.target.value)"
          />
          <div class="sp-ticks">
            <button
              v-for="c in SITE_STATION_CLEARANCE_OPTIONS"
              :key="c"
              type="button"
              class="sp-tick"
              :class="{ 'is-hit': clearanceDraftM === c }"
              @click="commitClearance(c)"
            >
              {{ c }}m
            </button>
          </div>
        </div>

        <!-- 参考地价上限（单一限值/不限切换，消除重复「不限」双胶囊） -->
        <div class="sp-field">
          <div class="sp-field-head">
            <label for="sp-price-range" class="sp-label">参考地价上限</label>
            <button
              type="button"
              class="sp-cap-pill"
              :class="{ 'is-limited': props.maxLandPricePerM2 != null }"
              :title="props.maxLandPricePerM2 == null ? '点击启用地价上限' : '点击恢复不限'"
              @click="toggleLandPriceUnlimited"
            >
              <span>{{ props.maxLandPricePerM2 != null ? `≤¥${props.maxLandPricePerM2}/㎡` : '不限' }}</span>
              <span v-if="props.maxLandPricePerM2 != null" class="sp-cap-clear" aria-hidden="true">×</span>
            </button>
          </div>
          <input
            id="sp-price-range"
            class="sp-range"
            :class="{ 'is-muted': props.maxLandPricePerM2 == null }"
            type="range"
            min="1500"
            max="3200"
            step="100"
            :value="priceDraft"
            :style="rangePctStyle(priceDraft, 1500, 3200)"
            @input="priceDraft = Number($event.target.value)"
            @change="commitLandPrice($event.target.value)"
          />
          <div class="sp-ticks">
            <button
              v-for="p in SPATIAL_PRICE_TICKS"
              :key="p"
              type="button"
              class="sp-tick"
              :class="{ 'is-hit': props.maxLandPricePerM2 === p }"
              @click="commitLandPrice(p)"
            >
              ≤{{ p }}
            </button>
          </div>
        </div>

        <!-- 默认空间剔除红线（静态规则说明，不再做成易误点的红色按钮组） -->
        <p class="sp-redline-note" :title="exclusionTooltip">
          <span>默认红线</span>
          {{ exclusionSummary }}
        </p>
      </section>

      <!-- 2.15 供需闭环口径与高需分位门槛（默认折叠，保留 E2SFCA/车程对照与分位灵敏度调节） -->
      <section class="sp-group" aria-label="选址缺口口径与高需门槛">
        <button
          type="button"
          class="sp-fold-trigger"
          :aria-expanded="modelBasisOpen"
          @click="modelBasisOpen = !modelBasisOpen"
        >
          <span class="sp-group-title">模型口径与学术对照</span>
          <span class="sp-fold-right">
            <span class="sp-group-hint">{{ props.sitingMode === 'capacity_gap' ? 'E2SFCA' : '车程对照' }} · P{{ Math.round(props.highDemandPercentile * 100) }}</span>
            <svg class="sp-fold-chevron" :class="{ 'is-open': modelBasisOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-if="modelBasisOpen">
          <div class="sp-contour-seg" role="radiogroup" aria-label="选址缺口口径">
            <button
              v-for="opt in SITING_MODE_OPTIONS"
              :key="opt.key"
              type="button"
              role="radio"
              class="sp-contour-btn"
              :class="{ 'is-active': props.sitingMode === opt.key }"
              :aria-checked="props.sitingMode === opt.key"
              @click="emit('change-siting-mode', opt.key)"
            >
              {{ opt.shortLabel }}
            </button>
          </div>

          <div class="sp-field">
            <div class="sp-field-head">
              <span class="sp-label">快慢充五类 G 视角</span>
              <span class="sp-val-text">{{ props.accessChannel === 'dc' ? '直流快充' : (props.accessChannel === 'ac' ? '交流慢充' : '快+慢综合') }}</span>
            </div>
            <div class="sp-contour-seg" role="radiogroup" aria-label="快慢充五类 G 视角">
              <button
                v-for="opt in ACCESS_CHANNEL_OPTIONS"
                :key="opt.key"
                type="button"
                role="radio"
                class="sp-contour-btn"
                :class="{ 'is-active': props.accessChannel === opt.key }"
                :aria-checked="props.accessChannel === opt.key"
                @click="emit('change-access-channel', opt.key)"
              >
                {{ opt.shortLabel }}
              </button>
            </div>
          </div>

          <div class="sp-field">
            <div class="sp-field-head">
              <span class="sp-label">高需门槛分位（G1/G2）</span>
              <span class="sp-val-text">P{{ Math.round(props.highDemandPercentile * 100) }}</span>
            </div>
            <div class="sp-ticks" role="radiogroup" aria-label="高需门槛分位选择">
              <button
                v-for="opt in HIGH_DEMAND_PERCENTILE_OPTIONS"
                :key="opt.value"
                type="button"
                role="radio"
                class="sp-tick"
                :class="{ 'is-hit': Math.abs(props.highDemandPercentile - opt.value) < 1e-6 }"
                :aria-checked="Math.abs(props.highDemandPercentile - opt.value) < 1e-6"
                @click="emit('change-high-demand-percentile', opt.value)"
              >
                P{{ Math.round(opt.value * 100) }}
              </button>
            </div>
          </div>
        </template>
      </section>

      <!-- 2.2 求解硬约束（预设常显，自定义滑块与求解器状态默认折叠） -->
      <section class="sp-group" aria-label="选址求解硬约束设置">
        <div class="sp-group-head">
          <h4 class="sp-group-title">求解硬约束</h4>
          <div class="sp-preset-seg" role="group" aria-label="约束情景预设">
            <button type="button" class="sp-preset-btn" :class="{ 'is-active': activeConstraintPreset === 'free' }" @click="applyConstraintPreset('free')">不限</button>
            <button type="button" class="sp-preset-btn" :class="{ 'is-active': activeConstraintPreset === 'balanced' }" @click="applyConstraintPreset('balanced')">常规</button>
            <button type="button" class="sp-preset-btn" :class="{ 'is-active': activeConstraintPreset === 'strict' }" @click="applyConstraintPreset('strict')">严格</button>
          </div>
        </div>

        <!-- 约束前 vs 约束后简洁摘要（站数 / 覆盖率 / 淘汰原因数） -->
        <div v-if="props.constraintComparison" class="sp-constraint-diff" aria-label="约束前与约束后摘要对比">
          <div class="sp-diff-row">
            <span>约束前 {{ props.constraintComparison.before?.stationCount ?? '—' }}站 · {{ props.constraintComparison.before?.coveragePct != null ? `${props.constraintComparison.before.coveragePct}%` : '—' }}</span>
            <span class="sp-diff-arrow" aria-hidden="true">→</span>
            <strong>约束后 {{ props.constraintComparison.after?.stationCount ?? '—' }}站 · {{ props.constraintComparison.after?.coveragePct != null ? `${props.constraintComparison.after.coveragePct}%` : '—' }}</strong>
          </div>
          <div class="sp-diff-sub">
            <template v-if="props.constraintComparison.rejectedTotalCount > 0">
              淘汰 {{ props.constraintComparison.rejectedTotalCount }} 处（{{ props.constraintComparison.reasonCounts.slice(0, 3).map(r => `${r.label} ${r.count}`).join(' · ') }}）
            </template>
            <template v-else>
              当前候选点均满足生效约束（含空间红线）
            </template>
          </div>
        </div>

        <button
          type="button"
          class="sp-fold-trigger is-sub"
          :aria-expanded="customConstraintsOpen"
          @click="customConstraintsOpen = !customConstraintsOpen"
        >
          <span class="sp-label">自定义预算 / 配变 / 排队阈值</span>
          <span class="sp-fold-right">
            <span class="sp-group-hint">{{ solverSummary.badge }}</span>
            <svg class="sp-fold-chevron" :class="{ 'is-open': customConstraintsOpen }" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 4.5 6 8l3.5-3.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        </button>

        <template v-if="customConstraintsOpen">
          <div v-for="row in constraintRows" :key="row.key" class="sp-field">
            <div class="sp-field-head">
              <label :for="`sp-c-${row.key}`" class="sp-label">{{ row.label }}</label>
              <button
                type="button"
                class="sp-cap-pill"
                :class="{ 'is-limited': row.cap != null, [row.meter.tone]: Boolean(row.meter.tone) }"
                :title="row.cap == null ? '点击启用该项上限' : '点击取消该项上限'"
                @click="row.onToggleUnlimited"
              >
                <span>{{ row.cap != null ? `≤${row.cap}${row.unit}` : '不限' }}</span>
                <span v-if="row.cap != null" class="sp-cap-clear" aria-hidden="true">×</span>
              </button>
            </div>
            <input
              :id="`sp-c-${row.key}`"
              class="sp-range"
              :class="{ 'is-muted': row.cap == null, [row.meter.tone]: Boolean(row.meter.tone) }"
              type="range"
              :min="row.min"
              :max="row.max"
              :step="row.step"
              :value="row.draft"
              :style="rangePctStyle(row.draft, row.min, row.max)"
              @input="row.onInput($event.target.value)"
              @change="row.onCommit($event.target.value)"
            />
            <div class="sp-constraint-meta">
              <span>{{ row.estLabel }}</span>
              <span :class="row.meter.tone">{{ row.meter.statusText }}</span>
            </div>
          </div>

          <div class="sp-solver-bar" :class="solverSummary.tone">
            <span class="sp-solver-text">{{ solverSummary.text }}</span>
            <span class="sp-solver-badge">{{ solverSummary.badge }}</span>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.sp-root {
  --sp-accent: var(--accent, #2563eb);
  --sp-accent-soft: rgba(37, 99, 235, 0.09);
  --sp-ink: #0f172a;
  --sp-sub: #475569;
  --sp-muted: #64748b;
  --sp-line: rgba(15, 23, 42, 0.08);
  --sp-surface: rgba(241, 245, 249, 0.65);
  --sp-track: #e2e8f0;
  --sp-card-bg: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

/* 顶部集成双页签（玻璃分段风格） */
.sp-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
}

.sp-tab {
  height: 30px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--sp-sub);
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
  transition: background-color 150ms var(--ease-out), color 150ms var(--ease-out), box-shadow 150ms var(--ease-out);
}

.sp-tab:hover {
  color: var(--sp-ink);
}

.sp-tab.is-active {
  background: var(--sp-card-bg);
  color: var(--sp-ink);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}

.sp-tab-meta {
  font-size: 10px;
  font-weight: 600;
  color: var(--sp-muted);
  font-variant-numeric: tabular-nums;
}

.sp-tab.is-active .sp-tab-meta {
  color: var(--sp-accent);
}

.sp-fold-trigger {
  width: 100%;
  border: none;
  background: transparent;
  padding: 2px 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  color: inherit;
  text-align: left;
}

.sp-fold-trigger.is-sub {
  padding: 4px 8px;
  border-radius: 7px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
}

.sp-fold-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sp-fold-chevron {
  width: 11px;
  height: 11px;
  color: var(--sp-muted);
  transition: transform 150ms ease;
}

.sp-fold-chevron.is-open {
  transform: rotate(180deg);
}

.sp-tab-dot {
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--sp-accent);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  display: inline-grid;
  place-items: center;
  font-variant-numeric: tabular-nums;
}

.sp-pane {
  display: flex;
  flex-direction: column;
}

/* 顶部简洁核心指标条 */
.sp-kpi-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
  border-radius: 9px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
}

.sp-kpi {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sp-kpi.is-right {
  text-align: right;
}

.sp-kpi span {
  font-size: 10px;
  color: var(--sp-muted);
}

.sp-kpi strong {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--sp-ink);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 扁平分组：仅用细分隔线分层，彻底去除卡片套卡片 */
.sp-group {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 11px 0;
  border-top: 1px solid var(--sp-line);
}

.sp-group:first-child,
.sp-group.is-first {
  border-top: none;
  padding-top: 2px;
}

.sp-group:last-child {
  padding-bottom: 2px;
}

.sp-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sp-group-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--sp-ink);
}

.sp-group-hint {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--sp-muted);
  font-variant-numeric: tabular-nums;
}

.sp-text-btn {
  border: none;
  background: transparent;
  padding: 2px 4px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--sp-accent);
  cursor: pointer;
  transition: background-color 140ms var(--ease-out);
}

.sp-text-btn:hover {
  background: var(--sp-accent-soft);
}

/* 三选一统一分段卡片（站型 / 用地合作共用一套克制视觉） */
.sp-seg-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.sp-option {
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
  border-radius: 8px;
  padding: 7px 6px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  cursor: pointer;
  transition: background-color 150ms var(--ease-out), border-color 150ms var(--ease-out), transform 140ms var(--ease-out);
}

.sp-option:hover {
  border-color: rgba(37, 99, 235, 0.35);
}

.sp-option:active {
  transform: scale(0.98);
}

.sp-option strong {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--sp-ink);
}

.sp-option span {
  font-size: 9.5px;
  color: var(--sp-muted);
  line-height: 1.25;
  text-align: center;
}

.sp-option.is-active {
  background: var(--sp-accent-soft);
  border-color: var(--sp-accent);
}

.sp-option.is-active strong {
  color: var(--sp-accent);
}

/* 枪数 + 单枪功率单行排布 */
.sp-spec-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.sp-stepper {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
  font-size: 11px;
  font-weight: 700;
  color: var(--sp-ink);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.sp-step-btn {
  width: 20px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid var(--sp-line);
  background: var(--sp-card-bg);
  color: var(--sp-ink);
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
}

.sp-step-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.sp-kw-seg {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 3px;
  padding: 2px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
}

.sp-kw-btn {
  border: none;
  border-radius: 6px;
  background: transparent;
  font-size: 10px;
  font-weight: 600;
  color: var(--sp-sub);
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: background-color 140ms var(--ease-out), color 140ms var(--ease-out);
}

.sp-kw-btn.is-active {
  background: var(--sp-accent);
  color: #ffffff;
}

/* 同色系成本结构条（蓝灰三阶，克制清晰） */
.sp-cost-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 2px;
}

.sp-cost-bar {
  height: 5px;
  border-radius: 999px;
  overflow: hidden;
  display: flex;
  gap: 2px;
  background: var(--sp-track);
}

.sp-cost-bar span {
  height: 100%;
  transition: width 240ms var(--ease-out);
}

.seg-equip { background: #2563eb; }
.seg-land { background: #93c5fd; }
.seg-opex { background: #cbd5e1; }

.sp-cost-legend {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--sp-sub);
  font-variant-numeric: tabular-nums;
}

.sp-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 2px;
  margin-right: 4px;
  vertical-align: 1px;
}
.sp-dot.is-equip { background: #2563eb; }
.sp-dot.is-land { background: #93c5fd; }
.sp-dot.is-opex { background: #cbd5e1; }

/* 统一滑块字段行 */
.sp-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sp-heading-row {
  padding-top: 6px;
  border-top: 1px dashed var(--sp-line);
}

.sp-field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sp-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--sp-sub);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sp-inline-warn {
  font-style: normal;
  font-size: 9.5px;
  font-weight: 700;
  color: #b45309;
  background: rgba(245, 158, 11, 0.14);
  padding: 0 5px;
  border-radius: 4px;
}

.sp-val-text {
  font-size: 11px;
  font-weight: 700;
  color: var(--sp-ink);
  font-variant-numeric: tabular-nums;
}

.sp-num-box {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 22px;
  padding: 0 6px;
  border-radius: 6px;
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
  color: var(--sp-ink);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.sp-num-box input {
  width: 42px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: right;
  padding: 0;
}

.sp-num-box input:focus {
  outline: none;
}

.sp-num-box:focus-within {
  border-color: var(--sp-accent);
  background: var(--sp-card-bg);
}

/* 单一「不限 / 限值」合并胶囊 */
.sp-cap-pill {
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
  color: var(--sp-muted);
  font-size: 10.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out);
}

.sp-cap-pill:hover {
  border-color: rgba(37, 99, 235, 0.35);
  color: var(--sp-ink);
}

.sp-cap-pill.is-limited {
  background: var(--sp-accent-soft);
  border-color: rgba(37, 99, 235, 0.35);
  color: var(--sp-accent);
  font-weight: 700;
}

.sp-cap-pill.is-warn {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(217, 119, 6, 0.38);
  color: #b45309;
}

.sp-cap-pill.is-danger {
  background: rgba(220, 38, 38, 0.12);
  border-color: rgba(220, 38, 38, 0.38);
  color: #dc2626;
}

.sp-cap-clear {
  font-size: 12px;
  line-height: 1;
  opacity: 0.7;
}

/* 统一单主色细滑块 */
input[type="range"].sp-range {
  --range-accent: var(--sp-accent);
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--range-accent) 0%,
    var(--range-accent) var(--pct, 50%),
    var(--sp-track) var(--pct, 50%),
    var(--sp-track) 100%
  );
  cursor: pointer;
  margin: 3px 0;
}

input[type="range"].sp-range.is-muted {
  --range-accent: #94a3b8;
  opacity: 0.55;
}

input[type="range"].sp-range.is-warn {
  --range-accent: #d97706;
}

input[type="range"].sp-range.is-danger {
  --range-accent: #dc2626;
}

input[type="range"].sp-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--range-accent);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.18);
}

.sp-ticks {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: var(--sp-muted);
  font-variant-numeric: tabular-nums;
}

.sp-tick {
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0 3px;
  border-radius: 4px;
  cursor: pointer;
}

.sp-tick:hover {
  color: var(--sp-ink);
}

.sp-tick.is-hit {
  color: var(--sp-accent);
  font-weight: 700;
}

.sp-sub-note {
  margin: 2px 0 0;
  font-size: 10px;
  color: var(--sp-muted);
}

.sp-sub-note strong {
  color: var(--sp-ink);
}

/* 默认红线单行微提示（替代原 4 个假按钮红图标框） */
.sp-redline-note {
  margin: 2px 0 0;
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--sp-surface);
  font-size: 10px;
  line-height: 1.45;
  color: var(--sp-sub);
  cursor: help;
}

.sp-redline-note span {
  font-weight: 700;
  color: var(--sp-ink);
  margin-right: 6px;
}

/* 同行内联预设切换 */
.sp-preset-seg {
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
}

.sp-preset-btn {
  border: none;
  background: transparent;
  border-radius: 5px;
  padding: 2px 8px;
  font-size: 10px;
  font-weight: 600;
  color: var(--sp-muted);
  cursor: pointer;
}

.sp-preset-btn.is-active {
  background: var(--sp-card-bg);
  color: var(--sp-accent);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

.sp-constraint-meta {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--sp-muted);
  font-variant-numeric: tabular-nums;
}

.sp-constraint-meta .is-ok { color: #15803d; font-weight: 600; }
.sp-constraint-meta .is-warn { color: #b45309; font-weight: 600; }
.sp-constraint-meta .is-danger { color: #dc2626; font-weight: 600; }

/* 底部克制求解状态栏 */
.sp-solver-bar {
  margin-top: 2px;
  padding: 6px 9px;
  border-radius: 8px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sp-solver-text {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--sp-sub);
}

.sp-solver-bar.is-gap .sp-solver-text {
  color: #b45309;
}

.sp-solver-badge {
  font-size: 10px;
  font-weight: 700;
  color: var(--sp-accent);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sp-constraint-diff {
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--sp-surface);
  border: 1px solid var(--sp-line);
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.sp-diff-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  color: var(--sp-sub);
}

.sp-diff-row strong {
  color: var(--sp-ink);
  font-weight: 700;
}

.sp-diff-arrow {
  color: var(--sp-accent);
  font-weight: 700;
}

.sp-diff-sub {
  font-size: 10px;
  color: var(--sp-muted);
}

.sp-contour-seg {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.sp-contour-btn {
  border: 1px solid var(--sp-line);
  background: var(--sp-surface);
  border-radius: 7px;
  padding: 5px 4px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--sp-sub);
  cursor: pointer;
}

.sp-contour-btn.is-active {
  background: var(--sp-accent);
  border-color: var(--sp-accent);
  color: #ffffff;
}

/* 暗黑模式完整适配 */
:global(:root[data-theme="dark"]) .sp-root {
  --sp-accent: #60a5fa;
  --sp-accent-soft: rgba(96, 165, 250, 0.14);
  --sp-ink: #f1f5f9;
  --sp-sub: #cbd5e1;
  --sp-muted: #94a3b8;
  --sp-line: rgba(148, 163, 184, 0.16);
  --sp-surface: rgba(30, 41, 59, 0.65);
  --sp-track: rgba(148, 163, 184, 0.22);
  --sp-card-bg: #1e293b;
}

:global(:root[data-theme="dark"]) .seg-equip,
:global(:root[data-theme="dark"]) .sp-dot.is-equip { background: #60a5fa; }
:global(:root[data-theme="dark"]) .seg-land,
:global(:root[data-theme="dark"]) .sp-dot.is-land { background: #93c5fd; }
:global(:root[data-theme="dark"]) .seg-opex,
:global(:root[data-theme="dark"]) .sp-dot.is-opex { background: #475569; }
:global(:root[data-theme="dark"]) .sp-constraint-meta .is-ok { color: #4ade80; }
:global(:root[data-theme="dark"]) .sp-constraint-meta .is-warn,
:global(:root[data-theme="dark"]) .sp-cap-pill.is-warn,
:global(:root[data-theme="dark"]) .sp-inline-warn,
:global(:root[data-theme="dark"]) .sp-solver-bar.is-gap .sp-solver-text { color: #fbbf24; }
:global(:root[data-theme="dark"]) .sp-constraint-meta .is-danger,
:global(:root[data-theme="dark"]) .sp-cap-pill.is-danger { color: #f87171; }
</style>
