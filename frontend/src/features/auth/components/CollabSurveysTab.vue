<script setup>
import { computed, ref, watch } from 'vue'
import {
  deleteCollabSurvey,
  fetchCollabSurveys,
  importBridgeSurveys,
  reviewCollabSurvey,
  SURVEY_STATUS_META,
} from '../api/errorReportsApi.js'

const props = defineProps({
  active: {
    type: Boolean,
    default: false,
  },
  searchQuery: {
    type: String,
    default: '',
  },
  liveReportEvent: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['pending-count-change', 'focus-location', 'open-lightbox', 'collab-event'])

const items = ref([])
const total = ref(0)
const pendingCount = ref(0)
const statusFilter = ref('')
const loading = ref(false)
const busy = ref(false)
const importing = ref(false)
const errorMsg = ref('')
const noticeMsg = ref('')
const selectedId = ref(null)
const reviewNote = ref('')

const selectedSurvey = computed(() => (
  items.value.find(it => it.id === selectedId.value) || items.value[0] || null
))

function syncSelected(sv) {
  selectedId.value = sv?.id ?? null
  reviewNote.value = sv?.review_note || ''
}

function getStatusMeta(status) {
  const key = String(status || 'SUBMITTED').toUpperCase()
  return SURVEY_STATUS_META[key] || SURVEY_STATUS_META.SUBMITTED
}

function formatTime(iso) {
  if (!iso) return '—'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 16)
  const pad = n => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}

function diffDelta(actual, base) {
  const d = Number(actual || 0) - Number(base || 0)
  if (d === 0) return '与 S08 一致'
  return d > 0 ? `实勘多 +${d} 枪` : `实勘少 ${d} 枪`
}

async function loadSurveys({ silent = false } = {}) {
  if (!silent) loading.value = true
  errorMsg.value = ''
  try {
    const data = await fetchCollabSurveys({
      status: statusFilter.value,
      keyword: props.searchQuery.trim(),
      limit: 50,
      offset: 0,
    })
    items.value = Array.isArray(data?.items) ? data.items : []
    total.value = Number(data?.total) || 0
    pendingCount.value = Number(data?.pending_count) || 0
    emit('pending-count-change', pendingCount.value)
    const matched = items.value.find(it => it.id === selectedId.value) || items.value[0] || null
    syncSelected(matched)
  } catch (err) {
    errorMsg.value = err?.message || '加载外业勘察记录失败'
  } finally {
    loading.value = false
  }
}

async function handleReview(nextStatus) {
  const target = selectedSurvey.value
  if (!target || busy.value) return
  busy.value = true
  errorMsg.value = ''
  noticeMsg.value = ''
  const defaultNote = nextStatus === 'APPROVED'
    ? 'PC 端核验实景水印与枪数无误，已审核入库'
    : '请补拍清晰入口全景并重新核对交直流枪数'
  try {
    const updated = await reviewCollabSurvey(target.survey_id || target.id, {
      status: nextStatus,
      review_note: reviewNote.value.trim() || defaultNote,
    })
    items.value = items.value.map(it => (it.id === updated.id ? updated : it))
    syncSelected(updated)
    emit('collab-event', { name: 'survey.updated', payload: { survey: updated } })
    noticeMsg.value = `勘察单 ${updated.survey_id} 已更新为「${getStatusMeta(updated.status).label}」`
    await loadSurveys({ silent: true })
  } catch (err) {
    errorMsg.value = err?.message || '审核提交失败'
  } finally {
    busy.value = false
  }
}

async function handleDelete(sv) {
  if (!sv || busy.value) return
  busy.value = true
  errorMsg.value = ''
  try {
    await deleteCollabSurvey(sv.survey_id || sv.id)
    emit('collab-event', { name: 'survey.deleted', payload: { survey_ref: sv.survey_id || sv.id } })
    noticeMsg.value = `已删除外业勘察单 ${sv.survey_id}`
    await loadSurveys({ silent: true })
  } catch (err) {
    errorMsg.value = err?.message || '删除勘察单失败'
  } finally {
    busy.value = false
  }
}

