<script setup>
import { computed, ref, watch } from 'vue'
import {
  FALLBACK_PHOTO_SVG,
  INBOX_BAY_LABEL,
  INBOX_FAULT_TYPES,
  INBOX_STAFF_POOL,
} from '../models/stationInboxModel.js'
import InboxRoleIcon from './InboxRoleIcon.vue'

// 站点回传协同台 v13 全套 7 类弹窗 + 灵动岛 Toast：
// 1. lightbox（实拍大图灯箱）
// 2. quickFix（错误上传一键修改器）
// 3. surveyAssign（指派现场复核选人弹窗）
// 4. dispatchConfirm（派单二次确认选人 + SLA + 优先级弹窗）
// 5. notifyConfirm（车主通知 / 安抚券 / 代客锁桩 / 延锁 / 保底转锁二次确认弹窗）
// 6. stateControl（状态控制二次校验弹窗：封锁/解封/停充/联动分流与检修单）
// 7. needmoreConfirm（驳回补件二次确认弹窗）

const props = defineProps({
  quickFixRecord: {
    type: Object,
    default: null,
  },
  lightbox: {
    type: Object,
    default: null,
  },
  confirmModal: {
    type: Object,
    default: null,
  },
  stations: {
    type: Array,
    default: () => [],
  },
  snapshotsById: {
    type: Object,
    default: () => ({}),
  },
  toast: {
    type: Object,
    default: () => ({ visible: false, message: '', canUndo: false, duration: 2600, seq: 0 }),
  },
})

const emit = defineEmits([
  'close',
  'close-lightbox',
  'apply-quickfix',
  'mark-false-alarm',
  'return-needmore',
  'open-lightbox',
  'submit-survey-assign',
  'submit-dispatch-confirm',
  'submit-notify-confirm',
  'submit-state-control',
  'submit-needmore-confirm',
  'undo',
  'pause-toast',
  'resume-toast',
  'notify',
])

// ==================== 1. QuickFix 状态 ====================
const qfStationId = ref('')
const qfBayNo = ref('01')
const qfState = ref('idle')
const qfType = ref(INBOX_FAULT_TYPES[0])
const qfNote = ref('')

const hasStationBinding = computed(() => Boolean(props.quickFixRecord?.stationId))

const targetStationBays = computed(() => {
  const snap = props.snapshotsById[qfStationId.value]
  if (snap && Array.isArray(snap.bays) && snap.bays.length > 0) return snap.bays
  return Array.from({ length: 12 }, (_, idx) => ({
    no: String(idx + 1).padStart(2, '0'),
    bayCode: `DC-${String(idx + 1).padStart(2, '0')}`,
    st: 'idle',
  }))
})

watch(
  () => props.quickFixRecord,
  (r) => {
    if (!r) return
    qfStationId.value = r.stationId || props.stations[0]?.id || ''
    const snap = props.snapshotsById[qfStationId.value]
    qfBayNo.value = r.uploadIssue?.suggestBay || r.bayNo || snap?.bays?.[0]?.no || '01'
    const matchedBay = snap?.bays?.find(b => b.no === r.bayNo)
    qfState.value = matchedBay?.st || 'idle'
    qfType.value = INBOX_FAULT_TYPES[0]
    qfNote.value = r.uploadIssue ? '核验照片后已人工纠偏' : '核查确认并修正状态'
  },
  { immediate: true },
)

watch(qfStationId, (nextStationId) => {
  if (!nextStationId) return
  const bays = targetStationBays.value
  if (bays.length > 0 && !bays.some(b => b.no === qfBayNo.value)) {
    qfBayNo.value = bays[0].no
  }
})

// ==================== 2. 五类二次确认弹窗状态 ====================
const pickedStaffId = ref('')
const selectedChecks = ref([])
const dueMinVal = ref(60)
const prioVal = ref('高')
const noteInputVal = ref('')
const notifyChannels = ref([])
const notifyExtraChoice = ref('')
const holdPlateVal = ref('豫K·D81203')
const holdDurVal = ref('15 分钟')
const guaranteeBayVal = ref('')
const notifyMessageVal = ref('')
const stateReasonVal = ref('')
const stateLinkedFlags = ref([])

const surveyCheckItems = computed(() => {
  const b = props.confirmModal?.bay
  if (b?.st === 'blocked') {
    return ['占位车辆全景拍照', '车牌与枪号同框核对', '地锁/锥桶状态检查', '现场劝离或清场取证']
  }
  return ['车位全景与枪号核对', '枪头与线缆外观检查', '桩体屏幕/急停复查', '定位围栏精度复测']
})

const notifyChannelOptions = computed(() => {
  const key = props.confirmModal?.actionKey
  if (key === 'pushMoveOwner' || key === 'pushPickup') {
    return ['App 弹窗推送', '短信提醒', '语音外呼']
  }
  return ['App 弹窗推送', '短信通知']
})

