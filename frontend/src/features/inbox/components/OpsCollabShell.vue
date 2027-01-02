<script setup>
import { computed, inject, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue'
import { resolveStationRoadAnnotation } from '../../service/models/serviceRoadNetwork.js'
import { useStationInboxState } from '../composables/useStationInboxState.js'
import { choiceLabels } from '../models/arrivalDecision.js'
import ArrivalDecisionDialog from './ArrivalDecisionDialog.vue'
import StationInboxWorkspace from './StationInboxWorkspace.vue'

const props = defineProps({
  workspace: Boolean,
  serviceMapContext: { type: Object, required: true },
  collabStateFactory: { type: Function, required: true },
  dayType: String,
  timePeriod: String,
  analysisHour: Number,
  liveTrafficFactorInfo: Object,
  isDarkTheme: Boolean,
  sseConnected: Boolean,
  arrivalReport: Object,
  ticket: String,
})
const emit = defineEmits([
  'synced', 'ticket-opened', 'close-arrival', 'focus-station', 'select-bay', 'toggle-theme', 'select-app-tab', 'jump-to-siting',
])
const { serviceMapContext, dayType, timePeriod, analysisHour, liveTrafficFactorInfo } = toRefs(props)
const networkStations = computed(() => serviceMapContext.value.stations || [])
const reliability = inject('stationReliability')
const staffProxy = inject('collabStaff')
const {
  roster,
  lastSyncedAt: collabSyncedAt,
  openFaultReports: collabOpenFaultReports,
  resolvedFaultReports: collabResolvedFaultReports,
  activeDispatch: collabActiveDispatch,
  dispatchHistory: collabDispatchHistory,
  fieldSurveys: collabFieldSurveys,
  bayLocks: collabBayLocks,
  refreshCollabState,
  clearCollabState,
  applyLiveCollabEvent,
} = props.collabStateFactory(staffProxy.openStaffReview)

const collabMapOverlayPayload = computed(() => ({
  openFaultReports: collabOpenFaultReports.value,
  activeDispatch: collabActiveDispatch.value,
  bayLocks: collabBayLocks.value,
  fieldSurveys: collabFieldSurveys.value,
}))

const inboxState = useStationInboxState({
  roster,
  stations: networkStations,
  reliability,
  dayType,
  timePeriod,
  activeHour: analysisHour,
  openFaultReports: collabOpenFaultReports,
  resolvedFaultReports: collabResolvedFaultReports,
  dispatchHistory: collabDispatchHistory,
  fieldSurveys: collabFieldSurveys,
  bayLocks: collabBayLocks,
  voronoiPayload: computed(() => serviceMapContext.value.voronoiPayload || null),
  onCollabRefresh: () => void refreshCollabState(),
  onFocusStation: station => emit('focus-station', station),
  onSelect3DBay: bay => emit('select-bay', bay),
})

const arrivalOptions = computed(() => {
  const annotations = serviceMapContext.value.stationRoadAnnotations
  const day = dayType.value
  const period = timePeriod.value
  return {
    history: collabDispatchHistory.value,
    scores: reliability.scores.value,
    historyStatus: reliability.status.value,
    traffic: liveTrafficFactorInfo.value,
    speedFor: id => resolveStationRoadAnnotation(id, annotations, day, period)?.nearbyAvgSpeedKmh,
  }
})

function arrivalSent() {
  emit('close-arrival')
  if (!props.workspace) return
  inboxState.showToast('到站方案已发送')
  void refreshCollabState()
}

const liveMobileAlert = ref(null)
let liveMobileAlertTimer = null

function clearLiveMobileAlertTimer() {
  if (liveMobileAlertTimer !== null) {
    window.clearTimeout(liveMobileAlertTimer)
    liveMobileAlertTimer = null
  }
}

function dismissLiveMobileAlert() {
  clearLiveMobileAlertTimer()
  liveMobileAlert.value = null
}

function scheduleLiveMobileAlertHide() {
  clearLiveMobileAlertTimer()
  liveMobileAlertTimer = window.setTimeout(() => {
    liveMobileAlert.value = null
    liveMobileAlertTimer = null
  }, 8000)
}

let chime = null
function stopChime() {
  chime?.close().catch(() => {})
  chime = null
}

function playMobileArrivalChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext
    if (!AudioCtx) return
    stopChime()
    const ctx = new AudioCtx()
    chime = ctx
    const now = ctx.currentTime
    ;[880, 1174.66].forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.09)
      gain.gain.setValueAtTime(0.0001, now + idx * 0.09)
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.09 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.09 + 0.24)
      osc.connect(gain)
      gain.connect(ctx.destination)
      if (idx === 1) osc.onended = () => { if (chime === ctx) stopChime() }
      osc.start(now + idx * 0.09)
      osc.stop(now + idx * 0.09 + 0.26)
    })
  } catch {
    stopChime()
    // 浏览器自动播放策略限制时静默降级，仅展示视觉提醒条
  }
}

