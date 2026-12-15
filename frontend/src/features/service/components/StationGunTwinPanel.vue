<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  createStationTwinState,
  GUN_STATES,
  stepStationTwinState,
} from '../models/stationTwinSim.js'
import { normalizeBayCode } from '../composables/useMobileCollabState.js'

// 桌面端单站逐枪实时情况（分段圆环符号）：
// 1. 直接放在「预估排队」下方，消除原抽屉中估算枪位占用与逐枪列表的功能重合；
// 2. 界面只呈现分段圆环与充电情况（在充/空闲/占位/故障/失联），数字详情（功率、SOC、剩余时间）在 hover 时通过悬浮气泡显示。

const SEGMENT_COUNT = 5
const RING_RADIUS = 12.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const SEGMENT_GAP = 3.8
const SEGMENT_LENGTH = RING_CIRCUMFERENCE / SEGMENT_COUNT - SEGMENT_GAP

const STATE_COLOR_MAP = {
  charging: '#2563eb',
  idle: '#16a34a',
  occupied: '#f97316',
  fault: '#ef4444',
  offline: '#374151',
}

const props = defineProps({
  station: {
    type: Object,
    required: true,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  lockedBays: {
    type: Array,
    default: () => [],
  },
  liveMode: {
    type: Boolean,
    default: false,
  },
  liveTick: {
    type: Number,
    default: 0,
  },
})

const simState = ref(createStationTwinState({
  station: props.station,
  dayType: props.dayType,
  activeHour: props.activeHour,
}))

const hoveredGun = ref(null)
const tooltipStyle = ref(null)

watch(
  () => [props.station?.id, props.dayType, props.activeHour],
  () => {
    simState.value = createStationTwinState({
      station: props.station,
      dayType: props.dayType,
      activeHour: props.activeHour,
    })
    hoveredGun.value = null
    tooltipStyle.value = null
  },
)

// 实时模式心跳：每次 liveTick 推进数字孪生 1 步（SOC / 功率 / 枪位忙闲动态演进），同时叠加上层真实封枪
watch(
  () => props.liveTick,
  (nextTick, prevTick) => {
    if (!props.liveMode || nextTick === prevTick || !simState.value?.hasKnownGuns || !simState.value?.stationOpen) {
      return
    }
    simState.value = stepStationTwinState(simState.value, 1)
  },
)

const lockedBayMap = computed(() => {
  const map = new Map()
  for (const item of (props.lockedBays || [])) {
    const code = normalizeBayCode(item?.bayCode || item?.rawBayId || '')
    if (code) map.set(code, item)
  }
  return map
})

const mergedGuns = computed(() => {
  const base = simState.value.guns || []
  const lockMap = lockedBayMap.value
  if (lockMap.size === 0) return base
  return base.map((gun) => {
    const code = normalizeBayCode(gun.code)
    const lock = lockMap.get(code)
    if (!lock) return gun
    return {
      ...gun,
      state: 'fault',
      liveLocked: true,
      ticketCode: lock.ticketCode || '',
      faultLabel: `移动端实况封锁 · ${(lock.faultLabels || []).join('、') || '设备故障'}`,
      abnormalMinutes: 0,
    }
  })
})

const gunGroups = computed(() => {
  const guns = mergedGuns.value
  const dcGuns = guns.filter(g => g.kind === 'dc')
  const acGuns = guns.filter(g => g.kind === 'ac')
  const groups = []

  if (dcGuns.length > 0) {
    groups.push({
      key: 'dc',
      title: '快充 DC',
      kw: dcGuns[0]?.ratedKw ? `${Math.round(dcGuns[0].ratedKw)} kW` : '',
      guns: dcGuns,
      chargingCount: dcGuns.filter(g => g.state === 'charging').length,
      idleCount: dcGuns.filter(g => g.state === 'idle').length,
      liveLockedCount: dcGuns.filter(g => g.liveLocked).length,
    })
  }
  if (acGuns.length > 0) {
    groups.push({
      key: 'ac',
      title: '慢充 AC',
      kw: acGuns[0]?.ratedKw ? `${Math.round(acGuns[0].ratedKw)} kW` : '',
      guns: acGuns,
      chargingCount: acGuns.filter(g => g.state === 'charging').length,
      idleCount: acGuns.filter(g => g.state === 'idle').length,
      liveLockedCount: acGuns.filter(g => g.liveLocked).length,
    })
  }
  return groups
})

function stateLabel(gun) {
  if (gun?.liveLocked) return '实况封锁'
  if (!simState.value.stationOpen && gun?.state === 'idle') return '已闭站'
  return GUN_STATES[gun?.state]?.label || '未知'
}

function gunIndexLabel(gun, idx) {
  const parts = String(gun.code || '').split('-')
  const raw = parts[1] || String(idx + 1)
  return String(Number.parseInt(raw, 10) || idx + 1)
}

function getLitSegments(gun) {
  if (!simState.value.stationOpen && gun.state === 'idle') return 0
  if (gun.state === 'charging') {
    return Math.max(1, Math.min(SEGMENT_COUNT, Math.round((gun.socPct ?? 0) / 20)))
  }
  if (gun.state === 'idle') return SEGMENT_COUNT
  if (gun.state === 'occupied') return 1
  if (gun.state === 'fault') return 1
  return 2
}

function buildRingSegments(gun) {
  const lit = getLitSegments(gun)
  const color = !simState.value.stationOpen && gun.state === 'idle'
    ? '#9ca3af'
    : (STATE_COLOR_MAP[gun.state] || '#6b7280')
  const segments = []
  for (let i = 0; i < SEGMENT_COUNT; i += 1) {
    const angle = -90 + i * (360 / SEGMENT_COUNT) + 8
    segments.push({
      index: i,
      stroke: i < lit ? color : 'var(--twin-ring-track, #e5e7eb)',
      transform: `rotate(${angle} 16 16)`,
      dasharray: `${SEGMENT_LENGTH.toFixed(2)} ${(RING_CIRCUMFERENCE - SEGMENT_LENGTH).toFixed(2)}`,
    })
  }
  return segments
}

function formatTooltipText(gun) {
  if (!gun) return ''
  if (gun.liveLocked) {
    return `[${gun.ticketCode || '实况工单'}] ${gun.code} · ${gun.faultLabel || '移动端实况封锁'}`
  }
  if (!simState.value.stationOpen && gun.state === 'idle') {
    return `${gun.code} · 闭站停运（${simState.value.closedReason || '非营业'}）`
  }
  if (gun.state === 'charging') {
    const kwText = typeof gun.actualPowerKw === 'number' ? `${gun.actualPowerKw.toFixed(1)} kW` : '供电中'
    const socText = typeof gun.socPct === 'number' ? `SOC ${Math.round(gun.socPct)}%` : ''
    const remText = gun.remainingMinutes != null ? `剩 ${gun.remainingMinutes} 分` : ''
    return [gun.code, '在充', kwText, socText, remText].filter(Boolean).join(' · ')
  }
  if (gun.state === 'idle') {
    return `${gun.code} · 空闲 · 额定 ${gun.ratedKw} kW`
  }
  if (gun.state === 'occupied') {
    const socText = typeof gun.socPct === 'number' ? `SOC ${Math.round(gun.socPct)}%` : ''
    return [gun.code, `占位 ${gun.idleOccupiedMinutes ?? 0} 分`, socText].filter(Boolean).join(' · ')
  }
  return `${gun.code} · ${gun.faultLabel || stateLabel(gun)}（${gun.abnormalMinutes ?? 0} 分）`
}

function handleEnterGun(gun, event) {
  hoveredGun.value = gun
  const rect = event.currentTarget?.getBoundingClientRect?.()
  if (!rect) return
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  // 气泡宽约 220-260px，左右各留 136px 边距防止右侧抽屉边缘裁切
  const rawLeft = rect.left + rect.width / 2
  const clampedLeft = Math.max(136, Math.min(vw - 136, rawLeft))
  const clampedTop = Math.max(44, rect.top - 8)
  tooltipStyle.value = {
    left: `${Math.round(clampedLeft)}px`,
    top: `${Math.round(clampedTop)}px`,
  }
}

function handleLeaveGun() {
  hoveredGun.value = null
  tooltipStyle.value = null
}

function handleViewportShift() {
  if (hoveredGun.value) {
    handleLeaveGun()
  }
}

onMounted(() => {
  window.addEventListener('scroll', handleViewportShift, true)
  window.addEventListener('resize', handleViewportShift)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', handleViewportShift, true)
  window.removeEventListener('resize', handleViewportShift)
})
</script>

<template>
  <section class="gun-ring-section" aria-label="逐枪充电情况">
    <div v-if="!simState.hasKnownGuns" class="ring-empty-note">
      当前站点缺少交直流枪数资料
    </div>

    <template v-else>
      <div v-if="!simState.stationOpen" class="ring-closed-note">
        当前闭站（{{ simState.closedReason || '非营业' }}）：暂无在充车辆
      </div>

      <div v-if="props.liveMode && simState.stationOpen" class="twin-live-strip" role="status">
        <span class="twin-live-dot" aria-hidden="true"></span>
        <span>实时动态推演中 · 功率与 SOC 持续演进（叠加真实移动端封枪）</span>
      </div>

      <div class="groups-stack">
        <div v-for="group in gunGroups" :key="group.key" class="gun-group">
          <div class="group-head">
            <span class="group-title">
              <span>{{ group.title }}</span>
              <span v-if="group.kw" class="group-kw">{{ group.kw }}</span>
            </span>
            <span class="group-meta">
              <template v-if="simState.stationOpen">
                在充 {{ group.chargingCount }} · 空闲 {{ group.idleCount }} / {{ group.guns.length }}
                <strong v-if="group.liveLockedCount > 0" class="group-locked-tag"> · 封锁 {{ group.liveLockedCount }}</strong>
              </template>
              <template v-else>
                闭站停运 · 共 {{ group.guns.length }} 枪
              </template>
            </span>
          </div>

          <div class="ring-list" role="list" :aria-label="group.title">
            <button
              v-for="(gun, idx) in group.guns"
              :key="gun.id"
              type="button"
              role="listitem"
              class="ring-cell"
              :class="{ 'is-live-locked': gun.liveLocked }"
              @mouseenter="handleEnterGun(gun, $event)"
              @mouseleave="handleLeaveGun"
              @focus="handleEnterGun(gun, $event)"
              @blur="handleLeaveGun"
            >
              <div class="seg-ring-wrap">
                <svg class="seg-ring-svg" viewBox="0 0 32 32" aria-hidden="true">
                  <circle
                    v-for="seg in buildRingSegments(gun)"
                    :key="seg.index"
                    cx="16"
                    cy="16"
                    :r="RING_RADIUS"
                    fill="none"
                    :stroke="seg.stroke"
                    stroke-width="3"
                    stroke-linecap="round"
                    :stroke-dasharray="seg.dasharray"
                    :transform="seg.transform"
                  />
                </svg>
                <span class="seg-ring-num">{{ gunIndexLabel(gun, idx) }}</span>
              </div>

              <div class="cell-text">
                <span class="cell-title">{{ gun.code }}</span>
                <span class="cell-sub">{{ stateLabel(gun) }}</span>
              </div>
            </button>
          </div>
        </div>
      </div>

      <!-- 极简 5 态图例 -->
      <div class="legend-row" aria-hidden="true">
        <span class="legend-item"><span class="dot is-charging"></span>在充</span>
        <span class="legend-item"><span class="dot is-idle"></span>空闲</span>
        <span class="legend-item"><span class="dot is-occupied"></span>占位</span>
        <span class="legend-item"><span class="dot is-fault"></span>故障</span>
        <span class="legend-item"><span class="dot is-offline"></span>失联</span>
      </div>
    </template>

    <!-- 悬停时才显示的轻量数字详情气泡 -->
    <Teleport to="body">
      <div
        v-if="hoveredGun && tooltipStyle"
        class="gun-hover-tooltip"
        :style="tooltipStyle"
        role="tooltip"
      >
        {{ formatTooltipText(hoveredGun) }}
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.gun-ring-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ring-empty-note,
.ring-closed-note {
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 10.5px;
  color: #6b7280;
  background: #f9fafb;
  border: 1px solid #f3f4f6;
}

.ring-closed-note {
  color: #b45309;
  background: #fffbeb;
  border-color: #fde68a;
}

.twin-live-strip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border-radius: 8px;
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.25);
  color: #047857;
  font-size: 11px;
  font-weight: 600;
  margin-bottom: 6px;
}

