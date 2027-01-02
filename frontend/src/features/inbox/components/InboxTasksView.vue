<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  INBOX_ROLES,
  INBOX_TASK_STATUS_DOT,
} from '../models/stationInboxModel.js'
import {
  classifyThreeStageStatus,
  computeOverdueState,
  THREE_STAGE_DEFS,
} from '../models/inboxWorkflowModel.js'
import InboxPageScopeSelect from './InboxPageScopeSelect.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'

// 模块三：协同工单（v13 5 列定宽严齐：工单事项 | 站点·枪位 | 责任方 | 状态 | 操作）

const props = defineProps({
  tasks: {
    type: Array,
    default: () => [],
  },
  records: { type: Array, default: () => [] },
  taskRoleFilter: {
    type: String,
    default: 'all',
  },
  taskStatusScope: {
    type: String,
    default: 'all',
  },
  taskStats: {
    type: Object,
    default: () => ({ total: 0, open: 0, waitAssign: 0, waitAccept: 0, done: 0 }),
  },
  flashConfirmId: {
    type: String,
    default: '',
  },
})

const emit = defineEmits([
  'update:taskRoleFilter',
  'update:taskStatusScope',
  'task-action',
  'jump-station',
  'open-record',
  'go-triage',
  'reset',
])

// 从枪位回执返回时定位本地工单，后续操作的高亮不改变展开状态。
const table = ref(null)
const expandedKey = ref(props.flashConfirmId || null)
const nowTick = ref(Date.now())
let overdueTickTimer = null
onMounted(() => {
  table.value?.querySelector('.is-flash-confirm')?.scrollIntoView({ block: 'nearest' })
  if (typeof window !== 'undefined') {
    overdueTickTimer = window.setInterval(() => { nowTick.value = Date.now() }, 30_000)
  }
})
onUnmounted(() => {
  if (overdueTickTimer !== null) {
    window.clearInterval(overdueTickTimer)
    overdueTickTimer = null
  }
})

function taskStageOf(task) {
  return classifyThreeStageStatus(task)
}

function taskOverdueOf(task) {
  return computeOverdueState(task, { nowMs: nowTick.value })
}

const overdueTaskCount = computed(() => (
  (props.tasks || []).filter(t => taskOverdueOf(t).isOverdue).length
))

const threeStageTabs = computed(() => [
  { key: 'all', label: '全部', count: props.taskStats.total ?? 0, dot: 'accent' },
  { key: 'to_dispatch', label: THREE_STAGE_DEFS[0].label, count: props.taskStats.toDispatch ?? props.taskStats.waitAssign ?? 0, dot: 'danger' },
  { key: 'in_progress', label: THREE_STAGE_DEFS[1].label, count: props.taskStats.inProgress ?? 0, dot: 'sky' },
  { key: 'review_or_closed', label: THREE_STAGE_DEFS[2].label, count: props.taskStats.reviewOrClosed ?? ((props.taskStats.waitAccept ?? 0) + (props.taskStats.done ?? 0)), dot: 'ok' },
])

const recordIds = computed(() => new Set(props.records.map(record => record.id)))

function toggleTask(task) {
  const key = task.key ?? task.id
  expandedKey.value = expandedKey.value === key ? null : key
}

function formatBayLabel(bay) {
  const text = String(bay ?? '').trim()
  return /^\d+$/.test(text) ? `${text} 枪` : text
}

function hasTaskRefs(task) {
  const hasSource = Boolean(
    task.source && task.source !== '-' && (recordIds.value.has(task.source) || task.source !== task.id),
  )
  const hasReport = Boolean(task.reportId && task.reportId !== task.source)
  return hasSource || hasReport
}

watch(() => props.tasks, tasks => {
  if (!tasks.some(task => (task.key ?? task.id) === expandedKey.value)) expandedKey.value = null
})