const stateReasonsList = computed(() => {
  const target = props.confirmModal?.targetState || 'idle'
  const map = {
    fault: ['油车长期占位封锁', '枪头线缆破损', '急停按钮触发', '桩体屏幕无显示'],
    idle: ['现场已完成清场', '故障检修验收通过', '远程唤醒恢复正常', '确认车主误报撤销'],
    offline: ['心跳持续超时离线', '配电模块待检修'],
    blocked: ['非充电车占用车位', '现场锥桶隔离中'],
    locked: ['值班台人工预锁', 'VIP/应急保障留位'],
    charging: ['人工核销入充', '遥测同步恢复在充'],
  }
  return map[target] || ['值班台人工核验修正']
})

const NEEDMORE_REASONS = ['照片未拍清枪位编号', '缺少车位周边全景', '拍摄位置偏离围栏', '需补充现场故障细节']
const COUPON_OPTIONS = ['5 元充电立减券', '10 元超时安抚券', '免占位费抵扣券']
const EXTEND_OPTIONS = ['+10 分钟', '+15 分钟', '+20 分钟']
const SLA_OPTIONS = [
  { min: 30, label: '30 分钟紧急' },
  { min: 60, label: '60 分钟标准' },
  { min: 90, label: '90 分钟常规' },
]

const staffPoolForModal = computed(() => {
  const cm = props.confirmModal
  if (!cm) return []
  if (cm.kind === 'surveyAssign') return INBOX_STAFF_POOL.survey
  if (cm.kind === 'dispatchConfirm') return INBOX_STAFF_POOL[cm.role === 'survey' ? 'survey' : 'ops']
  return []
})

const stateWarnText = computed(() => {
  const cm = props.confirmModal
  if (!cm || cm.kind !== 'stateControl') return ''
  const b = cm.bay
  if (b.st === 'charging') {
    return `当前 ${b.no} 枪正在为 ${b.plate || '在充车辆'} 供电（${b.soc ?? 0}% · ${b.kw ?? 0} kW），执行变更将中断当前供电并通知车主。`
  }
  if (cm.targetState === 'fault') {
    return `封锁后 ${b.no} 枪将立即从车主端下线不可预约，并同步更新站内可用数。`
  }
  return '变更将即时同步至移动端展示、2D/3D 沙盘与底部枪位环形图（支持 Toast 撤销）。'
})

watch(
  () => props.confirmModal,
  (cm) => {
    if (!cm) return
    const s = cm.station
    const b = cm.bay
    if (cm.kind === 'surveyAssign') {
      pickedStaffId.value = INBOX_STAFF_POOL.survey[0].id
      selectedChecks.value = surveyCheckItems.value.slice(0, 2)
      dueMinVal.value = 60
      noteInputVal.value = `请到站核验 ${b.no} 枪实况并回传高清实拍`
    } else if (cm.kind === 'dispatchConfirm') {
      const pool = INBOX_STAFF_POOL[cm.role === 'survey' ? 'survey' : 'ops']
      pickedStaffId.value = pool[0].id
      dueMinVal.value = cm.defaultSla || 60
      prioVal.value = cm.defaultPrio || '高'
      noteInputVal.value = cm.defaultNote || `请尽快前往 ${s.name} ${b.no} 枪完成${cm.taskTitle}并回传实拍`
    } else if (cm.kind === 'notifyConfirm') {
      const k = cm.actionKey
      notifyChannels.value = (k === 'pushMoveOwner' || k === 'pushPickup')
        ? ['App 弹窗推送', '短信提醒']
        : ['App 弹窗推送', '短信通知']
      notifyExtraChoice.value = k === 'pushCoupon'
        ? COUPON_OPTIONS[1]
        : (k === 'extendLock' ? EXTEND_OPTIONS[0] : '')
      holdPlateVal.value = b.plate || '豫K·D81203'
      holdDurVal.value = '15 分钟'
      guaranteeBayVal.value = cm.idleAlternatives?.[0]?.no || ''
      const defaultMsgMap = {
        pushMoveOwner: `您好，${s.name} ${b.no} 枪为新能源充电专用位，当前有车辆等待补能，请尽快挪离，感谢配合。`,
        pushPickup: `您好，您在 ${s.name} ${b.no} 枪的车辆已充满（SOC 100%），请及时驶离避免产生超时占位费。`,
        pushProgress: `您好，您正在 ${s.name} ${b.no} 枪充电，当前电量 ${b.soc || 68}% · ${b.kw || 78} kW，预计 18 分钟后充满。`,
        pushCoupon: '非常抱歉影响您的充电体验，已为您发放「10 元超时安抚券」至账户，可在本站及周边站点直接抵扣。',
        holdForOwner: `已为您代客预锁 ${s.name} ${b.no} 枪 15 分钟，到站扫码即可直接核销入充。`,
        extendLock: `已为您将 ${s.name} ${b.no} 枪的预约锁桩顺延 10 分钟，请放心前往。`,
        guarantee: '由于当前枪位异常，已为您启用保底转锁保障并优先预留空闲充电位。',
        reply: `已收到您关于 ${s.name} ${b.no} 枪的现场反馈，值班台已介入处置并安排人员核查，感谢上报！`,
      }
      notifyMessageVal.value = defaultMsgMap[k] || `已处理 ${s.name} ${b.no} 枪：${cm.actionLabel}`
    } else if (cm.kind === 'stateControl') {
      stateReasonVal.value = stateReasonsList.value[0] || '值班台人工核验修正'
      stateLinkedFlags.value = cm.targetState === 'fault' ? ['divert'] : []
      noteInputVal.value = ''
    } else if (cm.kind === 'needmoreConfirm') {
      selectedChecks.value = [NEEDMORE_REASONS[0]]
      noteInputVal.value = '请补充清晰枪号与车位全景实拍后重新回传'
    }
  },
  { immediate: true },
)

