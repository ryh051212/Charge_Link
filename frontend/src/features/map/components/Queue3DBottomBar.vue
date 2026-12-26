<script setup>
import { computed, ref } from 'vue'
import { formatSimClock } from '../../service/models/stationTwinSim.js'

// 3D 排队情况推演底栏（CL-RFC-19 B5）：
// - 沿用 HourlyDemandCurveCard 48px 居中雾化胶囊与 228px 展开面板风格；
// - 唯一仿真真源仍由 Weidu3DCityCanvas 持有，本组件纯受控展示并透传控制指令，无第二份 buildQueueDay。

const props = defineProps({
  scene3dContext: { type: Object, required: true },
  hasRightDrawer: { type: Boolean, default: false },
})

const emit = defineEmits(['toggle-playback', 'seek-time', 'toggle-traffic'])

const expanded = ref(false)

const queue = computed(() => props.scene3dContext?.queue || {})
const trend = computed(() => queue.value.trend || { bars: [], peak: 0, peakTime: 0, selected: false })
const activeHour = computed(() => Number.isFinite(queue.value.activeHour) ? queue.value.activeHour : 9)
const minute = computed(() => Number.isFinite(queue.value.minute) ? queue.value.minute : 0)
const playing = computed(() => Boolean(queue.value.playing))
const trafficPaused = computed(() => Boolean(queue.value.trafficPaused))
const trafficCount = computed(() => Number(queue.value.trafficCount) || 0)
const roadsVisible = computed(() => queue.value.roadsLayerVisible !== false)
const focusedStation = computed(() => props.scene3dContext?.focusedStation || null)
const dayLabel = computed(() => (queue.value.dayType === 'weekend' ? '周末' : '工作日'))
const clockLabel = computed(() => formatSimClock(activeHour.value, minute.value))

const peakClockLabel = computed(() => (
  trend.value.peak > 0 ? formatSimClock(0, trend.value.peakTime) : ''
))

function handleMinuteChange(event) {
  const nextMin = Number(event.target.value)
  if (!Number.isFinite(nextMin)) return
  emit('seek-time', { hour: activeHour.value, minute: nextMin })
}

function handleSeekPeak() {
  if (!trend.value.peak) return
  const t = trend.value.peakTime || 0
  emit('seek-time', { hour: Math.floor(t / 60), minute: t % 60 })
}
</script>

