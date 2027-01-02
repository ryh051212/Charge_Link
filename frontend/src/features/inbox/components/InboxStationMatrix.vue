<script setup>
import { computed } from 'vue'
import RubberSegment from '../../../shared/components/RubberSegment.vue'
import DsIcon from './DsIcon.vue'
import {
  buildOpsToSitingJumpPayload,
  shouldRecommendRetrofitReview,
} from '../models/inboxWorkflowModel.js'
import { useRetrofitReviewList } from '../composables/useRetrofitReviewList.js'

// 站内枪位 7 列紧凑矩阵（Spendix 参考图样式）：
// - 顶栏：返回问题站总览面包屑 + 站名/枪数汇总 + 功率kW/电量% 切换 + 全站封停/解封 + 2D/3D 跳转
// - 单格三段式：左枪号（01、02… tabular-nums）+ 中 7 态线性图标（DsIcon）+ 右充电情况（60kW/78% 或 空闲/已满/锁桩/占位/故障/离线）
// - 3 级色阶底 + 选中深色边框 + 悬停深色 Tooltip + 点击联动中右事件处置面板，严守 null !== 0。
const props = defineProps({
  snapshot: {
    type: Object,
    default: null,
  },
  selectedBayNo: {
    type: String,
    default: '',
  },
  metricMode: {
    type: String,
    default: 'kw', // 'kw' | 'soc'
  },
})

const emit = defineEmits([
  'back',
  'select-bay',
  'update:metricMode',
  'toggle-full-seal',
  'open-spatial',
  'jump-to-siting',
  'notify',
])

const retrofitReview = useRetrofitReviewList()

const METRIC_MODES = [
  { value: 'kw', label: '功率 kW' },
  { value: 'soc', label: '电量 %' },
]

const BAY_STATE_META = {
  charging: { icon: 'bolt', tone: 'charge', label: '充电中', fallbackText: '充电中' },
  idle: { icon: 'plug', tone: 'ok', label: '空闲可充', fallbackText: '空闲' },
  full: { icon: 'check', tone: 'full', label: '已充满', fallbackText: '已满' },
  locked: { icon: 'lock', tone: 'locked', label: '预约锁桩', fallbackText: '锁桩' },
  blocked: { icon: 'car', tone: 'warn', label: '油车占位', fallbackText: '占位' },
  fault: { icon: 'alert', tone: 'danger', label: '故障封枪', fallbackText: '故障' },
  offline: { icon: 'offline', tone: 'muted', label: '离线停运', fallbackText: '离线' },
}

const LEGEND = [
  { key: 'idle', label: '空闲', tone: 'ok' },
  { key: 'low', label: '低载在充', tone: 'low' },
  { key: 'high', label: '高载在充', tone: 'high' },
  { key: 'full', label: '已满', tone: 'full' },
  { key: 'locked', label: '锁桩', tone: 'locked' },
  { key: 'blocked', label: '占位', tone: 'warn' },
  { key: 'fault', label: '故障', tone: 'danger' },
]

function known(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  return Number.isFinite(num) ? num : null
}

function resolveBayLoadLevel(bay) {
  if (bay?.st === 'fault') return 'fault'
  if (bay?.st === 'blocked') return 'warn'
  if (bay?.st === 'locked') return 'locked'
  if (bay?.st === 'idle') return 'low'
  if (bay?.st === 'full') return 'low'
  if (bay?.st !== 'charging') return 'none'

  const kw = known(bay.kw)
  const rated = known(bay.ratedKw)
  const soc = known(bay.soc)
  if (kw !== null && rated !== null && rated > 0) {
    const ratio = kw / rated
    if (ratio >= 0.72) return 'high'
    if (ratio >= 0.4) return 'mid'
    return 'low'
  }
  if (soc !== null) {
    if (soc >= 80) return 'high'
    if (soc >= 45) return 'mid'
    return 'low'
  }
  return 'mid'
}