const scopeOptions = computed(() => [
  { value: 'all', label: `全部工单 (${props.taskStats.total ?? 0})` },
  { value: 'to_dispatch', label: `待派单 (${props.taskStats.toDispatch ?? props.taskStats.waitAssign ?? 0})` },
  { value: 'in_progress', label: `处理中 (${props.taskStats.inProgress ?? 0})` },
  { value: 'review_or_closed', label: `待核验 / 已闭环 (${props.taskStats.reviewOrClosed ?? ((props.taskStats.waitAccept ?? 0) + (props.taskStats.done ?? 0))})` },
  { value: 'open', label: `未闭环 (${props.taskStats.open ?? 0})` },
])

// 区分「真实无工单」与「被角色/进度条件过滤为空」，给出针对性原因与出口
const emptyStateMeta = computed(() => {
  const total = props.taskStats?.total ?? 0
  const roleKey = props.taskRoleFilter
  const statusKey = props.taskStatusScope
  const roleName = INBOX_ROLES[roleKey]?.name || roleKey
  const scopeLabel = scopeOptions.value.find(opt => opt.value === statusKey)?.label || statusKey

  if (total === 0) {
    return {
      title: '当前暂无协同工单',
      primaryLabel: '去处理回传单',
      primaryAction: 'triage',
      secondaryLabel: '',
    }
  }
  if (roleKey !== 'all' && statusKey !== 'all') {
    return {
      title: '当前筛选下无匹配工单',
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '重置全部筛选',
    }
  }
  if (roleKey !== 'all') {
    return {
      title: `「${roleName}」名下暂无工单`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '',
    }
  }
  return {
    title: `「${scopeLabel}」下暂无工单`,
    primaryLabel: '查看全部工单',
    primaryAction: 'clear-status',
    secondaryLabel: '',
  }
})

function handleEmptyPrimary() {
  const act = emptyStateMeta.value.primaryAction
  if (act === 'clear-role') {
    emit('update:taskRoleFilter', 'all')
  } else if (act === 'clear-status') {
    emit('update:taskStatusScope', 'all')
  } else {
    emit('go-triage')
  }
}
</script>

