<script setup>
import { patchErrorReport } from '../../auth/api/errorReportsApi.js'
import { computed, ref, watch } from 'vue'
import {
  FALLBACK_PHOTO_SVG,
  INBOX_BAY_LABEL,
  INBOX_FAULT_TYPES,
} from '../models/stationInboxModel.js'
import StaffPicker from '../../auth/components/StaffPicker.vue'
import InboxRoleIcon from './InboxRoleIcon.vue'
import { REPAIR_REJECT_TAGS, SURVEY_REJECT_TAGS } from '../../sites/models/fieldSurveyReflow.js'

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

// ==================== 2. 四类确认弹窗状态 ====================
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

const channelLabels = {
  'App 弹窗推送': 'App',
  短信提醒: '短信',
  短信通知: '短信',
  语音外呼: '语音',
}
const notifyChannelOptions = computed(() => {
  const key = props.confirmModal?.actionKey
  if (key === 'pushMoveOwner') return ['App 弹窗推送']
  if (key === 'pushPickup') {
    return ['App 弹窗推送', '短信提醒', '语音外呼']
  }
  return ['App 弹窗推送', '短信通知']
})

const loadedPhotos = ref(new Set())
const failedPhotos = ref(new Set())
const repairRejectReason = ref('')
const proof = computed(() => props.confirmModal?.linkedRec?.raw?.backend)

// 快捷驳回标签：点击一键填入原因输入框，输入框保持可编辑以追加说明
function fillRepairRejectTag(tag) {
  repairRejectReason.value = tag
}

function fillSurveyRejectTag(tag) {
  noteInputVal.value = tag
}

async function rejectRepair() {
  const reason = repairRejectReason.value.trim()
  const modal = props.confirmModal
  if (!proof.value || modal.sending) return
  if (!reason) {
    emit('notify', '请选择或填写返工原因')
    return
  }
  modal.sending = true
  try {
    await patchErrorReport(proof.value.id, { repair_reject_reason: reason })
    modal.sending = false
    repairRejectReason.value = ''
    if (modal === props.confirmModal) emit('close')
    emit('notify', '已退回返工，保持封锁')
  } catch (err) {
    emit('notify', err.message || '退回失败')
  } finally {
    modal.sending = false
  }
}
const repairPhotos = computed(() => {
  const record = props.confirmModal?.linkedRec
  if (record?.raw?.event === 'fault.repaired') return (record.shots || []).map(shot => shot.src)
  return (record?.raw?.backend?.after_photo_urls || []).filter(url => typeof url === 'string' && url.trim())
})

