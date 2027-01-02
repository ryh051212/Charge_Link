<script setup>
import { computed, ref, watch } from 'vue'
import {
  buildSite3dEstimateSummary,
  countActiveAdvancedConstraints,
  resolveActiveSite3dPreset,
  SITE_3D_PRESETS,
} from '../models/site3dParams.js'
import {
  computeStationConfigMetrics,
  LAND_ACQUISITION_MODES,
  STATION_POWER_OPTIONS,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'

// 3D 实景踏勘专用极简选址参数面板（主面板 5 项核心控制 + 右侧滑出 8 项高级参数抽屉）：
// 1. 主面板保留：场景预设、充电枪数、单枪功率、缓冲区半径、总预算上限，以及底部实时估投/回本/减压状态条；
// 2. 高级参数抽屉收纳：站型规模、用地合作模式、参考地价上限、既有站避让半径、配变负荷上限、高峰排队上限、国标剔除与默认重置；
// 3. 兼容 ChargeLink 浅色 Felt 磨砂玻璃与 Atlas 炭黑暗夜双主题。

const props = defineProps({
  open: { type: Boolean, default: false },
  advancedOpen: { type: Boolean, default: false },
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
  stationHeadingDeg: { type: Number, default: 12 },
  darkTheme: { type: Boolean, default: false },
})

const emit = defineEmits([
  'update:open',
  'update:advanced-open',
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
  'open-dispatch',
])

const TIER_SHORT_LABELS = {
  micro: '微型便民',
  standard: '标准中型',
  hub: '大型枢纽',
  ac_community: '社区慢充',
  mixed_standard: '快慢兼顾',
}

const activePowerOptions = computed(() => (
  activeStationConfig.value?.chargeMode === 'ac'
    ? [7]
    : STATION_POWER_OPTIONS.filter(kw => kw >= 60)
))

const activeStationConfig = computed(() => computeStationConfigMetrics(
  props.stationConfig || props.postImpact?.stationConfig || props.candidate?.stationConfig || {},
))

const candidateSubtitle = computed(() => {
  const code = props.candidate?.code || props.localImpact?.anchorCode || 'P1'
  const name = props.candidate?.shortName || props.candidate?.name || '拟建充电站'
  const gridId = props.localImpact?.anchorGridId || props.candidate?.gridId || ''
  return gridId ? `${code} · ${name}（${gridId}）` : `${code} · ${name}`
})

// 拖动滑块期间使用本地草稿保持流畅，松手（change）再触发昂贵的空间缓冲重算
const bufferDraftM = ref(props.bufferRadiusM)
const clearanceDraftM = ref(props.bufferStationClearanceM)
const priceDraft = ref(props.maxLandPricePerM2 ?? 2400)
const budgetDraft = ref(props.maxBudgetWan ?? 300)
const kvaDraft = ref(props.maxTransformerKva ?? 1600)
const queueDraft = ref(props.maxQueueMinutes ?? 8)

watch(() => props.bufferRadiusM, v => {
  if (typeof v === 'number' && Number.isFinite(v)) bufferDraftM.value = v
})
watch(() => props.bufferStationClearanceM, v => {
  if (typeof v === 'number' && Number.isFinite(v)) clearanceDraftM.value = v
})
watch(() => props.maxLandPricePerM2, v => {
  if (v != null) priceDraft.value = v
})
watch(() => props.maxBudgetWan, v => {
  if (v != null) budgetDraft.value = v
})
watch(() => props.maxTransformerKva, v => {
  if (v != null) kvaDraft.value = v
})
watch(() => props.maxQueueMinutes, v => {
  if (v != null) queueDraft.value = v
})

function clampInt(raw, min, max, step = 1) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return min
  const snapped = step > 1 ? Math.round(n / step) * step : Math.round(n)
  return Math.max(min, Math.min(max, snapped))
}

function rangePctStyle(val, min, max) {
  const clamped = Math.max(min, Math.min(max, Number(val) || min))
  const pct = ((clamped - min) / Math.max(1, max - min)) * 100
  return { '--pct': `${pct.toFixed(1)}%` }
}

const activePresetKey = computed(() => resolveActiveSite3dPreset({
  stationConfig: activeStationConfig.value,
  landMode: props.landMode,
  bufferRadiusM: props.bufferRadiusM,
  bufferStationClearanceM: props.bufferStationClearanceM,
  maxLandPricePerM2: props.maxLandPricePerM2,
  maxBudgetWan: props.maxBudgetWan,
  maxTransformerKva: props.maxTransformerKva,
  maxQueueMinutes: props.maxQueueMinutes,
}))

const estimateSummary = computed(() => buildSite3dEstimateSummary({
  candidate: props.candidate,
  stationConfig: activeStationConfig.value,
  decisionImpact: props.decisionImpact,
  postImpact: props.postImpact,
  localImpact: props.localImpact,
  maxBudgetWan: props.maxBudgetWan,
  maxTransformerKva: props.maxTransformerKva,
  maxQueueMinutes: props.maxQueueMinutes,
}))

