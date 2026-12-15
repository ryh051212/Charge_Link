<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchRegionComparison } from '../api/mapData.js'

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  activeRegionId: {
    type: String,
    default: 'weidu',
  },
  scenarioKey: {
    type: String,
    default: 'weekday_morning',
  },
  scenarioLabel: {
    type: String,
    default: '工作日上午',
  },
})

const emit = defineEmits(['close', 'select-region'])

const loading = ref(false)
const errorMessage = ref('')
const comparisonRows = ref([])
let abortController = null

const orderedRows = computed(() => {
  return [...comparisonRows.value].sort((a, b) => {
    if (a.id === props.activeRegionId) return -1
    if (b.id === props.activeRegionId) return 1
    if (a.is_default !== b.is_default) return a.is_default ? -1 : 1
    return String(a.id).localeCompare(String(b.id))
  })
})

async function loadComparison() {
  abortController?.abort()
  const controller = new AbortController()
  abortController = controller
  loading.value = true
  errorMessage.value = ''

  try {
    const res = await fetchRegionComparison({
      scenario: props.scenarioKey,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    comparisonRows.value = Array.isArray(res.regions) ? res.regions : []
  } catch (err) {
    if (err?.name === 'AbortError') return
    errorMessage.value = err?.message || '跨区指标对比加载失败'
  } finally {
    if (abortController === controller) {
      abortController = null
      loading.value = false
    }
  }
}

watch(
  () => [props.open, props.scenarioKey],
  ([isOpen]) => {
    if (isOpen) {
      void loadComparison()
    } else {
      abortController?.abort()
      abortController = null
    }
  },
  { immediate: true },
)

function handleKeydown(event) {
  if (props.open && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}

onMounted(() => {
  document.addEventListener('keydown', handleKeydown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown, true)
  abortController?.abort()
  abortController = null
})

function formatNum(value, suffix = '', digits = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const text = digits > 0 ? value.toFixed(digits) : Math.round(value).toLocaleString('zh-CN')
  return `${text}${suffix}`
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="props.open"
      class="rcm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="跨研究区可迁移对比"
      @click.self="emit('close')"
    >
      <div class="rcm-card">
        <header class="rcm-header">
          <div class="rcm-title-wrap">
            <span class="rcm-eyebrow">MULTI-REGION MIGRATION BENCHMARK</span>
            <h2 class="rcm-title">跨区模型迁移对比 · {{ props.scenarioLabel }}</h2>
            <p class="rcm-subtitle">
              基于自适应六边形网格（500–2000m）、OSM 有向路网与最大覆盖贪心引擎，实时验证模型在不同城市结构下的适用性。
            </p>
          </div>
          <button
            type="button"
            class="rcm-close-btn"
            aria-label="关闭跨区对比弹窗"
            @click="emit('close')"
          >
            ✕
          </button>
        </header>

        <div class="rcm-body">
          <div v-if="loading && orderedRows.length === 0" class="rcm-state">
            正在并行计算各研究区指标与推荐增益…
          </div>
          <div v-else-if="errorMessage" class="rcm-state is-error">
            <span>{{ errorMessage }}</span>
            <button type="button" class="rcm-retry-btn" @click="loadComparison">重试</button>
          </div>

          <div v-else class="rcm-grid">
            <article
              v-for="row in orderedRows"
              :key="row.id"
              class="rcm-region-col"
              :class="{ 'is-active': row.id === props.activeRegionId }"
            >
              <div class="rcm-col-head">
                <div>
                  <div class="rcm-city-line">
                    <span class="rcm-city-name">{{ row.city }} {{ row.district }}</span>
                    <span class="rcm-badge" :class="row.is_simulated ? 'is-sim' : 'is-base'">
                      {{ row.is_simulated ? '迷你示范区（含模拟站）' : '基准验证区' }}
                    </span>
                  </div>
                  <h3 class="rcm-region-name">{{ row.name }}</h3>
                </div>
                <span v-if="row.id === props.activeRegionId" class="rcm-current-tag">当前视图</span>
              </div>

              <dl class="rcm-metrics">
                <div class="rcm-metric-row">
                  <dt>研究区面积 / {{ row.analysis_grid_side_m || 500 }}m 网格</dt>
                  <dd>{{ formatNum(row.area_km2, ' km²', 1) }} · {{ formatNum(row.grid_count, ' 格') }}</dd>
                </div>
                <div class="rcm-metric-row">
                  <dt>五类功能 POI / 既有站</dt>
                  <dd>{{ formatNum(row.poi_count, ' 条') }} · {{ formatNum(row.station_count, ' 座') }}</dd>
                </div>
                <div class="rcm-metric-row">
                  <dt>估算电动车规模</dt>
                  <dd>{{ formatNum(row.ev_total_vehicles, ' 辆') }}</dd>
                </div>
                <div class="rcm-metric-row">
                  <dt>10 分钟车程面积覆盖</dt>
                  <dd class="is-strong">{{ formatNum(row.voronoi_area_coverage_pct, '%', 1) }}</dd>
                </div>
                <div class="rcm-metric-row">
                  <dt>现状需求覆盖 / 盲区格</dt>
                  <dd v-if="row.capabilities?.has_site_selection !== false && row.demand_coverage_baseline_pct != null">
                    {{ formatNum(row.demand_coverage_baseline_pct, '%', 1) }}
                    <span class="rcm-muted">（盲区 {{ formatNum(row.blind_grid_count, ' 格') }}）</span>
                  </dd>
                  <dd v-else class="rcm-muted">尚未生成选址情景数据</dd>
                </div>
                <div class="rcm-metric-row is-highlight">
                  <dt>贪心新增 2 站后覆盖</dt>
                  <dd v-if="row.capabilities?.has_site_selection !== false && (row.candidate_count ?? 0) > 0 && row.demand_coverage_after_2_pct != null">
                    <strong>{{ formatNum(row.demand_coverage_after_2_pct, '%', 1) }}</strong>
                    <span v-if="typeof row.two_station_gain_pct === 'number'" class="rcm-gain-pill">
                      +{{ row.two_station_gain_pct.toFixed(1) }} 个百分点
                    </span>
                    <span class="rcm-muted">（候选 {{ formatNum(row.candidate_count, ' 处') }}）</span>
                  </dd>
                  <dd v-else class="rcm-muted">暂无可用候选站位</dd>
                </div>
              </dl>

              <div v-if="row.recommended_2_sites?.length" class="rcm-recs">
                <span class="rcm-recs-label">推荐优先落点：</span>
                <span class="rcm-recs-text">{{ row.recommended_2_sites.join(' → ') }}</span>
              </div>

              <div class="rcm-col-foot">
                <button
                  type="button"
                  class="rcm-switch-btn"
                  :disabled="row.id === props.activeRegionId"
                  @click="emit('select-region', row.id); emit('close')"
                >
                  {{ row.id === props.activeRegionId ? '正在查看该区域' : '切入此研究区地图' }}
                </button>
              </div>
            </article>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.rcm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 260;
  background: rgba(15, 23, 42, 0.48);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.rcm-card {
  width: min(860px, 100%);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-card, 12px);
  border: 1px solid var(--border-subtle, #e2e8f0);
  background: var(--surface-card, #ffffff);
  color: var(--text-primary, #0f172a);
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22);
  overflow: hidden;
}

.rcm-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--border-subtle, #e2e8f0);
}

.rcm-eyebrow {
  display: inline-block;
  font-size: 11px;
  letter-spacing: 0.06em;
  font-weight: 600;
  color: var(--accent, #2563eb);
  margin-bottom: 4px;
}

.rcm-title {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  line-height: 1.3;
}

.rcm-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-secondary, #475569);
}

.rcm-close-btn {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-subtle, #e2e8f0);
  background: transparent;
  color: var(--text-secondary, #64748b);
  cursor: pointer;
  flex-shrink: 0;
}

.rcm-close-btn:hover {
  background: var(--surface-subtle, #f1f5f9);
  color: var(--text-primary, #0f172a);
}

.rcm-body {
  padding: 18px 22px 22px;
  overflow-y: auto;
}

.rcm-state {
  padding: 36px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary, #64748b);
}

.rcm-state.is-error {
  color: #dc2626;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
}

.rcm-retry-btn {
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.rcm-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 14px;
}

.rcm-region-col {
  border: 1px solid var(--border-subtle, #e2e8f0);
  border-radius: 10px;
  padding: 14px 16px;
  background: var(--surface-subtle, #f8fafc);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.rcm-region-col.is-active {
  border-color: var(--accent, #2563eb);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--accent, #2563eb) 28%, transparent);
}

.rcm-col-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.rcm-city-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rcm-city-name {
  font-size: 12px;
  color: var(--text-secondary, #64748b);
}

.rcm-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border-subtle, #cbd5e1);
}

.rcm-badge.is-sim {
  color: #b45309;
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.35);
}

.rcm-badge.is-base {
  color: #047857;
  background: rgba(16, 185, 129, 0.1);
  border-color: rgba(16, 185, 129, 0.3);
}

.rcm-region-name {
  margin: 4px 0 0;
  font-size: 16px;
  font-weight: 600;
}

.rcm-current-tag {
  font-size: 11px;
  font-weight: 600;
  color: var(--accent, #2563eb);
  background: color-mix(in srgb, var(--accent, #2563eb) 12%, transparent);
  padding: 3px 8px;
  border-radius: 999px;
  white-space: nowrap;
}

.rcm-metrics {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rcm-metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--border-subtle, #e2e8f0);
  font-size: 12.5px;
}

.rcm-metric-row dt {
  color: var(--text-secondary, #475569);
}

.rcm-metric-row dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  font-weight: 500;
  text-align: right;
}

.rcm-metric-row dd.is-strong {
  font-weight: 600;
  color: var(--text-primary, #0f172a);
}

.rcm-metric-row.is-highlight {
  border-bottom: none;
  padding-top: 6px;
}

.rcm-muted {
  font-size: 12px;
  color: var(--text-muted, #64748b);
  font-weight: 400;
}

.rcm-gain-pill {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #047857;
  background: rgba(16, 185, 129, 0.14);
}

.rcm-recs {
  font-size: 12px;
  line-height: 1.45;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface-card, #ffffff);
  border: 1px solid var(--border-subtle, #e2e8f0);
}

.rcm-recs-label {
  color: var(--text-secondary, #64748b);
}

.rcm-recs-text {
  color: var(--text-primary, #0f172a);
  font-weight: 500;
}

.rcm-col-foot {
  margin-top: auto;
}

.rcm-switch-btn {
  width: 100%;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--accent, #2563eb);
  background: var(--accent, #2563eb);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.rcm-switch-btn:hover:not(:disabled) {
  filter: brightness(1.06);
}

.rcm-switch-btn:disabled {
  background: transparent;
  color: var(--text-secondary, #64748b);
  border-color: var(--border-subtle, #cbd5e1);
  cursor: default;
}

:global(:root[data-theme="dark"]) .rcm-badge.is-sim {
  color: #fbbf24;
}

:global(:root[data-theme="dark"]) .rcm-badge.is-base,
:global(:root[data-theme="dark"]) .rcm-gain-pill {
  color: #34d399;
}
</style>
