<script setup>
import { computed, inject, onMounted, ref } from 'vue'
import { STAFF_ROLE, STAFF_STATUS } from '../../service/composables/useStaffRoster.js'

const props = defineProps({ searchQuery: { type: String, default: '' } })
const roster = inject('collabStaff')
const filter = ref('pending')
const error = ref('')
const notes = ref({})
const visible = computed(() => {
  const query = props.searchQuery.trim().toLowerCase()
  return roster.staffList.filter(person => person.status === filter.value &&
    [person.username, person.display_name, person.team, STAFF_ROLE[person.role]]
      .some(value => value?.toLowerCase().includes(query)))
})

async function review(id, status) {
  error.value = ''
  try {
    await roster.review(id, status, notes.value[id]?.trim() || '')
    delete notes.value[id]
  } catch (err) {
    error.value = err.message || '审核失败，请刷新后重试'
  }
}

onMounted(() => {
  if (!roster.staffLoading) void roster.refresh()
})
</script>

<template>
  <section class="staff-panel" aria-label="外业人员">
    <div class="staff-bar">
      <button v-for="(label, key) in STAFF_STATUS" :key="key" type="button"
        :aria-pressed="filter === key" @click="filter = key; error = ''">
        {{ label }} · {{ roster.staffList.filter(p => p.status === key).length }}
      </button>
      <button type="button" class="refresh" :disabled="roster.staffLoading" @click="roster.refresh">
        {{ roster.staffLoading ? '刷新中…' : '刷新名单' }}
      </button>
    </div>
    <p v-if="roster.staffError || error" role="alert">{{ roster.staffError || error }}</p>
    <p v-else-if="!visible.length" role="status">
      {{ roster.staffLoading ? '正在加载人员…' : '没有符合条件的' + STAFF_STATUS[filter] + '人员' }}
    </p>
    <article v-for="p in visible" :key="p.staff_id">
      <div>
        <strong>{{ p.display_name }}</strong> · @{{ p.username }}
        <p>{{ STAFF_ROLE[p.role] }} · {{ p.team || '未分组' }} · 注册于 {{ new Date(p.created_at).toLocaleString('zh-CN') }}</p>
        <p v-if="p.review_note">审核备注：{{ p.review_note }}</p>
      </div>
      <div class="actions">
        <input v-model="notes[p.staff_id]" maxlength="200" :aria-label="p.username + ' 审核备注'" placeholder="审核备注（选填）" />
        <fieldset :disabled="Boolean(roster.reviewingId || roster.staffError)">
          <template v-if="p.status === 'pending'">
            <button type="button" @click="review(p.staff_id, 'rejected')">驳回</button>
            <button type="button" class="primary" @click="review(p.staff_id, 'active')">确认接纳</button>
          </template>
          <button v-else-if="p.status === 'active'" type="button" @click="review(p.staff_id, 'disabled')">停用</button>
          <button v-else type="button" @click="review(p.staff_id, 'active')">重新启用</button>
        </fieldset>
      </div>
    </article>
  </section>
</template>

<style scoped>
.staff-panel { font-size: 13px; color: var(--cw-ink-2); }
.staff-bar, article, .actions, fieldset { display: flex; align-items: center; gap: 8px; }
.staff-bar { margin-bottom: 18px; }
.refresh { margin-left: auto; }
article {
  justify-content: space-between;
  padding: 16px;
  margin-bottom: 10px;
  border-radius: 14px;
  border: 1px solid var(--cw-glass-border);
  background: var(--cw-glass-bg);
  overflow-wrap: anywhere;
}
strong { color: var(--cw-ink-1); font-size: 15px; }
p { margin: 6px 0 0; color: var(--cw-ink-3); }
[role="alert"] { color: var(--cw-danger); margin-bottom: 12px; }
fieldset { border: 0; margin: 0; padding: 0; }
input, button {
  font: inherit;
  border: 1px solid var(--cw-glass-border);
  border-radius: 10px;
  background: transparent;
  color: inherit;
  padding: 8px 12px;
}
input { width: 148px; }
button { cursor: pointer; white-space: nowrap; }
button:hover { border-color: var(--cw-blue); }
button[aria-pressed="true"], .primary { background: var(--cw-blue-deep); color: white; }
button:disabled { opacity: .55; cursor: wait; }
</style>
