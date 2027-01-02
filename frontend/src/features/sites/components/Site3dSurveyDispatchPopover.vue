<script setup>
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { dispatchProspectSurvey } from '../../auth/api/errorReportsApi.js'
import StaffPicker from '../../auth/components/StaffPicker.vue'
import {
  buildSite3dDispatchPayload,
  buildSite3dExplorationCopyText,
} from '../models/site3dDispatch.js'

const props = defineProps({
  open: {
    type: Boolean,
    default: false,
  },
  candidate: {
    type: Object,
    default: null,
  },
  localImpact: {
    type: Object,
    default: null,
  },
  stationConfig: {
    type: Object,
    default: () => ({ tier: 'standard', gunCount: 10, gunPowerKw: 120 }),
  },
  cameraState: {
    type: Object,
    default: null,
  },
  radiusM: {
    type: Number,
    default: 1000,
  },
  headingDeg: {
    type: Number,
    default: 12,
  },
  symbologyMode: {
    type: String,
    default: 'fzone',
  },
  landMode: {
    type: String,
    default: null,
  },
  maxBudgetWan: {
    type: Number,
    default: null,
  },
  maxTransformerKva: {
    type: Number,
    default: null,
  },
  maxQueueMinutes: {
    type: Number,
    default: null,
  },
  drawSummaries: {
    type: Array,
    default: () => [],
  },
  regionId: {
    type: String,
    default: 'weidu',
  },
  darkTheme: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['close', 'dispatched'])

const COMPACT_CHECK_ITEMS = [
  { short: '场地车位', full: '场地尺寸与车位实测' },
  { short: '用地权属', full: '用地权属与物业对接' },
  { short: '配电容量', full: '配电箱变与接入容量' },
  { short: '出入口车流', full: '出入口动线与车流实拍' },
  { short: '周边既有站', full: '周边既有充电站核验' },
]

const DUE_PILLS = [
  { min: 30, label: '30分 · 紧急' },
  { min: 60, label: '60分 · 标准' },
  { min: 90, label: '90分 · 常规' },
]

const roster = inject('collabStaff')
const pickedStaffId = ref('')
let dispatchRequest = null
const selectedChecks = ref(COMPACT_CHECK_ITEMS.slice(0, 3).map(item => item.full))
const dueMin = ref(60)
const customNote = ref('')
const submitting = ref(false)
const copyFeedback = ref('')
const errorMsg = ref('')
const dispatchedReceipt = ref(null)
let copyTimer = null

const pickedStaff = computed(() => (
  roster.activeSurveyStaff.find(item => item.staff_id === pickedStaffId.value)
))

const targetTitle = computed(() => {
  const code = props.candidate?.code || props.localImpact?.anchorCode || 'P1'
  const name = props.candidate?.shortName || props.candidate?.name || '拟建点位'
  return `${code} · ${name}`
})

const paramSummaryText = computed(() => {
  const cfg = props.stationConfig || {}
  const guns = Math.round(Number(cfg.gunCount) || 10)
  const kw = Math.round(Number(cfg.gunPowerKw) || 120)
  const tierLabel = cfg.tierLabel ? `${cfg.tierLabel} · ` : ''
  const parts = [`${tierLabel}${guns}枪×${kw}kW`, `半径 ${Math.round(Number(props.radiusM) || 1000)}m`]
  if (props.maxBudgetWan != null) parts.push(`预算≤${props.maxBudgetWan}万`)
  if (props.maxTransformerKva != null) parts.push(`配变≤${props.maxTransformerKva}kVA`)
  if (props.maxQueueMinutes != null) parts.push(`排队≤${props.maxQueueMinutes}分`)
  return parts.join(' · ')
})

function resetFormOnOpen() {
  pickedStaffId.value = ''
  selectedChecks.value = COMPACT_CHECK_ITEMS.slice(0, 3).map(item => item.full)
  dueMin.value = 60
  customNote.value = ''
  errorMsg.value = ''
  dispatchedReceipt.value = null
  copyFeedback.value = ''
}

watch(
  () => [props.open, props.candidate?.id, props.candidate?.code, props.regionId],
  ([isOpen]) => {
    dispatchRequest?.abort()
    dispatchRequest = null
    submitting.value = false
    if (isOpen) {
      resetFormOnOpen()
    }
  },
)

function toggleCheckItem(fullLabel) {
  const list = selectedChecks.value
  if (list.includes(fullLabel)) {
    if (list.length <= 1) return
    selectedChecks.value = list.filter(item => item !== fullLabel)
  } else {
    selectedChecks.value = [...list, fullLabel]
  }
}

async function copyTextToClipboard(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 非 HTTPS 局域网环境禁用 navigator.clipboard 时回退到隐藏文本框复制
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

function showCopyTip(text) {
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer)
  }
  copyFeedback.value = text
  copyTimer = window.setTimeout(() => {
    copyFeedback.value = ''
    copyTimer = null
  }, 2400)
}