async function handleImportBridge() {
  if (importing.value) return
  importing.value = true
  errorMsg.value = ''
  noticeMsg.value = ''
  try {
    const res = await importBridgeSurveys()
    if (res.imported_count > 0) emit('collab-event', { name: 'collab.refresh', payload: {} })
    noticeMsg.value = res.imported_count > 0
      ? `已同步导入 ${res.imported_count} 条旧桥接外业勘察记录`
      : '没有需要同步的新增旧桥接勘察记录'
    await loadSurveys({ silent: true })
  } catch (err) {
    errorMsg.value = err?.message || '导入桥接勘察记录失败'
  } finally {
    importing.value = false
  }
}

function handleLocate(sv) {
  if (!sv) return
  const coords = Number.isFinite(sv.lng) && Number.isFinite(sv.lat) ? [sv.lng, sv.lat] : null
  if (!coords && !sv.station_id && !sv.station_name) return
  emit('focus-location', {
    coordinates: coords,
    zoom: 16.5,
    stationId: sv.station_id || '',
    stationName: sv.station_name || '',
  })
}

watch(() => props.active, (val) => {
  if (val) void loadSurveys()
}, { immediate: true })

watch(statusFilter, () => {
  if (props.active) void loadSurveys()
})

watch(() => props.searchQuery, () => {
  if (props.active) void loadSurveys({ silent: true })
})

watch(() => props.liveReportEvent, (evt) => {
  if (!evt) return
  const { name, payload } = evt
  if (name === 'survey.created' || name === 'survey.updated' || name === 'survey.deleted') {
    if (typeof payload?.pending_count === 'number') {
      pendingCount.value = payload.pending_count
      emit('pending-count-change', pendingCount.value)
    }
    if (name === 'survey.created' && payload?.survey) {
      noticeMsg.value = `新外业采点到达：${payload.survey.survey_id} · ${payload.survey.station_name}`
    }
    if (props.active) void loadSurveys({ silent: true })
  }
})
</script>