const stateReasonsList = computed(() => {
  if (props.confirmModal?.linkedActKey === 'unseal') return ['维修验收通过']
  const target = props.confirmModal?.targetState || 'idle'
  const map = {
    fault: ['油车长期占位封锁', '枪头线缆破损', '急停按钮触发', '桩体屏幕无显示'],
    idle: ['现场已完成清场', '远程唤醒恢复正常', '确认车主误报撤销'],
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
  { min: 30, label: '30 分钟' },
  { min: 60, label: '60 分钟' },
  { min: 90, label: '90 分钟' },
]

watch(
  () => props.confirmModal,
  (cm) => {
    if (!cm) return
    const s = cm.station
    const b = cm.bay
    if (cm.kind === 'dispatchConfirm') {
      pickedStaffId.value = ''
      dueMinVal.value = cm.defaultSla || 60
      prioVal.value = cm.defaultPrio || '高'
      noteInputVal.value = cm.defaultNote || ''
    } else if (cm.kind === 'notifyConfirm') {
      const k = cm.actionKey
      notifyChannels.value = notifyChannelOptions.value.slice(0, 2)
      notifyExtraChoice.value = k === 'pushCoupon'
        ? COUPON_OPTIONS[1]
        : (k === 'extendLock' ? EXTEND_OPTIONS[0] : '')
      holdPlateVal.value = b.plate || '豫K·D81203'
      holdDurVal.value = '15 分钟'
      guaranteeBayVal.value = cm.idleAlternatives?.[0]?.no || ''
      const defaultMsgMap = {
        pushMoveOwner: `您好，请将车辆移出${s.name} ${b.no} 号充电位，谢谢。`,
        pushPickup: `您好，您在 ${s.name} ${b.no} 枪的车辆已充满（SOC 100%），请及时驶离避免产生超时占位费。`,
        pushProgress: `您好，您正在 ${s.name} ${b.no} 枪充电，${b.soc == null ? '电量未知' : b.soc + '%'} · ${b.kw == null ? '功率未知' : b.kw + ' kW'}。`,
        pushCoupon: '非常抱歉影响您的充电体验，已为您发放「10 元超时安抚券」至账户，可在本站及周边站点直接抵扣。',
        holdForOwner: `已为您代客预锁 ${s.name} ${b.no} 枪 15 分钟，到站扫码即可直接核销入充。`,
        extendLock: `已为您将 ${s.name} ${b.no} 枪的预约锁桩顺延 10 分钟，请放心前往。`,
        guarantee: '由于当前枪位异常，已为您启用保底转锁保障并优先预留空闲充电位。',
        reply: `已收到您关于 ${s.name} ${b.no} 枪的现场反馈，值班台已介入处置并安排人员核查，感谢上报！`,
      }
      notifyMessageVal.value = defaultMsgMap[k] || `已处理 ${s.name} ${b.no} 枪：${cm.actionLabel}`
    } else if (cm.kind === 'stateControl') {
      loadedPhotos.value = new Set()
      failedPhotos.value = new Set()
      repairRejectReason.value = ''
      stateReasonVal.value = stateReasonsList.value[0] || '值班台人工核验修正'
      stateLinkedFlags.value = []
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

function submitDispatch() {
  const cm = props.confirmModal
  if (!cm) return
  if (!pickedStaffId.value || cm.sending) return
  emit('submit-dispatch-confirm', {
    station: cm.station,
    bay: cm.bay,
    role: cm.role,
    taskTitle: cm.taskTitle,
    sourceId: cm.sourceId,
    staffId: pickedStaffId.value,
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

    <!-- 4. 派单二次确认弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'dispatchConfirm'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>{{ props.confirmModal.actionLabel }}</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-action-location">
        <strong>{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</strong>
        <span>{{ props.confirmModal.taskTitle }}</span>
        <span v-if="props.confirmModal.sourceId !== '值班台直派'" class="ib-num">{{ props.confirmModal.sourceId }}</span>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>执行人</span>
        </div>
        <StaffPicker v-model="pickedStaffId" :role="props.confirmModal.role" :disabled="props.confirmModal.sending" />
        <p v-if="props.confirmModal.error" role="alert">{{ props.confirmModal.error }}</p>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>响应时限</span>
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
          <label for="ibDispPrio">优先级</label>
          <select id="ibDispPrio" v-model="prioVal">
            <option value="高">P1 紧急</option>
            <option value="中">P2 标准</option>
          </select>
        </div>
        <div class="ib-field-box">
          <label for="ibDispNote">备注</label>
          <input id="ibDispNote" v-model="noteInputVal" type="text">
        </div>
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button type="button" class="ib-pill sm primary" :disabled="!pickedStaffId || props.confirmModal.sending" @click="submitDispatch">确认派单</button>
      </div>
    </div>

    <!-- 5. 车主通知 / 回复 / 锁桩保障二次确认弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'notifyConfirm'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>{{ props.confirmModal.actionLabel }}</h3>
        <button type="button" class="ib-pill icon-only" aria-label="关闭" @click="emit('close')">✕</button>
      </div>

      <div class="ib-action-location">
        <strong>{{ props.confirmModal.station.name }} · {{ props.confirmModal.bay.no }} 枪</strong>
        <span><InboxRoleIcon role="owner" :size="13" />{{ props.confirmModal.targetWho }}</span>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>发送方式</span>
        </div>
        <div class="ib-chk-pills">
          <button
            v-for="ch in notifyChannelOptions"
            :key="ch"
            type="button"
            class="ib-chk-pill"
            :aria-pressed="notifyChannels.includes(ch)"
            :class="{ on: notifyChannels.includes(ch) }"
            @click="toggleMultiItem('channels', ch)"
          >
            {{ channelLabels[ch] }}
          </button>
        </div>
      </div>

      <div v-if="props.confirmModal.actionKey === 'pushCoupon'" class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>安抚券</span></div>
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
        <div class="ib-confirm-sec-lbl"><span>延锁时长</span></div>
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
        <label for="ibNotifyMsg">消息</label>
        <textarea id="ibNotifyMsg" v-model="notifyMessageVal"></textarea>
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button type="button" class="ib-pill sm primary" :disabled="!notifyChannels.length || !notifyMessageVal.trim()" @click="submitNotify">确认发送</button>
      </div>
    </div>

    <!-- 6. 状态控制二次校验弹窗 -->
    <div v-else-if="props.confirmModal?.kind === 'stateControl'" class="ib-modal-card">
      <div class="ib-modal-hd">
        <h3>{{ props.confirmModal.actionLabel }}</h3>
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

      <div v-if="props.confirmModal.bay.st === 'charging'" class="ib-confirm-warn-note">
        将中断充电 · {{ props.confirmModal.bay.plate || props.confirmModal.bay.no + ' 枪' }}
      </div>
      <p v-if="proof && props.confirmModal.linkedActKey === 'unseal'">
        {{ proof.repair_submitted_by }} · {{ proof.repair_submitted_at }} · {{ proof.repair_actions?.join('、') }} {{ proof.repair_note }}
        <button class="ib-pill sm soft-danger" :disabled="props.confirmModal.sending" @click="rejectRepair">退回返工</button>
      </p>
      <div v-if="props.confirmModal.linkedActKey === 'unseal'" class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>快捷驳回</span></div>
        <div class="ib-chk-pills">
          <button
            v-for="tag in REPAIR_REJECT_TAGS"
            :key="tag"
            type="button"
            class="ib-chk-pill"
            :class="{ on: repairRejectReason === tag }"
            @click="fillRepairRejectTag(tag)"
          >
            {{ tag }}
          </button>
        </div>
        <div class="ib-field-box">
          <label for="ibRepairRejectReason">退回原因</label>
          <input
            id="ibRepairRejectReason"
            v-model="repairRejectReason"
            type="text"
            placeholder="可点击上方标签并追加说明"
          >
        </div>
      </div>
      <div v-if="props.confirmModal.linkedActKey === 'unseal'" class="ib-repair-proof">
        <img
          v-for="url in repairPhotos"
          :key="url"
          :src="url"
          alt="修后实拍"
          @load="loadedPhotos.add(url)"
          @error="failedPhotos.add(url)"
        >
        <span v-if="!repairPhotos.length || failedPhotos.size === repairPhotos.length" role="alert">修后实拍不可用</span>
      </div>
      <div v-else class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl">
          <span>变更原因</span>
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
            :class="{ on: stateLinkedFlags.includes('autoTask') }"
            @click="toggleMultiItem('linked', 'autoTask')"
          >
            派单维修
          </button>
        </div>
      </div>

      <div class="ib-field-box">
        <label for="ibStateNote">备注</label>
        <input id="ibStateNote" v-model="noteInputVal" type="text">
      </div>

      <div class="ib-modal-foot">
        <button type="button" class="ib-pill sm card-bg" @click="emit('close')">取消</button>
        <button
          type="button"
          class="ib-pill sm"
          :class="props.confirmModal.targetState === 'fault' ? 'soft-danger' : 'primary'"
          :disabled="props.confirmModal.sending || (props.confirmModal.linkedActKey === 'unseal' && !repairPhotos.some(url => loadedPhotos.has(url)))"
          @click="submitState"
        >
          {{ props.confirmModal.linkedActKey === 'unseal' ? '确认修复并解封' : '确认变更' }}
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
        <div class="ib-confirm-sec-lbl"><span>快捷驳回</span></div>
        <div class="ib-chk-pills">
          <button
            v-for="tag in SURVEY_REJECT_TAGS"
            :key="tag"
            type="button"
            class="ib-chk-pill"
            :class="{ on: noteInputVal === tag }"
            @click="fillSurveyRejectTag(tag)"
          >
            {{ tag }}
          </button>
        </div>
      </div>

      <div class="ib-confirm-section">
        <div class="ib-confirm-sec-lbl"><span>补件原因</span></div>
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
  width: min(560px, 100%);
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

.ib-modal-card:has(.ib-action-location, .ib-confirm-transition) .ib-field-box {
  border: none;
  background: transparent;
  padding: 0;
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
.ib-action-location {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  color: var(--ib-text-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.ib-action-location span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ib-repair-proof {
  display: flex;
  gap: 8px;
  overflow: auto;
  flex-shrink: 0;
}

.ib-repair-proof img {
  max-width: 100%;
  max-height: 30vh;
  object-fit: contain;
}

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