const activeAdvCount = computed(() => countActiveAdvancedConstraints({
  stationTier: activeStationConfig.value.tier,
  landMode: props.landMode,
  maxLandPricePerM2: props.maxLandPricePerM2,
  bufferStationClearanceM: props.bufferStationClearanceM,
  maxTransformerKva: props.maxTransformerKva,
  maxQueueMinutes: props.maxQueueMinutes,
}))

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

const solverNoteText = computed(() => {
  const rejected = props.rejectedCandidates?.length || 0
  const comp = props.solverComparison
  if (comp?.boundedCapacity || comp?.exactProvenOptimal === false) {
    return rejected > 0
      ? `已拦截 ${rejected} 处超限点 · 有限容量贪心可行解（未证明全局最优）。`
      : '求解：有限容量贪心可行解（受单站能力限额，未证明全局最优）。'
  }
  if (comp?.isGreedyOptimal) {
    return rejected > 0
      ? `已拦截 ${rejected} 处超限点 · 贪心与分支定界同解（GAP 0.0%）。`
      : '求解：贪心与全局分支定界同解（GAP 0.0%）。'
  }
  if (comp) {
    return `求解：全局精确较贪心提效 +${comp.optimalityGapRatePct ?? 0}%${rejected > 0 ? `（已拦截 ${rejected} 处）` : ''}。`
  }
  return rejected > 0
    ? `当前约束已拦截 ${rejected} 处超限候选点。`
    : '调整预算、配变或排队上限后实时校核。'
})

function togglePanelOpen() {
  const next = !props.open
  emit('update:open', next)
  if (!next && props.advancedOpen) {
    emit('update:advanced-open', false)
  }
}

function toggleAdvancedOpen() {
  emit('update:advanced-open', !props.advancedOpen)
}

function stepGunCount(delta) {
  const current = activeStationConfig.value.gunCount
  const next = Math.max(2, Math.min(32, current + delta))
  if (next !== current) {
    emit('change-station-config', { gunCount: next })
  }
}

function selectGunPower(kw) {
  if (activeStationConfig.value.gunPowerKw !== kw) {
    emit('change-station-config', { gunPowerKw: kw })
  }
}

function commitBufferRadius(val = bufferDraftM.value) {
  const next = clampInt(val, 250, 2500, 50)
  bufferDraftM.value = next
  if (next !== props.bufferRadiusM) {
    emit('change-buffer-radius', next)
  }
}

function toggleBudgetUnlimited() {
  if (props.maxBudgetWan == null) {
    const next = clampInt(budgetDraft.value, 50, 5000, 10)
    budgetDraft.value = next
    emit('change-max-budget-wan', next)
  } else {
    emit('change-max-budget-wan', null)
  }
}

function onBudgetInput(val) {
  const next = clampInt(val, 50, 5000, 10)
  budgetDraft.value = next
  emit('change-max-budget-wan', next)
}

function toggleLandPriceUnlimited() {
  if (props.maxLandPricePerM2 == null) {
    const next = clampInt(priceDraft.value, 1000, 6000, 100)
    priceDraft.value = next
    emit('change-max-land-price', next)
  } else {
    emit('change-max-land-price', null)
  }
}

function commitLandPrice(val = priceDraft.value) {
  const next = clampInt(val, 1000, 6000, 100)
  priceDraft.value = next
  if (next !== props.maxLandPricePerM2) {
    emit('change-max-land-price', next)
  }
}

function commitClearance(val = clearanceDraftM.value) {
  const next = clampInt(val, 150, 500, 10)
  clearanceDraftM.value = next
  if (next !== props.bufferStationClearanceM) {
    emit('change-station-clearance', next)
  }
}

function toggleTransUnlimited() {
  if (props.maxTransformerKva == null) {
    const next = clampInt(kvaDraft.value, 400, 20000, 50)
    kvaDraft.value = next
    emit('change-max-transformer-kva', next)
  } else {
    emit('change-max-transformer-kva', null)
  }
}

function onTransInput(val) {
  const next = clampInt(val, 400, 20000, 50)
  kvaDraft.value = next
  emit('change-max-transformer-kva', next)
}

function toggleQueueUnlimited() {
  if (props.maxQueueMinutes == null) {
    const next = clampInt(queueDraft.value, 2, 60, 1)
    queueDraft.value = next
    emit('change-max-queue-minutes', next)
  } else {
    emit('change-max-queue-minutes', null)
  }
}

function onQueueInput(val) {
  const next = clampInt(val, 2, 60, 1)
  queueDraft.value = next
  emit('change-max-queue-minutes', next)
}

