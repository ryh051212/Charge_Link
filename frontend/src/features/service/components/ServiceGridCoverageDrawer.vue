<script setup>
import { computed } from 'vue'
import { FIVE_G_META } from '../models/twoStepAccess.js'

const props = defineProps({
  detail: { type: Object, default: null },
  allPeriodLocked: { type: Boolean, default: false },
  darkTheme: { type: Boolean, default: false },
})

const emit = defineEmits([
  'close',
  'focus-station',
  'jump-to-demand',
  'jump-to-siting',
])

const gMeta = computed(() => FIVE_G_META[props.detail?.gClass || 'G0'] || FIVE_G_META.G0)

function fmtNum(val, digits = 1, suffix = '') {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—'
  return `${val.toFixed(digits)}${suffix}`
}
</script>

<template>
  <aside
    v-if="props.detail"
    class="sgc-drawer"
    :class="{ 'is-dark': props.darkTheme }"
    aria-label="网格保障详情与 10 分钟可达站清单"
  >
    <header class="sgc-head">
      <div class="sgc-title-row">
        <span class="sgc-grid-id">{{ props.detail.gridId }}</span>
        <span class="sgc-g-badge" :style="{ backgroundColor: gMeta.badgeBg, color: gMeta.badgeText, borderColor: gMeta.badgeBorder }">
          {{ props.detail.gSubLabel || `${props.detail.gClass} · ${gMeta.shortLabel || gMeta.label}` }}
        </span>
        <span v-if="props.allPeriodLocked" class="sgc-lock-chip">全时段综合</span>
      </div>
      <button type="button" class="sgc-close" aria-label="关闭网格保障详情" @click="emit('close')">✕</button>
    </header>

    <div v-if="!props.detail.matrixReady" class="sgc-empty-box" role="status">
      待加载 10 分钟路网矩阵，暂不伪造网格保障率与盲区判定。
    </div>
    <div v-else-if="props.detail.isMissing" class="sgc-empty-box" role="status">
      当前网格缺少有效需求或路网吸附记录（G0 · 数据待核），严守 null ≠ 0。
    </div>

    <template v-else>
      <div class="sgc-kpi-grid">
        <div class="sgc-kpi">
          <span class="sgc-kpi-label">保障率 Sat_i</span>
          <strong class="sgc-kpi-val">{{ fmtNum(props.detail.satisfactionPct, 1, '%') }}</strong>
        </div>
        <div class="sgc-kpi">
          <span class="sgc-kpi-label">时段需求</span>
          <strong class="sgc-kpi-val">{{ fmtNum(props.detail.demandVehicles, 1, ' 辆') }}</strong>
        </div>
        <div class="sgc-kpi">
          <span class="sgc-kpi-label">真实缺口 Gap_i</span>
          <strong class="sgc-kpi-val is-gap">{{ fmtNum(props.detail.gapVehicles, 1, ' 辆') }}</strong>
        </div>
        <div class="sgc-kpi">
          <span class="sgc-kpi-label">周边均排队</span>
          <strong class="sgc-kpi-val">{{ props.detail.avgQueueMinutes != null ? fmtNum(props.detail.avgQueueMinutes, 1, ' 分') : '—' }}</strong>
        </div>
      </div>

      <div
        v-if="props.detail.satDcPct != null || props.detail.satAcPct != null"
        class="sgc-channel-strip"
        aria-label="快慢充分通道保障率"
      >
        <div class="sgc-channel-cell" :class="{ 'is-weak': props.detail.satDcPct != null && props.detail.satDcPct < 60 }">
          <span class="sgc-channel-label">快充 DC</span>
          <strong>{{ fmtNum(props.detail.satDcPct, 1, '%') }}</strong>
          <small v-if="props.detail.gapDc != null">缺 {{ fmtNum(props.detail.gapDc, 1) }}</small>
        </div>
        <div class="sgc-channel-cell" :class="{ 'is-weak': props.detail.satAcPct != null && props.detail.satAcPct < 60 }">
          <span class="sgc-channel-label">慢充 AC</span>
          <strong>{{ fmtNum(props.detail.satAcPct, 1, '%') }}</strong>
          <small v-if="props.detail.gapAc != null">缺 {{ fmtNum(props.detail.gapAc, 1) }}</small>
        </div>
      </div>

      <section class="sgc-section">
        <div class="sgc-sec-head">
          <h4>10 分钟实际可达站（{{ props.detail.reachableStationCount ?? 0 }} 座）</h4>
          <span class="sgc-sec-sub">点击切回单站服务区</span>
        </div>

        <p v-if="!props.detail.reachableStations.length" class="sgc-blind-note">
          10 分钟路网内无可达在服充电站（真实覆盖盲区）。
        </p>

        <ul v-else class="sgc-station-list">
          <li v-for="st in props.detail.reachableStations.slice(0, 12)" :key="st.stationId">
            <button
              type="button"
              class="sgc-station-btn"
              @click="emit('focus-station', st)"
            >
              <span class="sgc-st-name" :title="st.name">{{ st.name }}</span>
              <span class="sgc-st-meta">
                <span>{{ fmtNum(st.travelMinutes, 1, ' 分') }}</span>
                <span aria-hidden="true">·</span>
                <span>负荷 {{ st.loadPct != null ? fmtNum(st.loadPct, 0, '%') : '—' }}</span>
                <span v-if="st.waitMinutes != null" aria-hidden="true">·</span>
                <span v-if="st.waitMinutes != null">排队 {{ fmtNum(st.waitMinutes, 0, ' 分') }}</span>
              </span>
            </button>
          </li>
        </ul>
      </section>
    </template>

    <footer class="sgc-actions">
      <button type="button" class="sgc-act-btn" @click="emit('jump-to-demand', props.detail)">
        去需求分析看此格
      </button>
      <button type="button" class="sgc-act-btn is-primary" @click="emit('jump-to-siting', props.detail)">
        去新增选址评估此格
      </button>
    </footer>
  </aside>