function buildLiveMobileAlertPayload(evt) {
  if (!evt || !evt.name) return null
  const { name, payload } = evt
  const timeText = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

  if (name === 'staff.registered' && payload?.staff) {
    const person = payload.staff
    const roleLabel = person.role === 'survey' ? '勘探' : '运维'
    return {
      id: `${Date.now()}-${person.staff_id ?? ''}`,
      kind: 'staff',
      recId: person.staff_id || '',
      tone: 'warn',
      badge: '新外业注册',
      title: `${person.display_name || person.username} · ${roleLabel}`,
      detail: `@${person.username}${person.team ? ` · ${person.team}` : ''} 等待 PC 端确认后可接单`,
      time: timeText,
    }
  }
  if (name === 'fault.created' && payload?.report) {
    const rep = payload.report
    const tags = Array.isArray(rep.fault_labels) && rep.fault_labels.length ? rep.fault_labels.join(' · ') : (rep.title || '现场异常上报')
    return {
      id: `${Date.now()}-${rep.id ?? ''}`,
      recId: rep.ticket_code || (rep.id != null ? `ER-${rep.id}` : ''),
      tone: 'danger',
      badge: '手机新上报',
      title: `${rep.station_name || '充电站'}${rep.bay_id ? ` · ${rep.bay_id}` : ''}`,
      detail: `${tags}${rep.device_name ? ` · ${rep.device_name}` : ''}`,
      time: timeText,
    }
  }
  if (name === 'bay_lock.created' && payload?.bay_lock) {
    const lk = payload.bay_lock
    return {
      id: `${Date.now()}-${lk.id ?? ''}`,
      recId: lk.lock_code || (lk.id != null ? `LK-${lk.id}` : ''),
      tone: 'warn',
      badge: '手机锁桩',
      title: `${lk.station_name || '充电站'}${lk.bay_id ? ` · ${lk.bay_id}` : ''}`,
      detail: `${lk.plate || '车主'} 预约锁桩 ${lk.remain_min || 15} 分钟`,
      time: timeText,
    }
  }
  if ((name === 'survey.created' || name === 'survey.returned') && payload?.survey) {
    const sv = payload.survey
    return {
      id: `${Date.now()}-${sv.id ?? ''}`,
      recId: sv.survey_id || (sv.id != null ? `SV-${sv.id}` : ''),
      tone: 'ok',
      badge: '外业回传',
      title: sv.station_name || sv.survey_id || '现场勘察核验',
      detail: `外业实拍已上传（直流 ${sv.dc_count ?? '-'} / 交流 ${sv.ac_count ?? '-'}）`,
      time: timeText,
    }
  }
  if (name === 'dispatch.acked' && payload?.dispatch) {
    const d = payload.dispatch
    const verb = choiceLabels[d.chosen_option] || (d.driver_ack?.action === 'accepted' ? '已接受通知' : '已忽略通知')
    return {
      id: `${Date.now()}-${d.id ?? ''}`,
      recId: '',
      tone: 'ok',
      badge: '车主回执',
      title: d.chosen_option === 'transfer' ? `${verb} → ${d.to_station}` : verb,
      detail: d.from_station ? `原站点：${d.from_station}` : '移动端已确认推送',
      time: timeText,
    }
  }
  return null
}