const MULTI_SELECT_REFS = {
  checks: selectedChecks,
  channels: notifyChannels,
  linked: stateLinkedFlags,
}

function toggleMultiItem(refKey, val) {
  const listRef = MULTI_SELECT_REFS[refKey]
  if (!listRef) return
  const cur = Array.isArray(listRef.value) ? listRef.value : []
  if (cur.includes(val)) {
    listRef.value = cur.filter(item => item !== val)
  } else {
    listRef.value = [...cur, val]
  }
}

function handlePhotoError(event) {
  event.target.onerror = null
  event.target.src = FALLBACK_PHOTO_SVG
}

function submitQuickFix() {
  if (!props.quickFixRecord) return
  if (qfType.value === '误报（现场正常）') {
    emit('mark-false-alarm', props.quickFixRecord.id)
    return
  }
  emit('apply-quickfix', {
    recordId: props.quickFixRecord.id,
    stationId: hasStationBinding.value ? qfStationId.value : '',
    bayNo: hasStationBinding.value ? qfBayNo.value : '',
    targetState: hasStationBinding.value ? qfState.value : null,
    faultType: qfType.value,
    note: qfNote.value.trim(),
  })
}

function submitSurvey() {
  const cm = props.confirmModal
  if (!cm) return
  if (selectedChecks.value.length === 0) {
    emit('notify', '请至少选择 1 项现场复核项目')
    return
  }
  const picked = staffPoolForModal.value.find(x => x.id === pickedStaffId.value) || staffPoolForModal.value[0]
  emit('submit-survey-assign', {
    station: cm.station,
    bay: cm.bay,
    staffName: picked?.name || '周工',
    checks: selectedChecks.value,
    dueMin: Number(dueMinVal.value) || 60,
    note: noteInputVal.value.trim(),
  })
}

function submitDispatch() {
  const cm = props.confirmModal
  if (!cm) return
  const picked = staffPoolForModal.value.find(x => x.id === pickedStaffId.value) || staffPoolForModal.value[0]
  emit('submit-dispatch-confirm', {
    station: cm.station,
    bay: cm.bay,
    role: cm.role,
    taskTitle: cm.taskTitle,
    sourceId: cm.sourceId,
    staffId: picked?.id || '',
    staffName: picked?.name || '李工',
    slaMin: Number(dueMinVal.value) || 60,
    prio: prioVal.value,
    note: noteInputVal.value.trim(),
    linkedRec: cm.linkedRec,
  })
}

function submitNotify() {
  const cm = props.confirmModal
  if (!cm) return
  if (notifyChannels.value.length === 0) {
    emit('notify', '请至少选择 1 个发送通道')
    return
  }
  emit('submit-notify-confirm', {
    station: cm.station,
    bay: cm.bay,
    actionKey: cm.actionKey,
    actionLabel: cm.actionLabel,
    targetWho: cm.targetWho,
    channels: notifyChannels.value,
    extraChoice: notifyExtraChoice.value,
    holdPlate: holdPlateVal.value,
    holdDur: holdDurVal.value,
    guaranteeBayNo: guaranteeBayVal.value,
    message: notifyMessageVal.value.trim(),
    linkedRec: cm.linkedRec,
  })
}

function submitState() {
  const cm = props.confirmModal
  if (!cm) return
  emit('submit-state-control', {
    station: cm.station,
    bay: cm.bay,
    targetState: cm.targetState,
    actionLabel: cm.actionLabel,
    reason: stateReasonVal.value || cm.actionLabel,
    extraNote: noteInputVal.value.trim(),
    linkedFlags: stateLinkedFlags.value,
    linkedRec: cm.linkedRec,
    linkedActKey: cm.linkedActKey,
  })
}

function submitNeedmore() {
  const cm = props.confirmModal
  if (!cm) return
  emit('submit-needmore-confirm', {
    record: cm.record,
    station: cm.station,
    bay: cm.bay,
    reasons: selectedChecks.value,
    note: noteInputVal.value.trim(),
  })
}
</script>