function applyPreset(preset) {
  if (!preset) return
  const cfg = activeStationConfig.value
  if (cfg.tier !== preset.tier || cfg.gunCount !== preset.gunCount || cfg.gunPowerKw !== preset.gunPowerKw) {
    emit('change-station-config', {
      tier: preset.tier,
      gunCount: preset.gunCount,
      gunPowerKw: preset.gunPowerKw,
    })
  }
  if (props.landMode !== preset.landMode) {
    emit('change-land-mode', preset.landMode)
  }
  if ((props.maxBudgetWan ?? null) !== (preset.maxBudgetWan ?? null)) {
    if (preset.maxBudgetWan != null) budgetDraft.value = preset.maxBudgetWan
    emit('change-max-budget-wan', preset.maxBudgetWan)
  }
  if ((props.maxTransformerKva ?? null) !== (preset.maxTransformerKva ?? null)) {
    if (preset.maxTransformerKva != null) kvaDraft.value = preset.maxTransformerKva
    emit('change-max-transformer-kva', preset.maxTransformerKva)
  }
  if ((props.maxQueueMinutes ?? null) !== (preset.maxQueueMinutes ?? null)) {
    if (preset.maxQueueMinutes != null) queueDraft.value = preset.maxQueueMinutes
    emit('change-max-queue-minutes', preset.maxQueueMinutes)
  }
  if (props.bufferStationClearanceM !== preset.bufferStationClearanceM) {
    clearanceDraftM.value = preset.bufferStationClearanceM
    emit('change-station-clearance', preset.bufferStationClearanceM)
  }
  if ((props.maxLandPricePerM2 ?? null) !== (preset.maxLandPricePerM2 ?? null)) {
    if (preset.maxLandPricePerM2 != null) priceDraft.value = preset.maxLandPricePerM2
    emit('change-max-land-price', preset.maxLandPricePerM2)
  }
  // 半径变更会触发 refit=true 裁剪，放在最后发出以免被后续非 refit 重算覆盖
  if (props.bufferRadiusM !== preset.bufferRadiusM) {
    bufferDraftM.value = preset.bufferRadiusM
    emit('change-buffer-radius', preset.bufferRadiusM)
  }
}

function resetAllDefaults() {
  const std = SITE_3D_PRESETS.find(p => p.key === 'standard')
  if (std) applyPreset(std)
  if (Math.round(props.stationHeadingDeg) !== 12) {
    emit('update:station-heading-deg', 12)
  }
}
</script>

