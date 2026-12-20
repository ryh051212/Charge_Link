<script setup>
import { computed, inject, watch } from 'vue'
import { STAFF_ROLE } from '../../service/composables/useStaffRoster.js'

const emit = defineEmits(['open-staff'])
const props = defineProps({ role: { type: String, required: true }, disabled: Boolean, inProfile: Boolean })
const staffId = defineModel({ type: String, required: true })
const roster = inject('collabStaff')
const people = computed(() => props.role === 'survey' ? roster.activeSurveyStaff : roster.activeOpsStaff)
const pending = computed(() => roster.staffList.filter(p => p.role === props.role && p.status === 'pending').length)
watch(people, list => {
  if (staffId.value && !list.some(p => p.staff_id === staffId.value)) staffId.value = ''
}, { immediate: true })
</script>

<template>
  <div class="staff-picker" aria-live="polite">
    <template v-if="roster.staffError">
      <span>{{ roster.staffError }}</span>
      <button type="button" @click="roster.refresh">重试</button>
    </template>
    <select v-else-if="people.length" v-model="staffId" :disabled="disabled" :aria-label="'选择' + STAFF_ROLE[role] + '人员'">
      <option value="" disabled>请选择{{ STAFF_ROLE[role] }}人员</option>
      <option v-for="p in people" :key="p.staff_id" :value="p.staff_id">
        {{ p.display_name }} · @{{ p.username }}{{ p.team ? ' · ' + p.team : '' }}
      </option>
    </select>
    <span v-else-if="roster.staffLoading">正在加载人员…</span>
    <template v-else>
      <span v-if="pending">{{ pending }} 位{{ STAFF_ROLE[role] }}人员待确认</span>
      <span v-else-if="roster.staffList.some(p => p.role === role)">暂无已启用的{{ STAFF_ROLE[role] }}人员</span>
      <span v-else>暂无已注册的{{ STAFF_ROLE[role] }}人员</span>
      <button type="button" @click="inProfile ? emit('open-staff') : roster.openStaffReview()">前往确认</button>
    </template>
  </div>
</template>

<style scoped>
.staff-picker { display: flex; align-items: center; gap: 10px; font-size: 13px; min-height: 34px; }
select, button {
  padding: 7px 10px;
  border-radius: 9px;
  font: inherit;
  color: inherit;
  cursor: pointer;
  background: rgba(125, 145, 178, .08);
  border: 1px solid rgba(125, 145, 178, .42);
}
select { width: 100%; min-width: 0; }
option { background: Canvas; color: CanvasText; }
button { white-space: nowrap; }
button:hover, select:hover { border-color: #5285e9; }
</style>
