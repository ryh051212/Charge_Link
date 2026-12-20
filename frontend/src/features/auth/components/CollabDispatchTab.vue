<script setup>
import { ref, watch } from 'vue'
import { fetchCollabDispatch, cancelCollabDispatch } from '../api/errorReportsApi.js'
import { choiceLabels } from '../../inbox/models/arrivalDecision.js'

const props = defineProps({ active: Boolean, liveReportEvent: Object })
const emit = defineEmits(['active-change'])
const rows = ref([])
const error = ref('')
const pending = ref(false)
const revision = ref(0)

watch([() => props.active, () => props.liveReportEvent, revision], async ([active], _, cleanup) => {
  if (!active) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  try {
    const res = await fetchCollabDispatch({ limit: 100, signal: controller.signal })
    if (controller.signal.aborted) return
    rows.value = res.history
    error.value = ''
    emit('active-change', rows.value.some(d => d.active))
  } catch (err) {
    if (!controller.signal.aborted) error.value = err.message || '记录加载失败'
  }
}, { immediate: true })

async function cancel(id) {
  pending.value = true
  try {
    await cancelCollabDispatch(id)
    revision.value++
  } catch (err) {
    error.value = err.message || '撤销失败'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <section class="dispatch-list" aria-label="到站决策记录">
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!rows.length">暂无推送记录</p>
    <article v-for="row in rows" :key="row.id">
      <div>
        <b>{{ row.from_station }} · {{ row.bay_id }} {{ row.decision_payload?.transfer ? ' → ' + row.to_station : '' }}</b>
        <div>{{ row.linked_task_id || row.ticket_ref }} · {{ new Date(row.pushed_at).toLocaleString() }}</div>
      </div>
      <span v-if="row.dispatch_kind === 'REROUTE'">历史引导 · {{ row.to_station }}</span>
      <span v-else>{{ choiceLabels[row.chosen_option] || (row.active ? '已发送' : '已结束') }}</span>
      <button v-if="row.active && row.dispatch_kind !== 'REROUTE'" class="cp-mini-btn" :disabled="pending" @click="cancel(row.id)">撤销</button>
    </article>
  </section>
</template>

<style scoped>
.dispatch-list { min-height:0; overflow:auto; padding:16px }
article { display:flex; gap:16px; justify-content:space-between; align-items:center; padding:14px 0; border-bottom:1px solid #85949b50 }
article>div { flex:1; line-height:1.7 }
</style>