function resolveBayRightText(bay, mode) {
  const st = bay?.st || 'offline'
  const meta = BAY_STATE_META[st] || BAY_STATE_META.offline
  if (st !== 'charging') {
    return meta.fallbackText
  }
  const kw = known(bay.kw)
  const soc = known(bay.soc)
  if (mode === 'soc') {
    if (soc !== null) return `${Math.round(soc)}%`
    if (kw !== null) return `${Math.round(kw)}kW`
    return '充电中'
  }
  if (kw !== null) return `${Math.round(kw)}kW`
  if (soc !== null) return `${Math.round(soc)}%`
  return '充电中'
}

function buildBayTooltip(bay, meta) {
  const kw = known(bay.kw)
  const rated = known(bay.ratedKw)
  const soc = known(bay.soc)
  const parts = []
  parts.push(`功率 ${kw === null ? '—' : `${Math.round(kw)}kW`}${rated === null ? '' : ` / ${Math.round(rated)}kW`}`)
  parts.push(`SOC ${soc === null ? '—' : `${Math.round(soc)}%`}`)
  const note = bay.conflict
    ? '上报与实时心跳冲突'
    : (bay.err || bay.note || (bay.plate ? `车辆 ${bay.plate}` : ''))
  return {
    title: `${bay.bayCode || `${bay.no} 枪`} · ${meta.label}`,
    line: parts.join(' · '),
    note,
  }
}

const activeMetric = computed(() => (
  METRIC_MODES.some(m => m.value === props.metricMode) ? props.metricMode : 'kw'
))

const station = computed(() => props.snapshot?.station || null)
const bays = computed(() => (Array.isArray(props.snapshot?.bays) ? props.snapshot.bays : []))

const bayCells = computed(() => bays.value.map((bay, idx) => {
  const st = bay?.st || 'offline'
  const meta = BAY_STATE_META[st] || BAY_STATE_META.offline
  const no = String(bay?.no || String(idx + 1).padStart(2, '0')).padStart(2, '0')
  return {
    no,
    bayCode: bay?.bayCode || `DC-${no}`,
    st,
    icon: meta.icon,
    tone: meta.tone,
    statusLabel: meta.label,
    rightText: resolveBayRightText(bay, activeMetric.value),
    loadLevel: resolveBayLoadLevel(bay),
    hasAlert: Boolean(bay?.conflict || bay?.rec || st === 'fault' || st === 'blocked'),
    tooltip: buildBayTooltip(bay, meta),
  }
}))

const statusSummaryText = computed(() => {
  const snap = props.snapshot
  if (!snap) return ''
  const parts = [`充 ${snap.charging ?? '—'}`, `闲 ${snap.idle ?? '—'}`]
  if (snap.fault > 0) parts.push(`障 ${snap.fault}`)
  if (snap.blocked > 0) parts.push(`占 ${snap.blocked}`)
  if (snap.locked > 0) parts.push(`锁 ${snap.locked}`)
  return parts.join(' · ')
})

function handleBayClick(cell) {
  emit('select-bay', cell.no)
}

function handleToggleSeal() {
  if (!station.value?.id) return
  emit('toggle-full-seal', {
    stationId: station.value.id,
    seal: !props.snapshot?.fullStationSealed,
  })
}

const retrofitAdvice = computed(() => {
  const snap = props.snapshot
  const openReportCount = Array.isArray(snap?.reps)
    ? snap.reps.filter(r => r && r.status !== 'closed').length
    : 0
  return shouldRecommendRetrofitReview({
    faultCount: snap?.fault || 0,
    openReportCount,
    totalReportCount: Array.isArray(snap?.reps) ? snap.reps.length : 0,
  })
})

const inRetrofitReview = computed(() => retrofitReview.isInReview(station.value?.id))