<template>
  <div class="s3d-params-root" :class="{ 'is-dark': props.darkTheme }">
    <!-- 主面板：收起态为紧凑胶囊，展开态只保留 5 个核心选址与建站参数 -->
    <aside
      class="s3d-panel"
      :class="{ 'is-collapsed': !props.open }"
      aria-label="选址与 3D 建站参数设置"
    >
      <div class="s3d-head">
        <div class="s3d-head-text">
          <h2 class="s3d-title">选址与建站参数</h2>
          <p v-if="props.open" class="s3d-sub" :title="candidateSubtitle">{{ candidateSubtitle }}</p>
        </div>
        <button
          type="button"
          class="s3d-collapse-btn"
          :aria-expanded="props.open"
          :title="props.open ? '收起参数面板' : '展开参数面板'"
          @click="togglePanelOpen"
        >
          {{ props.open ? '收起' : '展开参数' }}
        </button>
      </div>

      <template v-if="props.open">
        <!-- 1. 场景预设与站型 -->
        <div class="s3d-item">
          <div class="s3d-lbl">
            <span>场景预设</span>
          </div>
          <div class="s3d-seg" role="group" aria-label="场景预设">
            <button
              v-for="preset in SITE_3D_PRESETS"
              :key="preset.key"
              type="button"
              class="s3d-seg-btn"
              :class="{ 'is-on': activePresetKey === preset.key }"
              @click="applyPreset(preset)"
            >
              {{ preset.label }}
            </button>
          </div>
        </div>

        <div class="s3d-item">
          <div class="s3d-lbl">
            <span>站型选择</span>
            <span class="s3d-lbl-meta">净地 ≥{{ activeStationConfig.requiredAreaM2 }}㎡</span>
          </div>
          <div class="s3d-seg is-compact" role="group" aria-label="核心站型选择">
            <button
              v-for="t in STATION_TIER_OPTIONS"
              :key="`core-${t.key}`"
              type="button"
              class="s3d-seg-btn"
              :class="{ 'is-on': activeStationConfig.tier === t.key }"
              @click="emit('select-station-tier', t.key)"
            >
              {{ TIER_SHORT_LABELS[t.key] || t.label.replace('站', '') }}
            </button>
          </div>
        </div>

        <!-- 2. 充电枪数 -->
        <div class="s3d-item">
          <div class="s3d-lbl">
            <span>充电枪数</span>
          </div>
          <div class="s3d-stepper" title="调整直流充电枪数量（2–32 枪）">
            <button
              type="button"
              class="s3d-step-btn"
              aria-label="减少 1 枪"
              :disabled="activeStationConfig.gunCount <= 2"
              @click="stepGunCount(-1)"
            >
              −
            </button>
            <div class="s3d-step-val">
              <strong>{{ activeStationConfig.gunCount }}</strong>
              <span class="s3d-unit">枪</span>
            </div>
            <button
              type="button"
              class="s3d-step-btn"
              aria-label="增加 1 枪"
              :disabled="activeStationConfig.gunCount >= 32"
              @click="stepGunCount(1)"
            >
              +
            </button>
            <span class="s3d-step-hint">2–32 枪</span>
          </div>
          <p v-if="activeStationConfig.gunCount > 16" class="s3d-bay-cap-note">
            3D 近景单页最多展示前 16 个车位，容量与投资仍按 {{ activeStationConfig.gunCount }} 枪测算
          </p>
        </div>

        <!-- 3. 单枪功率 -->
        <div class="s3d-item">
          <div class="s3d-lbl">
            <span>单枪功率</span>
            <span class="s3d-lbl-meta">总 {{ activeStationConfig.totalPowerKw }}kW</span>
          </div>
          <div class="s3d-seg" role="group" aria-label="单枪功率">
            <button
              v-for="kw in activePowerOptions"
              :key="kw"
              type="button"
              class="s3d-seg-btn"
              :class="{ 'is-on': activeStationConfig.gunPowerKw === kw }"
              @click="selectGunPower(kw)"
            >
              {{ kw === 7 ? '7kW 交流' : `${kw}kW` }}
            </button>
          </div>
        </div>

        <!-- 4. 缓冲区半径 -->
        <div class="s3d-item">
          <div class="s3d-lbl">
            <label for="s3d-buf-range">缓冲区半径</label>
            <span class="s3d-val">{{ bufferDraftM }}<span class="s3d-unit">m</span></span>
          </div>
          <input
            id="s3d-buf-range"
            class="s3d-range"
            type="range"
            min="250"
            max="2500"
            step="50"
            :value="bufferDraftM"
            :style="rangePctStyle(bufferDraftM, 250, 2500)"
            @input="bufferDraftM = Number($event.target.value)"
            @change="commitBufferRadius($event.target.value)"
          />
          <div class="s3d-scale">
            <span>250m</span>
            <span>2.5km</span>
          </div>
        </div>

        <!-- 5. 总预算上限 -->
        <div class="s3d-item">
          <div class="s3d-lbl">
            <label for="s3d-budget-range">总预算上限</label>
            <span class="s3d-val" :class="{ 'is-muted': props.maxBudgetWan == null }">
              {{ props.maxBudgetWan != null ? `${props.maxBudgetWan}` : '不限' }}<span v-if="props.maxBudgetWan != null" class="s3d-unit">万元</span>
            </span>
          </div>
          <div class="s3d-limit-row">
            <div class="s3d-slider-wrap">
              <input
                id="s3d-budget-range"
                class="s3d-range"
                type="range"
                min="50"
                max="500"
                step="10"
                :disabled="props.maxBudgetWan == null"
                :value="budgetDraft"
                :style="rangePctStyle(budgetDraft, 50, 500)"
                @input="onBudgetInput($event.target.value)"
              />
              <div class="s3d-scale">
                <span>50</span>
                <span>500 万元</span>
              </div>
            </div>
            <button
              type="button"
              class="s3d-switch"
              role="switch"
              :aria-checked="props.maxBudgetWan == null"
              :class="{ 'is-on': props.maxBudgetWan == null }"
              @click="toggleBudgetUnlimited"
            >
              <span class="s3d-sw-track"></span>
              <span class="s3d-sw-lbl">不限</span>
            </button>
          </div>
        </div>

        <!-- 底部实时结果条 -->
        <div class="s3d-result">
          <span
            class="s3d-dot"
            :class="`is-${estimateSummary.tone}`"
            :title="estimateSummary.tone === 'danger' ? '当前估算超出所设上限' : (estimateSummary.tone === 'warn' ? '接近所设上限' : '在约束范围内')"
          ></span>
          <span class="s3d-result-big">
            ¥{{ estimateSummary.costWan }}<span class="s3d-unit">万</span>
          </span>
          <span class="s3d-result-small">
            估投 · 回本 {{ estimateSummary.paybackText }} · 减压 {{ estimateSummary.reliefText }}
          </span>
        </div>

        <!-- 主行动按钮：直接衔接派发踏勘任务 -->
        <button
          type="button"
          class="s3d-dispatch-cta"
          @click="emit('open-dispatch')"
        >
          <span>派发踏勘任务</span>
          <span aria-hidden="true">→</span>
        </button>

        <!-- 高级参数开关 -->
        <button
          type="button"
          class="s3d-adv-btn"
          :class="{ 'is-open': props.advancedOpen }"
          :aria-expanded="props.advancedOpen"
          @click="toggleAdvancedOpen"
        >
          <span>高级参数</span>
          <span class="s3d-adv-cnt">
            {{ props.advancedOpen ? '点击收起' : (activeAdvCount > 0 ? `已调 ${activeAdvCount} 项 · 其余 8 项` : '其余 8 项都在这里') }}
          </span>
        </button>
      </template>
    </aside>

    <!-- 高级参数抽屉：从主面板右侧滑出 -->
    <aside
      v-if="props.open"
      class="s3d-drawer"
      :class="{ 'is-open': props.advancedOpen }"
      :aria-hidden="!props.advancedOpen"
      aria-label="高级选址参数抽屉"
    >
      <div class="s3d-drawer-head">
        <h2>高级参数</h2>
        <button
          type="button"
          class="s3d-drawer-close"
          aria-label="关闭高级参数抽屉"
          @click="emit('update:advanced-open', false)"
        >
          ✕
        </button>
      </div>

      <!-- 1. 站型规模 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <span>站型规模</span>
          <span class="s3d-lbl-meta">净地 ≥{{ activeStationConfig.requiredAreaM2 }}㎡</span>
        </div>
        <div class="s3d-seg is-compact" role="group" aria-label="站型规模">
          <button
            v-for="t in STATION_TIER_OPTIONS"
            :key="t.key"
            type="button"
            class="s3d-seg-btn"
            :class="{ 'is-on': activeStationConfig.tier === t.key }"
            @click="emit('select-station-tier', t.key)"
          >
            {{ TIER_SHORT_LABELS[t.key] || t.label }}
          </button>
        </div>
      </div>

      <!-- 2. 用地合作模式 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <span>用地合作模式</span>
        </div>
        <div class="s3d-seg is-compact" role="radiogroup" aria-label="用地合作模式">
          <button
            v-for="mode in LAND_ACQUISITION_MODES"
            :key="mode.key"
            type="button"
            role="radio"
            class="s3d-seg-btn"
            :aria-checked="props.landMode === mode.key"
            :class="{ 'is-on': props.landMode === mode.key }"
            @click="emit('change-land-mode', mode.key)"
          >
            {{ mode.label }}
          </button>
        </div>
      </div>

      <!-- 3. 参考地价上限 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <label for="s3d-price-range">参考地价上限</label>
          <span class="s3d-val" :class="{ 'is-muted': props.maxLandPricePerM2 == null }">
            {{ props.maxLandPricePerM2 != null ? `${priceDraft}` : '不限' }}<span v-if="props.maxLandPricePerM2 != null" class="s3d-unit">¥/㎡</span>
          </span>
        </div>
        <div class="s3d-limit-row">
          <div class="s3d-slider-wrap">
            <input
              id="s3d-price-range"
              class="s3d-range"
              type="range"
              min="1000"
              max="4000"
              step="100"
              :disabled="props.maxLandPricePerM2 == null"
              :value="priceDraft"
              :style="rangePctStyle(priceDraft, 1000, 4000)"
              @input="priceDraft = Number($event.target.value)"
              @change="commitLandPrice($event.target.value)"
            />
            <div class="s3d-scale">
              <span>1000</span>
              <span>4000 ¥/㎡</span>
            </div>
          </div>
          <button
            type="button"
            class="s3d-switch"
            role="switch"
            :aria-checked="props.maxLandPricePerM2 == null"
            :class="{ 'is-on': props.maxLandPricePerM2 == null }"
            @click="toggleLandPriceUnlimited"
          >
            <span class="s3d-sw-track"></span>
            <span class="s3d-sw-lbl">不限</span>
          </button>
        </div>
      </div>

      <!-- 4. 既有站避让半径 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <label for="s3d-avoid-range">既有站避让半径</label>
          <span class="s3d-val">{{ clearanceDraftM }}<span class="s3d-unit">m</span></span>
        </div>
        <input
          id="s3d-avoid-range"
          class="s3d-range"
          type="range"
          min="150"
          max="500"
          step="10"
          :value="clearanceDraftM"
          :style="rangePctStyle(clearanceDraftM, 150, 500)"
          @input="clearanceDraftM = Number($event.target.value)"
          @change="commitClearance($event.target.value)"
        />
        <div class="s3d-scale">
          <span>150m</span>
          <span>500m</span>
        </div>
      </div>

      <!-- 5. 配变负荷上限 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <label for="s3d-trans-range">配变负荷上限</label>
          <span class="s3d-val" :class="{ 'is-muted': props.maxTransformerKva == null }">
            {{ props.maxTransformerKva != null ? `${props.maxTransformerKva}` : '不限' }}<span v-if="props.maxTransformerKva != null" class="s3d-unit">kVA</span>
          </span>
        </div>
        <div class="s3d-limit-row">
          <div class="s3d-slider-wrap">
            <input
              id="s3d-trans-range"
              class="s3d-range"
              type="range"
              min="400"
              max="2500"
              step="50"
              :disabled="props.maxTransformerKva == null"
              :value="kvaDraft"
              :style="rangePctStyle(kvaDraft, 400, 2500)"
              @input="onTransInput($event.target.value)"
            />
            <div class="s3d-scale">
              <span>400</span>
              <span>2500 kVA</span>
            </div>
          </div>
          <button
            type="button"
            class="s3d-switch"
            role="switch"
            :aria-checked="props.maxTransformerKva == null"
            :class="{ 'is-on': props.maxTransformerKva == null }"
            @click="toggleTransUnlimited"
          >
            <span class="s3d-sw-track"></span>
            <span class="s3d-sw-lbl">不限</span>
          </button>
        </div>
      </div>

      <!-- 6. 高峰排队上限 -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <label for="s3d-queue-range">高峰排队上限</label>
          <span class="s3d-val" :class="{ 'is-muted': props.maxQueueMinutes == null }">
            {{ props.maxQueueMinutes != null ? `${props.maxQueueMinutes}` : '不限' }}<span v-if="props.maxQueueMinutes != null" class="s3d-unit">分</span>
          </span>
        </div>
        <div class="s3d-limit-row">
          <div class="s3d-slider-wrap">
            <input
              id="s3d-queue-range"
              class="s3d-range"
              type="range"
              min="2"
              max="20"
              step="1"
              :disabled="props.maxQueueMinutes == null"
              :value="queueDraft"
              :style="rangePctStyle(queueDraft, 2, 20)"
              @input="onQueueInput($event.target.value)"
            />
            <div class="s3d-scale">
              <span>2</span>
              <span>20 分</span>
            </div>
          </div>
          <button
            type="button"
            class="s3d-switch"
            role="switch"
            :aria-checked="props.maxQueueMinutes == null"
            :class="{ 'is-on': props.maxQueueMinutes == null }"
            @click="toggleQueueUnlimited"
          >
            <span class="s3d-sw-track"></span>
            <span class="s3d-sw-lbl">不限</span>
          </button>
        </div>
      </div>

      <!-- 7. 默认剔除（国标） -->
      <div class="s3d-item">
        <div class="s3d-lbl">
          <span>默认剔除（国标）</span>
        </div>
        <div class="s3d-tags" :title="exclusionTooltip">
          <span class="s3d-tag">剔建筑</span>
          <span class="s3d-tag">剔水体</span>
          <span class="s3d-tag">避加油站</span>
          <span class="s3d-tag">{{ activeStationConfig.tier === 'micro' ? '社区边缘' : '避居住区内' }}</span>
        </div>
      </div>

      <!-- 8. 站棚朝向说明与全局重置 -->
      <p class="s3d-mini-note">
        站棚朝向（当前 {{ Math.round(props.stationHeadingDeg) }}°）：直接在 3D 场景中拖动拟建站棚旋转。{{ solverNoteText }}
      </p>
      <button type="button" class="s3d-reset-link" @click="resetAllDefaults">
        恢复全部默认
      </button>
    </aside>
  </div>
