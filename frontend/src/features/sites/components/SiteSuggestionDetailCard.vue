<script setup>
import { computed, ref, watch } from 'vue'

// 市民建站建议详情卡（N4 民意画像 + N5 规划进度回音壁）：
// - 民意圆/点由 PC 规划图层选中后传入 suggestion 与 summary；
// - 只展示画像占比与坐标口径，不做选址模型评分；
// - 进度与公开回复仅通过 save-progress 交由父组件调用 PC 管理员接口落库。

const props = defineProps({
  suggestion: {
    type: Object,
    default: null,
  },
  summary: {
    type: Object,
    default: () => ({}),
  },
  saving: {
    type: Boolean,
    default: false,
  },
  error: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['close', 'save-progress'])

const PROGRESS_OPTIONS = [
  { value: 'collected', label: '已收集' },
  { value: 'survey_dispatched', label: '已派勘察' },
  { value: 'shortlisted', label: '入围候选' },
  { value: 'planned', label: '已纳入规划' },
]

const SCENE_LABELS = {
  old_community: '老旧小区',
  mall: '商圈商场',
  office: '写字楼办公',
  ride_hailing: '网约车司机',
  township: '乡镇',
}

const TIME_PREF_LABELS = {
  night_slow: '夜间慢充',
  day_fast: '白天快充',
  both: '全天皆可',
}

const PLACEHOLDER_LABEL = '未标注'

const progressStage = ref('collected')
const publicReply = ref('')

const suggestionId = computed(() => props.suggestion?.id ?? null)

const placeName = computed(() => {
  const name = String(props.suggestion?.name || '').trim()
  return name || '未命名建议地点'
})

const consensusCount = computed(() => {
  const raw = props.suggestion?.consensus_count ?? props.suggestion?.others ?? 0
  const value = Number(raw)
  return Number.isFinite(value) ? value : 0
})

const sceneLabel = computed(() => SCENE_LABELS[props.suggestion?.scene_tag] || '')
const timePrefLabel = computed(() => TIME_PREF_LABELS[props.suggestion?.time_pref] || '')

const gcjText = computed(() => formatCoordText(props.suggestion?.lng, props.suggestion?.lat))

const wgs84Text = computed(() => {
  const lng = props.suggestion?.wgs84_lng
  const lat = props.suggestion?.wgs84_lat
  if (lng == null || lat == null) return '待后端转换'
  return formatCoordText(lng, lat)
})

const sceneStats = computed(() => normalizeBreakdown(props.summary?.scene_breakdown, SCENE_LABELS))
const timePrefStats = computed(() => normalizeBreakdown(props.summary?.time_pref_breakdown, TIME_PREF_LABELS))

// 画像统计兼容 { key: count }、{ key: { count, ratio } } 与数组三种形态，统一换算为百分比。
function normalizeBreakdown(source, labels) {
  if (!source) return []
  const rawEntries = Array.isArray(source)
    ? source.map((item) => [item?.key ?? item?.tag ?? item?.name ?? '', item])
    : Object.entries(source)

  const entries = rawEntries.map(([key, raw]) => {
    let count = 0
    let ratio = null
    if (typeof raw === 'number') {
      count = raw
    } else if (raw && typeof raw === 'object') {
      count = Number(raw.count ?? raw.total ?? 0)
      if (Number.isFinite(Number(raw.ratio))) ratio = Number(raw.ratio)
      else if (Number.isFinite(Number(raw.pct))) ratio = Number(raw.pct) / 100
      else if (Number.isFinite(Number(raw.percent))) ratio = Number(raw.percent) / 100
    }
    return {
      key: String(key || ''),
      label: labels[key] || String(key || '未标注'),
      count: Number.isFinite(count) ? count : 0,
      ratio,
    }
  }).filter(item => item.key)

  const total = entries.reduce((sum, item) => sum + item.count, 0)
  return entries
    .map((item) => {
      let pct = 0
      if (item.ratio != null) {
        pct = item.ratio <= 1 ? item.ratio * 100 : item.ratio
      } else if (total > 0) {
        pct = (item.count / total) * 100
      }
      return { ...item, pct: Math.max(0, Math.min(100, pct)) }
    })
    .sort((a, b) => b.pct - a.pct || b.count - a.count)
}

function formatCoordText(lng, lat) {
  const x = Number(lng)
  const y = Number(lat)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return '—'
  return `${x.toFixed(6)}, ${y.toFixed(6)}`
}

function formatPct(value) {
  const text = Number(value).toFixed(1)
  return `${text.endsWith('.0') ? text.slice(0, -2) : text}%`
}

function normalizeStage(value) {
  return PROGRESS_OPTIONS.some(option => option.value === value) ? value : 'collected'
}

watch(
  () => props.suggestion,
  (next) => {
    progressStage.value = normalizeStage(next?.progress_stage)
    publicReply.value = typeof next?.public_reply === 'string' ? next.public_reply : ''
  },
  { immediate: true },
)

function handleSave() {
  if (props.saving) return
  const id = suggestionId.value
  if (id == null || id === '') return
  emit('save-progress', {
    id,
    progress_stage: normalizeStage(progressStage.value),
    public_reply: publicReply.value.trim(),
  })
}
</script>

<template>
  <aside class="ssd-card" role="dialog" aria-label="市民建站建议详情与规划进度">
    <header class="ssd-head">
      <div class="ssd-head-main">
        <span class="ssd-kicker">市民建站建议 · 民意参考层</span>
        <h3 class="ssd-title">{{ placeName }}</h3>
        <div class="ssd-tags">
          <span class="ssd-tag is-consensus">共识人数 {{ consensusCount }}</span>
          <span v-if="sceneLabel" class="ssd-tag">场景 · {{ sceneLabel }}</span>
          <span v-if="timePrefLabel" class="ssd-tag">时段 · {{ timePrefLabel }}</span>
        </div>
      </div>
      <button type="button" class="ssd-close" aria-label="关闭民意详情" @click="emit('close')">
        ×
      </button>
    </header>

    <div class="ssd-body">
      <section class="ssd-section">
        <h4 class="ssd-section-title">场景画像占比</h4>
        <div v-if="sceneStats.length" class="ssd-bars">
          <div v-for="item in sceneStats" :key="item.key" class="ssd-bar-row">
            <div class="ssd-bar-head">
              <span class="ssd-bar-label">{{ item.label }}</span>
              <span class="ssd-bar-value">{{ formatPct(item.pct) }} · {{ item.count }}</span>
            </div>
            <div class="ssd-bar-track">
              <span class="ssd-bar-fill" :style="{ width: `${item.pct}%` }"></span>
            </div>
          </div>
        </div>
        <p v-else class="ssd-empty">暂无场景画像数据</p>
      </section>

      <section class="ssd-section">
        <h4 class="ssd-section-title">时段偏好占比</h4>
        <div v-if="timePrefStats.length" class="ssd-bars">
          <div v-for="item in timePrefStats" :key="item.key" class="ssd-bar-row">
            <div class="ssd-bar-head">
              <span class="ssd-bar-label">{{ item.label }}</span>
              <span class="ssd-bar-value">{{ formatPct(item.pct) }} · {{ item.count }}</span>
            </div>
            <div class="ssd-bar-track">
              <span class="ssd-bar-fill is-time" :style="{ width: `${item.pct}%` }"></span>
            </div>
          </div>
        </div>
        <p v-else class="ssd-empty">暂无时段画像数据</p>
      </section>

      <section class="ssd-section ssd-coord">
        <h4 class="ssd-section-title">坐标口径</h4>
        <div class="ssd-coord-grid">
          <div class="ssd-coord-cell">
            <span>原始建议（GCJ-02）</span>
            <strong>{{ gcjText }}</strong>
          </div>
          <div class="ssd-coord-cell">
            <span>规划图层（WGS84）</span>
            <strong>{{ wgs84Text }}</strong>
          </div>
        </div>
        <p class="ssd-note">
          市民端原始表保留高德 GCJ-02；规划图层必须使用后端转换输出的 WGS84（EPSG:4326），且仅作民意参考层，不替代需求模型评分。
        </p>
      </section>

      <section class="ssd-section ssd-progress">
        <h4 class="ssd-section-title">规划进度与公开回复</h4>
        <label class="ssd-field">
          <span class="ssd-field-label">当前规划阶段</span>
          <select v-model="progressStage" class="ssd-select" :disabled="saving">
            <option v-for="option in PROGRESS_OPTIONS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
        <label class="ssd-field">
          <span class="ssd-field-label">公开回复（回音壁展示给市民）</span>
          <textarea
            v-model="publicReply"
            class="ssd-textarea"
            rows="3"
            maxlength="200"
            placeholder="例如：已列入现场勘察计划，预计两周内反馈勘察结果"
            :disabled="saving"
          ></textarea>
          <span class="ssd-counter">{{ publicReply.length }} / 200</span>
        </label>
        <p v-if="error" class="ssd-error" role="alert">{{ error }}</p>
        <button
          type="button"
          class="ssd-save"
          :disabled="saving || suggestionId == null || suggestionId === ''"
          @click="handleSave"
        >
          {{ saving ? '保存中…' : '保存进度与回复' }}
        </button>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.ssd-card {
  width: 100%;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-card, 12px);
  border: 1px solid var(--panel-plain-border, rgba(24, 24, 27, 0.1));
  background: var(--panel-plain-bg, rgba(250, 251, 253, 0.96));
  color: var(--text-primary, #18181b);
  box-shadow: var(--panel-plain-shadow, 0 12px 30px rgba(24, 24, 27, 0.12));
  overflow: hidden;
}

.ssd-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.09));
}