async function handleCopyExploration() {
  const copyText = buildSite3dExplorationCopyText({
    candidate: props.candidate,
    localImpact: props.localImpact,
    stationConfig: props.stationConfig,
    cameraState: props.cameraState,
    radiusM: props.radiusM,
    staff: pickedStaff.value,
    checklist: selectedChecks.value,
    dueMin: dueMin.value,
    note: customNote.value,
    drawSummaries: props.drawSummaries,
    surveyId: dispatchedReceipt.value?.surveyId || '',
  })
  const ok = await copyTextToClipboard(copyText)
  showCopyTip(ok ? '已复制勘探信息' : '复制失败')
}

async function handleSendDispatch() {
  if (submitting.value || !pickedStaff.value) return
  if (selectedChecks.value.length === 0) {
    errorMsg.value = '请至少选择 1 项核验重点'
    return
  }
  const controller = new AbortController()
  dispatchRequest = controller
  submitting.value = true
  errorMsg.value = ''
  dispatchedReceipt.value = null
  try {
    const payload = buildSite3dDispatchPayload({
      candidate: props.candidate,
      stationConfig: props.stationConfig,
      cameraState: props.cameraState,
      radiusM: props.radiusM,
      headingDeg: props.headingDeg,
      symbologyMode: props.symbologyMode,
      landMode: props.landMode,
      maxBudgetWan: props.maxBudgetWan,
      maxTransformerKva: props.maxTransformerKva,
      maxQueueMinutes: props.maxQueueMinutes,
      staff: pickedStaff.value,
      checklist: selectedChecks.value,
      dueMin: dueMin.value,
      note: customNote.value,
      drawSummaries: props.drawSummaries,
      regionId: props.regionId,
    })
    const res = await dispatchProspectSurvey(payload, { signal: controller.signal })
    if (controller.signal.aborted) return
    const created = res?.item
    if (!created?.survey_id) throw new Error('缺少派单回执，请刷新核对')
    const surveyId = created.survey_id
    dispatchedReceipt.value = {
      surveyId,
      staffName: created.surveyor_id || payload.surveyor_id,
      dueMin: dueMin.value,
      stationName: payload.station_name,
    }
    emit('dispatched', {
      survey: created,
      payload,
      receipt: dispatchedReceipt.value,
    })
  } catch (err) {
    if (controller.signal.aborted) return
    errorMsg.value = err?.message || '派发失败，请确认登录状态与后端服务'
    if (err.status === 422) void roster.refresh()
  } finally {
    if (dispatchRequest === controller) {
      dispatchRequest = null
      submitting.value = false
    }
  }
}

onBeforeUnmount(() => {
  dispatchRequest?.abort()
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer)
    copyTimer = null
  }
})
</script>

