<script setup>
import { computed, reactive, ref, watch } from 'vue'
import {
  cancelCollabDispatch,
  fetchCollabDispatch,
  pushCollabDispatch,
} from '../api/errorReportsApi.js'

const props = defineProps({
  active: {
    type: Boolean,
    default: false,
  },
  existingStations: {
    type: Array,
    default: () => [],
  },
  prefill: {
    type: Object,
    default: null,
  },
  liveReportEvent: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['active-change', 'collab-event'])

const loading = ref(false)
const submitting = ref(false)
const errorMsg = ref('')
const noticeMsg = ref('')
const activeDispatch = ref(null)
const historyList = ref([])

const form = reactive({
  from_station: '何能超充 · 胖东来时代广场',
  to_station: '小鹏超充 · 亨源通世纪广场',
  bay_id: 'D04',
  load_pct: 94,
  wait_min: 22,
  save_min: 16,
  voucher_yuan: 8,
  reason: '当前站点晚高峰负荷过载且存在封锁桩位，建议改道免排队',
  operator: 'PC 调度中心',
})

const stationNameOptions = computed(() => {
  const list = props.existingStations
    .map(st => String(st?.name || '').trim())
    .filter(Boolean)
  const fallback = [
    '何能超充 · 胖东来时代广场',
    '小鹏超充 · 亨源通世纪广场',
    '城发华为超充 · 灞陵公园',
    '特来电 · 许昌万达广场站',
  ]
  return [...new Set([...list.slice(0, 40), ...fallback])]
})

function formatTime(iso) {
  if (!iso) return '—'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 16)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
}

async function loadDispatch({ silent = false } = {}) {
  if (!silent) loading.value = true
  errorMsg.value = ''
  try {
    const data = await fetchCollabDispatch({ limit: 20 })
    activeDispatch.value = data?.active || null
    historyList.value = Array.isArray(data?.history) ? data.history : []
    emit('active-change', Boolean(activeDispatch.value?.active))
  } catch (err) {
    errorMsg.value = err?.message || '读取动态调度状态失败'
  } finally {
    loading.value = false
  }
}

async function handlePushDispatch() {
  if (submitting.value) return
  if (!form.from_station.trim() || !form.to_station.trim()) {
    errorMsg.value = '请填写原站点与推荐改道目标站'
    return
  }
  submitting.value = true
  errorMsg.value = ''
  noticeMsg.value = ''
  try {
    const res = await pushCollabDispatch({
      from_station: form.from_station.trim(),
      to_station: form.to_station.trim(),
      bay_id: form.bay_id.trim(),
      load_pct: Number(form.load_pct) || 92,
      wait_min: Number(form.wait_min) || 20,
      save_min: Number(form.save_min) || 15,
      voucher_yuan: Number(form.voucher_yuan) || 0,
      reason: form.reason.trim(),
      operator: form.operator.trim() || 'PC 调度中心',
    })
    activeDispatch.value = res?.dispatch || null
    emit('active-change', Boolean(activeDispatch.value?.active))
    if (activeDispatch.value) {
      emit('collab-event', { name: 'dispatch.pushed', payload: { dispatch: activeDispatch.value } })
    }
    noticeMsg.value = `已向车主端推送改道调度 ${activeDispatch.value?.ticket_ref || ''}（¥${form.voucher_yuan} 削峰券）`
    await loadDispatch({ silent: true })
  } catch (err) {
    errorMsg.value = err?.message || '下发动态调度失败'
  } finally {
    submitting.value = false
  }
}

async function handleCancelActive() {
  if (submitting.value || !activeDispatch.value?.active) return
  submitting.value = true
  errorMsg.value = ''
  noticeMsg.value = ''
  try {
    const res = await cancelCollabDispatch(activeDispatch.value?.id || null)
    activeDispatch.value = res?.dispatch || null
    emit('active-change', false)
    if (activeDispatch.value) {
      emit('collab-event', { name: 'dispatch.updated', payload: { dispatch: activeDispatch.value } })
    }
    noticeMsg.value = '已撤销当前生效中的改道指令并同步通知移动端'
    await loadDispatch({ silent: true })
  } catch (err) {
    errorMsg.value = err?.message || '撤销调度失败'
  } finally {
    submitting.value = false
  }
}