<template>
  <div class="ib-tasks-wrap">
    <div class="ib-head-bar">
      <div class="ib-head-title">
        <h1>协同工单</h1>
        <InboxPageScopeSelect
          :model-value="props.taskStatusScope"
          :options="scopeOptions"
          aria-label="选择工单状态范围"
          @update:model-value="val => emit('update:taskStatusScope', val)"
        />
      </div>
      <span class="ib-sp"></span>

      <button
        v-if="props.taskRoleFilter !== 'all'"
        type="button"
        class="ib-role-sync-chip"
        title="点击清除右侧角色筛选"
        @click="emit('update:taskRoleFilter', 'all')"
      >
        <InboxRoleIcon :role="props.taskRoleFilter" :size="12" />
        <span>按右侧「{{ INBOX_ROLES[props.taskRoleFilter]?.name || props.taskRoleFilter }}」筛选</span>
        <span class="ib-rsc-x" aria-hidden="true">×</span>
      </button>
    </div>

    <!-- 三段式工单状态流转条：待派单 → 处理中 → 待核验 / 已闭环 + 超时未处理计数 -->
    <div class="ib-three-stage-bar" role="tablist" aria-label="工单三段式状态">
      <button
        v-for="tab in threeStageTabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="ib-stage-pill"
        :class="{ on: props.taskStatusScope === tab.key }"
        :aria-selected="props.taskStatusScope === tab.key"
        @click="emit('update:taskStatusScope', tab.key)"
      >
        <i class="ib-dot" :class="tab.dot" aria-hidden="true"></i>
        <span>{{ tab.label }}</span>
        <strong class="ib-num">{{ tab.count }}</strong>
      </button>
      <span v-if="overdueTaskCount > 0" class="ib-overdue-summary">
        超时未处理 {{ overdueTaskCount }} 单
      </span>
    </div>

    <div v-if="!props.tasks.length" class="ib-empty-plain">
      <strong>{{ emptyStateMeta.title }}</strong>
      <div class="ib-empty-acts">
        <button type="button" @click="handleEmptyPrimary">{{ emptyStateMeta.primaryLabel }}</button>
        <button v-if="emptyStateMeta.secondaryLabel" type="button" @click="emit('reset')">
          {{ emptyStateMeta.secondaryLabel }}
        </button>
      </div>
    </div>

    <section v-else ref="table" class="ib-panel-box ib-tasks-table">
      <div class="ib-task-head">
        <span>工单事项</span>
        <span>站点 · 枪位</span>
        <span>责任方</span>
        <span>状态</span>
        <span class="ib-right">回执与操作</span>
      </div>

      <div
        v-for="t in props.tasks"
        :key="t.key ?? t.id"
        class="ib-task-row"
        :class="{
          'is-expanded': expandedKey === (t.key ?? t.id),
          'is-flash-confirm': props.flashConfirmId === t.id,
        }"
        @click="toggleTask(t)"
      >
        <button
          type="button"
          class="ib-task-toggle"
          :aria-expanded="expandedKey === (t.key ?? t.id)"
          :aria-label="`${t.summary || t.title} · ${t.stationName} · ${t.bay} 详情`"
        >
          <span class="ib-task-ttl">{{ t.summary || t.title }}</span>
          <span class="ib-task-toggle-hint">
            <span>{{ expandedKey === (t.key ?? t.id) ? '收起' : '详情' }}</span>
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m3 4.5 3 3 3-3" />
            </svg>
          </span>
        </button>

        <button
          v-if="t.stationId"
          type="button"
          class="ib-task-st-link"
          :title="`${t.stationName} · ${t.bay}`"
          @click.stop="emit('jump-station', t)"
        >
          <span class="ib-task-st-name">{{ t.stationName }}</span>
          <span class="ib-task-st-bay">· {{ formatBayLabel(t.bay) }}</span>
        </button>
        <span v-else class="ib-task-st-name">{{ t.stationName }} · {{ t.bay }}</span>

        <span class="ib-task-owner-name" :class="{ 'is-open': t.who === '待指派' }">
          <InboxRoleIcon :role="t.to" :size="12" />
          <span>{{ t.to === 'owner' ? '车主' : t.who }}</span>
        </span>

        <div class="ib-task-cell-status">
          <span class="ib-tag">
            <i class="ib-dot" :class="taskStageOf(t).dot || INBOX_TASK_STATUS_DOT[t.status] || ''"></i>
            {{ taskStageOf(t).subLabel }}
          </span>
          <span
            v-if="taskOverdueOf(t).isOverdue"
            class="ib-overdue-tag"
            :class="`is-${taskOverdueOf(t).tone}`"
            :title="taskOverdueOf(t).label"
          >
            {{ taskOverdueOf(t).label }}
          </span>
        </div>

        <div v-if="t.readonlyBackend" class="ib-task-acts">
          <span>{{ t.to === 'survey' ? '勘察回传' : t.who }}</span>
        </div>
        <div v-else class="ib-task-acts">
          <button
            v-if="t.status === '待接单'"
            type="button"
            class="ib-pill xs primary"
            @click.stop="emit('task-action', { task: t, action: 'assign' })"
          >
            指派
          </button>
          <button
            v-if="t.status === '待验收'"
            type="button"
            class="ib-pill xs primary"
            @click.stop="emit('task-action', { task: t, action: 'accept' })"
          >
            验收
          </button>
          <button
            v-if="t.status === '待接单' || t.status === '已接单'"
            type="button"
            class="ib-pill xs card-bg"
            @click.stop="emit('task-action', { task: t, action: 'urge' })"
          >
            催办
          </button>
          <button
            v-if="t.status !== '已完成'"
            type="button"
            class="ib-pill xs ghost"
            @click.stop="emit('task-action', { task: t, action: 'reassign' })"
          >
            转派
          </button>
        </div>

        <div v-if="expandedKey === (t.key ?? t.id)" class="ib-task-detail" @click.stop>
          <p class="ib-td-summary">{{ t.title }}</p>
          <div class="ib-td-groups">
            <!-- 站点流向：可点击标签块（Chip）与纯展示标记（Badge）视觉区分，不加下划线 -->
            <div class="ib-td-route" role="group" aria-label="站点与分流去向">
              <button
                v-if="t.stationId"
                type="button"
                class="ib-td-chip is-origin"
                :title="`定位至 ${t.stationName} · ${formatBayLabel(t.bay)}`"
                @click="emit('jump-station', t)"
              >
                <svg class="ib-td-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M7 12.2s4-3.3 4-6.4a4 4 0 1 0-8 0c0 3.1 4 6.4 4 6.4Z" />
                  <circle cx="7" cy="5.8" r="1.4" />
                </svg>
                <span class="ib-td-chip-text">{{ t.stationName }}</span>
                <span class="ib-td-chip-sub">{{ formatBayLabel(t.bay) }}</span>
                <svg class="ib-td-caret" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m4.5 2.8 3.2 3.2-3.2 3.2" />
                </svg>
              </button>
              <span v-else class="ib-td-badge is-muted">
                <svg class="ib-td-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M7 12.2s4-3.3 4-6.4a4 4 0 1 0-8 0c0 3.1 4 6.4 4 6.4Z" />
                  <circle cx="7" cy="5.8" r="1.4" />
                </svg>
                <span>{{ t.stationName }} · {{ formatBayLabel(t.bay) }}（未关联站点）</span>
              </span>

              <span v-if="t.destinationId || t.destination" class="ib-td-arrow" aria-hidden="true" title="分流至目标站">
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 8h10" />
                  <path d="m9.5 4.5 3.5 3.5-3.5 3.5" />
                </svg>
              </span>

              <button
                v-if="t.destinationId"
                type="button"
                class="ib-td-chip is-dest"
                :title="`定位至目标站 ${t.destination}`"
                @click="emit('jump-station', { stationId: t.destinationId })"
              >
                <svg class="ib-td-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" />
                  <circle cx="7" cy="7" r="1.7" />
                  <path d="M7 1.2v1.6M7 11.2v1.6M1.2 7h1.6M11.2 7h1.6" />
                </svg>
                <span class="ib-td-dest-kicker">目标站</span>
                <span class="ib-td-chip-text">{{ t.destination }}</span>
                <svg class="ib-td-caret" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="m4.5 2.8 3.2 3.2-3.2 3.2" />
                </svg>
              </button>
              <span v-else-if="t.destination" class="ib-td-badge is-dest">
                <svg class="ib-td-ico" width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" />
                  <circle cx="7" cy="7" r="1.7" />
                  <path d="M7 1.2v1.6M7 11.2v1.6M1.2 7h1.6M11.2 7h1.6" />
                </svg>
                <span class="ib-td-dest-kicker">目标站</span>
                <span>{{ t.destination }}</span>
              </span>
            </div>

            <!-- 关联回传 / 派单记录 -->
            <div v-if="hasTaskRefs(t)" class="ib-td-refs" role="group" aria-label="关联记录">
              <template v-if="t.source && t.source !== '-'">
                <button
                  v-if="recordIds.has(t.source)"
                  type="button"
                  class="ib-td-chip is-ref"
                  @click="emit('open-record', t.source)"
                >
                  <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3.5 2h4.6L11 4.9V12H3.5V2Z" />
                    <path d="M8 2v3h3M5.3 7.5h3.4M5.3 9.7h2.4" />
                  </svg>
                  <span>{{ t.source === t.id ? '查看原始回传' : `来源 ${t.source}` }}</span>
                  <svg class="ib-td-caret" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m4.5 2.8 3.2 3.2-3.2 3.2" />
                  </svg>
                </button>
                <span v-else-if="t.source !== t.id" class="ib-td-badge">来源 {{ t.source }}</span>
              </template>
              <template v-if="t.reportId && t.reportId !== t.source">
                <button
                  v-if="recordIds.has(t.reportId)"
                  type="button"
                  class="ib-td-chip is-ref"
                  @click="emit('open-record', t.reportId)"
                >
                  <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M3.5 2h4.6L11 4.9V12H3.5V2Z" />
                    <path d="M8 2v3h3M5.3 7.5h3.4M5.3 9.7h2.4" />
                  </svg>
                  <span>派单记录 {{ t.reportId }}</span>
                  <svg class="ib-td-caret" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="m4.5 2.8 3.2 3.2-3.2 3.2" />
                  </svg>
                </button>
                <span v-else class="ib-td-badge">派单记录 {{ t.reportId }}</span>
              </template>
            </div>

            <!-- 纯展示元信息：工单号、推送人、时间节点 -->
            <div class="ib-td-meta">
              <span class="ib-td-id">
                <svg class="ib-td-ico" width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
                  <path d="M4.5 2 3.4 10M8.6 2 7.5 10M2 4.5h8.2M1.8 7.5H10" />
                </svg>
                <span class="ib-td-meta-lbl">工单</span>
                <code>{{ t.id }}</code>
              </span>
              <span v-if="t.operator" class="ib-td-meta-item">
                <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="4.8" r="2.2" />
                  <path d="M2.8 11.8c.6-2 2.2-3 4.2-3s3.6 1 4.2 3" />
                </svg>
                <span class="ib-td-meta-lbl">推送人</span>
                <span>{{ t.operator }}</span>
              </span>
              <span v-if="t.pushedAt" class="ib-td-meta-item">
                <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.9" />
                  <path d="M7 4.4V7l1.8 1.2" />
                </svg>
                <span class="ib-td-meta-lbl">推送</span>
                <span class="ib-td-num">{{ t.pushedAt }}</span>
              </span>
              <span v-if="t.ackedAt" class="ib-td-meta-item">
                <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.9" />
                  <path d="m4.8 7.1 1.5 1.5 2.9-3" />
                </svg>
                <span class="ib-td-meta-lbl">回执</span>
                <span class="ib-td-num">{{ t.ackedAt }}</span>
              </span>
              <span v-if="t.updatedAt" class="ib-td-meta-item">
                <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.9" />
                  <path d="M7 4.4V7l1.8 1.2" />
                </svg>
                <span class="ib-td-meta-lbl">更新</span>
                <span class="ib-td-num">{{ t.updatedAt }}</span>
              </span>
              <span v-if="t.due" class="ib-td-meta-item is-due">
                <svg class="ib-td-ico" width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="2.2" y="3.2" width="9.6" height="8.6" rx="1.6" />
                  <path d="M4.8 2v2.2M9.2 2v2.2M2.2 6.2h9.6" />
                </svg>
                <span class="ib-td-meta-lbl">截止</span>
                <span class="ib-td-num">{{ t.due }}</span>
              </span>
              <span v-if="t.to === 'survey' && t.status === '待验收'" class="ib-td-hint">
                请到选址页验收
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ib-tasks-wrap {
  flex: 1 0 auto;
  display: flex;
  flex-direction: column;
  gap: 13px;
}

