<script setup>
import { computed } from 'vue'
import { buildServiceLiveStatusSnapshot } from '../models/serviceLiveStatus.js'

// 左上角「情景实况」卡片（参照监控设计图左上卡）：
// 1. 展示当前负荷（%）、+1h 预测（%）与 24 小时开闭时段方格条（00:00–24:00）；
// 2. 自动响应地图点击选站（无选中站时显示全区默认汇总，点击站点即切为该站 S04 营业时段与可用率估算）；
// 3. 点击任意小时方格可直接联动底部 24 小时服务监控曲线与顶栏时段。

const props = defineProps({
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  selectedStation: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['change-hour', 'clear-station'])

const snapshot = computed(() => buildServiceLiveStatusSnapshot({
  dayType: props.dayType,
  activeHour: props.activeHour,
  selectedStation: props.selectedStation,
}))

function formatLoadValue(pct) {
  if (pct === null || pct === undefined) return '闭站'
  return `${Math.round(pct)}%`
}

function getBarWidthStyle(pct) {
  if (pct === null || pct === undefined) return { width: '0%' }
  return { width: `${Math.max(4, Math.min(100, pct))}%` }
}

function getHourSlotTitle(hour, openState) {
  const clock = `${String(hour).padStart(2, '0')}:00`
  if (openState === true) return `${clock} · 营业时段（点击切换时刻）`
  if (openState === false) return `${clock} · 非营业/闭站（点击切换时刻）`
  return `${clock} · 营业状态未知（点击切换时刻）`
}
</script>

<template>
  <section class="live-status-card" aria-label="服务监控情景实况">
    <header class="card-head">
      <div class="head-title-wrap">
        <h2 class="card-title" :title="snapshot.subtitle">
          {{ snapshot.title }}
        </h2>
        <button
          v-if="snapshot.scope === 'station'"
          type="button"
          class="scope-reset-btn"
          title="切回全区情景汇总"
          @click="emit('clear-station')"
        >
          全区
        </button>
      </div>

      <span class="status-badge" :class="`is-${snapshot.badge.tone}`">
        {{ snapshot.badge.label }}
      </span>
    </header>

    <div class="kpi-pair">
      <article
        class="kpi-box is-current"
        :title="snapshot.currentLoadPct != null ? `${snapshot.currentLabel} 估算负荷 ${snapshot.currentLoadPct.toFixed(1)}%` : '当前时段未营业或站点不可用'"
      >
        <div class="kpi-label-row">
          <span class="kpi-label">当前负荷</span>
          <span class="kpi-clock">{{ snapshot.currentLabel }}</span>
        </div>
        <div class="kpi-value">{{ formatLoadValue(snapshot.currentLoadPct) }}</div>
        <div class="kpi-track" aria-hidden="true">
          <div class="kpi-fill" :style="getBarWidthStyle(snapshot.currentLoadPct)"></div>
        </div>
      </article>

      <article
        class="kpi-box is-forecast"
        :title="snapshot.nextLoadPct != null ? `${snapshot.nextLabel} 推演负荷 ${snapshot.nextLoadPct.toFixed(1)}%` : '下一小时未营业或站点不可用'"
      >
        <div class="kpi-label-row">
          <span class="kpi-label">+1h 预测</span>
          <span class="kpi-clock">{{ snapshot.nextLabel }}</span>
        </div>
        <div class="kpi-value">{{ formatLoadValue(snapshot.nextLoadPct) }}</div>
        <div class="kpi-track" aria-hidden="true">
          <div class="kpi-fill" :style="getBarWidthStyle(snapshot.nextLoadPct)"></div>
        </div>
      </article>
    </div>

    <div class="hours-section">
      <div class="hours-header">
        <span class="hours-label">开闭时段</span>
        <span class="hours-range">{{ snapshot.openingHoursLabel }}</span>
      </div>

      <div class="hours-strip" role="group" aria-label="24 小时开闭时段分布">
        <button
          v-for="(openState, hour) in snapshot.openingMask.hours"
          :key="hour"
          type="button"
          class="hour-cell"
          :class="{
            'is-open': openState === true,
            'is-closed': openState === false,
            'is-unknown': openState === null,
            'is-active': hour === snapshot.activeHour,
          }"
          :aria-pressed="hour === snapshot.activeHour"
          :title="getHourSlotTitle(hour, openState)"
          @click="emit('change-hour', hour)"
        ></button>
      </div>

      <div class="hours-axis" aria-hidden="true">
        <span>00:00</span>
        <span>24:00</span>
      </div>
    </div>

    <p class="card-footnote">{{ snapshot.note }}</p>
  </section>