watch(() => props.prefill, (pf) => {
  if (!pf) return
  if (pf.from_station) form.from_station = pf.from_station
  if (pf.bay_id) form.bay_id = pf.bay_id
  if (pf.reason) form.reason = pf.reason
  if (pf.to_station) {
    form.to_station = pf.to_station
  } else {
    const alt = stationNameOptions.value.find(name => name !== form.from_station)
    if (alt) form.to_station = alt
  }
}, { immediate: true })

watch(() => props.active, (val) => {
  if (val) void loadDispatch()
}, { immediate: true })

watch(() => props.liveReportEvent, (evt) => {
  if (!evt) return
  const { name, payload } = evt
  if (name === 'dispatch.pushed' || name === 'dispatch.acked' || name === 'dispatch.updated') {
    if (payload?.dispatch) {
      activeDispatch.value = payload.dispatch
      emit('active-change', Boolean(payload.dispatch.active))
      if (name === 'dispatch.acked' && payload.dispatch.driver_ack) {
        const actLabel = payload.dispatch.driver_ack.action === 'accepted' ? '已滑块领券改道' : '已忽略本次调度'
        noticeMsg.value = `车主回执到达（${payload.dispatch.driver_ack.driver_id}）：${actLabel}`
      }
    }
    if (props.active) void loadDispatch({ silent: true })
  }
})
</script>