.ib-three-stage-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ib-stage-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 560;
  cursor: pointer;
}

.ib-stage-pill:hover {
  border-color: var(--ib-border-strong);
  color: var(--ib-text-primary);
}

.ib-stage-pill.on {
  border-color: var(--ib-accent, #2563eb);
  background: color-mix(in srgb, var(--ib-accent, #2563eb) 10%, var(--ib-surface-card));
  color: var(--ib-accent, #2563eb);
}

.ib-overdue-summary {
  margin-left: auto;
  padding: 3px 9px;
  border-radius: 999px;
  background: rgba(220, 38, 38, 0.11);
  color: #b91c1c;
  font-size: 11.5px;
  font-weight: 650;
}

.ib-overdue-tag {
  display: inline-flex;
  align-items: center;
  margin-top: 3px;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 650;
  white-space: nowrap;
  background: rgba(217, 119, 6, 0.13);
  color: #b45309;
}

.ib-overdue-tag.is-danger {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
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

.ib-tasks-table {
  overflow-x: auto;
  overflow-y: hidden;
}

.ib-task-head,
.ib-task-row {
  display: grid;
  grid-template-columns: minmax(126px, 1fr) minmax(142px, 1.4fr) minmax(82px, 0.72fr) minmax(68px, 0.56fr) minmax(116px, 0.92fr);
  gap: 8px;
  align-items: center;
  padding: 11px 12px;
  font-size: 12.5px;
  border-bottom: 1px solid var(--ib-border-hairline);
}

.ib-task-head {
  padding: 9px 12px;
  font-size: 12px;
  color: var(--ib-text-muted);
  font-weight: 660;
  background: var(--ib-surface-subtle);
}

.ib-task-row {
  cursor: pointer;
  background: var(--ib-surface-card);
  transition: background-color 140ms var(--ib-ease-out);
}

.ib-task-row:last-child {
  border-bottom: 0;
}

.ib-task-row:hover {
  background: var(--ib-scard-hover-bg);
}

.ib-task-row.is-expanded {
  background: var(--ib-surface-card);
  row-gap: 10px;
}

.ib-task-toggle {
  border: 0;
  background: none;
  color: var(--ib-text-secondary);
  padding: 0;
  cursor: pointer;
  font: inherit;
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.ib-task-toggle-hint {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 560;
  color: var(--ib-text-muted);
  white-space: nowrap;
  transition: background-color 140ms var(--ib-ease-out), color 140ms var(--ib-ease-out);
}

.ib-task-toggle-hint svg {
  transition: transform 160ms var(--ib-ease-out);
}

.ib-task-toggle:hover .ib-task-toggle-hint,
.ib-task-row.is-expanded .ib-task-toggle-hint {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-task-row.is-expanded .ib-task-toggle-hint svg {
  transform: rotate(180deg);
}

.ib-task-detail {
  cursor: auto;
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border-radius: var(--ib-radius-inner);
  background: color-mix(in srgb, var(--ib-surface-subtle) 86%, var(--ib-surface-card));
  color: var(--ib-text-secondary);
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.ib-td-summary {
  margin: 0;
  font-size: 13px;
  font-weight: 520;
  color: var(--ib-text-primary);
  white-space: pre-wrap;
}

.ib-td-groups {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 18px;
}

.ib-td-route,
.ib-td-refs {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ib-td-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 28px;
  padding: 4px 8px 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-card);
  color: var(--ib-text-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 580;
  line-height: 1.25;
  text-decoration: none;
  cursor: pointer;
  max-width: 100%;
  transition:
    background-color 140ms var(--ib-ease-out),
    border-color 140ms var(--ib-ease-out),
    color 140ms var(--ib-ease-out);
}

.ib-td-chip:hover {
  border-color: var(--ib-accent-border);
  background: var(--ib-accent-soft);
  color: var(--ib-accent);
  text-decoration: none;
}

.ib-td-chip:focus-visible,
.ib-task-toggle:focus-visible {
  outline: 2px solid var(--ib-accent);
  outline-offset: 2px;
  border-radius: 7px;
}

.ib-td-chip-text {
  min-width: 0;
}

.ib-td-chip-sub {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--ib-surface-subtle);
  color: var(--ib-text-secondary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ib-td-chip:hover .ib-td-chip-sub {
  background: color-mix(in srgb, var(--ib-accent) 14%, transparent);
  color: var(--ib-accent);
}

.ib-td-chip.is-dest {
  border-color: var(--ib-status-ok-border);
  background: var(--ib-status-ok-soft);
  color: var(--ib-on-ok);
}

.ib-td-chip.is-dest:hover {
  border-color: var(--ib-status-ok);
  background: color-mix(in srgb, var(--ib-status-ok) 18%, var(--ib-surface-card));
  color: var(--ib-on-ok);
}

.ib-td-chip.is-ref {
  color: var(--ib-text-secondary);
  font-weight: 540;
}

.ib-td-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 26px;
  padding: 3px 8px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--ib-border-hairline) 48%, transparent);
  color: var(--ib-text-secondary);
  font-size: 12px;
  line-height: 1.25;
}

.ib-td-badge.is-dest {
  background: var(--ib-status-ok-soft);
  color: var(--ib-on-ok);
  font-weight: 560;
}

.ib-td-badge.is-muted {
  color: var(--ib-text-muted);
}

.ib-td-dest-kicker {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--ib-status-ok) 16%, transparent);
  color: var(--ib-on-ok);
  font-size: 12px;
  font-weight: 660;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.ib-td-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ib-status-ok);
  flex: none;
}

.ib-td-ico {
  flex: none;
  opacity: 0.82;
}

.ib-td-caret {
  flex: none;
  opacity: 0.56;
  transition: transform 140ms var(--ib-ease-out), opacity 140ms var(--ib-ease-out);
}

.ib-td-chip:hover .ib-td-caret {
  opacity: 1;
  transform: translateX(1.5px);
}

.ib-td-meta {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--ib-text-secondary);
}

.ib-td-id {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--ib-border-hairline) 55%, transparent);
  color: var(--ib-text-secondary);
}