function handleOpenLiveMobileAlert() {
  const alert = liveMobileAlert.value
  dismissLiveMobileAlert()
  if (alert?.kind === 'staff') {
    roster.openStaffReview()
    return
  }
  inboxState.openRecordInTriage(alert?.recId || '')
}

function handleLiveEvent(evt) {
  if (evt.name === 'collab.refresh') {
    if (props.workspace) {
      void refreshCollabState()
      void inboxState.loadPairInfo()
    }
    return
  }
  applyLiveCollabEvent(evt)
  if (!props.workspace) return
  if (!evt.name.startsWith('staff.')) inboxState.handleLiveMobileEvent(evt)
  const alertPayload = buildLiveMobileAlertPayload(evt)
  if (alertPayload) {
    liveMobileAlert.value = alertPayload
    scheduleLiveMobileAlertHide()
    playMobileArrivalChime()
  }
}

watch(collabSyncedAt, at => { if (at) emit('synced', at) })
watch([() => props.ticket, collabSyncedAt, networkStations], ([ticket, synced, stations]) => {
  if (!props.workspace || !ticket || !synced || !stations.length) return
  inboxState.openRecordInTriage(ticket)
  emit('ticket-opened')
})

onMounted(() => {
  void refreshCollabState()
  if (props.workspace) {
    void roster.refresh()
    void inboxState.loadPairInfo()
  }
})

onBeforeUnmount(() => {
  dismissLiveMobileAlert()
  stopChime()
  inboxState.closeAllModals()
  inboxState.mapFullscreen.value = false
  inboxState.dispose()
  clearCollabState()
})

// 仅暴露主地图需要的只读结果与操作；模板引用卸载即断开。
defineExpose({
  roster, collabMapOverlayPayload, handleLiveEvent,
  operationalImpact: inboxState.operationalImpact,
  bayOverridesFor3D: inboxState.bayOverridesFor3D,
  inboxSelectedStationId: computed(() => inboxState.currentStation.value?.id || inboxState.mapOverviewStationId.value || ''),
  selectStationFromMap: inboxState.selectStationFromMap,
  handle3DBaySelected: inboxState.handle3DBaySelected,
  syncNow: inboxState.syncNow,
})
</script>

<template>
  <StationInboxWorkspace
    v-if="workspace"
    :inbox-state="inboxState"
    :stations="networkStations"
    :boundary-geojson="serviceMapContext.boundaryGeojson"
    :field-surveys="collabFieldSurveys"
    :active-dispatch="collabActiveDispatch"
    :open-fault-reports="collabOpenFaultReports"
    :day-type="dayType"
    :active-hour="analysisHour"
    :dark-theme="isDarkTheme"
    :sse-connected="sseConnected"
    @toggle-theme="emit('toggle-theme')"
    @select-app-tab="emit('select-app-tab', $event)"
    @jump-to-siting="emit('jump-to-siting', $event)"
  />

  <Transition name="mobile-alert-slide">
    <aside
      v-if="workspace && liveMobileAlert"
      class="live-mobile-alert"
      :class="[`is-${liveMobileAlert.tone}`, { 'is-dark': isDarkTheme }]"
      role="status"
      aria-live="polite"
      @mouseenter="clearLiveMobileAlertTimer"
      @mouseleave="scheduleLiveMobileAlertHide"
    >
      <span class="lma-dot" aria-hidden="true"></span>
      <div class="lma-body">
        <div class="lma-top">
          <span class="lma-badge">{{ liveMobileAlert.badge }}</span>
          <strong class="lma-title">{{ liveMobileAlert.title }}</strong>
          <span class="lma-time">{{ liveMobileAlert.time }}</span>
        </div>
        <div class="lma-detail">{{ liveMobileAlert.detail }}</div>
      </div>
      <button type="button" class="lma-act-btn" @click="handleOpenLiveMobileAlert">
        立即处理
      </button>
      <button
        type="button"
        class="lma-close-btn"
        aria-label="关闭手机到达提醒"
        @click="dismissLiveMobileAlert"
      >
        ✕
      </button>
    </aside>
  </Transition>

  <ArrivalDecisionDialog
    v-if="arrivalReport"
    :report="arrivalReport"
    :snapshots="inboxState.allSnapshots.value"
    :options="arrivalOptions"
    @close="emit('close-arrival')"
    @sent="arrivalSent"
  />
