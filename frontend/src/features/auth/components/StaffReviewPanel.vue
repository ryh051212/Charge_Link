<script setup>
import { computed, inject, onMounted, ref } from 'vue'
import { STAFF_STATUS } from '../../service/composables/useStaffRoster.js'

const props = defineProps({ searchQuery: { type: String, default: '' } })
const roster = inject('collabStaff')
const roles = [
  { key: 'survey', label: '勘察', title: '勘察人员' },
  { key: 'ops', label: '运维', title: '运维人员' },
]
const role = ref('all')
const status = ref('pending')
const notes = ref({})
const error = ref('')
const submitting = ref(false)
const busy = computed(() => submitting.value || Boolean(roster.reviewingId))
const reviewDisabled = computed(() => busy.value || roster.staffLoading || Boolean(roster.staffError))

const matches = computed(() => {
  const query = props.searchQuery.trim().toLowerCase()
  if (!query) return roster.staffList
  return roster.staffList.filter(person => {
    const roleNames = person.role === 'survey' ? ['勘察', '勘探'] : ['运维']
    return [person.display_name, `@${person.username}`, person.team, ...roleNames]
      .some(value => value?.toLowerCase().includes(query))
  })
})

// 两组计数分别保留另一维筛选，切换角色或状态前即可看到命中人数。
const statusCounts = computed(() => {
  const counts = { pending: 0, active: 0, disabled: 0, rejected: 0 }
  for (const person of matches.value) {
    if (role.value !== 'all' && person.role !== role.value) continue
    if (Object.hasOwn(counts, person.status)) counts[person.status]++
  }
  return counts
})
const groups = computed(() => roles.map(item => ({
  ...item,
  people: matches.value.filter(person => person.status === status.value && person.role === item.key),
})))
const visibleGroups = computed(() => groups.value.filter(group => role.value === 'all' || role.value === group.key))
const total = computed(() => groups.value.reduce((sum, group) => sum + group.people.length, 0))

function registeredAt(value) {
  const date = new Date(value)
  if (!value || !Number.isFinite(date.getTime())) return '未知'
  return date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
}

async function refresh() {
  error.value = ''
  try {
    await roster.refresh()
  } catch (err) {
    error.value = err.message || '名单加载失败，请重试。'
  }
}

async function review(id, nextStatus) {
  if (reviewDisabled.value) return
  submitting.value = true
  error.value = ''
  try {
    await roster.review(id, nextStatus, notes.value[id]?.trim() || '')
    delete notes.value[id]
  } catch (err) {
    error.value = err.message || '审核失败，请刷新后重试。'
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  if (!roster.staffLoading) void refresh()
})
</script>

<template>
  <section class="staff-panel" aria-label="外业人员审核">
    <header>
      <h2>外业人员审核</h2>
      <button type="button" :disabled="roster.staffLoading || busy" @click="refresh">
        {{ roster.staffLoading ? '刷新中…' : '刷新名单' }}
      </button>
    </header>
    <div class="filters">
      <div role="group" aria-label="人员角色">
        <button type="button" :aria-pressed="role === 'all'" @click="role = 'all'">全部 <b>{{ total }}</b></button>
        <button v-for="group in groups" :key="group.key" type="button" :aria-pressed="role === group.key"
          @click="role = group.key">{{ group.label }} <b>{{ group.people.length }}</b></button>
      </div>
      <div role="group" aria-label="审核状态">
        <button v-for="(label, key) in STAFF_STATUS" :key="key" type="button" :aria-pressed="status === key"
          @click="status = key">{{ label }} <b>{{ statusCounts[key] }}</b></button>
      </div>
    </div>
    <p v-if="roster.staffError || error" role="alert">{{ roster.staffError || error }}</p>
    <p v-if="roster.staffLoading && !roster.staffList.length" role="status">正在加载人员…</p>
    <template v-else>
      <section v-for="group in visibleGroups" :key="group.key" class="staff-group" :class="group.key" :aria-label="group.title">
        <h3>{{ group.title }} <span>{{ group.people.length }} 人</span></h3>
        <p v-if="!group.people.length && !roster.staffError" class="empty" role="status">
          {{ props.searchQuery.trim() ? '没有匹配搜索条件的' : '暂无' }}{{ STAFF_STATUS[status] }}{{ group.title }}
        </p>
        <article v-for="person in group.people" :key="person.staff_id">
          <div class="identity">
            <strong>{{ person.display_name || person.username }}</strong> <span>@{{ person.username }}</span>
            <p>{{ person.team || '未分组' }} · 注册于 {{ registeredAt(person.created_at) }}</p>
            <p v-if="person.review_note">审核备注：{{ person.review_note }}</p>
          </div>
          <fieldset :disabled="reviewDisabled" :aria-label="`${person.username} 审核操作`">
            <input v-model="notes[person.staff_id]" maxlength="200" :aria-label="`${person.username} 审核备注`" placeholder="审核备注（选填）" />
            <template v-if="person.status === 'pending'">
              <button type="button" class="danger" @click="review(person.staff_id, 'rejected')">驳回</button>
              <button type="button" class="primary" @click="review(person.staff_id, 'active')">确认接纳</button>
            </template>
            <button v-else-if="person.status === 'active'" type="button" class="danger" @click="review(person.staff_id, 'disabled')">停用</button>
            <button v-else type="button" class="primary" @click="review(person.staff_id, 'active')">重新启用</button>
          </fieldset>
        </article>
      </section>
    </template>
  </section>