<template>
  <div class="cd-root">
    <div v-if="errorMsg" class="cd-banner is-error" role="alert">{{ errorMsg }}</div>
    <div v-else-if="noticeMsg" class="cd-banner is-ok" role="status">{{ noticeMsg }}</div>

    <!-- 当前生效改道状态横幅 -->
    <section class="cd-live-card" :class="{ 'is-active': activeDispatch?.active }">
      <div class="cd-live-head">
        <div class="cd-live-title">
          <span class="cd-status-dot" :class="activeDispatch?.active ? 'is-on' : 'is-off'"></span>
          <strong>
            {{ activeDispatch?.active ? `生效中改道指令 · ${activeDispatch.ticket_ref}` : '当前无活跃改道调度' }}
          </strong>
          <span v-if="activeDispatch?.voucher_yuan && activeDispatch?.active" class="cd-voucher-pill tnum">
            ¥{{ activeDispatch.voucher_yuan }} 削峰电券
          </span>
        </div>

        <button
          v-if="activeDispatch?.active"
          type="button"
          class="cd-btn is-danger"
          :disabled="submitting"
          @click="handleCancelActive"
        >
          撤销指令
        </button>
      </div>

      <template v-if="activeDispatch?.active">
        <div class="cd-route-line">
          <span class="cd-route-from">{{ activeDispatch.from_station }}</span>
          <span class="cd-route-arrow">→</span>
          <span class="cd-route-to">{{ activeDispatch.to_station }}</span>
          <span v-if="activeDispatch.bay_id" class="cd-bay-tag">{{ activeDispatch.bay_id }} 桩受影响</span>
        </div>
        <div class="cd-live-meta tnum">
          <span>负荷 {{ activeDispatch.load_pct }}% · 原排队 {{ activeDispatch.wait_min }} 分钟 · 改道省 {{ activeDispatch.save_min }} 分钟</span>
          <span>下发于 {{ formatTime(activeDispatch.pushed_at) }} · {{ activeDispatch.operator }}</span>
        </div>
        <div class="cd-ack-strip" :class="activeDispatch.driver_ack ? (activeDispatch.driver_ack.action === 'accepted' ? 'is-ok' : 'is-muted') : 'is-wait'">
          <template v-if="activeDispatch.driver_ack">
            <strong>
              {{ activeDispatch.driver_ack.action === 'accepted' ? '车主已滑动领券改道' : '车主已忽略本次推送' }}
            </strong>
            <span class="tnum">
              账号 {{ activeDispatch.driver_ack.driver_id }} · 回执时间 {{ formatTime(activeDispatch.driver_ack.acked_at) }}
            </span>
          </template>
          <template v-else>
            <strong>等待车主端响应…</strong>
            <span>指令已通过 SSE 毫秒级推送至车主地图顶部弹窗</span>
          </template>
        </div>
      </template>
      <p v-else class="cd-empty-hint">
        可在下方配置原过载/故障站点与推荐分流站，点击「立即推送至车主端」后，已连接手机的地图顶部将实时弹出改道领券条。
      </p>
    </section>

    <div class="cd-grid">
      <!-- 左侧：下发改道表单 -->
      <section class="cd-card" aria-label="向车主推送动态改道">
        <div class="cd-card-head">
          <h4>下发动态改道 &amp; 削峰电券</h4>
          <span>通过 CL-PROTO/1.0 SSE 直达车主端</span>
        </div>

        <datalist id="collab-station-datalist">
          <option v-for="name in stationNameOptions" :key="name" :value="name"></option>
        </datalist>

        <div class="cd-form">
          <label class="cd-field">
            <span>拥堵 / 故障原站</span>
            <input v-model="form.from_station" list="collab-station-datalist" placeholder="选择或输入原站点名称" />
          </label>

          <label class="cd-field">
            <span>推荐分流目标站</span>
            <input v-model="form.to_station" list="collab-station-datalist" placeholder="选择或输入空闲目标站" />
          </label>

          <div class="cd-field-row tnum">
            <label class="cd-field">
              <span>关联枪位</span>
              <input v-model="form.bay_id" placeholder="如 D04" />
            </label>
            <label class="cd-field">
              <span>原站负荷 (%)</span>
              <input v-model.number="form.load_pct" type="number" min="10" max="100" />
            </label>
            <label class="cd-field">
              <span>原排队 (分)</span>
              <input v-model.number="form.wait_min" type="number" min="0" max="120" />
            </label>
          </div>

          <div class="cd-field-row tnum">
            <label class="cd-field">
              <span>改道省时 (分)</span>
              <input v-model.number="form.save_min" type="number" min="1" max="90" />
            </label>
            <label class="cd-field">
              <span>削峰券 (元)</span>
              <input v-model.number="form.voucher_yuan" type="number" min="0" max="50" />
            </label>
            <label class="cd-field">
              <span>调度席位</span>
              <input v-model="form.operator" placeholder="PC 调度中心" />
            </label>
          </div>

          <label class="cd-field">
            <span>调度原因说明（显示在手机弹窗正文）</span>
            <textarea v-model="form.reason" rows="2" placeholder="说明站点故障或高峰排队情况"></textarea>
          </label>

          <div class="cd-form-foot">
            <button type="button" class="cd-btn is-primary" :disabled="submitting" @click="handlePushDispatch">
              {{ submitting ? '推送中…' : '立即推送至车主端' }}
            </button>
          </div>
        </div>
      </section>

      <!-- 右侧：历史调度与车主回执流水 -->
      <section class="cd-card" aria-label="调度历史与车主回执">
        <div class="cd-card-head">
          <h4>调度与车主回执流水</h4>
          <span class="tnum">最近 {{ historyList.length }} 条</span>
        </div>

        <div v-if="loading" class="cd-empty">正在读取调度流水…</div>
        <div v-else-if="historyList.length === 0" class="cd-empty">暂无历史调度记录。</div>
        <div v-else class="cd-history-list">
          <article v-for="item in historyList" :key="item.id" class="cd-hist-item">
            <div class="cd-hist-top">
              <strong class="tnum">{{ item.ticket_ref }}</strong>
              <span
                class="cd-pill"
                :class="item.driver_ack?.action === 'accepted' ? 'is-ok' : (item.active ? 'is-blue' : 'is-muted')"
              >
                {{
                  item.driver_ack?.action === 'accepted'
                    ? '已领券改道'
                    : item.driver_ack?.action === 'dismissed'
                      ? '车主忽略'
                      : item.active
                        ? '待响应'
                        : '已结束'
                }}
              </span>
            </div>
            <div class="cd-hist-route">{{ item.from_station }} → {{ item.to_station }}</div>
            <div class="cd-hist-meta tnum">
              <span>省 {{ item.save_min }} 分 · ¥{{ item.voucher_yuan }} 券 · {{ item.operator }}</span>
              <span>{{ formatTime(item.pushed_at) }}</span>
            </div>
          </article>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.cd-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cd-banner {
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 11.5px;
  font-weight: 500;
}

