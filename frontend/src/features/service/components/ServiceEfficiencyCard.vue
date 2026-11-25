<script setup>
import { computed, ref } from 'vue'
import { useResizableCard } from '../composables/useResizableCard.js'
import { buildPeriodEfficiencySummary } from '../models/serviceMonitoringSummary.js'
import { DEFAULT_TRAVEL_TIME_MIN } from '../models/serviceNav.js'

// 左侧栏卡片 3「时段服务效能」（参照监控设计图，支持拖拉大小与内容等比缩放）：
// 1. 展示魏都区研究边界内的真实 S04 供给效能：有效服务站点占比、在服供给枪数（附有效枪/装机功率提示）；
// 2. 尚未接入 S2 许昌有向路网的「10 分钟路网泰森区」与「平均到站时长」均如实标注「待接 S2 / 待接 S2 路网」，不造假分钟数或虚假进度条；
// 3. 支持拖拽右下角手柄调节卡片宽高，内部横幅、进度条与字号随 --card-scale 自适应缩放。

const props = defineProps({
  stations: {
    type: Array,
    default: () => [],
  },
  activeHour: {
    type: Number,
    default: 9,
  },
  travelTimeMinutes: {
    type: Number,
    default: DEFAULT_TRAVEL_TIME_MIN,
  },
  dayType: {
    type: String,
    default: 'weekday',
  },
  stationRoadAnnotations: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['open-travel-mode', 'resize-width'])

const cardRef = ref(null)
const {
  isResizing,
  resizableStyle,
  startResize,
  resetSize,
} = useResizableCard({
  cardRef,
  baseWidth: 348,
  baseHeight: 196,
  minHeight: 138,
  maxHeight: 360,
  onResizeWidth: width => emit('resize-width', width),
})

const efficiency = computed(() => buildPeriodEfficiencySummary(
  props.stations,
  props.activeHour,
  {
    travelTimeMinutes: props.travelTimeMinutes,
    dayType: props.dayType,
    stationRoadAnnotations: props.stationRoadAnnotations,
  },
))

const formattedStationMetric = computed(() => {
  if (!efficiency.value.insideTotalStations) return '—'
  return `${efficiency.value.inServiceStations} / ${efficiency.value.insideTotalStations} 站`
})

const formattedGunMetric = computed(() => {
  if (efficiency.value.inServiceGuns == null) return '—'
  return `${efficiency.value.inServiceGuns.toLocaleString('zh-CN')} 枪`
})

const gunMetricTooltip = computed(() => {
  const e = efficiency.value
  if (e.inServiceGuns == null) return '暂无 S04 枪数统计'
  const parts = [`当前 ${e.clockLabel} 区内在服 ${e.inServiceStations} 站共计 ${e.inServiceGuns} 枪`]
  if (e.inServiceEffectiveGuns != null) {
    parts.push(`折算有效枪 ${e.inServiceEffectiveGuns} 枪`)
  }
  if (e.insideTotalGuns != null && e.gunRatioPct != null) {
    parts.push(`占区内总枪数 ${e.insideTotalGuns} 枪的 ${e.gunRatioPct}%`)
  }
  if (e.inServicePowerKw != null) {
    parts.push(`装机功率 ${e.inServicePowerKw.toLocaleString('zh-CN')} kW`)
  }
  return parts.join(' · ')
})

function barStyle(pct) {
  if (pct == null || !Number.isFinite(pct) || pct <= 0) return { width: '0%' }
  return { width: `${Math.max(4, Math.min(100, pct))}%` }
}
</script>

<template>
  <section
    ref="cardRef"
    class="efficiency-card"
    :class="{ 'is-resizing': isResizing }"
    :style="resizableStyle"
    aria-label="时段服务效能"
  >
    <header class="card-head">
      <h2 class="card-title">时段服务效能</h2>
      <span class="scope-pill">全区</span>
    </header>

    <button
      type="button"
      class="voronoi-banner"
      :title="efficiency.voronoiStatus.note"
      @click="emit('open-travel-mode')"
    >
      <span class="voronoi-left">
        <span class="voronoi-icon-box" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M5.5 5.5h5v5h-5z" />
            <path d="M5.5 5.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4ZM10.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM5.5 10.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM10.5 10.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z" />
          </svg>
        </span>
        <span class="voronoi-label">{{ efficiency.voronoiStatus.label }}</span>
      </span>

      <span class="voronoi-right">
        <span class="pending-chip" :class="{ 'is-ready': efficiency.voronoiStatus.ready }">
          {{ efficiency.voronoiStatus.statusText }}
        </span>
        <span class="banner-chevron" aria-hidden="true">›</span>
      </span>
    </button>

    <div class="metric-list">
      <div
        class="metric-item"
        :title="`魏都区研究边界内当前在服 ${efficiency.inServiceStations} 站 / 区内共 ${efficiency.insideTotalStations} 站（不含区外缓冲站点）`"
      >
        <div class="metric-row">
          <span class="metric-label">有效服务站点</span>
          <strong class="metric-value is-teal">{{ formattedStationMetric }}</strong>
        </div>
        <div class="metric-track" aria-hidden="true">
          <div class="metric-fill is-teal" :style="barStyle(efficiency.stationRatioPct)"></div>
        </div>
      </div>

      <div class="metric-item" :title="gunMetricTooltip">
        <div class="metric-row">
          <span class="metric-label">在服供给</span>
          <strong class="metric-value is-cyan">{{ formattedGunMetric }}</strong>
        </div>
        <div class="metric-track" aria-hidden="true">
          <div class="metric-fill is-cyan" :style="barStyle(efficiency.gunRatioPct)"></div>
        </div>
      </div>

      <div class="metric-item" :title="efficiency.avgTravelStatus.note">
        <div class="metric-row">
          <span class="metric-label">平均到站时长</span>
          <strong v-if="efficiency.avgTravelStatus.ready" class="metric-value is-teal">
            {{ efficiency.avgTravelStatus.displayValue }}
          </strong>
          <span v-else class="metric-pending">{{ efficiency.avgTravelStatus.displayValue }}</span>
        </div>
        <div
          class="metric-track"
          :class="{ 'is-unlinked': !efficiency.avgTravelStatus.ready }"
          aria-hidden="true"
        >
          <div
            v-if="efficiency.avgTravelStatus.ready"
            class="metric-fill is-teal"
            :style="barStyle(efficiency.avgTravelRatioPct)"
          ></div>
        </div>
      </div>
    </div>

    <div
      class="card-resize-handle"
      role="separator"
      aria-label="拖拽调节时段服务效能卡片大小"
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
.efficiency-card {
  --card-scale: 1;
  position: relative;
  flex: 1 0 auto;
  padding: calc(12px * var(--card-scale)) calc(12px * var(--card-scale)) calc(10px * var(--card-scale));
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  border-radius: var(--radius-card, 12px);
  background: var(--surface-card, #ffffff);
  box-shadow: var(--shadow-card, 0 1px 2px rgba(15, 23, 42, 0.04));
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: calc(8px * var(--card-scale));
  overflow: hidden;
  transition: border-color 0.16s var(--ease-out, ease), box-shadow 0.16s var(--ease-out, ease);
}

.efficiency-card.is-resizing {
  user-select: none;
  border-color: var(--accent, #0f766e);
  box-shadow: 0 8px 24px rgba(15, 118, 110, 0.12);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.card-title {
  margin: 0;
  font-size: calc(13.5px * var(--card-scale));
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-primary, #111827);
  white-space: nowrap;
}

/* 去掉灰色胶囊块，改为安静的辅助范围标识 */
.scope-pill {
  font-size: calc(11px * var(--card-scale));
  font-weight: 500;
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.voronoi-banner {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: calc(6px * var(--card-scale)) calc(10px * var(--card-scale));
  border: 1px solid rgba(15, 118, 110, 0.18);
  border-radius: var(--radius-control, 8px);
  background: rgba(15, 118, 110, 0.04);
  color: var(--accent, #0f766e);
  cursor: pointer;
  text-align: left;
  transition:
    background-color 0.15s var(--ease-out, ease),
    border-color 0.15s var(--ease-out, ease);
}

.voronoi-banner:hover {
  background: rgba(15, 118, 110, 0.08);
  border-color: rgba(15, 118, 110, 0.28);
}

.voronoi-banner:focus-visible {
  outline: 2px solid var(--accent, #0f766e);
  outline-offset: 2px;
}

.voronoi-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.voronoi-icon-box {
  width: calc(20px * var(--card-scale));
  height: calc(20px * var(--card-scale));
  border-radius: 4px;
  border: 1px solid rgba(15, 118, 110, 0.2);
  background: var(--surface-card, #ffffff);
  color: var(--accent, #0f766e);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.voronoi-label {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  color: var(--text-primary, #111827);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.voronoi-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.pending-chip {
  padding: 1px calc(6px * var(--card-scale));
  border-radius: 4px;
  background: var(--surface-card, #ffffff);
  border: 1px solid var(--border-hairline, rgba(15, 23, 42, 0.08));
  font-size: calc(10px * var(--card-scale));
  font-weight: 500;
  font-family: var(--font-mono);
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.pending-chip.is-ready {
  border-color: rgba(15, 118, 110, 0.24);
  color: var(--accent, #0f766e);
  font-weight: 600;
}

.banner-chevron {
  font-size: calc(14px * var(--card-scale));
  line-height: 1;
  color: var(--accent, #0f766e);
}

.metric-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  gap: calc(8px * var(--card-scale));
}

.metric-item {
  display: flex;
  flex-direction: column;
  gap: calc(4px * var(--card-scale));
}

.metric-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.metric-label {
  font-size: calc(11.5px * var(--card-scale));
  color: var(--text-secondary, #4b5565);
  white-space: nowrap;
}

.metric-value {
  font-size: calc(12px * var(--card-scale));
  font-weight: 600;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.metric-value.is-teal,
.metric-value.is-cyan {
  color: var(--text-primary, #111827);
}

.metric-pending {
  font-size: calc(11px * var(--card-scale));
  font-weight: 500;
  font-family: var(--font-mono);
  color: var(--text-muted, #6b7487);
  white-space: nowrap;
}

.metric-track {
  height: calc(4px * var(--card-scale));
  border-radius: 2px;
  background: var(--surface-raised, #f1f5f9);
  overflow: hidden;
}

.metric-track.is-unlinked {
  background: repeating-linear-gradient(
    90deg,
    #e2e8f0 0,
    #e2e8f0 6px,
    #f8fafc 6px,
    #f8fafc 10px
  );
}

.metric-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.24s var(--ease-out, ease);
}

/* 统一使用单一深青主色作为供给进度条填充，避免同卡双色干扰 */
.metric-fill.is-teal {
  background: var(--accent, #0f766e);
}

.metric-fill.is-cyan {
  background: rgba(15, 118, 110, 0.72);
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
  .efficiency-card {
    padding: 10px 12px 8px;
    gap: 6px;
  }

  .voronoi-banner {
    padding: 6px 8px;
  }

  .metric-list {
    gap: 6px;
  }
}

@media (max-height: 830px) {
  .efficiency-card {
    padding: 8px 10px 7px;
    gap: 5px;
  }

  .card-title {
    font-size: 13px;
  }

  .voronoi-banner {
    padding: 5px 8px;
  }

  .voronoi-icon-box {
    width: 18px;
    height: 18px;
  }

  .voronoi-label {
    font-size: 11.5px;
  }

  .metric-list {
    gap: 5px;
  }

  .metric-item {
    gap: 3px;
  }

  .metric-label,
  .metric-pending {
    font-size: 11px;
  }

  .metric-value {
    font-size: 11.5px;
  }

  .metric-track {
    height: 4px;
  }
}
</style>
