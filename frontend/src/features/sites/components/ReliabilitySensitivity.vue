<script setup>
import { computed, inject, ref } from 'vue'
import { compareReliability } from '../models/reliabilitySensitivity.js'
import { reliabilityFactor } from '../../inbox/models/stationReliability.js'
import {
  STATIC_RELIABILITY_CSV_TEMPLATE,
  STATIC_RELIABILITY_PRESETS,
} from '../models/staticStationReliability.js'

const reliability = inject('stationReliability')
const result = computed(() => compareReliability(
  reliability.stations.value, reliability.reports.value, reliability.now.value,
))

const stations = computed(() => reliability.stations.value || [])
const stationNameById = computed(() => new Map(
  stations.value.map(station => [String(station.id), station.name || String(station.id)]),
))
const manualEntries = computed(() => Object.entries(reliability.manualById.value || {}).map(([stationId, entry]) => ({
  stationId,
  stationName: stationNameById.value.get(stationId) || stationId,
  score: entry.score,
  factor: reliabilityFactor(entry.score),
  note: entry.note || '',
  source: entry.source === 'csv' ? 'csv' : 'manual',
})))

const manualOpen = ref(false)
const selectedStationId = ref('')
const scoreInput = ref('')
const noteInput = ref('')
const addError = ref('')
const csvMessage = ref('')
const csvError = ref('')

function applyPreset(preset) {
  scoreInput.value = String(preset.score)
}

function addManual() {
  addError.value = ''
  if (!selectedStationId.value) {
    addError.value = '请选择站点'
    return
  }
  const rawScore = String(scoreInput.value ?? '').trim()
  if (rawScore === '') {
    addError.value = '请输入 0–100 分数'
    return
  }
  const score = Number(rawScore)
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    addError.value = '分数需在 0–100 之间'
    return
  }
  const saved = reliability.setManualStation(selectedStationId.value, {
    score,
    note: noteInput.value,
    source: 'manual',
  })
  if (!saved) {
    addError.value = '添加失败，请核对分数'
    return
  }
  selectedStationId.value = ''
  scoreInput.value = ''
  noteInput.value = ''
}

function handleCsvFile(event) {
  const file = event.target?.files?.[0]
  if (!file) return
  csvError.value = ''
  csvMessage.value = ''
  file.text().then(text => {
    const { matched, unmatched } = reliability.importManualCsv(text)
    csvMessage.value = `命中 ${matched.length} 站 / 未匹配 ${unmatched.length} 行`
  }).catch(() => {
    csvError.value = 'CSV 读取失败'
  }).finally(() => {
    if (event.target) event.target.value = ''
  })
}

