<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  computeStationConfigMetrics,
  SITE_SEARCH_RADIUS_OPTIONS,
  STATION_POWER_OPTIONS,
  STATION_TIER_OPTIONS,
} from '../models/siteSelection.js'

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  coords: {
    type: Object,
    default: null,
  },
  initialRadiusM: {
    type: Number,
    default: 1000,
  },
  hasSavedRange: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['confirm', 'cancel'])

const selectedTier = ref('standard')
const gunCount = ref(10)
const gunPowerKw = ref(120)
const radiusM = ref(1000)

watch(
  () => props.open,
  isOpen => {
    if (isOpen) {
      radiusM.value = SITE_SEARCH_RADIUS_OPTIONS.includes(props.initialRadiusM)
        ? props.initialRadiusM
        : 1000
    }
  },
  { immediate: true },
)

function selectTier(tierKey) {
  const preset = STATION_TIER_OPTIONS.find(item => item.key === tierKey)
  if (!preset) return
  selectedTier.value = preset.key
  gunCount.value = preset.defaultGunCount
  gunPowerKw.value = preset.defaultGunPowerKw
}

function stepGuns(delta) {
  gunCount.value = Math.max(2, Math.min(32, Number(gunCount.value || 2) + delta))
}

const metrics = computed(() => computeStationConfigMetrics({
  tier: selectedTier.value,
  gunCount: gunCount.value,
  gunPowerKw: gunPowerKw.value,
}))

const coordLabel = computed(() => {
  if (!props.coords) return '—'
  return `${Number(props.coords.lng).toFixed(5)}°E, ${Number(props.coords.lat).toFixed(5)}°N`
})

function handleConfirm() {
  if (!props.coords) return
  emit('confirm', {
    lng: props.coords.lng,
    lat: props.coords.lat,
    radiusM: radiusM.value,
    stationConfig: metrics.value,
  })
}

function handleKeydown(event) {
  if (props.open && event.key === 'Escape') {
    event.stopPropagation()
    emit('cancel')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open && props.coords"
      class="station-modal-backdrop"
      role="presentation"
      @click.self="emit('cancel')"
    >
      <section
        class="station-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="station-modal-title"
      >
        <header class="modal-head">
          <div class="modal-title-wrap">
            <h2 id="station-modal-title" class="modal-title">配置拟建充电站参数</h2>
            <p class="modal-sub">
              中心坐标 {{ coordLabel }} ·
              {{ props.hasSavedRange ? '确认后将替换为当前唯一保存范围 P1' : '仅保存本次首个探索范围 P1 并自动勾勒可建轮廓' }}
            </p>
          </div>
          <button
            type="button"
            class="modal-close-btn"
            aria-label="关闭站点配置弹窗"
            @click="emit('cancel')"
          >
            ×
          </button>
        </header>

        <div class="modal-body">
          <div class="field-block">
            <span class="field-label">站点等级（选择后自动填入推荐规模）</span>
            <div class="tier-grid" role="radiogroup" aria-label="站点等级">
              <button
                v-for="tier in STATION_TIER_OPTIONS"
                :key="tier.key"
                type="button"
                role="radio"
                class="tier-card"
                :class="{ 'is-active': selectedTier === tier.key }"
                :aria-checked="selectedTier === tier.key"
                @click="selectTier(tier.key)"
              >
                <div class="tier-card-top">
                  <strong class="tier-name">{{ tier.label }}</strong>
                  <span class="tier-badge">{{ tier.badge }}</span>
                </div>
                <span class="tier-desc">{{ tier.desc }}</span>
              </button>
            </div>
          </div>

          <div class="two-col-grid">
            <div class="field-block">
              <span class="field-label">单枪额定功率</span>
              <div class="seg-group" role="radiogroup" aria-label="单枪额定功率">
                <button
                  v-for="kw in STATION_POWER_OPTIONS"
                  :key="kw"
                  type="button"
                  role="radio"
                  class="seg-btn"
                  :class="{ 'is-active': gunPowerKw === kw }"
                  :aria-checked="gunPowerKw === kw"
                  @click="gunPowerKw = kw"
                >
                  {{ kw }} kW
                </button>
              </div>
            </div>

            <div class="field-block">
              <span class="field-label">探索范围半径</span>
              <div class="seg-group" role="radiogroup" aria-label="探索范围半径">
                <button
                  v-for="r in SITE_SEARCH_RADIUS_OPTIONS"
                  :key="r"
                  type="button"
                  role="radio"
                  class="seg-btn"
                  :class="{ 'is-active': radiusM === r }"
                  :aria-checked="radiusM === r"
                  @click="radiusM = r"
                >
                  {{ r >= 1000 ? `${(r / 1000).toFixed(r % 1000 === 0 ? 0 : 1)} km` : `${r} m` }}
                </button>
              </div>
            </div>
          </div>

          <div class="field-block">
            <div class="field-label-row">
              <span class="field-label">充电枪数量（2–32 枪）</span>
              <div class="gun-stepper">
                <button type="button" class="step-btn" aria-label="减少充电枪" @click="stepGuns(-2)">−</button>
                <strong class="gun-val">{{ gunCount }} 枪</strong>
                <button type="button" class="step-btn" aria-label="增加充电枪" @click="stepGuns(2)">+</button>
              </div>
            </div>
            <input
              v-model.number="gunCount"
              type="range"
              class="gun-slider"
              min="2"
              max="32"
              step="2"
              aria-label="充电枪数量滑块"
            />
          </div>

          <div class="preview-strip" aria-label="站点规模与配电情景预估">
            <div class="preview-cell">
              <span class="preview-label">总装机功率</span>
              <strong class="preview-val is-primary">{{ metrics.totalPowerKw }} kW</strong>
            </div>
            <div class="preview-cell">
              <span class="preview-label">配变参考容量</span>
              <strong class="preview-val">{{ metrics.transformerKva }} kVA</strong>
            </div>
            <div class="preview-cell">
              <span class="preview-label">建议场地面积</span>
              <strong class="preview-val">≥ {{ metrics.requiredAreaM2 }} ㎡</strong>
            </div>
            <div class="preview-cell">
              <span class="preview-label">设备参考投入</span>
              <strong class="preview-val">约 {{ metrics.equipmentCostWan }} 万</strong>
            </div>
          </div>

          <p class="modal-footnote">
            配变容量沿用 S04 情景同时率 0.60 / 功率因数 0.90 估算；轮廓地价与投入为情景参考值，不替代现场勘测与施工报价。
          </p>
        </div>

        <footer class="modal-foot">
          <button type="button" class="btn-cancel" @click="emit('cancel')">
            取消
          </button>
          <button type="button" class="btn-confirm" @click="handleConfirm">
            确认并扫描可建轮廓
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.station-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.station-modal-dialog {
  width: 540px;
  max-width: calc(100vw - 32px);
  background: var(--felt-surface-strong, rgba(255, 255, 255, 0.84));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.1));
  border-radius: 16px;
  box-shadow: var(--felt-shadow);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid #f1f5f9;
}