.twin-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.22);
  flex-shrink: 0;
}

.groups-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gun-group {
  border: 1px solid #e5e7eb;
  border-radius: 10px;
  background: #ffffff;
}

.group-head {
  padding: 7px 10px;
  border-bottom: 1px solid #f3f4f6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
}

.group-title {
  font-weight: 600;
  color: #111827;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.group-kw {
  font-size: 9.5px;
  font-weight: 500;
  color: #6b7280;
}

.group-meta {
  font-size: 10px;
  color: #6b7280;
  font-variant-numeric: tabular-nums;
}

.ring-list {
  padding: 8px 9px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
}

.ring-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 5px;
  border-radius: 8px;
  background: transparent;
  border: none;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.ring-cell:hover,
.ring-cell:focus-visible {
  background: #f9fafb;
  outline: none;
}

.seg-ring-wrap {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.seg-ring-svg {
  width: 32px;
  height: 32px;
  display: block;
}

.seg-ring-num {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  color: #111827;
  font-variant-numeric: tabular-nums;
}

.cell-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.cell-title {
  font-size: 11px;
  font-weight: 600;
  color: #111827;
  line-height: 1.25;
}

.cell-sub {
  font-size: 10px;
  color: #6b7280;
  line-height: 1.25;
}

.legend-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 9.5px;
  color: #6b7280;
  padding: 0 2px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}
