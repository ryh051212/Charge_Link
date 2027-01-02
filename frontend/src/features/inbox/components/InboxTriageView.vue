<script setup>
import { canSendDecision } from '../models/arrivalDecision.js'
import { computed, inject, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  classifyInboxTriageBucket,
  FALLBACK_PHOTO_SVG,
  INBOX_RECORD_STATUS,
  INBOX_ROLES,
} from '../models/stationInboxModel.js'
import {
  classifyThreeStageStatus,
  computeOverdueState,
  summarizeThreeStageCounts,
  THREE_STAGE_DEFS,
} from '../models/inboxWorkflowModel.js'
import InboxPageScopeSelect from './InboxPageScopeSelect.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'

// 模块二：回传处理单（简洁左右主从布局：左列精炼工单清单 + 右列单页核验与处置卡）

const props = defineProps({
  records: {
    type: Array,
    default: () => [],
  },
  selectedRecordId: {
    type: String,
    default: '',
  },
  triageKind: {
    type: String,
    default: 'all',
  },
  triageRole: {
    type: String,
    default: 'all',
  },
  kindCounts: {
    type: Object,
    default: () => ({ all: 0, open: 0, repair: 0, survey: 0, aftersales: 0, resolved: 0 }),
  },
  flashConfirmId: {
    type: String,
    default: '',
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-record',
  'update:triageKind',
  'update:triageRole',
  'quick-reassign',
  'quick-false-alarm',
  'revert-cover',
  'adopt-record',
  'update-status',
  'move-reminder',
  'delete-record',
  'open-lightbox',
  'open-quickfix',
  'open-context',
  'go-stations',
  'reset',
])

const TRIAGE_KIND_LABELS = {
  all: '全部处理单',
  repair: '情况修复',
  survey: '勘察回传',
  aftersales: '其他售后',
  resolved: '已解决',
}

const scopeOptions = computed(() => [
  { value: 'all', label: `全部处理单 (${props.kindCounts.all ?? 0})` },
  { value: 'repair', label: `情况修复 (${props.kindCounts.repair ?? 0})` },
  { value: 'survey', label: `勘察回传 (${props.kindCounts.survey ?? 0})` },
  { value: 'aftersales', label: `其他售后 (${props.kindCounts.aftersales ?? 0})` },
  { value: 'resolved', label: `已解决 (${props.kindCounts.resolved ?? 0})` },
])

// 区分「无回传处理单」与「角色/类型筛选过滤为空」
const emptyStateMeta = computed(() => {
  const totalAll = props.kindCounts?.all ?? 0
  const roleKey = props.triageRole
  const kindKey = props.triageKind
  const roleName = INBOX_ROLES[roleKey]?.name || roleKey
  const kindLabel = TRIAGE_KIND_LABELS[kindKey] || '全部处理单'

  if (totalAll === 0 && roleKey === 'all') {
    return {
      title: '暂无修复、勘察、售后或已解决处理单（未解决现场异常在右侧边栏）',
      primaryLabel: '前往站点实况',
      primaryAction: 'stations',
      secondaryLabel: '',
    }
  }
  if (roleKey !== 'all' && kindKey !== 'all') {
    return {
      title: '当前筛选下暂无回传单',
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '重置全部筛选',
    }
  }
  if (roleKey !== 'all') {
    return {
      title: `「${roleName}」端暂无匹配回传单`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '',
    }
  }
  return {
    title: `当前暂无「${kindLabel}」类回传`,
    primaryLabel: '查看全部处理单',
    primaryAction: 'clear-kind',
    secondaryLabel: '',
  }
})

function handleEmptyPrimary() {
  const act = emptyStateMeta.value.primaryAction
  if (act === 'clear-role') {
    emit('update:triageRole', 'all')
  } else if (act === 'clear-kind') {
    emit('update:triageKind', 'all')
  } else {
    emit('go-stations')
  }
}

const activeId = ref('')
const remarkDraft = ref('')
const stageFilter = ref('all') // 'all' | 'to_dispatch' | 'in_progress' | 'review_or_closed'
const nowTick = ref(Date.now())
let triageOverdueTimer = null

onMounted(() => {
  if (typeof window !== 'undefined') {
    triageOverdueTimer = window.setInterval(() => { nowTick.value = Date.now() }, 30_000)
  }
})
onUnmounted(() => {
  if (triageOverdueTimer !== null) {
    window.clearInterval(triageOverdueTimer)
    triageOverdueTimer = null
  }
})

const stageCounts = computed(() => summarizeThreeStageCounts(props.records))
const threeStageTabs = computed(() => [
  { key: 'all', label: '全部', count: stageCounts.value.all, dot: 'accent' },
  { key: 'to_dispatch', label: THREE_STAGE_DEFS[0].label, count: stageCounts.value.to_dispatch, dot: 'danger' },
  { key: 'in_progress', label: THREE_STAGE_DEFS[1].label, count: stageCounts.value.in_progress, dot: 'sky' },
  { key: 'review_or_closed', label: THREE_STAGE_DEFS[2].label, count: stageCounts.value.review_or_closed, dot: 'ok' },
])

const displayedRecords = computed(() => {
  const list = Array.isArray(props.records) ? props.records : []
  if (stageFilter.value === 'all') return list
  return list.filter(rec => classifyThreeStageStatus(rec).stage === stageFilter.value)
})

function overdueOf(rec) {
  return computeOverdueState(rec, { nowMs: nowTick.value })
}

const overdueCount = computed(() => (
  displayedRecords.value.filter(r => overdueOf(r).isOverdue).length
))

// 默认高亮第一条有效单；当外部选中特定单据（如点击手机实时推送提醒）时自动同步
watch(
  [() => props.selectedRecordId, displayedRecords],
  ([extId, list]) => {
    const items = Array.isArray(list) ? list : []
    if (extId && items.some(r => r.id === extId)) {
      activeId.value = extId
      return
    }
    if (!items.some(r => r.id === activeId.value)) {
      activeId.value = items[0]?.id || ''
    }
  },
  { immediate: true },
)

const activeRecord = computed(() => (
  displayedRecords.value.find(r => r.id === activeId.value) || displayedRecords.value[0] || null
))

watch(activeId, () => {
  remarkDraft.value = ''
})

function selectRecord(rec) {
  if (!rec) return
  activeId.value = rec.id
  emit('select-record', rec.id)
}

function statusMeta(r) {
  if (!r) return { label: '待派单', tone: 'danger' }
  const stage = classifyThreeStageStatus(r)
  if (stage.subStage === 'closed') return { label: '已闭环', tone: 'ok' }
  if (stage.subStage === 'awaiting_verify') return { label: '待核验', tone: 'violet' }
  if (stage.stage === 'in_progress') return { label: '处理中', tone: 'sky' }
  if (r.uploadIssue) return { label: '待纠错 · 待派单', tone: 'danger' }
  return { label: stage.subLabel || INBOX_RECORD_STATUS[r.status]?.label || '待派单', tone: 'danger' }
}

function primaryTag(r) {
  const bucket = classifyInboxTriageBucket(r)
  if (bucket === 'repair') return '情况修复'
  if (bucket === 'survey') return '勘察回传'
  if (r.uploadIssue?.code === 'wrong_bay') return '枪号冲突'
  if (r.uploadIssue?.code === 'gps_drift') return '围栏漂移'
  if (bucket === 'aftersales') return '其他售后'
  if (bucket === 'resolved') return '已解决'
  if (Array.isArray(r.flags) && r.flags.length) return r.flags[0]
  return r.raw?.faultType || '售后回传'
}

function severityLabel(r) {
  if (r.prio === 'high') return '紧急'
  if (r.prio === 'mid') return '普通'
  return '一般'
}

function handleShotError(event) {
  event.target.onerror = null
  event.target.src = FALLBACK_PHOTO_SVG
}

function openShotPreview(shot, rec) {
  if (!shot?.src) return
  emit('open-lightbox', {
    src: shot.src,
    title: `${rec.stationName || rec.plot || rec.id}${rec.bayNo ? ` · ${rec.bayNo} 枪` : ''}`,
    meta: `${shot.label || '现场实拍'} · ${rec.origin?.who || ''} · ${rec.recvAt || ''}`,
  })
}

function submitStatus(stage) {
  if (!activeRecord.value) return
  emit('update-status', {
    record: activeRecord.value,
    stage,
    note: remarkDraft.value,
  })
  remarkDraft.value = ''
}

const openArrival = inject('openArrivalDecision')
</script>

<template>
  <div class="ib-view-stack" :class="{ 'is-dark-view': props.darkTheme }">
    <div class="ib-head-bar">
      <div class="ib-head-title">
        <h1>回传处理单</h1>
        <InboxPageScopeSelect
          :model-value="props.triageKind"
          :options="scopeOptions"
          aria-label="选择处理单类型"
          @update:model-value="val => emit('update:triageKind', val)"
        />
      </div>
      <span class="ib-sp"></span>

      <button
        v-if="props.triageRole !== 'all'"
        type="button"
        class="ib-role-sync-chip"
        title="点击清除右侧角色筛选"
        @click="emit('update:triageRole', 'all')"
      >
        <InboxRoleIcon :role="props.triageRole" :size="12" />
        <span>按右侧「{{ INBOX_ROLES[props.triageRole]?.name || props.triageRole }}」筛选</span>
        <span class="ib-rsc-x" aria-hidden="true">×</span>
      </button>
    </div>

    <!-- 三段式流转筛选条：待派单 → 处理中 → 待核验 / 已闭环 -->
    <div v-if="props.records.length" class="ib-triage-stage-bar" role="tablist" aria-label="按三段式处置状态筛选">
      <button
        v-for="tab in threeStageTabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="ib-stage-chip"
        :class="{ on: stageFilter === tab.key }"
        :aria-selected="stageFilter === tab.key"
        @click="stageFilter = tab.key"
      >
        <i class="ib-dot" :class="tab.dot" aria-hidden="true"></i>
        <span>{{ tab.label }}</span>
        <strong class="ib-num">{{ tab.count }}</strong>
      </button>
      <span v-if="overdueCount > 0" class="ib-triage-overdue-pill">
        超时未处理 {{ overdueCount }} 条
      </span>
    </div>

    <!-- 简洁左右主从处理单：左列清单 + 右列单页详情与快捷处置 -->
    <div v-if="displayedRecords.length" class="ib-sheet-split">
      <div class="ib-sheet-list" role="listbox" aria-label="处理单清单">
        <button
          v-for="r in displayedRecords"
          :key="r.id"
          type="button"
          role="option"
          class="ib-sheet-item"
          :class="{
            'is-active': activeRecord?.id === r.id,
            'is-closed': r.status === 'closed',
            'is-flash-confirm': props.flashConfirmId === r.id,
          }"
          :aria-selected="activeRecord?.id === r.id"
          @click="selectRecord(r)"
        >
          <div class="ib-si-top">
            <span class="ib-si-station">{{ r.stationName || r.plot || r.title }}</span>
            <span v-if="r.bayNo" class="ib-si-bay ib-num">{{ r.bayNo }} 枪</span>
            <span class="ib-si-status" :class="`is-${statusMeta(r).tone}`">{{ statusMeta(r).label }}</span>
          </div>

          <div class="ib-si-tags">
            <span class="ib-si-tag" :class="`is-${statusMeta(r).tone}`">{{ primaryTag(r) }}</span>
            <span v-if="overdueOf(r).isOverdue" class="ib-si-overdue" :title="overdueOf(r).label">
              {{ overdueOf(r).label }}
            </span>
            <span v-if="r.shots?.length" class="ib-si-photo-cnt">实拍 {{ r.shots.length }} 张</span>
          </div>

          <div class="ib-si-desc">{{ r.desc || r.title }}</div>

          <div class="ib-si-foot">
            <span class="ib-num">{{ r.id }}</span>
            <span class="ib-si-origin">{{ r.origin?.device || INBOX_ROLES[r.role]?.side || '移动端' }} · {{ r.recvAt }}</span>
          </div>
        </button>
      </div>

      <article v-if="activeRecord" class="ib-sheet-detail">
        <div class="ib-sd-head">
          <h2 class="ib-sd-title">
            <span class="ib-num">{{ activeRecord.id }}</span>
            <span> · {{ activeRecord.stationName || activeRecord.plot || '现场核验' }}</span>
          </h2>
          <div class="ib-sd-chips">
            <span v-if="activeRecord.bayNo" class="ib-sd-chip is-bay ib-num">枪位 {{ activeRecord.bayNo }}</span>
            <span class="ib-sd-chip" :class="`is-${statusMeta(activeRecord).tone}`">{{ primaryTag(activeRecord) }}</span>
            <span v-if="overdueOf(activeRecord).isOverdue" class="ib-sd-chip is-danger">
              {{ overdueOf(activeRecord).label }}
            </span>
            <span v-if="activeRecord.uploadIssue?.suggestBay" class="ib-sd-chip is-hint ib-num">
              建议改绑 {{ activeRecord.uploadIssue.suggestBay }} 枪
            </span>
          </div>
        </div>

        <dl class="ib-sd-kv">
          <div class="ib-sd-kv-row">
            <dt>流转进度 / 严重度</dt>
            <dd>{{ statusMeta(activeRecord).label }} · {{ severityLabel(activeRecord) }}</dd>
          </div>
          <div class="ib-sd-kv-row">
            <dt>上报设备 / 来源</dt>
            <dd>
              <InboxRoleIcon :role="activeRecord.role" :size="12" />
              <span>{{ activeRecord.origin?.device || INBOX_ROLES[activeRecord.role]?.side || '移动端' }} · {{ activeRecord.origin?.who || '-' }}</span>
            </dd>
          </div>
          <div class="ib-sd-kv-row">
            <dt>上报时间 / 定位</dt>
            <dd class="ib-num">{{ activeRecord.recvAt || '-' }} · {{ activeRecord.origin?.gps || '站内围栏已验' }}</dd>
          </div>
        </dl>

        <div class="ib-sd-section">
          <div class="ib-sd-label">现场异常描述</div>
          <div class="ib-sd-desc-box">{{ activeRecord.desc || activeRecord.title }}</div>
        </div>

        <div v-if="activeRecord.raw?.backend?.repair_note" class="ib-sd-section">
          <div class="ib-sd-label">修后反馈说明</div>
          <div class="ib-sd-desc-box">{{ activeRecord.raw.backend.repair_note }}</div>
        </div>

        <div v-if="activeRecord.status === 'closed' && activeRecord.raw?.backend?.handle_note" class="ib-sd-section">
          <div class="ib-sd-label">结单处理记录</div>
          <div class="ib-sd-desc-box">{{ activeRecord.raw.backend.handle_note }}</div>
        </div>

        <div v-if="activeRecord.shots?.length" class="ib-sd-section">
          <div class="ib-sd-label">现场实拍（点击放大）</div>
          <div class="ib-sd-shots">
            <button
              v-for="(shot, idx) in activeRecord.shots"
              :key="`${activeRecord.id}-shot-${idx}`"
              type="button"
              class="ib-sd-shot-thumb"
              @click="openShotPreview(shot, activeRecord)"
            >
              <img :src="shot.src || FALLBACK_PHOTO_SVG" :alt="shot.label || '现场实拍'" @error="handleShotError">
            </button>
          </div>
        </div>

        <div class="ib-sd-section">
          <label class="ib-sd-label" for="ibTriageRemark">处理备注（将同步回手机端「近期上报进度」）</label>
          <textarea
            id="ibTriageRemark"
            v-model="remarkDraft"
            class="ib-sd-textarea"
            rows="2"
            placeholder="填写派单人员、排查结论或恢复时间…"
          ></textarea>
        </div>

        <!-- 冲突类优先纠错动作 -->
        <div v-if="activeRecord.uploadIssue && activeRecord.status !== 'closed'" class="ib-sd-act-row">
          <button
            v-if="activeRecord.uploadIssue.code === 'wrong_bay' && activeRecord.uploadIssue.suggestBay"
            type="button"
            class="ib-pill sm primary"
            @click="emit('quick-reassign', { recordId: activeRecord.id, newBayNo: activeRecord.uploadIssue.suggestBay })"
          >
            改绑 {{ activeRecord.uploadIssue.suggestBay }} 枪
          </button>
          <button
            v-else-if="activeRecord.uploadIssue.code === 'gps_drift'"
            type="button"
            class="ib-pill sm primary"
            @click="emit('adopt-record', activeRecord)"
          >
            校准采纳
          </button>
          <button
            type="button"
            class="ib-pill sm card-bg"
            @click="emit('quick-false-alarm', activeRecord.id)"
          >
            标为误报
          </button>
        </div>

        <!-- 简洁两行标准处理按钮组（与主报错单一致） -->
        <div class="ib-sd-acts">
          <div class="ib-sd-act-row">
            <button
              v-if="activeRecord.stationId"
              type="button"
              class="ib-pill sm card-bg"
              @click="emit('open-context', activeRecord.id)"
            >
              定位现场
            </button>
            <button
              type="button"
              class="ib-pill sm card-bg"
              v-if="canSendDecision(activeRecord.raw?.backend)"
              @click="openArrival(activeRecord.raw.backend)"
            >
              预览到站双方案
            </button>
            <button
              v-if="activeRecord.raw?.backend?.category === 'occupied' && activeRecord.status !== 'closed'"
              type="button"
              class="ib-pill sm card-bg"
              @click="emit('move-reminder', activeRecord)"
            >
              提醒挪车
            </button>
            <button
              type="button"
              class="ib-pill sm soft-danger"
              v-if="!activeRecord.raw?.backend?.bay_sealed"
              @click="emit('delete-record', activeRecord)"
            >
              删除
            </button>
          </div>

          <div class="ib-sd-act-row">
            <button
              type="button"
              class="ib-pill sm primary"
              :disabled="activeRecord.status === 'closed'"
              @click="submitStatus('ACKED')"
            >
              确认收到
            </button>
            <button
              type="button"
              class="ib-pill sm card-bg"
              :disabled="activeRecord.status === 'closed'"
              v-if="!activeRecord.raw?.backend || ['device_fault','offline','occupied'].includes(activeRecord.raw.backend.category)"
              @click="submitStatus('DISPATCHED')"
            >
              {{ activeRecord.raw?.backend?.category === 'occupied' ? '派清场单' : '派单维修' }}
            </button>
            <button
              type="button"
              class="ib-pill sm card-bg"
              :disabled="activeRecord.status === 'closed' || (activeRecord.raw?.backend?.bay_sealed && !activeRecord.actions?.some(a => a.key === 'unseal'))"
              @click="submitStatus('RESOLVED')"
            >
              {{ activeRecord.raw?.backend?.bay_sealed ? '验收解锁' : '标记已解决' }}
              <span v-if="activeRecord.raw?.backend?.bay_sealed && !activeRecord.actions?.some(a => a.key === 'unseal')"> · 等待修复报告单</span>
            </button>
          </div>
        </div>
      </article>
    </div>

    <div v-else class="ib-empty-plain">
      <strong>{{ emptyStateMeta.title }}</strong>
      <div class="ib-empty-acts">
        <button type="button" @click="handleEmptyPrimary">{{ emptyStateMeta.primaryLabel }}</button>
        <button v-if="emptyStateMeta.secondaryLabel" type="button" @click="emit('reset')">
          {{ emptyStateMeta.secondaryLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ib-view-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ib-triage-stage-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ib-stage-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 29px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 560;
  cursor: pointer;
}

.ib-stage-chip.on {
  border-color: var(--ib-accent, #2563eb);
  background: color-mix(in srgb, var(--ib-accent, #2563eb) 10%, var(--ib-surface-card));
  color: var(--ib-accent, #2563eb);
}

.ib-triage-overdue-pill,
.ib-si-overdue {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
  font-size: 10.5px;
  font-weight: 650;
  white-space: nowrap;
}

.ib-triage-overdue-pill {
  margin-left: auto;
  padding: 3px 9px;
  font-size: 11.5px;
}

.ib-head-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 2px 2px 0;
}

.ib-head-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ib-head-title h1 {
  margin: 0;
  font-family: var(--ib-font-display);
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-sp {
  flex: 1;
}

.ib-role-sync-chip {
  height: 27px;
  padding: 0 9px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.ib-role-sync-chip:hover {
  border-color: var(--ib-border-strong);
  color: var(--ib-text-primary);
}

.ib-rsc-x {
  color: var(--ib-text-muted);
  font-size: 13px;
  line-height: 1;
}

.ib-sheet-split {
  display: grid;
  grid-template-columns: minmax(240px, 1fr) minmax(290px, 1.05fr);
  gap: 12px;
  align-items: start;
}

@container ibstage (max-width: 580px) {
  .ib-sheet-split {
    grid-template-columns: minmax(0, 1fr);
  }
}

.ib-sheet-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-sheet-item {
  width: 100%;
  text-align: left;
  padding: 12px 14px;
  border-radius: var(--ib-radius-card);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 7px;
  cursor: pointer;
  transition: border-color 140ms var(--ib-ease-out), box-shadow 140ms var(--ib-ease-out);
}

.ib-sheet-item:hover {
  border-color: var(--ib-border-strong);
}

.ib-sheet-item.is-active {
  border-color: var(--ib-text-primary);
  box-shadow: 0 0 0 1px var(--ib-text-primary);
}

.ib-sheet-item.is-closed {
  opacity: 0.72;
}

.ib-si-top {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.ib-si-station {
  font-size: 13.5px;
  font-weight: 620;
  color: var(--ib-text-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-si-bay {
  font-size: 12px;
  font-weight: 540;
  color: var(--ib-status-sky);
  white-space: nowrap;
  flex: none;
}

.ib-si-status {
  margin-left: auto;
  font-size: 12px;
  font-weight: 560;
  white-space: nowrap;
  flex: none;
}

.ib-si-status.is-danger { color: var(--ib-status-danger); }
.ib-si-status.is-warn { color: var(--ib-status-warn); }
.ib-si-status.is-sky { color: var(--ib-status-sky); }
.ib-si-status.is-ok { color: var(--ib-status-ok); }

.ib-si-tags {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ib-si-tag {
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 12px;
  font-weight: 540;
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
}

.ib-si-tag.is-danger { background: var(--ib-status-danger-soft); color: var(--ib-status-danger); }
.ib-si-tag.is-warn { background: var(--ib-status-warn-soft); color: var(--ib-status-warn); }
.ib-si-tag.is-ok { background: var(--ib-status-ok-soft); color: var(--ib-status-ok); }

.ib-si-photo-cnt {
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-si-desc {
  font-size: 12px;
  color: var(--ib-text-secondary);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.ib-si-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--ib-text-muted);
}

.ib-si-origin {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 右侧单页处理详情卡 */
.ib-sheet-detail {
  position: sticky;
  top: 0;
  padding: 15px 16px;
  border-radius: var(--ib-radius-card);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-hairline);
  box-shadow: var(--ib-shadow-card);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ib-sd-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ib-sd-title {
  margin: 0;
  font-size: 14.5px;
  font-weight: 640;
  color: var(--ib-text-primary);
  line-height: 1.35;
}

.ib-sd-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ib-sd-chip {
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 540;
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
}

.ib-sd-chip.is-bay { background: var(--ib-status-sky-soft); color: var(--ib-status-sky); }
.ib-sd-chip.is-danger { background: var(--ib-status-danger-soft); color: var(--ib-status-danger); }
.ib-sd-chip.is-warn { background: var(--ib-status-warn-soft); color: var(--ib-status-warn); }
.ib-sd-chip.is-ok { background: var(--ib-status-ok-soft); color: var(--ib-status-ok); }
.ib-sd-chip.is-hint { background: var(--ib-status-violet-soft); color: var(--ib-status-violet); }

.ib-sd-kv {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-sd-kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
}

.ib-sd-kv-row dt {
  color: var(--ib-text-muted);
  white-space: nowrap;
}

.ib-sd-kv-row dd {
  margin: 0;
  color: var(--ib-text-primary);
  font-weight: 540;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  text-align: right;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-sd-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ib-sd-label {
  font-size: 12px;
  font-weight: 540;
  color: var(--ib-text-muted);
}

.ib-sd-desc-box {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-panel);
  color: var(--ib-text-primary);
  font-size: 12.5px;
  line-height: 1.5;
}

.ib-sd-shots {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ib-sd-shot-thumb {
  width: 68px;
  height: 68px;
  padding: 0;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  cursor: zoom-in;
}

.ib-sd-shot-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ib-sd-textarea {
  width: 100%;
  resize: vertical;
  min-height: 58px;
  padding: 8px 10px;
  border-radius: var(--ib-radius-inner);
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-panel);
  color: var(--ib-text-primary);
  font-size: 12.5px;
  line-height: 1.45;
}

.ib-sd-textarea:focus {
  border-color: var(--ib-border-strong);
  background: var(--ib-surface-card);
}

.ib-sd-acts {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-top: 2px;
}

.ib-sd-act-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ib-sd-act-row .soft-danger {
  margin-inline-start: auto;
}

.ib-sd-act-row button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