<template>
  <section
    v-if="props.open"
    class="s3d-dispatch-card"
    :class="{ 'is-dark': props.darkTheme }"
    role="dialog"
    aria-label="派人实地核验"
  >
    <header class="sd-head">
      <div class="sd-title-wrap">
        <span class="sd-ico" aria-hidden="true">
          <svg viewBox="0 0 18 18" fill="none">
            <path
              d="M5.2 3.2h2.3l1.1 2.8-1.4 1.1a8.2 8.2 0 0 0 3.7 3.7l1.1-1.4 2.8 1.1v2.3a1.3 1.3 0 0 1-1.4 1.3C7.9 13.8 4.2 10.1 3.9 4.6a1.3 1.3 0 0 1 1.3-1.4Z"
              stroke="currentColor"
              stroke-width="1.45"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>
        <div class="sd-title-col">
          <strong class="sd-title">派人实地核验</strong>
          <span class="sd-sub" :title="targetTitle">{{ targetTitle }}</span>
        </div>
      </div>
      <button
        type="button"
        class="sd-close"
        aria-label="关闭派人核验面板"
        @click="emit('close')"
      >
        ×
      </button>
    </header>

    <div class="sd-body">
      <div class="sd-param-strip" aria-label="本次派发拟建参数">
        <span>已选参数</span>
        <strong>{{ paramSummaryText }}</strong>
      </div>

      <!-- 1. 派驻人员（仅保留姓名、距离与空闲/在途状态） -->
      <div class="sd-section">
        <div class="sd-sec-head">
          <span>派驻人员</span>
          <small>仅显示已启用的勘探人员</small>
        </div>
        <StaffPicker v-model="pickedStaffId" role="survey" :disabled="submitting" />
      </div>

      <!-- 2. 核验重点 -->
      <div class="sd-section">
        <div class="sd-sec-head">
          <span>核验重点</span>
          <small>{{ selectedChecks.length }} 项</small>
        </div>
        <div class="sd-check-pills">
          <button
            v-for="item in COMPACT_CHECK_ITEMS"
            :key="item.full"
            type="button"
            class="sd-pill"
            :class="{ 'is-on': selectedChecks.includes(item.full) }"
            :title="item.full"
            @click="toggleCheckItem(item.full)"
          >
            {{ item.short }}
          </button>
        </div>
      </div>

      <!-- 3. 到场时限 -->
      <div class="sd-section">
        <div class="sd-sec-head">
          <span>到场时限</span>
        </div>
        <div class="sd-due-row" role="group" aria-label="要求到场时限">
          <button
            v-for="opt in DUE_PILLS"
            :key="opt.min"
            type="button"
            class="sd-due-btn"
            :class="{ 'is-on': dueMin === opt.min }"
            @click="dueMin = opt.min"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>

      <!-- 4. 可选简短备注 -->
      <input
        v-model="customNote"
        class="sd-note-input"
        type="text"
        maxlength="160"
        placeholder="补充说明（选填）"
        aria-label="补充说明"
      />

      <!-- 状态反馈 -->
      <div v-if="errorMsg" class="sd-banner is-error" role="alert">
        {{ errorMsg }}
      </div>
      <div v-else-if="dispatchedReceipt" class="sd-banner is-ok" role="status">
        已派发 {{ dispatchedReceipt.staffName }} · {{ dispatchedReceipt.surveyId }}（{{ dispatchedReceipt.dueMin }}分内）
      </div>
      <div v-else-if="copyFeedback" class="sd-banner is-info" role="status">
        {{ copyFeedback }}
      </div>
    </div>

    <footer class="sd-foot">
      <button
        type="button"
        class="sd-btn is-secondary"
        title="复制当前区域勘探核验文案"
        @click="handleCopyExploration"
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="5.2" y="5.2" width="7.8" height="8.4" rx="1.6" stroke="currentColor" stroke-width="1.35" />
          <path d="M3.4 10.6H3a1.4 1.4 0 0 1-1.4-1.4V3.4A1.4 1.4 0 0 1 3 2h5.8a1.4 1.4 0 0 1 1.4 1.4v.4" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
        </svg>
        <span>{{ copyFeedback === '已复制勘探信息' ? '已复制' : '复制信息' }}</span>
      </button>

      <button
        type="button"
        class="sd-btn is-primary"
        :disabled="submitting || !pickedStaff"
        @click="handleSendDispatch"
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M13.8 2.4 7.1 9.1M13.8 2.4 9.5 13.6 7.1 9.1 2.4 6.7l11.4-4.3Z" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>{{ submitting ? '发送中…' : (dispatchedReceipt ? '再次派人' : '立即派人核验') }}</span>
      </button>
    </footer>
  </section>
</template>

<style scoped>
.s3d-dispatch-card {
  position: absolute;
  top: 12px;
  right: 64px;
  z-index: 26;
  width: min(332px, calc(100% - 84px));
  max-height: calc(100% - 28px);
  border-radius: 14px;
  border: 1px solid rgba(15, 23, 42, 0.11);
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(20px) saturate(165%);
  -webkit-backdrop-filter: blur(20px) saturate(165%);
  box-shadow: 0 16px 38px rgba(15, 23, 42, 0.17);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sd-head {
  padding: 10px 12px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sd-param-strip {
  padding: 6px 9px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.07);
  border: 1px solid rgba(37, 99, 235, 0.16);
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 11px;
  color: #334155;
}

.sd-param-strip strong {
  color: #1d4ed8;
  font-weight: 600;
  line-height: 1.35;
}

.sd-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.sd-ico {
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.11);
  color: #2563eb;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sd-ico svg {
  width: 14px;
  height: 14px;
}