.ssd-head-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ssd-kicker {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--station-color, #e11d48);
}

.ssd-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--text-primary, #18181b);
  word-break: break-word;
}

.ssd-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding-top: 2px;
}

.ssd-tag {
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.09));
  background: var(--surface-card, #f4f5f7);
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #52525b);
  font-variant-numeric: tabular-nums;
}

.ssd-tag.is-consensus {
  border-color: var(--accent-border, rgba(37, 99, 235, 0.26));
  background: var(--accent-soft, #e8effc);
  color: var(--accent, #2563eb);
}

.ssd-close {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.09));
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary, #52525b);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.ssd-close:hover {
  background: var(--surface-subtle, #e9ebee);
  color: var(--text-primary, #18181b);
}

.ssd-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 14px 14px;
  max-height: min(70vh, 560px);
  overflow-y: auto;
}

.ssd-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ssd-section-title {
  margin: 0;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-secondary, #52525b);
}

.ssd-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ssd-bar-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ssd-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-secondary, #52525b);
}

.ssd-bar-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ssd-bar-value {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: var(--text-muted, #71717a);
}

.ssd-bar-track {
  height: 6px;
  border-radius: 999px;
  background: var(--surface-subtle, #e9ebee);
  overflow: hidden;
}

.ssd-bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--station-color, #e11d48);
}

.ssd-bar-fill.is-time {
  background: var(--accent, #2563eb);
}

.ssd-empty {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px dashed var(--border-hairline, rgba(24, 24, 27, 0.09));
  font-size: 11.5px;
  color: var(--text-muted, #71717a);
}

.ssd-coord-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.ssd-coord-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.09));
  background: var(--surface-card, #f4f5f7);
  min-width: 0;
}

.ssd-coord-cell span {
  font-size: 10px;
  color: var(--text-muted, #71717a);
}

.ssd-coord-cell strong {
  font-family: var(--font-mono, ui-monospace, Consolas, monospace);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary, #18181b);
  word-break: break-all;
  font-variant-numeric: tabular-nums;
}

.ssd-note {
  margin: 0;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--text-muted, #71717a);
}

.ssd-progress {
  padding-top: 10px;
  border-top: 1px solid var(--border-hairline, rgba(24, 24, 27, 0.09));
}

.ssd-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  position: relative;
}

.ssd-field-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary, #52525b);
}

