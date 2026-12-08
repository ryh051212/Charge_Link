<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  buildErrorReportPairQrUrl,
  deleteErrorReport,
  ERROR_REPORT_CATEGORY_MAP,
  ERROR_REPORT_STAGE_META,
  fetchErrorReportPairInfo,
  fetchErrorReports,
  importBridgeErrorReports,
  markAllErrorReportsRead,
  patchErrorReport,
  resetErrorReportPairToken,
  submitMobileErrorReport,
} from '../api/errorReportsApi.js'

const STAGE_DEFAULT_REMARKS = {
  ACKED: 'PC 报错台已确认收到异常，正在核对监控记录',
  DISPATCHED: '已派单至许昌魏都运维组前往现场检修',
  RESOLVED: '现场桩体已修复恢复投运，10 度超充券已到账',
}

const props = defineProps({
  active: {
    type: Boolean,
    default: false,
  },
  searchQuery: {
    type: String,
    default: '',
  },
  unreadCount: {
    type: Number,
    default: 0,
  },
  existingStations: {
    type: Array,
    default: () => [],
  },
  sseConnected: {
    type: Boolean,
    default: false,
  },
  liveReportEvent: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits([
  'unread-count-change',
  'total-count-change',
  'focus-report-location',
])

const reportsItems = ref([])
const reportsTotal = ref(0)
const reportsUnreadCount = ref(props.unreadCount || 0)
const reportsStatusFilter = ref('') // '' | 'pending' | 'processing' | 'resolved'
const reportsLoading = ref(false)
const reportsError = ref('')
const reportsNotice = ref('')
const selectedReportId = ref(null)
const editingReportNote = ref('')
const busyReportAction = ref(false)
const simulatingMobileReport = ref(false)

// 手机端配对卡片（CL-PROTO/1.0）
const showPairCard = ref(false)
const pairInfo = ref(null)
const pairLoading = ref(false)
const customBaseInput = ref('')
const appliedCustomBase = ref('')
const qrNonce = ref(1)
const importingBridge = ref(false)

// 提示音与现场照片放大预览
const soundEnabled = ref(true)
const lightboxPhotoUrl = ref('')

let reportsAbortController = null
let reportsSearchTimer = null
const markingReadIds = new Set()

watch(() => props.unreadCount, (val) => {
  if (typeof val === 'number' && Number.isFinite(val)) {
    reportsUnreadCount.value = val
  }
})

const selectedReport = computed(() => (
  reportsItems.value.find(item => item.id === selectedReportId.value) || reportsItems.value[0] || null
))

const pairQrSrc = computed(() => buildErrorReportPairQrUrl(appliedCustomBase.value, qrNonce.value))

function syncSelectedReport(report) {
  selectedReportId.value = report?.id ?? null
  editingReportNote.value = report?.handle_note || ''
}

function formatReportCategory(key) {
  return ERROR_REPORT_CATEGORY_MAP[key] || key || '现场异常'
}

function getStageMeta(report) {
  const stage = String(report?.dispatch_stage || '').toUpperCase()
  if (ERROR_REPORT_STAGE_META[stage]) return ERROR_REPORT_STAGE_META[stage]
  if (report?.status === 'resolved') return ERROR_REPORT_STAGE_META.RESOLVED
  if (report?.status === 'processing') return ERROR_REPORT_STAGE_META.DISPATCHED
  return ERROR_REPORT_STAGE_META.OPEN
}

function formatReportSeverity(sev) {
  if (sev === 'high') return '紧急'
  if (sev === 'low') return '一般'
  return '重要'
}

function formatReportTime(iso) {
  if (!iso) return '—'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return String(iso).slice(0, 16)
  const pad = n => String(n).padStart(2, '0')
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`
}

function extractStationLngLat(station) {
  if (Array.isArray(station?.coordinates) && station.coordinates.length >= 2) {
    const lng = Number(station.coordinates[0])
    const lat = Number(station.coordinates[1])
    if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  }
  const lng = Number(station?.lng ?? station?.lon)
  const lat = Number(station?.lat)
  if (Number.isFinite(lng) && Number.isFinite(lat)) return [lng, lat]
  return null
}

function playIncomingChime() {
  if (!soundEnabled.value) return
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime
    ;[587.33, 880].forEach((freq, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + idx * 0.11)
      gain.gain.setValueAtTime(0.001, now + idx * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.12, now + idx * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.26)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.11)
      osc.stop(now + idx * 0.11 + 0.28)
    })
    window.setTimeout(() => {
      ctx.close().catch(() => {})
    }, 650)
  } catch {
    // 浏览器未授权自动播音时静默忽略
  }
}

async function loadPairInfo() {
  pairLoading.value = true
  try {
    pairInfo.value = await fetchErrorReportPairInfo({ base: appliedCustomBase.value })
    qrNonce.value += 1
  } catch {
    // 静默容错，不阻断报错单列表查看
  } finally {
    pairLoading.value = false
  }
}

async function loadErrorReportsList({ silent = false } = {}) {
  reportsAbortController?.abort()
  const controller = new AbortController()
  reportsAbortController = controller
  if (!silent) reportsLoading.value = true
  reportsError.value = ''

  try {
    const data = await fetchErrorReports({
      status: reportsStatusFilter.value,
      keyword: props.searchQuery.trim(),
      limit: 50,
      offset: 0,
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    reportsItems.value = Array.isArray(data.items) ? data.items : []
    reportsTotal.value = Number(data.total) || 0
    reportsUnreadCount.value = Number(data.unread_count) || 0
    emit('unread-count-change', reportsUnreadCount.value)
    emit('total-count-change', reportsTotal.value)
    const matched = reportsItems.value.find(item => item.id === selectedReportId.value) || reportsItems.value[0] || null
    syncSelectedReport(matched)
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) return
    reportsError.value = err?.message || '加载移动端报错单失败'
  } finally {
    if (reportsAbortController === controller) {
      reportsLoading.value = false
    }
  }
}

async function handleSelectReport(report) {
  if (!report) return
  syncSelectedReport(report)
  if (report.is_read || markingReadIds.has(report.id)) return
  markingReadIds.add(report.id)
  try {
    const updated = await patchErrorReport(report.id, { is_read: true })
    reportsItems.value = reportsItems.value.map(item => (item.id === updated.id ? updated : item))
    reportsUnreadCount.value = Math.max(0, reportsUnreadCount.value - 1)
    emit('unread-count-change', reportsUnreadCount.value)
  } catch {
    // 静默容错，不影响查看详情
  } finally {
    markingReadIds.delete(report.id)
  }
}

async function handleUpdateReportStage(nextStage) {
  const target = selectedReport.value
  if (!target || busyReportAction.value) return
  busyReportAction.value = true
  reportsError.value = ''
  reportsNotice.value = ''
  const noteToSave = editingReportNote.value.trim() || STAGE_DEFAULT_REMARKS[nextStage] || ''
  try {
    const wasUnread = !target.is_read && !markingReadIds.has(target.id)
    if (wasUnread) markingReadIds.add(target.id)
    const updated = await patchErrorReport(target.id, {
      dispatch_stage: nextStage,
      is_read: true,
      handle_note: noteToSave,
    })
    reportsItems.value = reportsItems.value.map(item => (item.id === updated.id ? updated : item))
    if (selectedReportId.value === target.id) {
      syncSelectedReport(updated)
    }
    if (wasUnread) {
      reportsUnreadCount.value = Math.max(0, reportsUnreadCount.value - 1)
      emit('unread-count-change', reportsUnreadCount.value)
    }
    const label = ERROR_REPORT_STAGE_META[updated.dispatch_stage]?.label || updated.dispatch_stage
    reportsNotice.value = `工单 ${updated.ticket_code || `#${updated.id}`} 已更新为「${label}」并同步回手机端`
    if (reportsStatusFilter.value && updated.status !== reportsStatusFilter.value) {
      await loadErrorReportsList({ silent: true })
    }
  } catch (err) {
    reportsError.value = err?.message || '更新报错单状态失败'
  } finally {
    markingReadIds.delete(target.id)
    busyReportAction.value = false
  }
}

async function handleMarkAllReportsRead() {
  if (busyReportAction.value || reportsUnreadCount.value <= 0) return
  busyReportAction.value = true
  reportsError.value = ''
  try {
    await markAllErrorReportsRead()
    reportsItems.value = reportsItems.value.map(item => ({ ...item, is_read: true }))
    reportsUnreadCount.value = 0
    emit('unread-count-change', 0)
    reportsNotice.value = '已将全部报错提醒标记为已读'
  } catch (err) {
    reportsError.value = err?.message || '标记已读失败'
  } finally {
    busyReportAction.value = false
  }
}

async function handleDeleteReport(report) {
  if (!report || busyReportAction.value) return
  busyReportAction.value = true
  reportsError.value = ''
  try {
    await deleteErrorReport(report.id)
    reportsNotice.value = `已删除报错单 ${report.ticket_code || `#${report.id}`}`
    await loadErrorReportsList({ silent: true })
  } catch (err) {
    reportsError.value = err?.message || '删除报错单失败'
  } finally {
    busyReportAction.value = false
  }
}

async function handleSimulateMobileReport() {
  if (simulatingMobileReport.value) return
  simulatingMobileReport.value = true
  reportsError.value = ''
  reportsNotice.value = ''
  const sampleStations = props.existingStations.length > 0
    ? props.existingStations
    : [{ id: 'amap:B0MBTCD0LN', name: '何能超充 · 胖东来时代广场', coordinates: [113.8255, 34.0275] }]
  const pick = sampleStations[Math.floor(Math.random() * Math.min(sampleStations.length, 12))]
  const coords = extractStationLngLat(pick) || [113.8255, 34.0275]
  const templates = [
    {
      category: 'device_fault',
      severity: 'high',
      bay_id: 'D01',
      alt_bay: 'D02',
      fault_codes: ['CANNOT_START', 'LOCK_MALFUNCTION'],
      fault_labels: ['无法启动', '地锁失灵'],
      description: '移动端实测上报：快充终端屏幕黑屏，枪头锁扣卡滞无法启动充电。',
    },
    {
      category: 'offline',
      severity: 'high',
      bay_id: 'D03',
      alt_bay: 'D01',
      fault_codes: ['CANNOT_START'],
      fault_labels: ['无法启动'],
      description: '移动端车主反馈：站点终端离线无响应，App 仍显示空闲。',
    },
    {
      category: 'occupied',
      severity: 'medium',
      bay_id: 'D02',
      alt_bay: 'D04',
      fault_codes: ['ICE_OCCUPIED'],
      fault_labels: ['油车占位'],
      description: '移动端现场拍照：2 个快充车位被燃油车长时间占位。',
    },
  ]
  const tpl = templates[Math.floor(Math.random() * templates.length)]
  try {
    const created = await submitMobileErrorReport({
      station_id: String(pick?.id || ''),
      station_name: pick?.name || '魏都区公共充电站',
      category: tpl.category,
      severity: tpl.severity,
      bay_id: tpl.bay_id,
      alt_bay: tpl.alt_bay,
      fault_codes: tpl.fault_codes,
      fault_labels: tpl.fault_labels,
      description: tpl.description,
      reporter_name: 'iQOO 12 (模拟移动端)',
      source: 'android-apk',
      lng: coords[0],
      lat: coords[1],
    })
    reportsNotice.value = `已收到来自移动端的报错单 ${created.ticket_code || `#${created.id}`}（顶部导航栏「报错单」已同步提醒）`
    if (props.active) {
      if (reportsStatusFilter.value && reportsStatusFilter.value !== 'pending') {
        reportsStatusFilter.value = ''
      }
      await loadErrorReportsList({ silent: true })
      const matchedCreated = reportsItems.value.find(item => item.id === created.id)
      if (matchedCreated) {
        syncSelectedReport(matchedCreated)
      }
    }
  } catch (err) {
    reportsError.value = err?.message || '模拟移动端上报失败（请确认后端与数据库已启动）'
  } finally {
    simulatingMobileReport.value = false
  }
}

async function handleCopyPairUrl() {
  const url = pairInfo.value?.pair_url
  if (!url) return
  try {
    await navigator.clipboard.writeText(url)
    reportsNotice.value = `已复制手机配对链接：${url}`
  } catch {
    reportsNotice.value = `配对链接：${url}`
  }
}

async function handleResetPairToken() {
  try {
    const res = await resetErrorReportPairToken()
    await loadPairInfo()
    reportsNotice.value = `已重置配对码为 ${res.pair_token}（手机端需更新配对码）`
  } catch (err) {
    reportsError.value = err?.message || '重置配对码失败'
  }
}

function handleApplyCustomBase() {
  appliedCustomBase.value = customBaseInput.value.trim().replace(/\/+$/, '')
  void loadPairInfo()
}

async function handleImportLegacyBridge() {
  if (importingBridge.value) return
  importingBridge.value = true
  reportsError.value = ''
  try {
    const res = await importBridgeErrorReports()
    if (res.imported_count > 0) {
      reportsNotice.value = `已同步导入 ${res.imported_count} 条旧桥接实测工单`
      await loadErrorReportsList({ silent: true })
    } else {
      reportsNotice.value = '没有需要同步的新增旧桥接工单（已全部在库中）'
    }
  } catch (err) {
    reportsError.value = err?.message || '同步旧桥接工单失败'
  } finally {
    importingBridge.value = false
  }
}

function handleToggleSound() {
  soundEnabled.value = !soundEnabled.value
  if (soundEnabled.value) playIncomingChime()
}

function handleLocateReportOnMap(report) {
  if (!report || !Number.isFinite(report.lng) || !Number.isFinite(report.lat)) return
  emit('focus-report-location', { coordinates: [report.lng, report.lat], zoom: 16.5 })
}

watch(() => props.active, (active) => {
  if (!active) return
  reportsNotice.value = ''
  void loadErrorReportsList()
  if (!pairInfo.value) void loadPairInfo()
}, { immediate: true })

watch(reportsStatusFilter, () => {
  if (props.active) void loadErrorReportsList()
})

watch(() => props.searchQuery, () => {
  if (!props.active) return
  if (reportsSearchTimer) window.clearTimeout(reportsSearchTimer)
  reportsSearchTimer = window.setTimeout(() => {
    reportsSearchTimer = null
    void loadErrorReportsList()
  }, 240)
})

watch(() => props.liveReportEvent, (evt) => {
  if (!evt || !props.active) return
  const { name, payload } = evt
  if (name === 'fault.created' && payload?.report) {
    const incoming = payload.report
    const exists = reportsItems.value.some(item => item.id === incoming.id)
    if (!exists && (!reportsStatusFilter.value || reportsStatusFilter.value === incoming.status)) {
      reportsItems.value = [incoming, ...reportsItems.value]
      reportsTotal.value += 1
      emit('total-count-change', reportsTotal.value)
    }
    playIncomingChime()
    reportsNotice.value = `新工单到达：${incoming.ticket_code || `#${incoming.id}`} · ${incoming.station_name}`
    return
  }
  if (name === 'fault.updated' && payload?.report) {
    const updated = payload.report
    reportsItems.value = reportsItems.value.map(item => (item.id === updated.id ? updated : item))
    if (selectedReportId.value === updated.id) {
      editingReportNote.value = updated.handle_note || ''
    }
    return
  }
  if (name === 'fault.deleted' || name === 'reports.read') {
    void loadErrorReportsList({ silent: true })
  }
})

onBeforeUnmount(() => {
  reportsAbortController?.abort()
  if (reportsSearchTimer) {
    window.clearTimeout(reportsSearchTimer)
    reportsSearchTimer = null
  }
})
</script>

<template>
  <div class="er-root">
    <div class="cm-page-head">
      <div class="cm-title-wrap">
        <div class="er-title-row">
          <h2>移动端报错单</h2>
          <span class="er-sse-pill" :class="props.sseConnected ? 'is-live' : 'is-poll'">
            <i class="er-sse-dot" aria-hidden="true"></i>
            <span>{{ props.sseConnected ? 'LIVE · 实时通道' : '轮询同步中' }}</span>
          </span>
        </div>
        <span>
          CL-PROTO/1.0 手机直传与幂等去重 · 共 {{ reportsTotal }} 单，未读 {{ reportsUnreadCount }} 条
        </span>
      </div>

      <div class="cm-filters">
        <select
          v-model="reportsStatusFilter"
          class="cp-select"
          aria-label="按工单状态筛选"
        >
          <option value="">全部状态</option>
          <option value="pending">待处理</option>
          <option value="processing">处理中（已确认 / 已派修）</option>
          <option value="resolved">已解决</option>
        </select>

        <button
          type="button"
          class="cp-mini-btn"
          :class="{ 'is-accent': soundEnabled }"
          @click="handleToggleSound"
        >
          {{ soundEnabled ? '提示音：开' : '提示音：关' }}
        </button>

        <button
          type="button"
          class="cp-mini-btn"
          :class="{ 'is-accent': showPairCard }"
          @click="showPairCard = !showPairCard; if (showPairCard && !pairInfo) loadPairInfo()"
        >
          {{ showPairCard ? '收起配对码' : '手机端配对' }}
        </button>

        <button
          type="button"
          class="cp-mini-btn"
          :disabled="reportsUnreadCount === 0 || busyReportAction"
          @click="handleMarkAllReportsRead"
        >
          全部已读
        </button>

        <button
          type="button"
          class="cp-mini-btn is-subtle-dev"
          :disabled="simulatingMobileReport"
          title="用于本地联调测试移动端上报流程"
          @click="handleSimulateMobileReport"
        >
          {{ simulatingMobileReport ? '上报中…' : '模拟上报' }}
        </button>
      </div>
    </div>

    <!-- 可折叠：手机端配对 · CL-PROTO/1.0 直连面板 -->
    <section v-if="showPairCard" class="er-pair-card" aria-label="手机端配对直连配置">
      <div class="er-pair-qr">
        <img :src="pairQrSrc" alt="ChargeLink 手机端配对二维码" width="136" height="136" />
        <span>扫码直接配对</span>
      </div>

      <div class="er-pair-meta">
        <div class="er-pair-head">
          <strong>iQOO 12 / 手机端实时报错通道（CL-PROTO/1.0）</strong>
          <span v-if="pairLoading" class="er-pair-sub">正在探测局域网地址…</span>
          <span v-else class="er-pair-sub">在手机端「异常上报 → 配置 PC」中粘贴配对链接或填写以下参数即可秒通</span>
        </div>

        <div class="er-pair-kvs tnum">
          <div class="er-kv">
            <span>PC 接收地址</span>
            <code>{{ pairInfo?.effective_base_url || '正在检测…' }}</code>
          </div>
          <div class="er-kv">
            <span>配对码 Pair Token</span>
            <code class="er-token">{{ pairInfo?.pair_token || '------' }}</code>
          </div>
        </div>

        <div class="er-pair-actions">
          <button type="button" class="cp-mini-btn is-accent" :disabled="!pairInfo" @click="handleCopyPairUrl">
            复制配对链接
          </button>
          <button type="button" class="cp-mini-btn" @click="handleResetPairToken">
            重置配对码
          </button>
          <button type="button" class="cp-mini-btn" :disabled="importingBridge" @click="handleImportLegacyBridge">
            {{ importingBridge ? '同步中…' : '同步旧桥接工单' }}
          </button>
          <a
            v-if="pairInfo?.apk_ready"
            class="cp-mini-btn er-link-btn"
            href="/api/v1/download/app.apk"
            download="ChargeLink-Weidu-debug.apk"
          >
            下载 Android APK
          </a>
        </div>

        <div class="er-tunnel-row">
          <input
            v-model="customBaseInput"
            type="url"
            class="er-tunnel-input"
            placeholder="可选 5G 外网隧道地址，如 https://xxx.trycloudflare.com（留空默认局域网）"
          />
          <button type="button" class="cp-mini-btn" @click="handleApplyCustomBase">
            切换二维码地址
          </button>
        </div>
      </div>
    </section>

    <div v-if="reportsError" class="cp-banner is-error" role="alert">{{ reportsError }}</div>
    <div v-else-if="reportsNotice" class="cp-banner is-ok" role="status">{{ reportsNotice }}</div>

    <div class="cp-main-grid">
      <section class="cp-list-card" aria-label="移动端报错单列表">
        <div v-if="reportsLoading" class="cp-empty">正在读取移动端报错提醒…</div>
        <div v-else-if="reportsItems.length === 0" class="cp-empty">
          暂无移动端报错提醒。可点击右上角「手机端配对」直连手机 APK，或点击「同步旧桥接工单 / 模拟移动端上报」测试完整闭环。
        </div>
        <div v-else class="cr-list">
          <button
            v-for="rep in reportsItems"
            :key="rep.id"
            type="button"
            class="cr-row"
            :class="{ 'is-selected': selectedReport?.id === rep.id, 'is-unread': !rep.is_read }"
            @click="handleSelectReport(rep)"
          >
            <div class="cr-row-top">
              <span class="cr-title-wrap">
                <i v-if="!rep.is_read" class="cr-unread-dot" title="未读新单"></i>
                <strong>{{ rep.station_name }}</strong>
                <span v-if="rep.bay_id" class="cr-bay-chip">{{ rep.bay_id }} 桩</span>
              </span>
              <span class="cr-status-pill" :class="`is-${getStageMeta(rep).tone}`">
                {{ getStageMeta(rep).label }}
              </span>
            </div>

            <div v-if="rep.fault_labels?.length || rep.photo_urls?.length" class="cr-tag-row">
              <span v-for="lb in (rep.fault_labels || []).slice(0, 3)" :key="lb" class="cr-fault-chip">
                {{ lb }}
              </span>
              <span v-if="rep.photo_urls?.length" class="cr-photo-chip">
                现场图 {{ rep.photo_urls.length }} 张
              </span>
            </div>

            <p class="cr-desc">{{ rep.description }}</p>

            <div class="cr-meta tnum">
              <span>{{ rep.ticket_code || `#${rep.id}` }} · {{ formatReportCategory(rep.category) }} · {{ formatReportSeverity(rep.severity) }}</span>
              <span>{{ rep.reporter_name }} · {{ formatReportTime(rep.created_at) }}</span>
            </div>
          </button>
        </div>
      </section>

      <aside class="cp-detail-card" aria-label="报错单处理详情">
        <template v-if="selectedReport">
          <div class="cp-detail-title">
            <div>
              <h4>{{ selectedReport.ticket_code || `#${selectedReport.id}` }} · {{ selectedReport.station_name }}</h4>
              <div class="er-sub-badges">
                <span v-if="selectedReport.bay_id" class="cm-fc-pill is-blue">故障桩 {{ selectedReport.bay_id }}</span>
                <span v-if="selectedReport.alt_bay" class="cm-fc-pill">推荐换桩 {{ selectedReport.alt_bay }}</span>
                <span class="cm-fc-pill">{{ formatReportCategory(selectedReport.category) }}</span>
              </div>
            </div>
          </div>

          <dl class="cp-detail-dl">
            <div>
              <dt>流转进度 / 严重度</dt>
              <dd>{{ getStageMeta(selectedReport).label }} · {{ formatReportSeverity(selectedReport.severity) }}</dd>
            </div>
            <div>
              <dt>上报设备 / 来源</dt>
              <dd>
                {{ selectedReport.device_info?.model || selectedReport.reporter_name }}
                · {{ selectedReport.device_info?.client || selectedReport.source }}
                <template v-if="selectedReport.reporter_phone"> ({{ selectedReport.reporter_phone }})</template>
              </dd>
            </div>
            <div>
              <dt>上报时间 / 核实激励</dt>
              <dd class="tnum">{{ formatReportTime(selectedReport.created_at) }} · +{{ selectedReport.reward_kwh || 10 }} 度超充券</dd>
            </div>
            <div v-if="selectedReport.client_msg_id">
              <dt>幂等键 / 坐标</dt>
              <dd class="tnum">
                {{ selectedReport.client_msg_id }}
                <template v-if="Number.isFinite(selectedReport.lng) && Number.isFinite(selectedReport.lat)">
                  · {{ selectedReport.lng.toFixed(4) }}, {{ selectedReport.lat.toFixed(4) }}
                </template>
              </dd>
            </div>
          </dl>

          <div v-if="selectedReport.fault_labels?.length" class="er-detail-tags">
            <span v-for="lb in selectedReport.fault_labels" :key="lb" class="cr-fault-chip is-lg">{{ lb }}</span>
          </div>

          <div class="cr-detail-desc">
            <span>现场异常描述</span>
            <p>{{ selectedReport.description }}</p>
          </div>

          <div v-if="selectedReport.photo_urls?.length" class="er-photo-block">
            <span>现场实拍照片（点击查看大图）</span>
            <div class="er-photo-strip">
              <button
                v-for="(url, idx) in selectedReport.photo_urls"
                :key="url"
                type="button"
                class="er-photo-btn"
                @click="lightboxPhotoUrl = url"
              >
                <img :src="url" :alt="`现场照片 ${idx + 1}`" />
              </button>
            </div>
          </div>

          <label class="cp-note-box">
            <span>运维处理备注（将同步回手机端「近期上报进度」）</span>
            <textarea
              v-model="editingReportNote"
              rows="2"
              placeholder="填写派单人员、排查结论或恢复时间…"
            ></textarea>
          </label>

          <div class="cp-detail-foot">
            <div class="cp-export-group">
              <button
                v-if="Number.isFinite(selectedReport.lng) && Number.isFinite(selectedReport.lat)"
                type="button"
                class="cp-mini-btn"
                @click="handleLocateReportOnMap(selectedReport)"
              >
                定位现场
              </button>
              <button
                type="button"
                class="cp-mini-btn is-danger"
                :disabled="busyReportAction"
                @click="handleDeleteReport(selectedReport)"
              >
                删除
              </button>
            </div>

            <div class="cp-export-group">
              <button
                type="button"
                class="cp-mini-btn"
                :class="{ 'is-primary-solid': !selectedReport.dispatch_stage || selectedReport.dispatch_stage === 'OPEN' }"
                :disabled="busyReportAction || selectedReport.dispatch_stage === 'ACKED'"
                @click="handleUpdateReportStage('ACKED')"
              >
                确认收到
              </button>
              <button
                type="button"
                class="cp-mini-btn"
                :class="{ 'is-primary-solid': selectedReport.dispatch_stage === 'ACKED' }"
                :disabled="busyReportAction || selectedReport.dispatch_stage === 'DISPATCHED'"
                @click="handleUpdateReportStage('DISPATCHED')"
              >
                派单维修
              </button>
              <button
                type="button"
                class="cm-sign-btn"
                :class="{ 'is-primary-solid': selectedReport.dispatch_stage === 'DISPATCHED' }"
                :disabled="busyReportAction || selectedReport.dispatch_stage === 'RESOLVED'"
                @click="handleUpdateReportStage('RESOLVED')"
              >
                标记已解决
              </button>
            </div>
          </div>
        </template>
        <div v-else class="cp-empty">
          选择左侧报错单查看现场描述、故障桩号、实拍照片并跟进处理。
        </div>
      </aside>
    </div>

    <!-- 现场照片大图预览弹层 -->
    <div
      v-if="lightboxPhotoUrl"
      class="er-lightbox"
      role="dialog"
      aria-label="现场照片放大预览"
      @click="lightboxPhotoUrl = ''"
    >
      <img :src="lightboxPhotoUrl" alt="现场照片放大图" />
    </div>
  </div>
</template>

<style scoped>
.er-root {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cm-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.cm-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.cm-title-wrap h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  color: var(--cw-ink-1, #0f172a);
}

.cm-title-wrap span {
  font-size: 11.5px;
  color: var(--cw-ink-3, #64748b);
}

.cm-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.cp-select {
  height: 32px;
  border-radius: 8px;
  border: 1px solid #dce6f5;
  background: #ffffff;
  color: var(--cw-ink-1, #0f172a);
  font-size: 11.5px;
  font-weight: 600;
  padding: 0 10px;
}

.cp-mini-btn {
  height: 32px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid #dbe5f4;
  background: #ffffff;
  color: var(--cw-ink-2, #334155);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.cp-mini-btn.is-subtle-dev {
  border-style: dashed;
  background: transparent;
  color: #64748b;
}

.cp-mini-btn.is-primary-solid,
.cm-sign-btn.is-primary-solid {
  border-color: #2563eb;
  background: #2563eb;
  color: #ffffff;
}

.cp-mini-btn.is-primary-solid:hover:not(:disabled),
.cm-sign-btn.is-primary-solid:hover:not(:disabled) {
  border-color: #1d4ed8;
  background: #1d4ed8;
  color: #ffffff;
}

.cp-mini-btn:hover:not(:disabled) {
  border-color: #9dc2f9;
  color: var(--cw-blue-deep, #1d4ed8);
  background: #f0f6ff;
}

.cp-mini-btn.is-accent {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
}

.cp-mini-btn.is-danger {
  color: #dc2626;
  border-color: #fecaca;
}

.cp-mini-btn.is-danger:hover:not(:disabled) {
  background: #fef2f2;
  border-color: #fca5a5;
}

.cp-mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.cp-banner {
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 11.5px;
  font-weight: 500;
}

.cp-banner.is-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #dc2626;
}

.cp-banner.is-ok {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #059669;
}

.cp-main-grid {
  display: grid;
  grid-template-columns: 1.35fr 1fr;
  gap: 14px;
  align-items: start;
}

/* 去掉中栏列表外层多余套框，消除“卡片套卡片”与底部死白 */
.cp-list-card {
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cp-detail-card {
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid #e6edf7;
  background: #f8fbff;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04);
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.cp-empty {
  padding: 28px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--cw-ink-3, #64748b);
  line-height: 1.6;
}

.cp-detail-title {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.cp-detail-title h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--cw-ink-1, #0f172a);
}

.cm-fc-pill {
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  background: #eef2f7;
  color: #334155;
}

.cm-fc-pill.is-blue {
  background: #e8f1fe;
  color: #1d4ed8;
}

.cp-detail-dl {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  background: #ffffff;
  border: 1px solid #edf2f8;
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 11.5px;
}

.cp-detail-dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.cp-detail-dl dt {
  color: var(--cw-ink-3, #64748b);
  flex-shrink: 0;
}

.cp-detail-dl dd {
  margin: 0;
  font-weight: 600;
  color: var(--cw-ink-1, #0f172a);
  text-align: right;
  word-break: break-all;
}

.cp-note-box {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  color: var(--cw-ink-3, #64748b);
}

.cp-note-box textarea {
  width: 100%;
  resize: vertical;
  min-height: 60px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid #dce6f5;
  background: #ffffff;
  color: var(--cw-ink-1, #0f172a);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  box-sizing: border-box;
}

.cp-note-box textarea:focus {
  outline: none;
  border-color: #60a5fa;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}

.cp-detail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 2px;
}

.cp-export-group {
  display: inline-flex;
  gap: 6px;
  flex-wrap: wrap;
}

.cm-sign-btn {
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid #c7dcfa;
  background: #eef5ff;
  color: #1d4ed8;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
  transition: background-color 140ms var(--ease-out), border-color 140ms var(--ease-out), color 140ms var(--ease-out), transform 140ms var(--ease-out);
}

.cm-sign-btn:hover:not(:disabled) {
  background: #dfeefe;
}

.cm-sign-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.er-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.er-sse-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}

.er-sse-pill.is-live {
  background: #ecfdf5;
  color: #047857;
  border: 1px solid rgba(16, 185, 129, 0.25);
}

.er-sse-pill.is-poll {
  background: #f1f5f9;
  color: #475569;
  border: 1px solid #e2e8f0;
}

.er-sse-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.er-pair-card {
  display: grid;
  grid-template-columns: 154px 1fr;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid #dbeafe;
  background: #f8fbff;
}

.er-pair-qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px;
  border-radius: 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
}

.er-pair-qr span {
  font-size: 11px;
  color: #64748b;
}

.er-pair-meta {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.er-pair-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.er-pair-head strong {
  font-size: 13px;
  color: #0f172a;
}

.er-pair-sub {
  font-size: 11.5px;
  color: #64748b;
}

.er-pair-kvs {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 20px;
}

.er-kv {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #475569;
}

.er-kv code {
  padding: 2px 8px;
  border-radius: 7px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  color: #0f172a;
  font-size: 12px;
}

.er-kv code.er-token {
  background: #eff6ff;
  border-color: #bfdbfe;
  color: #1d4ed8;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.er-pair-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.er-link-btn {
  text-decoration: none;
  display: inline-flex;
  align-items: center;
}

.er-tunnel-row {
  display: flex;
  gap: 8px;
}

.er-tunnel-input {
  flex: 1;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  font-size: 11.5px;
  color: #0f172a;
}

.cr-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  max-height: 430px;
}

.cr-row {
  width: 100%;
  text-align: left;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #f8fafc;
  padding: 10px 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 5px;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.cr-row:hover {
  border-color: #93c5fd;
  background: #ffffff;
}

.cr-row.is-selected {
  border-color: #3b82f6;
  background: #eff6ff;
}

.cr-row.is-unread {
  background: #ffffff;
  border-color: #bfdbfe;
}

.cr-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.cr-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.cr-title-wrap strong {
  font-size: 12.5px;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cr-bay-chip {
  flex-shrink: 0;
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 6px;
  background: #eff6ff;
  color: #1d4ed8;
}

.cr-unread-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #ef4444;
  flex-shrink: 0;
}

.cr-status-pill {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  white-space: nowrap;
  flex-shrink: 0;
}

.cr-status-pill.is-pending {
  background: #fef2f2;
  color: #dc2626;
}

.cr-status-pill.is-acked {
  background: #fffbeb;
  color: #b45309;
}

.cr-status-pill.is-processing {
  background: #eff6ff;
  color: #1d4ed8;
}

.cr-status-pill.is-resolved {
  background: #ecfdf5;
  color: #059669;
}

.cr-tag-row,
.er-detail-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.cr-fault-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: #fff7ed;
  color: #c2410c;
  border: 1px solid rgba(234, 88, 12, 0.16);
}

.cr-fault-chip.is-lg {
  font-size: 11px;
  padding: 3px 8px;
}

.cr-photo-chip {
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 6px;
  background: #f1f5f9;
  color: #334155;
}

.cr-desc {
  margin: 0;
  font-size: 11.5px;
  color: #475569;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.cr-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 10.5px;
  color: #64748b;
}

.er-sub-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.cr-detail-desc {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.cr-detail-desc span,
.er-photo-block span {
  font-size: 10.5px;
  font-weight: 600;
  color: #64748b;
}

.cr-detail-desc p {
  margin: 0;
  font-size: 12px;
  color: #0f172a;
  line-height: 1.55;
}

.er-photo-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.er-photo-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.er-photo-btn {
  width: 68px;
  height: 68px;
  padding: 0;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid #cbd5e1;
  background: #f1f5f9;
  cursor: zoom-in;
}

.er-photo-btn img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.er-lightbox {
  position: fixed;
  inset: 0;
  z-index: 120;
  background: rgba(15, 23, 42, 0.78);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  cursor: zoom-out;
}

.er-lightbox img {
  max-width: 90vw;
  max-height: 86vh;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
}
</style>