<template>
  <div class="cs-root">
    <div class="cs-toolbar">
      <div class="cs-summary tnum">
        共 {{ total }} 条外业采点 · 待审核 {{ pendingCount }} 条（来自勘察端水印拍照与 S08 枪数核验）
      </div>
      <div class="cs-actions">
        <select v-model="statusFilter" class="cs-select" aria-label="按审核状态筛选">
          <option value="">全部审核状态</option>
          <option value="SUBMITTED">待审核</option>
          <option value="APPROVED">已审核入库</option>
          <option value="REJECTED">已退回重采</option>
        </select>
        <button type="button" class="cs-btn" :disabled="importing" @click="handleImportBridge">
          {{ importing ? '同步中…' : '同步旧桥接采点' }}
        </button>
      </div>
    </div>

    <div v-if="errorMsg" class="cs-banner is-error" role="alert">{{ errorMsg }}</div>
    <div v-else-if="noticeMsg" class="cs-banner is-ok" role="status">{{ noticeMsg }}</div>

    <div class="cs-grid">
      <!-- 左侧：勘察记录列表 -->
      <section class="cs-list-card" aria-label="外业勘察列表">
        <div v-if="loading" class="cs-empty">正在读取外业勘察采点…</div>
        <div v-else-if="items.length === 0" class="cs-empty">
          暂无外业勘察记录。使用手机端切换「勘察身份」实景采点后将实时回传至此，或点击右上角「同步旧桥接采点」。
        </div>
        <div v-else class="cs-list">
          <button
            v-for="sv in items"
            :key="sv.id"
            type="button"
            class="cs-row"
            :class="{ 'is-selected': selectedSurvey?.id === sv.id }"
            @click="syncSelected(sv)"
          >
            <div class="cs-row-top">
              <strong>{{ sv.station_name }}</strong>
              <span class="cs-pill" :class="`is-${getStatusMeta(sv.status).tone}`">
                {{ getStatusMeta(sv.status).label }}
              </span>
            </div>
            <div class="cs-diff-inline tnum">
              <span>实勘 {{ sv.dc_count }} 直流 / {{ sv.ac_count }} 交流</span>
              <span :class="{ 'is-diff': sv.dc_count !== sv.s08_dc || sv.ac_count !== sv.s08_ac }">
                S08 原账 {{ sv.s08_dc }}/{{ sv.s08_ac }}
              </span>
              <span v-if="sv.photo_urls?.length">水印图 {{ sv.photo_urls.length }} 张</span>
            </div>
            <div class="cs-row-meta tnum">
              <span>{{ sv.survey_id }} · {{ sv.surveyor_id }}</span>
              <span>{{ formatTime(sv.created_at) }}</span>
            </div>
          </button>
        </div>
      </section>

      <!-- 右侧：详情与审核入库 -->
      <aside class="cs-detail-card" aria-label="外业勘察审核详情">
        <template v-if="selectedSurvey">
          <div class="cs-detail-head">
            <div>
              <h4>{{ selectedSurvey.survey_id }} · {{ selectedSurvey.station_name }}</h4>
              <span class="cs-sub tnum">
                勘察员 {{ selectedSurvey.surveyor_id }} · {{ formatTime(selectedSurvey.created_at) }}
              </span>
            </div>
            <span class="cs-pill" :class="`is-${getStatusMeta(selectedSurvey.status).tone}`">
              {{ getStatusMeta(selectedSurvey.status).label }}
            </span>
          </div>

          <!-- S08 台账 vs 实勘枪数 Diff 对比卡 -->
          <div class="cs-diff-cards tnum">
            <div class="cs-diff-box" :class="{ 'is-changed': selectedSurvey.dc_count !== selectedSurvey.s08_dc }">
              <span>直流快充枪（S08 → 实勘）</span>
              <strong>{{ selectedSurvey.s08_dc }} → {{ selectedSurvey.dc_count }} 枪</strong>
              <em>{{ diffDelta(selectedSurvey.dc_count, selectedSurvey.s08_dc) }}</em>
            </div>
            <div class="cs-diff-box" :class="{ 'is-changed': selectedSurvey.ac_count !== selectedSurvey.s08_ac }">
              <span>交流慢充枪（S08 → 实勘）</span>
              <strong>{{ selectedSurvey.s08_ac }} → {{ selectedSurvey.ac_count }} 枪</strong>
              <em>{{ diffDelta(selectedSurvey.ac_count, selectedSurvey.s08_ac) }}</em>
            </div>
          </div>

          <div v-if="selectedSurvey.tags?.length" class="cs-tag-row">
            <span v-for="t in selectedSurvey.tags" :key="t" class="cs-tag">{{ t }}</span>
          </div>

          <div class="cs-note-card">
            <span>现场勘察说明</span>
            <p>{{ selectedSurvey.note || '无附加文字说明' }}</p>
          </div>

          <div v-if="selectedSurvey.photo_urls?.length" class="cs-photo-block">
            <span>外业水印实景照（点击查看大图）</span>
            <div class="cs-photo-strip">
              <button
                v-for="(url, idx) in selectedSurvey.photo_urls"
                :key="url"
                type="button"
                class="cs-photo-btn"
                @click="emit('open-lightbox', url)"
              >
                <img :src="url" :alt="`外业水印照 ${idx + 1}`" />
              </button>
            </div>
          </div>

          <label class="cs-review-box">
            <span>PC 端审核备注</span>
            <textarea
              v-model="reviewNote"
              rows="2"
              placeholder="填写审核入库意见或退回补拍说明…"
            ></textarea>
          </label>

          <div class="cs-detail-foot">
            <div class="cs-foot-group">
              <button
                v-if="Number.isFinite(selectedSurvey.lng) && Number.isFinite(selectedSurvey.lat)"
                type="button"
                class="cs-btn"
                @click="handleLocate(selectedSurvey)"
              >
                定位采点
              </button>
              <button
                type="button"
                class="cs-btn is-danger"
                :disabled="busy"
                @click="handleDelete(selectedSurvey)"
              >
                删除
              </button>
            </div>
            <div class="cs-foot-group">
              <button
                type="button"
                class="cs-btn is-danger"
                :disabled="busy || selectedSurvey.status === 'REJECTED'"
                @click="handleReview('REJECTED')"
              >
                退回重采
              </button>
              <button
                type="button"
                class="cs-btn is-primary"
                :disabled="busy || selectedSurvey.status === 'APPROVED'"
                @click="handleReview('APPROVED')"
              >
                审核通过入库
              </button>
            </div>
          </div>
        </template>
        <div v-else class="cs-empty">选择左侧勘察记录查看水印实拍图、枪数 Diff 对比并审核入库。</div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.cs-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cs-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.cs-summary {
  font-size: 11.5px;
  color: #64748b;
}

