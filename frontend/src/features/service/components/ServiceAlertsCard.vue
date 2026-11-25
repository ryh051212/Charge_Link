<script setup>
import { computed, ref } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { buildMonitoringAlerts } from '../models/serviceMonitoringSummary.js'
import { DEFAULT_TRAVEL_TIME_MIN } from '../models/serviceNav.js'

// 左侧栏卡片 4「监控告警」（参照监控设计图，支持拖拉大小与内容等比缩放）：
// 1. 按当前时刻输出 3 项确定性监测条目：负荷监测（与「情景实况」同公式）、闭站冲突/退出、路网盲区；
// 2. 点击站点类条目直接联动地图定位、弹出「站点条件」并同步左上角「情景实况」；
// 3. 路网盲区在 S2 有向路网接入前如实标注「待接 S2 路网」，不计入告警数且不编造假盲区网格；
// 4. 支持拖拽右下角手柄调节卡片宽高，内部条目高度与字号随 --card-scale 自适应缩放。

const props = defineProps({
  stations: {
    type: Array,
    default: () => [],
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  travelTimeMinutes: {
    type: Number,
    default: DEFAULT_TRAVEL_TIME_MIN,
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['focus-station', 'focus-road', 'open-travel-mode', 'resize-width'])

const cardRef = ref(null)
const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 348,
  baseHeight: 165,
  minHeight: 112,
  maxHeight: 340,
  onResizeWidth: width => emit('resize-width', width),
})

const alertSummary = computed(() => buildMonitoringAlerts({
  stations: props.stations,
  dayType: props.dayType,
  activeHour: props.activeHour,
  travelTimeMinutes: props.travelTimeMinutes,
  stationRoadAnnotations: props.stationRoadAnnotations,
}))

function handleRowClick(item) {
  if (!item) return
  if (item.actionType === 'focus_station' && item.station) {
    emit('focus-station', item.station)
    return
  }
  if (item.actionType === 'focus_road' && item.roadSummary) {
    emit('focus-road', item.roadSummary)
    return
  }
  if (item.actionType === 'open_travel_mode') {
    emit('open-travel-mode')
  }
}
</script>

<template>
  <section
    ref="cardRef"
    class="alerts-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="监控告警"
  >
    <header class="card-head">
      <h2 class="card-title">监控告警</h2>
      <span
        class="count-pill"
        :class="{ 'is-calm': alertSummary.activeAlertCount === 0 }"
        :title="`当前触发 ${alertSummary.activeAlertCount} 项实测情景告警（路网盲区待接 S2 路网后评估）`"
      >
        {{ alertSummary.activeAlertCount }} 项
      </span>
    </header>

    <div class="alert-list" role="list">
      <button
        v-for="item in alertSummary.items"
        :key="item.id"
        type="button"
        role="listitem"
        class="alert-row"
        :class="[`is-${item.tone}`, { 'is-disabled': item.actionType === 'none' }]"
        :disabled="item.actionType === 'none'"
        :title="item.detail"
        @click="handleRowClick(item)"
      >
        <span class="alert-left">
          <svg
            class="alert-icon"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M8 2.4 14 13H2L8 2.4Z" />
            <path d="M8 6.4v2.8" />
            <circle cx="8" cy="11.1" r="0.55" fill="currentColor" stroke="none" />
          </svg>
          <span class="alert-title">{{ item.title }}</span>
        </span>

        <span class="alert-right">
          <span class="alert-status">{{ item.statusText }}</span>
          <span v-if="item.actionType !== 'none'" class="alert-chevron" aria-hidden="true">›</span>
        </span>
      </button>
    </div>

    <p class="alerts-footnote">
      {{ props.stationRoadAnnotations
        ? '负荷按 S02×S04 估算 · 路况采用 OSM+政府+高德 TTI 情景'
        : '负荷按 S02×S04 可用率估算 · 路网盲区待接入 S2 有向路网' }}
    </p>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拽调节监控告警卡片大小"
      title="拖拽调节卡片宽高（双击恢复默认）"
      @pointerdown="startResize"
      @dblclick="resetSize(), emit('resize-width', null)"
    >
      <svg viewBox="0 0 12 12" class="resize-icon" aria-hidden="true">
        <path d="M10.5 2.5 2.5 10.5M10.5 6.5 6.5 10.5" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
      </svg>
    </div>
  </section>
</template>

<style scoped>
.alerts-card {
  --card-scale: 1;
  position: relative;
  flex: 1 0 auto;
  min-height: 120px;
  padding: calc(12px * var(--card-scale)) calc(12px * var(--card-scale)) calc(10px * var(--card-scale));
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: var(--surface-card, #ffffff);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  display: flex;
  flex-direction: column;
  gap: calc(6px * var(--card-scale));
  overflow: hidden;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}

.alerts-card.is-resizing {
  user-select: none;
  border-color: var(--accent, #0f766e);
  box-shadow: 0 8px 24px rgba(15, 118, 110, 0.12);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.card-title {
  margin: 0;
  font-size: calc(13.5px * var(--card-scale));
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
}

/* 签名式状态微圆点 + 等宽计数，去掉满圆角胶囊 */
.count-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: calc(20px * var(--card-scale));
  padding: 0 calc(8px * var(--card-scale));
  border-radius: var(--radius-tag, 6px);
  border: 1px solid rgba(217, 119, 6, 0.24);
  background: #fffbeb;
  color: #b45309;
  font-size: calc(11px * var(--card-scale));
  font-weight: 600;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.count-pill::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.count-pill.is-calm {
  border-color: var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  color: var(--text-muted, #6b7487);
}

.alert-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  gap: calc(6px * var(--card-scale));
}

.alert-row {
  width: 100%;
  min-width: 0;
  min-height: 0;
  max-height: calc(44px * var(--card-scale));
  flex: 1 1 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(4px * var(--card-scale)) calc(10px * var(--card-scale));
  border-radius: var(--radius-control, 8px);
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  background: var(--surface-subtle, #f8fafc);
  cursor: pointer;
  text-align: left;
  transition:
    border-color 0.15s var(--ease-out, ease),
    background-color 0.15s var(--ease-out, ease);
}

.alert-row:focus-visible {
  outline: 2px solid var(--accent, #0f766e);
  outline-offset: 2px;
}

.alert-row.is-disabled {
  cursor: default;
}

.alert-row.is-warning {
  background: #fffbeb;
  border-color: rgba(217, 119, 6, 0.22);
}

.alert-row.is-warning:hover:not(:disabled) {
  background: #fef3c7;
  border-color: rgba(217, 119, 6, 0.36);
}

.alert-row.is-warning .alert-icon,
.alert-row.is-warning .alert-status,
.alert-row.is-warning .alert-chevron {
  color: #b45309;
}

.alert-row.is-danger {
  background: #fef2f2;
  border-color: rgba(220, 38, 38, 0.22);
}

.alert-row.is-danger:hover:not(:disabled) {
  background: #fee2e2;
  border-color: rgba(220, 38, 38, 0.36);
}

.alert-row.is-danger .alert-icon,
.alert-row.is-danger .alert-status,
.alert-row.is-danger .alert-chevron {
  color: #b91c1c;
}

.alert-row.is-calm {
  background: rgba(15, 118, 110, 0.04);
  border-color: rgba(15, 118, 110, 0.18);
}

.alert-row.is-calm:hover:not(:disabled) {
  background: rgba(15, 118, 110, 0.08);
  border-color: rgba(15, 118, 110, 0.28);
}

.alert-row.is-calm .alert-icon,
.alert-row.is-calm .alert-status,
.alert-row.is-calm .alert-chevron {
  color: var(--accent, #0f766e);
}

.alert-row.is-muted {
  background: var(--surface-subtle, #f8fafc);
  border-color: var(--border-hairline, rgba(15, 23, 42, 0.08));
}

.alert-row.is-muted:hover:not(:disabled) {
  background: var(--surface-raised, #f1f5f9);
  border-color: var(--border-strong, rgba(15, 23, 42, 0.14));
}

.alert-row.is-muted .alert-icon,
.alert-row.is-muted .alert-status,
.alert-row.is-muted .alert-chevron {
  color: var(--text-muted, #6b7487);
}

.alert-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}

.alert-icon {
  flex-shrink: 0;
}

.alert-title {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.alert-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.alert-status {
  font-size: calc(11px * var(--card-scale));
  font-weight: 500;
  font-family: var(--font-mono);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.alert-chevron {
  font-size: calc(13px * var(--card-scale));
  line-height: 1;
}

.alerts-footnote {
  margin: auto 0 0;
  font-size: calc(10px * var(--card-scale));
  color: var(--text-muted, #6b7487);
  line-height: 1.3;
  flex-shrink: 0;
}

.card-resize-handle {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 15px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #94a3b8;
  cursor: nwse-resize;
  border-radius: 4px;
  opacity: 0.65;
  transition:
    opacity 0.15s var(--ease-out, ease),
    color 0.15s var(--ease-out, ease),
    background-color 0.15s var(--ease-out, ease);
}

.card-resize-handle:hover {
  opacity: 1;
  color: var(--accent, #0f766e);
  background: var(--accent-soft, rgba(15, 118, 110, 0.08));
}

.resize-icon {
  width: 11px;
  height: 11px;
}

@media (max-height: 940px) {
  .alerts-card {
    min-height: 112px;
    padding: calc(10px * var(--card-scale)) calc(12px * var(--card-scale)) calc(8px * var(--card-scale));
    gap: calc(5px * var(--card-scale));
  }

  .alert-list {
    gap: calc(5px * var(--card-scale));
  }

  .alert-row {
    max-height: calc(36px * var(--card-scale));
    padding: calc(4px * var(--card-scale)) calc(8px * var(--card-scale));
  }

  .alerts-footnote {
    display: none;
  }
}

@media (max-height: 830px) {
  .alerts-card {
    min-height: 96px;
    padding: calc(8px * var(--card-scale)) calc(10px * var(--card-scale)) calc(7px * var(--card-scale));
    gap: calc(4px * var(--card-scale));
  }

  .card-title {
    font-size: calc(13px * var(--card-scale));
  }

  .alert-list {
    gap: calc(4px * var(--card-scale));
  }

  .alert-row {
    max-height: calc(34px * var(--card-scale));
    padding: calc(3px * var(--card-scale)) calc(8px * var(--card-scale));
  }

  .alert-title {
    font-size: calc(11.5px * var(--card-scale));
  }

  .alert-status {
    font-size: calc(10.5px * var(--card-scale));
  }
}
</style>
