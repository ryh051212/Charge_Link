<script setup>
// 底部全宽 7 列移动端回传处置表：替代原右侧 288px 窄栏，
// 契约内只消费 props 与 emit，站桩影响/紧急度/阶段进度均由真实回传字段派生，缺失值显示「—」。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import DsIcon from './DsIcon.vue'
import { getSenderInitial, INBOX_ROLES } from '../models/stationInboxModel.js'
import {
  classifyThreeStageStatus,
  computeOverdueState,
} from '../models/inboxWorkflowModel.js'

const props = defineProps({
  records: { type: Array, default: () => [] },
  roleFilter: { type: String, default: 'all' },
  roleCounts: { type: Object, default: () => ({}) },
  stationMap: { type: Object, default: () => ({}) },
  staffMap: { type: Object, default: () => ({}) },
  progressMode: { type: String, default: 'stage' },
  selectedRecordId: { type: String, default: '' },
  arrivingIds: { type: Array, default: () => [] },
})

const emit = defineEmits([
  'update:roleFilter',
  'open-record',
  'dispatch-record',
  'export-feed',
])

const ROLE_TABS = [
  { key: 'all', label: '全部' },
  { key: 'owner', label: '车主' },
  { key: 'survey', label: '勘探' },
  { key: 'ops', label: '运维' },
]

const PROGRESS_MODES = [
  { key: 'stage', label: '处置进度' },
  { key: 'impact', label: '站桩影响' },
  { key: 'urgency', label: '紧急度' },
]

const QUICK_FILTERS = [
  { key: 'all', label: '全部状态' },
  { key: 'to_dispatch', label: '待派单' },
  { key: 'in_progress', label: '处理中' },
  { key: 'review_or_closed', label: '待核验 / 已闭环' },
  { key: 'overdue', label: '仅超时未处理' },
  { key: 'high', label: '仅高危' },
  { key: 'sameStation', label: '仅本站' },
]

const STAGE_STEPS = {
  OPEN: { step: 1, label: '待确认' },
  ACKED: { step: 2, label: '已确认' },
  DISPATCHED: { step: 3, label: '已委派' },
  RESOLVED: { step: 4, label: '待验收/闭环' },
}

function normalizeRole(value) {
  return ROLE_TABS.some(tab => tab.key === value) ? value : 'all'
}

function normalizeMode(value) {
  return PROGRESS_MODES.some(item => item.key === value) ? value : 'stage'
}

const activeRole = ref(normalizeRole(props.roleFilter))
// 指标切换已收口至「面板调优」抽屉，表头只留纯文字；这里只跟随外部模式派生指标口径。
const activeProgress = computed(() => normalizeMode(props.progressMode))
const query = ref('')
const quickFilter = ref('all')

watch(() => props.roleFilter, value => { activeRole.value = normalizeRole(value) })

// 相对等待时长每 30s 刷新一次（相对时长不写死，高危超时自动提权为橙/红）。
const nowTick = ref(Date.now())
let tickTimer = null
onMounted(() => {
  tickTimer = setInterval(() => { nowTick.value = Date.now() }, 30_000)
})
onUnmounted(() => {
  if (tickTimer) clearInterval(tickTimer)
  tickTimer = null
})