.cs-actions {
  display: flex;
  gap: 8px;
  align-items: center;
}

.cs-select {
  height: 31px;
  border-radius: 8px;
  border: 1px solid #dce6f5;
  background: #ffffff;
  color: #0f172a;
  font-size: 11.5px;
  font-weight: 600;
  padding: 0 9px;
}

.cs-btn {
  height: 31px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid #dbe5f4;
  background: #ffffff;
  color: #334155;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.cs-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.cs-btn.is-danger {
  color: #dc2626;
  border-color: #fecaca;
}

.cs-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.cs-banner {
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 11.5px;
  font-weight: 500;
}

.cs-banner.is-ok {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}

.cs-banner.is-error {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid #fecaca;
}

.cs-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 12px;
}

@media (max-width: 900px) {
  .cs-grid {
    grid-template-columns: 1fr;
  }
}

.cs-list-card,
.cs-detail-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cs-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 410px;
  overflow-y: auto;
}

.cs-row {
  width: 100%;
  text-align: left;
  border: 1px solid #e2e8f0;
  border-radius: 11px;
  background: #f8fafc;
  padding: 10px 11px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.cs-row.is-selected {
  border-color: #3b82f6;
  background: #eff6ff;
}

.cs-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cs-row-top strong {
  font-size: 12.5px;
  color: #0f172a;
}

.cs-diff-inline {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
  color: #475569;
}

.cs-diff-inline .is-diff {
  color: #b45309;
  font-weight: 600;
}

.cs-row-meta {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: #64748b;
}

.cs-pill {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.cs-pill.is-acked {
  background: #fffbeb;
  color: #b45309;
}

.cs-pill.is-resolved {
  background: #ecfdf5;
  color: #059669;
}

.cs-pill.is-pending {
  background: #fef2f2;
  color: #dc2626;
}

.cs-detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.cs-detail-head h4 {
  margin: 0;
  font-size: 14px;
  color: #0f172a;
}

.cs-sub {
  font-size: 11px;
  color: #64748b;
}

.cs-diff-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.cs-diff-box {
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cs-diff-box.is-changed {
  background: #fffbeb;
  border-color: #fde68a;
}

.cs-diff-box span {
  font-size: 10.5px;
  color: #64748b;
}

.cs-diff-box strong {
  font-size: 13.5px;
  color: #0f172a;
}

.cs-diff-box em {
  font-style: normal;
  font-size: 10.5px;
  font-weight: 600;
  color: #059669;
}

.cs-diff-box.is-changed em {
  color: #b45309;
}

.cs-tag-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cs-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  background: #eff6ff;
  color: #1d4ed8;
}

.cs-note-card {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 9px 11px;
}

.cs-note-card span {
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
}

.cs-note-card p {
  margin: 4px 0 0;
  font-size: 12px;
  color: #0f172a;
}

.cs-photo-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cs-photo-block span {
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
}

.cs-photo-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.cs-photo-btn {
  width: 78px;
  height: 78px;
  padding: 0;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #cbd5e1;
  background: #f1f5f9;
  cursor: zoom-in;
}

.cs-photo-btn img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.cs-review-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cs-review-box span {
  font-size: 11px;
  font-weight: 600;
  color: #475569;
}

.cs-review-box textarea {
  width: 100%;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  padding: 7px 9px;
  font-size: 12px;
  font-family: inherit;
}

.cs-detail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}

.cs-foot-group {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

.cs-empty {
  padding: 36px 14px;
  text-align: center;
  font-size: 12px;
  color: #64748b;
}
</style>