</template>

<style scoped>
.s3d-params-root {
  --p-surface: rgba(252, 253, 255, 0.88);
  --p-border: rgba(15, 23, 42, 0.095);
  --p-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.72),
    0 12px 32px rgba(15, 23, 42, 0.14);
  --p-text: #0f172a;
  --p-sub: #64748b;
  --p-label: #475569;
  --p-track-bg: rgba(15, 23, 42, 0.055);
  --p-track-border: rgba(15, 23, 42, 0.075);
  --p-seg-on-bg: #ffffff;
  --p-seg-on-text: #2563eb;
  --p-seg-on-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
  --p-btn-bg: rgba(255, 255, 255, 0.86);
  --p-btn-hover: #ffffff;
  --p-btn-border: rgba(15, 23, 42, 0.12);
  --p-range-fill: #2563eb;
  --p-range-rest: rgba(15, 23, 42, 0.12);
  --p-thumb-bg: #ffffff;
  --p-thumb-border: #2563eb;
  --p-sw-track: rgba(15, 23, 42, 0.16);
  --p-sw-on: #2563eb;
  --p-sw-knob: #ffffff;
  --p-divider: rgba(15, 23, 42, 0.08);
  --p-tag-bg: rgba(15, 23, 42, 0.045);
  --p-tag-border: rgba(15, 23, 42, 0.08);
  --p-dashed: rgba(15, 23, 42, 0.18);
  --p-adv-hover: rgba(37, 99, 235, 0.07);
}

