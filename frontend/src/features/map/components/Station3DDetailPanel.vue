<script setup>
import { computed, ref, watch } from 'vue'

// 3D 单站近景「站内信息」右侧独立面板（CL-RFC-19 B4）：
// - 去重站头：移除与顶部状态条/左下比例尺重复的状态标签行，只保留站名与视角动作；
// - 车位圆环矩阵：每个枪位以 SVG 确定型圆环呈现（在充有 SOC 才画蓝弧进度，无 SOC 不画假进度），
//   默认展示前 16 个，超 16 枪通过「更多」展开全部/收起；
// - 严守 null ≠ 0：waitMinutes == null 显式标注「当前无法安排新车」。

const DEFAULT_VISIBLE_BAYS = 16
const RING_RADIUS = 15
const RING_CIRCUMFERENCE = Number((2 * Math.PI * RING_RADIUS).toFixed(2))

const BAY_STATE_LABELS = {
  charging: '充电中',
  idle: '空闲可用',
  free: '空闲可用',
  occupied: '停充占位',
  fault: '设备故障',
  locked: '实况封锁',
  offline: '终端失联',
  closed: '停用闭站',
  queue: '排队等候',
}

const BAY_STATE_COLORS = {
  charging: '#2563eb',
  idle: '#16a34a',
  free: '#16a34a',
  occupied: '#f59e0b',
  fault: '#dc2626',
  locked: '#dc2626',
  offline: '#64748b',
  closed: '#64748b',
}

const props = defineProps({
  station: { type: Object, required: true },
  bays: { type: Array, default: () => [] },
  selectedItem: { type: Object, default: null },
  cutawayActive: { type: Boolean, default: false },
  simulationActive: { type: Boolean, default: false },
  hasPlacement: { type: Boolean, default: false },
  hourLabel: { type: String, default: '' },
})

const emit = defineEmits(['select-bay', 'set-top-view', 'restore-building', 'return-district'])

const showAllBays = ref(false)

watch(() => props.station?.stationId, () => {
  showAllBays.value = false
})

const visibleBays = computed(() => (
  showAllBays.value ? props.bays : props.bays.slice(0, DEFAULT_VISIBLE_BAYS)
))

const hiddenBayCount = computed(() => Math.max(0, props.bays.length - DEFAULT_VISIBLE_BAYS))

function bayStrokeColor(bay) {
  return BAY_STATE_COLORS[bay?.bayState] || '#64748b'
}

function hasDeterministicSocArc(bay) {
  return bay?.bayState === 'charging'
    && typeof bay?.socPercent === 'number'
    && Number.isFinite(bay.socPercent)
}

function bayRingOffset(bay) {
  if (hasDeterministicSocArc(bay)) {
    const pct = Math.max(0, Math.min(100, bay.socPercent))
    return Number((RING_CIRCUMFERENCE * (1 - pct / 100)).toFixed(2))
  }
  return 0
}

function bayCenterText(bay) {
  if (hasDeterministicSocArc(bay)) return `${Math.round(bay.socPercent)}%`
  if (bay?.bayState === 'charging') return '充'
  if (bay?.bayState === 'idle' || bay?.bayState === 'free') return '空'
  if (bay?.bayState === 'occupied') return '占'
  if (bay?.bayState === 'fault' || bay?.bayState === 'locked') return '障'
  return '离'
}

const waitSummaryText = computed(() => {
  if (!props.simulationActive || props.station?.isProposed) return '静态情景口径'
  if (props.station?.waitMinutes == null) return '当前无法安排新车'
  if (props.station.waitMinutes > 0) return `到站约等 ${props.station.waitMinutes} 分钟`
  return '随到随充'
})
</script>