<template>
  <section
    class="queue3d-dock"
    :class="{ 'is-expanded': expanded, 'has-right-drawer': props.hasRightDrawer }"
    aria-label="3D 排队情况推演底栏"
  >
    <!-- 展开态：24 小时排队趋势放大柱图与确定性仿真口径说明 -->
    <div v-if="expanded" class="q3d-expanded-panel">
      <header class="q3d-exp-head">
        <div class="q3d-exp-title">
          <strong>{{ trend.selected && focusedStation ? `${focusedStation.name} · 24h 排队推演` : '魏都区全区 · 24h 排队推演' }}</strong>
          <span class="q3d-exp-sub">{{ dayLabel }} · 当前 {{ clockLabel }} · 3D 离散车辆仿真（15 分钟情景，与稳态排队估算独立）</span>
        </div>
        <button type="button" class="q3d-pill-btn" @click="expanded = false">收起</button>
      </header>

      <div class="q3d-exp-bars" role="group" aria-label="24 小时排队车辆放大柱状图">
        <button
          v-for="bar in trend.bars"
          :key="`exp-${bar.hour}`"
          type="button"
          class="q3d-exp-col"
          :class="{ 'is-active': bar.hour === activeHour }"
          :title="bar.label"
          :aria-label="bar.label"
          :aria-pressed="bar.hour === activeHour"
          @click="emit('seek-time', { hour: bar.hour, minute })"
        >
          <span class="q3d-exp-val">{{ bar.count > 0 ? bar.count : '' }}</span>
          <span class="q3d-exp-track">
            <i :style="{ height: `${Math.max(4, Math.round((bar.count / (trend.peak || 1)) * 100))}%` }"></i>
          </span>
          <span class="q3d-exp-hour">{{ bar.hour % 3 === 0 ? `${String(bar.hour).padStart(2, '0')}h` : '' }}</span>
        </button>
      </div>
    </div>

    <!-- 常态 48px 居中雾化胶囊 -->
    <div class="q3d-capsule">
      <button
        type="button"
        class="q3d-play-btn"
        :class="{ 'is-playing': playing }"
        :title="playing ? '暂停 15 分钟推演' : '播放推演（每步推进 15 分钟）'"
        :aria-label="playing ? '暂停推演' : '播放推演'"
        @click="emit('toggle-playback')"
      >
        <svg v-if="playing" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <rect x="2.2" y="2" width="2.6" height="8" rx="0.8" />
          <rect x="7.2" y="2" width="2.6" height="8" rx="0.8" />
        </svg>
        <svg v-else viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <path d="M3 2.2 10 6 3 9.8V2.2Z" />
        </svg>
      </button>

      <div class="q3d-scope">
        <strong class="q3d-clock">{{ clockLabel }}</strong>
        <span class="q3d-scope-tag">{{ trend.selected ? '本站排队' : '全区排队' }}</span>
      </div>

      <div class="q3d-mini-bars" aria-label="24 小时排队车辆数，点击切换时刻">
        <button
          v-for="bar in trend.bars"
          :key="`mini-${bar.hour}`"
          type="button"
          class="q3d-mini-btn"
          :title="bar.label"
          :aria-label="bar.label"
          :aria-pressed="bar.hour === activeHour"
          @click="emit('seek-time', { hour: bar.hour, minute })"
        >
          <i :style="{ height: `${Math.max(10, Math.round((bar.count / (trend.peak || 1)) * 100))}%` }"></i>
        </button>
      </div>

      <button
        v-if="trend.peak > 0"
        type="button"
        class="q3d-peak-btn"
        :title="`跳到全天排队峰值 · ${trend.peak} 辆`"
        @click="handleSeekPeak"
      >
        峰 {{ peakClockLabel }}
      </button>
      <span v-else class="q3d-empty-tag">无队列</span>

      <select
        class="q3d-minute-select"
        :value="minute"
        aria-label="仿真 15 分钟刻度"
        @change="handleMinuteChange"
      >
        <option v-for="m in [0, 15, 30, 45]" :key="m" :value="m">{{ String(m).padStart(2, '0') }} 分</option>
      </select>

      <button
        v-if="roadsVisible"
        type="button"
        class="q3d-pill-btn"
        :disabled="trafficCount === 0"
        :title="trafficCount > 0 ? '切换道路分时车流示意动画' : '放大至 15 级并移至机动车道附近查看车流'"
        @click="emit('toggle-traffic')"
      >
        {{ trafficCount === 0 ? '放大看车流' : (trafficPaused ? '启动车流' : '暂停车流') }}
      </button>

      <button
        type="button"
        class="q3d-pill-btn is-expand"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? '收起' : '展开' }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.queue3d-dock {
  position: absolute;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 23;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: min(740px, calc(100vw - 420px));
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.q3d-capsule {
  height: 48px;
  min-width: 500px;
  max-width: 100%;
  padding: 5px 10px;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.09));
  background: var(--felt-surface, rgba(252, 253, 255, 0.78));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  -webkit-backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow, 0 8px 26px rgba(15, 23, 42, 0.12));
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
  color: var(--text-primary, #0f172a);
}

.q3d-play-btn {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: none;
  border-radius: 9px;
  background: #2563eb;
  color: #ffffff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(37, 99, 235, 0.24);
  transition: background-color 160ms ease, box-shadow 160ms ease;
}

.q3d-play-btn:hover {
  background: #1d4ed8;
}

.q3d-play-btn.is-playing {
  background: #0ea5e9;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.22);
}

.q3d-play-btn svg {
  width: 11px;
  height: 11px;
}

.q3d-scope {
  display: flex;
  flex-direction: column;
  line-height: 1.15;
  flex-shrink: 0;
}

.q3d-clock {
  font-size: 12px;
  font-weight: 700;
}