.s3d-params-root.is-dark,
:global(:root[data-theme="dark"]) .s3d-params-root {
  --p-surface: rgba(22, 22, 25, 0.9);
  --p-border: rgba(255, 255, 255, 0.1);
  --p-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.06),
    0 18px 46px rgba(0, 0, 0, 0.54);
  --p-text: #f4f4f5;
  --p-sub: #a1a1aa;
  --p-label: #d4d4d8;
  --p-track-bg: rgba(255, 255, 255, 0.06);
  --p-track-border: rgba(255, 255, 255, 0.085);
  --p-seg-on-bg: #2a2a31;
  --p-seg-on-text: #10e8a0;
  --p-seg-on-shadow: inset 0 0 0 1px rgba(16, 232, 160, 0.28);
  --p-btn-bg: rgba(39, 39, 45, 0.85);
  --p-btn-hover: rgba(52, 52, 60, 0.95);
  --p-btn-border: rgba(255, 255, 255, 0.12);
  --p-range-fill: #10e8a0;
  --p-range-rest: rgba(255, 255, 255, 0.16);
  --p-thumb-bg: #18181b;
  --p-thumb-border: #10e8a0;
  --p-sw-track: rgba(255, 255, 255, 0.18);
  --p-sw-on: #10e8a0;
  --p-sw-knob: #09090b;
  --p-divider: rgba(255, 255, 255, 0.09);
  --p-tag-bg: rgba(255, 255, 255, 0.06);
  --p-tag-border: rgba(255, 255, 255, 0.09);
  --p-dashed: rgba(255, 255, 255, 0.2);
  --p-adv-hover: rgba(16, 232, 160, 0.1);
}