.ssd-select,
.ssd-textarea {
  width: 100%;
  box-sizing: border-box;
  border-radius: 8px;
  border: 1px solid var(--border-strong, rgba(24, 24, 27, 0.16));
  background: var(--surface-card, #f4f5f7);
  color: var(--text-primary, #18181b);
  font: inherit;
  font-size: 12px;
  padding: 7px 9px;
  outline: none;
}

.ssd-select:focus,
.ssd-textarea:focus {
  border-color: var(--accent, #2563eb);
  box-shadow: 0 0 0 2px var(--accent-mid, rgba(37, 99, 235, 0.16));
}

.ssd-select:disabled,
.ssd-textarea:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.ssd-textarea {
  resize: vertical;
  min-height: 62px;
  line-height: 1.45;
}

.ssd-textarea::placeholder {
  color: var(--text-muted, #71717a);
}

.ssd-counter {
  align-self: flex-end;
  font-size: 10px;
  color: var(--text-muted, #71717a);
  font-variant-numeric: tabular-nums;
}

.ssd-error {
  margin: 0;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(220, 38, 38, 0.32);
  background: rgba(220, 38, 38, 0.1);
  font-size: 11.5px;
  color: var(--status-danger, #dc2626);
}

.ssd-save {
  height: 32px;
  border: none;
  border-radius: 9px;
  background: var(--accent, #2563eb);
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 0.14s ease, opacity 0.14s ease;
}

.ssd-save:hover:not(:disabled) {
  background: var(--accent-hover, #1d4ed8);
}

.ssd-save:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