</template>

<style scoped>
.live-mobile-alert {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 120;
  min-width: 340px;
  max-width: min(560px, calc(100vw - 32px));
  padding: 10px 12px 10px 14px;
  border-radius: 12px;
  background: #fffffe;
  border: 1px solid rgba(9, 64, 103, 0.14);
  box-shadow: 0 12px 32px -6px rgba(9, 64, 103, 0.18), 0 2px 6px rgba(9, 64, 103, 0.08);
  color: #094067;
  display: flex;
  align-items: center;
  gap: 10px;
}

.live-mobile-alert.is-dark {
  background: #0b2a42;
  border-color: rgba(144, 180, 206, 0.24);
  box-shadow: 0 14px 36px rgba(4, 19, 31, 0.56);
  color: #fffffe;
}

.lma-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #3da9fc;
  flex: none;
  box-shadow: 0 0 0 3px rgba(61, 169, 252, 0.22);
}

.live-mobile-alert.is-danger .lma-dot {
  background: #ef4565;
  box-shadow: 0 0 0 3px rgba(239, 69, 101, 0.22);
}

.live-mobile-alert.is-warn .lma-dot {
  background: #90b4ce;
  box-shadow: 0 0 0 3px rgba(144, 180, 206, 0.24);
}

.lma-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.lma-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.lma-badge {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(15, 23, 42, 0.07);
  color: #141923;
  white-space: nowrap;
  flex: none;
}

.live-mobile-alert.is-danger .lma-badge {
  background: rgba(239, 69, 101, 0.14);
  color: #c82346;
}

.live-mobile-alert.is-warn .lma-badge {
  background: rgba(144, 180, 206, 0.22);
  color: #094067;
}

.live-mobile-alert.is-dark .lma-badge {
  background: rgba(216, 238, 254, 0.14);
  color: #fffffe;
}

.live-mobile-alert.is-dark.is-danger .lma-badge {
  background: rgba(239, 69, 101, 0.22);
  color: #ffd3dc;
}

.live-mobile-alert.is-dark.is-warn .lma-badge {
  background: rgba(144, 180, 206, 0.24);
  color: #d8eefe;
}

.lma-title {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.lma-time {
  margin-left: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: #66788a;
  flex: none;
}

.lma-detail {
  font-size: 11.5px;
  color: #5f6c7b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.live-mobile-alert.is-dark .lma-detail,
.live-mobile-alert.is-dark .lma-time {
  color: #90b4ce;
}

.lma-act-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 0;
  background: #3da9fc;
  color: #fffffe;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex: none;
}

.live-mobile-alert.is-dark .lma-act-btn {
  background: #3da9fc;
  color: #094067;
}

.lma-close-btn {
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #717d91;
  cursor: pointer;
  display: grid;
  place-items: center;
  flex: none;
}

.lma-close-btn:hover {
  background: rgba(15, 23, 42, 0.06);
  color: #141923;
}

.live-mobile-alert.is-dark .lma-close-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #eef1f6;
}

.mobile-alert-slide-enter-active,
.mobile-alert-slide-leave-active {
  transition: opacity 200ms cubic-bezier(0.23, 1, 0.32, 1), transform 200ms cubic-bezier(0.23, 1, 0.32, 1);
}

.mobile-alert-slide-enter-from,
.mobile-alert-slide-leave-to {
  opacity: 0;
  transform: translate(-50%, -10px);
}
</style>