</template>

<style scoped>
.staff-panel {
  --staff-tint: #e3edff;
  --survey: #047857;
  --ops: #1d4ed8;
  font-size: 13px;
  color: var(--cw-ink-2);
  font-variant-numeric: tabular-nums;
}
:global(:root[data-theme="dark"] .staff-panel) {
  --staff-tint: #203758;
  --survey: #5ee3bf;
  --ops: #93c5fd;
}
header, .filters, [role="group"], h3, article, fieldset { display: flex; align-items: center; gap: 8px; }
header, .filters, article { justify-content: space-between; flex-wrap: wrap; }
h2, h3, strong { margin: 0; color: var(--cw-ink-1); }
h2 { font-size: 18px; }
h3, strong { font-size: 15px; }
.filters { margin: 14px 0 18px; }
[role="group"] { gap: 2px; padding: 3px; border: 1px solid var(--cw-glass-border); border-radius: 12px; background: var(--cw-glass-bg); }
[role="group"] button { background: transparent; border-color: transparent; padding: 6px 10px; }
[role="group"] b { margin-left: 3px; }
button[aria-pressed="true"] { color: var(--cw-blue-deep); background: var(--staff-tint); font-weight: 600; }
.staff-group + .staff-group { margin-top: 22px; }
.survey { --role: var(--survey); }
.ops { --role: var(--ops); }
h3 { margin-bottom: 10px; }
h3::before { content: ''; width: 4px; height: 16px; border-radius: 2px; background: var(--role); }
h3 span { color: var(--role); font-size: 12px; }
article, .empty { padding: 14px 16px; border: 1px solid var(--cw-glass-border); border-radius: 14px; background: var(--cw-glass-bg); }
article + article { margin-top: 8px; }
.identity { flex: 1; min-width: 190px; overflow-wrap: anywhere; }
.identity span, p { color: var(--cw-ink-3); font-size: 12px; }
p { margin: 5px 0 0; }
.empty { text-align: center; padding: 24px; }
[role="alert"], .danger { color: var(--cw-danger); }
[role="alert"] { margin-bottom: 14px; }
fieldset { border: 0; margin: 0; padding: 0; }
input, button { color: inherit; background: var(--cw-glass-bg); font: inherit; border: 1px solid var(--cw-glass-border); border-radius: 9px; padding: 8px 12px; }
input { width: 166px; }
input::placeholder { color: var(--cw-ink-3); }
button { cursor: pointer; white-space: nowrap; }
.primary { color: #fff; background: #2359c7; border-color: transparent; }
button:hover:not(:disabled) { border-color: currentColor; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--cw-blue); outline-offset: 2px; }
:disabled { opacity: .55; cursor: not-allowed; }
</style>