.dot.is-charging { background: #2563eb; }
.dot.is-idle { background: #16a34a; }
.dot.is-occupied { background: #f97316; }
.dot.is-fault { background: #ef4444; }
.dot.is-offline { background: #374151; }

:global(:root[data-theme="dark"]) .gun-ring-section {
  --twin-ring-track: rgba(255, 255, 255, 0.14);
}

:global(:root[data-theme="dark"]) .ring-empty-note {
  background: rgba(39, 39, 44, 0.84);
  border-color: rgba(255, 255, 255, 0.08);
  color: #a1a1aa;
}

:global(:root[data-theme="dark"]) .ring-closed-note {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.34);
  color: #fcd34d;
}

:global(:root[data-theme="dark"]) .gun-group {
  background: rgba(32, 32, 38, 0.88);
  border-color: rgba(255, 255, 255, 0.09);
}

:global(:root[data-theme="dark"]) .group-head {
  border-bottom-color: rgba(255, 255, 255, 0.07);
}

:global(:root[data-theme="dark"]) .group-title,
:global(:root[data-theme="dark"]) .seg-ring-num,
:global(:root[data-theme="dark"]) .cell-title {
  color: #f4f4f5;
}

:global(:root[data-theme="dark"]) .group-kw,
:global(:root[data-theme="dark"]) .group-meta,
:global(:root[data-theme="dark"]) .cell-sub,
:global(:root[data-theme="dark"]) .legend-row {
  color: #a1a1aa;
}

:global(:root[data-theme="dark"]) .ring-cell:hover,
:global(:root[data-theme="dark"]) .ring-cell:focus-visible {
  background: rgba(255, 255, 255, 0.06);
}

.group-locked-tag {
  color: #dc2626;
  font-weight: 700;
}

.ring-cell.is-live-locked {
  background: #fef2f2;
  border: 1px solid rgba(220, 38, 38, 0.34);
  box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.1);
}

.ring-cell.is-live-locked .cell-sub {
  color: #dc2626;
  font-weight: 700;
}

:global(:root[data-theme="dark"]) .ring-cell.is-live-locked {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(248, 113, 113, 0.45);
}

:global(:root[data-theme="dark"]) .ring-cell.is-live-locked .cell-sub,
:global(:root[data-theme="dark"]) .group-locked-tag {
  color: #fca5a5;
}
</style>

<style>
.gun-hover-tooltip {
  position: fixed;
  transform: translate(-50%, -100%);
  z-index: 1400;
  padding: 6px 9px;
  border-radius: 7px;
  background: #111827;
  color: #f9fafb;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.35;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.22);
}

.gun-hover-tooltip::after {
  content: '';
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-top-color: #111827;
}
</style>