<template>
  <!-- 统一弹窗遮罩层：半透明中性遮罩隔离背景，弹窗本体采用不透明实底防文字重影 -->
  <div
    v-if="props.lightbox || props.quickFixRecord || props.confirmModal"
    class="ib-modal-mask"
    :class="{ 'is-lightbox-mask': Boolean(props.lightbox) }"
    role="dialog"
    aria-modal="true"
    @click.self="props.lightbox ? emit('close-lightbox') : emit('close')"
  >
    <!-- 1. 图片灯箱 -->
    <div v-if="props.lightbox" class="ib-modal-card is-lightbox">
      <div class="ib-modal-hd">
        <h3>
          {{ props.lightbox.caption || props.lightbox.title || '现场实拍原图' }}
          <small v-if="props.lightbox.meta" style="margin-left:8px;font-weight:400;opacity:.72">{{ props.lightbox.meta }}</small>
        </h3>
        <button type="button" class="ib-pill xs" @click="emit('close-lightbox')">关闭</button>
      </div>
      <div class="ib-modal-preview">
        <img
          :src="props.lightbox.src"
          :alt="props.lightbox.caption || props.lightbox.title || ''"
          @error="handlePhotoError"
        >
      </div>
    </div>

    <!-- 2. 错误上传一键修改器 -->
    <div v-else-if="props.quickFixRecord" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>纠偏修改</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div v-if="props.quickFixRecord.uploadIssue" class="ib-issue-alert">
        <strong>识别异常</strong>
        <span>{{ props.quickFixRecord.uploadIssue.label }}</span>
      </div>

      <div class="ib-facts">
        <span class="ib-fact ib-num">{{ props.quickFixRecord.id }}</span>
        <span class="ib-fact">{{ props.quickFixRecord.origin?.who }}</span>
        <span v-if="props.quickFixRecord.origin?.gps" class="ib-fact">{{ props.quickFixRecord.origin.gps }}</span>
      </div>

      <div v-if="props.quickFixRecord.shots?.length" class="ib-shots-row">
        <button
          v-for="(sh, idx) in props.quickFixRecord.shots"
          :key="`${sh.src}-${idx}`"
          type="button"
          class="ib-shot-thumb"
          @click="emit('open-lightbox', { src: sh.src, caption: `${props.quickFixRecord.title} · ${sh.label}` })"
        >
          <img :src="sh.src" :alt="sh.label" @error="handlePhotoError">
          <span>{{ sh.label }}</span>
        </button>
      </div>

      <div class="ib-modal-grid">
        <template v-if="hasStationBinding">
          <div class="ib-field-box">
            <label for="ibQfStation">归属站点</label>
            <select id="ibQfStation" v-model="qfStationId">
              <option v-for="st in props.stations" :key="st.id" :value="st.id">{{ st.name }}</option>
            </select>
          </div>

          <div class="ib-field-box">
            <label for="ibQfBay">正确枪号</label>
            <select id="ibQfBay" v-model="qfBayNo">
              <option v-for="b in targetStationBays" :key="b.no" :value="b.no">
                {{ b.no }} 枪（{{ b.bayCode }}）
              </option>
            </select>
          </div>

          <div class="ib-field-box">
            <label for="ibQfState">车位状态</label>
            <select id="ibQfState" v-model="qfState">
              <option v-for="(meta, key) in INBOX_BAY_LABEL" :key="key" :value="key">{{ meta.label }}</option>
            </select>
          </div>
        </template>

        <div v-else class="ib-field-box">
          <label>关联地块</label>
          <input :value="props.quickFixRecord.plot || props.quickFixRecord.stationName || '-'" disabled>
        </div>

        <div class="ib-field-box">
          <label for="ibQfType">报错类型</label>
          <select id="ibQfType" v-model="qfType">
            <option v-for="ft in INBOX_FAULT_TYPES" :key="ft" :value="ft">{{ ft }}</option>
          </select>
        </div>

        <div class="ib-field-box is-full">
          <label for="ibQfNote">纠错说明</label>
          <input id="ibQfNote" v-model="qfNote" type="text">
        </div>
      </div>

      <div class="ib-modal-foot">
        <div class="ib-modal-foot-left">
          <button
            type="button"
            class="ib-pill sm card-bg"
            @click="emit('mark-false-alarm', props.quickFixRecord.id)"
          >
            标为误报
          </button>
          <button
            type="button"
            class="ib-pill sm soft-danger"
            @click="emit('return-needmore', { recordId: props.quickFixRecord.id, note: qfNote.trim() })"
          >
            退回补拍
          </button>
        </div>

        <button type="button" class="ib-pill sm primary" @click="submitQuickFix">
          保存并同步
        </button>
      </div>
    </div>

    <!-- 3. 指派现场复核选人弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'surveyAssign'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>
          <InboxRoleIcon role="survey" :size="15" />
          <span>指派现场复核 · {{ props.confirmModal.station.name }} {{ props.confirmModal.bay.no }} 枪</span>
        </h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-confirm-summary">
        <div class="ib-confirm-kv">
          <span class="ck">复核目标</span>
          <span class="cv">{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">当前状态</span>
          <span class="cv">
            <span class="ib-dot" :class="INBOX_BAY_LABEL[props.confirmModal.bay.st]?.dot || ''"></span>
            {{ INBOX_BAY_LABEL[props.confirmModal.bay.st]?.label || props.confirmModal.bay.st }}
          </span>
        </div>
        <div class="ib-confirm-kv is-full">
          <span class="ck">待核查摘要</span>
          <span class="cv">
            {{ props.confirmModal.bay.err || props.confirmModal.bay.note || '核对现场车位与设备状态' }}
            {{ props.confirmModal.bay.rec ? ` · 关联 ${props.confirmModal.bay.rec}` : '' }}
          </span>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>选择现场复核人员</span>
          <small>按距站距离与当前负荷排序</small>
        </div>
        <div class="ib-staff-pick-grid">
          <button
            v-for="stf in staffPoolForModal"
            :key="stf.id"
            type="button"
            class="ib-staff-card"
            :class="{ on: pickedStaffId === stf.id }"
            @click="pickedStaffId = stf.id"
          >
            <span class="ib-av" :class="stf.role"><InboxRoleIcon :role="stf.role" :size="13" /></span>
            <span class="ib-staff-card-meta">
              <span class="ib-staff-card-name">
                <span>{{ stf.name }}</span>
                <span class="ib-dot" :class="stf.busy ? 'warn' : 'ok'"></span>
              </span>
              <span class="ib-staff-card-sub">{{ stf.team }} · {{ stf.dist }} · {{ stf.load }}</span>
            </span>
            <span class="ib-staff-check">✓</span>
          </button>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>必查项目（多选）</span>
          <small>同步下发至勘察端回执清单</small>
        </div>
        <div class="ib-chk-pills">
          <button
            v-for="item in surveyCheckItems"
            :key="item"
            type="button"
            class="ib-chk-pill"
            :class="{ on: selectedChecks.includes(item) }"
            @click="toggleMultiItem('checks', item)"
          >
            {{ item }}
          </button>
        </div>
      </div>

      <div class="ib-modal-grid">
        <div class="ib-field-box">
          <label for="ibSvDue">要求到场时限</label>
          <select id="ibSvDue" v-model.number="dueMinVal">
            <option :value="30">30 分钟内（紧急）</option>
            <option :value="60">60 分钟内（标准）</option>
            <option :value="90">90 分钟内（常规）</option>
          </select>
        </div>
        <div class="ib-field-box">
          <label for="ibSvNote">补充指令</label>
          <input id="ibSvNote" v-model="noteInputVal" type="text">
        </div>
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button type="button" class="ib-pill sm primary" @click="submitSurvey">确认指派复核</button>
      </div>
    </div>

    <!-- 4. 派单二次确认弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'dispatchConfirm'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>派单二次确认 · {{ props.confirmModal.actionLabel }}</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-confirm-summary">
        <div class="ib-confirm-kv">
          <span class="ck">工单类型</span>
          <span class="cv"><InboxRoleIcon :role="props.confirmModal.role" :size="12" />{{ props.confirmModal.taskTitle }}</span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">目标站点 · 枪位</span>
          <span class="cv">{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">当前枪位实况</span>
          <span class="cv">
            <span class="ib-dot" :class="INBOX_BAY_LABEL[props.confirmModal.bay.st]?.dot || ''"></span>
            {{ INBOX_BAY_LABEL[props.confirmModal.bay.st]?.label }} · {{ props.confirmModal.issueDetail }}
          </span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">关联来源单号</span>
          <span class="cv ib-num">{{ props.confirmModal.sourceId }}</span>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>指派执行人员</span>
          <small>确认后实时推送至对应移动端工单箱</small>
        </div>
        <div class="ib-staff-pick-grid">
          <button
            v-for="stf in staffPoolForModal"
            :key="stf.id"
            type="button"
            class="ib-staff-card"
            :class="{ on: pickedStaffId === stf.id }"
            @click="pickedStaffId = stf.id"
          >
            <span class="ib-av" :class="stf.role"><InboxRoleIcon :role="stf.role" :size="13" /></span>
            <span class="ib-staff-card-meta">
              <span class="ib-staff-card-name">
                <span>{{ stf.name }}</span>
                <span class="ib-dot" :class="stf.busy ? 'warn' : 'ok'"></span>
              </span>
              <span class="ib-staff-card-sub">{{ stf.team }} · {{ stf.dist }} · {{ stf.load }}</span>
            </span>
            <span class="ib-staff-check">✓</span>
          </button>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>响应 SLA 时限</span>
          <small>超时将自动升级告警</small>
        </div>
        <div class="ib-chk-pills">
          <button
            v-for="opt in SLA_OPTIONS"
            :key="opt.min"
            type="button"
            class="ib-chk-pill"
            :class="{ on: dueMinVal === opt.min }"
            @click="dueMinVal = opt.min"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <div class="ib-modal-grid">
        <div class="ib-field-box">
          <label for="ibDispPrio">工单优先级</label>
          <select id="ibDispPrio" v-model="prioVal">
            <option value="高">P1 高优先 · 立即处置</option>
            <option value="中">P2 标准 · 班次内闭环</option>
          </select>
        </div>
        <div class="ib-field-box">
          <label for="ibDispNote">现场处置要求</label>
          <input id="ibDispNote" v-model="noteInputVal" type="text">
        </div>
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">返回修改</button>
        <button type="button" class="ib-pill sm primary" @click="submitDispatch">确认派发工单</button>
      </div>
    </div>

    <!-- 5. 车主通知 / 回复 / 锁桩保障二次确认弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'notifyConfirm'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>{{ props.confirmModal.actionLabel }} · 二次确认</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-confirm-summary">
        <div class="ib-confirm-kv">
          <span class="ck">触达对象</span>
          <span class="cv"><InboxRoleIcon role="owner" :size="12" />{{ props.confirmModal.targetWho }}</span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">关联位置</span>
          <span class="cv">{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</span>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>发送通道（多选）</span>
          <small>默认 30 秒内触达车主端</small>
        </div>
        <div class="ib-chk-pills">
          <button
            v-for="ch in notifyChannelOptions"
            :key="ch"
            type="button"
            class="ib-chk-pill"
            :class="{ on: notifyChannels.includes(ch) }"
            @click="toggleMultiItem('channels', ch)"
          >
            {{ ch }}
          </button>
        </div>
      </div>

      <div v-if="props.confirmModal.actionKey === 'pushCoupon'" class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>选择安抚券面额</span></div>
        <div class="ib-chk-pills">
          <button
            v-for="c in COUPON_OPTIONS"
            :key="c"
            type="button"
            class="ib-chk-pill"
            :class="{ on: notifyExtraChoice === c }"
            @click="notifyExtraChoice = c"
          >
            {{ c }}
          </button>
        </div>
      </div>

      <div v-else-if="props.confirmModal.actionKey === 'extendLock'" class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>选择延锁时长</span></div>
        <div class="ib-chk-pills">
          <button
            v-for="c in EXTEND_OPTIONS"
            :key="c"
            type="button"
            class="ib-chk-pill"
            :class="{ on: notifyExtraChoice === c }"
            @click="notifyExtraChoice = c"
          >
            {{ c }}
          </button>
        </div>
      </div>

      <div v-else-if="props.confirmModal.actionKey === 'holdForOwner'" class="ib-modal-grid">
        <div class="ib-field-box">
          <label for="ibHoldPlate">代锁车牌号</label>
          <input id="ibHoldPlate" v-model="holdPlateVal" type="text">
        </div>
        <div class="ib-field-box">
          <label for="ibHoldDur">预锁时长</label>
          <select id="ibHoldDur" v-model="holdDurVal">
            <option value="15 分钟">15 分钟</option>
            <option value="30 分钟">30 分钟</option>
          </select>
        </div>
      </div>

      <div v-else-if="props.confirmModal.actionKey === 'guarantee'" class="ib-field-box">
        <label for="ibGuaranteeBay">保底转锁目标枪位</label>
        <select id="ibGuaranteeBay" v-model="guaranteeBayVal">
          <option
            v-for="x in props.confirmModal.idleAlternatives"
            :key="x.no"
            :value="x.no"
          >
            {{ x.no }} 枪（当前空闲可锁）
          </option>
          <option v-if="!props.confirmModal.idleAlternatives?.length" value="">
            本站暂无其他空闲枪，将推荐邻站空枪
          </option>
        </select>
      </div>

      <div class="ib-field-box">
        <label for="ibNotifyMsg">推送文案预览（可编辑）</label>
        <textarea id="ibNotifyMsg" v-model="notifyMessageVal"></textarea>
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button type="button" class="ib-pill sm primary" @click="submitNotify">确认发送</button>
      </div>
    </div>

    <!-- 6. 状态控制二次校验弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'stateControl'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>{{ props.confirmModal.actionLabel }} · 状态变更确认</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-confirm-transition">
        <span class="ib-fact">{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</span>
        <span class="ib-tag">
          <i class="ib-dot" :class="INBOX_BAY_LABEL[props.confirmModal.bay.st]?.dot || ''"></i>
          {{ INBOX_BAY_LABEL[props.confirmModal.bay.st]?.label || props.confirmModal.bay.st }}
        </span>
        <span>→</span>
        <span
          class="ib-tag"
          :class="props.confirmModal.targetState === 'fault' ? 'danger' : (props.confirmModal.targetState === 'idle' ? 'ok' : 'accent')"
        >
          <i class="ib-dot" :class="INBOX_BAY_LABEL[props.confirmModal.targetState]?.dot || ''"></i>
          {{ INBOX_BAY_LABEL[props.confirmModal.targetState]?.label || props.confirmModal.targetState }}
        </span>
      </div>

      <div class="ib-confirm-warn-note">
        <span>{{ stateWarnText }}</span>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>变更原因</span>
          <small>写入值班处置日志</small>
        </div>
        <div class="ib-chk-pills">
          <button
            v-for="r in stateReasonsList"
            :key="r"
            type="button"
            class="ib-chk-pill"
            :class="{ on: stateReasonVal === r }"
            @click="stateReasonVal = r"
          >
            {{ r }}
          </button>
        </div>
      </div>

      <div v-if="props.confirmModal.targetState === 'fault'" class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>联动动作</span></div>
        <div class="ib-chk-pills">
          <button
            type="button"
            class="ib-chk-pill"
            :class="{ on: stateLinkedFlags.includes('divert') }"
            @click="toggleMultiItem('linked', 'divert')"
          >
            向周边排队车主推送邻站分流提示
          </button>
          <button
            type="button"
            class="ib-chk-pill"
            :class="{ on: stateLinkedFlags.includes('autoTask') }"
            @click="toggleMultiItem('linked', 'autoTask')"
          >
            同时自动生成运维检修工单
          </button>
        </div>
      </div>

      <div class="ib-field-box">
        <label for="ibStateNote">补充说明（选填）</label>
        <input id="ibStateNote" v-model="noteInputVal" type="text" placeholder="输入现场核实情况或交接备注">
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button
          type="button"
          class="ib-pill sm"
          :class="props.confirmModal.targetState === 'fault' ? 'soft-danger' : 'primary'"
          @click="submitState"
        >
          {{ props.confirmModal.actionLabel?.startsWith('确认') ? props.confirmModal.actionLabel : `确认${props.confirmModal.actionLabel || '变更'}` }}
        </button>
      </div>
    </div>

    <!-- 7. 驳回补件二次确认弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'needmoreConfirm'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>驳回补件 · {{ props.confirmModal.record.id }}</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-confirm-summary">
        <div class="ib-confirm-kv">
          <span class="ck">上报人</span>
          <span class="cv">{{ props.confirmModal.record.origin?.who || '-' }}</span>
        </div>
        <div class="ib-confirm-kv">
          <span class="ck">关联位置</span>
          <span class="cv">{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</span>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>补件原因（多选）</span></div>
        <div class="ib-chk-pills">
          <button
            v-for="item in NEEDMORE_REASONS"
            :key="item"
            type="button"
            class="ib-chk-pill"
            :class="{ on: selectedChecks.includes(item) }"
            @click="toggleMultiItem('checks', item)"
          >
            {{ item }}
          </button>
        </div>
      </div>

      <div class="ib-field-box">
        <label for="ibNeedNote">补拍提示</label>
        <input id="ibNeedNote" v-model="noteInputVal" type="text">
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button type="button" class="ib-pill sm soft-danger" @click="submitNeedmore">确认退回补件</button>
      </div>
    </div>
  </div>

  <!-- 灵动岛 Toast：对勾自绘 + 底部倒计时进度条 + 悬停暂停 + 单步撤销 -->
  <div
    v-if="props.toast?.visible"
    :key="props.toast.seq"
    class="ib-toast"
    :style="{ '--ib-toast-ms': `${props.toast.duration || 2600}ms` }"
    role="status"
    aria-live="polite"
    @mouseenter="emit('pause-toast')"
    @mouseleave="emit('resume-toast')"
  >
    <svg class="ib-toast-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 8.5 6.4 11.8 13 4.8" />
    </svg>
    <span>{{ props.toast.message }}</span>
    <button
      v-if="props.toast.canUndo"
      type="button"
      class="ib-toast-undo"
      @click="emit('undo')"
    >
      撤销
    </button>
    <span class="ib-toast-bar" aria-hidden="true"></span>
  </div>
</template>

<style scoped>
.ib-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 95;
  background: var(--ib-modal-backdrop, rgba(15, 23, 42, 0.45));
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
  display: grid;
  place-items: center;
  padding: 24px;
}

.ib-modal-mask.is-lightbox-mask {
  background: rgba(2, 6, 18, 0.68);
}

.ib-modal-card {
  width: min(660px, 100%);
  max-height: 88vh;
  overflow-y: auto;
  background: var(--ib-modal-surface, #fbfcfe);
  border: 1px solid var(--ib-border-strong);
  border-radius: var(--ib-radius-sidebar);
  box-shadow: 0 24px 60px -12px rgba(15, 23, 42, 0.26), 0 8px 22px -6px rgba(15, 23, 42, 0.14), var(--ib-shadow-popover);
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 13px;
  color: var(--ib-text-primary);
}

.ib-modal-card.is-lightbox {
  width: min(760px, 100%);
}

.ib-modal-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.ib-modal-hd h3 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 720;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--ib-text-primary);
}

.ib-modal-preview {
  border-radius: var(--ib-radius-inner);
  overflow: hidden;
  border: 1px solid var(--ib-border-hairline);
  background: var(--ib-surface-subtle);
  aspect-ratio: 16 / 10;
}

.ib-modal-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.ib-issue-alert {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-status-danger-soft);
  border: 1px solid var(--ib-status-danger-border);
  color: var(--ib-status-danger);
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ib-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ib-fact {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--ib-radius-control);
  font-size: 12px;
  color: var(--ib-text-secondary);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-shots-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ib-shot-thumb {
  width: 96px;
  padding: 0;
  border-radius: var(--ib-radius-control);
  overflow: hidden;
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-subtle);
  text-align: left;
  cursor: zoom-in;
}

.ib-shot-thumb img {
  width: 100%;
  height: 54px;
  object-fit: cover;
  display: block;
}

.ib-shot-thumb span {
  display: block;
  padding: 3px 6px;
  font-size: 12px;
  color: var(--ib-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-modal-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.ib-field-box {
  padding: 9px 11px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ib-field-box.is-full {
  grid-column: 1 / -1;
}

.ib-field-box label {
  font-size: 12px;
  color: var(--ib-text-secondary);
  font-weight: 620;
}

.ib-field-box select,
.ib-field-box input,
.ib-field-box textarea {
  height: 32px;
  padding: 0 9px;
  border-radius: var(--ib-radius-control);
  border: 1px solid var(--ib-border-strong);
  background: var(--ib-surface-card);
  color: var(--ib-text-primary);
  font-size: 12.5px;
}

.ib-field-box textarea {
  height: 68px;
  padding: 7px 9px;
  resize: vertical;
  line-height: 1.45;
}

/* 二次确认弹窗专用布局 */
.ib-confirm-summary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
  padding: 11px 13px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-confirm-kv {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ib-confirm-kv.is-full {
  grid-column: 1 / -1;
}

.ib-confirm-kv .ck {
  font-size: 12px;
  color: var(--ib-text-muted);
  font-weight: 600;
}

.ib-confirm-kv .cv {
  font-size: 12.5px;
  color: var(--ib-text-primary);
  font-weight: 680;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ib-confirm-transition {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-subtle);
  border: 1px solid var(--ib-border-hairline);
}

.ib-confirm-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.ib-confirm-sec-lbl {
  font-size: 12px;
  font-weight: 680;
  color: var(--ib-text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ib-confirm-sec-lbl small {
  font-weight: 500;
  color: var(--ib-text-muted);
  font-size: 12px;
}

.ib-staff-pick-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.ib-staff-card {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 10px;
  border-radius: var(--ib-radius-inner);
  background: var(--ib-surface-card);
  border: 1.5px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-item);
  text-align: left;
  cursor: pointer;
}

.ib-staff-card:hover {
  background: var(--ib-surface-subtle);
}

.ib-staff-card.on {
  border-color: var(--ib-ink-pill);
  background: color-mix(in srgb, var(--ib-ink-pill) 6%, var(--ib-surface-card));
  box-shadow: 0 0 0 1px var(--ib-ink-pill), var(--ib-shadow-float);
}

.ib-staff-card-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ib-staff-card-name {
  font-size: 12.5px;
  font-weight: 720;
  color: var(--ib-text-primary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.ib-staff-card-sub {
  font-size: 12px;
  color: var(--ib-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ib-staff-check {
  width: 18px;
  height: 18px;
  border-radius: var(--ib-radius-pill);
  border: 1.5px solid var(--ib-border-strong);
  display: grid;
  place-items: center;
  flex: none;
  font-size: 10px;
  color: transparent;
}

.ib-staff-card.on .ib-staff-check {
  background: var(--ib-ink-pill);
  border-color: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
}

.ib-chk-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ib-chk-pill {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ib-radius-pill);
  background: var(--ib-surface-card);
  border: 1px solid var(--ib-border-strong);
  box-shadow: var(--ib-shadow-item);
  font-size: 12px;
  font-weight: 600;
  color: var(--ib-text-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}

.ib-chk-pill:hover {
  background: var(--ib-surface-subtle);
  color: var(--ib-text-primary);
}

.ib-chk-pill.on {
  background: var(--ib-ink-pill);
  border-color: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
}

.ib-confirm-warn-note {
  padding: 8px 11px;
  border-radius: var(--ib-radius-control);
  background: var(--ib-status-warn-soft);
  border: 1px solid var(--ib-status-warn-border);
  color: var(--ib-status-warn);
  font-size: 12px;
  font-weight: 600;
}

.ib-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 4px;
}

.ib-modal-foot-left {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

/* 灵动岛 Toast */
.ib-toast {
  position: fixed;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  z-index: 100;
  background: var(--ib-ink-pill);
  color: var(--ib-ink-pill-text);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--ib-radius-pill);
  padding: 8px 14px 9px 14px;
  font-size: 12.5px;
  font-weight: 580;
  box-shadow: var(--ib-shadow-popover), inset 0 1px 0 rgba(255, 255, 255, 0.14);
  display: inline-flex;
  align-items: center;
  gap: 9px;
  overflow: hidden;
}

.ib-toast-check {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--ib-status-ok-fill);
}

.ib-toast-check path {
  stroke-dasharray: 24;
  stroke-dashoffset: 0;
  animation: ibCheckDraw 300ms ease-out both;
}

@keyframes ibCheckDraw {
  from { stroke-dashoffset: 24; }
  to { stroke-dashoffset: 0; }
}

.ib-toast-undo {
  height: 26px;
  padding: 0 11px;
  border-radius: var(--ib-radius-pill);
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.24);
  color: var(--ib-ink-pill-text);
  font-size: 12px;
  font-weight: 660;
  cursor: pointer;
}

.ib-toast-undo:hover {
  background: rgba(255, 255, 255, 0.26);
}

.ib-toast-bar {
  position: absolute;
  left: 12px;
  right: 12px;
  bottom: 0;
  height: 2px;
  border-radius: var(--ib-radius-pill);
  background: rgba(255, 255, 255, 0.45);
  transform-origin: left center;
  animation: ibToastDrain var(--ib-toast-ms, 2600ms) linear both;
}

.ib-toast:hover .ib-toast-bar {
  animation-play-state: paused;
}

@keyframes ibToastDrain {
  from { transform: scaleX(1); }
  to { transform: scaleX(0); }
}
</style>