.sd-title-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 1px;
}

.sd-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #0f172a;
  line-height: 1.2;
}

.sd-sub {
  font-size: 10.5px;
  color: #64748b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sd-close {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.05);
  color: #475569;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  flex-shrink: 0;
}

.sd-close:hover {
  background: rgba(15, 23, 42, 0.1);
  color: #0f172a;
}

.sd-body {
  padding: 10px 12px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.sd-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sd-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  color: #334155;
}

.sd-sec-head small {
  font-size: 10px;
  font-weight: 500;
  color: #64748b;
}



.sd-check-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.sd-pill {
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #f8fafc;
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.sd-pill.is-on {
  background: rgba(37, 99, 235, 0.12);
  border-color: rgba(37, 99, 235, 0.42);
  color: #1d4ed8;
  font-weight: 600;
}

.sd-due-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}

.sd-due-btn {
  height: 28px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.11);
  background: #f8fafc;
  color: #475569;
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
}

.sd-due-btn.is-on {
  background: rgba(37, 99, 235, 0.11);
  border-color: rgba(37, 99, 235, 0.42);
  color: #1d4ed8;
}

.sd-note-input {
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid rgba(15, 23, 42, 0.12);
  background: #ffffff;
  color: #0f172a;
  font-size: 11px;
  font-family: inherit;
}

.sd-banner {
  padding: 6px 9px;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 600;
}

.sd-banner.is-ok {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #047857;
}

.sd-banner.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #b91c1c;
}

.sd-banner.is-info {
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1d4ed8;
}

.sd-foot {
  padding: 9px 12px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  display: flex;
  align-items: center;
  gap: 7px;
}

.sd-btn {
  height: 31px;
  padding: 0 11px;
  border-radius: 8px;
  font-size: 11.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  cursor: pointer;
}

.sd-btn svg {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}

.sd-btn.is-secondary {
  border: 1px solid rgba(15, 23, 42, 0.14);
  background: #ffffff;
  color: #334155;
}

.sd-btn.is-secondary:hover {
  border-color: #2563eb;
  color: #2563eb;
}

.sd-btn.is-primary {
  flex: 1;
  border: 1px solid #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.sd-btn.is-primary:hover:not(:disabled) {
  background: #1d4ed8;
}

.sd-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* 暗夜主题适配 */
.s3d-dispatch-card.is-dark {
  background: rgba(24, 24, 29, 0.96);
  border-color: rgba(255, 255, 255, 0.12);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.55);
}

.s3d-dispatch-card.is-dark .sd-head,
.s3d-dispatch-card.is-dark .sd-foot {
  border-color: rgba(255, 255, 255, 0.09);
}

.s3d-dispatch-card.is-dark .sd-ico {
  background: rgba(16, 232, 160, 0.14);
  color: #10e8a0;
}

.s3d-dispatch-card.is-dark .sd-title {
  color: #f4f4f5;
}

.s3d-dispatch-card.is-dark .sd-sub,
.s3d-dispatch-card.is-dark .sd-sec-head {
  color: #a1a1aa;
}


.s3d-dispatch-card.is-dark .sd-pill,
.s3d-dispatch-card.is-dark .sd-due-btn,
.s3d-dispatch-card.is-dark .sd-note-input,
.s3d-dispatch-card.is-dark .sd-btn.is-secondary {
  background: rgba(39, 39, 46, 0.85);
  border-color: rgba(255, 255, 255, 0.12);
  color: #e4e4e7;
}


.s3d-dispatch-card.is-dark .sd-pill.is-on,
.s3d-dispatch-card.is-dark .sd-due-btn.is-on {
  background: rgba(16, 232, 160, 0.14);
  border-color: rgba(16, 232, 160, 0.55);
  color: #10e8a0;
}

.s3d-dispatch-card.is-dark .sd-close {
  background: rgba(255, 255, 255, 0.08);
  color: #d4d4d8;
}
</style>