</template>

<style scoped>
.sgc-drawer {
  position: fixed;
  top: 72px;
  right: 16px;
  width: 320px;
  max-height: calc(100vh - 156px);
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.88);
  backdrop-filter: blur(18px);
  border: 1px solid rgba(15, 23, 42, 0.08);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.12);
  color: #0f172a;
  z-index: 36;
  overflow: hidden;
}
.sgc-drawer.is-dark {
  background: rgba(15, 23, 42, 0.88);
  border-color: rgba(148, 163, 184, 0.18);
  color: #f1f5f9;
}
.sgc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sgc-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.sgc-grid-id {
  font-weight: 700;
  font-size: 15px;
  font-variant-numeric: tabular-nums;
}
.sgc-g-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.sgc-lock-chip {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(37, 99, 235, 0.12);
  color: #2563eb;
}
.sgc-close {
  border: none;
  background: transparent;
  color: inherit;
  opacity: 0.65;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: 6px;
}
.sgc-close:hover {
  opacity: 1;
  background: rgba(148, 163, 184, 0.16);
}
.sgc-empty-box {
  font-size: 12px;
  line-height: 1.5;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(148, 163, 184, 0.12);
  color: inherit;
}
.sgc-kpi-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sgc-kpi {
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(148, 163, 184, 0.1);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sgc-kpi-label {
  font-size: 11px;
  opacity: 0.72;
}
.sgc-kpi-val {
  font-size: 14px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.sgc-kpi-val.is-gap {
  color: #dc2626;
}
.sgc-drawer.is-dark .sgc-kpi-val.is-gap {
  color: #f87171;
}
.sgc-channel-strip {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.sgc-channel-cell {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(148, 163, 184, 0.08);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.sgc-drawer.is-dark .sgc-channel-cell {
  border-color: rgba(148, 163, 184, 0.16);
}
.sgc-channel-cell.is-weak {
  border-color: rgba(245, 158, 11, 0.55);
  background: rgba(245, 158, 11, 0.12);
}
.sgc-channel-label {
  opacity: 0.72;
}
.sgc-channel-cell strong {
  font-size: 12px;
  font-weight: 700;
}
.sgc-channel-cell.is-weak strong {
  color: #b45309;
}
.sgc-drawer.is-dark .sgc-channel-cell.is-weak strong {
  color: #fbbf24;
}
.sgc-channel-cell small {
  font-size: 10px;
  opacity: 0.72;
}
.sgc-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  flex: 1;
}
.sgc-sec-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.sgc-sec-head h4 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
}
.sgc-sec-sub {
  font-size: 11px;
  opacity: 0.65;
}
.sgc-blind-note {
  margin: 0;
  font-size: 12px;
  color: #dc2626;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(239, 68, 68, 0.1);
}
.sgc-station-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  max-height: 240px;
}
.sgc-station-btn {
  width: 100%;
  text-align: left;
  border: 1px solid rgba(148, 163, 184, 0.22);
  background: rgba(255, 255, 255, 0.55);
  color: inherit;
  border-radius: 9px;
  padding: 7px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.sgc-drawer.is-dark .sgc-station-btn {
  background: rgba(30, 41, 59, 0.65);
}
.sgc-station-btn:hover {
  border-color: #2563eb;
  background: rgba(37, 99, 235, 0.08);
}
.sgc-st-name {
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sgc-st-meta {
  font-size: 11px;
  opacity: 0.78;
  display: flex;
  align-items: center;
  gap: 5px;
  font-variant-numeric: tabular-nums;
}
.sgc-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding-top: 4px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
}
.sgc-act-btn {
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 7px 8px;
  border-radius: 8px;
  cursor: pointer;
}
.sgc-act-btn.is-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
</style>
