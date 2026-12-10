<script setup>
import { computed } from 'vue'
import {
  INBOX_ROLES,
  INBOX_TASK_STATUS_DOT,
} from '../models/stationInboxModel.js'
import InboxPageScopeSelect from './InboxPageScopeSelect.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'

// 模块三：协同工单（v13 5 列定宽严齐：工单事项 | 站点·枪位 | 责任与时限 | 状态 | 操作）

const props = defineProps({
  tasks: {
    type: Array,
    default: () => [],
  },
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
  'go-triage',
  'reset',
])

const scopeOptions = computed(() => [
  { value: 'all', label: `全部工单 (${props.taskStats.total ?? 0})` },
  { value: 'open', label: `未闭环 (${props.taskStats.open ?? 0})` },
  { value: '待接单', label: '待接单' },
  { value: '待验收', label: '待验收' },
  { value: '已完成', label: '已闭环' },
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
      isFiltered: false,
      title: '当前暂无协同工单',
      desc: '还没有需要值班跟踪的派单任务，可先处理移动端回传单发起派单。',
      primaryLabel: '去处理回传单',
      primaryAction: 'triage',
      secondaryLabel: '',
    }
  }
  if (roleKey !== 'all' && statusKey !== 'all') {
    return {
      isFiltered: true,
      title: '当前筛选下无匹配工单',
      desc: `共有 ${total} 条工单，已按右侧「${roleName}」和「${scopeLabel}」同时过滤。`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '重置全部筛选',
    }
  }
  if (roleKey !== 'all') {
    return {
      isFiltered: true,
      title: `「${roleName}」名下暂无工单`,
      desc: `当前共有 ${total} 条工单归属其他角色，清除右侧角色筛选可查看全部。`,
      primaryLabel: `清除「${roleName}」筛选`,
      primaryAction: 'clear-role',
      secondaryLabel: '',
    }
  }
  return {
    isFiltered: true,
    title: `「${scopeLabel}」下暂无工单`,
    desc: `当前共有 ${total} 条工单处于其他流转阶段，切换为全部即可查看。`,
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

    <section class="ib-panel-box ib-tasks-table">
      <div class="ib-task-head">
        <span>工单事项</span>
        <span>站点 · 枪位</span>
        <span>责任与时限</span>
        <span>状态</span>
        <span class="ib-right">操作</span>
      </div>

      <div v-if="props.tasks.length === 0" class="ib-empty">
        <span class="ib-empty-ico" aria-hidden="true">
          <svg v-if="emptyStateMeta.isFiltered" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2.5 4h13l-5 5.6v4.2l-3 1.4V9.6L2.5 4Z" />
          </svg>
          <svg v-else width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3.5" y="3" width="11" height="12.5" rx="2" />
            <path d="M6.5 6.5h5M6.5 9.5h5M6.5 12.5h3" />
          </svg>
        </span>
        <strong class="ib-empty-title">{{ emptyStateMeta.title }}</strong>
        <span class="ib-empty-desc">{{ emptyStateMeta.desc }}</span>
        <div class="ib-empty-acts">
          <button type="button" class="ib-pill xs primary" @click="handleEmptyPrimary">
            {{ emptyStateMeta.primaryLabel }}
          </button>
          <button
            v-if="emptyStateMeta.secondaryLabel"
            type="button"
            class="ib-pill xs card-bg"
            @click="emit('reset')"
          >
            {{ emptyStateMeta.secondaryLabel }}
          </button>
        </div>
      </div>

      <div
        v-for="t in props.tasks"
        :key="t.id"
        class="ib-task-row"
        :class="{ 'is-flash-confirm': props.flashConfirmId === t.id }"
      >
        <div class="ib-task-cell-main">
          <span class="ib-task-ttl">{{ t.title }}</span>
          <span class="ib-task-sub-meta">{{ t.id }} · 来源 {{ t.source }}</span>
        </div>

        <button
          v-if="t.stationId"
          type="button"
          class="ib-task-st-link"
          :title="`${t.stationName} · ${t.bay}${/^\d+$/.test(String(t.bay)) ? ' 枪' : ''}`"
          @click="emit('jump-station', { stationId: t.stationId, bayNo: /^\d+$/.test(String(t.bay)) ? String(t.bay).padStart(2, '0') : null })"
        >
          <span class="ib-task-st-name">{{ t.stationName }}</span>
          <span class="ib-task-st-bay">· {{ t.bay }}{{ /^\d+$/.test(String(t.bay)) ? ' 枪' : '' }}</span>
        </button>
        <span v-else class="ib-task-sub-meta">{{ t.stationName }} · {{ t.bay }}</span>

        <div class="ib-task-cell-owner">
          <span class="ib-task-owner-name" :class="{ 'is-open': t.who === '待指派' }">
            <InboxRoleIcon :role="t.to" :size="12" />
            <span>{{ t.who }}</span>
          </span>
          <span class="ib-task-due-sub">截止 {{ t.due }}</span>
        </div>

        <div class="ib-task-cell-status">
          <span class="ib-tag">
            <i class="ib-dot" :class="INBOX_TASK_STATUS_DOT[t.status] || ''"></i>
            {{ t.status }}
          </span>
        </div>

        <div class="ib-task-acts">
          <button
            v-if="t.status === '待接单'"
            type="button"
            class="ib-pill xs primary"
            @click="emit('task-action', { task: t, action: 'assign' })"
          >
            指派
          </button>
          <button
            v-if="t.status === '待验收'"
            type="button"
            class="ib-pill xs primary"
            @click="emit('task-action', { task: t, action: 'accept' })"
          >
            验收
          </button>
          <button
            v-if="t.status === '待接单' || t.status === '已接单'"
            type="button"
            class="ib-pill xs card-bg"
            @click="emit('task-action', { task: t, action: 'urge' })"
          >
            催办
          </button>
          <button
            v-if="t.status !== '已完成'"
            type="button"
            class="ib-pill xs ghost"
            @click="emit('task-action', { task: t, action: 'reassign' })"
          >
            转派
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ib-tasks-wrap {
  display: flex;
  flex-direction: column;
  gap: 13px;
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
  grid-template-columns: minmax(126px, 1.4fr) minmax(104px, 1fr) minmax(82px, 0.72fr) minmax(68px, 0.56fr) minmax(116px, 0.92fr);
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
  background: var(--ib-surface-card);
  transition: background-color 140ms var(--ib-ease-out);
}

.ib-task-row:last-child {
  border-bottom: 0;
}

.ib-task-row:hover {
  background: var(--ib-scard-hover-bg);
}

.ib-task-cell-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ib-task-ttl {
  font-size: 13.5px;
  font-weight: 720;
  color: var(--ib-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ib-task-sub-meta {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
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

.ib-task-cell-owner {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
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

.ib-task-due-sub {
  font-family: var(--ib-font-mono);
  font-size: 12px;
  color: var(--ib-text-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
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
  flex-wrap: nowrap;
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