function handleToggleRetrofitReview() {
  if (!station.value?.id) return
  const snap = props.snapshot
  const added = retrofitReview.toggleReview({
    stationId: station.value.id,
    stationName: station.value.name,
    coordinates: [station.value.lng, station.value.lat],
    reason: retrofitAdvice.value.summary,
    faultCount: snap?.fault ?? 0,
    reportCount: Array.isArray(snap?.reps) ? snap.reps.length : 0,
  })
  emit('notify', added
    ? `已将「${station.value.name}」加入改造 / 扩容复核名单`
    : `已将「${station.value.name}」移出改造 / 扩容复核名单`)
}

function handleJumpSiting() {
  if (!station.value) return
  const payload = buildOpsToSitingJumpPayload(station.value, {
    reason: retrofitAdvice.value.summary,
  })
  if (payload) emit('jump-to-siting', payload)
}
</script>

<template>
  <section class="ds-matrix" aria-label="站内充电枪位态势矩阵">
    <!-- 顶栏：返回问题站总览面包屑 + 站点概要 + 指标与全站操作 -->
    <header class="ds-matrix-hd">
      <div class="ds-matrix-crumb">
        <button type="button" class="ds-back-btn" @click="emit('back')">
          <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M8.8 3.2 5 7l3.8 3.8" />
          </svg>
          <span>返回问题站总览</span>
        </button>

        <span class="ds-crumb-sep" aria-hidden="true">/</span>

        <div class="ds-matrix-title-wrap">
          <h2 class="ds-matrix-title" :title="station?.name || '充电站'">
            <span>{{ station?.name || '充电站枪位矩阵' }}</span>
          </h2>
          <span class="ds-matrix-count ds-num">{{ bayCells.length }} 枪</span>
          <span v-if="statusSummaryText" class="ds-matrix-sub ds-num">{{ statusSummaryText }}</span>
        </div>
      </div>

      <div class="ds-matrix-controls">
        <RubberSegment
          class="ds-metric-seg" role="tablist" aria-label="在充枪指标切换"
          :items="METRIC_MODES" :model-value="activeMetric"
          @update:model-value="emit('update:metricMode', $event)"
        />

        <button
          v-if="station"
          type="button"
          class="ds-action-pill"
          :class="inRetrofitReview ? 'is-ok' : (retrofitAdvice.recommended ? 'is-warn' : '')"
          :aria-pressed="inRetrofitReview"
          :title="retrofitAdvice.summary"
          @click="handleToggleRetrofitReview"
        >
          <span>{{ inRetrofitReview ? '已入改造复核 ✓' : '加入改造复核' }}</span>
        </button>

        <button
          v-if="station"
          type="button"
          class="ds-action-pill"
          title="前往新增选址查看该站周边补点与扩容空间"
          @click="handleJumpSiting"
        >
          <span>去选址 →</span>
        </button>

        <button
          v-if="station"
          type="button"
          class="ds-action-pill"
          :class="props.snapshot?.fullStationSealed ? 'is-ok' : 'is-danger'"
          @click="handleToggleSeal"
        >
          <DsIcon :name="props.snapshot?.fullStationSealed ? 'check' : 'alert'" :size="13" />
          <span>{{ props.snapshot?.fullStationSealed ? '恢复全站开放' : '全站封停' }}</span>
        </button>

        <div class="ds-seg ds-view-seg" role="group" aria-label="地图视图">
          <button
            type="button"
            class="ds-view-btn"
            title="在 2D 地图查看本站"
            aria-label="在 2D 地图查看本站"
            @click="emit('open-spatial', 'map')"
          >
            <DsIcon name="map" :size="14" />
          </button>
          <button
            type="button"
            class="ds-view-btn"
            title="在 3D 沙盘查看本站"
            aria-label="在 3D 沙盘查看本站"
            @click="emit('open-spatial', '3d')"
          >
            <DsIcon name="cube" :size="14" />
          </button>
        </div>
      </div>
    </header>

    <div class="ds-matrix-legend" aria-label="枪位状态图例">
      <span
        v-for="item in LEGEND"
        :key="item.key"
        class="ds-legend-item"
        :class="`tone-${item.tone}`"
      >
        <i class="ds-legend-dot" aria-hidden="true"></i>
        <span>{{ item.label }}</span>
      </span>
      <span class="ds-legend-tip">点击任意枪位联动右侧处置面板</span>
    </div>

    <div v-if="bayCells.length === 0" class="ds-matrix-empty">
      <DsIcon name="plug" :size="20" />
      <span>该站点暂无充电枪位档案</span>
    </div>

    <div v-else class="ds-matrix-scroll">
      <div class="ds-matrix-grid" role="list" aria-label="站内充电枪列表">
        <div
          v-for="cell in bayCells"
          :key="cell.no"
          class="ds-cell-wrap"
          role="listitem"
        >
          <button
            type="button"
            class="ds-cell"
            :class="[
              `tone-${cell.tone}`,
              `load-${cell.loadLevel}`,
              {
                'is-selected': Boolean(props.selectedBayNo) && props.selectedBayNo === cell.no,
                'has-alert': cell.hasAlert,
              },
            ]"
            :aria-pressed="Boolean(props.selectedBayNo) && props.selectedBayNo === cell.no"
            :aria-label="`${cell.no} 枪，${cell.statusLabel}，${cell.rightText}`"
            @click="handleBayClick(cell)"
          >
            <span class="ds-cell-index ds-num">{{ cell.no }}</span>
            <span class="ds-cell-status" aria-hidden="true">
              <DsIcon :name="cell.icon" :size="14" />
            </span>
            <span class="ds-cell-right ds-num">{{ cell.rightText }}</span>

            <span class="ds-tooltip" role="tooltip">
              <span class="ds-tooltip-name">{{ cell.tooltip.title }}</span>
              <span class="ds-tooltip-line ds-num">{{ cell.tooltip.line }}</span>
              <span v-if="cell.tooltip.note" class="ds-tooltip-note">{{ cell.tooltip.note }}</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ds-matrix {
  --mx-surface: var(--ds-surface, var(--ib-surface-card, #ffffff));
  --mx-surface-subtle: var(--ds-surface-subtle, var(--ib-surface-subtle, #f4f5f7));
  --mx-surface-hover: var(--ds-surface-hover, var(--ib-scard-hover-bg, #fafbfd));
  --mx-border: var(--ds-border, var(--ib-border-hairline, rgba(24, 24, 27, 0.09)));
  --mx-border-strong: var(--ds-border-strong, var(--ib-border-strong, rgba(24, 24, 27, 0.18)));
  --mx-text-1: var(--ds-text-1, var(--ib-text-primary, #18181b));
  --mx-text-2: var(--ds-text-2, var(--ib-text-secondary, #52525b));
  --mx-text-3: var(--ds-text-3, var(--ib-text-muted, #71717a));
  --mx-accent: var(--ds-accent, var(--ib-accent, #2563eb));
  --mx-ok: var(--ds-ok, var(--ib-status-ok, #16a34a));
  --mx-full: var(--ds-status-full, #0ea5e9);
  --mx-locked: var(--ds-status-locked, var(--ds-violet, #7c3aed));
  --mx-warn: var(--ds-warn, var(--ib-status-warn, #d97706));
  --mx-danger: var(--ds-danger, var(--ib-status-danger, #dc2626));
  --mx-radius-card: var(--ds-radius-card, var(--ib-radius-card, 14px));
  --mx-radius-cell: var(--ds-radius-cell, var(--ds-radius-control, var(--ib-radius-control, 8px)));
  --mx-radius-pill: var(--ds-radius-pill, var(--ib-radius-pill, 999px));
  --mx-shadow-card: var(--ds-shadow-card, var(--ib-shadow-card, 0 1px 2px rgba(15, 23, 42, 0.05)));
  --mx-density: var(--ds-density, 1);
  --mx-font-scale: var(--ds-font-scale, 1);

  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  gap: calc(10px * var(--mx-density));
  padding: calc(14px * var(--mx-density)) calc(16px * var(--mx-density));
  border-radius: var(--mx-radius-card);
  border: 1px solid var(--mx-border);
  background: var(--mx-surface);
  box-shadow: var(--mx-shadow-card);
  color: var(--mx-text-1);
  font-family: var(--ds-font-sans, inherit);
}

.ds-num {
  font-variant-numeric: tabular-nums;
}

.ds-matrix-hd {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.ds-matrix-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  flex-wrap: wrap;
}

.ds-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px 0 7px;
  border-radius: var(--mx-radius-cell);
  border: 1px solid var(--mx-border);
  background: var(--mx-surface-subtle);
  color: var(--mx-text-1);
  font: inherit;
  font-size: calc(12px * var(--mx-font-scale));
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease-out, border-color 140ms ease-out;
}

.ds-back-btn:hover {
  border-color: var(--mx-border-strong);
  background: var(--mx-surface-hover);
}

.ds-crumb-sep {
  color: var(--mx-text-3);
  font-size: 12px;
}

.ds-matrix-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}

.ds-matrix-title {
  margin: 0;
  font-size: calc(14px * var(--mx-font-scale));
  font-weight: 650;
  color: var(--mx-text-1);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ds-matrix-count {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: var(--mx-radius-pill);
  background: var(--mx-surface-subtle);
  color: var(--mx-text-2);
  font-size: calc(11px * var(--mx-font-scale));
  font-weight: 600;
}

.ds-matrix-sub {
  font-size: calc(11.5px * var(--mx-font-scale));
  color: var(--mx-text-3);
  white-space: nowrap;
}

.ds-matrix-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ds-action-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--mx-radius-cell);
  border: 1px solid var(--mx-border);
  background: var(--mx-surface);
  color: var(--mx-text-2);
  font: inherit;
  font-size: calc(11.5px * var(--mx-font-scale));
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.ds-action-pill.is-danger {
  border-color: color-mix(in srgb, var(--mx-danger) 32%, transparent);
  background: color-mix(in srgb, var(--mx-danger) 8%, var(--mx-surface));
  color: var(--mx-danger);
}

.ds-action-pill.is-danger:hover {
  border-color: var(--mx-danger);
  background: color-mix(in srgb, var(--mx-danger) 15%, var(--mx-surface));
}

.ds-action-pill.is-ok {
  border-color: color-mix(in srgb, var(--mx-ok) 32%, transparent);
  background: color-mix(in srgb, var(--mx-ok) 8%, var(--mx-surface));
  color: var(--mx-ok);
}

.ds-action-pill.is-ok:hover {
  border-color: var(--mx-ok);
  background: color-mix(in srgb, var(--mx-ok) 15%, var(--mx-surface));
}

.ds-action-pill.is-warn {
  border-color: color-mix(in srgb, #d97706 36%, transparent);
  background: color-mix(in srgb, #f59e0b 10%, var(--mx-surface));
  color: #b45309;
}

.ds-action-pill.is-warn:hover {
  border-color: #d97706;
  background: color-mix(in srgb, #f59e0b 18%, var(--mx-surface));
}

.ds-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--mx-radius-cell);
  border: 1px solid var(--mx-border);
  background: var(--mx-surface-subtle);
}

.ds-view-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  border: 0;
  border-radius: calc(var(--mx-radius-cell) - 3px);
  background: transparent;
  color: var(--mx-text-3);
  font: inherit;
  font-size: calc(11px * var(--mx-font-scale));
  font-weight: 550;
  white-space: nowrap;
  cursor: pointer;
}

.ds-view-btn { width: 26px; padding: 0; }

.ds-view-btn:hover {
  color: var(--mx-text-1);
  background: var(--mx-surface-hover);
}

.ds-metric-seg {
  border: 1px solid var(--mx-border);
  --rs-h: 30px;
  --rs-pad: 8px;
  --rs-radius: var(--mx-radius-cell);
  --rs-thumb-radius: calc(var(--mx-radius-cell) - 3px);
  --rs-track: var(--mx-surface-subtle);
  --rs-thumb: var(--mx-surface);
  --rs-thumb-shadow: var(--mx-shadow-card);
  --rs-ink: var(--mx-text-3);
  --rs-ink-active: var(--mx-text-1);
  --rs-hover-ink: var(--mx-text-1);
  --rs-hover-bg: var(--mx-surface-hover);
  --rs-font: calc(11px * var(--mx-font-scale));
  --rs-weight: 550;
}

/* ==================== 图例条 ==================== */
.ds-matrix-legend {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding-bottom: 2px;
  border-bottom: 1px solid var(--mx-border);
}

.ds-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: calc(11px * var(--mx-font-scale));
  color: var(--mx-text-3);
}

.ds-legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--legend-color, var(--mx-text-3));
}

.ds-legend-item.tone-ok { --legend-color: var(--mx-ok); }
.ds-legend-item.tone-low { --legend-color: color-mix(in srgb, var(--mx-accent) 60%, var(--mx-surface)); }
.ds-legend-item.tone-high { --legend-color: var(--mx-accent); }
.ds-legend-item.tone-full { --legend-color: var(--mx-full); }
.ds-legend-item.tone-locked { --legend-color: var(--mx-locked); }
.ds-legend-item.tone-warn { --legend-color: var(--mx-warn); }
.ds-legend-item.tone-danger { --legend-color: var(--mx-danger); }

.ds-legend-tip {
  margin-left: auto;
  font-size: calc(11px * var(--mx-font-scale));
  color: var(--mx-text-3);
}

/* ==================== 7 列紧凑枪位矩阵独立滚动区 ==================== */
.ds-matrix-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--mx-text-3) 32%, transparent) transparent;
  padding: 2px 3px 6px;
}

.ds-matrix-scroll::-webkit-scrollbar { width: 6px; }
.ds-matrix-scroll::-webkit-scrollbar-track { background: transparent; }
.ds-matrix-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--mx-text-3) 28%, transparent);
  border-radius: 999px;
  border: 1px solid transparent;
  background-clip: content-box;
}
.ds-matrix-scroll::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--mx-text-3) 48%, transparent);
  background-clip: content-box;
}

/* 首行枪位 Tooltip 改为向下弹出，避免被滚动区上沿裁切 */
.ds-matrix-scroll > .ds-matrix-grid > .ds-cell-wrap:nth-child(-n + 7) .ds-tooltip {
  bottom: auto;
  top: calc(100% + 8px);
  transform-origin: 50% 0;
}

.ds-matrix-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: calc(6px * var(--mx-density));
}

@container ibstage (max-width: 1320px) {
  .ds-matrix-grid {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
}

@container ibstage (max-width: 1120px) {
  .ds-matrix-grid {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
}

@container ibstage (max-width: 820px) {
  .ds-matrix-grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

.ds-cell-wrap {
  position: relative;
  min-width: 0;
}

.ds-cell {
  position: relative;
  display: grid;
  grid-template-columns: 1.5em 15px minmax(0, 1fr);
  align-items: center;
  column-gap: 4px;
  width: 100%;
  min-height: 40px;
  padding: calc(6px * var(--mx-density)) calc(7px * var(--mx-density));
  border-radius: var(--mx-radius-cell);
  border: 1px solid var(--mx-border);
  background: var(--mx-surface);
  color: var(--mx-text-2);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    box-shadow 150ms ease-out,
    transform 150ms ease-out;
}

/* 3 级柔和色阶底 + 异常态柔和提示底 */
.ds-cell.load-low {
  background: color-mix(in srgb, var(--mx-ok) 6%, var(--mx-surface));
}

.ds-cell.load-mid {
  background: color-mix(in srgb, var(--mx-accent) 9%, var(--mx-surface));
}

.ds-cell.load-high {
  background: color-mix(in srgb, var(--mx-accent) 18%, var(--mx-surface));
}

.ds-cell.load-warn {
  background: color-mix(in srgb, var(--mx-warn) 10%, var(--mx-surface));
  border-color: color-mix(in srgb, var(--mx-warn) 26%, var(--mx-border));
}

.ds-cell.load-locked {
  background: color-mix(in srgb, var(--mx-locked) 9%, var(--mx-surface));
}

.ds-cell.load-fault {
  background: color-mix(in srgb, var(--mx-danger) 10%, var(--mx-surface));
  border-color: color-mix(in srgb, var(--mx-danger) 30%, var(--mx-border));
}

.ds-cell:hover {
  border-color: var(--mx-border-strong);
  transform: translateY(-1px);
  z-index: 4;
}

.ds-cell:focus-visible {
  outline: 2px solid var(--mx-accent);
  outline-offset: 1px;
  z-index: 5;
}

.ds-cell.is-selected {
  border-color: var(--mx-text-1);
  box-shadow:
    0 0 0 1px var(--mx-text-1),
    0 3px 10px -4px rgba(15, 23, 42, 0.28);
  z-index: 3;
}

.ds-cell-index {
  font-size: calc(11px * var(--mx-font-scale));
  font-weight: 650;
  color: var(--mx-text-3);
}

.ds-cell-status {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--cell-tone, var(--mx-text-3));
}

.ds-cell.tone-charge { --cell-tone: var(--mx-accent); }
.ds-cell.tone-ok { --cell-tone: var(--mx-ok); }
.ds-cell.tone-full { --cell-tone: var(--mx-full); }
.ds-cell.tone-locked { --cell-tone: var(--mx-locked); }
.ds-cell.tone-warn { --cell-tone: var(--mx-warn); }
.ds-cell.tone-danger { --cell-tone: var(--mx-danger); }
.ds-cell.tone-muted { --cell-tone: var(--mx-text-3); }

.ds-cell-right {
  font-size: calc(11.5px * var(--mx-font-scale));
  font-weight: 600;
  color: var(--mx-text-2);
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ds-cell.tone-danger .ds-cell-right { color: var(--mx-danger); }
.ds-cell.tone-warn .ds-cell-right { color: var(--mx-warn); }
.ds-cell.tone-charge .ds-cell-right { color: var(--mx-text-1); }

/* ==================== 悬停深色圆角 Tooltip ==================== */
.ds-tooltip {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 8px);
  z-index: 30;
  display: grid;
  gap: 3px;
  min-width: 176px;
  max-width: 248px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: #18181b;
  color: #fafafa;
  box-shadow: 0 14px 34px -6px rgba(0, 0, 0, 0.42), 0 2px 8px rgba(0, 0, 0, 0.24);
  font-size: 12px;
  line-height: 1.45;
  text-align: left;
  white-space: normal;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translate(-50%, 4px) scale(0.98);
  transform-origin: 50% 100%;
  transition: opacity 140ms ease-out, transform 140ms ease-out, visibility 140ms ease-out;
}

.ds-cell:hover .ds-tooltip,
.ds-cell:focus-visible .ds-tooltip {
  opacity: 1;
  visibility: visible;
  transform: translate(-50%, 0) scale(1);
}

.ds-tooltip-name {
  font-size: 12.5px;
  font-weight: 650;
  color: #ffffff;
}

.ds-tooltip-line {
  font-size: 11px;
  color: rgba(250, 250, 250, 0.86);
}

.ds-tooltip-note {
  padding-top: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  font-size: 11px;
  color: #fca5a5;
}

.ds-matrix-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  border-radius: var(--mx-radius-cell);
  border: 1px dashed var(--mx-border-strong);
  background: var(--mx-surface-subtle);
  color: var(--mx-text-3);
  font-size: calc(12.5px * var(--mx-font-scale));
}

@media (prefers-reduced-motion: reduce) {
  .ds-cell,
  .ds-tooltip,
  .ds-back-btn {
    transition: none;
  }

  .ds-cell:hover {
    transform: none;
  }
}
</style>