function finite(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function setRole(role) {
  activeRole.value = role
  emit('update:roleFilter', role)
}

const activeProgressLabel = computed(() => (
  PROGRESS_MODES.find(item => item.key === activeProgress.value)?.label || '处置进度'
))

function countOf(role) {
  const n = finite(props.roleCounts?.[role])
  return n === null ? '—' : String(n)
}

function severityOf(rec) {
  const value = String(rec?.prio ?? rec?.raw?.backend?.severity ?? '').toLowerCase()
  if (value === 'high' || value === 'urgent') return 'high'
  if (value === 'mid' || value === 'medium' || value === 'low') return 'mid'
  return null
}

function timestampOf(rec) {
  const backend = rec?.raw?.backend
  const iso = backend?.created_at || rec?.createdAt || rec?.created_at || null
  if (iso) {
    const parsed = Date.parse(iso)
    if (Number.isFinite(parsed)) return parsed
  }
  if (backend?.updated_at) {
    const parsed = Date.parse(backend.updated_at)
    if (Number.isFinite(parsed)) return parsed
  }
  const clock = typeof rec?.recvAt === 'string' ? rec.recvAt.trim() : ''
  const matched = /^(\d{1,2}):(\d{2})$/.exec(clock)
  if (matched) {
    const h = Number(matched[1])
    const m = Number(matched[2])
    if (h < 0 || h > 23 || m < 0 || m > 59) return null
    const dt = new Date(nowTick.value)
    dt.setHours(h, m, 0, 0)
    if (dt.getTime() > nowTick.value + 60 * 60 * 1000) dt.setDate(dt.getDate() - 1)
    return dt.getTime()
  }
  return null
}

function relativeText(ms) {
  if (ms === null) return '—'
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
  return `${Math.floor(hours / 24)} 天前`
}

function absoluteText(ms) {
  if (ms === null) return '—'
  const date = new Date(ms)
  const now = new Date(nowTick.value)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay) return `${hh}:${mm}`
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${hh}:${mm}`
}

function waitMeta(rec) {
  const ts = timestampOf(rec)
  const overdue = computeOverdueState(rec, { nowMs: nowTick.value })
  if (ts === null) return { text: '—', abs: '—', tone: 'muted', minutes: null, overdueMin: null, isOverdue: false, overdueLabel: '' }
  const ms = Math.max(0, nowTick.value - ts)
  const minutes = Math.floor(ms / 60_000)
  const tone = overdue.isOverdue ? overdue.tone : 'ok'
  return {
    text: relativeText(ms),
    abs: absoluteText(ts),
    tone,
    minutes,
    overdueMin: overdue.overdueMinutes,
    isOverdue: overdue.isOverdue,
    overdueLabel: overdue.label,
  }
}

function sideNote(rec, wait) {
  const code = rec?.uploadIssue?.code
  if (code === 'wrong_bay') return '枪号纠偏'
  if (code === 'gps_drift') return '围栏漂移'
  if (code === 'bad_cover') return '封面纠偏'
  if (rec?.uploadIssue) return '待纠偏'
  if (wait.isOverdue) return wait.overdueLabel || '超时未处理'
  if (rec?.unread) return '新到'
  return ''
}

function issueTag(rec) {
  const code = rec?.uploadIssue?.code
  if (code === 'wrong_bay') return '枪号纠偏'
  if (code === 'gps_drift') return '围栏漂移'
  if (code === 'bad_cover') return '封面纠偏'
  return rec?.uploadIssue ? '待纠偏' : ''
}

function stageOf(rec) {
  const backend = rec?.raw?.backend
  const raw = backend?.dispatch_stage
  if (typeof raw === 'string') {
    const hit = STAGE_STEPS[raw.toUpperCase()]
    if (hit) return hit
  }
  // 后端真实工单阶段缺失时不臆造；仅本地演练/锁桩/勘察记录按状态回推。
  if (backend) return null
  const status = String(rec?.status || '')
  if (status === 'closed') return STAGE_STEPS.RESOLVED
  if (status === 'awaiting') return STAGE_STEPS.DISPATCHED
  if (status === 'pending' || status === 'needmore') return STAGE_STEPS.ACKED
  if (status === 'unread') return STAGE_STEPS.OPEN
  return null
}

function mapEntryOf(rec) {
  const map = props.stationMap || {}
  const id = rec?.stationId
  if (id === null || id === undefined || id === '') return null
  return map[String(id)] ?? map[id] ?? null
}

function stationOf(entry) {
  if (!entry) return null
  return entry.station || entry.snapshot?.station || entry
}

function streetOf(address) {
  const text = String(address || '').trim()
  if (!text) return null
  const tail = text.replace(/^.*?[市区县]/, '')
  const matched = tail.match(/^([\u4e00-\u9fa5]{1,10}?(?:大道|路|街|巷))/)
  return matched ? matched[1] : (tail.slice(0, 8) || text.slice(0, 8) || null)
}

function locationSub(rec, entry) {
  const station = stationOf(entry)
  const name = station?.name || rec?.stationName || null
  const bay = rec?.bayNo ? `${rec.bayNo} 枪` : null
  if (name) return [name, bay].filter(Boolean).join(' · ')
  const lng = finite(rec?.lng ?? station?.lng)
  const lat = finite(rec?.lat ?? station?.lat)
  if (lng !== null && lat !== null) return `${lng.toFixed(4)}, ${lat.toFixed(4)}`
  if (rec?.plot) return `候选点 ${rec.plot}`
  return '站点待核'
}

function impactPct(rec) {
  const explicit = finite(rec?.impactPct ?? rec?.stationImpactPct ?? rec?.raw?.backend?.impact_pct)
  if (explicit !== null) return Math.max(0, Math.min(100, explicit))
  const entry = mapEntryOf(rec)
  if (!entry) return null
  const sealed = finite(entry.sealedRatio)
  if (sealed !== null) return Math.max(0, Math.min(100, sealed <= 1 ? sealed * 100 : sealed))
  const loss = finite(entry.coverageLossPct)
  if (loss !== null) return Math.max(0, Math.min(100, loss))
  const bays = Array.isArray(entry.bays)
    ? entry.bays
    : (Array.isArray(entry.snapshot?.bays) ? entry.snapshot.bays : null)
  if (bays && bays.length > 0) {
    const affected = bays.filter(bay => ['fault', 'offline', 'blocked'].includes(bay?.st)).length
    return (affected / bays.length) * 100
  }
  const snap = entry.snapshot || entry
  const guns = finite(snap.totalGuns)
  const fault = finite(snap.fault)
  const offline = finite(snap.offline)
  const blocked = finite(snap.blocked)
  if (guns !== null && guns > 0 && fault !== null && offline !== null && blocked !== null) {
    return Math.max(0, Math.min(100, ((fault + offline + blocked) / guns) * 100))
  }
  return null
}

function urgencyPct(rec, wait) {
  const severity = severityOf(rec)
  if (severity === null && !rec?.uploadIssue && wait.minutes === null) return null
  const score = (severity === 'high' ? 55 : severity === 'mid' ? 25 : 0)
    + (rec?.uploadIssue ? 20 : 0)
    + (wait.minutes === null ? 0 : Math.min(25, Math.floor(wait.minutes / 6)))
    + (wait.tone === 'danger' ? 10 : wait.tone === 'warn' ? 5 : 0)
  return Math.max(0, Math.min(100, score))
}

function progressOf(rec, wait) {
  if (activeProgress.value === 'impact') {
    const value = impactPct(rec)
    return {
      pct: value,
      value: value === null ? '—' : `${Math.round(value)}%`,
      label: value === null ? '影响占比待核' : '站桩影响占比',
      tone: value === null ? 'muted' : (value >= 50 ? 'danger' : value >= 20 ? 'warn' : 'ok'),
    }
  }
  if (activeProgress.value === 'urgency') {
    const value = urgencyPct(rec, wait)
    return {
      pct: value,
      value: value === null ? '—' : String(Math.round(value)),
      label: value === null ? '紧急度待核' : '紧急度',
      tone: value === null ? 'muted' : (value >= 70 ? 'danger' : value >= 40 ? 'warn' : 'accent'),
    }
  }
  const stage = stageOf(rec)
  if (!stage) return { pct: null, value: '—', label: '处置阶段待核', tone: 'muted' }
  const tone = wait.tone === 'danger'
    ? 'danger'
    : (wait.tone === 'warn' ? 'warn' : (stage.step === 4 ? 'ok' : 'accent'))
  return { pct: (stage.step / 4) * 100, value: `${stage.step}/4`, label: stage.label, tone }
}

function delegatedName(rec) {
  const backend = rec?.raw?.backend || {}
  const id = backend.assignee_staff_id ?? backend.operator_id ?? rec?.assigneeId ?? rec?.assignee_staff_id ?? null
  const map = props.staffMap || {}
  const entry = id !== null && id !== undefined ? (map[String(id)] ?? map[id] ?? null) : null
  const name = typeof entry === 'string'
    ? entry
    : (entry?.display_name || entry?.username || entry?.name || null)
  return name || (typeof backend.operator_id === 'string' && backend.operator_id ? backend.operator_id : null)
}

function statusPill(rec) {
  const three = classifyThreeStageStatus(rec)
  if (three.subStage === 'closed') return { label: '已闭环', tone: 'closed', delegated: true }
  if (three.subStage === 'awaiting_verify') return { label: '待核验', tone: 'review', delegated: true }
  const name = delegatedName(rec)
  if (three.stage === 'in_progress' || name) {
    return { label: name ? `处理中·${name}` : '处理中', tone: 'assigned', delegated: true }
  }
  return { label: '待派单', tone: 'unassigned', delegated: false }
}

function faultTitle(rec) {
  const labels = rec?.raw?.backend?.fault_labels
  if (Array.isArray(labels) && labels.length > 0) return labels.join(' / ')
  return rec?.title || rec?.raw?.faultType || '—'
}

function searchText(rec) {
  const flags = Array.isArray(rec?.flags) ? rec.flags.join(' ') : ''
  return [
    rec?.id, rec?.title, rec?.desc, rec?.stationName, rec?.origin?.who,
    rec?.bayNo, flags, faultTitle(rec), streetOf(stationOf(mapEntryOf(rec))?.address),
  ].filter(Boolean).join(' ').toLowerCase()
}

// 未传入当前站点时，以 stationMap 的显式提示或首条可定位回传作为「本站」口径。
const focusStationId = computed(() => {
  const map = props.stationMap || {}
  const hint = map.currentStationId ?? map.selectedStationId ?? map.focusStationId ?? null
  if (hint !== null && hint !== undefined && hint !== '') return String(hint)
  const first = (props.records || []).find(rec => rec?.stationId && map[String(rec.stationId)])
  return first ? String(first.stationId) : null
})

const arrivingSet = computed(() => new Set(
  (props.arrivingIds || []).map(id => String(id)).filter(Boolean),
))

const visibleRecords = computed(() => {
  const list = Array.isArray(props.records) ? props.records : []
  const q = query.value.trim().toLowerCase()
  return list.filter(rec => {
    if (!rec) return false
    if (activeRole.value !== 'all' && rec.role !== activeRole.value) return false
    if (quickFilter.value === 'to_dispatch' && classifyThreeStageStatus(rec).stage !== 'to_dispatch') return false
    if (quickFilter.value === 'in_progress' && classifyThreeStageStatus(rec).stage !== 'in_progress') return false
    if (quickFilter.value === 'review_or_closed' && classifyThreeStageStatus(rec).stage !== 'review_or_closed') return false
    if (quickFilter.value === 'overdue' && !computeOverdueState(rec, { nowMs: nowTick.value }).isOverdue) return false
    if (quickFilter.value === 'unassigned' && statusPill(rec).delegated) return false
    if (quickFilter.value === 'high' && severityOf(rec) !== 'high') return false
    if (quickFilter.value === 'sameStation'
      && (!focusStationId.value || String(rec.stationId || '') !== focusStationId.value)) return false
    return !q || searchText(rec).includes(q)
  })
})

const rows = computed(() => visibleRecords.value.map(rec => {
  const wait = waitMeta(rec)
  const entry = mapEntryOf(rec)
  const station = stationOf(entry)
  const role = rec?.role || ''
  return {
    id: rec.id,
    raw: rec,
    role,
    roleName: INBOX_ROLES[role]?.name || '移动端',
    initial: getSenderInitial(rec?.origin?.who, role),
    who: rec?.origin?.who || '',
    title: faultTitle(rec),
    severity: severityOf(rec),
    issue: issueTag(rec),
    street: streetOf(station?.address ?? rec?.stationAddress) || '—',
    location: locationSub(rec, entry),
    progress: progressOf(rec, wait),
    wait,
    note: sideNote(rec, wait),
    pill: statusPill(rec),
    isArriving: arrivingSet.value.has(String(rec.id)),
  }
}))
</script>

<template>
  <section class="ds-feed" aria-label="移动端回传处置表">
    <header class="ds-fd-toolbar">
      <div class="ds-fd-tabs" role="tablist" aria-label="回传角色筛选">
        <button
          v-for="tab in ROLE_TABS"
          :key="tab.key"
          type="button"
          role="tab"
          class="ds-fd-tab"
          :class="[`role-${tab.key}`, { on: activeRole === tab.key }]"
          :aria-selected="activeRole === tab.key"
          @click="setRole(tab.key)"
        >
          <span>{{ tab.label }}</span>
          <span class="ds-fd-cnt ds-num">{{ countOf(tab.key) }}</span>
        </button>
      </div>

      <div class="ds-fd-tools">
        <label class="ds-fd-search">
          <DsIcon name="search" :size="14" />
          <input v-model="query" type="search" placeholder="表内搜索" aria-label="表内搜索" />
        </label>
        <label class="ds-fd-select-wrap">
          <DsIcon name="filter" :size="13" />
          <select v-model="quickFilter" aria-label="快捷筛选">
            <option v-for="item in QUICK_FILTERS" :key="item.key" :value="item.key">{{ item.label }}</option>
          </select>
        </label>
        <button type="button" class="ds-fd-export" title="导出 CSV" @click="emit('export-feed', 'csv')">
          <DsIcon name="export" :size="13" /><span>CSV</span>
        </button>
        <button type="button" class="ds-fd-export" title="导出 JSON" @click="emit('export-feed', 'json')">
          <DsIcon name="export" :size="13" /><span>JSON</span>
        </button>
      </div>
    </header>

    <div class="ds-fd-scroll">
      <table class="ds-fd-table">
        <thead>
          <tr>
            <th scope="col">上报人</th>
            <th scope="col">报错情况</th>
            <th scope="col">所属街道</th>
            <th scope="col" :title="activeProgressLabel">处置进度</th>
            <th scope="col">等待时长</th>
            <th scope="col">发送时间</th>
            <th scope="col">当前状态与委派</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in rows"
            :key="row.id"
            class="ds-fd-row"
            :class="[
              {
                'is-arriving': row.isArriving,
                'is-selected': Boolean(props.selectedRecordId) && String(props.selectedRecordId) === String(row.id),
              },
              `wait-${row.wait.tone}`,
            ]"
            tabindex="0"
            @click="emit('open-record', row.id)"
            @keydown.enter.self="emit('open-record', row.id)"
          >
            <td>
              <div class="ds-fd-person">
                <span class="ds-fd-avatar" :class="`role-${row.role}`" aria-hidden="true">{{ row.initial }}</span>
                <span class="ds-fd-person-main">
                  <span class="ds-fd-person-name">{{ row.who || '上报人待核' }}</span>
                  <span class="ds-fd-person-role">{{ row.roleName }}</span>
                </span>
              </div>
            </td>
            <td>
              <div class="ds-fd-fault">
                <span class="ds-fd-sev" :class="`sev-${row.severity || 'unknown'}`" aria-hidden="true"></span>
                <span class="ds-fd-fault-title" :title="row.title">{{ row.title }}</span>
                <span v-if="row.issue" class="ds-fd-issue">{{ row.issue }}</span>
              </div>
            </td>
            <td>
              <div class="ds-fd-loc">
                <span class="ds-fd-loc-main">{{ row.street }}</span>
                <span class="ds-fd-loc-sub" :title="row.location">{{ row.location }}</span>
              </div>
            </td>
            <td>
              <div class="ds-fd-progress" :title="row.progress.label">
                <span class="ds-fd-meter" :class="`tone-${row.progress.tone}`" aria-hidden="true">
                  <i v-if="row.progress.pct !== null" :style="{ width: `${row.progress.pct}%` }"></i>
                </span>
                <span class="ds-fd-progress-val ds-num">{{ row.progress.value }}</span>
              </div>
            </td>
            <td>
              <span class="ds-fd-wait" :class="`wait-${row.wait.tone}`">{{ row.wait.text }}</span>
            </td>
            <td>
              <div class="ds-fd-time">
                <span class="ds-num">{{ row.wait.abs }}</span>
                <span v-if="row.note" class="ds-fd-note" :class="`wait-${row.wait.tone}`">{{ row.note }}</span>
              </div>
            </td>
            <td>
              <div class="ds-fd-status">
                <span class="ds-fd-pill" :class="`tone-${row.pill.tone}`">
                  <i aria-hidden="true"></i>{{ row.pill.label }}
                </span>
                <button
                  v-if="!row.pill.delegated"
                  type="button"
                  class="ds-fd-dispatch"
                  @click.stop="emit('dispatch-record', row.raw)"
                >
                  <DsIcon name="send" :size="12" /><span>委派</span>
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="rows.length === 0" class="ds-fd-empty-row">
            <td colspan="7">
              <div class="ds-fd-empty">
                <DsIcon name="list" :size="16" />
                <span>暂无符合条件的移动端回传</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer class="ds-fd-ft">
      <span>共 {{ Array.isArray(props.records) ? props.records.length : 0 }} 条回传 · 当前显示 {{ rows.length }} 条</span>
      <span class="ds-fd-ft-tick"><DsIcon name="clock" :size="12" />等待时长每 30s 刷新</span>
    </footer>
  </section>
</template>

<style scoped>
.ds-feed {
  --ds-card-line: var(--ds-border, #eaecef);
  --ds-card-line-strong: var(--ds-border-strong, #d7dbe1);
  --ds-card-surface: var(--ds-surface, #fff);
  --ds-card-subtle: var(--ds-surface-subtle, #f5f6f8);
  --ds-card-hover: var(--ds-surface-hover, #f1f3f6);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--ds-card-line-strong);
  border-radius: var(--ds-radius-card, 14px);
  background: var(--ds-card-surface);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06), 0 12px 26px -8px rgba(15, 23, 42, 0.12);
  color: var(--ds-text-1, #18181b);
  font-size: calc(13px * var(--ds-font-scale, 1));
  font-family: var(--ds-font-sans, inherit);
}
.ds-feed *,
.ds-feed *::before,
.ds-feed *::after { box-sizing: border-box; }
.ds-feed button, .ds-feed input, .ds-feed select { font: inherit; color: inherit; }
.ds-num, .ds-fd-progress-val, .ds-fd-time .ds-num {
  font-variant-numeric: tabular-nums;
  font-family: var(--ds-font-mono, inherit);
}

.ds-fd-toolbar {
  flex: 0 0 auto;
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
  gap: calc(10px * var(--ds-density, 1));
  padding: calc(10px * var(--ds-density, 1)) calc(16px * var(--ds-density, 1));
  background: color-mix(in srgb, var(--ds-accent, #2563eb) 5%, var(--ds-card-subtle));
  border-bottom: 1px solid var(--ds-card-line-strong);
}
.ds-fd-tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: var(--ds-radius-control, 8px); background: var(--ds-card-subtle); }
.ds-fd-tab {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
  border: 0; border-radius: calc(var(--ds-radius-control, 8px) - 2px);
  background: transparent; color: var(--ds-text-3, #8e929b);
  font-size: calc(12px * var(--ds-font-scale, 1)); cursor: pointer; white-space: nowrap;
}
.ds-fd-tab { transition: color 140ms ease-out, background-color 140ms ease-out; }
.ds-fd-tab:hover { color: var(--ds-text-1, #18181b); }
.ds-fd-tab.on { background: var(--ds-card-surface); color: var(--ds-text-1, #18181b); font-weight: 600; box-shadow: var(--ds-shadow-card, 0 1px 2px rgba(24,24,27,.06)); }
.ds-fd-tab.role-owner:hover, .ds-fd-tab.role-all:hover { background: #d8eefe; color: #094067; }
.ds-fd-tab.role-ops:hover { background: #ECFDF5; color: #0e7c61; }
.ds-fd-tab.role-survey:hover { background: #FFFBEB; color: #B45309; }
.ds-fd-tab.on.role-owner, .ds-fd-tab.on.role-all { color: #094067; }
.ds-fd-tab.on.role-ops { color: #0e7c61; }
.ds-fd-tab.on.role-survey { color: #B45309; }
.ds-fd-cnt { min-width: 14px; text-align: center; color: var(--ds-text-3, #66788a); font-size: calc(11px * var(--ds-font-scale, 1)); }
.ds-fd-tab.on .ds-fd-cnt { color: var(--ds-accent, #3da9fc); }
.ds-fd-tab.on.role-ops .ds-fd-cnt { color: #059669; }
.ds-fd-tab.on.role-survey .ds-fd-cnt { color: #D97706; }

.ds-fd-tools { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ds-fd-search, .ds-fd-select-wrap {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px;
  border: 1px solid var(--ds-card-line); border-radius: var(--ds-radius-control, 8px);
  background: var(--ds-card-surface); color: var(--ds-text-3, #8e929b);
  transition: border-color 160ms ease-out, box-shadow 160ms ease-out, background-color 160ms ease-out, color 160ms ease-out;
}
.ds-fd-search:focus-within, .ds-fd-select-wrap:focus-within {
  border-color: #3da9fc; color: #094067; box-shadow: 0 0 0 3px rgba(61, 169, 252, 0.2);
}
.ds-fd-select-wrap:hover { background: #edf6fe; border-color: color-mix(in srgb, #3da9fc 55%, transparent); }
.ds-fd-search input { width: 116px; border: 0; outline: none; background: transparent; font-size: calc(12px * var(--ds-font-scale, 1)); }
.ds-fd-search input::placeholder { color: var(--ds-text-3, #8e929b); }
.ds-fd-select-wrap select { border: 0; outline: none; background: transparent; font-size: calc(12px * var(--ds-font-scale, 1)); cursor: pointer; }
.ds-fd-export {
  display: inline-flex; align-items: center; gap: 4px; padding: 5px 9px;
  border: 1px solid var(--ds-card-line); border-radius: var(--ds-radius-control, 8px);
  background: transparent; color: var(--ds-text-2, #5b606b);
  font-size: calc(11px * var(--ds-font-scale, 1)); cursor: pointer;
  transition: border-color 140ms ease-out, background-color 140ms ease-out, color 140ms ease-out;
}
.ds-fd-export:hover { border-color: #3da9fc; background: #d8eefe; color: #094067; }

.ds-fd-scroll {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overflow-x: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--ds-text-3, #8e929b) 32%, transparent) transparent;
}
.ds-fd-scroll::-webkit-scrollbar { width: 7px; height: 7px; }
.ds-fd-scroll::-webkit-scrollbar-track { background: transparent; }
.ds-fd-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--ds-text-3, #8e929b) 28%, transparent);
  border-radius: 9999px;
  border: 1px solid transparent;
  background-clip: content-box;
}
.ds-fd-scroll::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, var(--ds-text-3, #8e929b) 48%, transparent); background-clip: content-box; }
.ds-fd-table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
.ds-fd-table th, .ds-fd-table td {
  padding: calc(10px * var(--ds-density, 1)) 10px;
  text-align: left; vertical-align: middle; border-bottom: 1px solid var(--ds-card-line);
}
.ds-fd-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  color: var(--ds-text-3, #8e929b);
  font-size: calc(11px * var(--ds-font-scale, 1));
  font-weight: 550; white-space: nowrap; background: var(--ds-card-subtle);
  background-clip: padding-box;
  box-shadow: 0 1px 0 color-mix(in srgb, var(--ds-card-line) 80%, transparent);
}
.ds-fd-table th:nth-child(1) { width: 15%; }
.ds-fd-table th:nth-child(2) { width: 22%; }
.ds-fd-table th:nth-child(3) { width: 16%; }
.ds-fd-table th:nth-child(4) { width: 15%; }
.ds-fd-table th:nth-child(5) { width: 10%; }
.ds-fd-table th:nth-child(6) { width: 10%; }
.ds-fd-table th:nth-child(7) { width: 12%; }
.ds-fd-row { cursor: pointer; outline: none; }
.ds-fd-row:nth-child(even) td { background: color-mix(in srgb, var(--ds-card-subtle) 58%, var(--ds-card-surface)); }
.ds-fd-row:hover td, .ds-fd-row:focus-visible td { background: var(--ds-card-hover); }
.ds-fd-row.is-selected td { background: var(--ds-accent-soft, #eaf1ff); }
.ds-fd-row.is-selected td:first-child { box-shadow: inset 3px 0 0 var(--ds-accent, #2563eb); }
.ds-fd-row.is-arriving td { background: var(--ds-accent-soft, #eaf1ff); }
.ds-fd-row.wait-danger td:first-child { box-shadow: inset 3px 0 0 var(--ds-danger, #dc2626); }
.ds-fd-row.wait-warn td:first-child { box-shadow: inset 3px 0 0 var(--ds-warn, #d97706); }

.ds-fd-person { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ds-fd-avatar {
  display: inline-flex; flex: 0 0 auto; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 9px;
  background: linear-gradient(135deg, #E0E7FF 0%, #A5B4FC 100%);
  color: #3730A3;
  border: 1px solid rgba(255, 255, 255, 0.72);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.82),
    inset 0 -1px 0 rgba(55, 48, 163, 0.14),
    0 1px 2px rgba(15, 23, 42, 0.12);
  font-size: calc(12px * var(--ds-font-scale, 1)); font-weight: 650;
  letter-spacing: -0.02em;
  text-shadow: 0 1px 0 rgba(255, 255, 255, 0.4);
}
.ds-fd-avatar.role-owner {
  background: linear-gradient(135deg, #DBEAFE 0%, #93C5FD 100%);
  color: #1E40AF;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    inset 0 -1px 0 rgba(30, 64, 175, 0.16),
    0 1px 3px rgba(37, 99, 235, 0.2);
}
.ds-fd-avatar.role-ops {
  background: linear-gradient(135deg, #D1FAE5 0%, #6EE7B7 100%);
  color: #065F46;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    inset 0 -1px 0 rgba(6, 95, 70, 0.16),
    0 1px 3px rgba(16, 185, 129, 0.2);
}
.ds-fd-avatar.role-survey {
  background: linear-gradient(135deg, #FEF3C7 0%, #FCD34D 100%);
  color: #92400E;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    inset 0 -1px 0 rgba(146, 64, 14, 0.16),
    0 1px 3px rgba(245, 158, 11, 0.22);
}
.ds-fd-person-main { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.ds-fd-person-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12px * var(--ds-font-scale, 1)); font-weight: 550; }
.ds-fd-person-role { color: var(--ds-text-3, #8e929b); font-size: calc(11px * var(--ds-font-scale, 1)); }

.ds-fd-fault { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ds-fd-sev { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 9999px; }
.ds-fd-sev.sev-high { background: var(--ds-danger, #dc2626); }
.ds-fd-sev.sev-mid { background: var(--ds-warn, #d97706); }
.ds-fd-sev.sev-unknown { background: var(--ds-border-strong, #c8ccd3); }
.ds-fd-fault-title { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12px * var(--ds-font-scale, 1)); }
.ds-fd-issue { flex: 0 0 auto; padding: 2px 6px; border-radius: var(--ds-radius-pill, 9999px); background: var(--ds-danger-soft, #fdeaea); color: var(--ds-danger, #dc2626); font-size: calc(10px * var(--ds-font-scale, 1)); }

.ds-fd-loc { display: flex; flex-direction: column; min-width: 0; gap: 1px; }
.ds-fd-loc-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(12px * var(--ds-font-scale, 1)); }
.ds-fd-loc-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ds-text-3, #8e929b); font-size: calc(11px * var(--ds-font-scale, 1)); }

.ds-fd-progress { display: flex; align-items: center; gap: 7px; }
.ds-fd-meter { flex: 1 1 auto; height: 6px; min-width: 32px; border-radius: var(--ds-radius-pill, 9999px); background: var(--ds-card-subtle); overflow: hidden; }
.ds-fd-meter i { display: block; height: 100%; border-radius: var(--ds-radius-pill, 9999px); background: var(--ds-accent, #2563eb); transition: width 220ms ease-out; }
.ds-fd-meter.tone-danger i { background: var(--ds-danger, #dc2626); }
.ds-fd-meter.tone-warn i { background: var(--ds-warn, #d97706); }
.ds-fd-meter.tone-ok i { background: var(--ds-ok, #16a34a); }
.ds-fd-meter.tone-muted { opacity: .6; }
.ds-fd-progress-val { flex: 0 0 auto; min-width: 32px; text-align: right; color: var(--ds-text-2, #5b606b); font-size: calc(12px * var(--ds-font-scale, 1)); }

.ds-fd-wait { font-size: calc(12px * var(--ds-font-scale, 1)); color: var(--ds-text-2, #5b606b); white-space: nowrap; }
.ds-fd-wait.wait-danger { color: var(--ds-danger, #dc2626); font-weight: 600; }
.ds-fd-wait.wait-warn { color: var(--ds-warn, #d97706); font-weight: 600; }
.ds-fd-time { display: flex; flex-direction: column; gap: 1px; }
.ds-fd-time .ds-num { font-size: calc(12px * var(--ds-font-scale, 1)); white-space: nowrap; }
.ds-fd-note { color: var(--ds-text-3, #8e929b); font-size: calc(10px * var(--ds-font-scale, 1)); white-space: nowrap; }
.ds-fd-note.wait-danger { color: var(--ds-danger, #dc2626); }
.ds-fd-note.wait-warn { color: var(--ds-warn, #d97706); }

.ds-fd-status { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ds-fd-pill {
  display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px;
  border: 1px solid transparent; border-radius: var(--ds-radius-pill, 9999px);
  background: var(--ds-card-subtle); color: var(--ds-text-2, #5b606b);
  font-size: calc(11px * var(--ds-font-scale, 1)); font-weight: 600; white-space: nowrap;
}
.ds-fd-pill i { width: 6px; height: 6px; border-radius: 9999px; background: currentColor; }
.ds-fd-pill.tone-unassigned { background: #FEF3C7; border-color: #F59E0B; color: #B45309; }
.ds-fd-pill.tone-assigned { background: #d8eefe; border-color: #3da9fc; color: #094067; }
.ds-fd-pill.tone-review { background: #edf6fe; border-color: #90b4ce; color: #5f6c7b; }
.ds-fd-pill.tone-closed { background: #DCFCE7; border-color: #4ADE80; color: #15803D; }
.ds-fd-dispatch {
  display: inline-flex; align-items: center; gap: 3px; padding: 3px 8px;
  border: 1px solid #3da9fc; border-radius: var(--ds-radius-pill, 9999px);
  background: #d8eefe; color: #094067;
  font-size: calc(11px * var(--ds-font-scale, 1)); font-weight: 600; cursor: pointer; white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  transition: background-color 150ms ease-out, border-color 150ms ease-out, color 150ms ease-out, box-shadow 150ms ease-out;
}
.ds-fd-dispatch:hover {
  background: #3da9fc; border-color: #3da9fc; color: #fffffe;
  box-shadow: 0 2px 6px -1px rgba(61, 169, 252, 0.45);
}
.ds-fd-dispatch:focus-visible { outline: 2px solid #3da9fc; outline-offset: 2px; }

:root[data-theme="dark"] .ds-fd-avatar {
  background: linear-gradient(135deg, #312E81 0%, #6366F1 100%);
  color: #E0E7FF;
  border-color: rgba(255, 255, 255, 0.16);
  text-shadow: 0 1px 0 rgba(0, 0, 0, 0.3);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 1px 2px rgba(0, 0, 0, 0.35);
}
:root[data-theme="dark"] .ds-fd-avatar.role-owner {
  background: linear-gradient(135deg, #1E3A8A 0%, #3B82F6 100%);
  color: #DBEAFE;
}
:root[data-theme="dark"] .ds-fd-avatar.role-ops {
  background: linear-gradient(135deg, #065F46 0%, #10B981 100%);
  color: #D1FAE5;
}
:root[data-theme="dark"] .ds-fd-avatar.role-survey {
  background: linear-gradient(135deg, #78350F 0%, #D97706 100%);
  color: #FEF3C7;
}
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-avatar,
.inbox-v13-shell[data-theme="dark"] .ds-fd-avatar {
  background: linear-gradient(135deg, #312E81 0%, #6366F1 100%);
  color: #E0E7FF;
  border-color: rgba(255, 255, 255, 0.16);
  text-shadow: 0 1px 0 rgba(0, 0, 0, 0.3);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 1px 2px rgba(0, 0, 0, 0.35);
}
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-avatar.role-owner,
.inbox-v13-shell[data-theme="dark"] .ds-fd-avatar.role-owner {
  background: linear-gradient(135deg, #1E3A8A 0%, #3B82F6 100%);
  color: #DBEAFE;
}
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-avatar.role-ops,
.inbox-v13-shell[data-theme="dark"] .ds-fd-avatar.role-ops {
  background: linear-gradient(135deg, #065F46 0%, #10B981 100%);
  color: #D1FAE5;
}
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-avatar.role-survey,
.inbox-v13-shell[data-theme="dark"] .ds-fd-avatar.role-survey {
  background: linear-gradient(135deg, #78350F 0%, #D97706 100%);
  color: #FEF3C7;
}
:root[data-theme="dark"] .ds-fd-pill.tone-unassigned,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-pill.tone-unassigned {
  background: rgba(245, 158, 11, 0.16); border-color: rgba(245, 158, 11, 0.55); color: #FDE68A;
}
:root[data-theme="dark"] .ds-fd-pill.tone-assigned,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-pill.tone-assigned {
  background: rgba(59, 130, 246, 0.18); border-color: rgba(96, 165, 250, 0.6); color: #BFDBFE;
}
:root[data-theme="dark"] .ds-fd-pill.tone-review,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-pill.tone-review {
  background: rgba(139, 92, 246, 0.2); border-color: rgba(167, 139, 250, 0.6); color: #DDD6FE;
}
:root[data-theme="dark"] .ds-fd-pill.tone-closed,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-pill.tone-closed {
  background: rgba(34, 197, 94, 0.18); border-color: rgba(74, 222, 128, 0.55); color: #BBF7D0;
}
:root[data-theme="dark"] .ds-fd-dispatch,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-dispatch {
  background: rgba(61, 169, 252, 0.16); border-color: rgba(61, 169, 252, 0.65); color: #d8eefe;
  box-shadow: none;
}
:root[data-theme="dark"] .ds-fd-dispatch:hover,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-dispatch:hover {
  background: #3da9fc; border-color: #3da9fc; color: #094067;
}
:root[data-theme="dark"] .ds-fd-tab.on,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-tab.on { background: var(--ds-card-surface); }
:root[data-theme="dark"] .ds-fd-tab.on.role-owner,
:root[data-theme="dark"] .ds-fd-tab.on.role-all,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-tab.on.role-owner,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-tab.on.role-all { color: #3da9fc; }
:root[data-theme="dark"] .ds-fd-tab.on.role-ops,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-tab.on.role-ops { color: #5cd6b8; }
:root[data-theme="dark"] .ds-fd-tab.on.role-survey,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-tab.on.role-survey { color: #f5c36d; }
:root[data-theme="dark"] .ds-fd-export:hover,
.inbox-v13-shell[data-ds-tone="night"] .ds-fd-export:hover {
  background: rgba(61, 169, 252, 0.16); border-color: rgba(61, 169, 252, 0.65); color: #d8eefe;
}
.ds-feed button:active { transform: scale(.985); transition: transform 160ms ease-out; }

.ds-fd-empty-row td { text-align: center; }
.ds-fd-empty { display: inline-flex; align-items: center; gap: 6px; padding: 12px; color: var(--ds-text-3, #8e929b); font-size: calc(12px * var(--ds-font-scale, 1)); }
.ds-fd-ft {
  flex: 0 0 auto;
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
  padding: calc(9px * var(--ds-density, 1)) calc(16px * var(--ds-density, 1));
  border-top: 1px solid var(--ds-card-line);
  color: var(--ds-text-3, #8e929b); font-size: calc(11px * var(--ds-font-scale, 1));
}
.ds-fd-ft-tick { display: inline-flex; align-items: center; gap: 4px; }
</style>