function downloadTemplate() {
  if (typeof document === 'undefined') return
  const blob = new Blob([`\uFEFF${STATIC_RELIABILITY_CSV_TEMPLATE}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = '老旧站静态标定模板.csv'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="reliability-view">
    <p v-if="!result.total" role="status">正在读取站点与故障历史…</p>
    <template v-else>
      <p v-if="reliability.status.value === 'loading'" role="status">正在读取故障历史…</p>
      <p v-else-if="reliability.status.value === 'error'" role="status">故障历史不可用，仅用静态标定。</p>
      <p><b>设备可靠度 · {{ result.total }} 站</b>　{{ result.sampled }} 站有样本 · 基准为先验 80、平滑项 4、半衰期 30 天</p>
      <p v-if="!result.sampled">当前全站按先验并列，缺少故障样本，暂不能标定参数。</p>
      <table>
        <thead><tr><th>单项调整</th><th>均分变化</th><th>名次变化站数</th><th>最大变动</th><th>站点与名次示例</th></tr></thead>
        <tbody>
          <tr v-for="row in result.rows" :key="row.label">
            <th>{{ row.label }}</th><td>{{ row.meanDelta.toFixed(2) }}</td><td>{{ row.changed }}</td>
            <td>{{ row.maxShift }} 位</td><td>{{ row.example || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </template>

    <section class="static-calib">
      <button
        type="button"
        class="calib-toggle"
        :aria-expanded="manualOpen"
        @click="manualOpen = !manualOpen"
      >
        <span class="caret" :class="{ open: manualOpen }">▸</span>
        老旧站静态标定（已标 {{ manualEntries.length }} 站）
      </button>

      <div v-if="manualOpen" class="calib-body">
        <div class="calib-row">
          <select v-model="selectedStationId" aria-label="选择站点">
            <option value="">选择站点</option>
            <option v-for="station in stations" :key="String(station.id)" :value="String(station.id)">
              {{ station.name || station.id }}
            </option>
          </select>
          <div class="preset-group">
            <button
              v-for="preset in STATIC_RELIABILITY_PRESETS"
              :key="preset.key"
              type="button"
              class="preset-btn"
              :class="{ active: scoreInput !== '' && Number(scoreInput) === preset.score }"
              @click="applyPreset(preset)"
            >{{ preset.label }} {{ preset.score }}</button>
          </div>
        </div>

        <div class="calib-row">
          <input
            v-model="scoreInput"
            type="number"
            min="0"
            max="100"
            step="1"
            placeholder="分数 0–100"
            aria-label="健康度分数"
          >
          <input v-model="noteInput" type="text" maxlength="60" placeholder="备注（可选）" aria-label="备注">
          <button type="button" class="primary-btn" @click="addManual">添加标定</button>
        </div>
        <p v-if="addError" class="calib-error" role="alert">{{ addError }}</p>

        <div class="calib-row calib-csv-row">
          <label class="file-btn">
            导入 CSV
            <input type="file" accept=".csv,text/csv,text/plain" @change="handleCsvFile">
          </label>
          <button type="button" class="ghost-btn" @click="downloadTemplate">下载模板</button>
          <span v-if="csvMessage" class="calib-hint" role="status">{{ csvMessage }}</span>
          <span v-if="csvError" class="calib-error" role="alert">{{ csvError }}</span>
        </div>

        <ul v-if="manualEntries.length" class="manual-list">
          <li v-for="item in manualEntries" :key="item.stationId">
            <span class="m-name" :title="item.note || item.stationId">{{ item.stationName }}</span>
            <span class="m-score">{{ item.score }} 分</span>
            <span class="m-factor">×{{ item.factor.toFixed(3) }}</span>
            <span class="m-source" :class="item.source">{{ item.source === 'csv' ? 'CSV' : '人工' }}</span>
            <button
              type="button"
              class="m-remove"
              :aria-label="`移除 ${item.stationName}`"
              @click="reliability.removeManualStation(item.stationId)"
            >移除</button>
          </li>
        </ul>
        <p v-else class="calib-empty">暂无标定站点</p>

        <div v-if="manualEntries.length" class="calib-foot">
          <button type="button" class="ghost-btn is-danger" @click="reliability.clearManualStations()">清空全部</button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.reliability-view { overflow:auto; min-height:0; padding:4px 10px; font-size:12px; font-variant-numeric:tabular-nums; color:var(--text-primary, #18181b) }
p { margin:0 0 6px }
table { width:100%; border-collapse:collapse; text-align:right }
td,th { padding:5px 8px; border-bottom:1px solid var(--border-hairline, #94a3b833); white-space:nowrap }
th:first-child, :is(td,th):last-child { text-align:left }
thead { background:var(--surface-subtle, #94a3b81a) }

.static-calib { margin-top:8px; border-top:1px solid var(--border-hairline, #94a3b833); padding-top:6px }
.calib-toggle { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; border:1px solid var(--border-hairline, #94a3b833); border-radius:6px; background:var(--surface-card, transparent); color:var(--text-primary, #18181b); font-size:12px; cursor:pointer }
.calib-toggle:hover { border-color:var(--accent-border, #2563eb42); color:var(--accent, #2563eb) }
.caret { display:inline-block; transition:transform .15s ease; color:var(--text-muted, #71717a) }
.caret.open { transform:rotate(90deg) }
.calib-body { margin-top:6px; display:flex; flex-direction:column; gap:6px; padding:8px; border:1px solid var(--border-hairline, #94a3b833); border-radius:8px; background:var(--surface-subtle, #94a3b81a) }
.calib-row { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
.calib-row select, .calib-row input[type="text"], .calib-row input[type="number"] { height:24px; padding:0 6px; border:1px solid var(--border-strong, #94a3b84d); border-radius:6px; background:var(--surface-card, #fff); color:var(--text-primary, #18181b); font-size:12px }
.calib-row select { max-width:220px; flex:1 1 160px }
.calib-row input[type="number"] { width:96px }
.calib-row input[type="text"] { flex:1 1 120px; min-width:100px }
.preset-group { display:inline-flex; gap:4px; flex-wrap:wrap }
.preset-btn, .primary-btn, .ghost-btn, .file-btn, .m-remove { height:24px; padding:0 8px; border:1px solid var(--border-strong, #94a3b84d); border-radius:6px; background:var(--surface-card, #fff); color:var(--text-secondary, #52525b); font-size:12px; cursor:pointer; display:inline-flex; align-items:center }
.preset-btn:hover, .ghost-btn:hover, .file-btn:hover { border-color:var(--accent-border, #2563eb42); color:var(--accent, #2563eb) }
.preset-btn.active { border-color:var(--accent-border, #2563eb42); background:var(--accent-soft, #e8effc); color:var(--accent, #2563eb) }
.primary-btn { border-color:var(--accent, #2563eb); background:var(--accent, #2563eb); color:#fff }
.primary-btn:hover { background:var(--accent-hover, #1d4ed8) }
.ghost-btn.is-danger:hover { border-color:var(--status-danger, #dc2626); color:var(--status-danger, #dc2626) }
.file-btn { position:relative; overflow:hidden }
.file-btn input[type="file"] { position:absolute; inset:0; opacity:0; cursor:pointer; width:100% }
.calib-hint { color:var(--text-secondary, #52525b) }
.calib-error { margin:0; color:var(--status-danger, #dc2626) }
.calib-empty { margin:0; color:var(--text-muted, #71717a) }
.manual-list { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:3px }
.manual-list li { display:flex; align-items:center; gap:8px; padding:3px 6px; border-radius:6px; background:var(--surface-card, #fff); border:1px solid var(--border-hairline, #94a3b833) }
.m-name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text-primary, #18181b) }
.m-score { color:var(--text-secondary, #52525b) }
.m-factor { color:var(--text-muted, #71717a) }
.m-source { padding:0 5px; border-radius:4px; font-size:11px; line-height:18px; border:1px solid var(--border-hairline, #94a3b833); color:var(--text-secondary, #52525b) }
.m-source.csv { border-color:var(--accent-border, #2563eb42); background:var(--accent-soft, #e8effc); color:var(--accent, #2563eb) }
.m-remove { height:20px; padding:0 6px }
.m-remove:hover { border-color:var(--status-danger, #dc2626); color:var(--status-danger, #dc2626) }
.calib-foot { display:flex; justify-content:flex-end }
</style>