.ib-td-id code {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  font-weight: 620;
  color: var(--ib-text-primary);
  font-variant-numeric: tabular-nums;
}

.ib-td-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.ib-td-meta-lbl {
  color: var(--ib-text-muted);
}

.ib-td-num {
  font-variant-numeric: tabular-nums;
  color: var(--ib-text-primary);
  font-weight: 540;
}

.ib-td-meta-item.is-due .ib-td-num {
  color: var(--ib-status-warn);
  font-weight: 620;
}

.ib-td-hint {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--ib-status-warn-soft);
  color: var(--ib-on-warn);
  font-size: 12px;
  font-weight: 600;
}

@media (prefers-reduced-motion: reduce) {
  .ib-task-toggle-hint,
  .ib-task-toggle-hint svg,
  .ib-td-chip,
  .ib-td-caret {
    transition: none;
  }
}

.ib-task-ttl {
  font-size: 13.5px;
  font-weight: 720;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-task-st-link {
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--ib-accent);
  font-size: 12.5px;
  font-weight: 620;
  text-align: left;
  max-width: 100%;
  cursor: pointer;
}

.ib-task-st-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-task-st-bay {
  flex: none;
  white-space: nowrap;
}

.ib-task-st-link:hover {
  text-decoration: underline;
}

.ib-task-owner-name {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 640;
  color: var(--ib-text-primary);
  white-space: nowrap;
}

.ib-task-owner-name.is-open {
  color: var(--ib-status-warn);
}

.ib-task-owner-name span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ib-task-cell-status {
  display: flex;
  align-items: center;
  justify-content: flex-start;
}

.ib-right {
  text-align: right;
}

.ib-task-acts {
  display: flex;
  gap: 5px;
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
}

.ib-task-acts :deep(.ib-pill.xs) {
  padding: 0 8px;
}

@container ibstage (max-width: 660px) {
  .ib-task-head,
  .ib-task-row {
    grid-template-columns: minmax(106px, 1.25fr) minmax(90px, 0.95fr) minmax(74px, 0.72fr) minmax(66px, 0.58fr) minmax(102px, 0.86fr);
    gap: 6px;
    padding: 10px 10px;
  }
  .ib-task-acts :deep(.ib-pill.xs) {
    padding: 0 6px;
    font-size: 12px;
  }
}
</style>