<template>
  <div class="station3d-panel" aria-label="3D 单站站内信息">
    <!-- 站头（已去重：不再重复顶部状态条的状态标签行） -->
    <section class="s3d-head-card">
      <div class="s3d-title-row">
        <strong class="s3d-name" :title="props.station.name">{{ props.station.name }}</strong>
      </div>
      <div v-if="props.station.markerOnly" class="s3d-submeta">未确认可用站坪，仅显示原始点位</div>
      <div v-else-if="props.station.hostBuildingName || props.station.offsetM" class="s3d-submeta">
        <span v-if="props.station.hostBuildingName">{{ props.station.hostBuildingName }}</span>
        <span v-if="props.station.offsetM">布局偏移约 {{ props.station.offsetM }} m · 保留原坐标</span>
      </div>
      <div class="s3d-actions">
        <button type="button" class="s3d-act-btn is-primary" @click="emit('set-top-view')">正俯视</button>
        <button
          v-if="props.cutawayActive && props.station.hasHost"
          type="button"
          class="s3d-act-btn"
          @click="emit('restore-building')"
        >还原建筑</button>
        <button type="button" class="s3d-act-btn" @click="emit('return-district')">返回全区</button>
      </div>
    </section>

    <!-- 2×2 核心 KPI -->
    <section class="s3d-kpi-grid" aria-label="单站核心指标">
      <div class="s3d-kpi">
        <span>在充枪数</span>
        <strong class="is-blue">{{ props.station.occupiedGuns }} <small>/ {{ props.station.totalGuns }}</small></strong>
      </div>
      <div class="s3d-kpi">
        <span>空闲可用</span>
        <strong class="is-green">{{ props.station.freeGuns }} <small>枪</small></strong>
      </div>
      <div class="s3d-kpi">
        <span>{{ props.simulationActive && !props.station.isProposed ? '可用枪占用率' : '当前负荷' }}</span>
        <strong>{{ Math.round(Number(props.station.loadPct) || 0) }}%</strong>
      </div>
      <div class="s3d-kpi">
        <span>候充排队</span>
        <strong :class="{ 'is-warn': props.station.queueVehicles > 0 || props.station.waitMinutes == null }">
          {{ props.station.queueVehicles ?? 0 }} <small>辆</small>
        </strong>
      </div>
    </section>

    <!-- 候充提示与异常枪位摘要 -->
    <section class="s3d-wait-strip" :class="{ 'is-blocked': props.simulationActive && !props.station.isProposed && props.station.waitMinutes == null }">
      <span class="s3d-wait-text">{{ waitSummaryText }}</span>
      <div
        v-if="props.station.occupiedOnlyGuns > 0 || props.station.faultGuns > 0 || props.station.offlineGuns > 0"
        class="s3d-aux-counts"
      >
        <span v-if="props.station.occupiedOnlyGuns > 0" class="is-amber">占位 {{ props.station.occupiedOnlyGuns }}</span>
        <span v-if="props.station.faultGuns > 0" class="is-red">故障/封锁 {{ props.station.faultGuns }}</span>
        <span v-if="props.station.offlineGuns > 0" class="is-slate">失联 {{ props.station.offlineGuns }}</span>
      </div>
    </section>

    <!-- SVG 确定型车位圆环矩阵（默认前 16 个 + 更多展开全部） -->
    <section class="s3d-bays-section" aria-label="车位枪口状态矩阵">
      <div class="s3d-sec-head">
        <h3>车位状态</h3>
        <span class="s3d-sec-meta">
          <template v-if="props.bays.length > 0">
            显示 {{ visibleBays.length }} / {{ props.bays.length }} 枪
          </template>
          <template v-else-if="props.station.totalGuns === 0">待补枪位资料</template>
          <template v-else>现场位置待核实</template>
        </span>
      </div>

      <div v-if="visibleBays.length > 0" class="s3d-ring-grid">
        <button
          v-for="bay in visibleBays"
          :key="bay.itemId"
          type="button"
          class="s3d-ring-btn"
          :class="{
            'is-selected': props.selectedItem?.itemId === bay.itemId,
            [`is-${bay.bayState}`]: true,
          }"
          :aria-pressed="props.selectedItem?.itemId === bay.itemId"
          :title="`${bay.bayCode} · ${BAY_STATE_LABELS[bay.bayState] || bay.bayState}${hasDeterministicSocArc(bay) ? ` · ${bay.socPercent}%` : ''}`"
          @click="emit('select-bay', { stationId: props.station.stationId, bayNumber: bay.bayNumber })"
        >
          <svg class="s3d-ring-svg" viewBox="0 0 40 40" aria-hidden="true">
            <circle cx="20" cy="20" :r="RING_RADIUS" class="s3d-ring-track" />
            <circle
              v-if="bay.bayState !== 'charging' || hasDeterministicSocArc(bay)"
              cx="20"
              cy="20"
              :r="RING_RADIUS"
              class="s3d-ring-arc"
              :stroke="bayStrokeColor(bay)"
              :stroke-dasharray="RING_CIRCUMFERENCE"
              :stroke-dashoffset="bayRingOffset(bay)"
              transform="rotate(-90 20 20)"
            />
            <circle
              v-else
              cx="20"
              cy="20"
              :r="RING_RADIUS"
              class="s3d-ring-no-soc"
              :stroke="bayStrokeColor(bay)"
            />
            <text x="20" y="23.5" text-anchor="middle" class="s3d-ring-val">{{ bayCenterText(bay) }}</text>
          </svg>
          <span class="s3d-ring-code">{{ bay.shortCode || String(bay.bayNumber).padStart(2, '0') }}</span>
        </button>
      </div>

      <button
        v-if="hiddenBayCount > 0"
        type="button"
        class="s3d-more-btn"
        :aria-expanded="showAllBays"
        @click="showAllBays = !showAllBays"
      >
        {{ showAllBays ? `收起至前 ${DEFAULT_VISIBLE_BAYS} 个` : `更多（展开全部 ${props.bays.length} 个，+${hiddenBayCount}）` }}
      </button>

      <!-- 5 色图例 -->
      <div class="s3d-legend" aria-label="车位状态图例">
        <span><i style="background:#16a34a"></i>空闲</span>
        <span><i style="background:#2563eb"></i>在充</span>
        <span><i style="background:#f59e0b"></i>占位</span>
        <span><i style="background:#dc2626"></i>故障/封锁</span>
        <span><i style="background:#64748b"></i>失联</span>
      </div>
    </section>

    <!-- 选中车位详情卡 -->
    <section v-if="props.selectedItem" class="s3d-detail-card" role="status" aria-label="选中车位详情">
      <div class="s3d-detail-head">
        <strong>
          {{ props.selectedItem.bayCode || (props.selectedItem.bayNumber ? `${String(props.selectedItem.bayNumber).padStart(2, '0')} 号车位` : `候充车辆 ${props.selectedItem.queueNumber}`) }}
        </strong>
        <span class="s3d-state-pill" :class="`is-${props.selectedItem.bayState}`">
          {{ BAY_STATE_LABELS[props.selectedItem.bayState] || props.selectedItem.bayState }}
        </span>
        <span class="s3d-detail-time">
          {{ props.selectedItem.liveLocked ? `工单 ${props.selectedItem.ticketCode}` : (props.hourLabel || '') }}
        </span>
      </div>
      <div class="s3d-detail-metrics">
        <span v-if="props.selectedItem.bayNumber">
          {{ props.selectedItem.gunType || '枪型待补' }} ·
          {{ props.selectedItem.ratedPowerKw ? `${props.selectedItem.ratedPowerKw} kW 额定` : '额定功率待补' }}
        </span>
        <span v-if="props.selectedItem.actualPowerKw != null">实时 <strong>{{ props.selectedItem.actualPowerKw }} kW</strong></span>
        <span v-if="props.selectedItem.socPercent != null">电量 <strong>{{ props.selectedItem.socPercent }}%</strong></span>
        <span v-if="props.selectedItem.remainingMinutes != null">剩 <strong>{{ props.selectedItem.remainingMinutes }} 分</strong></span>
        <span v-if="props.selectedItem.waitMinutes != null">该车约等 <strong>{{ props.selectedItem.waitMinutes }} 分</strong></span>
      </div>
      <div v-if="props.selectedItem.faultLabel" class="s3d-fault-note">{{ props.selectedItem.faultLabel }}</div>
      <div v-if="props.selectedItem.socPercent != null" class="s3d-soc-bar" aria-label="情景车辆电量">
        <span :style="{ width: `${Math.max(0, Math.min(100, props.selectedItem.socPercent))}%` }"></span>
      </div>
    </section>
    <p v-else-if="props.bays.length > 0" class="s3d-hint">点击任意车位圆环或 3D 场景桩体，查看实时功率与电量详情。</p>
  </div>