</template>

<style scoped>
.live-status-card {
  padding: 13px 15px 11px;
  border: 1px solid #dbe4ee;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 6px 20px rgba(15, 23, 42, 0.05);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.head-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.card-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #0f172a;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.scope-reset-btn {
  height: 20px;
  padding: 0 6px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #f8fafc;
  font-size: 10.5px;
  font-weight: 600;
  color: #475569;
  cursor: pointer;
  flex-shrink: 0;
}

.scope-reset-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}

.status-badge.is-caution {
  background: #fff3dc;
  color: #b45309;
}

.status-badge.is-exceed {
  background: #fee2e2;
  color: #b91c1c;
}

.status-badge.is-normal {
  background: #ecfdf5;
  color: #047857;
}

.status-badge.is-closed {
  background: #f1f5f9;
  color: #64748b;
}

.kpi-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.kpi-box {
  padding: 9px 11px 10px;
  border-radius: 10px;
  border: 1px solid #e2e8f0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.kpi-box.is-current {
  background: #fffaf2;
  border-color: #fde6c4;
}

.kpi-box.is-forecast {
  background: #f5f9ff;
  border-color: #dbeafe;
}

.kpi-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.kpi-label {
  font-size: 11.5px;
  color: #64748b;
}

.kpi-clock {
  font-size: 10.5px;
  font-family: var(--font-mono);
  color: #94a3b8;
}

.kpi-value {
  font-size: 23px;
  font-weight: 700;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}

.kpi-box.is-current .kpi-value {
  color: #a64b00;
}

.kpi-box.is-forecast .kpi-value {
  color: #1d4ed8;
}

.kpi-track {
  margin-top: 2px;
  height: 4px;
  border-radius: 999px;
  overflow: hidden;
}

.kpi-box.is-current .kpi-track {
  background: #f3dfc3;
}

.kpi-box.is-current .kpi-fill {
  height: 100%;
  border-radius: 999px;
  background: #d97706;
  transition: width 0.2s ease;
}

.kpi-box.is-forecast .kpi-track {
  background: #dbeafe;
}

.kpi-box.is-forecast .kpi-fill {
  height: 100%;
  border-radius: 999px;
  background: #2563eb;
  transition: width 0.2s ease;
}

.hours-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.hours-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.hours-label {
  font-size: 11.5px;
  color: #64748b;
}

.hours-range {
  font-size: 11.5px;
  font-weight: 700;
  color: #0f766e;
  font-family: var(--font-mono);
}

.hours-strip {
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 3px;
  align-items: center;
  padding: 2px 0;
}

.hour-cell {
  height: 10px;
  padding: 0;
  border: none;
  border-radius: 2.5px;
  cursor: pointer;
  transition: transform 0.12s ease, background-color 0.12s ease;
}

.hour-cell:hover {
  transform: scaleY(1.18);
}

.hour-cell.is-open {
  background: #14967f;
}

.hour-cell.is-closed {
  background: #dce4ee;
}

.hour-cell.is-unknown {
  background: #e9eef5;
}

.hour-cell.is-active {
  background: #d97706;
  box-shadow: 0 0 0 1.5px #ffffff, 0 0 0 3px #d97706;
  position: relative;
  z-index: 2;
}

.hour-cell:focus-visible {
  outline: 2px solid #0284c7;
  outline-offset: 2px;
}

.hours-axis {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #94a3b8;
  font-family: var(--font-mono);
}

.card-footnote {
  margin: 0;
  font-size: 10.5px;
  color: #94a3b8;
  line-height: 1.35;
}

@media (max-height: 860px) {
  .live-status-card {
    padding: 10px 13px 9px;
    gap: 7px;
  }

  .kpi-box {
    padding: 7px 10px 8px;
  }

  .kpi-value {
    font-size: 20px;
  }
}
</style>