.s3d-panel,
.s3d-drawer {
  position: absolute;
  top: 14px;
  border-radius: 16px;
  border: 1px solid var(--p-border);
  background: var(--p-surface);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  box-shadow: var(--p-shadow);
  color: var(--p-text);
  font-variant-numeric: tabular-nums;
}

.s3d-panel {
  left: 14px;
  z-index: 10;
  width: 308px;
  max-height: calc(100% - 54px);
  overflow-y: auto;
  padding: 16px 18px 14px;
  scrollbar-width: thin;
}

.s3d-panel.is-collapsed {
  width: auto;
  padding: 9px 12px;
  border-radius: 12px;
  overflow: visible;
}

.s3d-panel::-webkit-scrollbar,
.s3d-drawer::-webkit-scrollbar {
  width: 4px;
}

.s3d-panel::-webkit-scrollbar-thumb,
.s3d-drawer::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.42);
  border-radius: 999px;
}

.s3d-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.s3d-panel.is-collapsed .s3d-head {
  align-items: center;
}

.s3d-head-text {
  min-width: 0;
}

.s3d-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--p-text);
}

.s3d-panel.is-collapsed .s3d-title {
  font-size: 12.5px;
}

.s3d-sub {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--p-sub);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.s3d-collapse-btn {
  flex-shrink: 0;
  border: 1px solid var(--p-btn-border);
  background: var(--p-btn-bg);
  color: var(--p-seg-on-text);
  border-radius: 7px;
  padding: 3px 8px;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.s3d-collapse-btn:hover {
  background: var(--p-btn-hover);
}

.s3d-item {
  margin-top: 15px;
}

.s3d-lbl {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 7px;
  font-size: 12px;
  font-weight: 500;
  color: var(--p-label);
}

.s3d-lbl-meta {
  font-size: 11px;
  color: var(--p-sub);
  font-weight: 500;
}

.s3d-val {
  font-size: 13px;
  font-weight: 700;
  color: var(--p-text);
}

.s3d-val.is-muted {
  color: var(--p-sub);
  font-weight: 600;
}

.s3d-unit {
  font-size: 11px;
  font-weight: 500;
  color: var(--p-sub);
  margin-left: 2px;
}

.s3d-seg {
  display: flex;
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background: var(--p-track-bg);
  border: 1px solid var(--p-track-border);
}

.s3d-seg-btn {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--p-sub);
  font-size: 12px;
  font-weight: 500;
  padding: 7px 2px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}

.s3d-seg.is-compact .s3d-seg-btn {
  font-size: 11.5px;
  padding: 6px 2px;
}

.s3d-seg-btn:hover:not(.is-on) {
  color: var(--p-text);
}

.s3d-seg-btn.is-on {
  background: var(--p-seg-on-bg);
  color: var(--p-seg-on-text);
  font-weight: 600;
  box-shadow: var(--p-seg-on-shadow);
}

.s3d-stepper {
  display: flex;
  align-items: center;
  gap: 11px;
}

.s3d-step-btn {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--p-btn-border);
  background: var(--p-btn-bg);
  color: var(--p-text);
  font-size: 16px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background-color 140ms ease;
}

.s3d-step-btn:hover:not(:disabled) {
  background: var(--p-btn-hover);
}

.s3d-step-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}

.s3d-step-val {
  min-width: 54px;
  text-align: center;
  font-size: 15.5px;
  color: var(--p-text);
}

.s3d-step-val strong {
  font-weight: 700;
}

.s3d-step-hint {
  margin-left: auto;
  font-size: 11px;
  color: var(--p-sub);
}