.modal-title-wrap {
  min-width: 0;
}

.modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #0f172a;
}

.modal-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: #64748b;
}

.modal-close-btn {
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: #64748b;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.modal-close-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.modal-body {
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.field-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.field-label {
  font-size: 12px;
  font-weight: 600;
  color: #334155;
}

.tier-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.tier-card {
  text-align: left;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1.5px solid #e2e8f0;
  background: #f8fafc;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.tier-card:hover {
  border-color: #94a3b8;
  background: #f1f5f9;
}

.tier-card.is-active {
  border-color: #2563eb;
  background: #eff6ff;
  box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.14);
}

.tier-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.tier-name {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
}

.tier-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 5px;
  border-radius: 4px;
  color: #1d4ed8;
  background: #dbeafe;
  white-space: nowrap;
}

.tier-desc {
  font-size: 11px;
  line-height: 1.35;
  color: #64748b;
}

.two-col-grid {
  display: grid;
  grid-template-columns: 1.25fr 1fr;
  gap: 12px;
}

.seg-group {
  display: flex;
  gap: 5px;
}

.seg-btn {
  flex: 1;
  height: 30px;
  border-radius: 7px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.seg-btn:hover {
  background: #f8fafc;
}

.seg-btn.is-active {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.gun-stepper {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.step-btn {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.step-btn:hover {
  background: #f1f5f9;
}

.gun-val {
  min-width: 44px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  color: #0f172a;
}

.gun-slider {
  width: 100%;
  accent-color: #2563eb;
  cursor: pointer;
}

.preview-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}

.preview-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.preview-label {
  font-size: 10.5px;
  color: #64748b;
}

.preview-val {
  font-variant-numeric: tabular-nums;
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
}

.preview-val.is-primary {
  color: #2563eb;
}

.modal-footnote {
  margin: 0;
  font-size: 11px;
  line-height: 1.4;
  color: #64748b;
}

.modal-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 14px;
  border-top: 1px solid #f1f5f9;
  background: #f8fafc;
}

.btn-cancel {
  height: 34px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.btn-cancel:hover {
  background: #f1f5f9;
}

.btn-confirm {
  height: 34px;
  padding: 0 16px;
  border-radius: 8px;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.btn-confirm:hover {
  background: #1d4ed8;
}
</style>