.q3d-scope-tag {
  font-size: 10px;
  color: var(--text-secondary, #64748b);
}

.q3d-mini-bars {
  flex: 1;
  min-width: 156px;
  height: 28px;
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 2px;
  align-items: end;
}

.q3d-mini-btn {
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  display: flex;
  align-items: flex-end;
  cursor: pointer;
}

.q3d-mini-btn i {
  width: 100%;
  border-radius: 2px 2px 1px 1px;
  background: #eaaa50;
  transition: background-color 140ms ease;
}

.q3d-mini-btn:hover i,
.q3d-mini-btn[aria-pressed="true"] i {
  background: #2563eb;
}

.q3d-peak-btn {
  border: 1px solid rgba(245, 158, 11, 0.34);
  background: rgba(245, 158, 11, 0.12);
  color: #b45309;
  border-radius: 999px;
  height: 24px;
  padding: 0 8px;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.q3d-empty-tag {
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
  white-space: nowrap;
}

.q3d-minute-select {
  height: 24px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.12));
  background: transparent;
  color: inherit;
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 4px;
  cursor: pointer;
}

.q3d-pill-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle, rgba(15, 23, 42, 0.12));
  background: rgba(15, 23, 42, 0.04);
  color: var(--text-primary, #1e293b);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.q3d-pill-btn:hover:not(:disabled) {
  border-color: rgba(37, 99, 235, 0.45);
  color: #1d4ed8;
}

.q3d-pill-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.q3d-expanded-panel {
  width: min(680px, calc(100vw - 440px));
  height: 228px;
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid var(--felt-border, rgba(15, 23, 42, 0.1));
  background: var(--felt-surface-elevated, rgba(252, 253, 255, 0.92));
  backdrop-filter: var(--felt-blur, blur(22px) saturate(175%));
  box-shadow: var(--felt-shadow, 0 12px 32px rgba(15, 23, 42, 0.14));
  display: flex;
  flex-direction: column;
  gap: 10px;
  pointer-events: auto;
}

.q3d-exp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.q3d-exp-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.q3d-exp-title strong {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text-primary, #0f172a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.q3d-exp-sub {
  font-size: 10.5px;
  color: var(--text-secondary, #64748b);
}

.q3d-exp-bars {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(24, minmax(0, 1fr));
  gap: 4px;
  align-items: stretch;
}

.q3d-exp-col {
  border: none;
  background: transparent;
  padding: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  cursor: pointer;
}

.q3d-exp-val {
  height: 12px;
  font-size: 9.5px;
  font-weight: 600;
  color: var(--text-secondary, #64748b);
}

.q3d-exp-track {
  flex: 1;
  width: 100%;
  display: flex;
  align-items: flex-end;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.12);
  padding: 1px;
}

.q3d-exp-track i {
  width: 100%;
  border-radius: 3px;
  background: #eaaa50;
  transition: height 200ms cubic-bezier(0.22, 1, 0.36, 1), background-color 140ms ease;
}

.q3d-exp-col:hover .q3d-exp-track i,
.q3d-exp-col.is-active .q3d-exp-track i {
  background: #2563eb;
}

.q3d-exp-hour {
  height: 12px;
  font-size: 9.5px;
  color: var(--text-secondary, #64748b);
}

:global([data-theme="dark"]) .q3d-capsule,
:global([data-theme="dark"]) .q3d-expanded-panel {
  background: rgba(20, 26, 34, 0.9);
  border-color: rgba(148, 163, 184, 0.22);
  color: #f1f5f9;
}

:global([data-theme="dark"]) .q3d-peak-btn {
  background: rgba(245, 158, 11, 0.2);
  color: #ffd084;
}

:global([data-theme="dark"]) .q3d-pill-btn {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.24);
  color: #e2e8f0;
}

:global([data-theme="dark"]) .q3d-minute-select {
  background: #1e293b;
  color: #f1f5f9;
  border-color: rgba(148, 163, 184, 0.26);
}

@media (prefers-reduced-motion: reduce) {
  .q3d-play-btn,
  .q3d-mini-btn i,
  .q3d-exp-track i {
    transition: none;
  }
}
</style>