.s3d-bay-cap-note {
  margin: 4px 0 0;
  font-size: 10px;
  line-height: 1.35;
  color: #b45309;
}

.s3d-params-root.is-dark .s3d-bay-cap-note {
  color: #fbbf24;
}

input[type="range"].s3d-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 22px;
  background: transparent;
  cursor: pointer;
  margin: 0;
}

input[type="range"].s3d-range::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--p-range-fill) 0%,
    var(--p-range-fill) var(--pct, 50%),
    var(--p-range-rest) var(--pct, 50%),
    var(--p-range-rest) 100%
  );
}

input[type="range"].s3d-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--p-thumb-bg);
  border: 2px solid var(--p-thumb-border);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.22);
  margin-top: -5.5px;
}

input[type="range"].s3d-range::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  background: var(--p-range-rest);
}

input[type="range"].s3d-range::-moz-range-thumb {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--p-thumb-bg);
  border: 2px solid var(--p-thumb-border);
}

input[type="range"].s3d-range:disabled {
  opacity: 0.34;
  cursor: not-allowed;
}

.s3d-scale {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: var(--p-sub);
  margin-top: -2px;
}

.s3d-limit-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.s3d-slider-wrap {
  flex: 1;
  min-width: 0;
}

.s3d-switch {
  border: none;
  background: transparent;
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
}

.s3d-sw-track {
  width: 32px;
  height: 18px;
  border-radius: 999px;
  background: var(--p-sw-track);
  position: relative;
  transition: background-color 150ms ease;
}

.s3d-sw-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--p-sw-knob);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: left 150ms ease;
}

.s3d-switch.is-on .s3d-sw-track {
  background: var(--p-sw-on);
}

.s3d-switch.is-on .s3d-sw-track::after {
  left: 16px;
}

.s3d-sw-lbl {
  font-size: 11px;
  font-weight: 500;
  color: var(--p-label);
}

.s3d-result {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--p-divider);
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.s3d-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  align-self: center;
  flex-shrink: 0;
  background: #10b981;
  box-shadow: 0 0 6px rgba(16, 185, 129, 0.65);
}

.s3d-dot.is-warn {
  background: #f59e0b;
  box-shadow: 0 0 6px rgba(245, 158, 11, 0.7);
}

.s3d-dot.is-danger {
  background: #dc2626;
  box-shadow: 0 0 6px rgba(220, 38, 38, 0.75);
}

.s3d-result-big {
  font-size: 18px;
  font-weight: 700;
  color: var(--p-text);
  white-space: nowrap;
}

.s3d-result-small {
  font-size: 11px;
  color: var(--p-sub);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.s3d-dispatch-cta {
  margin-top: 10px;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border-radius: 10px;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(37, 99, 235, 0.24);
  transition: background-color 0.14s ease, transform 0.14s ease;
}

.s3d-dispatch-cta:hover {
  background: #1d4ed8;
}

.s3d-adv-btn {
  margin-top: 12px;
  width: 100%;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px dashed var(--p-dashed);
  background: transparent;
  color: var(--p-label);
  font-size: 12px;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.s3d-adv-btn:hover,
.s3d-adv-btn.is-open {
  background: var(--p-adv-hover);
  border-color: var(--p-seg-on-text);
  color: var(--p-seg-on-text);
}

.s3d-adv-cnt {
  font-size: 11px;
  font-weight: 500;
  color: var(--p-sub);
}

.s3d-drawer {
  left: 334px;
  z-index: 11;
  width: 296px;
  max-height: calc(100% - 28px);
  overflow-y: auto;
  padding: 16px 18px;
  opacity: 0;
  transform: translateX(-8px);
  pointer-events: none;
  transition: opacity 180ms ease, transform 180ms ease;
  scrollbar-width: thin;
}

.s3d-drawer.is-open {
  opacity: 1;
  transform: translateX(0);
  pointer-events: auto;
}

.s3d-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.s3d-drawer-head h2 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--p-text);
}

.s3d-drawer-close {
  border: none;
  background: transparent;
  color: var(--p-sub);
  font-size: 14px;
  padding: 2px 5px;
  border-radius: 6px;
  cursor: pointer;
}

.s3d-drawer-close:hover {
  background: var(--p-track-bg);
  color: var(--p-text);
}

.s3d-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.s3d-tag {
  font-size: 11px;
  font-weight: 500;
  color: var(--p-label);
  background: var(--p-tag-bg);
  border: 1px solid var(--p-tag-border);
  padding: 3px 8px;
  border-radius: 6px;
}

.s3d-mini-note {
  margin: 14px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: var(--p-sub);
}

.s3d-reset-link {
  margin-top: 12px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--p-seg-on-text);
  font-size: 12px;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

@media (prefers-reduced-motion: reduce) {
  .s3d-drawer {
    transition: none;
  }
}
</style>
