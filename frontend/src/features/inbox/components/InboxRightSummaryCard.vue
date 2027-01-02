<script setup>
// 中右区：移动端事件处置面板（Design System 视觉规范 + 工单处置闭环结构）。
// 与底部移动端回传表和中左站内枪位矩阵双向联动，严守封枪 hasValidRepairReport 门禁与 null !== 0。
import { computed, inject, ref, watch } from 'vue'
import DsIcon from './DsIcon.vue'
import { canSendDecision } from '../models/arrivalDecision.js'
import { INBOX_BAY_LABEL, INBOX_ROLES } from '../models/stationInboxModel.js'
import { hasValidRepairReport } from '../../service/models/mobileCollabHelpers.js'
import {
  ERROR_REPORT_CATEGORY_MAP,
  ERROR_REPORT_STAGE_META,
} from '../../auth/api/errorReportsApi.js'

const props = defineProps({
  record: {
    type: Object,
    default: null,
  },
  records: {
    type: Array,
    default: () => [],
  },
  stationSnapshot: {
    type: Object,
    default: null,
  },
  selectedBay: {
    type: Object,
    default: null,
  },
  busy: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits([
  'select-record',
  'locate-record',
  'update-status',
  'dispatch-record',
  'open-lightbox',
  'open-quickfix',
  'open-state-control',
  'run-sim',
])

const openArrivalDecision = inject('openArrivalDecision', null)

const remarkDraft = ref('')

const backend = computed(() => props.record?.raw?.backend || null)

watch(
  () => props.record?.id,
  () => {
    remarkDraft.value = backend.value?.handle_note || ''
  },
  { immediate: true },
)

const openList = computed(() => (
  Array.isArray(props.records) ? props.records.filter(r => r && r.status !== 'closed') : []
))

const currentIndex = computed(() => {
  if (!props.record?.id) return -1
  return openList.value.findIndex(r => r.id === props.record.id)
})

function stepRecord(delta) {
  const list = openList.value
  if (list.length <= 1) return
  const idx = currentIndex.value >= 0 ? currentIndex.value : 0
  const next = list[(idx + delta + list.length) % list.length]
  if (next?.id) emit('select-record', next.id)
}

// 统一解析四态流转阶段：OPEN / ACKED / DISPATCHED / RESOLVED
const stageInfo = computed(() => {
  const rec = props.record
  if (!rec) return { code: 'OPEN', label: '待处理', tone: 'pending' }
  const rawStage = String(backend.value?.dispatch_stage || '').toUpperCase()
  if (ERROR_REPORT_STAGE_META[rawStage]) {
    return { code: rawStage, ...ERROR_REPORT_STAGE_META[rawStage] }
  }
  if (rec.status === 'closed') return { code: 'RESOLVED', label: '已解决', tone: 'resolved' }
  if (rec.status === 'awaiting') return { code: 'DISPATCHED', label: '已派修', tone: 'processing' }
  if (rec.status === 'pending' || rec.status === 'needmore') return { code: 'ACKED', label: 'PC已确认', tone: 'acked' }
  return { code: 'OPEN', label: '待处理', tone: 'pending' }
})

const severityLabel = computed(() => {
  const sev = String(backend.value?.severity || props.record?.prio || '').toLowerCase()
  if (sev === 'high' || sev === 'urgent') return '紧急'
  if (sev === 'low') return '一般'
  if (sev === 'mid' || sev === 'medium') return '重要'
  return '—'
})

const categoryLabel = computed(() => {
  const cat = backend.value?.category
  if (cat && ERROR_REPORT_CATEGORY_MAP[cat]) return ERROR_REPORT_CATEGORY_MAP[cat]
  if (props.record?.role && INBOX_ROLES[props.record.role]) {
    return `${INBOX_ROLES[props.record.role].name}回传`
  }
  return '现场异常'
})

const bayChipText = computed(() => {
  const rec = props.record
  if (!rec) return ''
  if (backend.value?.bay_id) return `枪位 ${backend.value.bay_id}`
  if (rec.bayNo) return `枪位 ${rec.bayNo}`
  if (rec.plot) return `地块 ${rec.plot}`
  return ''
})

const altBayChipText = computed(() => (
  backend.value?.alt_bay ? `推荐换桩 ${backend.value.alt_bay}` : ''
))

const deviceAndSourceText = computed(() => {
  const rec = props.record
  if (!rec) return '—'
  const b = backend.value
  const who = b?.device_info?.model || b?.reporter_name || rec.origin?.device || rec.origin?.who || ''
  const src = b?.device_info?.client || b?.source || (rec.origin?.who && rec.origin?.device ? rec.origin.who : '')
  const phone = b?.reporter_phone ? ` (${b.reporter_phone})` : ''
  const parts = [who, src].filter(Boolean)
  return parts.length ? `${parts.join(' · ')}${phone}` : '—'
})

function formatIsoTime(iso) {
  if (!iso) return ''
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 16)
  const p = n => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())} ${p(dt.getHours())}:${p(dt.getMinutes())}`
}

const timeAndLocationText = computed(() => {
  const rec = props.record
  if (!rec) return '—'
  const b = backend.value
  const timePart = formatIsoTime(b?.created_at || rec.createdAt) || rec.recvAt || '—'
  const lng = Number(b?.lng ?? rec.lng ?? props.stationSnapshot?.station?.lng)
  const lat = Number(b?.lat ?? rec.lat ?? props.stationSnapshot?.station?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) {
    return `${timePart} · ${lng.toFixed(4)}, ${lat.toFixed(4)}`
  }
  const gps = rec.origin?.gps || ''
  return gps ? `${timePart} · ${gps}` : timePart
})

const faultTags = computed(() => {
  const labels = backend.value?.fault_labels
  if (Array.isArray(labels) && labels.length > 0) return labels
  return Array.isArray(props.record?.flags) ? props.record.flags : []
})

const descriptionText = computed(() => (
  backend.value?.description || props.record?.desc || props.record?.title || '暂无现场异常文字描述'
))

const prePhotos = computed(() => {
  const b = backend.value
  if (Array.isArray(b?.photo_urls) && b.photo_urls.length > 0) {
    return b.photo_urls.map((src, idx) => ({ src, label: `修前实拍 ${idx + 1}`, time: formatIsoTime(b.created_at) }))
  }
  const shots = Array.isArray(props.record?.shots) ? props.record.shots : []
  return shots
    .filter(s => s?.src && !String(s.label || '').includes('修后'))
    .map((s, idx) => ({ src: s.src, label: s.label || `现场实拍 ${idx + 1}`, time: s.time || props.record?.recvAt || '' }))
})

const afterPhotos = computed(() => {
  const b = backend.value
  if (Array.isArray(b?.after_photo_urls) && b.after_photo_urls.length > 0) {
    return b.after_photo_urls.map((src, idx) => ({ src, label: `修后验收 ${idx + 1}`, time: formatIsoTime(b.repair_submitted_at) }))
  }
  const shots = Array.isArray(props.record?.shots) ? props.record.shots : []
  return shots
    .filter(s => s?.src && String(s.label || '').includes('修后'))
    .map((s, idx) => ({ src: s.src, label: s.label || `修后验收 ${idx + 1}`, time: s.time || props.record?.recvAt || '' }))
})

// 封枪验收门禁：严守 hasValidRepairReport
const isSealedBayRecord = computed(() => {
  const rec = props.record
  if (!rec) return false
  if (backend.value?.bay_sealed) return true
  if (!backend.value && rec.raw?.event === 'fault.reported' && !rec.actions?.some(a => a.key === 'unseal')) {
    return true
  }
  return false
})

const repairReportValid = computed(() => {
  const rec = props.record
  if (!rec) return false
  if (backend.value) return hasValidRepairReport(backend.value)
  return Boolean(rec.actions?.some(a => a.key === 'unseal'))
})

const canAcceptUnlock = computed(() => {
  const rec = props.record
  if (!rec || props.busy || stageInfo.value.code === 'RESOLVED') return false
  if (isSealedBayRecord.value) return repairReportValid.value
  return true
})

const unlockDisabledReason = computed(() => {
  if (!props.record) return ''
  if (stageInfo.value.code === 'RESOLVED') return '该工单已闭环'
  if (isSealedBayRecord.value && !repairReportValid.value) {
    return '封枪门禁：须待运维提交修后实拍与修复说明后方可验收解锁'
  }
  return ''
})

const canAck = computed(() => (
  Boolean(props.record) && !props.busy && stageInfo.value.code === 'OPEN'
))

const canDispatch = computed(() => {
  const rec = props.record
  if (!rec || props.busy || stageInfo.value.code === 'RESOLVED') return false
  return rec.role !== 'survey'
})

const dispatchLabel = computed(() => (
  backend.value?.category === 'occupied' || props.record?.flags?.includes('油车占位')
    ? '派清场单'
    : '派单维修'
))

const canLocate = computed(() => {
  const rec = props.record
  if (!rec) return false
  return Boolean(
    rec.stationId
    || rec.stationName
    || (Number.isFinite(Number(backend.value?.lng ?? rec.lng)) && Number.isFinite(Number(backend.value?.lat ?? rec.lat))),
  )
})

// 预览到站双方案：真实后端单严格按 canSendDecision；本地演练单有站点和枪号时构造只读预览上下文直连 ArrivalDecisionDialog
const arrivalReportPayload = computed(() => {
  const rec = props.record
  if (!rec) return null
  if (backend.value) {
    return canSendDecision(backend.value) ? backend.value : null
  }
  if (rec.stationId && rec.bayNo && rec.status !== 'closed') {
    const isOccupied = rec.flags?.includes('油车占位') || rec.raw?.event === 'owner.feedback'
    return {
      station_id: rec.stationId,
      station_name: rec.stationName || '充电站',
      bay_id: rec.bayNo,
      category: isOccupied ? 'occupied' : 'device_fault',
      ticket_code: rec.id,
      device_id: 'sim-preview',
      reporter_role: 'owner',
      dispatch_stage: stageInfo.value.code,
      status: 'pending',
    }
  }
  return null
})

function handleOpenArrival() {
  if (!arrivalReportPayload.value || !openArrivalDecision) return
  openArrivalDecision(arrivalReportPayload.value)
}

function handleOpenPhoto(photo) {
  if (!photo?.src) return
  emit('open-lightbox', {
    src: photo.src,
    title: `${props.record?.stationName || '现场'} · ${photo.label}`,
    caption: photo.time ? `拍摄/同步时间 ${photo.time}` : '移动端现场实拍',
  })
}

function handleBayStateQuickControl() {
  if (!props.stationSnapshot?.station || !props.selectedBay) return
  const b = props.selectedBay
  const nextState = b.st === 'fault' ? 'idle' : 'fault'
  const label = b.st === 'fault' ? '恢复枪位空闲' : '人工封枪停服'
  emit('open-state-control', {
    station: props.stationSnapshot.station,
    bay: b,
    targetState: nextState,
    actionLabel: label,
  })
}
</script>

<template>
  <section class="ds-triage-card" aria-label="移动端事件处置面板">
    <!-- 顶部栏：面板标题 + 队列翻页 -->
    <header class="ds-tc-bar">
      <div class="ds-tc-bar-left">
        <span class="ds-tc-bar-ico" aria-hidden="true">
          <DsIcon name="send" :size="14" />
        </span>
        <h2>移动端事件处置</h2>
        <span v-if="openList.length > 0" class="ds-tc-queue ds-num">
          {{ currentIndex >= 0 ? currentIndex + 1 : 1 }}/{{ openList.length }}
        </span>
      </div>
      <div v-if="openList.length > 1" class="ds-tc-nav">
        <button type="button" class="ds-tc-nav-btn" title="上一条事件" aria-label="上一条事件" @click="stepRecord(-1)">‹</button>
        <button type="button" class="ds-tc-nav-btn" title="下一条事件" aria-label="下一条事件" @click="stepRecord(1)">›</button>
      </div>
    </header>

    <!-- 若中左站内枪位矩阵选中了某枪，展示紧凑枪位联动条 -->
    <div v-if="props.selectedBay && props.stationSnapshot" class="ds-tc-bay-strip">
      <span class="ds-tc-bay-info ds-num">
        已选 <strong>{{ props.selectedBay.no }} 枪</strong>
        · {{ INBOX_BAY_LABEL[props.selectedBay.st]?.label || props.selectedBay.st }}
        <template v-if="props.selectedBay.kw != null"> · {{ Math.round(props.selectedBay.kw) }}kW</template>
        <template v-if="props.selectedBay.soc != null"> · {{ Math.round(props.selectedBay.soc) }}%</template>
      </span>
      <button type="button" class="ds-tc-bay-btn" @click="handleBayStateQuickControl">
        {{ props.selectedBay.st === 'fault' ? '解封枪位' : '调整状态' }}
      </button>
    </div>

    <template v-if="props.record">
      <!-- 头部：工单号 · 站名 + 枪位胶囊 + 阶段徽章 -->
      <div class="ds-tc-head">
        <div class="ds-tc-head-main">
          <h3 class="ds-tc-title" :title="`${props.record.id} · ${props.record.stationName || ''}`">
            <span class="ds-num">{{ props.record.id }}</span>
            <span class="ds-tc-dot-sep">·</span>
            <span>{{ props.record.stationName || '未绑定站点' }}</span>
          </h3>
          <div class="ds-tc-chips">
            <span v-if="bayChipText" class="ds-tc-chip is-blue ds-num">{{ bayChipText }}</span>
            <span v-if="altBayChipText" class="ds-tc-chip ds-num">{{ altBayChipText }}</span>
            <span class="ds-tc-chip">{{ categoryLabel }}</span>
          </div>
        </div>
        <span class="ds-tc-stage" :class="`stage-${stageInfo.code.toLowerCase()}`">
          {{ stageInfo.code }} · {{ stageInfo.label }}
        </span>
      </div>

      <!-- 中间详情滚动区：元信息 / 描述 / 实拍 / 门禁提示 / 备注独立滚动 -->
      <div class="ds-tc-scroll">
        <!-- 浅底元信息卡（左右对齐） -->
        <dl class="ds-tc-dl">
          <div class="ds-tc-dl-row">
            <dt>流转进度 / 严重度</dt>
            <dd>{{ stageInfo.label }} · {{ severityLabel }}</dd>
          </div>
          <div class="ds-tc-dl-row">
            <dt>上报设备 / 来源</dt>
            <dd :title="deviceAndSourceText">{{ deviceAndSourceText }}</dd>
          </div>
          <div class="ds-tc-dl-row">
            <dt>上报时间 / 定位</dt>
            <dd class="ds-num" :title="timeAndLocationText">{{ timeAndLocationText }}</dd>
          </div>
        </dl>

        <!-- 故障标签 -->
        <div v-if="faultTags.length > 0" class="ds-tc-tags">
          <span v-for="tag in faultTags.slice(0, 4)" :key="tag" class="ds-tc-tag">{{ tag }}</span>
        </div>

        <!-- 现场异常描述框 -->
        <div class="ds-tc-desc">
          <span class="ds-tc-sec-lbl">现场异常描述</span>
          <p>{{ descriptionText }}</p>
        </div>

        <!-- 现场实拍（点击放大，复用现有灯箱） -->
        <div v-if="prePhotos.length > 0 || afterPhotos.length > 0" class="ds-tc-photos">
          <div v-if="prePhotos.length > 0" class="ds-tc-photo-group">
            <span class="ds-tc-sec-lbl">现场实拍（点击放大）</span>
            <div class="ds-tc-photo-strip">
              <button
                v-for="(photo, idx) in prePhotos"
                :key="`pre-${idx}-${photo.src}`"
                type="button"
                class="ds-tc-photo-btn"
                @click="handleOpenPhoto(photo)"
              >
                <img :src="photo.src" :alt="photo.label" />
              </button>
            </div>
          </div>

          <div v-if="afterPhotos.length > 0" class="ds-tc-photo-group">
            <span class="ds-tc-sec-lbl is-ok">修后验收实拍（点击放大）</span>
            <div class="ds-tc-photo-strip">
              <button
                v-for="(photo, idx) in afterPhotos"
                :key="`after-${idx}-${photo.src}`"
                type="button"
                class="ds-tc-photo-btn is-after"
                @click="handleOpenPhoto(photo)"
              >
                <img :src="photo.src" :alt="photo.label" />
              </button>
            </div>
          </div>
        </div>

        <!-- 封枪门禁提示 -->
        <div v-if="backend?.repair_reject_reason" class="ds-tc-gate is-warn">
          已退回返工 · {{ backend.repair_reject_reason }}
        </div>
        <div v-else-if="isSealedBayRecord && repairReportValid" class="ds-tc-gate is-ok">
          已收到完整修后报告单，可点击下方「验收解锁」恢复枪位投运
        </div>
        <div v-else-if="isSealedBayRecord" class="ds-tc-gate is-locked">
          <DsIcon name="lock" :size="13" />
          <span>封枪门禁：等待运维端提交修后实拍与维修说明后方可验收解锁</span>
        </div>

        <!-- 处理备注文本域 -->
        <label class="ds-tc-note">
          <span class="ds-tc-sec-lbl">处理备注（将同步回手机端「近期上报进度」）</span>
          <textarea
            v-model="remarkDraft"
            rows="2"
            placeholder="填写派单人员、排查结论或恢复时间…"
          ></textarea>
        </label>
      </div>

      <!-- 操作按钮区：上排次操作 + 下排主流转 -->
      <div class="ds-tc-actions">
        <div class="ds-tc-act-row is-sub">
          <button
            type="button"
            class="ds-tc-btn"
            :disabled="!canLocate"
            @click="emit('locate-record', props.record)"
          >
            <DsIcon name="map" :size="13" />
            <span>定位现场</span>
          </button>
          <button
            type="button"
            class="ds-tc-btn is-accent-outline"
            :disabled="!arrivalReportPayload || !openArrivalDecision"
            :title="arrivalReportPayload ? '对比留站等待与邻站分流耗时' : '仅车主故障/占位工单支持预览到站双方案'"
            @click="handleOpenArrival"
          >
            <DsIcon name="car" :size="13" />
            <span>预览到站双方案</span>
          </button>
          <button
            v-if="props.record.uploadIssue"
            type="button"
            class="ds-tc-btn is-warn-outline"
            @click="emit('open-quickfix', props.record.id)"
          >
            <DsIcon name="wrench" :size="13" />
            <span>快速纠偏</span>
          </button>
        </div>

        <div class="ds-tc-act-row is-main">
          <button
            type="button"
            class="ds-tc-btn"
            :class="{ 'is-primary': canAck }"
            :disabled="!canAck"
            @click="emit('update-status', { record: props.record, stage: 'ACKED', note: remarkDraft })"
          >
            确认收到
          </button>
          <button
            type="button"
            class="ds-tc-btn"
            :class="{ 'is-primary': stageInfo.code === 'ACKED' && canDispatch }"
            :disabled="!canDispatch"
            @click="emit('dispatch-record', { record: props.record, note: remarkDraft })"
          >
            {{ dispatchLabel }}
          </button>
          <button
            type="button"
            class="ds-tc-btn is-ok"
            :disabled="!canAcceptUnlock"
            :title="unlockDisabledReason || '验收修复并解锁枪位'"
            @click="emit('update-status', { record: props.record, stage: 'RESOLVED', note: remarkDraft })"
          >
            <DsIcon :name="canAcceptUnlock ? 'check' : 'lock'" :size="13" />
            <span>验收解锁</span>
          </button>
        </div>
      </div>
    </template>

    <!-- 空态：暂无待处置回传事件 -->
    <div v-else class="ds-tc-empty">
      <span class="ds-tc-empty-ico" aria-hidden="true">
        <DsIcon name="check" :size="20" />
      </span>
      <strong>当前暂无未闭环的移动端事件</strong>
      <p>可点击底部回传表任意行查看处置，或点击上方「演练」生成模拟故障/占位事件体验完整流转。</p>
      <button type="button" class="ds-tc-btn is-primary" @click="emit('run-sim', 'pack')">
        <DsIcon name="bolt" :size="13" />
        <span>一键生成演练事件</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.ds-triage-card {
  --tc-surface: var(--ds-surface, #ffffff);
  --tc-subtle: var(--ds-surface-subtle, #f5f6f8);
  --tc-hover: var(--ds-surface-hover, #eef1f6);
  --tc-border: var(--ds-border, rgba(24, 24, 27, 0.09));
  --tc-border-strong: var(--ds-border-strong, rgba(24, 24, 27, 0.18));
  --tc-text-1: var(--ds-text-1, #094067);
  --tc-text-2: var(--ds-text-2, #5f6c7b);
  --tc-text-3: var(--ds-text-3, #66788a);
  --tc-accent: var(--ds-accent, #3da9fc);
  --tc-ok: var(--ds-ok, #0e7c61);
  --tc-warn: var(--ds-warn, #b4690e);
  --tc-danger: var(--ds-danger, #ef4565);
  --tc-density: var(--ds-density, 1);
  --tc-font-scale: var(--ds-font-scale, 1);

  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  gap: 0;
  width: 100%;
  padding: 0;
  border: 1px solid var(--tc-border-strong);
  border-radius: var(--ds-radius-card, 14px);
  background: var(--tc-surface);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.06), 0 12px 26px -8px rgba(15, 23, 42, 0.12);
  color: var(--tc-text-1);
  font-size: calc(12.5px * var(--tc-font-scale));
  font-family: var(--ds-font-sans, inherit);
}

.ds-triage-card *,
.ds-triage-card *::before,
.ds-triage-card *::after {
  box-sizing: border-box;
}

.ds-num {
  font-variant-numeric: tabular-nums;
}

/* 中间详情独立滚动区：头部与底部按钮栏都不随内容滚飞 */
.ds-tc-scroll {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: calc(10px * var(--tc-density));
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--tc-text-3) 32%, transparent) transparent;
  padding: calc(10px * var(--tc-density)) calc(15px * var(--tc-density));
}

.ds-tc-scroll::-webkit-scrollbar { width: 6px; }
.ds-tc-scroll::-webkit-scrollbar-track { background: transparent; }
.ds-tc-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--tc-text-3) 28%, transparent);
  border-radius: 999px;
  border: 1px solid transparent;
  background-clip: content-box;
}
.ds-tc-scroll::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--tc-text-3) 48%, transparent);
  background-clip: content-box;
}

.ds-tc-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 15px;
  border-bottom: 1px solid var(--tc-border);
  background: color-mix(in srgb, var(--tc-warn) 8%, var(--tc-subtle));
}

.ds-tc-bar-left {
  display: flex;
  align-items: center;
  gap: 7px;
}

.ds-tc-bar-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: #f59e0b;
  color: #ffffff;
}

.ds-tc-bar h2 {
  margin: 0;
  font-size: calc(14px * var(--tc-font-scale));
  font-weight: 650;
}

.ds-tc-queue {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--tc-subtle);
  color: var(--tc-text-2);
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 600;
}

.ds-tc-nav {
  display: inline-flex;
  gap: 4px;
}

.ds-tc-nav-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--tc-border);
  background: var(--tc-surface);
  color: var(--tc-text-2);
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}

.ds-tc-nav-btn:hover {
  background: var(--tc-subtle);
  color: var(--tc-text-1);
}

/* 枪位矩阵联动条 */
.ds-tc-bay-strip {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 8px 15px 0;
  padding: 6px 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid color-mix(in srgb, var(--tc-accent) 26%, transparent);
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.08));
  font-size: calc(11.5px * var(--tc-font-scale));
}

.ds-tc-bay-info {
  color: var(--tc-text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-tc-bay-btn {
  flex: none;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--tc-accent) 36%, transparent);
  background: var(--tc-surface);
  color: var(--tc-accent);
  font: inherit;
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 600;
  cursor: pointer;
}

.ds-tc-bay-btn:hover {
  background: var(--tc-accent);
  color: #ffffff;
}

/* 工单头部 */
.ds-tc-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 15px 4px;
}

.ds-tc-head-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ds-tc-title {
  margin: 0;
  font-size: calc(13.5px * var(--tc-font-scale));
  font-weight: 650;
  line-height: 1.35;
  color: var(--tc-text-1);
  overflow-wrap: anywhere;
}

.ds-tc-dot-sep {
  margin: 0 5px;
  color: var(--tc-text-3);
}

.ds-tc-chips {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ds-tc-chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--tc-subtle);
  color: var(--tc-text-2);
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 550;
}

.ds-tc-chip.is-blue {
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.1));
  color: var(--tc-accent);
  font-weight: 600;
}

.ds-tc-stage {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 650;
  white-space: nowrap;
}

.ds-tc-stage.stage-open {
  background: var(--ds-danger-soft, rgba(220, 38, 38, 0.1));
  color: var(--tc-danger);
}

.ds-tc-stage.stage-acked {
  background: var(--ds-warn-soft, rgba(217, 119, 6, 0.12));
  color: var(--tc-warn);
}

.ds-tc-stage.stage-dispatched {
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.12));
  color: var(--tc-accent);
}

.ds-tc-stage.stage-resolved {
  background: var(--ds-ok-soft, rgba(22, 163, 74, 0.12));
  color: var(--tc-ok);
}

/* 浅底元信息卡（左右对齐） */
.ds-tc-dl {
  margin: 0;
  padding: 9px 11px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--tc-border);
  background: var(--tc-subtle);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ds-tc-dl-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.ds-tc-dl dt {
  flex: none;
  color: var(--tc-text-3);
  font-size: calc(11.5px * var(--tc-font-scale));
}

.ds-tc-dl dd {
  margin: 0;
  min-width: 0;
  text-align: right;
  color: var(--tc-text-1);
  font-size: calc(11.5px * var(--tc-font-scale));
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-tc-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ds-tc-tag {
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--ds-danger-soft, rgba(220, 38, 38, 0.09));
  color: var(--tc-danger);
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 600;
}

.ds-tc-sec-lbl {
  display: block;
  font-size: calc(11px * var(--tc-font-scale));
  font-weight: 600;
  color: var(--tc-text-3);
  margin-bottom: 4px;
}

.ds-tc-sec-lbl.is-ok {
  color: var(--tc-ok);
}

.ds-tc-desc {
  padding: 10px 12px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid color-mix(in srgb, var(--tc-danger) 20%, var(--tc-border));
  background: color-mix(in srgb, var(--tc-danger) 4%, var(--tc-surface));
}

.ds-tc-desc p {
  margin: 0;
  color: var(--tc-text-1);
  font-size: calc(12px * var(--tc-font-scale));
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* 实拍缩略图 */
.ds-tc-photos {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ds-tc-photo-strip {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ds-tc-photo-btn {
  width: 68px;
  height: 52px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--tc-border);
  overflow: hidden;
  background: var(--tc-subtle);
  cursor: pointer;
  transition: transform 140ms ease-out, border-color 140ms ease-out;
}

.ds-tc-photo-btn:hover {
  border-color: var(--tc-accent);
  transform: translateY(-1px);
}

.ds-tc-photo-btn.is-after {
  border-color: color-mix(in srgb, var(--tc-ok) 45%, transparent);
}

.ds-tc-photo-btn img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 封枪门禁提示条 */
.ds-tc-gate {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: calc(11.5px * var(--tc-font-scale));
  line-height: 1.4;
}

.ds-tc-gate.is-locked {
  background: var(--ds-warn-soft, rgba(217, 119, 6, 0.1));
  color: var(--tc-warn);
  border: 1px solid color-mix(in srgb, var(--tc-warn) 28%, transparent);
}

.ds-tc-gate.is-ok {
  background: var(--ds-ok-soft, rgba(22, 163, 74, 0.1));
  color: var(--tc-ok);
  border: 1px solid color-mix(in srgb, var(--tc-ok) 28%, transparent);
}

.ds-tc-gate.is-warn {
  background: var(--ds-danger-soft, rgba(220, 38, 38, 0.1));
  color: var(--tc-danger);
  border: 1px solid color-mix(in srgb, var(--tc-danger) 28%, transparent);
}

/* 备注文本域 */
.ds-tc-note textarea {
  width: 100%;
  resize: vertical;
  min-height: 54px;
  padding: 8px 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--tc-border);
  background: var(--tc-surface);
  color: var(--tc-text-1);
  font: inherit;
  font-size: calc(12px * var(--tc-font-scale));
  line-height: 1.45;
  outline: none;
}

.ds-tc-note textarea:focus {
  border-color: var(--tc-accent);
  box-shadow: 0 0 0 2px var(--ds-accent-soft, rgba(37, 99, 235, 0.14));
}

/* 操作按钮区：吸底固定，分层区分辅助操作 / 演练纠偏 / 主处置 / 锁定门禁 */
.ds-tc-actions {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 15px 12px;
  border-top: 1px solid var(--tc-border);
  background: var(--tc-subtle);
}

.ds-tc-act-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.ds-tc-act-row.is-sub {
  padding-bottom: 8px;
  border-bottom: 1px dashed var(--tc-border-strong);
}

.ds-tc-act-row.is-main {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ds-tc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px solid var(--tc-border-strong);
  background: var(--tc-surface);
  color: var(--tc-text-1);
  font: inherit;
  font-size: calc(12px * var(--tc-font-scale));
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease-out, border-color 140ms ease-out, transform 140ms ease-out, box-shadow 140ms ease-out;
}

.ds-tc-act-row.is-sub > .ds-tc-btn:not(.is-warn-outline) {
  height: 29px;
  background: transparent;
  border-color: var(--tc-border);
  color: var(--tc-text-2);
}

.ds-tc-act-row.is-sub > .ds-tc-btn:not(.is-warn-outline):hover:not(:disabled) {
  background: var(--tc-subtle);
  border-color: var(--tc-border-strong);
  color: var(--tc-text-1);
}

.ds-tc-btn:hover:not(:disabled) {
  background: var(--tc-hover);
}

.ds-tc-btn:active:not(:disabled) {
  transform: scale(0.985);
}

.ds-tc-btn:disabled {
  background: var(--tc-subtle);
  border-color: var(--tc-border);
  color: var(--tc-text-3);
  box-shadow: none;
  opacity: 0.82;
  cursor: not-allowed;
}

.ds-tc-btn.is-primary {
  border-color: transparent;
  background: var(--tc-accent);
  color: var(--ds-on-accent, #ffffff);
  box-shadow: 0 3px 10px color-mix(in srgb, var(--tc-accent) 28%, transparent);
}

.ds-tc-btn.is-primary:hover:not(:disabled) {
  background: var(--ds-accent-strong, #1d4ed8);
}

.ds-tc-btn.is-accent-outline {
  border-color: color-mix(in srgb, var(--tc-accent) 36%, transparent);
  color: var(--tc-accent);
}

.ds-tc-btn.is-accent-outline:hover:not(:disabled) {
  background: var(--ds-accent-soft, rgba(37, 99, 235, 0.1));
}

.ds-tc-btn.is-warn-outline {
  border: 1.5px dashed color-mix(in srgb, var(--tc-warn) 72%, transparent);
  background: var(--ds-warn-soft, rgba(217, 119, 6, 0.1));
  color: var(--tc-warn);
}

.ds-tc-btn.is-warn-outline:hover:not(:disabled) {
  background: color-mix(in srgb, var(--tc-warn) 18%, var(--tc-surface));
  border-color: var(--tc-warn);
}

.ds-tc-btn.is-ok:not(:disabled) {
  border-color: transparent;
  background: var(--tc-ok);
  color: #ffffff;
  box-shadow: 0 3px 10px color-mix(in srgb, var(--tc-ok) 28%, transparent);
}

.ds-tc-btn.is-ok:hover:not(:disabled) {
  filter: brightness(0.94);
}

.ds-tc-btn.is-ok:disabled {
  background: var(--tc-subtle);
  border-color: var(--tc-border);
  color: var(--tc-text-3);
  box-shadow: none;
}

/* 空态 */
.ds-tc-empty {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 20px 14px;
  border-radius: var(--ds-radius-control, 8px);
  border: 1px dashed var(--tc-border-strong);
  background: var(--tc-subtle);
}

.ds-tc-empty-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: var(--ds-ok-soft, rgba(22, 163, 74, 0.12));
  color: var(--tc-ok);
}

.ds-tc-empty strong {
  font-size: calc(13.5px * var(--tc-font-scale));
  color: var(--tc-text-1);
}

.ds-tc-empty p {
  margin: 0;
  max-width: 280px;
  font-size: calc(12px * var(--tc-font-scale));
  line-height: 1.5;
  color: var(--tc-text-3);
}
</style>