</template>

<style scoped>
.station3d-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-variant-numeric: tabular-nums;
}

.s3d-head-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, rgba(248, 250, 252, 0.78));
}

.s3d-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.s3d-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.s3d-submeta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.s3d-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.s3d-act-btn {
  height: 26px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.12));
  background: var(--surface-card, #ffffff);
  color: var(--text-primary, #1e293b);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease;
}

.s3d-act-btn:hover {
  border-color: rgba(37, 99, 235, 0.45);
}

.s3d-act-btn.is-primary {
  background: rgba(37, 99, 235, 0.1);
  border-color: rgba(37, 99, 235, 0.28);
  color: #1d4ed8;
}

.s3d-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}

.s3d-kpi {
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, rgba(248, 250, 252, 0.72));
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.s3d-kpi span {
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.s3d-kpi strong {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
}

.s3d-kpi strong small {
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-secondary, #64748b);
}

.s3d-kpi strong.is-blue { color: #2563eb; }
.s3d-kpi strong.is-green { color: #16a34a; }
.s3d-kpi strong.is-warn { color: #d97706; }

.s3d-wait-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.06);
  border: 1px solid rgba(37, 99, 235, 0.14);
  font-size: 11px;
  color: var(--text-primary, #1e293b);
}

.s3d-wait-strip.is-blocked {
  background: rgba(220, 38, 38, 0.08);
  border-color: rgba(220, 38, 38, 0.24);
  color: #b91c1c;
}

.s3d-aux-counts {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 10.5px;
  font-weight: 600;
}

.s3d-aux-counts .is-amber { color: #d97706; }
.s3d-aux-counts .is-red { color: #dc2626; }
.s3d-aux-counts .is-slate { color: #64748b; }

.s3d-bays-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.s3d-sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.s3d-sec-head h3 {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
}

.s3d-sec-meta {
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.s3d-ring-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.s3d-ring-btn {
  appearance: none;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.08));
  border-radius: 9px;
  background: var(--surface-card, rgba(255, 255, 255, 0.85));
  padding: 5px 2px 4px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  cursor: pointer;
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), border-color 160ms ease, box-shadow 160ms ease;
}

.s3d-ring-btn:hover {
  border-color: rgba(37, 99, 235, 0.45);
  transform: translateY(-1px);
}

.s3d-ring-btn.is-selected {
  border-color: #2563eb;
  box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.18);
}

.s3d-ring-svg {
  width: 38px;
  height: 38px;
  display: block;
}

.s3d-ring-track {
  fill: none;
  stroke: rgba(148, 163, 184, 0.24);
  stroke-width: 3.4;
}

.s3d-ring-arc {
  fill: none;
  stroke-width: 3.4;
  stroke-linecap: round;
  transition: stroke-dashoffset 200ms cubic-bezier(0.22, 1, 0.36, 1);
}

.s3d-ring-no-soc {
  fill: none;
  stroke-width: 2.2;
  stroke-dasharray: 3 3;
  opacity: 0.72;
}

.s3d-ring-val {
  font-size: 9.5px;
  font-weight: 700;
  fill: var(--text-primary, #0f172a);
}

.s3d-ring-code {
  font-size: 10px;
  font-weight: 600;
  color: var(--text-secondary, #475569);
}

.s3d-more-btn {
  width: 100%;
  height: 28px;
  border-radius: 8px;
  border: 1px dashed rgba(37, 99, 235, 0.38);
  background: rgba(37, 99, 235, 0.06);
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.s3d-more-btn:hover {
  background: rgba(37, 99, 235, 0.12);
}

.s3d-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 10px;
  color: var(--text-secondary, #64748b);
}

.s3d-legend span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.s3d-legend i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
}

.s3d-detail-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(37, 99, 235, 0.05);
}

.s3d-detail-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
}

.s3d-detail-head strong {
  color: var(--text-primary, #0f172a);
}

.s3d-state-pill {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(148, 163, 184, 0.16);
  color: #475569;
}

.s3d-state-pill.is-charging { background: #dbeafe; color: #1d4ed8; }
.s3d-state-pill.is-idle, .s3d-state-pill.is-free { background: #dcfce7; color: #15803d; }
.s3d-state-pill.is-occupied { background: #fef3c7; color: #b45309; }
.s3d-state-pill.is-fault, .s3d-state-pill.is-locked { background: #fee2e2; color: #dc2626; }

.s3d-detail-time {
  margin-left: auto;
  font-size: 10px;
  color: var(--text-secondary, #64748b);
}

.s3d-detail-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: var(--text-secondary, #475569);
}

.s3d-detail-metrics strong {
  color: var(--text-primary, #0f172a);
}

.s3d-fault-note {
  font-size: 10.5px;
  font-weight: 600;
  color: #dc2626;
}

.s3d-soc-bar {
  height: 5px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.24);
  overflow: hidden;
}

.s3d-soc-bar span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: #2563eb;
}

.s3d-hint {
  margin: 0;
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

:global([data-theme="dark"]) .s3d-head-card,
:global([data-theme="dark"]) .s3d-kpi,
:global([data-theme="dark"]) .s3d-ring-btn {
  background: rgba(30, 41, 59, 0.65);
  border-color: rgba(148, 163, 184, 0.18);
}

:global([data-theme="dark"]) .s3d-act-btn {
  background: rgba(30, 41, 59, 0.85);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

:global([data-theme="dark"]) .s3d-act-btn.is-primary,
:global([data-theme="dark"]) .s3d-more-btn {
  background: rgba(59, 130, 246, 0.2);
  border-color: rgba(96, 165, 250, 0.36);
  color: #93c5fd;
}

:global([data-theme="dark"]) .s3d-wait-strip.is-blocked {
  color: #fca5a5;
}

:global([data-theme="dark"]) .s3d-ring-val {
  fill: #f1f5f9;
}

@media (prefers-reduced-motion: reduce) {
  .s3d-act-btn,
  .s3d-ring-btn,
  .s3d-ring-arc {
    transition: none;
  }
}
</style>