.cd-banner.is-ok {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}

.cd-banner.is-error {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid #fecaca;
}

.cd-live-card {
  background: #f8fafc;
  border: 1px solid #dce6f5;
  border-radius: 14px;
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cd-live-card.is-active {
  background: #f0f7ff;
  border-color: #93c5fd;
}

.cd-live-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.cd-live-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: #0f172a;
}

.cd-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
}

.cd-status-dot.is-on {
  background: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.18);
}

.cd-status-dot.is-off {
  background: #94a3b8;
}

.cd-voucher-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: #fff7ed;
  color: #c2410c;
  border: 1px solid rgba(234, 88, 12, 0.22);
  font-size: 11px;
  font-weight: 700;
}

.cd-route-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 700;
}

.cd-route-from {
  color: #dc2626;
}

.cd-route-arrow {
  color: #64748b;
}

.cd-route-to {
  color: #059669;
}

.cd-bay-tag {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  color: #334155;
}

.cd-live-meta {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11.5px;
  color: #475569;
}

.cd-ack-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 10px;
  font-size: 11.5px;
}

.cd-ack-strip.is-ok {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid #a7f3d0;
}

.cd-ack-strip.is-wait {
  background: #ffffff;
  color: #1d4ed8;
  border: 1px dashed #93c5fd;
}

.cd-ack-strip.is-muted {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #cbd5e1;
}

.cd-empty-hint {
  margin: 0;
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.5;
}

.cd-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 12px;
}

@media (max-width: 900px) {
  .cd-grid {
    grid-template-columns: 1fr;
  }
}

.cd-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cd-card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.cd-card-head h4 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
}

.cd-card-head span {
  font-size: 11px;
  color: #64748b;
}

.cd-form {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.cd-field-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.cd-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cd-field span {
  font-size: 11px;
  font-weight: 600;
  color: #475569;
}

.cd-field input,
.cd-field textarea {
  width: 100%;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #f8fafc;
  padding: 7px 9px;
  font-size: 12px;
  color: #0f172a;
  font-family: inherit;
}

.cd-field input:focus,
.cd-field textarea:focus {
  outline: none;
  border-color: #2563eb;
  background: #ffffff;
}

.cd-form-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 2px;
}

.cd-btn {
  height: 33px;
  padding: 0 14px;
  border-radius: 8px;
  border: 1px solid #dbe5f4;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.cd-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}

.cd-btn.is-primary:hover:not(:disabled) {
  background: #1d4ed8;
}

.cd-btn.is-danger {
  color: #dc2626;
  border-color: #fecaca;
}

.cd-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.cd-history-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 340px;
  overflow-y: auto;
}

.cd-hist-item {
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 9px 11px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cd-hist-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.cd-hist-route {
  font-size: 12px;
  font-weight: 600;
  color: #0f172a;
}

.cd-hist-meta {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: #64748b;
}

.cd-pill {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
}

.cd-pill.is-ok {
  background: #ecfdf5;
  color: #059669;
}

.cd-pill.is-blue {
  background: #eff6ff;
  color: #1d4ed8;
}

.cd-pill.is-muted {
  background: #e2e8f0;
  color: #475569;
}

.cd-empty {
  padding: 28px 12px;
  text-align: center;
  font-size: 12px;
  color: #64748b;
}
</style>
